"""
Delta -> Markdown renderer.

A sibling of `render_delta_to_html` (app/utils/render_engine.py:134), not a
refactor of it — that function is load-bearing for PDF export. This module
mirrors its block-flushing structure but emits Markdown instead of HTML, per
the mapping table in FORMAT.md §5:

    header 1..3        -> #, ##, ###
    bold / italic       -> **text** / *text*
    strike               -> ~~text~~
    underline            -> <u>text</u>  (Markdown has no native underline)
    link                 -> [text](url), reusing _is_safe_url
    blockquote           -> "> "
    list bullet/ordered  -> "- " / "1. "
    list checked/unchecked -> "- [x] " / "- [ ] "
    indent 1..5          -> two spaces per level, list lines only
    insert embed         -> ![[Media/<moment-id>/<filename>]]

`code` and `code-block` are not in the stored profile but appear in imported
content, so they are handled defensively the way render_engine.py does.
Anything else is passed through as plain text with the unknown attribute
dropped — never raised, never lost.
"""
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, FrozenSet, List, Optional, Tuple
from uuid import UUID

from app.utils.render_engine import _is_safe_url

# Internal marker for a soft line break within an accumulated block, mirroring
# render_engine's own use of the literal string "<br>" for the same purpose.
_BREAK_MARKER = "\x00BR\x00"

MAX_LIST_INDENT = 5

# ASCII punctuation that is syntactically significant to CommonMark inline
# parsing anywhere mid-text (not merely at the start of a line): backslash,
# code span, emphasis, strikethrough, brackets, and angle brackets (which
# would otherwise merge with the literal <u> tag Journiv emits for underline).
_INLINE_ESCAPE_CHARS = set("\\`*_~[]<>")

# Characters that only need escaping when they are the very first character of
# a rendered paragraph/blockquote line, where CommonMark would otherwise read
# them as a block marker (heading, list item, blockquote).
_LEADING_BLOCK_CHARS = set("#-+>=")
_LEADING_ORDERED_RE = re.compile(r"^(\d+)([.)])")


# "&copy;" or "&#169;" would be read as a character reference. Text is
# escaped one Delta op at a time, and two ops can join into one reference
# ("A &" + "copy; B"), so an "&" is also escaped when the op ends before
# its possible reference does.
_CHARACTER_REFERENCE_RE = re.compile(r"&(?=#?[A-Za-z0-9]*(?:;|$))")


def _escape_markdown_text(text: str) -> str:
    if not text:
        return ""
    escaped = "".join(f"\\{ch}" if ch in _INLINE_ESCAPE_CHARS else ch for ch in text)
    return _CHARACTER_REFERENCE_RE.sub(r"\\&", escaped)


def _escape_leading_block_marker(line: str) -> str:
    """Escape a leading char/sequence that would otherwise start a block."""
    # Up to three leading spaces still start a block in CommonMark.
    body = line.lstrip(" ")
    indent = line[: len(line) - len(body)]
    if not body or len(indent) > 3:
        return line
    if body[0] in _LEADING_BLOCK_CHARS:
        return f"{indent}\\{body}"
    match = _LEADING_ORDERED_RE.match(body)
    if match:
        # CommonMark only escapes ASCII punctuation, so "\\2026." would show
        # the backslash; escaping the delimiter ("2026\\.") does not.
        return f"{indent}{match.group(1)}\\{match.group(2)}{body[match.end():]}"
    return line


def _escape_block_lines(lines: List[str]) -> List[str]:
    """Escape a leading block marker on every line of a multi-line block."""
    return [_escape_leading_block_marker(line) for line in lines]


def escape_markdown_text(text: str) -> str:
    """Public wrapper: escape inline Markdown-significant characters."""
    return _escape_markdown_text(text)


def escape_heading_text(text: str) -> str:
    """
    A stored name or title as literal text on one heading line: line breaks
    and runs of whitespace become one space, inline Markdown is escaped, and
    so is "#", which would otherwise end the heading as a closing sequence.
    """
    return _escape_markdown_text(" ".join(text.split())).replace("#", "\\#")


def escape_list_item_text(text: str) -> str:
    """Literal text for one bullet line, with line breaks joined by spaces."""
    return _escape_leading_block_marker(_escape_markdown_text(" ".join(text.split())))


def render_plain_text_as_markdown(text: str) -> str:
    """
    Render a raw (non-Delta) text field — e.g. `Moment.note` — as literal
    Markdown prose: each line is escaped and leading block markers are
    neutralised, and lines are joined with hard breaks so multi-line notes
    keep their original line structure.
    """
    lines = text.split("\n")
    escaped = [_escape_leading_block_marker(_escape_markdown_text(line)) for line in lines]
    return "  \n".join(escaped)


def _wrap_marker(text: str, marker: str) -> str:
    """
    Wrap `text` in a CommonMark emphasis-style marker, keeping leading and
    trailing whitespace outside the marker — `** bold**` is not valid
    CommonMark strong emphasis, but " **bold**" is.
    """
    if not text:
        return text
    stripped = text.strip()
    if not stripped:
        return text
    leading_ws = text[: len(text) - len(text.lstrip())]
    trailing_ws = text[len(text.rstrip()):]
    return f"{leading_ws}{marker}{stripped}{marker}{trailing_ws}"


def _longest_backtick_run(text: str) -> int:
    return max((len(run) for run in re.findall(r"`+", text)), default=0)


def _wrap_code_span(text: str) -> str:
    # A code span ends at the first backtick run of its own delimiter's
    # length, so the delimiter must be longer than any run inside it.
    fence = "`" * (_longest_backtick_run(text) + 1)
    # CommonMark strips one space from each end when both ends have one, so
    # pad to keep " a " intact; padding also separates a boundary backtick.
    keeps_spaces = text.startswith(" ") and text.endswith(" ") and text.strip(" ") != ""
    touches_backtick = text.startswith("`") or text.endswith("`")
    pad = " " if keeps_spaces or touches_backtick else ""
    return f"{fence}{pad}{text}{pad}{fence}"


def _format_link_target(url: str) -> str:
    if any(ch in url for ch in " ()"):
        return f"<{url}>"
    return url


def _apply_inline_markdown(text: str, attributes: Dict[str, Any]) -> str:
    if not text:
        return ""

    is_code = bool(attributes.get("code"))
    formatted = _wrap_code_span(text) if is_code else _escape_markdown_text(text)

    if not is_code:
        if attributes.get("bold"):
            formatted = _wrap_marker(formatted, "**")
        if attributes.get("italic"):
            formatted = _wrap_marker(formatted, "*")
        if attributes.get("strike"):
            formatted = _wrap_marker(formatted, "~~")

    if attributes.get("underline"):
        formatted = f"<u>{formatted}</u>"

    link = attributes.get("link")
    if isinstance(link, str) and _is_safe_url(
        link,
        allow_protocol_relative=False,
        allow_plain_relative=True,
        allow_fragment=True,
        allowed_schemes={"http", "https", "mailto", "tel"},
    ):
        formatted = f"[{formatted}]({_format_link_target(link)})"

    return formatted


def _strip_break_marker(content: str) -> str:
    """Strip the exact `_BREAK_MARKER` substring from both ends of `content`."""
    while content.startswith(_BREAK_MARKER):
        content = content[len(_BREAK_MARKER):]
    while content.endswith(_BREAK_MARKER):
        content = content[: -len(_BREAK_MARKER)]
    return content


def _normalize_header_level(value: Any) -> int:
    try:
        level = int(value)
    except (TypeError, ValueError):
        return 1
    return min(max(level, 1), 6)


@dataclass(frozen=True)
class DeltaMarkdownResult:
    markdown: str
    embedded_media_ids: FrozenSet[str] = field(default_factory=frozenset)
    warnings: Tuple[str, ...] = ()


def render_delta_to_markdown(
    delta: Optional[Dict[str, Any]],
    *,
    moment_id: UUID,
    media_filename_resolver: Optional[Callable[[str, str], Optional[str]]] = None,
    suppress_media_types: Optional[set] = None,
) -> DeltaMarkdownResult:
    """
    Convert a Quill Delta into a Markdown body fragment.

    `media_filename_resolver(media_type, media_id)` returns the vault
    filename (basename only) for an embedded media UUID, or None when it
    cannot be resolved — in which case the embed is dropped and a warning is
    recorded rather than emitting a broken link (FORMAT.md §6).

    `suppress_media_types` (mirroring `render_delta_to_html`'s parameter of
    the same name) drops embeds of those kinds *silently* — no resolver call,
    no warning — for `include_media: false`, where a missing embed is
    expected rather than a resolution failure.
    """
    if not isinstance(delta, dict):
        return DeltaMarkdownResult(markdown="")

    ops = delta.get("ops")
    if not isinstance(ops, list):
        return DeltaMarkdownResult(markdown="")

    suppressed_media_types = {value.lower() for value in (suppress_media_types or set())}

    blocks: List[str] = []
    embedded_media_ids: set = set()
    warnings: List[str] = []

    current_block: List[str] = []
    current_block_type: Optional[str] = None  # 'p', 'h1'..'h6', 'blockquote'
    list_lines: List[str] = []
    # Content column of the open list item at each nesting depth: a child
    # must start at its parent's content column ("1. " is 3 wide, "- " 2).
    list_columns: List[int] = []
    code_block_lines: List[str] = []
    # The unformatted text of the open paragraph's last line. Quill stores a
    # code line as its text followed by a separate "\n" op carrying
    # `code-block`, and code needs that text without Markdown escaping.
    raw_line: List[str] = []

    def flush_code_block() -> None:
        nonlocal code_block_lines
        if code_block_lines:
            content = "\n".join(code_block_lines)
            fence = "`" * max(3, _longest_backtick_run(content) + 1)
            blocks.append(f"{fence}\n{content}\n{fence}")
            code_block_lines = []

    def flush_list() -> None:
        nonlocal list_lines
        if list_lines:
            blocks.append("\n".join(list_lines))
            list_lines = []
        list_columns.clear()

    def flush_block() -> None:
        nonlocal current_block, current_block_type
        raw_line.clear()
        if not current_block:
            return
        content = _strip_break_marker("".join(current_block)).strip()
        if content:
            if current_block_type and current_block_type.startswith("h"):
                text = content.replace(_BREAK_MARKER, " ")
                level = int(current_block_type[1:])
                blocks.append(f"{'#' * level} {_escape_leading_block_marker(text)}")
            elif current_block_type == "blockquote":
                lines = _escape_block_lines(content.split(_BREAK_MARKER))
                blocks.append("\n".join(f"> {line}" for line in lines))
            else:
                lines = _escape_block_lines(content.split(_BREAK_MARKER))
                blocks.append("  \n".join(lines))
        current_block = []
        current_block_type = None

    def take_current_line_content() -> str:
        nonlocal current_block, current_block_type
        raw_line.clear()
        if not current_block:
            return ""
        content = "".join(current_block)
        if _BREAK_MARKER not in content:
            current_block = []
            current_block_type = None
            return content
        previous_content, _, current_line = content.rpartition(_BREAK_MARKER)
        if previous_content.strip():
            previous_lines = _escape_block_lines(previous_content.strip().split(_BREAK_MARKER))
            if current_block_type and current_block_type.startswith("h"):
                blocks.append(f"{'#' * int(current_block_type[1:])} {' '.join(previous_lines)}")
            elif current_block_type == "blockquote":
                blocks.append("\n".join(f"> {line}" for line in previous_lines))
            else:
                blocks.append("  \n".join(previous_lines))
        current_block = []
        current_block_type = None
        return current_line

    for op in ops:
        if not isinstance(op, dict):
            continue

        insert = op.get("insert")
        attributes = op.get("attributes") or {}
        if not isinstance(attributes, dict):
            attributes = {}

        if isinstance(insert, str):
            lines = insert.split("\n")

            for i, line in enumerate(lines):
                is_newline = i < len(lines) - 1
                if not is_newline and not line:
                    continue

                header = attributes.get("header")
                list_attr = attributes.get("list")
                blockquote = attributes.get("blockquote")
                code_block = attributes.get("code-block")

                if code_block:
                    flush_list()
                    if is_newline and not line and raw_line and current_block and (current_block_type in (None, "p")):
                        line = "".join(raw_line)
                        take_current_line_content()
                    flush_block()
                    if line or code_block_lines:
                        code_block_lines.append(line)
                    if is_newline:
                        continue

                elif list_attr:
                    flush_code_block()

                    carried_content = ""
                    if is_newline and not line and current_block and (current_block_type in (None, "p")):
                        carried_content = take_current_line_content()
                    else:
                        flush_block()

                    checked = (
                        True if list_attr == "checked"
                        else False if list_attr == "unchecked"
                        else None
                    )
                    raw_indent = attributes.get("indent")
                    indent = (
                        raw_indent
                        if isinstance(raw_indent, int) and not isinstance(raw_indent, bool)
                        else 0
                    )
                    indent = max(0, min(indent, MAX_LIST_INDENT))

                    formatted_line = _escape_leading_block_marker(
                        carried_content or _apply_inline_markdown(line, attributes)
                    )
                    if formatted_line:
                        # An item can nest at most one level below the item
                        # before it; deeper (orphan) indents are pulled up.
                        indent = min(indent, len(list_columns))
                        width = list_columns[indent - 1] if indent else 0
                        if checked is None:
                            marker = "1." if list_attr == "ordered" else "-"
                        else:
                            marker = f"- [{'x' if checked else ' '}]"
                        list_lines.append(f"{' ' * width}{marker} {formatted_line}")
                        # A task item's content column is after "- ", not
                        # after its checkbox.
                        content_column = width + (2 if checked is not None else len(marker) + 1)
                        del list_columns[indent:]
                        list_columns.append(content_column)

                    if is_newline:
                        continue

                elif blockquote:
                    flush_list()
                    flush_code_block()

                    carried_content = ""
                    if is_newline and not line and current_block and (current_block_type in (None, "p")):
                        carried_content = take_current_line_content()

                    if current_block_type != "blockquote":
                        flush_block()
                        current_block_type = "blockquote"

                    formatted_line = carried_content or _apply_inline_markdown(line, attributes)
                    if formatted_line:
                        current_block.append(formatted_line)

                    if is_newline:
                        if carried_content:
                            flush_block()
                        elif current_block:
                            current_block.append(_BREAK_MARKER)

                elif header:
                    flush_list()
                    flush_code_block()

                    carried_content = ""
                    if is_newline and not line and current_block and (current_block_type in (None, "p")):
                        carried_content = take_current_line_content()

                    header_type = f"h{_normalize_header_level(header)}"

                    if current_block_type and current_block_type != header_type:
                        flush_block()

                    current_block_type = header_type
                    formatted_line = carried_content or _apply_inline_markdown(line, attributes)
                    if formatted_line:
                        current_block.append(formatted_line)

                    if is_newline:
                        flush_block()

                else:
                    if current_block_type and current_block_type != "p":
                        flush_block()

                    if line:
                        current_block.append(_apply_inline_markdown(line, attributes))
                        raw_line.append(line)

                    if is_newline:
                        raw_line.clear()
                        flush_list()
                        flush_code_block()
                        if current_block:
                            current_block.append(_BREAK_MARKER)

        elif isinstance(insert, dict):
            flush_block()
            flush_list()
            flush_code_block()

            for media_type in ("image", "video", "audio"):
                if media_type not in insert:
                    continue
                if media_type in suppressed_media_types:
                    break
                media_id = insert[media_type]
                if not isinstance(media_id, str):
                    break
                filename = media_filename_resolver(media_type, media_id) if media_filename_resolver else None
                if filename is None:
                    warnings.append(
                        f"Could not resolve {media_type} embed {media_id!r} for moment {moment_id}; embed dropped."
                    )
                    break
                embedded_media_ids.add(media_id)
                blocks.append(f"![[Media/{moment_id}/{filename}]]")
                break

    flush_list()
    flush_code_block()
    flush_block()

    return DeltaMarkdownResult(
        markdown="\n\n".join(blocks),
        embedded_media_ids=frozenset(embedded_media_ids),
        warnings=tuple(warnings),
    )
