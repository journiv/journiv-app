import { expect, signIn, test } from "./support";

// Proves: the setting is the shell's, so it says what the shell did and not
// what was tapped.
test("app lock follows the phone's answer", async ({
  page,
  shell,
  data,
  journivUser,
}) => {
  await data.journal();
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
  await page.goto("/settings/security");
  const lock = page.getByRole("switch", { name: "Lock Journiv" });

  shell.appLock.isOwner = false;
  await lock.click();
  await expect(lock).toBeEnabled();
  await expect(lock).not.toBeChecked();
  expect(shell.appLock.enabled).toBe(false);

  shell.appLock.isOwner = true;
  await lock.click();
  await expect(lock).toBeChecked();
  await page.reload();
  await expect(lock).toBeChecked();
});
