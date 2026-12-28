import { REFRESH_COOKIE_NAME } from "../fixtures/auth";
import { expect, test } from "../fixtures/test";
import { waitForActiveServiceWorker } from "./support";

/**
 * `context.setOffline()` only blocks real network requests; it does not
 * change `navigator.onLine` or fire the `online`/`offline` DOM events a real
 * OS-level connectivity change would (verified empirically while building
 * this suite). The reconnect-upgrade test below dispatches a synthetic
 * `online` event for that reason -- it is standing in for what a real
 * device's network stack would fire on its own.
 */

test.describe("offline", () => {
  test("an offline reload still boots the shell", async ({ page }) => {
    await page.goto("/timeline");
    await waitForActiveServiceWorker(page);
    await expect(page.getByRole("button", { name: "New entry" })).toBeVisible();

    await page.context().setOffline(true);
    await page.reload();

    await expect(page).toHaveURL(/\/timeline/);
    await expect(page.locator(".jv-offline-bar")).toBeVisible();
  });

  test("a previously read moment stays readable offline, and a new entry can be started", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Offline read");
    const moment = await data.moment({
      journalId: journal.id,
      title,
      body: "Read me offline.",
    });

    // Read it once online so it enters the bounded offline cache
    // (persistedQueries.ts's allowlist -- src/app/offline/).
    await page.goto(`/timeline/${moment.id}`);
    await waitForActiveServiceWorker(page);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    // The persister throttles writes (default 1s).
    await page.waitForTimeout(1500);

    await page.context().setOffline(true);
    await page.reload();

    await expect(page.locator(".jv-offline-bar")).toBeVisible();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(
      page.locator(".jv-reader").getByText("Read me offline."),
    ).toBeVisible();
    await page.getByRole("button", { name: "New entry" }).click();
    await expect(page.getByLabel("Entry body")).toBeVisible();
  });

  test("offline, a moment that was never opened says so, and an opened one still opens", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const opened = data.label("Opened");
    const unopened = data.label("Unopened");
    const read = await data.moment({
      journalId: journal.id,
      title: opened,
      body: "Kept text.",
    });
    const other = await data.moment({
      journalId: journal.id,
      title: unopened,
      body: "Never loaded.",
    });

    await page.goto(`/timeline/${read.id}`);
    await waitForActiveServiceWorker(page);
    await expect(page.getByText("Kept text.").last()).toBeVisible();
    await page.waitForTimeout(1500);
    await page.context().setOffline(true);

    // Twice: a refresh that failed must not have wiped the saved copy.
    for (let launch = 0; launch < 2; launch += 1) {
      await page.goto(`/timeline/${read.id}`);
      await expect(
        page.locator(".jv-reader").getByText("Kept text."),
      ).toBeVisible();
      await page.waitForTimeout(1500);
    }

    await page.goto(`/timeline/${other.id}`);
    await expect(
      page.getByText("This moment isn’t saved on this device"),
    ).toBeVisible();
    await expect(page.getByText("Moment not found")).toBeHidden();
  });

  test("reconnecting upgrades the session in place, no reload", async ({
    page,
  }) => {
    await page.goto("/timeline");
    await waitForActiveServiceWorker(page);
    await expect(page.getByRole("button", { name: "New entry" })).toBeVisible();

    await page.context().setOffline(true);
    await page.reload();
    await expect(page.locator(".jv-offline-bar")).toBeVisible();

    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect(page.locator(".jv-offline-bar")).toBeHidden();
    await expect(page.getByRole("button", { name: "New entry" })).toBeEnabled();
    // No reload happened -- the offline reload above is the only navigation.
    await expect(page).toHaveURL(/\/timeline/);
  });

  test("an offline logout is not silently undone when the network returns", async ({
    page,
  }) => {
    await page.goto("/timeline");
    await expect(page.getByRole("button", { name: "New entry" })).toBeVisible();

    await page.context().setOffline(true);
    // Logout attempts POST /auth/logout, which fails offline -- the
    // tombstone (journiv.logout-pending.v1) is what stops restore() from
    // silently signing back in once the cookie is reachable again
    // (docs/features/authentication.md, "Logging out when the cookie cannot
    // be deleted").
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.context().setOffline(false);
    await page.reload();

    await expect(page).toHaveURL(/\/login/);
    await expect(
      page.getByRole("heading", { name: "Welcome back" }),
    ).toBeVisible();
  });

  test("an offline logout finishes when the network returns, no reload", async ({
    page,
  }) => {
    const hasRefreshCookie = async () =>
      (await page.context().cookies()).some(
        (cookie) => cookie.name === REFRESH_COOKIE_NAME && cookie.value,
      );
    await page.goto("/timeline");
    await expect(page.getByRole("button", { name: "New entry" })).toBeVisible();

    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login/);
    expect(await hasRefreshCookie()).toBe(true);

    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect.poll(hasRefreshCookie).toBe(false);
  });
});
