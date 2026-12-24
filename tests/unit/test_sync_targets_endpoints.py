from pathlib import Path
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlmodel import Session, select

from app.api.v1.endpoints.sync_targets import (
    cancel_sync_run,
    create_sync_target,
    delete_sync_target,
    get_sync_status,
    get_sync_target,
    list_sync_runs,
    list_sync_targets,
    rebuild_vault,
    sync_now,
    update_sync_target,
    verify_vault,
)
from app.core.config import settings
from app.models.base import BaseModel
from app.models.enums import (
    ExportType,
    JobStatus,
    SyncMediaMode,
    SyncRunMode,
    SyncRunTrigger,
    SyncSchedule,
)
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.schemas.sync_target import SyncTargetCreateRequest, SyncTargetUpdateRequest
from tests.unit.services.test_markdown_vault_builder import (
    _build_fixture,
    _create_user,
    _make_engine,
)


@pytest.fixture
def sync_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "sync_root", str(tmp_path))
    return tmp_path


@pytest.mark.asyncio
async def test_create_sync_target_happy_path(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"),
            fixture["user"],
            session,
        )
        assert response.relative_path == "vault"
        assert response.enabled is True
        assert response.media_mode == SyncMediaMode.COPY


@pytest.mark.asyncio
async def test_create_second_target_for_same_user_conflicts(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        with pytest.raises(HTTPException) as exc_info:
            await create_sync_target(SyncTargetCreateRequest(relative_path="other"), fixture["user"], session)
        assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_create_target_escaping_sync_root_is_rejected(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        with pytest.raises(HTTPException) as exc_info:
            await create_sync_target(
                SyncTargetCreateRequest(relative_path="../../etc"), fixture["user"], session
            )
        assert exc_info.value.status_code == 400


@pytest.mark.asyncio
async def test_journal_scope_without_journal_ids_is_rejected(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        with pytest.raises(HTTPException) as exc_info:
            await create_sync_target(
                SyncTargetCreateRequest(relative_path="vault", scope=ExportType.JOURNAL),
                fixture["user"],
                session,
            )
        assert exc_info.value.status_code == 400


@pytest.mark.asyncio
async def test_sync_now_runs_the_engine_and_writes_the_vault(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    # process_sync_run opens its own session against the real app engine
    # (matching export_tasks.py's pattern exactly); point it at this test's
    # in-memory engine, the same way test_job_cancellation.py does for exports.
    monkeypatch.setattr("app.tasks.sync_tasks.engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        target_id = UUID(target_response.id)

        run_response = await sync_now(target_id, fixture["user"], session)
        # Partial: the fixture's Immich photo has no local copy to include.
        assert run_response.status == JobStatus.PARTIAL
        assert run_response.notes_written == 3

        vault = sync_env / "vault"
        assert (vault / "README.md").exists()
        assert (vault / ".journiv" / "manifest.json").exists()


@pytest.mark.asyncio
async def test_sync_now_while_another_run_is_in_progress_conflicts(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        target = session.get(SyncTarget, UUID(target_response.id))

        # Simulate an in-flight run without letting it finish (PYTEST_CURRENT_TEST
        # would otherwise make _enqueue_run execute synchronously to completion).
        stuck_run = SyncRun(
            sync_target_id=target.id, user_id=target.user_id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        )
        session.add(stuck_run)
        session.commit()

        with pytest.raises(HTTPException) as exc_info:
            await sync_now(UUID(target_response.id), fixture["user"], session)
        assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_status_and_runs_reflect_a_completed_sync(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr("app.tasks.sync_tasks.engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        await sync_now(UUID(target_response.id), fixture["user"], session)

        status_response = await get_sync_status(UUID(target_response.id), fixture["user"], session)
        assert status_response.current_run is None
        assert status_response.last_run is not None
        assert status_response.last_run.status == JobStatus.PARTIAL

        runs_response = await list_sync_runs(UUID(target_response.id), fixture["user"], session, limit=20)
        assert len(runs_response.items) == 1


@pytest.mark.asyncio
async def test_cancel_with_no_active_run_conflicts(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        with pytest.raises(HTTPException) as exc_info:
            await cancel_sync_run(UUID(target_response.id), fixture["user"], session)
        assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_patch_schedule_does_not_bump_config_generation(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        assert target_response.config_generation == 0

        updated = await update_sync_target(
            UUID(target_response.id), SyncTargetUpdateRequest(schedule=SyncSchedule.HOURLY), fixture["user"], session
        )
        assert updated.schedule == SyncSchedule.HOURLY
        assert updated.config_generation == 0


@pytest.mark.asyncio
async def test_patch_media_mode_bumps_config_generation(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        updated = await update_sync_target(
            UUID(target_response.id),
            SyncTargetUpdateRequest(media_mode=SyncMediaMode.NONE),
            fixture["user"],
            session,
        )
        assert updated.media_mode == SyncMediaMode.NONE
        assert updated.config_generation == 1


@pytest.mark.asyncio
async def test_rebuild_forces_full_mode_run(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr("app.tasks.sync_tasks.engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        await sync_now(UUID(target_response.id), fixture["user"], session)
        run_response = await rebuild_vault(UUID(target_response.id), fixture["user"], session)
        assert run_response.notes_written == 3
        assert run_response.notes_skipped == 0


@pytest.mark.asyncio
async def test_verify_runs_in_verify_mode_and_updates_last_full_verify_at(
    sync_env, monkeypatch: pytest.MonkeyPatch
):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr("app.tasks.sync_tasks.engine", engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        await sync_now(UUID(target_response.id), fixture["user"], session)

        run_response = await verify_vault(UUID(target_response.id), fixture["user"], session)
        assert run_response.mode == SyncRunMode.VERIFY
        assert run_response.notes_skipped == 3
        assert run_response.notes_written == 0

        target = session.get(SyncTarget, UUID(target_response.id))
        assert target.last_full_verify_at is not None


@pytest.mark.asyncio
async def test_delete_sync_target_removes_it(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        await delete_sync_target(UUID(target_response.id), fixture["user"], session, delete_files=False)

        remaining = session.execute(select(SyncTarget)).scalars().all()
        assert remaining == []
        targets = await list_sync_targets(fixture["user"], session)
        assert targets == []


async def _target_with_vault(session, fixture, monkeypatch, engine):
    monkeypatch.setattr("app.tasks.sync_tasks.engine", engine)
    target_response = await create_sync_target(
        SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
    )
    return UUID(target_response.id)


@pytest.mark.asyncio
async def test_another_account_cannot_see_or_change_a_target(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        stranger = _create_user(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session
        )
        target_id = UUID(target_response.id)

        for call in (
            get_sync_status(target_id, stranger, session),
            update_sync_target(target_id, SyncTargetUpdateRequest(enabled=False), stranger, session),
            sync_now(target_id, stranger, session),
            cancel_sync_run(target_id, stranger, session),
            list_sync_runs(target_id, stranger, session, limit=20),
            delete_sync_target(target_id, stranger, session, delete_files=True),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await call
            assert exc_info.value.status_code == 404
        assert await list_sync_targets(stranger, session) == []


@pytest.mark.asyncio
async def test_a_turned_off_target_does_not_sync(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_response = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault", enabled=False), fixture["user"], session
        )
        for start in (sync_now, rebuild_vault, verify_vault):
            with pytest.raises(HTTPException) as exc_info:
                await start(UUID(target_response.id), fixture["user"], session)
            assert exc_info.value.status_code == 409
        assert not (sync_env / "vault").exists()


@pytest.mark.asyncio
async def test_patch_ignores_explicit_nulls_and_normalises_the_folder(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(
            SyncTargetCreateRequest(relative_path="vault/"), fixture["user"], session
        )
        assert created.relative_path == "vault"

        updated = await update_sync_target(
            UUID(created.id),
            SyncTargetUpdateRequest(enabled=None, media_mode=None, relative_path="vault//"),
            fixture["user"],
            session,
        )
        assert updated.enabled is True
        assert updated.media_mode == SyncMediaMode.COPY
        assert updated.relative_path == "vault"
        assert updated.config_generation == 0


@pytest.mark.asyncio
async def test_journal_ids_must_be_the_accounts_own_journals(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        stranger = _create_user(session)
        for journal_ids in (["not-a-uuid"], [str(fixture["journal"].id)]):
            with pytest.raises(HTTPException) as exc_info:
                await create_sync_target(
                    SyncTargetCreateRequest(relative_path="vault", scope=ExportType.JOURNAL, journal_ids=journal_ids),
                    stranger,
                    session,
                )
            assert exc_info.value.status_code == 400

        created = await create_sync_target(
            SyncTargetCreateRequest(
                relative_path="vault", scope=ExportType.JOURNAL, journal_ids=[str(fixture["journal"].id)]
            ),
            fixture["user"],
            session,
        )
        assert created.journal_ids == [str(fixture["journal"].id)]


@pytest.mark.asyncio
async def test_settings_that_change_the_output_wait_for_a_running_sync(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        target_id = UUID(created.id)
        session.add(SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        ))
        session.commit()

        with pytest.raises(HTTPException) as exc_info:
            await update_sync_target(
                target_id, SyncTargetUpdateRequest(media_mode=SyncMediaMode.NONE), fixture["user"], session
            )
        assert exc_info.value.status_code == 409

        updated = await update_sync_target(
            target_id, SyncTargetUpdateRequest(schedule=SyncSchedule.HOURLY), fixture["user"], session
        )
        assert updated.schedule == SyncSchedule.HOURLY


@pytest.mark.asyncio
async def test_cancel_counts_for_the_schedule(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        target_id = UUID(created.id)
        session.add(SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id,
            status=JobStatus.PENDING, trigger=SyncRunTrigger.SCHEDULED, mode=SyncRunMode.INCREMENTAL,
        ))
        session.commit()

        cancelled = await cancel_sync_run(target_id, fixture["user"], session)
        assert cancelled.status == JobStatus.CANCELLED
        assert session.get(SyncTarget, target_id).last_run_at is not None


@pytest.mark.asyncio
async def test_delete_with_files_removes_only_journivs_files(sync_env, monkeypatch: pytest.MonkeyPatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        vault = sync_env / "vault"
        mine = vault / "Moments" / "my-own-note.md"
        mine.write_text("mine")

        await delete_sync_target(target_id, fixture["user"], session, delete_files=True)

        assert mine.read_text() == "mine"
        assert not (vault / ".journiv").exists()
        assert not (vault / "README.md").exists()
        assert [p for p in vault.rglob("*") if p.is_file()] == [mine]


@pytest.mark.asyncio
async def test_cancelling_a_running_sync_waits_for_the_worker(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        target_id = UUID(created.id)
        session.add(SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id,
            status=JobStatus.RUNNING, trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        ))
        session.commit()

        cancelled = await cancel_sync_run(target_id, fixture["user"], session)
        # Still the folder's run until its worker stops: nothing else may start.
        assert cancelled.status == JobStatus.RUNNING
        assert cancelled.cancel_requested is True
        with pytest.raises(HTTPException) as exc_info:
            await sync_now(target_id, fixture["user"], session)
        assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_delete_with_files_leaves_a_folder_that_is_not_this_syncs_vault(sync_env, monkeypatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        manifest = sync_env / "vault" / ".journiv" / "manifest.json"
        manifest.write_text(manifest.read_text().replace(str(target_id), "00000000-0000-0000-0000-000000000000"))

        with pytest.raises(HTTPException) as exc_info:
            await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
        assert exc_info.value.status_code == 409
        assert (sync_env / "vault" / "README.md").exists()
        assert manifest.exists()
        assert session.get(SyncTarget, target_id) is not None


@pytest.mark.asyncio
async def test_delete_with_files_keeps_the_sync_when_a_file_cannot_be_removed(sync_env, monkeypatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)

        def refuse(self, *args, **kwargs):
            raise PermissionError(13, "Permission denied")

        monkeypatch.setattr(Path, "unlink", refuse)
        with pytest.raises(HTTPException) as exc_info:
            await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
        monkeypatch.undo()
        assert exc_info.value.status_code == 409
        assert session.get(SyncTarget, target_id) is not None
        assert (sync_env / "vault" / ".journiv").exists()


@pytest.mark.asyncio
async def test_delete_with_files_of_a_never_synced_folder_leaves_its_metadata(sync_env):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        other_meta = sync_env / "vault" / ".journiv"
        other_meta.mkdir(parents=True)
        (other_meta / "manifest.json").write_text('{"journiv_schema": 1, "target_id": "someone-else"}')
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)

        await delete_sync_target(UUID(created.id), fixture["user"], session, delete_files=True)
        assert (other_meta / "manifest.json").exists()


@pytest.mark.asyncio
async def test_a_sync_that_cannot_reach_a_worker_does_not_block_the_next(sync_env, monkeypatch):
    from app.api.v1.endpoints import sync_targets as endpoints

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        target_id = UUID(created.id)
        monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
        monkeypatch.setattr(settings, "environment", "development")
        monkeypatch.setattr(settings, "celery_broker_url", "redis://broker.example.com:6379/0")

        def unreachable(*_args, **_kwargs):
            raise ConnectionError("broker down")

        monkeypatch.setattr(endpoints.process_sync_run, "delay", unreachable)
        with pytest.raises(HTTPException) as exc_info:
            await sync_now(target_id, fixture["user"], session)
        assert exc_info.value.status_code == 503
        run = session.execute(select(SyncRun)).scalars().one()
        session.refresh(run)
        assert run.status == JobStatus.FAILED


@pytest.mark.asyncio
async def test_moving_the_vault_clears_the_old_folders_results(sync_env, monkeypatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        assert session.get(SyncTarget, target_id).last_success_at is not None

        moved = await update_sync_target(
            target_id, SyncTargetUpdateRequest(relative_path="elsewhere"), fixture["user"], session
        )
        assert moved.last_success_at is None
        assert moved.note_count == 0


@pytest.mark.asyncio
async def test_delete_with_files_needs_the_sync_folder(sync_env, monkeypatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        monkeypatch.setattr(settings, "sync_root", None)

        with pytest.raises(HTTPException) as exc_info:
            await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
        assert exc_info.value.status_code == 409
        assert session.get(SyncTarget, target_id) is not None
        await delete_sync_target(target_id, fixture["user"], session, delete_files=False)
        assert session.get(SyncTarget, target_id) is None


@pytest.mark.asyncio
async def test_delete_with_files_keeps_the_sync_when_a_folder_now_leads_outside(sync_env, monkeypatch):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        vault = sync_env / "vault"
        outside = sync_env.parent / "outside-moments"
        (vault / "Moments").rename(outside)
        (vault / "Moments").symlink_to(outside, target_is_directory=True)

        with pytest.raises(HTTPException) as exc_info:
            await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
        assert exc_info.value.status_code == 409
        assert any(outside.rglob("*.md"))
        assert (vault / ".journiv").exists()


@pytest.mark.asyncio
async def test_a_dead_writer_is_released_without_beat(sync_env, monkeypatch):
    from datetime import timedelta

    from app.core.time_utils import utc_now

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        stale = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes + 5)
        session.add(SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id, status=JobStatus.RUNNING,
            trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL, heartbeat_at=stale,
        ))
        session.commit()

        run = await sync_now(target_id, fixture["user"], session)
        assert run.status in (JobStatus.COMPLETED, JobStatus.PARTIAL)


@pytest.mark.asyncio
async def test_cancel_releases_a_dead_writers_run(sync_env):
    from datetime import timedelta

    from app.core.time_utils import utc_now

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        created = await create_sync_target(SyncTargetCreateRequest(relative_path="vault"), fixture["user"], session)
        target_id = UUID(created.id)
        stale = utc_now() - timedelta(minutes=settings.sync_stale_run_minutes + 5)
        run = SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id, status=JobStatus.RUNNING,
            trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL, heartbeat_at=stale,
        )
        session.add(run)
        session.commit()
        run_id = run.id

        with pytest.raises(HTTPException) as exc_info:
            await cancel_sync_run(target_id, fixture["user"], session)
        assert exc_info.value.status_code == 409
    with Session(engine) as other:
        assert other.get(SyncRun, run_id).status == JobStatus.FAILED


@pytest.mark.asyncio
async def test_delete_with_files_waits_for_a_writer_that_still_holds_the_folder(sync_env, monkeypatch):
    from app.services.markdown_vault.path_security import (
        acquire_vault_lock,
        release_vault_lock,
    )

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        held = acquire_vault_lock(sync_env / "vault")
        try:
            with pytest.raises(HTTPException) as exc_info:
                await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
            assert exc_info.value.status_code == 409
            assert (sync_env / "vault" / "README.md").exists()
        finally:
            release_vault_lock(held)
        await delete_sync_target(target_id, fixture["user"], session, delete_files=True)
        assert not (sync_env / "vault" / "README.md").exists()


@pytest.mark.asyncio
async def test_the_vault_cannot_move_while_an_earlier_writer_still_holds_it(sync_env, monkeypatch):
    from app.models.sync_target_file import SyncTargetFile
    from app.services.markdown_vault.path_security import (
        acquire_vault_lock,
        release_vault_lock,
    )

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        # A stalled worker, already reaped, still writing to the old folder.
        held = acquire_vault_lock(sync_env / "vault")
        try:
            with pytest.raises(HTTPException) as exc_info:
                await update_sync_target(
                    target_id, SyncTargetUpdateRequest(relative_path="elsewhere"), fixture["user"], session
                )
            assert exc_info.value.status_code == 409
            assert session.get(SyncTarget, target_id).relative_path == "vault"
        finally:
            release_vault_lock(held)

        moved = await update_sync_target(
            target_id, SyncTargetUpdateRequest(relative_path="elsewhere"), fixture["user"], session
        )
        assert moved.relative_path == "elsewhere"
        rows = session.execute(select(SyncTargetFile).where(SyncTargetFile.sync_target_id == target_id)).all()
        assert rows == []


@pytest.mark.asyncio
async def test_the_vault_does_not_move_when_its_lock_cannot_be_checked(sync_env, monkeypatch):
    from app.api.v1.endpoints import sync_targets as endpoints

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)

        def unreadable(_target_dir):
            raise PermissionError(13, "Permission denied")

        monkeypatch.setattr(endpoints, "acquire_vault_lock", unreadable)
        with pytest.raises(HTTPException) as exc_info:
            await update_sync_target(
                target_id, SyncTargetUpdateRequest(relative_path="elsewhere"), fixture["user"], session
            )
        assert exc_info.value.status_code == 409
        assert session.get(SyncTarget, target_id).relative_path == "vault"


@pytest.mark.asyncio
async def test_deleting_an_account_removes_only_what_its_sync_wrote(sync_env, monkeypatch):
    from app.models.user import User
    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        vault = sync_env / "vault"
        assert (vault / "README.md").exists()
        (vault / "my own notes.md").write_text("kept")

        UserService(session).delete_user(str(user_id), bypass_admin_check=True)

        assert session.get(User, user_id) is None
        assert not (vault / "README.md").exists()
        assert not (vault / ".journiv").exists()
        assert list(vault.glob("Moments/**/*.md")) == []
        assert (vault / "my own notes.md").read_text() == "kept"


@pytest.mark.asyncio
async def test_an_account_is_deleted_even_when_its_vault_cannot_be_cleaned(sync_env, monkeypatch):
    from app.models.user import User
    from app.services.markdown_vault.path_security import (
        acquire_vault_lock,
        release_vault_lock,
    )
    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        held = acquire_vault_lock(sync_env / "vault")  # a sync still writing
        try:
            UserService(session).delete_user(str(user_id), bypass_admin_check=True)
        finally:
            release_vault_lock(held)
        assert session.get(User, user_id) is None
        assert (sync_env / "vault" / "README.md").exists()


@pytest.mark.asyncio
async def test_a_settings_change_shows_as_pending_until_the_next_sync(sync_env, monkeypatch):
    from app.models.enums import SyncSchedule

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        never_synced = await update_sync_target(
            target_id, SyncTargetUpdateRequest(include_drafts=False), fixture["user"], session
        )
        assert never_synced.settings_pending_sync is False  # nothing synced yet to be out of date

        await sync_now(target_id, fixture["user"], session)
        session.expire_all()
        schedule_only = await update_sync_target(
            target_id, SyncTargetUpdateRequest(schedule=SyncSchedule.DAILY), fixture["user"], session
        )
        assert schedule_only.settings_pending_sync is False

        changed = await update_sync_target(
            target_id, SyncTargetUpdateRequest(include_drafts=True), fixture["user"], session
        )
        assert changed.settings_pending_sync is True

        await sync_now(target_id, fixture["user"], session)
        session.expire_all()
        synced = await get_sync_target(target_id, fixture["user"], session)
        assert synced.settings_pending_sync is False


@pytest.mark.asyncio
async def test_deleting_an_account_keeps_files_the_user_changed_or_that_sit_behind_a_redirected_folder(
    sync_env, monkeypatch
):
    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        vault = sync_env / "vault"
        # The user replaced Journiv's README with their own at the same path.
        (vault / "README.md").write_text("my own readme")

        service = UserService(session)
        service.delete_user(str(fixture["user"].id), bypass_admin_check=True)

        assert (vault / "README.md").read_text() == "my own readme"
        assert service.vault_files_left_behind  # reported, not silently dropped


@pytest.mark.asyncio
async def test_vault_cleanup_does_not_follow_a_folder_redirected_inside_the_vault(sync_env, monkeypatch):
    import shutil

    from app.services.markdown_vault.cleanup import (
        VaultCleanupError,
        remove_vault_files,
    )

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        vault = sync_env / "vault"
        note = next(vault.glob("Moments/**/*.md"))
        note_folder = note.parent
        # Move Journiv's folder away, put the user's own file of the same
        # name elsewhere in the vault, and point the folder there.
        shutil.rmtree(note_folder)
        mine = vault / "Mine"
        mine.mkdir()
        (mine / note.name).write_text("not Journiv's")
        note_folder.symlink_to(mine, target_is_directory=True)

        with pytest.raises(VaultCleanupError):
            remove_vault_files(session, session.get(SyncTarget, target_id), str(sync_env))
        assert (mine / note.name).read_text() == "not Journiv's"


@pytest.mark.asyncio
async def test_a_failed_account_deletion_leaves_the_vault_alone(sync_env, monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError

    from app.models.user import User
    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)

        def fail_commit():
            raise SQLAlchemyError("database went away")

        monkeypatch.setattr(session, "commit", fail_commit)
        with pytest.raises(SQLAlchemyError):
            UserService(session).delete_user(str(user_id), bypass_admin_check=True)
        monkeypatch.undo()

        assert (sync_env / "vault" / "README.md").exists()
        assert (sync_env / "vault" / ".journiv").is_dir()
        assert session.get(User, user_id) is not None


@pytest.mark.asyncio
async def test_deleting_an_account_keeps_a_same_size_replacement_with_the_old_time(sync_env, monkeypatch):
    import os

    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        readme = sync_env / "vault" / "README.md"
        before = readme.stat()
        original = readme.read_bytes()
        replacement = bytes(b ^ 1 if 65 <= b <= 122 else b for b in original)  # same length, other text
        assert len(replacement) == len(original) and replacement != original
        readme.write_bytes(replacement)
        os.utime(readme, ns=(before.st_atime_ns, before.st_mtime_ns))

        UserService(session).delete_user(str(fixture["user"].id), bypass_admin_check=True)

        assert readme.read_bytes() == replacement


@pytest.mark.asyncio
async def test_a_failed_file_list_read_releases_the_vault_lock(sync_env, monkeypatch):
    from app.services.markdown_vault import cleanup as cleanup_module
    from app.services.markdown_vault.path_security import (
        acquire_vault_lock,
        release_vault_lock,
    )

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        await sync_now(target_id, fixture["user"], session)
        target = session.get(SyncTarget, target_id)

        original_tracked = cleanup_module._TrackedFile

        def broken(*_args, **_kwargs):
            raise RuntimeError("database went away")

        monkeypatch.setattr(cleanup_module, "_TrackedFile", broken)
        with pytest.raises(RuntimeError):
            cleanup_module.prepare_vault_cleanup(session, target, str(sync_env))
        monkeypatch.setattr(cleanup_module, "_TrackedFile", original_tracked)

        fd = acquire_vault_lock(sync_env / "vault")  # would raise VaultBusyError if still held
        release_vault_lock(fd)


@pytest.mark.asyncio
async def test_deleting_an_account_during_a_running_sync_reports_files_may_remain(sync_env, monkeypatch):
    from app.core.time_utils import utc_now
    from app.services.user_service import UserService

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        target_id = await _target_with_vault(session, fixture, monkeypatch, engine)
        # A first sync a worker has claimed, before it has written anything.
        session.add(SyncRun(
            sync_target_id=target_id, user_id=fixture["user"].id, status=JobStatus.RUNNING,
            trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL, heartbeat_at=utc_now(),
        ))
        session.commit()

        service = UserService(session)
        service.delete_user(str(fixture["user"].id), bypass_admin_check=True)

        assert any("running" in reason for reason in service.vault_files_left_behind)
