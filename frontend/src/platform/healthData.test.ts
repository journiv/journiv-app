import { expect, it } from "vitest";
import { healthDay } from "./healthData";

const iso = (day: ReturnType<typeof healthDay>) =>
  Object.fromEntries(
    Object.entries(day).map(([key, at]) => [key, new Date(at).toISOString()]),
  );

it("is the entry's own day, wherever the phone is", () => {
  // 23:30 on the 27th in New York.
  expect(iso(healthDay("2026-12-28T04:30:00Z", "America/New_York"))).toEqual({
    start: "2026-12-27T05:00:00.000Z",
    end: "2026-12-28T05:00:00.000Z",
    nightStart: "2026-12-26T23:00:00.000Z",
    nightEnd: "2026-12-27T23:00:00.000Z",
  });
});

it("is an hour shorter when summer time starts", () => {
  const { start, end } = healthDay("2026-03-29T10:00:00Z", "Europe/Berlin");
  expect((end - start) / 3_600_000).toBe(23);
});
