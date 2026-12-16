"""
Markdown Sync target endpoints.
"""
import os
import shutil
from typing import Annotated, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import Session, col, select

from app.api.dependencies import get_current_user
from app.core.config import settings
from app.core.database import get_session
from app.core.logging_config import log_error, log_user_action
from app.models.enums import JobStatus, SyncRunMode, SyncRunTrigger
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.models.sync_target_file import SyncTargetFile
from app.models.user import User
from app.schemas.sync_target import (
    SyncRunListResponse,
    SyncRunResponse,
    SyncTargetCreateRequest,
    SyncTargetResponse,
    SyncTargetStatusResponse,
    SyncTargetUpdateRequest,
)
from app.services.markdown_vault.path_security import (
    SyncPathError,
    is_contained,
    resolve_and_validate_target_path,
)
from app.tasks.sync_tasks import process_sync_run

router = APIRouter(prefix="/sync-targets", tags=["markdown-sync"])

_ACTIVE_STATUSES = (JobStatus.PENDING, JobStatus.RUNNING)


def _require_sync_root() -> str:
    if not settings.sync_root:
        raise HTTPException(status_code=404, detail="Markdown Sync is not available on this instance")
    return settings.sync_root


def _other_target_paths(session: Session, *, exclude_id: Optional[UUID] = None) -> List[str]:
    query = select(SyncTarget.relative_path)
    if exclude_id is not None:
        query = query.where(col(SyncTarget.id) != exclude_id)
    return list(session.execute(query).scalars().all())


def _to_target_response(t: SyncTarget) -> SyncTargetResponse:
    return SyncTargetResponse(
        id=str(t.id),
        type=t.type,
        enabled=t.enabled,
        relative_path=t.relative_path,
        schedule=t.schedule,
        scope=t.scope,
        journal_ids=t.journal_ids,
        include_drafts=t.include_drafts,
        include_archived=t.include_archived,
        include_entryless=t.include_entryless,
        media_mode=t.media_mode,
        include_immich_originals=t.include_immich_originals,
        deletion_mode=t.deletion_mode,
        generate_stubs=t.generate_stubs,
        generate_base=t.generate_base,
        generate_readme=t.generate_readme,
        config_generation=t.config_generation,
        last_full_verify_at=t.last_full_verify_at,
        last_run_at=t.last_run_at,
        last_success_at=t.last_success_at,
        last_error=t.last_error,
        last_error_at=t.last_error_at,
        note_count=t.note_count,
        media_bytes=t.media_bytes,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


def _to_run_response(r: SyncRun) -> SyncRunResponse:
    return SyncRunResponse(
        id=str(r.id),
        sync_target_id=str(r.sync_target_id),
        status=r.status,
        trigger=r.trigger,
        mode=r.mode,
        progress=r.progress,
        total_items=r.total_items,
        processed_items=r.processed_items,
        notes_written=r.notes_written,
        notes_skipped=r.notes_skipped,
        notes_moved=r.notes_moved,
        notes_deleted=r.notes_deleted,
        media_linked=r.media_linked,
        media_copied=r.media_copied,
        media_bytes=r.media_bytes,
        result_data=r.result_data,
        warnings=r.warnings,
        errors=r.errors,
        started_at=r.started_at,
        completed_at=r.completed_at,
        created_at=r.created_at,
    )


def _get_owned_target(session: Session, target_id: UUID, user: User) -> SyncTarget:
    target = session.get(SyncTarget, target_id)
    if not target:
        raise HTTPException(status_code=404, detail="Sync target not found")
    if target.user_id != user.id:
        raise HTTPException(status_code=403, detail="Not authorized to access this sync target")
    return target


def _enqueue_run(run: SyncRun) -> None:
    if settings.environment == "test" or os.getenv("PYTEST_CURRENT_TEST"):
        process_sync_run(str(run.id))
    elif settings.celery_broker_url:
        process_sync_run.delay(str(run.id))
    else:
        process_sync_run(str(run.id))


def _create_run(
    session: Session, target: SyncTarget, *, trigger: SyncRunTrigger, mode: SyncRunMode
) -> SyncRun:
    active = session.execute(
        select(SyncRun).where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status).in_(_ACTIVE_STATUSES),
        )
    ).scalars().first()
    if active is not None:
        raise HTTPException(status_code=409, detail="A sync run is already in progress for this target")

    run = SyncRun(
        sync_target_id=target.id,
        user_id=target.user_id,
        status=JobStatus.PENDING,
        trigger=trigger,
        mode=mode,
    )
    session.add(run)
    session.commit()
    session.refresh(run)
    return run


@router.post("", response_model=SyncTargetResponse, status_code=status.HTTP_201_CREATED)
async def create_sync_target(
    payload: SyncTargetCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """Create this account's Markdown Sync target. One per user."""
    sync_root = _require_sync_root()

    existing = session.execute(
        select(SyncTarget).where(col(SyncTarget.user_id) == current_user.id)
    ).scalars().first()
    if existing is not None:
        raise HTTPException(status_code=409, detail="A sync target already exists for this account")

    try:
        resolve_and_validate_target_path(
            sync_root, payload.relative_path, other_target_relative_paths=_other_target_paths(session)
        )
    except SyncPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None

    if payload.scope.value == "journal" and not payload.journal_ids:
        raise HTTPException(status_code=400, detail="journal_ids required when scope is 'journal'")

    target = SyncTarget(
        user_id=current_user.id,
        relative_path=payload.relative_path,
        enabled=payload.enabled,
        schedule=payload.schedule,
        scope=payload.scope,
        journal_ids=payload.journal_ids,
        include_drafts=payload.include_drafts,
        include_archived=payload.include_archived,
        include_entryless=payload.include_entryless,
        media_mode=payload.media_mode,
        include_immich_originals=payload.include_immich_originals,
        deletion_mode=payload.deletion_mode,
        generate_stubs=payload.generate_stubs,
        generate_base=payload.generate_base,
        generate_readme=payload.generate_readme,
    )
    session.add(target)
    try:
        session.commit()
    except Exception as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="A sync target already exists for this account") from exc
    session.refresh(target)

    log_user_action(current_user.email, f"created sync target {target.id}", request_id=None)
    return _to_target_response(target)


@router.get("", response_model=List[SyncTargetResponse])
async def list_sync_targets(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    targets = session.execute(
        select(SyncTarget).where(col(SyncTarget.user_id) == current_user.id)
    ).scalars().all()
    return [_to_target_response(t) for t in targets]


@router.get("/{target_id}", response_model=SyncTargetResponse)
async def get_sync_target(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    return _to_target_response(target)


@router.patch("/{target_id}", response_model=SyncTargetResponse)
async def update_sync_target(
    target_id: UUID,
    payload: SyncTargetUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    sync_root = _require_sync_root()
    updates = payload.model_dump(exclude_unset=True)

    if "relative_path" in updates and updates["relative_path"] != target.relative_path:
        try:
            resolve_and_validate_target_path(
                sync_root, updates["relative_path"],
                other_target_relative_paths=_other_target_paths(session, exclude_id=target.id),
            )
        except SyncPathError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from None
        # A re-point is a full rebuild against the new folder; old files are
        # left alone ("Configuration invalidation" — relative_path).
        tracked = session.execute(
            select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
        ).scalars().all()
        for row in tracked:
            session.delete(row)
        target.relative_path = updates.pop("relative_path")

    before = target.to_config_snapshot()
    for field, value in updates.items():
        setattr(target, field, value)
    after = target.to_config_snapshot()
    if before != after:
        target.bump_config_generation()

    if target.scope.value == "journal" and not target.journal_ids:
        raise HTTPException(status_code=400, detail="journal_ids required when scope is 'journal'")

    session.add(target)
    session.commit()
    session.refresh(target)
    log_user_action(current_user.email, f"updated sync target {target.id}", request_id=None)
    return _to_target_response(target)


@router.delete("/{target_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_sync_target(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    delete_files: Annotated[bool, Query()] = False,
):
    target = _get_owned_target(session, target_id, current_user)

    active = session.execute(
        select(SyncRun).where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status).in_(_ACTIVE_STATUSES),
        )
    ).scalars().first()
    if active is not None:
        raise HTTPException(status_code=409, detail="Cannot delete a target with a sync run in progress")

    if delete_files and settings.sync_root:
        try:
            target_dir = resolve_and_validate_target_path(settings.sync_root, target.relative_path)
            tracked = session.execute(
                select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
            ).scalars().all()
            for row in tracked:
                # Only files still inside the vault: a folder swapped for a
                # symlink must not send the delete elsewhere.
                if is_contained(target_dir, row.relative_path):
                    (target_dir / row.relative_path).unlink(missing_ok=True)
            manifest_dir = target_dir / ".journiv"
            if manifest_dir.is_dir():
                shutil.rmtree(manifest_dir, ignore_errors=True)
        except (SyncPathError, OSError) as exc:
            log_error(exc, target_id=str(target.id), context="sync_target_delete_files")

    session.delete(target)
    session.commit()
    log_user_action(current_user.email, f"deleted sync target {target.id}", request_id=None)
    return None


@router.post("/{target_id}/sync", response_model=SyncRunResponse, status_code=status.HTTP_202_ACCEPTED)
async def sync_now(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    _require_sync_root()
    target = _get_owned_target(session, target_id, current_user)
    run = _create_run(session, target, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL)
    _enqueue_run(run)
    session.refresh(run)
    log_user_action(current_user.email, f"triggered sync for target {target.id}", request_id=None)
    return _to_run_response(run)


@router.post("/{target_id}/rebuild", response_model=SyncRunResponse, status_code=status.HTTP_202_ACCEPTED)
async def rebuild_vault(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    _require_sync_root()
    target = _get_owned_target(session, target_id, current_user)
    run = _create_run(session, target, trigger=SyncRunTrigger.REBUILD, mode=SyncRunMode.FULL)
    _enqueue_run(run)
    session.refresh(run)
    log_user_action(current_user.email, f"triggered rebuild for target {target.id}", request_id=None)
    return _to_run_response(run)


@router.post("/{target_id}/verify", response_model=SyncRunResponse, status_code=status.HTTP_202_ACCEPTED)
async def verify_vault(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    """Content-hash every tracked file and re-render exactly the mismatches."""
    _require_sync_root()
    target = _get_owned_target(session, target_id, current_user)
    run = _create_run(session, target, trigger=SyncRunTrigger.VERIFY, mode=SyncRunMode.VERIFY)
    _enqueue_run(run)
    session.refresh(run)
    log_user_action(current_user.email, f"triggered verify for target {target.id}", request_id=None)
    return _to_run_response(run)


@router.post("/{target_id}/cancel", response_model=SyncRunResponse)
async def cancel_sync_run(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    run = session.execute(
        select(SyncRun).where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status).in_(_ACTIVE_STATUSES),
        ).order_by(col(SyncRun.created_at).desc())
    ).scalars().first()
    if run is None:
        raise HTTPException(status_code=409, detail="No sync run is currently in progress for this target")

    run.mark_cancelled()
    session.add(run)
    session.commit()
    session.refresh(run)
    log_user_action(current_user.email, f"cancelled sync run {run.id}", request_id=None)
    return _to_run_response(run)


@router.get("/{target_id}/status", response_model=SyncTargetStatusResponse)
async def get_sync_status(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)

    current_run = session.execute(
        select(SyncRun).where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status).in_(_ACTIVE_STATUSES),
        ).order_by(col(SyncRun.created_at).desc())
    ).scalars().first()

    last_run = session.execute(
        select(SyncRun)
        .where(col(SyncRun.sync_target_id) == target.id)
        .order_by(col(SyncRun.created_at).desc())
    ).scalars().first()

    return SyncTargetStatusResponse(
        target=_to_target_response(target),
        current_run=_to_run_response(current_run) if current_run else None,
        last_run=_to_run_response(last_run) if last_run else None,
    )


@router.get("/{target_id}/runs", response_model=SyncRunListResponse)
async def list_sync_runs(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    target = _get_owned_target(session, target_id, current_user)
    runs = session.execute(
        select(SyncRun)
        .where(col(SyncRun.sync_target_id) == target.id)
        .order_by(col(SyncRun.created_at).desc())
        .limit(limit)
    ).scalars().all()
    return SyncRunListResponse(items=[_to_run_response(r) for r in runs])


@router.get("/{target_id}/runs/{run_id}", response_model=SyncRunResponse)
async def get_sync_run(
    target_id: UUID,
    run_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    run = session.get(SyncRun, run_id)
    if not run or run.sync_target_id != target.id:
        raise HTTPException(status_code=404, detail="Sync run not found")
    return _to_run_response(run)
