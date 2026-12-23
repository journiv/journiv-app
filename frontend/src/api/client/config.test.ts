import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokenFor } from "../../test/accessToken";
import { resetSessionForTests, sessionStore } from "../auth/session";
import { apiBaseUrl } from "./baseUrl";
import {
  CLIENT_FEATURES,
  CLIENT_FEATURES_HEADER,
  authenticatedFetch,
  configureApiClient,
} from "./config";

describe("credentialed API base URL", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts HTTPS and loopback HTTP URLs", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.example.com");
    expect(apiBaseUrl()).toBe("https://journiv.example.com");

    vi.stubEnv("VITE_API_BASE_URL", "http://127.0.0.1:8000");
    expect(apiBaseUrl()).toBe("http://127.0.0.1:8000");

    vi.stubEnv("VITE_API_BASE_URL", "http://127.0.0.2:8000");
    expect(apiBaseUrl()).toBe("http://127.0.0.2:8000");
  });

  it("rejects cross-origin LAN HTTP before credentials are configured", () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://192.168.1.10:8000");

    expect(() => apiBaseUrl()).toThrow(
      "VITE_API_BASE_URL must use HTTPS for credentialed cross-origin requests",
    );
  });
});

describe("authenticatedFetch", () => {
  const renewedAccess = accessTokenFor("user-1");

  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
    sessionStore.adopt({ accessToken: "expired-access", userId: "user-1" });
  });

  afterEach(() => vi.restoreAllMocks());

  it("uses one refresh request for concurrent 401 responses and retries both", async () => {
    let refreshCalls = 0;
    const fetchMock = vi.fn(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const candidate =
          request instanceof Request
            ? request
            : new Request(new URL(request.toString(), "http://journiv.test"));
        if (candidate.url.endsWith("/api/v1/auth/refresh")) {
          refreshCalls += 1;
          expect(init?.credentials).toBe("include");
          expect(init?.body).toBeUndefined();
          await Promise.resolve();
          return Response.json({ access_token: renewedAccess });
        }
        const headers = new Headers(init?.headers ?? candidate.headers);
        return headers.get("Authorization") === `Bearer ${renewedAccess}`
          ? Response.json({ ok: true })
          : new Response(null, { status: 401 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const [first, second] = await Promise.all([
      authenticatedFetch(
        new Request("http://journiv.test/api/v1/moments", {
          headers: { Authorization: "Bearer expired-access" },
        }),
      ),
      authenticatedFetch(
        new Request("http://journiv.test/api/v1/journals", {
          headers: { Authorization: "Bearer expired-access" },
        }),
      ),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(refreshCalls).toBe(1);
    expect(sessionStore.getAccessToken()).toBe(renewedAccess);
  });

  it("clears the session when refresh is rejected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL) => {
        const url =
          request instanceof Request ? request.url : request.toString();
        return new Response(null, {
          status: url.endsWith("/api/v1/auth/refresh") ? 401 : 401,
        });
      }),
    );

    const response = await authenticatedFetch(
      new Request("http://journiv.test/api/v1/moments"),
    );

    expect(response.status).toBe(401);
    expect(sessionStore.getAccessToken()).toBeNull();
    expect(sessionStore.readHint()).toBeNull();
  });

  it("leaves the session intact when refresh cannot reach the server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL) => {
        const url =
          request instanceof Request ? request.url : request.toString();
        if (url.endsWith("/api/v1/auth/refresh")) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(null, { status: 401 });
      }),
    );

    const response = await authenticatedFetch(
      new Request("http://journiv.test/api/v1/moments"),
    );

    expect(response.status).toBe(401);
    // A network error while refreshing is not proof of sign-out.
    expect(sessionStore.getAccessToken()).toBe("expired-access");
  });

  /** The API rejects every token except user-2's; a refresh returns user-2. */
  function stubServerSignedInAsUser2() {
    const token = accessTokenFor("user-2");
    const fetchMock = vi.fn(
      async (request: RequestInfo | URL, init?: RequestInit) => {
        const candidate = request instanceof Request ? request : undefined;
        const url = candidate?.url ?? request.toString();
        if (url.endsWith("/api/v1/auth/refresh"))
          return Response.json({ access_token: token });
        const headers = new Headers(init?.headers ?? candidate?.headers);
        return new Response(null, {
          status:
            headers.get("Authorization") === `Bearer ${token}` ? 200 : 401,
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const urls = () =>
      fetchMock.mock.calls.map(([request]) =>
        request instanceof Request ? request.url : request.toString(),
      );
    return { token, urls };
  }

  const createMoment = () =>
    authenticatedFetch(
      new Request("http://journiv.test/api/v1/moments", {
        method: "POST",
        body: "{}",
        headers: { Authorization: "Bearer expired-access" },
      }),
    );

  it("never resends a request as an account that another tab signed in", async () => {
    const { urls } = stubServerSignedInAsUser2();

    const response = await createMoment();

    expect(response.status).toBe(401);
    expect(urls().filter((url) => url.endsWith("/moments"))).toHaveLength(1);
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("never resends a request as an account that this tab signed in meanwhile", async () => {
    const { token, urls } = stubServerSignedInAsUser2();

    const pending = createMoment();
    sessionStore.adopt({ accessToken: token, userId: "user-2" });

    expect((await pending).status).toBe(401);
    expect(urls()).toHaveLength(1);
    expect(sessionStore.getAccessToken()).toBe(token);
  });

  it("does not refresh or resend for a signed-out tab", async () => {
    const { urls } = stubServerSignedInAsUser2();
    sessionStore.clear();

    expect((await createMoment()).status).toBe(401);
    expect(urls()).toHaveLength(1);
    expect(sessionStore.getAccessToken()).toBeNull();
  });
});

describe("configureApiClient", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("tells the server which features this client supports", async () => {
    sessionStore.adopt({ accessToken: "access", userId: "user-1" });
    const seen: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
        seen.push(
          new Headers(
            init?.headers ??
              (request instanceof Request ? request.headers : undefined),
          ),
        );
        return Response.json({ ok: true });
      }),
    );

    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.example.com");

    await configureApiClient().get({ url: "/api/v1/journals/" });

    expect(seen).toHaveLength(1);
    expect(seen[0].get(CLIENT_FEATURES_HEADER)).toBe(CLIENT_FEATURES);
    expect(seen[0].get("Authorization")).toBe("Bearer access");
  });
});
