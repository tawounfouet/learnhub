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
    Assignment,
    AssignmentSubmission,
    Mentorship,
    MentorshipStatus,
)
from app.modules.notifications.models import Notification, NotificationKind

# Conservation après la fin du lien (docs/operations/GDPR_REGISTER.md, T8).
RETENTION = timedelta(days=365)

CLOSED_MESSAGE = (
    "Un accompagnement a pris fin automatiquement : le compte de l'autre personne a changé de rôle "
    "ou a été supprimé."
)


async def close_links(db: AsyncSession, user_id: uuid.UUID, now: datetime | None = None) -> int:
    """Ferme les liens ouverts d'un compte, tuteur ou élève, et prévient l'autre personne."""
    closed = (
        await db.execute(
            update(Mentorship)
            .where(
                or_(Mentorship.tutor_id == user_id, Mentorship.learner_id == user_id),
                Mentorship.status != MentorshipStatus.ENDED,
            )
            .values(status=MentorshipStatus.ENDED, ended_at=now or datetime.now(UTC), ended_by=None)
            .returning(Mentorship.tutor_id, Mentorship.learner_id)
        )
    ).all()
    for tutor_id, learner_id in closed:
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
    """Efface les liens terminés depuis plus de 12 mois, avec leurs devoirs et leurs rendus."""
    result = await db.execute(delete(Mentorship).where(Mentorship.ended_at < now - RETENTION))
    return int(getattr(result, "rowcount", 0) or 0)


ExportRow = tuple[Mentorship, list[tuple[Assignment, list[AssignmentSubmission]]]]


async def export_rows(db: AsyncSession, user_id: uuid.UUID) -> list[ExportRow]:
    """Liens de la personne, avec leurs devoirs et leurs rendus (droit d'accès RGPD)."""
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
    return [(link, [(a, submissions[a.id]) for a in assignments[link.id]]) for link in links]
