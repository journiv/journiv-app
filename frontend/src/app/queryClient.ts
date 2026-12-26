import { hashKey, QueryCache, QueryClient } from "@tanstack/react-query";
import { isWithdrawn } from "../api/client/errors";
import type { JournalResponse } from "../api/generated/types.gen";
import { queryKeys } from "../api/query/keys";
import { createRemovalDetector } from "../features/sharing/detectRemoval";
import { createLostContentCleaner } from "../features/sharing/dropLostContent";
import { isAllowlistedKey, MAX_AGE_MS } from "./offline/persistedQueries";

const JOURNALS_HASH = hashKey(queryKeys.journals);
const CONTENT_KINDS = new Set<unknown>(["moment", "entry"]);

export function createAppQueryClient() {
  let dropLost: ReturnType<typeof createLostContentCleaner> | undefined;
  let detect: ReturnType<typeof createRemovalDetector> | undefined;
  const client: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
    queryCache: new QueryCache({
      onError: (error, query) => {
        // Gone, or no longer yours: a copy kept from before must not come back
        // when a later refresh fails for want of a connection.
        if (isWithdrawn(error) && CONTENT_KINDS.has(query.queryKey[0]))
          query.setState({ data: undefined, dataUpdatedAt: 0 });
        void detect?.(error, query.queryKey);
      },
      onSuccess: (data, query) => {
        // What can be read offline is saved from memory, so it has to stay
        // there: the default five minutes would take every entry that isn't on
        // screen out of the saved copy (docs/features/pwa.md).
        if (isAllowlistedKey(query.queryKey))
          query.setOptions({ ...query.options, gcTime: MAX_AGE_MS });
        if (query.queryHash === JOURNALS_HASH)
          dropLost?.(data as JournalResponse[]);
      },
    }),
  });
  dropLost = createLostContentCleaner(client);
  detect = createRemovalDetector(client);
  return client;
}
