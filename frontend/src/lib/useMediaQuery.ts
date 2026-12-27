import { useCallback, useSyncExternalStore } from "react";

function mediaQueryList(query: string): MediaQueryList | undefined {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return undefined;
  }
  return window.matchMedia(query);
}

export function matchesMediaQuery(query: string): boolean {
  return mediaQueryList(query)?.matches ?? false;
}

/** Follows a media query. `false` where the browser can't answer (jsdom). Use
 *  one of the named hooks built on it: DESIGN.md says which widths exist. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const media = mediaQueryList(query);
      if (!media) return () => undefined;
      media.addEventListener("change", onStoreChange);
      return () => media.removeEventListener("change", onStoreChange);
    },
    [query],
  );
  // The snapshot is a boolean, so useSyncExternalStore's identity check is
  // stable even though matchMedia returns a fresh MediaQueryList each call.
  return useSyncExternalStore(
    subscribe,
    () => matchesMediaQuery(query),
    () => false,
  );
}
