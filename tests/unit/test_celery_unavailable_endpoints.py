"""Unit tests for Celery broker unavailable / Quick Start error handling."""
import io
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException, UploadFile
from kombu.exceptions import OperationalError as KombuOperationalError
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.celery_app import (
    BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL,
    BACKGROUND_WORKER_UNREACHABLE_DETAIL,
    celery_app,
    is_celery_broker_configured,
)
from app.core.config import settings
from app.models.enums import ExportFormat, ExportType, MediaType, UploadStatus
from app.models.export_job import ExportJob
from app.models.import_job import ImportJob
from app.models.moment import Moment, MomentMedia
from app.models.user import User
from app.schemas.dto import ExportJobCreateRequest


@pytest.fixture
def db_session():
    """In-memory SQLite session with all tables created."""
    engine = create_engine("sqlite:///:memory:")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


@pytest.fixture
def test_user(db_session: Session) -> User:
    user = User(
        id=uuid.uuid4(),
        email="alex@example.com",
        name="Alex",
        password="hashed-password",
        is_active=True,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def disable_eager_celery(monkeypatch):
    """Ensure Celery eager mode is disabled for the duration of a test."""
    monkeypatch.setattr(settings, "celery_task_always_eager", False)
    previous = celery_app.conf.task_always_eager
    celery_app.conf.task_always_eager = False
    try:
        yield
    finally:
        celery_app.conf.task_always_eager = previous


class TestIsCeleryBrokerConfigured:
    def test_false_when_broker_unset_and_not_eager(self, monkeypatch, disable_eager_celery):
        monkeypatch.setattr(settings, "celery_broker_url", None)
        assert is_celery_broker_configured() is False

    def test_false_when_broker_blank_and_not_eager(self, monkeypatch, disable_eager_celery):
        monkeypatch.setattr(settings, "celery_broker_url", "   ")
        assert is_celery_broker_configured() is False

    def test_true_when_broker_url_set(self, monkeypatch, disable_eager_celery):
        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")
        assert is_celery_broker_configured() is True

    def test_true_when_eager_mode_enabled(self, monkeypatch):
        monkeypatch.setattr(settings, "celery_broker_url", None)
        monkeypatch.setattr(settings, "celery_task_always_eager", True)
        assert is_celery_broker_configured() is True


class TestImportEndpointBrokerHandling:
    @pytest.mark.asyncio
    async def test_upload_import_returns_503_when_broker_not_configured(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import import_data

        monkeypatch.setattr(settings, "celery_broker_url", None)

        upload_file = UploadFile(file=io.BytesIO(b"PK\x03\x04"), filename="backup.zip")
        with (
            patch(
                "app.utils.import_export.UploadManager.process_upload",
                new_callable=AsyncMock,
            ) as mock_process_upload,
            patch.object(import_data.process_import_job, "delay") as mock_delay,
        ):
            with pytest.raises(HTTPException) as exc_info:
                await import_data.upload_import(
                    file=upload_file,
                    source_type="journiv",
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL
        mock_process_upload.assert_not_called()
        mock_delay.assert_not_called()
        assert list(db_session.exec(select(ImportJob))) == []

    @pytest.mark.asyncio
    async def test_upload_import_returns_503_and_cleans_up_when_broker_unreachable(
        self, db_session: Session, test_user: User, tmp_path: Path, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import import_data

        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")

        staged_file = tmp_path / "staged_import.zip"
        staged_file.write_bytes(b"PK\x03\x04")

        upload_file = UploadFile(file=io.BytesIO(b"PK\x03\x04"), filename="backup.zip")
        with (
            patch(
                "app.utils.import_export.UploadManager.process_upload",
                new_callable=AsyncMock,
                return_value=staged_file,
            ),
            patch.object(
                import_data.process_import_job,
                "delay",
                side_effect=KombuOperationalError("Error 111 connecting to localhost:6379. Connection refused."),
            ),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await import_data.upload_import(
                    file=upload_file,
                    source_type="journiv",
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_UNREACHABLE_DETAIL
        assert not staged_file.exists()
        assert list(db_session.exec(select(ImportJob))) == []

    @pytest.mark.asyncio
    async def test_upload_import_still_deletes_job_and_returns_503_when_unlink_fails(
        self, db_session: Session, test_user: User, tmp_path: Path, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import import_data

        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")

        staged_file = tmp_path / "locked_import.zip"
        staged_file.write_bytes(b"PK\x03\x04")

        upload_file = UploadFile(file=io.BytesIO(b"PK\x03\x04"), filename="backup.zip")
        with (
            patch(
                "app.utils.import_export.UploadManager.process_upload",
                new_callable=AsyncMock,
                return_value=staged_file,
            ),
            patch.object(
                import_data.process_import_job,
                "delay",
                side_effect=KombuOperationalError("Connection refused"),
            ),
            patch.object(
                Path,
                "unlink",
                side_effect=PermissionError("Permission denied"),
            ),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await import_data.upload_import(
                    file=upload_file,
                    source_type="journiv",
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_UNREACHABLE_DETAIL
        assert list(db_session.exec(select(ImportJob))) == []

    @pytest.mark.asyncio
    async def test_upload_import_still_returns_503_when_job_cleanup_commit_and_rollback_fail(
        self, db_session: Session, test_user: User, tmp_path: Path, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import import_data

        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")

        staged_file = tmp_path / "cleanup_fail_import.zip"
        staged_file.write_bytes(b"PK\x03\x04")

        upload_file = UploadFile(file=io.BytesIO(b"PK\x03\x04"), filename="backup.zip")
        real_commit = db_session.commit
        commit_calls = 0

        def flaky_commit():
            nonlocal commit_calls
            commit_calls += 1
            if commit_calls == 1:
                return real_commit()
            raise RuntimeError("DB commit failed during cleanup")

        with (
            patch(
                "app.utils.import_export.UploadManager.process_upload",
                new_callable=AsyncMock,
                return_value=staged_file,
            ),
            patch.object(
                import_data.process_import_job,
                "delay",
                side_effect=KombuOperationalError("Connection refused"),
            ),
            patch.object(db_session, "commit", side_effect=flaky_commit),
            patch.object(
                db_session,
                "rollback",
                side_effect=RuntimeError("DB rollback failed"),
            ),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await import_data.upload_import(
                    file=upload_file,
                    source_type="journiv",
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_UNREACHABLE_DETAIL
        assert not staged_file.exists()


class TestExportEndpointBrokerHandling:
    @pytest.mark.asyncio
    async def test_create_export_returns_503_and_cleans_up_when_broker_unreachable(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import export_data

        monkeypatch.setattr(settings, "environment", "production")
        monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")

        fake_request = MagicMock()
        fake_request.url_for.return_value = "http://example.com/download"

        with patch.object(
            export_data.process_export_job,
            "delay",
            side_effect=KombuOperationalError("Connection refused"),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await export_data.create_export(
                    export_request=ExportJobCreateRequest(
                        export_type=ExportType.FULL,
                        export_format=ExportFormat.JOURNIV,
                        include_media=False,
                    ),
                    request=fake_request,
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_UNREACHABLE_DETAIL
        assert list(db_session.exec(select(ExportJob))) == []

    @pytest.mark.asyncio
    async def test_create_export_runs_synchronously_when_broker_not_configured(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        from app.api.v1.endpoints import export_data

        monkeypatch.setattr(settings, "environment", "production")
        monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
        monkeypatch.setattr(settings, "celery_broker_url", None)

        fake_request = MagicMock()
        fake_request.url_for.return_value = "http://example.com/download"

        with patch.object(export_data, "process_export_job") as mock_task:
            response = await export_data.create_export(
                export_request=ExportJobCreateRequest(
                    export_type=ExportType.FULL,
                    export_format=ExportFormat.JOURNIV,
                    include_media=False,
                ),
                request=fake_request,
                current_user=test_user,
                session=db_session,
            )

        assert response.id
        mock_task.assert_called_once_with(response.id)
        mock_task.delay.assert_not_called()


class TestIntegrationSyncBrokerHandling:
    @pytest.mark.asyncio
    async def test_sync_integration_returns_503_when_broker_not_configured(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        from app.integrations import router as integrations_router
        from app.models.integration import IntegrationProvider

        monkeypatch.setattr(settings, "celery_broker_url", None)

        fake_status = SimpleNamespace(status="connected", is_active=True)
        with (
            patch.object(
                integrations_router,
                "get_integration_status",
                new_callable=AsyncMock,
                return_value=fake_status,
            ),
            patch.object(integrations_router.celery_app, "send_task") as mock_send_task,
        ):
            with pytest.raises(HTTPException) as exc_info:
                await integrations_router.trigger_sync(
                    provider=IntegrationProvider.IMMICH,
                    current_user=test_user,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL
        mock_send_task.assert_not_called()

    @pytest.mark.asyncio
    async def test_sync_integration_returns_503_when_broker_unreachable(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        from app.integrations import router as integrations_router
        from app.models.integration import IntegrationProvider

        monkeypatch.setattr(settings, "celery_broker_url", "redis://valkey:6379/0")

        fake_status = SimpleNamespace(status="connected", is_active=True)
        with (
            patch.object(
                integrations_router,
                "get_integration_status",
                new_callable=AsyncMock,
                return_value=fake_status,
            ),
            patch.object(
                integrations_router.celery_app,
                "send_task",
                side_effect=ConnectionRefusedError("Connection refused"),
            ),
        ):
            with pytest.raises(HTTPException) as exc_info:
                await integrations_router.trigger_sync(
                    provider=IntegrationProvider.IMMICH,
                    current_user=test_user,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_UNREACHABLE_DETAIL


class TestMediaEndpointBrokerHandling:
    @pytest.mark.asyncio
    async def test_upload_media_skips_dispatch_when_broker_not_configured(
        self, monkeypatch, disable_eager_celery
    ):
        monkeypatch.setitem(
            sys.modules,
            "magic",
            SimpleNamespace(from_buffer=lambda *_args, **_kwargs: "image/jpeg"),
        )
        from app.api.v1.endpoints import media as media_endpoint

        monkeypatch.setattr(settings, "celery_broker_url", None)

        user_id = uuid.uuid4()
        moment_id = uuid.uuid4()
        media = MomentMedia(
            id=uuid.uuid4(),
            moment_id=moment_id,
            media_type=MediaType.IMAGE,
            mime_type="image/jpeg",
            upload_status=UploadStatus.PENDING,
            file_path=f"{user_id}/images/photo.jpg",
            file_size=512,
            original_filename="photo.jpg",
            created_at=datetime.now(timezone.utc),
            updated_at=datetime.now(timezone.utc),
        )

        class FakeMediaService:
            async def upload_media(self, **_kwargs):
                return {"media_record": media, "full_file_path": "/media/photo.jpg"}

        with (
            patch.object(media_endpoint, "_get_media_service", return_value=FakeMediaService()),
            patch.object(media_endpoint.celery_app, "send_task") as mock_send_task,
        ):
            response = await media_endpoint.upload_media(
                SimpleNamespace(id=user_id),
                UploadFile(file=io.BytesIO(b"jpeg"), filename="photo.jpg"),
                moment_id,
            )

        assert response.upload_status == UploadStatus.PENDING
        mock_send_task.assert_not_called()

    @pytest.mark.asyncio
    async def test_import_from_immich_returns_503_when_broker_not_configured(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        monkeypatch.setitem(
            sys.modules,
            "magic",
            SimpleNamespace(from_buffer=lambda *_args, **_kwargs: "image/jpeg"),
        )
        from app.api.v1.endpoints import media as media_endpoint
        from app.schemas.media import ImmichImportRequest

        monkeypatch.setattr(settings, "celery_broker_url", None)

        with pytest.raises(HTTPException) as exc_info:
            await media_endpoint.import_from_immich_async(
                request=ImmichImportRequest(
                    moment_id=uuid.uuid4(),
                    asset_ids=["asset-1"],
                ),
                current_user=test_user,
                session=db_session,
            )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL

    @pytest.mark.asyncio
    async def test_repair_immich_thumbnails_returns_503_when_broker_not_configured(
        self, db_session: Session, test_user: User, monkeypatch, disable_eager_celery
    ):
        monkeypatch.setitem(
            sys.modules,
            "magic",
            SimpleNamespace(from_buffer=lambda *_args, **_kwargs: "image/jpeg"),
        )
        from app.api.v1.endpoints import media as media_endpoint

        monkeypatch.setattr(settings, "celery_broker_url", None)

        moment = Moment(
            id=uuid.uuid4(),
            user_id=test_user.id,
            timestamp=datetime.now(timezone.utc),
        )
        media = MomentMedia(
            id=uuid.uuid4(),
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            mime_type="image/jpeg",
            upload_status=UploadStatus.COMPLETED,
            external_provider="immich",
            external_asset_id="asset-1",
            thumbnail_path=None,
        )
        db_session.add(moment)
        db_session.add(media)
        db_session.commit()

        fake_service = MagicMock()
        fake_service.require_active_immich_integration.return_value = MagicMock()

        with patch.object(media_endpoint, "_get_media_service", return_value=fake_service):
            with pytest.raises(HTTPException) as exc_info:
                await media_endpoint.repair_immich_thumbnails(
                    current_user=test_user,
                    session=db_session,
                )

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail == BACKGROUND_WORKER_NOT_CONFIGURED_DETAIL
