"""MFA : dernier pas TOTP accepté, pour refuser le rejeu d'un code.

Révision : 0020_mfa_totp_replay
Précédente : 0019_auth_hardening
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020_mfa_totp_replay"
down_revision: str | None = "0019_auth_hardening"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("mfa_last_totp_step", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "mfa_last_totp_step")
