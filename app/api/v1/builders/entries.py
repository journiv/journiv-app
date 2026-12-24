import uuid
from typing import Iterable

from sqlmodel import Session

from app.api.v1.builders.people import user_summaries
from app.core.access import Capability, JournalAccess, resolve_access
from app.schemas.entry import EntryResponse


def add_entry_sharing_fields(
    session: Session, responses: Iterable[EntryResponse], user_id: uuid.UUID
) -> None:
    """Fill author, last_edited_by, can_edit and can_delete in place."""
    responses = list(responses)
    if not responses:
        return
    people = user_summaries(
        session,
        [r.user_id for r in responses] + [r.last_edited_by_user_id for r in responses],
    )
    access: dict[uuid.UUID, JournalAccess | None] = {}
    for response in responses:
        if response.journal_id not in access:
            access[response.journal_id] = resolve_access(session, user_id, response.journal_id)
        journal_access = access[response.journal_id]
        caps = journal_access.capabilities if journal_access else frozenset()
        mine = response.user_id == user_id
        response.author = people.get(response.user_id)
        response.last_edited_by = (
            people.get(response.last_edited_by_user_id) if response.last_edited_by_user_id else None
        )
        response.can_edit = (Capability.EDIT_OWN if mine else Capability.EDIT_OTHERS) in caps
        response.can_delete = (Capability.DELETE_OWN if mine else Capability.DELETE_OTHERS) in caps
