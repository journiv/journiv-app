"""
`Journiv.base` — an Obsidian Bases view over the frontmatter
.

This is the one Obsidian-version-coupled file in the vault. Keep it isolated:
a caller that cannot generate or write this file should record a warning and
continue, never fail the whole sync run — everything else in the vault must
stay usable in VS Code, Logseq, git and ripgrep without it.
"""

JOURNIV_BASE_CONTENT = """\
filters:
  and:
    - file.folder.startsWith("Moments/")
views:
  - type: table
    name: All moments
    order:
      - file.name
      - title
      - occurred_date
      - journal
      - mood
      - people
      - location
      - tags
  - type: cards
    name: Moments
    order:
      - occurred_date
      - title
      - journal
      - mood
      - location
    image: media_count
"""


def build_journiv_base() -> str:
    """
    The `.base` file content. Static: every Moment note carries the same
    frontmatter shape, so the view definition needs no per-account data.
    """
    return JOURNIV_BASE_CONTENT
