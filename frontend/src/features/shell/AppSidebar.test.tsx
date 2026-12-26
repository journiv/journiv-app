import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activateEnglish, activateLanguage } from "../../app/i18n/i18n";
import type { InvitationResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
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

function view({
  collapsed = true,
  invitations = [] as InvitationResponse[],
  tier = "supporter",
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.invitations, invitations);
  client.setQueryData(queryKeys.instanceConfig, {
    plus: { available: true, tier, upgrade_url: "https://example.com" },
  });
  return render(
    <QueryClientProvider client={client}>
      <AppSidebar
        loadingUser={false}
        collapsed={collapsed}
        onToggleCollapsed={vi.fn()}
      />
    </QueryClientProvider>,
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

describe("AppSidebar Map", () => {
  it("is left out where the server doesn't have it", () => {
    view({ tier: "member" });
    expect(screen.queryByRole("link", { name: "Map" })).toBeNull();
    expect(screen.getByRole("link", { name: "Insights" })).toBeTruthy();
  });
});

describe("AppSidebar invitations badge", () => {
  const invitation: InvitationResponse = {
    kind: "member",
    membership_id: "m1",
    journal_id: "j1",
    journal_title: "Family",
    owner: { id: "u1", name: "Olive" },
    invited_by: { id: "u1", name: "Olive" },
    role: "writer",
    invited_at: "2026-12-01T10:00:00Z",
  };

  it("counts open invitations on All journals", () => {
    view({ collapsed: false, invitations: [invitation] });
    const link = screen.getByRole("link", { name: /All journals/ });
    expect(link.textContent).toContain("1 invitation");
    expect(link.getAttribute("title")).toBe("All journals, 1 invitation");
  });

  it("shows no badge without invitations", () => {
    view({ collapsed: false });
    expect(document.querySelector(".jv-nav__badge")).toBeNull();
  });
});
