"""Record which settings the last successful Markdown Sync used.

Revision ID: a7d3e9b1c5f2
Revises: fcf67c141cea
Create Date: 2026-12-16
"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "a7d3e9b1c5f2"
down_revision = "fcf67c141cea"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("sync_targets") as batch_op:
        batch_op.add_column(sa.Column("synced_config_generation", sa.Integer(), nullable=True))
    # Targets synced before this column existed: assume their last success
    # used the current settings, rather than flag every one as changed.
    op.execute(
        "UPDATE sync_targets SET synced_config_generation = config_generation "
        "WHERE last_success_at IS NOT NULL"
    )


def downgrade() -> None:
    with op.batch_alter_table("sync_targets") as batch_op:
        batch_op.drop_column("synced_config_generation")
