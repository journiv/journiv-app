import { wallTimePartsInZone, zonedWallTimeToUtcIso } from "../lib/datetime";
import { isNativeApp } from "./env";
import type { HealthAnswer } from "./nativePlugins";

/**
 * What the phone knows about one day: Apple Health or Health Connect. Only read
 * when the writer asks, never kept (docs/features/mobile-app.md).
 */
export async function isHealthAvailable(): Promise<boolean> {
  if (!isNativeApp()) return false;
  const { JournivHealth } = await import("./nativePlugins");
  return (await JournivHealth.isAvailable()).available;
}

const HOUR = 60 * 60 * 1000;

/** The day that `utc` is on in `timezone`. A night belongs to the day it ends
 *  on: it lasts from 18:00 the evening before. */
export function healthDay(utc: string, timezone: string) {
  const { year, month, day } = wallTimePartsInZone(utc, timezone);
  const midnight = (offset: number) => {
    const date = new Date(Date.UTC(year, month - 1, day + offset));
    return Date.parse(
      zonedWallTimeToUtcIso(
        {
          year: date.getUTCFullYear(),
          month: date.getUTCMonth() + 1,
          day: date.getUTCDate(),
          hour: 0,
          minute: 0,
        },
        timezone,
      ),
    );
  };
  const start = midnight(0);
  const end = midnight(1);
  return {
    start,
    end,
    nightStart: start - 6 * HOUR,
    nightEnd: end - 6 * HOUR,
  };
}

/** Asks for the phone's permission the first time. */
export async function readHealthDay(
  utc: string,
  timezone: string,
): Promise<HealthAnswer> {
  const { JournivHealth } = await import("./nativePlugins");
  return JournivHealth.getDay(healthDay(utc, timezone));
}
