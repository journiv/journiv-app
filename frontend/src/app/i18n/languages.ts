/**
 * Interface languages (docs/architecture/i18n.md). Each code here needs a
 * catalog at src/locales/<code>.po and an entry in lingui.config.ts `locales`.
 *
 * `name` is the language's own name, so people can find their language even
 * when the interface is in one they can't read.
 */
export type Language = {
  code: string;
  name: string;
  /** Development only: never offered in a production build. */
  devOnly?: boolean;
};

export const SOURCE_LANGUAGE = "en";

export const LANGUAGES: readonly Language[] = [
  { code: "en", name: "English" },
  { code: "pseudo", name: "Pseudo (marks untranslated text)", devOnly: true },
];

/** Languages offered in the picker for this build. */
export function availableLanguages(
  isDev: boolean = import.meta.env.DEV,
): Language[] {
  return LANGUAGES.filter((language) => isDev || !language.devOnly);
}

/**
 * The closest offered language for a list of BCP 47 tags in preference order
 * (`navigator.languages`): an exact match first, then the same base language
 * ("fr-CA" → "fr"), else English.
 */
export function matchLanguage(
  preferred: readonly string[],
  offered: readonly Language[] = availableLanguages(),
): string {
  const codes = offered.map((language) => language.code);
  for (const tag of preferred) {
    const lower = tag.toLowerCase();
    const exact = codes.find((code) => code.toLowerCase() === lower);
    if (exact) return exact;
    const base = lower.split("-")[0];
    const sameBase = codes.find((code) => code.toLowerCase() === base);
    if (sameBase) return sameBase;
  }
  return SOURCE_LANGUAGE;
}
