"""
Markdown Sync target endpoints.
"""
import os
from typing import Annotated, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_current_user
from app.core.access import NotVisible, all_memberships_shown
from app.core.access.export import resolve_export_scope
from app.core.config import settings
from app.core.database import get_session
from app.core.logging_config import log_error, log_user_action
from app.core.time_utils import utc_now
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
from app.services.markdown_vault.cleanup import VaultCleanupError, remove_vault_files
from app.services.markdown_vault.path_security import (
    MANIFEST_DIRNAME,
    SyncPathError,
    VaultBusyError,
    acquire_vault_lock,
    release_vault_lock,
    resolve_and_validate_target_path,
    validate_relative_subpath,
)
from app.services.markdown_vault.run_control import (
    NOT_DELIVERED_MESSAGE,
    fail_undelivered_run,
    lock_target,
)
from app.tasks.sync_tasks import process_sync_run

router = APIRouter(prefix="/sync-targets", tags=["markdown-sync"])

_ACTIVE_STATUSES = (JobStatus.PENDING, JobStatus.RUNNING)
# Fields a running sync doesn't read once it has started.
_SAFE_DURING_RUN = {"enabled", "schedule"}


def _require_sync_root() -> str:
    if not settings.sync_root:
        raise HTTPException(status_code=404, detail="Markdown Sync is not available on this instance")
    return settings.sync_root


def _other_target_paths(session: Session, *, exclude_id: Optional[UUID] = None) -> List[str]:
    query = select(SyncTarget.relative_path)
    if exclude_id is not None:
        query = query.where(col(SyncTarget.id) != exclude_id)
    return list(session.execute(query).scalars().all())


def _settings_pending_sync(session: Session, t: SyncTarget) -> bool:
    """
    Synced before, but settings that change the output were changed since:
    the last successful run recorded an older config generation. A run from
    before this was recorded says nothing, so it counts as up to date.
    """
    if t.last_success_at is None:
        return False
    result = session.execute(
        select(SyncRun.result_data)
        .where(
            col(SyncRun.sync_target_id) == t.id,
            col(SyncRun.status).in_([JobStatus.COMPLETED, JobStatus.PARTIAL]),
        )
        .order_by(col(SyncRun.completed_at).desc())
        .limit(1)
    ).scalar()
    applied = result.get("config_generation") if isinstance(result, dict) else None
    return isinstance(applied, int) and applied != t.config_generation


def _to_target_response(t: SyncTarget, session: Optional[Session] = None) -> SyncTargetResponse:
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
        deletion_mode=t.deletion_mode,
        generate_stubs=t.generate_stubs,
        generate_base=t.generate_base,
        generate_readme=t.generate_readme,
        config_generation=t.config_generation,
        settings_pending_sync=_settings_pending_sync(session, t) if session is not None else False,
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
        cancel_requested=r.cancel_requested_at is not None,
    )


def _get_owned_target(session: Session, target_id: UUID, user: User) -> SyncTarget:
    target = session.get(SyncTarget, target_id)
    # Someone else's answers like a missing one
    if not target or target.user_id != user.id:
        raise HTTPException(status_code=404, detail="Sync target not found")
    return target


async def _enqueue_run(session: Session, run: SyncRun) -> None:
    if settings.environment == "test" or os.getenv("PYTEST_CURRENT_TEST"):
        with all_memberships_shown():
            process_sync_run(str(run.id))
    elif settings.celery_broker_url:
        try:
            process_sync_run.delay(str(run.id))
        except Exception as exc:
            log_error(exc, sync_run_id=str(run.id), context="sync_run_dispatch")
            fail_undelivered_run(session, run.id)
            raise HTTPException(status_code=503, detail=NOT_DELIVERED_MESSAGE) from None
    else:
        # No worker: run it here, off the event loop so other requests go on.
        with all_memberships_shown():
            await run_in_threadpool(process_sync_run, str(run.id))


def _normalized_path(relative_path: str) -> str:
    try:
        return validate_relative_subpath(relative_path)
    except SyncPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


def _validated_journal_ids(session: Session, user: User, journal_ids: Optional[List[str]]) -> Optional[List[str]]:
    """The chosen journals, each one this account can export (its own, or a
    shared one it may export entries from)."""
    if journal_ids is None:
        return None
    try:
        ids = sorted({UUID(str(jid)) for jid in journal_ids}, key=str)
    except ValueError:
        raise HTTPException(status_code=400, detail="One of the chosen journals doesn't exist.") from None
    if ids:
        try:
            resolve_export_scope(session, user.id, [UUID(str(jid)) for jid in ids])
        except NotVisible:
            raise HTTPException(status_code=400, detail="One of the chosen journals doesn't exist.") from None
    return [str(jid) for jid in ids]


def _active_run(session: Session, target: SyncTarget) -> Optional[SyncRun]:
    return session.execute(
        select(SyncRun).where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status).in_(_ACTIVE_STATUSES),
        ).order_by(col(SyncRun.created_at).desc())
        # Always the stored status, never a copy this session read earlier.
        .execution_options(populate_existing=True)
    ).scalars().first()


def _create_run(
    session: Session, target: SyncTarget, *, trigger: SyncRunTrigger, mode: SyncRunMode
) -> SyncRun:
    lock_target(session, target)
    if not target.enabled:
        session.commit()  # keeps any stale run lock_target released
        raise HTTPException(status_code=409, detail="Markdown sync is turned off. Turn it on to sync.")
    busy = HTTPException(status_code=409, detail="A sync run is already in progress for this target")
    if _active_run(session, target) is not None:
        session.commit()
        raise busy

    run = SyncRun(
        sync_target_id=target.id,
        user_id=target.user_id,
        status=JobStatus.PENDING,
        trigger=trigger,
        mode=mode,
    )
    session.add(run)
    try:
        session.commit()
    except IntegrityError:
        # Another request or the scheduler queued one first.
        session.rollback()
        raise busy from None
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

    relative_path = _normalized_path(payload.relative_path)
    try:
        resolve_and_validate_target_path(
            sync_root, relative_path, other_target_relative_paths=_other_target_paths(session)
        )
    except SyncPathError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None

    journal_ids = _validated_journal_ids(session, current_user, payload.journal_ids)
    if payload.scope.value == "journal" and not journal_ids:
        raise HTTPException(status_code=400, detail="journal_ids required when scope is 'journal'")

    target = SyncTarget(
        user_id=current_user.id,
        relative_path=relative_path,
        enabled=payload.enabled,
        schedule=payload.schedule,
        scope=payload.scope,
        journal_ids=journal_ids,
        include_drafts=payload.include_drafts,
        include_archived=payload.include_archived,
        include_entryless=payload.include_entryless,
        media_mode=payload.media_mode,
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
    return _to_target_response(target, session)


@router.get("", response_model=List[SyncTargetResponse])
async def list_sync_targets(
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    targets = session.execute(
        select(SyncTarget).where(col(SyncTarget.user_id) == current_user.id)
    ).scalars().all()
    return [_to_target_response(t, session) for t in targets]


@router.get("/{target_id}", response_model=SyncTargetResponse)
async def get_sync_target(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    return _to_target_response(target, session)


@router.patch("/{target_id}", response_model=SyncTargetResponse)
async def update_sync_target(
    target_id: UUID,
    payload: SyncTargetUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    target = _get_owned_target(session, target_id, current_user)
    sync_root = _require_sync_root()
    # An explicit null means "leave it"; only journal_ids may be cleared.
    updates = {
        key: value
        for key, value in payload.model_dump(exclude_unset=True).items()
        if value is not None or key == "journal_ids"
    }
    if "relative_path" in updates:
        updates["relative_path"] = _normalized_path(updates["relative_path"])
    if "journal_ids" in updates:
        updates["journal_ids"] = _validated_journal_ids(session, current_user, updates["journal_ids"])

    # Held until commit, so no run starts with the old settings meanwhile.
    lock_target(session, target)
    changed = {key for key, value in updates.items() if getattr(target, key) != value}
    if changed - _SAFE_DURING_RUN and _active_run(session, target) is not None:
        session.commit()  # nothing applied yet; keeps any stale run released
        raise HTTPException(
            status_code=409,
            detail="Wait for the current sync to finish, or cancel it, before changing these settings.",
        )

    # Moving the vault: an earlier writer the reaper gave up on may still be
    # writing to the old folder, and would track its files against the new
    # one. Hold the old folder's writer lock until the move is committed.
    old_vault_lock = None
    if "relative_path" in updates and updates["relative_path"] != target.relative_path:
        old_vault_lock = _lock_old_vault(session, sync_root, target)
    try:
        if "relative_path" in updates and updates["relative_path"] != target.relative_path:
            try:
                resolve_and_validate_target_path(
                    sync_root, updates["relative_path"],
                    other_target_relative_paths=_other_target_paths(session, exclude_id=target.id),
                )
            except SyncPathError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from None
            # A re-point is a full rebuild against the new folder; old files are
            # left alone. Pointing back later takes Journiv's own files back.
            tracked = session.execute(
                select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
            ).scalars().all()
            for row in tracked:
                session.delete(row)
            target.relative_path = updates.pop("relative_path")
            # The old folder's results say nothing about the new one.
            target.last_success_at = None
            target.last_full_verify_at = None
            target.last_error = None
            target.last_error_at = None
            target.note_count = 0
            target.media_bytes = 0
        updates.pop("relative_path", None)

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
        return _to_target_response(target, session)
    finally:
        release_vault_lock(old_vault_lock)


@router.delete("/{target_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_sync_target(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    delete_files: Annotated[bool, Query()] = False,
):
    target = _get_owned_target(session, target_id, current_user)

    lock_target(session, target)
    if _active_run(session, target) is not None:
        session.commit()
        raise HTTPException(status_code=409, detail="Cannot delete a target with a sync run in progress")

    if delete_files:
        if settings.sync_root:
            try:
                remove_vault_files(session, target, settings.sync_root)
            except VaultCleanupError as exc:
                # Keep the target and its list of files, so the delete can be tried again.
                session.rollback()
                raise HTTPException(status_code=409, detail=str(exc)) from None
        elif session.execute(
            select(SyncTargetFile.id).where(col(SyncTargetFile.sync_target_id) == target.id).limit(1)
        ).first() is not None:
            # Without the sync folder the files can't be removed; keep the
            # list of them so the delete can be tried again.
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail=(
                    "Markdown sync isn't set up on this server any more, so the vault's files can't be "
                    "removed. Delete the sync and keep its files, or ask the administrator to mount the folder."
                ),
            )

    session.delete(target)
    session.commit()
    log_user_action(current_user.email, f"deleted sync target {target.id}", request_id=None)
    return None


def _lock_old_vault(session: Session, sync_root: str, target: SyncTarget) -> Optional[int]:
    """The writer lock of the folder a target is leaving, or None if it has none."""
    try:
        old_dir = resolve_and_validate_target_path(sync_root, target.relative_path)
    except SyncPathError:
        return None  # not a usable vault any more: no writer can be in it
    if not (old_dir / MANIFEST_DIRNAME).is_dir():
        return None
    try:
        return acquire_vault_lock(old_dir)
    except VaultBusyError as exc:
        session.commit()  # nothing applied yet; keeps any stale run released
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except (SyncPathError, OSError) as exc:
        # It is a vault, but whether a writer is still in it can't be told:
        # refuse rather than move from under one.
        log_error(exc, target_id=str(target.id), context="sync_target_move")
        session.commit()
        raise HTTPException(
            status_code=409,
            detail="The current vault folder can't be checked for a sync still writing to it. "
            "Check its permissions and try again.",
        ) from None


@router.post("/{target_id}/sync", response_model=SyncRunResponse, status_code=status.HTTP_202_ACCEPTED)
async def sync_now(
    target_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
):
    _require_sync_root()
    target = _get_owned_target(session, target_id, current_user)
    run = _create_run(session, target, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL)
    await _enqueue_run(session, run)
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
    await _enqueue_run(session, run)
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
    await _enqueue_run(session, run)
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
    # Same order as a worker's claim (target, then run), so the two never
    # wait on each other, and the run's status read here is current.
    lock_target(session, target)
    run = _active_run(session, target)
    not_running = HTTPException(status_code=409, detail="No sync run is currently in progress for this target")
    if run is None:
        session.commit()  # keeps a dead writer's run released by lock_target
        raise not_running

    # Conditional: a run that finished meanwhile keeps its real result. A
    # queued run is cancelled at once; a run already writing is asked to
    # stop, and keeps the folder until its worker has.
    now = utc_now()
    if run.status == JobStatus.PENDING:
        result = session.execute(
            update(SyncRun)
            .where(col(SyncRun.id) == run.id, col(SyncRun.status) == JobStatus.PENDING)
            .values(status=JobStatus.CANCELLED, completed_at=now)
            .execution_options(synchronize_session=False)
        )
    else:
        result = session.execute(
            update(SyncRun)
            .where(col(SyncRun.id) == run.id, col(SyncRun.status) == JobStatus.RUNNING)
            .values(cancel_requested_at=now)
            .execution_options(synchronize_session=False)
        )
    if getattr(result, "rowcount", 0) != 1:
        session.rollback()
        raise not_running
    # Counts as a run for the schedule, so a cancel isn't followed by a new
    # scheduled run a minute later.
    target.last_run_at = now
    session.add(target)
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

    current_run = _active_run(session, target)

    last_run = session.execute(
        select(SyncRun)
        .where(col(SyncRun.sync_target_id) == target.id)
        .order_by(col(SyncRun.created_at).desc())
    ).scalars().first()

    return SyncTargetStatusResponse(
        target=_to_target_response(target, session),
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
