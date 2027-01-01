"""Shared journals end to end, with Journiv Plus absent (sharing plan §5.12).

Every basic flow works without Plus: search, invite, accept, write,
co-edit, conflict, remove, decline, cancel, leave, stop sharing and
ownership transfer.
"""
from datetime import date

import pytest

from tests.integration.helpers import upload_sample_media
from tests.lib import ApiUser, JournivApiClient, make_api_user


@pytest.fixture
def people(api_client: JournivApiClient):
    def _make(n: int) -> list[ApiUser]:
        return [make_api_user(api_client) for _ in range(n)]

    return _make


def _journal(api: JournivApiClient, owner: ApiUser, title: str = "Family") -> dict:
    return api.create_journal(owner.access_token, title=title, color="#3B82F6", description="", icon="📝")


def _entry(api: JournivApiClient, author: ApiUser, journal_id: str, title: str) -> dict:
    return api.create_entry_with_moment(
        author.access_token,
        journal_id=journal_id,
        title=title,
        content=f"{title} text",
        logged_date=date.today().isoformat(),
    )


def _share(api: JournivApiClient, owner: ApiUser, journal_id: str, member: ApiUser, role="writer") -> str:
    invited = api.invite(owner.access_token, journal_id, member.user_id, role, expected=(201,)).json()
    assert invited["status"] == "invited"
    invitations = api.list_invitations(member.access_token, expected=(200,)).json()
    membership_id = next(i["membership_id"] for i in invitations if i["journal_id"] == journal_id)
    api.answer_invitation(member.access_token, membership_id, "accept", expected=(200,))
    return membership_id


def _journal_ids(api: JournivApiClient, user: ApiUser, **kw) -> set[str]:
    return {j["id"] for j in api.request("GET", "/journals/", token=user.access_token, expected=(200,), **kw).json()}


def test_search_invite_accept_write_coedit_conflict_remove(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)

    found = api_client.search_users(olive.access_token, walt.email[:12], expected=(200,)).json()
    assert [p["id"] for p in found] == [walt.user_id]
    assert found[0]["email"] == walt.email

    _share(api_client, olive, journal["id"], walt)
    seen = api_client.get_journal(walt.access_token, journal["id"])
    assert (seen["access_role"], seen["is_shared"]) == ("writer", True)
    assert seen["owner"]["id"] == olive.user_id
    assert seen["permissions"]["can_create_entry"] is True
    assert seen["permissions"]["can_invite"] is False

    olives = _entry(api_client, olive, journal["id"], "Olive's day")
    walts = _entry(api_client, walt, journal["id"], "Walt's day")
    listed = api_client.request(
        "GET", f"/entries/journal/{journal['id']}", token=olive.access_token, expected=(200,)
    ).json()
    assert {e["id"] for e in listed} == {olives["id"], walts["id"]}
    walts_seen = next(e for e in listed if e["id"] == walts["id"])
    assert walts_seen["author"]["id"] == walt.user_id
    assert walts_seen["can_edit"] is False  # co-editing is off

    # Without co-editing, nobody edits another member's entry
    opened = api_client.get_entry(walt.access_token, olives["id"])["updated_at"]
    api_client.request(
        "PUT", f"/entries/{olives['id']}", token=walt.access_token,
        json={"title": "Edited", "expected_updated_at": opened}, expected=(403,),
    )

    updated = api_client.update_journal(olive.access_token, journal["id"], {"co_editing": True})
    assert updated["co_editing"] is True
    edited = api_client.request(
        "PUT", f"/entries/{olives['id']}", token=walt.access_token,
        json={"title": "Edited by Walt", "expected_updated_at": opened}, expected=(200,),
    ).json()
    assert edited["last_edited_by"]["id"] == walt.user_id
    assert edited["author"]["id"] == olive.user_id

    # Olive saves from a stale copy: 409 names who changed it
    conflict = api_client.request(
        "PUT", f"/entries/{olives['id']}", token=olive.access_token,
        json={"title": "Olive again", "expected_updated_at": opened}, expected=(409,),
    ).json()
    assert isinstance(conflict["detail"], str)
    assert conflict["last_edited_by"]["id"] == walt.user_id
    # The editor saves through the moment route, which answers the same way
    conflict = api_client.request(
        "PUT", f"/moments/{olives['moment_id']}", token=olive.access_token,
        json={"entry_update": {"title": "Olive again", "expected_updated_at": opened}},
        expected=(409,),
    ).json()
    assert isinstance(conflict["detail"], str)
    assert conflict["last_edited_by"]["id"] == walt.user_id

    # Only title and text are co-editable
    refused = api_client.request(
        "PUT", f"/entries/{olives['id']}", token=walt.access_token,
        json={"is_draft": True, "expected_updated_at": edited["updated_at"]}, expected=(422,),
    ).json()
    assert refused["detail"]["code"] == "field_not_editable"

    api_client.remove_member(olive.access_token, journal["id"], walt.user_id, expected=(204,))
    assert journal["id"] not in _journal_ids(api_client, walt)
    api_client.request("GET", f"/entries/{walts['id']}", token=walt.access_token, expected=(404,))
    # Walt's entry stays in the journal
    api_client.get_entry(olive.access_token, walts["id"])


def test_member_sees_the_owners_photos_through_signed_urls(api_client, people):
    olive, vera = people(2)
    journal = _journal(api_client, olive)
    entry = _entry(api_client, olive, journal["id"], "Picnic")
    media = upload_sample_media(api_client, olive.access_token, entry["moment_id"])
    _share(api_client, olive, journal["id"], vera, "viewer")

    # get_media fetches the signed URL without X-Journiv-Features, like an <img>
    assert api_client.get_media(vera.access_token, media["id"]).status_code == 200
    stranger = make_api_user(api_client)
    api_client.request("GET", f"/media/{media['id']}/sign", token=stranger.access_token, expected=(404,))


def test_viewer_reads_but_cannot_write(api_client, people):
    olive, vera = people(2)
    journal = _journal(api_client, olive)
    _entry(api_client, olive, journal["id"], "Read me")
    _share(api_client, olive, journal["id"], vera, "viewer")

    moment = api_client.create_moment(vera.access_token, logged_date=date.today().isoformat())
    api_client.request(
        "POST", "/entries/", token=vera.access_token,
        json={"journal_id": journal["id"], "moment_id": moment["id"], "title": "No"},
        expected=(403,),
    )
    api_client.invite(vera.access_token, journal["id"], olive.user_id, expected=(403,))
    titles = [
        e["title"]
        for e in api_client.request(
            "GET", f"/entries/journal/{journal['id']}", token=vera.access_token, expected=(200,)
        ).json()
    ]
    assert titles == ["Read me"]


def test_decline_cancel_and_reinvite(api_client, people):
    olive, walt, sam = people(3)
    journal = _journal(api_client, olive)

    api_client.invite(olive.access_token, journal["id"], walt.user_id, expected=(201,))
    api_client.invite(olive.access_token, journal["id"], walt.user_id, expected=(409,))
    invitation = api_client.list_invitations(walt.access_token, expected=(200,)).json()[0]
    assert invitation["kind"] == "member" and invitation["owner"]["id"] == olive.user_id
    api_client.answer_invitation(walt.access_token, invitation["membership_id"], "decline", expected=(204,))
    api_client.answer_invitation(walt.access_token, invitation["membership_id"], "accept", expected=(410,))
    assert api_client.list_invitations(walt.access_token, expected=(200,)).json() == []

    api_client.invite(olive.access_token, journal["id"], sam.user_id, expected=(201,))
    members = api_client.list_members(olive.access_token, journal["id"], expected=(200,)).json()
    assert [(m["role"], m["status"]) for m in members] == [("owner", "active"), ("writer", "invited")]
    api_client.remove_member(olive.access_token, journal["id"], sam.user_id, expected=(204,))
    assert api_client.list_invitations(sam.access_token, expected=(200,)).json() == []

    # Invited again after declining: a new invitation
    api_client.invite(olive.access_token, journal["id"], walt.user_id, "viewer", expected=(201,))


def test_invite_errors(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    for user_id, role, status, code in (
        (olive.user_id, "writer", 400, "cannot_invite_self"),
        (walt.user_id, "co_owner", 403, "plus_required"),
    ):
        body = api_client.invite(olive.access_token, journal["id"], user_id, role, expected=(status,)).json()
        assert body["detail"]["code"] == code
    api_client.search_users(olive.access_token, "a", expected=(422,))


def test_leave_and_role_change(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    _share(api_client, olive, journal["id"], walt)

    changed = api_client.change_role(olive.access_token, journal["id"], walt.user_id, "viewer", expected=(200,))
    assert changed.json()["role"] == "viewer"
    assert api_client.get_journal(walt.access_token, journal["id"])["access_role"] == "viewer"

    body = api_client.leave_journal(olive.access_token, journal["id"], expected=(400,)).json()
    assert body["detail"]["code"] == "owner_cannot_leave"
    api_client.leave_journal(walt.access_token, journal["id"], expected=(204,))
    assert journal["id"] not in _journal_ids(api_client, walt)


def test_include_in_timeline(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    entry = _entry(api_client, olive, journal["id"], "On the timeline")
    _share(api_client, olive, journal["id"], walt)

    def timeline_ids():
        return {m["id"] for m in api_client.list_moments(walt.access_token)}

    assert entry["moment_id"] in timeline_ids()
    api_client.set_include_in_timeline(walt.access_token, journal["id"], False, expected=(204,))
    assert entry["moment_id"] not in timeline_ids()
    assert api_client.get_journal(walt.access_token, journal["id"])["include_in_timeline"] is False


def test_stop_sharing(api_client, people):
    olive, walt, vera, ivan = people(4)
    journal = _journal(api_client, olive)
    _share(api_client, olive, journal["id"], walt)
    _share(api_client, olive, journal["id"], vera, "viewer")
    api_client.invite(olive.access_token, journal["id"], ivan.user_id, expected=(201,))
    walts = _entry(api_client, walt, journal["id"], "Stays with Olive")

    api_client.unshare(walt.access_token, journal["id"], expected=(403,))
    after = api_client.unshare(olive.access_token, journal["id"], expected=(200,)).json()
    assert (after["is_shared"], after["member_count"]) == (False, 0)
    for user in (walt, vera):
        assert journal["id"] not in _journal_ids(api_client, user)
    assert api_client.list_invitations(ivan.access_token, expected=(200,)).json() == []
    api_client.get_entry(olive.access_token, walts["id"])


def test_transfer_accept_decline_cancel(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    _share(api_client, olive, journal["id"], walt)

    proposed = api_client.propose_transfer(olive.access_token, journal["id"], walt.user_id, expected=(200,)).json()
    assert proposed["pending_transfer"]["to_user"]["id"] == walt.user_id
    api_client.cancel_transfer(olive.access_token, journal["id"], expected=(200,))
    assert api_client.list_invitations(walt.access_token, expected=(200,)).json() == []

    api_client.propose_transfer(olive.access_token, journal["id"], walt.user_id, expected=(200,))
    api_client.answer_transfer(walt.access_token, journal["id"], "decline", expected=(200,))
    api_client.answer_transfer(walt.access_token, journal["id"], "accept", expected=(404,))

    api_client.propose_transfer(olive.access_token, journal["id"], walt.user_id, expected=(200,))
    offers = api_client.list_invitations(walt.access_token, expected=(200,)).json()
    assert [o["kind"] for o in offers] == ["ownership"]
    accepted = api_client.answer_transfer(walt.access_token, journal["id"], "accept", expected=(200,)).json()
    assert accepted["access_role"] == "owner"
    # The old owner stays as a co-owner, acting as a writer without Plus
    old = api_client.get_journal(olive.access_token, journal["id"])
    assert old["access_role"] == "co_owner"
    assert old["permissions"]["can_invite"] is False
    assert old["permissions"]["can_create_entry"] is True
    api_client.delete_journal(walt.access_token, journal["id"])


def test_only_managers_change_a_shared_journals_entry_template(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    _share(api_client, olive, journal["id"], walt)
    api_client.update_journal(olive.access_token, journal["id"], {"entry_template": "Mood:"})

    # Members start their entries from it too
    assert api_client.get_journal(walt.access_token, journal["id"])["entry_template"] == "Mood:"
    # Null removes a template, so it needs the same right as setting one
    for value in ("Mine now", "", None):
        api_client.request(
            "PUT", f"/journals/{journal['id']}", token=walt.access_token,
            json={"entry_template": value}, expected=(403,),
        )
    assert api_client.get_journal(olive.access_token, journal["id"])["entry_template"] == "Mood:"


def test_clients_without_sharing_see_only_their_own_journals(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    own = _journal(api_client, walt, "Walt's")
    _share(api_client, olive, journal["id"], walt)

    assert _journal_ids(api_client, walt) == {journal["id"], own["id"]}
    assert _journal_ids(api_client, walt, features=None) == {own["id"]}
    api_client.request("GET", f"/journals/{journal['id']}", token=walt.access_token, features=None, expected=(404,))


def test_deleting_an_account_that_owns_a_shared_journal_asks_first(api_client, people):
    olive, walt = people(2)
    journal = _journal(api_client, olive)
    _share(api_client, olive, journal["id"], walt)
    _entry(api_client, walt, journal["id"], "Walt's")

    impact = api_client.request("GET", "/users/me/deletion-impact", token=olive.access_token, expected=(200,)).json()
    assert impact["owned_shared_journals"][0]["other_members_entry_count"] == 1
    refused = api_client.request("DELETE", "/users/me", token=olive.access_token, expected=(409,)).json()
    assert refused["detail"]["code"] == "owns_shared_journals"
    api_client.request(
        "DELETE", "/users/me", token=olive.access_token,
        params={"confirm_shared_journals": "true"}, expected=(200,),
    )
    assert journal["id"] not in _journal_ids(api_client, walt)
