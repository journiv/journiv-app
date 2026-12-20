"""add user temperature unit preference

Revision ID: a1b2c3d4e5f7
Revises: fcf67c141cea
Create Date: 2026-12-20
"""

import sqlalchemy as sa

from alembic import op


revision = "a1b2c3d4e5f7"
down_revision = "fcf67c141cea"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.add_column(
            sa.Column(
                "temperature_unit",
                sa.String(length=20),
                nullable=False,
                server_default="celsius",
            )
        )
        batch_op.create_check_constraint(
            "check_temperature_unit_valid",
            "temperature_unit IN ('celsius', 'fahrenheit')",
        )


def downgrade() -> None:
    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.drop_constraint("check_temperature_unit_valid", type_="check")
        batch_op.drop_column("temperature_unit")
