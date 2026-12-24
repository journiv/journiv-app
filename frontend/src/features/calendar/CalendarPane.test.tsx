import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { resetBootModeForTests } from "../../app/offline/offlineMode";
import type {
  ActivityResponse,
  IntegrationAssetResponse,
  JournalResponse,
  MomentCalendarItem,
  MomentPageResponse,
  MomentResponse,
  MoodResponse,
  UserResponse,
  UserSettingsResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { bootOffline } from "../../test/bootOffline";
import {
  clearPendingImmichAssets,
  consumePendingImmichAssets,
} from "../editor/immich/pendingImmichAssets";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moods: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    entry: vi.fn(),
    momentCalendar: vi.fn(),
    mediaLibrary: vi.fn(),
    activities: vi.fn(),
    userSettings: vi.fn(),
    instanceConfig: vi.fn(),
    integrationStatus: vi.fn(),
    immichAssets: vi.fn(),
    mediaFormats: vi.fn(),
  },
}));

const now = "2026-08-10T08:00:00Z";
const user: UserResponse = {
  id: "u1",
  email: "cal@example.com",
  name: "Cal",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};
const journal: JournalResponse = {
  id: "j1",
  user_id: "u1",
  title: "Daily notes",
  is_favorite: false,
  is_archived: false,
  entry_count: 1,
  total_words: 4,
  created_at: now,
  updated_at: now,
};
const mood: MoodResponse = {
  id: "mood-1",
  name: "Good",
  color_value: 0xff34d058,
  created_at: now,
  updated_at: now,
} as MoodResponse;
const moment: MomentResponse = {
  id: "moment-1",
  user_id: "u1",
  logged_at_utc: now,
  logged_date_tz: "2026-08-10",
  logged_timezone: "UTC",
  entry: {
    id: "entry-1",
    journal_id: journal.id,
    moment_id: "moment-1",
    title: "A clear day",
    content_plain_text: "Walked the long loop.",
    created_at: now,
    updated_at: now,
  },
};
const calendarItems: MomentCalendarItem[] = [
  {
    logged_date_tz: "2026-08-10",
    primary_mood_id: "mood-1",
    moment_count: 2,
    thumbnail_url: null,
  },
];
const dayPage: MomentPageResponse = { items: [moment] };
const activity = {
  id: "act-1",
  name: "Cycling",
  icon: null,
  color: null,
  created_at: now,
  updated_at: now,
} as unknown as ActivityResponse;

const userSettings: UserSettingsResponse = {
  user_id: "u1",
  theme: "system",
  time_format: "system",
  start_of_week_day: 0,
  time_zone: "UTC",
  created_at: now,
  updated_at: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  clearPendingImmichAssets();
  resetBootModeForTests();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.userSettings).mockResolvedValue(userSettings);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moods).mockResolvedValue([mood]);
  vi.mocked(api.momentCalendar).mockResolvedValue(calendarItems);
  vi.mocked(api.moments).mockResolvedValue(dayPage);
  vi.mocked(api.activities).mockResolvedValue([activity]);
  vi.mocked(api.moment).mockResolvedValue(moment);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.instanceConfig).mockResolvedValue({
    import_export_max_file_size_mb: 100,
    max_file_size_mb: 50,
    disable_signup: false,
    oidc_enabled: false,
    oidc_only: false,
    map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    plus: { available: false, tier: "member", upgrade_url: "x" },
  });
  vi.mocked(api.integrationStatus).mockResolvedValue({
    provider: "immich",
    status: "disconnected",
    is_active: false,
    import_mode: "link_only",
  });
  vi.mocked(api.immichAssets).mockResolvedValue({
    assets: [],
    page: 1,
    limit: 24,
    total: 0,
    has_more: false,
  });
  vi.mocked(api.entry).mockResolvedValue({
    ...moment.entry,
    user_id: "u1",
    content_delta: { ops: [{ insert: "Walked the long loop.\n" }] },
    word_count: 4,
  } as never);
});

async function renderRoute(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { ...view, router };
}

describe("CalendarPane", () => {
  it("renders the month grid with a mood-tinted, counted day", async () => {
    await renderRoute("/timeline?view=calendar&month=2026-08");

    expect(
      await screen.findByRole("heading", { name: "Calendar" }),
    ).toBeTruthy();
    expect(screen.getByText(/August 2026/)).toBeTruthy();

    const day = await screen.findByRole("link", { name: /2 moments/ });
    expect(day.getAttribute("aria-label")).toMatch(/August/i);
    expect(day.getAttribute("aria-label")).toMatch(/\b10\b/);
    expect(day.className).toContain("has-mood");
    expect(day.getAttribute("style")).toContain("--mood-accent");

    await waitFor(() =>
      expect(vi.mocked(api.momentCalendar)).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date: "2026-07-27",
          end_date: "2026-09-06",
        }),
      ),
    );
    const weekdays = Array.from(
      document.querySelectorAll(".jv-calendar__weekday"),
    ).map((el) => el.textContent);
    expect(weekdays[0]).toMatch(/mon/i);
    expect(weekdays[6]).toMatch(/sun/i);
  });

  it("starts the grid on Sunday when the user's start_of_week_day is 6", async () => {
    vi.mocked(api.userSettings).mockResolvedValue({
      ...userSettings,
      start_of_week_day: 6,
    });
    await renderRoute("/timeline?view=calendar&month=2026-08");

    await waitFor(() =>
      expect(vi.mocked(api.momentCalendar)).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date: "2026-07-26",
          end_date: "2026-09-05",
        }),
      ),
    );
    const weekdays = Array.from(
      document.querySelectorAll(".jv-calendar__weekday"),
    ).map((el) => el.textContent);
    expect(weekdays[0]).toMatch(/sun/i);
    expect(weekdays[6]).toMatch(/sat/i);
  });

  it("opens the selected day's moments and keeps the calendar mounted when one is read", async () => {
    const { router } = await renderRoute(
      "/timeline?view=calendar&month=2026-08",
    );

    const day = await screen.findByRole("link", { name: /2 moments/ });
    await userEvent.click(day);

    await waitFor(() =>
      expect(router.state.location.search.date).toBe("2026-08-10"),
    );
    expect(await screen.findByText("A clear day")).toBeTruthy();
    await waitFor(() =>
      expect(vi.mocked(api.moments)).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date: "2026-08-10",
          end_date: "2026-08-10",
        }),
      ),
    );

    // Open the moment in the reader — view, month and selected day must survive.
    await userEvent.click(screen.getByText("A clear day"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    expect(router.state.location.search.view).toBe("calendar");
    expect(router.state.location.search.month).toBe("2026-08");
    expect(router.state.location.search.date).toBe("2026-08-10");
    // Both panes are present: the calendar grid and the reader.
    expect(screen.getByText(/August 2026/)).toBeTruthy();
  });

  it("narrows to the list's entity scope and keeps it through every link", async () => {
    const { router } = await renderRoute(
      "/timeline?q=&activity=act-1&view=calendar&month=2026-08",
    );

    // Named for the scope, with the way back to everything.
    expect(
      await screen.findByRole("heading", { name: "Cycling" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "All moments" })).toBeTruthy();
    await waitFor(() =>
      expect(vi.mocked(api.momentCalendar)).toHaveBeenCalledWith(
        expect.objectContaining({ activity_ids: ["act-1"] }),
      ),
    );

    // The selected day's moments are the scope's, and opening one keeps it.
    await userEvent.click(
      await screen.findByRole("link", { name: /2 moments/ }),
    );
    await waitFor(() =>
      expect(vi.mocked(api.moments)).toHaveBeenCalledWith(
        expect.objectContaining({
          activity_ids: ["act-1"],
          start_date: "2026-08-10",
          end_date: "2026-08-10",
        }),
      ),
    );
    expect(router.state.location.search.activity).toBe("act-1");
    await userEvent.click(await screen.findByText("A clear day"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    expect(router.state.location.search.activity).toBe("act-1");

    // Changing month keeps the scope too.
    await userEvent.click(
      screen.getByRole("button", { name: "Previous month" }),
    );
    await waitFor(() =>
      expect(router.state.location.search.month).toBe("2026-07"),
    );
    expect(router.state.location.search.activity).toBe("act-1");
    await waitFor(() =>
      expect(vi.mocked(api.momentCalendar)).toHaveBeenLastCalledWith(
        expect.objectContaining({
          activity_ids: ["act-1"],
          start_date: expect.stringMatching(/^2026-0[67]-/),
        }),
      ),
    );

    // Leaving the scope stays in the calendar, on the same month.
    await userEvent.click(screen.getByRole("link", { name: "All moments" }));
    await waitFor(() =>
      expect(router.state.location.search.activity).toBeUndefined(),
    );
    expect(router.state.location.search.view).toBe("calendar");
    expect(router.state.location.search.month).toBe("2026-07");
  });

  it("moves between months from the navigation control", async () => {
    const { router } = await renderRoute(
      "/timeline?view=calendar&month=2026-08",
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Previous month" }),
    );
    await waitFor(() =>
      expect(router.state.location.search.month).toBe("2026-07"),
    );
    expect(screen.getByText(/July 2026/)).toBeTruthy();
  });

  it("jumps to any month and year from the picker dropdowns", async () => {
    const { router } = await renderRoute(
      "/timeline?view=calendar&month=2026-08",
    );

    await userEvent.selectOptions(await screen.findByLabelText("Year"), "2023");
    await waitFor(() =>
      expect(router.state.location.search.month).toBe("2023-08"),
    );

    await userEvent.selectOptions(screen.getByLabelText("Month"), "March");
    await waitFor(() =>
      expect(router.state.location.search.month).toBe("2023-03"),
    );
    expect(screen.getByText(/March 2023/)).toBeTruthy();
  });

  it("shows an error state with a retry when the calendar fails", async () => {
    vi.mocked(api.momentCalendar).mockRejectedValueOnce(new Error("offline"));
    await renderRoute("/timeline?view=calendar&month=2026-08");

    expect(
      await screen.findByText("The calendar could not be loaded"),
    ).toBeTruthy();
    vi.mocked(api.momentCalendar).mockResolvedValueOnce(calendarItems);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/August 2026/)).toBeTruthy();
  });

  it("lets the writer click an empty day and open a pre-dated new entry", async () => {
    vi.mocked(api.moments).mockResolvedValueOnce({ items: [] });
    const { router } = await renderRoute(
      "/timeline?view=calendar&month=2026-08",
    );

    const emptyDay = await screen.findByRole("link", {
      name: /August 12, 2026, no moments/i,
    });
    await userEvent.click(emptyDay);

    await waitFor(() =>
      expect(router.state.location.search.date).toBe("2026-08-12"),
    );
    expect(await screen.findByText("Nothing written this day")).toBeTruthy();
    const dayPanel = screen.getByRole("region", {
      name: /August 12, 2026/i,
    });
    const newEntryLink = within(dayPanel).getByRole("button", {
      name: "New entry",
    });
    expect(newEntryLink.getAttribute("href")).toContain(
      "/timeline/new?q=&date=2026-08-12",
    );
    expect(api.immichAssets).not.toHaveBeenCalled();
  });

  it("shows that day's Immich photos and starts a new entry with selected ones", async () => {
    const immichPhoto: IntegrationAssetResponse = {
      id: "immich-1",
      type: "IMAGE",
      title: "sunset.jpg",
      taken_at: "2026-08-12T18:00:00Z",
      thumb_url: "/thumb/immich-1",
      original_url: "/orig/immich-1",
    };
    vi.mocked(api.moments).mockResolvedValueOnce({ items: [] });
    vi.mocked(api.instanceConfig).mockResolvedValue({
      import_export_max_file_size_mb: 100,
      max_file_size_mb: 50,
      disable_signup: false,
      oidc_enabled: false,
      oidc_only: false,
      map_style_url: "https://tiles.openfreemap.org/styles/liberty",
      immich_base_url: "https://photos.example.com",
      plus: { available: false, tier: "member", upgrade_url: "x" },
    });
    vi.mocked(api.integrationStatus).mockResolvedValue({
      provider: "immich",
      status: "connected",
      is_active: true,
      import_mode: "link_only",
    });
    vi.mocked(api.immichAssets).mockResolvedValue({
      assets: [immichPhoto],
      page: 1,
      limit: 24,
      total: 1,
      has_more: false,
    });

    const { router } = await renderRoute(
      "/timeline?view=calendar&month=2026-08&date=2026-08-12",
    );

    const tile = await screen.findByRole("checkbox", { name: "sunset.jpg" });
    await waitFor(() =>
      expect(api.immichAssets).toHaveBeenCalledWith(
        expect.objectContaining({
          taken_after: expect.any(String),
          taken_before: expect.any(String),
        }),
      ),
    );
    await userEvent.click(tile);
    await userEvent.click(
      screen.getByRole("button", { name: "New entry with 1 photo" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/new"),
    );
    expect(router.state.location.search.date).toBe("2026-08-12");
    expect(consumePendingImmichAssets("2026-08-12")).toEqual([immichPhoto]);
  });

  it("keeps loaded Immich photos visible and offers retry when loading the next page fails", async () => {
    const firstPhoto: IntegrationAssetResponse = {
      id: "immich-page-1",
      type: "IMAGE",
      title: "page-one.jpg",
      taken_at: "2026-08-12T10:00:00Z",
      thumb_url: "/thumb/immich-page-1",
      original_url: "/orig/immich-page-1",
    };
    const secondPhoto: IntegrationAssetResponse = {
      id: "immich-page-2",
      type: "IMAGE",
      title: "page-two.jpg",
      taken_at: "2026-08-12T14:00:00Z",
      thumb_url: "/thumb/immich-page-2",
      original_url: "/orig/immich-page-2",
    };
    vi.mocked(api.moments).mockResolvedValueOnce({ items: [] });
    vi.mocked(api.instanceConfig).mockResolvedValue({
      import_export_max_file_size_mb: 100,
      max_file_size_mb: 50,
      disable_signup: false,
      oidc_enabled: false,
      oidc_only: false,
      map_style_url: "https://tiles.openfreemap.org/styles/liberty",
      immich_base_url: "https://photos.example.com",
      plus: { available: false, tier: "member", upgrade_url: "x" },
    });
    vi.mocked(api.integrationStatus).mockResolvedValue({
      provider: "immich",
      status: "connected",
      is_active: true,
      import_mode: "link_only",
    });
    vi.mocked(api.immichAssets)
      .mockResolvedValueOnce({
        assets: [firstPhoto],
        page: 1,
        limit: 24,
        total: 2,
        has_more: true,
      })
      .mockRejectedValueOnce(new Error("page 2 failed"))
      .mockResolvedValueOnce({
        assets: [secondPhoto],
        page: 2,
        limit: 24,
        total: 2,
        has_more: false,
      });

    await renderRoute("/timeline?view=calendar&month=2026-08&date=2026-08-12");

    expect(
      await screen.findByRole("checkbox", { name: "page-one.jpg" }),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Show more" }));

    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(
        "Immich photos for this day could not be loaded.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "page-one.jpg" })).toBeTruthy();

    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("checkbox", { name: "page-two.jpg" }),
    ).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "page-one.jpg" })).toBeTruthy();
  });

  it("disables new entry creation and skips Immich fetches in offline-restricted mode", async () => {
    const readHintSpy = vi
      .spyOn(sessionStore, "readHint")
      .mockReturnValue({ userId: "u1", email: "cal@example.com" } as never);
    sessionStore.clear();
    resetBootModeForTests();
    await bootOffline();
    vi.mocked(api.instanceConfig).mockResolvedValue({
      import_export_max_file_size_mb: 100,
      max_file_size_mb: 50,
      disable_signup: false,
      oidc_enabled: false,
      oidc_only: false,
      map_style_url: "https://tiles.openfreemap.org/styles/liberty",
      immich_base_url: "https://photos.example.com",
      plus: { available: false, tier: "member", upgrade_url: "x" },
    });

    try {
      await renderRoute(
        "/timeline?view=calendar&month=2026-08&date=2026-08-12",
      );
      const buttons = await screen.findAllByRole("button", {
        name: "New entry",
      });
      expect(buttons.length).toBeGreaterThan(0);
      expect(
        buttons.every((button) => (button as HTMLButtonElement).disabled),
      ).toBe(true);
      expect(api.immichAssets).not.toHaveBeenCalled();
    } finally {
      readHintSpy.mockRestore();
    }
  });
});
