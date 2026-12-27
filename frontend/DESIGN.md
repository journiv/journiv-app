# Journiv design contract

This file defines Journiv's global visual and interaction design system. It is
the contract for every UI task, not an encyclopedia of feature behaviour. Read
[docs/README.md](docs/README.md) to discover relevant domain, feature, and
engineering contracts.

When this file and implementation disagree, investigate code and tests:
working behaviour is the fact, and stale documentation must be corrected in
the same change. Do not silently follow a stale rule or change product
behaviour only to make old prose true.

## Product character

Journiv is a private personal journal for writing today and enjoying rereading
months later. It should feel calm, personal, refined, quiet, trustworthy, and
content-first. It is not an enterprise dashboard, task manager, or generic
three-pane application.

Base Vega provides generic component construction and Minimal Neutral provides
the visual token language. Use existing primitives and tokens rather than
inventing colours, sizes, spacing, or radii.

## Principles

1. Keep generic controls close to the Base Vega registry. Change tokens before
   editing a Tailwind class in components/ui.
2. Product CSS expresses Journiv layout and behaviour, not a second control
   design system.
3. Interactive controls are identifiable at rest: a border, filled surface, or
   shadow-xs exists before hover.
4. Elevation describes a surface's role; it is not decoration.
5. Reading content is quiet; chrome is structured. Do not wrap journal prose in
   cards or dividers. Group related controls on management and overlay surfaces.
6. Never invent data the API did not return. Design honest loading, empty, and
   error states rather than leaving raw text in a pane.

## Tokens and typography

The semantic token source is
[src/styles/tokens.css](src/styles/tokens.css), mapped into Tailwind by
[src/styles/index.css](src/styles/index.css). Use stock semantic roles, never
raw colours in product styles. Primary is neutral. Dark mode is the .dark class
on html.

Journiv's blue is brand, used only for the one main button of a surface, the
focus ring, selected-item rail, the current tab, and navigational text links. It
is not a general accent for badges, switches, checkboxes, selected dates,
charts, hover states, or selected backgrounds: those stay neutral. User personalization may change the brand pair but must retain
readable light and dark foregrounds.

### The identity mark

The logo is a distinct thing from that accent. `BrandMark`
([src/components/journiv/BrandMark.tsx](src/components/journiv/BrandMark.tsx)) —
a Georgia-Italic `j` in an asymmetric rounded tile — is the product's fixed
identity: the tile is the literal hex `#405DE6` and the glyph is white, baked
into the SVG, and it stays that colour in dark mode and under every user
accent. `--brand` / `--brand-foreground` are the *customisable* UI accent and
must never colour the mark; equally the mark's raw hex must not appear anywhere
else. It sits in the sidebar next to the "Journiv" wordmark (which carries the
name, so the SVG is `aria-hidden`), and enlarged above the heading of the auth
pages (centred on the card, at the left edge on a phone), where it stands alone and takes an `aria-label` instead. The
same geometry ships pixel-identical everywhere the mark appears — favicon,
touch icon, and PWA install assets; see
[`docs/features/pwa.md`](docs/features/pwa.md) for that asset inventory and
how to regenerate it.

The only extra roles are line-strong, field-border, danger-surface, danger-border, success,
and theme-independent on-media values. They derive from semantic roles where
possible so imported themes flow through. Journal, mood, and entity colours are
API data and may be set at runtime; they are not stylesheet palette values.

`--field-border` is the edge of a control you type into or tick, and the track
of a switch that is off. It must reach 3:1 against every surface a form sits
on, in both themes and in imported ones, so it is mixed from `--foreground` and
`--background`. Don't use it for decoration: dividers and card edges stay
`--border`, and `--input` is a quiet fill.

Canonical token facts, checked by npm run lint:design:

- `--radius` 1rem. Use Base Vega's named derived radius scale rather than
  literal steps.
Spacing: 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64 as `--space-1` through
`--space-16`.
- `--bar-height` 52px.
- `--reader-measure` 68ch.
- `--tap-target` 44px.
- `--duration-fast` 110ms.
- `--duration-enter` 160ms.

DM Sans is the bundled system font. The reader font owns reading and editor
prose; no remote fonts. Use existing role classes in
[src/styles/base.css](src/styles/base.css) and semantic prose styles in
[src/styles/prose.css](src/styles/prose.css), not one-off px font sizes.

## Surfaces, shape, and elevation

Minimal Neutral's surfaces are intentionally distinct. In light mode, chrome
and content use subtle separation; in dark mode their order inverts. Preserve
that relationship rather than forcing light-mode hierarchy into dark mode.

| Role | Treatment |
| --- | --- |
| resting control | border, fill, or shadow-xs |
| grouped or detached surface | shadow-sm when separation is needed |
| popover or menu | shadow-md |
| dialog or drawer | shadow-lg |

The reader is content: prose has a measured column, no card, and no paragraph
dividers. Task-list items are the one exception to "no controls in reading
prose": they render an **inert** checkbox inside that same measured column and
nested lists indent within it — ticking happens in the editor, never the reader
([docs/features/editor.md](docs/features/editor.md) owns the list contract).
Timeline rows are content-side list rows. Management screens, dialogs, and
libraries are chrome: use a clear canvas, panels, fields, and grouping where
controls belong together. A `Card` is one tool for a grouped or
detached surface, not the default wrapper — reach for it when a group genuinely
needs to read as a separate raised object, not to fill space.

Do not put a card around a single ungrouped value, or add a card simply because
there is empty space. A row's hover shape matches its container: flush inside a
clipping panel, rounded within a gapped list.

### Settings and management surfaces

Settings is chrome, but it is not a dashboard. Its sections sit directly on one
plain pane surface — the same colour as the modal behind them. There is no
muted settings canvas and no raised per-section card; grouping is carried by an
`h2` heading, an optional one-line intro, the vertical rhythm, and a hairline
between adjacent sections. Do not wrap a settings section in `Card`. This
applies to every Settings screen (Profile, Security, Theme & time, Providers,
Users, Import, Export, Help, About) and is the pattern for other in-app
management panes unless that pane has a concrete reason to raise a surface.
`SettingsSection` / `SettingsRow`
([src/features/settings/SettingsSection.tsx](src/features/settings/SettingsSection.tsx))
own this composition; feature code fills them, it does not re-skin them.

- **Two measures, both left-anchored, never centred.** A *structural* measure
  (~690px) bounds headings, dividers, row structure, empty states and the
  footer rule, so the content fills the desktop pane without a wide right
  gutter. A tighter *field* measure (~480px) bounds a single input or select, so
  a lone control is not stretched to the structural width. Never give a control
  a fixed-width column wider than the control needs — that is what leaves a
  label on the far left and the control stranded against the right edge with a
  dead gutter between them. Wide table or list blocks opt out and take the whole
  pane.
- **Rows are stacked by default.** Label and help text sit *above* the control,
  hairline-separated from the next row
  ([settings.css](src/features/settings/settings.css)). An inline row (label
  left, control right) is only for a `Switch` or a short segmented control —
  `SettingsRow inline`. Below the desktop width its control stands at the edge
  and the whole row turns the switch. Stacked is the default, not a universal rule: data
  tables (Users, Import/Export history), the provider catalogue, and other
  specialised management content keep their own appropriate composition.
- **Hierarchy has a visible size step.** Section title ~`1.06rem`/`640`; row
  label `text-sm` medium at full `--foreground`; help text `text-xs`
  `--muted-foreground`. The three must be distinguishable at a glance — a label
  and its help must not look identical.
- **One primary Save, in a fixed action bar, only while something is unsaved.** A settings page with an editable
  form registers its Save through `useSettingsForm`
  ([src/features/settings/SettingsModal.tsx](src/features/settings/SettingsModal.tsx));
  the modal renders it in a fixed action bar that is a flex sibling of the
  scroll owner (never a sticky layer over it). There is no Cancel — Esc, ✕,
  backdrop and Back all dismiss and are guarded. A section's *own* settled
  actions (Connect, Start import, Register a license) stay in that section's
  footer, not in the page action bar.
- **One grammar across widths.** Desktop and compact look the same; compact
  simply drops the pane inset to 16px (`--space-4`) and runs primary buttons
  full-width — the action bar and section footers alike, a multi-button footer
  stacking with its primary last. No separate compact layout mode. The first
  page there is a list of grouped rows, the same ones the More tab has
  (`GroupedRows`), on the same canvas.

## States and actions

| State | Global treatment |
| --- | --- |
| resting | identifiable control at rest |
| hover | muted surface; content may lift |
| selected | accent plus a 3px brand rail and aria-current |
| focus-visible | existing native/product outline or upstream registry ring |
| disabled | opacity 0.55 and cursor not-allowed |
| loading | shape-matching Skeleton, or pane-level StatusView for empty/error — see "Navigation loading" |
| error | human message, pane-level StatusView, and retry where possible |

**Navigation loading.** Navigation loading must preserve the destination's
layout geometry. Do not replace application navigation with a centred activity
spinner when a destination skeleton or cached surface can be shown. Skeletons
represent initial content absence; background revalidation must not blank
already-usable content.

Code loading (the module is not downloaded yet) and data loading (the
component exists, the query has no data yet) are different problems with one
shared requirement: neither may change the pane's geometry. A route-level
Suspense fallback owns **geometry** — the pane element, its grid placement,
its surface and its bar. The feature owns its **data** skeleton. A route
fallback must not reproduce a feature's skeleton markup.

A skeleton waits `--delay-skeleton` before it shows (journiv.css): data that
arrives within a few frames replaces nothing, so a fast page change never
flashes a skeleton. Keep that delay on any new loading placeholder.

A centred spinner remains correct for a genuinely indeterminate in-place wait
(a running job, a media transcode), never for arriving at a screen.

**Retained content must stay truthful.** Never render one semantic scope's
data beneath another scope's title, controls or links merely to avoid a
skeleton. Keeping previous results is correct when the *same* subject is being
refined (a search term narrowing within one scope); it is wrong when the
subject itself changed (All moments -> a person, journal A -> journal B). A
skeleton during a genuine subject change is the honest answer.

**Background activity is its own state, not `loading` or `error`.** A process
that runs on its own and reports progress, such as Markdown Sync, reads as
neutral or ok with a count (a `StatusPill` or a caption like "Syncing · 12
queued"), because the screen stays usable while it runs. A run that failed and
was followed by a good one is history in a recent-runs table, not a pane-level
`StatusView`; `StatusView` is for a current error the viewer cannot get past.

Selection is never colour-only. Secondary row overflow actions may be hidden
only on fine hover pointers, must remain in the accessibility tree and tab
order, reveal on focus, stay visible while open, and have another route to the
same capability. A sole action is never hidden.

Use explicit Base Vega button variants. `default` is the main button, filled
with brand blue, and marks the one action that completes what someone does on
this surface: Done, Save, Create, Sign in. Never two on one surface.

- A sheet or dialog is a surface of its own, and so is the sidebar. Its New entry
  may stay blue beside a task in the pane.
- Where New entry floats over a phone's page, it is the one blue action there.
- A button that starts something in the header of a list, such as New journal or
  Add person, is `secondary` at every width. In an empty library list the one in
  the middle is `default`, because nothing else is.
- When a second step takes over, the first steps back: once an export is ready,
  Download is `default` and Create export is `outline`.
- Destructive is serious and tinted rather than another primary, and Cancel is
  quiet. Cancel and Done must not look identical.
- Hover and pressed mix the blue with the foreground, never with transparency, so
  the label stays above 4.5:1. `accent.test.ts` measures it for every accent. The
  focus ring stands clear of the button, because both are blue.

**An expensive-but-safe action is not destructive.** An action that destroys
nothing but is costly to run, such as Rebuild vault rewriting every note, is
`outline`, never `destructive`. The weight goes in the confirmation's text,
which states the cost plainly, not in a red button for an action that cannot
lose data. `AppConfirmDialog` still applies; only the trigger's variant and the
description differ from a delete.

A standalone secondary action that sits beneath a field or a block of body text
(not one of several buttons in a footer) takes `outline` or `secondary`, never
`ghost`: a lone ghost button under prose has no resting edge and reads as a
link that isn't one.

Use StatusView for pane-level empty or error state. A bare sentence, unfiltered
server error, or silent failed action is not acceptable. Loading skeletons
mirror the eventual layout.

Transient notifications (toast) report one-shot action outcomes that do not
invalidate the current screen — a download, a background command. An error that
prevents viewing or completing the current screen stays inline or pane-level
with StatusView, never a toast. Error toasts announce assertively (Base UI
Toast `priority: "high"`) and offer their retry as the toast action where the
action can be retried.

## Icons, motion, and accessibility

Use Lucide icons. Icon-only controls use IconButton with a label and a
44px target. Small visual controls can have a larger transparent target; flush
segmented controls grow their own target only on coarse pointers so hit areas
do not overlap.

Use the existing fast transition token for product hover and selected state.
Arriving on another screen cross-fades from the old screen to the new one over
`--duration-enter` (the View Transitions API, `app/router/pageTransition.ts`).
Only a change of screen animates — a new path, list mode or Map tab — never a
refinement of the same screen (a filter, a search term, the map camera, an
open reading panel), and never Back or Forward. Never fade a pane in from nothing: the screen must not be
blank, even for a frame, between two screens. Do not animate cards, rows,
skeletons or nested panes on arrival. Registry dialogs and drawers retain
upstream entry motion. Honour reduced motion globally; do not add decorative
animation.

- Every control has visible focus.
- Body text and new foreground/background pairs meet AA in both themes.
- One h1 and one main area exist per screen, at every width. If a Moment has no
  title, its date is the heading. A list's heading (`PaneHeading`) is the h1
  until an entry is open beside it, and then the entry's is.
- The page behind a modal is out of reach for screen readers and the keyboard.
  Base UI leaves anything with `aria-live` readable, and everything around it, so
  announce with `role="status"` instead.
- Photos, videos and recordings are named by `mediaDescription.ts`: the
  description someone wrote, else where and when it is from. A thumbnail beside a
  title or text stays silent, because the row already says more.
- Red text on a red tint uses `--danger-text`; `--destructive` is too weak there.
- Icon-only controls have labels and form controls have labels.
- Formatting toggles expose aria-pressed.
- Errors use role alert; loading regions use role status.
- Keyboard and assistive-technology review remain necessary even when automated
  checks pass.

## Responsive layout and overlays

The app has exactly two page-layout breakpoints:

| Width | Layout |
| --- | --- |
| over 1100px | persistent navigation, list, and page panes |
| 861–1100px | list and page; navigation moves to its drawer |
| 860px or less | one pane per screen; history navigates |

Phones are a separate question, answered in [Phones](#phones): they are always
in the 860px-or-less band, except the largest ones held sideways.

Components may reflow at their own documented container-query width. Do not add
page-shaped breakpoints or JS layout state. Every pane has one scroll owner;
PageBar is its flex sibling, not a sticky layer over scrolling content.

The shell is a four-row grid: an offline bar, the content row, an update bar,
and the phone's tab bar. Every pane that is a direct child of the shell must name `grid-row: 2`
(`.jv-shell__nav`, `.jv-shell__list`, `.jv-shell__page`, `.jv-library`); an
unplaced pane is auto-placed into the first row, collapses to its content height
and overlaps the navigation. `e2e/shell/pane-geometry.spec.ts` guards this at
the three canonical widths.
Above 1100px the navigation pane is user-resizable (200-400px, drag or arrow
keys on the separator) and collapses to a 60px icon rail via the header toggle
or by dragging under 160px. This is a width preference, not a page-layout
breakpoint; the choice is remembered in `localStorage` (`journiv.sidebar`).
Safe-area insets apply to drawers and scrolling-pane bottoms.

The one sanctioned reading of `window.visualViewport` is a control that must
clear the on-screen keyboard. There are two. The editor's compact formatting bar
([docs/features/editor.md](docs/features/editor.md)) writes the keyboard height
to a CSS variable and offsets a fixed-height bar. Every Drawer
([drawer.tsx](src/components/ui/drawer.tsx)) sits above the keyboard and scrolls
the focused field into view, through Base UI's `VirtualKeyboardProvider` and its
`--drawer-keyboard-inset`; while the visible screen is under 480px tall it is
marked `data-short`, which puts the sheet's actions in one row and hides its
description during typing. Neither holds React layout state. A new such case is a bounded exception, documented
in its feature contract, not a general licence to measure the viewport.

The shared `.jv-desktop-only` and `.jv-compact-only` helpers must remain in
unlayered [src/styles/util.css](src/styles/util.css): a layered visibility rule
loses to an unlayered feature `display` rule regardless of specificity.

Use a named container query when a component must fit a pane, dialog, or card:
the viewport can become narrower while that component becomes wider, so it is
the wrong measurement. Put the container on the box that owns the available
inline size, measure the rendered budget, and document the reason next to the
rule. The documented 860/1100 page bands remain the only page-layout widths;
the design guard requires any new component-level media-query width to be
explicitly allowed rather than introduced silently.

The interaction selects an overlay family; the 860px boundary selects its
presentation:

| Interaction | compact | regular |
| --- | --- | --- |
| substantial form | Drawer | Dialog |
| simple confirmation | Drawer | AlertDialog |
| command menu | Drawer action sheet | DropdownMenu |
| panel of controls behind one button | Drawer | Popover |
| short anchored picker or explanation | Popover | Popover |
| routed application surface | route-specific | route-specific |

Use AppAdaptiveDialog, AppConfirmDialog, AppAdaptiveMenu, and AppAdaptivePopover
for the first four rows. Feature code does not choose their branch. State lives above the
adaptive primitive, only one branch mounts, the body is the scroll owner, and
form actions live in the fixed footer. Do not autofocus a compact-sheet text
field; use the existing overlay autofocus helper.

Dismissible is presentation behaviour, not dirty-state policy. Callers own
unsaved-change prompts and cleanup. Typed or multi-step destructive flows are
forms and use AppAdaptiveDialog, not simple confirmation. Settings and shell navigation are documented routed-shell
exceptions in their feature contract.

### Phones

A phone is a screen at most 600px wide, or one held sideways: at most 960px
wide, at most 480px tall, and touched. `usePhone()` in
[usePhone.ts](src/lib/usePhone.ts) is the only place that says so; CSS for a
phone keys off what the tab bar sets on `<html>` (`data-tab-bar`,
`data-tab-page`), and only the rail repeats a media query. It decides which
navigation exists, never how a pane is laid out.

On a phone a tab bar (`TabBar`) takes the place of the sidebar, in the browser
and in the apps: Timeline, Journals, Insights and More, with their labels always
showing, and a New entry button above it. Wider screens keep the sidebar.
Something added to `AppSidebar` also needs a row in `MorePage`, unless one of
the other tabs leads to it.

- The bar stays on every list and in the reader. It is absent in the editor
  (`tabBar: "hidden"` on the route), under the photo viewer, and while the
  on-screen keyboard is open. It is a row of the grid, never a layer, so it
  covers nothing. New entry does lie over the list, so lists end with
  `--pane-end-space`.
- A tab's first page has a large title and no PageBar. Every page further in has
  a PageBar that starts with a Back button. `NavigationButton` draws the right
  one of the two, or the menu on a tablet.
- The list views share one row (`PhoneListHeader`): the title, which opens the
  choice of journal, then search, then the raised view switch. The last two wrap
  to a second row when the title needs the width.
- More and the first page of Settings are built from the same rounded groups of
  rows: [GroupedRows.tsx](src/components/journiv/GroupedRows.tsx). Settings has
  one way out of every page, the Back arrow. It does what the iPhone's swipe and
  Android's Back do, and there is no close button beside it.
- Held sideways, the bar becomes a rail at the left, because height is scarce.
- iPhone and browser: the current tab is brand coloured, New entry is round.
  Android: a tinted bar, a pill behind the current icon, a rounded-square
  button. Nothing else differs.

A dot marks a waiting invitation, on the Journals tab and on the row it is
about. The tab's accessible name says the number.

### Touch

- Hover styles go inside `@media (hover: hover)`: a touched element keeps
  `:hover` until something else is touched. `npm run lint:design` checks our
  CSS, and Tailwind's `hover:` does it by itself.
- [touch.css](src/styles/touch.css) gives every link and button a short pressed
  state: rows fill with `--accent`, everything else dims. Don't add one per
  feature; add a new kind of row to its list.
- Where the pointer is a finger, every control answers in an area of at least
  `--tap-target`, larger than it looks. Shared buttons, toggles, tabs and
  switches have it already; `.jv-hit` gives it to anything else without an
  `::after` of its own. Fields are really that tall. Neighbours need 44px
  between their centres, or one takes part of the other's area.

## Global component rules

Use Base Vega compositions for generic arrangements: Card for a group that must
read as a raised, separate object, Field for labelled input/help/error, Item for
a structured row, RadioGroup or ToggleGroup for exclusive choices, Empty through
StatusView, ButtonGroup for related actions, and Table for tabular data. This
does not prohibit Journiv's own page structures; it prevents rebuilding a
generic primitive with a div and bespoke CSS. A titled group is not
automatically a `Card` — on the Settings surface it is a heading plus a hairline
(see "Settings and management surfaces").

The durable allowed divergences are bundled DM Sans; the documented readable
muted foreground and brand focus ring; `default` buttons in brand blue;
NativeSelect; IconButton's accessible target; coarse-pointer view-switch
growth; visually hidden native radios where a swatch or icon is the value;
selection as surface plus rail plus aria-current; documented Journiv extra
roles; non-themeable radius; and the Atlas map canvas. Any new divergence needs
a concrete product reason and belongs here, not as a feature-local visual fork.

The **Atlas map canvas** (MapLibre GL, at `/atlas`) is not a Base Vega
primitive, because no primitive draws a pannable clustered basemap. The rules
that ship with it: every control over the map is still a Base Vega
`IconButton` / `Button` / `ButtonGroup` / `NativeSelect`, except MapLibre's own
zoom and attribution controls, which `atlas.css` conforms to tokens; the
basemap's colours belong to the provider's style, with a fixed dark palette when
no dark style is configured; markers follow the states table
(resting carries border, fill and shadow; selection is accent plus rail plus
`aria-current`); and brand blue never colours a marker. Atlas owns the feature
contract ([docs/features/atlas.md](docs/features/atlas.md)).

## Data visualization

Charts render through the Base Vega `Chart` primitive
([src/components/ui/chart.tsx](src/components/ui/chart.tsx)), which wraps
Recharts. Recharts is the drawing implementation only: a chart's colours come
from `--chart-1…5` (single series) or existing semantic roles (categorical
series) via the `ChartConfig` `color` field, never raw values; axes, grid and
tooltip inherit the primitive's token wiring; and every chart ships an
equivalent visually-hidden table or text summary. Keep chart code
feature-local until a second feature needs the same mark. The small tokened
SVG marks in the Library workspace
([src/features/library/tagCharts.tsx](src/features/library/tagCharts.tsx))
remain valid for a one- or two-mark aside where a full chart would be
overweight. Insights owns the feature contract for the analytics surface
([docs/features/insights.md](docs/features/insights.md)). The Atlas map is a
spatial view, not a chart — its canvas is covered above under allowed
divergences ([docs/features/atlas.md](docs/features/atlas.md)).

## Verification

Run npm run verify for frontend changes. The design guard is static: it checks
source-level design discipline, real token consumption, allowed breakpoints,
links from this document, and the token facts above. It does not prove rendered
contrast or layout. For visual work, inspect 1440, 1024, and 390 in both
themes; the E2E and reference-capture workflow is documented in
[e2e/README.md](e2e/README.md) and
[docs/architecture/frontend.md](docs/architecture/frontend.md).
