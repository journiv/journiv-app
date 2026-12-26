import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usePrefersReducedMotion } from "../../lib/usePrefersReducedMotion";

/** The list counts as still after this long without scrolling, in ms. */
const STILL = 200;
const TOUCHES = ["touchstart", "wheel", "pointerdown", "keydown"] as const;

/**
 * For something that belongs at the top of a list and may be ready later than
 * the list. Ready at once, it is simply there. Later, it opens only over a list
 * that nobody has touched yet. In every other case it takes its place above what
 * is on screen, which does not move, and is found on the way back up.
 *
 * `ref` goes on an element that is always there, inside the pane that scrolls.
 */
export function useQuietArrival(
  ref: RefObject<HTMLElement | null>,
  ready: boolean,
): "waiting" | "here" | "opening" {
  const [state, setState] = useState<"waiting" | "here" | "opening">(
    ready ? "here" : "waiting",
  );
  const reducedMotion = usePrefersReducedMotion();
  const touched = useRef(false);
  const keepPlace = useRef(false);

  useEffect(() => {
    const pane = ref.current?.parentElement;
    if (!pane) return;
    const onTouch = () => {
      touched.current = true;
    };
    for (const type of TOUCHES)
      pane.addEventListener(type, onTouch, { passive: true });
    return () => {
      for (const type of TOUCHES) pane.removeEventListener(type, onTouch);
    };
  }, [ref]);

  useEffect(() => {
    if (!ready) {
      setState("waiting");
      return;
    }
    const pane = ref.current?.parentElement;
    if (state !== "waiting" || !pane) return;
    if (!touched.current && !reducedMotion && pane.scrollTop <= 0) {
      setState(pane.clientHeight ? "opening" : "here");
      return;
    }
    // Moving a list that is under a finger or still gliding would stop it.
    let finger = false;
    let timer: number | undefined;
    const wait = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (finger) return;
        keepPlace.current = true;
        setState("here");
      }, STILL);
    };
    const onDown = () => {
      finger = true;
    };
    const onUp = () => {
      finger = false;
      wait();
    };
    wait();
    pane.addEventListener("scroll", wait, { passive: true });
    pane.addEventListener("touchstart", onDown, { passive: true });
    pane.addEventListener("touchend", onUp);
    pane.addEventListener("touchcancel", onUp);
    return () => {
      window.clearTimeout(timer);
      pane.removeEventListener("scroll", wait);
      pane.removeEventListener("touchstart", onDown);
      pane.removeEventListener("touchend", onUp);
      pane.removeEventListener("touchcancel", onUp);
    };
  }, [ready, state, ref, reducedMotion]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (state !== "here" || !keepPlace.current || !element) return;
    keepPlace.current = false;
    if (element.parentElement)
      element.parentElement.scrollTop += element.getBoundingClientRect().height;
  }, [state, ref]);

  return ready ? state : "waiting";
}
