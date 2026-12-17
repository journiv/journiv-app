import { i18n, type Messages } from "@lingui/core";
import { useSyncExternalStore } from "react";
// English is bundled with the app, compiled like any other catalog. It's
// active from the start, so the interface can always render, and a missing
// or failed catalog falls back to it with placeholders and plurals intact.
// Production builds have no runtime message compiler, so the English text
// kept in the code alone would show raw ICU syntax.
import { messages as englishMessages } from "../../locales/en.po";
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

// Every other language is its own chunk, downloaded when chosen. The
// development-only catalogs aren't part of production builds.
const catalogs: Record<string, () => Promise<{ messages: Messages }>> =
  import.meta.env.DEV
    ? import.meta.glob<{ messages: Messages }>([
        "../../locales/*.po",
        "!../../locales/en.po",
      ])
    : import.meta.glob<{ messages: Messages }>([
        "../../locales/*.po",
        "!../../locales/en.po",
        "!../../locales/pseudo.po",
        // Development only until every screen is marked (languages.ts).
        // Remove this line when German is offered.
        "!../../locales/de.po",
      ]);

/** Codes with a catalog in this build, English included. */
export function catalogCodes(): string[] {
  const codes = Object.keys(catalogs).map((path) =>
    path.replace(/^.*\/(.+)\.po$/, "$1"),
  );
  return [SOURCE_LANGUAGE, ...codes];
}

function storage(): Partial<Storage> {
  return window.localStorage as Partial<Storage>;
}

function applyLanguage(code: string, messages: Messages) {
  i18n.loadAndActivate({ locale: code, messages });
  document.documentElement.lang = code === "pseudo" ? SOURCE_LANGUAGE : code;
}

/**
 * The locale for dates and numbers (`Intl`, `toLocaleString`). In English it
 * is the browser's own (undefined), so an en-GB browser keeps its day-month
 * order; in any other language it is that language, matching the text.
 */
export function formatLocale(): string | undefined {
  const active = i18n.locale;
  return active === SOURCE_LANGUAGE || active === "pseudo" ? undefined : active;
}

/**
 * A number in the same locale as dates: the browser's own in English (so a
 * de-DE browser keeps "1.234"), otherwise the interface language. Use it for
 * counts that can reach the thousands; Lingui's `#` always uses the interface
 * language.
 */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(formatLocale()).format(value);
}

/** Makes English active at once. Call before first render. */
export function activateEnglish(): void {
  applyLanguage(SOURCE_LANGUAGE, englishMessages);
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

// Each switch takes a ticket. A slower, older load that finishes after a
// newer one must not replace it.
let latestRequest = 0;

/**
 * Loads a language's catalog and switches the interface to it. Resolves to
 * false when a newer switch replaced this one before it finished. Rejects
 * when the catalog can't be loaded; the active language then stays as it was.
 */
export async function activateLanguage(code: string): Promise<boolean> {
  const request = ++latestRequest;
  if (code === SOURCE_LANGUAGE) {
    activateEnglish();
    return true;
  }
  const load = catalogs[`../../locales/${code}.po`];
  if (!load) throw new Error(`No catalog for ${code}`);
  const { messages } = await load();
  if (request !== latestRequest) return false;
  applyLanguage(code, messages);
  return true;
}

// The choice that last loaded (what Settings shows), kept here rather than
// in the picker, so a picker that mounts while a switch is still loading
// sees its result when it lands.
// Null until a switch or the startup load confirms one. Until then the
// saved choice counts only if it's what's actually showing; otherwise the
// active language does (English after a failed or slow startup load).
let confirmedChoice: string | null = null;
const choiceListeners = new Set<() => void>();

function confirmChoice(choice: string) {
  confirmedChoice = choice;
  for (const listener of choiceListeners) listener();
}

function getConfirmedChoice(): string {
  if (confirmedChoice !== null) return confirmedChoice;
  const saved = readLanguageChoice();
  return resolveLanguage(saved) === i18n.locale ? saved : i18n.locale;
}

function subscribeToChoice(listener: () => void): () => void {
  choiceListeners.add(listener);
  return () => choiceListeners.delete(listener);
}

/** The choice that last loaded ("" = the browser's languages). */
export function useLanguageChoice(): string {
  return useSyncExternalStore(subscribeToChoice, getConfirmedChoice);
}

/**
 * Switches to a choice ("" goes back to the browser's languages) and, once
 * that worked, stores it. Resolves to false when a newer switch replaced this
 * one. A failed load stores nothing and rejects. Components re-render through
 * I18nProvider; no reload is needed.
 */
export async function setLanguageChoice(choice: string): Promise<boolean> {
  const applied = await activateLanguage(resolveLanguage(choice));
  if (!applied) return false;
  confirmChoice(choice);
  // The language is already active. If the browser refuses to save it (full
  // or blocked storage), it lasts until the next launch; that's no reason to
  // report the switch as failed.
  try {
    const store = storage();
    if (!choice && typeof store.removeItem === "function")
      store.removeItem(storageKey);
    else if (choice && typeof store.setItem === "function")
      store.setItem(storageKey, choice);
  } catch {
    // Not saved; see above.
  }
  return true;
}

/**
 * Loads the chosen language at startup, waiting at most `maxWaitMs`. A slow
 * catalog must not hold back the app: past that, it starts in English and
 * the language switches in when its catalog arrives. A failed load leaves
 * English.
 */
export function activateStartupLanguage(maxWaitMs = 1500): Promise<void> {
  const saved = readLanguageChoice();
  const code = resolveLanguage(saved);
  if (code === SOURCE_LANGUAGE) return Promise.resolve();
  // Settings learns the result even when it lands after the app started.
  const loading = activateLanguage(code).then(
    (applied) => {
      if (applied) confirmChoice(saved);
    },
    () => undefined,
  );
  const timeout = new Promise<void>((resolve) => {
    setTimeout(resolve, maxWaitMs);
  });
  return Promise.race([loading, timeout]);
}

export { i18n };
