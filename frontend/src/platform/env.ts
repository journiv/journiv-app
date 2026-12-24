/**
 * Whether this page runs inside the Journiv mobile app, and on which platform.
 *
 * The app shell (Capacitor) defines `window.Capacitor` before any page script
 * runs, so this works synchronously from the first line of `main.tsx` without
 * loading any of its packages. In a browser the object is absent.
 */
type ShellGlobal = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
};

export type NativePlatform = "ios" | "android";

function shell(): ShellGlobal | undefined {
  return (globalThis as { Capacitor?: ShellGlobal }).Capacitor;
}

export function isNativeApp(): boolean {
  return shell()?.isNativePlatform?.() === true;
}

export function nativePlatform(): NativePlatform | undefined {
  if (!isNativeApp()) return undefined;
  const platform = shell()?.getPlatform?.();
  return platform === "ios" || platform === "android" ? platform : undefined;
}
