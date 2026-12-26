import { describe, expect, it } from "vitest";
import type { EntryResponse } from "../../api/generated/types.gen";
import type { DurableDraftDelta } from "../editor/draftCanonical";
import type { EditorDraftV1 } from "../editor/draftRepository";
import { buildDraftList } from "./draftList";

const entry = (over: Partial<EntryResponse> = {}): EntryResponse => ({
  id: "entry-1",
  user_id: "user-1",
  journal_id: "journal-1",
  moment_id: "moment-1",
  title: null,
  content_plain_text: null,
  word_count: 0,
  is_draft: true,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...over,
});

const record = (
  text: string,
  over: Partial<EditorDraftV1> = {},
): EditorDraftV1 => ({
  key: "user-1:new:local-1",
  userId: "user-1",
  localDraftId: "local-1",
  journalId: "journal-1",
  title: "",
  contentDelta: {
    ops: [{ insert: `${text}\n` }],
  } as unknown as DurableDraftDelta,
  modifiedAt: "2026-12-02T00:00:00Z",
  dirty: true,
  ...over,
});

describe("buildDraftList", () => {
  it("joins a server draft with the writing this device holds for it", () => {
    const items = buildDraftList(
      [entry()],
      [record("Typed but never saved", { entryId: "entry-1" })],
    );
    expect(items).toEqual([
      expect.objectContaining({
        id: "entry-1",
        text: "Typed but never saved",
        editedAt: "2026-12-02T00:00:00Z",
        localDraftId: "local-1",
        localKeys: ["user-1:new:local-1"],
      }),
    ]);
  });

  it("joins by Moment when the record never learned the Entry id", () => {
    const items = buildDraftList(
      [entry()],
      [record("Words", { momentId: "moment-1" })],
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.server?.entryId).toBe("entry-1");
  });

  it("uses the newest local copy and keeps every key for deletion", () => {
    const [item] = buildDraftList(
      [entry()],
      [
        record("Older", { entryId: "entry-1" }),
        record("Newer", {
          key: "user-1:entry:entry-1",
          entryId: "entry-1",
          localDraftId: undefined,
          modifiedAt: "2026-12-03T00:00:00Z",
        }),
      ],
    );
    expect(item?.text).toBe("Newer");
    expect(item?.localDraftId).toBeUndefined();
    expect(item?.localKeys).toHaveLength(2);
  });

  it("lists writing that only exists on this device, newest change first", () => {
    const items = buildDraftList(
      [entry({ title: "On the server" })],
      [record("Only here")],
    );
    expect(items.map((item) => item.title ?? item.text)).toEqual([
      "Only here",
      "On the server",
    ]);
    expect(items[0]?.server).toBeUndefined();
  });

  it("leaves out records that are blank or may belong to a saved entry", () => {
    const items = buildDraftList(
      [],
      [
        record("   "),
        record("Published elsewhere", { key: "k2", entryId: "entry-9" }),
        record("Edit of a saved moment", {
          key: "k3",
          momentId: "moment-9",
          localDraftId: undefined,
        }),
      ],
    );
    expect(items).toEqual([]);
  });

  it("lists voice notes whose draft is gone, once for each entry", () => {
    const note = (draftKey: string, updatedAt = "2026-12-03T00:00:00Z") => ({
      userId: "user-1",
      draftKey,
      updatedAt,
    });
    const items = buildDraftList(
      [],
      [
        record("Has writing", { key: "user-1:new:a", localDraftId: "a" }),
        // May belong to an entry that isn't known to be a draft.
        record("", { key: "user-1:new:b", localDraftId: "b", momentId: "m" }),
        // Blank, so it isn't listed for its writing.
        record("", { key: "user-1:new:c", localDraftId: "c" }),
      ],
      new Map(),
      [
        note("user-1:new:a"),
        note("user-1:new:b"),
        note("user-1:new:c"),
        note("user-1:new:d", "2026-12-04T00:00:00Z"),
        note("user-1:new:d", "2026-12-05T00:00:00Z"),
        // Its entry is on the server and offers it itself.
        note("user-1:entry:e"),
      ],
    );
    expect(items.map((item) => [item.localDraftId, item.voiceNote])).toEqual([
      ["d", true],
      ["c", true],
      ["a", undefined],
    ]);
    expect(items[0]).toMatchObject({
      editedAt: "2026-12-05T00:00:00Z",
      localKeys: ["user-1:new:d"],
    });
  });
});
