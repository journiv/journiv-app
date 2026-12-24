import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ProbeAnswer, probeServer } from "../../platform/authBridge";
import { checkServer, connectionSecurity } from "./checkServer";

vi.mock("../../platform/authBridge", () => ({ probeServer: vi.fn() }));

const CONFIG = "/api/v1/instance/config";
const current = JSON.stringify({
  oidc_enabled: false,
  capabilities: ["mobile_auth_v1", "mobile_cors_v1"],
  server_version: "0.1.0-beta.33",
});
let network: Record<string, ProbeAnswer>;

beforeEach(() => {
  network = {};
  vi.mocked(probeServer)
    .mockReset()
    .mockImplementation(
      async (server, path) =>
        network[`${server}${path}`] ??
        network[server] ?? { errorKind: "refused" },
    );
});

const probed = () =>
  vi.mocked(probeServer).mock.calls.map(([server]) => server);

describe("checkServer", () => {
  it("accepts a current server, preferring https", async () => {
    network["http://journal.example.com"] = { status: 200, body: current };
    network["https://journal.example.com"] = { status: 200, body: current };
    expect(await checkServer("journal.example.com")).toEqual({
      kind: "ok",
      url: "https://journal.example.com",
      security: "encrypted",
    });
  });

  it("finds a home server that has only http when no scheme was typed", async () => {
    network["http://192.168.1.10:8000"] = { status: 200, body: current };
    expect(await checkServer("192.168.1.10:8000")).toEqual({
      kind: "ok",
      url: "http://192.168.1.10:8000",
      security: "privateHttp",
    });
  });

  it("never gives up encryption someone asked for", async () => {
    network["http://journal.example.com"] = { status: 200, body: current };
    expect(await checkServer("https://journal.example.com")).toEqual({
      kind: "unreachable",
      reason: "refused",
    });
    network["https://journal.example.com"] = {
      status: 301,
      location: `http://journal.example.com${CONFIG}`,
    };
    expect(await checkServer("https://journal.example.com")).toEqual({
      kind: "notJourniv",
    });
  });

  it("follows a redirect to https and saves that address", async () => {
    network["http://journal.example.com"] = {
      status: 308,
      location: `https://journal.example.com${CONFIG}`,
    };
    network["https://journal.example.com"] = { status: 200, body: current };
    expect(await checkServer("http://journal.example.com")).toMatchObject({
      kind: "ok",
      url: "https://journal.example.com",
    });
  });

  it("stops at a sign-in page and at a redirect loop", async () => {
    network["https://a.example.com"] = {
      status: 302,
      location: "https://auth.example.com/login?next=a",
    };
    expect((await checkServer("https://a.example.com")).kind).toBe(
      "notJourniv",
    );
    network["https://a.example.com"] = {
      status: 302,
      location: `https://b.example.com${CONFIG}`,
    };
    network["https://b.example.com"] = {
      status: 302,
      location: `https://a.example.com${CONFIG}`,
    };
    expect((await checkServer("https://a.example.com")).kind).toBe(
      "notJourniv",
    );
  });

  it("accepts an address copied from a page, and a server under a path", async () => {
    network["https://journal.example.com"] = { status: 200, body: current };
    network["https://journal.example.com/timeline"] = {
      status: 200,
      body: "<!doctype html>",
    };
    expect(
      await checkServer("https://journal.example.com/timeline"),
    ).toMatchObject({ url: "https://journal.example.com" });
    // Every Journiv page has a query in its address.
    expect(
      await checkServer("journal.example.com/timeline?q=#a"),
    ).toMatchObject({ url: "https://journal.example.com" });

    network["https://example.com/journiv"] = { status: 200, body: current };
    expect(await checkServer("example.com/journiv/")).toMatchObject({
      url: "https://example.com/journiv",
    });
  });

  it("explains a server that only accepts its own name", async () => {
    network["http://192.168.1.10:8000"] = {
      status: 400,
      body: "Invalid host header",
    };
    expect(await checkServer("http://192.168.1.10:8000")).toEqual({
      kind: "wrongName",
    });
  });

  it("names the version of a server that is too old", async () => {
    network[`https://old.example.com${CONFIG}`] = {
      status: 200,
      body: JSON.stringify({ oidc_enabled: false }),
    };
    network["https://old.example.com/api/v1/health"] = {
      status: 200,
      body: JSON.stringify({ version: "0.1.0-beta.20" }),
    };
    expect(await checkServer("https://old.example.com")).toEqual({
      kind: "tooOld",
      version: "0.1.0-beta.20",
    });
    delete network["https://old.example.com/api/v1/health"];
    expect(await checkServer("https://old.example.com")).toEqual({
      kind: "tooOld",
      version: undefined,
    });
  });

  it.each([
    [{ status: 401 }, "blocked"],
    [{ status: 403 }, "blocked"],
    [{ status: 502 }, "serverError"],
    [{ status: 404 }, "notJourniv"],
    [{ status: 400, body: "Bad request" }, "notJourniv"],
    [{ status: 200, body: "[]" }, "notJourniv"],
    [{ status: 200, body: "null" }, "notJourniv"],
  ])("reads %j as %s", async (answer, kind) => {
    network["https://x.example.com"] = answer;
    expect((await checkServer("https://x.example.com")).kind).toBe(kind);
  });

  it("reports the https problem when neither address works", async () => {
    network["https://nas.example.com"] = { errorKind: "tls" };
    expect(await checkServer("nas.example.com")).toEqual({
      kind: "unreachable",
      reason: "tls",
    });
  });

  it("tries http when only the query mentions a scheme", async () => {
    network["http://nas.example.com"] = { status: 200, body: current };
    expect(
      await checkServer("nas.example.com/login?next=https://a.example.com"),
    ).toMatchObject({ url: "http://nas.example.com" });
  });

  it("waits only once for an address that never answers", async () => {
    vi.mocked(probeServer).mockReturnValue(new Promise(() => {}));
    void checkServer("192.168.1.10/timeline");
    expect(probed()).toEqual([
      "https://192.168.1.10/timeline",
      "https://192.168.1.10",
      "http://192.168.1.10/timeline",
      "http://192.168.1.10",
    ]);
  });

  it("finds a server under a path that has only http", async () => {
    network["http://nas.local/journiv"] = { status: 200, body: current };
    expect(await checkServer("nas.local/journiv")).toMatchObject({
      kind: "ok",
      url: "http://nas.local/journiv",
    });
  });

  it("finds a server under a path from the address of one of its pages", async () => {
    network["https://example.com/journiv"] = { status: 200, body: current };
    network["https://example.com"] = { status: 200, body: "<html>" };
    expect(
      await checkServer("https://example.com/journiv/moments/1/edit?from=x"),
    ).toMatchObject({ kind: "ok", url: "https://example.com/journiv" });
  });

  it("reports what a server answered over an address that didn't", async () => {
    network["http://192.168.1.10:8000"] = { status: 502 };
    expect(await checkServer("192.168.1.10:8000")).toEqual({
      kind: "serverError",
    });
    network["https://journal.example.com/timeline"] = { status: 404 };
    network["https://journal.example.com"] = { status: 401 };
    expect(await checkServer("https://journal.example.com/timeline")).toEqual({
      kind: "blocked",
    });
  });

  it("keeps a certificate problem over another page on plain http", async () => {
    network["https://nas.example.com"] = { errorKind: "tls" };
    network["http://nas.example.com"] = { status: 200, body: "<html>" };
    expect(await checkServer("nas.example.com")).toEqual({
      kind: "unreachable",
      reason: "tls",
    });
  });

  it("asks nobody about something that isn't an address", async () => {
    expect(await checkServer("my journal")).toEqual({ kind: "invalidAddress" });
    expect(probeServer).not.toHaveBeenCalled();
  });
});

describe("connectionSecurity", () => {
  it.each([
    "10.1.2.3",
    "127.0.0.1",
    "172.16.0.1",
    "172.31.255.1",
    "192.168.1.2",
    "169.254.1.1",
    "100.64.0.1",
    "nas",
    "nas.local",
    "journiv.home.arpa",
    "box.tail1234.ts.net",
    "[::1]",
    "[fd12:3456::1]",
    "[fe80::1]",
  ])("treats %s as a private network", (host) => {
    expect(connectionSecurity(`http://${host}:8000`)).toBe("privateHttp");
  });

  it.each([
    "172.32.0.1",
    "100.128.0.1",
    "8.8.8.8",
    "journal.example.com",
    "local.example.com",
    "[2001:db8::1]",
  ])("treats %s as the public internet", (host) => {
    expect(connectionSecurity(`http://${host}`)).toBe("publicHttp");
    expect(connectionSecurity(`https://${host}`)).toBe("encrypted");
  });
});
