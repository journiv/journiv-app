"""Membership changes racing each other (sharing plan §5.7.9, §5.12).

Every change locks the journal row first, so on SQLite and PostgreSQL alike
racing requests end in a consistent state and never in a 500.
"""
from concurrent.futures import ThreadPoolExecutor

import pytest

from tests.lib import ApiUser, JournivApiClient, make_api_user


def _journal(api: JournivApiClient, owner: ApiUser) -> str:
    return api.create_journal(owner.access_token, title="Race", color="#3B82F6", description="", icon="📝")["id"]


def _race(*calls):
    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        futures = [pool.submit(call) for call in calls]
        return [future.result() for future in futures]


def _client() -> JournivApiClient:
    # One client per thread: httpx clients aren't shared across threads here
    return JournivApiClient()


def _current_members(api: JournivApiClient, owner: ApiUser, journal_id: str) -> list[tuple[str, str]]:
    members = api.list_members(owner.access_token, journal_id, expected=(200,)).json()
    return [(m["user_id"], m["status"]) for m in members if m["role"] != "owner"]


def test_the_same_invitation_sent_at_once_is_created_once(api_client):
    olive, walt = make_api_user(api_client), make_api_user(api_client)
    journal_id = _journal(api_client, olive)
    codes = _race(
        *[lambda: _client().invite(olive.access_token, journal_id, walt.user_id).status_code for _ in range(6)]
    )
    assert sorted(codes) == [201] + [409] * 5
    assert _current_members(api_client, olive, journal_id) == [(walt.user_id, "invited")]


@pytest.mark.parametrize("attempt", range(3))
def test_accept_racing_with_cancel(api_client, attempt):
    olive, walt = make_api_user(api_client), make_api_user(api_client)
    journal_id = _journal(api_client, olive)
    api_client.invite(olive.access_token, journal_id, walt.user_id, expected=(201,))
    membership_id = api_client.list_invitations(walt.access_token, expected=(200,)).json()[0]["membership_id"]

    accept, cancel = _race(
        lambda: _client().answer_invitation(walt.access_token, membership_id, "accept").status_code,
        lambda: _client().remove_member(olive.access_token, journal_id, walt.user_id).status_code,
    )
    assert cancel == 204
    # Accepted first and then removed, or cancelled first and the accept is too late
    assert accept in (200, 410)
    assert _current_members(api_client, olive, journal_id) == []
    api_client.request("GET", f"/journals/{journal_id}", token=walt.access_token, expected=(404,))


@pytest.mark.parametrize("attempt", range(3))
def test_leave_racing_with_remove(api_client, attempt):
    olive, walt = make_api_user(api_client), make_api_user(api_client)
    journal_id = _journal(api_client, olive)
    api_client.invite(olive.access_token, journal_id, walt.user_id, expected=(201,))
    membership_id = api_client.list_invitations(walt.access_token, expected=(200,)).json()[0]["membership_id"]
    api_client.answer_invitation(walt.access_token, membership_id, "accept", expected=(200,))

    leave, remove = _race(
        lambda: _client().leave_journal(walt.access_token, journal_id).status_code,
        lambda: _client().remove_member(olive.access_token, journal_id, walt.user_id).status_code,
    )
    assert sorted([leave, remove]) == [204, 404]
    assert _current_members(api_client, olive, journal_id) == []


@pytest.mark.parametrize("other", ["leave", "remove"])
def test_transfer_accept_racing_with_leave_and_remove(api_client, other):
    olive, walt = make_api_user(api_client), make_api_user(api_client)
    journal_id = _journal(api_client, olive)
    api_client.invite(olive.access_token, journal_id, walt.user_id, expected=(201,))
    membership_id = api_client.list_invitations(walt.access_token, expected=(200,)).json()[0]["membership_id"]
    api_client.answer_invitation(walt.access_token, membership_id, "accept", expected=(200,))
    api_client.propose_transfer(olive.access_token, journal_id, walt.user_id, expected=(200,))

    if other == "leave":
        competing = lambda: _client().leave_journal(walt.access_token, journal_id).status_code  # noqa: E731
    else:
        competing = lambda: _client().remove_member(olive.access_token, journal_id, walt.user_id).status_code  # noqa: E731
    accept, competed = _race(
        lambda: _client().answer_transfer(walt.access_token, journal_id, "accept").status_code,
        competing,
    )
    assert 500 not in (accept, competed)

    olives = api_client.request("GET", f"/journals/{journal_id}", token=olive.access_token)
    walts = api_client.request("GET", f"/journals/{journal_id}", token=walt.access_token)
    roles = {
        "olive": olives.json()["access_role"] if olives.status_code == 200 else None,
        "walt": walts.json()["access_role"] if walts.status_code == 200 else None,
    }
    # Exactly one owner, whatever won
    assert list(roles.values()).count("owner") == 1, (other, accept, competed, roles)
    if accept == 200:
        assert roles == {"walt": "owner", "olive": "co_owner"}
    else:
        assert roles["olive"] == "owner" and roles["walt"] is None


@pytest.mark.parametrize("answer", ["accept", "decline"])
@pytest.mark.parametrize("attempt", range(3))
def test_answering_racing_with_deleting_the_journal(api_client, answer, attempt):
    olive, walt = make_api_user(api_client), make_api_user(api_client)
    journal_id = _journal(api_client, olive)
    api_client.invite(olive.access_token, journal_id, walt.user_id, expected=(201,))
    membership_id = api_client.list_invitations(walt.access_token, expected=(200,)).json()[0]["membership_id"]

    answered, deleted = _race(
        lambda: _client().answer_invitation(walt.access_token, membership_id, answer).status_code,
        lambda: _client().request("DELETE", f"/journals/{journal_id}", token=olive.access_token).status_code,
    )
    assert deleted in (200, 204)
    # 410: they joined, and the journal was gone before the answer was built
    assert answered in ((200, 404, 410) if answer == "accept" else (204, 404))
    assert api_client.list_invitations(walt.access_token, expected=(200,)).json() == []
