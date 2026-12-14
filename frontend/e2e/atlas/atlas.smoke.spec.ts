import { expect, test } from "../fixtures/test";

/** Atlas (`/atlas`) is a Journiv **Plus** surface. The e2e harness provisions
 *  authenticated **non-Plus** workers only and this backend has no compiled
 *  Plus module, so what a real browser can prove deterministically here is the
 *  route wiring and the locked preview (the upsell variant is in Vitest). The licensed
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
    await page.goto("/timeline");

    await page.getByRole("link", { name: "Map" }).click();

    await expect(page).toHaveURL(/\/atlas\?/);
    await expect(page).toHaveURL(/[?&]tab=map\b/);
    await expect(page.getByRole("main", { name: "Map" })).toBeVisible();
  });

  test("a non-Plus build shows the locked preview with no call to action", async ({
    page,
  }) => {
    // The default e2e backend is built without the Plus features module, so
    // `plus.available` is already false — this is the real, unmodified state.
    await page.goto("/atlas");

    const atlas = page.getByRole("main", { name: "Map" });
    await expect(
      atlas.getByText("Map is not included in this build"),
    ).toBeVisible();
    await expect(
      atlas.getByRole("link", { name: "Learn about Plus" }),
    ).toHaveCount(0);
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
