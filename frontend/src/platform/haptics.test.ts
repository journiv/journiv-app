import { beforeEach, describe, expect, it, vi } from "vitest";
import { isNativeApp } from "./env";
import { lightTap } from "./haptics";

const impact = vi.hoisted(() => vi.fn());
vi.mock("./env", () => ({ isNativeApp: vi.fn() }));
vi.mock("./nativePlugins", () => ({
  Haptics: { impact },
  ImpactStyle: { Light: "LIGHT" },
}));

describe("lightTap", () => {
  beforeEach(() => impact.mockReset());

  it("taps in the apps", async () => {
    vi.mocked(isNativeApp).mockReturnValue(true);
    lightTap();
    await vi.waitFor(() =>
      expect(impact).toHaveBeenCalledWith({ style: "LIGHT" }),
    );
  });

  it("does nothing in a browser", async () => {
    vi.mocked(isNativeApp).mockReturnValue(false);
    lightTap();
    await Promise.resolve();
    expect(impact).not.toHaveBeenCalled();
  });
});
