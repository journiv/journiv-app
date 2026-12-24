import { resetServerUrlForTests } from "../../platform/serverUrl";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  InvitationResponse,
  JournalPermissions,
  JournalResponse,
  MemberResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import {
  journalPermissions,
  OWNER_PERMISSIONS,
  personName,
} from "./permissions";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    instanceConfig: vi.fn(),
    invitations: vi.fn(),
    acceptInvitation: vi.fn(),
    declineInvitation: vi.fn(),
    acceptTransfer: vi.fn(),
    declineTransfer: vi.fn(),
    journalMembers: vi.fn(),
    searchPeople: vi.fn(),
    inviteMember: vi.fn(),
    leaveJournal: vi.fn(),
    setIncludeInTimeline: vi.fn(),
    journalDeletionImpact: vi.fn(),
    deleteJournal: vi.fn(),
  },
}));

const now = "2026-12-20T08:00:00Z";
const user: UserResponse = {
  id: "me",
  email: "me@example.com",
  name: "Mia",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};

const perms = (over: Partial<JournalPermissions> = {}): JournalPermissions => ({
  ...OWNER_PERMISSIONS,
  ...over,
});
const viewerPerms = perms({
  can_create_entry: false,
  can_edit_others: false,
  can_delete_others: false,
  can_manage_journal: false,
  can_invite: false,
  can_change_roles: false,
  can_remove_members: false,
  can_manage_co_owners: false,
  can_transfer: false,
  can_stop_sharing: false,
  can_delete_journal: false,
  can_leave: true,
  can_export_all: false,
  can_view_activity: false,
});

const journal = (
  over: Partial<JournalResponse> & { id: string },
): JournalResponse => ({
  user_id: "me",
  title: over.id,
  is_favorite: false,
  is_archived: false,
  position: null,
  entry_count: 0,
  total_words: 0,
  created_at: now,
  updated_at: now,
  ...over,
});

const family = journal({
  id: "family",
  title: "Family",
  is_shared: true,
  member_count: 2,
  access_role: "owner",
  owner: { id: "me", name: "Mia" },
  permissions: perms(),
});
const club = journal({
  id: "club",
  title: "Book club",
  user_id: "olive",
  is_shared: true,
  member_count: 3,
  access_role: "viewer",
  owner: { id: "olive", name: "Olive" },
  include_in_timeline: true,
  permissions: viewerPerms,
});
const personal = journal({ id: "personal", title: "Personal" });

const invitation: InvitationResponse = {
  kind: "member",
  membership_id: "m1",
  journal_id: "trip",
  journal_title: "Road trip",
  owner: { id: "olive", name: "Olive" },
  invited_by: { id: "olive", name: "Olive" },
  role: "writer",
  invited_at: now,
};

const members: MemberResponse[] = [
  {
    user_id: "me",
    name: "Mia",
    email: "me@example.com",
    role: "owner",
    status: "active",
  },
  {
    user_id: "walt",
    name: "Walt",
    email: "walt@example.com",
    role: "writer",
    status: "active",
  },
  {
    user_id: "ivy",
    name: "Ivy",
    email: "ivy@example.com",
    role: "viewer",
    status: "invited",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "me" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([family, club, personal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] });
  vi.mocked(api.instanceConfig).mockResolvedValue({
    sharing: { enabled: true, plus_extras: "unavailable" },
    plus: {
      available: true,
      tier: "member",
      upgrade_url: "https://example.com/plus",
    },
  } as never);
  vi.mocked(api.invitations).mockResolvedValue([]);
  vi.mocked(api.journalMembers).mockResolvedValue(members);
  vi.mocked(api.searchPeople).mockResolvedValue([]);
});

async function renderAt(path: string) {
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

function pane() {
  return within(screen.getByRole("region", { name: "Journals" }));
}

async function openRowMenu(title: string) {
  await userEvent.click(
    await pane().findByRole("button", { name: `Actions for ${title}` }),
  );
}

describe("permissions", () => {
  it("treats a journal without permissions as the owner's", () => {
    expect(journalPermissions(personal)).toEqual(OWNER_PERMISSIONS);
    expect(journalPermissions(club).can_create_entry).toBe(false);
  });

  it("translates a deleted user's name", () => {
    expect(personName({ name: "Former member" })).toBe("Former member");
    expect(personName(null)).toBe("Former member");
    expect(personName({ name: "Ana" })).toBe("Ana");
  });
});

describe("Invitations", () => {
  it("lists an invitation and joins after showing what joining means", async () => {
    vi.mocked(api.invitations).mockResolvedValue([invitation]);
    vi.mocked(api.acceptInvitation).mockResolvedValue(undefined as never);
    await renderAt("/journals");

    expect(await pane().findByText("Road trip")).toBeTruthy();
    expect(pane().getByText("Olive invited you")).toBeTruthy();
    await userEvent.click(pane().getByRole("button", { name: "Review" }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/delete and export what you contribute/),
    ).toBeTruthy();
    expect(within(dialog).getByText(/tags, people and moods/)).toBeTruthy();
    expect(
      within(dialog).getByText(/your entries stay in the journal/),
    ).toBeTruthy();

    vi.mocked(api.invitations).mockResolvedValue([]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Join journal" }),
    );
    expect(api.acceptInvitation).toHaveBeenCalledWith("m1");
    await waitFor(() => expect(screen.queryByText("Road trip")).toBeNull());
  });

  it("says when the invitation was cancelled", async () => {
    vi.mocked(api.invitations).mockResolvedValue([invitation]);
    vi.mocked(api.acceptInvitation).mockRejectedValue(
      new ApiError("gone", { status: 410 }),
    );
    await renderAt("/journals");
    await userEvent.click(
      await pane().findByRole("button", { name: "Review" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Join journal",
      }),
    );
    expect(await screen.findByText(/no longer open/)).toBeTruthy();
  });
});

describe("Journals list with shared journals", () => {
  it("shows who shares a journal and filters to journals shared with me", async () => {
    await renderAt("/journals");
    expect(await pane().findByText("Shared with 2 people")).toBeTruthy();
    expect(pane().getByText("Olive’s journal · Viewer")).toBeTruthy();

    await userEvent.click(
      pane().getByRole("button", { name: "Shared with me" }),
    );
    expect(pane().queryByRole("link", { name: /Personal/ })).toBeNull();
    expect(pane().queryByRole("link", { name: /Family/ })).toBeNull();
    expect(pane().getByRole("link", { name: /Book club/ })).toBeTruthy();
  });

  it("offers a viewer only what their role allows", async () => {
    vi.mocked(api.setIncludeInTimeline).mockResolvedValue(undefined as never);
    await renderAt("/journals");
    await openRowMenu("Book club");
    const hide = await screen.findByRole("menuitem", {
      name: "Hide from my timeline",
    });
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete…" })).toBeNull();
    await userEvent.click(hide);
    expect(api.setIncludeInTimeline).toHaveBeenCalledWith("club", false);
  });

  it("summarises what deleting a shared journal removes", async () => {
    vi.mocked(api.journalDeletionImpact).mockResolvedValue({
      entries_by_you: 4,
      entries_by_others: 7,
      member_count: 2,
    });
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete…" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("4 entries by you")).toBeTruthy();
    expect(within(dialog).getByText("7 entries by other people")).toBeTruthy();
    expect(within(dialog).getByText("2 members lose access")).toBeTruthy();
    expect(
      within(dialog).getByText(/keep their moments as quick logs/),
    ).toBeTruthy();
  });
});

describe("Sharing dialog", () => {
  it("lets the owner find and invite people, marking who is already in", async () => {
    vi.mocked(api.searchPeople).mockResolvedValue([
      { id: "walt", name: "Walt", email: "walt@example.com" },
      { id: "sam", name: "Sam", email: "sam@example.com" },
    ]);
    vi.mocked(api.inviteMember).mockResolvedValue(members[2] as never);
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");

    expect(await within(dialog).findByText("Ivy")).toBeTruthy();
    expect(within(dialog).getByText("Invited")).toBeTruthy();
    // No Plus extras here: no co-owner role, and the upsell instead.
    const role = within(dialog).getByLabelText("Role for new people");
    expect(within(role).queryByRole("option", { name: "Co-owner" })).toBeNull();
    expect(within(dialog).getByText(/come with Journiv Plus/)).toBeTruthy();

    await userEvent.type(
      within(dialog).getByLabelText("Search people by name or email"),
      "example",
    );
    const results = await within(dialog).findByRole("list", {
      name: "Search results",
    });
    expect(within(results).getByText("In this journal")).toBeTruthy();
    await userEvent.click(
      within(results).getByRole("button", { name: "Invite Sam" }),
    );
    expect(api.inviteMember).toHaveBeenCalledWith("family", "sam", "writer");
  });

  const coOwned = journal({
    ...family,
    id: "trip",
    title: "Trip",
    user_id: "olive",
    access_role: "co_owner",
    owner: { id: "olive", name: "Olive" },
    permissions: perms({ can_manage_co_owners: false, can_transfer: false }),
  });
  const person = (name: string, over: Partial<MemberResponse>) => ({
    user_id: name.toLowerCase(),
    name,
    email: `${name.toLowerCase()}@example.com`,
    role: "writer" as const,
    status: "active" as const,
    ...over,
  });

  it("offers a co-owner no way to remove another co-owner", async () => {
    vi.mocked(api.journals).mockResolvedValue([coOwned]);
    vi.mocked(api.journalMembers).mockResolvedValue([
      person("Olive", { role: "owner" }),
      person("Cora", { role: "co_owner" }),
      person("Nia", { role: "co_owner", status: "invited" }),
      person("Walt", {}),
    ]);
    await renderAt("/journals");
    await openRowMenu("Trip");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByRole("button", { name: "Actions for Walt" }),
    ).toBeTruthy();
    for (const name of ["Cora", "Nia"])
      expect(
        within(dialog).queryByRole("button", { name: `Actions for ${name}` }),
      ).toBeNull();
  });

  it("offers Plus, not a lapsed licence, to an instance with a free one", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue({
      sharing: { enabled: true, plus_extras: "expired", reason: "tier" },
      plus: { available: true, tier: "member", upgrade_url: "" },
    } as never);
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(/come with Journiv Plus/),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/has lapsed/)).toBeNull();
  });

  it("doesn't mention Plus in a store build", async () => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    resetServerUrlForTests("https://journal.example.com");
    vi.mocked(api.instanceConfig).mockResolvedValue({
      sharing: { enabled: true, plus_extras: "unavailable" },
      plus: { available: true, tier: "member", upgrade_url: "" },
    } as never);
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("People in this journal");
    expect(dialog.textContent).not.toMatch(/Plus/);
    vi.unstubAllGlobals();
    resetServerUrlForTests();
  });

  it.each([
    ["plus_outdated", /need a newer Journiv Plus/],
    ["plus_unreachable", /can’t reach its Journiv Plus service/],
  ])("explains %s instead of selling Plus", async (reason, text) => {
    vi.mocked(api.instanceConfig).mockResolvedValue({
      sharing: { enabled: true, plus_extras: "unavailable", reason },
      plus: { available: true, tier: "supporter", upgrade_url: "" },
    } as never);
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(text)).toBeTruthy();
    expect(within(dialog).queryByText(/come with Journiv Plus/)).toBeNull();
  });

  it("explains a Plus problem only once in a store build", async () => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    resetServerUrlForTests("https://journal.example.com");
    vi.mocked(api.instanceConfig).mockResolvedValue({
      sharing: {
        enabled: true,
        plus_extras: "unavailable",
        reason: "plus_unreachable",
      },
      plus: { available: true, tier: "supporter", upgrade_url: "" },
    } as never);
    vi.mocked(api.journalMembers).mockResolvedValue([
      ...members,
      person("Cora", { role: "co_owner" }),
    ]);
    await renderAt("/journals");
    await openRowMenu("Family");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Share…" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/can’t reach its Journiv Plus service/);
    expect(within(dialog).queryByText(/act as writers/)).toBeNull();
    vi.unstubAllGlobals();
    resetServerUrlForTests();
  });

  it("says in the confirmation when leaving failed", async () => {
    vi.mocked(api.leaveJournal).mockRejectedValue(
      new ApiError("no", { status: 500 }),
    );
    await renderAt("/journals");
    await openRowMenu("Book club");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "People…" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Leave journal",
      }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Leave journal" }),
    );
    expect(await within(confirm).findByText(/That didn’t work/)).toBeTruthy();
  });

  it("lets a viewer see the people and leave", async () => {
    vi.mocked(api.leaveJournal).mockResolvedValue(undefined as never);
    await renderAt("/journals");
    await openRowMenu("Book club");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "People…" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByLabelText("Search people by name or email"),
    ).toBeNull();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Leave journal" }),
    );
    const confirm = await screen.findByRole("alertdialog", {
      name: "Leave “Book club”?",
    });
    expect(
      within(confirm).getByText(/Your entries stay in the journal/),
    ).toBeTruthy();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Leave journal" }),
    );
    expect(api.leaveJournal).toHaveBeenCalledWith("club");
  });
});
