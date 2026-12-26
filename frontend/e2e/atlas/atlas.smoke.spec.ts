import { expect, test } from "../fixtures/test";

/** Atlas (`/atlas`) is a Journiv **Plus** surface. The e2e harness provisions
 *  unlicensed workers only, so what a real browser can prove here is the route
 *  wiring and the locked preview, with or without the Plus module. The licensed
 *  Map → peek → Reader and Places → detail → Reader journeys, and the
 *  light/dark visual pass, are blocked on a supporter-tier worker fixture
 *  (docs/features/atlas.md "Known gaps"); AtlasPage.test.tsx covers the licensed
 *  render paths in jsdom with the API mocked.
 *
 *  `StatusView` renders its title through the registry `Empty` primitive, which
 *  is not a semantic heading — assert its copy with `getByText`, as the Vitest
 *  suite does. */
test.describe("Atlas", { tag: "@smoke" }, () => {
  test("the Map nav item routes to /atlas", async ({ page }) => {
    // Only the menu entry needs the feature; the page itself stays locked.
    await page.route("**/api/v1/instance/config", async (route) => {
      const response = await route.fetch();
      const config = await response.json();
      await route.fulfill({
        response,
        json: {
          ...config,
          plus: { ...config.plus, available: true, tier: "supporter" },
        },
      });
    });
    await page.goto("/timeline");

    await page.getByRole("link", { name: "Map" }).click();

    await expect(page).toHaveURL(/\/atlas\?/);
    await expect(page).toHaveURL(/[?&]tab=map\b/);
    await expect(page.getByRole("main", { name: "Map" })).toBeVisible();
  });

  test("an unlicensed instance shows the locked preview", async ({
    page,
    request,
  }) => {
    // Source builds have no Plus module; the release image does. Both are
    // unlicensed here, so each has its own message.
    const config = await (await request.get("/api/v1/instance/config")).json();
    const available: boolean = config.plus.available;

    await page.goto("/atlas");

    const atlas = page.getByRole("main", { name: "Map" });
    await expect(
      atlas.getByText(
        available
          ? "Map is part of Journiv Plus"
          : "The map isn’t available on this server",
      ),
    ).toBeVisible();
    await expect(
      atlas.getByRole("link", { name: "Learn about Plus" }),
    ).toHaveCount(available ? 1 : 0);
  });

  // Proves: the menu doesn't lead to a page that only says it isn't there.
  test("the sidebar leaves Map out without the feature", async ({ page }) => {
    await page.goto("/timeline");
    const views = page.getByRole("navigation", { name: "Views" });
    await expect(views.getByRole("link", { name: "Insights" })).toBeVisible();
    await expect(views.getByRole("link", { name: "Map" })).toHaveCount(0);
  });

  test.describe("signed out", () => {
    test.use({ session: "none" });

    test("the /atlas route is behind the auth guard", async ({ page }) => {
      await page.goto("/atlas");

      await expect(page).toHaveURL(/\/login\?/);
      expect(new URL(page.url()).searchParams.get("returnTo")).toContain(
        "/atlas",
      );
    });
  });
});
