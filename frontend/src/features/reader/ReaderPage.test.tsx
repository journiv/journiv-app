import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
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
    toggleEntryFavorite: vi.fn(),
    deleteEntry: vi.fn(),
    downloadEntryPdf: vi.fn(),
    mediaFormats: vi.fn(),
    prompt: vi.fn(),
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

const entryRecord: EntryResponse = {
  id: "entry-1",
  user_id: user.id,
  journal_id: journal.id,
  moment_id: "moment-1",
  title: "Cached morning note",
  content_plain_text: "Offline-readable text.",
  content_delta: { ops: [{ insert: "Offline-readable text.\n" }] },
  word_count: 2,
  created_at: now,
  updated_at: now,
};

const momentRecord = {
  id: "moment-1",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-09-03",
  logged_timezone: "UTC",
  entry: {
    id: entryRecord.id,
    journal_id: journal.id,
    moment_id: "moment-1",
    title: entryRecord.title,
    content_plain_text: entryRecord.content_plain_text,
    created_at: now,
    updated_at: now,
  },
} as unknown as MomentResponse;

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
  vi.mocked(api.moments).mockResolvedValue({ items: [momentRecord] } as never);
  vi.mocked(api.moment).mockResolvedValue(momentRecord);
  vi.mocked(api.momentCalendar).mockResolvedValue([]);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaLibrary).mockResolvedValue({ items: [] });
  vi.mocked(api.entry).mockResolvedValue(entryRecord);
  vi.mocked(api.toggleEntryFavorite).mockResolvedValue({
    ...entryRecord,
    is_favorite: true,
  });
  vi.mocked(api.deleteEntry).mockResolvedValue(undefined);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
});

afterEach(() => {
  resetBootModeForTests();
});

async function renderReader(seedCache = false) {
  const history = createMemoryHistory({
    initialEntries: [`/timeline/${momentRecord.id}`],
  });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: {
      retry: false,
      staleTime: seedCache ? Number.POSITIVE_INFINITY : 0,
    },
  });
  queryClient.setQueryData(queryKeys.me, user);
  queryClient.setQueryData(queryKeys.journals, [journal]);
  if (seedCache) {
    queryClient.setQueryData(queryKeys.moment(momentRecord.id), momentRecord);
    queryClient.setQueryData(queryKeys.entry(entryRecord.id), entryRecord);
    queryClient.setQueryData(queryKeys.momentMedia(momentRecord.id), []);
  }
  render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  await router.load();
}

describe("ReaderPage entry deletion", () => {
  it("disables entry deletion and explains a connection is required in offline-restricted mode", async () => {
    const person = userEvent.setup();
    resetSessionForTests();
    resetBootModeForTests();
    initBootMode("offline");

    await renderReader(true);

    const actionsTrigger = await screen.findByRole("button", {
      name: "Moment actions",
    });
    await person.click(actionsTrigger);

    const deleteItem = await screen.findByText(
      "Delete entry (needs a connection)",
    );
    expect(
      deleteItem.closest("[aria-disabled='true'], [disabled]"),
    ).not.toBeNull();

    await person.click(deleteItem);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.deleteEntry).not.toHaveBeenCalled();
  }, 15_000);

  it("allows deleting an entry with confirmation when online", async () => {
    const person = userEvent.setup();
    await renderReader();

    const actionsTrigger = await screen.findByRole("button", {
      name: "Moment actions",
    });
    await person.click(actionsTrigger);

    const deleteItem = await screen.findByText("Delete entry…");
    await person.click(deleteItem);

    const confirmButton = await screen.findByRole("button", {
      name: "Delete entry",
    });
    await person.click(confirmButton);

    await waitFor(() => {
      expect(api.deleteEntry).toHaveBeenCalledWith(entryRecord.id);
    });
  }, 15_000);
});

describe("ReaderPage entry deletion", () => {
  it("disables entry deletion and explains a connection is required in offline-restricted mode", async () => {
    const person = userEvent.setup();
    resetSessionForTests();
    localStorage.setItem(
      "journiv.session-hint.v1",
      JSON.stringify({
        version: 1,
        userId: user.id,
        signedInAt: now,
      }),
    );
    initBootMode("offline");

    await renderReader(true);

    const actionsTrigger = await screen.findByRole("button", {
      name: "Moment actions",
    });
    await person.click(actionsTrigger);

    const deleteItem = await screen.findByText(
      "Delete entry (needs a connection)",
    );
    expect(
      deleteItem.closest("[aria-disabled='true'], [disabled]"),
    ).not.toBeNull();

    await person.click(deleteItem);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.deleteEntry).not.toHaveBeenCalled();
  });

  it("allows deleting an entry with confirmation when online", async () => {
    const person = userEvent.setup();
    await renderReader();

    const actionsTrigger = await screen.findByRole("button", {
      name: "Moment actions",
    });
    await person.click(actionsTrigger);

    const deleteItem = await screen.findByText("Delete entry…");
    await person.click(deleteItem);

    const confirmButton = await screen.findByRole("button", {
      name: "Delete entry",
    });
    await person.click(confirmButton);

    await waitFor(() => {
      expect(api.deleteEntry).toHaveBeenCalledWith(entryRecord.id);
    });
  });
});

describe("ReaderPage entry favorite toggle", () => {
  it("toggles favorite status when online", async () => {
    const person = userEvent.setup();
    await renderReader();

    const starButton = await screen.findByRole("button", {
      name: "Add to favorites",
    });
    expect(starButton.getAttribute("aria-pressed")).toBe("false");

    await person.click(starButton);

    await waitFor(() => {
      expect(api.toggleEntryFavorite).toHaveBeenCalledWith(entryRecord.id);
    });
    expect(
      await screen.findByRole("button", { name: "Remove from favorites" }),
    ).toBeTruthy();
  });

  it("disables the favorite toggle in offline-restricted mode", async () => {
    resetSessionForTests();
    resetBootModeForTests();
    initBootMode("offline");

    await renderReader(true);

    const starButton = await screen.findByRole("button", {
      name: "Favorites need a connection",
    });
    expect((starButton as HTMLButtonElement).disabled).toBe(true);
    expect(api.toggleEntryFavorite).not.toHaveBeenCalled();
  });
});
