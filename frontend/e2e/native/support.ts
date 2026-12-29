import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page, Request } from "@playwright/test";
import { API_URL } from "../env";
import { expect, test as base } from "../fixtures/test";
import { SHELL_PLUGINS, TestShell } from "./shell";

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

/** Media from a server without HTTPS, which the Android shell gets for the page
 *  (`mediaBase` in src/lib/mediaUrl.ts). */
const RELAY = `${APP_ORIGIN}/_journiv_media_/`;

/** Where the shell serves the phone's files to the page. */
const PHONE_FILES = "/_capacitor_file_";

/** Serves the app's files as the shell does: any path that is not a file gets
 *  the page. */
async function serveApp(context: BrowserContext, shell: TestShell) {
  if (!existsSync(path.join(FILES, "index.html")))
    throw new Error("dist-native/ is missing. Run `npm run build:native`.");
  await context.route(`${APP_ORIGIN}/**`, async (route) => {
    const address = route.request().url();
    if (address.startsWith(RELAY)) {
      const url = `http://${address.slice(RELAY.length)}`;
      return route.fulfill({ response: await route.fetch({ url }) });
    }
    const { pathname } = new URL(address);
    if (pathname.startsWith(PHONE_FILES))
      return route.fulfill({
        body: shell.files.get(pathname.slice(PHONE_FILES.length)),
      });
    const file = path.join(FILES, pathname);
    const extension = path.extname(pathname);
    const found = extension !== "" && existsSync(file);
    return route.fulfill({
      contentType: found ? TYPES[extension] : TYPES[".html"],
      body: readFileSync(found ? file : path.join(FILES, "index.html")),
    });
  });
}

/** Connects the page to the shell through the bridge a real shell provides. */
async function addShell(
  context: BrowserContext,
  shell: TestShell,
  platform: "android" | "ios",
) {
  await context.exposeFunction(
    "testShellCall",
    (name: string, options: Record<string, string> | undefined) =>
      shell.call(name, options ?? {}),
  );
  await context.addInitScript(
    ([plugins, platform]) => {
      type Page = {
        testShellCall: (name: string, options: unknown) => Promise<unknown>;
        policyViolations: string[];
      };
      const page = window as unknown as Page;
      Object.assign(window, {
        // How Capacitor's library recognises each shell.
        ...(platform === "ios"
          ? { webkit: { messageHandlers: { bridge: {} } } }
          : { androidBridge: {} }),
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => platform,
          convertFileSrc: (file: string) =>
            `${location.origin}/_capacitor_file_${file}`,
          PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
            name,
            methods: methods.map((method) => ({
              name: method,
              rtype: method === "addListener" ? "callback" : "promise",
            })),
          })),
          nativePromise: (plugin: string, method: string, options: unknown) =>
            page.testShellCall(`${plugin}.${method}`, options),
          nativeCallback: (
            plugin: string,
            _method: string,
            { eventName }: { eventName: string },
            listener: (data: object) => void,
          ) => {
            document.addEventListener(`${plugin}.${eventName}`, (event) =>
              listener((event as CustomEvent<object>).detail),
            );
            return "1";
          },
        },
        policyViolations: [],
      });
      document.addEventListener("securitypolicyviolation", (event) =>
        page.policyViolations.push(
          `${event.effectiveDirective} ${event.blockedURI}`,
        ),
      );
    },
    [SHELL_PLUGINS, platform] as const,
  );
}

export async function signIn(
  page: Page,
  user: { email: string; password: string },
) {
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // The sign-in page's own address can contain the next page's as `returnTo`.
  await expect(page.getByLabel("Email")).toHaveCount(0);
}

/** Tells the page something happened, as the bridge does. */
export function shellEvent(page: Page, name: string, data: object = {}) {
  return page.evaluate(
    ([event, detail]) =>
      void document.dispatchEvent(new CustomEvent(event, { detail })),
    [name, data] as const,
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
  /** Where the build says it was installed from. */
  installedFrom: "sideload" | "appstore" | "play";
  /** Which app the page finds itself in. Its address stays Android's. */
  platform: "android" | "ios";
  shell: TestShell;
  /** Requests that reached the server, and requests for API or media paths
   *  that went to the app's own files by mistake. */
  traffic: { server: Request[]; stray: string[] };
}>({
  session: "none",
  serverUrl: [API_URL, { option: true }],
  installedFrom: ["sideload", { option: true }],
  platform: ["android", { option: true }],
  shell: async ({ serverUrl, installedFrom }, use) => {
    const shell = new TestShell(APP_VERSION, installedFrom);
    if (serverUrl) shell.preferences.set("journiv.server-url.v1", serverUrl);
    await use(shell);
  },
  context: async ({ context, shell, platform }, use) => {
    await serveApp(context, shell);
    // Chromium asks before a page may reach a server on this computer.
    await context.grantPermissions(["local-network-access"], {
      origin: APP_ORIGIN,
    });
    await addShell(context, shell, platform);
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
