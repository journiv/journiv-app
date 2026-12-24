"""What each role may do in a journal (sharing plan §5.2)."""

from enum import StrEnum
from types import MappingProxyType
from typing import Mapping

from .roles import JournalRole


class Capability(StrEnum):
    READ = "read"
    CREATE_ENTRY = "create_entry"
    EDIT_OWN = "edit_own"
    EDIT_OTHERS = "edit_others"
    DELETE_OWN = "delete_own"
    DELETE_OTHERS = "delete_others"
    MANAGE_JOURNAL = "manage_journal"
    INVITE_MEMBERS = "invite_members"
    CHANGE_MEMBER_ROLES = "change_member_roles"
    REMOVE_MEMBERS = "remove_members"
    MANAGE_CO_OWNERS = "manage_co_owners"
    TRANSFER = "transfer"
    STOP_SHARING = "stop_sharing"
    DELETE_JOURNAL = "delete_journal"
    LEAVE = "leave"
    EXPORT_ALL = "export_all"
    EXPORT_OWN = "export_own"
    PUBLISH = "publish"
    VIEW_ACTIVITY_ALL = "view_activity_all"
    VIEW_ACTIVITY_MEMBERSHIP = "view_activity_membership"


C = Capability

# Rights while the Plus extras are available, without EDIT_OTHERS: that one
# comes from the journal's co_editing switch (see capabilities_for).
ROLE_CAPABILITIES: Mapping[JournalRole, frozenset[Capability]] = MappingProxyType(
    {
        JournalRole.OWNER: frozenset(
            {
                C.READ, C.CREATE_ENTRY, C.EDIT_OWN, C.DELETE_OWN, C.DELETE_OTHERS,
                C.MANAGE_JOURNAL, C.INVITE_MEMBERS, C.CHANGE_MEMBER_ROLES,
                C.REMOVE_MEMBERS, C.MANAGE_CO_OWNERS, C.TRANSFER, C.STOP_SHARING,
                C.DELETE_JOURNAL, C.EXPORT_ALL, C.EXPORT_OWN, C.PUBLISH,
                C.VIEW_ACTIVITY_ALL,
            }
        ),
        JournalRole.CO_OWNER: frozenset(
            {
                C.READ, C.CREATE_ENTRY, C.EDIT_OWN, C.DELETE_OWN, C.DELETE_OTHERS,
                C.MANAGE_JOURNAL, C.INVITE_MEMBERS, C.CHANGE_MEMBER_ROLES,
                # Writers and viewers only; the service checks the target's role.
                C.REMOVE_MEMBERS,
                C.LEAVE, C.EXPORT_ALL, C.EXPORT_OWN, C.PUBLISH, C.VIEW_ACTIVITY_ALL,
            }
        ),
        JournalRole.WRITER: frozenset(
            {
                C.READ, C.CREATE_ENTRY, C.EDIT_OWN, C.DELETE_OWN, C.LEAVE,
                C.EXPORT_OWN, C.VIEW_ACTIVITY_MEMBERSHIP,
            }
        ),
        JournalRole.VIEWER: frozenset({C.READ, C.LEAVE, C.VIEW_ACTIVITY_MEMBERSHIP}),
    }
)

# Taken from every role while the Plus extras are unavailable.
PLUS_ONLY = frozenset(
    {C.MANAGE_CO_OWNERS, C.VIEW_ACTIVITY_ALL, C.VIEW_ACTIVITY_MEMBERSHIP}
)

# Roles that may edit others' text when the journal's co_editing switch is on.
_CO_EDITORS = frozenset({JournalRole.OWNER, JournalRole.CO_OWNER, JournalRole.WRITER})


def capabilities_for(
    role: JournalRole, *, co_editing: bool, extras_available: bool
) -> frozenset[Capability]:
    """The rights ``role`` has in a journal.

    Without the Plus extras a co-owner has exactly a writer's rights (the
    role is kept and comes back on renewal), and nobody has PLUS_ONLY rights.
    Nothing else depends on the licence: basic sharing keeps working.
    """
    effective = role
    if role is JournalRole.CO_OWNER and not extras_available:
        effective = JournalRole.WRITER
    caps = set(ROLE_CAPABILITIES[effective])
    if not extras_available:
        caps -= PLUS_ONLY
    if co_editing and role in _CO_EDITORS:
        caps.add(C.EDIT_OTHERS)
    return frozenset(caps)
