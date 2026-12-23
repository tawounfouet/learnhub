"""Accompagnement, tranche 3 : messages (mentorship_messages), dates de lecture et signalements
(message_reports).

Révision : 0023_messages
Précédente : 0022_appointments
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0023_messages"
down_revision: str | None = "0022_appointments"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mentorships", sa.Column("tutor_read_at", postgresql.TIMESTAMP(timezone=True)))
    op.add_column("mentorships", sa.Column("learner_read_at", postgresql.TIMESTAMP(timezone=True)))
    op.create_table(
        "mentorship_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("mentorship_id", sa.Uuid(), nullable=False),
        # Type créé par la migration 0022.
        sa.Column("sender", postgresql.ENUM(name="mentoring_side", create_type=False), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("removed_by", sa.Enum("author", "moderation", name="message_removal"), nullable=True),
        sa.CheckConstraint("char_length(body) <= 2000", name=op.f("ck_mentorship_messages_body_length")),
        sa.CheckConstraint(
            "(removed_by IS NULL) = (body <> '')", name=op.f("ck_mentorship_messages_removed_is_empty")
        ),
        sa.ForeignKeyConstraint(
            ["mentorship_id"],
            ["mentorships.id"],
            name=op.f("fk_mentorship_messages_mentorship_id_mentorships"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mentorship_messages")),
    )
    op.create_index(
        op.f("ix_mentorship_messages_mentorship_id_created_at_id"),
        "mentorship_messages",
        ["mentorship_id", "created_at", "id"],
        unique=False,
    )
    op.create_table(
        "message_reports",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("message_body", sa.Text(), nullable=False),
        sa.Column(
            "created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "status",
            sa.Enum("open", "removed", "dismissed", name="report_status"),
            server_default="open",
            nullable=False,
        ),
        sa.Column("resolved_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("resolved_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "char_length(reason) BETWEEN 5 AND 500", name=op.f("ck_message_reports_reason_length")
        ),
        sa.CheckConstraint(
            "(status = 'open') = (resolved_at IS NULL)", name=op.f("ck_message_reports_resolved_at_matches")
        ),
        sa.ForeignKeyConstraint(
            ["message_id"],
            ["mentorship_messages.id"],
            name=op.f("fk_message_reports_message_id_mentorship_messages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["resolved_by"],
            ["users.id"],
            name=op.f("fk_message_reports_resolved_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_message_reports")),
        sa.UniqueConstraint("message_id", name=op.f("uq_message_reports_message_id")),
    )
    op.create_index(
        op.f("ix_message_reports_status_created_at"),
        "message_reports",
        ["status", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_message_reports_status_created_at"), table_name="message_reports")
    op.drop_table("message_reports")
    op.drop_index(
        op.f("ix_mentorship_messages_mentorship_id_created_at_id"), table_name="mentorship_messages"
    )
    op.drop_table("mentorship_messages")
    op.drop_column("mentorships", "learner_read_at")
    op.drop_column("mentorships", "tutor_read_at")
    for name in ("report_status", "message_removal"):
        sa.Enum(name=name).drop(op.get_bind(), checkfirst=False)
