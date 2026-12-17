"""Removing the files a sync target wrote to its vault."""

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Sequence
from uuid import UUID

from sqlmodel import Session, col, select

from app.core.logging_config import log_error, log_warning
from app.models.sync_target import SyncTarget
from app.models.sync_target_file import SyncTargetFile
from app.services.markdown_vault.path_security import (
    MANIFEST_DIRNAME,
    SyncPathError,
    VaultBusyError,
    acquire_vault_lock,
    is_contained,
    read_manifest,
    release_vault_lock,
    resolve_and_validate_target_path,
)
from app.services.markdown_vault.run_control import lock_target

KEEP_TARGET = (
    "The vault's files could not all be removed, so the sync was kept. "
    "Check the folder and try again, or delete the sync and keep its files."
)


class VaultCleanupError(Exception):
    """The vault's files were not all removed; the message says why."""


@dataclass(frozen=True)
class _TrackedFile:
    relative_path: str
    content_hash: str
    disk_size: Optional[int]
    disk_mtime_ns: Optional[int]


@dataclass
class VaultCleanup:
    """
    A vault ready to be cleaned: its writer lock is held, and `tracked` was
    read under it, so no sync can add files until `finish` or `release`.
    `target_dir` is None when there is nothing on disk to remove.
    """

    target_id: UUID
    target_dir: Optional[Path] = None
    tracked: List[_TrackedFile] = field(default_factory=list)
    lock_fd: Optional[int] = None
    # Files left because their content is no longer what Journiv wrote.
    kept_changed: int = 0

    def release(self) -> None:
        release_vault_lock(self.lock_fd)
        self.lock_fd = None

    def finish(self) -> None:
        """Remove the tracked files and `.journiv`; raises VaultCleanupError if any can't be."""
        try:
            if self.target_dir is not None:
                self._remove_files(self.target_dir)
        finally:
            self.release()

    def _remove_files(self, target_dir: Path) -> None:
        failed = False
        for row in self.tracked:
            # Only through real folders inside the vault: a folder swapped for
            # a symlink, even one to another folder of the vault, must not
            # send the delete to a file that isn't Journiv's.
            if not is_contained(target_dir, row.relative_path) or _has_symlinked_folder(
                target_dir, row.relative_path
            ):
                failed = True  # keep the list, so the removal works once it is put back
                continue
            path = target_dir / row.relative_path
            try:
                if not path.is_symlink() and path.is_file() and not _is_journiv_output(path, row):
                    self.kept_changed += 1  # replaced or edited by the user: theirs now
                    continue
                path.unlink(missing_ok=True)
            except OSError as exc:
                log_error(exc, target_id=str(self.target_id), context="sync_vault_cleanup")
                failed = True
        if failed:
            raise VaultCleanupError(KEEP_TARGET)
        manifest_dir = target_dir / MANIFEST_DIRNAME
        if manifest_dir.is_dir() and not manifest_dir.is_symlink():
            try:
                shutil.rmtree(manifest_dir)
            except OSError as exc:
                log_error(exc, target_id=str(self.target_id), context="sync_vault_cleanup")
                raise VaultCleanupError(KEEP_TARGET) from None


def _has_symlinked_folder(target_dir: Path, relative_path: str) -> bool:
    current = target_dir
    for part in Path(relative_path).parts[:-1]:
        current = current / part
        if current.is_symlink():
            return True
    return False


def _is_journiv_output(path: Path, row: _TrackedFile) -> bool:
    """
    The file still holds the content Journiv wrote there. Always by content:
    a matching size and time can't authorize a delete that can't be undone.
    """
    from app.services.markdown_vault.reconcile import _hash_file

    return _hash_file(path)[0] == row.content_hash


def prepare_vault_cleanup(session: Session, target: SyncTarget, sync_root: str) -> VaultCleanup:
    """
    Check the folder is this target's vault, take its writer lock, then read
    the files to remove. Only from a folder whose manifest names this
    target, so another vault's files and metadata are never touched. Raises
    VaultCleanupError when the files can't be removed; holds the lock
    otherwise, until `finish` or `release`.
    """
    cleanup = VaultCleanup(target_id=target.id)

    def has_tracked() -> bool:
        return session.execute(
            select(SyncTargetFile.id).where(col(SyncTargetFile.sync_target_id) == target.id).limit(1)
        ).first() is not None

    try:
        target_dir = resolve_and_validate_target_path(sync_root, target.relative_path)
    except SyncPathError as exc:
        log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
        if has_tracked():
            raise VaultCleanupError(KEEP_TARGET) from None
        return cleanup
    if not target_dir.is_dir():
        if has_tracked():
            raise VaultCleanupError(KEEP_TARGET)
        return cleanup
    manifest = read_manifest(target_dir)
    if manifest is None or manifest.target_id != str(target.id):
        if not has_tracked():
            return cleanup  # never synced here: nothing of Journiv's to remove
        raise VaultCleanupError(
            "The folder isn't marked as this sync's vault, so its files were left alone. "
            "Delete the sync and keep its files instead."
        )

    try:
        cleanup.lock_fd = acquire_vault_lock(target_dir)
    except VaultBusyError as exc:
        raise VaultCleanupError(str(exc)) from None
    except (SyncPathError, OSError) as exc:
        log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
        raise VaultCleanupError(KEEP_TARGET) from None
    try:
        # Read under the lock: a sync that finished just before can't have
        # tracked files this list misses, and none can start until release.
        rows: Sequence[SyncTargetFile] = session.execute(
            select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
        ).scalars().all()
        cleanup.target_dir = target_dir
        cleanup.tracked = [
            _TrackedFile(r.relative_path, r.content_hash, r.disk_size, r.disk_mtime_ns) for r in rows
        ]
    except BaseException:
        cleanup.release()  # nothing else holds this cleanup, so nothing else could
        raise
    return cleanup


def remove_vault_files(session: Session, target: SyncTarget, sync_root: str) -> None:
    """Remove the files this target wrote now; raises VaultCleanupError if not all could be."""
    prepare_vault_cleanup(session, target, sync_root).finish()


@dataclass
class AccountVaultCleanup:
    """The vault cleanups for an account being deleted, and what was left behind."""

    cleanups: List[VaultCleanup] = field(default_factory=list)
    left_behind: List[str] = field(default_factory=list)

    def release(self) -> None:
        for cleanup in self.cleanups:
            cleanup.release()

    def finish(self) -> None:
        """After the account is deleted: remove the files. Best effort, logged."""
        for cleanup in self.cleanups:
            try:
                cleanup.finish()
            except VaultCleanupError as exc:
                self._leave(cleanup.target_id, str(exc))
            except Exception as exc:  # the account is already gone: never raise
                log_error(exc, target_id=str(cleanup.target_id), context="sync_vault_cleanup_account_delete")
                self._leave(cleanup.target_id, "The vault's files could not all be removed.")
            else:
                if cleanup.kept_changed:
                    self._leave(
                        cleanup.target_id,
                        f"{cleanup.kept_changed} file(s) changed since Journiv wrote them were kept.",
                    )

    def _leave(self, target_id: UUID, reason: str) -> None:
        self.left_behind.append(reason)
        log_warning(
            f"Markdown sync files left in place after account deletion: {reason}",
            target_id=str(target_id),
        )


def prepare_account_vault_cleanup(session: Session, user_id: UUID, sync_root: Optional[str]) -> AccountVaultCleanup:
    """
    Before an account is deleted: lock each of its sync targets (so a move or
    a new run waits) and its vault, and read what to remove. Nothing on disk
    changes until `finish`, which runs once the deletion is committed; call
    `release` instead if it isn't. Whatever can't be prepared is logged and
    left, and the account is deleted either way.
    """
    plan = AccountVaultCleanup()
    try:
        _prepare_targets(session, user_id, sync_root, plan)
    except BaseException:
        plan.release()
        raise
    return plan


def _has_live_run(session: Session, target: SyncTarget) -> bool:
    """
    A run a worker has claimed and that is still live once lock_target
    released any dead one. A pending run needs no report: its claim waits on
    the target lock and then finds the run gone with the account.
    """
    from app.models.enums import JobStatus
    from app.models.sync_run import SyncRun

    return session.execute(
        select(SyncRun.id)
        .where(
            col(SyncRun.sync_target_id) == target.id,
            col(SyncRun.status) == JobStatus.RUNNING,
        )
        .limit(1)
    ).first() is not None


def _prepare_targets(session: Session, user_id: UUID, sync_root: Optional[str], plan: AccountVaultCleanup) -> None:
    targets = session.execute(select(SyncTarget).where(col(SyncTarget.user_id) == user_id)).scalars().all()
    for target in targets:
        lock_target(session, target)
        if _has_live_run(session, target):
            # Its worker already holds (or is about to take) the folder, and
            # may write files this cleanup can't see: report them, don't guess.
            plan._leave(target.id, "A sync was running, so files it wrote may remain.")
        if not sync_root:
            if session.execute(
                select(SyncTargetFile.id).where(col(SyncTargetFile.sync_target_id) == target.id).limit(1)
            ).first() is not None:
                plan._leave(target.id, "Markdown sync isn't set up on this server any more.")
            continue
        try:
            plan.cleanups.append(prepare_vault_cleanup(session, target, sync_root))
        except VaultCleanupError as exc:
            plan._leave(target.id, str(exc))
        except Exception as exc:  # never block the account deletion
            log_error(exc, target_id=str(target.id), context="sync_vault_cleanup_account_delete")
            plan._leave(target.id, "The vault's files could not be checked.")
