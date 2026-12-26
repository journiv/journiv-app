# Personalization feature contract

Personalization is device-local theming over the existing shadcn tokens. It is
not the global visual contract; read DESIGN.md for that.

UserTheme stores versioned light/dark partial semantic colour maps plus optional
system/editor fonts, prose scale, and entry title size in localStorage. Radius
and arbitrary font variables are deliberately excluded. The structured map is
the expected shape for a future account-settings sync field.

Apply only parsed, allowlisted CSS declarations through the single user-theme
style element. The importer is lenient about CSS structure but strict about
allowed names and safe colour-function values; reject URLs, imports, unsafe
functions, unbalanced values, and font declarations. Export is the inverse and
keeps fonts as a comment. Phones don't offer the CSS box; a theme already added
there still applies and can be removed.

Accent is a light/dark brand plus brand-foreground pair, not one colour. The
picker clamps each theme to a contrast-safe band and rejects values it cannot
measure. Imported themes retain their own authored pairs.
The accent also fills the main button of every surface; a theme that sets only
`--primary` changes checkboxes, switches and badges, not buttons. Curated presets are
tested against background, card, and foreground in both modes.

System and editor font pickers are independent and use bundled fonts. Prose
scale changes prose only, and title size scales only the entry title and
untitled date heading via `--title-font-scale` (`data-title-size` on `html`),
never root rem sizing, which belongs to the phone's own text size
([`mobile-app.md`](mobile-app.md)). The dormant UI-feel experiment layer has no
mounted control; keep it isolated until deliberately removed.

## Known gaps

- Personalization does not sync across devices.
- The picker keeps a fixed brand foreground for some pale custom accents; full
  theme import is the supported escape hatch.

