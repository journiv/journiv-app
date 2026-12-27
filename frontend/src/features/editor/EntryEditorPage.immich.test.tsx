import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import type {
  EntryResponse,
  IntegrationStatusResponse,
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { todayInTimezone } from "../../lib/datetime";
import {
  clearPendingImmichAssets,
  consumePendingImmichAssets,
  stashPendingImmichAssets,
} from "./immich/pendingImmichAssets";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentMedia: vi.fn(),
    entry: vi.fn(),
    mediaFormats: vi.fn(),
    createMoment: vi.fn(),
    updateMoment: vi.fn(),
    createDraftEntry: vi.fn(),
    instanceConfig: vi.fn(),
    integrationStatus: vi.fn(),
    immichAssets: vi.fn(),
    importFromImmich: vi.fn(),
  },
}));

// The timeline beside the editor has rows of its own, but no layout in jsdom.
vi.mock("@tanstack/react-virtual", async (original) => ({
  ...(await original<typeof import("@tanstack/react-virtual")>()),
  useVirtualizer: ({ count }: { count: number }) => {
    const rows = Array.from({ length: count }, (_, index) => ({
      key: index,
      index,
      start: index * 140,
      end: (index + 1) * 140,
      size: 140,
      lane: 0,
    }));
    return {
      getTotalSize: () => count * 140,
      getVirtualItems: () => rows,
      measurementsCache: rows,
      measure: vi.fn(),
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
    };
  },
}));

const now = "2026-08-24T08:30:00Z";
const user: UserResponse = {
  id: "user-1",
  email: "w@example.com",
  name: "W",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};
const journal: JournalResponse = {
  id: "journal-1",
  user_id: user.id,
  title: "Daily",
  is_favorite: false,
  is_archived: false,
  entry_count: 1,
  total_words: 1,
  created_at: now,
  updated_at: now,
};
const moment: MomentResponse = {
  id: "moment-1",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-08-24",
  logged_timezone: "Europe/Vienna",
  entry: {
    id: "entry-1",
    journal_id: journal.id,
    moment_id: "moment-1",
    title: "Morning",
    created_at: now,
    updated_at: now,
  },
};
const entry: EntryResponse = {
  id: "entry-1",
  user_id: user.id,
  journal_id: journal.id,
  moment_id: moment.id,
  title: "Morning",
  content_plain_text: "Coffee.",
  content_delta: { ops: [{ insert: "Coffee.\n" }] },
  word_count: 1,
  created_at: now,
  updated_at: now,
};

const connected: IntegrationStatusResponse = {
  provider: "immich",
  status: "connected",
  is_active: true,
  import_mode: "link_only",
};

function baseConfig(immich: boolean) {
  return {
    import_export_max_file_size_mb: 100,
    max_file_size_mb: 50,
    disable_signup: false,
    oidc_enabled: false,
    oidc_only: false,
    map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    ...(immich ? { immich_base_url: "https://photos.example.com" } : {}),
    plus: { available: false, tier: "member", upgrade_url: "x" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearPendingImmichAssets();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [moment] } as never);
  vi.mocked(api.moment).mockResolvedValue(moment);
  vi.mocked(api.entry).mockResolvedValue(entry);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.instanceConfig).mockResolvedValue(baseConfig(true));
  vi.mocked(api.integrationStatus).mockResolvedValue(connected);
  vi.mocked(api.immichAssets).mockResolvedValue({
    assets: [
      {
        id: "asset-a",
        type: "IMAGE",
        title: "a.jpg",
        taken_at: now,
        thumb_url: "/thumb/a",
        original_url: "/orig/a",
      },
    ],
    page: 1,
    limit: 100,
    total: 1,
    has_more: false,
  });
});

async function openEditor() {
  const history = createMemoryHistory({
    initialEntries: ["/timeline/moment-1/edit"],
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
  return screen.findByRole(
    "button",
    { name: /add photo, video or audio/i },
    { timeout: 10_000 },
  );
}

describe("EntryEditorPage · Immich media", () => {
  it("opens the source-chooser dialog when Immich is connected", async () => {
    const trigger = await openEditor();
    await userEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("tab", { name: "Immich" })).toBeTruthy();
    expect(
      within(dialog).getByRole("tab", { name: "This device" }),
    ).toBeTruthy();
    expect(
      await within(dialog).findByRole("checkbox", { name: "a.jpg" }),
    ).toBeTruthy();
  });

  it("goes straight to the OS file picker when no Immich server is configured", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(baseConfig(false));
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click");
    const trigger = await openEditor();
    await userEvent.click(trigger);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
  });

  it("routes the dialog's device tab back to the file input", async () => {
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, "click");
    const trigger = await openEditor();
    await userEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("tab", { name: "This device" }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Choose files" }),
    );

    expect(clickSpy).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    clickSpy.mockRestore();
  });

  it("filters the Immich picker to the edited moment's logged date and timezone", async () => {
    const trigger = await openEditor();
    await userEvent.click(trigger);
    await screen.findByRole("dialog");

    await waitFor(() =>
      expect(api.immichAssets).toHaveBeenCalledWith({
        page: 1,
        limit: 100,
        taken_after: "2026-08-23T22:00:00.000Z",
        taken_before: "2026-08-24T21:59:59.999Z",
      }),
    );
  });

  it("pre-dates a new entry from ?date= and attaches pending Immich assets", async () => {
    const pickedAsset = {
      id: "asset-cal-1",
      type: "IMAGE" as const,
      title: "hike.jpg",
      taken_at: "2026-08-12T10:00:00Z",
      thumb_url: "/thumb/hike",
      original_url: "/orig/hike",
    };
    stashPendingImmichAssets("2026-08-12", [pickedAsset]);
    vi.mocked(api.createMoment).mockResolvedValue({
      ...moment,
      id: "draft-moment-1",
      logged_date_tz: "2026-08-12",
      entry: undefined,
    });
    vi.mocked(api.createDraftEntry).mockResolvedValue({
      ...entry,
      id: "draft-entry-1",
      moment_id: "draft-moment-1",
      is_draft: true,
    });
    vi.mocked(api.importFromImmich).mockResolvedValue({
      job_id: "job-1",
      media: [],
    } as never);

    const history = createMemoryHistory({
      initialEntries: ["/timeline/new?date=2026-08-12"],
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

    await waitFor(() => {
      expect(api.createMoment).toHaveBeenCalledTimes(1);
      const payload = vi.mocked(api.createMoment).mock.calls[0]?.[0];
      expect(payload).toBeDefined();
      expect(payload?.logged_timezone).toBeTruthy();
      expect(payload?.logged_at_utc).toBeTruthy();
      expect(
        todayInTimezone(
          payload?.logged_timezone as string,
          new Date(payload?.logged_at_utc as string),
        ),
      ).toBe("2026-08-12");
    });
    await waitFor(() =>
      expect(api.importFromImmich).toHaveBeenCalledWith(
        expect.objectContaining({
          moment_id: "draft-moment-1",
          asset_ids: ["asset-cal-1"],
        }),
      ),
    );
  });

  it("rejects and clears a pending handoff when the editor has no matching date", () => {
    const pickedAsset = {
      id: "asset-cal-2",
      type: "IMAGE" as const,
      title: "stale.jpg",
      taken_at: "2026-08-12T10:00:00Z",
      thumb_url: "/thumb/stale",
      original_url: "/orig/stale",
    };
    stashPendingImmichAssets("2026-08-12", [pickedAsset]);
    expect(consumePendingImmichAssets(undefined)).toEqual([]);
    // Cleared so a later matching mount cannot resurrect an abandoned handoff.
    expect(consumePendingImmichAssets("2026-08-12")).toEqual([]);
  });

  it("blocks Done while draft preparation runs and offers Retry if draft creation fails", async () => {
    const user_ = userEvent.setup();
    const pickedAsset = {
      id: "asset-cal-3",
      type: "IMAGE" as const,
      title: "retry.jpg",
      taken_at: "2026-08-12T10:00:00Z",
      thumb_url: "/thumb/retry",
      original_url: "/orig/retry",
    };
    let rejectFirstCreate!: (error: Error) => void;
    vi.mocked(api.createMoment)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirstCreate = reject;
          }),
      )
      .mockResolvedValueOnce({
        ...moment,
        id: "draft-moment-retry",
        logged_date_tz: "2026-08-12",
        entry: undefined,
      });
    vi.mocked(api.createDraftEntry).mockResolvedValue({
      ...entry,
      id: "draft-entry-retry",
      moment_id: "draft-moment-retry",
      is_draft: true,
    });
    vi.mocked(api.importFromImmich).mockResolvedValue({
      job_id: "job-retry",
      media: [],
    } as never);

    stashPendingImmichAssets("2026-08-12", [pickedAsset]);
    const history = createMemoryHistory({
      initialEntries: ["/timeline/new?date=2026-08-12"],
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

    await waitFor(() => expect(api.createMoment).toHaveBeenCalledTimes(1));
    expect(
      (screen.getByRole("button", { name: "Done" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Change entry date and time",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    rejectFirstCreate(new Error("draft boom"));

    const handoffAlert = await screen.findByText(
      "Couldn’t attach the selected Immich photos. Try again.",
    );
    const alertContainer = handoffAlert.closest(
      "[role='alert']",
    ) as HTMLElement;
    expect(alertContainer).toBeTruthy();

    await user_.click(
      within(alertContainer).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() =>
      expect(api.importFromImmich).toHaveBeenCalledWith(
        expect.objectContaining({
          moment_id: "draft-moment-retry",
          asset_ids: ["asset-cal-3"],
        }),
      ),
    );
    await waitFor(() => {
      expect(
        screen.queryByText(
          "Could not prepare this entry for media. Try again.",
        ),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    });
  });
});
