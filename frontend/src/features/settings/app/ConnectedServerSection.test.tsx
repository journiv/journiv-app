import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../../api/auth/session";
import { offlineKv } from "../../../app/offline/db";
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
  // The drafts are gone, so the dialog no longer offers to delete them.
  expect(screen.queryByText(/unsaved draft/)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(sessionStore.getUserId()).toBe("user-1");
  expect(openPageAfresh).not.toHaveBeenCalled();
  remove.mockRestore();
});
