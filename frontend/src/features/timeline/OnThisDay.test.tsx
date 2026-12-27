import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client/api";
import { onThisDayQuery } from "../../api/query/options";
import { hideOn, isHiddenOn } from "./onThisDayHidden";

vi.mock("../../api/client/api", () => ({ api: { memories: vi.fn() } }));

beforeEach(() => localStorage.clear());

describe("On this day", () => {
  it("keeps what was written, without links to media that expire", async () => {
    vi.mocked(api.memories).mockResolvedValue({
      items: [
        { id: "a", entry: { id: "e" }, media: [{ signed_url: "/x?sig=1" }] },
        { id: "b", entry: null, media: [] },
      ],
    } as never);
    const { items } = await new QueryClient().fetchQuery(
      onThisDayQuery("2026-12-26"),
    );
    expect(items).toEqual([{ id: "a", entry: { id: "e" }, media: [] }]);
    expect(api.memories).toHaveBeenCalledWith({
      filter: "last_years",
      limit: 20,
    });
  });

  it("stays away for one day and one person", () => {
    hideOn("one", "2026-12-26");
    expect(isHiddenOn("one", "2026-12-26")).toBe(true);
    expect(isHiddenOn("one", "2026-12-27")).toBe(false);
    expect(isHiddenOn("two", "2026-12-26")).toBe(false);
  });
});
