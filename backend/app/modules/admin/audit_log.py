"""Consultation du journal d'audit (lecture seule)."""

import uuid

from sqlalchemy import case, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cursor import decode_cursor, encode_cursor
from app.modules.admin.models import AuditLog
from app.modules.admin.schemas import AuditEntryOut, AuditPage
from app.modules.catalog.models import Course
from app.modules.catalog.service import public_user_out
from app.modules.community.models import CourseReview
from app.modules.identity.models import User
from app.modules.mentoring.models import MentoringSide, Mentorship, MentorshipMessage, MessageReport
from app.modules.payments.models import Payment

PAGE_SIZE = 50


async def _labels(db: AsyncSession, entries: list[AuditLog]) -> dict[tuple[str, uuid.UUID], str]:
    """Libellés des cibles, en une requête par type."""
    by_type: dict[str, set[uuid.UUID]] = {}
    for entry in entries:
        by_type.setdefault(entry.target_type, set()).add(entry.target_id)
    labels: dict[tuple[str, uuid.UUID], str] = {}
    if ids := by_type.get("course"):
        for course_id, title in (
            await db.execute(select(Course.id, Course.title).where(Course.id.in_(ids)))
        ).all():
            labels[("course", course_id)] = title
    if ids := by_type.get("user"):
        for user in await db.scalars(select(User).where(User.id.in_(ids))):
            labels[("user", user.id)] = f"{user.first_name} {user.last_name} ({user.email})"
    if ids := by_type.get("review"):
        rows = await db.execute(
            select(CourseReview.id, Course.title, User.first_name, User.last_name)
            .join(Course, Course.id == CourseReview.course_id)
            .join(User, User.id == CourseReview.user_id)
            .where(CourseReview.id.in_(ids))
        )
        for review_id, title, first, last in rows.all():
            labels[("review", review_id)] = f"Avis de {first} {last} sur « {title} »"
    if ids := by_type.get("message_report"):
        author = case(
            (MentorshipMessage.sender == MentoringSide.TUTOR, Mentorship.tutor_id),
            else_=Mentorship.learner_id,
        )
        authors = await db.execute(
            select(MessageReport.id, User.first_name, User.last_name)
            .join(MentorshipMessage, MentorshipMessage.id == MessageReport.message_id)
            .join(Mentorship, Mentorship.id == MentorshipMessage.mentorship_id)
            .join(User, User.id == author)
            .where(MessageReport.id.in_(ids))
        )
        for report_id, first, last in authors.all():
            labels[("message_report", report_id)] = f"Message de {first} {last}"
    if ids := by_type.get("payment"):
        rows = await db.execute(
            select(Payment.id, Course.title, User.first_name, User.last_name)
            .join(Course, Course.id == Payment.course_id)
            .join(User, User.id == Payment.user_id)
            .where(Payment.id.in_(ids))
        )
        for payment_id, title, first, last in rows.all():
            labels[("payment", payment_id)] = f"Achat de « {title} » par {first} {last}"
    return labels


async def list_entries(
    db: AsyncSession, *, action: str | None, target_type: str | None, cursor: str | None
) -> AuditPage:
    """Les plus récentes d'abord. `action` accepte un préfixe (`course.` pour toutes les décisions)."""
    stmt = select(AuditLog, User).outerjoin(User, User.id == AuditLog.actor_id)
    if action:
        stmt = stmt.where(AuditLog.action.startswith(action, autoescape=True))
    if target_type:
        stmt = stmt.where(AuditLog.target_type == target_type)
    if cursor:
        moment, entry_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(AuditLog.created_at < moment, (AuditLog.created_at == moment) & (AuditLog.id < entry_id))
        )
    rows = (
        await db.execute(stmt.order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(PAGE_SIZE + 1))
    ).all()
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    labels = await _labels(db, [entry for entry, _ in rows])
    return AuditPage(
        items=[
            AuditEntryOut(
                id=entry.id,
                actor=public_user_out(actor) if actor is not None else None,
                action=entry.action,
                target_type=entry.target_type,
                target_id=entry.target_id,
                target_label=labels.get((entry.target_type, entry.target_id)),
                details=dict(entry.details),
                created_at=entry.created_at,
            )
            for entry, actor in rows
        ],
        next_cursor=encode_cursor(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )
