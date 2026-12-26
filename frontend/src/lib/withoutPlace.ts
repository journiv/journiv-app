/**
 * A photo without the place it was taken, for a copy that leaves the journal.
 *
 * The picture is not encoded again. What names the place is overwritten where
 * it stands, because other parts of a file (the HDR layer of a phone's photo,
 * for one) are found by their distance from its start. The date, the rotation
 * and the camera stay. Returns the same array when there was nothing to remove.
 */
export function withoutPlace(
  original: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  if (isPng(original)) return withoutPngNotes(original);
  const bytes = original.slice();
  // One character for each byte, so positions in the two are the same.
  const text = new TextDecoder("latin1").decode(bytes);
  const found = [
    blankGps(bytes, text),
    blankXmp(bytes, text),
    blankIptc(bytes, text),
    blankIso6709(bytes, text),
  ];
  return found.includes(true) ? bytes : original;
}

const SPACE = 0x20;

/** Sizes of the EXIF value types, by their number. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const GPS_POINTER = 0x8825;

/** EXIF is a small TIFF file inside the photo, whatever the photo's format, and
 *  a file can hold several photos. */
function blankGps(bytes: Uint8Array, text: string): boolean {
  let found = false;
  const view = new DataView(bytes.buffer);
  for (const { index: start } of text.matchAll(/II\*\0|MM\0\*/g)) {
    const little = text[start] === "I";
    const u16 = (at: number) => view.getUint16(at, little);
    const u32 = (at: number) => view.getUint32(at, little);
    /** Where a list of entries is, and how many it has. None if this only
     *  looked like EXIF. */
    const list = (at: number): [at: number, count: number] => {
      if (at + 2 > bytes.length) return [at, 0];
      const count = u16(at);
      return [at + 2, at + 2 + count * 12 <= bytes.length ? count : 0];
    };
    if (start + 8 > bytes.length) continue;
    const [main, mainCount] = list(start + u32(start + 4));
    for (let i = 0; i < mainCount; i++) {
      const pointer = main + i * 12;
      if (u16(pointer) !== GPS_POINTER) continue;
      const [gps, count] = list(start + u32(pointer + 8));
      if (!count) continue;
      for (let entry = gps; entry < gps + count * 12; entry += 12) {
        const size = (TYPE_SIZE[u16(entry + 2)] ?? 0) * u32(entry + 4);
        const value = start + u32(entry + 8);
        if (size > 4 && value + size <= bytes.length)
          bytes.fill(0, value, value + size);
      }
      // An empty list: its count comes before the entries.
      bytes.fill(0, gps - 2, gps + count * 12);
      found = true;
    }
  }
  return found;
}

const XMP_PLACES =
  "(GPS\\w{0,40}|City|State|Country|CountryCode|CountryName|ProvinceState|Sublocation|WorldRegion|Location|LocationName|LocationShown|LocationCreated)";

/** XMP is XML, with a place as an attribute or as an element. */
function blankXmp(bytes: Uint8Array, text: string): boolean {
  let found = false;
  for (const pattern of [
    new RegExp(`:${XMP_PLACES}\\s*=\\s*(?:"([^"<]+)"|'([^'<]+)')`, "g"),
    new RegExp(
      `:${XMP_PLACES}(?:\\s(?:[^<>/]|/(?!>)){0,400})?>([\\s\\S]*?)</[\\w-]{1,40}:\\1>`,
      "g",
    ),
  ])
    for (const match of text.matchAll(pattern)) {
      const value = match[2] ?? match[3] ?? "";
      if (!value.trim()) continue;
      const from = match.index + match[0].lastIndexOf(value);
      bytes.fill(SPACE, from, from + value.length);
      found = true;
    }
  return found;
}

/** Sublocation, city, state, country code and country. */
const IPTC_PLACES = [92, 90, 95, 100, 101];

const IPTC_START = new RegExp(`8BIM${String.fromCharCode(4, 4)}`, "g");

/** IPTC is what photo programs write names of places to. */
function blankIptc(bytes: Uint8Array, text: string): boolean {
  let found = false;
  // Then a name, padded to an even length, and the size of what follows.
  for (const { index } of text.matchAll(IPTC_START)) {
    const name = index + 6;
    let at = name + (((bytes[name] ?? 0) + 2) & ~1) + 4;
    while (bytes[at] === 0x1c && at + 5 <= bytes.length) {
      const size = ((bytes[at + 3] ?? 0) << 8) | (bytes[at + 4] ?? 0);
      const value = at + 5;
      if (
        bytes[at + 1] === 2 &&
        IPTC_PLACES.includes(bytes[at + 2] ?? 0) &&
        text.slice(value, value + size).trim()
      ) {
        bytes.fill(SPACE, value, value + size);
        found = true;
      }
      at = value + size;
    }
  }
  return found;
}

/** The short video some phones keep in a photo has it as `+48.8584+002.2945/`. */
function blankIso6709(bytes: Uint8Array, text: string): boolean {
  let found = false;
  for (const { index, 0: place } of text.matchAll(
    /[+-]\d{2}\.\d{2,9}[+-]\d{3}\.\d{2,9}(?:[+-]\d{1,6}(?:\.\d{1,9})?)?\//g,
  )) {
    bytes.fill(SPACE, index, index + place.length);
    found = true;
  }
  return found;
}

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (bytes: Uint8Array) =>
  PNG_START.every((byte, i) => bytes[i] === byte);

/** A PNG's notes can be compressed, and each carries a checksum. Nothing points
 *  at them, so they are left out as a whole. */
function withoutPngNotes(
  bytes: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer);
  const kept = [bytes.subarray(0, 8)];
  let at = 8;
  let size = 8;
  while (at + 12 <= bytes.length) {
    const end = Math.min(at + 12 + view.getUint32(at), bytes.length);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (!["eXIf", "tEXt", "zTXt", "iTXt"].includes(type)) {
      kept.push(bytes.subarray(at, end));
      size += end - at;
    }
    at = end;
  }
  if (size === at) return bytes;
  const result = new Uint8Array(size);
  let to = 0;
  for (const part of kept) {
    result.set(part, to);
    to += part.length;
  }
  return result;
}
