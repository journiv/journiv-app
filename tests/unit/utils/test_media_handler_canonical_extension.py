"""Tests for MediaHandler.canonical_extension.

The import path stores a media file under an extension derived from its
detected MIME type, never from the (untrusted) filename. These tests pin the
mappings that matter: real content types resolve to an allow-listed extension,
MIME aliases libmagic reports (e.g. an M4A-branded MP4 as audio/x-m4a, which a
Daylio recording with no extension is detected as) resolve to the canonical
one, and anything executable or unknown resolves to None so it is skipped.
"""

import pytest

from app.utils.import_export.media_handler import MediaHandler


@pytest.mark.parametrize(
    "mime_type, expected",
    [
        ("image/jpeg", ".jpg"),
        ("image/png", ".png"),
        ("image/webp", ".webp"),
        ("image/heic", ".heic"),
        ("image/heic-sequence", ".heic"),
        ("image/heif-sequence", ".heif"),
        ("video/mp4", ".mp4"),
        ("video/quicktime", ".mov"),
        ("video/mov", ".mov"),
        ("video/avi", ".avi"),
        ("audio/mpeg", ".mp3"),
        ("audio/mp4", ".m4a"),
        ("audio/m4a", ".m4a"),
        ("audio/x-m4a", ".m4a"),  # Daylio recording with no extension
        ("audio/webm", ".webm"),
        ("audio/opus", ".opus"),
        # A charset parameter and odd casing must not defeat the lookup.
        ("AUDIO/X-M4A; codecs=mp4a", ".m4a"),
    ],
)
def test_canonical_extension_maps_allowed_types(mime_type, expected):
    assert MediaHandler.canonical_extension(mime_type) == expected


@pytest.mark.parametrize(
    "mime_type",
    [None, "", "text/html", "application/javascript", "application/octet-stream"],
)
def test_canonical_extension_rejects_unknown_or_executable(mime_type):
    assert MediaHandler.canonical_extension(mime_type) is None
