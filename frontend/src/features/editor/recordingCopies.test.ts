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

  it("creates no database for someone who never recorded", async () => {
    await restoreRecordings();

    expect(await recordingRepository.exists()).toBe(false);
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
