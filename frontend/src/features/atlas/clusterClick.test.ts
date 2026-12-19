import { describe, expect, it } from "vitest";
import { clusterClick, isUserMove, USER_MOVE } from "./clusterClick";

describe("clusterClick", () => {
  it("zooms to where the cluster splits", () => {
    expect(clusterClick(9, 6.2, 19)).toBe(9);
  });

  it("zooms at least one level when the split is a fraction away", () => {
    // At zoom 1.6 the clusters are those of level 1, which split at 2.
    expect(clusterClick(2, 1.6, 19)).toBeCloseTo(2.6);
    expect(clusterClick(12, 11.6, 19)).toBeCloseTo(12.6);
  });

  it("lists the moments of one spot", () => {
    expect(clusterClick(18, 12, 19)).toBe("list");
  });

  it("stops at the deepest zoom, and lists once it is there", () => {
    expect(clusterClick(17, 18.5, 19)).toBe(19);
    expect(clusterClick(17, 19, 19)).toBe("list");
  });
});

describe("isUserMove", () => {
  it("is true for a gesture and for a move made for a click", () => {
    expect(isUserMove({ originalEvent: new Event("wheel") })).toBe(true);
    expect(isUserMove({ type: "moveend", ...USER_MOVE })).toBe(true);
  });

  it("is false for the map's own moves", () => {
    expect(isUserMove({ type: "moveend" })).toBe(false);
    expect(isUserMove({ originalEvent: undefined })).toBe(false);
    expect(isUserMove(undefined)).toBe(false);
  });
});
