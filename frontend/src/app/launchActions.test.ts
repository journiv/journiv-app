import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../api/auth/session";
import { onSharedContent } from "../features/editor/sharedContent";
import { onVoiceNoteRequest } from "../features/editor/voiceNoteRequest";
import { startLaunchActions } from "./launchActions";
import type { AppRouter } from "./router";

const shell = vi.hoisted(() => ({
  takeLaunchAction: vi.fn(),
  addListener: vi.fn(),
  discardSharedContent: vi.fn(),
}));
const reminder = vi.hoisted(() => ({
  startReminder: vi.fn(),
  forgetReminders: vi.fn(),
  refreshOnThisDay: vi.fn(),
}));
vi.mock("../platform/nativePlugins", () => ({ JournivShell: shell }));
vi.mock("../platform/reminder", () => reminder);

const asked = (action: string, requestedAt = Date.now()) => ({
  action,
  requestedAt,
});

/** A router at `pathname`, whose navigation ends at `leadsTo`. */
function routerAt(pathname: string, leadsTo = "/timeline/new") {
  const router = {
    state: { location: { pathname } },
    subscribe: vi.fn(),
    navigate: vi.fn(async () => {
      router.state.location.pathname = leadsTo;
    }),
  };
  return router as typeof router & AppRouter;
}

const record = vi.fn();
let stop = () => {};

beforeEach(() => {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  vi.clearAllMocks();
  shell.takeLaunchAction.mockReset().mockResolvedValue({});
  shell.addListener.mockResolvedValue({});
  shell.discardSharedContent.mockResolvedValue(undefined);
  reminder.startReminder.mockResolvedValue(undefined);
  reminder.refreshOnThisDay.mockResolvedValue(undefined);
  reminder.forgetReminders.mockResolvedValue(undefined);
  localStorage.clear();
  resetSessionForTests();
  stop = onVoiceNoteRequest(record);
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

it("does nothing in a browser", async () => {
  vi.unstubAllGlobals();
  await startLaunchActions(routerAt("/timeline"));
  expect(shell.takeLaunchAction).not.toHaveBeenCalled();
});

it("opens an empty entry, and records only when asked to", async () => {
  shell.takeLaunchAction.mockResolvedValueOnce(asked("newEntry"));
  const router = routerAt("/timeline");
  await startLaunchActions(router);
  expect(router.navigate).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
});

it("opens what is asked for while the app runs", async () => {
  shell.takeLaunchAction.mockResolvedValueOnce({});
  const router = routerAt("/timeline");
  await startLaunchActions(router);
  expect(router.navigate).not.toHaveBeenCalled();

  shell.takeLaunchAction.mockResolvedValueOnce(asked("newVoiceNote"));
  const [event, listener] = shell.addListener.mock.calls[0];
  expect(event).toBe("launchAction");
  listener();
  await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
  expect(router.navigate).toHaveBeenCalledTimes(1);
});

it.each(["/timeline/new", "/journals/j1/new"])(
  "records into the new entry open at %s",
  async (pathname) => {
    shell.takeLaunchAction.mockResolvedValueOnce(asked("newVoiceNote"));
    const router = routerAt(pathname);
    await startLaunchActions(router);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
  },
);

it("doesn’t record after a detour to the sign-in page", async () => {
  shell.takeLaunchAction.mockResolvedValueOnce(asked("newVoiceNote"));
  await startLaunchActions(routerAt("/timeline", "/login"));
  expect(record).not.toHaveBeenCalled();
});

it("opens the entry but doesn’t record long after it was asked for", async () => {
  shell.takeLaunchAction.mockResolvedValueOnce(
    asked("newVoiceNote", Date.now() - 60_000),
  );
  const router = routerAt("/timeline");
  await startLaunchActions(router);
  expect(router.navigate).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
});

it("opens a shortcut and a share that came together", async () => {
  const add = vi.fn();
  const stopSharing = onSharedContent(add);
  shell.takeLaunchAction
    .mockResolvedValueOnce(asked("newEntry"))
    .mockResolvedValueOnce(asked("share"));
  await startLaunchActions(routerAt("/timeline"));
  expect(add).toHaveBeenCalledTimes(1);
  // Only the first question comes from a page that just started.
  expect(shell.takeLaunchAction.mock.calls.map(([o]) => o.pageStarted)).toEqual(
    [true, false, false],
  );
  stopSharing();
});

it("forgets the voice note when its entry is left before it can record", async () => {
  stop();
  shell.takeLaunchAction.mockResolvedValueOnce(asked("newVoiceNote"));
  const router = routerAt("/timeline");
  await startLaunchActions(router);
  const [event, goTo] = router.subscribe.mock.calls[0];
  expect(event).toBe("onBeforeLoad");
  goTo({ toLocation: { pathname: "/timeline" } });
  stop = onVoiceNoteRequest(record);
  expect(record).not.toHaveBeenCalled();
});

it("starts the app all the same with a shell that has no shortcuts", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  shell.takeLaunchAction.mockRejectedValueOnce(new Error("UNIMPLEMENTED"));
  await expect(startLaunchActions(routerAt("/timeline"))).resolves.toBe(
    undefined,
  );
  warn.mockRestore();
});

const signIn = (userId: string) =>
  sessionStore.adopt({ accessToken: `token-${userId}`, userId });

it("deletes waiting shares when someone signs out, not when they sign in", async () => {
  await startLaunchActions(routerAt("/timeline"));
  signIn("robin");
  signIn("robin");
  expect(shell.discardSharedContent).not.toHaveBeenCalled();
  sessionStore.clear();
  await vi.waitFor(() =>
    expect(shell.discardSharedContent).toHaveBeenCalledTimes(1),
  );
  // Shared after signing out: for whoever signs in next.
  signIn("sam");
  await Promise.resolve();
  expect(shell.discardSharedContent).toHaveBeenCalledTimes(1);
});

it("keeps shares when the server ended the session, unless someone else signs in", async () => {
  await startLaunchActions(routerAt("/timeline"));
  signIn("robin");
  const ended = vi.spyOn(sessionStore, "wasEndedByServer");
  ended.mockReturnValueOnce(true);
  sessionStore.clear();
  signIn("robin");
  ended.mockReturnValueOnce(true);
  sessionStore.clear();
  await Promise.resolve();
  expect(shell.discardSharedContent).not.toHaveBeenCalled();
  signIn("sam");
  await vi.waitFor(() =>
    expect(shell.discardSharedContent).toHaveBeenCalledTimes(1),
  );
  ended.mockRestore();
});

it("knows after a restart whose shares are waiting", async () => {
  signIn("robin");
  // The next start finds no session, but still knows who was here.
  resetSessionForTests();
  await startLaunchActions(routerAt("/timeline"));
  signIn("robin");
  await Promise.resolve();
  expect(shell.discardSharedContent).not.toHaveBeenCalled();

  resetSessionForTests();
  await startLaunchActions(routerAt("/timeline"));
  signIn("sam");
  await vi.waitFor(() =>
    expect(shell.discardSharedContent).toHaveBeenCalledTimes(1),
  );
});

it("opens an empty entry from the reminder", async () => {
  const router = routerAt("/timeline");
  await startLaunchActions(router);
  reminder.startReminder.mock.calls[0][0]("daily");
  expect(router.navigate).toHaveBeenCalledWith({
    to: "/timeline/new",
    search: { q: "" },
  });
});

it("asks which days have memories once someone is signed in", async () => {
  await startLaunchActions(routerAt("/timeline"));
  expect(reminder.refreshOnThisDay).not.toHaveBeenCalled();
  signIn("robin");
  expect(reminder.refreshOnThisDay).toHaveBeenCalled();
});

it("turns the reminder off when someone signs out", async () => {
  await startLaunchActions(routerAt("/timeline"));
  signIn("robin");
  expect(reminder.forgetReminders).not.toHaveBeenCalled();
  sessionStore.clear();
  expect(reminder.forgetReminders).toHaveBeenCalledTimes(1);
});
