import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../../api/auth/session";
import { api } from "../../../api/client/api";
import type { UserSettingsResponse } from "../../../api/generated/types.gen";
import { createAppQueryClient } from "../../../app/queryClient";
import { createAppRouter } from "../../../app/router";
import { setTestViewportWidth } from "../../../test/viewport";
import {
  clearUserTheme,
  readUserTheme,
  writeUserTheme,
} from "../../theme/themeStorage";

vi.mock("../../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    userSettings: vi.fn(),
    updateUserSettings: vi.fn(),
    instanceConfig: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
  },
}));

const now = "2026-08-27T09:00:00Z";
const settings: UserSettingsResponse = {
  user_id: "user-1",
  theme: "light",
  time_format: "system",
  temperature_unit: "celsius",
  start_of_week_day: 0,
  time_zone: "UTC",
  created_at: now,
  updated_at: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  clearUserTheme();
  document.documentElement.removeAttribute("data-title-size");
  document.getElementById("journiv-user-theme")?.remove();
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  vi.mocked(api.me).mockResolvedValue({
    id: "user-1",
    email: "writer@example.com",
    name: "Writer",
    role: "user",
    is_active: true,
    is_oidc_user: false,
    created_at: now,
    updated_at: now,
  });
  vi.mocked(api.userSettings).mockResolvedValue(settings);
  vi.mocked(api.updateUserSettings).mockResolvedValue(settings);
  vi.mocked(api.instanceConfig).mockResolvedValue({
    import_export_max_file_size_mb: 100,
    max_file_size_mb: 50,
    disable_signup: false,
    oidc_enabled: false,
    oidc_only: false,
    map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    plus: {
      available: false,
      tier: "member",
      upgrade_url: "https://journiv.com/plus",
    },
  });
  vi.mocked(api.journals).mockResolvedValue([]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] });
});

afterEach(() => {
  clearUserTheme();
  document.documentElement.removeAttribute("data-title-size");
  document.getElementById("journiv-user-theme")?.remove();
});

async function view() {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/settings/appearance"] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return within(await screen.findByRole("dialog"));
}

describe("Settings · Appearance", () => {
  it("keeps the theme code to wider windows, and an imported theme removable", async () => {
    setTestViewportWidth(390);
    writeUserTheme({
      version: 1,
      light: { primary: "oklch(0.5 0.2 20)" },
      dark: {},
      titleSize: "large",
    });
    const page = await view();
    const remove = await page.findByRole("button", { name: "Remove theme" });
    expect(page.queryByLabelText("Import theme")).toBeNull();
    expect(page.queryByText("Export theme")).toBeNull();

    await userEvent.click(remove);
    expect(readUserTheme()).toMatchObject({ light: {}, titleSize: "large" });
    expect(page.queryByRole("button", { name: "Remove theme" })).toBeNull();
  });

  it("doesn't call a chosen accent an imported theme", async () => {
    setTestViewportWidth(390);
    const page = await view();
    await userEvent.click(await page.findByRole("button", { name: "Teal" }));
    expect(readUserTheme().light.brand).toBeTruthy();
    expect(page.queryByRole("button", { name: "Remove theme" })).toBeNull();
  });

  it("initialises account defaults and offers no save without a change", async () => {
    const page = await view();
    expect(
      ((await page.findByLabelText("Account theme")) as HTMLSelectElement)
        .value,
    ).toBe("light");
    expect(
      (page.getByLabelText("Temperature unit") as HTMLSelectElement).value,
    ).toBe("celsius");
    expect(page.queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("saves all appearance defaults and invalidates the shared settings query", async () => {
    vi.mocked(api.updateUserSettings).mockImplementation(async (body) => ({
      ...settings,
      theme: body.theme ?? settings.theme,
      time_format: body.time_format ?? settings.time_format,
      temperature_unit: body.temperature_unit ?? settings.temperature_unit,
      start_of_week_day: body.start_of_week_day ?? settings.start_of_week_day,
    }));
    const page = await view();
    await userEvent.selectOptions(
      await page.findByLabelText("Account theme"),
      "dark",
    );
    await userEvent.selectOptions(
      page.getByLabelText("Time format"),
      "twenty_four_hour",
    );
    await userEvent.selectOptions(page.getByLabelText("Week starts on"), "1");
    await userEvent.selectOptions(
      page.getByLabelText("Temperature unit"),
      "fahrenheit",
    );
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(api.updateUserSettings).toHaveBeenCalledWith({
        theme: "dark",
        time_format: "twenty_four_hour",
        temperature_unit: "fahrenheit",
        start_of_week_day: 1,
      }),
    );
  });

  it("keeps values and reports a failed save", async () => {
    vi.mocked(api.updateUserSettings).mockRejectedValueOnce(
      new Error("network"),
    );
    const page = await view();
    const theme = (await page.findByLabelText(
      "Account theme",
    )) as HTMLSelectElement;
    await userEvent.selectOptions(theme, "dark");
    await userEvent.click(page.getByRole("button", { name: "Save changes" }));
    expect((await page.findByRole("alert")).textContent).toContain(
      "couldn’t be saved",
    );
    expect(theme.value).toBe("dark");
  });

  it("changes, persists, and resets entry title size on this device", async () => {
    const page = await view();
    const titleSize = await page.findByRole("group", { name: "Title size" });
    const compact = within(titleSize).getByRole("button", { name: "Compact" });
    const defaultBtn = within(titleSize).getByRole("button", {
      name: "Default",
    });
    const large = within(titleSize).getByRole("button", { name: "Large" });

    expect(defaultBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.hasAttribute("data-title-size")).toBe(
      false,
    );

    await userEvent.click(compact);
    expect(compact.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.titleSize).toBe("compact");
    expect(readUserTheme().titleSize).toBe("compact");

    await userEvent.click(large);
    expect(large.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.titleSize).toBe("large");
    expect(readUserTheme().titleSize).toBe("large");

    await userEvent.click(
      page.getByRole("button", { name: "Reset to Journiv default" }),
    );
    expect(defaultBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.hasAttribute("data-title-size")).toBe(
      false,
    );
    expect(readUserTheme().titleSize).toBeUndefined();
    expect(localStorage.getItem("journiv.userTheme")).toBeNull();
  });
});
