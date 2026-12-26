import { useEffect, useState } from "react";

/** Smaller changes are a browser showing or hiding its own bars. */
const KEYBOARD_MIN = 150;

function isEditable(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    element.matches("input, textarea, select, [contenteditable]")
  );
}

/**
 * Whether the on-screen keyboard is open. No browser says so. On iOS it covers
 * the page and on Android the page shrinks, so the visible height is compared
 * with the tallest one seen at this width, and only while a field has the
 * focus.
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const tallest = new Map<number, number>();
    const update = () => {
      // Unzoomed, so that pinching does not read as a keyboard.
      const height = viewport.height * viewport.scale;
      const width = window.innerWidth;
      const full = Math.max(tallest.get(width) ?? 0, height);
      tallest.set(width, full);
      setOpen(
        full - height > KEYBOARD_MIN && isEditable(document.activeElement),
      );
    };
    update();
    viewport.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    return () => {
      viewport.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
    };
  }, []);
  return open;
}
