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
import type { DurableDraftDelta } from "./draftCanonical";
import {
  DraftStorageError,
  draftRepository,
  type EditorDraftV1,
} from "./draftRepository";
import { recordingRepository } from "./recordingRepository";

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

beforeEach(async () => {
  vi.clearAllMocks();
  await draftRepository.deleteForUser(user.id);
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

const LOCAL_ID = "11111111-1111-4111-8111-111111111111";
const KEY = `${user.id}:new:${LOCAL_ID}`;
const record = (over: Partial<EditorDraftV1> = {}): EditorDraftV1 => ({
  key: KEY,
  userId: user.id,
  localDraftId: LOCAL_ID,
  entryId: entry.id,
  momentId: moment.id,
  journalId: journal.id,
  title: "Half a thought",
  promptId: null,
  contentDelta: {
    ops: [{ insert: "Kept words.\n" }],
  } as unknown as DurableDraftDelta,
  modifiedAt: now,
  dirty: true,
  ...over,
});

async function open(
  path = "/timeline/moment-1/edit",
  recover = false,
  until = "Done",
) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  if (recover)
    await userEvent.click(
      await screen.findByRole(
        "button",
        { name: "Recover" },
        { timeout: 10_000 },
      ),
    );
  await screen.findByRole("button", { name: until }, { timeout: 10_000 });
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

  /** Answers the question asked before leaving, and returns its text. */
  const discard = async (name = "Discard") => {
    const dialog = await screen.findByRole("alertdialog", {
      name: "Leave without saving?",
    });
    const text = dialog.textContent ?? "";
    await userEvent.click(screen.getByRole("button", { name }));
    return text;
  };

  it("survives Cancel, which goes back to the list", async () => {
    const router = await open();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
    expect(api.deleteEntry).not.toHaveBeenCalled();
    expect(api.deleteMoment).not.toHaveBeenCalled();
  }, 25_000);

  it.each([
    ["with a server Entry", record()],
    [
      "on this device only",
      record({ entryId: undefined, momentId: undefined }),
    ],
  ])(
    "recovered %s survives Cancel as it was opened",
    async (_name, stored) => {
      await draftRepository.write(stored);
      const router = await open(
        `/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`,
      );
      const title = screen.getByRole("textbox", { name: "Entry title" });
      await userEvent.type(title, " edited");
      await waitFor(async () =>
        expect((await draftRepository.read(KEY))?.title).toContain("edited"),
      );
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await discard()).toContain("stays in Drafts");
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/drafts"),
      );
      expect(api.deleteEntry).not.toHaveBeenCalled();
      expect(api.deleteMoment).not.toHaveBeenCalled();
      expect(await draftRepository.read(KEY)).toEqual(stored);
    },
    25_000,
  );

  it("opens at once and leaves without a question when nothing changed", async () => {
    const stored = record();
    await draftRepository.write(stored);
    const router = await open(
      `/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`,
    );
    expect(screen.getByText("Kept words.")).toBeTruthy();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));

    await userEvent.click(
      screen.getAllByRole("link", { name: "Timeline" })[0] as HTMLElement,
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // Untouched, so its "Edited" date in Drafts is too.
    expect(await draftRepository.read(KEY)).toEqual(stored);
    expect(api.deleteMoment).not.toHaveBeenCalled();
  }, 25_000);

  it("stores an edit that was undone, not the edit", async () => {
    await draftRepository.write(record());
    await open(`/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`);
    const title = screen.getByRole("textbox", { name: "Entry title" });
    await userEvent.type(title, "!");
    await waitFor(async () =>
      expect((await draftRepository.read(KEY))?.title).toBe("Half a thought!"),
    );
    await userEvent.type(title, "{Backspace}");
    await waitFor(async () =>
      expect((await draftRepository.read(KEY))?.title).toBe("Half a thought"),
    );
  }, 25_000);

  it.each([
    [
      "the entry changed elsewhere",
      "/timeline/moment-1/edit?fromDrafts=true",
      record({
        key: `${user.id}:entry:${entry.id}`,
        localDraftId: undefined,
        baseUpdatedAt: "2026-11-01T09:00:00Z",
      }),
      /changed somewhere else/,
    ],
    [
      "a file was still uploading",
      `/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`,
      record({ omittedTransientUploads: 1 }),
      /still uploading/,
    ],
  ])(
    "still asks when %s",
    async (_name, path, stored, warning) => {
      await draftRepository.write(stored);
      await open(path, false, "Recover");
      expect(screen.getByText(warning)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    },
    25_000,
  );

  it("with only a voice note left keeps it on Cancel", async () => {
    await recordingRepository.createSession({
      id: "only-note",
      userId: user.id,
      draftKey: KEY,
      mimeType: "audio/webm",
      startedAt: now,
      updatedAt: now,
      durationMs: 1000,
      chunkCount: 1,
      status: "stopped",
      anchor: { index: 0, before: "", after: "" },
    });
    await recordingRepository.appendChunk("only-note", 0, new ArrayBuffer(3));
    const router = await open(
      `/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`,
    );
    await screen.findByRole("button", { name: "Recover" });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await discard("Leave")).toContain("stays on this device");
    await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
    // Listed again, so it was still there when the list was read.
    expect(
      await screen.findByRole("link", { name: /Voice note/ }),
    ).toBeTruthy();
    expect(await recordingRepository.listUnfinished(user.id)).toHaveLength(1);
    await recordingRepository.deleteForUser(user.id);
  }, 25_000);

  it("stays open when Cancel cannot put the stored copy back", async () => {
    const stored = record();
    await draftRepository.write(stored);
    const router = await open(
      `/timeline/new?draft=${LOCAL_ID}&fromDrafts=true`,
    );
    const title = screen.getByRole("textbox", { name: "Entry title" });
    await userEvent.type(title, " edited");
    await waitFor(async () =>
      expect((await draftRepository.read(KEY))?.title).toContain("edited"),
    );

    const write = vi
      .spyOn(draftRepository, "write")
      .mockRejectedValueOnce(new DraftStorageError("full"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await discard();
    const alert = await screen.findByText(/changes couldn’t be discarded/);
    expect(alert).toBeTruthy();
    expect(router.state.location.pathname).toBe("/timeline/new");
    write.mockRestore();

    // The editor goes on protecting the writing: it stores new edits...
    await userEvent.type(title, " more");
    await waitFor(async () =>
      expect((await draftRepository.read(KEY))?.title).toContain("more"),
    );
    // ...and asks before leaving.
    await userEvent.click(
      screen.getAllByRole("link", { name: "Timeline" })[0] as HTMLElement,
    );
    await discard("Keep editing");
    expect(router.state.location.pathname).toBe("/timeline/new");

    // Trying again does not ask twice.
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/drafts"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await draftRepository.read(KEY)).toEqual(stored);
  }, 25_000);

  it("recovered after a reload, not from Drafts, is still discarded", async () => {
    await draftRepository.write(record());
    const router = await open(`/timeline/new?draft=${LOCAL_ID}`, true);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await discard();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/timeline"),
    );
    await waitFor(() =>
      expect(api.deleteMoment).toHaveBeenCalledWith("moment-1"),
    );
    expect(await draftRepository.read(KEY)).toBeNull();
  }, 25_000);
});
