import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    createJournal: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentMedia: vi.fn(),
    entry: vi.fn(),
    createMoment: vi.fn(),
    updateMoment: vi.fn(),
    createDraftEntry: vi.fn(),
    deleteMoment: vi.fn(),
    deleteEntry: vi.fn(),
    mediaFormats: vi.fn(),
    prompt: vi.fn(),
    prompts: vi.fn(),
    dailyPrompt: vi.fn(),
    randomPrompt: vi.fn(),
  },
}));

const now = "2026-09-03T09:00:00Z";

const user: UserResponse = {
  id: "user-1",
  email: "w@example.com",
  name: "Writer",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};

const createdJournal: JournalResponse = {
  id: "journal-new",
  user_id: user.id,
  title: "My First Journal",
  is_favorite: false,
  is_archived: false,
  entry_count: 0,
  total_words: 0,
  created_at: now,
  updated_at: now,
};

const createdMoment = {
  id: "moment-new",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-09-03",
  logged_timezone: "UTC",
  entry: {
    id: "entry-new",
    journal_id: createdJournal.id,
    moment_id: "moment-new",
    title: "My first drafted entry",
    created_at: now,
    updated_at: now,
  },
} as unknown as MomentResponse;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "access", userId: user.id });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([]);
  vi.mocked(api.createJournal).mockImplementation(async (body) => {
    const next = { ...createdJournal, title: body.title };
    vi.mocked(api.journals).mockResolvedValue([next]);
    return next;
  });
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.moment).mockRejectedValue(
    new ApiError("nope", { status: 404 }),
  );
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.createMoment).mockResolvedValue(createdMoment);
  vi.mocked(api.updateMoment).mockResolvedValue(createdMoment);
});

async function renderNewEntry() {
  const history = createMemoryHistory({ initialEntries: ["/timeline/new"] });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  queryClient.setQueryData(queryKeys.me, user);
  render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  await router.load();
  return queryClient;
}

describe("EntryEditorPage when no journal exists", () => {
  it("guides the user to create a journal inline without losing drafted content", async () => {
    const person = userEvent.setup();
    await renderNewEntry();

    expect(
      await screen.findByText(
        "Create a journal first so you can save this entry.",
      ),
    ).toBeTruthy();

    const titleInput = screen.getByLabelText("Entry title");
    await person.type(titleInput, "My first drafted entry");

    const createButtons = screen.getAllByRole("button", {
      name: "Create a journal",
    });
    await person.click(createButtons[0]);

    const dialogTitleInput = await screen.findByLabelText("Title");
    await person.type(dialogTitleInput, "My First Journal");

    const submitJournalButton = screen.getByRole("button", {
      name: "Create journal",
    });
    await person.click(submitJournalButton);

    await waitFor(() => {
      expect(api.createJournal).toHaveBeenCalledWith(
        expect.objectContaining({ title: "My First Journal" }),
      );
    });

    expect(
      (screen.getByLabelText("Entry title") as HTMLTextAreaElement).value,
    ).toBe("My first drafted entry");
  }, 45_000);

  it("keeps the editor open when a refresh of the journals fails", async () => {
    const queryClient = await renderNewEntry();
    const title = await screen.findByLabelText("Entry title");

    vi.mocked(api.journals).mockRejectedValue(new Error("offline"));
    await act(() =>
      queryClient.invalidateQueries({ queryKey: queryKeys.journals }),
    );

    expect(queryClient.getQueryState(queryKeys.journals)?.status).toBe("error");
    expect(screen.getByLabelText("Entry title")).toBe(title);
  }, 45_000);
});
