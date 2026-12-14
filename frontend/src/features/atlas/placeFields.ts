import type {
  AtlasPlace,
  AtlasUnnamedBucket,
} from "../../api/generated/types.gen";

export type AtlasPlaceLike = AtlasPlace | AtlasUnnamedBucket;

/** A named place carries a `label`; an unnamed proximity bucket carries an
 *  `approx_label`. */
export function isNamedPlace(place: AtlasPlaceLike): place is AtlasPlace {
  return "label" in place;
}

export function placeTitle(place: AtlasPlaceLike): string {
  return isNamedPlace(place) ? place.label : place.approx_label;
}

/** The location hierarchy under a named place's title (`street · locality ·
 *  admin_area · country`), or empty for an unnamed bucket. Skips a part that
 *  repeats the title or an earlier part: a city is often its own region. */
export function placeSubtitle(place: AtlasPlaceLike): string {
  if (!isNamedPlace(place)) return "";
  const seen = new Set([place.label.trim().toLowerCase()]);
  const parts: string[] = [];
  for (const raw of [
    place.street,
    place.locality,
    place.admin_area,
    place.country,
  ]) {
    const part = raw?.trim();
    if (!part || seen.has(part.toLowerCase())) continue;
    seen.add(part.toLowerCase());
    parts.push(part);
  }
  return parts.join(" · ");
}

const DATE_FMT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A calendar-date string (`YYYY-MM-DD`) formatted without shifting it into the
 *  viewer's zone — Atlas date ranges are `logged_date_tz` values. */
export function formatPlaceDate(isoDate: string): string {
  return DATE_FMT.format(new Date(`${isoDate}T00:00:00Z`));
}

/** "Apr 16 – Dec 1, 2026": shared parts are written once, so it fits a row. */
export function formatDateRange(from: string, to: string): string {
  return DATE_FMT.formatRange(
    new Date(`${from}T00:00:00Z`),
    new Date(`${to}T00:00:00Z`),
  );
}

export function momentCount(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "moment" : "moments"}`;
}

/** "12 moments · 4 with media" — the two counts never conflated. */
export function momentAndMediaCounts(count: number, withMedia: number): string {
  const moments = momentCount(count);
  return withMedia > 0 ? `${moments} · ${withMedia} with media` : moments;
}
