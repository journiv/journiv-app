import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import type {
  EntryResponse,
  InstanceConfigResponse,
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import {
  initBootMode,
  resetBootModeForTests,
} from "../../app/offline/offlineMode";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { Toaster } from "../../components/ui/toast";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    instanceConfig: vi.fn(),
    journals: vi.fn(),
    moods: vi.fn(),
    tags: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentCalendar: vi.fn(),
    momentMedia: vi.fn(),
    mediaLibrary: vi.fn(),
    entry: vi.fn(),
    setEntryFavorite: vi.fn(),
    mediaFormats: vi.fn(),
    refresh: vi.fn(),
  },
}));

const now = "2026-09-03T09:00:00Z";

const instanceConfig: InstanceConfigResponse = {
  import_export_max_file_size_mb: 100,
  max_file_size_mb: 50,
  disable_signup: false,
  oidc_enabled: false,
  oidc_only: false,
  map_style_url: "https://tiles.openfreemap.org/styles/liberty",
  plus: {
    available: false,
    tier: "member",
    upgrade_url: "https://journiv.com",
  },
};

const user: UserResponse = {
  id: "user-1",
  email: "w@example.com",
  name: "Writer",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};

const journal: JournalResponse = {
  id: "journal-1",
  user_id: user.id,
  title: "Daily notes",
  is_favorite: false,
  is_archived: false,
  entry_count: 1,
  total_words: 12,
  created_at: now,
  updated_at: now,
};

const favoriteMoment = {
  id: "moment-fav",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-09-03",
  logged_timezone: "UTC",
  entry: {
    id: "entry-fav",
    journal_id: journal.id,
    moment_id: "moment-fav",
    title: "Evening walk",
    content_plain_text: "A quiet evening by the lake.",
    is_favorite: true,
    created_at: now,
    updated_at: now,
  },
} as unknown as MomentResponse;

const updatedUnfavoritedEntry: EntryResponse = {
  id: "entry-fav",
  user_id: user.id,
  journal_id: journal.id,
  moment_id: "moment-fav",
  title: "Evening walk",
  content_plain_text: "A quiet evening by the lake.",
  content_delta: { ops: [{ insert: "A quiet evening by the lake.\n" }] },
  word_count: 6,
  is_favorite: false,
  created_at: now,
  updated_at: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  resetSessionForTests();
  resetBootModeForTests();

  sessionStore.adopt({ accessToken: "access", userId: user.id });
  initBootMode("restored");

  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.instanceConfig).mockResolvedValue(instanceConfig);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moods).mockResolvedValue([]);
  vi.mocked(api.tags).mockResolvedValue([]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.moment).mockResolvedValue(favoriteMoment);
  vi.mocked(api.momentCalendar).mockResolvedValue([]);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaLibrary).mockResolvedValue({ items: [] });
  vi.mocked(api.setEntryFavorite).mockResolvedValue(updatedUnfavoritedEntry);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
});

afterEach(() => {
  resetBootModeForTests();
});

async function renderFavorites() {
  const history = createMemoryHistory({ initialEntries: ["/favorites"] });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: 0 },
  });
  queryClient.setQueryData(queryKeys.me, user);
  queryClient.setQueryData(queryKeys.journals, [journal]);

  render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </QueryClientProvider>
    </StrictMode>,
  );
  await router.load();
  return { router, queryClient };
}

describe("FavoritesPage", () => {
  it("shows an empty state when there are no favorited entries", async () => {
    await renderFavorites();

    expect(await screen.findByText("No favorites yet")).toBeTruthy();
    expect(
      screen.getByText("Star an entry while reading to keep it handy here."),
    ).toBeTruthy();
    expect(api.moments).toHaveBeenCalledWith(
      expect.objectContaining({ favorites_only: true }),
    );
  });

  it("lists favorited entries with links into the reader and lets you unfavorite", async () => {
    const person = userEvent.setup();
    vi.mocked(api.moments).mockResolvedValue({
      items: [favoriteMoment],
    } as never);

    await renderFavorites();

    const link = await screen.findByRole("link", { name: /Evening walk/ });
    expect(link.getAttribute("href")).toContain("/timeline/moment-fav");

    const starButton = screen.getByRole("button", {
      name: "Remove from favorites: Evening walk",
    });
    expect(starButton.getAttribute("aria-pressed")).toBe("true");

    await person.click(starButton);

    await waitFor(() => {
      expect(api.setEntryFavorite).toHaveBeenCalledWith("entry-fav", false);
    });
  });

  it("retries unfavoriting with is_favorite false after a failure", async () => {
    const person = userEvent.setup();
    vi.mocked(api.moments).mockResolvedValue({
      items: [favoriteMoment],
    } as never);
    vi.mocked(api.setEntryFavorite)
      .mockRejectedValueOnce(new Error("network lost"))
      .mockResolvedValueOnce(updatedUnfavoritedEntry);

    await renderFavorites();

    await person.click(
      await screen.findByRole("button", {
        name: "Remove from favorites: Evening walk",
      }),
    );

    const toast = await screen.findByRole("alertdialog", { hidden: true });
    await person.click(
      within(toast).getByRole("button", { name: "Retry", hidden: true }),
    );

    await waitFor(() => {
      expect(api.setEntryFavorite).toHaveBeenCalledTimes(2);
    });
    expect(api.setEntryFavorite).toHaveBeenNthCalledWith(1, "entry-fav", false);
    expect(api.setEntryFavorite).toHaveBeenNthCalledWith(2, "entry-fav", false);
  });

  it("shows an error state with retry when favorites fail to load", async () => {
    const person = userEvent.setup();
    vi.mocked(api.moments)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ items: [favoriteMoment] } as never);

    await renderFavorites();

    expect(
      await screen.findByText("Favorites could not be loaded"),
    ).toBeTruthy();

    await person.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Evening walk")).toBeTruthy();
  });
});
