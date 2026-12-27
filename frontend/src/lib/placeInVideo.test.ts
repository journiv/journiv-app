import { describe, expect, it } from "vitest";
import { placeInVideo } from "./placeInVideo";
import { overwritten, videoWithPlace } from "./videoWithPlace.fixture";

type Bytes = Uint8Array<ArrayBuffer>;
const latin1 = new TextDecoder("latin1");
const join = (parts: (Bytes | string)[]): Bytes =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string"
        ? [...part].map((character) => character.charCodeAt(0))
        : [...part],
    ),
  );
const u32 = (...numbers: number[]): Bytes => {
  const bytes = new Uint8Array(numbers.length * 4);
  const view = new DataView(bytes.buffer);
  numbers.forEach((number, i) => {
    view.setUint32(i * 4, number);
  });
  return bytes;
};
const box = (type: string, ...content: (Bytes | string)[]): Bytes => {
  const inner = join(content);
  return join([u32(inner.length + 8), type, inner]);
};
/** The same with a size of 64 bits. */
const longBox = (type: string, ...content: (Bytes | string)[]): Bytes => {
  const inner = join(content);
  return join([u32(1), type, u32(0, inner.length + 16), inner]);
};

const PLACE = "+10.3417+040.8333/";
const FTYP = box("ftyp", "isom", u32(0));
const PICTURE = "the picture and the sound";
const MDAT = box("mdat", PICTURE);

const hdlr = (handler: string) => box("hdlr", u32(0, 0), handler, u32(0, 0, 0));
const keys = (...names: string[]) =>
  box("keys", u32(0, names.length), ...names.map((name) => box("mdta", name)));
const item = (index: number, value: string) =>
  join([u32(value.length + 24, index), box("data", u32(1, 0), value)]);
const apple = (...content: (Bytes | string)[]) =>
  box("meta", hdlr("mdta"), ...content);
const appleNotes = apple(
  keys(
    "com.apple.quicktime.make",
    "com.apple.quicktime.location.ISO6709",
    "com.apple.quicktime.location.name",
    "com.apple.quicktime.creationdate",
  ),
  box(
    "ilst",
    item(1, "Example"),
    item(2, PLACE),
    item(3, "Exampletown"),
    item(4, "2024-05-01"),
  ),
);
const android = box("udta", box("\xa9xyz", u32(0x001215c7), PLACE));
const loci = box(
  "udta",
  box("loci", u32(0), "\0\0Exampletown\0\0", u32(0x280000, 0xa0000, 0)),
);
const xmp = (type: string, id = "") =>
  box(type, id, '<x exif:GPSLatitude="10,20.5N" a:Keep="yes"/>');

/** A track with its samples in chunks at `at`, one size for each sample. */
const track = (
  handler: string,
  format: Bytes,
  at: number[],
  sizes: number[],
  { perChunk = 1, long = false } = {},
) =>
  box(
    "trak",
    box("tkhd", u32(0, 0, 0)),
    box(
      "mdia",
      hdlr(handler),
      box(
        "minf",
        box(
          "stbl",
          box("stsd", u32(0, 1), format),
          box("stsz", u32(0, 0, sizes.length, ...sizes)),
          box("stsc", u32(0, 1, 1, perChunk, 1)),
          long
            ? box("co64", u32(0, at.length, ...at.flatMap((n) => [0, n])))
            : box("stco", u32(0, at.length, ...at)),
        ),
      ),
    ),
  );

const video = (...inMoov: Bytes[]) =>
  join([FTYP, box("moov", box("mvhd", u32(0)), ...inMoov), MDAT]);

async function clean(original: Bytes) {
  const changes = await placeInVideo(original.length, async (at, length) => {
    // Neither asks for more than there is.
    expect(at + length).toBeLessThanOrEqual(original.length);
    return original.slice(at, at + length);
  });
  if (!changes) return undefined;
  const result = overwritten(original, changes);
  expect(result).toHaveLength(original.length);
  return { changes, text: latin1.decode(result), result };
}

describe("placeInVideo", () => {
  it.each([
    ["Android's", video(android)],
    ["Apple's", video(appleNotes)],
    ["3GPP's", video(loci)],
    ["one in a track", video(box("trak", box("mdia", hdlr("vide")), android))],
    ["XMP in the index", video(box("udta", xmp("XMP_")))],
    ["XMP beside it", join([video(), xmp("uuid", "0123456789abcdef")])],
    [
      "iTunes'",
      video(
        box(
          "udta",
          box(
            "meta",
            u32(0),
            hdlr("mdir"),
            box(
              "ilst",
              box(
                "----",
                box("mean", u32(0), "example"),
                box("name", u32(0), "LOCATION"),
                box("data", u32(1, 0), PLACE),
              ),
            ),
          ),
        ),
      ),
    ],
    ["the index last", join([FTYP, MDAT, box("moov", android)])],
    [
      "sizes of 64 bits",
      join([
        FTYP,
        longBox("mdat", PICTURE),
        longBox("moov", longBox("udta", longBox("\xa9xyz", PLACE))),
      ]),
    ],
    [
      "pictures up to the end",
      join([FTYP, box("moov", android), u32(0), "mdat", PICTURE]),
    ],
  ])("removes %s place, and nothing else", async (_name, original) => {
    const { text, result, changes } = (await clean(original)) ?? {};
    for (const place of ["+10.34", "Exampletown", "10,20.5N"])
      expect(text).not.toContain(place);
    expect(changes?.length).toBeGreaterThan(0);
    const before = latin1.decode(original);
    for (const kept of [PICTURE, "Example\0", "2024-05-01", "yes", "vide"])
      if (before.includes(kept)) expect(text).toContain(kept);
    // Every box is where it was, and there is nothing left to do.
    expect((await clean(result as Bytes))?.text).toBe(text);
  });

  // AVFoundation shows none of the notes after an entry without a name.
  it("keeps the place's entries in the list, empty", async () => {
    const { text } = (await clean(video(appleNotes))) ?? {};
    expect(text).toContain(`com.apple.quicktime.${"x".repeat(16)}`);
    expect(text).toContain(`\0\x01\0\0\0\0${" ".repeat(PLACE.length)}`);
    expect(text).not.toContain("free");
  });

  it("cleans a real file", async () => {
    const original = videoWithPlace();
    const { text } = (await clean(original)) ?? {};
    expect(latin1.decode(original)).toContain(PLACE);
    expect(text).not.toContain("+10.34");
    expect(text).not.toContain("loci");
    expect(text).toContain("2024-05-01T10:00:00Z");
  });

  it.each([[false], [true]])(
    "removes positions over time (64 bits: %s)",
    async (long) => {
      const samples = "AAAApictureBBBBBBCCsound";
      const at = FTYP.length + 8;
      const original = join([
        FTYP,
        box("mdat", samples),
        box(
          "moov",
          track("vide", box("avc1"), [at + 4], [7]),
          track("camm", box("camm"), [at, at + 11], [2, 2, 6, 2], {
            perChunk: 2,
            long,
          }),
        ),
      ]);
      const { text, result } = (await clean(original)) ?? {};
      expect(text).toContain("\0\0\0\0picture\0\0\0\0\0\0\0\0sound");
      expect(text).not.toContain("camm");
      expect(text).toContain("avc1");
      expect((await clean(result as Bytes))?.changes).toEqual([]);
    },
  );

  it("removes an iPhone's own notes over time only if they name a place", async () => {
    const samples = "NOTES";
    const make = (key: string) =>
      join([
        FTYP,
        box("mdat", samples),
        box(
          "moov",
          track("meta", box("mebx", box("keys", key)), [FTYP.length + 8], [5]),
        ),
      ]);
    const face = await clean(make("com.apple.quicktime.detected-face"));
    expect(face?.changes).toEqual([]);
    const place = await clean(make("com.apple.quicktime.location.ISO6709"));
    expect(place?.text).not.toContain(samples);
  });

  it("removes subtitles only if a drone wrote its position there", async () => {
    const make = (text: string) =>
      join([
        FTYP,
        box("mdat", text),
        box(
          "moov",
          track("sbtl", box("tx3g"), [FTYP.length + 8], [text.length]),
        ),
      ]);
    expect((await clean(make("Hello there")))?.changes).toEqual([]);
    const drone = await clean(make("[latitude: 10.34170]"));
    expect(drone?.text).not.toContain("latitude");
  });

  it("changes nothing in a file without a place", async () => {
    const original = video(
      track("vide", box("avc1"), [0], [1]),
      apple(keys("com.apple.quicktime.make"), box("ilst", item(1, "Example"))),
      box("udta", box("\xa9too", "Example"), u32(0)),
    );
    expect((await clean(original))?.changes).toEqual([]);
  });

  it("doesn't read the pictures", async () => {
    const moov = box("moov", android);
    const long = join([u32(1), "mdat", u32(2, 0)]);
    const start = FTYP.length + 2 * 2 ** 32;
    let total = 0;
    const changes = await placeInVideo(
      start + moov.length,
      async (at, length) => {
        total += length;
        const file = at >= start ? moov : join([FTYP, long]);
        const from = at >= start ? at - start : at;
        return file.slice(from, from + length);
      },
    );
    expect(total).toBeLessThan(200);
    expect(changes?.[0]?.at).toBeGreaterThan(start);
  });

  const cameras = track("camm", box("camm"), [9], [4]);
  it.each([
    ["another kind", join([u32(0x1a45dfa3), "webm and so on"])],
    ["no index", join([FTYP, MDAT])],
    ["an empty file", join([])],
    ["a compressed index", video(box("cmov", "x"))],
    ["a dashcam's hidden list", video(box("gps ", u32(1, 1)))],
    ["positions in fragments", video(box("mvex"), cameras)],
    [
      "positions outside the file",
      video(track("camm", box("camm"), [9999], [4])),
    ],
    [
      "positions without a table",
      video(box("trak", box("mdia", hdlr("camm")))),
    ],
  ])("can't say for %s", async (_name, original) => {
    expect(await clean(original)).toBeUndefined();
  });

  it("can't say for a file that was cut off", async () => {
    const original = join([FTYP, MDAT, box("moov", appleNotes, android, loci)]);
    for (let length = 0; length < original.length; length++)
      expect(await clean(original.slice(0, length))).toBeUndefined();
  });

  it("passes on what goes wrong with reading", async () => {
    const reading = placeInVideo(100, async () => {
      throw new Error("gone");
    });
    await expect(reading).rejects.toThrow("gone");
  });
});
