import { hashKey, QueryCache, QueryClient } from "@tanstack/react-query";
import type { JournalResponse } from "../api/generated/types.gen";
import { queryKeys } from "../api/query/keys";
import { createRemovalDetector } from "../features/sharing/detectRemoval";
import { dropLostContent } from "../features/sharing/dropLostContent";

const JOURNALS_HASH = hashKey(queryKeys.journals);

export function createAppQueryClient() {
  let detect: ReturnType<typeof createRemovalDetector> | undefined;
  const client: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
    queryCache: new QueryCache({
      onError: (error, query) => void detect?.(error, query.queryKey),
      onSuccess: (data, query) => {
        if (query.queryHash === JOURNALS_HASH)
          dropLostContent(client, data as JournalResponse[]);
      },
    }),
  });
  detect = createRemovalDetector(client);
  return client;
}
