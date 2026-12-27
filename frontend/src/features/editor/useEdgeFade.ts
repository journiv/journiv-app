import { type RefObject, useEffect, useLayoutEffect } from "react";

/**
 * Marks a horizontally scrolling row with `data-more-before` / `data-more-after`
 * while it goes on past that edge, for a stylesheet to fade it there. Without a
 * hint, a row whose last button happens to end at the edge looks complete.
 */
export function useEdgeFade(ref: RefObject<HTMLElement | null>) {
  // After every render: the controls in the row change with the selection.
  useLayoutEffect(() => {
    if (ref.current) mark(ref.current);
  });
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const update = () => mark(row);
    row.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      row.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [ref]);
}

function mark(row: HTMLElement) {
  // A pixel of slack: scroll positions are fractional on dense screens.
  const end = row.scrollWidth - row.clientWidth - 1;
  row.toggleAttribute("data-more-before", row.scrollLeft > 1);
  row.toggleAttribute("data-more-after", row.scrollLeft < end);
}
