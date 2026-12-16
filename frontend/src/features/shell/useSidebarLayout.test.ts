import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  NAV_RAIL_WIDTH,
  NAV_WIDTH_DEFAULT,
  NAV_WIDTH_MAX,
  useSidebarLayout,
} from "./useSidebarLayout";

describe("useSidebarLayout", () => {
  beforeEach(() => localStorage.clear());

  it("starts expanded at the default width", () => {
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current.width).toBe(NAV_WIDTH_DEFAULT);
    expect(result.current.collapsed).toBe(false);
  });

  it("clamps resizing and collapses below the threshold", () => {
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.resizeBy(1000));
    expect(result.current.width).toBe(NAV_WIDTH_MAX);
    act(() => result.current.resizeBy(-1000));
    expect(result.current.collapsed).toBe(true);
    expect(result.current.width).toBe(NAV_RAIL_WIDTH);
    act(() => result.current.resizeBy(16));
    expect(result.current.collapsed).toBe(false);
  });

  it("toggles, persists, and resets", () => {
    const first = renderHook(() => useSidebarLayout());
    act(() => first.result.current.toggle());
    const second = renderHook(() => useSidebarLayout());
    expect(second.result.current.collapsed).toBe(true);
    act(() => second.result.current.reset());
    expect(second.result.current.collapsed).toBe(false);
    expect(second.result.current.width).toBe(NAV_WIDTH_DEFAULT);
  });
});
