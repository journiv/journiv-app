import { afterEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { isNativeApp } from "../../platform/env";
import { draftCopies } from "./draftCopies";
import { draftRepository, type EditorDraftV1 } from "./draftRepository";
import { recordingCopies } from "./recordingCopies";
import { recordingRepository } from "./recordingRepository";
import {
  deleteUnsavedWriting,
  eraseUnsavedWriting,
  finishErasing,
} from "./unsavedWriting";

vi.mock("../../platform/env", async (original) => ({
  ...(await original<typeof import("../../platform/env")>()),
  isNativeApp: vi.fn(() => false),
}));

/** The app's settings, which iOS doesn't clear with the page's storage. */
const settings = vi.hoisted(() => new Map<string, string>());
vi.mock("../../platform/nativePlugins", () => ({
  Preferences: {
    set: async ({ key, value }: { key: string; value: string }) =>
      void settings.set(key, value),
    remove: async ({ key }: { key: string }) => void settings.delete(key),
    keys: async () => ({ keys: [...settings.keys()] }),
  },
}));

/** Whose writing a deletion was asked for. */
const accounts = (deletion: { mock: { calls: unknown[][] } }) =>
  deletion.mock.calls.map(([userId]) => userId);

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(isNativeApp).mockReturnValue(false);
  localStorage.clear();
  settings.clear();
});

it("deletes the recordings also when the drafts can't be deleted", async () => {
  const failure = new Error("storage");
  vi.spyOn(draftRepository, "deleteForUser").mockRejectedValue(failure);
  const recordings = vi
    .spyOn(recordingRepository, "deleteForUser")
    .mockResolvedValue();

  await expect(deleteUnsavedWriting("user-1")).rejects.toBe(failure);
  expect(accounts(recordings)).toEqual(["user-1"]);
});

it("finishes erasing a deleted account's writing at a later start", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const recordings = vi
    .spyOn(recordingRepository, "deleteForUser")
    .mockResolvedValue();
  const drafts = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockRejectedValue(new Error("storage"));
  await expect(eraseUnsavedWriting("user-1")).rejects.toThrow();
  // Still not possible at the next start.
  await finishErasing();

  drafts.mockClear().mockResolvedValue();
  recordings.mockClear();
  await finishErasing();
  expect(accounts(drafts)).toEqual(["user-1"]);
  expect(accounts(recordings)).toEqual(["user-1"]);

  drafts.mockClear();
  await finishErasing();
  expect(drafts).not.toHaveBeenCalled();
});

it("has nothing to finish once the writing is erased", async () => {
  vi.spyOn(recordingRepository, "deleteForUser").mockResolvedValue();
  const drafts = vi.spyOn(draftRepository, "deleteForUser").mockResolvedValue();
  await eraseUnsavedWriting("user-1");
  drafts.mockClear();
  await finishErasing();
  expect(drafts).not.toHaveBeenCalled();
});

it("still knows in the app after iOS cleared the page's storage", async () => {
  vi.mocked(isNativeApp).mockReturnValue(true);
  settings.set("another-setting", "kept");
  vi.spyOn(recordingRepository, "deleteForUser").mockResolvedValue();
  const drafts = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockRejectedValue(new Error("storage"));
  await expect(eraseUnsavedWriting("user-1")).rejects.toThrow();
  localStorage.clear();

  drafts.mockClear().mockResolvedValue();
  await finishErasing();
  expect(accounts(drafts)).toEqual(["user-1"]);
  expect([...settings.keys()]).toEqual(["another-setting"]);
});

it("doesn't let one account's stalled deletion hold up another's", async () => {
  vi.spyOn(recordingRepository, "deleteForUser").mockResolvedValue();
  const drafts = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockRejectedValue(new Error("storage"));
  await expect(eraseUnsavedWriting("user-1")).rejects.toThrow();
  await expect(eraseUnsavedWriting("user-2")).rejects.toThrow();

  drafts.mockClear().mockReturnValue(new Promise(() => {}));
  void finishErasing();
  await vi.waitFor(() =>
    expect(accounts(drafts).sort()).toEqual(["user-1", "user-2"]),
  );
});

it("never erases an account that is signed in here", async () => {
  vi.spyOn(recordingRepository, "deleteForUser").mockResolvedValue();
  const drafts = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockRejectedValue(new Error("storage"));
  await expect(eraseUnsavedWriting("user-1")).rejects.toThrow();
  drafts.mockClear().mockResolvedValue();

  // Its server was restored from a backup, for example.
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  await finishErasing();
  resetSessionForTests();
  localStorage.removeItem("journiv.session-hint.v1");
  await finishErasing();
  expect(drafts).not.toHaveBeenCalled();
});

it("deletes without noting the account again", async () => {
  vi.mocked(isNativeApp).mockReturnValue(true);
  settings.set("journiv.erasing-account.user-1", "1");
  const note = vi.spyOn(settings, "set");
  const deletions = [draftRepository, recordingRepository].map((repository) =>
    vi.spyOn(repository, "deleteForUser").mockResolvedValue(),
  );
  await finishErasing();
  for (const deletion of deletions)
    expect(accounts(deletion)).toEqual(["user-1"]);
  expect(note).not.toHaveBeenCalled();
  expect([...settings.keys()]).toEqual([]);
});

it("leaves an account alone that signs in while drafts are restored", async () => {
  vi.mocked(isNativeApp).mockReturnValue(true);
  settings.set("journiv.erasing-account.user-1", "1");
  const deletions = [draftRepository, recordingRepository].map((repository) =>
    vi.spyOn(repository, "deleteForUser").mockResolvedValue(),
  );
  let restored = () => {};
  vi.spyOn(draftCopies, "settled").mockReturnValue(
    new Promise((resolve) => {
      restored = resolve;
    }),
  );
  const finished = finishErasing();
  await new Promise((resolve) => setTimeout(resolve));
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  restored();
  await finished;
  resetSessionForTests();
  for (const deletion of deletions) expect(deletion).not.toHaveBeenCalled();
  expect([...settings.keys()]).toEqual([]);
});

it("stops when the account signs in after the deletion has started", async () => {
  localStorage.setItem("journiv.erasing-account.user-1", "1");
  await draftRepository.write({
    key: "user-1:new:a",
    userId: "user-1",
    localDraftId: "a",
    title: "Kept",
    contentDelta: null,
    modifiedAt: "2026-12-25T10:00:00.000Z",
    dirty: true,
  } as unknown as EditorDraftV1);
  await recordingRepository.createSession({
    id: "kept",
    userId: "user-1",
    draftKey: "user-1:new:a",
    mimeType: "audio/webm",
    startedAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    durationMs: 0,
    chunkCount: 0,
    status: "stopped",
    anchor: { index: 0, before: "", after: "" },
  });
  // Both deletions are under way, waiting for this.
  let settle = () => {};
  const waiting = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const waits = [draftCopies, recordingCopies].map((copies) =>
    vi
      .spyOn(copies, "settled")
      .mockResolvedValueOnce(undefined)
      .mockReturnValue(waiting),
  );
  const finished = finishErasing();
  await vi.waitFor(() => {
    for (const wait of waits) expect(wait).toHaveBeenCalledTimes(2);
  });
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  settle();
  await finished;
  resetSessionForTests();

  expect(await draftRepository.listForUser("user-1")).toHaveLength(1);
  expect(await recordingRepository.listUnfinished("user-1")).toHaveLength(1);
});
