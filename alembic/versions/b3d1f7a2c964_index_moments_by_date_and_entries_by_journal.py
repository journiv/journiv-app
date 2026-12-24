"""Index moments by date and entries by journal, for shared journals.

A timeline with other people's moments can't use the (user_id, date)
indexes. Additive only, no data changes.

Revision ID: b3d1f7a2c964
Revises: 79e5ca9a3e10
Create Date: 2026-12-21
"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "b3d1f7a2c964"
down_revision = "79e5ca9a3e10"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("idx_moment_logged_at_utc", "moment", ["logged_at_utc", "id"])
    op.create_index("idx_moment_logged_date_tz", "moment", ["logged_date_tz", "logged_at_utc"])
    op.create_index("idx_entry_journal_id", "entry", ["journal_id"])


def downgrade() -> None:
    op.drop_index("idx_entry_journal_id", table_name="entry")
    op.drop_index("idx_moment_logged_date_tz", table_name="moment")
    op.drop_index("idx_moment_logged_at_utc", table_name="moment")
