import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  EntryResponse,
  JournalResponse,
  MomentResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { OWNER_PERMISSIONS } from "../sharing/permissions";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    moment: vi.fn(),
    momentMedia: vi.fn(),
    entry: vi.fn(),
    createMoment: vi.fn(),
    updateMoment: vi.fn(),
    updateEntry: vi.fn(),
    mediaFormats: vi.fn(),
    instanceConfig: vi.fn(),
    invitations: vi.fn(),
  },
}));

const now = "2026-12-20T08:30:00Z";
const user: UserResponse = {
  id: "me",
  email: "me@example.com",
  name: "Mia",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};
const journal: JournalResponse = {
  id: "family",
  user_id: "olive",
  title: "Family",
  is_favorite: false,
  is_archived: false,
  entry_count: 2,
  total_words: 10,
  created_at: now,
  updated_at: now,
  is_shared: true,
  co_editing: true,
  member_count: 2,
  access_role: "writer",
  owner: { id: "olive", name: "Olive" },
  permissions: {
    ...OWNER_PERMISSIONS,
    can_manage_journal: false,
    can_delete_journal: false,
    can_leave: true,
  },
};
const olive = { id: "olive", name: "Olive" };

const moment = (over: Partial<MomentResponse> = {}): MomentResponse => ({
  id: "moment-1",
  user_id: "olive",
  logged_at_utc: now,
  logged_date_tz: "2026-12-20",
  logged_timezone: "UTC",
  author: olive,
  can_edit: false,
  entry: {
    id: "entry-1",
    journal_id: journal.id,
    moment_id: "moment-1",
    title: "Sunday lunch",
    created_at: now,
    updated_at: now,
  },
  ...over,
});
const entry = (over: Partial<EntryResponse> = {}): EntryResponse => ({
  id: "entry-1",
  user_id: "olive",
  journal_id: journal.id,
  moment_id: "moment-1",
  title: "Sunday lunch",
  content_delta: { ops: [{ insert: "Soup and bread.\n" }] },
  word_count: 3,
  created_at: now,
  updated_at: now,
  author: olive,
  can_edit: true,
  can_delete: true,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "access", userId: "me" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.moment).mockResolvedValue(moment());
  vi.mocked(api.entry).mockResolvedValue(entry());
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.invitations).mockResolvedValue([]);
  vi.mocked(api.instanceConfig).mockResolvedValue({} as never);
  vi.mocked(api.updateEntry).mockResolvedValue(entry());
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

describe("editing someone else's entry in a shared journal", () => {
  it("says whose entry it is and saves only title and text", async () => {
    await renderRoute("/timeline/moment-1/edit");
    expect(
      await screen.findByText(/You are editing Olive’s entry/),
    ).toBeTruthy();
    expect(
      screen.getByText("Shared with 2 people. They can read this entry."),
    ).toBeTruthy();
    expect(screen.getByText("By Olive")).toBeTruthy();

    await userEvent.type(await screen.findByLabelText("Entry body"), " Pie.");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(api.updateEntry).toHaveBeenCalled());
    const [id, body] = vi.mocked(api.updateEntry).mock.calls[0] ?? [];
    expect(id).toBe("entry-1");
    expect(Object.keys(body ?? {}).sort()).toEqual([
      "content_delta",
      "expected_updated_at",
      "title",
    ]);
    expect(body?.expected_updated_at).toBe(now);
    expect(api.updateMoment).not.toHaveBeenCalled();
  });

  it("names who saved in between", async () => {
    vi.mocked(api.updateEntry).mockRejectedValue(
      new ApiError("changed", {
        status: 409,
        body: {
          detail: "changed",
          current_updated_at: "2026-12-20T09:00:00Z",
          last_edited_by: { id: "walt", name: "Walt" },
        },
      }),
    );
    await renderRoute("/timeline/moment-1/edit");
    await userEvent.type(await screen.findByLabelText("Entry body"), " Pie.");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(
      await screen.findByText(/Walt saved this entry while you were writing/),
    ).toBeTruthy();
    expect(screen.getByText("By Olive · edited by Walt")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy my text" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open saved version" }),
    ).toBeTruthy();
    // Kept as your own entry, without the author's photos.
    vi.mocked(api.createMoment).mockResolvedValue(
      moment({ id: "moment-new", user_id: "me", can_edit: true }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save as new entry" }),
    );
    await waitFor(() => expect(api.createMoment).toHaveBeenCalled());
    const [body] = vi.mocked(api.createMoment).mock.calls[0] ?? [];
    expect(body?.entry?.journal_id).toBe("family");
  });

  it("shows attached media without offering to place or delete it", async () => {
    const attached = (id: string, media_type: "image" | "audio") => ({
      id,
      media_type,
      mime_type: media_type === "image" ? "image/jpeg" : "audio/mp4",
      upload_status: "completed" as const,
      signed_url: `/api/v1/media/${id}/signed?sig=1`,
      created_at: now,
      original_filename: `${id}.file`,
    });
    vi.mocked(api.moment).mockResolvedValue(moment({ media_count: 2 }));
    vi.mocked(api.momentMedia).mockResolvedValue([
      attached("photo", "image"),
      attached("voice", "audio"),
    ] as never);
    await renderRoute("/timeline/moment-1/edit");
    await screen.findByLabelText("Entry body");
    await waitFor(() =>
      expect(document.querySelector(".jv-media__tile, audio")).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "Add to entry" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete voice note" }),
    ).toBeNull();
  });

  it("brings the conflict into view after every refused save", async () => {
    const scrolled = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const conflictScrolls = () =>
      scrolled.mock.contexts.filter((el) =>
        (el as Element).classList.contains("jv-editor__conflict"),
      ).length;
    vi.mocked(api.updateEntry).mockRejectedValue(
      new ApiError("changed", { status: 409, body: { detail: "changed" } }),
    );
    await renderRoute("/timeline/moment-1/edit");
    await userEvent.type(await screen.findByLabelText("Entry body"), " Pie.");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(conflictScrolls()).toBeGreaterThan(0));

    const first = conflictScrolls();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(conflictScrolls()).toBeGreaterThan(first));
    scrolled.mockRestore();
  });
});

describe("an entry you may only read", () => {
  it("does not open the editor", async () => {
    vi.mocked(api.entry).mockResolvedValue(entry({ can_edit: false }));
    await renderRoute("/timeline/moment-1/edit");
    expect(
      await screen.findByText("You can read this entry but not edit it"),
    ).toBeTruthy();
  });
});

describe("a new entry from a journal you can only view", () => {
  it("starts in a journal you can write in", async () => {
    vi.mocked(api.journals).mockResolvedValue([
      {
        ...journal,
        access_role: "viewer",
        permissions: { ...OWNER_PERMISSIONS, can_create_entry: false },
      },
      { ...journal, id: "mine", title: "Mine", access_role: "owner" },
    ]);
    vi.mocked(api.createMoment).mockResolvedValue(
      moment({ id: "moment-new", user_id: "me", can_edit: true }),
    );
    await renderRoute("/journals/family/new");
    await userEvent.type(await screen.findByLabelText("Entry body"), "Hi");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(api.createMoment).toHaveBeenCalled());
    const [body] = vi.mocked(api.createMoment).mock.calls[0] ?? [];
    expect(body?.entry?.journal_id).toBe("mine");
  });
});

describe("your own entry, saved over by someone else", () => {
  it("can be kept as a new entry", async () => {
    vi.mocked(api.moment).mockResolvedValue(
      moment({
        user_id: "me",
        author: { id: "me", name: "Mia" },
        can_edit: true,
      }),
    );
    vi.mocked(api.entry).mockResolvedValue(
      entry({ user_id: "me", author: { id: "me", name: "Mia" } }),
    );
    vi.mocked(api.updateMoment).mockRejectedValue(
      new ApiError("changed", {
        status: 409,
        body: {
          detail: "changed",
          last_edited_by: { id: "walt", name: "Walt" },
        },
      }),
    );
    vi.mocked(api.createMoment).mockResolvedValue(
      moment({ id: "moment-new", user_id: "me", can_edit: true }),
    );
    await renderRoute("/timeline/moment-1/edit");
    await userEvent.type(await screen.findByLabelText("Entry body"), " Pie.");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Save as new entry" }),
    );
    await waitFor(() => expect(api.createMoment).toHaveBeenCalled());
    const [body] = vi.mocked(api.createMoment).mock.calls[0] ?? [];
    expect(body?.entry?.journal_id).toBe("family");
    expect(body?.entry?.title).toBe("Sunday lunch");
  });
});
