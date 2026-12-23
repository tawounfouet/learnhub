"""Lien tuteur-élève : proposition, acceptation, fin.

Le tuteur est un formateur, l'élève un apprenant inscrit à l'un de ses cours : aucun nouveau rôle,
aucune donnée personnelle de plus que la page « Apprenants ».
"""

import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, not_found, validation_error
from app.core.ids import new_id
from app.modules.catalog.models import Course
from app.modules.catalog.service import completed_lessons, lesson_orders, progress_fields, public_user_out
from app.modules.identity.models import User, UserRole, UserStatus
from app.modules.learning.models import Enrollment, EnrollmentStatus
from app.modules.learning.service import local_day
from app.modules.mentoring.lifecycle import cancel_upcoming
from app.modules.mentoring.models import Assignment, AssignmentStatus, Mentorship, MentorshipStatus
from app.modules.mentoring.schemas import (
    AssignmentCountsOut,
    MenteeCourseOut,
    MenteeIn,
    MenteeOut,
    MentorshipOut,
)
from app.modules.notifications.models import NotificationKind
from app.modules.notifications.service import Notifier

MAX_OPEN_LINKS = 50
# Après un refus ou une fin décidée par l'élève, le tuteur attend avant de reproposer.
COOLDOWN = timedelta(days=30)
OPEN_STATUSES = (AssignmentStatus.TODO, AssignmentStatus.CHANGES_REQUESTED)


def full_name(user: User) -> str:
    return f"{user.first_name} {user.last_name}"


def is_overdue(assignment: Assignment, learner: User, now: datetime) -> bool:
    """En retard à partir du lendemain de l'échéance, dans le fuseau de l'élève."""
    return (
        assignment.due_on is not None
        and assignment.status in OPEN_STATUSES
        and assignment.due_on < local_day(learner, now)
    )


# ---------- Tuteur ----------


async def _mentees_out(
    db: AsyncSession, tutor: User, rows: list[tuple[Mentorship, User]], now: datetime
) -> list[MenteeOut]:
    if not rows:
        return []
    enrollments: dict[uuid.UUID, list[tuple[Enrollment, Course]]] = defaultdict(list)
    for enrollment, course in (
        await db.execute(
            select(Enrollment, Course)
            .join(Course, Course.id == Enrollment.course_id)
            .where(
                Enrollment.user_id.in_([learner.id for _, learner in rows]),
                Enrollment.status == EnrollmentStatus.ACTIVE,
                Course.instructor_id == tutor.id,
            )
            .order_by(Enrollment.last_activity_at.desc(), Enrollment.id.desc())
        )
    ).all():
        enrollments[enrollment.user_id].append((enrollment, course))
    followed = [pair for pairs in enrollments.values() for pair in pairs]
    orders = await lesson_orders(db, list({course.id for _, course in followed}))
    done = await completed_lessons(db, [enrollment.id for enrollment, _ in followed])

    pending: dict[uuid.UUID, list[Assignment]] = defaultdict(list)
    for assignment in await db.scalars(
        select(Assignment).where(
            Assignment.mentorship_id.in_([link.id for link, _ in rows]),
            Assignment.status != AssignmentStatus.DONE,
        )
    ):
        pending[assignment.mentorship_id].append(assignment)

    items = []
    for link, learner in rows:
        courses = [
            MenteeCourseOut(
                id=course.id,
                slug=course.slug,
                title=course.title,
                progress=int(
                    str(
                        progress_fields(
                            enrollment, orders.get(course.id, []), done.get(enrollment.id, set())
                        )["progress"]
                    )
                ),
            )
            for enrollment, course in enrollments[learner.id]
        ]
        tasks = pending[link.id]
        items.append(
            MenteeOut(
                id=link.id,
                learner=public_user_out(learner),
                goal=link.goal,
                status=link.status,
                created_at=link.created_at,
                accepted_at=link.accepted_at,
                courses=courses,
                last_activity_at=max((e.last_activity_at for e, _ in enrollments[learner.id]), default=None),
                assignments=AssignmentCountsOut(
                    open=sum(a.status in OPEN_STATUSES for a in tasks),
                    to_review=sum(a.status is AssignmentStatus.SUBMITTED for a in tasks),
                    overdue=sum(is_overdue(a, learner, now) for a in tasks),
                ),
            )
        )
    return items


async def list_mentees(db: AsyncSession, tutor: User) -> list[MenteeOut]:
    """Liens ouverts (au plus `MAX_OPEN_LINKS`), dans l'ordre alphabétique des élèves."""
    rows = (
        await db.execute(
            select(Mentorship, User)
            .join(User, User.id == Mentorship.learner_id)
            .where(Mentorship.tutor_id == tutor.id, Mentorship.status != MentorshipStatus.ENDED)
            .order_by(func.lower(User.last_name), func.lower(User.first_name), Mentorship.id)
        )
    ).all()
    return await _mentees_out(db, tutor, [(link, learner) for link, learner in rows], datetime.now(UTC))


async def propose(db: AsyncSession, tutor: User, body: MenteeIn, notifier: Notifier) -> MenteeOut:
    now = datetime.now(UTC)
    # Verrou des deux comptes, relus : ni deux propositions simultanées, ni un changement de rôle ou
    # une suppression de compte entre le contrôle et la création.
    people = {
        user.id: user
        for user in await db.scalars(
            select(User)
            .where(User.id.in_([tutor.id, body.learner_id]))
            .order_by(User.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    if tutor.role not in (UserRole.INSTRUCTOR, UserRole.ADMIN):
        raise ApiError("forbidden", 403, "Votre rôle ne permet pas cette action.")
    learner = people.get(body.learner_id)
    enrolled = await db.scalar(
        select(
            exists().where(
                Enrollment.user_id == body.learner_id,
                Enrollment.status == EnrollmentStatus.ACTIVE,
                Enrollment.course_id == Course.id,
                Course.instructor_id == tutor.id,
            )
        )
    )
    if (
        learner is None
        or not enrolled
        or learner.role is not UserRole.LEARNER
        or learner.status is not UserStatus.ACTIVE
        or learner.anonymized_at is not None
    ):
        raise not_found("Apprenant")

    links = list(
        await db.scalars(
            select(Mentorship).where(Mentorship.tutor_id == tutor.id, Mentorship.learner_id == learner.id)
        )
    )
    if any(link.status is not MentorshipStatus.ENDED for link in links):
        raise ApiError("conflict", 409, "Un accompagnement est déjà proposé ou en cours avec cet élève.")
    if any(
        link.ended_by == learner.id and link.ended_at is not None and link.ended_at > now - COOLDOWN
        for link in links
    ):
        raise ApiError(
            "conflict",
            409,
            f"Cet élève a refusé ou arrêté l'accompagnement il y a moins de {COOLDOWN.days} jours.",
        )
    opened = await db.scalar(
        select(func.count()).where(
            Mentorship.tutor_id == tutor.id, Mentorship.status != MentorshipStatus.ENDED
        )
    )
    if (opened or 0) >= MAX_OPEN_LINKS:
        raise ApiError("conflict", 409, f"Vous accompagnez déjà {MAX_OPEN_LINKS} élèves, le maximum.")

    link = Mentorship(
        id=new_id(),
        tutor_id=tutor.id,
        learner_id=learner.id,
        status=MentorshipStatus.PENDING,
        goal=body.goal,
        created_at=now,
    )
    db.add(link)
    await db.flush()
    await notifier.send(
        learner,
        kind=NotificationKind.INFO,
        title="Proposition d'accompagnement",
        message=f"{full_name(tutor)} vous propose un accompagnement. Vous pouvez accepter ou refuser.",
        link="/mentoring",
        email="mentoring",
    )
    [out] = await _mentees_out(db, tutor, [(link, learner)], now)
    return out


async def end_as_tutor(db: AsyncSession, tutor: User, link_id: uuid.UUID, notifier: Notifier) -> None:
    """Met fin au lien, ou retire une proposition (sans notification : rien n'avait commencé)."""
    link = await _lock_link(db, link_id)
    if link is None or link.tutor_id != tutor.id:
        raise not_found("Accompagnement")
    was_active = link.status is MentorshipStatus.ACTIVE
    if not await _end(db, link, tutor) or not was_active:
        return
    learner = await db.get_one(User, link.learner_id)
    await notifier.send(
        learner,
        kind=NotificationKind.INFO,
        title="Accompagnement terminé",
        message=f"{full_name(tutor)} a mis fin à votre accompagnement. Vos devoirs restent consultables.",
        link="/mentoring",
    )


# ---------- Élève ----------


def _mentorship_out(link: Mentorship, tutor: User) -> MentorshipOut:
    return MentorshipOut(
        id=link.id,
        tutor=public_user_out(tutor),
        goal=link.goal,
        status=link.status,
        created_at=link.created_at,
        accepted_at=link.accepted_at,
        ended_at=link.ended_at,
    )


async def list_mentorships(db: AsyncSession, learner: User) -> list[MentorshipOut]:
    """Tous les liens de l'élève, terminés compris, du plus récent au plus ancien."""
    rows = await db.execute(
        select(Mentorship, User)
        .join(User, User.id == Mentorship.tutor_id)
        .where(Mentorship.learner_id == learner.id)
        .order_by(Mentorship.created_at.desc(), Mentorship.id.desc())
    )
    return [_mentorship_out(link, tutor) for link, tutor in rows.all()]


async def accept(
    db: AsyncSession, learner: User, link_id: uuid.UUID, adult_confirmed: bool, notifier: Notifier
) -> MentorshipOut:
    if not adult_confirmed:
        raise validation_error("Confirmez que vous êtes majeur pour accepter.", "adultConfirmed")
    link = await _lock_link(db, link_id)
    if link is None or link.learner_id != learner.id:
        raise not_found("Accompagnement")
    if link.status is not MentorshipStatus.PENDING:
        raise ApiError("conflict", 409, "Cette proposition a déjà été traitée.")
    link.status = MentorshipStatus.ACTIVE
    link.accepted_at = datetime.now(UTC)
    tutor = await db.get_one(User, link.tutor_id)
    await notifier.send(
        tutor,
        kind=NotificationKind.SUCCESS,
        title="Accompagnement accepté",
        message=f"{full_name(learner)} a accepté votre accompagnement.",
        link=f"/studio/mentoring/{link.id}",
    )
    return _mentorship_out(link, tutor)


async def end_as_learner(db: AsyncSession, learner: User, link_id: uuid.UUID, notifier: Notifier) -> None:
    """Refuse une proposition ou met fin au lien."""
    link = await _lock_link(db, link_id)
    if link is None or link.learner_id != learner.id:
        raise not_found("Accompagnement")
    refused = link.status is MentorshipStatus.PENDING
    if not await _end(db, link, learner):
        return
    tutor = await db.get_one(User, link.tutor_id)
    await notifier.send(
        tutor,
        kind=NotificationKind.INFO,
        title="Proposition refusée" if refused else "Accompagnement terminé",
        message=f"{full_name(learner)} "
        + ("a refusé votre accompagnement." if refused else "a mis fin à votre accompagnement."),
        link="/studio/mentoring",
    )


# ---------- Commun ----------


async def _lock_link(db: AsyncSession, link_id: uuid.UUID) -> Mentorship | None:
    return await db.get(Mentorship, link_id, with_for_update=True)


async def _end(db: AsyncSession, link: Mentorship, actor: User) -> bool:
    """Idempotent : faux si le lien était déjà terminé. Annule les rendez-vous à venir."""
    if link.status is MentorshipStatus.ENDED:
        return False
    link.status = MentorshipStatus.ENDED
    link.ended_at = datetime.now(UTC)
    link.ended_by = actor.id
    await cancel_upcoming(db, [link.id], link.ended_at)
    return True
