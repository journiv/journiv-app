import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { FakeRecorder } from "./dictationTestKit";
import { requestVoiceNote } from "./voiceNoteRequest";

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

afterEach(() => vi.unstubAllGlobals());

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

const bodyText = () => screen.getByLabelText("Entry body").textContent;

describe("EntryEditorPage when no journal exists", () => {
  it("asks for the first journal in one step, then puts the caret in the text", async () => {
    const person = userEvent.setup();
    await renderNewEntry();

    const dialog = await screen.findByRole("dialog", {
      name: "Create your first journal",
    });
    expect(
      (within(dialog).getByLabelText("Title") as HTMLInputElement).value,
    ).toBe("My journal");
    await person.click(
      within(dialog).getByRole("button", { name: "Create journal" }),
    );

    await waitFor(() =>
      expect(api.createJournal).toHaveBeenCalledWith(
        expect.objectContaining({ title: "My journal" }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Entry body")),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  }, 45_000);

  it("starts a shortcut's voice note only once there is a journal", async () => {
    // The form covers the editor, and with it the button that stops recording.
    const microphone = vi.fn(() => new Promise<MediaStream>(() => {}));
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("isSecureContext", true);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: microphone },
    });
    const person = userEvent.setup();
    await renderNewEntry();
    const dialog = await screen.findByRole("dialog", {
      name: "Create your first journal",
    });

    act(() => requestVoiceNote(Date.now()));
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(microphone).not.toHaveBeenCalled();

    await person.click(
      within(dialog).getByRole("button", { name: "Create journal" }),
    );
    await waitFor(() => expect(microphone).toHaveBeenCalledOnce());
  }, 45_000);

  it("keeps what was typed when Done leads to the first journal", async () => {
    const person = userEvent.setup();
    await renderNewEntry();
    const cancel = async () =>
      person.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Cancel",
        }),
      );
    await cancel();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Said calmly, with the way forward beside it.
    expect(
      screen.getByRole("button", { name: "Create a journal" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    await person.type(screen.getByLabelText("Entry title"), "My first entry");
    await person.type(screen.getByLabelText("Entry body"), "Harbour lights.");
    await person.click(screen.getByRole("button", { name: "Done" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Create your first journal",
    });
    expect(api.createMoment).not.toHaveBeenCalled();
    await person.click(
      within(dialog).getByRole("button", { name: "Create journal" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      (screen.getByLabelText("Entry title") as HTMLTextAreaElement).value,
    ).toBe("My first entry");
    expect(bodyText()).toContain("Harbour lights.");

    await person.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(api.createMoment).toHaveBeenCalledOnce());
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
