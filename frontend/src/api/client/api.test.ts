import { afterEach, describe, expect, it, vi } from "vitest";
import { finishPendingLogout } from "../auth/session";
import { api, filenameFromContentDisposition } from "./api";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("browser authentication contract", () => {
  const signIns: [string, () => Promise<unknown>][] = [
    ["password login", () => api.login("person@example.com", "password")],
    ["OIDC exchange", () => api.oidcExchange("one-time-ticket")],
  ];

  // The late answer to a sign-out would delete the new session's cookie.
  it.each(signIns)("%s waits for a sign-out", async (_name, authenticate) => {
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.test");
    localStorage.setItem("journiv.logout-pending.v1", "1");
    const paths: string[] = [];
    let answerLogout = (_response: Response) => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((request: RequestInfo | URL) => {
        const url = request instanceof Request ? request.url : String(request);
        paths.push(url.split("/").at(-1) ?? "");
        return url.endsWith("/logout")
          ? new Promise<Response>((resolve) => (answerLogout = resolve))
          : Promise.resolve(Response.json({ access_token: "a", user: {} }));
      }),
    );

    void finishPendingLogout();
    const signedIn = authenticate();
    await new Promise((resolve) => setTimeout(resolve));
    expect(paths).toEqual(["logout"]);

    answerLogout(Response.json({ message: "ok" }));
    await signedIn;
    expect(paths).toHaveLength(2);
  });

  it("signing in gives up on a sign-out that never answers", async () => {
    vi.useFakeTimers();
    try {
      vi.stubEnv("VITE_API_BASE_URL", "https://journiv.test");
      localStorage.setItem("journiv.logout-pending.v1", "1");
      let logoutSignal: AbortSignal | null | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((request: RequestInfo | URL, init?: RequestInit) => {
          if (request instanceof Request)
            return Promise.resolve(
              Response.json({ access_token: "a", user: {} }),
            );
          logoutSignal = init?.signal;
          return new Promise<Response>((_resolve, reject) =>
            logoutSignal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          );
        }),
      );

      void finishPendingLogout();
      // Without a sign-in waiting, a slow sign-out is never cut short.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(logoutSignal?.aborted).toBe(false);

      const signedIn = api.login("person@example.com", "password");
      await vi.advanceTimersByTimeAsync(5_000);
      await signedIn;
      expect(logoutSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(signIns)("identifies the PWA for %s", async (_name, authenticate) => {
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.test");
    let capturedRequest: Request | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL) => {
        capturedRequest =
          request instanceof Request ? request : new Request(request);
        return Response.json({ access_token: "access-token", user: {} });
      }),
    );

    await authenticate();

    expect(capturedRequest?.headers.get("X-Journiv-Client")).toBe("pwa");
    expect(capturedRequest?.credentials).toBe("include");
  });
});

describe("filenameFromContentDisposition", () => {
  it("decodes an RFC 5987 filename* value", () => {
    expect(
      filenameFromContentDisposition(
        "attachment; filename*=UTF-8''rainy%20morning.pdf",
      ),
    ).toBe("rainy morning.pdf");
  });

  it("decodes an RFC 8187 filename* value with a language tag", () => {
    expect(
      filenameFromContentDisposition(
        "attachment; filename*=UTF-8'en'r%C3%A9sum%C3%A9.pdf",
      ),
    ).toBe("résumé.pdf");
  });

  it("reads a plain ASCII filename= value", () => {
    expect(
      filenameFromContentDisposition(
        'attachment; filename="rainy-morning.pdf"',
      ),
    ).toBe("rainy-morning.pdf");
  });

  it("prefers the extended filename* when both are present", () => {
    expect(
      filenameFromContentDisposition(
        "attachment; filename=\"resume.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
      ),
    ).toBe("résumé.pdf");
  });

  it("falls back to the ASCII filename when the extended encoding is malformed", () => {
    expect(
      filenameFromContentDisposition(
        "attachment; filename=\"fallback.pdf\"; filename*=UTF-8''%E0%A4%A.pdf",
      ),
    ).toBe("fallback.pdf");
  });

  it("returns undefined when there is no usable filename", () => {
    expect(filenameFromContentDisposition(null)).toBeUndefined();
    expect(filenameFromContentDisposition("attachment")).toBeUndefined();
  });
});
