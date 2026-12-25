import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingCopies } from "./recordingCopies";
import {
  blobToArrayBuffer,
  closeRecordingDb,
  recordingRepository,
  type RecordingSession,
} from "./recordingRepository";
import { restoreRecordings } from "./restoreRecordings";

/** The phone's folder: path to content. */
const files = vi.hoisted(() => new Map<string, Buffer>());
const Filesystem = vi.hoisted(() => ({
  mkdir: vi.fn(),
  readdir: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  deleteFile: vi.fn(),
}));
vi.mock("../../platform/nativePlugins", () => ({
  Directory: { LibraryNoCloud: "LIBRARY_NO_CLOUD" },
  Encoding: { UTF8: "utf8" },
  Filesystem,
}));

const session = (over: Partial<RecordingSession> = {}): RecordingSession => ({
  id: "rec-1",
  userId: "user-1",
  draftKey: "user-1:new:abc",
  mimeType: "audio/mp4",
  startedAt: "2026-09-19T14:30:00.000Z",
  updatedAt: "2026-09-19T14:30:00.000Z",
  durationMs: 0,
  chunkCount: 0,
  status: "recording",
  anchor: { index: 4, before: "before", after: "after" },
  ...over,
});
const bytes = (...values: number[]) => new Uint8Array(values).buffer;

async function record(over: Partial<RecordingSession> = {}) {
  const made = session(over);
  await recordingRepository.createSession(made);
  await recordingRepository.appendChunk(made.id, 0, bytes(0, 255, 128));
  await recordingRepository.appendChunk(made.id, 1, bytes(7));
  return made;
}

async function audioOf(id: string) {
  const stored = await recordingRepository.readSession(id);
  const file = stored && (await recordingRepository.assemble(stored));
  return file && Array.from(new Uint8Array(await blobToArrayBuffer(file)));
}

/** Waits until every copy asked for so far is written or deleted. */
const settled = () => recordingCopies.enqueue(async () => {});

async function clearDatabase() {
  await settled();
  await closeRecordingDb();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("journiv-recordings");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/** What iOS does: everything the page stored is gone at once. */
async function clearWebStorage() {
  await clearDatabase();
  localStorage.clear();
}

/** Makes reading each copy take four seconds: a restore of two is slower than
 *  any one file may be. */
function readSlowly() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const read = Filesystem.readFile.getMockImplementation();
  Filesystem.readFile.mockImplementation(async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    return read?.(options);
  });
}

/** Lets fake time pass until `work` is done. */
async function finish(work: Promise<unknown>) {
  let done = false;
  void work.finally(() => {
    done = true;
  });
  while (!done) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

beforeEach(() => {
  files.clear();
  localStorage.clear();
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  Filesystem.mkdir.mockRejectedValue(new Error("exists"));
  Filesystem.readdir.mockImplementation(async () => ({
    files: [...files].map(([path, content]) => ({
      name: path.split("/")[1],
      size: content.length,
    })),
  }));
  Filesystem.readFile.mockImplementation(async ({ path, encoding }) => ({
    data: files.get(path)?.toString(encoding ?? "base64"),
  }));
  Filesystem.writeFile.mockImplementation(async ({ path, data, encoding }) => {
    files.set(path, Buffer.from(data, encoding ?? "base64"));
  });
  Filesystem.deleteFile.mockImplementation(async ({ path }) => {
    files.delete(path);
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await settled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the app's second copy of recordings", () => {
  it("brings back a recording that was cut off, with its audio", async () => {
    await restoreRecordings();
    const made = await record();
    await clearWebStorage();

    await restoreRecordings();

    expect(await recordingRepository.listUnfinished("user-1")).toEqual([made]);
    expect(await audioOf("rec-1")).toEqual([0, 255, 128, 7]);
    expect(files.size).toBe(3);
  });

  it("keeps the final length, so missing audio is noticed", async () => {
    await record();
    await recordingRepository.updateSession("rec-1", {
      status: "stopped",
      chunkCount: 3,
    });
    await clearWebStorage();

    await restoreRecordings();

    const stored = await recordingRepository.readSession("rec-1");
    expect(stored?.chunkCount).toBe(3);
    expect(await audioOf("rec-1")).toBeNull();
  });

  it("does not bring back an uploaded one, even if deleting its copy failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreRecordings();
    await record();
    await settled();
    Filesystem.deleteFile.mockRejectedValueOnce(new Error("busy"));
    await recordingRepository.deleteSession("rec-1");
    await settled();
    expect(files.size).toBe(3);

    await restoreRecordings();

    expect(await recordingRepository.listAll()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("starts again after a restore that was cut short", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreRecordings();
    await record({ id: "a" });
    await record({ id: "b" });
    // Only the database is lost: the note that copies match it is still there.
    await clearDatabase();
    const addMissing = recordingRepository.addMissing;
    vi.spyOn(recordingRepository, "addMissing")
      .mockImplementationOnce(addMissing)
      .mockRejectedValueOnce(new Error("closed"));
    await restoreRecordings();
    expect(files.size).toBe(6);

    await restoreRecordings();

    expect(await audioOf("a")).toEqual([0, 255, 128, 7]);
    expect(await audioOf("b")).toEqual([0, 255, 128, 7]);
  });

  it("copies only the audio that has no whole copy", async () => {
    await restoreRecordings();
    await record();
    await settled();
    const [, first, second] = files.keys();
    files.delete(first);
    files.set(second, Buffer.alloc(0));
    Filesystem.writeFile.mockClear();

    await restoreRecordings();

    expect(files.get(first)).toEqual(Buffer.from([0, 255, 128]));
    expect(files.get(second)).toEqual(Buffer.from([7]));
    await restoreRecordings();
    // The session itself twice, and each piece once.
    expect(Filesystem.writeFile).toHaveBeenCalledTimes(4);
  });

  it("deletes one account's copies, also those the database lost", async () => {
    await record({ id: "lost" });
    await clearWebStorage();
    await record({ id: "mine" });
    await record({ id: "theirs", userId: "user-2" });

    await recordingRepository.deleteForUser("user-1");

    expect(files.size).toBe(3);
    expect(await recordingRepository.listAll()).toHaveLength(1);
  });

  it("says so when an account's copies could not be deleted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await record();
    await settled();
    Filesystem.deleteFile.mockRejectedValue(new Error("busy"));

    await expect(recordingRepository.deleteForUser("user-1")).rejects.toThrow();
  });

  it("brings them back when the browser can't list its databases", async () => {
    await restoreRecordings();
    await record();
    // Only the database is lost.
    await clearDatabase();
    vi.spyOn(indexedDB, "databases").mockRejectedValue(new Error("no"));

    await restoreRecordings();

    expect(await audioOf("rec-1")).toEqual([0, 255, 128, 7]);
  });

  it("brings back the others when a copy was cut off or can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreRecordings();
    for (const id of ["a", "b", "c"]) await record({ id });
    await clearWebStorage();
    const names = [...files.keys()];
    files.set(names[0], Buffer.from([0x7b, 0x22, 0xc3]));
    const read = Filesystem.readFile.getMockImplementation();
    Filesystem.readFile.mockImplementation(async (options) => {
      // One piece of the second recording.
      if (options.path === names[4]) throw new Error("disk");
      return read?.(options);
    });

    await restoreRecordings();
    expect((await recordingRepository.listAll()).map(({ id }) => id)).toEqual([
      "c",
    ]);
    expect(files.size).toBe(9);

    Filesystem.readFile.mockImplementation(read as never);
    await restoreRecordings();
    expect(await audioOf("b")).toEqual([0, 255, 128, 7]);
  });

  it("deletes an account's recordings also while they are being restored", async () => {
    await restoreRecordings();
    await record();
    await clearWebStorage();

    const restoring = restoreRecordings();
    await recordingRepository.deleteForUser("user-1");
    await restoring;

    expect(await recordingRepository.listAll()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("finds and discards a recording that is still being restored", async () => {
    await restoreRecordings();
    const made = await record();
    await clearWebStorage();

    let restoring = restoreRecordings();
    expect(await recordingRepository.listUnfinished("user-1")).toEqual([made]);
    await restoring;

    localStorage.clear();
    restoring = restoreRecordings();
    await recordingRepository.deleteSession(made.id);
    await restoring;
    expect(await recordingRepository.listAll()).toEqual([]);
  });

  it("waits for a slow restore before listing or deleting a recording", async () => {
    await restoreRecordings();
    const other = await record({ id: "a" });
    const unwanted = await record({ id: "b" });
    await clearWebStorage();
    readSlowly();

    const restoring = restoreRecordings();
    const listing = recordingRepository.listUnfinished("user-1");
    const deleting = recordingRepository.deleteSession(unwanted.id);
    await finish(restoring);

    expect(await listing).toContainEqual(other);
    await deleting;
    expect(await recordingRepository.listAll()).toEqual([other]);
  });

  it("doesn't call audio deleted when it can't tell whose it is", async () => {
    await record();
    await clearWebStorage();
    const session = [...files.keys()].find((path) => path.endsWith(".json"));
    files.set(session as string, Buffer.from('{"id":"cut o'));

    await expect(recordingRepository.deleteForUser("user-1")).rejects.toThrow();
    // Nor is it deleted: it may be someone else's.
    expect(files.size).toBe(3);
  });

  it("can still tell whose audio is left after a failed deletion", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await record();
    await settled();
    // Whichever of the three files comes last can't be deleted.
    const remove = Filesystem.deleteFile.getMockImplementation();
    Filesystem.deleteFile.mockImplementation(async (options) => {
      if (files.size === 1) throw new Error("busy");
      return remove?.(options);
    });
    await expect(recordingRepository.deleteForUser("user-1")).rejects.toThrow();
    expect(files.size).toBe(1);

    Filesystem.deleteFile.mockImplementation(remove as never);
    await recordingRepository.deleteForUser("user-1");
    expect(files.size).toBe(0);
  });

  it("deletes what it can of an account when a copy can't be read", async () => {
    await record({ id: "a" });
    await clearWebStorage();
    await record({ id: "b" });
    await settled();
    Filesystem.readFile.mockRejectedValueOnce(new Error("disk"));

    await expect(recordingRepository.deleteForUser("user-1")).rejects.toThrow();
    expect(await recordingRepository.listAll()).toEqual([]);
    expect(files.size).toBe(3);
  });

  it("does nothing in a browser", async () => {
    vi.stubGlobal("Capacitor", undefined);
    await restoreRecordings();
    await record();
    await recordingRepository.deleteForUser("user-1");

    for (const method of Object.values(Filesystem))
      expect(method).not.toHaveBeenCalled();
  });
});
