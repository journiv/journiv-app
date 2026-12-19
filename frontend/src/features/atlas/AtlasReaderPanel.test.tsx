import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../app/queryClient";
import { AtlasReaderPanel } from "./AtlasReaderPanel";

vi.mock("../../api/client/api", () => ({
  api: {
    moment: vi.fn(() => new Promise(() => {})),
    journals: vi.fn(() => new Promise(() => {})),
  },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: () => null,
}));

afterEach(() => vi.restoreAllMocks());

function open() {
  const onBack = vi.fn();
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <AtlasReaderPanel
        momentId="m1"
        siblings={[]}
        onBack={onBack}
        onSelectSibling={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return onBack;
}

it("keeps Escape from also closing the list it returns to", () => {
  const onBack = open();
  const later = vi.fn();
  document.addEventListener("keydown", later);
  fireEvent.keyDown(document.body, { key: "Escape" });
  document.removeEventListener("keydown", later);
  expect(onBack).toHaveBeenCalledOnce();
  expect(later).not.toHaveBeenCalled();
});

it("leaves Escape to a dialog open above it", () => {
  const onBack = open();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  fireEvent.keyDown(document.body, { key: "Escape" });
  dialog.remove();
  expect(onBack).not.toHaveBeenCalled();
});
