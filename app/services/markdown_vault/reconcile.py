"""
The Markdown Sync reconcile writer — one SyncRun for one SyncTarget.

Change detection is the per-Moment render-input fingerprint (fingerprint.py):
an unchanged fingerprint skips rendering (the expensive part), a stat-based
drift check catches an on-disk edit metadata comparison can see, and every
write goes through path_security's atomic-write and containment primitives.

Progress is committed every few writes, so a crash or a failure loses at most
one small batch of tracking. A file Journiv wrote whose row was lost anyway
(a killed worker, a rolled-back batch, a folder re-pointed back) still carries
Journiv's id for its entity, and the next run takes it back rather than
skipping it forever.
"""
import hashlib
import os
import stat
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple
from uuid import UUID

from sqlalchemy import and_, func, or_, update
from sqlmodel import Session, col, select

from app.core.access import entry_record_owned_by, visible_journal_ids
from app.core.logging_config import log_error
from app.core.time_utils import to_local, utc_now
from app.models.entry import Entry
from app.models.enums import (
    JobStatus,
    SyncDeletionMode,
    SyncEntityKind,
    SyncFileKind,
    SyncMediaMode,
    SyncRunMode,
)
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.moment_person_link import MomentPersonLink
from app.models.moment_tag_link import MomentTagLink
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.models.sync_target_file import SyncTargetFile
from app.services.export_service import ExportService, cap_warnings
from app.services.markdown_vault import naming, stubs
from app.services.markdown_vault.bases import build_journiv_base
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.markdown_vault.frontmatter import JOURNIV_SCHEMA_VERSION
from app.services.markdown_vault.path_security import (
    MANIFEST_DIRNAME,
    TEMP_FILE_SUFFIX,
    SyncPathError,
    acquire_vault_lock,
    atomic_copy_file,
    atomic_write_bytes,
    check_folder_adoption,
    ensure_directory_tree,
    is_contained,
    is_journiv_temp_file,
    read_manifest,
    release_vault_lock,
    resolve_and_validate_target_path,
    temp_path_for,
    write_manifest,
)
from app.services.markdown_vault.readme import build_vault_readme
from app.services.markdown_vault.run_control import lock_target_row
from app.utils.import_export.cancellation import JobCancelledError

MOMENT_CHUNK_SIZE = 500
# Commit tracking and refresh the heartbeat this often. Small enough that a
# failure loses little and SQLite's write lock is never held for long.
WRITE_BATCH_SIZE = 25
ORPHAN_BATCH_SIZE = 500
SYNC_FAILED_MESSAGE = "The sync failed. The server log has the details."
# Enough for the frontmatter of a Moment with hundreds of tags and people.
_IDENTITY_READ_BYTES = 256 * 1024

# The frontmatter key that names each entity kind's id, and the stub `type`.
_ID_KEYS: Dict[SyncEntityKind, Tuple[str, Optional[str]]] = {
    SyncEntityKind.MOMENT: ("journiv_moment_id", None),
    SyncEntityKind.PERSON: ("journiv_person_id", "person"),
    SyncEntityKind.TAG: ("journiv_tag_id", "tag"),
    SyncEntityKind.JOURNAL: ("journiv_journal_id", "journal"),
}

Identity = Callable[[Path], bool]


class SyncConflictError(Exception):
    """Raised when the run cannot proceed at all (containment/adoption failure)."""


class SyncRunStoppedError(Exception):
    """The run is no longer running (the reaper gave up on it); stop writing."""


@dataclass
class ReconcileStats:
    notes_written: int = 0
    notes_skipped: int = 0
    notes_moved: int = 0
    notes_deleted: int = 0
    media_linked: int = 0
    media_copied: int = 0
    media_bytes: int = 0
    warnings: List[str] = field(default_factory=list)


def _reason(exc: BaseException) -> str:
    """An OS error's reason without its paths, which can be server paths."""
    if isinstance(exc, OSError) and exc.strerror:
        return exc.strerror
    return type(exc).__name__


def _hash_file(path: Path, chunk_size: int = 1024 * 1024) -> Tuple[str, int]:
    """`("sha256:<hex>", byte_size)` of a file, read in chunks."""
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while chunk := f.read(chunk_size):
            digest.update(chunk)
            size += len(chunk)
    return f"sha256:{digest.hexdigest()}", size


def _content_hash(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def _read_head(path: Path, limit: int = _IDENTITY_READ_BYTES) -> Optional[str]:
    """
    The start of a regular file, up to the end of its frontmatter block
    (or `limit` bytes), or None for a symlink or unreadable file.
    """
    try:
        if path.is_symlink() or not path.is_file():
            return None
        chunks: List[bytes] = []
        size = 0
        with open(path, "rb") as f:
            while size < limit:
                chunk = f.read(min(8192, limit - size))
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
                if b"\n---" in b"".join(chunks)[3:]:
                    break
        return b"".join(chunks).decode("utf-8", errors="replace")
    except OSError:
        return None


def _same_bytes(path: Path, data: bytes) -> bool:
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size != len(data):
            return False
        return path.read_bytes() == data
    except OSError:
        return False


def _frontmatter_fields(text: str) -> Dict[str, str]:
    """The top-level `key: value` lines of a note's frontmatter block."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: Dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return fields
        if line[:1].isspace() or ":" not in line:
            continue
        key, _, value = line.partition(":")
        fields[key.strip()] = value.strip().strip("'\"")
    return {}  # never closed: not a frontmatter block


def journiv_note_identity(entity_kind: SyncEntityKind, entity_id: UUID) -> Identity:
    """Matches a note or stub Journiv wrote for exactly this entity."""
    id_key, stub_type = _ID_KEYS[entity_kind]

    def matches(path: Path) -> bool:
        head = _read_head(path)
        if head is None:
            return False
        fields = _frontmatter_fields(head)
        if fields.get("journiv_managed") != "true" or fields.get(id_key) != str(entity_id):
            return False
        if stub_type is None:
            return "type" not in fields
        return fields.get("type") == stub_type

    return matches


class SyncEngine:
    """Runs one SyncRun to completion against one SyncTarget's filesystem folder."""

    def __init__(self, db: Session, target: SyncTarget, run: SyncRun, sync_root: str):
        self._vault_lock: Optional[int] = None
        self.db = db
        self.target = target
        self.run = run
        self.sync_root = sync_root
        self.export_service = ExportService(db)
        self.builder = MarkdownVaultBuilder(
            self.export_service,
            target.user_id,
            export_type=target.scope,
            journal_ids=target.journal_ids,
            include_media=target.media_mode != SyncMediaMode.NONE,
            generate_stubs=target.generate_stubs,
            generate_base=target.generate_base,
            generate_readme=target.generate_readme,
            include_drafts=target.include_drafts,
            include_archived=target.include_archived,
            include_entryless=target.include_entryless,
        )
        # A journal the user lost access to is skipped, not a failed run
        self.builder.skip_unavailable_journals = True
        self.stats = ReconcileStats()
        self.target_dir: Optional[Path] = None
        self._check: Callable[[], None] = self._check_still_running
        self._writes_since_save = 0

    # -- top level -------------------------------------------------------

    def run_sync(self, *, cancellation_check: Optional[Callable[[], None]] = None) -> None:
        self._check = cancellation_check or self._check_still_running

        if self.run.status == JobStatus.PENDING:
            # process_sync_run claims the run itself; direct callers don't.
            self.run.mark_running()
            self.db.add(self.run)
            self.db.commit()

        # Progress is committed every few writes; expiring every loaded row
        # at each commit would make the builder re-load them one by one.
        expire_on_commit = self.db.expire_on_commit
        self.db.expire_on_commit = False
        try:
            self._run()
        finally:
            self.db.expire_on_commit = expire_on_commit
            release_vault_lock(self._vault_lock)
            self._vault_lock = None

    def _run(self) -> None:
        try:
            self.target_dir = self._validate_and_adopt()
            self._cleanup_stale_temp_files()
            self._check()

            self.builder.reserved_journal_names = [
                naming.StubNamingInput(journal_id, Path(path).stem)
                for journal_id, path in self._lost_journal_stubs().items()
            ]
            self.builder.prepare()
            # Removals first, so a path they free can be reused in this run.
            self._reconcile_orphans()
            if self.target.media_mode == SyncMediaMode.NONE:
                self._remove_all_of_kind(SyncFileKind.MEDIA)
            self._reconcile_stubs()
            self._save_progress()

            self._reconcile_moments()
            self._write_extras()
            self.stats.warnings.extend(self.builder.warnings)
            self._update_target_totals()

            # A large vault can produce one warning per file; keep the run row small.
            warnings = [self._user_message(w) for w in cap_warnings(self.stats.warnings)]
            counts = {
                "notes_written": self.stats.notes_written,
                "notes_skipped": self.stats.notes_skipped,
                "notes_moved": self.stats.notes_moved,
                "notes_deleted": self.stats.notes_deleted,
                "media_linked": self.stats.media_linked,
                "media_copied": self.stats.media_copied,
                "media_bytes": self.stats.media_bytes,
            }
            now = utc_now()
            finished = self._finish(
                status=JobStatus.PARTIAL if warnings else JobStatus.COMPLETED,
                progress=100,
                # Output-affecting settings can't change during a run, so this
                # is the generation it applied (read back by settings_pending_sync).
                result_data={**counts, "config_generation": self.target.config_generation},
                warnings=warnings or None,
                completed_at=now,
                only_if_not_cancelled=True,
                values=counts,
            )
            if not finished:
                # Cancelled after the last check: it ends as cancelled, with
                # what it wrote still tracked.
                self._finish(status=JobStatus.CANCELLED, completed_at=now, values=counts)
            if finished:
                self.target.mark_run_succeeded(at=now)
                if self.run.mode in (SyncRunMode.FULL, SyncRunMode.VERIFY):
                    self.target.last_full_verify_at = now
            else:
                # Cancelled or reaped at the last moment: the files written
                # are tracked, but the run doesn't count as a success.
                self.target.last_run_at = now
            self.db.add(self.target)
            self.db.commit()
            self.db.refresh(self.run)

        except JobCancelledError:
            self._keep_progress()
            self._finish(status=JobStatus.CANCELLED, completed_at=utc_now())
            self.target.last_run_at = utc_now()
            self.db.add(self.target)
            self.db.commit()
            self.db.refresh(self.run)
            raise
        except SyncRunStoppedError:
            # The reaper already marked it failed; keep what was written.
            self._keep_progress()
            self.db.refresh(self.run)
        except Exception as exc:
            self._keep_progress()
            log_error(exc, sync_run_id=str(self.run.id), sync_target_id=str(self.target.id))
            message = (
                self._user_message(str(exc))
                if isinstance(exc, (SyncConflictError, SyncPathError))
                else SYNC_FAILED_MESSAGE
            )
            now = utc_now()
            if self._finish(status=JobStatus.FAILED, errors=[message], completed_at=now):
                self.target.mark_run_failed(at=now, error=message)
                self.db.add(self.target)
            self.db.commit()
            self.db.refresh(self.run)
            raise

    def _finish(
        self, *, only_if_not_cancelled: bool = False, values: Optional[Dict[str, Any]] = None, **fields: Any
    ) -> bool:
        """
        Move the run out of RUNNING, unless something else already has (a
        cancel, or the reaper). Conditional, so neither overwrites the other.
        `only_if_not_cancelled` also leaves a run whose cancel was requested.
        """
        # The target row first, then the run: the order every writer uses.
        lock_target_row(self.db, self.target.id)
        conditions = [col(SyncRun.id) == self.run.id, col(SyncRun.status) == JobStatus.RUNNING]
        if only_if_not_cancelled:
            conditions.append(col(SyncRun.cancel_requested_at).is_(None))
        result = self.db.execute(
            update(SyncRun)
            .where(*conditions)
            .values(**fields, **(values or {}))
            .execution_options(synchronize_session=False)
        )
        return getattr(result, "rowcount", 0) == 1

    def _keep_progress(self) -> None:
        """Commit the tracking written so far, or drop it if the session is broken."""
        try:
            self.db.commit()
        except Exception:
            self.db.rollback()

    def _check_still_running(self) -> None:
        row = self.db.execute(
            select(SyncRun.status, SyncRun.cancel_requested_at).where(col(SyncRun.id) == self.run.id)
        ).first()
        if row is None or row[0] == JobStatus.CANCELLED or row[1] is not None:
            raise JobCancelledError()
        if row[0] != JobStatus.RUNNING:
            raise SyncRunStoppedError()

    def _save_progress(self) -> None:
        self._writes_since_save = 0
        self.run.heartbeat()
        self.db.add(self.run)
        self.db.commit()
        self._check()

    def _after_write(self) -> None:
        self._writes_since_save += 1
        if self._writes_since_save >= WRITE_BATCH_SIZE:
            self._save_progress()

    def _user_message(self, message: str) -> str:
        """Show paths relative to the sync root, which users never see."""
        root = str(Path(self.sync_root).resolve())
        return message.replace(root + os.sep, "").replace(root, ".")

    def _update_target_totals(self) -> None:
        self.target.note_count = self.db.execute(
            select(func.count()).select_from(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.kind) == SyncFileKind.NOTE,
            )
        ).scalar_one()
        self.target.media_bytes = self.db.execute(
            select(func.coalesce(func.sum(SyncTargetFile.byte_size), 0)).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.kind) == SyncFileKind.MEDIA,
            )
        ).scalar_one()

    # -- validation --------------------------------------------------------

    def _validate_and_adopt(self) -> Path:
        other_paths = list(
            self.db.execute(
                select(SyncTarget.relative_path).where(col(SyncTarget.id) != self.target.id)
            ).scalars().all()
        )
        try:
            target_dir = resolve_and_validate_target_path(
                self.sync_root, self.target.relative_path, other_target_relative_paths=other_paths
            )
            check_folder_adoption(target_dir, self.target.id)
        except SyncPathError as exc:
            raise SyncConflictError(str(exc)) from exc

        ensure_directory_tree(Path(self.sync_root).resolve(), target_dir)
        # Take the writer lock before marking the folder as this target's,
        # and only then check the run is still live: a worker that stalled
        # after the adoption check must not claim a folder that was cleaned
        # up, or handed to another sync, in the meantime.
        manifest_dir = target_dir / MANIFEST_DIRNAME
        try:
            if not manifest_dir.exists() and not manifest_dir.is_symlink():
                manifest_dir.mkdir()
            self._vault_lock = acquire_vault_lock(target_dir)
        except (SyncPathError, OSError) as exc:
            raise SyncConflictError(str(exc)) from exc
        self._check()
        try:
            check_folder_adoption(target_dir, self.target.id)
        except SyncPathError as exc:
            raise SyncConflictError(str(exc)) from exc
        manifest = read_manifest(target_dir)
        if (
            manifest is None
            or manifest.target_id != str(self.target.id)
            or manifest.schema_version != JOURNIV_SCHEMA_VERSION
        ):
            write_manifest(
                target_dir,
                target_id=self.target.id,
                schema_version=JOURNIV_SCHEMA_VERSION,
                generated_at=utc_now().isoformat(),
            )
        return target_dir

    def _cleanup_stale_temp_files(self) -> None:
        if self.target_dir is None:
            return
        for path in self.target_dir.rglob(f"*{TEMP_FILE_SUFFIX}"):
            if not is_journiv_temp_file(path):
                continue  # not one of Journiv's random temp names
            try:
                path.unlink()
            except OSError:
                pass

    # -- tracked-file helpers ------------------------------------------------

    def _find_tracked_file(
        self, *, entity_kind: SyncEntityKind, entity_id: Optional[UUID], relative_path: str
    ) -> Optional[SyncTargetFile]:
        """
        Look up a row by `(entity_kind, entity_id)` for kinds with one file
        per entity (People/Tags/Journals/Moments); by `relative_path` for the
        rest (media, of which a Moment can have many, README, Journiv.base).
        """
        if entity_id is not None and entity_kind != SyncEntityKind.MEDIA:
            return self.db.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == self.target.id,
                    col(SyncTargetFile.entity_kind) == entity_kind,
                    col(SyncTargetFile.entity_id) == entity_id,
                )
            ).scalars().first()
        return self._tracked_file_at_path(relative_path)

    def _tracked_file_at_path(self, relative_path: str) -> Optional[SyncTargetFile]:
        return self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.relative_path) == relative_path,
            )
        ).scalars().first()

    def _free_stale_row_at(self, relative_path: str, *, owner_row: Optional[SyncTargetFile]) -> bool:
        """
        Another row tracking `relative_path` whose file is gone is stale:
        drop it so the path can be reused. False when that file still exists.
        """
        assert self.target_dir is not None
        other = self._tracked_file_at_path(relative_path)
        if other is None or (owner_row is not None and other.id == owner_row.id):
            return True
        abs_path = self.target_dir / relative_path
        if abs_path.exists() or abs_path.is_symlink():
            return False
        self.db.delete(other)
        self.db.flush()
        return True

    def _is_path_safe_to_write(
        self,
        relative_path: str,
        *,
        owner_row: Optional[SyncTargetFile],
        identity: Optional[Identity] = None,
    ) -> bool:
        """
        Never overwrite a file Journiv did not write. A path is safe when
        nothing is there, when the row tracking it is `owner_row`, or when the
        untracked file there passes `identity`: Journiv's own output for this
        same entity, whose row was lost.
        """
        assert self.target_dir is not None
        if not is_contained(self.target_dir, relative_path):
            # A folder on the way was swapped for a link out of the vault.
            raise SyncPathError(f"{relative_path} is no longer inside the vault folder.")
        abs_path = self.target_dir / relative_path
        tracked = self._tracked_file_at_path(relative_path)
        if tracked is not None and owner_row is not None and tracked.id == owner_row.id:
            return True
        if not abs_path.exists() and not abs_path.is_symlink():
            return self._free_stale_row_at(relative_path, owner_row=owner_row)
        if tracked is not None:
            return False
        return identity is not None and not abs_path.is_symlink() and identity(abs_path)

    def _upsert_tracked_file(
        self,
        *,
        kind: SyncFileKind,
        entity_kind: SyncEntityKind,
        entity_id: Optional[UUID],
        relative_path: str,
        content: Optional[bytes] = None,
        input_fingerprint: Optional[str] = None,
        existing: Optional[SyncTargetFile] = None,
        hashed: Optional[Tuple[str, int]] = None,
    ) -> SyncTargetFile:
        """`content` is what was written; a streamed copy passes `hashed` instead."""
        assert self.target_dir is not None
        abs_path = self.target_dir / relative_path
        stat_result = abs_path.stat()
        if hashed is not None:
            content_hash, byte_size = hashed
        else:
            assert content is not None
            content_hash = _content_hash(content)
            byte_size = len(content)

        row = existing or self._find_tracked_file(
            entity_kind=entity_kind, entity_id=entity_id, relative_path=relative_path
        )
        if row is None:
            row = SyncTargetFile(
                sync_target_id=self.target.id,
                kind=kind,
                entity_kind=entity_kind,
                entity_id=entity_id,
                relative_path=relative_path,
                content_hash=content_hash,
                input_fingerprint=input_fingerprint,
                disk_size=stat_result.st_size,
                disk_mtime_ns=stat_result.st_mtime_ns,
                byte_size=byte_size,
                written_at=utc_now(),
            )
        else:
            row.relative_path = relative_path
            row.entity_id = entity_id
            row.content_hash = content_hash
            row.input_fingerprint = input_fingerprint
            row.disk_size = stat_result.st_size
            row.disk_mtime_ns = stat_result.st_mtime_ns
            row.byte_size = byte_size
            row.written_at = utc_now()
        self.db.add(row)
        self.db.flush()
        return row

    def _remove_tracked_file(self, row: SyncTargetFile) -> bool:
        """
        Delete or archive a tracked file, then its row. On failure the row
        stays, with a warning, so the next run tries again. A file that is
        already gone counts as removed.
        """
        assert self.target_dir is not None
        abs_path = self.target_dir / row.relative_path
        if not is_contained(self.target_dir, row.relative_path):
            # Refused, but still Journiv's to remove once the folder is put back.
            self.stats.warnings.append(f"{row.relative_path} is no longer inside the vault folder; left as it is.")
            return False
        try:
            if self.target.deletion_mode == SyncDeletionMode.ARCHIVE:
                if abs_path.exists() or abs_path.is_symlink():
                    self._archive(abs_path, row.relative_path)
            else:
                abs_path.unlink(missing_ok=True)
        except (OSError, SyncPathError) as exc:
            action = "archive" if self.target.deletion_mode == SyncDeletionMode.ARCHIVE else "delete"
            self.stats.warnings.append(f"Could not {action} {row.relative_path}: {_reason(exc)}")
            return False
        self.db.delete(row)
        self.db.flush()
        return True

    def _archive(self, abs_path: Path, relative_path: str) -> None:
        """
        Move a file to `Deleted/<path>`, or `Deleted/<stem> 2<ext>`... when an
        earlier copy is there. A hard link is created first, which fails
        rather than replace anything, so even a file appearing meanwhile is
        never overwritten.
        """
        assert self.target_dir is not None
        archive = self.target_dir / "Deleted" / relative_path
        ensure_directory_tree(self.target_dir, archive.parent)
        for number in range(1, 10_000):
            candidate = archive if number == 1 else archive.with_name(f"{archive.stem} {number}{archive.suffix}")
            try:
                os.link(abs_path, candidate, follow_symlinks=False)
            except FileExistsError:
                continue
            except OSError:
                # No hard links here: check, then move.
                if candidate.exists() or candidate.is_symlink():
                    continue
                os.replace(abs_path, candidate)
                return
            abs_path.unlink()
            return
        raise OSError(f"no free archive name for {relative_path}")

    def _move_tracked_file(
        self, row: SyncTargetFile, new_relative_path: str, *, identity: Optional[Identity] = None
    ) -> bool:
        """
        Move a tracked file and record its new path. False, with a warning,
        when it can't be moved; the row keeps its old path and the next run
        tries again.
        """
        assert self.target_dir is not None
        old_path = row.relative_path
        if not is_contained(self.target_dir, old_path) or not is_contained(self.target_dir, new_relative_path):
            self.stats.warnings.append(f"{old_path} is no longer inside the vault folder; not moved.")
            return False
        old_abs = self.target_dir / old_path
        new_abs = self.target_dir / new_relative_path

        if not self._free_stale_row_at(new_relative_path, owner_row=row):
            self.stats.warnings.append(f"Could not move {old_path}: {new_relative_path} is already in use.")
            return False
        if new_abs.exists() or new_abs.is_symlink():
            if identity is None or new_abs.is_symlink() or not identity(new_abs):
                self.stats.warnings.append(
                    f"Could not move {old_path}: {new_relative_path} already exists and is not tracked by Journiv."
                )
                return False
            # Journiv's own copy is already there (a move whose row was
            # lost); keep it and drop the old one.
            try:
                old_abs.unlink(missing_ok=True)
            except OSError as exc:
                self.stats.warnings.append(f"Could not delete {old_path}: {_reason(exc)}")
                return False
        else:
            try:
                ensure_directory_tree(self.target_dir, new_abs.parent)
                if old_abs.exists() or old_abs.is_symlink():
                    os.replace(old_abs, new_abs)
            except (OSError, SyncPathError) as exc:
                self.stats.warnings.append(f"Could not move {old_path} to {new_relative_path}: {_reason(exc)}")
                return False

        row.relative_path = new_relative_path
        self.db.add(row)
        self.db.flush()
        return True

    def _remove_all_of_kind(self, kind: SyncFileKind) -> None:
        tracked = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.kind) == kind,
            )
        ).scalars().all()
        for row in tracked:
            if self._remove_tracked_file(row) and kind in (SyncFileKind.NOTE, SyncFileKind.STUB):
                self.stats.notes_deleted += 1

    def _is_unchanged(self, row: Optional[SyncTargetFile], relative_path: str, data: bytes) -> bool:
        """The tracked file already holds exactly `data` and nobody edited it."""
        if row is None or row.relative_path != relative_path or row.content_hash != _content_hash(data):
            return False
        # Verify reads the file itself: a same-size edit can keep its mtime.
        if self.run.mode == SyncRunMode.VERIFY:
            return not self._has_content_drifted(row)
        return not self._has_drifted(row)

    # -- stubs ---------------------------------------------------------------

    def _reconcile_stubs(self) -> None:
        if not self.target.generate_stubs:
            self._remove_all_of_kind(SyncFileKind.STUB)
            return

        specs = [
            (SyncEntityKind.PERSON, p.id, self.builder.people_paths[p.id],
             stubs.build_person_stub(stubs.PersonStubInput(p.id, p.name, p.nickname)))
            for p in self.builder.people
        ] + [
            (SyncEntityKind.TAG, t.id, self.builder.tag_paths[t.id],
             stubs.build_tag_stub(stubs.TagStubInput(t.id, t.name)))
            for t in self.builder.tags
        ] + [
            (SyncEntityKind.JOURNAL, j.id, self.builder.journal_paths[j.id],
             stubs.build_journal_stub(stubs.JournalStubInput(j.id, j.title)))
            for j in self.builder.journals
        ]

        # Orphaned stubs first: a deleted Person's path may now be a
        # renamed one's.
        seen_ids: Dict[SyncEntityKind, Set[UUID]] = {}
        for entity_kind, entity_id, _path, _content in specs:
            seen_ids.setdefault(entity_kind, set()).add(entity_id)
        tracked_stubs = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.kind) == SyncFileKind.STUB,
            )
        ).scalars().all()
        kept = self._stubs_kept_after_losing_access()
        for row in tracked_stubs:
            if (row.entity_kind, row.entity_id) in kept:
                continue
            if row.entity_id not in seen_ids.get(row.entity_kind, set()):
                if self._remove_tracked_file(row):
                    self.stats.notes_deleted += 1

        assert self.target_dir is not None
        self._stage_stubs_in_the_way(specs)
        for entity_kind, entity_id, new_path, content in specs:
            identity = journiv_note_identity(entity_kind, entity_id)
            existing = self._find_tracked_file(
                entity_kind=entity_kind, entity_id=entity_id, relative_path=new_path
            )
            if existing is not None and existing.relative_path != new_path:
                if not self._move_tracked_file(existing, new_path, identity=identity):
                    continue
                self.stats.notes_moved += 1

            data = content.encode("utf-8")
            if self._is_unchanged(existing, new_path, data):
                continue
            if not self._is_path_safe_to_write(new_path, owner_row=existing, identity=identity):
                self.stats.warnings.append(f"{new_path} already exists and is not tracked by Journiv; skipped.")
                continue

            abs_path = self.target_dir / new_path
            ensure_directory_tree(self.target_dir, abs_path.parent)
            atomic_write_bytes(abs_path, data)
            self._upsert_tracked_file(
                kind=SyncFileKind.STUB, entity_kind=entity_kind, entity_id=entity_id,
                relative_path=new_path, content=data, existing=existing,
            )
            self._after_write()

    def _lost_journal_stubs(self) -> Dict[UUID, str]:
        """The paths of tracked journal notes whose journal is still in
        Journiv, but which the user can no longer see or export."""
        self.builder.scope  # noqa: B018 - resolving it lists the skipped journals
        rows = self.db.execute(
            select(SyncTargetFile.entity_id, SyncTargetFile.relative_path)
            .join(Journal, col(Journal.id) == col(SyncTargetFile.entity_id))
            .where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.JOURNAL,
                or_(
                    col(Journal.id).notin_(visible_journal_ids(self.target.user_id)),
                    col(Journal.id).in_(self.builder.skipped_journal_ids),
                ),
            )
        ).all()
        return {journal_id: path for journal_id, path in rows if journal_id is not None}

    def _stubs_kept_after_losing_access(self) -> Set[Tuple[SyncEntityKind, UUID]]:
        """
        The notes kept by `_kept_after_losing_access` link to their journal,
        people and tags, so those stay too. Runs after the orphans are gone:
        every note still tracked is staying in the folder.
        """
        kept = {(SyncEntityKind.JOURNAL, journal_id) for journal_id in self._lost_journal_stubs()}
        if not kept:
            return kept
        tracked_notes = select(SyncTargetFile.entity_id).where(
            col(SyncTargetFile.sync_target_id) == self.target.id,
            col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
        )
        for kind, entity_id, moment_id in (
            (SyncEntityKind.PERSON, MomentPersonLink.person_id, MomentPersonLink.moment_id),
            (SyncEntityKind.TAG, MomentTagLink.tag_id, MomentTagLink.moment_id),
        ):
            linked = self.db.execute(
                select(entity_id).where(col(moment_id).in_(tracked_notes)).distinct()
            ).scalars()
            kept.update((kind, linked_id) for linked_id in linked)
        return kept

    def _stage_stubs_in_the_way(self, specs) -> None:
        """
        Tags (or People, Journals) that swap names would each wait for the
        other's path forever. Move every tracked stub that sits where another
        stub is going, and is itself going elsewhere, to a temp name first.
        A crash in between is harmless: the temp file is cleared next run
        and the stub written again.
        """
        assert self.target_dir is not None
        destinations = {new_path for _kind, _id, new_path, _content in specs}
        new_path_by_entity = {(kind, entity_id): new_path for kind, entity_id, new_path, _content in specs}
        rows: List[SyncTargetFile] = []
        ordered = sorted(destinations)
        for start in range(0, len(ordered), 500):  # well under any bound-parameter limit
            rows.extend(self.db.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == self.target.id,
                    col(SyncTargetFile.kind) == SyncFileKind.STUB,
                    col(SyncTargetFile.relative_path).in_(ordered[start:start + 500]),
                )
            ).scalars().all())
        for row in rows:
            going_to = new_path_by_entity.get((row.entity_kind, row.entity_id))
            if going_to is None or going_to == row.relative_path:
                continue
            if not is_contained(self.target_dir, row.relative_path):
                continue
            old_abs = self.target_dir / row.relative_path
            staged = temp_path_for(old_abs)
            try:
                if old_abs.exists() and not old_abs.is_symlink():
                    os.replace(old_abs, staged)
            except OSError as exc:
                self.stats.warnings.append(f"Could not move {row.relative_path}: {_reason(exc)}")
                continue
            row.relative_path = staged.relative_to(self.target_dir).as_posix()
            self.db.add(row)
            self.db.flush()

    # -- moments ---------------------------------------------------------------

    def _reconcile_moments(self) -> None:
        all_moment_ids = sorted(self.builder.moment_paths.keys(), key=lambda m: str(m))
        total = len(all_moment_ids)
        for chunk_start in range(0, total, MOMENT_CHUNK_SIZE):
            chunk_ids = all_moment_ids[chunk_start : chunk_start + MOMENT_CHUNK_SIZE]
            self._reconcile_chunk(chunk_ids)
            self.run.update_progress(chunk_start + len(chunk_ids), total)
            self._save_progress()

    def _resolve_moment_target_path(self, moment: Moment, existing: Optional[SyncTargetFile]) -> str:
        """
        A brand new Moment (no tracked row) gets the freshly collision-
        resolved path from `builder.moment_paths`. An already-tracked Moment
        keeps its frozen slug and short id, rebasing only the date/time
        prefix and folder when the occurred date changed: a retitle never
        renames the file.
        """
        if existing is None:
            return self.builder.moment_paths[moment.id]
        local_dt = to_local(moment.logged_at_utc, moment.logged_timezone)
        try:
            return naming.rebase_moment_path(
                existing.relative_path,
                new_occurred_date=local_dt.date(),
                new_occurred_time=local_dt.time(),
            )
        except ValueError:
            # Not a name Journiv would make; start again from the fresh one.
            return self.builder.moment_paths[moment.id]

    def _reconcile_chunk(self, chunk_ids: List[UUID]) -> None:
        moments = list(
            self.db.execute(select(Moment).where(col(Moment.id).in_(chunk_ids))).scalars().all()
        )
        # Re-check scope now: a Moment listed at the start may have become a
        # draft, or its journal archived, since.
        still_in_scope = self.builder.moment_ids_still_in_scope(chunk_ids)
        # Includes Moments deleted since the run listed them.
        gone = {i for i in chunk_ids if i not in still_in_scope}
        for moment_id in gone - self._kept_after_losing_access(gone):
            self._remove_moment_files(moment_id)
        moments = [m for m in moments if m.id in still_in_scope]
        prefetch = self.export_service._build_moment_prefetch(moments, include_media=True)
        extra = self.export_service._build_tags_and_goals_prefetch(chunk_ids, self.target.user_id)
        media_rows_by_moment: Dict[UUID, List[SyncTargetFile]] = {}
        for media_row in self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.MEDIA,
                col(SyncTargetFile.entity_id).in_(chunk_ids),
            )
        ).scalars().all():
            media_rows_by_moment.setdefault(media_row.entity_id, []).append(media_row)

        tracked_rows = {
            row.entity_id: row
            for row in self.db.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == self.target.id,
                    col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
                    col(SyncTargetFile.entity_id).in_(chunk_ids),
                )
            ).scalars().all()
        }

        for moment in moments:
            entry = prefetch["entry_map"].get(moment.id)
            media_rows = sorted(prefetch["media_map"].get(moment.id, []), key=lambda m: str(m.id))
            tags_for_moment = extra["tags_by_moment"].get(moment.id, [])
            goal_logs_for_moment = extra["goal_logs_by_moment"].get(moment.id, [])
            people_ids_for_moment = prefetch["people_links_by_moment"].get(moment.id, [])
            mood_activity_links = prefetch["links_by_moment"].get(moment.id, [])

            fingerprint = self.builder.compute_moment_fingerprint(
                moment=moment, entry=entry, media_rows=media_rows,
                tags_for_moment=tags_for_moment, goal_logs_for_moment=goal_logs_for_moment,
                people_ids_for_moment=people_ids_for_moment, mood_activity_links=mood_activity_links,
                prefetch=prefetch, config_generation=self.target.config_generation,
            )

            existing = tracked_rows.get(moment.id)
            new_path = self._resolve_moment_target_path(moment, existing)

            if self.run.mode == SyncRunMode.FULL:
                needs_render = True
            elif self.run.mode == SyncRunMode.VERIFY:
                needs_render = (
                    existing is None
                    or existing.input_fingerprint != fingerprint
                    or existing.relative_path != new_path
                    or self._has_content_drifted(existing)
                    or any(self._has_content_drifted(r) for r in media_rows_by_moment.get(moment.id, []))
                )
            else:
                needs_render = (
                    existing is None
                    or existing.input_fingerprint != fingerprint
                    or existing.relative_path != new_path
                    or self._has_drifted(existing)
                    or any(self._has_drifted(r) for r in media_rows_by_moment.get(moment.id, []))
                )
            if not needs_render:
                self.stats.notes_skipped += 1
                continue

            self._write_moment(
                moment=moment, entry=entry, media_rows=media_rows,
                tags_for_moment=tags_for_moment, goal_logs_for_moment=goal_logs_for_moment,
                people_ids_for_moment=people_ids_for_moment, mood_activity_links=mood_activity_links,
                prefetch=prefetch, new_path=new_path, existing=existing, fingerprint=fingerprint,
            )

    def _has_drifted(self, row: SyncTargetFile) -> bool:
        assert self.target_dir is not None
        try:
            stat_result = os.lstat(self.target_dir / row.relative_path)
        except OSError:
            return True  # tracked but missing — must be recreated
        if stat.S_ISLNK(stat_result.st_mode):
            return True
        return stat_result.st_size != row.disk_size or stat_result.st_mtime_ns != row.disk_mtime_ns

    def _has_content_drifted(self, row: SyncTargetFile) -> bool:
        """
        Verify mode's real check: content-hash the file Journiv actually
        wrote and compare against the hash recorded when it wrote it,
        catching a manual edit `_has_drifted`'s stat comparison would miss
        (same size, a preserved or spoofed mtime).
        """
        assert self.target_dir is not None
        abs_path = self.target_dir / row.relative_path
        try:
            if abs_path.is_symlink():
                return True
            return _hash_file(abs_path)[0] != row.content_hash
        except OSError:
            return True  # tracked but missing — must be recreated

    def _write_moment(
        self, *, moment, entry, media_rows, tags_for_moment, goal_logs_for_moment,
        people_ids_for_moment, mood_activity_links, prefetch, new_path, existing, fingerprint,
    ) -> None:
        assert self.target_dir is not None
        identity = journiv_note_identity(SyncEntityKind.MOMENT, moment.id)

        if existing is not None and existing.relative_path != new_path:
            if not self._move_tracked_file(existing, new_path, identity=identity):
                return  # warned; the fingerprint stays old, so the next run retries
            self.stats.notes_moved += 1

        if not self._is_path_safe_to_write(new_path, owner_row=existing, identity=identity):
            self.stats.warnings.append(f"{new_path} already exists and is not tracked by Journiv; skipped.")
            return

        note_entry, media_entries = self.builder._build_one_moment(
            moment=moment, entry=entry, media_rows=media_rows,
            tags_for_moment=tags_for_moment, goal_logs_for_moment=goal_logs_for_moment,
            people_ids_for_moment=people_ids_for_moment, mood_activity_links=mood_activity_links,
            moment_path=new_path, prefetch=prefetch,
        )

        abs_path = self.target_dir / new_path
        ensure_directory_tree(self.target_dir, abs_path.parent)
        data = note_entry.content.encode("utf-8")
        atomic_write_bytes(abs_path, data)
        self._upsert_tracked_file(
            kind=SyncFileKind.NOTE, entity_kind=SyncEntityKind.MOMENT, entity_id=moment.id,
            relative_path=new_path, content=data, input_fingerprint=fingerprint, existing=existing,
        )
        self.stats.notes_written += 1

        all_media_written = True
        # A hard link shares the file itself: editing it in the folder would
        # change another member's original in Journiv, so theirs are copied.
        may_link = (
            self.target.media_mode == SyncMediaMode.LINK_OR_COPY
            and moment.user_id == self.target.user_id
        )
        failed_stems: Set[str] = set()
        for media_entry in media_entries:
            if not self._write_media_entry(
                moment_id=moment.id, media_entry=media_entry, may_link=may_link
            ):
                all_media_written = False
                failed_stems.add(str(Path(media_entry.path).with_suffix("")).lower())
        # Keep only the previous rendition of a failed replacement copy; other
        # removed attachments on the same Moment are still cleaned up.
        if not self._remove_stale_media(
            moment.id,
            keep={m.path for m in media_entries},
            keep_stems=failed_stems,
        ):
            all_media_written = False
        if not all_media_written:
            # Leave the note due, so the next run tries the media again
            # even though nothing about the Moment changes.
            note_row = self._find_tracked_file(
                entity_kind=SyncEntityKind.MOMENT, entity_id=moment.id, relative_path=new_path
            )
            if note_row is not None:
                note_row.input_fingerprint = None
                self.db.add(note_row)
                self.db.flush()
        self._after_write()

    def _remove_moment_files(self, moment_id: UUID) -> None:
        """A Moment that left scope mid-run: its note and media, by the deletion setting."""
        rows = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind).in_([SyncEntityKind.MOMENT, SyncEntityKind.MEDIA]),
                col(SyncTargetFile.entity_id) == moment_id,
            )
        ).scalars().all()
        for row in rows:
            is_note = row.kind == SyncFileKind.NOTE
            if self._remove_tracked_file(row) and is_note:
                self.stats.notes_deleted += 1

    def _write_media_entry(self, *, moment_id: UUID, media_entry, may_link: bool) -> bool:
        """One media file; a failure is a warning, never the whole run. True when it is in place."""
        try:
            return self._copy_media(moment_id=moment_id, media_entry=media_entry, may_link=may_link)
        except (OSError, SyncPathError) as exc:
            self.stats.warnings.append(f"Could not copy {media_entry.path}: {_reason(exc)}")
            return False

    def _tracked_media_is_current(
        self, row: SyncTargetFile, source: Path, dest: Path, *, may_link: bool
    ) -> bool:
        """
        The tracked copy still holds the source's bytes, nobody edited it,
        and unless it may be one, it is not a hard link to Journiv's own file.
        """
        if not may_link:
            try:
                if os.path.samefile(source, dest):
                    return False
            except OSError:
                return False
        drifted = (
            self._has_content_drifted(row)
            if self.run.mode in (SyncRunMode.VERIFY, SyncRunMode.FULL)
            else self._has_drifted(row)
        )
        if drifted:
            return False
        try:
            if source.stat().st_size != row.byte_size:
                return False
        except OSError:
            return False
        # Same size: compare bytes, so a different photo under the same
        # name is not kept. Only reached when the note is being rendered.
        return _hash_file(source)[0] == row.content_hash

    def _copy_media(self, *, moment_id: UUID, media_entry, may_link: bool) -> bool:
        assert self.target_dir is not None
        source = media_entry.source_path
        if source is None or not source.exists():
            self.stats.warnings.append(f"Could not copy {media_entry.path}: the original file is missing.")
            return False
        if not is_contained(self.target_dir, media_entry.path):
            self.stats.warnings.append(f"{media_entry.path} is no longer inside the vault folder; skipped.")
            return False
        dest = self.target_dir / media_entry.path
        if dest.is_symlink():
            # A link Journiv did not make; following it could write anywhere.
            self.stats.warnings.append(f"{media_entry.path} is a symlink; left as it is.")
            return False

        row = self._tracked_file_at_path(media_entry.path)
        if dest.exists():
            if row is not None:
                if row.entity_id != moment_id:
                    row.entity_id = moment_id
                    self.db.add(row)
                if self._tracked_media_is_current(row, source, dest, may_link=may_link):
                    return True  # never re-copy unchanged media
                # Journiv's own file, out of date: replace it below.
            elif dest.is_file() and _hash_file(dest)[0] == _hash_file(source)[0]:
                if not may_link and os.path.samefile(source, dest):
                    # Journiv's own link from Link mode: same bytes, so
                    # replace it below with an independent copy.
                    pass
                else:
                    # Journiv's own copy whose row was lost: track it again.
                    self._upsert_tracked_file(
                        kind=SyncFileKind.MEDIA, entity_kind=SyncEntityKind.MEDIA, entity_id=moment_id,
                        relative_path=media_entry.path, hashed=_hash_file(dest),
                    )
                    return True
            else:
                self.stats.warnings.append(
                    f"{media_entry.path} already exists and is not tracked by Journiv; skipped."
                )
                return False
        elif not self._free_stale_row_at(media_entry.path, owner_row=row):
            return False

        ensure_directory_tree(self.target_dir, dest.parent)
        linked = False
        hashed: Optional[Tuple[str, int]] = None
        if may_link:
            try:
                if source.stat().st_dev == dest.parent.stat().st_dev:
                    # os.link fails rather than follow anything at `dest`, so
                    # link beside it and swap it in.
                    staged = temp_path_for(dest)
                    os.link(source, staged)
                    try:
                        os.replace(staged, dest)
                    except OSError:
                        staged.unlink(missing_ok=True)
                        raise
                    linked = True
                    hashed = _hash_file(dest)
            except OSError:
                linked = False
        if not linked:
            # Streamed through a temp file: never the whole file in memory,
            # and never written through whatever sits at `dest`.
            hashed = atomic_copy_file(source, dest)

        assert hashed is not None
        self._upsert_tracked_file(
            kind=SyncFileKind.MEDIA, entity_kind=SyncEntityKind.MEDIA, entity_id=moment_id,
            relative_path=media_entry.path, hashed=hashed, existing=row,
        )
        if linked:
            self.stats.media_linked += 1
        else:
            self.stats.media_copied += 1
        self.stats.media_bytes += hashed[1]
        return True

    def _remove_stale_media(
        self, moment_id: UUID, *, keep: Set[str], keep_stems: Optional[Set[str]] = None
    ) -> bool:
        """Media this Moment no longer has, or no longer includes."""
        rows = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.MEDIA,
                col(SyncTargetFile.entity_id) == moment_id,
            )
        ).scalars().all()
        protected_stems = keep_stems or set()
        removed_all = True
        for row in rows:
            if row.relative_path in keep:
                continue
            if str(Path(row.relative_path).with_suffix("")).lower() in protected_stems:
                continue
            if not self._remove_tracked_file(row):
                removed_all = False
        return removed_all

    # -- orphans -----------------------------------------------------------

    def _reconcile_orphans(self) -> None:
        """Notes and media of Moments that are deleted or no longer in scope."""
        in_scope_ids = set(self.builder.moment_paths.keys())
        tracked = self.db.execute(
            select(SyncTargetFile.id, SyncTargetFile.entity_id).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind).in_([SyncEntityKind.MOMENT, SyncEntityKind.MEDIA]),
            )
        ).all()
        out_of_scope = {entity_id for _row_id, entity_id in tracked if entity_id not in in_scope_ids}
        kept = self._kept_after_losing_access(out_of_scope)
        orphan_row_ids = [
            row_id
            for row_id, entity_id in tracked
            if entity_id not in in_scope_ids and entity_id not in kept
        ]
        for batch in _batches(orphan_row_ids, ORPHAN_BATCH_SIZE):
            rows = self.db.execute(
                select(SyncTargetFile).where(col(SyncTargetFile.id).in_(batch))
            ).scalars().all()
            for row in rows:
                is_note = row.kind == SyncFileKind.NOTE
                if self._remove_tracked_file(row) and is_note:
                    self.stats.notes_deleted += 1
            self._save_progress()

    def _kept_after_losing_access(self, entity_ids: Set[UUID]) -> Set[UUID]:
        """Of the out-of-scope Moments, those still in Journiv that the user
        lost the right to export: they left or were removed, became a viewer,
        or may now export only their own entries. Their files stay in the
        folder (media is tracked by its Moment, so it stays too): losing
        access never deletes what the user already has (sharing plan §5.7.8)."""
        user_id = self.target.user_id
        scope = self.builder.scope
        lost = or_(
            col(Entry.journal_id).notin_(visible_journal_ids(user_id)),
            col(Entry.journal_id).in_(self.builder.skipped_journal_ids),
            and_(
                col(Entry.journal_id).in_(scope.own_only),
                ~entry_record_owned_by(user_id),
            ),
        )
        kept: Set[UUID] = set()
        for batch in _batches(list(entity_ids), ORPHAN_BATCH_SIZE):
            kept.update(
                self.db.execute(
                    select(Entry.moment_id).where(col(Entry.moment_id).in_(batch), lost)
                ).scalars()
            )
        if kept:
            self.stats.warnings.append(
                f"Kept {len(kept)} notes from journals you can no longer see or export."
            )
        return kept

    # -- extras (README / Journiv.base) --------------------------------------

    def _write_extras(self) -> None:
        assert self.target_dir is not None
        if self.target.generate_readme:
            # Dated by when the vault started, so it doesn't change every run.
            readme = build_vault_readme(generated_at=self.target.created_at)
            readme_bytes = readme.encode("utf-8")
            # Only the exact README Journiv writes; a README of the user's
            # own that merely starts the same way is left alone.
            self._write_extra_file(
                "README.md", SyncFileKind.README, readme,
                identity=lambda path: _same_bytes(path, readme_bytes),
            )
        else:
            self._remove_all_of_kind(SyncFileKind.README)

        if self.target.generate_base:
            try:
                base = build_journiv_base()
                base_bytes = base.encode("utf-8")
                self._write_extra_file(
                    "Journiv.base", SyncFileKind.BASE, base,
                    identity=lambda path: _same_bytes(path, base_bytes),
                )
            except Exception as exc:  # isolated: the rest of the vault works without it
                self.stats.warnings.append(f"Could not generate Journiv.base: {_reason(exc)}")
        else:
            self._remove_all_of_kind(SyncFileKind.BASE)

    def _write_extra_file(
        self, relative_path: str, kind: SyncFileKind, content: str, *, identity: Identity
    ) -> None:
        assert self.target_dir is not None
        existing = self._find_tracked_file(
            entity_kind=SyncEntityKind.NONE, entity_id=None, relative_path=relative_path
        )
        data = content.encode("utf-8")
        if self._is_unchanged(existing, relative_path, data):
            return
        if not self._is_path_safe_to_write(relative_path, owner_row=existing, identity=identity):
            self.stats.warnings.append(f"{relative_path} already exists and is not tracked by Journiv; skipped.")
            return
        atomic_write_bytes(self.target_dir / relative_path, data)
        self._upsert_tracked_file(
            kind=kind, entity_kind=SyncEntityKind.NONE, entity_id=None,
            relative_path=relative_path, content=data, existing=existing,
        )


def _batches(items: List[Any], size: int) -> Iterable[List[Any]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]
