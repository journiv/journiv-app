import { useSyncExternalStore } from "react";

/**
 * The resolved light/dark state, reflecting exactly what `applyTheme` sets — the
 * `.dark` class on `<html>` — so it tracks an explicit theme choice *and* a
 * "system" preference change. Atlas uses it to pick the basemap style variant.
 */
function subscribe(onChange: () => void) {
  if (typeof document === "undefined") return () => undefined;
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  let media: MediaQueryList | undefined;
  if (typeof window.matchMedia === "function") {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", onChange);
  }
  return () => {
    observer.disconnect();
    media?.removeEventListener("change", onChange);
  };
}

const getSnapshot = () =>
  typeof document !== "undefined" &&
  document.documentElement.classList.contains("dark");

export function useIsDark(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
