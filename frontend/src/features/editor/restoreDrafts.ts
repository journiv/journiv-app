import { isNativeApp } from "../../platform/env";
import {
  draftCopies,
  readDraftCopies,
  replaceDraftCopies,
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
    await draftCopies.enqueue(async () => {
      // Before the question below: opening a new database changes its answer.
      let records = await draftRepository.listAll();
      if (!draftCopies.isInStep()) {
        const copies = await readDraftCopies();
        await draftRepository.addMissing(copies.records);
        // Before anything is deleted: the next start may be able to read it.
        if (copies.failure) throw copies.failure;
        records = await draftRepository.listAll();
      }
      await replaceDraftCopies(records);
      draftCopies.setInStep(true);
    });
  } catch (error) {
    console.error("Drafts could not be checked against their copies", error);
  }
}
