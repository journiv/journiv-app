import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests } from "../api/auth/session";
import { apiBaseUrl } from "../api/client/baseUrl";
import { configureApiClient } from "../api/client/config";
import { resolveMediaUrl } from "../lib/mediaUrl";
import { canOfferPlus, resetDistributionForTests } from "./distribution";
import { isNativeApp, nativePlatform } from "./env";
import { openExternalLinksInBrowser } from "./externalLinks";
import { initPlatform, markNativeDocument } from "./initPlatform";
import { saveBlobInApp, saveUrlInApp } from "./saveFile";
import {
  APP_VERSION_HEADER,
  appVersionHeaders,
  requestCredentials,
  resetAppVersionForTests,
} from "./request";
import {
  getServerUrl,
  hasServer,
  normalizeServerUrl,
  resetServerUrlForTests,
  saveServerUrl,
  ServerNotChosenError,
} from "./serverUrl";

const plugins = vi.hoisted(() => ({
  App: { getInfo: vi.fn() },
  Preferences: { get: vi.fn(), set: vi.fn() },
  Browser: { open: vi.fn() },
  Directory: { Cache: "CACHE" },
  FileTransfer: { downloadFile: vi.fn() },
  Filesystem: {
    mkdir: vi.fn(),
    getUri: vi.fn(),
    writeFile: vi.fn(),
    rmdir: vi.fn(),
  },
  Share: { share: vi.fn() },
  JournivShell: { getDistributionChannel: vi.fn() },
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
  plugins.Browser.open.mockResolvedValue(undefined);
  plugins.JournivShell.getDistributionChannel.mockResolvedValue({
    channel: "play",
  });
  plugins.Filesystem.mkdir.mockResolvedValue(undefined);
  plugins.Filesystem.rmdir.mockResolvedValue(undefined);
  plugins.Filesystem.writeFile.mockResolvedValue(undefined);
  plugins.Filesystem.getUri.mockImplementation(async ({ path }) => ({
    uri: `file:///cache/${path}`,
  }));
  plugins.FileTransfer.downloadFile.mockResolvedValue({});
  plugins.Share.share.mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetServerUrlForTests();
  resetAppVersionForTests();
  resetDistributionForTests();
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
        return Response.json({});
      }),
    );

    await configureApiClient().get({ url: "/api/v1/users/me" });
    expect(sent).toEqual([{ credentials: "omit", version: "1.2.3" }]);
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

describe("where the build came from", () => {
  it("allows Plus offers in a browser and a sideloaded app only", async () => {
    expect(canOfferPlus()).toBe(true);
    openInApp();
    for (const [channel, allowed] of [
      ["sideload", true],
      ["appstore", false],
      ["play", false],
    ] as const) {
      plugins.JournivShell.getDistributionChannel.mockResolvedValue({
        channel,
      });
      await initPlatform();
      expect(canOfferPlus()).toBe(allowed);
    }
  });

  it("allows none when the shell doesn't say", async () => {
    openInApp();
    vi.spyOn(console, "error").mockImplementation(() => {});
    plugins.JournivShell.getDistributionChannel.mockRejectedValue(new Error());
    await initPlatform();
    expect(canOfferPlus()).toBe(false);
  });
});

describe("saving a file", () => {
  const url =
    "https://journal.example.com/api/v1/export/1/download/signed?sig=a";
  const sharedName = () =>
    String(plugins.Share.share.mock.calls.at(-1)?.[0].files[0])
      .split("/")
      .at(-1);

  it("downloads straight to a file, then shares it", async () => {
    await saveUrlInApp(url, "Trip: Kraków/2026.pdf");
    const { path } = plugins.FileTransfer.downloadFile.mock.calls[0][0];
    expect(plugins.FileTransfer.downloadFile).toHaveBeenCalledWith({
      url,
      path,
    });
    expect(plugins.Share.share).toHaveBeenCalledWith({ files: [path] });
    expect(sharedName()).toBe("Trip- Kraków-2026.pdf");
    expect(plugins.Filesystem.rmdir).not.toHaveBeenCalled();
  });

  it("writes a file that is already in memory", async () => {
    await saveBlobInApp(new Blob(["%PDF"]), "entry.pdf");
    expect(plugins.Filesystem.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ directory: "CACHE", data: btoa("%PDF") }),
    );
  });

  it.each([
    ["../../etc/passwd", "-..-etc-passwd"],
    ["", "journiv"],
    [".pdf", "pdf"],
    [" ..", "journiv"],
    [" . .hidden.pdf ", "hidden.pdf"],
    [`${"あ".repeat(200)}.pdf`, `${"あ".repeat(60)}.pdf`],
  ])("makes %j a safe name", async (given, expected) => {
    await saveUrlInApp(url, given);
    expect(sharedName()).toBe(expected);
  });

  it("removes the file and reports a failed download", async () => {
    plugins.FileTransfer.downloadFile.mockRejectedValue(new Error("HTTP 403"));
    await expect(saveUrlInApp(url, "a.zip")).rejects.toThrow("HTTP 403");
    expect(plugins.Share.share).not.toHaveBeenCalled();
    expect(plugins.Filesystem.rmdir).toHaveBeenCalled();
  });

  it("doesn't take a cancelled download for a closed share sheet", async () => {
    plugins.FileTransfer.downloadFile.mockRejectedValue(new Error("Canceled"));
    await expect(saveUrlInApp(url, "a.zip")).rejects.toThrow("Canceled");
  });

  it("treats closing the share sheet as done", async () => {
    plugins.Share.share.mockRejectedValue(new Error("Share canceled"));
    await expect(saveUrlInApp(url, "a.zip")).resolves.toBeUndefined();
  });
});

describe("links to other sites", () => {
  // The listener stays on the document, as it does in the app.
  openExternalLinksInBrowser();

  function click(html: string) {
    document.body.innerHTML = html;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    // jsdom can't navigate; this runs after the listener under test.
    document.addEventListener("click", (e) => e.preventDefault(), {
      once: true,
    });
    const prevented = vi.spyOn(event, "preventDefault");
    document.querySelector("#target")?.dispatchEvent(event);
    return prevented.mock.calls.length > 1;
  }

  it("opens them over the app, from anywhere inside the link", async () => {
    expect(
      click('<a href="https://example.com/a"><b id="target">a</b></a>'),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(plugins.Browser.open).toHaveBeenCalledWith({
        url: "https://example.com/a",
      }),
    );
  });

  it.each([
    '<a id="target" href="/timeline">in the app</a>',
    '<a id="target" href="mailto:a@example.com">mail</a>',
    '<a id="target" href="https://">not an address</a>',
    '<button id="target">no link</button>',
  ])("leaves %s alone", async (html) => {
    expect(click(html)).toBe(false);
    await Promise.resolve();
    expect(plugins.Browser.open).not.toHaveBeenCalled();
  });
});
