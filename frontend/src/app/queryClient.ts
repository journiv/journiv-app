import { QueryCache, QueryClient } from "@tanstack/react-query";
import { createRemovalDetector } from "../features/sharing/detectRemoval";

export function createAppQueryClient() {
  let detect: ReturnType<typeof createRemovalDetector> | undefined;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
    queryCache: new QueryCache({
      onError: (error, query) => void detect?.(error, query.queryKey),
    }),
  });
  detect = createRemovalDetector(client);
  return client;
}
