"""
Path containment, folder adoption, and atomic-write primitives for Markdown
Sync's filesystem target.

The most security-sensitive part of Markdown Sync: this module is what makes
"Journiv owns everything under this folder, and nothing outside it" a real
guarantee rather than a hope. Every function here is re-checked on every
write, not only at configuration time — a symlink can be introduced later.
"""
import hashlib
import json
import os
import re
import secrets

try:
    import fcntl
except ImportError:  # not on Windows; Journiv runs on Linux
    fcntl = None  # type: ignore[assignment]
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional, Tuple
from uuid import UUID

from app.core.config import settings

MANIFEST_DIRNAME = ".journiv"
MANIFEST_FILENAME = "manifest.json"
TEMP_FILE_SUFFIX = ".journiv-tmp"
# `.jv-<16 hex>.journiv-tmp`: random, so a file of the user's never matches,
# short whatever the final name's length (filesystems cap a name at 255
# bytes), and created with O_EXCL, so Journiv never writes through one.
TEMP_FILE_RE = re.compile(r"^\.jv-[0-9a-f]{16}" + re.escape(TEMP_FILE_SUFFIX) + "$")

_VALID_SEGMENT_RE = re.compile(r"^[^\x00]+$")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")


class SyncPathError(ValueError):
    """A human, specific path-validation failure — safe to surface to the UI."""


def validate_relative_subpath(subpath: str) -> str:
    """
    Reject anything that is not a plain relative path: empty, absolute
    (POSIX or a Windows drive letter), a `..` segment anywhere, a NUL byte,
    or an empty segment. Returns the normalised (`/`-joined) form.
    """
    if not subpath or not subpath.strip():
        raise SyncPathError("Choose a folder inside the sync directory.")
    if "\x00" in subpath:
        raise SyncPathError("That folder name is not allowed.")
    if subpath.startswith("/") or subpath.startswith("\\"):
        raise SyncPathError("That folder is outside the allowed sync directory.")
    if _WINDOWS_DRIVE_RE.match(subpath):
        raise SyncPathError("That folder is outside the allowed sync directory.")

    raw_segments = re.split(r"[\\/]+", subpath.strip())
    segments = [s for s in raw_segments if s != ""]
    if not segments:
        raise SyncPathError("Choose a folder inside the sync directory.")
    for segment in segments:
        if segment in (".", ".."):
            raise SyncPathError("That folder is outside the allowed sync directory.")
        if not _VALID_SEGMENT_RE.match(segment):
            raise SyncPathError("That folder name is not allowed.")

    return "/".join(segments)


def _sqlite_database_directory() -> Optional[Path]:
    if settings.database_type != "sqlite":
        return None
    url = settings.effective_database_url
    prefix = "sqlite:///"
    if not url.startswith(prefix):
        return None
    return Path(url[len(prefix):]).parent


def protected_directories() -> List[Path]:
    """
    Directories Markdown Sync may never point at or contain: Journiv's own media, export, import-temp and log directories,
    plus the SQLite database directory when running on SQLite.
    """
    candidates = [
        Path(settings.media_root),
        Path(settings.export_dir),
        Path(settings.import_temp_dir),
        Path(settings.log_dir),
    ]
    sqlite_dir = _sqlite_database_directory()
    if sqlite_dir is not None:
        candidates.append(sqlite_dir)
    return [p.resolve() for p in candidates]


def _overlaps(a: Path, b: Path) -> bool:
    return a == b or a.is_relative_to(b) or b.is_relative_to(a)


def resolve_and_validate_target_path(
    sync_root: str,
    relative_path: str,
    *,
    other_target_relative_paths: Iterable[str] = (),
) -> Path:
    """
    Resolve `sync_root / relative_path` and enforce every containment rule:
    the result stays inside `sync_root`, is not the root itself, does not
    overlap a protected Journiv directory, and does not overlap any other
    sync target's folder (neither a parent nor a child of one). Call this
    before every write, not only when the target is first configured.
    """
    normalized = validate_relative_subpath(relative_path)
    root = Path(sync_root).resolve()
    # A folder on the way swapped for a symlink would resolve somewhere
    # else, even inside the root, and look empty or adoptable there.
    current = root
    for part in normalized.split("/"):
        current = current / part
        if current.is_symlink():
            raise SyncPathError("That folder is a link to somewhere else. Choose a real folder.")
    candidate = (root / normalized).resolve()

    if not candidate.is_relative_to(root):
        raise SyncPathError("That folder is outside the allowed sync directory.")
    if candidate == root:
        raise SyncPathError("Choose a subfolder, not the sync directory itself.")

    for protected in protected_directories():
        if _overlaps(candidate, protected):
            raise SyncPathError("That folder is used by Journiv itself and cannot be a sync destination.")

    for other in other_target_relative_paths:
        other_normalized = validate_relative_subpath(other)
        other_resolved = (root / other_normalized).resolve()
        if _overlaps(candidate, other_resolved):
            raise SyncPathError("Another sync target already uses this folder or a folder inside it.")

    return candidate


@dataclass(frozen=True)
class ManifestInfo:
    schema_version: int
    target_id: str
    generated_at: str


def read_manifest(target_dir: Path) -> Optional[ManifestInfo]:
    manifest_dir = target_dir / MANIFEST_DIRNAME
    manifest_path = manifest_dir / MANIFEST_FILENAME
    # Only a manifest that is really in this folder proves it is Journiv's.
    if manifest_dir.is_symlink() or manifest_path.is_symlink() or not manifest_path.is_file():
        return None
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    target_id = data.get("target_id")
    if not isinstance(target_id, str):
        return None
    return ManifestInfo(
        schema_version=data.get("journiv_schema", 1),
        target_id=target_id,
        generated_at=data.get("generated_at", ""),
    )


def check_folder_adoption(target_dir: Path, target_id: UUID) -> None:
    """
    A target folder must be provably Journiv's before anything is written to
    it. Exactly one of these must hold: the directory does not
    exist, it exists and is empty, or it carries a manifest for this exact
    target (re-adopting Journiv's own folder after a restore or re-point).
    Anything else — including a directory with files but no manifest, or a
    manifest for a *different* target — is refused.
    """
    if not target_dir.exists():
        return
    if not target_dir.is_dir():
        raise SyncPathError("That path exists and is not a folder.")

    entries = list(target_dir.iterdir())
    if not entries:
        return
    # Only Journiv's own metadata folder, without a manifest yet: a sync
    # that took the folder's lock but stopped before marking it.
    if len(entries) == 1 and entries[0].name == MANIFEST_DIRNAME and _is_bare_manifest_dir(entries[0]):
        return

    manifest = read_manifest(target_dir)
    if manifest is not None and manifest.target_id == str(target_id):
        return

    raise SyncPathError(
        "That folder already contains files Journiv did not put there. "
        "Choose an empty folder, or the folder Journiv previously synced to."
    )


def _is_bare_manifest_dir(path: Path) -> bool:
    if path.is_symlink() or not path.is_dir():
        return False
    return all(child.name == WRITER_LOCK_FILENAME and child.is_file() and not child.is_symlink()
               for child in path.iterdir())


def write_manifest(target_dir: Path, *, target_id: UUID, schema_version: int, generated_at: str) -> None:
    """
    Write `.journiv/manifest.json`. `target_dir` itself must already exist
    (the caller creates it via `ensure_directory_tree` as part of the run,
    since only the caller knows the validated root to build the tree from);
    only the `.journiv` bookkeeping directory is ensured here.
    """
    manifest_dir = target_dir / MANIFEST_DIRNAME
    created = False
    try:
        os.mkdir(manifest_dir)
        created = True
    except FileExistsError:
        # A `.journiv` symlink would send the manifest outside the vault.
        if manifest_dir.is_symlink() or not manifest_dir.is_dir():
            raise SyncPathError(f"{manifest_dir} exists and is not a directory") from None
    payload = json.dumps(
        {"journiv_schema": schema_version, "target_id": str(target_id), "generated_at": generated_at},
        indent=2,
    )
    try:
        atomic_write_bytes(manifest_dir / MANIFEST_FILENAME, payload.encode("utf-8"))
    except BaseException:
        # An empty `.journiv` left behind would make the folder look taken
        # by someone else, and the retry would refuse it.
        if created:
            try:
                manifest_dir.rmdir()
            except OSError:
                pass
        raise


def ensure_directory_tree(base: Path, path: Path) -> None:
    """
    Create every directory level between `base` (already validated and
    owned by the caller) and `path`, one `os.mkdir` at a time — tolerating a
    level that already exists (legitimate mid-run, when another note in the
    same folder was written first) rather than a single
    `mkdir(parents=True, exist_ok=True)`, which would silently succeed even
    over a symlink planted at an intermediate level. An existing level that is
    a symlink is refused, even one pointing at a directory, since following it
    could write outside the vault. A symlink swapped in after this check is
    the remaining race; full `dir_fd`-relative traversal is out of scope.
    """
    if path == base:
        return
    relative_parts = path.relative_to(base).parts
    current = base
    for part in relative_parts:
        current = current / part
        try:
            os.mkdir(current)
        except FileExistsError:
            # `is_dir()` follows symlinks, so check for one first.
            if current.is_symlink() or not current.is_dir():
                raise SyncPathError(f"{current} exists and is not a directory") from None


def is_contained(target_dir: Path, relative_path: str) -> bool:
    """
    True when `target_dir / relative_path` is inside `target_dir` once every
    folder on the way is resolved, so a folder swapped for a symlink can't
    send a delete or move elsewhere. The last part may itself be a symlink:
    unlinking or replacing one changes only the link.
    """
    parent = (target_dir / relative_path).parent
    try:
        return parent.resolve().is_relative_to(target_dir.resolve())
    except OSError:
        return False


_TEMP_FLAGS = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)


WRITER_LOCK_FILENAME = "writer.lock"


class VaultBusyError(SyncPathError):
    """Another process is still writing to this vault."""


def acquire_vault_lock(target_dir: Path) -> Optional[int]:
    """
    Hold `.journiv/writer.lock` for as long as this process writes to the
    vault. The kernel drops the lock when the process exits, so a worker
    that died frees the folder at once, while one that only stalled (and
    whose run the reaper gave up on) keeps it until it stops: a newer run
    or a delete can't write over it meanwhile. Returns the descriptor to
    pass to `release_vault_lock`; raises VaultBusyError when it is held.
    """
    if fcntl is None:
        return None
    manifest_dir = target_dir / MANIFEST_DIRNAME
    if manifest_dir.is_symlink() or not manifest_dir.is_dir():
        raise SyncPathError(f"{manifest_dir} is not a directory")
    fd = os.open(manifest_dir / WRITER_LOCK_FILENAME, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise VaultBusyError(
            "An earlier sync is still writing to this folder. Try again once it has stopped."
        ) from None
    except BaseException:
        os.close(fd)
        raise
    return fd


def release_vault_lock(fd: Optional[int]) -> None:
    if fd is not None:
        os.close(fd)  # closing the descriptor releases the lock


def temp_path_for(path: Path) -> Path:
    """A fresh random temp name beside `path`, which `is_journiv_temp_file` recognises."""
    return path.with_name(f".jv-{secrets.token_hex(8)}{TEMP_FILE_SUFFIX}")


def is_journiv_temp_file(path: Path) -> bool:
    """A temp file an interrupted Journiv write left behind."""
    return TEMP_FILE_RE.match(path.name) is not None


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """
    Write `data` to `path` atomically.

    `O_EXCL` guarantees Journiv creates the temp file rather than writing
    through something already planted there; `O_NOFOLLOW` stops a symlink at
    the temp path being followed. Be precise about what this does not do:
    `os.replace()` does not follow a symlink in the destination's *final*
    component, but it does resolve every *intermediate* directory, so a
    swapped directory symlink can still redirect the write — that residual
    window is accepted, not solved, here.
    """
    tmp_path = temp_path_for(path)
    # Outside the try: if this fails nothing was created, so nothing is removed.
    fd = os.open(tmp_path, _TEMP_FLAGS, 0o644)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def atomic_copy_file(source: Path, path: Path, *, chunk_size: int = 1024 * 1024) -> Tuple[str, int]:
    """
    Copy `source` to `path` the way `atomic_write_bytes` writes, streaming in
    chunks, and return `("sha256:<hex>", byte_size)` of what was written. A
    symlink at the temp path is not followed, and `os.replace` replaces a
    symlink at `path` rather than writing through it.
    """
    tmp_path = temp_path_for(path)
    digest = hashlib.sha256()
    size = 0
    # Outside the try: if this fails nothing was created, so nothing is removed.
    fd = os.open(tmp_path, _TEMP_FLAGS, 0o644)
    try:
        with os.fdopen(fd, "wb") as out, open(source, "rb") as src:
            while chunk := src.read(chunk_size):
                digest.update(chunk)
                size += len(chunk)
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        # Keep the source's times, not its permission bits: the vault's
        # files should all be readable the same way.
        source_stat = os.stat(source)
        os.utime(tmp_path, ns=(source_stat.st_atime_ns, source_stat.st_mtime_ns))
        os.replace(tmp_path, path)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise
    return f"sha256:{digest.hexdigest()}", size
