import {
  browserTimeZone,
  shiftIsoDate,
  todayInTimezone,
} from "../../lib/datetime";

/**
 * Every date from `start` to `end`. The server sends only days that have
 * something on them, and a chart of those draws a quiet fortnight as no gap.
 */
export function daysBetween(start: string, end: string): string[] {
  const days: string[] = [];
  for (let day = start; day <= end; day = shiftIsoDate(day, 1)) days.push(day);
  return days;
}

/**
 * The dates the writing chart covers: `period` days, the last one today where
 * the person is. The server counts up to today in UTC. East of it, a new day
 * begins before the server includes it, and "0" for that day could be wrong, so
 * the chart ends a day earlier for those hours. An entry logged on a later date
 * still, in a time zone further ahead, is never left out.
 */
export function writingDays(
  period: number,
  datesWithEntries: string[],
  now = new Date(),
): string[] {
  const here = todayInTimezone(browserTimeZone(), now);
  const known = todayInTimezone("UTC", now);
  const end = [here < known ? here : known, ...datesWithEntries].reduce(
    (latest, date, index) => (index === 0 || date > latest ? date : latest),
  );
  return daysBetween(shiftIsoDate(end, -(period - 1)), end);
}
