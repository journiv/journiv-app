"""
Celery tasks for Markdown Sync: running a SyncRun, reaping
stuck runs and ticking scheduled targets.
"""
from datetime import timedelta
from uuid import UUID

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

        # Two runs writing one folder at once would race each other. The
        # endpoints refuse a second run, but a scheduled tick and a click can
        # still cross; the later one stands down.
        other = db.execute(
            select(SyncRun).where(
                col(SyncRun.sync_target_id) == target.id,
                col(SyncRun.status) == JobStatus.RUNNING,
                col(SyncRun.id) != run.id,
            )
        ).scalars().first()
        if other is not None:
            run.mark_failed("Another sync of this folder was already running.")
            db.add(run)
            db.commit()
            return {"status": "failed"}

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
    Stuck-run recovery: Journiv has no reaper for any job type
    today, so a killed worker leaves a run in "running" forever. Mark any run
    whose heartbeat has gone stale as failed; its SyncTargetFile rows stay
    valid, so the next run resumes cheaply rather than starting over.
    """
    cutoff = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes)
    with Session(engine) as db:
        stale_runs = db.execute(
            select(SyncRun).where(
                col(SyncRun.status) == JobStatus.RUNNING,
                col(SyncRun.heartbeat_at) < cutoff,
            )
        ).scalars().all()
        # A run whose queue message was lost would stay pending, and block
        # every later sync of its folder.
        never_started = db.execute(
            select(SyncRun).where(
                col(SyncRun.status) == JobStatus.PENDING,
                col(SyncRun.created_at) < cutoff,
            )
        ).scalars().all()
        for run in never_started:
            run.mark_failed("The sync never started. Try again.")
            db.add(run)
            log_info(f"Reaped never-started sync run {run.id}", run_id=str(run.id))
        for run in stale_runs:
            run.mark_failed("The worker stopped responding; the run was abandoned.")
            db.add(run)
            target = db.get(SyncTarget, run.sync_target_id)
            if target is not None:
                target.mark_run_failed(at=utc_now(), error=run.errors[-1])
                db.add(target)
            log_info(f"Reaped stale sync run {run.id}", run_id=str(run.id))
        db.commit()
        return {"reaped": len(stale_runs) + len(never_started)}


@celery_app.task(name="app.tasks.markdown_sync.tick_scheduled_targets")
def tick_scheduled_targets():
    """
    Create a SyncRun for every enabled, non-manual SyncTarget whose schedule
    interval has elapsed since its last run ("schedule field is
    stored but inert" — this is what makes it live).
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
            db.commit()
            db.refresh(run)
            process_sync_run.delay(str(run.id))
            enqueued += 1

        return {"enqueued": enqueued}
