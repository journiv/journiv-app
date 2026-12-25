import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DurableDraftDelta } from "./draftCanonical";
import { draftCopies } from "./draftCopies";
import {
  closeDraftDb,
  draftRepository,
  type EditorDraftV1,
} from "./draftRepository";
import { restoreDrafts } from "./restoreDrafts";

/** The phone's folder: path to content, which may be cut off anywhere. */
const files = vi.hoisted(() => new Map<string, string | Buffer>());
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

const draft = (over: Partial<EditorDraftV1> = {}): EditorDraftV1 => ({
  key: "user-1:entry:entry-1",
  userId: "user-1",
  title: "A rainy morning",
  contentDelta: {
    ops: [{ insert: "Kaffee, während es regnet ☕\n" }],
  } as unknown as DurableDraftDelta,
  modifiedAt: "2026-08-24T08:31:00Z",
  dirty: true,
  ...over,
});

const copies = () =>
  [...files.values()].map(
    (text) => (JSON.parse(String(text)) as EditorDraftV1).key,
  );
/** Waits until every copy asked for so far is written or deleted. */
const settled = () => draftCopies.enqueue(async () => {});

/** What iOS does: everything the page stored is gone at once. */
async function clearWebStorage() {
  await settled();
  await closeDraftDb();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("journiv");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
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
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
  });
  Filesystem.mkdir.mockRejectedValue(new Error("exists"));
  Filesystem.readdir.mockImplementation(async () => ({
    files: [...files.keys()].map((path) => ({ name: path.split("/")[1] })),
  }));
  Filesystem.readFile.mockImplementation(async ({ path, encoding }) => {
    const content = Buffer.from(files.get(path) as string);
    return {
      // Like the shell, which refuses text it can't decode.
      data: encoding
        ? new TextDecoder(encoding, { fatal: true }).decode(content)
        : content.toString("base64"),
    };
  });
  Filesystem.writeFile.mockImplementation(async ({ path, data }) => {
    files.set(path, data);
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

describe("the app's second copy of drafts", () => {
  it("brings back drafts the phone cleared", async () => {
    await restoreDrafts();
    await draftRepository.write(draft());
    await clearWebStorage();

    await restoreDrafts();

    expect(await draftRepository.read(draft().key)).toEqual(draft());
    expect(copies()).toEqual([draft().key]);
  });

  it("does not bring back a finished draft, even if deleting its copy failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreDrafts();
    await draftRepository.write(draft());
    await settled();
    Filesystem.deleteFile.mockRejectedValueOnce(new Error("busy"));
    await draftRepository.delete(draft().key);
    await settled();
    expect(copies()).toHaveLength(1);

    await restoreDrafts();

    expect(await draftRepository.listAll()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("starts again after a restore that was cut short", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreDrafts();
    await draftRepository.write(draft());
    await clearWebStorage();
    Filesystem.readFile.mockRejectedValueOnce(new Error("busy"));
    await restoreDrafts();
    expect(copies()).toHaveLength(1);

    await restoreDrafts();

    expect(await draftRepository.read(draft().key)).toEqual(draft());
  });

  it("brings back the others when a copy was cut off or can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await restoreDrafts();
    for (const id of ["a", "b", "c"])
      await draftRepository.write(draft({ key: `user-1:new:${id}` }));
    await clearWebStorage();
    const [cut, broken] = [...files.keys()];
    // The first byte of "ü" without its second.
    files.set(cut, Buffer.from([0x7b, 0x22, 0xc3]));
    const read = Filesystem.readFile.getMockImplementation();
    Filesystem.readFile.mockImplementation(async (options) => {
      if (options.path === broken) throw new Error("disk");
      return read?.(options);
    });

    await restoreDrafts();
    expect(await draftRepository.listAll()).toHaveLength(1);
    // Nothing was deleted, in case it can be read next time.
    expect(files.size).toBe(3);

    Filesystem.readFile.mockImplementation(read as never);
    await restoreDrafts();
    expect(await draftRepository.listAll()).toHaveLength(2);
    expect(files.size).toBe(2);
  });

  it("deletes an account's drafts also while they are being restored", async () => {
    await restoreDrafts();
    await draftRepository.write(draft());
    await clearWebStorage();

    const restoring = restoreDrafts();
    await draftRepository.deleteForUser("user-1");
    await restoring;

    expect(await draftRepository.listAll()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("finds and discards a draft that is still being restored", async () => {
    await restoreDrafts();
    await draftRepository.write(draft());
    await clearWebStorage();

    let restoring = restoreDrafts();
    expect(await draftRepository.read(draft().key)).toEqual(draft());
    await restoring;

    // One that was restored already, by a restore that was then cut short.
    localStorage.clear();
    restoring = restoreDrafts();
    await draftRepository.delete(draft().key);
    await restoring;
    expect(await draftRepository.listAll()).toEqual([]);
  });

  it("waits for a slow restore before reading or deleting a draft", async () => {
    const other = draft({ key: "user-1:entry:entry-2" });
    await restoreDrafts();
    await draftRepository.write(draft());
    await draftRepository.write(other);
    await clearWebStorage();
    readSlowly();

    const restoring = restoreDrafts();
    const reading = draftRepository.read(other.key);
    const deleting = draftRepository.delete(draft().key);
    await finish(restoring);

    expect(await reading).toEqual(other);
    await deleting;
    expect(await draftRepository.listAll()).toEqual([other]);
  });

  it("doesn't wait forever for a restore", async () => {
    await draftRepository.write(draft());
    await settled();
    localStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    Filesystem.readdir.mockReturnValueOnce(new Promise(() => {}));

    void restoreDrafts();
    const reading = draftRepository.read(draft().key);
    await finish(reading);
    expect(await reading).toEqual(draft());
  });

  it("deletes edits in lost journals also while they are being restored", async () => {
    await restoreDrafts();
    await draftRepository.write(
      draft({ othersEntry: true, journalId: "lost" }),
    );
    await clearWebStorage();

    const restoring = restoreDrafts();
    await draftRepository.deleteOthersInLostJournals("user-1", new Set());
    await restoring;

    expect(await draftRepository.listAll()).toEqual([]);
  });

  it("copies drafts written before the app kept copies", async () => {
    vi.stubGlobal("Capacitor", undefined);
    await draftRepository.write(draft());
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });

    await restoreDrafts();

    expect(copies()).toEqual([draft().key]);
  });

  it("keeps a newer draft over its copy", async () => {
    await draftRepository.write(draft());
    await settled();
    const [path] = files.keys();
    files.set(path, JSON.stringify(draft({ title: "Old" })));
    localStorage.clear();

    await restoreDrafts();

    expect((await draftRepository.read(draft().key))?.title).toBe(
      "A rainy morning",
    );
    expect(files.get(path)).toContain("A rainy morning");
  });

  it("skips a copy that was only half written", async () => {
    await draftRepository.write(draft());
    await draftRepository.write(draft({ key: "user-1:new:b" }));
    await clearWebStorage();
    const [path] = files.keys();
    files.set(path, '{"key":"user-1:en');

    await restoreDrafts();

    expect(
      (await draftRepository.listAll()).map((record) => record.key),
    ).toEqual(["user-1:new:b"]);
  });

  it("deletes one account's copies and leaves the others", async () => {
    await draftRepository.write(draft());
    await draftRepository.write(
      draft({ key: "user-10:new:a", userId: "user-10" }),
    );

    await draftRepository.deleteForUser("user-1");

    expect(copies()).toEqual(["user-10:new:a"]);
  });

  it("says so when an account's copies could not be deleted", async () => {
    await draftRepository.write(draft());
    await settled();
    Filesystem.deleteFile.mockRejectedValueOnce(new Error("busy"));

    await expect(draftRepository.deleteForUser("user-1")).rejects.toThrow();
  });

  it("forgets the copy of someone else's entry with the journal", async () => {
    await draftRepository.write(
      draft({ othersEntry: true, journalId: "gone" }),
    );

    await draftRepository.deleteOthersInLostJournals("user-1", new Set());
    await settled();

    expect(files.size).toBe(0);
  });

  it("keeps any key inside its folder", async () => {
    await draftRepository.write(draft({ key: "user-1:new:../../x" }));
    await settled();

    expect([...files.keys()][0]).toMatch(/^drafts\/[0-9a-f]+\.json$/);
  });

  it("does nothing in a browser", async () => {
    vi.stubGlobal("Capacitor", undefined);
    await restoreDrafts();
    await draftRepository.write(draft());
    await draftRepository.deleteForUser("user-1");

    for (const method of Object.values(Filesystem))
      expect(method).not.toHaveBeenCalled();
  });
});
