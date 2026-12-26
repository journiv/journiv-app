import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSpeechLanguage,
  getSpeechLanguages,
  getSpeechSupport,
  installSpeech,
  setSpeechLanguage,
  transcribe,
} from "./speechToText";

const files = vi.hoisted(() => new Map<string, string>());
const plugins = vi.hoisted(() => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    writeFile: vi.fn(),
    appendFile: vi.fn(),
    deleteFile: vi.fn(),
  },
  Preferences: { get: vi.fn(), set: vi.fn() },
  JournivSpeech: {
    getLanguages: vi.fn(),
    getSupport: vi.fn(),
    install: vi.fn(),
    transcribe: vi.fn(),
  },
}));
vi.mock("./nativePlugins", () => plugins);

function openInApp(platform: string) {
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => platform,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
  plugins.Filesystem.writeFile.mockImplementation(async ({ path, data }) => {
    files.set(path, atob(data));
  });
  plugins.Filesystem.appendFile.mockImplementation(async ({ path, data }) => {
    files.set(path, files.get(path) + atob(data));
  });
  plugins.Filesystem.deleteFile.mockImplementation(async ({ path }) => {
    files.delete(path);
  });
  plugins.Preferences.get.mockResolvedValue({ value: null });
  plugins.Preferences.set.mockResolvedValue(undefined);
  plugins.JournivSpeech.getLanguages.mockResolvedValue({
    languages: ["de-DE", "en-US"],
    preferred: "en-US",
  });
  openInApp("ios");
});
afterEach(() => vi.unstubAllGlobals());

describe("speech to text", () => {
  it.each(["browser", "android"])("isn’t offered in %s", async (where) => {
    if (where === "browser") vi.unstubAllGlobals();
    else openInApp(where);
    expect(await getSpeechLanguages()).toEqual([]);
    expect(await getSpeechLanguage()).toBeUndefined();
    expect(await getSpeechSupport("en-US")).toBe("unsupported");
    expect(await installSpeech("en-US")).toBe("unsupported");
    expect(await transcribe(new Blob(["x"]), "en-US")).toEqual({
      status: "unsupported",
    });
    expect(plugins.JournivSpeech.getSupport).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it("uses the phone’s language until another is chosen", async () => {
    expect(await getSpeechLanguage()).toBe("en-US");
    await setSpeechLanguage("de-DE");
    const [{ key, value }] = plugins.Preferences.set.mock.calls[0];
    plugins.Preferences.get.mockImplementation(async (options) => ({
      value: options.key === key ? value : null,
    }));
    expect(await getSpeechLanguage()).toBe("de-DE");
  });

  it("ignores a chosen language the phone no longer knows", async () => {
    plugins.Preferences.get.mockResolvedValue({ value: "fr-FR" });
    expect(await getSpeechLanguage()).toBe("en-US");
  });

  it("hands a long recording over in pieces, whole and in order", async () => {
    const bytes = new Uint8Array(2_000_000).map((_, i) => (i * 7) % 251);
    let received = "";
    plugins.JournivSpeech.transcribe.mockImplementation(async (options) => {
      received = files.get(`speech/${options.file}`) ?? "";
      expect(options.language).toBe("en-US");
      return { status: "done", text: "Hello." };
    });
    const answer = await transcribe(new Blob([bytes]), "en-US");
    expect(answer).toEqual({ status: "done", text: "Hello." });
    expect(received.length).toBe(bytes.length);
    expect(bytes.every((byte, i) => received.charCodeAt(i) === byte)).toBe(
      true,
    );
    expect(plugins.Filesystem.appendFile).toHaveBeenCalled();
  });

  it("leaves no part of a recording behind when it can’t be handed over", async () => {
    plugins.Filesystem.appendFile.mockRejectedValue(new Error("disk full"));
    const recording = new Blob([new Uint8Array(2_000_000)]);
    await expect(transcribe(recording, "en-US")).rejects.toThrow("disk full");
    expect(files.size).toBe(0);
    expect(plugins.JournivSpeech.transcribe).not.toHaveBeenCalled();
  });
});
