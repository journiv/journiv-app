#!/usr/bin/env python3
"""
Seed a Journiv development instance with realistic journal content.

This exists so that every feature can be tried against content that looks like
a real journal rather than lorem ipsum. It is idempotent: run it as often as
you like, and a second run adds nothing.

    JOURNIV_SEED_PASSWORD='choose-a-local-password' \
      uv run python scripts/seed_dev_data.py --api-url http://127.0.0.1:8000/api/v1

What it adds, all through the API:

- Journals (one archived, one favourite), people in groups, tags, moods,
  activities in groups, and goals with six weeks of logs.
- Written Moments with formatting, photos, video and inline media, plus
  note-only, media-only, draft and prompt Moments, and an audio clip.
- About 14 months of short daily Moments with moods and activities, with gaps,
  for the calendar, streaks, insights and On this day.
- Places for the Map and Places views (Journiv Plus): a place visited many
  times, nearby coordinates that are one place, trips in other time zones,
  Moments at 1 am local time, full addresses as names, coordinates with no
  name, a place with no coordinates, and spots on both sides of the date line.
- A second account, casey@example.com, with a private Moment that the first
  account must never see. Skip it with --no-second-user.
- With --bulk N, N long Moments spread over ten years and the world, for
  load testing.

Run it with `uv run`, so Pillow is available for the photos.

Credentials are never hard-coded here. Supply the password through
JOURNIV_SEED_PASSWORD or --password; the account is created on first run.

Media is generated locally: photographs with Pillow, and a short video and
audio clip with ffmpeg. Both are optional — the script degrades with a warning
if either tool is unavailable, and everything else still seeds.

DO NOT run this against a database holding real journal entries.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

DEFAULT_API_URL = "http://127.0.0.1:8000/api/v1"
DEFAULT_EMAIL = "dev@example.com"
SECOND_EMAIL = "casey@example.com"

# Every request that changes data, so a run that should add nothing can prove it.
WRITES: list[str] = []
TIMEZONE = "America/Los_Angeles"


# --------------------------------------------------------------------------
# transport
# --------------------------------------------------------------------------


class Api:
    def __init__(self, base_url: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.token: str | None = None

    def request(self, method: str, path: str, payload: Any = None, _retried: bool = False) -> Any:
        if method != "GET" and not path.startswith("/auth/") and not _retried:
            WRITES.append(f"{method} {path.split('?')[0]}")
        body = None if payload is None else json.dumps(payload).encode()
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(
            f"{self.base_url}{path}", body, headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                if response.status == 204:
                    return None
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 429 and not _retried:
                # Sign-in is limited to a few attempts a minute; wait it out once.
                wait = int(error.headers.get("Retry-After") or 60)
                print(f"  … rate limited, waiting {wait}s", file=sys.stderr)
                time.sleep(wait)
                return self.request(method, path, payload, _retried=True)
            # Surface the API's own message; a bare "HTTP 400" is useless when
            # this script is used to debug a contract change.
            detail = error.read().decode(errors="replace")[:600]
            error.seed_detail = detail  # type: ignore[attr-defined]
            print(f"  ! {method} {path} -> {error.code}: {detail}", file=sys.stderr)
            raise

    def upload(self, path: str, file_path: Path, fields: dict[str, str]) -> Any:
        """Minimal multipart/form-data upload, so there is no requests dependency."""
        WRITES.append(f"POST {path}")
        boundary = f"----journiv{uuid.uuid4().hex}"
        parts: list[bytes] = []
        for name, value in fields.items():
            parts.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
            )
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; "
            f"filename=\"{file_path.name}\"\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n".encode()
        )
        parts.append(file_path.read_bytes())
        parts.append(f"\r\n--{boundary}--\r\n".encode())

        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(
            f"{self.base_url}{path}", b"".join(parts), headers, method="POST"
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.load(response)

    def sign_in(self, email: str, password: str, name: str = "Journiv Dev") -> bool:
        """Returns True when a new account was created."""
        created = False
        try:
            tokens = self.request("POST", "/auth/login", {"email": email, "password": password})
        except urllib.error.HTTPError as error:
            if error.code != 401:
                raise
            self.request(
                "POST",
                "/auth/register",
                {"email": email, "password": password, "name": name},
            )
            created = True
            tokens = self.request(
                "POST", "/auth/login", {"email": email, "password": password}
            )
        self.token = tokens["access_token"]
        return created


# --------------------------------------------------------------------------
# generated media
# --------------------------------------------------------------------------

PALETTES = {
    "lake": [(58, 78, 96), (128, 156, 168), (214, 196, 158), (36, 48, 62)],
    "kyoto": [(196, 72, 54), (228, 112, 76), (120, 64, 58), (238, 196, 150)],
    "beach": [(226, 214, 190), (146, 180, 190), (96, 132, 150), (240, 236, 224)],
    "trail": [(84, 104, 66), (140, 158, 104), (58, 72, 50), (198, 204, 170)],
    "city": [(58, 68, 88), (120, 138, 150), (210, 180, 150), (36, 42, 56)],
    "tiles": [(70, 120, 150), (230, 232, 228), (180, 200, 214), (120, 160, 180)],
}


def make_photos(out_dir: Path) -> dict[str, Path]:
    try:
        from PIL import Image, ImageDraw, ImageFilter
    except ImportError:
        print("  ! Pillow not available — skipping photo generation", file=sys.stderr)
        return {}

    import random

    photos: dict[str, Path] = {}
    for name, colours in PALETTES.items():
        target = out_dir / f"{name}.jpg"
        width, height = 1600, 1067
        # Portrait for one of them, so layout work sees a tall photograph.
        if name == "tiles":
            width, height = 1067, 1600
        image = Image.new("RGB", (width, height), colours[0])
        draw = ImageDraw.Draw(image)
        random.seed(name)
        for _ in range(90):
            colour = random.choice(colours)
            x, y = random.randint(-200, width), random.randint(-200, height)
            draw.ellipse(
                [x, y, x + random.randint(120, 900), y + random.randint(90, 700)],
                fill=tuple(
                    min(255, max(0, value + random.randint(-28, 28))) for value in colour
                ),
            )
        image = image.filter(ImageFilter.GaussianBlur(38))
        image.save(target, quality=88)
        photos[name] = target
    return photos


def make_video(out_dir: Path) -> Path | None:
    if not shutil.which("ffmpeg"):
        print("  ! ffmpeg not available — skipping video", file=sys.stderr)
        return None
    target = out_dir / "sunset.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "lavfi", "-i", "gradients=size=960x540:duration=4:speed=0.06",
            "-t", "4", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(target),
        ],
        check=True,
    )
    return target


def make_audio(out_dir: Path) -> Path | None:
    if not shutil.which("ffmpeg"):
        return None
    target = out_dir / "water.m4a"
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "lavfi", "-i", "anoisesrc=d=6:c=pink:a=0.06",
            "-c:a", "aac", "-b:a", "96k",
            str(target),
        ],
        check=True,
    )
    return target


# --------------------------------------------------------------------------
# content
# --------------------------------------------------------------------------


def paragraph(text: str) -> list[dict]:
    return [{"insert": text}, {"insert": "\n"}]


def line(text: str, **attributes: Any) -> list[dict]:
    return [{"insert": text}, {"insert": "\n", "attributes": attributes}]


def runs(*pieces: tuple[str, dict | None]) -> list[dict]:
    ops: list[dict] = []
    for text, attributes in pieces:
        ops.append({"insert": text, **({"attributes": attributes} if attributes else {})})
    ops.append({"insert": "\n"})
    return ops


def document(*groups: list[dict]) -> dict:
    ops: list[dict] = []
    for group in groups:
        ops.extend(group)
    return {"ops": ops}


NOTE_ONLY_TEXT = (
    "Saw a heron on the way to the store. Want to write about this properly later."
)


def _first_text(delta: dict) -> str:
    for op in delta.get("ops", []):
        insert = op.get("insert")
        if isinstance(insert, str) and insert.strip():
            return insert.strip()[:60]
    return ""


def _spec_signature(spec: dict) -> str:
    return spec["title"] or _first_text(spec["content"])


def _signatures(moments: list[dict]) -> set[str]:
    """Titles plus first-paragraph prefixes, so untitled Moments dedupe too."""
    found: set[str] = set()
    for moment in moments:
        entry = moment.get("entry") or {}
        if entry.get("title"):
            found.add(entry["title"])
        text = (entry.get("content_plain_text") or "").strip()
        if text:
            found.add(text[:60])
    return found


def when(days_ago: int, hour: int, minute: int) -> str:
    moment = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days_ago)
    return moment.replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat()


JOURNALS = [
    ("Personal", "#6366F1", "Everyday life, thinking out loud."),
    ("Travel", "#14B8A6", "Trips, trains and long walks."),
    ("Family", "#F43F5E", "The people who make the noise."),
    ("Running", "#84CC16", "Training log and race notes."),
    ("Work notes", "#64748B", "Standups, decisions, retros."),
]

PEOPLE = [("Maya", None), ("Charles", "Dad"), ("Sarah Chen", None), ("Tom Whitfield", None)]


def moment_specs() -> list[dict]:
    return [
        dict(
            days=1, hour=21, minute=40, journal="Personal", title="The long way home",
            tags=["evening", "walking"], people=[], mood="Meh", photo="city",
            weather="Clear 14°C", location="Bernal Heights, San Francisco",
            lat=37.7396, lon=-122.4156, pinned=True,
            content=document(
                paragraph("I took the long way home tonight, up and over the hill instead of straight down Mission. There was no reason for it. The bus was right there. I just wanted the extra twenty minutes."),
                paragraph("From the top you can see the whole grid lit up, and the fog coming in over Twin Peaks like something being poured. I sat on the bench near the radio tower until my hands got cold."),
                line("What I keep coming back to", header=2),
                paragraph("There is a version of this year where I did everything right and still felt like this. I am trying to make peace with that being possible."),
                line("The city looked completely indifferent to me, and somehow that was the comforting part.", blockquote=True),
                line("Three things I noticed", header=3),
                line("The eucalyptus smell after rain", list="bullet"),
                line("Someone practicing trumpet, badly, with total commitment", list="bullet"),
                line("A dog wearing a raincoat, deeply unimpressed", list="bullet"),
                paragraph("I got home at nine, ate cereal standing up, and felt fine. Not good exactly. Fine. I will take fine."),
            ),
        ),
        dict(
            days=2, hour=7, minute=15, journal="Running", title="Six miles, easy",
            tags=["training", "morning"], people=[], mood=None, photo="trail",
            weather="Fog 11°C", location="Golden Gate Park",
            content=document(
                paragraph("Six easy miles around the park loop. Legs felt heavy for the first two and then remembered what they were for."),
                line("Splits", header=3),
                *[line(f"Mile {index} — {pace}", list="ordered") for index, pace in
                  enumerate(["9:12", "8:58", "8:41", "8:39", "8:34", "8:20"], start=1)],
                runs(("Negative split without trying. ", None), ("That has not happened since March.", {"bold": True})),
            ),
        ),
        dict(
            days=4, hour=19, minute=5, journal="Family",
            title="Dad on the phone for fifty minutes",
            tags=["family", "phone"], people=["Charles"], mood="Good",
            content=document(
                paragraph("Dad called and talked for fifty minutes about a fence. Not his fence. The neighbour's fence. The neighbour is apparently building it four inches onto the property line and Dad has measured it twice."),
                paragraph("Halfway through I realised I was not really listening to the fence. I was listening to him being completely absorbed in something, which he has not been in a while."),
                runs(("He said, ", None), ("\"I am not going to say anything, I just want it on the record.\"", {"italic": True}), (" On the record with whom, Dad? Me. I am the record.", None)),
            ),
        ),
        dict(
            days=6, hour=14, minute=30, journal="Work notes", title=None,
            tags=["retro"], people=["Sarah Chen", "Tom Whitfield"], mood=None,
            content=document(
                paragraph("Retro ran long again. The migration is the elephant nobody wants to name, so we spent thirty minutes on ticket hygiene instead."),
                line("Sarah made the actual point: we are optimising the process around a decision we have not made.", blockquote=True),
                paragraph("Writing it here so I remember to say it out loud on Thursday."),
            ),
        ),
        dict(
            days=9, hour=11, minute=0, journal="Travel", title="Kyoto, day three",
            tags=["kyoto", "japan", "trains"], people=["Maya"], mood="Awesome",
            photo="kyoto", weather="Rain 18°C", location="Fushimi Inari, Kyoto",
            lat=34.9671, lon=135.7727, pinned=True,
            content=document(
                paragraph("Rain the whole day, which turned out to be the best thing that could have happened. We went up Fushimi Inari at seven in the morning and for the first forty minutes we had the gates almost entirely to ourselves."),
                paragraph("Maya counted torii out loud until she lost track somewhere past two hundred, and then we just walked. The rain on the vermilion made the whole tunnel feel like it was breathing."),
                line("Notes for next time", header=2),
                line("Go early. Seven is not early enough. Six is early enough.", list="bullet"),
                line("The upper shrine is worth the climb; most people turn back at the halfway viewpoint.", list="bullet"),
                line("There is a tiny place near the base that does grilled sparrow. Maya was horrified. I was curious. We got udon.", list="bullet"),
                paragraph("We came down at eleven soaked through and sat in a coffee place for two hours drying out, watching the tour groups arrive in waves."),
                runs(("Best day of the trip so far and it was the one we did not plan.", {"bold": True})),
            ),
        ),
        dict(
            days=15, hour=22, minute=10, journal="Personal", title="Insomnia, again",
            tags=["sleep"], people=[], mood="Bad",
            content=document(
                paragraph("Third night this week. I know the drill by now: do not look at the clock, do not do the maths on how many hours are left, do not start planning tomorrow."),
                paragraph("I did all three."),
            ),
        ),
        dict(
            days=23, hour=9, minute=30, journal="Running",
            title="Half marathon — 1:52:11", tags=["race", "training"],
            people=["Sarah Chen"], mood="Awesome", photo="lake",
            weather="Cool 9°C", location="Lake Merced", lat=37.7180, lon=-122.4939,
            pinned=True,
            content=document(
                paragraph("Went out too fast, obviously. Everyone does. The first three miles felt free and the last three felt like a negotiation with someone who does not like me."),
                line("1:52:11.", header=1),
                paragraph("Four minutes off the target and I do not care even slightly. Two years ago I could not run the length of the block without stopping to pretend I was checking my phone."),
                line("Sarah waited at the finish with a coffee and did not say anything about the time, which was the correct call.", blockquote=True),
                line("What worked", header=3),
                line("The long slow runs. Boring, unglamorous, entirely the reason.", list="bullet"),
                line("New shoes, broken in properly instead of the week before.", list="bullet"),
            ),
        ),
        dict(
            days=38, hour=20, minute=0, journal="Personal", title="Nothing much",
            tags=[], people=[], mood=None, weather="Clear 17°C",
            content=document(paragraph("Quiet day. Made soup. Read forty pages. That is the whole entry and it is allowed to be.")),
        ),
        dict(
            days=74, hour=18, minute=20, journal="Family",
            title="Sunday, the whole day", tags=["family", "sunday"],
            people=["Maya", "Charles", "Sarah Chen"], mood="Good", photo="beach",
            weather="Warm 22°C", location="Ocean Beach", lat=37.7594, lon=-122.5107,
            content=document(
                paragraph("Everyone at the beach. Dad wore actual shoes onto sand and refused to acknowledge this was a mistake at any point during the four hours."),
                paragraph("Maya spent ninety minutes building something she described as 'a house for a crab, but the crab is optional'. No crab was ever located."),
                line("Dad, watching her rebuild the same wall for the fourth time: \"She gets that from you.\"", blockquote=True),
            ),
        ),
    ]


# --------------------------------------------------------------------------
# seeding
# --------------------------------------------------------------------------


def wait_for_processing(api: Api, moment_id: str, expected: int, timeout: float = 45.0) -> None:
    """Media processing is asynchronous; give the worker a chance to finish."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        items = api.request("GET", f"/moments/{moment_id}/media")
        statuses = [item.get("upload_status") for item in items]
        if len(items) >= expected and all(s in ("completed", "failed") for s in statuses):
            return
        time.sleep(1.0)
    print(f"  ! media for {moment_id[:8]} still processing after {timeout:.0f}s", file=sys.stderr)


def seed(api: Api, media_dir: Path, bulk: int = 0) -> None:
    print("Generating media…")
    photos = make_photos(media_dir)
    video = make_video(media_dir)
    audio = make_audio(media_dir)

    print("Journals…")
    journals = {j["title"]: j for j in api.request("GET", "/journals/?include_archived=true")}
    for title, colour, description in JOURNALS:
        if title not in journals:
            journals[title] = api.request(
                "POST", "/journals/",
                {"title": title, "color": colour, "description": description},
            )
    print(f"  {len(journals)} journals")

    print("People…")
    people = {p["name"]: p for p in api.request("GET", "/people/")}
    for name, nickname in PEOPLE:
        if name not in people:
            people[name] = api.request("POST", "/people/", {"name": name, "nickname": nickname})

    moods = {m["name"]: m["id"] for m in api.request("GET", "/moods/")}

    existing = all_moments(api)
    seen = _signatures(existing)

    print("Moments…")
    created = 0
    for spec in moment_specs():
        # Content-derived signature, so untitled Moments dedupe too. Timestamps
        # are relative to "now" and therefore cannot be used as a key.
        if _spec_signature(spec) in seen:
            continue
        body: dict[str, Any] = {
            "logged_at_utc": when(spec["days"], spec["hour"], spec["minute"]),
            "logged_timezone": TIMEZONE,
            "is_pinned": spec.get("pinned", False),
            "entry": {
                "title": spec["title"],
                "journal_id": journals[spec["journal"]]["id"],
                "content_delta": spec["content"],
            },
        }
        if spec.get("weather"):
            body["weather_summary"] = spec["weather"]
        if spec.get("location"):
            body["location_json"] = {"name": spec["location"]}
        if spec.get("lat"):
            body["latitude"] = spec["lat"]
            body["longitude"] = spec["lon"]
        moment = api.request("POST", "/moments", body)

        # `primary_mood_id` is rejected on create unless it is already part of
        # the moment's mood set, but it is accepted on update.
        if spec.get("mood") and spec["mood"] in moods:
            api.request(
                "PUT", f"/moments/{moment['id']}",
                {"primary_mood_id": moods[spec["mood"]]},
            )
        if spec["tags"]:
            api.request("POST", f"/moments/{moment['id']}/tags", spec["tags"])
        if spec["people"]:
            api.request(
                "PUT", f"/moments/{moment['id']}/people",
                {"person_ids": [people[name]["id"] for name in spec["people"]]},
            )
        if spec.get("photo") and spec["photo"] in photos:
            api.upload(
                "/media/upload", photos[spec["photo"]],
                {"moment_id": moment["id"], "alt_text": spec.get("location") or spec["title"] or ""},
            )
            wait_for_processing(api, moment["id"], 1)
        created += 1
    print(f"  {created} moments created")

    # --- sparse Moment scenarios from frontend/docs/domain/moments.md -----
    print("Sparse Moments…")
    current = all_moments(api)
    notes = {(m.get("note") or "").strip() for m in current}
    if NOTE_ONLY_TEXT not in notes:
        api.request("POST", "/moments", {
            "logged_at_utc": when(3, 15, 0), "logged_timezone": TIMEZONE,
            "note": NOTE_ONLY_TEXT,
        })
        print("  note-only moment")

    media_only_exists = any(
        not m.get("entry") and not (m.get("note") or "").strip() and (m.get("media_count") or 0) > 0
        for m in current
    )
    if not media_only_exists and photos:
        moment = api.request("POST", "/moments", {
            "logged_at_utc": when(21, 10, 30), "logged_timezone": TIMEZONE,
            "location_json": {"name": "Ferry Building, San Francisco"},
        })
        for name in ("beach", "tiles"):
            if name in photos:
                api.upload("/media/upload", photos[name],
                           {"moment_id": moment["id"], "alt_text": "Saturday at the water"})
        wait_for_processing(api, moment["id"], 2)
        print("  media-only moment")

    # --- inline media -----------------------------------------------------
    print("Inline media…")
    if "The tiles, close up" not in _signatures(current) and photos.get("tiles"):
        moment = api.request("POST", "/moments", {
            "logged_at_utc": when(46, 16, 40), "logged_timezone": TIMEZONE,
            "location_json": {"name": "Alfama, Lisbon"}, "weather_summary": "Sunny 24°C",
            "entry": {
                "title": "The tiles, close up",
                "journal_id": journals["Travel"]["id"],
                "content_delta": document(paragraph("Placeholder while the media uploads.")),
            },
        })
        uploads = []
        uploaded = api.upload("/media/upload", photos["tiles"],
                              {"moment_id": moment["id"], "alt_text": "A tiled doorway in Alfama"})
        uploads.append(("image", uploaded["id"]))
        if video:
            uploaded = api.upload("/media/upload", video,
                                  {"moment_id": moment["id"], "alt_text": "Light moving on the tiles"})
            uploads.append(("video", uploaded["id"]))
        wait_for_processing(api, moment["id"], len(uploads))

        ops: list[dict] = []
        ops += paragraph("Spent the afternoon photographing doorways. Every third building has tile work that would be behind glass anywhere else, and here it is holding up a laundry line.")
        for kind, media_id in uploads:
            # Persisted form is a bare media id. The backend hydrates it to a
            # signed URL on read and normalizes it back on write.
            ops.append({"insert": {kind: media_id}})
            ops.append({"insert": "\n"})
        ops += runs(("This one had a ", None), ("cracked", {"italic": True}),
                    (" corner that someone had repaired with a slightly wrong blue. I liked it more for that.", None))
        api.request("PUT", f"/moments/{moment['id']}",
                    {"entry_update": {"content_delta": {"ops": ops}}})
        print(f"  inline entry with {len(uploads)} media item(s)")

    seed_features(api, journals, people, photos, audio, bulk)


# --------------------------------------------------------------------------
# every other feature: organisation, history, places, goals, drafts
# --------------------------------------------------------------------------
#
# Everything below is keyed by a fixed title or note, so a second run adds
# nothing. Seeded Moments that exist only to fill history carry the notes
# "Quick log …" and "Seed extra …"; delete those to start the history over.


def all_moments(api: Api) -> list[dict]:
    """Every Moment, drafts and empty ones included, following the cursor."""
    found: list[dict] = []
    query = "/moments?limit=200&include_empty=true&include_drafts=true"
    page = api.request("GET", query)
    while True:
        found.extend(page["items"])
        if not page.get("next_cursor_id"):
            return found
        page = api.request(
            "GET",
            f"{query}&cursor_logged_at_utc={urllib.parse.quote(page['next_cursor_logged_at_utc'])}"
            f"&cursor_id={page['next_cursor_id']}",
        )


def all_keys(moments: list[dict]) -> set[str]:
    keys = _signatures(moments)
    keys.update((m.get("note") or "").strip() for m in moments)
    keys.discard("")
    return keys


def at_local(day: dt.date, hour: int, minute: int, timezone: str) -> dict:
    """logged_at_utc and the day as the person saw it, for a local wall time."""
    local = dt.datetime.combine(day, dt.time(hour, minute), tzinfo=ZoneInfo(timezone))
    return {
        "logged_at_utc": local.astimezone(dt.timezone.utc).isoformat(),
        "logged_timezone": timezone,
        "logged_date_tz": day.isoformat(),
    }


def place(name: str | None = None, street: str | None = None, locality: str | None = None,
          admin_area: str | None = None, country: str | None = None) -> dict:
    values = dict(name=name, street=street, locality=locality, admin_area=admin_area, country=country)
    return {key: value for key, value in values.items() if value}


def by_name(items: Any) -> dict[str, dict]:
    if isinstance(items, dict):
        items = items.get("items", [])
    return {(item.get("name") or item.get("title")): item for item in items}


def ensure(api: Api, path: str, existing: dict[str, dict], name: str, payload: dict) -> dict:
    if name not in existing:
        existing[name] = api.request("POST", path, payload)
    return existing[name]


def seed_organisation(api: Api, people: dict[str, dict]) -> tuple[dict, dict, dict]:
    """Groups for people, activities and moods, plus goals with a history."""
    print("Groups, activities and goals…")
    person_groups = by_name(api.request("GET", "/people-groups/"))
    for name, members in (("Family", ["Maya", "Charles"]), ("Work", ["Sarah Chen", "Tom Whitfield"])):
        if name not in person_groups:
            group = ensure(api, "/people-groups/", person_groups, name, {"name": name})
            for member in members:
                person = people[member]
                api.request("PUT", f"/people/{person['id']}", {"group_ids": [group["id"]]})

    activity_groups = by_name(api.request("GET", "/activity-groups/"))
    outdoors = ensure(api, "/activity-groups/", activity_groups, "Outdoors",
                      {"name": "Outdoors", "position": len(activity_groups)})
    activities = by_name(api.request("GET", "/activities"))
    for name, icon in (("Hiking", "mountain"), ("Reading", "book"), ("Cooking", "chef-hat")):
        ensure(api, "/activities", activities, name,
               {"name": name, "icon": icon, "group_id": outdoors["id"]})

    moods = by_name(api.request("GET", "/moods/"))
    mood_groups = by_name(api.request("GET", "/moods/groups"))
    if "Energy" not in mood_groups and len(moods) >= 2:
        picked = [mood["id"] for mood in list(moods.values())[:3]]
        ensure(api, "/moods/groups", mood_groups, "Energy", {"name": "Energy", "mood_ids": picked})

    categories = by_name(api.request("GET", "/goal-categories"))
    health = ensure(api, "/goal-categories", categories, "Health", {"name": "Health"})
    goals = by_name(api.request("GET", "/goals"))
    specs = [
        ("Run three times a week", "achieve", "weekly", 3, activities.get("Exercise")),
        ("Read every day", "achieve", "daily", 1, activities.get("Reading")),
        ("No phone after 10pm", "avoid", "daily", 1, None),
    ]
    today = dt.date.today()
    for title, goal_type, frequency, target, activity in specs:
        if title in goals:
            continue
        goal = ensure(api, "/goals", goals, title, {
            "title": title, "goal_type": goal_type, "frequency_type": frequency,
            "target_count": target, "category_id": health["id"],
            "activity_id": activity["id"] if activity else None,
        })
        # About six weeks of history with misses and skips, for streaks and charts.
        for back in range(45, 0, -1):
            if (back * 7 + len(title)) % 10 < 3:
                continue
            status = "skipped" if back % 13 == 0 else ("fail" if back % 6 == 0 else "success")
            api.request("POST", f"/goals/{goal['id']}/toggle",
                        {"logged_date": (today - dt.timedelta(days=back)).isoformat(), "status": status})
    print(f"  {len(person_groups)} people groups, {len(activities)} activities, {len(goals)} goals")
    return moods, activities, goals


def seed_history(api: Api, journals: dict, moods: dict, activities: dict, keys: set[str]) -> None:
    """A year and a bit of short Moments: calendar, streaks, insights, On this day."""
    print("History…")
    mood_ids = [mood["id"] for mood in moods.values()]
    activity_ids = [activity["id"] for activity in activities.values()]
    today = dt.date.today()
    created = 0
    for back in range(1, 430):
        # Gaps of a few days now and then, so streaks break and restart.
        if back % 17 in (5, 6) or back % 41 == 0:
            continue
        note = f"Quick log {back}"
        if note in keys:
            continue
        day = today - dt.timedelta(days=back)
        body: dict[str, Any] = {**at_local(day, 8 + back % 13, (back * 7) % 60, TIMEZONE), "note": note}
        if mood_ids:
            mood = mood_ids[back % len(mood_ids)]
            pairs = [{"mood_id": mood}]
            pairs += [{"activity_id": a} for a in activity_ids[back % 3: back % 3 + 1 + back % 2]]
            body |= {"primary_mood_id": mood, "mood_activity": pairs}
        if back % 4 == 0:
            text = "A short entry so the writing charts and word counts have something to count. " * (1 + back % 5)
            body["entry"] = {"title": None, "journal_id": journals["Personal"]["id"],
                             "content_delta": document(paragraph(text.strip()))}
        api.request("POST", "/moments", body)
        created += 1
    # Exactly one and two years ago today, for On this day.
    for years in (1, 2):
        title = f"{years} year{'s' if years > 1 else ''} ago today"
        if title in keys:
            continue
        try:
            day = today.replace(year=today.year - years)
        except ValueError:  # 29 February
            day = today.replace(year=today.year - years, day=28)
        api.request("POST", "/moments", {**at_local(day, 19, 30, TIMEZONE), "entry": {
            "title": title, "journal_id": journals["Personal"]["id"],
            "content_delta": document(paragraph("Written on this date, to show up in On this day.")),
        }})
        created += 1
    print(f"  {created} moments created")


def place_specs(today: dt.date) -> list[dict]:
    """Places for the Map and Places views. Each spec is one Moment."""
    specs: list[dict] = []
    home = place("Home", "12 Example St", "Springfield", "Illinois", "United States")
    for i in range(25):
        specs.append(dict(key=f"Home, evening {i + 1}", day=today - dt.timedelta(days=3 + i * 9),
                          lat=39.7817, lon=-89.6501, loc=home, tz="America/Chicago", journal="Personal"))
    cafe = place("Corner Cafe", "3 Sample Ave", "Springfield", "Illinois", "United States")
    for i in range(12):
        # Slightly different coordinates each time, as a phone would record them.
        specs.append(dict(key=f"Coffee at the corner {i + 1}", day=today - dt.timedelta(days=5 + i * 23),
                          lat=39.7989 + (i % 3 - 1) * 0.0003, lon=-89.6544 + (i % 2) * 0.0003,
                          loc=cafe, tz="America/Chicago", journal="Personal", photo="city" if i % 4 == 0 else None))
    for i, (lat, lon, name) in enumerate([(38.6916, -9.2160, "Belém Tower"), (38.7139, -9.1334, "Castelo de São Jorge"),
                                          (38.7077, -9.1366, "Praça do Comércio"), (38.7113, -9.1300, "Miradouro de Santa Luzia")]):
        specs.append(dict(key=f"Lisbon, day {i + 1}", day=dt.date(today.year - 1, 5, 10 + i), lat=lat, lon=lon,
                          loc=place(name, None, "Lisbon", "Lisbon", "Portugal"), tz="Europe/Lisbon",
                          journal="Travel", photo="tiles"))
    # 1 am in Japan is the previous day in UTC: the day shown must stay local.
    for i, (lat, lon, name, city) in enumerate([(35.6595, 139.7005, "Shibuya Crossing", "Tokyo"), (35.7148, 139.7967, "Sensō-ji", "Tokyo"),
                                                (34.9671, 135.7727, "Fushimi Inari", "Kyoto"), (35.0394, 135.7292, "Kinkaku-ji", "Kyoto")]):
        specs.append(dict(key=f"Japan, day {i + 1}", day=dt.date(today.year - 2, 4, 2 + i), hour=1, lat=lat, lon=lon,
                          loc=place(name, None, city, city, "Japan"), tz="Asia/Tokyo", journal="Travel", photo="kyoto"))
    for i in range(6):
        # Coordinates without a place name, and no entry: note-only Moments on the map.
        specs.append(dict(key=f"Trail, mile {i * 2}", day=dt.date(today.year - 1, 8, 3 + i), lat=37.7459 + i * 0.004,
                          lon=-119.5332 + i * 0.003, loc=None, tz="America/Los_Angeles", note_only=True,
                          photo="trail" if i == 2 else None))
    long_name = ", ".join(["Tour Eiffel", "5", "Avenue Anatole France", "Quartier du Gros-Caillou", "Paris 7e Arrondissement",
                           "Paris", "Île-de-France", "France métropolitaine", "75007", "France"])
    for i in range(6):
        # A full geocoder address as the name, as older versions saved it.
        specs.append(dict(key=f"Eiffel Tower, visit {i + 1}", day=dt.date(today.year - 1, 9, 1 + i), lat=48.85837, lon=2.29448,
                          loc=place(long_name, None, "Paris", "Île-de-France", "France"), tz="Europe/Paris", journal="Travel"))
    for i in range(4):
        specs.append(dict(key=f"Berlin {i + 1}", day=dt.date(today.year - 1, 9, 10 + i), lat=52.52, lon=13.405,
                          loc=place(f"{12 + i % 2}, Musterstraße, Mitte, Berlin, 10178, Deutschland", None, "Berlin", "Berlin", "Deutschland"),
                          tz="Europe/Berlin", journal="Travel"))
    specs.append(dict(key="The whole city", day=dt.date(today.year - 1, 9, 20), lat=48.8534, lon=2.3488,
                      loc=place("Paris, Île-de-France, France métropolitaine, France", None, "Paris", "Île-de-France", "France"),
                      tz="Europe/Paris", journal="Travel"))
    for i in range(3):
        # Near the antimeridian, named only by their coordinates.
        lat = -36.8485 + i * 0.0001
        specs.append(dict(key=f"Unnamed spot {i + 1}", day=dt.date(today.year - 1, 9, 25 + i), lat=lat, lon=179.9,
                          loc=place(f"{lat:.4f}, 179.9000"), tz="Pacific/Auckland", journal="Travel"))
    specs.append(dict(key="Across the date line", day=dt.date(today.year - 1, 9, 29), lat=-17.7, lon=-178.9,
                      loc=place("Pacific stop", None, "Suva", None, "Fiji"), tz="Pacific/Fiji", journal="Travel"))
    specs.append(dict(key="A place with no coordinates", day=dt.date(today.year - 1, 7, 6), lat=None, lon=None,
                      loc=place("Somewhere I forgot to pin"), tz=TIMEZONE, journal="Personal"))
    return specs


def seed_places(api: Api, journals: dict, photos: dict[str, Path], keys: set[str]) -> None:
    print("Places…")
    created = 0
    for spec in place_specs(dt.date.today()):
        if spec["key"] in keys:
            continue
        body: dict[str, Any] = at_local(spec["day"], spec.get("hour", 18), 15, spec["tz"])
        if spec["lat"] is not None:
            body |= {"latitude": spec["lat"], "longitude": spec["lon"]}
        if spec["loc"]:
            body["location_json"] = spec["loc"]
        if spec.get("note_only"):
            body["note"] = spec["key"]
        else:
            body["entry"] = {"title": spec["key"], "journal_id": journals[spec["journal"]]["id"],
                             "content_delta": document(paragraph("Seeded for the Map and Places views."))}
        moment = api.request("POST", "/moments", body)
        if spec.get("photo") in photos:
            api.upload("/media/upload", photos[spec["photo"]], {"moment_id": moment["id"], "alt_text": spec["key"]})
        created += 1
    print(f"  {created} moments created")


def seed_extras(api: Api, journals: dict, photos: dict[str, Path], audio: Path | None, keys: set[str]) -> None:
    """Drafts, a prompt answer, audio, an archived and a favourite journal."""
    print("Drafts, prompts, audio and journal states…")
    personal = journals["Personal"]["id"]
    if "Half-written thought" not in keys:
        moment = api.request("POST", "/moments", {**at_local(dt.date.today(), 9, 5, TIMEZONE),
                                                  "note": "Half-written thought"})
        api.request("POST", "/entries/draft", {
            "moment_id": moment["id"], "journal_id": personal, "title": "Half-written thought",
            "content_delta": document(paragraph("I started writing this and stopped. It stays a draft.")),
        })
    prompt = api.request("GET", "/prompts/daily")
    if prompt and "Answering the daily prompt" not in keys:
        api.request("POST", "/moments", {
            **at_local(dt.date.today() - dt.timedelta(days=2), 21, 0, TIMEZONE), "prompt_id": prompt["id"],
            "entry": {"title": "Answering the daily prompt", "journal_id": personal,
                      "content_delta": document(paragraph(f"{prompt.get('text', '')} The bus driver waited for a runner."))},
        })
    if audio and "A voice note by the water" not in keys:
        moment = api.request("POST", "/moments", {**at_local(dt.date.today() - dt.timedelta(days=12), 17, 45, TIMEZONE),
                                                  "note": "A voice note by the water"})
        api.upload("/media/upload", audio, {"moment_id": moment["id"], "alt_text": "Water"})

    old = journals.get("Old blog")
    if old is None:
        old = journals["Old blog"] = api.request("POST", "/journals/", {
            "title": "Old blog", "color": "#78716C", "description": "Archived, to test archived journals."})
        api.request("POST", "/moments", {**at_local(dt.date.today() - dt.timedelta(days=700), 20, 0, TIMEZONE), "entry": {
            "title": "Last post on the old blog", "journal_id": old["id"],
            "content_delta": document(paragraph("Moving everything to a private journal from now on."))}})
        api.request("POST", f"/journals/{old['id']}/archive")
    travel = journals["Travel"]
    if not travel.get("is_favorite"):
        api.request("POST", f"/journals/{travel['id']}/favorite")


def seed_second_user(api_url: str, password: str) -> None:
    """Another account with a private Moment, to check nothing leaks across users."""
    print("Second account…")
    other = Api(api_url)
    try:
        other.sign_in(SECOND_EMAIL, password, "Casey")
    except urllib.error.HTTPError as error:
        print(f"  ! could not sign in or register {SECOND_EMAIL} (HTTP {error.code}); skipped", file=sys.stderr)
        return
    if "Only Casey can see this" in all_keys(all_moments(other)):
        return
    journals = by_name(other.request("GET", "/journals/?include_archived=true"))
    journal = ensure(other, "/journals/", journals, "Casey's journal", {"title": "Casey's journal"})
    other.request("POST", "/moments", {
        **at_local(dt.date.today() - dt.timedelta(days=30), 12, 0, "Australia/Sydney"),
        "latitude": -33.8568, "longitude": 151.2153,
        "location_json": place("Casey's secret place", None, "Sydney", None, "Australia"),
        "entry": {"title": "Only Casey can see this", "journal_id": journal["id"],
                  "content_delta": document(paragraph("If dev@example.com can see this anywhere, that is a bug."))},
    })
    print(f"  {SECOND_EMAIL} seeded")


def seed_bulk(api: Api, journals: dict, count: int, keys: set[str]) -> None:
    """Many long Moments spread over ten years and the world, for load testing."""
    if count <= 0:
        return
    print(f"Bulk ({count})…")
    import random

    rng = random.Random(7)
    created = 0
    for i in range(count):
        note = f"Seed extra {i}"
        values = (rng.randint(0, 3650), rng.uniform(-50, 60), rng.uniform(-170, 170))
        if note in keys:
            continue
        back, lat, lon = values
        api.request("POST", "/moments", {
            **at_local(dt.date.today() - dt.timedelta(days=back), 12, 0, "UTC"), "note": note,
            "latitude": lat, "longitude": lon,
            "location_json": place(f"Spot {i % 900}", f"{i % 900} Test Rd", "Town", None, "Nowhere"),
            "entry": {"title": f"Extra {i}", "journal_id": journals["Personal"]["id"],
                      "content_delta": document(paragraph("lorem ipsum dolor " * 250))},
        })
        created += 1
    print(f"  {created} moments created")


def seed_features(api: Api, journals: dict, people: dict, photos: dict[str, Path], audio: Path | None,
                  bulk: int) -> None:
    moods, activities, _ = seed_organisation(api, people)
    keys = all_keys(all_moments(api))
    seed_history(api, journals, moods, activities, keys)
    seed_places(api, journals, photos, keys)
    seed_extras(api, journals, photos, audio, keys)
    seed_bulk(api, journals, bulk, keys)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--api-url", default=DEFAULT_API_URL)
    parser.add_argument("--email", default=DEFAULT_EMAIL)
    parser.add_argument("--password", default=os.environ.get("JOURNIV_SEED_PASSWORD"))
    parser.add_argument("--media-dir", default=None,
                        help="Where to write generated media (default: a temp dir)")
    parser.add_argument("--bulk", type=int, default=0,
                        help="Also add this many long Moments spread over the world (load testing)")
    parser.add_argument("--expect-no-changes", action="store_true",
                        help="Fail if this run changes anything (to check that a second run adds nothing)")
    parser.add_argument("--no-second-user", action="store_true",
                        help=f"Don't create {SECOND_EMAIL}, the account used to check privacy")
    args = parser.parse_args()

    if not args.password:
        raise SystemExit(
            "A password is required. Set JOURNIV_SEED_PASSWORD or pass --password.\n"
            "Credentials are deliberately not stored in this file."
        )

    api = Api(args.api_url)
    try:
        created = api.sign_in(args.email, args.password)
    except urllib.error.HTTPError as error:
        raise SystemExit(
            f"Sign-in failed with HTTP {error.code}. If the account exists with a "
            "different password, pass --email to use a new one."
        ) from None
    except urllib.error.URLError as error:
        raise SystemExit(f"Cannot reach {args.api_url}: {error.reason}") from None

    print(f"Account {args.email}: {'created' if created else 'existing'}")

    media_dir = Path(args.media_dir) if args.media_dir else Path(tempfile.mkdtemp(prefix="journiv-seed-"))
    media_dir.mkdir(parents=True, exist_ok=True)
    seed(api, media_dir, args.bulk)
    if not args.no_second_user:
        seed_second_user(args.api_url, args.password)
    if args.expect_no_changes and WRITES:
        print(f"\nExpected no changes, but this run made {len(WRITES)}:", file=sys.stderr)
        for write in WRITES[:20]:
            print(f"  {write}", file=sys.stderr)
        raise SystemExit(1)
    print(f"\nDone. Sign in as {args.email}.")
    print(f"Generated media kept in {media_dir}")


if __name__ == "__main__":
    main()
