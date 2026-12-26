import { formatLocale } from "../../app/i18n/i18n";
import {
  DEFAULT_WEEK_STARTS_ON,
  type WeekStartsOn,
} from "../../lib/useWeekStartsOn";

/**
 * Pure month-grid maths for the calendar. All dates are handled as `YYYY-MM-DD`
 * strings at UTC noon so daylight-saving shifts can never move a cell to the
 * wrong day.
 */

const MS_DAY = 86_400_000;

/** `YYYY-MM` for the current month in the given timezone. */
export function currentMonth(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
  }).format(now);
}

export function isMonthKey(value: string): boolean {
  return /^\d{4}-\d{2}$/.test(value);
}

function noon(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`);
}

function isoOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Shift a `YYYY-MM` key by whole months. */
export function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7)) - 1 + delta;
  const shifted = new Date(Date.UTC(year, monthIndex, 1, 12));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "August 2026" for a `YYYY-MM` key. */
export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat(formatLocale(), {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(noon(`${month}-01`));
}

/**
 * Long month names in the active locale, index 0 = January. A function, not a
 * constant, so the names follow a language switch.
 */
export function monthNames(length: "long" | "short" = "long"): string[] {
  const format = new Intl.DateTimeFormat(formatLocale(), {
    month: length,
    timeZone: "UTC",
  });
  return Array.from({ length: 12 }, (_, i) =>
    format.format(noon(`2021-${String(i + 1).padStart(2, "0")}-01`)),
  );
}

/** `{ year, monthIndex }` (0-based month) for a `YYYY-MM` key. */
export function monthParts(month: string): {
  year: number;
  monthIndex: number;
} {
  return {
    year: Number(month.slice(0, 4)),
    monthIndex: Number(month.slice(5, 7)) - 1,
  };
}

/** A `YYYY-MM` key from a year and a 0-based month index; overflow normalises. */
export function monthKeyOf(year: number, monthIndex: number): string {
  const d = new Date(Date.UTC(year, monthIndex, 1, 12));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Year options for the picker, ascending — matching `EntryDateControl`'s
 * caption. Spans 1970 → next year and always widens to include `selected` so a
 * URL-driven out-of-range month still lists its own year.
 */
export function yearOptions(selected: number, now = new Date()): number[] {
  const min = Math.min(1970, selected);
  const max = Math.max(now.getUTCFullYear() + 1, selected);
  const years: number[] = [];
  for (let y = min; y <= max; y += 1) years.push(y);
  return years;
}

export type CalendarCell = { iso: string; day: number; inMonth: boolean };

/**
 * Six weeks of cells (always 42) covering `month`, padded with the tail of the
 * previous month and the head of the next so every row is full.
 */
export function buildMonthGrid(
  month: string,
  weekStartsOn: WeekStartsOn = DEFAULT_WEEK_STARTS_ON,
): CalendarCell[] {
  const first = noon(`${month}-01`);
  const offset = (first.getUTCDay() - weekStartsOn + 7) % 7;
  const gridStart = new Date(first.getTime() - offset * MS_DAY);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(gridStart.getTime() + i * MS_DAY);
    cells.push({
      iso: isoOf(date),
      day: date.getUTCDate(),
      inMonth: date.toISOString().slice(0, 7) === month,
    });
  }
  return cells;
}

/** First and last ISO day the grid displays — the calendar query's range. */
export function gridRange(
  month: string,
  weekStartsOn: WeekStartsOn = DEFAULT_WEEK_STARTS_ON,
): { start: string; end: string } {
  const cells = buildMonthGrid(month, weekStartsOn);
  return { start: cells[0].iso, end: cells[cells.length - 1].iso };
}

/**
 * Short weekday names for the grid's columns, starting on `weekStartsOn`
 * (0 = Sunday … 6 = Saturday), in the interface language ("Sun", "So.").
 */
export function weekdayLabels(
  weekStartsOn: WeekStartsOn = DEFAULT_WEEK_STARTS_ON,
): string[] {
  const format = new Intl.DateTimeFormat(formatLocale(), {
    weekday: "short",
    timeZone: "UTC",
  });
  // 2026-08-02 is a Sunday (JS day 0).
  return Array.from({ length: 7 }, (_, index) =>
    format.format(new Date(Date.UTC(2026, 7, 2 + weekStartsOn + index, 12))),
  );
}

/** "Friday, 8 August 2026" for a `YYYY-MM-DD` day. */
export function formatDayHeading(iso: string): string {
  return new Intl.DateTimeFormat(formatLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(noon(iso));
}
