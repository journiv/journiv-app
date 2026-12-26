import type { Locator, Page } from "@playwright/test";

/** One real finger, which Playwright only offers as a tap. Needs `hasTouch`. */
export async function finger(page: Page) {
  const session = await page.context().newCDPSession(page);
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd",
    at?: { x: number; y: number },
  ) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at ? [at] : [],
    });
  let at = { x: 0, y: 0 };
  return {
    async down(target: Locator) {
      const box = await target.boundingBox();
      if (!box) throw new Error("Nothing on screen to touch");
      at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await send("touchStart", at);
    },
    /** In small steps, as a finger moves. */
    async move(by: { x?: number; y?: number }, steps = 8) {
      for (let step = 0; step < steps; step++) {
        at = {
          x: at.x + (by.x ?? 0) / steps,
          y: at.y + (by.y ?? 0) / steps,
        };
        await send("touchMove", at);
      }
    },
    up: () => send("touchEnd"),
  };
}
