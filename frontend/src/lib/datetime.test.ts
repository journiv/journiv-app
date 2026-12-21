import { describe, expect, it, vi } from "vitest";
import {
  dayGroupLabel,
  defaultUtcForDay,
  formatDayMedium,
  isIsoDay,
  wallTimePartsInZone,
  zonedDayRangeUtc,
  zonedWallTimeToUtcIso,
  type WallTimeParts,
} from "./datetime";

describe("zonedWallTimeToUtcIso", () => {
  it("interprets the same wall-clock differently per zone", () => {
    const parts: WallTimeParts = {
      year: 2026,
      month: 1,
      day: 15,
      hour: 20,
      minute: 0,
    };
    // Warsaw is UTC+1 in January; Los Angeles is UTC-8.
    expect(zonedWallTimeToUtcIso(parts, "Europe/Warsaw")).toBe(
      "2026-01-15T19:00:00.000Z",
    );
    expect(zonedWallTimeToUtcIso(parts, "America/Los_Angeles")).toBe(
      "2026-01-16T04:00:00.000Z",
    );
  });

  it("round-trips through wallTimePartsInZone", () => {
    const parts: WallTimeParts = {
      year: 2025,
      month: 7,
      day: 4,
      hour: 8,
      minute: 30,
    };
    for (const tz of ["Europe/Warsaw", "America/Los_Angeles", "Asia/Kolkata"]) {
      const utc = zonedWallTimeToUtcIso(parts, tz);
      expect(wallTimePartsInZone(utc, tz)).toEqual(parts);
    }
  });

  it("pushes a nonexistent spring-forward local time past the gap", () => {
    // 2025-03-09 02:30 does not exist in New York (02:00 -> 03:00).
    const utc = zonedWallTimeToUtcIso(
      { year: 2025, month: 3, day: 9, hour: 2, minute: 30 },
      "America/New_York",
    );
    // date-fns-tz resolves it deterministically with the pre-gap offset
    // (EST, -5), so the instant lands just after the skipped hour.
    expect(utc).toBe("2025-03-09T07:30:00.000Z");
  });

  it("resolves an ambiguous fall-back local time to the earlier offset", () => {
    // 2025-11-02 01:30 happens twice in New York; the first is EDT (-4).
    const utc = zonedWallTimeToUtcIso(
      { year: 2025, month: 11, day: 2, hour: 1, minute: 30 },
      "America/New_York",
    );
    expect(utc).toBe("2025-11-02T05:30:00.000Z");
  });
});

describe("wallTimePartsInZone", () => {
  it("reads the calendar day in the target zone, not the caller's", () => {
    // 23:30 UTC on the 15th is already the 16th in Kolkata (+5:30).
    expect(
      wallTimePartsInZone("2026-02-15T23:30:00.000Z", "Asia/Kolkata"),
    ).toEqual({ year: 2026, month: 2, day: 16, hour: 5, minute: 0 });
  });
});

describe("date formatter cache", () => {
  it("reuses a timezone and option set without mixing different zones", () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat;
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      Intl,
      "DateTimeFormat",
    );
    let constructions = 0;
    class CountingDateTimeFormat extends OriginalDateTimeFormat {
      constructor(
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
      ) {
        super(locales, options);
        constructions += 1;
      }
    }
    Object.defineProperty(Intl, "DateTimeFormat", {
      ...originalDescriptor,
      value: CountingDateTimeFormat,
    });

    try {
      const utc = "2026-01-15T23:30:00.000Z";
      const first = formatDayMedium(utc, "Pacific/Kiritimati");
      const repeated = formatDayMedium(utc, "Pacific/Kiritimati");
      const otherZone = formatDayMedium(utc, "Pacific/Honolulu");

      expect(repeated).toBe(first);
      expect(otherZone).not.toBe(first);
      expect(constructions).toBe(2);
    } finally {
      if (originalDescriptor)
        Object.defineProperty(Intl, "DateTimeFormat", originalDescriptor);
    }
  });
});

describe("dayGroupLabel", () => {
  it("uses the viewer's local year at the New Year boundary", () => {
    const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return {
          ...resolvedOptions.call(this),
          timeZone: "America/Los_Angeles",
        };
      });

    try {
      const now = new Date("2027-01-01T00:30:00.000Z");
      const utc = "2026-12-30T17:00:00.000Z";
      expect(dayGroupLabel("2026-12-30", "America/New_York", utc, now)).toBe(
        formatDayMedium(utc, "America/New_York"),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("isIsoDay", () => {
  it("accepts valid calendar days and rejects impossible ones", () => {
    expect(isIsoDay("2026-08-10")).toBe(true);
    expect(isIsoDay("2024-02-29")).toBe(true);
    expect(isIsoDay("2026-02-30")).toBe(false);
    expect(isIsoDay("2026-13-01")).toBe(false);
    expect(isIsoDay("2026-8-1")).toBe(false);
    expect(isIsoDay(undefined)).toBe(false);
  });
});

describe("zonedDayRangeUtc", () => {
  it("covers the full local calendar day in UTC", () => {
    expect(zonedDayRangeUtc("2026-08-10", "America/New_York")).toEqual({
      takenAfter: "2026-08-10T04:00:00.000Z",
      takenBefore: "2026-08-11T03:59:59.999Z",
    });
  });

  it("handles DST fall-back days as 25-hour UTC windows", () => {
    expect(zonedDayRangeUtc("2026-11-01", "America/New_York")).toEqual({
      takenAfter: "2026-11-01T04:00:00.000Z",
      takenBefore: "2026-11-02T04:59:59.999Z",
    });
  });

  it("resolves repeated midnights to their first occurrence", () => {
    expect(zonedDayRangeUtc("2021-10-29", "Asia/Amman")).toEqual({
      takenAfter: "2021-10-28T21:00:00.000Z",
      takenBefore: "2021-10-29T21:59:59.999Z",
    });
  });

  it("returns null for 9999-12-31 while keeping 9999-12-30 working", () => {
    expect(zonedDayRangeUtc("9999-12-31", "UTC")).toBeNull();
    expect(zonedDayRangeUtc("9999-12-30", "UTC")).toEqual({
      takenAfter: "9999-12-30T00:00:00.000Z",
      takenBefore: "9999-12-30T23:59:59.999Z",
    });
  });

  it("zero-pads years below 1000 when comparing calendar dates", () => {
    expect(zonedDayRangeUtc("0999-08-10", "UTC")).toEqual({
      takenAfter: "0999-08-10T00:00:00.000Z",
      takenBefore: "0999-08-10T23:59:59.999Z",
    });
  });

  it("returns null for skipped local calendar dates", () => {
    expect(zonedDayRangeUtc("2011-12-30", "Pacific/Apia")).toBeNull();
  });
});

describe("defaultUtcForDay", () => {
  it("keeps the current instant for today and uses local noon otherwise", () => {
    const now = new Date("2026-08-10T18:15:00.000Z");
    expect(defaultUtcForDay("2026-08-10", "UTC", now)).toBe(now.toISOString());
    expect(defaultUtcForDay("2026-08-05", "America/New_York", now)).toBe(
      "2026-08-05T16:00:00.000Z",
    );
  });
});
