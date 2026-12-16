"""
Markdown Sync target model.

One row per user per target type. This is configuration; the sync *state*
lives in `SyncTargetFile`, and run history in `SyncRun` — never here.
"""
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import BigInteger, Column, ForeignKey
from sqlalchemy import Enum as SAEnum
from sqlmodel import JSON, Field, UniqueConstraint
from sqlmodel import Column as SQLModelColumn

from app.models.base import BaseModel
from app.models.enums import (
    ExportType,
    SyncDeletionMode,
    SyncMediaMode,
    SyncSchedule,
    SyncTargetType,
)


def _enum_column(enum_cls, *, name: str, default: str) -> Column:
    return Column(
        SAEnum(enum_cls, name=name, values_callable=lambda x: [e.value for e in x]),
        nullable=False,
        server_default=default,
    )


class SyncTarget(BaseModel, table=True):
    """A user's continuous Markdown Sync destination and its configuration."""
    __tablename__ = "sync_targets"

    user_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    )
    type: SyncTargetType = Field(
        default=SyncTargetType.FILESYSTEM,
        sa_column=_enum_column(SyncTargetType, name="sync_target_type_enum", default=SyncTargetType.FILESYSTEM.value),
    )
    enabled: bool = Field(default=False, nullable=False)

    # Destination, under JOURNIV_SYNC_ROOT — never absolute, re-validated on every write.
    relative_path: str = Field(nullable=False)

    schedule: SyncSchedule = Field(
        default=SyncSchedule.MANUAL,
        sa_column=_enum_column(SyncSchedule, name="sync_schedule_enum", default=SyncSchedule.MANUAL.value),
    )

    # Scope — reuses ExportType (full | journal) semantics.
    scope: ExportType = Field(
        default=ExportType.FULL,
        sa_column=_enum_column(ExportType, name="sync_scope_enum", default=ExportType.FULL.value),
    )
    journal_ids: Optional[List[str]] = Field(default=None, sa_column=SQLModelColumn(JSON))
    include_drafts: bool = Field(default=True, nullable=False)
    include_archived: bool = Field(default=True, nullable=False)
    include_entryless: bool = Field(default=True, nullable=False)

    media_mode: SyncMediaMode = Field(
        default=SyncMediaMode.COPY,
        sa_column=_enum_column(SyncMediaMode, name="sync_media_mode_enum", default=SyncMediaMode.COPY.value),
    )

    deletion_mode: SyncDeletionMode = Field(
        default=SyncDeletionMode.DELETE,
        sa_column=_enum_column(SyncDeletionMode, name="sync_deletion_mode_enum", default=SyncDeletionMode.DELETE.value),
    )

    generate_stubs: bool = Field(default=True, nullable=False)
    generate_base: bool = Field(default=True, nullable=False)
    generate_readme: bool = Field(default=True, nullable=False)

    # Bumped on any output-affecting config change; invalidates every fingerprint.
    config_generation: int = Field(default=0, nullable=False)
    # The config_generation the last successful run applied; behind
    # config_generation when settings changed since.
    synced_config_generation: Optional[int] = Field(default=None)

    last_full_verify_at: Optional[datetime] = Field(default=None)
    last_run_at: Optional[datetime] = Field(default=None)
    last_success_at: Optional[datetime] = Field(default=None)
    last_error: Optional[str] = Field(default=None)
    last_error_at: Optional[datetime] = Field(default=None)

    note_count: int = Field(default=0, nullable=False)
    media_bytes: int = Field(default=0, sa_column=Column(BigInteger, nullable=False))

    __table_args__ = (
        UniqueConstraint("user_id", "type", name="uq_sync_target_user_type"),
    )

    def bump_config_generation(self) -> None:
        self.config_generation += 1

    def mark_run_succeeded(self, *, at: datetime) -> None:
        self.last_run_at = at
        self.last_success_at = at
        # Output-affecting settings can't change during a run, so this is
        # the generation the run used.
        self.synced_config_generation = self.config_generation
        self.last_error = None
        self.last_error_at = None

    @property
    def settings_pending_sync(self) -> bool:
        """Synced before, but settings that change the output were changed since."""
        return (
            self.last_success_at is not None
            and self.synced_config_generation is not None
            and self.synced_config_generation != self.config_generation
        )

    def mark_run_failed(self, *, at: datetime, error: str) -> None:
        self.last_run_at = at
        self.last_error = error
        self.last_error_at = at

    def to_config_snapshot(self) -> Dict[str, Any]:
        """
        The subset of fields whose change must bump `config_generation`.
        `deletion_mode`, `schedule`, `enabled` and `relative_path` are
        deliberately excluded: each has its own, different invalidation rule.
        """
        return {
            "scope": self.scope.value,
            "journal_ids": sorted(self.journal_ids) if self.journal_ids else None,
            "include_drafts": self.include_drafts,
            "include_archived": self.include_archived,
            "include_entryless": self.include_entryless,
            "media_mode": self.media_mode.value,
            "generate_stubs": self.generate_stubs,
            "generate_base": self.generate_base,
            "generate_readme": self.generate_readme,
        }
