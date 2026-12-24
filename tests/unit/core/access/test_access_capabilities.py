"""The role matrix, written out from the sharing plan §5.2 independently of
ROLE_CAPABILITIES, and checked for every combination of role, co_editing
and Plus extras."""

import itertools

import pytest

from app.core.access import PLUS_ONLY, Capability, JournalRole, capabilities_for

C, R = Capability, JournalRole

# Y = always; ce = only with co_editing on; P = only while the Plus extras
# are available; - = never. Columns: owner, co_owner, writer, viewer.
MATRIX: dict[Capability, tuple[str, str, str, str]] = {
    C.READ: ("Y", "Y", "Y", "Y"),
    C.CREATE_ENTRY: ("Y", "Y", "Y", "-"),
    C.EDIT_OWN: ("Y", "Y", "Y", "-"),
    C.EDIT_OTHERS: ("ce", "ce", "ce", "-"),
    C.DELETE_OWN: ("Y", "Y", "Y", "-"),
    C.DELETE_OTHERS: ("Y", "P", "-", "-"),
    C.MANAGE_JOURNAL: ("Y", "P", "-", "-"),
    C.INVITE_MEMBERS: ("Y", "P", "-", "-"),
    C.CHANGE_MEMBER_ROLES: ("Y", "P", "-", "-"),
    C.REMOVE_MEMBERS: ("Y", "P", "-", "-"),
    C.MANAGE_CO_OWNERS: ("P", "-", "-", "-"),
    C.TRANSFER: ("Y", "-", "-", "-"),
    C.STOP_SHARING: ("Y", "-", "-", "-"),
    C.DELETE_JOURNAL: ("Y", "-", "-", "-"),
    C.LEAVE: ("-", "Y", "Y", "Y"),
    C.EXPORT_ALL: ("Y", "P", "-", "-"),
    C.EXPORT_OWN: ("Y", "Y", "Y", "-"),
    C.PUBLISH: ("Y", "P", "-", "-"),
    C.VIEW_ACTIVITY_ALL: ("P", "P", "-", "-"),
    C.VIEW_ACTIVITY_MEMBERSHIP: ("-", "-", "P", "P"),
}
COLUMNS = (R.OWNER, R.CO_OWNER, R.WRITER, R.VIEWER)


def _expected(role: JournalRole, co_editing: bool, extras: bool) -> frozenset[Capability]:
    # Without the extras a co-owner has exactly a writer's rights
    column = COLUMNS.index(R.WRITER if role is R.CO_OWNER and not extras else role)
    allowed = set()
    for capability, cells in MATRIX.items():
        cell = cells[column]
        if cell == "Y" or (cell == "ce" and co_editing) or (cell == "P" and extras):
            allowed.add(capability)
    return frozenset(allowed)


def test_the_matrix_covers_every_capability():
    assert set(MATRIX) == set(Capability)


@pytest.mark.parametrize(
    ("role", "co_editing", "extras"),
    list(itertools.product(COLUMNS, (False, True), (False, True))),
)
def test_capabilities_match_the_role_matrix(role, co_editing, extras):
    assert capabilities_for(role, co_editing=co_editing, extras_available=extras) == _expected(
        role, co_editing, extras
    )


@pytest.mark.parametrize("co_editing", [False, True])
def test_a_co_owner_without_the_extras_is_a_writer(co_editing):
    assert capabilities_for(
        R.CO_OWNER, co_editing=co_editing, extras_available=False
    ) == capabilities_for(R.WRITER, co_editing=co_editing, extras_available=False)


@pytest.mark.parametrize("role", COLUMNS)
@pytest.mark.parametrize("co_editing", [False, True])
def test_nobody_has_plus_rights_without_the_extras(role, co_editing):
    caps = capabilities_for(role, co_editing=co_editing, extras_available=False)
    assert not caps & PLUS_ONLY


@pytest.mark.parametrize("extras", [False, True])
def test_the_owner_keeps_basic_sharing_without_plus(extras):
    caps = capabilities_for(R.OWNER, co_editing=False, extras_available=extras)
    for capability in (
        C.INVITE_MEMBERS, C.CHANGE_MEMBER_ROLES, C.REMOVE_MEMBERS,
        C.TRANSFER, C.STOP_SHARING, C.DELETE_JOURNAL,
    ):
        assert capability in caps
