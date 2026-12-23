"""Messages d'accompagnement signalés : consultation tracée du seul message signalé, puis décision."""

import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy import Select, and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.cursor import decode_cursor, encode_cursor
from app.core.errors import ApiError, not_found
from app.modules.admin.models import audit
from app.modules.admin.schemas import MessageReportDetailOut, MessageReportOut, MessageReportPage
from app.modules.catalog.service import public_user_out
from app.modules.identity.models import User
from app.modules.mentoring.messages import conversation_link
from app.modules.mentoring.models import (
    MentoringSide,
    Mentorship,
    MentorshipMessage,
    MentorshipStatus,
    MessageRemoval,
    MessageReport,
    ReportStatus,
)
from app.modules.notifications.models import NotificationKind
from app.modules.notifications.service import Notifier

PAGE_SIZE = 50

Tutor = aliased(User)
Learner = aliased(User)


def _select() -> Select[MessageReport, MentorshipMessage, Mentorship, User, User]:
    return (
        select(MessageReport, MentorshipMessage, Mentorship, Tutor, Learner)
        .join(MentorshipMessage, MentorshipMessage.id == MessageReport.message_id)
        .join(Mentorship, Mentorship.id == MentorshipMessage.mentorship_id)
        .join(Tutor, Tutor.id == Mentorship.tutor_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
    )


def _people(message: MentorshipMessage, tutor: User, learner: User) -> tuple[User, User]:
    """Auteur du message, puis personne qui l'a signalé."""
    return (tutor, learner) if message.sender is MentoringSide.TUTOR else (learner, tutor)


def _fields(report: MessageReport, author: User, reporter: User) -> dict[str, Any]:
    return {
        "id": report.id,
        "author": public_user_out(author),
        "reporter": public_user_out(reporter),
        "reason": report.reason,
        "status": report.status,
        "created_at": report.created_at,
        "resolved_at": report.resolved_at,
    }


def _detail(
    report: MessageReport, message: MentorshipMessage, author: User, reporter: User
) -> MessageReportDetailOut:
    return MessageReportDetailOut(
        **_fields(report, author, reporter),
        message_body=report.message_body,
        message_sent_at=message.created_at,
        message_removed_by=message.removed_by,
    )


async def list_reports(
    db: AsyncSession, *, state: Literal["open", "resolved"], cursor: str | None
) -> MessageReportPage:
    """À traiter : les plus anciens d'abord. Traités : les plus récents d'abord."""
    is_open = MessageReport.status == ReportStatus.OPEN
    stmt = _select().where(is_open if state == "open" else ~is_open)
    if cursor:
        moment, report_id = decode_cursor(cursor)
        same = MessageReport.created_at == moment
        if state == "open":
            stmt = stmt.where(
                or_(MessageReport.created_at > moment, and_(same, MessageReport.id > report_id))
            )
        else:
            stmt = stmt.where(
                or_(MessageReport.created_at < moment, and_(same, MessageReport.id < report_id))
            )
    order = (
        (MessageReport.created_at, MessageReport.id)
        if state == "open"
        else (MessageReport.created_at.desc(), MessageReport.id.desc())
    )
    rows = (await db.execute(stmt.order_by(*order).limit(PAGE_SIZE + 1))).all()
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    return MessageReportPage(
        items=[
            MessageReportOut(**_fields(report, *_people(message, tutor, learner)))
            for report, message, _, tutor, learner in rows
        ],
        next_cursor=encode_cursor(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )


async def _load(
    db: AsyncSession, admin: User, report_id: uuid.UUID, *, lock: bool = False
) -> tuple[MessageReport, MentorshipMessage, Mentorship, User, User]:
    stmt = _select().where(MessageReport.id == report_id)
    if lock:
        # Message d'abord, comme la suppression par l'auteur ; relus après l'attente.
        stmt = stmt.with_for_update(of=[MentorshipMessage, MessageReport])
    row = (await db.execute(stmt.execution_options(populate_existing=True))).one_or_none()
    if row is None:
        raise not_found("Signalement")
    report, message, link, tutor, learner = row
    if admin.id in (tutor.id, learner.id):
        raise ApiError(
            "conflict", 409, "Vous participez à cette conversation : un autre administrateur doit décider."
        )
    return report, message, link, *_people(message, tutor, learner)


async def open_report(db: AsyncSession, admin: User, report_id: uuid.UUID) -> MessageReportDetailOut:
    report, message, _, author, reporter = await _load(db, admin, report_id)
    audit(db, admin.id, "message.view", "message_report", report.id)
    return _detail(report, message, author, reporter)


async def resolve(
    db: AsyncSession,
    admin: User,
    report_id: uuid.UUID,
    decision: Literal["removed", "dismissed"],
    notifier: Notifier,
) -> MessageReportDetailOut:
    report, message, link, author, reporter = await _load(db, admin, report_id, lock=True)
    if report.status is not ReportStatus.OPEN:
        raise ApiError("conflict", 409, "Ce signalement est déjà traité.")
    report.status = ReportStatus(decision)
    report.resolved_at = datetime.now(UTC)
    report.resolved_by = admin.id
    removed = report.status is ReportStatus.REMOVED
    author_side = message.sender
    reporter_side = MentoringSide.LEARNER if author_side is MentoringSide.TUTOR else MentoringSide.TUTOR

    def link_for(side: MentoringSide) -> str | None:
        # Le tuteur n'a plus accès à la conversation d'un accompagnement terminé.
        readable = side is MentoringSide.LEARNER or link.status is MentorshipStatus.ACTIVE
        return conversation_link(side, link.id) if readable else None

    if removed and message.removed_by is None:
        message.body = ""
        message.removed_by = MessageRemoval.MODERATION
        await notifier.send(
            author,
            kind=NotificationKind.WARNING,
            title="Message retiré",
            message="Un de vos messages a été retiré par la modération.",
            link=link_for(author_side),
        )
    await notifier.send(
        reporter,
        kind=NotificationKind.INFO,
        title="Signalement traité",
        message="Le message que vous avez signalé a été retiré."
        if removed
        else "Après examen, votre signalement a été classé sans suite.",
        link=link_for(reporter_side),
    )
    audit(
        db,
        admin.id,
        "message.remove" if removed else "message.dismiss",
        "message_report",
        report.id,
    )
    return _detail(report, message, author, reporter)
