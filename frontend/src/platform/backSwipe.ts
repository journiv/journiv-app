import { isRoutedDialog, topmostOverlay } from "./backButton";

/** Where the iPhone app listens (BridgeViewController.swift). */
type SwipeHandler = { postMessage: (allowed: boolean) => void };

function swipeHandler(): SwipeHandler | undefined {
  return (
    window as {
      webkit?: { messageHandlers?: { journivBackSwipe?: SwipeHandler } };
    }
  ).webkit?.messageHandlers?.journivBackSwipe;
}

/**
 * Lets the iPhone app go back with a swipe from the left edge. The web view does
 * the swipe itself: the page follows the finger with the one behind it in view.
 * It can only be allowed or not, and has to know before the finger moves, so
 * this keeps it told. It is not allowed on top of a dialog or the photo viewer,
 * nor on a page that would first ask about unsaved changes.
 *
 * `canGoBack` answers for the page itself; `onPageChange` calls back whenever
 * that may have changed. Does nothing where nobody listens.
 */
export function followBackSwipe({
  canGoBack,
  onPageChange,
}: {
  canGoBack: () => boolean;
  onPageChange: (listener: () => void) => unknown;
}) {
  const handler = swipeHandler();
  if (!handler) return;
  let last: boolean | undefined;
  const update = () => {
    const overlay = topmostOverlay();
    const allowed =
      canGoBack() &&
      !document.documentElement.dataset.unsaved &&
      (!overlay || isRoutedDialog(overlay));
    if (allowed === last) return;
    last = allowed;
    handler.postMessage(allowed);
  };
  onPageChange(update);
  const observer = new MutationObserver(update);
  // Everything that opens on top of the page is a child of <body>.
  observer.observe(document.body, { childList: true });
  observer.observe(document.documentElement, {
    attributeFilter: ["data-unsaved"],
  });
  update();
}
