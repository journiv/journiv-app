import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import Quill from "quill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  EntryResponse,
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { resetBootModeForTests } from "../../app/offline/offlineMode";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { bootOffline } from "../../test/bootOffline";
import type { DurableDraftDelta } from "./draftCanonical";
import {
  DraftStorageError,
  draftRepository,
  type EditorDraftV1,
} from "./draftRepository";
import { MediaUploadError, uploadMedia } from "./mediaUpload";
import { DRAFT_DEBOUNCE_MS } from "./useLocalDraft";

/**
 * Leaving the editor before the debounce has fired. The real page, the real
 * `QuillSurface` and the real router, because the bug lived between them: by
 * the time a passive teardown ran, React had already detached the surface the
 * document is read from.
 */

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentMedia: vi.fn(),
    entry: vi.fn(),
    drafts: vi.fn(),
    createMoment: vi.fn(),
    createDraftEntry: vi.fn(),
    updateMoment: vi.fn(),
    deleteMoment: vi.fn(),
    deleteEntry: vi.fn(),
    mediaFormats: vi.fn(),
  },
}));

vi.mock("./mediaUpload", async (original) => ({
  ...(await original<typeof import("./mediaUpload")>()),
  uploadMedia: vi.fn(),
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
  title: "A saved entry",
  content_delta: { ops: [{ insert: "Coffee.\n" }] },
  word_count: 1,
  is_draft: false,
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

const ENTRY_KEY = `${user.id}:entry:${entry.id}`;
const EDIT = "/timeline/moment-1/edit";
const LOCAL_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(async () => {
  vi.clearAllMocks();
  await draftRepository.deleteForUser(user.id);
  // The debounce never fires here, however slow the machine is: anything that
  // reaches storage got there because the editor was left.
  const realSetTimeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((
    handler: () => void,
    delay?: number,
  ) =>
    delay === DRAFT_DEBOUNCE_MS
      ? 0
      : realSetTimeout(handler, delay)) as unknown as typeof setTimeout);
  sessionStore.adopt({ accessToken: "a", userId: user.id });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.moment).mockResolvedValue(moment);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.entry).mockResolvedValue(entry);
  vi.mocked(api.drafts).mockResolvedValue([]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.createMoment).mockResolvedValue(moment);
  vi.mocked(api.createDraftEntry).mockResolvedValue(entry);
  vi.mocked(api.updateMoment).mockResolvedValue(moment);
});

afterEach(() => {
  vi.mocked(window.setTimeout).mockRestore();
});

async function open(path: string) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/timeline", path] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole("button", { name: "Done" }, { timeout: 10_000 });
  return { router, unmount: view.unmount };
}

const quill = () => {
  const root = screen.getByRole("textbox", { name: "Entry body" });
  const found = Quill.find(root.parentElement as HTMLElement);
  if (!(found instanceof Quill)) throw new Error("no editor");
  return found;
};
const write = (words: string) =>
  act(() => {
    quill().insertText(0, words, "user");
  });
const setTitle = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Entry title" }), {
    target: { value },
  });

const stored = () => draftRepository.listForUser(user.id);
const body = (record?: EditorDraftV1) => JSON.stringify(record?.contentDelta);

/** Answers the question asked before leaving. */
const answer = async (
  name: "Keep draft" | "Discard" | "Keep editing",
): Promise<string> => {
  const dialog = await screen.findByRole("alertdialog", {
    name: "Leave without saving?",
  });
  const text = dialog.textContent ?? "";
  fireEvent.click(within(dialog).getByRole("button", { name }));
  return text;
};

/** Long enough for a write that should NOT happen to have happened. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

describe("leaving within the debounce", () => {
  it("keeps the last edits when following a link", async () => {
    const { router } = await open(EDIT);
    setTitle("Retitled");
    write("Last words. ");
    fireEvent.click(
      screen.getAllByRole("link", { name: "Timeline" })[0] as HTMLElement,
    );
    expect(await answer("Keep draft")).toContain("draft on this device");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await waitFor(async () => expect(await stored()).toHaveLength(1));
    const record = (await draftRepository.read(ENTRY_KEY)) ?? undefined;
    expect(record?.title).toBe("Retitled");
    expect(body(record)).toContain("Last words. Coffee.");
  }, 25_000);

  it("keeps the last edits when going back", async () => {
    const { router } = await open(EDIT);
    write("Last words. ");
    act(() => router.history.back());
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await waitFor(async () =>
      expect(body((await stored())[0])).toContain("Last words."),
    );
  }, 25_000);

  it("keeps a new entry, shows it in Drafts, and does not reopen it", async () => {
    const { router } = await open("/timeline/new");
    setTitle("Barely started");
    write("Last words. ");
    act(() => {
      void router.navigate({ to: "/drafts", search: { q: "" } });
    });
    await answer("Keep draft");
    // The list reads this browser's copies as it opens, so this also proves
    // the write was ahead of that read.
    expect(
      await screen.findByRole("link", { name: /Barely started/ }),
    ).toBeTruthy();
    // Storing a first draft puts its id in the editor's URL. After leaving,
    // that would take the writer back into the editor.
    await settle();
    expect(router.state.location.pathname).toBe("/drafts");
    expect(body((await stored())[0])).toContain("Last words.");
  }, 25_000);

  it("keeps the last edits when the session ends", async () => {
    const { router } = await open(EDIT);
    write("Last words. ");
    act(() => sessionStore.clear());
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    await waitFor(async () =>
      expect(body((await stored())[0])).toContain("Last words."),
    );
  }, 25_000);

  it.each(["pagehide", "visibilitychange"])(
    "keeps the last edits on %s",
    async (event) => {
      await open(EDIT);
      write("Last words. ");
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      act(() => {
        (event === "pagehide" ? window : document).dispatchEvent(
          new Event(event),
        );
      });
      await waitFor(async () =>
        expect(body((await stored())[0])).toContain("Last words."),
      );
      visibility.mockRestore();
    },
    25_000,
  );

  it("stores nothing when nothing was written", async () => {
    const { router } = await open(EDIT);
    act(() => router.history.back());
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await settle();
    expect(await stored()).toEqual([]);
  }, 25_000);

  it("stores nothing when a new entry has only whitespace", async () => {
    const { router } = await open("/timeline/new");
    setTitle("   ");
    write("   \n");
    act(() => {
      void router.navigate({ to: "/timeline", search: { q: "" } });
    });
    // There is nothing to keep, so a draft is not offered.
    await screen.findByRole("alertdialog");
    expect(screen.queryByRole("button", { name: "Keep draft" })).toBeNull();
    await answer("Discard");
    await settle();
    expect(await stored()).toEqual([]);
  }, 25_000);

  it("leaves a recovered draft as it was when nothing was changed", async () => {
    const record: EditorDraftV1 = {
      key: `${user.id}:new:${LOCAL_ID}`,
      userId: user.id,
      localDraftId: LOCAL_ID,
      journalId: journal.id,
      title: "Half a thought",
      promptId: null,
      contentDelta: {
        ops: [{ insert: "Kept words.\n" }],
      } as unknown as DurableDraftDelta,
      modifiedAt: now,
      dirty: true,
    };
    await draftRepository.write(record);
    const router = createAppRouter(
      createMemoryHistory({
        initialEntries: [`/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`],
      }),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Done" }, { timeout: 10_000 });
    act(() => {
      void router.navigate({ to: "/timeline", search: { q: "" } });
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await stored()).toEqual([record]);
  }, 25_000);
});

describe("Cancel within the debounce", () => {
  it.each([EDIT, "/timeline/new"])(
    "stores nothing from %s",
    async (path) => {
      const { router } = await open(path);
      write("Discarded. ");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await answer("Discard");
      // A keystroke that lands before the editor has closed is discarded too.
      write("Also discarded. ");
      await waitFor(() =>
        expect(router.state.location.pathname).not.toBe(path),
      );
      await settle();
      expect(await stored()).toEqual([]);
    },
    25_000,
  );

  it("stores nothing when it takes a failed upload out of the writing", async () => {
    vi.mocked(uploadMedia).mockImplementation(() => ({
      promise: Promise.reject(new MediaUploadError("network", "offline")),
      abort: () => undefined,
    }));
    const { router } = await open(EDIT);
    write("Discarded. ");
    const picker = document.querySelector("input[type=file]");
    fireEvent.change(picker as HTMLInputElement, {
      target: { files: [new File(["x"], "note.mp3", { type: "audio/mpeg" })] },
    });
    await screen.findByText(/Upload failed/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await answer("Discard");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    await settle();
    expect(await stored()).toEqual([]);
  }, 25_000);
});

describe("the question before leaving", () => {
  it("stays, with everything typed, on Keep editing or Escape", async () => {
    const { router } = await open(EDIT);
    write("Still here. ");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await answer("Keep editing");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(router.state.location.pathname).toBe(EDIT);

    fireEvent.click(
      screen.getAllByRole("link", { name: "Timeline" })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(router.state.location.pathname).toBe(EDIT);
    expect(quill().getText()).toContain("Still here.");
  }, 25_000);

  it("keeps the draft from Cancel too", async () => {
    const { router } = await open(EDIT);
    write("For later. ");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await answer("Keep draft");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    expect(body((await stored())[0])).toContain("For later.");
  }, 25_000);

  it("discards on the way to another page", async () => {
    const { router } = await open(EDIT);
    write("Not this. ");
    fireEvent.click(
      screen.getAllByRole("link", { name: "Timeline" })[0] as HTMLElement,
    );
    await answer("Discard");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await settle();
    expect(await stored()).toEqual([]);
  }, 25_000);

  it("does not promise a draft this device did not store", async () => {
    const failing = vi
      .spyOn(draftRepository, "write")
      .mockRejectedValue(new DraftStorageError("full"));
    await open(EDIT);
    write("Nowhere to go. ");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("couldn’t keep a copy");
    expect(screen.queryByRole("button", { name: "Keep draft" })).toBeNull();
    failing.mockRestore();
  }, 25_000);
});

describe("Done within the debounce", () => {
  it("leaves no local copy behind", async () => {
    const { router } = await open(EDIT);
    write("Saved. ");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    await settle();
    expect(api.updateMoment).toHaveBeenCalledOnce();
    expect(await stored()).toEqual([]);
  }, 25_000);
});

describe("Done without a connection", () => {
  const online = (value: boolean) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
    act(() => {
      window.dispatchEvent(new Event(value ? "online" : "offline"));
    });
  };
  afterEach(() => online(true));

  it("says the entry is on this device, and saves it again when asked", async () => {
    const { router } = await open(EDIT);
    write("Written at sea. ");
    online(false);
    vi.mocked(api.updateMoment).mockRejectedValueOnce(
      new ApiError("Request failed"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(await screen.findByText("You’re offline")).toBeTruthy();
    expect(screen.getByText(/saved on this device/)).toBeTruthy();
    expect(screen.queryByText("Request failed")).toBeNull();
    expect(body((await stored())[0])).toContain("Written at sea.");

    online(true);
    expect(await screen.findByText("You’re back online")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline/moment-1"),
    );
    expect(await stored()).toEqual([]);
  }, 25_000);

  it("sends a new entry again under the same key", async () => {
    await open("/timeline/new");
    write("Once only. ");
    vi.mocked(api.createMoment).mockRejectedValueOnce(
      new ApiError("Bad gateway", { status: 502 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save again" }));
    await waitFor(() => expect(api.createMoment).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(api.createMoment).mock.calls;
    expect(first[1]).toEqual(expect.any(String));
    expect(second).toEqual(first);
    await waitFor(async () => expect(await stored()).toEqual([]));
  }, 25_000);

  it("keeps offline writing, and opens it again, without a stored profile", async () => {
    resetSessionForTests();
    resetBootModeForTests();
    await bootOffline();
    try {
      vi.mocked(api.me).mockRejectedValue(new ApiError("offline"));
      const first = await open("/timeline/new");
      write("Written offline. ");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(async () =>
        expect((await stored())[0]?.send?.waiting).toBe(true),
      );
      first.unmount();

      const [record] = await stored();
      await open(`/timeline/new?draft=${record.localDraftId}&fromDrafts=true`);
      expect(quill().getText()).toContain("Written offline.");
    } finally {
      resetBootModeForTests();
    }
  }, 25_000);

  it("leaves a new entry to be sent later", async () => {
    const { router } = await open("/timeline/new");
    write("For later. ");
    vi.mocked(api.createMoment).mockRejectedValue(
      new ApiError("Bad gateway", { status: 502 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Send it later" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    const [record] = await stored();
    expect(record.send?.waiting).toBe(true);
    expect(record.send?.key).toBe(vi.mocked(api.createMoment).mock.calls[0][1]);
    expect(record.send?.body).toContain("For later.");
  }, 25_000);

  it("uses a new key after the server refused the entry", async () => {
    await open("/timeline/new");
    write("Refused. ");
    vi.mocked(api.createMoment).mockRejectedValueOnce(
      new ApiError("No such journal", { status: 404 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.createMoment).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(api.createMoment).mock.calls;
    expect(second[1]).not.toBe(first[1]);
  }, 25_000);

  it("does not claim a copy this device could not store", async () => {
    const failing = vi
      .spyOn(draftRepository, "write")
      .mockRejectedValue(new DraftStorageError("full"));
    await open(EDIT);
    write("Nowhere to go. ");
    vi.mocked(api.updateMoment).mockRejectedValueOnce(
      new ApiError("Bad gateway", { status: 502 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(
      await screen.findByText("Can’t reach your Journiv server"),
    ).toBeTruthy();
    expect(screen.getByText(/couldn’t keep a copy/)).toBeTruthy();
    expect(quill().getText()).toContain("Nowhere to go.");
    failing.mockRestore();
  }, 25_000);
});
