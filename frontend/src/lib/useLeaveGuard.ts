import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import { sessionStore } from "../api/auth/session";

/** A navigation that was held back so the person can be asked about it. */
export type LeaveAttempt = {
  /** Makes the same navigation again, this time without asking. */
  proceed: () => void;
};

/** How long to wait for the browser to undo a Back it already made. */
const RESTORE_TIMEOUT_MS = 500;

/**
 * Holds back a navigation until the person has answered a dialog.
 *
 * `window.confirm` could answer while the navigation waited. A dialog of the
 * app's own cannot, so the navigation is refused at once and made again if the
 * answer is to leave. Refusing at once matters for Back: by the time a page
 * hears of it the browser already shows the previous address, and it must not
 * stay there while a dialog is open. For the same reason `onAttempt` runs only
 * after the browser has returned to this page's address, so nothing the caller
 * does can write to the wrong history entry.
 *
 * Works for links, the browser's Back and Forward, a swipe back, and Android's
 * Back button, which all arrive as history navigations.
 */
export function useLeaveGuard({
  shouldAsk,
  onAttempt,
  enableBeforeUnload,
  unsaved = enableBeforeUnload,
}: {
  /** Asked for every navigation, with the paths it goes from and to. */
  shouldAsk: (paths: { from: string; to: string }) => boolean;
  onAttempt: (attempt: LeaveAttempt) => void;
  /** Whether a reload or closed tab shows the browser's own warning. */
  enableBeforeUnload: boolean;
  /** Whether there is something to ask about, where that differs. */
  unsaved?: boolean;
}) {
  const { history } = useRouter();
  const latest = useRef({ shouldAsk, onAttempt, enableBeforeUnload });
  latest.current = { shouldAsk, onAttempt, enableBeforeUnload };

  // The iPhone app shows the page behind while the finger drags it into view, so
  // it must know beforehand that this page may not let go (backSwipe.ts).
  useEffect(() => {
    if (!unsaved) return;
    const { dataset } = document.documentElement;
    dataset.unsaved = "true";
    return () => {
      delete dataset.unsaved;
    };
  }, [unsaved]);

  /** The router re-evaluates the current page after a refused Back; a second
   *  attempt before that settles replaces the first. */
  const pending = useRef(0);
  const announce = useCallback(
    (attempt: LeaveAttempt, afterRestore: boolean) => {
      const id = ++pending.current;
      const run = () => {
        if (id !== pending.current) return;
        pending.current += 1;
        latest.current.onAttempt(attempt);
      };
      if (!afterRestore) {
        run();
        return;
      }
      window.addEventListener("popstate", run, { once: true });
      window.setTimeout(run, RESTORE_TIMEOUT_MS);
    },
    [],
  );

  useEffect(() => {
    const unblock = history.block({
      enableBeforeUnload: () => latest.current.enableBeforeUnload,
      blockerFn: ({ currentLocation, nextLocation, action }) => {
        const paths = {
          from: currentLocation.pathname,
          to: nextLocation.pathname,
        };
        // Signed out: the app is on its way to the sign-in page, and there is
        // nothing to decide that could keep it here.
        if (sessionStore.getUserId() === undefined) return false;
        if (!latest.current.shouldAsk(paths)) return false;
        if (action === "PUSH" || action === "REPLACE") {
          const { href, state } = nextLocation;
          const proceed = () =>
            action === "PUSH"
              ? history.push(href, state, { ignoreBlocker: true })
              : history.replace(href, state, { ignoreBlocker: true });
          announce({ proceed }, false);
        } else {
          const steps =
            nextLocation.state.__TSR_index - currentLocation.state.__TSR_index;
          announce(
            { proceed: () => history.go(steps, { ignoreBlocker: true }) },
            true,
          );
        }
        return true;
      },
    });
    return () => {
      pending.current += 1;
      unblock();
    };
  }, [announce, history]);
}
