"""Invitations, members and ownership transfer (sharing phase S2).

Olive owns "Family": Walt writes in it, Vera reads it, Ivan is invited.
Sam is a stranger, and Zed's account is switched off.
"""

from types import SimpleNamespace

import pytest
from sqlalchemy import delete, event
from sqlmodel import Session, create_engine, select

from app.core.access import (
    AccessDenied,
    Capability,
    JournalRole,
    NotVisible,
    resolve_access,
)
from app.core.access.client_features import _memberships_shown, memberships_shown
from app.core.access.errors import InvitationGone, SharingBadRequest, SharingConflict
from app.core.config import settings
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import JournalActivity, JournalMembership
from app.models.moment import Moment
from app.models.user import User
from app.schemas.journal import JournalUpdate
from app.services.journal_service import JournalService
from app.services.sharing import members
from app.services.sharing.members import MembershipService, search_users

NAMES = ("olive", "walt", "vera", "ivan", "sam", "zed")


@pytest.fixture
def world():
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def _foreign_keys(dbapi_connection, _record):
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    BaseModel.metadata.create_all(engine)
    session = Session(engine)
    users = {}
    for name in NAMES:
        user = User(email=f"{name}@example.com", password="x", name=name.title())
        session.add(user)
        users[name] = user
    users["zed"].is_active = False
    session.flush()
    u = SimpleNamespace(**{name: user.id for name, user in users.items()})

    family = Journal(user_id=u.olive, title="Family", is_favorite=True, position=3)
    session.add(family)
    session.flush()
    for user_id, role, status in (
        (u.walt, "writer", "active"),
        (u.vera, "viewer", "active"),
        (u.ivan, "writer", "invited"),
    ):
        session.add(
            JournalMembership(
                journal_id=family.id,
                user_id=user_id,
                role=role,
                status=status,
                invited_by_user_id=u.olive,
                joined_at=utc_now() if status == "active" else None,
                position=7 if user_id == u.walt else None,
            )
        )

    moment = Moment(user_id=u.walt, logged_at_utc=utc_now(), logged_timezone="UTC")
    session.add(moment)
    session.flush()
    walts_entry = Entry(
        user_id=u.walt, journal_id=family.id, moment_id=moment.id, title="w", is_published=True
    )
    session.add(walts_entry)
    session.commit()
    yield SimpleNamespace(session=session, u=u, family=family.id, walts_entry=walts_entry.id)
    session.close()


def svc(world, who) -> MembershipService:
    return MembershipService(world.session, getattr(world.u, who))


def row(world, who):
    return world.session.exec(
        select(JournalMembership)
        .where(JournalMembership.journal_id == world.family)
        .where(JournalMembership.user_id == getattr(world.u, who))
        .order_by(JournalMembership.created_at.desc())  # type: ignore[union-attr]
        .execution_options(populate_existing=True)
    ).first()


def actions(world) -> list[str]:
    return [
        a.action
        for a in world.session.exec(
            select(JournalActivity).order_by(JournalActivity.created_at)  # type: ignore[arg-type]
        ).all()
    ]


# --- user search ----------------------------------------------------------------------


def test_search_finds_active_users_but_not_you(world):
    names = [r.name for r in search_users(world.session, world.u.olive, "example.com")]
    assert names == ["Ivan", "Sam", "Vera", "Walt"]  # not Olive, not inactive Zed


def test_search_escapes_like_wildcards(world):
    assert search_users(world.session, world.u.olive, "%") == []
    assert search_users(world.session, world.u.olive, "_a") == []
    world.session.add(User(email="under_score@example.com", password="x", name="Una"))
    world.session.commit()
    assert [r.name for r in search_users(world.session, world.u.olive, "r_s")] == ["Una"]


def test_search_limit_is_at_most_ten(world):
    for i in range(12):
        world.session.add(User(email=f"many{i}@example.com", password="x", name=f"Many {i:02}"))
    world.session.commit()
    assert len(search_users(world.session, world.u.olive, "many", limit=50)) == 10
    assert len(search_users(world.session, world.u.olive, "many", limit=3)) == 3


# --- invitations ---------------------------------------------------------------------------


def test_invite_and_accept(world):
    member = svc(world, "olive").invite(world.family, world.u.sam, "viewer")
    assert (member.status, member.role, member.email) == ("invited", "viewer", "sam@example.com")
    # An invitation grants nothing
    assert resolve_access(world.session, world.u.sam, world.family) is None

    invitations = svc(world, "sam").list_invitations()
    assert [(i.kind, i.journal_title, i.owner.name, i.invited_by.name) for i in invitations] == [
        ("member", "Family", "Olive", "Olive")
    ]
    journal_id = svc(world, "sam").accept_invitation(invitations[0].membership_id)
    assert journal_id == world.family
    access = resolve_access(world.session, world.u.sam, world.family)
    assert access is not None and access.role is JournalRole.VIEWER
    # Accepting again is fine
    svc(world, "sam").accept_invitation(invitations[0].membership_id)
    assert actions(world) == ["member_invited", "invitation_accepted"]


@pytest.mark.parametrize(
    ("who", "target", "role", "error", "code"),
    [
        ("olive", "olive", "writer", SharingBadRequest, "cannot_invite_self"),
        ("olive", "walt", "writer", SharingConflict, "already_member"),
        ("olive", "ivan", "viewer", SharingConflict, "already_invited"),
        ("olive", "zed", "writer", NotVisible, "user_not_found"),
        ("olive", "sam", "co_owner", AccessDenied, "plus_required"),
        ("walt", "sam", "writer", AccessDenied, "access_denied"),
        ("walt", "olive", "writer", AccessDenied, "access_denied"),
        ("sam", "walt", "writer", NotVisible, "not_found"),
    ],
)
def test_invite_rules(world, who, target, role, error, code):
    with pytest.raises(error) as raised:
        svc(world, who).invite(world.family, getattr(world.u, target), role)
    assert raised.value.code == code


def test_invite_owner_is_refused(world):
    # Only reachable by someone who can invite but isn't the owner: a
    # co-owner while the Plus extras are active
    from app.core.access.entitlement import PlusExtrasEntitlement, PlusExtrasState

    world.session.add(
        JournalMembership(journal_id=world.family, user_id=world.u.sam, role="co_owner", status="active")
    )
    world.session.commit()
    active = PlusExtrasEntitlement(PlusExtrasState.ACTIVE)
    import app.core.access.policy as policy

    original = policy.get_plus_extras_entitlement
    policy.get_plus_extras_entitlement = lambda _session: active
    try:
        with pytest.raises(SharingBadRequest) as raised:
            svc(world, "sam").invite(world.family, world.u.olive, "writer")
    finally:
        policy.get_plus_extras_entitlement = original
    assert raised.value.code == "cannot_invite_owner"


def test_sharing_disabled_stops_invitations_only(world, monkeypatch):
    monkeypatch.setattr(settings, "sharing_enabled", False)
    with pytest.raises(AccessDenied) as raised:
        svc(world, "olive").invite(world.family, world.u.sam, "writer")
    assert raised.value.code == "sharing_disabled"
    # Existing shares keep working; the owner can still remove and accept works
    svc(world, "olive").remove(world.family, world.u.vera)
    svc(world, "ivan").accept_invitation(row(world, "ivan").id)


@pytest.mark.parametrize("answer", ["accept_invitation", "decline_invitation"])
def test_answering_after_the_journal_was_deleted_is_not_found(world, monkeypatch, answer):
    """The journal goes between finding the invitation and getting the lock."""
    invitation = row(world, "ivan").id

    def deleted_while_waiting(session, journal_id):
        session.execute(delete(Journal).where(Journal.id == journal_id))

    monkeypatch.setattr(members, "lock_journal", deleted_while_waiting)
    with pytest.raises(NotVisible) as error:
        getattr(svc(world, "ivan"), answer)(invitation)
    assert error.value.code == "invitation_not_found"


def test_decline_then_reinvite_makes_a_new_row(world):
    first = row(world, "ivan").id
    svc(world, "ivan").decline_invitation(first)
    assert row(world, "ivan").status == "declined"
    with pytest.raises(InvitationGone):
        svc(world, "ivan").accept_invitation(first)
    svc(world, "olive").invite(world.family, world.u.ivan, "viewer")
    assert row(world, "ivan").id != first


def test_someone_elses_invitation_is_not_found(world):
    with pytest.raises(NotVisible):
        svc(world, "sam").accept_invitation(row(world, "ivan").id)
    with pytest.raises(NotVisible):
        svc(world, "sam").decline_invitation(row(world, "ivan").id)


# --- member list ------------------------------------------------------------------------------


def test_member_list_for_owner_and_viewer(world):
    owner_view = svc(world, "olive").list_members(world.family)
    assert [(m.name, m.role, m.status) for m in owner_view] == [
        ("Olive", "owner", "active"),
        ("Walt", "writer", "active"),
        ("Vera", "viewer", "active"),
        ("Ivan", "writer", "invited"),
    ]
    assert all(m.email for m in owner_view)

    viewer_view = svc(world, "vera").list_members(world.family)
    assert [m.name for m in viewer_view] == ["Olive", "Walt", "Vera"]
    assert all(m.email is None for m in viewer_view)
    with pytest.raises(NotVisible):
        svc(world, "ivan").list_members(world.family)


# --- roles, removal, leaving ---------------------------------------------------------------------


def test_change_role_between_writer_and_viewer(world):
    member = svc(world, "olive").change_role(world.family, world.u.vera, "writer")
    assert member.role == "writer"
    activity = world.session.exec(select(JournalActivity)).one()
    assert activity.extra == {"from_role": "viewer", "to_role": "writer"}
    with pytest.raises(AccessDenied) as raised:
        svc(world, "olive").change_role(world.family, world.u.vera, "co_owner")
    assert raised.value.code == "plus_required"
    with pytest.raises(AccessDenied):
        svc(world, "walt").change_role(world.family, world.u.vera, "viewer")


def test_remove_member_unpublishes_their_entries(world):
    svc(world, "olive").remove(world.family, world.u.walt)
    assert row(world, "walt").status == "removed"
    entry = world.session.get(Entry, world.walts_entry)
    world.session.refresh(entry)
    assert entry is not None and entry.is_published is False
    # Their entry stays in the journal
    assert entry.journal_id == world.family
    activity = world.session.exec(select(JournalActivity)).one()
    assert activity.action == "member_removed"
    assert activity.extra == {"unpublished_entries": 1}


def test_cancel_invitation_and_member_rules(world):
    svc(world, "olive").remove(world.family, world.u.ivan)
    assert row(world, "ivan").status == "cancelled"
    with pytest.raises(AccessDenied):
        svc(world, "walt").remove(world.family, world.u.vera)
    with pytest.raises(NotVisible) as raised:
        svc(world, "olive").remove(world.family, world.u.sam)
    assert raised.value.code == "member_not_found"


def test_leave(world):
    with pytest.raises(SharingBadRequest) as raised:
        svc(world, "olive").leave(world.family)
    assert raised.value.code == "owner_cannot_leave"
    svc(world, "vera").remove(world.family, world.u.vera)  # "me" via the remove route
    assert row(world, "vera").status == "left"
    with pytest.raises(NotVisible):
        svc(world, "vera").leave(world.family)


def test_include_in_timeline_is_the_members_own(world):
    svc(world, "walt").set_include_in_timeline(world.family, False)
    assert row(world, "walt").include_in_timeline is False
    with pytest.raises(SharingBadRequest):
        svc(world, "olive").set_include_in_timeline(world.family, False)


def test_stop_sharing(world):
    svc(world, "olive").propose_transfer(world.family, world.u.walt)
    with pytest.raises(AccessDenied):
        svc(world, "walt").unshare(world.family)
    svc(world, "olive").unshare(world.family)
    assert [row(world, n).status for n in ("walt", "vera", "ivan")] == ["removed", "removed", "cancelled"]
    journal = world.session.get(Journal, world.family)
    world.session.refresh(journal)
    assert journal.pending_owner_user_id is None
    last = world.session.exec(
        select(JournalActivity).where(JournalActivity.action == "sharing_stopped")
    ).one()
    assert last.extra == {"members_removed": 2, "invitations_cancelled": 1, "unpublished_entries": 1}


# --- ownership transfer --------------------------------------------------------------------------------


def test_transfer_accept_swaps_owner_and_preferences(world):
    with pytest.raises(SharingBadRequest):
        svc(world, "olive").propose_transfer(world.family, world.u.ivan)  # only invited
    with pytest.raises(AccessDenied):
        svc(world, "walt").propose_transfer(world.family, world.u.vera)
    svc(world, "olive").propose_transfer(world.family, world.u.walt)

    offers = svc(world, "walt").list_invitations()
    assert [(o.kind, o.role) for o in offers] == [("ownership", "writer")]
    with pytest.raises(NotVisible):
        svc(world, "vera").accept_transfer(world.family)

    svc(world, "walt").accept_transfer(world.family)
    journal = world.session.get(Journal, world.family)
    world.session.refresh(journal)
    assert journal.user_id == world.u.walt
    assert (journal.is_favorite, journal.position) == (False, 7)  # Walt's own preferences
    olive = row(world, "olive")
    assert (olive.role, olive.status, olive.is_favorite, olive.position) == ("co_owner", "active", True, 3)
    assert row(world, "walt").status == "left"
    # Without the Plus extras the old owner acts as a writer
    access = resolve_access(world.session, world.u.olive, world.family)
    assert access is not None and access.role is JournalRole.CO_OWNER
    assert not access.can(Capability.INVITE_MEMBERS) and access.can(Capability.CREATE_ENTRY)
    assert "ownership_transferred" in actions(world)


def test_transfer_decline_cancel_and_cleared_on_leave(world):
    service = svc(world, "olive")
    service.propose_transfer(world.family, world.u.walt)
    svc(world, "walt").decline_transfer(world.family)
    with pytest.raises(NotVisible):
        service.cancel_transfer(world.family)
    service.propose_transfer(world.family, world.u.walt)
    service.cancel_transfer(world.family)
    service.propose_transfer(world.family, world.u.walt)
    svc(world, "walt").leave(world.family)
    journal = world.session.get(Journal, world.family)
    world.session.refresh(journal)
    assert journal.pending_owner_user_id is None
    with pytest.raises(NotVisible):
        svc(world, "walt").accept_transfer(world.family)


# --- co-editing switch -----------------------------------------------------------------------------


def test_co_editing_switch(world):
    service = JournalService(world.session)
    view = service.update_journal(world.family, world.u.olive, JournalUpdate(co_editing=True))
    assert view.journal.co_editing is True
    assert actions(world) == ["co_editing_changed"]
    # Setting the same value again logs nothing
    service.update_journal(world.family, world.u.olive, JournalUpdate(co_editing=True))
    assert actions(world) == ["co_editing_changed"]
    with pytest.raises(AccessDenied):
        service.update_journal(world.family, world.u.walt, JournalUpdate(co_editing=False))
    access = resolve_access(world.session, world.u.walt, world.family)
    assert access is not None and access.can(Capability.EDIT_OTHERS)


# --- clients without sharing support ----------------------------------------------------------------


def test_clients_without_sharing_see_only_their_own_journals(world):
    walts_own = Journal(user_id=world.u.walt, title="Walt's")
    world.session.add(walts_own)
    world.session.commit()
    token = _memberships_shown.set(False)
    try:
        assert memberships_shown() is False
        titles = {v.journal.title for v in JournalService(world.session).get_user_journals(world.u.walt)}
        assert titles == {"Walt's"}
        assert resolve_access(world.session, world.u.walt, world.family) is None
        assert resolve_access(world.session, world.u.olive, world.family) is not None
    finally:
        _memberships_shown.reset(token)
    titles = {v.journal.title for v in JournalService(world.session).get_user_journals(world.u.walt)}
    assert titles == {"Walt's", "Family"}


# --- journal deletion impact ---------------------------------------------------------


def test_journal_deletion_impact_counts_entries_by_author_and_members(world):
    from app.services.sharing.deletion import journal_deletion_impact

    moment = Moment(user_id=world.u.olive, logged_at_utc=utc_now(), logged_timezone="UTC")
    world.session.add(moment)
    world.session.flush()
    world.session.add(Entry(user_id=world.u.olive, journal_id=world.family, moment_id=moment.id))
    world.session.commit()
    impact = journal_deletion_impact(world.session, world.family, world.u.olive)
    # Olive wrote one, Walt one; Walt and Vera are members (Ivan is only invited)
    assert (impact.entries_by_you, impact.entries_by_others, impact.member_count) == (1, 1, 2)
