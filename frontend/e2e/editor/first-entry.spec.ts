import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

test.describe("starting to write, and saving without a connection", () => {
  test.use({ viewport: VIEWPORTS.mobile });

  test("someone without a journal creates one and lands in the text", async ({
    page,
    data,
  }) => {
    // The account is shared by the tests of a worker, so "no journal yet" is
    // the server's answer until this test creates one.
    let created: { url: string; authorization: string } | undefined;
    await page.route(/\/api\/v1\/journals\/?(\?.*)?$/, async (route) => {
      const request = route.request();
      if (request.method() === "GET" && !created)
        return route.fulfill({ json: [] });
      const response = await route.fetch();
      if (request.method() === "POST")
        created = {
          url: `/api/v1/journals/${(await response.json()).id}`,
          authorization: request.headers().authorization,
        };
      return route.fulfill({ response });
    });

    try {
      await page.goto("/timeline/new");
      const sheet = page.getByRole("dialog", {
        name: "Create your first journal",
      });
      await sheet.getByLabel("Title").fill(data.label("First journal"));
      await sheet.getByRole("button", { name: "Create journal" }).click();

      await expect(sheet).toBeHidden();
      const editor = page.getByRole("textbox", { name: "Entry body" });
      await expect(editor).toBeFocused();
      await page.keyboard.type("Straight back to writing");
      await expect(editor).toHaveText("Straight back to writing");
    } finally {
      if (created)
        await page.request.delete(created.url, {
          headers: { authorization: created.authorization },
        });
    }
  });

  test("an entry saved without a connection is kept and can be saved again", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Written on the ferry");
    let reachable = false;
    await page.route("**/api/v1/moments", (route) =>
      route.request().method() === "POST" && !reachable
        ? route.abort()
        : route.continue(),
    );

    await page.goto(`/journals/${journal.id}/new`);
    await page.getByLabel("Entry title").fill(title);
    await page.getByRole("textbox", { name: "Entry body" }).click();
    await page.keyboard.type("No signal out here");
    await page.getByRole("button", { name: "Done", exact: true }).click();

    await expect(
      page.getByText("Your entry is saved on this device."),
    ).toBeVisible();
    await expect(page.getByLabel("Entry title")).toHaveValue(title);

    reachable = true;
    await page.getByRole("button", { name: "Save again" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(
      page.getByLabel("Entry content").getByText("No signal out here"),
    ).toBeVisible();
  });
});
