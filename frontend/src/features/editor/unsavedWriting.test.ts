import { afterEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { isNativeApp } from "../../platform/env";
import { draftCopies } from "./draftCopies";
import { draftRepository } from "./draftRepository";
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
  expect(recordings).toHaveBeenCalledWith("user-1");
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
  expect(drafts).toHaveBeenCalledWith("user-1");
  expect(recordings).toHaveBeenCalledWith("user-1");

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
  expect(drafts.mock.calls).toEqual([["user-1"]]);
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
    expect(drafts.mock.calls.flat().sort()).toEqual(["user-1", "user-2"]),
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

it("deletes without a wait after checking who is signed in", async () => {
  vi.mocked(isNativeApp).mockReturnValue(true);
  settings.set("journiv.erasing-account.user-1", "1");
  const note = vi.spyOn(settings, "set");
  vi.spyOn(draftRepository, "deleteForUser").mockResolvedValue();
  vi.spyOn(recordingRepository, "deleteForUser").mockResolvedValue();
  await finishErasing();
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
