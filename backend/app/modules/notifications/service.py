"""Notifications (R14) : toujours in-app ; par e-mail seulement si la préférence l'autorise.

Les e-mails passent par l'outbox durable, dans la transaction de l'action métier : une action
annulée n'envoie rien. La file des tâches accélère l'envoi après la validation.
"""

import base64
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import DbSession
from app.core.errors import ApiError, not_found
from app.core.mail import Mail, Mailer, get_mailer
from app.core.tasks import TaskQueue, Tasks
from app.modules.identity.models import DEFAULT_PREFERENCES, User, UserStatus
from app.modules.notifications.models import Notification, NotificationKind
from app.modules.notifications.outbox import enqueue_mail, process_outbox_batch
from app.modules.notifications.schemas import NotificationOut, NotificationPage


def utcnow() -> datetime:
    return datetime.now(UTC)


PAGE_SIZE = 50
EMAIL_TTL_SECONDS = 3 * 24 * 3600
MESSAGE_MAX = 300
# Préférences et libellés affichés au pied des e-mails (« pourquoi je reçois ceci »).
EMAIL_PREFERENCES = {
    "courseUpdates": "Mises à jour des cours",
    "learningReminders": "Rappels d'apprentissage",
    "mentoring": "Accompagnement",
}


def wants_email(user: User, preference: str) -> bool:
    """R14 : l'e-mail suit la préférence ; jamais pour un compte suspendu, anonymisé ou non vérifié."""
    prefs = {**DEFAULT_PREFERENCES, **(user.preferences or {})}
    return (
        bool(prefs.get(preference))
        and user.email_verified_at is not None
        and user.status is UserStatus.ACTIVE
        and user.anonymized_at is None
    )


class Notifier:
    """Point d'entrée unique des notifications d'une requête."""

    def __init__(self, db: AsyncSession, tasks: TaskQueue, mailer: Mailer) -> None:
        self.db = db
        self.tasks = tasks
        self.mailer = mailer

    async def send(
        self,
        user: User,
        *,
        kind: NotificationKind,
        title: str,
        message: str,
        link: str | None = None,
        email: str | None = None,
        email_body: str | None = None,
    ) -> Notification:
        """Crée la notification in-app ; `email` (une clé de préférence) ajoute l'e-mail si autorisé.

        `email_body` remplace le message dans l'e-mail (texte complet, quand la notification l'abrège)."""
        if len(message) > MESSAGE_MAX:
            message = message[: MESSAGE_MAX - 1] + "…"
        notification = Notification(user_id=user.id, kind=kind, title=title, message=message, link=link)
        self.db.add(notification)
        await self.db.flush()
        if email is not None and wants_email(user, email):
            event_id = await enqueue_mail(
                self.db,
                notification_mail(user, notification, email, body=email_body),
                ttl_seconds=EMAIL_TTL_SECONDS,
            )
            self.tasks.enqueue(process_outbox_batch, self.mailer, only_id=event_id)
        return notification


def notification_mail(
    user: User, notification: Notification, preference: str, *, body: str | None = None
) -> Mail:
    front = get_settings().frontend_url.rstrip("/")
    parts = [f"Bonjour {user.first_name},", body or notification.message]
    if notification.link:
        parts.append(f"{front}{notification.link}")
    parts.append(
        f"Vous recevez cet e-mail car l'option « {EMAIL_PREFERENCES.get(preference, preference)} » "
        f"est activée. Pour la désactiver : {front}/settings"
    )
    return Mail(
        to=user.email,
        subject=notification.title,
        text="\n\n".join(parts),
        tag=f"notification-{preference}",
        action_label="Ouvrir LearnHub",
        key=f"notification:{notification.id}",
    )


async def get_notifier(
    db: DbSession, tasks: Tasks, mailer: Annotated[Mailer, Depends(get_mailer)]
) -> Notifier:
    return Notifier(db, tasks, mailer)


NotifierDep = Annotated[Notifier, Depends(get_notifier)]


# ---------- Lecture ----------


def _encode(created_at: datetime, notification_id: uuid.UUID) -> str:
    raw = json.dumps([created_at.isoformat(), str(notification_id)]).encode()
    return base64.urlsafe_b64encode(raw).decode()


def _decode(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        created_at, notification_id = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        return datetime.fromisoformat(created_at), uuid.UUID(notification_id)
    except (ValueError, TypeError) as exc:
        raise ApiError("validation_error", 422, "Curseur invalide.") from exc


def _out(n: Notification) -> NotificationOut:
    return NotificationOut(
        id=n.id,
        kind=n.kind.value,
        title=n.title,
        message=n.message,
        link=n.link,
        created_at=n.created_at,
        read=n.read_at is not None,
    )


async def list_notifications(db: AsyncSession, user: User, cursor: str | None) -> NotificationPage:
    """Les plus récentes d'abord ; `unreadCount` porte sur toutes les notifications non lues."""
    stmt = select(Notification).where(Notification.user_id == user.id)
    if cursor:
        created_at, notification_id = _decode(cursor)
        stmt = stmt.where(
            (Notification.created_at < created_at)
            | ((Notification.created_at == created_at) & (Notification.id < notification_id))
        )
    rows = list(
        await db.scalars(
            stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(PAGE_SIZE + 1)
        )
    )
    unread = await db.scalar(
        select(func.count()).where(Notification.user_id == user.id, Notification.read_at.is_(None))
    )
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    return NotificationPage(
        items=[_out(n) for n in rows],
        next_cursor=_encode(rows[-1].created_at, rows[-1].id) if more else None,
        unread_count=unread or 0,
    )


async def mark_read(db: AsyncSession, user: User, notification_id: uuid.UUID) -> None:
    notification = await db.get(Notification, notification_id)
    if notification is None or notification.user_id != user.id:
        raise not_found("Notification")
    if notification.read_at is None:
        notification.read_at = utcnow()


async def mark_all_read(db: AsyncSession, user: User) -> None:
    await db.execute(
        update(Notification)
        .where(Notification.user_id == user.id, Notification.read_at.is_(None))
        .values(read_at=utcnow())
    )


async def purge_old(db: AsyncSession, now: datetime | None = None) -> int:
    """Supprime les notifications lues depuis plus de 6 mois (tâche périodique du worker)."""
    limit = (now or utcnow()) - timedelta(days=183)
    result = await db.execute(
        delete(Notification).where(Notification.read_at.is_not(None), Notification.read_at < limit)
    )
    return int(getattr(result, "rowcount", 0) or 0)
