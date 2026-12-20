import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client/api";
import type { MomentResponse } from "../../api/generated/types.gen";
import { MomentMeta } from "./MomentMeta";

vi.mock("../../api/client/api", () => ({
  api: {
    moods: vi.fn(),
    userSettings: vi.fn(),
  },
}));

const baseMoment: MomentResponse = {
  id: "moment-1",
  user_id: "user-1",
  logged_at_utc: "2026-08-26T10:00:00Z",
  logged_date_tz: "2026-08-26",
  logged_timezone: "UTC",
  weather_summary: "Clear 20°C",
  weather_json: { condition: "Clear", temp_c: 20, temp_f: 68 },
  created_at: "2026-08-26T10:00:00Z",
  updated_at: "2026-08-26T10:00:00Z",
};

function renderMeta(moment: MomentResponse = baseMoment) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<MomentMeta moment={moment} surface="reader" />, { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.moods).mockResolvedValue([]);
});

describe("MomentMeta weather temperature unit", () => {
  it("renders weather in Fahrenheit when user prefers fahrenheit", async () => {
    vi.mocked(api.userSettings).mockResolvedValue({
      user_id: "user-1",
      temperature_unit: "fahrenheit",
      created_at: "2026-08-26T10:00:00Z",
      updated_at: "2026-08-26T10:00:00Z",
    });
    renderMeta();
    expect(await screen.findByText("Clear 68°F")).toBeTruthy();
  });

  it("renders weather in Celsius when user prefers celsius", async () => {
    vi.mocked(api.userSettings).mockResolvedValue({
      user_id: "user-1",
      temperature_unit: "celsius",
      created_at: "2026-08-26T10:00:00Z",
      updated_at: "2026-08-26T10:00:00Z",
    });
    renderMeta();
    expect(await screen.findByText("Clear 20°C")).toBeTruthy();
  });
});
