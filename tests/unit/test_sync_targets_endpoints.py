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
from tests.unit.services.test_markdown_vault_builder import _build_fixture, _make_engine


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
        assert run_response.status == JobStatus.COMPLETED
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
        assert status_response.last_run.status == JobStatus.COMPLETED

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
