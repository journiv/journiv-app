import { useCallback, useEffect, useRef, useState } from "react";

/** Expanded-width bounds and the icon-rail width, in px. */
export const NAV_WIDTH_DEFAULT = 244;
export const NAV_WIDTH_MIN = 200;
export const NAV_WIDTH_MAX = 400;
export const NAV_RAIL_WIDTH = 60;
/** Dragging the edge narrower than this snaps the sidebar to the icon rail;
 *  dragging a collapsed rail wider than this expands it again. */
export const NAV_COLLAPSE_BELOW = 160;
const KEY_STEP = 16;

const storageKey = "journiv.sidebar";

type Stored = { width: number; collapsed: boolean };

const clampWidth = (width: number) =>
  Math.min(NAV_WIDTH_MAX, Math.max(NAV_WIDTH_MIN, Math.round(width)));

function read(): Stored {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return { width: NAV_WIDTH_DEFAULT, collapsed: false };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return {
      width:
        typeof parsed.width === "number"
          ? clampWidth(parsed.width)
          : NAV_WIDTH_DEFAULT,
      collapsed: parsed.collapsed === true,
    };
  } catch {
    return { width: NAV_WIDTH_DEFAULT, collapsed: false };
  }
}

function write(value: Stored) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // Storage can be unavailable (private mode, quota); the layout still works
    // for this session, it just is not remembered.
  }
}

/**
 * Desktop sidebar layout: a resizable width and a collapsed icon-rail state,
 * remembered per browser. Applies only to the persistent navigation pane
 * (over 1100px); the drawer below that is unaffected.
 */
export function useSidebarLayout() {
  const [state, setState] = useState<Stored>(read);
  const [dragging, setDragging] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const commit = useCallback((next: Stored) => {
    stateRef.current = next;
    setState(next);
    write(next);
  }, []);

  const toggle = useCallback(
    () =>
      commit({ ...stateRef.current, collapsed: !stateRef.current.collapsed }),
    [commit],
  );

  const reset = useCallback(
    () => commit({ width: NAV_WIDTH_DEFAULT, collapsed: false }),
    [commit],
  );

  const resizeBy = useCallback(
    (delta: number) => {
      const { width, collapsed } = stateRef.current;
      if (collapsed) {
        if (delta > 0) commit({ width, collapsed: false });
        return;
      }
      const next = width + delta;
      if (next < NAV_COLLAPSE_BELOW) commit({ width, collapsed: true });
      else commit({ width: clampWidth(next), collapsed: false });
    },
    [commit],
  );

  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  const startDrag = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // Close any drag still in flight before registering a new one.
    dragCleanup.current?.();
    const pointerId = event.pointerId;
    const left =
      event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    setDragging(true);
    // The width to come back to if this drag snaps the sidebar to the rail:
    // the widths passed on the way there are not a choice the user made.
    const restoreWidth = stateRef.current.width;

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      const raw = move.clientX - left;
      if (raw < NAV_COLLAPSE_BELOW) {
        const next = { width: restoreWidth, collapsed: true };
        if (!stateRef.current.collapsed) setState(next);
        stateRef.current = next;
      } else {
        const next = { width: clampWidth(raw), collapsed: false };
        stateRef.current = next;
        setState(next);
      }
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      dragCleanup.current = null;
      setDragging(false);
      write(stateRef.current);
    };
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== pointerId) return;
      finish();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    dragCleanup.current = finish;
  }, []);

  return {
    width: state.collapsed ? NAV_RAIL_WIDTH : state.width,
    expandedWidth: state.width,
    collapsed: state.collapsed,
    dragging,
    toggle,
    reset,
    resizeBy,
    startDrag,
    step: KEY_STEP,
  };
}
