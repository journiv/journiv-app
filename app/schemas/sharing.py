"""Schemas for shared journals."""
import uuid
from typing import List

from pydantic import BaseModel


class OwnedSharedJournal(BaseModel):
    """A journal the user owns that has other active members."""
    id: uuid.UUID
    title: str
    member_count: int
    # Entries by other members, deleted with the journal
    other_members_entry_count: int


class DeletionImpactResponse(BaseModel):
    """What deleting the account would remove beyond the user's own data."""
    # The user's own entries in journals other people own (deleted with the account)
    entries_in_others_journals: int
    others_journal_count: int
    # Journals the user owns that other people write in; deleting the account
    # deletes their entries too, unless ownership is transferred first
    owned_shared_journals: List[OwnedSharedJournal]
