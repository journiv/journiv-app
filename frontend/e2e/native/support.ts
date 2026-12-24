import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page, Request } from "@playwright/test";
import { API_URL } from "../env";
import { expect, test as base } from "../fixtures/test";

/** The page address of the Android app. Every server allows it. */
export const APP_ORIGIN = "https://localhost";
export const APP_VERSION = "9.8.7";

const FILES = path.resolve(import.meta.dirname, "../../dist-native");
const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** Serves the app's files as the shell does: any path that is not a file gets
 *  the page. */
async function serveApp(context: BrowserContext) {
  if (!existsSync(path.join(FILES, "index.html")))
    throw new Error("dist-native/ is missing. Run `npm run build:native`.");
  await context.route(`${APP_ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const file = path.join(FILES, pathname);
    const extension = path.extname(pathname);
    const found = extension !== "" && existsSync(file);
    return route.fulfill({
      contentType: found ? TYPES[extension] : TYPES[".html"],
      body: readFileSync(found ? file : path.join(FILES, "index.html")),
    });
  });
}

/** The parts of the app shell the page uses, answering through the bridge the
 *  real shell provides. Preferences outlive a reload. */
async function addShell(context: BrowserContext, serverUrl: string) {
  await context.addInitScript(
    ({ version, server }) => {
      const prefix = "test-shell.";
      const key = `${prefix}journiv.server-url.v1`;
      if (server && localStorage.getItem(key) === null)
        localStorage.setItem(key, server);
      const answers: Record<string, (options: { key: string }) => unknown> = {
        "App.getInfo": () => ({ version }),
        "Preferences.get": (options) => ({
          value: localStorage.getItem(prefix + options.key) || null,
        }),
      };
      Object.assign(window, {
        // How Capacitor's library recognises the Android shell.
        androidBridge: {},
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          PluginHeaders: [
            { name: "App", methods: [{ name: "getInfo", rtype: "promise" }] },
            {
              name: "Preferences",
              methods: [{ name: "get", rtype: "promise" }],
            },
          ],
          nativePromise: async (
            plugin: string,
            method: string,
            options: { key: string },
          ) => answers[`${plugin}.${method}`](options),
        },
        policyViolations: [],
      });
      document.addEventListener("securitypolicyviolation", (event) =>
        (
          window as unknown as { policyViolations: string[] }
        ).policyViolations.push(
          `${event.effectiveDirective} ${event.blockedURI}`,
        ),
      );
    },
    { version: APP_VERSION, server: serverUrl },
  );
}

export function policyViolations(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { policyViolations: string[] }).policyViolations,
  );
}

export const test = base.extend<{
  /** The server the app remembers, or "" for a first launch. */
  serverUrl: string;
  /** Requests that reached the server, and requests for API or media paths
   *  that went to the app's own files by mistake. */
  traffic: { server: Request[]; stray: string[] };
}>({
  session: "none",
  serverUrl: [API_URL, { option: true }],
  context: async ({ context, serverUrl }, use) => {
    await serveApp(context);
    // Chromium asks before a page may reach a server on this computer.
    await context.grantPermissions(["local-network-access"], {
      origin: APP_ORIGIN,
    });
    await addShell(context, serverUrl);
    await use(context);
  },
  traffic: async ({ page }, use) => {
    const traffic = { server: [] as Request[], stray: [] as string[] };
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin === new URL(API_URL).origin) traffic.server.push(request);
      else if (/^\/(api|media|plus)\//.test(url.pathname))
        traffic.stray.push(request.url());
    });
    await use(traffic);
  },
});

export { expect };
