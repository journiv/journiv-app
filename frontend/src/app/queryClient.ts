import { hashKey, QueryCache, QueryClient } from "@tanstack/react-query";
import type { JournalResponse } from "../api/generated/types.gen";
import { queryKeys } from "../api/query/keys";
import { createRemovalDetector } from "../features/sharing/detectRemoval";
import { createLostContentCleaner } from "../features/sharing/dropLostContent";

const JOURNALS_HASH = hashKey(queryKeys.journals);

export function createAppQueryClient() {
  let dropLost: ReturnType<typeof createLostContentCleaner> | undefined;
  let detect: ReturnType<typeof createRemovalDetector> | undefined;
  const client: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
    queryCache: new QueryCache({
      onError: (error, query) => void detect?.(error, query.queryKey),
      onSuccess: (data, query) => {
        if (query.queryHash === JOURNALS_HASH)
          dropLost?.(data as JournalResponse[]);
      },
    }),
  });
  dropLost = createLostContentCleaner(client);
  detect = createRemovalDetector(client);
  return client;
}
