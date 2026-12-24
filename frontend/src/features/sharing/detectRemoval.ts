import type { QueryClient } from "@tanstack/react-query";
import { isNotFound } from "../../api/client/errors";
import type { JournalResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { invalidateSharedContent } from "./invalidateSharedContent";

/** Query keys whose 404 can mean "you lost access to that journal". */
const CONTENT_PREFIXES = new Set(["moment", "entry", "journal-sharing"]);
const COOLDOWN_MS = 5_000;

/**
 * When a member is removed (or a journal stops being shared, or is deleted)
 * nothing tells this client; the next read of its content answers 404. On such
 * a 404, refetch the journal list, and if a journal you had is gone, drop
 * every query that could still show its content (sharing plan §5.11, item 9).
 */
export function createRemovalDetector(qc: QueryClient) {
  let last = 0;
  return async (error: unknown, queryKey: readonly unknown[]) => {
    if (!isNotFound(error)) return;
    if (!CONTENT_PREFIXES.has(String(queryKey[0]))) return;
    const now = Date.now();
    if (now - last < COOLDOWN_MS) return;
    last = now;
    const before = qc.getQueryData<JournalResponse[]>(queryKeys.journals);
    if (!before) return;
    await qc.invalidateQueries({
      queryKey: queryKeys.journals,
      // Also when nothing on this screen shows the list.
      refetchType: "all",
    });
    const after = qc.getQueryData<JournalResponse[]>(queryKeys.journals);
    if (!after) return;
    const ids = new Set(after.map((j) => j.id));
    const lost = before.filter((j) => !ids.has(j.id));
    if (lost.length) await invalidateSharedContent(qc);
  };
}
