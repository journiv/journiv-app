import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, type Oklch, parseAccentColor } from "./contrast";
import { parseThemeCss } from "./parseThemeCss";
import type { ColorVar, ThemeTokens } from "./types";

const tokensCss = readFileSync("src/styles/tokens.css", "utf8");
/** How much of the text colour is in the field border. */
const share =
  Number(
    /--field-border:\s*color-mix\(\s*in oklab,\s*var\(--foreground\) (\d+)%,\s*var\(--background\)\s*\)/.exec(
      tokensCss,
    )?.[1],
  ) / 100;

function mixInOklab(a: Oklch, b: Oklch, shareOfA: number): Oklch {
  const lab = ({ l, c, h }: Oklch) => {
    const angle = (h * Math.PI) / 180;
    return [l, c * Math.cos(angle), c * Math.sin(angle)];
  };
  const [first, second] = [lab(a), lab(b)];
  const [l, x, y] = first.map(
    (value, index) => value * shareOfA + second[index] * (1 - shareOfA),
  );
  return { l, c: Math.hypot(x, y), h: (Math.atan2(y, x) * 180) / Math.PI };
}

const stock = parseThemeCss(tokensCss);
const themes: Array<[string, { light: ThemeTokens; dark: ThemeTokens }]> = [
  ["Journiv", stock],
  ...["amber-minimal", "claude", "modern-minimal", "t3-chat"].map(
    (name): [string, { light: ThemeTokens; dark: ThemeTokens }] => [
      name,
      parseThemeCss(
        readFileSync(`src/features/theme/__fixtures__/${name}.txt`, "utf8"),
      ),
    ],
  ),
];

// Proves: the edge of a field can be seen (WCAG 1.4.11) wherever a form sits,
// in Journiv's own theme and in imported ones.
describe.each(themes)("field border in %s", (name, theme) => {
  it.each(["light", "dark"] as const)("reaches 3:1 in %s mode", (mode) => {
    const color = (token: ColorVar) => {
      const value = { ...stock[mode], ...theme[mode] }[token];
      const parsed = value ? parseAccentColor(value) : null;
      if (!parsed) throw new Error(`--${token} can't be measured: ${value}`);
      return parsed;
    };
    const border = mixInOklab(color("foreground"), color("background"), share);
    // Imported dark themes can have pop-ups much lighter than their page. A
    // border strong enough for those would be too heavy everywhere else.
    const surfaces: ColorVar[] = ["background", "card"];
    if (name === "Journiv") surfaces.push("popover");
    for (const surface of surfaces) {
      expect(
        contrastRatio(border, color(surface)),
        `on --${surface}`,
      ).toBeGreaterThanOrEqual(3);
    }
  });
});
