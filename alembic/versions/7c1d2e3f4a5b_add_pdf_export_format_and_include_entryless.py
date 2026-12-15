"""Add the pdf export format and export_jobs.include_entryless.

Revision ID: 7c1d2e3f4a5b
Revises: 05c61fad22fe
Create Date: 2026-09-19
"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "7c1d2e3f4a5b"
down_revision = "05c61fad22fe"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # SQLite stores the enum as a plain VARCHAR sized for its longest
        # value ("markdown_vault"), which already fits "pdf".
        op.execute("ALTER TYPE export_format_enum ADD VALUE IF NOT EXISTS 'pdf'")

    op.add_column(
        "export_jobs",
        sa.Column(
            "include_entryless",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("export_jobs", "include_entryless")
    # Postgres cannot drop a single enum value without recreating the type;
    # leaving 'pdf' in export_format_enum is harmless.
