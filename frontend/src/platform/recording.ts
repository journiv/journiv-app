import { nativePlatform } from "./env";

/**
 * Tells the phone that the page starts or stops recording, so that it can go on
 * with the screen off (docs/features/mobile-app.md). Never in the way of the
 * recording: without this it only has to stay on screen.
 */
export function setRecording(recording: boolean): void {
  if (nativePlatform() !== "android") return;
  void import("./nativePlugins")
    .then(({ JournivShell }) => JournivShell.setRecording({ recording }))
    .catch(() => undefined);
}
