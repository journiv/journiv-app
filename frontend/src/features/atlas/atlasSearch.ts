/**
 * URL state for the Atlas (Map) surface.
 *
 * Everything the surface needs to restore itself on back/forward, reload or a
 * shared link lives in the route search: the active tab, the journal + date
 * filters, the map camera (`c`) and a deep-linked single-Moment peek (`sel`).
 * The camera is written `replace`-nav on `moveend`; the transient cluster-peek
 * state is deliberately NOT here (Supercluster cluster ids are not stable).
 * See docs/features/atlas.md.
 */
export type AtlasTab = "map" | "places";

export type AtlasSearch = {
  tab: AtlasTab;
  /** Journal id — scopes points, places and every place-detail page. */
  journal?: string;
  /** Inclusive date range on the Moment's local date, ISO `YYYY-MM-DD`. */
  from?: string;
  to?: string;
  /** Map camera, `"<lat>,<lng>,<zoom>"`. Opaque in the URL; parse with
   *  {@link parseCamera}. */
  c?: string;
  /** A Moment id — opens its single-item peek without leaving the map. */
  sel?: string;
};

export type AtlasCamera = { lat: number; lng: number; zoom: number };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMERA = /^-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?,\d{1,2}(?:\.\d+)?$/;

/** A loose id from the URL — matched against a cached journal id, never a
 *  storage key. Length-capped so a junk link cannot bloat state. */
const asId = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 64
    ? value
    : undefined;

const asDate = (value: unknown): string | undefined =>
  typeof value === "string" && ISO_DATE.test(value) ? value : undefined;

/** TanStack Router `validateSearch` for `/atlas`. */
export function validateAtlasSearch(
  search: Record<string, unknown>,
): AtlasSearch {
  return {
    tab: search.tab === "places" ? "places" : "map",
    journal: asId(search.journal),
    from: asDate(search.from),
    to: asDate(search.to),
    c:
      typeof search.c === "string" && CAMERA.test(search.c)
        ? search.c
        : undefined,
    sel:
      typeof search.sel === "string" && UUID.test(search.sel)
        ? search.sel
        : undefined,
  };
}

/** `"lat,lng,zoom"` → a camera, or `null` when absent / malformed / out of
 *  range. */
export function parseCamera(c: string | undefined): AtlasCamera | null {
  if (!c) return null;
  const parts = c.split(",");
  if (parts.length !== 3) return null;
  const [lat, lng, zoom] = parts.map(Number);
  if (![lat, lng, zoom].every(Number.isFinite)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (zoom < 0 || zoom > 24) return null;
  return { lat, lng, zoom };
}

/** A camera → the compact `"lat,lng,zoom"` string written to the URL. Rounded
 *  so a pan of a few pixels does not spam history. */
export function serializeCamera(camera: {
  center: { lat: number; lng: number };
  zoom: number;
}): string {
  const lat = camera.center.lat.toFixed(5);
  const lng = camera.center.lng.toFixed(5);
  const zoom = camera.zoom.toFixed(2);
  return `${lat},${lng},${zoom}`;
}

/** The server-side filter payload for the Atlas endpoints. */
export function atlasFilters(search: {
  journal?: string;
  from?: string;
  to?: string;
}) {
  return {
    journal_id: search.journal,
    start_date: search.from,
    end_date: search.to,
  };
}

export type AtlasScopeSearch = { journal?: string; from?: string; to?: string };

/** `validateSearch` for `/atlas/places/$placeKey` — just the shared filters, so
 *  the server re-resolves the opaque key against the same candidate set. */
export function validatePlaceDetailSearch(
  search: Record<string, unknown>,
): AtlasScopeSearch {
  const parsed = validateAtlasSearch(search);
  return { journal: parsed.journal, from: parsed.from, to: parsed.to };
}
