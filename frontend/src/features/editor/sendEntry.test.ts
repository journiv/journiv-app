import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type { MomentCreate } from "../../api/generated/types.gen";
import { isRefused, newSend, nextTry, sendEntry } from "./sendEntry";

vi.mock("../../api/client/api", () => ({
  api: { createMoment: vi.fn(), updateMoment: vi.fn() },
}));

const entry = (text: string): MomentCreate => ({
  entry: {
    title: null,
    journal_id: "journal-1",
    content_delta: { ops: [{ insert: `${text}\n` }] },
  },
  logged_at_utc: "2026-12-27T10:00:00Z",
  logged_timezone: "UTC",
});

beforeEach(() => {
  vi.mocked(api.createMoment)
    .mockReset()
    .mockResolvedValue({ id: "moment-1", entry: { id: "entry-1" } } as never);
  vi.mocked(api.updateMoment)
    .mockReset()
    .mockResolvedValue({ id: "moment-1" } as never);
});

describe("sendEntry", () => {
  it("repeats the same request under the same key", async () => {
    const first = nextTry(newSend(), entry("one"));
    const second = nextTry(first, entry("one"));
    await sendEntry(second);
    expect(second).toEqual(first);
    expect(api.createMoment).toHaveBeenCalledWith(entry("one"), first.key);
    expect(api.updateMoment).not.toHaveBeenCalled();
  });

  it("sends text that changed after a try on top, as the server may hold the older one", async () => {
    const first = nextTry(newSend(), entry("one"));
    const second = nextTry(first, entry("two"));
    await sendEntry(second);
    expect(second.key).toBe(first.key);
    expect(api.updateMoment).toHaveBeenCalledWith("moment-1", {
      logged_at_utc: "2026-12-27T10:00:00Z",
      logged_timezone: "UTC",
      entry_update: entry("two").entry,
    });
  });

  it("still does so when the text went back to what it was", async () => {
    let send = nextTry(newSend(), entry("one"));
    send = nextTry(send, entry("two"));
    send = nextTry(send, entry("one"));
    expect(send.changed).toBe(true);
  });
});

it.each([
  [403, true],
  [404, true],
  [409, true],
  [422, true],
  [401, false],
  [408, false],
  [429, false],
  [500, false],
  [undefined, false],
])("an answer of %s is a refusal: %s", (status, refused) => {
  expect(isRefused(new ApiError("no", { status }))).toBe(refused);
});
