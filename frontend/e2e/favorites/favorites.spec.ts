import { getJournalApiV1JournalsJournalIdGet } from "@/api/generated";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

test.describe("favorites", () => {
  test.describe.configure({ mode: "serial" });

  test("stars an entry, persists on /favorites across reload, navigates back to Reader, and unstars without deleting or favoriting the journal", async ({
    page,
    api,
    data,
  }) => {
    const journal = await data.journal();
    const starredTitle = data.label("Starred entry");
    const unstarredTitle = data.label("Regular entry");
    const starred = await data.moment({
      journalId: journal.id,
      title: starredTitle,
    });
    await data.moment({ journalId: journal.id, title: unstarredTitle });

    await page.goto("/favorites");
    const favorites = page.getByRole("main", { name: "Favorites" });
    await expect(
      favorites.getByRole("heading", { name: "Favorites" }),
    ).toBeVisible();
    await expect(favorites.getByText("No favorites yet")).toBeVisible();

    await page.goto(`/timeline/${starred.id}`);
    await page.getByRole("button", { name: "Add to favorites" }).click();
    const removeButton = page.getByRole("button", {
      name: "Remove from favorites",
    });
    await expect(removeButton).toBeVisible();
    await expect(removeButton).toHaveAttribute("aria-pressed", "true");

    const sidebar = page.getByRole("complementary", {
      name: "Primary navigation",
    });
    await sidebar.getByRole("link", { name: "Favorites", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/favorites");
    await expect(
      favorites.getByRole("link", { name: starredTitle }),
    ).toBeVisible();
    await expect(
      favorites.getByRole("link", { name: unstarredTitle }),
    ).toHaveCount(0);

    await page.reload();
    await expect(
      favorites.getByRole("link", { name: starredTitle }),
    ).toBeVisible();
    await expect(
      favorites.getByRole("link", { name: unstarredTitle }),
    ).toHaveCount(0);

    await favorites.getByRole("link", { name: starredTitle }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `/timeline/${starred.id}`,
    );
    await expect(
      page.getByRole("heading", { name: starredTitle }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Remove from favorites" }),
    ).toHaveAttribute("aria-pressed", "true");

    await sidebar.getByRole("link", { name: "Favorites", exact: true }).click();
    await favorites
      .getByRole("button", { name: `Remove from favorites: ${starredTitle}` })
      .click();
    await expect(
      favorites.getByRole("link", { name: starredTitle }),
    ).toHaveCount(0);
    await expect(favorites.getByText("No favorites yet")).toBeVisible();

    await page.goto(`/timeline/${starred.id}`);
    await expect(
      page.getByRole("heading", { name: starredTitle }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add to favorites" }),
    ).toHaveAttribute("aria-pressed", "false");

    const journalResult = await getJournalApiV1JournalsJournalIdGet({
      client: api,
      path: { journal_id: journal.id },
    });
    expect(journalResult.error).toBeUndefined();
    expect(journalResult.data?.is_favorite).toBe(false);
  });

  test("mobile drawer navigates to Favorites without horizontal overflow", async ({
    page,
    data,
  }) => {
    await page.setViewportSize(VIEWPORTS.mobile);
    const journal = await data.journal();
    const title = data.label("Mobile favorite");
    const moment = await data.moment({ journalId: journal.id, title });

    await page.goto(`/timeline/${moment.id}`);
    await page.getByRole("button", { name: "Add to favorites" }).click();
    await expect(
      page.getByRole("button", { name: "Remove from favorites" }),
    ).toHaveAttribute("aria-pressed", "true");

    await page.goto("/timeline");
    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Journiv navigation" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "Favorites", exact: true }).click();

    await expect(page).toHaveURL((url) => url.pathname === "/favorites");
    const favorites = page.getByRole("main", { name: "Favorites" });
    await expect(favorites.getByRole("link", { name: title })).toBeVisible();

    const lightOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth &&
        document.body.scrollWidth <= window.innerWidth,
    );
    expect(lightOverflow).toBe(true);

    await page.evaluate(() => document.documentElement.classList.add("dark"));
    const darkOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth &&
        document.body.scrollWidth <= window.innerWidth,
    );
    expect(darkOverflow).toBe(true);

    await favorites
      .getByRole("button", { name: `Remove from favorites: ${title}` })
      .click();
    await expect(favorites.getByText("No favorites yet")).toBeVisible();
  });
});
