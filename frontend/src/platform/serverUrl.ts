import { isNativeApp } from "./env";

/**
 * The address of the Journiv server the mobile app talks to.
 *
 * In a browser the server also serves the page, so none of this applies. The
 * app bundles the page, so the user chooses a server and the app remembers it
 * in the shell's own preferences store. `initPlatform()` reads it once, before
 * the first request.
 */
const SERVER_URL_KEY = "journiv.server-url.v1";

let serverUrl: string | undefined;

/** Thrown when the app needs the server before one was chosen. */
export class ServerNotChosenError extends Error {
  constructor() {
    super("No Journiv server has been chosen");
    this.name = "ServerNotChosenError";
  }
}

/**
 * The form to store and compare: scheme, host, port and any sub-path, with no
 * trailing slash. A bare host gets `https://`. Null when it can't be a server
 * address; one with a user name, query or fragment is refused rather than
 * silently changed.
 */
export function normalizeServerUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Only "://" marks a scheme: "journal.example.com:8000" has a port.
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The chosen server, or undefined in a browser and before one is chosen. */
export function getServerUrl(): string | undefined {
  return isNativeApp() ? serverUrl : undefined;
}

/** True unless this is the app and no server has been chosen yet. */
export function hasServer(): boolean {
  return !isNativeApp() || serverUrl !== undefined;
}

export async function loadServerUrl(): Promise<void> {
  const { Preferences } = await import("./nativePlugins");
  const { value } = await Preferences.get({ key: SERVER_URL_KEY });
  serverUrl = (value && normalizeServerUrl(value)) || undefined;
}

/**
 * Remembers the server for the next launch. The running page keeps the address
 * it started with, so a request already being prepared can't carry one
 * server's access token to another: reload the page after this.
 */
export async function saveServerUrl(url: string): Promise<void> {
  const normalized = normalizeServerUrl(url);
  if (!normalized) throw new TypeError("Not a server address");
  const { Preferences } = await import("./nativePlugins");
  await Preferences.set({ key: SERVER_URL_KEY, value: normalized });
}

/** Forgets the server. As above, reload the page after this. */
export async function forgetServerUrl(): Promise<void> {
  const { Preferences } = await import("./nativePlugins");
  await Preferences.remove({ key: SERVER_URL_KEY });
}

export function resetServerUrlForTests(url?: string) {
  serverUrl = url;
}
