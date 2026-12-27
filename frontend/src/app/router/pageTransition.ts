import type {
  AnyRouter,
  ParsedLocation,
  RouterHistory,
} from "@tanstack/react-router";

type HistoryAction = Parameters<
  Parameters<RouterHistory["subscribe"]>[0]
>[0]["action"]["type"];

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
 *
 * Back and Forward swap at once too. A view transition holds the update for
 * a frame while the old screen is captured, and a key pressed in that frame
 * reaches the old screen: Escape on a deep-linked media viewer was lost this
 * way. Browsers also animate a back swipe themselves. Switching tabs on a phone
 * is instant too, as it is in the phone's own apps.
 */
export function crossFadePageChanges(router: AnyRouter): void {
  let lastAction: HistoryAction = "PUSH";
  (router.history as RouterHistory).subscribe(({ action }) => {
    lastAction = action.type;
  });
  router.startViewTransition = (update: () => Promise<void>) => {
    const from = router.state.resolvedLocation;
    const to = router.latestLocation;
    if (
      typeof document === "undefined" ||
      typeof document.startViewTransition !== "function" ||
      prefersReducedMotion() ||
      (lastAction !== "PUSH" && lastAction !== "REPLACE") ||
      to.state?.tabSwitch ||
      !isPageChange(from, to)
    ) {
      return update();
    }
    return document.startViewTransition(update).updateCallbackDone;
  };
}
