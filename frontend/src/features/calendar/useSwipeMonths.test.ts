import { describe, expect, it } from "vitest";
import { monthStep } from "./useSwipeMonths";

describe("monthStep", () => {
  it("goes back when the finger moves right, and on when it moves left", () => {
    expect(monthStep(80, 600)).toBe(-1);
    expect(monthStep(-80, 600)).toBe(1);
  });
  it("takes a short flick, but not a short slow movement", () => {
    expect(monthStep(-30, 50)).toBe(1);
    expect(monthStep(-30, 400)).toBe(0);
    expect(monthStep(10, 5)).toBe(0);
  });
});
