import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import type { MomentResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { uploadMedia } from "./mediaUpload";
import { offerSharedContent } from "./sharedContent";

/** What is shared from another app is handed over once, so the editor must not
 *  lose it (docs/features/mobile-app.md, Sharing to Journiv). */
vi.setConfig({ testTimeout: 25_000 });

const shell = vi.hoisted(() => ({
  takeSharedContent: vi.fn(),
  clearSharedContent: vi.fn(),
}));
vi.mock("../../platform/nativePlugins", () => ({
  Capacitor: { convertFileSrc: (path: string) => path },
  JournivShell: shell,
}));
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
    createDraftEntry: vi.fn(),
    deleteMoment: vi.fn(),
    mediaFormats: vi.fn(),
    instanceConfig: vi.fn(),
  },
}));
vi.mock("./mediaUpload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mediaUpload")>()),
  uploadMedia: vi.fn(),
}));

const now = "2026-09-03T09:00:00Z";
const user = {
  id: "user-1",
  email: "w@example.com",
  name: "Writer",
  role: "user" as const,
  is_active: true,
  created_at: now,
  updated_at: now,
};
const journal = {
  id: "journal-1",
  user_id: user.id,
  title: "Garden",
  is_favorite: false,
  is_archived: false,
  entry_count: 0,
  total_words: 0,
  created_at: now,
  updated_at: now,
};
const draft = {
  id: "moment-1",
  user_id: user.id,
  logged_at_utc: now,
  logged_date_tz: "2026-09-03",
  logged_timezone: "UTC",
} as MomentResponse;

let shares: object[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "access", userId: user.id });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("bytes")),
  );
  shares = [
    { files: [{ path: "/1.png", name: "Tree.png", type: "image/png" }] },
  ];
  shell.takeSharedContent.mockImplementation(async () => ({
    shares: shares.splice(0),
  }));
  shell.clearSharedContent.mockResolvedValue(undefined);
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([journal]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] } as never);
  vi.mocked(api.momentMedia).mockResolvedValue([]);
  vi.mocked(api.mediaFormats).mockResolvedValue({});
  vi.mocked(api.instanceConfig).mockResolvedValue({} as never);
  vi.mocked(api.createMoment).mockResolvedValue(draft);
  vi.mocked(api.createDraftEntry).mockResolvedValue({ id: "entry-1" } as never);
  vi.mocked(uploadMedia).mockImplementation(() => ({
    promise: new Promise(() => {}),
    abort: vi.fn(),
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function openNewEntry() {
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
  await screen.findByLabelText("Entry title");
  return router;
}

const done = () =>
  userEvent.click(screen.getByRole("button", { name: /^(Done|Retry)$/ }));
const uploadedNames = () =>
  vi.mocked(uploadMedia).mock.calls.map(([{ file }]) => file.name);

it("keeps a photo the server refused to prepare for, and tries again with Retry", async () => {
  vi.mocked(api.createMoment).mockRejectedValueOnce(new Error("offline"));
  await openNewEntry();
  act(offerSharedContent);
  await screen.findByText(/Could not prepare this entry for media/);
  expect(uploadMedia).not.toHaveBeenCalled();

  await done();
  await waitFor(() => expect(uploadedNames()).toEqual(["Tree.png"]));
  expect(api.updateMoment).not.toHaveBeenCalled();
});

it("doesn’t save while a photo is being prepared", async () => {
  let prepared = (_: MomentResponse) => {};
  vi.mocked(api.createMoment).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        prepared = resolve;
      }),
  );
  await openNewEntry();
  act(offerSharedContent);
  await waitFor(() => expect(api.createMoment).toHaveBeenCalledTimes(1));

  await done();
  await screen.findByText("Wait for uploads to finish before saving");
  expect(api.createMoment).toHaveBeenCalledTimes(1);

  await act(async () => prepared(draft));
  await waitFor(() => expect(uploadedNames()).toEqual(["Tree.png"]));
});

it("asks before leaving an entry whose photo is still waiting", async () => {
  vi.mocked(api.createMoment).mockRejectedValue(new Error("offline"));
  const router = await openNewEntry();
  act(offerSharedContent);
  await screen.findByText(/Could not prepare this entry for media/);

  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const question = await screen.findByRole("alertdialog", {
    name: "Leave without saving?",
  });
  expect(question.textContent).toContain(
    "The file you shared hasn’t been added yet and is lost if you leave.",
  );
  await userEvent.click(
    within(question).getByRole("button", { name: "Keep editing" }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(router.state.location.pathname).toBe("/timeline/new");

  vi.mocked(api.createMoment).mockResolvedValue(draft);
  await done();
  await waitFor(() => expect(uploadedNames()).toEqual(["Tree.png"]));
});

it("asks the same when another page is opened", async () => {
  vi.mocked(api.createMoment).mockRejectedValue(new Error("offline"));
  const router = await openNewEntry();
  act(offerSharedContent);
  await screen.findByText(/Could not prepare this entry for media/);

  act(() => void router.navigate({ to: "/timeline", search: { q: "" } }));
  await screen.findByRole("alertdialog", { name: "Leave without saving?" });
  expect(router.state.location.pathname).toBe("/timeline/new");
});

it("gives a photo to the next entry when this one is left while it is read", async () => {
  let read = (_: Response) => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve) => {
          read = resolve;
        }),
    ),
  );
  const router = await openNewEntry();
  act(offerSharedContent);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

  await act(() => router.navigate({ to: "/timeline", search: { q: "" } }));
  await waitFor(() =>
    expect(screen.queryByLabelText("Entry title")).toBeNull(),
  );
  await act(async () => read(new Response("bytes")));
  expect(uploadMedia).not.toHaveBeenCalled();

  await act(() => router.navigate({ to: "/timeline/new", search: { q: "" } }));
  await waitFor(() => expect(uploadedNames()).toEqual(["Tree.png"]), {
    timeout: 10_000,
  });
});
