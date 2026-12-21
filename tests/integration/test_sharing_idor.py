"""Other people's IDs get 404 (sharing plan §5.12).

Olive owns a shared journal with Walt in it. Sam is a stranger, Ivan is
invited but hasn't accepted, and Lena was a member and left. None of them
may reach Olive's journal, entries, moments, media, invitations or export
jobs by ID, and lists and counts don't leak them.
"""
from datetime import date

import pytest

from tests.integration.helpers import upload_sample_media, wait_for_export_completion
from tests.lib import JournivApiClient, make_api_user


@pytest.fixture
def scene(api_client: JournivApiClient):
    olive, walt, sam, ivan, lena = (make_api_user(api_client) for _ in range(5))
    journal = api_client.create_journal(
        olive.access_token, title="Private family", color="#3B82F6", description="", icon="📝"
    )
    entry = api_client.create_entry_with_moment(
        olive.access_token, journal_id=journal["id"], title="Secret",
        content="Only members see this", logged_date=date.today().isoformat(),
    )
    draft_moment = api_client.create_moment(olive.access_token, logged_date=date.today().isoformat())
    draft = api_client.request(
        "POST", "/entries/draft", token=olive.access_token,
        json={"journal_id": journal["id"], "moment_id": draft_moment["id"], "title": "Unfinished"},
        expected=(200, 201),
    ).json()
    media = upload_sample_media(api_client, olive.access_token, entry["moment_id"])
    quick_log = api_client.create_moment(olive.access_token, logged_date=date.today().isoformat(), note="mine only")

    def join(user, accept=True):
        api_client.invite(olive.access_token, journal["id"], user.user_id, expected=(201,))
        if accept:
            invitation = api_client.list_invitations(user.access_token, expected=(200,)).json()[0]
            api_client.answer_invitation(user.access_token, invitation["membership_id"], "accept", expected=(200,))

    join(walt)
    join(ivan, accept=False)
    join(lena)
    api_client.leave_journal(lena.access_token, journal["id"], expected=(204,))

    job = api_client.request_export(olive.access_token, export_type="journal", journal_ids=[journal["id"]])
    wait_for_export_completion(api_client, olive.access_token, job["id"])
    invitation_id = api_client.list_invitations(ivan.access_token, expected=(200,)).json()[0]["membership_id"]
    return {
        "api": api_client, "olive": olive, "walt": walt, "outsiders": (sam, ivan, lena),
        "journal": journal["id"], "entry": entry["id"], "draft": draft["id"],
        "moment": entry["moment_id"], "draft_moment": draft_moment["id"], "media": media["id"],
        "quick_log": quick_log["id"], "job": job["id"], "invitation": invitation_id,
    }


def _routes(s):
    j, e, m, md, job = s["journal"], s["entry"], s["moment"], s["media"], s["job"]
    return [
        ("GET", f"/journals/{j}", None),
        ("PUT", f"/journals/{j}", {"title": "x"}),
        ("DELETE", f"/journals/{j}", None),
        ("POST", f"/journals/{j}/favorite", None),
        ("GET", f"/journals/{j}/members", None),
        ("POST", f"/journals/{j}/members", {"user_id": s["walt"].user_id, "role": "writer"}),
        ("DELETE", f"/journals/{j}/members/{s['walt'].user_id}", None),
        ("POST", f"/journals/{j}/unshare", None),
        ("POST", f"/journals/{j}/transfer", {"user_id": s["walt"].user_id}),
        ("GET", f"/entries/journal/{j}", None),
        ("GET", f"/entries/{e}", None),
        ("PUT", f"/entries/{e}", {"title": "x"}),
        ("DELETE", f"/entries/{e}", None),
        ("GET", f"/moments/{m}", None),
        ("PUT", f"/moments/{m}", {"note": "x"}),
        ("DELETE", f"/moments/{m}", None),
        ("GET", f"/moments/{m}/media", None),
        ("GET", f"/media/{md}/info", None),
        ("GET", f"/media/{md}/sign", None),
        ("DELETE", f"/media/{md}", None),
        ("GET", f"/export/{job}", None),
        ("GET", f"/export/{job}/download", None),
        ("POST", f"/invitations/{s['invitation']}/decline", None),
    ]


def test_outsiders_get_not_found_everywhere(scene):
    api = scene["api"]
    for user in scene["outsiders"]:
        for method, path, body in _routes(scene):
            if path.startswith("/invitations") and user is scene["outsiders"][1]:
                continue  # Ivan's own invitation
            response = api.request(method, path, token=user.access_token, json=body)
            assert response.status_code == 404, f"{method} {path} as outsider: {response.status_code}"


def test_members_cant_reach_drafts_or_quick_logs(scene):
    api, walt = scene["api"], scene["walt"]
    for method, path in (
        ("GET", f"/entries/{scene['draft']}"),
        ("GET", f"/moments/{scene['draft_moment']}"),
        ("GET", f"/moments/{scene['quick_log']}"),
        ("PUT", f"/moments/{scene['quick_log']}"),
        ("POST", f"/invitations/{scene['invitation']}/accept"),
        ("GET", f"/export/{scene['job']}"),
    ):
        response = api.request(method, path, token=walt.access_token, json={"note": "x"} if method == "PUT" else None)
        assert response.status_code == 404, f"{method} {path}: {response.status_code}"
    # A member reads but can't change the owner's moment or media
    api.request("PUT", f"/moments/{scene['moment']}", token=walt.access_token, json={"note": "x"}, expected=(404,))
    api.request("DELETE", f"/media/{scene['media']}", token=walt.access_token, expected=(403,))


def test_signed_urls_are_bound_to_their_signer(scene):
    api, olive, sam = scene["api"], scene["olive"], scene["outsiders"][0]
    signed = api.request("GET", f"/media/{scene['media']}/sign", token=olive.access_token, expected=(200,)).json()
    url = signed["signed_url"]
    forged = url.replace(f"uid={olive.user_id}", f"uid={sam.user_id}")
    assert forged != url
    assert api.request("GET", forged, absolute=True).status_code == 403


def test_lists_and_counts_dont_leak(scene):
    api = scene["api"]
    for user in scene["outsiders"]:
        journals = api.request("GET", "/journals/", token=user.access_token, expected=(200,)).json()
        assert scene["journal"] not in {j["id"] for j in journals}
        page = api.request("GET", "/moments", token=user.access_token, expected=(200,)).json()
        ids = {m["id"] for m in page["items"]}
        assert not ids & {scene["moment"], scene["draft_moment"], scene["quick_log"]}
        entries = api.request("GET", "/entries/", token=user.access_token, expected=(200,)).json()
        assert scene["entry"] not in {e["id"] for e in entries}
    walt_page = api.request("GET", "/moments", token=scene["walt"].access_token, expected=(200,)).json()
    walt_ids = {m["id"] for m in walt_page["items"]}
    assert scene["moment"] in walt_ids
    assert not walt_ids & {scene["draft_moment"], scene["quick_log"]}
    assert walt_page.get("total", len(walt_page["items"])) == len(walt_ids)
