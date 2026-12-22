"""Read and write paths with a shared journal (sharing phase S1).

There is no way to share yet, so memberships are inserted by hand: Olive
owns "Family", Walt writes in it, Vera only reads it (and hides it from her
timeline), and Lena left it.
"""

import uuid
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import event
from sqlmodel import Session, create_engine, select

from app.api.v1.builders.journals import build_journal_response
from app.core.access import AccessDenied, NotAllowedChange
from app.core.access.export import (
    ExportNotAllowed,
    check_export_request,
    resolve_export_scope,
)
from app.core.exceptions import EntryNotFoundError, JournalNotFoundError
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import ExportType, MediaType
from app.models.journal import Journal
from app.models.journal_membership import JournalActivity, JournalMembership
from app.models.moment import Moment, MomentMedia
from app.models.user import User
from app.schemas.entry import EntryCreate, EntryUpdate, QuillDelta
from app.schemas.journal import JournalUpdate
from app.services.entry_service import EntryService
from app.services.export_service import ExportService
from app.services.journal_service import JournalService
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.media_service import MediaService
from app.services.moment_lookup import (
    MomentNotFoundError,
    get_owned_moment,
    get_visible_moment,
)
from app.services.moment_service import MomentService
from app.services.sharing.deletion import deletion_impact

NAMES = ("olive", "walt", "vera", "lena", "sam")


def _delta(text: str, *media_ids: str) -> QuillDelta:
    ops = [{"insert": text}] + [{"insert": {"image": media_id}} for media_id in media_ids]
    return QuillDelta.model_validate({"ops": ops + [{"insert": "\n"}]})


@pytest.fixture
def world():
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def _foreign_keys(dbapi_connection, _record):
        # As the app does: cascades are the database's job
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    BaseModel.metadata.create_all(engine)
    session = Session(engine)

    users = {}
    for name in NAMES:
        user = User(email=f"{name}@example.com", password="x", name=name.title())
        session.add(user)
        users[name] = user
    session.flush()
    u = SimpleNamespace(**{name: user.id for name, user in users.items()})

    family = Journal(user_id=u.olive, title="Family", position=0)
    olives_own = Journal(user_id=u.olive, title="Olive's notes", position=1)
    walts_own = Journal(user_id=u.walt, title="Walt's notes", position=0)
    session.add_all([family, olives_own, walts_own])
    session.flush()
    for user_id, role, status, timeline in (
        (u.walt, "writer", "active", True),
        (u.vera, "viewer", "active", False),
        (u.lena, "writer", "left", True),
    ):
        session.add(
            JournalMembership(
                journal_id=family.id,
                user_id=user_id,
                role=role,
                status=status,
                include_in_timeline=timeline,
                position=1,
            )
        )

    def moment(user_id, journal=None, *, draft=False, title=None, days_ago=0, media=False):
        m = Moment(
            user_id=user_id,
            logged_at_utc=utc_now() - timedelta(days=days_ago),
            logged_timezone="UTC",
            logged_date_tz=(utc_now() - timedelta(days=days_ago)).date(),
            note=None if journal else "a quick log",
        )
        session.add(m)
        session.flush()
        media_id = None
        if media:
            row = MomentMedia(
                moment_id=m.id,
                media_type=MediaType.IMAGE,
                file_path=f"{uuid.uuid4()}.jpg",
                file_size=10,
                original_filename="photo.jpg",
                mime_type="image/jpeg",
            )
            session.add(row)
            m.media_count = 1
            session.add(m)
            session.flush()
            media_id = row.id
        entry = None
        if journal is not None:
            entry = Entry(
                user_id=user_id,
                journal_id=journal.id,
                moment_id=m.id,
                title=title,
                is_draft=draft,
                word_count=2,
                content_delta=_delta(title or "words", *([str(media_id)] if media_id else [])).model_dump(),
                content_plain_text=title,
            )
            session.add(entry)
            session.flush()
        return SimpleNamespace(moment=m.id, entry=entry.id if entry else None, media=media_id)

    items = SimpleNamespace(
        olive_pub=moment(u.olive, family, title="olive published", media=True),
        olive_draft=moment(u.olive, family, draft=True, title="olive draft"),
        walt_pub=moment(u.walt, family, title="walt published", days_ago=1, media=True),
        walt_draft=moment(u.walt, family, draft=True, title="walt draft"),
        walt_private=moment(u.walt, walts_own, title="walt private"),
        lena_old=moment(u.lena, family, title="lena old"),
        lena_draft=moment(u.lena, family, draft=True, title="lena draft"),
        olive_note=moment(u.olive, olives_own, title="olive notes"),
    )
    session.commit()
    yield SimpleNamespace(
        session=session,
        u=u,
        family=family.id,
        olives_own=olives_own.id,
        walts_own=walts_own.id,
        items=items,
    )
    session.close()


def _co_editing(world, on=True):
    journal = world.session.get(Journal, world.family)
    journal.co_editing = on
    world.session.add(journal)
    world.session.commit()


# --- journals -----------------------------------------------------------------


def test_member_sees_shared_journal_with_their_role(world):
    views = {v.journal.id: v for v in JournalService(world.session).get_user_journals(world.u.walt)}
    assert set(views) == {world.family, world.walts_own}
    family = build_journal_response(views[world.family])
    assert family.access_role == "writer"
    assert family.is_shared is True
    assert family.member_count == 2  # walt and vera; lena left
    assert family.owner is not None and family.owner.name == "Olive"
    assert family.permissions is not None
    assert family.permissions.can_create_entry and not family.permissions.can_invite
    assert family.pending_invitation_count is None


def test_owner_response_matches_single_user_behaviour(world):
    view = JournalService(world.session).get_journal_view(world.olives_own, world.u.olive)
    response = build_journal_response(view)
    assert response.access_role == "owner"
    assert response.is_shared is False
    assert response.permissions is not None and response.permissions.can_delete_journal
    assert response.pending_invitation_count == 0


def test_viewer_permissions(world):
    view = JournalService(world.session).get_journal_view(world.family, world.u.vera)
    permissions = build_journal_response(view).permissions
    assert permissions is not None
    assert not permissions.can_create_entry
    assert permissions.can_leave
    assert not permissions.can_export_own


def test_former_member_and_stranger_get_not_found(world):
    service = JournalService(world.session)
    for user in (world.u.lena, world.u.sam):
        assert service.get_journal_by_id(world.family, user) is None
        with pytest.raises(JournalNotFoundError):
            service.toggle_favorite(world.family, user)


def test_preferences_are_per_user(world):
    service = JournalService(world.session)
    service.toggle_favorite(world.family, world.u.walt)
    service.archive_journal(world.family, world.u.vera)

    journal = world.session.get(Journal, world.family)
    assert journal.is_favorite is False and journal.is_archived is False
    assert service.get_journal_view(world.family, world.u.walt).is_favorite is True
    assert service.get_journal_view(world.family, world.u.vera).is_archived is True
    # Archived for Vera only: gone from her default list, still in Olive's
    assert world.family not in {v.journal.id for v in service.get_user_journals(world.u.vera)}
    assert world.family in {v.journal.id for v in service.get_user_journals(world.u.olive)}
    assert [v.journal.id for v in service.get_favorite_journals(world.u.walt)] == [world.family]


def test_member_can_set_preferences_but_not_details(world):
    service = JournalService(world.session)
    view = service.update_journal(world.family, world.u.walt, JournalUpdate(is_favorite=True))
    assert view.is_favorite is True
    with pytest.raises(AccessDenied):
        service.update_journal(world.family, world.u.walt, JournalUpdate(title="Mine now"))
    assert world.session.get(Journal, world.family).title == "Family"


def test_reorder_writes_owned_and_member_rows(world):
    service = JournalService(world.session)
    service.reorder_journals(world.u.walt, [(world.walts_own, 1), (world.family, 0)])
    ordered = [v.journal.id for v in service.get_user_journals(world.u.walt)]
    assert ordered == [world.family, world.walts_own]
    # Olive's own order is untouched
    assert world.session.get(Journal, world.family).position == 0
    with pytest.raises(JournalNotFoundError):
        service.reorder_journals(world.u.sam, [(world.family, 0)])


def test_entry_count_counts_every_author(world):
    journal = JournalService(world.session).recalculate_journal_entry_count(world.family)
    # Published entries by olive, walt and lena; drafts don't count
    assert journal.entry_count == 3


def test_only_the_owner_deletes_a_journal_and_members_keep_quick_logs(world):
    service = JournalService(world.session)
    with pytest.raises(AccessDenied):
        service.delete_journal(world.family, world.u.walt)

    service.delete_journal(world.family, world.u.olive)
    session = world.session
    assert session.get(Journal, world.family) is None
    assert session.exec(select(JournalMembership)).all() == []
    # Walt's moment with media is now his quick log; empty ones are pruned
    walts = session.get(Moment, world.items.walt_pub.moment)
    assert walts is not None and walts.user_id == world.u.walt
    assert session.get(Moment, world.items.walt_draft.moment) is None


# --- entries ------------------------------------------------------------------


def test_writer_creates_entries_viewer_cannot(world):
    service = EntryService(world.session)
    walts_moment = Moment(user_id=world.u.walt, logged_at_utc=utc_now(), logged_timezone="UTC")
    vera_moment = Moment(user_id=world.u.vera, logged_at_utc=utc_now(), logged_timezone="UTC")
    world.session.add_all([walts_moment, vera_moment])
    world.session.commit()

    entry = service.create_entry(
        world.u.walt,
        EntryCreate(journal_id=world.family, moment_id=walts_moment.id, title="hello"),
    )
    assert entry.journal_id == world.family
    assert world.session.get(Journal, world.family).entry_count == 4

    with pytest.raises(AccessDenied):
        service.create_entry(
            world.u.vera,
            EntryCreate(journal_id=world.family, moment_id=vera_moment.id, title="no"),
        )
    # Someone else's moment can't carry your entry
    with pytest.raises(Exception, match="Moment not found"):
        service.create_entry(
            world.u.walt,
            EntryCreate(journal_id=world.family, moment_id=vera_moment.id, title="no"),
        )


def test_entry_reads_hide_other_members_drafts(world):
    service = EntryService(world.session)
    titles = {
        e.title
        for e in service.get_journal_entries(world.family, world.u.vera, include_drafts=True)
    }
    assert titles == {"olive published", "walt published", "lena old"}
    assert service.get_entry_by_id(world.items.walt_draft.entry, world.u.olive) is None
    assert service.get_entry_by_id(world.items.walt_draft.entry, world.u.walt) is not None
    with pytest.raises(JournalNotFoundError):
        service.get_journal_entries(world.family, world.u.sam)


def test_personal_lists_are_mine_and_still_visible(world):
    service = EntryService(world.session)
    # Lena left: her draft there is out of reach, even in her own drafts list
    assert service.get_user_drafts(world.u.lena) == []
    assert {e.title for e in service.get_user_drafts(world.u.walt)} == {"walt draft"}
    # The entries list is everything visible; drafts only your own
    titles = {e.title for e in service.get_user_entries(world.u.vera, include_drafts=True)}
    assert titles == {"olive published", "walt published", "lena old"}


def test_non_author_edit_needs_co_editing(world):
    service = EntryService(world.session)
    entry = world.session.get(Entry, world.items.walt_pub.entry)
    with pytest.raises(AccessDenied):
        service.update_entry(
            entry.id,
            world.u.olive,
            EntryUpdate(title="Edited", expected_updated_at=entry.updated_at),
        )


def test_co_editing_rules(world):
    _co_editing(world)
    service = EntryService(world.session)
    entry = world.session.get(Entry, world.items.walt_pub.entry)
    media_id = str(world.items.walt_pub.media)

    with pytest.raises(NotAllowedChange) as missing_version:
        service.update_entry(entry.id, world.u.olive, EntryUpdate(title="Edited"))
    assert missing_version.value.code == "expected_updated_at_required"

    for update in (
        EntryUpdate(is_draft=True, expected_updated_at=entry.updated_at),
        EntryUpdate(journal_id=world.olives_own, expected_updated_at=entry.updated_at),
        EntryUpdate(is_favorite=True, expected_updated_at=entry.updated_at),
    ):
        with pytest.raises(NotAllowedChange) as not_editable:
            service.update_entry(entry.id, world.u.olive, update)
        assert not_editable.value.code == "field_not_editable"

    with pytest.raises(NotAllowedChange) as media_change:
        service.update_entry(
            entry.id,
            world.u.olive,
            EntryUpdate(content_delta=_delta("no photo"), expected_updated_at=entry.updated_at),
        )
    assert media_change.value.code == "media_change_not_allowed"

    edited = service.update_entry(
        entry.id,
        world.u.olive,
        EntryUpdate(
            title="Better title",
            content_delta=_delta("rewritten", media_id),
            expected_updated_at=entry.updated_at,
        ),
    )
    assert edited.title == "Better title"
    assert edited.user_id == world.u.walt
    assert edited.last_edited_by_user_id == world.u.olive
    # The photo is still there
    assert world.session.get(MomentMedia, world.items.walt_pub.media) is not None

    # A viewer can't co-edit
    with pytest.raises(AccessDenied):
        service.update_entry(
            entry.id, world.u.vera, EntryUpdate(title="x", expected_updated_at=edited.updated_at)
        )


def test_author_edit_records_last_editor_and_moves_need_rights(world):
    service = EntryService(world.session)
    entry = service.update_entry(
        world.items.walt_pub.entry, world.u.walt, EntryUpdate(title="Walt again")
    )
    assert entry.last_edited_by_user_id == world.u.walt

    moved = service.update_entry(
        world.items.walt_pub.entry, world.u.walt, EntryUpdate(journal_id=world.walts_own)
    )
    assert moved.journal_id == world.walts_own
    # Into a journal where Walt can't write
    with pytest.raises(JournalNotFoundError):
        service.update_entry(
            world.items.walt_pub.entry, world.u.walt, EntryUpdate(journal_id=world.olives_own)
        )


def test_moderator_delete_keeps_the_authors_moment_and_logs_it(world):
    service = EntryService(world.session)
    with pytest.raises(AccessDenied):
        service.delete_entry(world.items.olive_pub.entry, world.u.walt)
    with pytest.raises(AccessDenied):
        service.delete_entry(world.items.walt_pub.entry, world.u.vera)

    service.delete_entry(world.items.walt_pub.entry, world.u.olive)
    assert world.session.get(Entry, world.items.walt_pub.entry) is None
    moment = world.session.get(Moment, world.items.walt_pub.moment)
    assert moment is not None and moment.user_id == world.u.walt
    activity = world.session.exec(select(JournalActivity)).one()
    assert activity.action == "entry_deleted_by_moderator"
    assert activity.actor_user_id == world.u.olive
    assert activity.target_user_id == world.u.walt
    assert activity.target_entry_id == world.items.walt_pub.entry


def test_entry_favourite_is_the_authors(world):
    service = EntryService(world.session)
    with pytest.raises(AccessDenied):
        service.toggle_favorite(world.items.walt_pub.entry, world.u.olive)
    with pytest.raises(EntryNotFoundError):
        service.toggle_favorite(world.items.walt_draft.entry, world.u.olive)
    assert service.toggle_favorite(world.items.walt_pub.entry, world.u.walt).is_favorite


# --- moments --------------------------------------------------------------------


def test_timeline_respects_include_in_timeline(world):
    service = MomentService(world.session)
    vera_timeline, _, _ = service.get_moments(world.u.vera, include_empty=True)
    assert vera_timeline == []
    in_journal, _, _ = service.get_moments(world.u.vera, journal_id=world.family, include_empty=True)
    assert {m.id for m in in_journal} == {
        world.items.olive_pub.moment,
        world.items.walt_pub.moment,
        world.items.lena_old.moment,
    }
    walt_timeline, _, _ = service.get_moments(world.u.walt, include_drafts=True, include_empty=True)
    ids = {m.id for m in walt_timeline}
    assert world.items.walt_draft.moment in ids
    assert world.items.olive_draft.moment not in ids
    assert world.items.olive_note.moment not in ids


def test_calendar_matches_the_timeline(world):
    service = MomentService(world.session)
    assert service.get_calendar_summary(world.u.vera) == []
    walt_days = {m.id for m in service.get_calendar_summary(world.u.walt)}
    assert world.items.olive_pub.moment in walt_days
    assert world.items.olive_draft.moment not in walt_days


def test_moment_reads_are_visible_writes_are_the_authors(world):
    session = world.session
    assert get_visible_moment(session, world.u.vera, world.items.walt_pub.moment)
    with pytest.raises(MomentNotFoundError):
        get_visible_moment(session, world.u.vera, world.items.walt_draft.moment)
    with pytest.raises(MomentNotFoundError):
        get_owned_moment(session, world.u.vera, world.items.walt_pub.moment)
    with pytest.raises(MomentNotFoundError):
        MomentService(session).delete_moment(world.items.walt_pub.moment, world.u.olive)
    # Lena left: her own moment in Family is no longer hers to change
    with pytest.raises(MomentNotFoundError):
        get_owned_moment(session, world.u.lena, world.items.lena_old.moment)


# --- media ----------------------------------------------------------------------


def test_media_reads_are_visible_changes_are_the_authors(world):
    service = MediaService(world.session)
    media_id = world.items.olive_pub.media
    assert service.get_media_by_id(media_id, world.u.vera, world.session).id == media_id
    assert service.media_author_id(world.session, service.get_media_by_id(media_id, world.u.vera, world.session)) == world.u.olive
    with pytest.raises(AccessDenied):
        service.get_owned_media_by_id(media_id, world.u.vera, world.session)
    assert service.get_owned_media_by_id(media_id, world.u.olive, world.session).id == media_id
    signed = service.get_signed_moment_media(world.session, world.u.vera, world.items.olive_pub.moment)
    assert [m.id for m in signed] == [media_id]
    assert service.get_signed_moment_media(world.session, world.u.sam, world.items.olive_pub.moment) == []


# --- export ---------------------------------------------------------------------


def test_export_scope_by_role(world):
    session = world.session
    owner = resolve_export_scope(session, world.u.olive, [world.family])
    assert owner.all_authors == {world.family}
    writer = resolve_export_scope(session, world.u.walt, [world.family])
    assert writer.own_only == {world.family}
    with pytest.raises(ExportNotAllowed):
        resolve_export_scope(session, world.u.vera, [world.family])
    with pytest.raises(ExportNotAllowed):
        check_export_request(session, world.u.vera, [world.family])
    # A journal you can't see is left out when the job runs, as before sharing
    check_export_request(session, world.u.sam, [world.family])


def test_export_counts_follow_the_scope(world):
    service = ExportService(world.session)
    family = [str(world.family)]
    # Everyone's published entries plus Olive's draft
    assert service.count_entries(world.u.olive, ExportType.JOURNAL, family) == 4
    # Only Walt's own, drafts included
    assert service.count_entries(world.u.walt, ExportType.JOURNAL, family) == 2
    # Everything of Walt's he can still see; Lena's left-behind entries are gone
    assert service.count_entries(world.u.walt, ExportType.FULL) == 3
    assert service.count_entries(world.u.lena, ExportType.FULL) == 0


def test_export_marks_other_authors_and_drops_their_people(world):
    service = ExportService(world.session)
    data = service.build_export_data(
        world.u.olive, ExportType.JOURNAL, [str(world.family)], include_media=False
    )
    authors = {
        m.entry.title: m.entry.author_name for m in data.moments if m.entry is not None
    }
    assert authors["walt published"] == "Walt"
    assert authors["olive published"] is None
    assert "walt draft" not in authors


def test_a_sync_run_leaves_out_a_journal_you_were_removed_from(world):
    """The target still names the journal; the run skips it and says so."""
    s, u = world.session, world.u

    def titles():
        builder = MarkdownVaultBuilder(
            ExportService(s), u.walt, export_type=ExportType.JOURNAL,
            journal_ids=[str(world.family), str(world.walts_own)],
        )
        builder.skip_unavailable_journals = True
        rows = s.execute(builder._scoped_moment_query()).all()
        return {title for _, _, _, title in rows}, builder.skipped_journal_ids

    assert titles() == ({"walt published", "walt draft", "walt private"}, [])
    row = s.exec(select(JournalMembership).where(JournalMembership.user_id == u.walt)).one()
    row.status = "removed"
    s.add(row)
    s.commit()
    assert titles() == ({"walt private"}, [world.family])


# --- account deletion -------------------------------------------------------------


def test_deletion_impact(world):
    olive = deletion_impact(world.session, world.u.olive)
    assert [(j.title, j.member_count, j.other_members_entry_count) for j in olive.owned_shared_journals] == [
        ("Family", 2, 4)
    ]
    walt = deletion_impact(world.session, world.u.walt)
    assert walt.owned_shared_journals == []
    assert (walt.entries_in_others_journals, walt.others_journal_count) == (2, 1)


# --- analytics ------------------------------------------------------------------


def test_analytics_count_only_your_own_writing(world):
    from app.services.analytics_service import AnalyticsService

    service = AnalyticsService(world.session)
    journals = {
        j["journal_id"]: j for j in service.get_journal_analytics(world.u.walt)["journals"]
    }
    # Family shows up for Walt, with only his published entry in it
    assert journals[str(world.family)]["entry_count"] == 1
    assert journals[str(world.walts_own)]["entry_count"] == 1
    assert str(world.olives_own) not in journals
    # Vera sees Family but wrote nothing there
    vera = {j["journal_id"]: j for j in service.get_journal_analytics(world.u.vera)["journals"]}
    assert vera[str(world.family)]["entry_count"] == 0
    # Lena left: her entries there no longer count
    assert service.get_journal_analytics(world.u.lena)["journals"] == []

    streak = service.recalculate_writing_streak_stats(world.u.walt)
    assert streak.total_entries == 2
