import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activateEnglish, activateLanguage } from "../../app/i18n/i18n";
import { AppSidebar } from "./AppSidebar";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search: _search,
    ...props
  }: {
    children: ReactNode;
    to: string;
    search?: unknown;
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useMatchRoute: () => () => false,
  useNavigate: () => vi.fn(),
  useRouterState: () => "/timeline",
  useSearch: () => ({}),
  useParams: () => ({}),
}));

vi.mock("../../lib/useJournalLookup", () => ({
  useJournalLookup: () => ({
    journals: [],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("./shellContext", () => ({
  QUICK_LOG_ENABLED: true,
  useShell: () => ({ openQuickLog: vi.fn(), openSettings: vi.fn() }),
}));

function view() {
  return render(
    <AppSidebar loadingUser={false} collapsed onToggleCollapsed={vi.fn()} />,
  );
}

describe("AppSidebar collapsed rail", () => {
  afterEach(() => {
    act(() => activateEnglish());
  });

  it("gives every nav link a tooltip and a hideable label", () => {
    view();
    const links = screen.getAllByRole("link");
    expect(links.length).toBeGreaterThan(5);
    for (const link of links) {
      expect(link.getAttribute("title"), link.textContent ?? "").toBeTruthy();
      expect(link.querySelector(".jv-nav__label")).not.toBeNull();
    }
    expect(
      screen.getByRole("link", { name: "Map" }).getAttribute("title"),
    ).toBe("Map");
    expect(
      screen.getByRole("link", { name: "Favorites" }).getAttribute("title"),
    ).toBe("Favorites");
  });

  it("translates the rail tooltips", async () => {
    await act(() => activateLanguage("de"));
    view();
    expect(
      screen.getByRole("button", { name: "Seitenleiste ausklappen" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Karte" }).getAttribute("title"),
    ).toBe("Karte");
    expect(
      screen.getByRole("link", { name: "Favoriten" }).getAttribute("title"),
    ).toBe("Favoriten");
  });
});
