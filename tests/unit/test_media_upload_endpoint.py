"""Regression tests for upload response signing."""
import io
import sys
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import UploadFile

from app.models.enums import MediaType, UploadStatus
from app.models.moment import MomentMedia


@pytest.mark.asyncio
async def test_heic_upload_response_includes_url_before_display_transcoding(monkeypatch):
    # This endpoint test doesn't call MIME detection; provide a stub because
    # libmagic's native library isn't available in all local test environments.
    monkeypatch.setitem(
        sys.modules,
        "magic",
        SimpleNamespace(from_buffer=lambda *_args, **_kwargs: "image/heic"),
    )
    from app.api.v1.endpoints import media as media_endpoint

    user_id = uuid.uuid4()
    moment_id = uuid.uuid4()
    media = MomentMedia(
        id=uuid.uuid4(),
        moment_id=moment_id,
        media_type=MediaType.IMAGE,
        mime_type="image/heic",
        upload_status=UploadStatus.PENDING,
        file_path=f"{user_id}/images/photo.heic",
        file_size=1024,
        original_filename="photo.heic",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )

    class FakeMediaService:
        async def upload_media(self, **_kwargs):
            return {"media_record": media, "full_file_path": "/media/photo.heic"}

    with (
        patch.object(media_endpoint, "_get_media_service", return_value=FakeMediaService()),
        patch.object(media_endpoint.celery_app, "send_task"),
    ):
        response = await media_endpoint.upload_media(
            SimpleNamespace(id=user_id),
            UploadFile(file=io.BytesIO(b"heic"), filename="photo.heic"),
            moment_id,
        )

    assert response.upload_status == UploadStatus.PENDING
    assert response.signed_url is not None
    assert str(media.id) in response.signed_url
