import { nativePlatform } from "./env";

/** What iOS uses for body text until someone changes the text size. */
const DEFAULT_BODY_SIZE = 17;
/** iOS goes up to 3.1. Everything here grows with the text, spacing included,
 *  so beyond this a small phone has room for only a few words per line. */
export const LARGEST_TEXT = 1.5;
/** The smallest size iOS offers. */
export const SMALLEST_TEXT = 14 / DEFAULT_BODY_SIZE;

/** The page's root font size for the size of iOS's own body text. */
export function rootFontSize(bodySize: number): string {
  const scale = bodySize / DEFAULT_BODY_SIZE;
  if (!Number.isFinite(scale) || scale <= 0) return "";
  const allowed = Math.min(LARGEST_TEXT, Math.max(SMALLEST_TEXT, scale));
  return allowed === 1 ? "" : `${Number((allowed * 100).toFixed(2))}%`;
}

/**
 * Makes the iPhone app follow the phone's text size, also when it changes while
 * the app is open. Android's web view does this by itself, and in a browser the
 * browser's own setting applies.
 *
 * `-apple-system-body` is the only font whose size a page gets from that
 * setting. It can't go on `<html>`: it is 17px by default, not 16.
 */
export function followTextSize() {
  if (nativePlatform() !== "ios") return;
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:absolute;visibility:hidden;pointer-events:none;font:-apple-system-body;width:1em;height:1em";
  document.body.append(probe);

  // With small text, iOS would zoom the page in whenever a field gets the
  // focus. The shell has no pinch to zoom out again.
  const viewport = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  );
  if (viewport) viewport.content += ", maximum-scale=1";

  const root = document.documentElement;
  const update = () => {
    const bodySize = Number.parseFloat(getComputedStyle(probe).fontSize);
    root.style.fontSize = rootFontSize(bodySize);
  };
  update();
  new ResizeObserver(update).observe(probe);
}
