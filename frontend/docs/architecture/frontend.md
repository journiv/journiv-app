# Frontend engineering contract

Read this only for implementation architecture, routing, API/state, testing, or
visual-verification work. It is not a visual design specification; use
[`../../DESIGN.md`](../../DESIGN.md) for that.

## Placement and composition

| Location | Owns |
| --- | --- |
| `src/styles/` | tokens, global roles, prose, font stacks, shared utilities |
| `src/components/ui/` | shadcn Base Vega primitives, kept close to upstream |
| `src/components/journiv/` | a product pattern shared by at least two features |
| `src/api/` | generated client, hand-written wrapper, auth, query keys/options |
| `src/app/` | router, query client, global light/dark theme |
| `src/platform/` | what differs inside the mobile app (`docs/features/mobile-app.md`) |
| `src/app/pwa/` | manifest shortcuts list, service-worker registration and update state (`docs/features/pwa.md`) |
| `src/app/offline/` | bounded offline read cache, offline-restricted mode (`docs/features/pwa.md`) |
| `src/app/i18n/` | interface languages, catalog loading, the stored choice (`docs/architecture/i18n.md`) |
| `src/locales/` | translation catalogs, one `.po` file per language (`docs/architecture/i18n.md`) |
| `src/features/<feature>/` | feature UI and scoped CSS |
| `src/lib/` | shared pure helpers and lookup logic |
| `src/test/` | Vitest setup and viewport helpers |

Use `cn` only in `components/ui/`, where Tailwind class precedence must merge.
Use the lightweight `cx` in Journiv product code. Keep generic registry
primitives compositional and close to Base Vega. A custom product wrapper needs
real behaviour, not a different border, radius, or hover colour. Build a
cross-feature component only after a second feature needs it.

Use scoped feature CSS for durable product layout driven by tokens. Tailwind is
appropriate for local one-off layout; do not mechanically rewrite working CSS
into utilities.

`src/styles/selection.css` is the one place a registry primitive's *palette* is
overridden rather than left close to upstream: Base Vega signals a selected
tab/toggle by swapping `--muted` / `--background` / `--input`, which Minimal
Neutral collapses to one value (invisible selection, worst in dark). It conforms
those states to DESIGN.md's accent selection role in a single unlayered
stylesheet so every current and future picker inherits it — do not re-patch this
per feature.

## Routing and responsive model

The router's route metadata, not pathname parsing, determines pane behaviour.
A detail route declares the existing route metadata; Settings declares its
existing settings metadata. Preserve the responsive route model and give each
pane one scroll owner. Global page-breakpoint, container-query, and adaptive
overlay rules are owned by [`DESIGN.md`](../../DESIGN.md); do not restate or
override them here. `useCompactViewport()` is reserved for the adaptive-overlay
primitive selection; feature code does not inspect viewport width to choose its
own layout. `usePhone()` is the one other reading: it selects the navigation, as
`DESIGN.md` ("Phones") describes.

### Tabs on phones

The browser has one history for the whole app, and the tabs share it.
[`tabs.ts`](../../src/app/router/tabs.ts) records which tab each history entry
belongs to: the first pages, Library and Settings always belong to one; readers
and filtered lists stay in the tab they were opened from. A page may name its tab
in the history state (`tab`), as the journal choice does. The record lives in
`sessionStorage` for a reload, and is dropped at sign-out.

- Opening a tab leads to its first page as it was left: its search, view, chosen
  journal and scroll position. It does not reopen an entry that was being read
  there; the browser's Back does.
- Tapping the current tab scrolls to the top. When already there, or on a second
  tap, it leads to the first page, and then clears its filters.
- A page's own Back button uses `goUp`, and the end of an editor uses `returnTo`.
  Both go back in the history rather than add to it, so lists keep their place
  and Back never leads into a finished editor.
- Android's Back closes what is open on top, then goes back inside the tab, then
  to the timeline, then leaves the app (`goBackOnPhone`).
- Every pane's scroller carries `scrollPane`, by which a tap on the tab finds it.

## API and server state

The generated OpenAPI client is the code-level API contract. Use its operations
through the existing client and TanStack Query options/keys. Invalidate or
update the established query keys after mutations; do not add a parallel fetch
or cache layer.

After a backend API contract change, restart the backend, run `npm run api:pull`,
ensure the committed one-line `openapi/openapi.json` is current, run
`npm run api:generate`, and commit the generated client with the specification.
Do not infer endpoints from Markdown.

`api:pull` must run against a **Plus-enabled** backend: `openapi/openapi.json`
includes the `/api/v1/plus/*`, `/pub/*` and `/api/v1/oembed` routes, whose
schemas come from the proprietary `app.plus.plus_features` binary that is not in
this repository. A core-only checkout's `app.openapi()` omits those routes and
must not be used to update the committed specification. Start a Plus-enabled
backend, run the standard `api:pull` workflow above, re-minify the specification,
run `api:generate`, and commit both the regenerated specification and client.

`tests/unit/test_openapi_snapshot.py` fails when the committed specification
differs from the backend. It ignores the version number and the Plus routes,
because CI does not have the Plus binary.

`ApiError` preserves HTTP status. Treat an unavailable request as unavailable,
not as proof that a resource was deleted. Keep user-visible errors human and
never silently discard a failed action.

## Testing and visual verification

`npm run verify` runs formatting, lint, the design guard, the translation
catalog check, types, Vitest, build, and generated-API drift checks. It does not run Playwright.

The design guard statically checks token discipline, raw colours, arbitrary
spacing/font sizes, custom properties, breakpoints, direct UUID use, source
links from `DESIGN.md`, and documented token facts. Keep its protections; token
facts remain in `DESIGN.md` so the guard can cross-check them against CSS.

For visual changes, inspect light and dark at 1440×900, 1024×768, and 390×844.
Reference captures are under `docs/design/reference/`; regenerate them only
when visuals changed. Read [`../../e2e/README.md`](../../e2e/README.md) before
creating or modifying Playwright tests.
