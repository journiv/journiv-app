from enum import StrEnum


class JournalRole(StrEnum):
    """A user's role in one journal. The owner is ``Journal.user_id``; the
    other roles come from an active ``journal_membership`` row."""

    OWNER = "owner"
    CO_OWNER = "co_owner"
    WRITER = "writer"
    VIEWER = "viewer"
