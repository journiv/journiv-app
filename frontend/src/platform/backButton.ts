/** Everything that opens on top of a page and closes with Escape. */
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Settings is a dialog made of pages with addresses of their own. */
const ROUTED_DIALOG = "jv-settings-popup";

/** What is open on top of the page on screen, if anything. */
export function topmostOverlay(): Element | undefined {
  return [...document.querySelectorAll(OVERLAYS)].at(-1);
}

export function isRoutedDialog(overlay: Element): boolean {
  return overlay.classList.contains(ROUTED_DIALOG);
}

/** The app's own idea of going back. True when it went somewhere, false when
 *  there is nowhere left but out, undefined when it has none. */
type InAppBack = () => boolean | undefined;
let inAppBack: InAppBack = () => undefined;

/** The router starts after the platform does, so it announces itself here. */
export function setInAppBack(goBack: InAppBack) {
  inAppBack = goBack;
}

/** Pages with nothing of the app behind them. History can still hold the ones
 *  passed on the way in, which would lead straight back here. */
function isFirstPage({ pathname, search }: Location): boolean {
  if (pathname === "/login") return true;
  // The router writes an empty search as `?q=`.
  const filtered = [...new URLSearchParams(search).values()].some(Boolean);
  return pathname === "/timeline" && !filtered;
}

/** Asks the topmost overlay to close, the way a keyboard does. It may refuse,
 *  for instance while it is saving. */
function closeOverlay(overlay: Element) {
  const focused = document.activeElement;
  const target = focused && overlay.contains(focused) ? focused : overlay;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** Android's back button and back gesture: closes what is open, then goes back,
 *  then leaves the app without ending it. The editor still asks about unsaved
 *  changes, as going back in a browser does. */
export async function handleBackButton() {
  const { App } = await import("./nativePlugins");
  await App.addListener("backButton", ({ canGoBack }) => {
    const overlay = topmostOverlay();
    if (overlay && !isRoutedDialog(overlay)) {
      closeOverlay(overlay);
      return;
    }
    const wentBack = inAppBack();
    if (wentBack === false) void App.minimizeApp();
    if (wentBack !== undefined) return;
    if (overlay) closeOverlay(overlay);
    else if (canGoBack && !isFirstPage(window.location)) window.history.back();
    else void App.minimizeApp();
  });
}
