import { isNativeApp } from "./env";

/** Lets a server log which app version made a request. */
export const APP_VERSION_HEADER = "X-Journiv-App-Version";

let appVersion: string | undefined;

export async function loadAppVersion(): Promise<void> {
  const { App } = await import("./nativePlugins");
  const { version } = await App.getInfo();
  // Only what is valid in a header: a bad value would fail every request.
  appVersion = /^[\w.+-]{1,64}$/.test(version) ? version : undefined;
}

/**
 * The app never uses cookies: servers answer its origin without allowing
 * credentials, so a request that includes them is refused by the WebView.
 */
export function requestCredentials(): RequestCredentials {
  return isNativeApp() ? "omit" : "include";
}

/** Sent only by the app. Browsers must not send it: a server's own
 *  `CORS_ORIGINS` policy doesn't list it. */
export function appVersionHeaders(): Record<string, string> {
  return isNativeApp() && appVersion
    ? { [APP_VERSION_HEADER]: appVersion }
    : {};
}

export function resetAppVersionForTests(version?: string) {
  appVersion = version;
}
