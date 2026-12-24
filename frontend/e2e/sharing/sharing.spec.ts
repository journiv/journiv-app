import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";

/** Opens the sharing panel of a journal from the journal list. */
async function openSharing(page: Page, title: string) {
  await page.goto("/journals");
  await page
    .getByRole("region", { name: "Journals" })
    .getByRole("button", { name: `Actions for ${title}` })
    .click();
  await page.getByRole("menuitem", { name: "Share…" }).click();
  return page.getByRole("dialog", { name: `Share “${title}”` });
}

async function invite(
  page: Page,
  title: string,
  person: { name: string; email: string },
  role?: "Viewer",
) {
  const dialog = await openSharing(page, title);
  if (role)
    await dialog
      .getByLabel("Role for new people")
      .selectOption({ label: role });
  await dialog.getByLabel("Search people by name or email").fill(person.email);
  await dialog.getByRole("button", { name: `Invite ${person.name}` }).click();
  await expect(dialog.getByText("Invited").first()).toBeVisible();
}

async function join(page: Page, title: string) {
  await page.goto("/journals");
  const invitations = page.getByRole("region", { name: "Invitations" });
  await expect(invitations.getByText(title)).toBeVisible();
  await invitations.getByRole("button", { name: "Review" }).click();
  const dialog = page.getByRole("dialog", { name: `Join “${title}”?` });
  await dialog.getByRole("button", { name: "Join journal" }).click();
  // The open dialog hides the page behind it, invitations included, so its
  // closing is what shows the request has finished.
  await expect(dialog).toHaveCount(0);
  await expect(invitations).toHaveCount(0);
}

test.describe("shared journals", () => {
  test("a writer joins, writes, and loses access when removed", async ({
    page,
    data,
    guest,
  }) => {
    const journal = await data.journal({ title: data.label("Family") });
    const ownerEntry = await data.moment({
      journalId: journal.id,
      title: data.label("From the owner"),
    });

    await invite(page, journal.title, guest.user);

    // Until they accept, the guest sees nothing of the journal.
    await guest.page.goto(`/timeline/${ownerEntry.id}`);
    await expect(
      guest.page.getByRole("heading", { name: data.label("From the owner") }),
    ).toHaveCount(0);

    await join(guest.page, journal.title);
    await guest.page.goto(`/timeline/${ownerEntry.id}`);
    await expect(
      guest.page.getByRole("heading", { name: data.label("From the owner") }),
    ).toBeVisible();
    await expect(
      guest.page.getByRole("button", { name: "Edit", exact: true }),
    ).toHaveCount(0);

    const guestTitle = data.label("From the guest");
    await guest.page.goto(`/journals/${journal.id}/new`);
    await guest.page.getByLabel("Entry title").fill(guestTitle);
    await guest.page.getByRole("textbox", { name: "Entry body" }).click();
    await guest.page.keyboard.type("Written together");
    const created = guest.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/v1/moments",
    );
    await guest.page.getByRole("button", { name: "Done", exact: true }).click();
    const guestMoment = (await (await created).json()) as { id: string };

    await page.goto(`/timeline/${guestMoment.id}`);
    await expect(page.getByRole("heading", { name: guestTitle })).toBeVisible();
    await expect(page.getByText(guest.user.name).first()).toBeVisible();

    const dialog = await openSharing(page, journal.title);
    await dialog
      .getByRole("button", { name: `Actions for ${guest.user.name}` })
      .click();
    await page.getByRole("menuitem", { name: "Remove from journal…" }).click();
    await page
      .getByRole("alertdialog", { name: `Remove ${guest.user.name}?` })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(
      dialog.getByRole("button", { name: `Actions for ${guest.user.name}` }),
    ).toHaveCount(0);

    // Their entry stays with the owner; the guest can open neither.
    await page.goto(`/timeline/${guestMoment.id}`);
    await expect(page.getByRole("heading", { name: guestTitle })).toBeVisible();
    await guest.page.goto("/journals");
    await expect(
      guest.page.getByRole("region", { name: "Journals" }),
    ).toBeVisible();
    await expect(
      guest.page.getByText(journal.title, { exact: true }),
    ).toHaveCount(0);
    for (const id of [ownerEntry.id, guestMoment.id]) {
      const refused = guest.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/moments/${id}`,
      );
      await guest.page.goto(`/timeline/${id}`);
      expect((await refused).status()).toBe(404);
    }
  });

  test("a viewer reads but can't write", async ({ page, data, guest }) => {
    const journal = await data.journal({ title: data.label("Read along") });
    const title = data.label("For reading");
    const moment = await data.moment({ journalId: journal.id, title });

    await invite(page, journal.title, guest.user, "Viewer");
    await join(guest.page, journal.title);

    await guest.page.goto(`/journals/${journal.id}`);
    await expect(
      guest.page.getByRole("link", { name: title }).first(),
    ).toBeVisible();
    await guest.page.goto(`/timeline/${moment.id}`);
    await expect(
      guest.page.getByRole("heading", { name: title }),
    ).toBeVisible();
    await expect(
      guest.page.getByRole("button", { name: "Edit", exact: true }),
    ).toHaveCount(0);
  });
});
