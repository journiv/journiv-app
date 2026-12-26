import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client/errors";
import { queryKeys } from "../api/query/keys";
import { MAX_AGE_MS } from "./offline/persistedQueries";
import { createAppQueryClient } from "./queryClient";

const key = queryKeys.entry("entry-1");

async function refreshFails(status?: number) {
  const client = createAppQueryClient();
  await client.fetchQuery({
    queryKey: key,
    queryFn: async () => ({ id: "entry-1" }),
  });
  await client
    .fetchQuery({
      queryKey: key,
      queryFn: () => Promise.reject(new ApiError("no", { status })),
      retry: false,
      staleTime: 0,
    })
    .catch(() => {});
  return client;
}

describe("createAppQueryClient", () => {
  it("keeps what can be read offline in memory, where the saved copy is made from", async () => {
    const client = await refreshFails();
    expect(client.getQueryCache().find({ queryKey: key })?.gcTime).toBe(
      MAX_AGE_MS,
    );
  });

  it("keeps an entry when refreshing it fails", async () => {
    expect((await refreshFails()).getQueryData(key)).toBeTruthy();
    expect((await refreshFails(500)).getQueryData(key)).toBeTruthy();
  });

  it("forgets an entry the server says is gone or not yours", async () => {
    expect((await refreshFails(404)).getQueryData(key)).toBeUndefined();
    expect((await refreshFails(403)).getQueryData(key)).toBeUndefined();
  });
});
