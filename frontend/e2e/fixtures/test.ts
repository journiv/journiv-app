import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import type { Client } from "@/api/generated/client";
import { BASE_URL, workerEmail, workerPassword } from "../env";
import { createJournivClient, deleteAccount, registerAndLogin } from "./api";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  type JournivWorkerUser,
} from "./auth";
import { DataFactory } from "./data";
import { buildInitScript, type ThemeMode } from "./determinism";

interface Options {
  /** `"user"` (the default) starts the test already signed in as the worker's
   *  account. `"none"` gives an anonymous browser — use it for the login,
   *  signup and route-guard specs, and nowhere else. */
  session: "user" | "none";
  /** Which theme the app boots in. Pinned so no test inherits the machine's
   *  `prefers-color-scheme`. */
  theme: ThemeMode;
}

interface Fixtures {
  /** A backend client authenticated as the worker's account. */
  api: Client;
  /** Creates prerequisite journals, moments and tags over the API. */
  data: DataFactory;
  /** A second person, signed in to a browser of their own: for journeys two
   *  accounts take together, such as sharing a journal. */
  guest: { page: Page; user: JournivWorkerUser };
}

interface WorkerFixtures {
  /** One throwaway account per worker, registered before the worker's first
   *  test and deleted after its last. */
  journivUser: JournivWorkerUser;
}

/** Signs a browser context in as `user`; see the `context` fixture. */
async function addRefreshCookie(
  context: BrowserContext,
  user: JournivWorkerUser,
) {
  // Playwright rejects `url` combined with `path` on the same cookie (it
  // treats them as alternatives) -- a scoped path narrower than the
  // origin's root needs `domain` + `path` instead.
  await context.addCookies([
    {
      domain: new URL(BASE_URL).hostname,
      name: REFRESH_COOKIE_NAME,
      value: user.refreshToken,
      path: REFRESH_COOKIE_PATH,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
}

/** The single entry point for every Playwright spec in this repo.
 *
 *      import { expect, test } from "../fixtures/test";
 *
 *  Do not import `@playwright/test` directly in a spec, and do not build a
 *  second way to sign in. If a spec needs something this file does not provide,
 *  extend this file.
 */
export const test = base.extend<Options & Fixtures, WorkerFixtures>({
  session: ["user", { option: true }],
  theme: ["light", { option: true }],

  journivUser: [
    // Playwright derives a fixture's dependencies by parsing this
    // destructuring pattern and rejects any first argument that is not one, so
    // `{}` is how a fixture declares that it depends on nothing.
    // biome-ignore lint/correctness/noEmptyPattern: required by Playwright's fixture API
    async ({}, use, workerInfo) => {
      const credentials = {
        name: `E2E Worker ${workerInfo.workerIndex}`,
        email: workerEmail(workerInfo.workerIndex),
        password: workerPassword(workerInfo.workerIndex),
      };
      const tokens = await registerAndLogin(credentials);

      await use({ ...credentials, ...tokens });

      // Deleting the account cascades to every journal, entry, media file, tag,
      // mood log and goal it owns — so this one call is the entire cleanup.
      // An interrupted run skips it; find the leftovers by their `e2e-` email prefix.
      await deleteAccount(tokens.accessToken);
    },
    { scope: "worker" },
  ],

  // The durable credential is the `journiv_refresh` `HttpOnly` cookie
  // (docs/features/authentication.md) -- page script can never read or write
  // it, so an init script cannot seed it the way the old sessionStorage token
  // was seeded. `context.addCookies()` is a Playwright API operating on the
  // browser context directly, not page script, so it is not subject to that
  // restriction. The app's own boot sequence (main.tsx) then exchanges the
  // cookie for a fresh in-memory access token on first load, exactly as it
  // would for a real returning user -- no access token is injected here.
  //
  // Note the worker account is created even for `session: "none"` — the fixture
  // is requested unconditionally here. One extra registration per worker is a
  // fair price for there being exactly one way to get an account.
  context: async ({ context, session, theme, journivUser }, use) => {
    // A real returning user's browser already carries the session hint
    // (journiv.session-hint.v1) from when they signed in through the UI --
    // it is what lets a boot with no reachable network land in
    // offline-restricted mode instead of bouncing to /login
    // (src/app/offline/offlineMode.ts). Injecting only the refresh cookie
    // recreates the cookie half of that state but not this half, so seed it
    // here too rather than leaving every offline-mode spec to fake it.
    await context.addInitScript(
      buildInitScript({
        theme,
        sessionHint:
          session === "user" ? { userId: journivUser.userId } : undefined,
      }),
    );
    if (session === "user") await addRefreshCookie(context, journivUser);
    await use(context);
  },

  guest: async ({ browser, contextOptions, theme }, use, testInfo) => {
    const id = `${testInfo.workerIndex}-${testInfo.testId}-${testInfo.retry}-${testInfo.repeatEachIndex}`;
    const credentials = {
      name: `Guest ${id}`,
      email: workerEmail(testInfo.workerIndex).replace("@", `-${id}@`),
      password: workerPassword(testInfo.workerIndex),
    };
    const user = { ...credentials, ...(await registerAndLogin(credentials)) };
    const context = await browser.newContext({
      ...contextOptions,
      baseURL: BASE_URL,
    });
    await context.addInitScript(
      buildInitScript({ theme, sessionHint: { userId: user.userId } }),
    );
    await addRefreshCookie(context, user);

    await use({ page: await context.newPage(), user });

    await context.close();
    await deleteAccount(user.accessToken);
  },

  api: async ({ journivUser }, use) => {
    await use(createJournivClient(journivUser.accessToken));
  },

  data: async ({ api }, use, testInfo) => {
    // Titles are prefixed with the test's own id so a failure screenshot says
    // which test produced the row, and two tests in one worker cannot collide.
    await use(new DataFactory(api, `e2e-${testInfo.testId}`));
  },
});

export { expect };
