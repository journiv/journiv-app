import { describe, expect, it } from "vitest";
import type {
  AtlasPlace,
  AtlasUnnamedBucket,
} from "../../api/generated/types.gen";
import {
  formatDateRange,
  isNamedPlace,
  momentAndMediaCounts,
  placeSubtitle,
  placeTitle,
} from "./placeFields";

const named: AtlasPlace = {
  key: "p1_x",
  label: "Corner Cafe",
  street: "1 Main St",
  locality: "Lisbon",
  admin_area: "Lisboa",
  country: "Portugal",
  moment_count: 4,
  media_item_count: 6,
  moments_with_media_count: 3,
  first_logged_date: "2026-03-01",
  last_logged_date: "2026-03-09",
  centroid_lat: 38.8,
  centroid_lng: -9.27,
  representative_media_id: null,
};

const bucket: AtlasUnnamedBucket = {
  key: "u1_y",
  approx_label: "Near 12.34, -56.78",
  moment_count: 1,
  media_item_count: 0,
  moments_with_media_count: 0,
  first_logged_date: "2026-06-06",
  last_logged_date: "2026-06-06",
  centroid_lat: 12.34,
  centroid_lng: -56.78,
  representative_media_id: null,
};

describe("placeFields", () => {
  it("discriminates a named place from an unnamed bucket", () => {
    expect(isNamedPlace(named)).toBe(true);
    expect(isNamedPlace(bucket)).toBe(false);
  });

  it("titles a place by its label / approx_label", () => {
    expect(placeTitle(named)).toBe("Corner Cafe");
    expect(placeTitle(bucket)).toBe("Near 12.34, -56.78");
  });

  it("builds the hierarchy subtitle, skipping blanks", () => {
    expect(placeSubtitle(named)).toBe("1 Main St · Lisbon · Lisboa · Portugal");
    expect(placeSubtitle({ ...named, street: null, admin_area: "  " })).toBe(
      "Lisbon · Portugal",
    );
    expect(placeSubtitle(bucket)).toBe("");
  });

  it("formats a date range, collapsing a single day", () => {
    expect(formatDateRange("2026-03-01", "2026-03-09")).toMatch(
      /Mar 1\s+–\s+9, 2026|Mar 1\s+–\s+Mar 9, 2026/,
    );
    expect(formatDateRange("2026-06-06", "2026-06-06")).toBe("Jun 6, 2026");
  });

  it("reports the two counts separately", () => {
    expect(momentAndMediaCounts(4, 3)).toBe("4 moments · 3 with media");
    expect(momentAndMediaCounts(1, 0)).toBe("1 moment");
  });
});
