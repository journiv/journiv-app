"""Add Markdown Sync target, run and tracked-file tables.

Revision ID: fcf67c141cea
Revises: 7c1d2e3f4a5b
Create Date: 2026-12-15
"""

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "fcf67c141cea"
down_revision = "7c1d2e3f4a5b"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "sync_targets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "type",
            sa.Enum("filesystem", name="sync_target_type_enum"),
            server_default="filesystem",
            nullable=False,
        ),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("relative_path", sa.String(), nullable=False),
        sa.Column(
            "schedule",
            sa.Enum(
                "manual", "every_5_min", "every_15_min", "hourly", "every_6_hours", "daily",
                name="sync_schedule_enum",
            ),
            server_default="manual",
            nullable=False,
        ),
        sa.Column(
            "scope",
            sa.Enum("full", "journal", name="sync_scope_enum"),
            server_default="full",
            nullable=False,
        ),
        sa.Column("journal_ids", sa.JSON(), nullable=True),
        sa.Column("include_drafts", sa.Boolean(), nullable=False),
        sa.Column("include_archived", sa.Boolean(), nullable=False),
        sa.Column("include_entryless", sa.Boolean(), nullable=False),
        sa.Column(
            "media_mode",
            sa.Enum("copy", "link_or_copy", "none", name="sync_media_mode_enum"),
            server_default="copy",
            nullable=False,
        ),
        sa.Column("include_immich_originals", sa.Boolean(), nullable=False),
        sa.Column(
            "deletion_mode",
            sa.Enum("delete", "archive", name="sync_deletion_mode_enum"),
            server_default="delete",
            nullable=False,
        ),
        sa.Column("generate_stubs", sa.Boolean(), nullable=False),
        sa.Column("generate_base", sa.Boolean(), nullable=False),
        sa.Column("generate_readme", sa.Boolean(), nullable=False),
        sa.Column("config_generation", sa.Integer(), nullable=False),
        sa.Column("last_full_verify_at", sa.DateTime(), nullable=True),
        sa.Column("last_run_at", sa.DateTime(), nullable=True),
        sa.Column("last_success_at", sa.DateTime(), nullable=True),
        sa.Column("last_error", sa.String(), nullable=True),
        sa.Column("last_error_at", sa.DateTime(), nullable=True),
        sa.Column("note_count", sa.Integer(), nullable=False),
        sa.Column("media_bytes", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "type", name="uq_sync_target_user_type"),
    )
    op.create_index("ix_sync_targets_user_id", "sync_targets", ["user_id"], unique=False)

    op.create_table(
        "sync_runs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("sync_target_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "pending", "running", "completed", "partial", "failed", "cancelled",
                name="sync_run_status_enum",
            ),
            nullable=False,
        ),
        sa.Column(
            "trigger",
            sa.Enum("scheduled", "manual", "rebuild", "verify", "config_change", name="sync_run_trigger_enum"),
            nullable=False,
        ),
        sa.Column("mode", sa.Enum("incremental", "full", "verify", name="sync_run_mode_enum"), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("total_items", sa.Integer(), nullable=False),
        sa.Column("processed_items", sa.Integer(), nullable=False),
        sa.Column("notes_written", sa.Integer(), nullable=False),
        sa.Column("notes_skipped", sa.Integer(), nullable=False),
        sa.Column("notes_moved", sa.Integer(), nullable=False),
        sa.Column("notes_deleted", sa.Integer(), nullable=False),
        sa.Column("media_linked", sa.Integer(), nullable=False),
        sa.Column("media_copied", sa.Integer(), nullable=False),
        sa.Column("media_bytes", sa.BigInteger(), nullable=False),
        sa.Column("heartbeat_at", sa.DateTime(), nullable=True),
        sa.Column("result_data", sa.JSON(), nullable=True),
        sa.Column("warnings", sa.JSON(), nullable=True),
        sa.Column("errors", sa.JSON(), nullable=True),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("completed_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(["sync_target_id"], ["sync_targets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_sync_runs_status", "sync_runs", ["status"], unique=False)
    op.create_index("ix_sync_runs_sync_target_id", "sync_runs", ["sync_target_id"], unique=False)
    op.create_index("ix_sync_runs_user_id", "sync_runs", ["user_id"], unique=False)
    # At most one queued or running run per folder: two would race each other.
    op.create_index(
        "uq_sync_runs_one_active_per_target",
        "sync_runs",
        ["sync_target_id"],
        unique=True,
        sqlite_where=sa.text("status IN ('pending', 'running')"),
        postgresql_where=sa.text("status IN ('pending', 'running')"),
    )

    op.create_table(
        "sync_target_files",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("sync_target_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.Enum("note", "media", "stub", "base", "readme", name="sync_file_kind_enum"), nullable=False),
        sa.Column(
            "entity_kind",
            sa.Enum("moment", "media", "person", "tag", "journal", "none", name="sync_entity_kind_enum"),
            nullable=False,
        ),
        sa.Column("entity_id", sa.Uuid(), nullable=True),
        sa.Column("relative_path", sa.String(), nullable=False),
        sa.Column("content_hash", sa.String(), nullable=False),
        sa.Column("input_fingerprint", sa.String(), nullable=True),
        sa.Column("disk_size", sa.BigInteger(), nullable=True),
        sa.Column("disk_mtime_ns", sa.BigInteger(), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=False),
        sa.Column("written_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["sync_target_id"], ["sync_targets.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("sync_target_id", "relative_path", name="uq_sync_target_file_path"),
    )
    op.create_index(
        "idx_sync_target_files_entity", "sync_target_files", ["sync_target_id", "entity_kind", "entity_id"], unique=False
    )
    op.create_index("idx_sync_target_files_kind", "sync_target_files", ["sync_target_id", "kind"], unique=False)
    op.create_index("ix_sync_target_files_sync_target_id", "sync_target_files", ["sync_target_id"], unique=False)


def downgrade() -> None:
    op.drop_table("sync_target_files")
    op.drop_table("sync_runs")
    op.drop_table("sync_targets")

    bind = op.get_bind()
    for enum_name in (
        "sync_file_kind_enum",
        "sync_entity_kind_enum",
        "sync_run_mode_enum",
        "sync_run_trigger_enum",
        "sync_run_status_enum",
        "sync_deletion_mode_enum",
        "sync_media_mode_enum",
        "sync_scope_enum",
        "sync_schedule_enum",
        "sync_target_type_enum",
    ):
        sa.Enum(name=enum_name).drop(bind, checkfirst=True)
