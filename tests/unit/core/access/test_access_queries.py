"""Who sees which journals, entries, moments and media (sharing plan §5.4).

One shared journal owned by Olive, with a writer, a viewer who hides it
from the timeline, a pending invitation, a declined one, a member who left,
and a stranger. Membership rows are inserted by hand: there is no way to
share yet.
"""

import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import select
from sqlmodel import Session, col, create_engine

from app.core.access import (
    AccessDenied,
    Capability,
    JournalRole,
    NotVisible,
    PlusExtrasEntitlement,
    PlusExtrasState,
    entries_visible_to,
    media_visible_to,
    moments_visible_to,
    moments_visible_to_fast,
    only_sees_own_moments,
    require,
    resolve_access,
    timeline_journal_ids,
    visible_journal_ids,
    visible_moment_ids,
)
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import MediaType
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership
from app.models.moment import Moment, MomentMedia
from app.models.user import User

NAMES = ("olive", "walt", "vera", "ivan", "dina", "lena", "sam")


@pytest.fixture
def world():
    engine = create_engine("sqlite:///:memory:")
    BaseModel.metadata.create_all(engine)
    session = Session(engine)

    users = {}
    for name in NAMES:
        user = User(email=f"{name}@example.com", password="x", name=name.title())
        session.add(user)
        users[name] = user
    session.flush()
    u = SimpleNamespace(**{name: user.id for name, user in users.items()})

    shared = Journal(user_id=u.olive, title="Family")
    walts_own = Journal(user_id=u.walt, title="Walt's private journal")
    lonely = Journal(user_id=u.olive, title="Nobody else here")
    session.add_all([shared, walts_own, lonely])
    session.flush()

    def member(user_id, role, status, *, timeline=True):
        session.add(
            JournalMembership(
                journal_id=shared.id,
                user_id=user_id,
                role=role,
                status=status,
                include_in_timeline=timeline,
            )
        )

    member(u.walt, "writer", "active")
    member(u.vera, "viewer", "active", timeline=False)
    member(u.ivan, "writer", "invited")
    member(u.dina, "writer", "declined")
    member(u.lena, "writer", "left")

    def moment(user_id, journal=None, *, draft=False, title=None, media=False):
        m = Moment(user_id=user_id, logged_at_utc=utc_now(), logged_timezone="UTC")
        session.add(m)
        session.flush()
        entry = None
        if journal is not None:
            entry = Entry(
                user_id=user_id,
                journal_id=journal.id,
                moment_id=m.id,
                title=title,
                is_draft=draft,
            )
            session.add(entry)
        if media:
            session.add(
                MomentMedia(
                    moment_id=m.id,
                    media_type=MediaType.IMAGE,
                    file_path=f"{uuid.uuid4()}.jpg",
                    file_size=10,
                    original_filename="photo.jpg",
                    mime_type="image/jpeg",
                )
            )
        session.flush()
        return SimpleNamespace(moment=m.id, entry=entry.id if entry else None)

    items = SimpleNamespace(
        olive_published=moment(u.olive, shared, title="o-pub", media=True),
        olive_draft=moment(u.olive, shared, draft=True, title="o-draft", media=True),
        walt_published=moment(u.walt, shared, title="w-pub", media=True),
        walt_draft=moment(u.walt, shared, draft=True, title="w-draft", media=True),
        walt_private=moment(u.walt, walts_own, title="w-private"),
        lena_old=moment(u.lena, shared, title="l-old", media=True),
        olive_quick_log=moment(u.olive, media=True),
        walt_quick_log=moment(u.walt),
    )
    session.commit()
    yield SimpleNamespace(
        session=session, u=u, items=items, shared=shared.id,
        walts_own=walts_own.id, lonely=lonely.id,
    )
    session.close()
    engine.dispose()


def _journals(world, user_id, builder=visible_journal_ids):
    return set(world.session.execute(builder(user_id)).scalars())


def _entries(world, user_id):
    rows = world.session.execute(
        select(col(Entry.title)).where(entries_visible_to(user_id))
    ).scalars()
    return set(rows)


def _moments(world, user_id):
    rows = world.session.execute(
        select(col(Moment.id))
        .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        .where(moments_visible_to(user_id))
    ).scalars()
    return set(rows)


def _media_moments(world, user_id):
    rows = world.session.execute(
        select(col(MomentMedia.moment_id)).where(media_visible_to(user_id))
    ).scalars()
    return set(rows)


# --- journals ----------------------------------------------------------------


def test_visible_journals(world):
    u = world.u
    assert _journals(world, u.olive) == {world.shared, world.lonely}
    assert _journals(world, u.walt) == {world.shared, world.walts_own}
    assert _journals(world, u.vera) == {world.shared}


@pytest.mark.parametrize("name", ["ivan", "dina", "lena", "sam"])
def test_invited_declined_former_and_strangers_see_no_journal(world, name):
    assert _journals(world, getattr(world.u, name)) == set()


def test_timeline_skips_member_journals_hidden_from_it(world):
    assert _journals(world, world.u.vera, timeline_journal_ids) == set()
    assert _journals(world, world.u.walt, timeline_journal_ids) == {
        world.shared,
        world.walts_own,
    }
    # The owner's own journals are always in the timeline
    assert _journals(world, world.u.olive, timeline_journal_ids) == {
        world.shared,
        world.lonely,
    }


# --- entries -----------------------------------------------------------------


def test_entries_visible_to_each_role(world):
    u = world.u
    assert _entries(world, u.olive) == {"o-pub", "o-draft", "w-pub", "l-old"}
    assert _entries(world, u.walt) == {"o-pub", "w-pub", "w-draft", "w-private", "l-old"}
    assert _entries(world, u.vera) == {"o-pub", "w-pub", "l-old"}


@pytest.mark.parametrize("name", ["ivan", "dina", "sam"])
def test_non_members_see_no_entries(world, name):
    assert _entries(world, getattr(world.u, name)) == set()


def test_a_former_member_loses_their_own_entries_too(world):
    # Authorship alone never grants access (D8)
    assert _entries(world, world.u.lena) == set()


def test_another_members_draft_is_hidden_even_by_id(world):
    draft_id = world.items.walt_draft.entry
    found = world.session.execute(
        select(col(Entry.id)).where(col(Entry.id) == draft_id, entries_visible_to(world.u.olive))
    ).first()
    assert found is None


# --- moments and media -------------------------------------------------------


def test_moments_visible_to_the_owner(world):
    i = world.items
    assert _moments(world, world.u.olive) == {
        i.olive_published.moment,
        i.olive_draft.moment,
        i.walt_published.moment,
        i.lena_old.moment,
        i.olive_quick_log.moment,
    }


def test_quick_logs_stay_private_to_their_author(world):
    i = world.items
    walt = _moments(world, world.u.walt)
    assert i.walt_quick_log.moment in walt
    assert i.olive_quick_log.moment not in walt
    assert i.walt_quick_log.moment not in _moments(world, world.u.olive)


def test_media_follows_its_moment(world):
    i = world.items
    assert _media_moments(world, world.u.vera) == {
        i.olive_published.moment,
        i.walt_published.moment,
        i.lena_old.moment,
    }
    assert i.walt_draft.moment not in _media_moments(world, world.u.olive)
    assert _media_moments(world, world.u.lena) == set()
    assert _media_moments(world, world.u.sam) == set()


# --- resolve_access and require ----------------------------------------------


def test_resolve_access_roles(world):
    s, u = world.session, world.u
    olive = resolve_access(s, u.olive, world.shared)
    walt = resolve_access(s, u.walt, world.shared)
    vera = resolve_access(s, u.vera, world.shared)
    assert olive is not None and walt is not None and vera is not None
    assert (olive.role, walt.role, vera.role) == (
        JournalRole.OWNER,
        JournalRole.WRITER,
        JournalRole.VIEWER,
    )
    assert olive.is_shared and walt.is_shared


@pytest.mark.parametrize("name", ["ivan", "dina", "lena", "sam"])
def test_resolve_access_is_none_without_an_active_membership(world, name):
    assert resolve_access(world.session, getattr(world.u, name), world.shared) is None


def test_a_journal_without_members_is_not_shared(world):
    access = resolve_access(world.session, world.u.olive, world.lonely)
    assert access is not None
    assert not access.is_shared


def test_an_unknown_journal_is_not_visible(world):
    assert resolve_access(world.session, world.u.olive, uuid.uuid4()) is None


def test_require(world):
    s, u = world.session, world.u
    with pytest.raises(NotVisible):
        require(resolve_access(s, u.sam, world.shared), Capability.READ)
    vera = resolve_access(s, u.vera, world.shared)
    assert require(vera, Capability.READ) is vera
    with pytest.raises(AccessDenied):
        require(vera, Capability.CREATE_ENTRY)


def test_co_editing_and_the_extras_reach_the_access(world):
    s, u = world.session, world.u
    journal = s.get(Journal, world.shared)
    assert journal is not None
    journal.co_editing = True
    s.add(
        JournalMembership(
            journal_id=world.shared, user_id=u.sam, role="co_owner", status="active"
        )
    )
    s.commit()

    walt = resolve_access(s, u.walt, world.shared)
    assert walt is not None and walt.can(Capability.EDIT_OTHERS)

    paused = resolve_access(s, u.sam, world.shared)
    assert paused is not None and paused.role is JournalRole.CO_OWNER
    assert not paused.can(Capability.INVITE_MEMBERS)

    active = PlusExtrasEntitlement(PlusExtrasState.ACTIVE)
    sam = resolve_access(s, u.sam, world.shared, entitlement=active)
    assert sam is not None and sam.can(Capability.INVITE_MEMBERS)


def test_builders_work_inside_statements_over_the_same_tables(world):
    """Services nest these in statements that already select Journal or
    Moment; the subqueries must not bind to the outer row."""
    s, u = world.session, world.u
    titles = set(
        s.execute(
            select(col(Journal.title)).where(col(Journal.id).in_(visible_journal_ids(u.vera)))
        ).scalars()
    )
    assert titles == {"Family"}

    moments = set(
        s.execute(
            select(col(Moment.id)).where(col(Moment.id).in_(visible_moment_ids(u.vera)))
        ).scalars()
    )
    i = world.items
    assert moments == {i.olive_published.moment, i.walt_published.moment, i.lena_old.moment}


@pytest.mark.parametrize("name", NAMES)
@pytest.mark.parametrize("journal_ids", [visible_journal_ids, timeline_journal_ids])
def test_the_indexed_rule_finds_the_same_moments(world, name, journal_ids):
    s, user_id = world.session, getattr(world.u, name)

    def found(rule):
        joined = select(col(Moment.id)).outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        return set(s.execute(joined.where(rule)).scalars())

    ids = journal_ids(user_id)
    assert found(moments_visible_to_fast(s, user_id, journal_ids=ids)) == found(
        moments_visible_to(user_id, journal_ids=ids)
    )


def test_who_only_sees_their_own_moments(world):
    s, u = world.session, world.u
    assert {n for n in NAMES if only_sees_own_moments(s, getattr(u, n))} == {
        "ivan", "dina", "lena", "sam",
    }
    # What members wrote stays in the journal after they have all gone
    for row in s.execute(select(JournalMembership)).scalars():
        row.status = "removed"
        s.add(row)
    s.commit()
    assert not only_sees_own_moments(s, u.olive)
    assert only_sees_own_moments(s, u.walt)
