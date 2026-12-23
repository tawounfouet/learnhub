"""Messagerie : une conversation par accompagnement, entre le tuteur et l'élève.

Même accès que les rendez-vous : les deux personnes du lien. Le tuteur perd l'accès dès la fin du
lien ; l'élève garde la conversation en lecture. Un administrateur ne lit qu'un message signalé
(`app/modules/admin/message_reports.py`).
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, case, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.cursor import decode_cursor, encode_cursor
from app.core.errors import ApiError, not_found
from app.core.ids import new_id
from app.modules.catalog.service import public_user_out
from app.modules.identity.models import User, UserRole, UserStatus
from app.modules.mentoring.links import full_name
from app.modules.mentoring.models import (
    MentoringSide,
    Mentorship,
    MentorshipMessage,
    MentorshipStatus,
    MessageRemoval,
    MessageReport,
)
from app.modules.mentoring.schemas import ConversationOut, MessageOut, MessagePage
from app.modules.notifications.models import Notification, NotificationKind
from app.modules.notifications.service import Notifier

PAGE_SIZE = 50
# Un échange suivi n'envoie pas un e-mail par message.
EMAIL_QUIET = timedelta(minutes=15)
NEW_MESSAGE = "Nouveau message"

Tutor = aliased(User)
Learner = aliased(User)


def conversation_link(side: MentoringSide, link_id: uuid.UUID) -> str:
    root = "/studio/mentoring" if side is MentoringSide.TUTOR else "/mentoring"
    return f"{root}/messages/{link_id}"


def _other(side: MentoringSide) -> MentoringSide:
    return MentoringSide.LEARNER if side is MentoringSide.TUTOR else MentoringSide.TUTOR


def _out(message: MentorshipMessage, side: MentoringSide, reported: bool) -> MessageOut:
    return MessageOut(
        id=message.id,
        sender=message.sender,
        body=message.body,
        created_at=message.created_at,
        removed_by=message.removed_by,
        reported=reported and message.sender is not side,
    )


# ---------- Lecture ----------


async def list_conversations(db: AsyncSession, user: User, side: MentoringSide) -> list[ConversationOut]:
    """Accompagnements en cours et, pour l'élève, terminés s'ils ont des messages. Les échanges les
    plus récents d'abord."""
    read_at = Mentorship.tutor_read_at if side is MentoringSide.TUTOR else Mentorship.learner_read_at
    unread = (
        select(func.count())
        .where(
            MentorshipMessage.mentorship_id == Mentorship.id,
            MentorshipMessage.sender == _other(side),
            MentorshipMessage.removed_by.is_(None),
            or_(read_at.is_(None), MentorshipMessage.created_at > read_at),
        )
        .correlate(Mentorship)
        .scalar_subquery()
    )
    last_id = (
        select(MentorshipMessage.id)
        .where(MentorshipMessage.mentorship_id == Mentorship.id)
        .order_by(MentorshipMessage.created_at.desc(), MentorshipMessage.id.desc())
        .limit(1)
        .correlate(Mentorship)
        .scalar_subquery()
    )
    stmt = (
        select(Mentorship, Tutor, Learner, unread, MentorshipMessage, MessageReport.id)
        .join(Tutor, Tutor.id == Mentorship.tutor_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
        .outerjoin(MentorshipMessage, MentorshipMessage.id == last_id)
        .outerjoin(MessageReport, MessageReport.message_id == MentorshipMessage.id)
    )
    if side is MentoringSide.TUTOR:
        stmt = stmt.where(Mentorship.tutor_id == user.id, Mentorship.status == MentorshipStatus.ACTIVE)
    else:
        stmt = stmt.where(
            Mentorship.learner_id == user.id,
            or_(
                Mentorship.status == MentorshipStatus.ACTIVE,
                and_(Mentorship.status == MentorshipStatus.ENDED, MentorshipMessage.id.is_not(None)),
            ),
        )
    rows = await db.execute(
        stmt.order_by(
            case((Mentorship.status == MentorshipStatus.ACTIVE, 0), else_=1),
            func.coalesce(MentorshipMessage.created_at, Mentorship.accepted_at).desc(),
            Mentorship.id,
        )
    )
    return [
        ConversationOut(
            mentorship_id=link.id,
            tutor=public_user_out(tutor),
            learner=public_user_out(learner),
            status=link.status,
            unread_count=count,
            last_message=_out(message, side, report_id is not None) if message is not None else None,
        )
        for link, tutor, learner, count, message, report_id in rows.all()
    ]


async def _conversation(
    db: AsyncSession, user: User, side: MentoringSide, link_id: uuid.UUID, *, lock: bool = False
) -> Mentorship:
    link = await db.get(Mentorship, link_id, with_for_update=lock or None, populate_existing=True)
    if (
        link is None
        or user.id != (link.tutor_id if side is MentoringSide.TUTOR else link.learner_id)
        or link.accepted_at is None
        or (side is MentoringSide.TUTOR and link.status is not MentorshipStatus.ACTIVE)
    ):
        raise not_found("Conversation")
    return link


async def list_messages(
    db: AsyncSession, user: User, side: MentoringSide, link_id: uuid.UUID, cursor: str | None
) -> MessagePage:
    """Les plus récents d'abord."""
    await _conversation(db, user, side, link_id)
    stmt = (
        select(MentorshipMessage, MessageReport.id)
        .outerjoin(MessageReport, MessageReport.message_id == MentorshipMessage.id)
        .where(MentorshipMessage.mentorship_id == link_id)
    )
    if cursor:
        moment, message_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(
                MentorshipMessage.created_at < moment,
                (MentorshipMessage.created_at == moment) & (MentorshipMessage.id < message_id),
            )
        )
    rows = (
        await db.execute(
            stmt.order_by(MentorshipMessage.created_at.desc(), MentorshipMessage.id.desc()).limit(
                PAGE_SIZE + 1
            )
        )
    ).all()
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    return MessagePage(
        items=[_out(message, side, report_id is not None) for message, report_id in rows],
        next_cursor=encode_cursor(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )


# ---------- Écriture ----------


async def _should_email(
    db: AsyncSession, link: Mentorship, side: MentoringSide, read_at: datetime | None, now: datetime
) -> bool:
    """Un e-mail au plus pour les messages non lus, et aucun pendant un échange suivi.

    Un message part par e-mail s'il suit `EMAIL_QUIET` sans message de son auteur, à moins qu'un
    message encore non lu soit déjà parti ainsi."""
    sent = select(MentorshipMessage.created_at).where(
        MentorshipMessage.mentorship_id == link.id, MentorshipMessage.sender == side
    )
    unread, before = sent, None
    if read_at is not None:
        unread = sent.where(MentorshipMessage.created_at > read_at)
        before = await db.scalar(
            sent.where(MentorshipMessage.created_at <= read_at)
            .order_by(MentorshipMessage.created_at.desc())
            .limit(1)
        )
    for moment in [*await db.scalars(unread.order_by(MentorshipMessage.created_at)), now]:
        if before is None or before < moment - EMAIL_QUIET:
            return bool(moment == now)
        before = moment
    return False


async def send(
    db: AsyncSession, user: User, side: MentoringSide, link_id: uuid.UUID, body: str, notifier: Notifier
) -> MessageOut:
    # Verrou exclusif : l'heure des messages suit l'ordre d'enregistrement, et un seul avis part.
    link = await _conversation(db, user, side, link_id, lock=True)
    if link.status is not MentorshipStatus.ACTIVE:
        raise ApiError("conflict", 409, "Cet accompagnement est terminé.")
    other_id, read_at = (
        (link.learner_id, link.learner_read_at)
        if side is MentoringSide.TUTOR
        else (link.tutor_id, link.tutor_read_at)
    )
    previous = await db.scalar(
        select(func.max(MentorshipMessage.created_at)).where(
            MentorshipMessage.mentorship_id == link.id,
            MentorshipMessage.sender == side,
            MentorshipMessage.removed_by.is_(None),
        )
    )
    now = datetime.now(UTC)
    by_email = await _should_email(db, link, side, read_at, now)
    message = MentorshipMessage(id=new_id(), mentorship_id=link.id, sender=side, body=body, created_at=now)
    db.add(message)
    await db.flush()
    # Un seul avis tant que l'autre n'a pas lu, sans le texte du message.
    if by_email or previous is None or (read_at is not None and previous <= read_at):
        await notifier.send(
            await db.get_one(User, other_id),
            kind=NotificationKind.INFO,
            title=NEW_MESSAGE,
            message=f"{full_name(user)} vous a écrit.",
            link=conversation_link(_other(side), link.id),
            email="mentoring" if by_email else None,
        )
    return _out(message, side, False)


async def mark_read(
    db: AsyncSession, user: User, side: MentoringSide, link_id: uuid.UUID, message_id: uuid.UUID
) -> None:
    link = await _conversation(db, user, side, link_id, lock=True)
    message = await db.get(MentorshipMessage, message_id)
    if message is None or message.mentorship_id != link.id:
        raise not_found("Message")
    if side is MentoringSide.TUTOR:
        link.tutor_read_at = max(link.tutor_read_at or message.created_at, message.created_at)
    else:
        link.learner_read_at = max(link.learner_read_at or message.created_at, message.created_at)
    read_at = link.tutor_read_at if side is MentoringSide.TUTOR else link.learner_read_at
    unread = await db.scalar(
        select(func.count()).where(
            MentorshipMessage.mentorship_id == link.id,
            MentorshipMessage.sender == _other(side),
            MentorshipMessage.removed_by.is_(None),
            MentorshipMessage.created_at > read_at,
        )
    )
    if not unread:
        # L'avis « Nouveau message » n'a plus d'objet une fois la conversation lue.
        await db.execute(
            delete(Notification).where(
                Notification.user_id == user.id,
                Notification.title == NEW_MESSAGE,
                Notification.link == conversation_link(side, link.id),
            )
        )


async def _lock_message(
    db: AsyncSession, user: User, side: MentoringSide, message_id: uuid.UUID
) -> MentorshipMessage:
    message = await db.get(MentorshipMessage, message_id, with_for_update=True, populate_existing=True)
    if message is None:
        raise not_found("Message")
    try:
        await _conversation(db, user, side, message.mentorship_id)
    except ApiError as exc:
        raise not_found("Message") from exc
    return message


async def remove(db: AsyncSession, user: User, side: MentoringSide, message_id: uuid.UUID) -> None:
    """L'auteur supprime son message, pour les deux personnes. Idempotent."""
    message = await _lock_message(db, user, side, message_id)
    if message.sender is not side:
        raise ApiError("conflict", 409, "Vous ne pouvez supprimer que vos propres messages.")
    if message.removed_by is None:
        message.body = ""
        message.removed_by = MessageRemoval.AUTHOR


async def report(
    db: AsyncSession,
    user: User,
    side: MentoringSide,
    message_id: uuid.UUID,
    reason: str,
    notifier: Notifier,
) -> None:
    """Transmet le message reçu, et lui seul, aux administrateurs."""
    message = await _lock_message(db, user, side, message_id)
    if message.sender is side:
        raise ApiError("conflict", 409, "Vous ne pouvez pas signaler votre propre message.")
    if message.removed_by is not None:
        raise ApiError("conflict", 409, "Ce message a déjà été retiré.")
    if await db.scalar(select(MessageReport.id).where(MessageReport.message_id == message.id)):
        raise ApiError("conflict", 409, "Vous avez déjà signalé ce message.")
    db.add(MessageReport(id=new_id(), message_id=message.id, reason=reason, message_body=message.body))
    await db.flush()
    for admin in await db.scalars(
        select(User)
        .where(User.role == UserRole.ADMIN, User.status == UserStatus.ACTIVE, User.id != user.id)
        .order_by(User.id)
    ):
        await notifier.send(
            admin,
            kind=NotificationKind.WARNING,
            title="Message signalé",
            message="Un message de l'accompagnement a été signalé. Il attend votre décision.",
            link="/studio/message-reports",
        )
