import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalMediaUrl,
  mediaBackgroundImage,
  mediaPath,
  resolveMediaUrl,
  serverAddress,
  serverMediaUrl,
} from "./mediaUrl";
import { resetServerUrlForTests } from "../platform/serverUrl";

const SIGNED = "/api/v1/media/a/signed?uid=u&exp=1&sig=s";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetServerUrlForTests();
});

describe("when the server also serves the page", () => {
  it("leaves every address exactly as the API sent it", () => {
    for (const source of [
      SIGNED,
      "/media/people/a%20b.jpg?v=1",
      "blob:http://localhost/1",
      "https://id.example.com/me.png",
      `${window.location.origin}${SIGNED}`,
      "",
    ]) {
      expect(resolveMediaUrl(source)).toBe(source);
      expect(canonicalMediaUrl(source)).toBe(source);
    }
  });

  it("passes a missing address on as undefined", () => {
    expect(resolveMediaUrl(null)).toBeUndefined();
    expect(resolveMediaUrl(undefined)).toBeUndefined();
  });

  it("recognizes only its own addresses", () => {
    expect(serverMediaUrl(SIGNED)?.pathname).toBe("/api/v1/media/a/signed");
    expect(serverMediaUrl(`${window.location.origin}${SIGNED}`)?.pathname).toBe(
      "/api/v1/media/a/signed",
    );
    expect(serverMediaUrl("https://tracker.example.com/x.png")).toBeNull();
    expect(serverMediaUrl("//tracker.example.com/x.png")).toBeNull();
    expect(serverMediaUrl("http://[")).toBeNull();
  });
});

describe.each([
  ["a plain address", "https://journiv.example.com"],
  ["a trailing slash", "https://journiv.example.com/"],
  ["the default port and capitals", "https://Journiv.Example.com:443"],
  ["a sub-path", "https://journiv.example.com/diary/"],
])("when the server is elsewhere, given with %s", (_name, base) => {
  const root = base.includes("diary")
    ? "https://journiv.example.com/diary"
    : "https://journiv.example.com";

  it("completes the server's own addresses and undoes it", () => {
    vi.stubEnv("VITE_API_BASE_URL", base);
    for (const source of [SIGNED, "/media/people/a%20b.jpg?v=1"]) {
      expect(resolveMediaUrl(source)).toBe(`${root}${source}`);
      expect(canonicalMediaUrl(`${root}${source}`)).toBe(source);
    }
  });

  it("does not touch local previews or other hosts", () => {
    vi.stubEnv("VITE_API_BASE_URL", base);
    for (const source of [
      "blob:http://localhost/1",
      "https://id.example.com/me.png",
      "https://journiv.example.com.evil.example/x.png",
    ]) {
      expect(resolveMediaUrl(source)).toBe(source);
      expect(canonicalMediaUrl(source)).toBe(source);
    }
  });

  it("recognizes only the server's addresses, not the page's", () => {
    vi.stubEnv("VITE_API_BASE_URL", base);
    for (const source of [SIGNED, `${root}${SIGNED}`]) {
      const url = serverMediaUrl(source);
      expect(`${url?.pathname}${url?.search}`).toBe(SIGNED);
    }
    for (const source of [
      `${window.location.origin}${SIGNED}`,
      "https://tracker.example.com/x.png",
      "//tracker.example.com/x.png",
    ]) {
      expect(serverMediaUrl(source)).toBeNull();
    }
  });

  it("compares resolved and root-relative forms as the same file", () => {
    vi.stubEnv("VITE_API_BASE_URL", base);
    expect(mediaPath(resolveMediaUrl(SIGNED))).toBe(mediaPath(SIGNED));
  });
});

it("reads an address the way the page will load it", () => {
  // jsdom's page is http, so the browser would load tracker.example.com.
  vi.stubEnv("VITE_API_BASE_URL", "https://journiv.example.com");
  expect(serverMediaUrl("https:tracker.example.com/a.png")).toBeNull();
  expect(serverMediaUrl("https:/tracker.example.com/a.png")).toBeNull();
});

it("refuses other apps on the host when the server is under a path", () => {
  vi.stubEnv("VITE_API_BASE_URL", "https://example.com/diary");
  for (const source of [
    `https://example.com${SIGNED}`,
    "https://example.com/other/tracker.png",
    "https://example.com/diary-old/a.png",
    "https://example.com/diary/../other/a.png",
    "/../other/a.png",
  ]) {
    expect(serverMediaUrl(source)).toBeNull();
  }
});

describe("mediaPath", () => {
  it("normalizes absolute and relative media URLs to their stable pathname", () => {
    expect(mediaPath("/api/v1/media/a/signed?sig=old")).toBe(
      "/api/v1/media/a/signed",
    );
    expect(
      mediaPath("https://journiv.example/api/v1/media/a/signed?sig=new"),
    ).toBe("/api/v1/media/a/signed");
  });
});

describe("mediaBackgroundImage", () => {
  it("resolves the address and cannot be closed early by it", () => {
    expect(mediaBackgroundImage(SIGNED)).toBe(`url("${SIGNED}")`);
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.example.com");
    expect(mediaBackgroundImage('/media/a"b.jpg')).toBe(
      'url("https://journiv.example.com/media/a%22b.jpg")',
    );
  });
});

describe("in the mobile app, with a server that has no HTTPS", () => {
  const inApp = (platform: string, server: string) => {
    vi.stubGlobal("Capacitor", {
      isNativePlatform: () => true,
      getPlatform: () => platform,
    });
    resetServerUrlForTests(server);
  };
  const relay = `${window.location.origin}/_journiv_media_`;

  it.each([
    ["http://192.0.2.7:8000", "192.0.2.7:8000"],
    ["http://journiv.example.com/diary", "journiv.example.com/diary"],
    ["http://[2001:db8::1]:8000", "[2001:db8::1]:8000"],
  ])("loads media through the Android shell for %s", (server, address) => {
    inApp("android", server);
    const loaded = resolveMediaUrl(SIGNED);
    expect(loaded).toBe(`${relay}/${address}${SIGNED}`);
    expect(new URL(loaded).href).toBe(loaded);
    expect(canonicalMediaUrl(loaded)).toBe(SIGNED);
    expect(canonicalMediaUrl(`${server}${SIGNED}`)).toBe(SIGNED);
    expect(mediaPath(loaded)).toBe("/api/v1/media/a/signed");
    for (const source of [SIGNED, loaded, `${server}${SIGNED}`]) {
      expect(serverMediaUrl(source)?.pathname).toBe("/api/v1/media/a/signed");
    }
    expect(serverAddress(SIGNED)).toBe(`${server}${SIGNED}`);
  });

  it("loads it from the server everywhere else", () => {
    inApp("android", "https://journiv.example.com");
    expect(resolveMediaUrl(SIGNED)).toBe(
      `https://journiv.example.com${SIGNED}`,
    );
    inApp("ios", "http://192.0.2.7:8000");
    expect(resolveMediaUrl(SIGNED)).toBe(`http://192.0.2.7:8000${SIGNED}`);
  });
});
