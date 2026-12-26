import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client/errors";
import { queryKeys } from "../../api/query/keys";
import {
  MAX_AGE_MS,
  type PersistableQuery,
  persistablePredicate,
  shouldPersistQuery,
} from "./persistedQueries";

function successfulQuery(
  queryKey: readonly unknown[],
  overrides: Partial<PersistableQuery["state"]> = {},
): PersistableQuery {
  return {
    queryKey,
    state: {
      status: "success",
      data: { ok: true },
      dataUpdatedAt: Date.now(),
      ...overrides,
    },
  };
}

describe("shouldPersistQuery", () => {
  it("accepts every key in the allowlist", () => {
    const allowlisted: (readonly unknown[])[] = [
      queryKeys.me,
      queryKeys.userSettings,
      queryKeys.instanceConfig,
      queryKeys.journals,
      queryKeys.tags,
      queryKeys.people,
      queryKeys.moods,
      queryKeys.activities,
      queryKeys.activityGroups,
      queryKeys.goals,
      queryKeys.moments({}),
      queryKeys.onThisDay("2026-12-26"),
      queryKeys.moment("moment-1"),
      queryKeys.entry("entry-1"),
    ];
    for (const key of allowlisted) {
      expect(
        shouldPersistQuery(successfulQuery(key)),
        JSON.stringify(key),
      ).toBe(true);
    }
  });

  it("rejects export, integrations, and admin queries", () => {
    expect(
      shouldPersistQuery(successfulQuery(queryKeys.exportJob("job-1"))),
    ).toBe(false);
    expect(shouldPersistQuery(successfulQuery(queryKeys.exportJobs))).toBe(
      false,
    );
    expect(
      shouldPersistQuery(
        successfulQuery(queryKeys.integrationStatus("immich")),
      ),
    ).toBe(false);
    expect(shouldPersistQuery(successfulQuery(queryKeys.adminUsers))).toBe(
      false,
    );
    expect(
      shouldPersistQuery(successfulQuery(queryKeys.promptLibrary({}))),
    ).toBe(false);
  });

  it("rejects a filtered moments query -- only the unfiltered timeline persists", () => {
    expect(
      shouldPersistQuery(successfulQuery(queryKeys.moments({ tag_id: "x" }))),
    ).toBe(false);
  });

  it("rejects moment media -- offline media viewing is out of scope", () => {
    expect(
      shouldPersistQuery(successfulQuery(queryKeys.momentMedia("m1"))),
    ).toBe(false);
  });

  it("rejects a query that has not succeeded yet", () => {
    expect(
      shouldPersistQuery(
        successfulQuery(queryKeys.journals, {
          status: "pending",
          data: undefined,
        }),
      ),
    ).toBe(false);
  });

  it("keeps a copy whose last refresh failed, but not one that was withdrawn", () => {
    const refreshed = (error: unknown) =>
      shouldPersistQuery(
        successfulQuery(queryKeys.entry("entry-1"), { status: "error", error }),
      );
    expect(refreshed(new ApiError("Failed to fetch"))).toBe(true);
    expect(refreshed(new ApiError("boom", { status: 500 }))).toBe(true);
    // Deleted, or no longer shared with this person.
    expect(refreshed(new ApiError("gone", { status: 404 }))).toBe(false);
    expect(refreshed(new ApiError("no", { status: 403 }))).toBe(false);
  });

  it("rejects data older than MAX_AGE_MS", () => {
    expect(
      shouldPersistQuery(
        successfulQuery(queryKeys.journals, {
          dataUpdatedAt: Date.now() - MAX_AGE_MS - 1000,
        }),
      ),
    ).toBe(false);
  });
});

describe("persistablePredicate", () => {
  it("never saves an entry from a journal that is no longer in the list", () => {
    const client = new QueryClient();
    const inJournal = (journal_id: string) =>
      successfulQuery(queryKeys.entry("entry-1"), { data: { journal_id } });
    // Without a list nothing can be told apart, so nothing is dropped.
    expect(persistablePredicate(client)(inJournal("left"))).toBe(true);

    client.setQueryData(queryKeys.journals, [{ id: "mine" }]);
    const persistable = persistablePredicate(client);
    expect(persistable(inJournal("mine"))).toBe(true);
    expect(persistable(inJournal("left"))).toBe(false);
  });
});
