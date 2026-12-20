import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client/api";
import type { UserSettingsResponse } from "../api/generated/types.gen";
import { createAppQueryClient } from "../app/queryClient";
import {
  DEFAULT_WEEK_STARTS_ON,
  startOfWeekToJsDay,
  useWeekStartsOn,
} from "./useWeekStartsOn";

vi.mock("../api/client/api", () => ({
  api: {
    userSettings: vi.fn(),
  },
}));

const baseSettings: UserSettingsResponse = {
  user_id: "u1",
  theme: "system",
  time_format: "system",
  start_of_week_day: 0,
  time_zone: "UTC",
  created_at: "2026-08-10T08:00:00Z",
  updated_at: "2026-08-10T08:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("startOfWeekToJsDay", () => {
  it("maps Python weekday (0=Mon … 6=Sun) to JS weekday (0=Sun … 6=Sat)", () => {
    expect(startOfWeekToJsDay(0)).toBe(1); // Monday
    expect(startOfWeekToJsDay(1)).toBe(2); // Tuesday
    expect(startOfWeekToJsDay(2)).toBe(3); // Wednesday
    expect(startOfWeekToJsDay(3)).toBe(4); // Thursday
    expect(startOfWeekToJsDay(4)).toBe(5); // Friday
    expect(startOfWeekToJsDay(5)).toBe(6); // Saturday
    expect(startOfWeekToJsDay(6)).toBe(0); // Sunday
  });

  it("falls back to Monday when unset or out of range", () => {
    expect(startOfWeekToJsDay(undefined)).toBe(DEFAULT_WEEK_STARTS_ON);
    expect(startOfWeekToJsDay(null)).toBe(DEFAULT_WEEK_STARTS_ON);
    expect(startOfWeekToJsDay(-1)).toBe(DEFAULT_WEEK_STARTS_ON);
    expect(startOfWeekToJsDay(7)).toBe(DEFAULT_WEEK_STARTS_ON);
    expect(startOfWeekToJsDay(1.5)).toBe(DEFAULT_WEEK_STARTS_ON);
    expect(startOfWeekToJsDay(Number.NaN)).toBe(DEFAULT_WEEK_STARTS_ON);
  });
});

describe("useWeekStartsOn", () => {
  it("falls back to Monday without a QueryClientProvider", () => {
    const { result } = renderHook(() => useWeekStartsOn());
    expect(result.current).toBe(1);
    expect(api.userSettings).not.toHaveBeenCalled();
  });

  it("returns Sunday (0) when user settings have start_of_week_day = 6", async () => {
    vi.mocked(api.userSettings).mockResolvedValue({
      ...baseSettings,
      start_of_week_day: 6,
    });
    const qc = createAppQueryClient();
    qc.setDefaultOptions({ queries: { retry: false } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useWeekStartsOn(), { wrapper });
    await waitFor(() => expect(result.current).toBe(0));
  });

  it("returns Monday (1) when user settings have start_of_week_day = 0", async () => {
    vi.mocked(api.userSettings).mockResolvedValue({
      ...baseSettings,
      start_of_week_day: 0,
    });
    const qc = createAppQueryClient();
    qc.setDefaultOptions({ queries: { retry: false } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useWeekStartsOn(), { wrapper });
    await waitFor(() => expect(api.userSettings).toHaveBeenCalled());
    expect(result.current).toBe(1);
  });
});
