import { isNativeApp } from "./env";
import type { AppLock } from "./nativePlugins";

/**
 * The lock in front of the app: Face ID, a fingerprint or the phone's passcode.
 * The shell keeps the setting and draws the lock, so it holds before the page
 * runs (docs/features/mobile-app.md). A browser has none.
 */
export async function getAppLock(): Promise<AppLock | undefined> {
  if (!isNativeApp()) return undefined;
  const { JournivShell } = await import("./nativePlugins");
  return JournivShell.getAppLock();
}

/** The shell asks for the phone's owner first. Resolves with how it is then,
 *  which is unchanged if they cancelled. */
export async function setAppLock(enabled: boolean): Promise<AppLock> {
  const { JournivShell } = await import("./nativePlugins");
  return JournivShell.setAppLock({ enabled });
}
