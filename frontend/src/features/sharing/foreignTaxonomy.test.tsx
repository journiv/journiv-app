import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client/api";
import type { MomentResponse } from "../../api/generated/types.gen";
import { MomentMeta } from "../../components/journiv/MomentMeta";
import type { MomentMediaState } from "../../components/journiv/useMomentMedia";
import { AuthorPhotosNotice, useAuthorPhotos } from "./useAuthorPhotos";

vi.mock("../../api/client/api", () => ({ api: { moods: vi.fn() } }));

const now = "2026-12-20T08:00:00Z";
const wrap = (node: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>
);

afterEach(() => vi.unstubAllGlobals());

describe("another member's moment", () => {
  it("names the author's own mood, which is not in your list", async () => {
    vi.mocked(api.moods).mockResolvedValue([]);
    const moment = {
      id: "m",
      primary_mood_id: "theirs",
      primary_mood: { id: "theirs", name: "Cosy", color_value: 0xff00ff00 },
      logged_at_utc: now,
    } as unknown as MomentResponse;
    render(wrap(<MomentMeta moment={moment} surface="reader" />));
    expect(await screen.findByText("Cosy")).toBeTruthy();
  });

  function Photos({ foreign }: { foreign: boolean }) {
    const media = {
      items: [{ id: "p", signed_url: "/api/v1/media/p/signed?sig=1" }],
      broken: { p: true },
    } as unknown as MomentMediaState;
    const photos = useAuthorPhotos("m", foreign, media);
    return photos.missing ? (
      <AuthorPhotosNotice author={{ id: "o", name: "Olive" }} />
    ) : null;
  }
  const answer = (body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status: 400 }));

  it("says when a photo's author has no Immich connected", async () => {
    vi.stubGlobal(
      "fetch",
      answer({ detail: { code: "author_integration_unavailable" } }),
    );
    render(wrap(<Photos foreign />));
    expect(await screen.findByText(/in Olive’s Immich/)).toBeTruthy();
  });

  it("keeps quiet about other failures and your own photos", async () => {
    const other = answer({ detail: "Media not found" });
    vi.stubGlobal("fetch", other);
    const view = render(wrap(<Photos foreign />));
    await waitFor(() => expect(other).toHaveBeenCalled());
    expect(screen.queryByText(/Immich/)).toBeNull();
    view.unmount();
    other.mockClear();
    render(wrap(<Photos foreign={false} />));
    expect(other).not.toHaveBeenCalled();
  });
});
