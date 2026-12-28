import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { isNotFound } from "../../api/client/errors";
import { sessionStore } from "../../api/auth/session";
import { queryKeys } from "../../api/query/keys";
import {
  currentUserQuery,
  draftsQuery,
  momentQuery,
} from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import { recordingRepository } from "../editor/recordingRepository";
import {
  buildDraftList,
  type ServerDraft,
  unresolvedMomentIds,
} from "./draftList";
import { localDraftsQuery } from "./localDraftsQuery";

/** Every draft there is, on the server and on this device, as one list
 *  (docs/features/drafts.md). */
export function useDraftList() {
  const user = useQuery(currentUserQuery());
  const offline = useBootMode() === "offline-restricted";
  // Offline, the account may not be among what is stored on the device.
  const userId =
    user.data?.id ?? (offline ? sessionStore.getUserId() : undefined);
  const drafts = useInfiniteQuery({ ...draftsQuery(), enabled: !offline });
  const local = useQuery(localDraftsQuery(userId));
  // For voice notes whose draft is gone. A database of its own, so it can fail
  // when the drafts can be read.
  const recordings = useQuery({
    queryKey: queryKeys.localRecordings(userId ?? ""),
    queryFn: () => recordingRepository.listUnfinished(userId ?? ""),
    enabled: Boolean(userId),
    networkMode: "always",
    retry: false,
    staleTime: 0,
  });
  // Without the user there is no telling whose writing on this device to read.
  const userUnknown = user.isError && !userId;
  const unread = [local, recordings].filter(
    (query) => query.isError || (query.isFetched && !query.data),
  );
  const deviceUnread = userUnknown || unread.length > 0;
  const retryDevice = () => {
    if (userUnknown) void user.refetch();
    else for (const query of unread) void query.refetch();
  };
  const entries = useMemo(() => drafts.data?.pages.flat() ?? [], [drafts.data]);
  // Not while a failed read of this device is tried again: what could be read
  // stays, and so does the message.
  const settled =
    !drafts.isLoading &&
    !user.isLoading &&
    [local, recordings].every((query) => query.isFetched || !query.isLoading);
  const momentIds = useMemo(
    () =>
      settled && !offline ? unresolvedMomentIds(entries, local.data ?? []) : [],
    [settled, offline, entries, local.data],
  );
  const moments = useQueries({
    queries: momentIds.map((id) => ({ ...momentQuery(id), staleTime: 0 })),
  });
  const all = buildDraftList(
    entries,
    local.data ?? [],
    new Map(
      momentIds.map((id, index): [string, ServerDraft | null | undefined] => {
        const { data, error } = moments[index];
        return [id, isNotFound(error) ? null : data && (data.entry ?? null)];
      }),
    ),
    // Without the drafts there is no telling which voice notes lost theirs.
    local.data ? recordings.data : [],
  );
  // Offline, only what is entirely on this device can be opened.
  const items = offline
    ? all.filter(
        (item) =>
          item.localDraftId &&
          !item.server &&
          !item.momentId &&
          !item.voiceNote,
      )
    : all;
  // Every side settles first, so a draft never shows as empty and then fills in.
  const loading = !settled || moments.some((moment) => moment.isLoading);

  return { items, loading, drafts, userId, deviceUnread, retryDevice };
}
