import { i18n, type Messages } from "@lingui/core";
import { useLingui } from "@lingui/react";
import {
  availableLanguages,
  matchLanguage,
  SOURCE_LANGUAGE,
} from "./languages";

/**
 * The interface language is a per-device choice, like the sidebar theme
 * control: it's stored in this browser, not on the account. With no stored
 * choice the browser's languages decide (docs/architecture/i18n.md).
 */
const storageKey = "journiv.language";

// Vite turns each catalog into its own chunk, so only the active language is
// downloaded. The Lingui plugin compiles the .po file on import.
const catalogs = import.meta.glob<{ messages: Messages }>("../../locales/*.po");

function catalogLoader(code: string) {
  return catalogs[`../../locales/${code}.po`];
}

function storage(): Partial<Storage> {
  return window.localStorage as Partial<Storage>;
}

/** The stored choice, or "" when the browser's languages decide. */
export function readLanguageChoice(): string {
  const store = storage();
  const value =
    typeof store.getItem === "function" ? store.getItem(storageKey) : null;
  const offered = availableLanguages().map((language) => language.code);
  return value && offered.includes(value) ? value : "";
}

export function resolveLanguage(choice: string = readLanguageChoice()): string {
  if (choice) return choice;
  const preferred =
    typeof navigator === "undefined"
      ? []
      : navigator.languages?.length
        ? navigator.languages
        : [navigator.language];
  return matchLanguage(preferred);
}

/** Loads a language's catalog and switches the interface to it. */
export async function activateLanguage(code: string): Promise<void> {
  const load = catalogLoader(code) ?? catalogLoader(SOURCE_LANGUAGE);
  if (!load) throw new Error(`No catalog for ${code}`);
  const { messages } = await load();
  i18n.loadAndActivate({ locale: code, messages });
  document.documentElement.lang = code === "pseudo" ? SOURCE_LANGUAGE : code;
}

/**
 * Stores the choice ("" goes back to the browser's languages) and switches
 * to it. Components re-render through I18nProvider; no reload is needed.
 */
export async function setLanguageChoice(choice: string): Promise<void> {
  const store = storage();
  if (!choice && typeof store.removeItem === "function")
    store.removeItem(storageKey);
  else if (choice && typeof store.setItem === "function")
    store.setItem(storageKey, choice);
  await activateLanguage(resolveLanguage(choice));
}

/** The active language code, re-rendering when it changes. */
export function useActiveLanguage(): string {
  return useLingui().i18n.locale;
}

export { i18n };
