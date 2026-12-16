"""
Markdown Sync beat tasks: the stuck-run reaper and the scheduled-target
ticker, and how a worker claims a run. Both open their own session against
the real `app.core.database.engine`, mirroring `process_sync_run` and every
other Celery task in this codebase — tests monkeypatch that module-level
`engine` at the same spot `test_job_cancellation.py` does for exports.
"""
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.core.config import settings
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.enums import (
    JobStatus,
    SyncRunMode,
    SyncRunTrigger,
    SyncSchedule,
    SyncTargetType,
)
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.tasks import sync_tasks
from tests.unit.services.test_markdown_vault_builder import _build_fixture, _make_engine


@pytest.fixture
def sync_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "sync_root", str(tmp_path))
    return tmp_path


def _make_target(fixture: dict, *, schedule: SyncSchedule = SyncSchedule.MANUAL, enabled: bool = True) -> SyncTarget:
    return SyncTarget(
        user_id=fixture["user"].id,
        type=SyncTargetType.FILESYSTEM,
        enabled=enabled,
        relative_path="vault",
        schedule=schedule,
    )


def test_reap_stale_runs_fails_runs_with_expired_heartbeat(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        session.add(target)
        session.commit()
        session.refresh(target)
        target_id = target.id

        stale_run = SyncRun(
            sync_target_id=target_id, user_id=target.user_id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        )
        stale_run.mark_running()
        stale_run.heartbeat_at = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes + 5)
        session.add(stale_run)
        session.commit()
        stale_run_id = stale_run.id

    result = sync_tasks.reap_stale_runs()
    assert result == {"reaped": 1}

    with Session(engine) as session:
        run = session.get(SyncRun, stale_run_id)
        assert run.status == JobStatus.FAILED
        assert run.errors and "abandoned" in run.errors[-1]
        refreshed_target = session.get(SyncTarget, target_id)
        assert refreshed_target.last_error is not None


def test_reap_stale_runs_leaves_fresh_heartbeats_alone(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        session.add(target)
        session.commit()
        session.refresh(target)

        fresh_run = SyncRun(
            sync_target_id=target.id, user_id=target.user_id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        )
        fresh_run.mark_running()
        session.add(fresh_run)
        session.commit()
        fresh_run_id = fresh_run.id

    result = sync_tasks.reap_stale_runs()
    assert result == {"reaped": 0}

    with Session(engine) as session:
        run = session.get(SyncRun, fresh_run_id)
        assert run.status == JobStatus.RUNNING


def test_tick_enqueues_due_scheduled_target(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    delayed_run_ids = []
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: delayed_run_ids.append(run_id))

    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN)
        session.add(target)
        session.commit()
        session.refresh(target)
        target_id = target.id

    result = sync_tasks.tick_scheduled_targets()
    assert result == {"enqueued": 1}
    assert len(delayed_run_ids) == 1

    with Session(engine) as session:
        runs = session.execute(select(SyncRun)).scalars().all()
        assert len(runs) == 1
        assert runs[0].sync_target_id == target_id
        assert runs[0].trigger == SyncRunTrigger.SCHEDULED
        assert runs[0].mode == SyncRunMode.INCREMENTAL


def test_tick_skips_manual_targets(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: None)

    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture, schedule=SyncSchedule.MANUAL)
        session.add(target)
        session.commit()

    result = sync_tasks.tick_scheduled_targets()
    assert result == {"enqueued": 0}


def test_tick_skips_target_not_yet_due(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: None)

    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture, schedule=SyncSchedule.DAILY)
        target.last_run_at = utc_now() - timedelta(hours=1)
        session.add(target)
        session.commit()

    result = sync_tasks.tick_scheduled_targets()
    assert result == {"enqueued": 0}


def test_tick_skips_target_with_run_already_active(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: None)

    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN)
        session.add(target)
        session.commit()
        session.refresh(target)

        active_run = SyncRun(
            sync_target_id=target.id, user_id=target.user_id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        )
        session.add(active_run)
        session.commit()

    result = sync_tasks.tick_scheduled_targets()
    assert result == {"enqueued": 0}


def test_tick_skips_disabled_target(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: None)

    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN, enabled=False)
        session.add(target)
        session.commit()

    result = sync_tasks.tick_scheduled_targets()
    assert result == {"enqueued": 0}


def _setup_target(monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        session.add(target)
        session.commit()
        session.refresh(target)
        return engine, target.id, target.user_id


def _add_run(engine, target_id, user_id, status: JobStatus, **fields) -> object:
    with Session(engine) as session:
        run = SyncRun(
            sync_target_id=target_id, user_id=user_id, status=status,
            trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL, **fields,
        )
        session.add(run)
        session.commit()
        return run.id


def test_reap_fails_a_run_that_never_left_pending(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    lost_id = _add_run(engine, target_id, user_id, JobStatus.PENDING, created_at=utc_now() - timedelta(hours=2))

    assert sync_tasks.reap_stale_runs() == {"reaped": 1}

    with Session(engine) as session:
        assert session.get(SyncRun, lost_id).status == JobStatus.FAILED


def test_reap_gives_a_queued_run_time_behind_other_jobs(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    queued_at = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes + 5)
    queued_id = _add_run(engine, target_id, user_id, JobStatus.PENDING, created_at=queued_at)

    assert sync_tasks.reap_stale_runs() == {"reaped": 0}

    with Session(engine) as session:
        assert session.get(SyncRun, queued_id).status == JobStatus.PENDING


def test_a_run_reaped_before_a_worker_reached_it_does_not_start(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    run_id = _add_run(engine, target_id, user_id, JobStatus.FAILED)

    assert sync_tasks.process_sync_run(str(run_id)) == {"status": "failed"}
    assert not (sync_env / "vault").exists()


def test_a_redelivered_run_is_not_started_twice(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    run_id = _add_run(engine, target_id, user_id, JobStatus.RUNNING, heartbeat_at=utc_now())

    assert sync_tasks.process_sync_run(str(run_id)) == {"status": "running"}
    assert not (sync_env / "vault").exists()


def test_one_folder_never_has_two_active_runs(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    _add_run(engine, target_id, user_id, JobStatus.RUNNING, heartbeat_at=utc_now())

    with pytest.raises(IntegrityError):
        _add_run(engine, target_id, user_id, JobStatus.PENDING)
    # Finished runs don't count.
    _add_run(engine, target_id, user_id, JobStatus.COMPLETED)
    _add_run(engine, target_id, user_id, JobStatus.FAILED)


def test_reaping_leaves_a_run_that_finished_meanwhile(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    stale = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes + 5)
    run_id = _add_run(engine, target_id, user_id, JobStatus.RUNNING, heartbeat_at=stale)

    real_execute = Session.execute
    finished = {"done": False}

    def finish_first(self, statement, *args, **kwargs):
        # The run completes between the reaper's read and its update.
        if not finished["done"] and getattr(statement, "is_dml", False):
            finished["done"] = True
            with Session(engine) as other:
                run = other.get(SyncRun, run_id)
                run.status = JobStatus.COMPLETED
                other.add(run)
                other.commit()
        return real_execute(self, statement, *args, **kwargs)

    monkeypatch.setattr(Session, "execute", finish_first)
    assert sync_tasks.reap_stale_runs() == {"reaped": 0}
    monkeypatch.undo()

    with Session(engine) as session:
        assert session.get(SyncRun, run_id).status == JobStatus.COMPLETED


def test_a_run_queued_before_sync_was_turned_off_does_not_start(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine, target_id, user_id = _setup_target(monkeypatch)
    run_id = _add_run(engine, target_id, user_id, JobStatus.PENDING)
    with Session(engine) as session:
        target = session.get(SyncTarget, target_id)
        target.enabled = False
        session.add(target)
        session.commit()

    assert sync_tasks.process_sync_run(str(run_id)) == {"status": "cancelled"}
    assert not (sync_env / "vault").exists()


def test_tick_fails_a_run_it_could_not_hand_to_a_worker(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)

    def unreachable(run_id):
        raise ConnectionError("broker down")

    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", unreachable)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        session.add(_make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN))
        session.commit()

    assert sync_tasks.tick_scheduled_targets() == {"enqueued": 0}
    with Session(engine) as session:
        run = session.execute(select(SyncRun)).scalars().one()
        assert run.status == JobStatus.FAILED


def test_tick_rechecks_the_schedule_with_the_target_locked(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)
    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", lambda run_id: None)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        session.add(_make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN))
        session.commit()

    real_lock = sync_tasks.lock_target

    def switched_to_manual_meanwhile(db, target):
        with Session(engine) as other:
            fresh = other.get(SyncTarget, target.id)
            fresh.schedule = SyncSchedule.MANUAL
            other.add(fresh)
            other.commit()
        real_lock(db, target)

    monkeypatch.setattr(sync_tasks, "lock_target", switched_to_manual_meanwhile)
    assert sync_tasks.tick_scheduled_targets() == {"enqueued": 0}


def test_an_undelivered_scheduled_run_shows_on_the_target(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr(sync_tasks, "engine", engine)

    def unreachable(run_id):
        raise ConnectionError("broker down")

    monkeypatch.setattr(sync_tasks.process_sync_run, "delay", unreachable)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        session.add(_make_target(fixture, schedule=SyncSchedule.EVERY_5_MIN))
        session.commit()

    sync_tasks.tick_scheduled_targets()
    with Session(engine) as session:
        target = session.execute(select(SyncTarget)).scalars().one()
        assert target.last_error is not None
