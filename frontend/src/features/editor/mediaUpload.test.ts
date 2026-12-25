import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import * as serverUrl from "../../platform/serverUrl";
import {
  MediaUploadError,
  parseSupportedFormats,
  runWithConcurrency,
  uploadErrorMessage,
  uploadMedia,
} from "./mediaUpload";

type Listener = (event: Partial<ProgressEvent>) => void;

class FakeXhr {
  static instances: FakeXhr[] = [];
  status = 0;
  responseText = "";
  body: FormData | null = null;
  headers: Record<string, string> = {};
  method = "";
  url = "";
  private listeners: Record<string, Listener[]> = {};
  upload = {
    listeners: {} as Record<string, Listener[]>,
    addEventListener(type: string, listener: Listener) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(listener);
    },
    emit(type: string, event: Partial<ProgressEvent>) {
      for (const listener of this.listeners[type] ?? []) listener(event);
    },
  };

  constructor() {
    FakeXhr.instances.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(listener);
  }
  send(body: FormData) {
    this.body = body;
  }
  abort() {
    this.emit("abort", {});
  }
  emit(type: string, event: Partial<ProgressEvent> = {}) {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }
}

beforeEach(() => {
  FakeXhr.instances = [];
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  sessionStore.adopt({ accessToken: "tok", userId: "user-1" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStore.clear();
});

describe("uploadMedia", () => {
  it("sends the file to the server when the page is served elsewhere", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.example.com");
    void uploadMedia({ file: new File(["x"], "photo.jpg"), momentId: "m" });
    vi.unstubAllEnvs();
    expect(FakeXhr.instances[0].url).toBe(
      "https://journiv.example.com/api/v1/media/upload",
    );
  });

  it("posts multipart with the moment id and the bearer token", async () => {
    const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
    const handle = uploadMedia({
      file,
      momentId: "moment-1",
      altText: "A photo",
    });
    const xhr = FakeXhr.instances[0];

    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe("/api/v1/media/upload");
    expect(xhr.headers.Authorization).toBe("Bearer tok");
    // Without it the server answers 404 in a journal shared with you.
    expect(xhr.headers["X-Journiv-Features"]).toBe("sharing_v1");
    expect(xhr.body?.get("moment_id")).toBe("moment-1");
    expect(xhr.body?.get("alt_text")).toBe("A photo");
    expect(xhr.body?.get("file")).toBe(file);

    xhr.status = 201;
    xhr.responseText = JSON.stringify({
      id: "media-1",
      upload_status: "pending",
    });
    xhr.emit("load");
    await expect(handle.promise).resolves.toMatchObject({ id: "media-1" });
  });

  it("reports real progress and never invents a percentage", () => {
    const seen: Array<number | undefined> = [];
    uploadMedia({
      file: new File(["x"], "a.jpg"),
      momentId: "m",
      onProgress: (fraction) => seen.push(fraction),
    });
    const xhr = FakeXhr.instances[0];
    xhr.upload.emit("progress", {
      lengthComputable: true,
      loaded: 25,
      total: 100,
    });
    xhr.upload.emit("progress", {
      lengthComputable: false,
      loaded: 0,
      total: 0,
    });
    expect(seen).toEqual([0.25, undefined]);
  });

  it("says so when the phone stopped it in the background", async () => {
    const server = vi
      .spyOn(serverUrl, "getServerUrl")
      .mockReturnValue("https://journiv.example.com");
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const go = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const failure = async (native: boolean, resumed: boolean) => {
      vi.stubGlobal(
        "Capacitor",
        native ? { isNativePlatform: () => true } : undefined,
      );
      const { promise } = uploadMedia({
        file: new File(["x"], "a.jpg"),
        momentId: "m",
      });
      const xhr = FakeXhr.instances[FakeXhr.instances.length - 1];
      go("hidden");
      go("visible");
      if (resumed) xhr.upload.emit("progress", { lengthComputable: false });
      xhr.emit("error");
      return promise.catch((error: MediaUploadError) => error.kind);
    };
    expect(await failure(true, false)).toBe("backgrounded");
    // One that waited for others and started in the background.
    go("hidden");
    const { promise } = uploadMedia({
      file: new File(["x"], "b.jpg"),
      momentId: "m",
    });
    FakeXhr.instances[FakeXhr.instances.length - 1].emit("error");
    await expect(promise).rejects.toMatchObject({ kind: "backgrounded" });
    expect(await failure(true, true)).toBe("network");
    expect(await failure(false, false)).toBe("network");
    visibility.mockRestore();
    server.mockRestore();
  });

  it.each([
    [413, "too-large"],
    [415, "unsupported-type"],
    [400, "invalid"],
    [401, "unauthorized"],
    [404, "moment-missing"],
    [500, "server"],
  ])("maps HTTP %i to a human message", async (status, kind) => {
    const handle = uploadMedia({
      file: new File(["x"], "a.jpg"),
      momentId: "m",
    });
    const xhr = FakeXhr.instances[0];
    xhr.status = status;
    xhr.emit("load");
    await expect(handle.promise).rejects.toMatchObject({ kind });
    await handle.promise.catch((error) => {
      // Never surfaces raw backend text.
      expect(uploadErrorMessage(error)).not.toContain("HTTP");
      expect(uploadErrorMessage(error).length).toBeGreaterThan(0);
    });
  });

  it("distinguishes a user abort from a network failure", async () => {
    const handle = uploadMedia({
      file: new File(["x"], "a.jpg"),
      momentId: "m",
    });
    handle.abort();
    await expect(handle.promise).rejects.toMatchObject({ kind: "aborted" });
    expect(uploadErrorMessage(new MediaUploadError("aborted", ""))).toBe(
      "Upload cancelled.",
    );
  });

  it("settles a stalled upload as a network failure", async () => {
    const handle = uploadMedia({
      file: new File(["x"], "a.jpg"),
      momentId: "m",
    });
    FakeXhr.instances[0].emit("timeout");
    await expect(handle.promise).rejects.toMatchObject({ kind: "network" });
  });
});

describe("runWithConcurrency", () => {
  it("never exceeds the limit and still runs every task", async () => {
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const tasks = Array.from({ length: 7 }, (_, index) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      order.push(index);
      active -= 1;
    });

    await runWithConcurrency(tasks, 2);
    expect(peak).toBeLessThanOrEqual(2);
    expect(order).toHaveLength(7);
  });

  it("continues after a task rejects", async () => {
    const attempted: number[] = [];
    const tasks = [0, 1, 2].map((index) => async () => {
      attempted.push(index);
      if (index === 1) throw new Error("upload failed");
    });

    await expect(runWithConcurrency(tasks, 1)).resolves.toBeUndefined();
    expect(attempted).toEqual([0, 1, 2]);
  });
});

describe("parseSupportedFormats", () => {
  it("reads the backend's grouped extension list", () => {
    const parsed = parseSupportedFormats({
      images: [".jpg", ".png"],
      videos: [".mp4"],
      audio: [".m4a"],
    });
    expect(parsed).toEqual({
      images: [".jpg", ".png"],
      videos: [".mp4"],
      audio: [".m4a"],
    });
  });

  it("rejects anything that is not a list of extensions", () => {
    // The endpoint declares no response schema, so the shape is never trusted.
    expect(parseSupportedFormats(null)).toBeNull();
    expect(parseSupportedFormats({ images: "jpg" })).toBeNull();
    expect(parseSupportedFormats({ images: ["jpg", 3] })).toBeNull();
    expect(parseSupportedFormats({})).toBeNull();
  });
});
