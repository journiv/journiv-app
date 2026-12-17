"""Add export_format to export_jobs.

Revision ID: 05c61fad22fe
Revises: b4d6f8a0c2e3
Create Date: 2026-09-12
"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "05c61fad22fe"
down_revision = "b4d6f8a0c2e3"
branch_labels = None
depends_on = None

export_format_enum = sa.Enum("journiv", "markdown_vault", name="export_format_enum")


def upgrade() -> None:
    bind = op.get_bind()
    export_format_enum.create(bind, checkfirst=True)
    op.add_column(
        "export_jobs",
        sa.Column(
            "export_format",
            export_format_enum,
            nullable=False,
            server_default="journiv",
        ),
    )


def downgrade() -> None:
    op.drop_column("export_jobs", "export_format")
    export_format_enum.drop(op.get_bind(), checkfirst=True)
