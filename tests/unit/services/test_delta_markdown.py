from uuid import UUID

from app.services.markdown_vault.delta_markdown import render_delta_to_markdown

MID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")


def _md(ops):
    return render_delta_to_markdown({"ops": ops}, moment_id=MID).markdown


# --- malformed / empty ------------------------------------------------

def test_none_delta_returns_empty_string():
    assert render_delta_to_markdown(None, moment_id=MID).markdown == ""


def test_missing_ops_returns_empty_string():
    assert render_delta_to_markdown({}, moment_id=MID).markdown == ""


def test_ops_not_a_list_returns_empty_string():
    assert render_delta_to_markdown({"ops": "nope"}, moment_id=MID).markdown == ""


def test_non_dict_ops_are_skipped():
    assert _md(["not-a-dict", {"insert": "hi\n"}]) == "hi"


def test_empty_paragraph_produces_nothing():
    assert _md([{"insert": "\n"}]) == ""


# --- headers ------------------------------------------------------------

def test_header_levels_1_to_3():
    for level, marker in ((1, "#"), (2, "##"), (3, "###")):
        assert _md([
            {"insert": "Title"},
            {"insert": "\n", "attributes": {"header": level}},
        ]) == f"{marker} Title"


def test_header_out_of_range_is_clamped():
    assert _md([
        {"insert": "Title"},
        {"insert": "\n", "attributes": {"header": 9}},
    ]) == "###### Title"


# --- inline formatting ----------------------------------------------------

def test_bold():
    assert _md([{"insert": "hi", "attributes": {"bold": True}}, {"insert": "\n"}]) == "**hi**"


def test_italic():
    assert _md([{"insert": "hi", "attributes": {"italic": True}}, {"insert": "\n"}]) == "*hi*"


def test_strike():
    assert _md([{"insert": "hi", "attributes": {"strike": True}}, {"insert": "\n"}]) == "~~hi~~"


def test_underline_uses_html_tag():
    assert _md([{"insert": "hi", "attributes": {"underline": True}}, {"insert": "\n"}]) == "<u>hi</u>"


def test_mixed_inline_runs_in_one_paragraph():
    md = _md([
        {"insert": "plain "},
        {"insert": "bold", "attributes": {"bold": True}},
        {"insert": " and "},
        {"insert": "italic", "attributes": {"italic": True}},
        {"insert": "\n"},
    ])
    assert md == "plain **bold** and *italic*"


def test_link_uses_is_safe_url():
    md = _md([
        {"insert": "site", "attributes": {"link": "https://example.com"}},
        {"insert": "\n"},
    ])
    assert md == "[site](https://example.com)"


def test_unsafe_link_scheme_is_dropped_but_text_kept():
    md = _md([
        {"insert": "site", "attributes": {"link": "javascript:alert(1)"}},
        {"insert": "\n"},
    ])
    assert md == "site"


# --- blockquote -----------------------------------------------------------

def test_blockquote_single_line():
    assert _md([
        {"insert": "quoted"},
        {"insert": "\n", "attributes": {"blockquote": True}},
    ]) == "> quoted"


def test_blockquote_multi_line():
    # A single op spanning both lines with a shared attribute is how Quill
    # represents a multi-line blockquote with no inline formatting.
    md = _md([{"insert": "line one\nline two\n", "attributes": {"blockquote": True}}])
    assert md == "> line one\n> line two"


def test_blockquote_split_across_ops_produces_separate_quotes():
    # When the text and its formatted trailing newline are separate ops (as
    # render_delta_to_html also handles via "carried content"), each line
    # flushes as its own block — mirroring render_engine's own behaviour of
    # emitting two adjacent <blockquote> elements rather than merging them.
    md = _md([
        {"insert": "line one"},
        {"insert": "\n", "attributes": {"blockquote": True}},
        {"insert": "line two"},
        {"insert": "\n", "attributes": {"blockquote": True}},
    ])
    assert md == "> line one\n\n> line two"


# --- lists, including nesting to indent 5 ----------------------------------

def test_bullet_list():
    md = _md([
        {"insert": "one"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
        {"insert": "two"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
    ])
    assert md == "- one\n- two"


def test_ordered_list():
    md = _md([
        {"insert": "one"},
        {"insert": "\n", "attributes": {"list": "ordered"}},
        {"insert": "two"},
        {"insert": "\n", "attributes": {"list": "ordered"}},
    ])
    assert md == "1. one\n1. two"


def test_checked_and_unchecked_tasks():
    md = _md([
        {"insert": "done"},
        {"insert": "\n", "attributes": {"list": "checked"}},
        {"insert": "todo"},
        {"insert": "\n", "attributes": {"list": "unchecked"}},
    ])
    assert md == "- [x] done\n- [ ] todo"


def test_list_nesting_follows_the_parent_marker_width():
    md = _md([
        {"insert": "a"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
        {"insert": "b"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 1}},
        {"insert": "c"},
        {"insert": "\n", "attributes": {"list": "ordered", "indent": 2}},
        {"insert": "d"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 3}},
    ])
    assert md == "- a\n  - b\n    1. c\n       - d"


def test_child_of_an_ordered_item_reaches_its_content_column():
    md = _md([
        {"insert": "parent"},
        {"insert": "\n", "attributes": {"list": "ordered"}},
        {"insert": "child"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 1}},
    ])
    assert md == "1. parent\n   - child"


def test_child_of_a_task_item_indents_past_the_dash():
    md = _md([
        {"insert": "task"},
        {"insert": "\n", "attributes": {"list": "unchecked"}},
        {"insert": "child"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 1}},
    ])
    assert md == "- [ ] task\n  - child"


def test_orphan_list_indent_is_pulled_up_to_one_level_below_its_parent():
    md = _md([
        {"insert": "top"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
        {"insert": "deep"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 99}},
    ])
    assert md == "- top\n  - deep"


def test_first_list_item_with_an_indent_is_not_an_indented_code_block():
    md = _md([
        {"insert": "deep"},
        {"insert": "\n", "attributes": {"list": "bullet", "indent": 5}},
    ])
    assert md == "- deep"


def test_code_block_fence_is_longer_than_any_backtick_run_inside():
    md = _md([
        {"insert": "````"},
        {"insert": "\n", "attributes": {"code-block": True}},
    ])
    assert md == "`````\n````\n`````"


def test_inline_code_delimiter_is_longer_than_any_backtick_run_inside():
    md = _md([{"insert": "a``b", "attributes": {"code": True}}, {"insert": "\n"}])
    assert md == "```a``b```"


# --- code / code-block (defensive, not in the stored profile) -------------

def test_inline_code():
    assert _md([{"insert": "x = 1", "attributes": {"code": True}}, {"insert": "\n"}]) == "`x = 1`"


def test_inline_code_containing_backtick_uses_longer_fence():
    # A 2-backtick delimiter is unambiguous for content with a single
    # embedded backtick; no padding space is needed since the content
    # neither starts nor ends with a backtick.
    assert _md([{"insert": "a`b", "attributes": {"code": True}}, {"insert": "\n"}]) == "``a`b``"


def test_inline_code_starting_with_backtick_is_padded():
    assert _md([{"insert": "`a", "attributes": {"code": True}}, {"insert": "\n"}]) == "`` `a ``"


def test_legacy_code_block():
    # A single op spanning the whole block, as Quill represents it.
    md = _md([{"insert": "line one\nline two\n", "attributes": {"code-block": True}}])
    assert md == "```\nline one\nline two\n```"


def test_list_item_text_that_looks_like_a_marker_stays_text():
    md = _md([{"insert": "- not nested"}, {"insert": "\n", "attributes": {"list": "bullet"}}])
    assert md == "- \\- not nested"


def test_code_block_as_the_editor_stores_it():
    # Each line's text, then a separate newline op carrying the attribute.
    md = _md([
        {"insert": "item"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
        {"insert": "a < b *c*"},
        {"insert": "\n", "attributes": {"code-block": True}},
        {"insert": "d"},
        {"insert": "\n", "attributes": {"code-block": True}},
        {"insert": "After\n"},
    ])
    assert md == "- item\n\n```\na < b *c*\nd\n```\n\nAfter"


def test_code_block_keeps_the_paragraph_before_it():
    md = _md([
        {"insert": "Intro\nx = 1"},
        {"insert": "\n", "attributes": {"code-block": True}},
    ])
    assert md == "Intro\n\n```\nx = 1\n```"


# --- Markdown escaping ------------------------------------------------------

def test_literal_asterisk_and_underscore_survive_round_trip():
    md = _md([{"insert": "a*b_c"}, {"insert": "\n"}])
    assert md == "a\\*b\\_c"


def test_literal_leading_hash_is_escaped_in_plain_paragraph():
    md = _md([{"insert": "# not a heading"}, {"insert": "\n"}])
    assert md == "\\# not a heading"


def test_literal_leading_dash_is_escaped_in_plain_paragraph():
    md = _md([{"insert": "- not a list"}, {"insert": "\n"}])
    assert md == "\\- not a list"


def test_literal_angle_brackets_are_escaped():
    md = _md([{"insert": "1 < 2 > 0"}, {"insert": "\n"}])
    assert md == "1 \\< 2 \\> 0"


# --- unknown attributes: passed through as text, dropped as formatting -----

def test_unknown_attribute_does_not_raise_and_text_is_kept():
    md = _md([
        {"insert": "hello", "attributes": {"totally-unknown": True}},
        {"insert": "\n"},
    ])
    assert md == "hello"


def test_unknown_attribute_alongside_known_ones_still_applies_known():
    md = _md([
        {"insert": "hello", "attributes": {"bold": True, "totally-unknown": "x"}},
        {"insert": "\n"},
    ])
    assert md == "**hello**"


# --- embeds -----------------------------------------------------------------

def test_image_embed_resolves_via_callback():
    result = render_delta_to_markdown(
        {"ops": [{"insert": {"image": "media-1"}}, {"insert": "\n"}]},
        moment_id=MID,
        media_filename_resolver=lambda kind, mid: "IMG_1234.jpg" if mid == "media-1" else None,
    )
    assert result.markdown == f"![[Media/{MID}/IMG_1234.jpg]]"
    assert result.embedded_media_ids == frozenset({"media-1"})
    assert result.warnings == ()


def test_unresolvable_embed_emits_nothing_and_warns():
    result = render_delta_to_markdown(
        {"ops": [{"insert": {"image": "missing"}}, {"insert": "\n"}]},
        moment_id=MID,
        media_filename_resolver=lambda kind, mid: None,
    )
    assert result.markdown == ""
    assert result.embedded_media_ids == frozenset()
    assert len(result.warnings) == 1


def test_suppressed_media_type_drops_silently_with_no_warning():
    # include_media: false — a missing embed here is expected, not a
    # resolution failure, so no warning should be recorded (mirrors
    # render_delta_to_html's suppress_media_types).
    result = render_delta_to_markdown(
        {"ops": [{"insert": {"image": "media-1"}}, {"insert": "\n"}]},
        moment_id=MID,
        media_filename_resolver=lambda kind, mid: "should-not-be-called.jpg",
        suppress_media_types={"image"},
    )
    assert result.markdown == ""
    assert result.embedded_media_ids == frozenset()
    assert result.warnings == ()


def test_video_and_audio_embeds():
    result = render_delta_to_markdown(
        {
            "ops": [
                {"insert": {"video": "vid-1"}},
                {"insert": {"audio": "aud-1"}},
                {"insert": "\n"},
            ]
        },
        moment_id=MID,
        media_filename_resolver=lambda kind, mid: {"vid-1": "clip.mov", "aud-1": "voice.m4a"}[mid],
    )
    assert result.markdown == f"![[Media/{MID}/clip.mov]]\n\n![[Media/{MID}/voice.m4a]]"


# --- paragraphs and soft breaks ---------------------------------------------

def test_consecutive_plain_lines_stay_one_block_with_hard_breaks():
    # Mirrors render_delta_to_html: a run of plain-paragraph lines with no
    # block-type change accumulates into one block joined by breaks, exactly
    # like the reference renderer's single <p> with <br> separators — a
    # blank line is just another break, not a new block.
    md = _md([{"insert": "first\n\nsecond\n"}])
    assert md == "first  \n  \nsecond"


def test_soft_break_within_paragraph_is_a_hard_markdown_break():
    md = _md([{"insert": "line one\nline two\n"}])
    assert md == "line one  \nline two"


def test_new_block_type_flushes_the_previous_paragraph_separately():
    md = _md([
        {"insert": "first\n"},
        {"insert": "Heading"},
        {"insert": "\n", "attributes": {"header": 1}},
    ])
    assert md == "first\n\n# Heading"


def test_leading_number_period_escapes_the_delimiter_not_the_digit():
    # "\2026." would show the backslash: CommonMark only escapes punctuation.
    md = _md([{"insert": "2026. A year"}, {"insert": "\n"}])
    assert md == "2026\\. A year"


def test_every_line_of_a_paragraph_is_escaped():
    md = _md([{"insert": "Shopping\n- milk\n# 3 goals\n---\n===\n 1) one\n"}])
    assert md == "Shopping  \n\\- milk  \n\\# 3 goals  \n\\---  \n\\===  \n 1\\) one"


def test_every_line_of_a_blockquote_is_escaped():
    md = _md([
        {"insert": "said"},
        {"insert": "\n", "attributes": {"blockquote": True}},
        {"insert": "- not a list"},
        {"insert": "\n", "attributes": {"blockquote": True}},
    ])
    assert md == "> said\n\n> \\- not a list"


def test_lines_before_a_list_item_are_escaped():
    md = _md([
        {"insert": "intro\n- dash\nitem"},
        {"insert": "\n", "attributes": {"list": "bullet"}},
    ])
    assert md == "intro  \n\\- dash\n\n- item"


def test_character_references_stay_literal():
    md = _md([{"insert": "A &copy; B & C &#169;"}, {"insert": "\n"}])
    assert md == "A \\&copy; B & C \\&#169;"


def test_inline_code_keeps_its_boundary_spaces():
    md = _md([{"insert": " a ", "attributes": {"code": True}}, {"insert": "\n"}])
    assert md == "`  a  `"


def test_character_reference_split_across_ops_stays_literal():
    # An attribute the renderer drops leaves no marker between the ops.
    for first, second in [("A &", "copy; B"), ("A &co", "py; B"), ("A &copy", "; B")]:
        md = _md([
            {"insert": first},
            {"insert": second, "attributes": {"color": "#ff0000"}},
            {"insert": "\n"},
        ])
        assert md == "A \\&copy; B", (first, second)


def test_ampersand_in_ordinary_text_is_left_alone():
    assert _md([{"insert": "Tom & Jerry, R&D lab"}, {"insert": "\n"}]) == "Tom & Jerry, R&D lab"


def test_ampersand_that_could_start_a_reference_at_the_end_is_escaped():
    # "\&" displays as "&", so escaping one that ends up harmless is safe.
    assert _md([{"insert": "R&D"}, {"insert": "\n"}]) == "R\\&D"
