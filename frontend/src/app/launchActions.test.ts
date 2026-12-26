import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onSharedContent } from "../features/editor/sharedContent";
import { onVoiceNoteRequest } from "../features/editor/voiceNoteRequest";
import { startLaunchActions } from "./launchActions";
import type { AppRouter } from "./router";

const shell = vi.hoisted(() => ({
  takeLaunchAction: vi.fn(),
  addListener: vi.fn(),
}));
vi.mock("../platform/nativePlugins", () => ({ JournivShell: shell }));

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
