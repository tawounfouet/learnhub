"""Schémas de l'accompagnement (docs/API.md, section 6)."""

import uuid
from datetime import date, datetime
from typing import Annotated

from pydantic import AwareDatetime, Field, StringConstraints

from app.modules.catalog.schemas import PublicUserOut
from app.modules.identity.schemas import CamelModel
from app.modules.mentoring.models import (
    AppointmentStatus,
    AssignmentKind,
    AssignmentStatus,
    MentoringSide,
    MentorshipStatus,
    MessageRemoval,
    SubmissionDecision,
)

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=120)]
HttpsUrl = Annotated[str, StringConstraints(pattern=r"^https://\S+$", max_length=2000)]
LongText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=5000)]


# ---------- Entrées ----------


class MenteeIn(CamelModel):
    learner_id: uuid.UUID
    goal: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""


class AcceptIn(CamelModel):
    """L'accompagnement est réservé aux adultes : l'élève l'atteste en acceptant."""

    adult_confirmed: bool = False


class AssignmentIn(CamelModel):
    kind: AssignmentKind = AssignmentKind.WORK
    title: Title
    instructions: LongText = ""
    # Jour local de l'élève, inclus ; null : pas d'échéance.
    due_on: date | None = None
    # Cours du tuteur suivi par l'élève. Une leçon seule suffit : son cours en est déduit.
    course_id: uuid.UUID | None = None
    lesson_id: uuid.UUID | None = None


class AssignmentPatch(CamelModel):
    """Champs absents : inchangés. `dueOn: null` retire l'échéance."""

    title: Title | None = None
    instructions: LongText | None = None
    due_on: date | None = None


class SubmissionIn(CamelModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5000)]
    link: HttpsUrl | None = None


class AssignmentReviewIn(CamelModel):
    decision: SubmissionDecision
    feedback: LongText = ""


class CheckIn(CamelModel):
    completed: bool


class AppointmentIn(CamelModel):
    title: Title
    starts_at: AwareDatetime
    duration_minutes: Annotated[int, Field(ge=15, le=180)] = 30
    meeting_url: HttpsUrl | None = None


class AppointmentAnswerIn(CamelModel):
    accepted: bool


class MeetingUrlIn(CamelModel):
    """`null` retire le lien."""

    meeting_url: HttpsUrl | None


class MessageIn(CamelModel):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class ReadIn(CamelModel):
    """Dernier message affiché : un message arrivé entre-temps reste non lu."""

    message_id: uuid.UUID


class ReportIn(CamelModel):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=500)]


# ---------- Sorties ----------


class MentorshipOut(CamelModel):
    """Lien vu par l'élève."""

    id: uuid.UUID
    tutor: PublicUserOut
    goal: str
    status: MentorshipStatus
    created_at: datetime
    accepted_at: datetime | None
    ended_at: datetime | None


class MenteeCourseOut(CamelModel):
    id: uuid.UUID
    slug: str
    title: str
    progress: int


class AssignmentCountsOut(CamelModel):
    open: int  # à faire ou à reprendre
    to_review: int
    overdue: int


class MenteeOut(CamelModel):
    """Lien vu par le tuteur. La progression se limite à ses propres cours."""

    id: uuid.UUID
    learner: PublicUserOut
    goal: str
    status: MentorshipStatus
    created_at: datetime
    accepted_at: datetime | None
    courses: list[MenteeCourseOut]
    last_activity_at: datetime | None
    assignments: AssignmentCountsOut


class AssignmentCourseOut(CamelModel):
    id: uuid.UUID
    slug: str
    title: str


class AssignmentLessonOut(CamelModel):
    id: uuid.UUID
    title: str


class AssignmentOut(CamelModel):
    id: uuid.UUID
    mentorship_id: uuid.UUID
    tutor: PublicUserOut
    learner: PublicUserOut
    course: AssignmentCourseOut | None
    lesson: AssignmentLessonOut | None
    kind: AssignmentKind
    title: str
    due_on: date | None
    overdue: bool
    status: AssignmentStatus
    created_at: datetime


class SubmissionOut(CamelModel):
    id: uuid.UUID
    body: str
    link: str | None
    created_at: datetime
    decision: SubmissionDecision | None
    feedback: str
    reviewed_at: datetime | None


class AssignmentDetailOut(AssignmentOut):
    instructions: str
    submissions: list[SubmissionOut]  # du plus ancien au plus récent


class AssignmentPage(CamelModel):
    items: list[AssignmentOut]
    next_cursor: str | None


class AppointmentOut(CamelModel):
    id: uuid.UUID
    mentorship_id: uuid.UUID
    tutor: PublicUserOut
    learner: PublicUserOut
    proposed_by: MentoringSide
    title: str
    starts_at: datetime
    duration_minutes: int
    meeting_url: str | None
    status: AppointmentStatus
    created_at: datetime


class AppointmentPage(CamelModel):
    items: list[AppointmentOut]
    next_cursor: str | None


class MessageOut(CamelModel):
    id: uuid.UUID
    sender: MentoringSide
    body: str  # vide si le message a été retiré
    created_at: datetime
    removed_by: MessageRemoval | None
    # Signalé par la personne qui lit. L'auteur d'un message n'est pas prévenu d'un signalement.
    reported: bool


class MessagePage(CamelModel):
    items: list[MessageOut]
    next_cursor: str | None


class ConversationOut(CamelModel):
    mentorship_id: uuid.UUID
    tutor: PublicUserOut
    learner: PublicUserOut
    status: MentorshipStatus  # `ended` : lecture seule
    unread_count: int
    last_message: MessageOut | None
