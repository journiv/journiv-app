import { afterEach, describe, expect, it, vi } from "vitest";
import { daysBetween, writingDays } from "./chartDays";

const zone = vi.hoisted(() => ({ name: "UTC" }));
vi.mock("../../lib/datetime", async (original) => ({
  ...(await original<typeof import("../../lib/datetime")>()),
  browserTimeZone: () => zone.name,
}));
afterEach(() => {
  zone.name = "UTC";
});

describe("the days of a chart", () => {
  it("leaves none out, across months and a leap day", () => {
    expect(daysBetween("2028-02-27", "2028-03-01")).toEqual([
      "2028-02-27",
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
    ]);
  });

  it.each([7, 30, 90, 365])("covers %i days up to today", (period) => {
    const days = writingDays(period, [], new Date("2026-12-26T12:00:00Z"));
    expect(days).toHaveLength(period);
    expect(days.at(-1)).toBe("2026-12-26");
  });

  it("ends on the person's own today", () => {
    zone.name = "America/Los_Angeles";
    const evening = new Date("2026-12-27T03:00:00Z");
    expect(writingDays(7, [], evening).at(-1)).toBe("2026-12-26");
  });

  it("doesn't claim nothing was written on a day the server leaves out", () => {
    zone.name = "Pacific/Auckland";
    const morning = new Date("2026-12-26T20:00:00Z");
    expect(writingDays(7, [], morning).at(-1)).toBe("2026-12-26");
  });

  it("still shows an entry logged further ahead", () => {
    zone.name = "America/Los_Angeles";
    const evening = new Date("2026-12-27T03:00:00Z");
    expect(writingDays(7, ["2026-12-27"], evening).at(-1)).toBe("2026-12-27");
  });
});
