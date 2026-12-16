"""Removing the files a sync target wrote to its vault."""

import shutil
from pathlib import Path
from typing import Sequence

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

KEEP_TARGET = (
    "The vault's files could not all be removed, so the sync was kept. "
    "Check the folder and try again, or delete the sync and keep its files."
)


class VaultCleanupError(Exception):
    """The vault's files were not all removed; the message says why."""


def remove_vault_files(session: Session, target: SyncTarget, sync_root: str) -> None:
    """
    Remove the files this target wrote. Only from a folder whose manifest
    names this target, so another vault's files and metadata are never
    touched. Only reads the database: when something can't be removed it
    raises VaultCleanupError, and the caller decides whether to keep the
    target, with its list of files, so the removal can be tried again.
    """
    tracked = session.execute(
        select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
    ).scalars().all()
    try:
        target_dir = resolve_and_validate_target_path(sync_root, target.relative_path)
    except SyncPathError as exc:
        log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
        if tracked:
            raise VaultCleanupError(KEEP_TARGET) from None
        return
    if not target_dir.is_dir():
        if tracked:
            raise VaultCleanupError(KEEP_TARGET)
        return
    manifest = read_manifest(target_dir)
    if manifest is None or manifest.target_id != str(target.id):
        if not tracked:
            return  # never synced here: nothing of Journiv's to remove
        raise VaultCleanupError(
            "The folder isn't marked as this sync's vault, so its files were left alone. "
            "Delete the sync and keep its files instead."
        )

    try:
        vault_lock = acquire_vault_lock(target_dir)
    except VaultBusyError as exc:
        raise VaultCleanupError(str(exc)) from None
    except (SyncPathError, OSError) as exc:
        log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
        raise VaultCleanupError(KEEP_TARGET) from None
    try:
        _remove_tracked_files(target, target_dir, tracked)
    finally:
        release_vault_lock(vault_lock)


def _remove_tracked_files(target: SyncTarget, target_dir: Path, tracked: Sequence[SyncTargetFile]) -> None:
    failed = False
    for row in tracked:
        # Only files still inside the vault: a folder swapped for a
        # symlink must not send the delete elsewhere.
        if not is_contained(target_dir, row.relative_path):
            # A folder on the way now leads out of the vault: refuse, and
            # keep the list so the delete works once it is put back.
            failed = True
            continue
        try:
            (target_dir / row.relative_path).unlink(missing_ok=True)
        except OSError as exc:
            log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
            failed = True
    if failed:
        raise VaultCleanupError(KEEP_TARGET)
    manifest_dir = target_dir / MANIFEST_DIRNAME
    if manifest_dir.is_dir() and not manifest_dir.is_symlink():
        try:
            shutil.rmtree(manifest_dir)
        except OSError as exc:
            log_error(exc, target_id=str(target.id), context="sync_vault_cleanup")
            raise VaultCleanupError(KEEP_TARGET) from None


def remove_vaults_for_deleted_user(session: Session, user_id, sync_root: str | None) -> None:
    """
    Before an account is deleted, remove the files its syncs wrote. Best
    effort: the account is deleted either way, and whatever can't be
    removed (a sync still writing, a folder changed by hand, the sync root
    no longer mounted) is logged for the administrator.
    """
    targets = session.execute(
        select(SyncTarget).where(col(SyncTarget.user_id) == user_id)
    ).scalars().all()
    for target in targets:
        if not sync_root:
            log_warning(
                "Markdown sync folder left in place after account deletion: no sync root is set",
                target_id=str(target.id), relative_path=target.relative_path,
            )
            continue
        try:
            remove_vault_files(session, target, sync_root)
        except VaultCleanupError as exc:
            log_warning(
                f"Markdown sync files left in place after account deletion: {exc}",
                target_id=str(target.id), relative_path=target.relative_path,
            )
        except Exception as exc:  # never block the account deletion
            log_error(exc, target_id=str(target.id), context="sync_vault_cleanup_account_delete")
