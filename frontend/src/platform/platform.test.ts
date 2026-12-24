import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokenFor } from "../test/accessToken";
import {
  attemptRefresh,
  resetSessionForTests,
  sessionStore,
  signOut,
} from "../api/auth/session";
import { apiBaseUrl } from "../api/client/baseUrl";
import { configureApiClient } from "../api/client/config";
import { resolveMediaUrl } from "../lib/mediaUrl";
import { isNativeApp, nativePlatform } from "./env";
import { initPlatform, markNativeDocument } from "./initPlatform";
import {
  APP_VERSION_HEADER,
  appVersionHeaders,
  requestCredentials,
  resetAppVersionForTests,
} from "./request";
import {
  forgetServerUrl,
  getServerUrl,
  hasServer,
  normalizeServerUrl,
  resetServerUrlForTests,
  saveServerUrl,
  ServerNotChosenError,
} from "./serverUrl";

const plugins = vi.hoisted(() => ({
  App: { getInfo: vi.fn() },
  Preferences: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
}));
vi.mock("./nativePlugins", () => plugins);

const KEY = "journiv.server-url.v1";

function openInApp(platform = "ios") {
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => platform,
  });
}

beforeEach(() => {
  plugins.App.getInfo.mockResolvedValue({ version: "1.2.3" });
  plugins.Preferences.get.mockResolvedValue({
    value: "https://journal.example.com",
  });
  plugins.Preferences.set.mockResolvedValue(undefined);
  plugins.Preferences.remove.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetServerUrlForTests();
  resetAppVersionForTests();
  resetSessionForTests();
  localStorage.clear();
  delete document.documentElement.dataset.native;
  delete document.documentElement.dataset.platform;
});

describe("in a browser", () => {
  it("changes nothing", async () => {
    markNativeDocument();
    await initPlatform();

    expect(isNativeApp()).toBe(false);
    expect(nativePlatform()).toBeUndefined();
    expect(document.documentElement.dataset.native).toBeUndefined();
    expect(plugins.Preferences.get).not.toHaveBeenCalled();
    expect(hasServer()).toBe(true);
    expect(apiBaseUrl()).toBe("");
    expect(requestCredentials()).toBe("include");
    expect(appVersionHeaders()).toEqual({});
  });

  it("is not the app when a web page only loads Capacitor's library", () => {
    vi.stubGlobal("Capacitor", {
      isNativePlatform: () => false,
      getPlatform: () => "web",
    });
    expect(isNativeApp()).toBe(false);
  });
});

describe("in the app", () => {
  it("marks the document with the platform", () => {
    openInApp("android");
    markNativeDocument();
    expect(document.documentElement.dataset.native).toBe("true");
    expect(document.documentElement.dataset.platform).toBe("android");
  });

  it("uses the saved server for requests and media", async () => {
    openInApp();
    await initPlatform();
    expect(plugins.Preferences.get).toHaveBeenCalledWith({ key: KEY });
    expect(apiBaseUrl()).toBe("https://journal.example.com");
    expect(resolveMediaUrl("/api/v1/media/1/signed?sig=a")).toBe(
      "https://journal.example.com/api/v1/media/1/signed?sig=a",
    );
  });

  it("allows a plain HTTP server on the home network", async () => {
    openInApp();
    plugins.Preferences.get.mockResolvedValue({
      value: "http://192.0.2.10:8000",
    });
    await initPlatform();
    expect(apiBaseUrl()).toBe("http://192.0.2.10:8000");
  });

  it("ignores a server address built into the web app", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://other.example.com");
    openInApp();
    await initPlatform();
    expect(apiBaseUrl()).toBe("https://journal.example.com");
  });

  it.each([null, "", "not a server"])(
    "refuses to make requests while the saved server is %j",
    async (value) => {
      openInApp();
      plugins.Preferences.get.mockResolvedValue({ value });
      await initPlatform();
      expect(hasServer()).toBe(false);
      expect(() => apiBaseUrl()).toThrow(ServerNotChosenError);
    },
  );

  it("starts even when the shell can't answer", async () => {
    openInApp();
    vi.spyOn(console, "error").mockImplementation(() => {});
    plugins.Preferences.get.mockRejectedValue(new Error("unavailable"));
    plugins.App.getInfo.mockRejectedValue(new Error("unavailable"));
    await expect(initPlatform()).resolves.toBeUndefined();
    expect(hasServer()).toBe(false);
    expect(appVersionHeaders()).toEqual({});
  });

  it("never sends a version that is not valid in a header", async () => {
    openInApp();
    plugins.App.getInfo.mockResolvedValue({ version: "1.2\nX-Other: 1" });
    await initPlatform();
    expect(appVersionHeaders()).toEqual({});
  });

  it("sends the version and never cookies", async () => {
    openInApp();
    await initPlatform();
    const sent: { credentials?: string; version: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sent.push({
          credentials: request.credentials,
          version: request.headers.get(APP_VERSION_HEADER),
        });
        return Response.json({ access_token: accessTokenFor("user-1") });
      }),
    );

    await configureApiClient().get({ url: "/api/v1/users/me" });
    await attemptRefresh();
    sessionStore.adopt({ accessToken: "a", userId: "user-1" });
    await signOut();

    expect(sent).toEqual(
      Array(3).fill({ credentials: "omit", version: "1.2.3" }),
    );
  });

  it("keeps the running page on its server until it reloads", async () => {
    openInApp();
    await initPlatform();
    await saveServerUrl("other.example.com/");
    expect(plugins.Preferences.set).toHaveBeenCalledWith({
      key: KEY,
      value: "https://other.example.com",
    });
    expect(getServerUrl()).toBe("https://journal.example.com");

    await forgetServerUrl();
    expect(plugins.Preferences.remove).toHaveBeenCalledWith({ key: KEY });
    expect(getServerUrl()).toBe("https://journal.example.com");
  });

  it("does not save something that isn't a server address", async () => {
    openInApp();
    await expect(saveServerUrl("ftp://example.com")).rejects.toThrow(TypeError);
    expect(plugins.Preferences.set).not.toHaveBeenCalled();
  });
});

describe("normalizeServerUrl", () => {
  it.each([
    ["journal.example.com", "https://journal.example.com"],
    ["  https://Journal.Example.com/  ", "https://journal.example.com"],
    ["https://journal.example.com:443", "https://journal.example.com"],
    ["journal.example.com:8443", "https://journal.example.com:8443"],
    ["http://192.0.2.10:8000/", "http://192.0.2.10:8000"],
    ["http://[2001:db8::1]:8000", "http://[2001:db8::1]:8000"],
    ["https://example.com/journiv//", "https://example.com/journiv"],
  ])("turns %s into %s", (input, expected) => {
    expect(normalizeServerUrl(input)).toBe(expected);
    expect(normalizeServerUrl(expected)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "two words",
    "ftp://example.com",
    "capacitor://localhost",
    "javascript:alert(1)",
    "https://user:pass@example.com",
    "https://example.com/?a=1",
    "https://example.com/#a",
  ])("refuses %j", (input) => {
    expect(normalizeServerUrl(input)).toBeNull();
  });
});
