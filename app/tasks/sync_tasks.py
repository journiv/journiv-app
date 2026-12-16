"""
Celery tasks for Markdown Sync: running a SyncRun, reaping
stuck runs and ticking scheduled targets.
"""
from datetime import timedelta
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select

from app.core.celery_app import celery_app
from app.core.config import settings
from app.core.database import engine
from app.core.logging_config import log_error, log_info
from app.core.time_utils import ensure_utc, utc_now
from app.models.enums import JobStatus, SyncRunMode, SyncRunTrigger, SyncSchedule
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.services.markdown_vault.reconcile import SyncConflictError, SyncEngine
from app.services.markdown_vault.run_control import fail_undelivered_run, lock_target
from app.utils.import_export.cancellation import JobCancelledError

_ACTIVE_STATUSES = (JobStatus.PENDING, JobStatus.RUNNING)

_SCHEDULE_INTERVALS = {
    SyncSchedule.EVERY_5_MIN: timedelta(minutes=5),
    SyncSchedule.EVERY_15_MIN: timedelta(minutes=15),
    SyncSchedule.HOURLY: timedelta(hours=1),
    SyncSchedule.EVERY_6_HOURS: timedelta(hours=6),
    SyncSchedule.DAILY: timedelta(hours=24),
}


@celery_app.task(name="app.tasks.markdown_sync.process_sync_run")
def process_sync_run(run_id: str):
    """Run one SyncRun to completion. SyncEngine.run_sync() owns all status transitions."""
    run_uuid = UUID(run_id)

    with Session(engine) as db:
        run = db.get(SyncRun, run_uuid)
        if not run:
            log_error(f"Sync run not found: {run_id}", run_id=run_id)
            return {"status": "not_found"}

        if run.status != JobStatus.PENDING:
            # Cancelled, or reaped as never started, before a worker got to it.
            log_info(f"Sync run {run_id} is {run.status.value}; not starting it", run_id=run_id)
            return {"status": run.status.value}

        target = db.get(SyncTarget, run.sync_target_id)
        if not target:
            run.mark_failed("Sync target no longer exists")
            db.add(run)
            db.commit()
            return {"status": "failed"}

        if not settings.sync_root:
            run.mark_failed("Markdown Sync is not configured on this instance")
            db.add(run)
            db.commit()
            return {"status": "failed"}

        # Wait for any settings change in progress, then read the settings
        # this run will use. Held until the claim commits.
        lock_target(db, target)
        if not target.enabled:
            # Turned off after it was queued.
            db.execute(
                update(SyncRun)
                .where(col(SyncRun.id) == run.id, col(SyncRun.status) == JobStatus.PENDING)
                .values(status=JobStatus.CANCELLED, completed_at=utc_now())
                .execution_options(synchronize_session=False)
            )
            db.commit()
            db.refresh(run)
            return {"status": run.status.value}

        # Claim it: only the worker that moves it out of PENDING runs it, so a
        # redelivered message can't start a second writer.
        now = utc_now()
        claimed = db.execute(
            update(SyncRun)
            .where(col(SyncRun.id) == run.id, col(SyncRun.status) == JobStatus.PENDING)
            .values(status=JobStatus.RUNNING, progress=0, started_at=now, heartbeat_at=now)
            .execution_options(synchronize_session=False)
        )
        db.commit()
        db.refresh(run)
        if getattr(claimed, "rowcount", 0) != 1:
            return {"status": run.status.value}

        log_info(f"Processing sync run {run_id}", run_id=run_id, target_id=str(target.id))

        engine_instance = SyncEngine(db, target, run, settings.sync_root)
        try:
            engine_instance.run_sync()
            return {"status": run.status.value}
        except JobCancelledError:
            return {"status": "cancelled"}
        except SyncConflictError as exc:
            return {"status": "failed", "error": str(exc)}
        except Exception as exc:
            log_error(exc, run_id=run_id, target_id=str(target.id))
            return {"status": "failed", "error": str(exc)}


@celery_app.task(name="app.tasks.markdown_sync.reap_stale_runs")
def reap_stale_runs():
    """
    Stuck-run recovery: a killed worker would leave a run "running" forever
    and block every later sync of its folder. Mark any run whose heartbeat has
    gone stale as failed. Its tracked files stay valid, so the next run skips
    whatever was already written.

    Each change is conditional on the state that was read, so a run that
    finishes or heartbeats meanwhile is left alone. A run that was only slow
    sees it is no longer running at its next check, and stops.
    """
    now = utc_now()
    cutoff = now - timedelta(minutes=settings.sync_stale_run_minutes)
    # A queued run can wait behind other long jobs (an import, say) on a busy
    # worker; give it longer before deciding its message was lost.
    pending_cutoff = now - max(timedelta(minutes=settings.sync_stale_run_minutes * 4), timedelta(hours=1))
    reaped = 0
    with Session(engine) as db:
        never_started = db.execute(
            select(SyncRun.id).where(
                col(SyncRun.status) == JobStatus.PENDING,
                col(SyncRun.created_at) < pending_cutoff,
            )
        ).scalars().all()
        for run_id in never_started:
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
            )
        ).all()
        message = "The worker stopped responding; the run was abandoned."
        for run_id, target_id in stale:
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
            target = db.get(SyncTarget, target_id)
            if target is not None:
                target.mark_run_failed(at=now, error=message)
                db.add(target)
            log_info(f"Reaped stale sync run {run_id}", run_id=str(run_id))
        db.commit()
        return {"reaped": reaped}


@celery_app.task(name="app.tasks.markdown_sync.tick_scheduled_targets")
def tick_scheduled_targets():
    """
    Create a SyncRun for every enabled, non-manual SyncTarget whose schedule
    interval has elapsed since its last run.
    """
    if not settings.sync_root:
        return {"enqueued": 0}

    now = utc_now()
    enqueued = 0
    with Session(engine) as db:
        targets = db.execute(
            select(SyncTarget).where(
                col(SyncTarget.enabled).is_(True),
                col(SyncTarget.schedule) != SyncSchedule.MANUAL,
            )
        ).scalars().all()

        for target in targets:
            interval = _SCHEDULE_INTERVALS.get(target.schedule)
            if interval is None:
                continue
            if target.last_run_at is not None and now - ensure_utc(target.last_run_at) < interval:
                continue

            active = db.execute(
                select(SyncRun).where(
                    col(SyncRun.sync_target_id) == target.id,
                    col(SyncRun.status).in_(_ACTIVE_STATUSES),
                )
            ).scalars().first()
            if active is not None:
                continue

            run = SyncRun(
                sync_target_id=target.id,
                user_id=target.user_id,
                status=JobStatus.PENDING,
                trigger=SyncRunTrigger.SCHEDULED,
                mode=SyncRunMode.INCREMENTAL,
            )
            db.add(run)
            try:
                db.commit()
            except IntegrityError:
                # A click queued one since the check above; one is enough.
                db.rollback()
                continue
            db.refresh(run)
            try:
                process_sync_run.delay(str(run.id))
            except Exception as exc:
                # Don't leave it queued for an hour, or stop the other targets.
                log_error(exc, sync_run_id=str(run.id), context="sync_run_dispatch")
                fail_undelivered_run(db, run.id)
                continue
            enqueued += 1

        return {"enqueued": enqueued}
