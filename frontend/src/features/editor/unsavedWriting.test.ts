import { expect, it, vi } from "vitest";
import { draftRepository } from "./draftRepository";
import { recordingRepository } from "./recordingRepository";
import { deleteUnsavedWriting } from "./unsavedWriting";

it("deletes the recordings also when the drafts can't be deleted", async () => {
  const failure = new Error("storage");
  vi.spyOn(draftRepository, "deleteForUser").mockRejectedValue(failure);
  const recordings = vi
    .spyOn(recordingRepository, "deleteForUser")
    .mockResolvedValue();

  await expect(deleteUnsavedWriting("user-1")).rejects.toBe(failure);
  expect(recordings).toHaveBeenCalledWith("user-1");
});
