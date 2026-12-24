import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  JournalResponse,
  MomentMediaResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { resetBootModeForTests } from "../../app/offline/offlineMode";
import { createAppQueryClient } from "../../app/queryClient";
import { bootOffline } from "../../test/bootOffline";
import { createAppRouter } from "../../app/router";

/**
 * Deleting a video from the reader's PageBar menu (docs/features/reader.md,
 * "Audio clips and videos"). Same rule as audio: only videos the prose does
 * not embed are offered, which is what makes a delete offered here safe for
 * the document.
 */
vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moods: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    entry: vi.fn(),
    momentMedia: vi.fn(),
    deleteMedia: vi.fn(),
  },
}));

const now = "2026-09-12T09:00:00Z";
const user: UserResponse = {
  id: "user-1",
  email: "dana.garcia@icloud.com",
  name: "Reader",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};
const journal: JournalResponse = {
  id: "journal-1",
  user_id: user.id,
  title: "Harbour",
  is_favorite: false,
  is_archived: false,
  entry_count: 1,
  total_words: 4,
  created_at: now,
  updated_at: now,
};
const entry = {
  id: "entry-1",
  journal_id: journal.id,
  moment_id: "moment-1",
  title: "Harbour morning",
  content_plain_text: "The ferries were late.",
  created_at: now,
  updated_at: now,
};
const moment = {
  id: "moment-1",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-09-12",
  logged_timezone: "Europe/Vienna",
  media_count: 1,
  entry,
} as MomentResponse;
const mediaOnly = { ...moment, entry: null } as MomentResponse;
/** A processed video. The reader's gallery gives it an expand button. */
const video = (over: Partial<MomentMediaResponse> = {}) =>
  ({
    id: "video-1",
    created_at: now,
    media_type: "video",
    mime_type: "video/mp4",
    upload_status: "completed",
    duration: 8,
    signed_url: "/api/v1/media/video-1/signed?sig=abc",
    moment_id: moment.id,
    ...over,
  }) as MomentMediaResponse;

const prose = (delta: unknown) =>
  ({
    ...entry,
    user_id: user.id,
    content_delta: delta,
    word_count: 4,
  }) as never;

let deleted = false;

beforeEach(() => {
  vi.clearAllMocks();
  deleted = false;
  resetBootModeForTests();
  localStorage.clear();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: user.id });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moods).mockResolvedValue([]);
  vi.mocked(api.moments).mockResolvedValue({ items: [moment] } as never);
  vi.mocked(api.moment).mockImplementation(async () =>
    deleted ? { ...moment, media_count: 0 } : moment,
  );
  vi.mocked(api.entry).mockResolvedValue(
    prose({ ops: [{ insert: "The ferries were late.\n" }] }),
  );
  vi.mocked(api.momentMedia).mockImplementation(async () =>
    deleted ? [] : [video()],
  );
  vi.mocked(api.deleteMedia).mockImplementation(async () => {
    deleted = true;
    return undefined as never;
  });
});

async function openReader() {
  const history = createMemoryHistory({
    initialEntries: ["/timeline/moment-1"],
  });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  queryClient.setQueryData(queryKeys.me, user);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { router, queryClient };
}

const expandButton = () =>
  screen.findByRole("button", { name: "Open video full screen" });

/** Walks the whole affordance: PageBar ⋯ → menu item → confirmation. */
const chooseDelete = async (name = "Delete video…") => {
  await userEvent.click(
    await screen.findByRole("button", { name: "Moment actions" }),
  );
  await userEvent.click(await screen.findByRole("menuitem", { name }));
  await userEvent.click(
    await screen.findByRole("button", { name: "Delete video" }),
  );
};

describe("reader video actions", () => {
  it("deletes a video from the PageBar menu of a moment with no writing", async () => {
    vi.mocked(api.moment).mockImplementation(async () =>
      deleted ? { ...mediaOnly, media_count: 0 } : mediaOnly,
    );
    await openReader();
    await expandButton();
    const actions = document.querySelector(
      ".jv-page-bar__actions",
    ) as HTMLElement;
    expect(within(actions).getByRole("button", { name: "Write" })).toBeTruthy();
    expect(
      within(actions).getByRole("button", { name: "Moment actions" }),
    ).toBeTruthy();

    await chooseDelete();

    await waitFor(() =>
      expect(api.deleteMedia).toHaveBeenCalledWith("video-1"),
    );
    // The Moment is never pruned, so the reader stays and loses the video.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Open video full screen" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Write" })).toBeTruthy();
  });

  it("lists videos below the entry's actions and the audio clips", async () => {
    vi.mocked(api.moment).mockResolvedValue({ ...moment, media_count: 3 });
    vi.mocked(api.momentMedia).mockResolvedValue([
      video(),
      video({
        id: "audio-1",
        media_type: "audio",
        mime_type: "audio/mp4",
        duration: 42,
        signed_url: "/api/v1/media/audio-1/signed?sig=abc",
      }),
      video({
        id: "photo-1",
        media_type: "image",
        mime_type: "image/jpeg",
        signed_url: "/api/v1/media/photo-1/signed?sig=abc",
      }),
    ]);
    await openReader();
    await userEvent.click(
      await screen.findByRole("button", { name: "Moment actions" }),
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Download PDF",
      "Delete entry…",
      "Delete audio clip…",
      "Delete video…",
    ]);
  });

  it("names each video by its alt text or its length, numbered by video row", async () => {
    vi.mocked(api.moment).mockResolvedValue({ ...moment, media_count: 4 });
    vi.mocked(api.momentMedia).mockResolvedValue([
      video({
        id: "photo-1",
        media_type: "image",
        mime_type: "image/jpeg",
        signed_url: "/api/v1/media/photo-1/signed?sig=abc",
      }),
      video({ alt_text: "Ferry leaving" }),
      video({
        id: "video-2",
        upload_status: "processing",
        signed_url: "/api/v1/media/video-2/signed?sig=abc",
      }),
      video({
        id: "video-3",
        signed_url: "/api/v1/media/video-3/signed?sig=abc",
      }),
    ]);
    await openReader();
    await userEvent.click(
      await screen.findByRole("button", { name: "Moment actions" }),
    );

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Download PDF",
      "Delete entry…",
      "Delete video 1 (Ferry leaving)…",
      "Delete video 3 (0:08)…",
    ]);
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Delete video 3 (0:08)…" }),
    );
    expect(await screen.findByText("Delete video 3 (0:08)?")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete video" }));

    await waitFor(() =>
      expect(api.deleteMedia).toHaveBeenCalledWith("video-3"),
    );
  });

  it("closes the confirmation only once the Moment shows the video gone", async () => {
    let momentRefetched = () => {};
    vi.mocked(api.deleteMedia).mockImplementation(async () => {
      deleted = true;
      vi.mocked(api.moment).mockImplementation(
        () =>
          new Promise((resolve) => {
            momentRefetched = () => resolve({ ...moment, media_count: 0 });
          }),
      );
      return undefined as never;
    });
    await openReader();
    await expandButton();

    await chooseDelete();
    await waitFor(() =>
      expect(api.deleteMedia).toHaveBeenCalledWith("video-1"),
    );
    await waitFor(() => expect(api.moment).toHaveBeenCalled());

    expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
    momentRefetched();

    await waitFor(() =>
      expect(screen.queryByText("Delete this video?")).toBeNull(),
    );
    expect(
      screen.queryByRole("button", { name: "Open video full screen" }),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Moment actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Delete video…" }),
    ).toBeNull();
  });

  it("drops an open confirmation when the reader moves to another Moment", async () => {
    const { router } = await openReader();
    await expandButton();
    await userEvent.click(
      await screen.findByRole("button", { name: "Moment actions" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete video…" }),
    );
    expect(await screen.findByText("Delete this video?")).toBeTruthy();

    await router.navigate({
      to: "/timeline/$momentId",
      params: { momentId: "moment-2" },
      search: { q: "" },
    });

    await waitFor(() =>
      expect(screen.queryByText("Delete this video?")).toBeNull(),
    );
    expect(api.deleteMedia).not.toHaveBeenCalled();
  });

  it("treats a video already gone as deleted", async () => {
    vi.mocked(api.deleteMedia).mockImplementation(async () => {
      deleted = true;
      throw new ApiError("Media not found", { status: 404 });
    });
    await openReader();
    await expandButton();

    await chooseDelete();

    await waitFor(() =>
      expect(screen.queryByText("Delete this video?")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Open video full screen" }),
      ).toBeNull(),
    );
    expect(
      screen.queryByText(
        "The video couldn’t be deleted. Check your connection and try again.",
      ),
    ).toBeNull();
  });

  it("offers the delete for a video that cannot be played", async () => {
    vi.mocked(api.momentMedia).mockImplementation(async () =>
      deleted ? [] : [video({ upload_status: "failed" })],
    );
    await openReader();
    expect(await screen.findByText("Media unavailable")).toBeTruthy();

    await chooseDelete();

    await waitFor(() =>
      expect(api.deleteMedia).toHaveBeenCalledWith("video-1"),
    );
  });

  it("keeps the confirmation open with a reason when the delete fails", async () => {
    vi.mocked(api.deleteMedia).mockRejectedValue(new Error("network"));
    await openReader();
    await expandButton();

    await chooseDelete();

    expect(
      await screen.findByText(
        "The video couldn’t be deleted. Check your connection and try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete video" })).toBeTruthy();
  });

  it("offers no delete for a video the prose embeds", async () => {
    vi.mocked(api.entry).mockResolvedValue(
      prose({
        ops: [
          { insert: "Watch.\n" },
          { insert: { video: "/api/v1/media/video-1/signed?sig=zzz" } },
          { insert: "\n" },
        ],
      }),
    );
    await openReader();
    await screen.findByRole("heading", { name: "Harbour morning" });
    await waitFor(() =>
      expect(document.querySelector(".jv-prose__video")).toBeTruthy(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Moment actions" }),
    );
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Download PDF",
      "Delete entry…",
    ]);
  });

  it("withholds the delete until the entry says what the prose embeds", async () => {
    vi.mocked(api.entry).mockImplementation(() => new Promise(() => {}));
    await openReader();
    await expandButton();

    await userEvent.click(
      screen.getByRole("button", { name: "Moment actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Delete video…" }),
    ).toBeNull();
  });

  it("disables video deletion in offline-restricted mode", async () => {
    resetSessionForTests();
    localStorage.setItem(
      "journiv.session-hint.v1",
      JSON.stringify({ version: 1, userId: user.id, signedInAt: now }),
    );
    await bootOffline();
    await openReader();
    await expandButton();

    await userEvent.click(
      screen.getByRole("button", { name: "Moment actions" }),
    );
    const deleteItem = await screen.findByRole("menuitem", {
      name: "Delete video…",
    });
    expect(deleteItem.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(deleteItem);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.deleteMedia).not.toHaveBeenCalled();
  });
});
