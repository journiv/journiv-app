"""
The Markdown Sync reconcile writer — one SyncRun for one SyncTarget.

Change detection is the per-Moment render-input fingerprint (fingerprint.py):
an unchanged fingerprint skips rendering (the expensive part), a stat-based
drift check catches an on-disk edit metadata comparison can see, and every
write goes through path_security's atomic-write and containment primitives.
"""
import hashlib
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from uuid import UUID

from sqlmodel import Session, col, select

from app.core.logging_config import log_error
from app.core.time_utils import to_local, utc_now
from app.models.enums import (
    JobStatus,
    SyncDeletionMode,
    SyncEntityKind,
    SyncFileKind,
    SyncMediaMode,
    SyncRunMode,
)
from app.models.moment import Moment
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.models.sync_target_file import SyncTargetFile
from app.services.export_service import ExportService, cap_warnings
from app.services.markdown_vault import naming, stubs
from app.services.markdown_vault.bases import build_journiv_base
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.markdown_vault.frontmatter import JOURNIV_SCHEMA_VERSION
from app.services.markdown_vault.path_security import (
    TEMP_FILE_SUFFIX,
    SyncPathError,
    atomic_copy_file,
    atomic_write_bytes,
    check_folder_adoption,
    ensure_directory_tree,
    is_contained,
    resolve_and_validate_target_path,
    write_manifest,
)
from app.services.markdown_vault.readme import build_vault_readme
from app.utils.import_export.cancellation import JobCancelledError, raise_if_cancelled

MOMENT_CHUNK_SIZE = 500
SYNC_FAILED_MESSAGE = "The sync failed. The server log has the details."


class SyncConflictError(Exception):
    """Raised when the run cannot proceed at all (containment/adoption failure)."""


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


class SyncEngine:
    """Runs one SyncRun to completion against one SyncTarget's filesystem folder."""

    def __init__(self, db: Session, target: SyncTarget, run: SyncRun, sync_root: str):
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
            include_immich_originals=target.include_immich_originals,
            generate_stubs=target.generate_stubs,
            generate_base=target.generate_base,
            generate_readme=target.generate_readme,
        )
        self.stats = ReconcileStats()
        self.target_dir: Optional[Path] = None

    # -- top level -------------------------------------------------------

    def run_sync(self, *, cancellation_check: Optional[Callable[[], None]] = None) -> None:
        check = cancellation_check or (lambda: raise_if_cancelled(self.db, SyncRun, self.run.id))

        self.run.mark_running()
        self.db.add(self.run)
        self.db.commit()

        try:
            self.target_dir = self._validate_and_adopt()
            self._cleanup_stale_temp_files()
            check()

            self.builder.prepare()
            self._reconcile_stubs()
            check()

            self._reconcile_moments(cancellation_check=check)
            self._reconcile_orphans()
            self._write_extras()

            self.run.notes_written = self.stats.notes_written
            self.run.notes_skipped = self.stats.notes_skipped
            self.run.notes_moved = self.stats.notes_moved
            self.run.notes_deleted = self.stats.notes_deleted
            self.run.media_linked = self.stats.media_linked
            self.run.media_copied = self.stats.media_copied
            self.run.media_bytes = self.stats.media_bytes
            # A large vault can produce one warning per file; keep the run row small.
            for warning in cap_warnings(self.stats.warnings):
                self.run.add_warning(self._user_message(warning))

            self.run.mark_completed(
                {
                    "notes_written": self.stats.notes_written,
                    "notes_skipped": self.stats.notes_skipped,
                    "notes_moved": self.stats.notes_moved,
                    "notes_deleted": self.stats.notes_deleted,
                    "media_linked": self.stats.media_linked,
                    "media_copied": self.stats.media_copied,
                    "media_bytes": self.stats.media_bytes,
                },
                partial=bool(self.stats.warnings),
            )
            self.target.mark_run_succeeded(at=utc_now())
            if self.run.mode in (SyncRunMode.FULL, SyncRunMode.VERIFY):
                self.target.last_full_verify_at = utc_now()
            self.db.add(self.run)
            self.db.add(self.target)
            self.db.commit()

        except JobCancelledError:
            self.db.rollback()
            fresh_run = self.db.get(SyncRun, self.run.id)
            if fresh_run is not None and fresh_run.status != JobStatus.CANCELLED:
                fresh_run.mark_cancelled()
                self.db.add(fresh_run)
            self.db.commit()
            raise
        except Exception as exc:
            self.db.rollback()
            log_error(exc, sync_run_id=str(self.run.id), sync_target_id=str(self.target.id))
            message = (
                self._user_message(str(exc))
                if isinstance(exc, (SyncConflictError, SyncPathError))
                else SYNC_FAILED_MESSAGE
            )
            self.run.mark_failed(message)
            self.target.mark_run_failed(at=utc_now(), error=message)
            self.db.add(self.run)
            self.db.add(self.target)
            self.db.commit()
            raise

    def _user_message(self, message: str) -> str:
        """Show paths relative to the sync root, which users never see."""
        root = str(Path(self.sync_root).resolve())
        return message.replace(root + os.sep, "").replace(root, ".")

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
            try:
                path.unlink()
            except OSError:
                pass

    # -- tracked-file helpers ------------------------------------------------

    def _find_tracked_file(
        self, *, entity_kind: SyncEntityKind, entity_id: Optional[UUID], relative_path: str
    ) -> Optional[SyncTargetFile]:
        """
        Look up a row by `(entity_kind, entity_id)` when the entity has a
        real id (People/Tags/Journals/Moments); fall back to `relative_path`
        for kinds with no single owning entity (media, README, Journiv.base),
        where `relative_path` is the only thing that disambiguates rows.
        """
        if entity_id is not None:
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

    def _is_path_safe_to_write(self, relative_path: str, *, owner_row: Optional[SyncTargetFile]) -> bool:
        """
        Never overwrite a file Journiv did not track: if
        `relative_path` exists on disk but the only `SyncTargetFile` row at
        that path is not `owner_row` (or there is none at all), refuse.
        """
        assert self.target_dir is not None
        abs_path = self.target_dir / relative_path
        if not abs_path.exists():
            return True
        tracked = self._tracked_file_at_path(relative_path)
        if tracked is None:
            return False
        return owner_row is not None and tracked.id == owner_row.id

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
            content_hash = f"sha256:{hashlib.sha256(content).hexdigest()}"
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
            row.content_hash = content_hash
            row.input_fingerprint = input_fingerprint
            row.disk_size = stat_result.st_size
            row.disk_mtime_ns = stat_result.st_mtime_ns
            row.byte_size = byte_size
            row.written_at = utc_now()
        self.db.add(row)
        return row

    def _remove_tracked_file(self, row: SyncTargetFile) -> None:
        assert self.target_dir is not None
        abs_path = self.target_dir / row.relative_path
        if not is_contained(self.target_dir, row.relative_path):
            self.stats.warnings.append(f"{row.relative_path} is no longer inside the vault folder; left as it is.")
            self.db.delete(row)
            return
        if self.target.deletion_mode == SyncDeletionMode.ARCHIVE:
            archive_path = self.target_dir / "Deleted" / row.relative_path
            ensure_directory_tree(self.target_dir, archive_path.parent)
            try:
                if abs_path.exists():
                    os.replace(abs_path, archive_path)
            except OSError as exc:
                self.stats.warnings.append(f"Could not archive {row.relative_path}: {exc}")
        else:
            try:
                abs_path.unlink(missing_ok=True)
            except OSError as exc:
                self.stats.warnings.append(f"Could not delete {row.relative_path}: {exc}")
        self.db.delete(row)

    # -- stubs ---------------------------------------------------------------

    def _reconcile_stubs(self) -> None:
        if not self.target.generate_stubs:
            self._remove_all_of_kind(SyncFileKind.STUB)
            return

        specs = [
            (SyncEntityKind.PERSON, p.id, p.name, self.builder.people_paths[p.id],
             stubs.build_person_stub(stubs.PersonStubInput(p.id, p.name, p.nickname)))
            for p in self.builder.people
        ] + [
            (SyncEntityKind.TAG, t.id, t.name, self.builder.tag_paths[t.id],
             stubs.build_tag_stub(stubs.TagStubInput(t.id, t.name)))
            for t in self.builder.tags
        ] + [
            (SyncEntityKind.JOURNAL, j.id, j.title, self.builder.journal_paths[j.id],
             stubs.build_journal_stub(stubs.JournalStubInput(j.id, j.title)))
            for j in self.builder.journals
        ]

        seen_ids: Dict[SyncEntityKind, set] = {}
        for entity_kind, entity_id, _name, new_path, content in specs:
            seen_ids.setdefault(entity_kind, set()).add(entity_id)
            existing = self._find_tracked_file(
                entity_kind=entity_kind, entity_id=entity_id, relative_path=new_path
            )

            if existing is not None and existing.relative_path != new_path:
                self._move_tracked_file(existing, new_path)
                self.stats.notes_moved += 1

            if not self._is_path_safe_to_write(new_path, owner_row=existing):
                self.stats.warnings.append(f"{new_path} already exists and is not tracked by Journiv; skipped.")
                continue

            assert self.target_dir is not None
            abs_path = self.target_dir / new_path
            ensure_directory_tree(self.target_dir, abs_path.parent)
            data = content.encode("utf-8")
            atomic_write_bytes(abs_path, data)
            self._upsert_tracked_file(
                kind=SyncFileKind.STUB, entity_kind=entity_kind, entity_id=entity_id,
                relative_path=new_path, content=data, existing=existing,
            )

        # Orphaned stubs: tracked entities no longer present at all.
        for entity_kind in (SyncEntityKind.PERSON, SyncEntityKind.TAG, SyncEntityKind.JOURNAL):
            tracked = self.db.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == self.target.id,
                    col(SyncTargetFile.kind) == SyncFileKind.STUB,
                    col(SyncTargetFile.entity_kind) == entity_kind,
                )
            ).scalars().all()
            for row in tracked:
                if row.entity_id not in seen_ids.get(entity_kind, set()):
                    self._remove_tracked_file(row)
                    self.stats.notes_deleted += 1

    def _move_tracked_file(self, row: SyncTargetFile, new_relative_path: str) -> None:
        assert self.target_dir is not None
        old_abs = self.target_dir / row.relative_path
        new_abs = self.target_dir / new_relative_path
        ensure_directory_tree(self.target_dir, new_abs.parent)
        if not is_contained(self.target_dir, row.relative_path):
            self.stats.warnings.append(f"{row.relative_path} is no longer inside the vault folder; not moved.")
            return
        if old_abs.exists():
            try:
                os.replace(old_abs, new_abs)
            except OSError as exc:
                self.stats.warnings.append(f"Could not move {row.relative_path} -> {new_relative_path}: {exc}")

    def _remove_all_of_kind(self, kind: SyncFileKind) -> None:
        tracked = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.kind) == kind,
            )
        ).scalars().all()
        for row in tracked:
            self._remove_tracked_file(row)
            self.stats.notes_deleted += 1

    # -- moments ---------------------------------------------------------------

    def _reconcile_moments(self, *, cancellation_check: Callable[[], None]) -> None:
        moment_paths = self.builder.moment_paths
        all_moment_ids = sorted(moment_paths.keys(), key=lambda m: str(m))

        resume_from = self.run.resume_cursor
        if resume_from:
            all_moment_ids = [m for m in all_moment_ids if str(m) > resume_from]

        for chunk_start in range(0, len(all_moment_ids), MOMENT_CHUNK_SIZE):
            chunk_ids = all_moment_ids[chunk_start : chunk_start + MOMENT_CHUNK_SIZE]
            self._reconcile_chunk(chunk_ids)
            self.run.resume_cursor = str(chunk_ids[-1])
            self.run.heartbeat()
            self.run.update_progress(chunk_start + len(chunk_ids), len(all_moment_ids) + chunk_start)
            self.db.add(self.run)
            self.db.commit()
            cancellation_check()

    def _resolve_moment_target_path(self, moment: Moment, existing: Optional[SyncTargetFile]) -> str:
        """
        A brand new Moment (no tracked row) gets the freshly collision-
        resolved path from `builder.moment_paths` — there is no prior state
        to respect. An already-tracked Moment keeps its frozen slug and
        short id, rebasing only the date/time prefix and folder when the
        occurred date actually changed (section 4.2): a retitle must never
        rename the file, and this is what makes that true under continuous
        sync rather than only in a one-shot Tier 1 export.
        """
        if existing is None:
            return self.builder.moment_paths[moment.id]
        local_dt = to_local(moment.logged_at_utc, moment.logged_timezone)
        return naming.rebase_moment_path(
            existing.relative_path,
            new_occurred_date=local_dt.date(),
            new_occurred_time=local_dt.time(),
        )

    def _reconcile_chunk(self, chunk_ids: List[UUID]) -> None:
        moments = list(
            self.db.execute(select(Moment).where(col(Moment.id).in_(chunk_ids))).scalars().all()
        )
        prefetch = self.export_service._build_moment_prefetch(moments, include_media=True)
        extra = self.export_service._build_tags_and_goals_prefetch(chunk_ids)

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
                    or self._has_content_drifted(existing)
                )
            else:
                needs_render = (
                    existing is None
                    or existing.input_fingerprint != fingerprint
                    or self._has_drifted(existing)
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
        abs_path = self.target_dir / row.relative_path
        try:
            stat_result = abs_path.stat()
        except OSError:
            return True  # tracked but missing — must be recreated
        return stat_result.st_size != row.disk_size or stat_result.st_mtime_ns != row.disk_mtime_ns

    def _has_content_drifted(self, row: SyncTargetFile) -> bool:
        """
        Verify mode's real check: content-hash the file Journiv
        actually wrote and compare against the hash recorded when it wrote it,
        catching a manual edit `_has_drifted`'s stat comparison would miss
        (same size, a preserved or spoofed mtime).
        """
        assert self.target_dir is not None
        abs_path = self.target_dir / row.relative_path
        try:
            content = abs_path.read_bytes()
        except OSError:
            return True  # tracked but missing — must be recreated
        return f"sha256:{hashlib.sha256(content).hexdigest()}" != row.content_hash

    def _write_moment(
        self, *, moment, entry, media_rows, tags_for_moment, goal_logs_for_moment,
        people_ids_for_moment, mood_activity_links, prefetch, new_path, existing, fingerprint,
    ) -> None:
        assert self.target_dir is not None

        if existing is not None and existing.relative_path != new_path:
            self._move_tracked_file(existing, new_path)
            self.stats.notes_moved += 1

        if not self._is_path_safe_to_write(new_path, owner_row=existing):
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

        for media_entry in media_entries:
            self._write_media_entry(moment_id=moment.id, media_entry=media_entry)

    def _write_media_entry(self, *, moment_id: UUID, media_entry) -> None:
        assert self.target_dir is not None
        if media_entry.source_path is None or not media_entry.source_path.exists():
            return
        dest = self.target_dir / media_entry.path
        if dest.is_symlink():
            # A link Journiv did not make; following it could write anywhere.
            self.stats.warnings.append(f"{media_entry.path} is a symlink; left as it is.")
            return
        if dest.exists():
            return  # already present; never re-copy unchanged media

        ensure_directory_tree(self.target_dir, dest.parent)
        linked = False
        hashed: Optional[Tuple[str, int]] = None
        if self.target.media_mode == SyncMediaMode.LINK_OR_COPY:
            try:
                if media_entry.source_path.stat().st_dev == dest.parent.stat().st_dev:
                    # os.link fails rather than follow anything at `dest`.
                    os.link(media_entry.source_path, dest)
                    linked = True
                    hashed = _hash_file(dest)
            except OSError:
                linked = False
        if not linked:
            # Streamed through a temp file: never the whole file in memory,
            # and never written through whatever sits at `dest`.
            hashed = atomic_copy_file(media_entry.source_path, dest)

        # Tracked by relative_path (see _find_tracked_file) since a media
        # file has no single owning entity id in this schema. Not re-hashed
        # on later runs: `dest.exists()` above skips unchanged media.
        assert hashed is not None
        self._upsert_tracked_file(
            kind=SyncFileKind.MEDIA, entity_kind=SyncEntityKind.MEDIA, entity_id=None,
            relative_path=media_entry.path, hashed=hashed,
        )
        if linked:
            self.stats.media_linked += 1
        else:
            self.stats.media_copied += 1
        self.stats.media_bytes += hashed[1]
        _ = moment_id  # media files are grouped under Media/<moment_id>/ but tracked by path, not entity id

    # -- orphans -----------------------------------------------------------

    def _reconcile_orphans(self) -> None:
        in_scope_ids = set(self.builder.moment_paths.keys())
        tracked_ids = self.db.execute(
            select(SyncTargetFile.entity_id).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
            )
        ).scalars().all()
        orphan_ids = [mid for mid in tracked_ids if mid not in in_scope_ids]
        if not orphan_ids:
            return
        rows = self.db.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == self.target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
                col(SyncTargetFile.entity_id).in_(orphan_ids),
            )
        ).scalars().all()
        for row in rows:
            self._remove_tracked_file(row)
            self.stats.notes_deleted += 1

    # -- extras (README / Journiv.base) --------------------------------------

    def _write_extras(self) -> None:
        assert self.target_dir is not None
        if self.target.generate_readme:
            content = build_vault_readme(generated_at=utc_now())
            self._write_extra_file("README.md", SyncFileKind.README, content)
        else:
            self._remove_all_of_kind(SyncFileKind.README)

        if self.target.generate_base:
            try:
                content = build_journiv_base()
                self._write_extra_file("Journiv.base", SyncFileKind.BASE, content)
            except Exception as exc:  # isolated, failure-tolerant (section 4.8)
                self.stats.warnings.append(f"Could not generate Journiv.base: {exc}")
        else:
            self._remove_all_of_kind(SyncFileKind.BASE)

    def _write_extra_file(self, relative_path: str, kind: SyncFileKind, content: str) -> None:
        assert self.target_dir is not None
        existing = self._find_tracked_file(
            entity_kind=SyncEntityKind.NONE, entity_id=None, relative_path=relative_path
        )
        abs_path = self.target_dir / relative_path
        data = content.encode("utf-8")
        atomic_write_bytes(abs_path, data)
        self._upsert_tracked_file(
            kind=kind, entity_kind=SyncEntityKind.NONE, entity_id=None,
            relative_path=relative_path, content=data, existing=existing,
        )


def _hash_file(path: Path, chunk_size: int = 1024 * 1024) -> Tuple[str, int]:
    """`("sha256:<hex>", byte_size)` of a file, read in chunks."""
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while chunk := f.read(chunk_size):
            digest.update(chunk)
            size += len(chunk)
    return f"sha256:{digest.hexdigest()}", size
