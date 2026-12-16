"""
Markdown Sync run model.

The durable run entity: progress, cancellation, a recent-runs list, errors
and resumability, none of which `SyncTarget` alone can express. Modelled on
`ExportJob` — same lifecycle, cooperative-cancel contract and
`result_data`/`warnings` shape — plus `heartbeat_at` for stuck-run reaping,
which `ExportJob`/`ImportJob` do not have.
"""
import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import BigInteger, Column, ForeignKey, Index, text
from sqlalchemy import Enum as SAEnum
from sqlmodel import JSON, Field
from sqlmodel import Column as SQLModelColumn

from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.enums import JobStatus, SyncRunMode, SyncRunTrigger


def _enum_column(enum_cls, *, name: str, nullable: bool = False) -> Column:
    return Column(
        SAEnum(enum_cls, name=name, values_callable=lambda x: [e.value for e in x]),
        nullable=nullable,
    )


class SyncRun(BaseModel, table=True):
    """One execution of a SyncTarget: a tick, Sync now, Rebuild, or Verify."""
    __tablename__ = "sync_runs"

    sync_target_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("sync_targets.id", ondelete="CASCADE"), nullable=False, index=True)
    )
    user_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    )

    status: JobStatus = Field(
        default=JobStatus.PENDING,
        sa_column=Column(
            SAEnum(JobStatus, name="sync_run_status_enum", values_callable=lambda x: [e.value for e in x]),
            nullable=False,
            index=True,
        ),
    )
    trigger: SyncRunTrigger = Field(sa_column=_enum_column(SyncRunTrigger, name="sync_run_trigger_enum"))
    mode: SyncRunMode = Field(sa_column=_enum_column(SyncRunMode, name="sync_run_mode_enum"))

    progress: int = Field(default=0, ge=0, le=100)
    total_items: int = Field(default=0)
    processed_items: int = Field(default=0)

    notes_written: int = Field(default=0)
    notes_skipped: int = Field(default=0)
    notes_moved: int = Field(default=0)
    notes_deleted: int = Field(default=0)
    media_linked: int = Field(default=0)
    media_copied: int = Field(default=0)
    media_bytes: int = Field(default=0, sa_column=Column(BigInteger, nullable=False))

    # Refreshed every few writes; a beat task reaps a run whose
    # heartbeat has gone stale.
    heartbeat_at: Optional[datetime] = Field(default=None)
    # A cancel of a run already writing: it stays RUNNING, and keeps the
    # folder, until the worker sees this and stops.
    cancel_requested_at: Optional[datetime] = Field(default=None)

    result_data: Optional[Dict[str, Any]] = Field(default=None, sa_column=SQLModelColumn(JSON))
    warnings: Optional[List[str]] = Field(default=None, sa_column=SQLModelColumn(JSON))
    errors: Optional[List[str]] = Field(default=None, sa_column=SQLModelColumn(JSON))

    started_at: Optional[datetime] = Field(default=None)
    completed_at: Optional[datetime] = Field(default=None)

    __table_args__ = (
        # At most one queued or running run per folder: two would race each other.
        Index(
            "uq_sync_runs_one_active_per_target",
            "sync_target_id",
            unique=True,
            sqlite_where=text("status IN ('pending', 'running')"),
            postgresql_where=text("status IN ('pending', 'running')"),
        ),
    )

    def __repr__(self) -> str:
        return f"<SyncRun(id={self.id}, target={self.sync_target_id}, status={self.status})>"

    def mark_running(self) -> None:
        self.status = JobStatus.RUNNING
        self.progress = 0
        self.started_at = utc_now()
        self.heartbeat_at = utc_now()

    def heartbeat(self) -> None:
        self.heartbeat_at = utc_now()

    def update_progress(self, processed: int, total: int) -> None:
        self.processed_items = processed
        self.total_items = total
        if total > 0:
            self.progress = min(100, int((processed / total) * 100))

    def set_progress(self, percent: int) -> None:
        self.progress = max(0, min(100, percent))

    def mark_completed(self, result_data: Optional[Dict[str, Any]] = None, *, partial: bool = False) -> None:
        # A cancellation that landed while the worker was finishing wins:
        # never let a late success flip a cancelled run back to completed.
        if self.status in (JobStatus.CANCELLED, JobStatus.FAILED):
            return
        self.status = JobStatus.PARTIAL if partial else JobStatus.COMPLETED
        self.progress = 100
        self.result_data = result_data
        self.completed_at = utc_now()

    def mark_failed(self, error_message: str) -> None:
        if self.status == JobStatus.CANCELLED:
            return
        self.status = JobStatus.FAILED
        if self.errors is None:
            self.errors = []
        self.errors.append(error_message)
        self.completed_at = utc_now()

    def mark_cancelled(self) -> None:
        self.status = JobStatus.CANCELLED
        self.completed_at = utc_now()

    def add_warning(self, warning: str) -> None:
        if self.warnings is None:
            self.warnings = []
        self.warnings.append(warning)
