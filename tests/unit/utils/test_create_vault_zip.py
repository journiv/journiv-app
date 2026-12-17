import zipfile
from pathlib import Path

import pytest

from app.utils.import_export.cancellation import JobCancelledError
from app.utils.import_export.zip_handler import VaultZipEntry, ZipHandler


def test_writes_text_entries(tmp_path: Path):
    output = tmp_path / "vault.zip"
    entries = [
        VaultZipEntry(path="README.md", content="hello"),
        VaultZipEntry(path="Moments/2026/09/note.md", content="# Title\n"),
    ]
    size = ZipHandler.create_vault_zip(output, entries)
    assert size == output.stat().st_size

    with zipfile.ZipFile(output) as zf:
        assert set(zf.namelist()) == {"README.md", "Moments/2026/09/note.md"}
        assert zf.read("README.md").decode() == "hello"
        assert zf.read("Moments/2026/09/note.md").decode() == "# Title\n"


def test_streams_media_from_source_path(tmp_path: Path):
    media_src = tmp_path / "source.jpg"
    media_src.write_bytes(b"\xff\xd8\xff\xe0fakejpeg")

    output = tmp_path / "vault.zip"
    entries = [VaultZipEntry(path="Media/m1/photo.jpg", source_path=media_src)]
    ZipHandler.create_vault_zip(output, entries)

    with zipfile.ZipFile(output) as zf:
        assert zf.read("Media/m1/photo.jpg") == b"\xff\xd8\xff\xe0fakejpeg"


def test_missing_source_file_is_skipped_not_raised(tmp_path: Path):
    output = tmp_path / "vault.zip"
    entries = [
        VaultZipEntry(path="README.md", content="ok"),
        VaultZipEntry(path="Media/m1/missing.jpg", source_path=tmp_path / "does-not-exist.jpg"),
    ]
    ZipHandler.create_vault_zip(output, entries)

    with zipfile.ZipFile(output) as zf:
        assert zf.namelist() == ["README.md"]


def test_cancellation_deletes_partial_archive(tmp_path: Path):
    output = tmp_path / "vault.zip"

    def cancel_after_first():
        raise JobCancelledError("cancelled")

    entries = [VaultZipEntry(path=f"note-{i}.md", content="x") for i in range(3)]

    with pytest.raises(JobCancelledError):
        ZipHandler.create_vault_zip(output, entries, cancellation_check=cancel_after_first)

    assert not output.exists()


def test_entries_are_consumed_lazily_from_a_generator(tmp_path: Path):
    output = tmp_path / "vault.zip"
    seen = []

    def entry_generator():
        for i in range(5):
            seen.append(i)
            yield VaultZipEntry(path=f"note-{i}.md", content=str(i))

    ZipHandler.create_vault_zip(output, entry_generator())
    assert seen == [0, 1, 2, 3, 4]
    with zipfile.ZipFile(output) as zf:
        assert len(zf.namelist()) == 5
