"""Add journal sharing: memberships, activity log and sharing columns.

Additive only, no data changes: no journal has members yet. The new
columns on ``journal`` and ``entry`` have no foreign key, so SQLite adds
them with a plain ADD COLUMN instead of rebuilding either table.

Revision ID: 79e5ca9a3e10
Revises: 4cdb32098ee3
Create Date: 2026-12-21
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision = "79e5ca9a3e10"
down_revision = "4cdb32098ee3"
branch_labels = None
depends_on = None

_CURRENT = "status IN ('invited', 'active')"


def _json_type():
    return postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite")


def upgrade() -> None:
    op.create_table(
        "journal_membership",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("journal_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("invited_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("invited_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_favorite", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("is_archived", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("position", sa.Integer(), nullable=True),
        sa.Column(
            "include_in_timeline", sa.Boolean(), nullable=False, server_default=sa.true()
        ),
        sa.ForeignKeyConstraint(["journal_id"], ["journal.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["invited_by_user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "role IN ('co_owner', 'writer', 'viewer')",
            name="check_journal_membership_role",
        ),
        sa.CheckConstraint(
            "status IN ('invited', 'active', 'declined', 'cancelled', 'left', 'removed')",
            name="check_journal_membership_status",
        ),
    )
    op.create_index(
        "uq_journal_membership_current",
        "journal_membership",
        ["journal_id", "user_id"],
        unique=True,
        sqlite_where=sa.text(_CURRENT),
        postgresql_where=sa.text(_CURRENT),
    )
    op.create_index(
        "idx_journal_membership_user_status", "journal_membership", ["user_id", "status"]
    )
    op.create_index(
        "idx_journal_membership_journal_status",
        "journal_membership",
        ["journal_id", "status"],
    )

    op.create_table(
        "journal_activity",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("journal_id", sa.Uuid(), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(length=48), nullable=False),
        sa.Column("target_user_id", sa.Uuid(), nullable=True),
        sa.Column("target_entry_id", sa.Uuid(), nullable=True),
        sa.Column("extra", _json_type(), nullable=True),
        sa.ForeignKeyConstraint(["journal_id"], ["journal.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["actor_user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_journal_activity_journal_created",
        "journal_activity",
        ["journal_id", "created_at"],
    )

    op.add_column(
        "journal",
        sa.Column("co_editing", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("journal", sa.Column("pending_owner_user_id", sa.Uuid(), nullable=True))
    op.add_column(
        "journal", sa.Column("pending_owner_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("entry", sa.Column("last_edited_by_user_id", sa.Uuid(), nullable=True))


def downgrade() -> None:
    op.drop_index("idx_journal_activity_journal_created", table_name="journal_activity")
    op.drop_table("journal_activity")
    op.drop_index("idx_journal_membership_journal_status", table_name="journal_membership")
    op.drop_index("idx_journal_membership_user_status", table_name="journal_membership")
    op.drop_index("uq_journal_membership_current", table_name="journal_membership")
    op.drop_table("journal_membership")
    # Dropping columns rebuilds these tables on SQLite; batch mode does that.
    # After the tables above, which point at journal.
    with op.batch_alter_table("entry") as batch:
        batch.drop_column("last_edited_by_user_id")
    with op.batch_alter_table("journal") as batch:
        batch.drop_column("pending_owner_at")
        batch.drop_column("pending_owner_user_id")
        batch.drop_column("co_editing")
