import { useMediaQuery } from "./useMediaQuery";

/** DESIGN.md's compact boundary — at or below this width the app is one
 *  pane per screen, and an adaptive overlay presents as a Drawer. */
export const COMPACT_QUERY = "(max-width: 860px)";

/**
 * `true` at or below 860px — the compact / one-pane band (DESIGN.md).
 *
 * DESIGN.md forbids JS breakpoint state for *layout*, and that has not changed: every
 * pane, grid and reflow in Journiv is still CSS. This hook exists for the one
 * thing CSS cannot express — which *primitive* an adaptive overlay mounts
 * (Drawer vs Dialog / AlertDialog / DropdownMenu). A CSS-only switch would need
 * both trees mounted with one hidden, duplicating every form control,
 * accessible name and `useId()` inside the overlay.
 *
 * Callers beyond the three adaptive overlays in `src/components/journiv/`:
 *
 * - `features/editor/useKeyboardInset` — gates a `visualViewport` listener that
 *   docks one fixed-height bar above the on-screen keyboard.
 * - `features/editor/EditorToolbar` — picks between the measured-collapse
 *   toolbar and the compact horizontally scrolling one (which primitive to
 *   render, like the adaptive overlays; not a layout measurement).
 *
 * `usePhone` answers the narrower question of which navigation to mount.
 *
 * Both are documented in docs/features/editor.md and DESIGN.md. Other feature
 * code must never ask how wide the window is.
 */
export function useCompactViewport(): boolean {
  return useMediaQuery(COMPACT_QUERY);
}
