import type { FeatureCollection, Point } from "geojson";
import type { AtlasPoint } from "../../api/generated/types.gen";

export type AtlasPointProperties = {
  moment_id: string;
  label: string;
  logged_at_utc: string;
  logged_timezone: string;
  media_item_count: number;
  has_media: 0 | 1;
  representative_media_id: string;
  journal_id: string;
  cover: string;
};

export type AtlasFeatureCollection = FeatureCollection<
  Point,
  AtlasPointProperties
>;

const isFinitePair = (p: AtlasPoint) =>
  Number.isFinite(p.lat) &&
  Number.isFinite(p.lng) &&
  p.lat >= -90 &&
  p.lat <= 90 &&
  p.lng >= -180 &&
  p.lng <= 180;

/** A moment's photo as `<time>|<media id>`, or "". The greatest one of a group
 *  is its newest photo. */
const coverOf = (point: AtlasPoint) =>
  point.representative_media_id
    ? `${point.logged_at_utc}|${point.representative_media_id}`
    : "";

/** The media id in a `cover`. */
export const coverMediaId = (cover: unknown): string | undefined =>
  (typeof cover === "string" && cover.split("|")[1]) || undefined;

/** Located Moments → a GeoJSON `FeatureCollection` for the clustered map source.
 *  Bad coordinates are dropped rather than plotted at (0, 0). */
export function pointsToFeatureCollection(
  points: AtlasPoint[] | undefined,
): AtlasFeatureCollection {
  return {
    type: "FeatureCollection",
    features: (points ?? []).filter(isFinitePair).map((point) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [point.lng, point.lat] },
      properties: {
        moment_id: point.moment_id,
        label: point.label ?? "",
        logged_at_utc: point.logged_at_utc,
        logged_timezone: point.logged_timezone,
        media_item_count: point.media_item_count,
        has_media: point.media_item_count > 0 ? 1 : 0,
        representative_media_id: point.representative_media_id ?? "",
        journal_id: point.journal_id ?? "",
        cover: coverOf(point),
      },
    })),
  };
}

/** `[[west, south], [east, north]]` covering every valid point, or `null` when
 *  there are none. A lone point returns a zero-size box; the caller applies its
 *  own `maxZoom` so it does not zoom to street level. */
export function boundsOfPoints(
  points: AtlasPoint[] | undefined,
): [[number, number], [number, number]] | null {
  const valid = (points ?? []).filter(isFinitePair);
  if (valid.length === 0) return null;
  let west = valid[0].lng;
  let east = valid[0].lng;
  let south = valid[0].lat;
  let north = valid[0].lat;
  for (const point of valid) {
    if (point.lng < west) west = point.lng;
    if (point.lng > east) east = point.lng;
    if (point.lat < south) south = point.lat;
    if (point.lat > north) north = point.lat;
  }
  return [
    [west, south],
    [east, north],
  ];
}
