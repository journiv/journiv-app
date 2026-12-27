import { matchesMediaQuery, useMediaQuery } from "./useMediaQuery";

/**
 * What "phone" means in Journiv (DESIGN.md, "Phones"): a narrow window, or a
 * phone on its side. The second half also asks for touch, so a short desktop
 * window keeps its sidebar. CSS that only phones get repeats this query.
 */
export const PHONE_QUERY =
  "(max-width: 600px), (max-width: 960px) and (max-height: 480px) and (pointer: coarse)";

/**
 * Whether this is a phone, where a tab bar replaces the side menu. For choosing
 * which navigation to mount, never for layout: that is CSS.
 */
export function usePhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}

export function isPhone(): boolean {
  return matchesMediaQuery(PHONE_QUERY);
}
