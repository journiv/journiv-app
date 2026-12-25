import { QueryClient } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../../api/auth/session";
import { queryKeys } from "../../../api/query/keys";
import { offlineKv } from "../../../app/offline/db";
import {
  resetOfflineCacheForTests,
  subscribeOfflineCache,
} from "../../../app/offline/offlineCache";
import { openPageAfresh } from "../../../platform/openPage";
import { resetServerUrlForTests } from "../../../platform/serverUrl";
import { draftRepository } from "../../editor/draftRepository";
import { ConnectedServerSection } from "./ConnectedServerSection";

vi.mock("../../../platform/openPage", () => ({ openPageAfresh: vi.fn() }));
vi.mock("../../../platform/authBridge", async (original) => ({
  ...(await original<typeof import("../../../platform/authBridge")>()),
  clearSessionInApp: vi.fn().mockResolvedValue(undefined),
}));
// Each draft also has a copy in the phone's own storage.
vi.mock("../../../platform/nativePlugins", () => ({
  Directory: {},
  Encoding: {},
  Filesystem: {
    mkdir: vi.fn().mockResolvedValue(undefined),
    readdir: vi.fn().mockResolvedValue({ files: [] }),
    writeFile: vi.fn().mockResolvedValue(undefined),
  },
}));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  resetServerUrlForTests("http://192.168.1.10:8000");
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  await draftRepository.write({
    key: "user-1:new:1",
    userId: "user-1",
    title: "Unsaved",
    contentDelta: { ops: [{ insert: "\n" }] },
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetServerUrlForTests();
  resetSessionForTests();
  localStorage.clear();
});

async function openDialog() {
  render(<ConnectedServerSection />);
  expect(screen.getByText("http://192.168.1.10:8000")).toBeTruthy();
  expect(screen.getByText("Unencrypted connection")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Switch server" }));
  await screen.findByText(/1 unsaved draft or recording stays/);
}

const confirm = () =>
  userEvent.click(screen.getByRole("button", { name: "Sign out and switch" }));

it("signs out and keeps unsaved writing by default", async () => {
  await openDialog();
  await confirm();
  await waitFor(() => expect(openPageAfresh).toHaveBeenCalledWith("/connect"));
  expect(sessionStore.getUserId()).toBeUndefined();
  expect(await draftRepository.listForUser("user-1")).toHaveLength(1);
});

it("deletes unsaved writing only when asked", async () => {
  await openDialog();
  await userEvent.click(screen.getByRole("checkbox"));
  await confirm();
  await waitFor(() => expect(openPageAfresh).toHaveBeenCalled());
  expect(await draftRepository.listForUser("user-1")).toHaveLength(0);
});

it("stays signed in when offline entries can't be deleted", async () => {
  const remove = vi
    .spyOn(offlineKv, "removeItem")
    .mockRejectedValue(new Error("storage"));
  await openDialog();
  await userEvent.click(screen.getByRole("checkbox"));
  await confirm();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Entries kept for offline reading",
  );
  // Drafts can't be brought back, so they are deleted only once nothing else
  // can stop the switch.
  expect(await draftRepository.listForUser("user-1")).toHaveLength(1);
  expect(sessionStore.getUserId()).toBe("user-1");
  expect(openPageAfresh).not.toHaveBeenCalled();
  remove.mockRestore();
});

it("goes on saving and counts again when only some writing was deleted", async () => {
  await draftRepository.write({
    key: "user-1:new:2",
    userId: "user-1",
    title: "Another",
    contentDelta: { ops: [{ insert: "\n" }] },
  } as never);
  const queryClient = new QueryClient();
  subscribeOfflineCache(queryClient, "user-1");
  queryClient.setQueryData(queryKeys.journals, [{ id: "kept" }]);
  const remove = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockImplementation(async () => {
      await draftRepository.delete("user-1:new:2");
      throw new Error("storage");
    });
  render(<ConnectedServerSection />);
  await userEvent.click(screen.getByRole("button", { name: "Switch server" }));
  await screen.findByText(/2 unsaved drafts/);
  await userEvent.click(screen.getByRole("checkbox"));
  await confirm();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "unsaved writing couldn’t be deleted",
  );
  await screen.findByText(/1 unsaved draft/);
  expect(sessionStore.getUserId()).toBe("user-1");
  const saved = (text: string) =>
    waitFor(
      async () =>
        expect(await offlineKv.getItem("journiv.query-cache.user-1")).toContain(
          text,
        ),
      { timeout: 3000 },
    );
  await saved("kept");
  queryClient.setQueryData(queryKeys.journals, [{ id: "after-failure" }]);
  await saved("after-failure");
  remove.mockRestore();
  resetOfflineCacheForTests();
});

it("retries the deletion when only copies on the phone may be left", async () => {
  const remove = vi
    .spyOn(draftRepository, "deleteForUser")
    .mockImplementationOnce(async () => {
      await draftRepository.delete("user-1:new:1");
      throw new Error("storage");
    });
  await openDialog();
  await userEvent.click(screen.getByRole("checkbox"));
  await confirm();
  await screen.findByRole("alert");
  await waitFor(() => expect(screen.queryByText(/1 unsaved draft/)).toBeNull());
  expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe(
    "true",
  );

  await confirm();
  await waitFor(() => expect(openPageAfresh).toHaveBeenCalledWith("/connect"));
  expect(remove).toHaveBeenCalledTimes(2);
  remove.mockRestore();
});

it("can be used again when storage never answers", async () => {
  await openDialog();
  await userEvent.click(screen.getByRole("checkbox"));
  const stalled = () => new Promise<never>(() => {});
  const mocks = [
    vi.spyOn(draftRepository, "deleteForUser").mockImplementation(stalled),
    vi.spyOn(draftRepository, "listForUser").mockImplementation(stalled),
  ];
  await confirm();
  await screen.findByRole("alert", undefined, { timeout: 7000 });
  expect(
    (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  for (const mock of mocks) mock.mockRestore();
}, 10_000);
