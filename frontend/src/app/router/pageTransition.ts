import type { AnyRouter, ParsedLocation } from "@tanstack/react-router";

/**
 * Search params that switch the screen rather than refine it: the
 * Timeline / Calendar / Media list mode, and the Map / Places tab.
 */
const SCREEN_PARAMS = ["view", "tab"] as const;

/**
 * True when a navigation arrives on another screen. A refinement of the same
 * screen (a filter, a search term, the map camera, an open reading panel)
 * is not a page change and must not animate: it would freeze the page under a
 * snapshot while the user types or pans.
 */
export function isPageChange(
  from: Pick<ParsedLocation, "pathname" | "search"> | undefined,
  to: Pick<ParsedLocation, "pathname" | "search">,
): boolean {
  if (!from) return false;
  if (from.pathname !== to.pathname) return true;
  const before = from.search as Record<string, unknown>;
  const after = to.search as Record<string, unknown>;
  return SCREEN_PARAMS.some((key) => before[key] !== after[key]);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Cross-fade between screens with the View Transitions API: the old screen
 * stays visible while the new one fades in, so a page change never shows a
 * blank frame (DESIGN.md "Icons, motion, and accessibility").
 *
 * The router's own `defaultViewTransition` would animate every navigation in
 * browsers without view transition types, map camera writes and search
 * keystrokes included, so the router's hook is replaced with one that decides
 * per navigation. Browsers without the API, and reduced motion, swap at once.
 */
export function crossFadePageChanges(router: AnyRouter): void {
  router.startViewTransition = (update: () => Promise<void>) => {
    const from = router.state.resolvedLocation;
    const to = router.latestLocation;
    if (
      typeof document === "undefined" ||
      typeof document.startViewTransition !== "function" ||
      prefersReducedMotion() ||
      !isPageChange(from, to)
    ) {
      return update();
    }
    return document.startViewTransition(update).updateCallbackDone;
  };
}
