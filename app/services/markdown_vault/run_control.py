"""
Coordination between the Markdown Sync API and its workers: one target's
settings, deletion and run starts are serialised through its row.
"""
from uuid import UUID

from sqlalchemy import update
from sqlmodel import Session, col

from app.core.time_utils import utc_now
from app.models.enums import JobStatus
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget

NOT_DELIVERED_MESSAGE = "The sync could not be handed to a background worker. Try again."


def lock_target(session: Session, target: SyncTarget) -> None:
    """
    Make other requests and workers wait to change this target, or start a
    run of it, until commit. Writes the row without changing it, because
    SQLite ignores SELECT ... FOR UPDATE.
    """
    session.execute(
        update(SyncTarget)
        .where(col(SyncTarget.id) == target.id)
        .values(id=SyncTarget.id)
        .execution_options(synchronize_session=False)
    )
    session.refresh(target)


def fail_undelivered_run(session: Session, run_id: UUID) -> None:
    """A run no worker will get: fail it while still queued, so it doesn't block the next."""
    session.rollback()
    session.execute(
        update(SyncRun)
        .where(col(SyncRun.id) == run_id, col(SyncRun.status) == JobStatus.PENDING)
        .values(status=JobStatus.FAILED, errors=[NOT_DELIVERED_MESSAGE], completed_at=utc_now())
        .execution_options(synchronize_session=False)
    )
    session.commit()

