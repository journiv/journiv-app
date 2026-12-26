import { type RefObject, useEffect, useRef } from "react";
import { isNativeApp } from "../../platform/env";
import { lightTap } from "../../platform/haptics";

/** How long a finger rests on a row, in ms. */
const HOLD = 500;
/** A resting finger still moves this much, in px. */
const SLOP = 10;
/** A finger that lands this soon after the list moved has stopped it, in ms. */
const GLIDE = 120;
/** Where the phones' own swipe back begins, in px. */
const EDGE = 20;

export type RowPoint = { x: number; y: number };

/**
 * Opens a row's menu when a finger rests on it, on right click, and with the
 * keyboard's menu key. `onOpen` answers whether the row has a menu at all.
 *
 * One set of listeners for the whole list, on the element that holds the rows:
 * rows come and go while it scrolls. A finger that moves, scrolls, pulls or is
 * joined by a second one never opens it. Once it is open, the finger that did it
 * can do nothing else until it lifts: not scroll, not pull, not open the entry.
 */
export function useRowMenuGesture(
  listRef: RefObject<HTMLElement | null>,
  rowSelector: string,
  onOpen: (row: HTMLElement, at: RowPoint) => boolean,
) {
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    const list = listRef.current;
    const pane = list?.parentElement;
    if (!list || !pane) return;
    let timer: number | undefined;
    let resting: { row: HTMLElement; at: RowPoint } | undefined;
    let touching = false;
    let held = false;
    let movedAt = Number.NEGATIVE_INFINITY;

    const rowOf = (target: EventTarget | null) =>
      target instanceof Element
        ? target.closest<HTMLElement>(rowSelector)
        : null;
    const letGo = () => {
      window.clearTimeout(timer);
      resting = undefined;
    };
    const release = () => {
      letGo();
      touching = false;
      if (!held) return;
      held = false;
      pane.style.overflow = "";
    };
    const hold = () => {
      const finger = resting;
      letGo();
      if (!finger || !open.current(finger.row, finger.at)) return;
      held = true;
      // The browser has not decided yet whether this finger will scroll.
      pane.style.overflow = "hidden";
      lightTap();
    };

    const onTouchStart = (event: TouchEvent) => {
      release();
      touching = true;
      const row = rowOf(event.target);
      const { clientX: x, clientY: y } = event.touches[0];
      if (
        !row ||
        event.touches.length > 1 ||
        event.timeStamp - movedAt < GLIDE ||
        (isNativeApp() && x < EDGE)
      )
        return;
      resting = { row, at: { x, y } };
      timer = window.setTimeout(hold, HOLD);
    };
    const onTouchMove = (event: TouchEvent) => {
      // Keeps it from pull to refresh, which listens further out.
      if (held) event.stopPropagation();
      if (!resting) return;
      const { clientX, clientY } = event.touches[0];
      if (Math.hypot(clientX - resting.at.x, clientY - resting.at.y) > SLOP)
        letGo();
    };
    const onTouchEnd = (event: TouchEvent) => {
      // Without this, lifting the finger would open the entry.
      if (held && event.cancelable) event.preventDefault();
      release();
    };
    const onScroll = (event: Event) => {
      movedAt = event.timeStamp;
      letGo();
    };
    const onContextMenu = (event: MouseEvent) => {
      const row = rowOf(event.target);
      if (!row) return;
      if (
        touching ||
        (event instanceof PointerEvent && event.pointerType === "touch")
      ) {
        // Android's own long press, which can be quicker than the timer.
        event.preventDefault();
        hold();
        return;
      }
      // As everywhere on the web, Shift asks for the browser's own menu.
      if (event.shiftKey) return;
      const box = row.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      const onRow =
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
      // The menu key has no place of its own in every browser.
      if (open.current(row, onRow ? { x, y } : { x: box.left, y: box.bottom }))
        event.preventDefault();
    };

    const passive = { passive: true };
    list.addEventListener("touchstart", onTouchStart, passive);
    list.addEventListener("touchmove", onTouchMove, passive);
    list.addEventListener("touchend", onTouchEnd);
    list.addEventListener("touchcancel", release);
    list.addEventListener("contextmenu", onContextMenu);
    pane.addEventListener("scroll", onScroll, passive);
    return () => {
      release();
      list.removeEventListener("touchstart", onTouchStart);
      list.removeEventListener("touchmove", onTouchMove);
      list.removeEventListener("touchend", onTouchEnd);
      list.removeEventListener("touchcancel", release);
      list.removeEventListener("contextmenu", onContextMenu);
      pane.removeEventListener("scroll", onScroll);
    };
  }, [listRef, rowSelector]);
}
