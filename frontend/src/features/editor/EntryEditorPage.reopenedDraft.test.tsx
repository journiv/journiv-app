import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import type {
  EntryResponse,
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentMedia: vi.fn(),
    entry: vi.fn(),
    drafts: vi.fn(),
    updateMoment: vi.fn(),
    deleteMoment: vi.fn(),
    deleteEntry: vi.fn(),
    mediaFormats: vi.fn(),
  },
}));

const now = "2026-12-01T09:00:00Z";
const user: UserResponse = {
  id: "user-1",
  email: "d@example.com",
  name: "Drafter",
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
  entry_count: 0,
  total_words: 0,
  created_at: now,
  updated_at: now,
};
const entry: EntryResponse = {
  id: "entry-1",
  user_id: user.id,
  journal_id: journal.id,
  moment_id: "moment-1",
  title: "Half a thought",
  content_delta: { ops: [{ insert: "Coffee.\n" }] },
  word_count: 1,
  is_draft: true,
  created_at: now,
  updated_at: now,
};
const moment: MomentResponse = {
  id: "moment-1",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-12-01",
  logged_timezone: "Europe/Vienna",
  entry: { ...entry, content_plain_text: "Coffee." },
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStore.adopt({ accessToken: "a", userId: user.id });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.moment).mockResolvedValue(moment);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.entry).mockResolvedValue(entry);
  vi.mocked(api.drafts).mockResolvedValue([entry]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.updateMoment).mockResolvedValue(moment);
});

async function open() {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/timeline/moment-1/edit"] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole("button", { name: "Done" }, { timeout: 10_000 });
  return router;
}

describe("a draft reopened from Drafts", () => {
  it("is labelled as a draft, not as saved to the journal", async () => {
    await open();
    expect(
      screen.getByRole("button", { name: /^Draft\. This is a draft/ }),
    ).toBeTruthy();
  }, 25_000);

  it("is published by Done", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(api.updateMoment).toHaveBeenCalled());
    expect(api.updateMoment).toHaveBeenCalledWith("moment-1", {
      entry_update: expect.objectContaining({
        title: "Half a thought",
        is_draft: false,
        expected_updated_at: now,
      }),
    });
  }, 25_000);

  it("survives Cancel, which goes back to the list", async () => {
    const router = await open();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
    expect(api.deleteEntry).not.toHaveBeenCalled();
    expect(api.deleteMoment).not.toHaveBeenCalled();
  }, 25_000);
});
