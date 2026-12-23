"""Accompagnement, tranche 1 : lien tuteur-élève (mentorships), devoirs (assignments), rendus
(assignment_submissions).

Révision : 0021_mentoring
Précédente : 0020_mfa_totp_replay
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0021_mentoring"
down_revision: str | None = "0020_mfa_totp_replay"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mentorships",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("tutor_id", sa.Uuid(), nullable=False),
        sa.Column("learner_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.Enum("pending", "active", "ended", name="mentorship_status"),
            server_default="pending",
            nullable=False,
        ),
        sa.Column("goal", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("accepted_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("ended_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("ended_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "(status <> 'active' OR accepted_at IS NOT NULL)"
            " AND (status <> 'pending' OR accepted_at IS NULL)",
            name=op.f("ck_mentorships_accepted_at_matches"),
        ),
        sa.CheckConstraint(
            "(status = 'ended') = (ended_at IS NOT NULL)", name=op.f("ck_mentorships_ended_at_matches")
        ),
        sa.CheckConstraint("char_length(goal) <= 200", name=op.f("ck_mentorships_goal_length")),
        sa.CheckConstraint("tutor_id <> learner_id", name=op.f("ck_mentorships_distinct_people")),
        sa.ForeignKeyConstraint(
            ["ended_by"], ["users.id"], name=op.f("fk_mentorships_ended_by_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["learner_id"], ["users.id"], name=op.f("fk_mentorships_learner_id_users"), ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["tutor_id"], ["users.id"], name=op.f("fk_mentorships_tutor_id_users"), ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mentorships")),
    )
    op.create_index(
        op.f("ix_mentorships_learner_id_status"), "mentorships", ["learner_id", "status"], unique=False
    )
    op.create_index(
        op.f("ix_mentorships_tutor_id_status"), "mentorships", ["tutor_id", "status"], unique=False
    )
    op.create_index(
        "uq_mentorships_open",
        "mentorships",
        ["tutor_id", "learner_id"],
        unique=True,
        postgresql_where=sa.text("status <> 'ended'"),
    )
    op.create_table(
        "assignments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("mentorship_id", sa.Uuid(), nullable=False),
        sa.Column("course_id", sa.Uuid(), nullable=True),
        sa.Column("lesson_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.Enum("work", "check", name="assignment_kind"), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("instructions", sa.Text(), server_default="", nullable=False),
        sa.Column("due_on", sa.Date(), nullable=True),
        sa.Column(
            "status",
            sa.Enum("todo", "submitted", "changes_requested", "done", name="assignment_status"),
            server_default="todo",
            nullable=False,
        ),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("done_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "(status = 'done') = (done_at IS NOT NULL)", name=op.f("ck_assignments_done_at_matches")
        ),
        sa.CheckConstraint(
            "kind = 'work' OR status IN ('todo', 'done')", name=op.f("ck_assignments_check_status")
        ),
        sa.CheckConstraint(
            "char_length(instructions) <= 5000", name=op.f("ck_assignments_instructions_length")
        ),
        sa.CheckConstraint("char_length(title) BETWEEN 3 AND 120", name=op.f("ck_assignments_title_length")),
        sa.ForeignKeyConstraint(
            ["course_id"], ["courses.id"], name=op.f("fk_assignments_course_id_courses"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["lesson_id"], ["lessons.id"], name=op.f("fk_assignments_lesson_id_lessons"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["mentorship_id"],
            ["mentorships.id"],
            name=op.f("fk_assignments_mentorship_id_mentorships"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assignments")),
    )
    op.create_index(op.f("ix_assignments_course_id"), "assignments", ["course_id"], unique=False)
    op.create_index(op.f("ix_assignments_lesson_id"), "assignments", ["lesson_id"], unique=False)
    op.create_index(
        op.f("ix_assignments_mentorship_id_status_due_on"),
        "assignments",
        ["mentorship_id", "status", "due_on"],
        unique=False,
    )
    op.create_table(
        "assignment_submissions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("assignment_id", sa.Uuid(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("link", sa.Text(), nullable=True),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "decision", sa.Enum("approved", "changes_requested", name="submission_decision"), nullable=True
        ),
        sa.Column("feedback", sa.Text(), server_default="", nullable=False),
        sa.Column("reviewed_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "decision IS DISTINCT FROM 'changes_requested' OR feedback <> ''",
            name=op.f("ck_assignment_submissions_changes_need_feedback"),
        ),
        sa.CheckConstraint(
            "link IS NULL OR link LIKE 'https://%'", name=op.f("ck_assignment_submissions_link_https")
        ),
        sa.CheckConstraint(
            "(decision IS NULL) = (reviewed_at IS NULL)",
            name=op.f("ck_assignment_submissions_reviewed_at_matches"),
        ),
        sa.CheckConstraint(
            "char_length(body) BETWEEN 1 AND 5000", name=op.f("ck_assignment_submissions_body_length")
        ),
        sa.CheckConstraint(
            "char_length(feedback) <= 5000", name=op.f("ck_assignment_submissions_feedback_length")
        ),
        sa.ForeignKeyConstraint(
            ["assignment_id"],
            ["assignments.id"],
            name=op.f("fk_assignment_submissions_assignment_id_assignments"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assignment_submissions")),
    )
    op.create_index(
        op.f("ix_assignment_submissions_assignment_id"),
        "assignment_submissions",
        ["assignment_id"],
        unique=False,
    )
    op.create_index(
        "uq_assignment_submissions_pending",
        "assignment_submissions",
        ["assignment_id"],
        unique=True,
        postgresql_where=sa.text("reviewed_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "uq_assignment_submissions_pending",
        table_name="assignment_submissions",
        postgresql_where=sa.text("reviewed_at IS NULL"),
    )
    op.drop_index(op.f("ix_assignment_submissions_assignment_id"), table_name="assignment_submissions")
    op.drop_table("assignment_submissions")
    op.drop_index(op.f("ix_assignments_mentorship_id_status_due_on"), table_name="assignments")
    op.drop_index(op.f("ix_assignments_lesson_id"), table_name="assignments")
    op.drop_index(op.f("ix_assignments_course_id"), table_name="assignments")
    op.drop_table("assignments")
    op.drop_index(
        "uq_mentorships_open", table_name="mentorships", postgresql_where=sa.text("status <> 'ended'")
    )
    op.drop_index(op.f("ix_mentorships_tutor_id_status"), table_name="mentorships")
    op.drop_index(op.f("ix_mentorships_learner_id_status"), table_name="mentorships")
    op.drop_table("mentorships")
    for name in ("submission_decision", "assignment_status", "assignment_kind", "mentorship_status"):
        sa.Enum(name=name).drop(op.get_bind(), checkfirst=False)
