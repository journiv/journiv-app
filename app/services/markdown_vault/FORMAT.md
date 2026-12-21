# Journiv Markdown vault format

This is the layout of a Markdown export, the `markdown_vault` export format.
People keep these files and build on them, so treat this page as a contract:
change it only on purpose, and raise `journiv_schema` (in `frontmatter.py`)
when an existing vault would read differently.

Journiv holds the original. The vault is a copy of it, and nothing in the vault
is read back into Journiv. The format still keeps stable ids next to every
name, so reading a vault back stays possible later without a new format.

Nothing may be Obsidian-only except `Journiv.base`. The vault must stay usable
in any editor, in git and with `grep`.

## 1. Tree

```text
README.md                   explains the vault
Journiv.base                Obsidian Bases view (optional)
Moments/2026/09/
    2026-09-11T2042--dinner-with-family--7fd82a914c1e.md
    2026-09-11T1532--35cd11a0b7e2.md            no title
People/Alice.md
Tags/family.md
Journals/Personal.md
Media/<full moment id>/IMG_1234.jpg
```

## 2. Note filename

```text
{YYYY-MM-DD}T{HHMM}--{slug}--{short}.md     when the entry has a title
{YYYY-MM-DD}T{HHMM}--{short}.md             otherwise
```

- Date and time are in the moment's own time zone (`logged_at_utc` shown in
  `logged_timezone`).
- `slug`: NFKD-normalised, diacritics removed, lowercase, anything else
  becomes `-`, runs collapsed, trimmed, at most 60 characters.
- `short`: the first 12 hex characters of the moment id. If two moments
  would still get the same name, the later moment id (in string order) uses
  the full id. Never a counter, which would change between exports.
- Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`,
  `LPT1`-`LPT9`), trailing dots and trailing spaces are avoided. The
  filename stays within 120 characters.
- The date prefix and month folder follow the moment's date, and the slug
  follows the entry's current title, so retitling an entry can change its
  filename in the next export. A later folder sync will keep a note's slug
  fixed once written.

## 3. Frontmatter

Flat YAML only, because Obsidian's Properties don't handle nesting. Keys come
in a fixed order, and a key with no value is left out rather than set to
`null`. Links to people, tags and journals are quoted wikilinks, and every
name has its id beside it (`journiv_people_ids` and so on). Dates and times
are unquoted, so Obsidian treats them as dates. `created_at` and `updated_at`
are UTC with a `Z`.

Every file Journiv writes has `journiv_managed: true`.

In a shared journal, a note for another member's moment has `author: <name>`
right after `journal`. Your own notes don't have it.

## 4. Body

- The heading is the entry title. Without one, it is the moment's date and
  time. Never "Untitled".
- A moment with only a note shows the note as text, not as a title.
- Media placed in the text appears where it was placed. Other media of the
  moment comes under a final `## Media` heading, so no photo is left out.
- Every file ends with a comment saying Journiv made it.

## 5. Text formatting

| Editor (Quill Delta) | Markdown |
| --- | --- |
| `header: 1..3` | `#`, `##`, `###` |
| `bold`, `italic`, `strike` | `**text**`, `*text*`, `~~text~~` |
| `underline` | `<u>text</u>` |
| `link` | `[text](url)`, only for URLs `render_engine._is_safe_url` allows |
| `blockquote` | `> ` |
| `list: bullet`, `ordered` | `- `, `1. ` |
| `list: unchecked`, `checked` | `- [ ] `, `- [x] ` |
| `indent: 1..5` | indented to the parent item's text (2 spaces under `-` or a task, 3 under `1.`); an item nests at most one level below the one before it |
| `code`, `code-block` (imported content) | `` `code` ``, a fenced block |
| `{image\|video\|audio: <media id>}` | `![[Media/<moment id>/<filename>]]` |

Characters Markdown would read as formatting are escaped, so a literal `*` or
a line starting with `- ` stays text. An unknown attribute is dropped and its
text kept.

## 6. Media filenames

1. The cleaned `original_filename`, or `{media id}.{extension from the MIME
   type}` when there is none. Cleaning drops characters that are illegal in
   a filename and `#`, `^`, `[` and `]`, which would break an embed.
2. When two files of one moment would share a name, ignoring case, every
   one of them gets `--{first 6 of the media id}`. If that name is already
   taken, the full media id is used instead. Names are cut to fit 255 bytes,
   and Windows reserved names get a leading `_`.
3. Normally the original file, and never a thumbnail. For HEIC/HEIF images
   that have a validated display copy on disk, the vault exports that display
   copy with the extension matching its actual image header (`.webp`, `.jpg`,
   or `.png`), falling back to the original if no valid display copy is
   available.
4. An embed whose media no longer exists is left out and reported as a job
   warning, rather than written as a broken link.

## 7. People, tag and journal notes

`People/<name>.md`, `Tags/<name>.md` and `Journals/<title>.md` hold the id,
`type` and name, and no list of moments: Obsidian's backlinks are the list.
The filename is the name, cleaned like a slug but keeping case and spaces.
`#`, `^`, `[` and `]` are dropped, since they break a link, and a name left
empty becomes `Untitled`. The heading inside shows the name exactly, on one
line.

When two of the same kind would get the same filename, ignoring case, every
one of them gets `--{first 12 of the id}`, so the result never depends on
which came first. If that name is already taken, the full id is used instead.
A name used once is never suffixed, and names are cut to fit 255 bytes. Adding a second "Alice" therefore renames
the first Alice's note too, and every link to her changes with it.

## 8. `Journiv.base`

Table and card views over the frontmatter for Obsidian Bases. It is the only
file tied to Obsidian versions, so it is built on its own, and failing to
build it is a warning rather than a failed export.
