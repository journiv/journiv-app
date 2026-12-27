import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  PLACE_NAMES,
  photoWithPlace,
  pngWithPlace,
} from "./photoWithPlace.fixture";
import { withoutPlace } from "./withoutPlace";

const read = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

describe("withoutPlace", () => {
  it("removes every form of the place from a photo, and nothing else", () => {
    const original = photoWithPlace();
    const before = read(original);
    const result = withoutPlace(original);
    const after = read(result);
    for (const name of PLACE_NAMES) {
      expect(before).toContain(name);
      expect(after).not.toContain(name);
    }
    // The position in EXIF is numbers: 10°20'30" is three pairs of them.
    const degrees = "\0\0\0\x0a\0\0\0\x01\0\0\0\x14\0\0\0\x01";
    expect(before).toContain(degrees);
    expect(after).not.toContain(degrees);

    expect(result).toHaveLength(original.length);
    for (const kept of ["2024:05:01 10:00:00", 'exif:Keep="yes"', "Caption"])
      expect(after).toContain(kept);
    // The picture itself, from its first table on.
    const picture = (text: string) =>
      text.slice(text.indexOf("\xff\xdb"), text.indexOf("\xff\xd9"));
    expect(picture(after)).toBe(picture(before));
    // The one given is not touched.
    expect(read(original)).toBe(before);
  });

  it("leaves a PNG's text out, and keeps which way is up", () => {
    const original = pngWithPlace();
    const before = read(original);
    const result = withoutPlace(original);
    const after = read(result);
    expect(before).toContain("iTXt");
    expect(after).not.toContain("iTXt");
    expect(after).toContain("IDAT");
    expect(result.slice(-8)).toEqual(original.slice(-8));
    expect(after.slice(-8, -4)).toBe("IEND");

    const degrees = "\0\0\0\x0a\0\0\0\x01\0\0\0\x14\0\0\0\x01";
    expect(before).toContain(degrees);
    expect(after).not.toContain(degrees);
    // Orientation, one number: 6, a quarter turn.
    expect(after).toContain("\x01\x12\0\x03\0\0\0\x01\0\x06");
    expect(after).toContain("2024:05:01 10:00:00");

    // A reader drops a part whose checksum is wrong.
    const start = after.indexOf("eXIf");
    const view = new DataView(result.buffer);
    const end = start + 4 + view.getUint32(start - 4);
    expect(view.getUint32(end)).toBe(crc32(result.subarray(start, end)));
  });

  it("returns the same photo when it says nothing about a place", () => {
    const clean = withoutPlace(photoWithPlace());
    expect(withoutPlace(clean)).toBe(clean);
    const png = withoutPlace(pngWithPlace());
    expect(withoutPlace(png)).toBe(png);
  });

  it("survives a damaged file", () => {
    const original = photoWithPlace();
    for (let length = 0; length < original.length; length += 7)
      withoutPlace(original.slice(0, length));
    const png = pngWithPlace();
    for (let length = 0; length < png.length; length += 7)
      withoutPlace(png.slice(0, length));
  });
});
