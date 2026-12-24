import { useJournalLookup } from "../../lib/useJournalLookup";
import { isSharedJournal } from "./permissions";

/** Whether any journal you can see has other people in it. Personal views
 *  (insights, media) say they count only your own moments when it does
 *  (sharing plan D13). */
export function useHasSharedJournals(): boolean {
  const { journals } = useJournalLookup();
  return journals.some(isSharedJournal);
}
