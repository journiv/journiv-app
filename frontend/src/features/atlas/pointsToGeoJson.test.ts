import { describe, expect, it } from "vitest";
import type { AtlasPoint } from "../../api/generated/types.gen";
import {
  boundsOfPoints,
  coverMediaId,
  pointsToFeatureCollection,
} from "./pointsToGeoJson";

const point = (over: Partial<AtlasPoint>): AtlasPoint => ({
  moment_id: "m1",
  lat: 38.7,
  lng: -9.1,
  logged_at_utc: "2026-06-01T12:00:00Z",
  logged_timezone: "Europe/Lisbon",
  media_item_count: 0,
  representative_media_id: null,
  label: null,
  journal_id: null,
  ...over,
});

describe("pointsToFeatureCollection", () => {
  it("maps a point to a GeoJSON feature with [lng, lat] and flat props", () => {
    const fc = pointsToFeatureCollection([
      point({
        moment_id: "m9",
        lat: 10,
        lng: 20,
        media_item_count: 3,
        label: "Lisbon",
      }),
    ]);
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(1);
    const f = fc.features[0];
    expect(f.geometry.coordinates).toEqual([20, 10]);
    expect(f.properties.moment_id).toBe("m9");
    expect(f.properties.label).toBe("Lisbon");
    expect(f.properties.media_item_count).toBe(3);
    expect(f.properties.has_media).toBe(1);
  });

  it("has_media is 0 when there is no media", () => {
    const fc = pointsToFeatureCollection([point({ media_item_count: 0 })]);
    expect(fc.features[0].properties.has_media).toBe(0);
  });

  it("gives each photo a cover that sorts by time, and none without a photo", () => {
    const covers = pointsToFeatureCollection([
      point({
        logged_at_utc: "2026-01-02T00:00:00Z",
        representative_media_id: "a-newer",
      }),
      point({
        logged_at_utc: "2025-12-31T00:00:00Z",
        representative_media_id: "z-older",
      }),
      point({ representative_media_id: null }),
    ]).features.map((f) => f.properties.cover);
    expect(coverMediaId([...covers].sort().at(-1))).toBe("a-newer");
    expect(coverMediaId(covers[2])).toBeUndefined();
  });

  it("drops points with non-finite or out-of-range coordinates", () => {
    const fc = pointsToFeatureCollection([
      point({ moment_id: "ok" }),
      point({ moment_id: "nan", lat: Number.NaN }),
      point({ moment_id: "wild", lat: 200 }),
      point({ moment_id: "wide", lng: 999 }),
    ]);
    expect(fc.features.map((f) => f.properties.moment_id)).toEqual(["ok"]);
  });

  it("handles an empty / undefined input", () => {
    expect(pointsToFeatureCollection(undefined).features).toEqual([]);
    expect(pointsToFeatureCollection([]).features).toEqual([]);
  });
});

describe("boundsOfPoints", () => {
  it("returns [[w, s], [e, n]] covering every valid point", () => {
    expect(
      boundsOfPoints([
        point({ lat: 10, lng: -20 }),
        point({ lat: 40, lng: 5 }),
        point({ lat: 25, lng: -50 }),
      ]),
    ).toEqual([
      [-50, 10],
      [5, 40],
    ]);
  });

  it("returns a zero-size box for a single point", () => {
    expect(boundsOfPoints([point({ lat: 12, lng: 34 })])).toEqual([
      [34, 12],
      [34, 12],
    ]);
  });

  it("returns null when there are no valid points", () => {
    expect(boundsOfPoints([])).toBeNull();
    expect(boundsOfPoints([point({ lat: Number.NaN })])).toBeNull();
  });
});
