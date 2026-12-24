"""Add moment.idempotency_key for retry-safe moment creation.

A plain ADD COLUMN (nullable, no default) and a unique index: no table
rebuild on SQLite. Existing moments get NULL, which the unique index allows
any number of times on SQLite and PostgreSQL.

Revision ID: 4cdb32098ee3
Revises: c4d5e6f7a8b9
Create Date: 2026-12-21
"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "4cdb32098ee3"
down_revision = "c4d5e6f7a8b9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "moment",
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
    )
    op.create_index(
        "uq_moment_user_idempotency_key",
        "moment",
        ["user_id", "idempotency_key"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_moment_user_idempotency_key", table_name="moment")
    op.drop_column("moment", "idempotency_key")
