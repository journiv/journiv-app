import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client/api";
import { useSignedThumbnails } from "./useSignedThumbnails";

vi.mock("../../api/client/api", () => ({
  api: { batchSignMedia: vi.fn() },
}));

const future = () => Date.now() / 1000 + 3600;
const past = () => Date.now() / 1000 - 10;

function signed(ids: string[], expiresAt: number) {
  return {
    results: ids.map((id) => ({
      id,
      variant: "thumbnail",
      signed_url: `https://cdn.test/${id}.jpg`,
      expires_at: expiresAt,
    })),
    errors: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useSignedThumbnails", () => {
  it("signs the requested ids in one batch and serves them from get()", async () => {
    vi.mocked(api.batchSignMedia).mockResolvedValue(
      signed(["a", "b"], future()),
    );
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["a", "b"]));

    await waitFor(() =>
      expect(result.current.get("a")).toBe("https://cdn.test/a.jpg"),
    );
    expect(result.current.get("b")).toBe("https://cdn.test/b.jpg");
    expect(api.batchSignMedia).toHaveBeenCalledTimes(1);
    expect(api.batchSignMedia).toHaveBeenCalledWith([
      { id: "a", variant: "thumbnail" },
      { id: "b", variant: "thumbnail" },
    ]);
  });

  it("drops nullish ids and de-duplicates before signing", async () => {
    vi.mocked(api.batchSignMedia).mockResolvedValue(signed(["a"], future()));
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["a", "a", null, undefined]));

    await waitFor(() => expect(api.batchSignMedia).toHaveBeenCalledTimes(1));
    expect(api.batchSignMedia).toHaveBeenCalledWith([
      { id: "a", variant: "thumbnail" },
    ]);
  });

  it("does not re-sign an id that is already cached and valid", async () => {
    vi.mocked(api.batchSignMedia).mockResolvedValue(signed(["a"], future()));
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["a"]));
    await waitFor(() => expect(result.current.get("a")).toBeTruthy());

    act(() => result.current.ensure(["a"]));
    expect(api.batchSignMedia).toHaveBeenCalledTimes(1);
  });

  it("treats an expired URL as absent and re-signs it", async () => {
    vi.mocked(api.batchSignMedia).mockResolvedValueOnce(signed(["a"], past()));
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["a"]));
    await waitFor(() => expect(api.batchSignMedia).toHaveBeenCalledTimes(1));
    expect(result.current.get("a")).toBeUndefined();

    vi.mocked(api.batchSignMedia).mockResolvedValueOnce(
      signed(["a"], future()),
    );
    act(() => result.current.ensure(["a"]));
    await waitFor(() =>
      expect(result.current.get("a")).toBe("https://cdn.test/a.jpg"),
    );
    expect(api.batchSignMedia).toHaveBeenCalledTimes(2);
  });

  it("renews only expired URLs when the page is shown again", async () => {
    vi.mocked(api.batchSignMedia)
      .mockResolvedValueOnce(signed(["old"], past()))
      .mockResolvedValueOnce(signed(["valid"], future()))
      .mockResolvedValueOnce(signed(["old"], future()));
    const { result } = renderHook(() => useSignedThumbnails());
    act(() => result.current.ensure(["old"]));
    act(() => result.current.ensure(["valid"]));
    await waitFor(() => expect(result.current.get("valid")).toBeTruthy());

    act(() => void document.dispatchEvent(new Event("visibilitychange")));

    await waitFor(() => expect(result.current.get("old")).toBeTruthy());
    expect(api.batchSignMedia).toHaveBeenCalledTimes(3);
    expect(api.batchSignMedia).toHaveBeenLastCalledWith([
      { id: "old", variant: "thumbnail" },
    ]);
  });

  it("splits large id sets into batches of 100", async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `m${i}`);
    vi.mocked(api.batchSignMedia).mockImplementation((items) =>
      Promise.resolve(
        signed(
          items.map((item) => item.id),
          future(),
        ),
      ),
    );
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(ids));

    await waitFor(() => expect(api.batchSignMedia).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.batchSignMedia).mock.calls[0][0]).toHaveLength(100);
    expect(vi.mocked(api.batchSignMedia).mock.calls[2][0]).toHaveLength(30);
  });

  it("leaves ids unsigned when the batch call rejects", async () => {
    vi.mocked(api.batchSignMedia).mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["a"]));
    await waitFor(() => expect(api.batchSignMedia).toHaveBeenCalledTimes(1));
    expect(result.current.get("a")).toBeUndefined();

    // The failed id is retried on the next ensure, not stuck in-flight.
    vi.mocked(api.batchSignMedia).mockResolvedValueOnce(
      signed(["a"], future()),
    );
    act(() => result.current.ensure(["a"]));
    await waitFor(() =>
      expect(result.current.get("a")).toBe("https://cdn.test/a.jpg"),
    );
  });

  it("does not ask again at once for an id the server would not sign", async () => {
    vi.mocked(api.batchSignMedia).mockResolvedValue({
      results: [],
      errors: [],
    });
    const { result } = renderHook(() => useSignedThumbnails());

    act(() => result.current.ensure(["gone"]));
    await waitFor(() => expect(api.batchSignMedia).toHaveBeenCalledTimes(1));
    await act(async () => undefined);

    act(() => result.current.ensure(["gone"]));
    expect(api.batchSignMedia).toHaveBeenCalledTimes(1);
  });
});
