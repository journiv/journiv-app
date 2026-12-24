from uuid import UUID

from app.services.markdown_vault.media import (
    MediaNamingInput,
    build_media_filename_resolver,
    is_immich_link_only,
    media_basename,
    media_vault_path,
    resolve_media_filenames,
    sanitize_media_basename,
)

MOMENT_ID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
M1 = UUID("aaaaaa00-0000-0000-0000-000000000000")
M2 = UUID("bbbbbb00-0000-0000-0000-000000000000")


# --- basename resolution -----------------------------------------------

def test_uses_sanitized_original_filename_when_present():
    media = MediaNamingInput(media_id=M1, original_filename="IMG_1234.jpg", mime_type="image/jpeg")
    assert media_basename(media) == "IMG_1234.jpg"


def test_null_original_filename_falls_back_to_id_and_mime_extension():
    media = MediaNamingInput(media_id=M1, original_filename=None, mime_type="image/jpeg")
    assert media_basename(media) == f"{M1}.jpg"


def test_unknown_mime_type_falls_back_gracefully():
    media = MediaNamingInput(media_id=M1, original_filename=None, mime_type="application/x-totally-unknown")
    name = media_basename(media)
    assert name.startswith(str(M1))
    assert name.endswith(".bin")


def test_original_filename_with_path_components_is_stripped_to_basename():
    media = MediaNamingInput(media_id=M1, original_filename="../../etc/passwd.jpg", mime_type="image/jpeg")
    name = media_basename(media)
    assert "/" not in name
    assert ".." not in name


def test_original_filename_diacritics_and_illegal_chars_sanitised():
    assert sanitize_media_basename("café: photo?.jpg") == "cafe photo.jpg"


# --- collision handling within one Moment folder ----------------------------

def test_no_collision_keeps_original_names():
    items = [
        MediaNamingInput(M1, "a.jpg", "image/jpeg"),
        MediaNamingInput(M2, "b.jpg", "image/jpeg"),
    ]
    resolved = resolve_media_filenames(items)
    assert resolved[M1] == "a.jpg"
    assert resolved[M2] == "b.jpg"


def test_in_moment_collision_appends_first_6_hex_of_media_id():
    items = [
        MediaNamingInput(M1, "IMG_1234.jpg", "image/jpeg"),
        MediaNamingInput(M2, "IMG_1234.jpg", "image/jpeg"),
    ]
    resolved = resolve_media_filenames(items)
    assert resolved[M1] == f"IMG_1234--{M1.hex[:6]}.jpg"
    assert resolved[M2] == f"IMG_1234--{M2.hex[:6]}.jpg"
    assert resolved[M1] != resolved[M2]


def test_collision_resolution_is_order_independent():
    items = [
        MediaNamingInput(M1, "IMG_1234.jpg", "image/jpeg"),
        MediaNamingInput(M2, "IMG_1234.jpg", "image/jpeg"),
    ]
    assert resolve_media_filenames(items) == resolve_media_filenames(list(reversed(items)))


# --- vault path --------------------------------------------------------

def test_media_vault_path_uses_full_moment_uuid():
    assert media_vault_path(MOMENT_ID, "IMG_1234.jpg") == f"Media/{MOMENT_ID}/IMG_1234.jpg"


# --- resolver adapter for the Delta renderer --------------------------------

def test_build_media_filename_resolver_looks_up_by_id_ignoring_media_type():
    resolver = build_media_filename_resolver({"media-1": "IMG_1234.jpg"})
    assert resolver("image", "media-1") == "IMG_1234.jpg"
    assert resolver("video", "media-1") == "IMG_1234.jpg"


def test_build_media_filename_resolver_returns_none_for_unresolvable_embed():
    resolver = build_media_filename_resolver({})
    assert resolver("image", "missing") is None


# --- Immich link-only predicate ---------------------------------------------

def test_is_immich_link_only_true_for_link_only_asset():
    assert is_immich_link_only(external_provider="immich", file_path=None) is True


def test_is_immich_link_only_false_when_local_file_present():
    assert is_immich_link_only(external_provider="immich", file_path="/data/media/x.jpg") is False


def test_is_immich_link_only_false_for_non_immich_provider():
    assert is_immich_link_only(external_provider=None, file_path=None) is False


def test_media_name_drops_wikilink_breaking_characters():
    assert sanitize_media_basename("photo #3 [b]^.jpg") == "photo 3 b.jpg"


def test_media_name_with_an_empty_stem_gets_a_name():
    assert sanitize_media_basename("###.jpg") == "file.jpg"


def test_media_names_differing_only_by_case_both_get_suffixes():
    a, b = UUID("a" * 32), UUID("b" * 32)
    resolved = resolve_media_filenames([
        MediaNamingInput(a, "photo.jpg", "image/jpeg"),
        MediaNamingInput(b, "PHOTO.jpg", "image/jpeg"),
    ])
    assert resolved == {a: "photo--aaaaaa.jpg", b: "PHOTO--bbbbbb.jpg"}


def test_suffixed_media_name_never_takes_another_files_name():
    first = UUID("aaaaaa" + "1" * 26)
    second, third = UUID("b" * 32), UUID("c" * 32)
    resolved = resolve_media_filenames([
        MediaNamingInput(first, "a.jpg", "image/jpeg"),
        MediaNamingInput(second, "a.jpg", "image/jpeg"),
        MediaNamingInput(third, "a--aaaaaa.jpg", "image/jpeg"),
    ])
    assert len(set(resolved.values())) == 3
    assert resolved[third] == "a--aaaaaa.jpg"


def test_windows_device_names_and_long_names_are_guarded():
    assert sanitize_media_basename("CON.jpg") == "_CON.jpg"
    assert len(sanitize_media_basename("日" * 200 + ".jpg").encode("utf-8")) <= 255


def test_an_overlong_extension_is_cut_with_the_name():
    name = sanitize_media_basename("a." + "x" * 253)
    assert len(name.encode("utf-8")) <= 255
    assert name.startswith("a.x")


# --- override_extension (e.g. HEIC display WebP copy) -----------------------

def test_override_extension_replaces_heic_heif_and_appends_when_missing():
    assert sanitize_media_basename("IMG_1234.HEIC", override_extension=".webp") == "IMG_1234.webp"
    assert sanitize_media_basename("shot.heif", override_extension=".webp") == "shot.webp"
    assert sanitize_media_basename("photo", override_extension=".webp") == "photo.webp"


def test_override_extension_works_when_original_filename_is_none():
    media = MediaNamingInput(
        media_id=M1,
        original_filename=None,
        mime_type="image/heic",
        override_extension=".webp",
    )
    assert media_basename(media) == f"{M1}.webp"


def test_override_extension_preserves_windows_guard_and_255_byte_limit():
    assert sanitize_media_basename("CON.HEIC", override_extension=".webp") == "_CON.webp"
    long_name = sanitize_media_basename("日" * 200 + ".HEIC", override_extension=".webp")
    assert long_name.endswith(".webp")
    assert len(long_name.encode("utf-8")) <= 255


def test_collision_between_heic_overridden_to_webp_and_existing_webp():
    items = [
        MediaNamingInput(M1, "IMG_1234.HEIC", "image/heic", override_extension=".webp"),
        MediaNamingInput(M2, "IMG_1234.webp", "image/webp"),
    ]
    resolved = resolve_media_filenames(items)
    assert resolved[M1] == f"IMG_1234--{M1.hex[:6]}.webp"
    assert resolved[M2] == f"IMG_1234--{M2.hex[:6]}.webp"
    assert resolved == resolve_media_filenames(list(reversed(items)))
