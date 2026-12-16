import os
import uuid
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services.markdown_vault.path_security import (
    SyncPathError,
    atomic_copy_file,
    atomic_write_bytes,
    check_folder_adoption,
    ensure_directory_tree,
    is_journiv_temp_file,
    protected_directories,
    read_manifest,
    resolve_and_validate_target_path,
    validate_relative_subpath,
    write_manifest,
)

TARGET_ID = uuid.uuid4()


# --- validate_relative_subpath ----------------------------------------------

def test_accepts_simple_relative_path():
    assert validate_relative_subpath("ObsidianVault/Journiv") == "ObsidianVault/Journiv"


def test_accepts_backslash_separated_path():
    assert validate_relative_subpath("ObsidianVault\\Journiv") == "ObsidianVault/Journiv"


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "   ",
        "/etc/passwd",
        "\\\\server\\share",
        "C:\\Users\\me",
        "../../etc",
        "vault/../../../etc",
        "vault/..",
        "vault/./x",
        "va\x00ult",
    ],
)
def test_rejects_unsafe_subpaths(bad):
    with pytest.raises(SyncPathError):
        validate_relative_subpath(bad)


def test_collapses_duplicate_separators():
    assert validate_relative_subpath("a//b///c") == "a/b/c"


# --- resolve_and_validate_target_path ---------------------------------------

def test_resolves_within_sync_root(tmp_path: Path):
    root = tmp_path / "sync"
    root.mkdir()
    result = resolve_and_validate_target_path(str(root), "vault/journiv")
    assert result == (root / "vault" / "journiv").resolve()


def test_rejects_the_root_itself(tmp_path: Path):
    root = tmp_path / "sync"
    root.mkdir()
    with pytest.raises(SyncPathError):
        resolve_and_validate_target_path(str(root), ".")


def test_rejects_symlink_escape(tmp_path: Path):
    root = tmp_path / "sync"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    escape_link = root / "escape"
    escape_link.symlink_to(outside)

    with pytest.raises(SyncPathError):
        resolve_and_validate_target_path(str(root), "escape/vault")


def test_rejects_protected_media_root(tmp_path: Path):
    root = tmp_path / "sync"
    root.mkdir()
    media_root = root / "media"
    media_root.mkdir()

    with patch("app.services.markdown_vault.path_security.settings") as mock_settings:
        mock_settings.media_root = str(media_root)
        mock_settings.export_dir = str(tmp_path / "exports")
        mock_settings.import_temp_dir = str(tmp_path / "imports")
        mock_settings.log_dir = str(tmp_path / "logs")
        mock_settings.database_type = "postgres"

        with pytest.raises(SyncPathError):
            resolve_and_validate_target_path(str(root), "media")

        with pytest.raises(SyncPathError):
            resolve_and_validate_target_path(str(root), "media/nested")


def test_rejects_overlap_with_another_target(tmp_path: Path):
    root = tmp_path / "sync"
    root.mkdir()
    with patch("app.services.markdown_vault.path_security.settings") as mock_settings:
        mock_settings.media_root = str(tmp_path / "media")
        mock_settings.export_dir = str(tmp_path / "exports")
        mock_settings.import_temp_dir = str(tmp_path / "imports")
        mock_settings.log_dir = str(tmp_path / "logs")
        mock_settings.database_type = "postgres"

        with pytest.raises(SyncPathError):
            resolve_and_validate_target_path(
                str(root), "vault/inner", other_target_relative_paths=["vault"]
            )
        with pytest.raises(SyncPathError):
            resolve_and_validate_target_path(
                str(root), "vault", other_target_relative_paths=["vault/inner"]
            )
        # A sibling folder does not overlap.
        resolve_and_validate_target_path(str(root), "other", other_target_relative_paths=["vault"])


def test_protected_directories_resolves_all_configured_paths(tmp_path: Path):
    with patch("app.services.markdown_vault.path_security.settings") as mock_settings:
        mock_settings.media_root = str(tmp_path / "media")
        mock_settings.export_dir = str(tmp_path / "exports")
        mock_settings.import_temp_dir = str(tmp_path / "imports")
        mock_settings.log_dir = str(tmp_path / "logs")
        mock_settings.database_type = "postgres"
        dirs = protected_directories()
        assert len(dirs) == 4


# --- folder adoption ---------------------------------------------------------

def test_adoption_allows_absent_directory(tmp_path: Path):
    check_folder_adoption(tmp_path / "does-not-exist", TARGET_ID)  # no raise


def test_adoption_allows_empty_directory(tmp_path: Path):
    target = tmp_path / "empty"
    target.mkdir()
    check_folder_adoption(target, TARGET_ID)  # no raise


def test_adoption_rejects_non_empty_without_manifest(tmp_path: Path):
    target = tmp_path / "occupied"
    target.mkdir()
    (target / "my-notes.md").write_text("hello")
    with pytest.raises(SyncPathError):
        check_folder_adoption(target, TARGET_ID)


def test_adoption_allows_matching_manifest(tmp_path: Path):
    target = tmp_path / "vault"
    target.mkdir()
    write_manifest(target, target_id=TARGET_ID, schema_version=1, generated_at="2026-09-12T00:00:00Z")
    check_folder_adoption(target, TARGET_ID)  # no raise


def test_adoption_rejects_foreign_manifest(tmp_path: Path):
    target = tmp_path / "vault"
    target.mkdir()
    write_manifest(target, target_id=uuid.uuid4(), schema_version=1, generated_at="2026-09-12T00:00:00Z")
    with pytest.raises(SyncPathError):
        check_folder_adoption(target, TARGET_ID)


def test_adoption_rejects_a_file_at_the_path(tmp_path: Path):
    target = tmp_path / "not-a-dir"
    target.write_text("x")
    with pytest.raises(SyncPathError):
        check_folder_adoption(target, TARGET_ID)


def test_read_manifest_returns_none_for_malformed_json(tmp_path: Path):
    target = tmp_path / "vault"
    (target / ".journiv").mkdir(parents=True)
    (target / ".journiv" / "manifest.json").write_text("{not json")
    assert read_manifest(target) is None


# --- atomic write -------------------------------------------------------------

def test_atomic_write_creates_file_with_exact_content(tmp_path: Path):
    path = tmp_path / "note.md"
    atomic_write_bytes(path, b"hello world")
    assert path.read_bytes() == b"hello world"


def test_atomic_write_leaves_no_temp_file_on_success(tmp_path: Path):
    path = tmp_path / "note.md"
    atomic_write_bytes(path, b"hello")
    assert list(tmp_path.iterdir()) == [path]


def test_atomic_write_overwrites_existing_file_atomically(tmp_path: Path):
    path = tmp_path / "note.md"
    path.write_text("old")
    atomic_write_bytes(path, b"new")
    assert path.read_bytes() == b"new"


def test_atomic_write_never_touches_a_file_that_only_looks_like_a_temp_file(tmp_path: Path):
    path = tmp_path / "note.md"
    lookalike = tmp_path / "note.md.journiv-tmp"
    lookalike.write_text("the user's own file")
    atomic_write_bytes(path, b"final content")
    assert path.read_bytes() == b"final content"
    assert lookalike.read_text() == "the user's own file"
    assert not any(is_journiv_temp_file(p) for p in tmp_path.iterdir())


def test_only_journivs_random_temp_names_count_as_leftovers():
    assert is_journiv_temp_file(Path(".jv-0123456789abcdef.journiv-tmp"))
    assert not is_journiv_temp_file(Path(".note.md.0123456789abcdef.journiv-tmp"))
    assert not is_journiv_temp_file(Path("note.md.journiv-tmp"))
    assert not is_journiv_temp_file(Path(".note.md.journiv-tmp"))


def test_resolving_refuses_a_symlink_on_the_way_to_the_vault(tmp_path: Path):
    root = tmp_path / "sync"
    (root / "elsewhere").mkdir(parents=True)
    (root / "vault").symlink_to(root / "elsewhere", target_is_directory=True)
    with pytest.raises(SyncPathError):
        resolve_and_validate_target_path(str(root), "vault")


def test_a_linked_manifest_does_not_prove_ownership(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    elsewhere = tmp_path / "elsewhere"
    write_manifest(_mkdir(elsewhere), target_id=TARGET_ID, schema_version=1, generated_at="x")
    (vault / ".journiv").symlink_to(elsewhere / ".journiv", target_is_directory=True)
    assert read_manifest(vault) is None
    with pytest.raises(SyncPathError):
        check_folder_adoption(vault, TARGET_ID)


def test_a_failed_first_manifest_write_leaves_the_folder_adoptable(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    with patch(
        "app.services.markdown_vault.path_security.atomic_write_bytes", side_effect=OSError(28, "No space left")
    ):
        with pytest.raises(OSError):
            write_manifest(vault, target_id=TARGET_ID, schema_version=1, generated_at="x")
    assert list(vault.iterdir()) == []
    check_folder_adoption(vault, TARGET_ID)


def _mkdir(path: Path) -> Path:
    path.mkdir()
    return path


# --- directory tree creation --------------------------------------------------

def test_ensure_directory_tree_creates_nested_levels(tmp_path: Path):
    base = tmp_path / "vault"
    base.mkdir()
    target = base / "Moments" / "2026" / "09"
    ensure_directory_tree(base, target)
    assert target.is_dir()


def test_ensure_directory_tree_tolerates_existing_levels(tmp_path: Path):
    base = tmp_path / "vault"
    base.mkdir()
    target = base / "Moments" / "2026" / "09"
    ensure_directory_tree(base, target)
    ensure_directory_tree(base, target)  # second call: no raise, already exists


def test_ensure_directory_tree_rejects_a_file_where_a_directory_is_expected(tmp_path: Path):
    base = tmp_path / "vault"
    base.mkdir()
    (base / "Moments").write_text("not a directory")
    with pytest.raises(SyncPathError):
        ensure_directory_tree(base, base / "Moments" / "2026")


def test_ensure_directory_tree_rejects_a_symlink_to_a_directory(tmp_path: Path):
    from app.services.markdown_vault.path_security import (
        SyncPathError,
        ensure_directory_tree,
    )

    base = tmp_path / "vault"
    base.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (base / "Moments").symlink_to(outside, target_is_directory=True)

    with pytest.raises(SyncPathError):
        ensure_directory_tree(base, base / "Moments" / "2026")
    assert list(outside.iterdir()) == []


def test_atomic_copy_replaces_a_dangling_symlink_instead_of_following_it(tmp_path: Path):
    import hashlib

    from app.services.markdown_vault.path_security import atomic_copy_file

    source = tmp_path / "photo.jpg"
    source.write_bytes(b"image bytes")
    elsewhere = tmp_path / "elsewhere.jpg"
    dest = tmp_path / "vault-photo.jpg"
    dest.symlink_to(elsewhere)

    content_hash, size = atomic_copy_file(source, dest, chunk_size=4)

    assert not elsewhere.exists()
    assert not dest.is_symlink() and dest.read_bytes() == b"image bytes"
    assert (content_hash, size) == (f"sha256:{hashlib.sha256(b'image bytes').hexdigest()}", 11)


def test_is_contained_rejects_a_path_through_a_symlinked_folder(tmp_path: Path):
    from app.services.markdown_vault.path_security import is_contained

    vault = tmp_path / "vault"
    (vault / "Moments").mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    (vault / "People").symlink_to(outside, target_is_directory=True)

    assert is_contained(vault, "Moments/note.md")
    assert not is_contained(vault, "People/Alice.md")


def test_write_manifest_refuses_a_symlinked_journiv_folder(tmp_path: Path):
    vault = tmp_path / "vault"
    vault.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (vault / ".journiv").symlink_to(outside, target_is_directory=True)

    with pytest.raises(SyncPathError):
        write_manifest(vault, target_id=uuid.uuid4(), schema_version=1, generated_at="2026-01-01T00:00:00Z")
    assert list(outside.iterdir()) == []


def test_atomic_copy_keeps_the_times_but_not_the_permissions(tmp_path: Path):
    source = tmp_path / "photo.jpg"
    source.write_bytes(b"jpeg")
    source.chmod(0o400)
    os.utime(source, ns=(1_000_000_000, 2_000_000_000))
    dest = tmp_path / "copy.jpg"

    previous = os.umask(0o022)
    try:
        atomic_copy_file(source, dest)
    finally:
        os.umask(previous)
    assert dest.stat().st_mtime_ns == 2_000_000_000
    # Created as 0644 under a 022 umask, not copied from the 0400 source.
    assert dest.stat().st_mode & 0o777 == 0o644


def test_a_long_name_still_writes(tmp_path: Path):
    # 227 bytes: allowed as a name, too long once the old temp name added to it.
    path = tmp_path / ("界" * 70 + "-collision-2.md")
    assert len(path.name.encode()) > 220
    atomic_write_bytes(path, b"ok")
    assert path.read_bytes() == b"ok"
