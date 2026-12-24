import { isNativeApp } from "../../platform/env";
import {
  areDraftCopiesInStep,
  queueDraftCopyJob,
  readDraftCopies,
  replaceDraftCopies,
  setDraftCopiesInStep,
} from "./draftCopies";
import { draftRepository } from "./draftRepository";

/**
 * Run when the app starts. Brings back drafts that the phone cleared, from
 * their second copies, then puts the copies in step again.
 *
 * A copy without a draft normally means the draft was finished or discarded, so
 * it is only restored when the database is a new one. Never rejects: on failure
 * nothing is deleted and the next start tries again.
 */
export async function restoreDrafts(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await queueDraftCopyJob(async () => {
      // Before the question below: opening a new database changes its answer.
      let records = await draftRepository.listAll();
      if (!areDraftCopiesInStep()) {
        await draftRepository.addMissing(await readDraftCopies());
        records = await draftRepository.listAll();
      }
      await replaceDraftCopies(records);
      setDraftCopiesInStep(true);
    });
  } catch (error) {
    console.error("Drafts could not be checked against their copies", error);
  }
}
