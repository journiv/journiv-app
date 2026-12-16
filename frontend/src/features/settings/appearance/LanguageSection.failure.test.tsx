import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const setLanguageChoice = vi.fn<(choice: string) => Promise<boolean>>();
const real = await vi.importActual<typeof import("../../../app/i18n/i18n")>(
  "../../../app/i18n/i18n",
);

vi.mock("../../../app/i18n/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../app/i18n/i18n")>()),
  setLanguageChoice: (choice: string) => setLanguageChoice(choice),
}));

const { LanguageSection } = await import("./LanguageSection");

afterEach(async () => {
  setLanguageChoice.mockReset();
  await real.setLanguageChoice("");
});

function renderSection() {
  render(<LanguageSection />);
  return screen.getByLabelText<HTMLSelectElement>("Interface language");
}

describe("LanguageSection when a language can't be loaded", () => {
  it("puts the select back and says so", async () => {
    setLanguageChoice.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    const select = renderSection();

    await user.selectOptions(select, "pseudo");

    expect((await screen.findByRole("alert")).textContent).toContain(
      "couldn’t be loaded",
    );
    expect(select.value).toBe("");
  });

  it("ignores an older selection that fails after a newer one worked", async () => {
    let rejectOlder: (error: Error) => void = () => undefined;
    setLanguageChoice
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            rejectOlder = reject;
          }),
      )
      .mockImplementationOnce((choice) => real.setLanguageChoice(choice));
    const user = userEvent.setup();
    const select = renderSection();

    await user.selectOptions(select, "pseudo");
    await user.selectOptions(select, "en");
    rejectOlder(new Error("offline"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(select.value).toBe("en");
  });

  it("shows a switch that lands after the picker mounted again", async () => {
    let finish: () => void = () => undefined;
    setLanguageChoice.mockImplementationOnce(
      (choice) =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(real.setLanguageChoice(choice));
        }),
    );
    const user = userEvent.setup();
    const { unmount } = render(<LanguageSection />);
    await user.selectOptions(
      screen.getByLabelText<HTMLSelectElement>("Interface language"),
      "pseudo",
    );
    unmount();

    const select = renderSection();
    expect(select.value).toBe("");
    finish();

    await vi.waitFor(() => expect(select.value).toBe("pseudo"));
  });
});
