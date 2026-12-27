/**
 * All Moment dates are rendered in the timezone the Moment happened in, not the
 * viewer's. `logged_date_tz` is the authoritative local calendar day and is what
 * the Timeline groups by. See DESIGN.md "Time and grouping".
 */
import { t } from "@lingui/core/macro";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { formatLocale } from "../app/i18n/i18n";

const viewerTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The viewer's own IANA timezone (e.g. `Europe/Vienna`). */
export function browserTimeZone() {
  return viewerTimezone();
}

/** A wall-clock date/time with no zone of its own. `month` is 1-based. */
export type WallTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

function wallTimeValue({ year, month, day, hour, minute }: WallTimeParts) {
  return Date.UTC(year, month - 1, day, hour, minute);
}

function wallTimeIso({ year, month, day, hour, minute }: WallTimeParts) {
  return `${year.toString().padStart(4, "0")}-${month
    .toString()
    .padStart(2, "0")}-${day.toString().padStart(2, "0")}T${hour
    .toString()
    .padStart(2, "0")}:${minute.toString().padStart(2, "0")}:00`;
}

/**
 * The wall-clock a UTC instant shows as in `timeZone`. Use this to seed a date
 * picker so the highlighted day is the day *in the entry's own zone*, not the
 * viewer's.
 */
export function wallTimePartsInZone(
  utcIso: string,
  timeZone: string,
): WallTimeParts {
  const zoned = toZonedTime(utcIso, timeZone);
  return {
    year: zoned.getFullYear(),
    month: zoned.getMonth() + 1,
    day: zoned.getDate(),
    hour: zoned.getHours(),
    minute: zoned.getMinutes(),
  };
}

/**
 * The UTC instant (ISO string) for a wall-clock time interpreted in `timeZone`.
 * DST-correct via `date-fns-tz`: a nonexistent spring-forward time is shifted
 * past the gap; an ambiguous fall-back time resolves to the earlier offset.
 * `react-day-picker` hands back a `Date` at browser-local midnight — take only
 * its y/m/d, combine with the time field, and pass the parts here; never
 * persist that `Date`'s own `toISOString()`.
 */
export function zonedWallTimeToUtcIso(
  { year, month, day, hour, minute }: WallTimeParts,
  timeZone: string,
): string {
  const parts = { year, month, day, hour, minute };
  // Passing a string avoids `new Date(y, m, …)` normalizing a nonexistent
  // time in the browser's own timezone before it reaches `date-fns-tz`.
  const utc = fromZonedTime(wallTimeIso(parts), timeZone);

  // For a nonexistent time, date-fns-tz's result round-trips to a wall-clock
  // time before the requested one. Add that difference to preserve the
  // position in the gap: 02:30 becomes 03:30.
  const rendered = wallTimePartsInZone(utc.toISOString(), timeZone);
  const gapMilliseconds = wallTimeValue(parts) - wallTimeValue(rendered);
  if (gapMilliseconds > 0) {
    return new Date(utc.getTime() + gapMilliseconds).toISOString();
  }

  return utc.toISOString();
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormatter(
  timezone: string,
  options: Intl.DateTimeFormatOptions,
) {
  const stableOptions = Object.entries(options).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const locale = formatLocale();
  const key = JSON.stringify([locale ?? "", timezone, stableOptions]);
  let formatter = formatterCache.get(key);
  if (!formatter) {
    // The locale follows the interface language (formatLocale), so it is
    // part of the cache key.
    formatter = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: timezone,
    });
    formatterCache.set(key, formatter);
  }
  return formatter;
}

function format(
  value: string,
  timezone: string,
  options: Intl.DateTimeFormatOptions,
) {
  return dateTimeFormatter(timezone, options).format(new Date(value));
}

export function formatTimeOfDay(utc: string, timezone: string) {
  return format(utc, timezone, { hour: "numeric", minute: "2-digit" });
}

/** What people call a time zone ("Pacific Time"), not its database name. */
export function formatZoneName(utc: string, timezone: string) {
  return (
    dateTimeFormatter(timezone, { timeZoneName: "longGeneric" })
      .formatToParts(new Date(utc))
      .find((part) => part.type === "timeZoneName")?.value ?? timezone
  );
}

export function formatDayLong(utc: string, timezone: string) {
  return format(utc, timezone, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function formatDayMedium(utc: string, timezone: string) {
  return format(utc, timezone, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/**
 * A short absolute date ("17 August 2026") in the viewer's timezone. For
 * journal-level aggregates such as `last_entry_at`, which — unlike a Moment —
 * have no timezone of their own, so the ambiguity rules in docs/domain/moments.md do not apply.
 */
export function formatDateMedium(utc: string) {
  return new Intl.DateTimeFormat(formatLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: viewerTimezone(),
  }).format(new Date(utc));
}

/** A calendar date (YYYY-MM-DD) in words, whatever zone it was in. */
export function formatIsoDate(isoDate: string) {
  return new Intl.DateTimeFormat(formatLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

/** The same as `formatDateMedium` where there is little room ("17 Aug 2026"). */
export function formatDateShort(utc: string) {
  return new Intl.DateTimeFormat(formatLocale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: viewerTimezone(),
  }).format(new Date(utc));
}

/** Today's calendar date (YYYY-MM-DD) in the given timezone. */
export function todayInTimezone(timezone: string, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function shiftIsoDate(isoDate: string, days: number) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** True for a well-formed `YYYY-MM-DD` calendar date string. */
export function isIsoDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function calendarDayInZone(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * Earliest UTC instant whose local calendar date in `timeZone` is `isoDate`.
 * Resolves repeated fall-back midnights (e.g. `Asia/Amman` 2021-10-29) to
 * their first occurrence and spring-forward midnight gaps to the first valid
 * instant of that date.
 */
function firstInstantOfZonedDay(isoDate: string, timeZone: string): string {
  const anchor = Date.parse(`${isoDate}T00:00:00Z`);
  let lo = anchor - 24 * 3_600_000;
  let hi = anchor + 24 * 3_600_000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (calendarDayInZone(mid, timeZone) < isoDate) lo = mid + 1;
    else hi = mid;
  }
  return new Date(lo).toISOString();
}

/**
 * The UTC ISO-8601 window `[takenAfter, takenBefore]` covering one full
 * calendar day (`YYYY-MM-DD`) in `timeZone`. Returns `null` when the next
 * calendar day exceeds year 9999 (e.g. `9999-12-31`).
 */
export function zonedDayRangeUtc(
  isoDate: string,
  timeZone: string,
): { takenAfter: string; takenBefore: string } | null {
  if (!isIsoDay(isoDate)) return null;
  const nextDate = shiftIsoDate(isoDate, 1);
  if (!isIsoDay(nextDate)) return null;
  const takenAfter = firstInstantOfZonedDay(isoDate, timeZone);
  const nextStart = firstInstantOfZonedDay(nextDate, timeZone);
  const startMs = Date.parse(takenAfter);
  const nextStartMs = Date.parse(nextStart);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(nextStartMs) ||
    nextStartMs <= startMs
  ) {
    return null;
  }
  const takenBefore = new Date(nextStartMs - 1).toISOString();
  return { takenAfter, takenBefore };
}

/**
 * Default UTC instant for a new entry pre-dated to `isoDate` in `timeZone`.
 * Today keeps the actual current instant; any other day uses local noon so
 * DST transitions or timezone conversions never shift the entry onto an
 * adjacent day.
 */
export function defaultUtcForDay(
  isoDate: string,
  timeZone: string,
  now = new Date(),
): string {
  if (isoDate === todayInTimezone(timeZone, now)) return now.toISOString();
  const [year, month, day] = isoDate.split("-").map(Number);
  return zonedWallTimeToUtcIso(
    { year, month, day, hour: 12, minute: 0 },
    timeZone,
  );
}

/**
 * Heading for a day group.
 *
 * "Today" / "Yesterday" are only used when the Moment was logged in the
 * viewer's own timezone. Across timezones those words are ambiguous, so the
 * explicit date is shown instead. This is deliberate — do not "simplify" it.
 */
export function dayGroupLabel(
  loggedDateTz: string,
  loggedTimezone: string,
  loggedAtUtc: string,
  now = new Date(),
) {
  const viewer = viewerTimezone();
  const today = todayInTimezone(viewer, now);
  if (loggedTimezone === viewer) {
    if (loggedDateTz === today) return t`Today`;
    if (loggedDateTz === shiftIsoDate(today, -1)) return t`Yesterday`;
  }
  const thisYear = Number(today.slice(0, 4));
  const momentYear = Number(loggedDateTz.slice(0, 4));
  return momentYear === thisYear
    ? formatDayMedium(loggedAtUtc, loggedTimezone)
    : formatDayLong(loggedAtUtc, loggedTimezone);
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60_000],
  ["month", 30 * 24 * 60 * 60_000],
  ["day", 24 * 60 * 60_000],
  ["hour", 60 * 60_000],
  ["minute", 60_000],
];

/**
 * How long ago (or until) `then` is, in the interface language: "5 minutes
 * ago", "vor 5 Minuten". Under a minute is "less than a minute ago" (a
 * past time; the offline bar only shows past syncs).
 */
export function formatRelativeTime(then: number, now = Date.now()): string {
  const format = new Intl.RelativeTimeFormat(formatLocale(), {
    numeric: "auto",
  });
  const elapsed = then - now;
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(elapsed) >= size)
      return format.format(Math.round(elapsed / size), unit);
  }
  return t`less than a minute ago`;
}
