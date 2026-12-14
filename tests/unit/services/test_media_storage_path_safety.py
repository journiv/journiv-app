"""A stored media path must never escape the media root, whatever the inputs."""
import pytest

from app.services.media_storage_service import MediaStorageService

USER = "11111111-1111-1111-1111-111111111111"


@pytest.fixture
def service(tmp_path):
    return MediaStorageService(tmp_path / "media")


@pytest.mark.parametrize(
    "checksum",
    ["../../../journiv", "../secret", "a/b", "a\\b", "....//x"],
)
def test_build_storage_path_rejects_traversal_checksum(service, checksum):
    with pytest.raises(ValueError):
        service._build_storage_path(USER, "images", checksum, ".db")


def test_build_storage_path_accepts_a_real_checksum(service):
    rel = service._build_storage_path(USER, "images", "a" * 64, ".jpg")
    assert rel == f"{USER}/images/{'a' * 64}.jpg"


def test_store_media_rejects_a_traversal_checksum_and_writes_nothing(service, tmp_path):
    source = tmp_path / "src.bin"
    source.write_bytes(b"payload")
    outside = service.media_root.parent / "journiv.db"

    with pytest.raises((ValueError, IOError)):
        service.store_media(
            source=source,
            user_id=USER,
            media_type="images",
            extension=".db",
            checksum="../../../journiv",
        )

    assert not outside.exists()
