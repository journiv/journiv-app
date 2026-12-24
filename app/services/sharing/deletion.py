"""What deleting an account does to shared journals (sharing plan §5.7.7).

Deletion is never blocked. Journals the user owns are deleted with the
account, including other members' entries, so the delete routes ask for
``confirm_shared_journals=true`` when there are any.
"""
import uuid

from sqlalchemy import distinct, update
from sqlmodel import Session, col, func, select

from app.core.access import entry_record_owned_by, journals_owned_by
from app.core.logging_config import log_error
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership, MembershipStatus
from app.schemas.sharing import (
    DeletionImpactResponse,
    JournalDeletionImpactResponse,
    OwnedSharedJournal,
)


def deletion_impact(session: Session, user_id: uuid.UUID) -> DeletionImpactResponse:
    member_counts = (
        select(
            col(JournalMembership.journal_id).label("journal_id"),
            func.count().label("members"),
        )
        .where(col(JournalMembership.status) == MembershipStatus.ACTIVE.value)
        .group_by(col(JournalMembership.journal_id))
        .subquery()
    )
    owned_shared = session.execute(
        select(col(Journal.id), col(Journal.title), member_counts.c.members)
        .join(member_counts, member_counts.c.journal_id == col(Journal.id))
        .where(journals_owned_by(user_id))
        .order_by(col(Journal.title))
    ).all()

    journals = []
    for journal_id, title, members in owned_shared:
        others_entries = session.execute(
            select(func.count(col(Entry.id))).where(
                col(Entry.journal_id) == journal_id, col(Entry.user_id) != user_id
            )
        ).scalar_one()
        journals.append(
            OwnedSharedJournal(
                id=journal_id,
                title=title,
                member_count=int(members),
                other_members_entry_count=int(others_entries or 0),
            )
        )

    entries, journal_count = session.execute(
        select(func.count(col(Entry.id)), func.count(distinct(col(Entry.journal_id))))
        .join(Journal, col(Journal.id) == col(Entry.journal_id))
        .where(entry_record_owned_by(user_id), ~journals_owned_by(user_id))
    ).one()
    return DeletionImpactResponse(
        entries_in_others_journals=int(entries or 0),
        others_journal_count=int(journal_count or 0),
        owned_shared_journals=journals,
    )


def journal_deletion_impact(
    session: Session, journal_id: uuid.UUID, user_id: uuid.UUID
) -> JournalDeletionImpactResponse:
    """Entries by the caller and by others in a journal, and its members.
    The caller must already be allowed to delete it."""
    mine, others = session.execute(
        select(
            func.count(col(Entry.id)).filter(entry_record_owned_by(user_id)),
            func.count(col(Entry.id)).filter(~entry_record_owned_by(user_id)),
        ).where(col(Entry.journal_id) == journal_id)
    ).one()
    members = session.execute(
        select(func.count(col(JournalMembership.id))).where(
            col(JournalMembership.journal_id) == journal_id,
            col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
        )
    ).scalar_one()
    return JournalDeletionImpactResponse(
        entries_by_you=int(mine or 0),
        entries_by_others=int(others or 0),
        member_count=int(members or 0),
    )


class SharedJournalCleanup:
    """What the database cascade leaves behind in shared journals when an
    account is deleted: the counts of other people's journals the user wrote
    in, ownership offered to them, and, for journals they owned, other
    members' Moments that are now empty and their streaks."""

    def __init__(self, session: Session, user_id: uuid.UUID) -> None:
        self.session = session
        self.user_id = user_id
        self._others_journals: list[uuid.UUID] = []
        self._others_moments: dict[uuid.UUID, list[uuid.UUID]] = {}

    def before_deletion(self) -> None:
        """In the deletion's transaction, while the rows still exist."""
        from app.services.journal_service import JournalService

        my_journals = select(col(Journal.id)).where(journals_owned_by(self.user_id))
        self._others_journals = list(
            self.session.execute(
                select(distinct(col(Entry.journal_id))).where(
                    entry_record_owned_by(self.user_id), col(Entry.journal_id).notin_(my_journals)
                )
            ).scalars()
        )
        self._others_moments = JournalService(self.session).entry_moments_by_author(
            col(Entry.journal_id).in_(my_journals) & ~entry_record_owned_by(self.user_id)
        )
        # No foreign key clears this one
        self.session.execute(
            update(Journal)
            .where(col(Journal.pending_owner_user_id) == self.user_id)
            .values(pending_owner_user_id=None, pending_owner_at=None)
            .execution_options(synchronize_session=False)
        )

    def after_deletion(self) -> None:
        """Once the deletion is saved; failures are logged."""
        from app.services.journal_service import JournalService

        journals = JournalService(self.session)
        for journal_id in self._others_journals:
            try:
                journals.recalculate_journal_entry_count(journal_id)
            except Exception as exc:  # noqa: BLE001 - the account is already gone
                self.session.rollback()
                log_error(exc, message="Recount after account deletion failed")
        journals.tidy_authors_after_deletion(self._others_moments)


def owns_shared_journals_error(impact: DeletionImpactResponse) -> dict:
    """The 409 body when the account owns journals other people write in."""
    return {
        "code": "owns_shared_journals",
        "message": (
            "This account owns journals other people write in. Deleting it deletes "
            "their entries too. Transfer ownership first, or confirm with "
            "confirm_shared_journals=true."
        ),
        "journals": [journal.model_dump(mode="json") for journal in impact.owned_shared_journals],
    }
