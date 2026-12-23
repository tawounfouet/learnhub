"""Accompagnement, tranche 2 : rendez-vous (appointments) et rappels de la veille
(mentoring_reminders).

Révision : 0022_appointments
Précédente : 0021_mentoring
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0022_appointments"
down_revision: str | None = "0021_mentoring"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mentoring_reminders",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("local_day", sa.Date(), nullable=False),
        sa.Column(
            "sent_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name=op.f("fk_mentoring_reminders_user_id_users"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "local_day", name=op.f("pk_mentoring_reminders")),
    )
    op.create_table(
        "appointments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("mentorship_id", sa.Uuid(), nullable=False),
        sa.Column("proposed_by", sa.Enum("tutor", "learner", name="mentoring_side"), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("starts_at", postgresql.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("meeting_url", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.Enum("proposed", "confirmed", "declined", "cancelled", name="appointment_status"),
            server_default="proposed",
            nullable=False,
        ),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.CheckConstraint(
            "meeting_url IS NULL OR meeting_url LIKE 'https://%'",
            name=op.f("ck_appointments_meeting_url_https"),
        ),
        sa.CheckConstraint("char_length(title) BETWEEN 3 AND 120", name=op.f("ck_appointments_title_length")),
        sa.CheckConstraint(
            "duration_minutes BETWEEN 15 AND 180", name=op.f("ck_appointments_duration_range")
        ),
        sa.ForeignKeyConstraint(
            ["mentorship_id"],
            ["mentorships.id"],
            name=op.f("fk_appointments_mentorship_id_mentorships"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_appointments")),
    )
    op.create_index(
        op.f("ix_appointments_mentorship_id_starts_at"),
        "appointments",
        ["mentorship_id", "starts_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_appointments_status_starts_at"), "appointments", ["status", "starts_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_appointments_status_starts_at"), table_name="appointments")
    op.drop_index(op.f("ix_appointments_mentorship_id_starts_at"), table_name="appointments")
    op.drop_table("appointments")
    op.drop_table("mentoring_reminders")
    for name in ("appointment_status", "mentoring_side"):
        sa.Enum(name=name).drop(op.get_bind(), checkfirst=False)
