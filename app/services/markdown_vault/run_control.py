"""
Coordination between the Markdown Sync API and its workers: one target's
settings, deletion and run starts are serialised through its row.
"""
from datetime import timedelta
from typing import Optional
from uuid import UUID

from sqlalchemy import update
from sqlmodel import Session, col, select

from app.core.config import settings
from app.core.logging_config import log_info
from app.core.time_utils import utc_now
from app.models.enums import JobStatus
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget

NOT_DELIVERED_MESSAGE = "The sync could not be handed to a background worker. Try again."


def lock_target(session: Session, target: SyncTarget) -> None:
    """
    Make other requests and workers wait to change this target, or start a
    run of it, until commit. Writes the row without changing it, because
    SQLite ignores SELECT ... FOR UPDATE.
    """
    lock_target_row(session, target.id)
    session.refresh(target)
    # With the row held, release a run whose worker died, so the action can
    # go ahead even where no beat runs the reaper. Same order as a claim:
    # the target first, then its runs.
    reap_stale_runs_in(session, target.id)


def lock_target_row(session: Session, target_id: UUID) -> None:
    """
    The lock every writer takes first: the target row, then its runs. One
    order everywhere, so two transactions never wait on each other.
    """
    session.execute(
        update(SyncTarget)
        .where(col(SyncTarget.id) == target_id)
        .values(id=SyncTarget.id)
        .execution_options(synchronize_session=False)
    )


def fail_undelivered_run(session: Session, run_id: UUID) -> None:
    """A run no worker will get: fail it while still queued, so it doesn't block the next."""
    session.rollback()
    now = utc_now()
    run = session.get(SyncRun, run_id)
    if run is None:
        return
    target = session.get(SyncTarget, run.sync_target_id)
    if target is not None:
        lock_target_row(session, target.id)  # target before run, as everywhere
    result = session.execute(
        update(SyncRun)
        .where(col(SyncRun.id) == run_id, col(SyncRun.status) == JobStatus.PENDING)
        .values(status=JobStatus.FAILED, errors=[NOT_DELIVERED_MESSAGE], completed_at=now)
        .execution_options(synchronize_session=False)
    )
    if getattr(result, "rowcount", 0) == 1:
        # Shown on the target too, until the next sync succeeds.
        if target is not None:
            target.mark_run_failed(at=now, error=NOT_DELIVERED_MESSAGE)
            session.add(target)
    session.commit()


def reap_stale_runs_in(db: Session, target_id: Optional[UUID] = None) -> int:
    """
    Fail runs whose worker has gone quiet (no heartbeat for
    `SYNC_STALE_RUN_MINUTES`) or that never left the queue, for every target
    or one. The beat task calls it for all of them; the API calls it for one
    before refusing an action because of an active run, so a dead writer is
    released even where no beat runs. Each change is conditional on the
    state that was read, so a run that finishes or heartbeats meanwhile is
    left alone, and a slow worker stops at its next check. The caller commits.
    """
    scope = [col(SyncRun.sync_target_id) == target_id] if target_id is not None else []
    now = utc_now()
    cutoff = now - timedelta(minutes=settings.sync_stale_run_minutes)
    # A queued run can wait behind other long jobs (an import, say) on a busy
    # worker; give it longer before deciding its message was lost.
    pending_cutoff = now - max(timedelta(minutes=settings.sync_stale_run_minutes * 4), timedelta(hours=1))
    reaped = 0
    never_started = db.execute(
        select(SyncRun.id, SyncRun.sync_target_id).where(
            col(SyncRun.status) == JobStatus.PENDING,
            col(SyncRun.created_at) < pending_cutoff,
            *scope,
        )
    ).all()
    for run_id, run_target_id in never_started:
        lock_target_row(db, run_target_id)  # target before run
        result = db.execute(
            update(SyncRun)
            .where(col(SyncRun.id) == run_id, col(SyncRun.status) == JobStatus.PENDING)
            .values(status=JobStatus.FAILED, errors=["The sync never started. Try again."], completed_at=now)
            .execution_options(synchronize_session=False)
        )
        if getattr(result, "rowcount", 0) == 1:
            reaped += 1
            log_info(f"Reaped never-started sync run {run_id}", run_id=str(run_id))

    stale = db.execute(
        select(SyncRun.id, SyncRun.sync_target_id).where(
            col(SyncRun.status) == JobStatus.RUNNING,
            col(SyncRun.heartbeat_at) < cutoff,
            *scope,
        )
    ).all()
    message = "The worker stopped responding; the run was abandoned."
    for run_id, run_target_id in stale:
        lock_target_row(db, run_target_id)  # target before run
        result = db.execute(
            update(SyncRun)
            .where(
                col(SyncRun.id) == run_id,
                col(SyncRun.status) == JobStatus.RUNNING,
                col(SyncRun.heartbeat_at) < cutoff,
            )
            .values(status=JobStatus.FAILED, errors=[message], completed_at=now)
            .execution_options(synchronize_session=False)
        )
        if getattr(result, "rowcount", 0) != 1:
            continue
        reaped += 1
        target = db.get(SyncTarget, run_target_id)
        if target is not None:
            target.mark_run_failed(at=now, error=message)
            db.add(target)
        log_info(f"Reaped stale sync run {run_id}", run_id=str(run_id))
    return reaped

