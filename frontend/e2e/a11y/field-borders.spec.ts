import type { Locator } from "@playwright/test";
import { expect, test } from "../fixtures/test";

/** Contrast of an element's border, or its fill if it has none, with the
 *  nearest surface behind it, as the browser paints them. */
function edgeContrast(control: Locator): Promise<number> {
  return control.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    const luminance = (color: string, on = "transparent") => {
      context.clearRect(0, 0, 1, 1);
      for (const layer of [on, color]) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
        (value) => {
          const channel = value / 255;
          return channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const clear = "rgba(0, 0, 0, 0)";
    let surface = "";
    for (let node = element.parentElement; node; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (color === clear || /\/ 0(\.\d+)?\)$/.test(color)) continue;
      surface = color;
      break;
    }
    const style = getComputedStyle(element);
    const edge =
      style.borderTopColor === clear
        ? style.backgroundColor
        : style.borderTopColor;
    const [low, high] = [luminance(surface), luminance(edge, surface)].sort(
      (a, b) => a - b,
    );
    return (high + 0.05) / (low + 0.05);
  });
}

// Proves: a field can be seen (WCAG 1.4.11), on the page of a phone and on the
// card of a wide screen, with the colours the browser really paints.
for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} mode`, () => {
    test.use({ session: "none", theme });

    for (const width of [390, 1440]) {
      test(`sign-in fields have a visible edge at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/login");
        const field = page.locator('[data-slot="input-group"]');
        await expect(field).toBeVisible();
        expect(await edgeContrast(field)).toBeGreaterThanOrEqual(3);
      });
    }
  });

  test.describe(`${theme} mode, signed in`, () => {
    test.use({ theme });

    test("switches and radio buttons that are off have a visible edge", async ({
      page,
    }) => {
      await page.goto("/settings/data/export");
      const off = page.locator(
        '[data-slot="switch"][data-unchecked], [data-slot="radio-group-item"][data-unchecked], [data-slot="checkbox"][data-unchecked]',
      );
      await expect(off.first()).toBeVisible();
      for (const control of await off.all())
        expect(await edgeContrast(control)).toBeGreaterThanOrEqual(3);
    });
  });
}
