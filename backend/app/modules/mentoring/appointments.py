"""Rendez-vous : proposition, réponse, annulation, lien de visioconférence.

Même accès que les devoirs : les deux personnes du lien, et elles seules. Le tuteur perd l'accès dès
la fin du lien ; l'élève garde l'historique en lecture. Tuteur et élève ont les mêmes droits : celui
qui n'a pas proposé répond.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.cursor import decode_cursor, encode_cursor
from app.core.errors import ApiError, not_found, validation_error
from app.core.ids import new_id
from app.modules.catalog.service import public_user_out
from app.modules.identity.models import User
from app.modules.learning.service import user_zone
from app.modules.mentoring.lifecycle import OPEN_APPOINTMENTS
from app.modules.mentoring.links import full_name
from app.modules.mentoring.models import (
    Appointment,
    AppointmentStatus,
    MentoringSide,
    Mentorship,
    MentorshipStatus,
)
from app.modules.mentoring.schemas import AppointmentIn, AppointmentOut, AppointmentPage
from app.modules.notifications.models import NotificationKind
from app.modules.notifications.service import Notifier

PAGE_SIZE = 50
MAX_UPCOMING = 20
MAX_AHEAD = timedelta(days=180)
AGENDA_LINKS = {
    MentoringSide.TUTOR: "/studio/mentoring/agenda",
    MentoringSide.LEARNER: "/mentoring/agenda",
}

Tutor = aliased(User)
Learner = aliased(User)


def when(moment: datetime, reader: User) -> str:
    """« 24/12/2026 à 14:30 », dans le fuseau de la personne qui lit."""
    return f"{moment.astimezone(user_zone(reader)):%d/%m/%Y à %H:%M}"


# ---------- Lecture ----------


def _visible(user: User, side: MentoringSide) -> Select[Appointment, User, User]:
    stmt = (
        select(Appointment, Tutor, Learner)
        .join(Mentorship, Mentorship.id == Appointment.mentorship_id)
        .join(Tutor, Tutor.id == Mentorship.tutor_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
    )
    if side is MentoringSide.LEARNER:
        return stmt.where(Mentorship.learner_id == user.id)
    return stmt.where(Mentorship.tutor_id == user.id, Mentorship.status == MentorshipStatus.ACTIVE)


def _out(appointment: Appointment, tutor: User, learner: User) -> AppointmentOut:
    return AppointmentOut(
        id=appointment.id,
        mentorship_id=appointment.mentorship_id,
        tutor=public_user_out(tutor),
        learner=public_user_out(learner),
        proposed_by=appointment.proposed_by,
        title=appointment.title,
        starts_at=appointment.starts_at,
        duration_minutes=appointment.duration_minutes,
        meeting_url=appointment.meeting_url,
        status=appointment.status,
        created_at=appointment.created_at,
    )


async def list_appointments(
    db: AsyncSession,
    user: User,
    side: MentoringSide,
    *,
    since: datetime | None,
    cursor: str | None,
) -> AppointmentPage:
    """Dans l'ordre chronologique, à partir de `since`."""
    stmt = _visible(user, side)
    if since is not None:
        stmt = stmt.where(Appointment.starts_at >= since)
    if cursor:
        moment, appointment_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(
                Appointment.starts_at > moment,
                (Appointment.starts_at == moment) & (Appointment.id > appointment_id),
            )
        )
    rows = (await db.execute(stmt.order_by(Appointment.starts_at, Appointment.id).limit(PAGE_SIZE + 1))).all()
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    return AppointmentPage(
        items=[_out(*row) for row in rows],
        next_cursor=encode_cursor(rows[-1][0].starts_at, rows[-1][0].id) if more else None,
    )


# ---------- Écriture ----------


async def _people(db: AsyncSession, link: Mentorship, side: MentoringSide) -> tuple[User, User, User]:
    """Tuteur, élève, et l'autre personne : celle à prévenir."""
    tutor = await db.get_one(User, link.tutor_id)
    learner = await db.get_one(User, link.learner_id)
    return tutor, learner, learner if side is MentoringSide.TUTOR else tutor


def _other(side: MentoringSide) -> MentoringSide:
    return MentoringSide.LEARNER if side is MentoringSide.TUTOR else MentoringSide.TUTOR


async def _lock(
    db: AsyncSession, user: User, side: MentoringSide, appointment_id: uuid.UUID
) -> tuple[Mentorship, Appointment]:
    """Lien (verrou partagé) puis rendez-vous (verrou exclusif), relus après l'attente."""
    owner = Mentorship.tutor_id if side is MentoringSide.TUTOR else Mentorship.learner_id
    link = await db.scalar(
        select(Mentorship)
        .where(
            Mentorship.id
            == select(Appointment.mentorship_id).where(Appointment.id == appointment_id).scalar_subquery(),
            owner == user.id,
        )
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if link is None or (side is MentoringSide.TUTOR and link.status is not MentorshipStatus.ACTIVE):
        raise not_found("Rendez-vous")
    if link.status is not MentorshipStatus.ACTIVE:
        raise ApiError("conflict", 409, "Cet accompagnement est terminé.")
    return link, await db.get_one(Appointment, appointment_id, with_for_update=True, populate_existing=True)


def _check_changeable(appointment: Appointment, now: datetime) -> None:
    if appointment.status not in OPEN_APPOINTMENTS:
        raise ApiError("conflict", 409, "Ce rendez-vous a été décliné ou annulé.")
    if appointment.starts_at <= now:
        raise ApiError("conflict", 409, "L'heure de ce rendez-vous est passée.")


async def propose(
    db: AsyncSession,
    user: User,
    side: MentoringSide,
    link_id: uuid.UUID,
    body: AppointmentIn,
    notifier: Notifier,
) -> AppointmentOut:
    # Verrou exclusif : le plafond tient face à deux propositions simultanées.
    link = await db.get(Mentorship, link_id, with_for_update=True, populate_existing=True)
    if (
        link is None
        or user.id != (link.tutor_id if side is MentoringSide.TUTOR else link.learner_id)
        or link.status is MentorshipStatus.ENDED
    ):
        raise not_found("Accompagnement")
    if link.status is not MentorshipStatus.ACTIVE:
        raise ApiError("conflict", 409, "L'accompagnement n'a pas encore été accepté.")
    now = datetime.now(UTC)
    if body.starts_at <= now:
        raise validation_error("Choisissez une date à venir.", "startsAt")
    if body.starts_at > now + MAX_AHEAD:
        raise validation_error("Choisissez une date dans les six prochains mois.", "startsAt")
    upcoming = await db.scalar(
        select(func.count()).where(
            Appointment.mentorship_id == link.id,
            Appointment.status.in_(OPEN_APPOINTMENTS),
            Appointment.starts_at > now,
        )
    )
    if (upcoming or 0) >= MAX_UPCOMING:
        raise ApiError("conflict", 409, f"Vous avez déjà {MAX_UPCOMING} rendez-vous à venir ensemble.")
    appointment = Appointment(
        id=new_id(),
        mentorship_id=link.id,
        proposed_by=side,
        title=body.title,
        starts_at=body.starts_at.astimezone(UTC),
        duration_minutes=body.duration_minutes,
        meeting_url=body.meeting_url,
        status=AppointmentStatus.PROPOSED,
        created_at=now,
        updated_at=now,
    )
    db.add(appointment)
    await db.flush()
    tutor, learner, other = await _people(db, link, side)
    await notifier.send(
        other,
        kind=NotificationKind.INFO,
        title="Rendez-vous proposé",
        message=f"{full_name(user)} vous propose « {body.title} » le {when(appointment.starts_at, other)}.",
        link=AGENDA_LINKS[_other(side)],
        email="mentoring",
    )
    return _out(appointment, tutor, learner)


async def answer(
    db: AsyncSession,
    user: User,
    side: MentoringSide,
    appointment_id: uuid.UUID,
    accepted: bool,
    notifier: Notifier,
) -> AppointmentOut:
    link, appointment = await _lock(db, user, side, appointment_id)
    now = datetime.now(UTC)
    _check_changeable(appointment, now)
    if appointment.proposed_by is side:
        raise ApiError("conflict", 409, "C'est à l'autre personne de répondre.")
    if appointment.status is not AppointmentStatus.PROPOSED:
        raise ApiError("conflict", 409, "Ce rendez-vous est déjà confirmé.")
    appointment.status = AppointmentStatus.CONFIRMED if accepted else AppointmentStatus.DECLINED
    appointment.updated_at = now
    tutor, learner, other = await _people(db, link, side)
    await notifier.send(
        other,
        kind=NotificationKind.SUCCESS if accepted else NotificationKind.INFO,
        title="Rendez-vous confirmé" if accepted else "Rendez-vous décliné",
        message=f"{full_name(user)} a {'confirmé' if accepted else 'décliné'} « {appointment.title} », "
        f"le {when(appointment.starts_at, other)}.",
        link=AGENDA_LINKS[_other(side)],
        email="mentoring",
    )
    return _out(appointment, tutor, learner)


async def cancel(
    db: AsyncSession, user: User, side: MentoringSide, appointment_id: uuid.UUID, notifier: Notifier
) -> AppointmentOut:
    """Retire sa proposition, ou annule un rendez-vous confirmé."""
    link, appointment = await _lock(db, user, side, appointment_id)
    now = datetime.now(UTC)
    _check_changeable(appointment, now)
    if appointment.status is AppointmentStatus.PROPOSED and appointment.proposed_by is not side:
        raise ApiError("conflict", 409, "Cette proposition attend votre réponse : vous pouvez la décliner.")
    appointment.status = AppointmentStatus.CANCELLED
    appointment.updated_at = now
    tutor, learner, other = await _people(db, link, side)
    await notifier.send(
        other,
        kind=NotificationKind.WARNING,
        title="Rendez-vous annulé",
        message=f"{full_name(user)} a annulé « {appointment.title} », "
        f"prévu le {when(appointment.starts_at, other)}.",
        link=AGENDA_LINKS[_other(side)],
        email="mentoring",
    )
    return _out(appointment, tutor, learner)


async def set_meeting_url(
    db: AsyncSession,
    user: User,
    side: MentoringSide,
    appointment_id: uuid.UUID,
    meeting_url: str | None,
    notifier: Notifier,
) -> AppointmentOut:
    """Ajoute, change ou retire le lien de visioconférence, jusqu'à la fin du rendez-vous."""
    link, appointment = await _lock(db, user, side, appointment_id)
    now = datetime.now(UTC)
    _check_changeable(appointment, now - timedelta(minutes=appointment.duration_minutes))
    tutor, learner, other = await _people(db, link, side)
    if appointment.meeting_url != meeting_url:
        appointment.meeting_url = meeting_url
        appointment.updated_at = now
        await notifier.send(
            other,
            kind=NotificationKind.INFO,
            title="Lien de visio modifié" if meeting_url else "Lien de visio retiré",
            message=f"{full_name(user)} a {'mis à jour' if meeting_url else 'retiré'} le lien de "
            f"« {appointment.title} », le {when(appointment.starts_at, other)}.",
            link=AGENDA_LINKS[_other(side)],
        )
    return _out(appointment, tutor, learner)
