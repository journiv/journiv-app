"""What someone keeps, and no longer can do, once their role in a shared
journal changes, and what other members' content never shows (sharing plan
§5.2, §5.7). Same people as test_sharing_paths."""

import asyncio
import uuid
from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlmodel import select

from app.api.v1.endpoints.moments import (
    _build_moment_response,
    _build_moment_responses,
    _moment_tags,
    get_moment_calendar,
    update_moment,
)
from app.core.access import AccessDenied, NotAllowedChange
from app.core.access.client_features import _memberships_shown
from app.core.access.errors import SharingConflict
from app.core.access.export import ExportScope, journals_in_all_data
from app.core.exceptions import EntryNotFoundError
from app.core.time_utils import utc_now
from app.models.analytics import WritingStreak
from app.models.entry import Entry
from app.models.enums import ExportType, GoalFrequency, GoalLogSource, GoalLogStatus, GoalType
from app.models.goal import Goal, GoalLog
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership
from app.models.moment import Moment, MomentMedia
from app.models.moment_person_link import MomentPersonLink
from app.models.moment_tag_link import MomentTagLink
from app.models.mood import Mood
from app.models.person import Person
from app.models.tag import Tag
from app.models.user import User
from app.schemas.entry import EntryUpdate, QuillDelta
from app.schemas.journal import JournalUpdate
from app.schemas.moment import MomentCreate, MomentUpdate
from app.services.analytics_service import AnalyticsService
from app.services.entry_service import EntryService
from app.services.export_service import ExportService
from app.services.journal_service import JournalService
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.media_service import MediaService
from app.services.moment_lookup import MomentNotFoundError, get_visible_moment
from app.services.moment_service import MomentService
from app.services.mood_service import MoodService
from app.services.person_service import PersonService
from app.services.sharing.members import MembershipService
from app.services.tag_service import TagService
from app.services.user_service import UserService
from tests.unit.core.access.test_sharing_exports import (  # noqa: F401
    _notes,
    _sync,
    _target,
    media_root,
)
from tests.unit.core.access.test_sharing_paths import _co_editing, _delta, world  # noqa: F401

# ruff: noqa: F811 - pytest fixtures


def _member(world, name="walt", **changes):
    row = world.session.exec(
        select(JournalMembership).where(
            JournalMembership.user_id == getattr(world.u, name),
            JournalMembership.journal_id == world.family,
        )
    ).one()
    for key, value in changes.items():
        setattr(row, key, value)
    world.session.add(row)
    world.session.commit()
    return row


# --- a writer who became a viewer ------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        lambda s, w, i: MomentService(s).update_moment(i.moment, w, MomentUpdate(note="x")),
        lambda s, w, i: PersonService(s).replace_moment_people(i.moment, person_ids=[], user_id=w),
        lambda s, w, i: TagService(s).bulk_add_tags_to_moment(i.moment, ["x"], w),
        lambda s, w, i: MediaService(s).delete_media_by_id_sync(i.media, w),
        lambda s, w, i: EntryService(s).toggle_favorite(i.entry, w),
        lambda s, w, i: EntryService(s).update_entry(i.entry, w, EntryUpdate(title="x")),
    ],
)
def test_a_viewer_changes_nothing_they_wrote_before(world, change):
    _member(world, role="viewer")
    with pytest.raises(AccessDenied):
        change(world.session, world.u.walt, world.items.walt_pub)
    world.session.rollback()
    world.session.expire_all()
    assert world.session.get(MomentMedia, world.items.walt_pub.media) is not None


def test_a_refusal_is_a_403_from_the_api_not_a_500(world):
    _member(world, role="viewer")
    walt = world.session.get(User, world.u.walt)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(update_moment(world.items.walt_pub.moment, MomentUpdate(note="x"), walt, world.session))
    assert exc.value.status_code == 403


def test_a_quick_log_is_always_yours_to_change(world):
    service = MomentService(world.session)
    log = Moment(user_id=world.u.walt, logged_at_utc=utc_now(), logged_timezone="UTC", note="a")
    world.session.add(log)
    world.session.commit()
    _member(world, role="viewer")
    assert service.update_moment(log.id, world.u.walt, MomentUpdate(note="b")).note == "b"


# --- replaying a saved request -----------------------------------------------------


def test_a_replay_shows_nothing_of_a_journal_you_left(world):
    service = MomentService(world.session)
    data = MomentCreate.model_validate(
        {
            "logged_timezone": "UTC",
            "entry": {
                "journal_id": str(world.family),
                "title": "t",
                "content_delta": _delta("hello").model_dump(),
            },
        }
    )
    created, replayed = service.create_moment_idempotent(world.u.walt, data, "key-1")
    assert not replayed
    assert service.create_moment_idempotent(world.u.walt, data, "key-1") == (created, True)
    _member(world, status="removed")
    with pytest.raises(SharingConflict) as exc:
        service.create_moment_idempotent(world.u.walt, data, "key-1")
    assert exc.value.status_code == 409


# --- co-editing --------------------------------------------------------------------


def test_a_co_editor_cannot_change_how_often_or_as_what_media_appears(world):
    _co_editing(world)
    service = EntryService(world.session)
    entry = world.session.get(Entry, world.items.olive_pub.entry)
    media = str(world.items.olive_pub.media)
    for ops in (
        [{"insert": "x"}, {"insert": {"image": media}}, {"insert": {"image": media}}],
        [{"insert": "x"}, {"insert": {"video": media}}],
        [{"insert": "x"}, {"insert": {"image": media}}, {"insert": {"video": {"url": "https://example.com"}}}],
        [{"insert": "x"}],
    ):
        with pytest.raises(NotAllowedChange):
            service.update_entry(
                entry.id,
                world.u.walt,
                EntryUpdate(
                    content_delta=QuillDelta.model_validate({"ops": [*ops, {"insert": "\n"}]}),
                    expected_updated_at=entry.updated_at,
                ),
            )
        world.session.rollback()
    edited = service.update_entry(
        entry.id,
        world.u.walt,
        EntryUpdate(content_delta=_delta("new words", media), expected_updated_at=entry.updated_at),
    )
    assert edited.content_plain_text.startswith("new words")


def test_rights_are_checked_again_under_the_lock(world, monkeypatch):
    """Walt is removed while his edit waits for the row."""
    service = EntryService(world.session)

    def lock(entry_id):
        _member(world, status="removed")

    monkeypatch.setattr(service, "_lock_entry", lock)
    with pytest.raises(EntryNotFoundError):
        service.update_entry(world.items.walt_pub.entry, world.u.walt, EntryUpdate(title="x"))


def test_moving_an_entry_does_not_bring_the_right_to_publish(world):
    entry = world.session.get(Entry, world.items.walt_private.entry)
    entry.is_published = True
    world.session.add(entry)
    world.session.commit()
    service = EntryService(world.session)
    moved = service.update_entry(entry.id, world.u.walt, EntryUpdate(journal_id=world.family))
    assert moved.is_published is False


# --- other members' private things -----------------------------------------------------


def _goal_log(world, user_id, moment_id):
    goal = Goal(
        user_id=user_id, title="Private goal", goal_type=GoalType.ACHIEVE, frequency=GoalFrequency.DAILY
    )
    world.session.add(goal)
    world.session.flush()
    today = utc_now().date()
    world.session.add(
        GoalLog(
            goal_id=goal.id, user_id=user_id, logged_date=today, period_start=today, period_end=today,
            status=GoalLogStatus.SUCCESS, source=GoalLogSource.AUTO, moment_id=moment_id,
        )
    )
    world.session.commit()
    return goal.id


def test_other_members_goals_are_in_no_export_or_filter(world):
    moment_id = world.items.walt_pub.moment
    goal_id = _goal_log(world, world.u.walt, moment_id)
    export = ExportService(world.session)
    for user, count in ((world.u.walt, 1), (world.u.olive, 0)):
        logs = export._build_tags_and_goals_prefetch([moment_id], user)["goal_logs_by_moment"]
        assert len(logs[moment_id]) == count
        statement = select(Moment.id).where(Moment.id == moment_id)
        filtered = MomentService(world.session).apply_scope_filters(
            statement, user_id=user, goal_id=goal_id
        )
        assert len(world.session.exec(filtered).all()) == count


def test_only_your_own_tags_people_and_moods_filter(world):
    """Another member's are shown, but knowing an ID doesn't make them a filter."""
    moment_id = world.items.walt_pub.moment
    tag = Tag(user_id=world.u.walt, name="trip")
    person = Person(user_id=world.u.walt, name="Pia", normalized_name="pia")
    mood = Mood(user_id=world.u.walt, name="Cosy", score=4, category="positive", position=0)
    world.session.add_all([tag, person, mood])
    world.session.flush()
    world.session.add(MomentTagLink(moment_id=moment_id, tag_id=tag.id))
    world.session.add(MomentPersonLink(moment_id=moment_id, person_id=person.id))
    moment = world.session.get(Moment, moment_id)
    moment.primary_mood_id = mood.id
    world.session.add(moment)
    world.session.commit()
    for scope in ({"tag_ids": [tag.id]}, {"person_ids": [person.id]}, {"mood_ids": [mood.id]}):
        for user, count in ((world.u.walt, 1), (world.u.olive, 0)):
            statement = MomentService(world.session).apply_scope_filters(
                select(Moment.id), user_id=user, **scope
            )
            assert len(world.session.exec(statement).all()) == count, scope

    # Their mood comes with the moment: it isn't in anyone else's list.
    for user, name in ((world.u.walt, None), (world.u.olive, "Cosy")):
        caller = world.session.get(User, user)
        one = _build_moment_response(world.session, moment, caller)
        [listed] = _build_moment_responses(world.session, [moment], caller)
        for shown in (one, listed):
            assert (shown.primary_mood and shown.primary_mood.name) == name


def test_other_members_see_a_tag_without_its_usage(world):
    tag = Tag(user_id=world.u.walt, name="trip", usage_count=7)
    world.session.add(tag)
    world.session.flush()
    world.session.add(MomentTagLink(moment_id=world.items.walt_pub.moment, tag_id=tag.id))
    world.session.commit()
    moment = world.session.get(Moment, world.items.walt_pub.moment)
    [mine] = _moment_tags(moment, world.session.get(User, world.u.walt))
    [theirs] = _moment_tags(moment, world.session.get(User, world.u.olive))
    assert (mine.is_mine, mine.usage_count) == (True, 7)
    assert (theirs.is_mine, theirs.usage_count) == (False, 0)


def test_someone_without_invite_rights_cannot_probe_for_invitations(world):
    _member(world, "lena", status="invited")
    codes = set()
    for target in (world.u.lena, world.u.sam, uuid.uuid4()):
        with pytest.raises(AccessDenied) as exc:
            MembershipService(world.session, world.u.vera).remove(world.family, target)
        codes.add((exc.value.status_code, str(exc.value.detail)))
        world.session.rollback()
    assert len(codes) == 1


# --- counts and statistics --------------------------------------------------------------


def _streak(world, user_id):
    return world.session.exec(
        select(WritingStreak)
        .where(WritingStreak.user_id == user_id)
        .execution_options(populate_existing=True)
    ).one()


def test_people_statistics_stop_counting_a_journal_you_left(world):
    alice = Person(user_id=world.u.walt, name="Alice", normalized_name="alice")
    world.session.add(alice)
    world.session.flush()
    world.session.add(MomentPersonLink(moment_id=world.items.walt_pub.moment, person_id=alice.id))
    world.session.commit()
    service = PersonService(world.session)

    def counted():
        stats = service._person_stats_subquery(world.u.walt)
        return world.session.exec(
            select(stats.c.person_id).where(stats.c.person_id == alice.id)
        ).first() is not None

    assert counted()
    _member(world, status="removed")
    assert not counted()


def test_stored_statistics_do_not_depend_on_the_client(world):
    service = AnalyticsService(world.session)
    service.recalculate_writing_streak_stats(world.u.walt)
    with_sharing = _streak(world, world.u.walt).total_entries
    token = _memberships_shown.set(False)
    try:
        service.recalculate_writing_streak_stats(world.u.walt)
    finally:
        _memberships_shown.reset(token)
    assert _streak(world, world.u.walt).total_entries == with_sharing == 2


def test_leaving_updates_the_streak(world):
    AnalyticsService(world.session).recalculate_writing_streak_stats(world.u.walt)
    assert _streak(world, world.u.walt).total_entries == 2
    MembershipService(world.session, world.u.walt).leave(world.family)
    assert _streak(world, world.u.walt).total_entries == 1


def test_deleting_a_moment_or_making_it_a_draft_updates_the_journal(world):
    journals = JournalService(world.session)
    journals.recalculate_journal_entry_count(world.family)

    def count():
        world.session.expire_all()
        return world.session.get(Journal, world.family).entry_count

    before = count()
    MomentService(world.session).delete_moment(world.items.walt_pub.moment, world.u.walt)
    assert count() == before - 1
    EntryService(world.session).update_entry(
        world.items.olive_pub.entry, world.u.olive, EntryUpdate(is_draft=True)
    )
    assert count() == before - 2


def test_a_members_preference_does_not_touch_the_journal(world):
    journal = world.session.get(Journal, world.family)
    journal.updated_at = utc_now() - timedelta(days=3)
    world.session.add(journal)
    world.session.commit()
    before = journal.updated_at
    service = JournalService(world.session)
    service.update_journal(world.family, world.u.walt, JournalUpdate(is_favorite=True))
    world.session.refresh(journal)
    assert journal.updated_at == before
    service.update_journal(world.family, world.u.olive, JournalUpdate(title="Us"))
    world.session.refresh(journal)
    assert journal.updated_at != before


# --- deleting an account ------------------------------------------------------------------


def test_deleting_an_account_tidies_other_peoples_journals(world):
    journals = JournalService(world.session)
    journals.recalculate_journal_entry_count(world.family)
    family = world.session.get(Journal, world.family)
    before = family.entry_count
    family.pending_owner_user_id = world.u.walt
    family.pending_owner_at = utc_now()
    world.session.add(family)
    world.session.commit()

    UserService(world.session).delete_user(str(world.u.walt))

    world.session.expire_all()
    family = world.session.get(Journal, world.family)
    assert family.entry_count == before - 1
    assert (family.pending_owner_user_id, family.pending_owner_at) == (None, None)


def test_deleting_the_owner_tidies_the_members(world):
    AnalyticsService(world.session).recalculate_writing_streak_stats(world.u.walt)
    # An entry with nothing but text: its Moment is empty once the entry is gone
    draft = world.items.walt_draft.moment
    UserService(world.session).delete_user(str(world.u.olive))
    world.session.expire_all()
    assert world.session.get(Moment, draft) is None
    assert world.session.get(Moment, world.items.walt_pub.moment) is not None  # has a photo
    assert _streak(world, world.u.walt).total_entries == 1


# --- a synced folder ----------------------------------------------------------------------


def test_becoming_a_viewer_keeps_the_synced_notes(world, media_root, tmp_path):
    target = _target(world, world.u.walt, [world.family, world.walts_own])
    vault = tmp_path / "sync" / "vault"
    _sync(world, target, tmp_path / "sync")
    before = _notes(vault)
    assert "Journals/Family.md" in before
    _member(world, role="viewer")
    for _ in range(2):
        run = _sync(world, target, tmp_path / "sync")
        assert _notes(vault) == before
    assert any("no longer see or export" in warning for warning in run.warnings or [])
    # Deleting the entry in Journiv still removes its note
    _member(world, role="writer")
    MomentService(world.session).delete_moment(world.items.walt_pub.moment, world.u.walt)
    _member(world, role="viewer")
    _sync(world, target, tmp_path / "sync")
    assert len(_notes(vault)) == len(before) - 1


def test_an_older_app_shows_only_what_you_wrote_in_your_own_journal(world):
    theirs = world.items.walt_pub.moment
    assert get_visible_moment(world.session, world.u.olive, theirs)
    token = _memberships_shown.set(False)
    try:
        with pytest.raises(MomentNotFoundError):
            get_visible_moment(world.session, world.u.olive, theirs)
        with pytest.raises(EntryNotFoundError):
            EntryService(world.session)._get_visible_entry(
                world.items.walt_pub.entry, world.u.olive
            )
    finally:
        _memberships_shown.reset(token)


def test_a_day_in_the_calendar_shows_your_own_mood(world):
    mine = Mood(user_id=world.u.olive, name="Calm", score=4, category="positive", position=0)
    theirs = Mood(user_id=world.u.walt, name="Cosy", score=4, category="positive", position=0)
    world.session.add_all([mine, theirs])
    world.session.flush()
    now = utc_now()
    for item, mood, at in (
        (world.items.olive_pub, mine, now - timedelta(minutes=5)),
        (world.items.walt_pub, theirs, now),
    ):
        moment = world.session.get(Moment, item.moment)
        moment.primary_mood_id, moment.logged_at_utc, moment.logged_date_tz = mood.id, at, now.date()
        moment.logged_timezone = "UTC"
        world.session.add(moment)
    world.session.commit()
    [day] = [
        d
        for d in asyncio.run(
            get_moment_calendar(
                world.session.get(User, world.u.olive), world.session,
                start_date=now.date(), end_date=now.date(),
                mood_ids=[], person_ids=[], tag_ids=[], activity_ids=[],
            )
        )
        if d.logged_date_tz == now.date()
    ]
    assert day.primary_mood_id == mine.id


def test_an_all_data_export_names_only_journals_you_wrote_in(world):
    def journals(user):
        return set(
            world.session.exec(select(Journal.id).where(journals_in_all_data(user))).all()
        )

    shared = world.session.get(Entry, world.items.walt_pub.entry).journal_id
    assert shared in journals(world.u.walt)
    assert shared in journals(world.u.olive)  # hers, even without entries
    assert shared not in journals(world.u.vera)  # only reads it


def test_a_moderator_cannot_delete_an_entry_moved_away_meanwhile(world, monkeypatch):
    own = Journal(user_id=world.u.walt, title="Private")
    world.session.add(own)
    world.session.commit()
    own_id, entry_id = own.id, world.items.walt_pub.entry
    lock = EntryService._lock_entry

    def moved_while_waiting(self, locked_id):
        entry = self.session.get(Entry, locked_id)
        entry.journal_id = own_id
        self.session.add(entry)
        self.session.commit()
        lock(self, locked_id)

    monkeypatch.setattr(EntryService, "_lock_entry", moved_while_waiting)
    with pytest.raises(EntryNotFoundError):
        EntryService(world.session).delete_entry(entry_id, world.u.olive)
    assert world.session.get(Entry, entry_id) is not None


def test_mood_statistics_leave_out_a_journal_you_left(world):
    mood = Mood(user_id=world.u.walt, name="Cosy", score=4, category="positive", position=0)
    world.session.add(mood)
    world.session.flush()
    moment = world.session.get(Moment, world.items.walt_pub.moment)
    moment.primary_mood_id = mood.id
    world.session.add(moment)
    world.session.commit()
    journal_id = world.session.get(Entry, world.items.walt_pub.entry).journal_id
    moods = MoodService(world.session)
    assert moods.get_mood_streak(world.u.walt)["total_days_logged"] == 1
    MembershipService(world.session, world.u.walt).leave(journal_id)
    assert moods.get_mood_streak(world.u.walt)["total_days_logged"] == 0


def test_a_sync_stops_copying_others_notes_when_the_role_changes_midway(world):
    builder = MarkdownVaultBuilder(
        ExportService(world.session),
        world.u.vera,
        export_type=ExportType.JOURNAL,
        journal_ids=[str(world.family)],
    )
    moments = [world.items.walt_pub.moment, world.items.olive_pub.moment]
    row = world.session.exec(
        select(JournalMembership).where(JournalMembership.user_id == world.u.vera)
    ).one()
    as_co_owner = ExportScope(user_id=world.u.vera, all_authors=frozenset([world.family]))
    builder._scope = as_co_owner  # what an earlier chunk resolved as co-owner
    assert set(world.session.exec(builder._scoped_moment_query()).all())
    row.role = "writer"
    world.session.add(row)
    world.session.commit()
    assert builder.moment_ids_still_in_scope(moments) == set()
