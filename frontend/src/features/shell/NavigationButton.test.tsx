import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InvitationResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { NavigationButton } from "./NavigationButton";

const openNavigation = vi.fn();
vi.mock("./shellContext", () => ({ useShell: () => ({ openNavigation }) }));

function view(invitations: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(
    queryKeys.invitations,
    Array.from({ length: invitations }, () => ({}) as InvitationResponse),
  );
  return render(
    <QueryClientProvider client={client}>
      <NavigationButton />
    </QueryClientProvider>,
  );
}

describe("NavigationButton", () => {
  it("opens the drawer and shows no dot without invitations", () => {
    const { container } = view(0);
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(openNavigation).toHaveBeenCalledOnce();
    expect(container.querySelector(".jv-nav-dot")).toBeNull();
  });

  it("shows a dot, and says how many invitations are waiting", () => {
    const { container } = view(2);
    expect(
      screen.getByRole("button", { name: "Open navigation, 2 invitations" }),
    ).toBeTruthy();
    expect(container.querySelector(".jv-nav-dot")).not.toBeNull();
  });
});
