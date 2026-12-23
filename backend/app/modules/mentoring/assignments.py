"""Devoirs : assignation, rendus, corrections.

Accès : les deux personnes du lien, et elles seules. Le tuteur perd l'accès dès la fin du lien ;
l'élève garde ses devoirs en lecture. Chaque écriture verrouille le lien (partagé) puis le devoir :
la fin d'un lien et deux actions simultanées ne se croisent pas.
"""

import uuid
from datetime import UTC, date, datetime
from typing import Literal

from sqlalchemy import Select, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.cursor import decode_cursor, encode_cursor
from app.core.errors import ApiError, not_found, validation_error
from app.core.ids import new_id
from app.modules.catalog.models import Course, Lesson
from app.modules.catalog.service import public_user_out
from app.modules.identity.models import User
from app.modules.learning.models import Enrollment, EnrollmentStatus
from app.modules.learning.service import local_day
from app.modules.mentoring.links import OPEN_STATUSES, full_name, is_overdue
from app.modules.mentoring.models import (
    Assignment,
    AssignmentKind,
    AssignmentStatus,
    AssignmentSubmission,
    Mentorship,
    MentorshipStatus,
    SubmissionDecision,
)
from app.modules.mentoring.schemas import (
    AssignmentCourseOut,
    AssignmentDetailOut,
    AssignmentIn,
    AssignmentLessonOut,
    AssignmentOut,
    AssignmentPage,
    AssignmentPatch,
    AssignmentReviewIn,
    SubmissionIn,
    SubmissionOut,
)
from app.modules.notifications.models import NotificationKind
from app.modules.notifications.service import Notifier

PAGE_SIZE = 50
Side = Literal["tutor", "learner"]

Tutor = aliased(User)
Learner = aliased(User)


# ---------- Lecture ----------


def _visible(user: User, side: Side) -> Select[Assignment, User, User, Course, Lesson]:
    """Devoirs lisibles par la personne, avec tout ce que la liste affiche."""
    stmt = (
        select(Assignment, Tutor, Learner, Course, Lesson)
        .join(Mentorship, Mentorship.id == Assignment.mentorship_id)
        .join(Tutor, Tutor.id == Mentorship.tutor_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
        .outerjoin(Course, Course.id == Assignment.course_id)
        .outerjoin(Lesson, Lesson.id == Assignment.lesson_id)
    )
    if side == "learner":
        return stmt.where(Mentorship.learner_id == user.id)
    return stmt.where(Mentorship.tutor_id == user.id, Mentorship.status == MentorshipStatus.ACTIVE)


def _out(
    assignment: Assignment, tutor: User, learner: User, course: Course | None, lesson: Lesson | None
) -> AssignmentOut:
    return AssignmentOut(
        id=assignment.id,
        mentorship_id=assignment.mentorship_id,
        tutor=public_user_out(tutor),
        learner=public_user_out(learner),
        course=AssignmentCourseOut(id=course.id, slug=course.slug, title=course.title) if course else None,
        lesson=AssignmentLessonOut(id=lesson.id, title=lesson.title) if lesson else None,
        kind=assignment.kind,
        title=assignment.title,
        due_on=assignment.due_on,
        overdue=is_overdue(assignment, learner, datetime.now(UTC)),
        status=assignment.status,
        created_at=assignment.created_at,
    )


async def list_assignments(
    db: AsyncSession,
    user: User,
    side: Side,
    *,
    statuses: list[AssignmentStatus] | None,
    mentorship_id: uuid.UUID | None = None,
    cursor: str | None,
) -> AssignmentPage:
    """Les plus récents d'abord."""
    stmt = _visible(user, side)
    if statuses:
        stmt = stmt.where(Assignment.status.in_(statuses))
    if mentorship_id is not None:
        stmt = stmt.where(Assignment.mentorship_id == mentorship_id)
    if cursor:
        moment, assignment_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(
                Assignment.created_at < moment,
                (Assignment.created_at == moment) & (Assignment.id < assignment_id),
            )
        )
    rows = (
        await db.execute(
            stmt.order_by(Assignment.created_at.desc(), Assignment.id.desc()).limit(PAGE_SIZE + 1)
        )
    ).all()
    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    return AssignmentPage(
        items=[_out(*row) for row in rows],
        next_cursor=encode_cursor(rows[-1][0].created_at, rows[-1][0].id) if more else None,
    )


async def get_assignment(
    db: AsyncSession, user: User, side: Side, assignment_id: uuid.UUID
) -> AssignmentDetailOut:
    row = (await db.execute(_visible(user, side).where(Assignment.id == assignment_id))).first()
    if row is None:
        raise not_found("Devoir")
    submissions = await db.scalars(
        select(AssignmentSubmission)
        .where(AssignmentSubmission.assignment_id == assignment_id)
        .order_by(AssignmentSubmission.created_at, AssignmentSubmission.id)
    )
    return AssignmentDetailOut(
        **_out(*row).model_dump(),
        instructions=row[0].instructions,
        submissions=[
            SubmissionOut(
                id=s.id,
                body=s.body,
                link=s.link,
                created_at=s.created_at,
                decision=s.decision,
                feedback=s.feedback,
                reviewed_at=s.reviewed_at,
            )
            for s in submissions
        ],
    )


# ---------- Écriture ----------


async def _lock(
    db: AsyncSession, user: User, side: Side, assignment_id: uuid.UUID
) -> tuple[Mentorship, Assignment]:
    """Lien (verrou partagé) puis devoir (verrou exclusif), relus après l'attente."""
    owner = Mentorship.tutor_id if side == "tutor" else Mentorship.learner_id
    link = await db.scalar(
        select(Mentorship)
        .where(
            Mentorship.id
            == select(Assignment.mentorship_id).where(Assignment.id == assignment_id).scalar_subquery(),
            owner == user.id,
        )
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if link is None or (side == "tutor" and link.status is not MentorshipStatus.ACTIVE):
        raise not_found("Devoir")
    if link.status is not MentorshipStatus.ACTIVE:
        raise ApiError("conflict", 409, "Cet accompagnement est terminé : le devoir est en lecture seule.")
    assignment = await db.get(Assignment, assignment_id, with_for_update=True, populate_existing=True)
    if assignment is None:  # supprimé pendant l'attente du verrou
        raise not_found("Devoir")
    return link, assignment


def _check_due(due_on: date | None, learner: User, now: datetime) -> None:
    if due_on is not None and due_on < local_day(learner, now):
        raise validation_error("L'échéance est déjà passée.", "dueOn")


async def _target(
    db: AsyncSession, tutor: User, learner_id: uuid.UUID, body: AssignmentIn
) -> tuple[uuid.UUID | None, uuid.UUID | None]:
    """Cours et leçon liés : un cours du tuteur, où l'élève est inscrit actif."""
    course_id = body.course_id
    if body.lesson_id is not None:
        lesson = await db.get(Lesson, body.lesson_id)
        if lesson is None or (course_id is not None and lesson.course_id != course_id):
            raise validation_error("Leçon inconnue dans ce cours.", "lessonId")
        course_id = lesson.course_id
    if course_id is None:
        return None, None
    allowed = await db.scalar(
        select(
            exists().where(
                Course.id == course_id,
                Course.instructor_id == tutor.id,
                Enrollment.course_id == Course.id,
                Enrollment.user_id == learner_id,
                Enrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
    )
    if not allowed:
        raise validation_error(
            "Choisissez l'un de vos cours, suivi par cet élève.",
            "lessonId" if body.lesson_id is not None else "courseId",
        )
    return course_id, body.lesson_id


async def create(
    db: AsyncSession, tutor: User, link_id: uuid.UUID, body: AssignmentIn, notifier: Notifier
) -> AssignmentDetailOut:
    link = await db.get(Mentorship, link_id, with_for_update={"read": True})
    if link is None or link.tutor_id != tutor.id or link.status is MentorshipStatus.ENDED:
        raise not_found("Accompagnement")
    if link.status is not MentorshipStatus.ACTIVE:
        raise ApiError("conflict", 409, "L'élève n'a pas encore accepté l'accompagnement.")
    learner = await db.get_one(User, link.learner_id)
    now = datetime.now(UTC)
    _check_due(body.due_on, learner, now)
    course_id, lesson_id = await _target(db, tutor, learner.id, body)
    assignment = Assignment(
        id=new_id(),
        mentorship_id=link.id,
        course_id=course_id,
        lesson_id=lesson_id,
        kind=body.kind,
        title=body.title,
        instructions=body.instructions,
        due_on=body.due_on,
        status=AssignmentStatus.TODO,
        created_at=now,
        updated_at=now,
    )
    db.add(assignment)
    await db.flush()
    due = f" À terminer pour le {body.due_on:%d/%m/%Y}." if body.due_on else ""
    await notifier.send(
        learner,
        kind=NotificationKind.INFO,
        title="Nouveau devoir",
        message=f"{full_name(tutor)} vous a confié « {body.title} ».{due}",
        link=f"/mentoring/{assignment.id}",
        email="mentoring",
    )
    return await get_assignment(db, tutor, "tutor", assignment.id)


async def update(
    db: AsyncSession, tutor: User, assignment_id: uuid.UUID, body: AssignmentPatch
) -> AssignmentDetailOut:
    link, assignment = await _lock(db, tutor, "tutor", assignment_id)
    if assignment.status not in OPEN_STATUSES:
        raise ApiError("conflict", 409, "Un devoir rendu ou terminé ne se modifie plus.")
    now = datetime.now(UTC)
    if body.title is not None:
        assignment.title = body.title
    if body.instructions is not None:
        assignment.instructions = body.instructions
    if "due_on" in body.model_fields_set and body.due_on != assignment.due_on:
        _check_due(body.due_on, await db.get_one(User, link.learner_id), now)
        assignment.due_on = body.due_on
    assignment.updated_at = now
    await db.flush()
    return await get_assignment(db, tutor, "tutor", assignment.id)


async def remove(db: AsyncSession, tutor: User, assignment_id: uuid.UUID) -> None:
    _, assignment = await _lock(db, tutor, "tutor", assignment_id)
    submitted = await db.scalar(select(exists().where(AssignmentSubmission.assignment_id == assignment.id)))
    if submitted:
        raise ApiError("conflict", 409, "L'élève a déjà rendu un travail : ce devoir ne se supprime plus.")
    await db.delete(assignment)


async def submit(
    db: AsyncSession, learner: User, assignment_id: uuid.UUID, body: SubmissionIn, notifier: Notifier
) -> AssignmentDetailOut:
    link, assignment = await _lock(db, learner, "learner", assignment_id)
    if assignment.kind is not AssignmentKind.WORK:
        raise ApiError("conflict", 409, "Ce devoir n'attend pas de travail : cochez-le une fois terminé.")
    if assignment.status not in OPEN_STATUSES:
        raise ApiError("conflict", 409, "Ce devoir est déjà rendu ou terminé.")
    now = datetime.now(UTC)
    db.add(
        AssignmentSubmission(
            id=new_id(), assignment_id=assignment.id, body=body.body, link=body.link, created_at=now
        )
    )
    assignment.status = AssignmentStatus.SUBMITTED
    assignment.updated_at = now
    await db.flush()
    await notifier.send(
        await db.get_one(User, link.tutor_id),
        kind=NotificationKind.INFO,
        title="Travail rendu",
        message=f"{full_name(learner)} a rendu « {assignment.title} ».",
        link=f"/studio/mentoring/{link.id}",
        email="mentoring",
    )
    return await get_assignment(db, learner, "learner", assignment.id)


async def review(
    db: AsyncSession, tutor: User, assignment_id: uuid.UUID, body: AssignmentReviewIn, notifier: Notifier
) -> AssignmentDetailOut:
    approved = body.decision is SubmissionDecision.APPROVED
    if not approved and not body.feedback:
        raise validation_error("Expliquez à l'élève ce qu'il doit reprendre.", "feedback")
    link, assignment = await _lock(db, tutor, "tutor", assignment_id)
    submission = await db.scalar(
        select(AssignmentSubmission).where(
            AssignmentSubmission.assignment_id == assignment.id, AssignmentSubmission.reviewed_at.is_(None)
        )
    )
    if assignment.status is not AssignmentStatus.SUBMITTED or submission is None:
        raise ApiError("conflict", 409, "Aucun travail à corriger pour ce devoir.")
    now = datetime.now(UTC)
    submission.decision = body.decision
    submission.feedback = body.feedback
    submission.reviewed_at = now
    assignment.status = AssignmentStatus.DONE if approved else AssignmentStatus.CHANGES_REQUESTED
    assignment.done_at = now if approved else None
    assignment.updated_at = now
    await db.flush()
    await notifier.send(
        await db.get_one(User, link.learner_id),
        kind=NotificationKind.SUCCESS if approved else NotificationKind.INFO,
        title="Travail validé" if approved else "Travail à reprendre",
        message=f"{full_name(tutor)} a "
        + ("validé" if approved else "commenté")
        + f" « {assignment.title} »."
        + ("" if approved else " Une reprise est demandée."),
        link=f"/mentoring/{assignment.id}",
        email="mentoring",
    )
    return await get_assignment(db, tutor, "tutor", assignment.id)


async def set_checked(
    db: AsyncSession, learner: User, assignment_id: uuid.UUID, completed: bool
) -> AssignmentDetailOut:
    """Coche ou décoche un devoir sans rendu. Sans effet sur la leçon liée ni sur le certificat."""
    _, assignment = await _lock(db, learner, "learner", assignment_id)
    if assignment.kind is not AssignmentKind.CHECK:
        raise ApiError("conflict", 409, "Ce devoir attend un travail : rendez-le pour le terminer.")
    status = AssignmentStatus.DONE if completed else AssignmentStatus.TODO
    if assignment.status is not status:
        now = datetime.now(UTC)
        assignment.status = status
        assignment.done_at = now if completed else None
        assignment.updated_at = now
        await db.flush()
    return await get_assignment(db, learner, "learner", assignment.id)
