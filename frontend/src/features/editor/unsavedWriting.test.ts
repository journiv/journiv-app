import { afterEach, expect, it, vi } from "vitest";
import { draftRepository } from "./draftRepository";
import { recordingRepository } from "./recordingRepository";
import {
  deleteUnsavedWriting,
  eraseUnsavedWriting,
  finishErasing,
} from "./unsavedWriting";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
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
