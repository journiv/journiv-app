import "fake-indexeddb/auto";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { ApiError } from "../../api/client/errors";
import { queryKeys } from "../../api/query/keys";
import { createAppQueryClient } from "../../app/queryClient";
import { draftRepository, type EditorDraftV1 } from "../editor/draftRepository";

const FAMILY = "family";
const cached: ReadonlyArray<readonly unknown[]> = [
  ["moments", { journal_id: FAMILY }],
  ["moments", "atlas", "points", {}],
  ["moment", "m1"],
  ["entry", "e1"],
  ["moment-calendar", {}],
  ["media-library", {}],
  ["tags", "t1", "moments"],
  queryKeys.drafts,
  queryKeys.writingStreak,
  queryKeys.journalSharing(FAMILY),
];

function setUp(journalsAfter: { id: string }[]) {
  const qc = createAppQueryClient();
  qc.setQueryDefaults(["entry"], { retry: false });
  for (const key of cached) qc.setQueryData(key, "still here");
  qc.setQueryData(queryKeys.journals, [{ id: FAMILY }, { id: "mine" }]);
  const stop = new QueryObserver(qc, {
    queryKey: queryKeys.journals,
    queryFn: async () => journalsAfter,
    staleTime: Number.POSITIVE_INFINITY,
  }).subscribe(() => {});
  const readGone = () =>
    qc
      .fetchQuery({
        queryKey: ["entry", "gone"],
        queryFn: async () => {
          throw new ApiError("Not found", { status: 404 });
        },
      })
      .catch(() => {});
  const stale = () =>
    cached.filter((key) => qc.getQueryState(key)?.isInvalidated);
  return { readGone, stale, stop };
}

let stop: (() => void) | undefined;
afterEach(() => stop?.());

describe("losing access to a shared journal", () => {
  it("marks everything that could show its content for refetching", async () => {
    const t = setUp([{ id: "mine" }]);
    stop = t.stop;
    await t.readGone();
    // The member list names its journal, so that one is forgotten at once.
    const rest = cached.filter((key) => key[0] !== "journal-sharing");
    await vi.waitFor(() => expect(t.stale()).toEqual(rest));
  });

  it("keeps the cache when a 404 is only one deleted entry", async () => {
    const t = setUp([{ id: FAMILY }, { id: "mine" }]);
    stop = t.stop;
    await t.readGone();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.stale()).toEqual([]);
  });

  it("forgets opened entries and a timeline kept for offline reading", async () => {
    const qc = createAppQueryClient();
    const moment = (journal_id: string) => ({ id: "m", entry: { journal_id } });
    const timeline = queryKeys.moments({});
    qc.setQueryData(["moment", "lost"], moment(FAMILY));
    qc.setQueryData(["moment", "kept"], moment("mine"));
    qc.setQueryData(["moment", "quick-log"], { id: "m", entry: null });
    qc.setQueryData(["entry", "lost"], { id: "e", journal_id: FAMILY });
    qc.setQueryData(timeline, {
      pages: [{ items: [moment("mine")] }, { items: [moment(FAMILY)] }],
      pageParams: [undefined, {}],
    });
    await qc.fetchQuery({
      queryKey: queryKeys.journals,
      queryFn: async () => [{ id: "mine" }],
    });
    const left = qc
      .getQueryCache()
      .findAll()
      .map((query) => query.queryKey);
    expect(left).toEqual([
      ["moment", "kept"],
      ["moment", "quick-log"],
      queryKeys.journals,
    ]);
  });

  it("forgets media, members and mixed caches when a journal leaves the list", async () => {
    const qc = createAppQueryClient();
    const journals = (ids: string[]) =>
      qc.fetchQuery({
        queryKey: queryKeys.journals,
        queryFn: async () => ids.map((id) => ({ id })),
        staleTime: 0,
      });
    await journals([FAMILY, "mine"]);
    qc.setQueryData(["moment", "lost"], { entry: { journal_id: FAMILY } });
    qc.setQueryData(["moment", "lost", "media"], [{ id: "photo" }]);
    qc.setQueryData(["moment", "kept", "media"], [{ id: "photo-2" }]);
    qc.setQueryData(["moments", "atlas", "points", {}], {
      points: [{ journal_id: FAMILY }],
    });
    qc.setQueryData(["moments", "atlas", "place-detail", "park", {}], {
      pages: [{ moments: [{ journal_id: FAMILY }] }],
    });
    qc.setQueryData(["moments", "atlas", "places", {}], { named: [] });
    qc.setQueryData(queryKeys.journalSharing(FAMILY), [{ email: "a" }]);
    qc.setQueryData(["moment-calendar", {}], [{ thumbnail_url: "x" }]);
    qc.setQueryData(["media-library", {}], "photos");
    qc.setQueryData(queryKeys.tags, "my tags");
    qc.setQueryData(["tags", "t1", "moments"], "moments");
    await journals(["mine"]);
    const left = qc
      .getQueryCache()
      .findAll()
      .map((query) => query.queryKey);
    expect(left).toEqual([
      queryKeys.journals,
      ["moment", "kept", "media"],
      queryKeys.tags,
    ]);
  });

  it("forgets unsaved edits of other people's entries, never your own writing", async () => {
    sessionStore.adopt({ accessToken: "a", userId: "me" });
    const draft = (key: string, over: Partial<EditorDraftV1>) =>
      draftRepository.write({
        key,
        userId: "me",
        title: "",
        contentDelta: { ops: [] } as never,
        modifiedAt: "2026-12-20T08:00:00Z",
        dirty: true,
        ...over,
      });
    await draft("theirs", { journalId: FAMILY, othersEntry: true });
    await draft("theirs-still-shared", {
      journalId: "mine",
      othersEntry: true,
    });
    await draft("my-own", { journalId: FAMILY });
    const qc = createAppQueryClient();
    await qc.fetchQuery({
      queryKey: queryKeys.journals,
      queryFn: async () => [{ id: "mine" }],
    });
    await vi.waitFor(async () =>
      expect(
        (await draftRepository.listForUser("me")).map((d) => d.key),
      ).toEqual(["my-own", "theirs-still-shared"]),
    );
  });

  it("refetches a lost entry that is open instead of leaving it on screen", async () => {
    const qc = createAppQueryClient();
    qc.setQueryDefaults(["moment"], { retry: false });
    qc.setQueryData(["moment", "open"], { entry: { journal_id: FAMILY } });
    const queryFn = vi.fn(async () => {
      throw new ApiError("Not found", { status: 404 });
    });
    stop = new QueryObserver(qc, {
      queryKey: ["moment", "open"],
      queryFn,
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => {});
    await qc.fetchQuery({
      queryKey: queryKeys.journals,
      queryFn: async () => [{ id: "mine" }],
    });
    await vi.waitFor(() =>
      expect(qc.getQueryState(["moment", "open"])?.status).toBe("error"),
    );
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
