"""Accompagnement (docs/DATA_MODEL.md, section « Accompagnement ») : lien tuteur-élève (mentorships),
devoirs (assignments) et rendus (assignment_submissions)."""

import uuid
from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, ForeignKey, Index, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.ids import new_id
from app.core.types import pg_enum


class MentorshipStatus(StrEnum):
    PENDING = "pending"  # proposé par le tuteur, sans réponse de l'élève
    ACTIVE = "active"
    ENDED = "ended"  # refusé, retiré ou terminé


class AssignmentKind(StrEnum):
    WORK = "work"  # travail à rendre, corrigé par le tuteur
    CHECK = "check"  # simple case à cocher


class AssignmentStatus(StrEnum):
    TODO = "todo"
    SUBMITTED = "submitted"
    CHANGES_REQUESTED = "changes_requested"
    DONE = "done"


class SubmissionDecision(StrEnum):
    APPROVED = "approved"
    CHANGES_REQUESTED = "changes_requested"


class Mentorship(Base):
    """Lien entre un formateur (tuteur) et un apprenant (élève). Un seul lien ouvert par couple."""

    __tablename__ = "mentorships"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=new_id)
    tutor_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    learner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    status: Mapped[MentorshipStatus] = mapped_column(
        pg_enum(MentorshipStatus, "mentorship_status"), server_default=MentorshipStatus.PENDING.value
    )
    goal: Mapped[str] = mapped_column(Text, server_default="")
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    # Date d'acceptation : l'élève a aussi attesté être majeur à ce moment.
    accepted_at: Mapped[datetime | None]
    ended_at: Mapped[datetime | None]
    # Nul si le lien a été fermé automatiquement (changement de rôle, compte supprimé).
    ended_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))

    __table_args__ = (
        CheckConstraint("tutor_id <> learner_id", name="distinct_people"),
        CheckConstraint("char_length(goal) <= 200", name="goal_length"),
        CheckConstraint("(status = 'ended') = (ended_at IS NOT NULL)", name="ended_at_matches"),
        CheckConstraint(
            "(status <> 'active' OR accepted_at IS NOT NULL)"
            " AND (status <> 'pending' OR accepted_at IS NULL)",
            name="accepted_at_matches",
        ),
        Index(
            "uq_mentorships_open",
            "tutor_id",
            "learner_id",
            unique=True,
            postgresql_where=text("status <> 'ended'"),
        ),
        Index(None, "tutor_id", "status"),
        Index(None, "learner_id", "status"),
    )


class Assignment(Base):
    """Devoir. Le retard n'est pas stocké : il se déduit de `due_on` et du jour local de l'élève."""

    __tablename__ = "assignments"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=new_id)
    mentorship_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mentorships.id", ondelete="CASCADE"))
    # SET NULL : un devoir ne bloque jamais la suppression d'une leçon.
    course_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("courses.id", ondelete="SET NULL"), index=True
    )
    lesson_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("lessons.id", ondelete="SET NULL"), index=True
    )
    kind: Mapped[AssignmentKind] = mapped_column(pg_enum(AssignmentKind, "assignment_kind"))
    title: Mapped[str] = mapped_column(Text)
    instructions: Mapped[str] = mapped_column(Text, server_default="")
    # Jour local de l'élève, inclus.
    due_on: Mapped[date | None]
    status: Mapped[AssignmentStatus] = mapped_column(
        pg_enum(AssignmentStatus, "assignment_status"), server_default=AssignmentStatus.TODO.value
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(server_default=func.now())
    done_at: Mapped[datetime | None]

    __table_args__ = (
        CheckConstraint("char_length(title) BETWEEN 3 AND 120", name="title_length"),
        CheckConstraint("char_length(instructions) <= 5000", name="instructions_length"),
        CheckConstraint("(status = 'done') = (done_at IS NOT NULL)", name="done_at_matches"),
        CheckConstraint("kind = 'work' OR status IN ('todo', 'done')", name="check_status"),
        Index(None, "mentorship_id", "status", "due_on"),
    )


class AssignmentSubmission(Base):
    """Rendu d'un travail et sa correction. Chaque reprise ajoute une ligne : rien n'est écrasé."""

    __tablename__ = "assignment_submissions"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=new_id)
    assignment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("assignments.id", ondelete="CASCADE"), index=True
    )
    body: Mapped[str] = mapped_column(Text)
    link: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    decision: Mapped[SubmissionDecision | None] = mapped_column(
        pg_enum(SubmissionDecision, "submission_decision")
    )
    feedback: Mapped[str] = mapped_column(Text, server_default="")
    reviewed_at: Mapped[datetime | None]

    __table_args__ = (
        CheckConstraint("char_length(body) BETWEEN 1 AND 5000", name="body_length"),
        CheckConstraint("char_length(feedback) <= 5000", name="feedback_length"),
        CheckConstraint("link IS NULL OR link LIKE 'https://%'", name="link_https"),
        CheckConstraint("(decision IS NULL) = (reviewed_at IS NULL)", name="reviewed_at_matches"),
        CheckConstraint(
            "decision IS DISTINCT FROM 'changes_requested' OR feedback <> ''", name="changes_need_feedback"
        ),
        # Un seul rendu en attente de correction par devoir.
        Index(
            "uq_assignment_submissions_pending",
            "assignment_id",
            unique=True,
            postgresql_where=text("reviewed_at IS NULL"),
        ),
    )
