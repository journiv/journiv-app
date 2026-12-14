import { describe, expect, it } from "vitest";
import {
  atlasFilters,
  parseCamera,
  serializeCamera,
  validateAtlasSearch,
} from "./atlasSearch";

const UUID = "11111111-2222-3333-4444-555555555555";

describe("validateAtlasSearch", () => {
  it("defaults to the map tab", () => {
    expect(validateAtlasSearch({}).tab).toBe("map");
    expect(validateAtlasSearch({ tab: "nonsense" }).tab).toBe("map");
    expect(validateAtlasSearch({ tab: "places" }).tab).toBe("places");
  });

  it("keeps a valid journal id and drops an oversized one", () => {
    expect(validateAtlasSearch({ journal: "abc" }).journal).toBe("abc");
    expect(
      validateAtlasSearch({ journal: "x".repeat(65) }).journal,
    ).toBeUndefined();
    expect(validateAtlasSearch({ journal: 42 }).journal).toBeUndefined();
  });

  it("accepts ISO dates only", () => {
    const ok = validateAtlasSearch({ from: "2026-01-01", to: "2026-12-31" });
    expect(ok.from).toBe("2026-01-01");
    expect(ok.to).toBe("2026-12-31");
    expect(validateAtlasSearch({ from: "2026-1-1" }).from).toBeUndefined();
    expect(validateAtlasSearch({ from: "yesterday" }).from).toBeUndefined();
  });

  it("accepts a well-formed camera string and rejects junk", () => {
    expect(validateAtlasSearch({ c: "38.73,-9.18,11.5" }).c).toBe(
      "38.73,-9.18,11.5",
    );
    expect(validateAtlasSearch({ c: "38.73,-9.18" }).c).toBeUndefined();
    expect(validateAtlasSearch({ c: "a,b,c" }).c).toBeUndefined();
  });

  it("only keeps sel when it is a uuid", () => {
    expect(validateAtlasSearch({ sel: UUID }).sel).toBe(UUID);
    expect(validateAtlasSearch({ sel: "not-a-uuid" }).sel).toBeUndefined();
  });
});

describe("parseCamera", () => {
  it("round-trips a serialized camera", () => {
    const s = serializeCamera({
      center: { lat: 38.738, lng: -9.186 },
      zoom: 11.5,
    });
    expect(s).toBe("38.73800,-9.18600,11.50");
    expect(parseCamera(s)).toEqual({ lat: 38.738, lng: -9.186, zoom: 11.5 });
  });

  it("returns null for absent, malformed or out-of-range input", () => {
    expect(parseCamera(undefined)).toBeNull();
    expect(parseCamera("1,2")).toBeNull();
    expect(parseCamera("200,0,5")).toBeNull(); // lat out of range
    expect(parseCamera("0,0,40")).toBeNull(); // zoom out of range
    expect(parseCamera("x,y,z")).toBeNull();
  });
});

describe("atlasFilters", () => {
  it("maps the search filters to the endpoint payload", () => {
    expect(
      atlasFilters({
        journal: "j1",
        from: "2026-01-01",
        to: "2026-02-01",
      }),
    ).toEqual({
      journal_id: "j1",
      start_date: "2026-01-01",
      end_date: "2026-02-01",
    });
    expect(atlasFilters({})).toEqual({
      journal_id: undefined,
      start_date: undefined,
      end_date: undefined,
    });
  });
});
