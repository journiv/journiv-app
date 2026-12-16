"""
DTOs for Markdown Sync targets and runs.
"""
from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field

from app.models.enums import (
    ExportType,
    JobStatus,
    SyncDeletionMode,
    SyncMediaMode,
    SyncRunMode,
    SyncRunTrigger,
    SyncSchedule,
    SyncTargetType,
)


class SyncTargetCreateRequest(BaseModel):
    """Maps to: SyncTarget model (app/models/sync_target.py)."""
    relative_path: str = Field(..., min_length=1, max_length=500)
    enabled: bool = True
    schedule: SyncSchedule = SyncSchedule.MANUAL
    scope: ExportType = ExportType.FULL
    journal_ids: Optional[List[str]] = None
    include_drafts: bool = True
    include_archived: bool = True
    include_entryless: bool = True
    media_mode: SyncMediaMode = SyncMediaMode.COPY
    deletion_mode: SyncDeletionMode = SyncDeletionMode.DELETE
    generate_stubs: bool = True
    generate_base: bool = True
    generate_readme: bool = True


class SyncTargetUpdateRequest(BaseModel):
    """All fields optional: only the fields present are changed."""
    relative_path: Optional[str] = Field(None, min_length=1, max_length=500)
    enabled: Optional[bool] = None
    schedule: Optional[SyncSchedule] = None
    scope: Optional[ExportType] = None
    journal_ids: Optional[List[str]] = None
    include_drafts: Optional[bool] = None
    include_archived: Optional[bool] = None
    include_entryless: Optional[bool] = None
    media_mode: Optional[SyncMediaMode] = None
    deletion_mode: Optional[SyncDeletionMode] = None
    generate_stubs: Optional[bool] = None
    generate_base: Optional[bool] = None
    generate_readme: Optional[bool] = None


class SyncTargetResponse(BaseModel):
    id: str
    type: SyncTargetType
    enabled: bool
    relative_path: str
    schedule: SyncSchedule
    scope: ExportType
    journal_ids: Optional[List[str]] = None
    include_drafts: bool
    include_archived: bool
    include_entryless: bool
    media_mode: SyncMediaMode
    deletion_mode: SyncDeletionMode
    generate_stubs: bool
    generate_base: bool
    generate_readme: bool
    config_generation: int
    settings_pending_sync: bool = False
    last_full_verify_at: Optional[datetime] = None
    last_run_at: Optional[datetime] = None
    last_success_at: Optional[datetime] = None
    last_error: Optional[str] = None
    last_error_at: Optional[datetime] = None
    note_count: int
    media_bytes: int
    created_at: datetime
    updated_at: datetime


class SyncRunResponse(BaseModel):
    id: str
    sync_target_id: str
    status: JobStatus
    trigger: SyncRunTrigger
    mode: SyncRunMode
    progress: int = Field(..., ge=0, le=100)
    total_items: int
    processed_items: int
    notes_written: int
    notes_skipped: int
    notes_moved: int
    notes_deleted: int
    media_linked: int
    media_copied: int
    media_bytes: int
    result_data: Optional[Dict[str, Any]] = None
    warnings: Optional[List[str]] = None
    errors: Optional[List[str]] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: datetime
    # Cancelled while writing; the run ends as cancelled once the worker stops.
    cancel_requested: bool = False


class SyncTargetStatusResponse(BaseModel):
    target: SyncTargetResponse
    current_run: Optional[SyncRunResponse] = None
    last_run: Optional[SyncRunResponse] = None


class SyncRunListResponse(BaseModel):
    items: List[SyncRunResponse]
