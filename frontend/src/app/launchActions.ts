import { requestVoiceNote } from "../features/editor/voiceNoteRequest";
import { isNativeApp } from "../platform/env";
import type { LaunchAction } from "../platform/nativePlugins";
import type { AppRouter } from "./router";

const NEW_ENTRY = /^\/(timeline|journals\/[^/]+)\/new$/;

async function open(router: AppRouter, action: LaunchAction) {
  const writing = () => NEW_ENTRY.test(router.state.location.pathname);
  // An entry already being written stays: the voice note goes into it.
  if (!writing())
    await router.navigate({ to: "/timeline/new", search: { q: "" } });
  // Not after a detour to the sign-in page, or if the writer chose to stay in
  // the entry they were editing.
  if (action === "newVoiceNote" && writing()) requestVoiceNote();
}

/** Opens what Siri or another shortcut asked for, now and while the app runs. */
export async function startLaunchActions(router: AppRouter): Promise<void> {
  if (!isNativeApp()) return;
  const { JournivShell } = await import("../platform/nativePlugins");
  const openRequested = async () => {
    try {
      const { action } = await JournivShell.takeLaunchAction();
      if (action) await open(router, action);
    } catch (error) {
      // Also a shell that has no shortcuts yet.
      console.warn("A shortcut couldn't be opened", error);
    }
  };
  void JournivShell.addListener("launchAction", () => void openRequested());
  await openRequested();
}
