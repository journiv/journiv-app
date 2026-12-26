import { blankPlace } from "./withoutPlace";

/** What to write over a file at a position: these bytes, or zeros. */
export type Change =
  | { at: number; data: Uint8Array<ArrayBuffer> }
  | { at: number; length: number };

type Read = (at: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;

/**
 * Where an MP4 or MOV says the place it was taken, as changes that remove it.
 *
 * Nothing may move, because tables in the file point to positions in it. So a
 * part that goes becomes a `free` box of the same size, filled with zeros. The
 * picture and the sound are neither read nor changed, whatever their size.
 *
 * Undefined when that can't be said for sure: another kind of file, a damaged
 * one, or one with positions that can't be reached.
 */
export async function placeInVideo(
  size: number,
  read: Read,
): Promise<Change[] | undefined> {
  try {
    return await findPlace(size, read);
  } catch (caught) {
    if (caught instanceof Unclear) return undefined;
    throw caught;
  }
}

class Unclear extends Error {}

/** The index of a long video takes a few megabytes. */
const MAX_PART = 32 * 1024 * 1024;
const MAX_SUBTITLES = 1024 * 1024;

const FIRST = ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"];
/** Recordings, and lists of positions in them. */
const NO_NOTES = ["ftyp", "styp", "mdat", "moof", "mfra", "sidx", "wide"];

const PLACE_BOXES = ["\xa9xyz", "loci", "GPMF"];
/** Dashcams list positions here that are hidden between the pictures. */
const HIDDEN = ["gps ", "GPS "];
const PLACE_KEY =
  /location|gps|latitude|longitude|geotag|(?:^|[._-])(?:city|country|address|altitude)(?:[._-]|$)/i;

/** Tracks with something to see or hear, or that count time. */
const KEPT_TRACKS = ["vide", "soun", "auxv", "pict", "tmcd", "clcp", "hint"];
const SYSTEM_TRACKS = ["odsm", "sdsm"];
const TEXT_TRACKS = ["text", "sbtl", "subt"];
const PLACE_WORD =
  /location|gps|latitude|longitude|geotag|city|country|address|altitude/i;
/** Drones write their position into the subtitles. */
const PLACE_IN_TEXT = /gps|latitude|longitude|\d\.\d{4}/i;

type Box = { type: string; start: number; body: number; end: number };

const latin1 = new TextDecoder("latin1");
const textOf = (bytes: Uint8Array, from: number, to: number) =>
  latin1.decode(bytes.subarray(from, to));

/** The box at `at`, which must end by `limit`. */
function boxAt(bytes: Uint8Array, at: number, limit: number): Box {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (at + 8 > bytes.length) throw new Unclear();
  let size = view.getUint32(at);
  let header = 8;
  if (size === 1) {
    if (at + 16 > bytes.length) throw new Unclear();
    size = Number(view.getBigUint64(at + 8));
    header = 16;
  }
  if (size < header || at + size > limit) throw new Unclear();
  return {
    type: textOf(bytes, at + 4, at + 8),
    start: at,
    body: at + header,
    end: at + size,
  };
}

async function findPlace(size: number, read: Read): Promise<Change[]> {
  const changes: Change[] = [];
  let index = false;
  for (let at = 0; size - at >= 8; ) {
    const head = await read(at, Math.min(16, size - at));
    // Zero is "up to the end of the file".
    const last = new DataView(head.buffer, head.byteOffset).getUint32(0) === 0;
    const { type, body, end } = last
      ? { type: textOf(head, 4, 8), body: 8, end: size - at }
      : boxAt(head, 0, size - at);
    if (at === 0 && !FIRST.includes(type)) throw new Unclear();
    if (type === "moov") index = true;
    if (!NO_NOTES.includes(type)) {
      const padding = type === "free" || type === "skip";
      if (end <= MAX_PART) {
        const part = new Part(at, await read(at, end), size, read);
        const box = { type, start: 0, body, end };
        await part.clean(box);
        changes.push(...part.changes);
      } else if (!padding) throw new Unclear();
    }
    at += end;
  }
  if (!index) throw new Unclear();
  return changes;
}

/** One part of the file that isn't pictures or sound, in memory. */
class Part {
  readonly changes: Change[] = [];
  private readonly view: DataView;
  private inFragments = false;

  constructor(
    private readonly at: number,
    private readonly bytes: Uint8Array<ArrayBuffer>,
    private readonly fileSize: number,
    private readonly read: Read,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  async clean(box: Box): Promise<void> {
    if (PLACE_BOXES.includes(box.type)) return this.erase(box);
    if (HIDDEN.includes(box.type) || box.type === "cmov") throw new Unclear();
    switch (box.type) {
      case "moov":
        this.inFragments = this.boxes(box).some((b) => b.type === "mvex");
        return this.cleanInside(box);
      case "trak":
        return this.cleanTrack(box);
      case "mdia":
      case "minf":
        return this.cleanInside(box);
      case "udta":
        await this.cleanInside(box);
        return this.blankNotes(box);
      case "meta":
        this.cleanMeta(box);
        return this.blankNotes(box);
      case "mvhd":
      case "tkhd":
      case "mdhd":
      case "hdlr":
      case "stbl":
        return;
      default:
        return this.blankNotes(box);
    }
  }

  private async cleanInside(box: Box) {
    for (const inner of this.boxes(box)) await this.clean(inner);
  }

  private boxes({ body, end }: Pick<Box, "body" | "end">): Box[] {
    const found: Box[] = [];
    for (let at = body; end - at >= 8; ) {
      // Zeros fill up what is left.
      if (this.bytes.subarray(at, end).every((byte) => byte === 0)) break;
      const box = boxAt(this.bytes, at, end);
      found.push(box);
      at = box.end;
    }
    return found;
  }

  private only(box: Box, type: string): Box {
    const found = this.boxes(box).find((inner) => inner.type === type);
    if (!found) throw new Unclear();
    return found;
  }

  private erase({ start, body, end }: Box) {
    const type = new TextEncoder().encode("free");
    this.bytes.set(type, start + 4);
    this.changes.push({ at: this.at + start + 4, data: type });
    if (end === body) return;
    this.bytes.fill(0, body, end);
    this.changes.push({ at: this.at + body, length: end - body });
  }

  /** The forms that photos have too: XMP, EXIF and a position as text. */
  private blankNotes({ body, end }: Box) {
    const before = this.bytes.slice(body, end);
    const after = blankPlace(before);
    if (after === before) return;
    this.bytes.set(after, body);
    this.changes.push({ at: this.at + body, data: after });
  }

  /** A list of values, whose names are in a list of their own. */
  private cleanMeta(box: Box) {
    // QuickTime has the boxes right here, MP4 after a version number.
    const quickTime = textOf(this.bytes, box.body + 4, box.body + 8) === "hdlr";
    const inner = this.boxes({
      body: quickTime ? box.body : box.body + 4,
      end: box.end,
    });
    const keys = inner.find(({ type }) => type === "keys");
    const names = keys ? this.keyNames(keys) : [];
    for (const { at, name } of names)
      if (PLACE_KEY.test(name))
        this.fill(at + name.search(PLACE_WORD), at + name.length, "x");
    for (const list of inner.filter(({ type }) => type === "ilst"))
      for (const item of this.boxes(list)) {
        const key = names[this.view.getUint32(item.start + 4) - 1];
        if (key) {
          // Readers give up on the whole list at an entry without a name.
          if (PLACE_KEY.test(key.name)) this.blankValue(item);
          continue;
        }
        const freeForm =
          item.type === "----" &&
          this.boxes(item)
            .filter(({ type }) => type === "name")
            .some(({ body, end }) =>
              PLACE_KEY.test(textOf(this.bytes, body, end)),
            );
        if (PLACE_BOXES.includes(item.type) || freeForm) this.erase(item);
      }
    for (const xml of inner)
      if (PLACE_BOXES.includes(xml.type)) this.erase(xml);
  }

  /** The value of an entry, after its type and language. */
  private blankValue(item: Box) {
    for (const { type, body, end } of this.boxes(item)) {
      if (type !== "data" || body + 8 > end) throw new Unclear();
      const isText = this.view.getUint32(body) === 1;
      this.fill(body + 8, end, isText ? " " : "\0");
    }
  }

  private fill(from: number, to: number, character: string) {
    this.bytes.fill(character.charCodeAt(0), from, to);
    const data = this.bytes.slice(from, to);
    this.changes.push({ at: this.at + from, data });
  }

  private keyNames({ body, end }: Box): { at: number; name: string }[] {
    const names: { at: number; name: string }[] = [];
    for (let at = body + 8; end - at >= 8; ) {
      const size = this.view.getUint32(at);
      if (size < 8 || at + size > end) throw new Unclear();
      names.push({ at: at + 8, name: textOf(this.bytes, at + 8, at + size) });
      at += size;
    }
    return names;
  }

  private async cleanTrack(track: Box) {
    const media = this.only(track, "mdia");
    const { body } = this.only(media, "hdlr");
    const handler = textOf(this.bytes, body + 8, body + 12);
    if (![...KEPT_TRACKS, ...SYSTEM_TRACKS].includes(handler)) {
      const table = this.only(this.only(media, "minf"), "stbl");
      const samples = await this.placeSamples(handler, table);
      if (samples) {
        this.changes.push(...samples);
        return this.erase(track);
      }
    }
    await this.cleanInside(track);
  }

  /** Where the positions of a track over time are, if it has any. */
  private async placeSamples(handler: string, table: Box) {
    const formats = this.only(table, "stsd");
    const format = textOf(this.bytes, formats.body + 12, formats.body + 16);
    // An iPhone's own notes say what they are about: mostly not the place.
    if (
      format === "mebx" &&
      !PLACE_KEY.test(textOf(this.bytes, formats.body, formats.end))
    )
      return undefined;
    if (this.inFragments) throw new Unclear();
    const samples = this.samples(table);
    if (!TEXT_TRACKS.includes(handler)) return samples;

    const size = samples.reduce((sum, { length }) => sum + length, 0);
    if (size > MAX_SUBTITLES) throw new Unclear();
    for (const { at, length } of samples) {
      const text = latin1.decode(await this.read(at, length));
      // Two bytes for each character leave zeros between Latin ones.
      if (PLACE_IN_TEXT.test(text.replaceAll("\0", ""))) return samples;
    }
    return undefined;
  }

  /** A table's numbers, `width` for each entry, after `skip` bytes. */
  private table(box: Box, skip: number, count: number, width = 1): number[] {
    const from = box.body + skip;
    if (from + count * width * 4 > box.end) throw new Unclear();
    return Array.from({ length: count * width }, (_, i) =>
      this.view.getUint32(from + i * 4),
    );
  }

  private samples(table: Box): { at: number; length: number }[] {
    const sizes = this.only(table, "stsz");
    const [same = 0, count = 0] = this.table(sizes, 4, 2);
    const each = same ? [] : this.table(sizes, 12, count);

    const runs = this.only(table, "stsc");
    const [runCount = 0] = this.table(runs, 4, 1);
    const run = this.table(runs, 8, runCount, 3);

    const long = this.boxes(table).find(({ type }) => type === "co64");
    const chunks = long ?? this.only(table, "stco");
    const [chunkCount = 0] = this.table(chunks, 4, 1);
    const numbers = this.table(chunks, 8, chunkCount, long ? 2 : 1);

    const found: { at: number; length: number }[] = [];
    let sample = 0;
    let current = 0;
    for (let chunk = 0; chunk < chunkCount && sample < count; chunk++) {
      while (chunk + 1 >= (run[(current + 1) * 3] ?? Number.POSITIVE_INFINITY))
        current++;
      const here = Math.min(run[current * 3 + 1] ?? 0, count - sample);
      let length = same * here;
      if (!same) for (let i = 0; i < here; i++) length += each[sample + i] ?? 0;
      sample += here;
      const at = long
        ? (numbers[chunk * 2] ?? 0) * 2 ** 32 + (numbers[chunk * 2 + 1] ?? 0)
        : (numbers[chunk] ?? 0);
      if (at + length > this.fileSize) throw new Unclear();
      const before = found.at(-1);
      if (before && before.at + before.length === at) before.length += length;
      else if (length) found.push({ at, length });
    }
    if (sample < count) throw new Unclear();
    return found;
  }
}
