import { type RefObject, useEffect, useRef } from "react";

/** A swipe this long changes the month; a flick needs less. */
const FAR = 64;
const FLICK = 24;
const FLICK_SPEED = 0.4; // px per ms
/** iOS and Android keep the screen's edge for going back. */
const EDGE = 24;

/** -1 for the month before, 1 for the month after, 0 for neither. */
export function monthStep(across: number, milliseconds: number): -1 | 0 | 1 {
  const distance = Math.abs(across);
  const flicked =
    distance > FLICK && distance / Math.max(1, milliseconds) > FLICK_SPEED;
  if (distance < FAR && !flicked) return 0;
  return across > 0 ? -1 : 1;
}

/**
 * Lets a finger swipe the month sideways. `touch-action: pan-y` on the element
 * leaves scrolling to the browser, which cancels the pointer when it scrolls.
 */
export function useSwipeMonths(
  ref: RefObject<HTMLElement | null>,
  onStep: (step: -1 | 1) => void,
) {
  const step = useRef(onStep);
  step.current = onStep;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let from: { id: number; x: number; at: number } | null = null;
    let across = 0;

    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const slideIn = (x: number) => {
      element.style.transform = "";
      if (!x || still.matches) return;
      element.animate(
        [{ transform: `translateX(${x}px)` }, { transform: "none" }],
        { duration: 160, easing: "ease-out" },
      );
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const { clientX: x } = event;
      if (x < EDGE || x > window.innerWidth - EDGE) return;
      from = { id: event.pointerId, x, at: event.timeStamp };
      across = 0;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== from?.id) return;
      across = event.clientX - from.x;
      element.style.transform = `translateX(${across / 2}px)`;
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== from?.id) return;
      const next = monthStep(across, event.timeStamp - from.at);
      from = null;
      if (next) step.current(next);
      // The new month comes in from the side the finger pulled it from.
      slideIn(next ? next * 48 : across / 2);
    };
    const cancel = () => {
      if (!from) return;
      from = null;
      slideIn(across / 2);
    };
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", cancel);
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", cancel);
    };
  }, [ref]);
}
