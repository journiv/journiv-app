import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import { userSettingsQuery } from "../api/query/options";

/** Day of week in JS `Date.getUTCDay()` / `react-day-picker` convention: 0 = Sunday … 6 = Saturday. */
export type WeekStartsOn = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Backend default is `start_of_week_day = 0` (Monday), which is `1` in JS. */
export const DEFAULT_WEEK_STARTS_ON: WeekStartsOn = 1;

/**
 * Convert the backend's `start_of_week_day` (Python `weekday()` convention:
 * 0 = Monday … 6 = Sunday) to JS / `react-day-picker` `weekStartsOn`
 * (0 = Sunday … 6 = Saturday). Falls back to Monday (`1`) when unset or
 * out of range.
 */
export function startOfWeekToJsDay(
  startOfWeekDay: number | null | undefined,
): WeekStartsOn {
  if (
    typeof startOfWeekDay !== "number" ||
    !Number.isInteger(startOfWeekDay) ||
    startOfWeekDay < 0 ||
    startOfWeekDay > 6
  ) {
    return DEFAULT_WEEK_STARTS_ON;
  }
  return ((startOfWeekDay + 1) % 7) as WeekStartsOn;
}

const fallbackQueryClient = new QueryClient();

/**
 * Resolve the user's saved start-of-week preference in JS weekday numbering
 * (0 = Sunday … 6 = Saturday). Safe to call outside a `QueryClientProvider`
 * (e.g. isolated component tests), where it falls back to Monday (`1`).
 */
export function useWeekStartsOn(): WeekStartsOn {
  const queryClient = useContext(QueryClientContext);
  const settings = useQuery(
    {
      ...userSettingsQuery(),
      enabled: Boolean(queryClient),
    },
    queryClient ?? fallbackQueryClient,
  );
  return startOfWeekToJsDay(settings.data?.start_of_week_day);
}
