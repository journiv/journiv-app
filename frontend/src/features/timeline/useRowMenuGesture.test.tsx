import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRowMenuGesture } from "./useRowMenuGesture";

const onOpen = vi.fn(() => true);

function List() {
  const ref = useRef<HTMLDivElement>(null);
  useRowMenuGesture(ref, ".row", onOpen);
  return (
    <div data-testid="pane">
      <div ref={ref}>
        <a className="row" href="#entry">
          Row
        </a>
        <p>Heading</p>
      </div>
    </div>
  );
}

const at = (x: number, y: number) => ({ clientX: x, clientY: y }) as Touch;
const row = () => screen.getByText("Row");
const rest = (ms = 600) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers();
  onOpen.mockReset().mockReturnValue(true);
  render(<List />);
});
afterEach(() => vi.useRealTimers());

describe("useRowMenuGesture", () => {
  it("opens once the finger has rested, and then keeps it from anything else", () => {
    const outside = vi.fn();
    const pane = screen.getByTestId("pane");
    pane.addEventListener("touchmove", outside);
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest(400);
    expect(onOpen).not.toHaveBeenCalled();
    rest(200);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(row(), { x: 50, y: 50 });
    expect(pane.style.overflow).toBe("hidden");
    fireEvent.touchMove(row(), { touches: [at(50, 120)] });
    expect(outside).not.toHaveBeenCalled();
    // false: the click that would open the entry does not follow.
    expect(fireEvent.touchEnd(row(), { touches: [] })).toBe(false);
    expect(pane.style.overflow).toBe("");
  });

  it("leaves a tap alone", () => {
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest(200);
    expect(fireEvent.touchEnd(row(), { touches: [] })).toBe(true);
    rest();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it.each([
    ["moves", () => fireEvent.touchMove(row(), { touches: [at(50, 65)] })],
    ["scrolls", () => fireEvent.scroll(screen.getByTestId("pane"))],
    [
      "is joined by another",
      () => fireEvent.touchStart(row(), { touches: [at(50, 50), at(90, 90)] }),
    ],
    ["is taken by the system", () => fireEvent.touchCancel(row())],
  ])("does not open when the finger %s", (_what, happens) => {
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest(200);
    happens();
    rest();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("does not open for the finger that stops a moving list", () => {
    fireEvent.scroll(screen.getByTestId("pane"));
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("lets the finger open the entry when the row has no menu", () => {
    onOpen.mockReturnValue(false);
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest();
    expect(fireEvent.touchEnd(row(), { touches: [] })).toBe(true);
  });

  it("opens once when Android reports its own long press as well", () => {
    fireEvent.touchStart(row(), { touches: [at(50, 50)] });
    rest(450);
    expect(fireEvent.contextMenu(row())).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    rest();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("replaces the browser's menu on right click, but not with Shift or elsewhere", () => {
    expect(fireEvent.contextMenu(row())).toBe(false);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(fireEvent.contextMenu(row(), { shiftKey: true })).toBe(true);
    expect(fireEvent.contextMenu(screen.getByText("Heading"))).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    onOpen.mockReturnValue(false);
    expect(fireEvent.contextMenu(row())).toBe(true);
  });
});
