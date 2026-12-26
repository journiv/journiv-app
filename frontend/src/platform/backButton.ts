/** Everything that opens on top of a page and closes with Escape. */
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Pages with nothing of the app behind them. History can still hold the ones
 *  passed on the way in, which would lead straight back here. */
function isFirstPage({ pathname, search }: Location): boolean {
  if (pathname === "/login") return true;
  // The router writes an empty search as `?q=`.
  const filtered = [...new URLSearchParams(search).values()].some(Boolean);
  return pathname === "/timeline" && !filtered;
}

/** Asks the topmost overlay to close, the way a keyboard does. It may refuse,
 *  for instance while it is saving. False when none is open. */
function closeOverlay(): boolean {
  const overlay = [...document.querySelectorAll(OVERLAYS)].at(-1);
  if (!overlay) return false;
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
  return true;
}

/** Android's back button and back gesture: closes what is open, then goes back,
 *  then leaves the app without ending it. The editor still asks about unsaved
 *  changes, as going back in a browser does. */
export async function handleBackButton() {
  const { App } = await import("./nativePlugins");
  await App.addListener("backButton", ({ canGoBack }) => {
    if (closeOverlay()) return;
    if (canGoBack && !isFirstPage(window.location)) window.history.back();
    else void App.minimizeApp();
  });
}
