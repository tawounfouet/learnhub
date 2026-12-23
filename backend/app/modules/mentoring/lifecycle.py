"""Effets de la vie d'un compte sur l'accompagnement : changement de rôle, suppression, export.

Séparé du service pour que le module Identité puisse l'importer sans cycle : ce fichier ne dépend
que des modèles.
"""

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.mentoring.models import (
    Appointment,
    AppointmentStatus,
    Assignment,
    AssignmentSubmission,
    Mentorship,
    MentorshipMessage,
    MentorshipStatus,
)
from app.modules.notifications.models import Notification, NotificationKind

# Conservation après la fin du lien (docs/operations/GDPR_REGISTER.md, T8).
RETENTION = timedelta(days=365)

OPEN_APPOINTMENTS = (AppointmentStatus.PROPOSED, AppointmentStatus.CONFIRMED)

CLOSED_MESSAGE = (
    "Un accompagnement a pris fin automatiquement : le compte de l'autre personne a changé de rôle "
    "ou a été supprimé."
)


async def cancel_upcoming(db: AsyncSession, link_ids: list[uuid.UUID], now: datetime) -> int:
    """Fin d'un accompagnement : ses rendez-vous à venir sont annulés."""
    result = await db.execute(
        update(Appointment)
        .where(
            Appointment.mentorship_id.in_(link_ids),
            Appointment.status.in_(OPEN_APPOINTMENTS),
            Appointment.starts_at > now,
        )
        .values(status=AppointmentStatus.CANCELLED, updated_at=now)
    )
    return int(getattr(result, "rowcount", 0) or 0)


async def close_links(db: AsyncSession, user_id: uuid.UUID, now: datetime | None = None) -> int:
    """Ferme les liens ouverts d'un compte, tuteur ou élève, et prévient l'autre personne."""
    now = now or datetime.now(UTC)
    closed = (
        await db.execute(
            update(Mentorship)
            .where(
                or_(Mentorship.tutor_id == user_id, Mentorship.learner_id == user_id),
                Mentorship.status != MentorshipStatus.ENDED,
            )
            .values(status=MentorshipStatus.ENDED, ended_at=now, ended_by=None)
            .returning(Mentorship.id, Mentorship.tutor_id, Mentorship.learner_id)
        )
    ).all()
    await cancel_upcoming(db, [link_id for link_id, _, _ in closed], now)
    for _, tutor_id, learner_id in closed:
        to_learner = tutor_id == user_id
        db.add(
            Notification(
                user_id=learner_id if to_learner else tutor_id,
                kind=NotificationKind.INFO,
                title="Accompagnement terminé",
                message=CLOSED_MESSAGE,
                link="/mentoring" if to_learner else "/studio/mentoring",
            )
        )
    return len(closed)


async def erase_user(db: AsyncSession, user_id: uuid.UUID, now: datetime | None = None) -> None:
    """Compte supprimé (RGPD). Élève : ses liens disparaissent avec devoirs et rendus. Tuteur : ses
    liens sont fermés et l'élève garde son travail, sous « Utilisateur supprimé »."""
    await close_links(db, user_id, now)
    await db.execute(delete(Mentorship).where(Mentorship.learner_id == user_id))


async def purge_ended(db: AsyncSession, now: datetime) -> int:
    """Efface les liens terminés depuis plus de 12 mois, avec tout ce qui s'y rattache."""
    result = await db.execute(delete(Mentorship).where(Mentorship.ended_at < now - RETENTION))
    return int(getattr(result, "rowcount", 0) or 0)


ExportRow = tuple[
    Mentorship,
    list[tuple[Assignment, list[AssignmentSubmission]]],
    list[Appointment],
    list[MentorshipMessage],
]


async def export_rows(db: AsyncSession, user_id: uuid.UUID) -> list[ExportRow]:
    """Liens de la personne, avec devoirs, rendus, rendez-vous et messages (droit d'accès RGPD)."""
    links = list(
        await db.scalars(
            select(Mentorship)
            .where(or_(Mentorship.tutor_id == user_id, Mentorship.learner_id == user_id))
            .order_by(Mentorship.created_at, Mentorship.id)
        )
    )
    if not links:
        return []
    assignments: dict[uuid.UUID, list[Assignment]] = defaultdict(list)
    for assignment in await db.scalars(
        select(Assignment)
        .where(Assignment.mentorship_id.in_([link.id for link in links]))
        .order_by(Assignment.created_at, Assignment.id)
    ):
        assignments[assignment.mentorship_id].append(assignment)
    submissions: dict[uuid.UUID, list[AssignmentSubmission]] = defaultdict(list)
    for submission in await db.scalars(
        select(AssignmentSubmission)
        .where(
            AssignmentSubmission.assignment_id.in_([a.id for group in assignments.values() for a in group])
        )
        .order_by(AssignmentSubmission.created_at, AssignmentSubmission.id)
    ):
        submissions[submission.assignment_id].append(submission)
    appointments: dict[uuid.UUID, list[Appointment]] = defaultdict(list)
    for appointment in await db.scalars(
        select(Appointment)
        .where(Appointment.mentorship_id.in_([link.id for link in links]))
        .order_by(Appointment.starts_at, Appointment.id)
    ):
        appointments[appointment.mentorship_id].append(appointment)
    messages: dict[uuid.UUID, list[MentorshipMessage]] = defaultdict(list)
    for message in await db.scalars(
        select(MentorshipMessage)
        .where(
            MentorshipMessage.mentorship_id.in_([link.id for link in links]),
            MentorshipMessage.removed_by.is_(None),
        )
        .order_by(MentorshipMessage.created_at, MentorshipMessage.id)
    ):
        messages[message.mentorship_id].append(message)
    return [
        (
            link,
            [(a, submissions[a.id]) for a in assignments[link.id]],
            appointments[link.id],
            messages[link.id],
        )
        for link in links
    ]
