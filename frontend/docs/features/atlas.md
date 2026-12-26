# Atlas (Map) feature contract

Atlas is a spatial read-only view of located Moments: a full-bleed clustered
**Map**, a **Places** list of the locations a person returns to, and a **Place
detail** view. Like Insights it is a way of *looking at* your own writing, not a
Library entity to manage. It is a Journiv **Plus** surface — a non-Plus instance
still routes to `/atlas` and shows a locked preview.

## Placement

- Routes `/atlas` and `/atlas/places/$placeKey`, children of the protected
  route. `/atlas` renders as one component with no `Workspace` / detail pane; it
  spans the shell's two content columns (the same wide canvas Insights uses) and
  the map fills a full-bleed body. `PageBar` is the **compact-only** navigation
  sibling above it (`jv-page-bar--compact-only`).
- The sidebar and the More tab show Map only when `plus.isSupporter`. A link or a
  bookmark to `/atlas` still opens and explains.
- Sidebar entry `MapNavItem` lives in the **Views** group, after Insights, as a
  standalone `<Link to="/atlas" search={{ tab: "map" }}>` with the `MapPin`
  icon and label "Map" — a plain link, because its `{ tab, journal, from, to,
  c, sel }` search does not match the timeline `NavItem` contract.
- Compact widths get the single pane; the peek list is a bottom sheet and the
  reading panel covers the map area (see Map tab).
- Reading a Moment from the map opens the **`AtlasReaderPanel`** in place — a
  docked column beside the map on a wide screen, a full cover at ≤860px — so the
  map's camera, filters and peek survive. It is not a route change and never
  the three-pane timeline; "Open in timeline" inside the panel is the escape
  hatch to the full Reader (`/timeline/$momentId`), which owns editing,
  deleting and URL-driven media state.

## URL state

`validateAtlasSearch` (`src/features/atlas/atlasSearch.ts`) owns `/atlas`:

| Param | Values | Default | Meaning |
| --- | --- | --- | --- |
| `tab` | `map` \| `places` | `map` | Which view is shown. |
| `journal` | journal id (≤64 chars) | – | Scopes points, places, and every place-detail page. |
| `from` / `to` | `YYYY-MM-DD` | – | Inclusive range on the Moment's **local** date. |
| `c` | `"<lat>,<lng>,<zoom>"` | – | Map camera. Opaque; parse with `parseCamera`. Written `replace`-nav on `moveend`, rounded so a few-pixel pan does not spam history. |
| `sel` | Moment UUID | – | Opens `AtlasReaderPanel` for that Moment (a deep link opens it with no list context). |

`validatePlaceDetailSearch` keeps only `{ journal, from, to }` for
`/atlas/places/$placeKey`, so the server re-resolves the opaque key against the
**same** candidate set the list was built from, and pagination carries the same
scope.

What is deliberately **not** in the URL: the transient cluster-peek state.
Supercluster cluster ids are not stable across zoom, so a cluster peek is local
component state; only a single-Moment peek (`sel`) is deep-linkable.

`atlasFilters({ journal, from, to })` maps the search to the server payload
`{ journal_id, start_date, end_date }`.

## Plus gating

`AtlasPage` and `AtlasPlaceDetailPage` gate on `usePlusCapability()`:

- `plus.loading` → skeleton under the compact page bar.
- `plus.failed` → an error with a retry; the license state is unknown.
- `!plus.isSupporter` → `AtlasLocked`, mirroring the Tag-analytics locked pattern
  (docs/features/library.md):
  - `plus.available && !isSupporter` → upsell over a static sample map, with a
    "Learn about Plus" link to `plus.upgradeUrl`.
  - `!plus.available` → "The map isn’t available on this server", why, and no
    call to action.
  - Without `plus.canOffer` (App Store and Google Play builds) → the same title,
    without mentioning Plus
    ([`mobile-app.md`](mobile-app.md)).
- Supporter / Believer → the real surface.

The gate is defence-in-depth only. Authorisation is enforced server-side by the
compiled Plus module: every Atlas handler depends on `require_paid_plus`
(`verify_plus_license` then assert `tier ∈ {supporter, believer}`), so a `member`
license gets `403 plus_tier_required`. A `403` or `503` reaching the client
(`isPlusLocked`) falls back to the same locked messaging.

## Backend contract — `/api/v1/plus/atlas/*`

All Atlas computation lives in the compiled `journiv-plus-features` module
(`app/plus/router.py`, `app/plus/features/_atlas_plus.py`), never in core. The
compiled module makes **no outbound Internet requests**. Endpoints are reached
through the Plus Smart Gateway (inline or proxy mode) at `/api/v1/plus/atlas/*`.

| Endpoint | Query | Returns |
| --- | --- | --- |
| `GET /plus/atlas/map` | `journal_id`, `start_date`, `end_date` | `{ generated_at, truncated, points[] }` — one fetch for the whole filtered set. |
| `GET /plus/atlas/places` | same | `{ generated_at, named[], unnamed[] }`. |
| `GET /plus/atlas/places/{place_key}` | same **plus** `cursor_logged_at_utc`, `cursor_id`, `limit` (1–200) | `{ place, moments[], next_cursor_logged_at_utc?, next_cursor_id? }`. `ValueError` → `404`. |

Contract notes the frontend relies on:

- **Moment-first.** Located Moments with no Entry (quick-log, media-only,
  coordinate-only) are included; there is no blanket Entry/draft exclusion.
- **Named-place identity** is `name` + normalized `street` + a ~150 m coordinate
  disambiguator when there is no street, so same-named POIs in one locality do
  not collapse. A place on a cell edge is not split by GPS jitter: each cell
  joins the busiest touching cell of the same name, without chaining a row of
  cells into one place. Unnamed buckets (~1.1 km) are joined the same way. Keys are opaque and versioned: `p1_<hash>` (named),
  `u1_<hash>` (unnamed bucket). Treat them as opaque.
- **Names are shortened server-side.** The geocoder stores a full address as the
  name ("Eiffel Tower, 5, Avenue Anatole France, …, France"). When a name ends in
  the location's own country, Atlas uses its first part, or the house number and
  street. Any other name is shown as written. Coordinates saved as a name (the
  address lookup failed) count as unnamed.
- **Unnamed locations** are coordinate-only Moments with no usable name. They are
  always on the Map. In Places they are deterministic stable proximity buckets in
  a separate section, each labelled with a rounded coordinate
  (`Near 38.74, -9.19`). No reverse geocoding, no invented names.
- **Two media counts, never conflated**: `media_item_count` (total media) and
  `moments_with_media_count`.
- **Representative media** is chosen from the most recent Moment by
  `logged_at_utc`, and only from items the thumbnail batch-sign endpoint will
  actually serve: a `completed` image/video that is either local with a
  generated `thumbnail_path`, or Immich (link-only needs no local thumbnail; a
  copy-mode item does). A Moment whose media is not yet signable has
  `representative_media_id: null` and shows the count marker rather than a
  broken tile. The id is signed through the ordinary batch-sign pipeline
  (below).
- `truncated: true` means the point set hit `ATLAS_MAX_POINTS` (env-tunable,
  default 20000). The newest are kept, and the Map shows a dismissible notice
  that asks for a journal or date range.
- **Places / Place detail fail loudly rather than partially.** They aggregate
  every located Moment for the filters in memory, bounded by
  `ATLAS_MAX_AGGREGATION_ROWS` (env-tunable, default 50000). Beyond that the API
  answers `413` with `error: "atlas_filter_too_broad"` instead of a truncated
  (wrong) list. The client shows "Too many places to list at once" with no Retry
  (`atlasErrors.ts` `isFilterTooBroad`); narrowing the journal / date filter is
  the only fix. The Map is unaffected (it truncates with a flag instead).

## Query layer

`src/api/query/` — keys nested under the moments family
(`["moments","atlas",…]`), `normalizeAtlasFilters` for a stable key:

- `atlasPointsQuery(filters)` — the Map. Changing filters changes the key →
  refetch. **Pan/zoom never refetch.**
- `atlasPlacesQuery(filters)` — the Places list.
- `atlasPlaceDetailInfiniteQuery(placeKey, filters)` — `infiniteQueryOptions`,
  keyset cursor `{ cursor_logged_at_utc, cursor_id }`, `retry: retryTransient`
  (no retry on 4xx).

## Map tab

- **Rendering.** `MapGL` (`src/components/ui/map.tsx`) wraps `maplibre-gl` v6
  (no default export — `import * as maplibregl`; lazy chunk ≈ 990 kB raw /
  262 kB gz, so every component that imports it is `lazy()`: `AtlasMap`,
  `AtlasPlacesMap` and `AtlasMiniMap`. A static import from a page component
  would send it to people who only see the locked state). `AtlasMarkers` feeds points into one
  GeoJSON source with `cluster: true, clusterRadius: 60` and
  renders **HTML markers** (not GL circle/symbol layers), reconciled against
  `querySourceFeatures` on `sourcedata`/`moveend`/`idle`. `idle` matters: while
  a zoom settles the query still returns the previous zoom's clusters, and only
  that last pass removes their markers.
- **Clustering reaches the map's deepest zoom** (`ATLAS_MAX_ZOOM`). Moments
  logged at exactly the same spot never separate; past the last clustered zoom
  they would stack as pins of which only the top one can be clicked.
- **`MapGL` lifecycle.** The map is created once its container has a size, so a
  pane hidden by CSS downloads nothing. Children mount on `style.load`, not
  `load`, so a slow tile server does not hold back the markers. If the style
  itself cannot load, the map carries on with a blank background
  (`onStyleError` shows a notice); without WebGL it renders `unsupported`.
- **A new map fades in once, finished.** Its canvas is hidden over the muted
  surface (`data-revealed="false"`, atlas.css) until the first `idle` after the
  first `style.load`, or `REVEAL_WAIT_MS` (600 ms) at most, then fades in.
  Without this a dark-mode map showed the light style for a few frames before
  `darkenBasemap` and the tiles caught up. Markers are not on the canvas and
  show as soon as they mount.
- **Map and Places stay mounted.** `AtlasPage` keeps each tab mounted once it
  has been opened and hides the other (`.jv-atlas__view[hidden]`), so switching
  tabs does not build a new map. A hidden tab keeps the search it last showed,
  so it neither refetches nor fits its markers while out of sight; it catches
  up when it is shown again. Leaving `/atlas` unmounts both.
- **Three non-obvious requirements**:
  - `MapGL` sets `position: absolute; inset: 0` on the map container **inline**,
    not via a class. maplibre-gl.css adds `.maplibregl-map { position: relative }`
    to that element; a single-class feature rule ties with it and loses on load
    order, collapsing the container to height 0.
  - `AtlasMarkers` adds a zero-size, transparent `circle` layer
    (`atlas-points-anchor`) bound to the source. maplibre only builds a
    source's tiles when a layer consumes it; without the anchor,
    `querySourceFeatures` is always empty and no marker renders.
  - Marker hover and active states never use `transform` or `scale`. maplibre
    positions the element with `transform`: a transition on it makes markers
    trail the map, and `scale` multiplies the offset, which moves the marker out
    from under the pointer. Hover is a halo, selection an outline.
- **Markers** (`src/features/atlas/atlas.css`, global states table):
  - cluster → `.jv-map-cluster`: `--card` fill, `--line-strong` border,
    `shadow-md`, tabular count. ~40–76px, stepped by count in `paintCluster`
    (`36 + log10(count)·18`). **No brand blue.** When a moment in the group has
    a photo, the newest one (`cover`, reduced by `clusterProperties`) replaces
    the circle as a 52px tile with the count in a corner badge.
  - unclustered, no media → `.jv-map-pin` — a 20px `--muted-foreground` dot.
  - unclustered, single Moment with media → `.jv-map-pin--media`. A 20px dot
    until its batch-signed thumbnail of `representative_media_id` arrives, then
    `paintThumb` adds `has-photo` and it becomes a **48px photo chip**
    (`--radius-md`, `background-size: cover`). Falls back to the dot if signing
    fails, as a cluster falls back to its circle.
  - selected → a `--brand` border and outline.
- **Interactions.**
  - cluster tap → `getClusterExpansionZoom` → `easeTo` (`jumpTo` under
    `prefers-reduced-motion`), decided by `clusterClick`. Clusters are built per
    whole zoom level, so the split can be a fraction of a level away; the map
    then still zooms, by at least one level. A cluster that only splits past
    zoom 17 is one spot → open the **peek list** with all its moments, newest
    first, 50 rows at a time (`sel` stays empty).
  - lone pin tap → straight to the **reading panel**; pushes `sel=<momentId>`.
  - a **user-driven** `moveend` → writes `c=lat,lng,zoom` (`replace`): a
    gesture (`event.originalEvent` set) or a cluster tap's zoom (event data
    `USER_MOVE`). The map's own moves (`fitBounds`) are ignored, so they don't
    race the first-load fit.
  - browser **Back / Forward** → the map jumps to the URL's `c`, and is not
    fitted even if the filters changed too. Other changes of
    `c` are the map's own writes and are not applied.
  - a **filter change** closes the panel and drops the peek list.
  - first load with data and no `c` → `fitBounds` to the point bounds. A later
    filter change moves the camera only when no matching moment is in view.
- **Peek → panel flow** (`AtlasMap` state machine):
  - `peek: AtlasPoint[] | null` is the cluster's context set (2+ only); `sel`
    drives the panel. `AtlasPeek` shows while `peek && !sel`; `AtlasReaderPanel`
    while `sel`.
  - A peek row → `openReader(id, push)` (a history push, so Back returns to the
    list). The panel's `siblings` come from `peek`, feeding the ‹ › stepper
    (`replace`-nav, no history per step).
  - Panel Back → drop `sel`: the list reappears if `peek` is still set (a
    cluster), else the bare map; a lone-pin `peek` is cleared so there is no
    orphan one-row list.
  - `AtlasPeek` (`AppAdaptiveDialog`) is a bottom sheet ≤860px / centred card
    above; rows are `<button>`s, not links.
- **Filter control** (`AtlasFilterBar`): journal `NativeSelect` + a date-range
  preset `NativeSelect` (all / this year / 12 mo / 30 d; a custom range only shows when it
  came from the URL), writing the
  URL `replace`. The Map/Places switch (`AtlasViewSwitch`) is a `ButtonGroup` of
  two `<Link>`s with `aria-current` in the header.
- **Attribution.** MapLibre `AttributionControl`, kept visible, quiet, bottom
  right. `NavigationControl` only when the map is `interactive`.

## Places tab

`AtlasPlacesView` — `atlasPlacesQuery(atlasFilters(search))`, a **`list │ map`
split** inside `.jv-atlas__body` (the same shell shape as the reader panel):

- **List pane** (`clamp(22rem, 34vw, 32rem)`, the scroll owner):
  - **named** rows: a `lg` `AtlasThumb`, label, `placeSubtitle` (`street ·
    locality · admin_area · country`, without blanks or repeats), then a meta
    line with `momentCount` + `formatDateRange`. Rows are
    divided by hairlines, not gaps.
  - a `<section aria-label="Unnamed locations">` with a `jv-section-title`
    heading, then the buckets (`approx_label`, counts, range).
  - each row is a `<li>` holding two links: `.jv-atlas-place-row__main` →
    `/atlas/places/$placeKey` (carrying `{ journal, from, to }`), and a
    `.jv-atlas-place-row__tomap` (revealed on hover, always shown on touch) → the **Map tab centred on that
    place** (`tab=map` + `c=<centroid>@z14`, `replace`).
- **Map pane** (`AtlasPlacesMap`): a shared `MapGL` with one HTML marker per
  centroid — named places as a 44px photo tile or a count circle, unnamed
  buckets as dashed rings. `fitBounds` to all places first, then only when a
  filter leaves none in view.
- **Cross-highlight**: `activeKey` state. A list-row `mouseenter` / `focus`
  rings its marker; a marker `mouseenter` sets `activeKey` and the row
  (never a hovered row itself) is `scrollIntoView({ block: "nearest" })` + tinted; a marker click opens the
  Place detail (same as the row).
- **Sort** — a `ButtonGroup` segmented control (Most / Recent / A–Z),
  `aria-pressed`, client-side only (not in the URL).
- **≤ 860px**: the map pane is `display: none`; the list goes full width.

The theme-correct basemap wiring (`styleUrl` + `onStyleLoad` + `mapRef`, incl.
the light↔dark toggle reload) is shared by the Map tab and this map via
`useAtlasBasemap()` in `mapStyle.ts`.

The pure label/date/count helpers are `src/features/atlas/placeFields.ts`
(`isNamedPlace`, `placeTitle`, `placeSubtitle`, `formatDateRange`,
`momentAndMediaCounts`).

## Place detail — `/atlas/places/$placeKey`

`AtlasPlaceDetailPage` — `atlasPlaceDetailInfiniteQuery(placeKey,
atlasFilters(search))`, `enabled: plus.isSupporter`:

- back `<Link>` to `/atlas?tab=places` preserving the scope;
- a non-interactive `AtlasMiniMap` (`MapGL interactive={false}`, lazy) centred on
  the place centroid with one marker;
- `placeTitle` h1, `placeSubtitle` (named only), then a meta line of
  `momentAndMediaCounts` + `formatDateRange`;
- a chronological (newest first) list of Moment rows — date/time in the Moment's
  zone (`src/lib/datetime.ts`), `AtlasThumb size="md"` when the row has media,
  title → lead → "No writing yet" — each a `<Link to="/timeline/$momentId">`;
- an `IntersectionObserver` sentinel plus an explicit "Load more" button.

States: skeletons while loading; `isPlusLocked` → locked message; `404` →
"That place isn't here" with a back link; other errors → retry. A later page that
fails keeps the loaded moments; only its button retries it. A `413` is the
exception: a retry cannot work, so it shows the narrowing message.

## Reading panel — `AtlasReaderPanel`

Reading a Moment from the map happens **in place**, not via a route change, so
the map context is never lost. `AtlasReaderPanel` is a `<aside>` rendered as a
flex sibling of `.jv-atlas__map` inside `.jv-atlas__body`:

- **> 860px** — a docked column, `flex: 0 0 min(33rem, 40vw)` (narrower at
  ≤1100px). The map takes the rest and stays interactive; `MapGL`'s
  `ResizeObserver` re-fits it as the panel mounts/unmounts.
- **≤ 860px** — `position: absolute; inset: 0` over the map area, with a Back
  control. The covered map is `visibility: hidden`, so the keyboard cannot reach
  it, and keeps its size.

The presentation switch is **pure CSS at the allowed breakpoints** — no
viewport check in feature code (DESIGN.md). It is not a modal on wide screens;
`AtlasReaderPanel` moves focus to itself on open (`tabIndex={-1}` + `aria-label`)
and listens on `document` for `Escape` (→ Back) and `←/→` (→ sibling step). The
listener runs in the capture phase so one Escape closes an open media viewer and
not the panel too; arrows only step while focus is on the panel or nowhere, so
the map, the filters and media players keep their own keys.

Contents: a bar with the contextual Back control (`"Back to list"` when a peek
is open, else `"Back to map"`), a `JournalBadge`, the ‹ N/M › sibling stepper
(only for a 2+ peek), and an "Open in timeline" `<Link>`; then the entry —
`EntryHeader` / `PromptBanner` / `MomentMediaGallery` / `QuillReader` /
`MomentChips` (`scopeLinks={false}` — chip links would leave the map) plus a
local-state `MediaViewer`. `QuillReader` is gated behind `!entry.isLoading` (a
body skeleton shows meanwhile), like the timeline Reader — Quill initialises its
content once on mount, so mounting it before `content_delta` arrives leaves the
body permanently blank. It reuses the timeline Reader's *queries*
(`momentQuery` / `entryQuery` / `promptQuery` / `useMomentMedia`) so the cache
is shared, but **not** its route machinery: edit, delete and URL-driven
media state stay in `/timeline/$momentId`, reached by "Open in timeline". It
also imports `reader.css` for the reused note / invitation treatments.

## Thumbnails

`useSignedThumbnails` — a per-view cache over `POST /media/batch-sign`
(`api.batchSignMedia`, `variant: "thumbnail"`, ≤100 ids/request):

- `ensure(ids)` de-duplicates in-flight and still-valid entries, batches, and
  re-signs 30 s before expiry; a failed request leaves those ids unsigned (the
  row / marker shows its fallback) and is retried on the next call. An id the
  server answers without a URL waits 60 s, because the map asks after every pan.
- `get(id)` returns a still-valid URL or `undefined`.
- Only what is **on screen / expanded** is signed — pins in view
  (`AtlasMarkers` reports them through `onVisibleMedia`), the shown peek rows and
  the Places / Place-detail rows — never the whole point set.

This path already handles local and Immich/external media, so the frontend does
not special-case the provider.

## Basemap and provider config

The **browser** fetches the MapLibre style, vector tiles, glyphs and sprites
**directly** from the configured provider. There is no core map-tile proxy or
cache. Core adds only:

- `MAP_STYLE_URL` (+ optional `MAP_STYLE_URL_DARK`) settings, default
  `https://tiles.openfreemap.org/styles/liberty`, surfaced on
  `/instance/config` as `map_style_url` / `map_style_url_dark`;
- a matching CSP `connect-src` / `img-src` origin derived from those URLs
  (`app/core/csp_config.py`). A style whose tiles or glyphs live on
  another origin is not supported: there is no setting to add one.

The provider therefore sees each visitor's IP address, the areas they view, and
the instance's own origin (`Referer` / `Origin`). It never receives journal
content or marker positions as data. `env.template` says so; keep it in the
release notes and the website docs too.

`useMapStyle(isDark)` returns `{ url, needsDarkFallback }`: it uses
`map_style_url_dark` when configured, otherwise flags `darkenBasemap(map, true)`
— a generic layer walker that recolours every layer by `layer.type`
(background / fill / fill-extrusion / line / symbol, water detected on id +
`source-layer`) to a cool slate, and knocks `raster` / `hillshade` relief right
down so it doesn't wash the dark land pale. It covers the whole `liberty` style
and is a no-op on an unrecognised provider style. `useIsDark` tracks the `.dark`
class and `prefers-color-scheme`. When the theme toggles and both themes share
one style URL (the common case), `MapGL` never re-fires `onStyleLoad`, so
`AtlasMap` re-themes imperatively from a `mapRef` effect: `darkenBasemap` on
light→dark, `setStyle(url, { diff: false })` to restore pristine colours on
dark→light. No `pmtiles://` in v1.

**Tile worker.** maplibre-gl v6's ESM build resolves its tile-parsing worker
from a computed `new URL('./maplibre-gl-worker.mjs', import.meta.url)` that a
bundler cannot see, so in a built app the worker asset is never emitted and the
map paints only the basemap `background` layer — no tiles, glyphs or labels,
usually with no error. `src/components/ui/map.tsx` fixes this by importing the
worker with Vite's `?worker&url` and calling `maplibregl.setWorkerUrl(...)` once
at module load, before any map is constructed; `vite.config.ts` sets
`worker.format: "es"` so the pool builds it as a module worker. Re-check this on
any maplibre-gl major upgrade.

## Loading, empty, error

- Map: a skeleton veil while `atlasPoints` loads; `StatusView` "No located
  moments yet" when the set is empty, or "No moments match" under the still
  usable filter bar when filters are active; a retry on data error and a quiet toast on
  tile-load error (`map.on("error")`).
- Places / Place detail: shape-matching `Skeleton` while loading; "No places
  yet" / "That place isn't here" empty states; `StatusView` (tone `danger`,
  retry) on error; the locked message on `isPlusLocked`.
- Route chunk: `/atlas` and `/atlas/places/$placeKey` are `lazyRouteComponent`
  routes (so `<Link>` hover preloads them) whose Suspense fallback is
  `WorkspacePaneFallback` — geometry only, per DESIGN.md "Navigation loading".
  `.jv-atlas` names `grid-row: 2` (the shell's offline/update bars own rows 1
  and 3). Arriving on it cross-fades like any page change
  (`app/router/pageTransition.ts`).
  Atlas queries never retain previous filters' data (`placeholderData` is
  unset), so a filter change shows the skeleton rather than another scope's
  points. Atlas needs the network and is outside the offline-restricted
  whitelist (docs/features/pwa.md), so it redirects to the cached timeline.

## Design-system note

The MapLibre GL canvas is a documented allowed divergence (DESIGN.md) — it is
not a Base Vega primitive. Every **control** over the map is still a Base Vega
`IconButton` / `Button` / `ButtonGroup` / `NativeSelect`, except MapLibre's own
zoom and attribution controls; basemap colours belong to the provider's style,
with a fixed dark palette as the fallback; markers follow the global states table; brand blue
never colours a marker. Feature CSS is scoped to `src/features/atlas/atlas.css`
and uses only the allowed breakpoints.

## Known gaps

- **E2E depends on a Plus-licensing fixture that does not exist yet.** The
  `e2e/` harness provisions authenticated non-Plus workers only, so
  `e2e/atlas/atlas.smoke.spec.ts` covers the locked state and route
  registration. The licensed Map → peek → Reader and Places → detail → Reader
  journeys, and the light/dark visual pass at 1440 / 1024 / 390, are blocked on
  a supporter-tier worker fixture (and a `data.moment` option for location).
- No date picker: past years can only be reached through a `from` / `to` link.
- Deep-linking `?sel=` while the points query is failing shows the map error
  without the panel (the panel is skipped in `AtlasMap`'s error return).
- `locationLabel` (`src/components/journiv/MomentMeta.tsx`) was **not** lifted to
  `src/lib/` — Atlas takes all place labels from the compiled backend
  (`placeFields.ts` operates on `AtlasPlace` / `AtlasUnnamedBucket`, not
  `MomentResponse`), so there is no shared call site to justify the move.
