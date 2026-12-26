import { REFRESH_COOKIE_NAME } from "../fixtures/auth";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

test.describe("settings", () => {
  test("settings opens as an overlay over the workspace and closes back to it", async ({
    page,
  }) => {
    await page.goto("/timeline");

    const timeline = page.getByRole("region", { name: "Timeline" });
    await expect(timeline).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();

    await expect(page).toHaveURL((url) => url.pathname === "/settings/profile");
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    // Still seen behind the dialog, though a screen reader is kept inside it.
    await expect(page.locator(".jv-shell__list")).toBeVisible();

    await page.getByRole("button", { name: "Close settings" }).click();

    await expect(page).toHaveURL((url) => url.pathname === "/timeline");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await expect(timeline).toBeVisible();
  });

  // Proves: Save is there only while something is unsaved, and leaving asks.
  test("Save appears with a change, and goes when it is undone", async ({
    page,
  }) => {
    await page.goto("/settings/profile");
    const name = page.getByLabel("Display name");
    const save = page.getByRole("button", { name: "Save changes" });
    await expect(name).not.toHaveValue("");
    await expect(save).toHaveCount(0);

    const before = await name.inputValue();
    await name.fill(`${before} and more`);
    await expect(save).toBeVisible();
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(name).toHaveValue(`${before} and more`);

    await name.fill(before);
    await expect(save).toHaveCount(0);
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/timeline");
  });

  test.describe("on a phone", () => {
    test.use({
      viewport: VIEWPORTS.mobile,
      hasTouch: true,
      isMobile: true,
    });

    // Proves: one way out of every page, for the arrow and for Back alike, and
    // also after a link that leaves nothing to go back to.
    test("the arrow leads out of Settings one page at a time", async ({
      page,
    }) => {
      const back = page.getByRole("button", { name: "Back", exact: true });
      await page.goto("/more");
      await page.getByRole("link", { name: "Settings" }).click();
      await page.getByRole("link", { name: "Security" }).click();
      await expect(
        page.getByRole("heading", { name: "Security", level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Close settings" }),
      ).toHaveCount(0);
      await back.click();
      await expect(page).toHaveURL((url) => url.pathname === "/settings");
      await back.click();
      await expect(page).toHaveURL((url) => url.pathname === "/more");

      await page.goto("/settings/security");
      await back.click();
      await expect(page).toHaveURL((url) => url.pathname === "/settings");
      await back.click();
      await expect(page).toHaveURL((url) => url.pathname === "/more");
    });

    test("the last field can be reached above the Save bar", async ({
      page,
    }) => {
      await page.goto("/settings/profile");
      await page.getByLabel("Display name").fill("Someone else");
      const save = page.getByRole("button", { name: "Save changes" });
      await expect(save).toBeVisible();
      const last = page
        .getByRole("dialog", { name: "Settings" })
        .locator("input, select, textarea")
        .last();
      await last.scrollIntoViewIfNeeded();
      const [field, bar] = [await last.boundingBox(), await save.boundingBox()];
      expect((field?.y ?? 0) + (field?.height ?? 0)).toBeLessThanOrEqual(
        bar?.y ?? 0,
      );
    });
  });

  // Proves: neither the wait for the server nor the Save bar going away takes
  // the keyboard out of Settings. Only a real browser takes the focus from a
  // disabled button.
  test("saving with the keyboard keeps the focus in Settings", async ({
    page,
    data,
  }) => {
    await page.goto("/settings/profile");
    const name = page.getByLabel("Display name");
    await expect(name).not.toHaveValue("");
    await name.fill(data.label("Saved with the keyboard"));

    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route("**/api/v1/users/me", async (route) => {
      if (route.request().method() !== "GET") await held;
      await route.continue();
    });
    await page.getByRole("button", { name: "Save changes" }).focus();
    await page.keyboard.press("Enter");
    const saving = page.getByRole("button", { name: "Saving…" });
    await expect(saving).toBeDisabled();
    await expect(saving).toBeFocused();

    answer();
    await expect(saving).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Settings" }).locator(":focus"),
    ).toHaveCount(1);
  });

  test("changing the display name persists across a reload", async ({
    page,
    data,
  }) => {
    const displayName = data.label("Updated display name");

    await page.goto("/settings/profile");
    const name = page.getByLabel("Display name");
    await name.fill(displayName);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === "/api/v1/users/me",
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    await saved;

    await expect(name).toHaveValue(displayName);

    await page.reload();

    await expect(page.getByLabel("Display name")).toHaveValue(displayName);
  });

  test("switching the theme to dark applies it and survives a reload", async ({
    page,
  }) => {
    await page.goto("/timeline");

    const darkTheme = page.getByRole("button", { name: "Dark theme" });
    await darkTheme.click();

    await expect(darkTheme).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);

    await page.reload();

    await expect(
      page.getByRole("button", { name: "Dark theme" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/dark/);
  });

  test("changing the password rejects the old password and restores the worker credential", async ({
    page,
    journivUser,
  }) => {
    const changedPassword = "E2e-Changed-Password-1";
    let passwordChanged = false;
    const changePassword = async (
      currentPassword: string,
      newPassword: string,
    ) => {
      await page.getByLabel("Current password").fill(currentPassword);
      await page.getByLabel("New password", { exact: true }).fill(newPassword);
      await page.getByLabel("Confirm new password").fill(newPassword);
      await page.getByRole("button", { name: "Change password" }).click();
      await expect(
        page.getByText("Your password has been changed."),
      ).toBeVisible();
    };

    try {
      await page.goto("/settings/security");
      await changePassword(journivUser.password, changedPassword);
      passwordChanged = true;

      await page.goto("/login");
      await page.getByLabel("Email").fill(journivUser.email);
      await page
        .getByLabel("Password", { exact: true })
        .fill(journivUser.password);
      await page.getByRole("button", { name: "Sign in" }).click();

      await expect(page.getByRole("alert")).toHaveText(
        "Sign in failed. Check your email and password.",
      );

      await page.getByLabel("Password", { exact: true }).fill(changedPassword);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/timeline");

      await page.goto("/settings/security");
      await changePassword(changedPassword, journivUser.password);
      passwordChanged = false;
    } finally {
      if (passwordChanged) {
        await page.goto("/login");
        await page.getByLabel("Email").fill(journivUser.email);
        await page
          .getByLabel("Password", { exact: true })
          .fill(changedPassword);
        await page.getByRole("button", { name: "Sign in" }).click();
        await expect(page).toHaveURL((url) => url.pathname === "/timeline");

        await page.goto("/settings/security");
        await changePassword(changedPassword, journivUser.password);
      }
      // Changing the password ends every other session, so the next test in
      // this worker needs the cookie this page was just given.
      const cookies = await page.context().cookies();
      const refresh = cookies.find((c) => c.name === REFRESH_COOKIE_NAME);
      if (refresh) journivUser.refreshToken = refresh.value;
    }
  });
});
