import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  EntryResponse,
  InstanceConfigResponse,
  JournalResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { resetBootModeForTests } from "../../app/offline/offlineMode";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import type { DurableDraftDelta } from "../editor/draftCanonical";
import { draftRepository } from "../editor/draftRepository";
import { bootOffline } from "../../test/bootOffline";
import {
  RecordingStorageError,
  recordingRepository,
} from "../editor/recordingRepository";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    instanceConfig: vi.fn(),
    drafts: vi.fn(),
    deleteDraftEntry: vi.fn(),
    moment: vi.fn(),
  },
}));

const now = "2026-12-01T09:00:00Z";
const user: UserResponse = {
  id: "user-1",
  email: "writer@example.com",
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
  entry_count: 0,
  total_words: 0,
  created_at: now,
  updated_at: now,
};
const draft = (
  id: string,
  over: Partial<EntryResponse> = {},
): EntryResponse => ({
  id,
  user_id: user.id,
  journal_id: journal.id,
  moment_id: `moment-of-${id}`,
  title: `Title ${id}`,
  word_count: 0,
  is_draft: true,
  created_at: now,
  updated_at: now,
  ...over,
});
const LOCAL_ID = "11111111-1111-4111-8111-111111111111";
const LOCAL_KEY = `${user.id}:new:${LOCAL_ID}`;
const writeLocal = (text: string, entryId?: string, momentId?: string) =>
  draftRepository.write({
    key: LOCAL_KEY,
    userId: user.id,
    localDraftId: LOCAL_ID,
    ...(entryId ? { entryId } : {}),
    ...(momentId ? { momentId } : {}),
    journalId: journal.id,
    title: "",
    contentDelta: {
      ops: [{ insert: `${text}\n` }],
    } as unknown as DurableDraftDelta,
    modifiedAt: now,
    dirty: true,
  });

beforeEach(async () => {
  vi.clearAllMocks();
  resetBootModeForTests();
  sessionStore.adopt({ accessToken: "a", userId: user.id });
  await draftRepository.deleteForUser(user.id);
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.instanceConfig).mockResolvedValue({
    oidc_enabled: false,
  } as InstanceConfigResponse);
  vi.mocked(api.drafts).mockResolvedValue([]);
  vi.mocked(api.deleteDraftEntry).mockResolvedValue(undefined as never);
});

async function view() {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/drafts"] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  await screen.findByRole("heading", { name: "Drafts" });
  return queryClient;
}

const rows = async () =>
  within(await screen.findByRole("list", { name: "Drafts" }));

async function confirmDelete(name: string) {
  const actor = userEvent.setup();
  await actor.click(
    await screen.findByRole("button", { name: `Delete draft: ${name}` }),
  );
  const dialog = within(await screen.findByRole("alertdialog"));
  expect(api.deleteDraftEntry).not.toHaveBeenCalled();
  await actor.click(dialog.getByRole("button", { name: "Delete draft" }));
}

describe("Drafts", () => {
  it("is in the sidebar and links a server draft to the editor", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
    await view();
    expect(
      (await rows())
        .getByRole("link", { name: /Title a.*Daily notes/ })
        .getAttribute("href"),
    ).toContain("/timeline/moment-of-a/edit");
    expect(
      screen.getAllByRole("link", { name: "Drafts", current: "page" }).length,
    ).toBeGreaterThan(0);
  });

  it("opens the local copy when this device holds the writing", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a", { title: null })]);
    await writeLocal("Words kept here", "a");
    await view();
    expect(
      (await rows())
        .getByRole("link", {
          name: /Words kept here.*only on this device/,
        })
        .getAttribute("href"),
    ).toMatch(new RegExp(`draft=${LOCAL_ID}.*fromDrafts=true`));
  });

  it("shows an empty state", async () => {
    await view();
    expect(await screen.findByText("No drafts")).toBeTruthy();
  });

  it("offers a retry when the server's drafts cannot be loaded", async () => {
    vi.mocked(api.drafts).mockRejectedValueOnce(
      new ApiError("down", { status: 500 }),
    );
    await view();
    await screen.findByText("Drafts could not be loaded");
    expect(screen.queryByText("No drafts")).toBeNull();
    vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await rows()).getByText("Title a")).toBeTruthy();
  });

  it("says so when this device's writing cannot be read", async () => {
    await writeLocal("Only here");
    const list = vi
      .spyOn(draftRepository, "listForUser")
      .mockRejectedValueOnce(new Error("blocked"));
    await view();
    await screen.findByText("Writing on this device could not be read");
    expect(screen.queryByText("No drafts")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await rows()).getByText("Only here")).toBeTruthy();
    list.mockRestore();
  });

  it("says so when only this device's voice notes cannot be read", async () => {
    await writeLocal("Only here");
    const list = vi
      .spyOn(recordingRepository, "listUnfinished")
      .mockRejectedValueOnce(new RecordingStorageError("blocked"));
    await view();
    await screen.findByText("Writing on this device could not be read");
    let answer = (_: []) => {};
    list.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    // "All" would leave out what isn't listed.
    expect(
      (
        screen.getByRole("button", {
          name: /Delete all drafts/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    // Nothing that could be read goes away while it tries.
    expect(screen.getByText("Only here")).toBeTruthy();
    expect(
      screen.getByText("Writing on this device could not be read"),
    ).toBeTruthy();
    answer([]);
    await waitFor(() =>
      expect(
        screen.queryByText("Writing on this device could not be read"),
      ).toBeNull(),
    );
    list.mockRestore();
  });

  it.each([
    ["drafts", draftRepository, "listForUser"],
    ["voice notes", recordingRepository, "listUnfinished"],
  ] as const)(
    "says so when %s that were read before cannot be read now",
    async (_name, repository, method) => {
      const queryClient = await view();
      await screen.findByText("No drafts");
      const list = vi
        .spyOn(repository as typeof draftRepository, method as "listForUser")
        .mockRejectedValueOnce(new Error("blocked"));
      void queryClient.invalidateQueries();
      await screen.findByText("Writing on this device could not be read");
      expect(screen.queryByText("No drafts")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("No drafts")).toBeTruthy();
      list.mockRestore();
    },
  );

  it("discards a draft's voice notes when no writing is stored", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
    const list = vi
      .spyOn(recordingRepository, "listUnfinished")
      .mockResolvedValue([
        { id: "mine", draftKey: `${user.id}:entry:a` },
        { id: "other", draftKey: `${user.id}:entry:b` },
      ] as never);
    const remove = vi
      .spyOn(recordingRepository, "deleteSession")
      .mockResolvedValue(undefined as never);
    await view();
    await confirmDelete("Title a");
    await waitFor(() => expect(remove).toHaveBeenCalledWith("mine"));
    expect(remove).toHaveBeenCalledTimes(1);
    list.mockRestore();
    remove.mockRestore();
  });

  it("lists a voice note whose draft is gone, and deletes it", async () => {
    await recordingRepository.createSession({
      id: "lost",
      userId: user.id,
      draftKey: LOCAL_KEY,
      mimeType: "audio/mp4",
      startedAt: now,
      updatedAt: now,
      durationMs: 1000,
      chunkCount: 1,
      status: "stopped",
      anchor: { index: 0, before: "", after: "" },
    });
    await view();
    const link = (await rows()).getByRole("link", { name: /Voice note/ });
    expect(link.getAttribute("href")).toContain(`draft=${LOCAL_ID}`);
    expect((await rows()).getByText(/Only on this device/)).toBeTruthy();

    await confirmDelete("Voice note");
    await screen.findByText("No drafts");
    expect(await recordingRepository.listUnfinished(user.id)).toEqual([]);
    expect(api.deleteDraftEntry).not.toHaveBeenCalled();
  });

  it("deletes nothing when voice notes cannot be looked up", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
    const list = vi
      .spyOn(recordingRepository, "listUnfinished")
      // The list itself, then the delete.
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new RecordingStorageError("blocked"));
    await view();
    await confirmDelete("Title a");
    const dialog = within(await screen.findByRole("alertdialog"));
    await dialog.findByText(/device’s storage couldn’t be reached/);
    expect(api.deleteDraftEntry).not.toHaveBeenCalled();

    await userEvent.click(dialog.getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(api.deleteDraftEntry).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    list.mockRestore();
  });

  it("does not claim there are no drafts when the user is unknown", async () => {
    await writeLocal("Only here");
    vi.mocked(api.me).mockRejectedValue(new ApiError("down", { status: 500 }));
    await view();
    await screen.findByText("Writing on this device could not be read");
    expect(screen.queryByText("No drafts")).toBeNull();

    vi.mocked(api.me).mockResolvedValue(user);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await rows()).getByText("Only here")).toBeTruthy();
    expect(
      screen.queryByText("Writing on this device could not be read"),
    ).toBeNull();
  });

  describe("a local copy that names a Moment but no Entry", () => {
    const momentWith = (entry: EntryResponse | null) =>
      vi.mocked(api.moment).mockResolvedValue({ entry } as never);

    it("is joined to a server draft that is not loaded yet", async () => {
      momentWith(draft("far"));
      await writeLocal("Half bound", undefined, "moment-of-far");
      await view();
      expect(
        (await rows()).getByText(/^Daily notes · Writing only on this device/),
      ).toBeTruthy();
      await confirmDelete("Half bound");
      await waitFor(() =>
        expect(api.deleteDraftEntry).toHaveBeenCalledWith("far"),
      );
    });

    it("still removes its voice notes when the delete is retried", async () => {
      // Not resolved when the list loads, so only the delete finds the Entry.
      vi.mocked(api.moment).mockRejectedValue(
        new ApiError("down", { status: 400 }),
      );
      await writeLocal("Half bound", undefined, "moment-of-far");
      const list = vi
        .spyOn(recordingRepository, "listUnfinished")
        .mockResolvedValue([
          { id: "note", draftKey: `${user.id}:entry:far` },
        ] as never);
      const remove = vi
        .spyOn(recordingRepository, "deleteSession")
        .mockRejectedValueOnce(new RecordingStorageError("blocked"))
        .mockResolvedValue(undefined as never);
      await view();
      expect(
        (await rows()).getByText(/^Daily notes · Writing only on this device/),
      ).toBeTruthy();
      momentWith(draft("far"));
      vi.mocked(api.deleteDraftEntry).mockImplementation(async () => {
        // Its Moment names no Entry any more.
        momentWith(null);
        return undefined as never;
      });
      await confirmDelete("Half bound");
      const dialog = within(await screen.findByRole("alertdialog"));
      await dialog.findByText(/device’s storage couldn’t be reached/);
      expect(api.deleteDraftEntry).toHaveBeenCalledWith("far");

      await userEvent.click(
        dialog.getByRole("button", { name: "Delete draft" }),
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(remove).toHaveBeenCalledTimes(2);
      expect(remove).toHaveBeenLastCalledWith("note");
      list.mockRestore();
      remove.mockRestore();
    });

    it("is only on this device when the Moment has no Entry", async () => {
      momentWith(null);
      await writeLocal("Half bound", undefined, "moment-1");
      await view();
      expect(
        (await rows()).getByText(/^Daily notes · Only on this device/),
      ).toBeTruthy();
      await confirmDelete("Half bound");
      expect(await screen.findByText("No drafts")).toBeTruthy();
      expect(api.deleteDraftEntry).not.toHaveBeenCalled();
    });

    it("is only on this device when the Moment is gone", async () => {
      vi.mocked(api.moment).mockRejectedValue(
        new ApiError("gone", { status: 404 }),
      );
      await writeLocal("Half bound", undefined, "moment-1");
      await view();
      expect(
        (await rows()).getByText(/^Daily notes · Only on this device/),
      ).toBeTruthy();
    });

    it("is not listed when the Entry was published", async () => {
      momentWith(draft("done", { is_draft: false }));
      await writeLocal("Half bound", undefined, "moment-of-done");
      await view();
      expect(await screen.findByText("No drafts")).toBeTruthy();
    });

    it("is kept, and not called device-only, when that is unknown", async () => {
      vi.mocked(api.moment).mockRejectedValue(
        new ApiError("down", { status: 400 }),
      );
      await writeLocal("Half bound", undefined, "moment-1");
      await view();
      expect(
        (await rows()).getByText(/^Daily notes · Writing only on this device/),
      ).toBeTruthy();
      await confirmDelete("Half bound");
      await screen.findByText(/The draft couldn’t be deleted/);
      expect(await draftRepository.read(LOCAL_KEY)).not.toBeNull();
    });
  });

  it("loads the next page after a full one", async () => {
    vi.mocked(api.drafts).mockImplementation(async ({ offset }) =>
      offset === 0
        ? Array.from({ length: 50 }, (_, i) => draft(`p${i}`))
        : [draft("last")],
    );
    await view();
    await userEvent.click(
      await screen.findByRole("button", { name: "Load more" }),
    );
    expect(await screen.findByText("Title last")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("deletes the server draft and its local copy once confirmed", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a", { title: null })]);
    await writeLocal("Words kept here", "a");
    await view();
    vi.mocked(api.deleteDraftEntry).mockImplementation(async () => {
      vi.mocked(api.drafts).mockResolvedValue([]);
      return undefined as never;
    });
    await confirmDelete("Words kept here");
    expect(await screen.findByText("No drafts")).toBeTruthy();
    expect(api.deleteDraftEntry).toHaveBeenCalledWith("a");
    expect(await draftRepository.read(LOCAL_KEY)).toBeNull();
  });

  it("deletes device-only writing without calling the server", async () => {
    await writeLocal("Only here");
    await view();
    await confirmDelete("Only here");
    expect(await screen.findByText("No drafts")).toBeTruthy();
    expect(api.deleteDraftEntry).not.toHaveBeenCalled();
  });

  it("never deletes an entry that was published since the list loaded", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
    vi.mocked(api.deleteDraftEntry).mockRejectedValue(
      new ApiError("published", { status: 409 }),
    );
    await writeLocal("Title a", "a");
    await view();
    await confirmDelete("Title a");
    expect(
      await screen.findByText(/has since been added to your journal/),
    ).toBeTruthy();
    expect(await draftRepository.read(LOCAL_KEY)).not.toBeNull();
  });

  it("keeps the dialog and the local copy when the delete fails", async () => {
    vi.mocked(api.drafts).mockResolvedValue([draft("a", { title: null })]);
    vi.mocked(api.deleteDraftEntry).mockRejectedValue(
      new ApiError("down", { status: 500 }),
    );
    await writeLocal("Words kept here", "a");
    await view();
    await confirmDelete("Words kept here");
    expect(
      await screen.findByText(/The draft couldn’t be deleted/),
    ).toBeTruthy();
    await waitFor(async () =>
      expect(await draftRepository.read(LOCAL_KEY)).not.toBeNull(),
    );
  });

  describe("Delete all drafts", () => {
    it("is disabled when there are no drafts", async () => {
      await view();
      await screen.findByText("No drafts");
      const button = screen.getByRole("button", { name: "Delete all drafts…" });
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });

    it("is disabled offline, where only this device's drafts are listed", async () => {
      vi.mocked(api.drafts).mockResolvedValue([draft("a")]);
      await writeLocal("Written at sea");
      resetSessionForTests();
      resetBootModeForTests();
      await bootOffline();
      const queryClient = createAppQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false } });
      const { DraftsPage } = await import("./DraftsPage");
      const router = createAppRouter(
        createMemoryHistory({ initialEntries: ["/timeline"] }),
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider
            router={router}
            InnerWrap={({ children }) => (
              <>
                {children}
                <DraftsPage />
              </>
            )}
          />
        </QueryClientProvider>,
      );
      await router.load();
      await screen.findByRole("list", { name: "Drafts" });
      const deleteAllButton = screen.getByRole("button", {
        name: "Delete all drafts…",
      });
      expect((deleteAllButton as HTMLButtonElement).disabled).toBe(true);
      const singleDelete = screen.getByRole("button", {
        name: "Delete draft: Written at sea",
      });
      expect((singleDelete as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByText("Title a")).toBeNull();
      expect(api.drafts).not.toHaveBeenCalled();

      onlineManager.setOnline(false);
      try {
        const actor = userEvent.setup();
        await actor.click(singleDelete);
        const dialog = within(await screen.findByRole("alertdialog"));
        await actor.click(dialog.getByRole("button", { name: /^Delete/ }));
        await waitFor(async () =>
          expect(await draftRepository.read(LOCAL_KEY)).toBeNull(),
        );
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it("confirms with the draft count and deletes both server and local drafts", async () => {
      const actor = userEvent.setup();
      vi.mocked(api.drafts).mockResolvedValue([draft("a"), draft("b")]);
      await writeLocal("Local only");
      await view();
      await rows();

      await actor.click(
        screen.getByRole("button", { name: "Delete all drafts…" }),
      );
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(dialog.getByText("Delete 3 drafts?")).toBeTruthy();
      expect(api.deleteDraftEntry).not.toHaveBeenCalled();

      vi.mocked(api.deleteDraftEntry).mockImplementation(async () => {
        vi.mocked(api.drafts).mockResolvedValue([]);
        return undefined as never;
      });
      await actor.click(
        dialog.getByRole("button", { name: "Delete all drafts" }),
      );

      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(await screen.findByText("No drafts")).toBeTruthy();
      expect(api.deleteDraftEntry).toHaveBeenCalledTimes(2);
      expect(api.deleteDraftEntry).toHaveBeenCalledWith("a");
      expect(api.deleteDraftEntry).toHaveBeenCalledWith("b");
      expect(await draftRepository.read(LOCAL_KEY)).toBeNull();
    });

    it("protects a published draft while deleting the rest", async () => {
      const actor = userEvent.setup();
      vi.mocked(api.drafts).mockResolvedValue([draft("a"), draft("b")]);
      vi.mocked(api.deleteDraftEntry).mockImplementation(async (id) => {
        if (id === "a") throw new ApiError("published", { status: 409 });
        vi.mocked(api.drafts).mockResolvedValue([]);
        return undefined as never;
      });
      await view();
      await rows();

      await actor.click(
        screen.getByRole("button", { name: "Delete all drafts…" }),
      );
      const dialog = within(await screen.findByRole("alertdialog"));
      await actor.click(
        dialog.getByRole("button", { name: "Delete all drafts" }),
      );

      await dialog.findByText(/1 draft has since been added to your journal/);
      expect(api.deleteDraftEntry).toHaveBeenCalledWith("a");
      expect(api.deleteDraftEntry).toHaveBeenCalledWith("b");
    });

    it("reports both published drafts and deletion failures in a mixed outcome", async () => {
      const actor = userEvent.setup();
      vi.mocked(api.drafts).mockResolvedValue([draft("a"), draft("b")]);
      vi.mocked(api.deleteDraftEntry).mockImplementation(async (id) => {
        if (id === "a") throw new ApiError("published", { status: 409 });
        throw new ApiError("down", { status: 500 });
      });
      await view();
      await rows();

      await actor.click(
        screen.getByRole("button", { name: "Delete all drafts…" }),
      );
      const dialog = within(await screen.findByRole("alertdialog"));
      await actor.click(
        dialog.getByRole("button", { name: "Delete all drafts" }),
      );

      await dialog.findByText(/1 draft has since been added to your journal/);
      expect(dialog.getByText(/Some drafts couldn’t be deleted/)).toBeTruthy();
    });

    it("retains failed items so retrying cleans up voice notes even after local draft removal", async () => {
      const actor = userEvent.setup();
      await writeLocal("Local with voice note");
      const list = vi
        .spyOn(recordingRepository, "listUnfinished")
        .mockResolvedValue([{ id: "rec-1", draftKey: LOCAL_KEY }] as never);
      const removeSession = vi
        .spyOn(recordingRepository, "deleteSession")
        .mockRejectedValueOnce(new RecordingStorageError("blocked"))
        .mockResolvedValueOnce(undefined as never);

      await view();
      await rows();

      await actor.click(
        screen.getByRole("button", { name: "Delete all drafts…" }),
      );
      const dialog = within(await screen.findByRole("alertdialog"));
      await actor.click(
        dialog.getByRole("button", { name: "Delete all drafts" }),
      );

      await dialog.findByText(/device’s storage couldn’t be reached/);
      // Local draft was deleted before deleteSession failed, so the list refreshed empty,
      // yet closing and reopening keeps the failed item retryable.
      expect(await draftRepository.read(LOCAL_KEY)).toBeNull();

      await actor.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      const retryButton = screen.getByRole("button", {
        name: "Delete all drafts…",
      });
      expect((retryButton as HTMLButtonElement).disabled).toBe(false);
      await actor.click(retryButton);

      const reopened = within(await screen.findByRole("alertdialog"));
      await actor.click(reopened.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(removeSession).toHaveBeenCalledTimes(2);
      expect(removeSession).toHaveBeenLastCalledWith("rec-1");
      list.mockRestore();
      removeSession.mockRestore();
    });

    it("labels bulk delete as loaded drafts when more pages exist", async () => {
      const actor = userEvent.setup();
      vi.mocked(api.drafts).mockResolvedValue(
        Array.from({ length: 50 }, (_, i) => draft(`p${i}`)),
      );
      await view();
      await rows();

      const button = screen.getByRole("button", {
        name: "Delete loaded drafts…",
      });
      await actor.click(button);
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(dialog.getByText("Delete 50 loaded drafts?")).toBeTruthy();
      expect(
        dialog.getByText(/Only the drafts currently loaded on this page/),
      ).toBeTruthy();
      expect(
        dialog.getByRole("button", { name: "Delete loaded drafts" }),
      ).toBeTruthy();
    });
  });
});
