import { useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";

const storageKey = "journiv.theme";

export function readTheme(): ThemeMode {
  const storage = window.localStorage as Partial<Storage>;
  const value =
    typeof storage.getItem === "function" ? storage.getItem(storageKey) : null;
  return value === "light" || value === "dark" ? value : "system";
}

export function applyTheme(mode: ThemeMode) {
  const resolved =
    mode === "system"
      ? typeof matchMedia === "function" &&
        matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : mode;
  // shadcn base-vega keys dark mode off the `.dark` class (see the
  // `@custom-variant dark` in index.css), not a data attribute.
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = mode;
}

export function setTheme(mode: ThemeMode) {
  const storage = window.localStorage as Partial<Storage>;
  if (mode === "system" && typeof storage.removeItem === "function")
    storage.removeItem(storageKey);
  else if (mode !== "system" && typeof storage.setItem === "function")
    storage.setItem(storageKey, mode);
  applyTheme(mode);
}

/** Keeps following the device while the app is open, on every page. */
export function followDeviceTheme() {
  if (typeof matchMedia !== "function") return;
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (readTheme() === "system") applyTheme("system");
  });
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readTheme);

  useEffect(() => applyTheme(mode), [mode]);

  return {
    mode,
    set: (next: ThemeMode) => {
      setTheme(next);
      setMode(next);
    },
  };
}
