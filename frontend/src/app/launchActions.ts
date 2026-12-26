import { offerSharedContent } from "../features/editor/sharedContent";
import {
  forgetVoiceNoteRequest,
  requestVoiceNote,
} from "../features/editor/voiceNoteRequest";
import { isNativeApp } from "../platform/env";
import type { LaunchAction } from "../platform/nativePlugins";
import type { AppRouter } from "./router";

const NEW_ENTRY = /^\/(timeline|journals\/[^/]+)\/new$/;

async function open(
  router: AppRouter,
  action: LaunchAction,
  requestedAt: number,
) {
  const writing = () => NEW_ENTRY.test(router.state.location.pathname);
  // An entry already being written stays: the voice note or what was shared
  // goes into it.
  if (!writing())
    await router.navigate({ to: "/timeline/new", search: { q: "" } });
  if (action === "share") offerSharedContent();
  // Not after a detour to the sign-in page, or if the writer chose to stay in
  // the entry they were editing.
  if (action === "newVoiceNote" && writing()) requestVoiceNote(requestedAt);
}

/** Opens what Siri, another shortcut or the share sheet asked for, now and while the app runs. */
export async function startLaunchActions(router: AppRouter): Promise<void> {
  if (!isNativeApp()) return;
  const { JournivShell } = await import("../platform/nativePlugins");
  const openRequested = async (pageStarted = false) => {
    try {
      // Until there is none left: a shortcut and a share can come together.
      let next = await JournivShell.takeLaunchAction({ pageStarted });
      while (next.action) {
        await open(router, next.action, next.requestedAt);
        next = await JournivShell.takeLaunchAction({ pageStarted: false });
      }
    } catch (error) {
      // Also a shell that has no shortcuts yet.
      console.warn("A shortcut couldn't be opened", error);
    }
  };
  // A voice note meant for an entry that was left must not start in the next.
  router.subscribe("onBeforeLoad", ({ toLocation }) => {
    if (!NEW_ENTRY.test(toLocation.pathname)) forgetVoiceNoteRequest();
  });
  void JournivShell.addListener("launchAction", () => void openRequested());
  await openRequested(true);
}
