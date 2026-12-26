import { type RefObject, useEffect, useRef } from "react";

/** How far the list has to come down for a release to refresh, in px. */
const REFRESH_AT = 56;
/** Where it waits while refreshing. */
const WAIT_AT = 48;
const FURTHEST = 88;

/** The list follows with growing resistance, as lists do on both phones. */
export function pulledBy(finger: number): number {
  if (finger <= 0) return 0;
  return FURTHEST * (1 - Math.exp(-finger / (FURTHEST * 2)));
}

/**
 * Pull down at the very top of `listRef` to refresh it. Written straight to the
 * elements: the list must not render for every step of the finger.
 *
 * It can only start with one finger, on a list that is already at its top, whose
 * first movement is down. A scroll that arrives at the top never turns into a
 * pull, and a sheet over the list has touches of its own.
 */
export function usePullToRefresh({
  listRef,
  signRef,
  enabled,
  onRefresh,
}: {
  listRef: RefObject<HTMLElement | null>;
  /** The spinner above the list. */
  signRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => {
    const list = listRef.current;
    const sign = signRef.current;
    if (!enabled || !list || !sign) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let refreshing = false;
    let distance = 0;
    let gone = false;

    const place = (next: number, settle: boolean) => {
      distance = next;
      list.classList.toggle("is-settling", settle);
      sign.classList.toggle("is-settling", settle);
      list.classList.toggle("is-pulled", next > 0);
      list.style.transform = next ? `translateY(${next}px)` : "";
      sign.style.setProperty("--pulled", String(Math.min(1, next / WAIT_AT)));
      sign.classList.toggle("is-shown", next > 0);
    };
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      start =
        event.touches.length === 1 && list.scrollTop <= 0 && !refreshing
          ? { x: touch.clientX, y: touch.clientY }
          : null;
      if (!start && pulling) onEnd();
    };
    const onMove = (event: TouchEvent) => {
      if (!start) return;
      const down = event.touches[0].clientY - start.y;
      if (!pulling) {
        const across = Math.abs(event.touches[0].clientX - start.x);
        if (down <= across) {
          if (down < 0 || across > 0) start = null;
          return;
        }
        pulling = true;
      }
      // Without this the web view scrolls or bounces as well.
      if (event.cancelable) event.preventDefault();
      place(pulledBy(down), false);
    };
    const onEnd = () => {
      start = null;
      if (!pulling) return;
      pulling = false;
      if (distance < REFRESH_AT) {
        place(0, true);
        return;
      }
      refreshing = true;
      sign.classList.add("is-refreshing");
      place(WAIT_AT, true);
      void refresh.current().finally(() => {
        refreshing = false;
        if (gone) return;
        sign.classList.remove("is-refreshing");
        place(0, true);
      });
    };
    const onCancel = () => {
      start = null;
      if (!pulling) return;
      pulling = false;
      place(0, true);
    };

    // Listening to moves without `passive` makes a scroll wait for the page, so
    // it is only done where a pull can start.
    let listening = false;
    const listenAtTop = () => {
      const atTop = list.scrollTop <= 0;
      if (atTop === listening) return;
      listening = atTop;
      if (atTop) list.addEventListener("touchmove", onMove, { passive: false });
      else list.removeEventListener("touchmove", onMove);
    };
    listenAtTop();
    list.addEventListener("scroll", listenAtTop, { passive: true });
    list.addEventListener("touchstart", onStart, { passive: true });
    list.addEventListener("touchend", onEnd);
    list.addEventListener("touchcancel", onCancel);
    return () => {
      gone = true;
      list.removeEventListener("touchmove", onMove);
      list.removeEventListener("scroll", listenAtTop);
      list.removeEventListener("touchstart", onStart);
      list.removeEventListener("touchend", onEnd);
      list.removeEventListener("touchcancel", onCancel);
      sign.classList.remove("is-refreshing");
      place(0, false);
    };
  }, [enabled, listRef, signRef]);
}
