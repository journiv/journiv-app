import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../../api/client/api";
import { ApiError } from "../../../api/client/errors";
import {
  saveBlobInBrowser,
  saveUrlInBrowser,
} from "../../../lib/saveInBrowser";
import { isNativeApp } from "../../../platform/env";
import { saveUrlInApp } from "../../../platform/saveFile";
import { photoWithPlace } from "../../../lib/photoWithPlace.fixture";
import { withoutPlace } from "../../../lib/withoutPlace";
import type { MediaViewerItem } from "./mediaViewerItem";
import { canShare, fileNameOf, shareMedia, shareProblem } from "./shareMedia";

vi.mock("../../../api/client/api", () => ({ api: { signMedia: vi.fn() } }));
vi.mock("../../../lib/saveInBrowser");
vi.mock("../../../lib/mediaUrl", () => ({
  serverAddress: (path: string) => `https://journal.example.com${path}`,
  resolveMediaUrl: (path: string) => path,
}));
vi.mock("../../../platform/saveFile");
vi.mock("../../../platform/env", async (load) => ({
  ...(await load<typeof import("../../../platform/env")>()),
  isNativeApp: vi.fn(() => false),
}));

const photo: MediaViewerItem = {
  id: "p",
  kind: "image",
  src: "/old",
  alt: "",
  mimeType: "image/jpeg",
  filename: "lake.jpeg",
};
const video: MediaViewerItem = {
  ...photo,
  id: "v",
  kind: "video",
  mimeType: "video/mp4",
  filename: "waves.mp4",
};

const share = vi.fn();
const answer = (status = 200) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(status === 200 ? "bytes" : null, {
        status,
        headers: { "Content-Type": "image/jpeg" },
      }),
  );

beforeEach(() => {
  vi.mocked(isNativeApp).mockReturnValue(false);
  vi.mocked(api.signMedia).mockResolvedValue({
    signed_url: "/api/v1/media/p/signed?sig=new",
    expires_at: 1,
  });
  share.mockReset().mockResolvedValue(undefined);
  Object.assign(navigator, { share, canShare: () => true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "canShare");
});

describe("shareMedia", () => {
  it("gives the app's share sheet a fresh address and the photo's own name", async () => {
    vi.mocked(isNativeApp).mockReturnValue(true);
    await shareMedia(photo);
    expect(saveUrlInApp).toHaveBeenCalledWith(
      "https://journal.example.com/api/v1/media/p/signed?sig=new",
      "lake.jpeg",
      withoutPlace,
    );
    await shareMedia(video);
    expect(saveUrlInApp).toHaveBeenLastCalledWith(
      expect.anything(),
      "waves.mp4",
      undefined,
    );
  });

  it("shares a photo as a file where the browser can", async () => {
    answer();
    await shareMedia(photo);
    const [{ files }] = share.mock.calls[0];
    expect(files[0].name).toBe("lake.jpeg");
    expect(saveBlobInBrowser).not.toHaveBeenCalled();
  });

  it("shares a photo without its place, and downloads the original", async () => {
    const original = photoWithPlace();
    const saved = async (file: Blob) =>
      new Uint8Array(await file.arrayBuffer());
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(original),
    );
    await shareMedia(photo);
    const shared = await saved(share.mock.calls[0][0].files[0]);
    expect(shared).toEqual(withoutPlace(original));
    expect(shared).not.toEqual(original);
    Reflect.deleteProperty(navigator, "canShare");
    await shareMedia(photo);
    const [blob] = vi.mocked(saveBlobInBrowser).mock.calls[0] ?? [];
    expect(await saved(blob as Blob)).toEqual(original);
  });

  it("does nothing more when the sheet is closed", async () => {
    answer();
    share.mockRejectedValue(new DOMException("closed", "AbortError"));
    await shareMedia(photo);
    expect(saveBlobInBrowser).not.toHaveBeenCalled();
  });

  it("downloads where the browser can't share, or no longer may", async () => {
    answer();
    share.mockRejectedValue(new DOMException("too late", "NotAllowedError"));
    await shareMedia(photo);
    expect(saveBlobInBrowser).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(navigator, "canShare");
    expect(canShare(photo)).toBe(false);
    await shareMedia(photo);
    expect(saveBlobInBrowser).toHaveBeenCalledTimes(2);
  });

  it("downloads a video in a browser without reading it", async () => {
    const fetched = answer();
    expect(canShare(video)).toBe(false);
    await shareMedia(video);
    expect(fetched.mock.calls[0][1]?.headers).toEqual({ Range: "bytes=0-0" });
    expect(saveUrlInBrowser).toHaveBeenCalledWith(
      expect.stringContaining("sig=new"),
      "waves.mp4",
    );
  });

  it("says when the file is gone", async () => {
    answer(404);
    const failure = await shareMedia(photo).catch(shareProblem);
    expect(failure).toBe("missing");
  });
});

describe("shareProblem", () => {
  it.each([
    [new ApiError("x"), "offline"],
    [new ApiError("x", { status: 503 }), "offline"],
    [new ApiError("x", { status: 404 }), "missing"],
    [new ApiError("x", { status: 500 }), "failed"],
    [{ code: "OS-PLUG-FLTR-0008" }, "offline"],
    [{ code: "OS-PLUG-FLTR-0010", data: { httpStatus: 404 } }, "missing"],
    [{ code: "OS-PLUG-FLTR-0010", data: { httpStatus: 500 } }, "failed"],
    [new Error("disk full"), "failed"],
  ])("%o is %s", (caught, problem) => {
    expect(shareProblem(caught)).toBe(problem);
  });
});

describe("fileNameOf", () => {
  it("keeps the name, and gives one where there is none", () => {
    expect(fileNameOf(photo)).toBe("lake.jpeg");
    expect(fileNameOf({ ...photo, filename: undefined })).toBe("photo.jpg");
    expect(fileNameOf({ ...video, filename: undefined })).toBe("video.mp4");
  });

  it("names an iPhone photo after what the server sends", () => {
    const heic = { ...photo, mimeType: "image/heic", filename: "IMG_1.HEIC" };
    expect(fileNameOf(heic)).toBe("IMG_1.webp");
    expect(fileNameOf(heic, "image/webp")).toBe("IMG_1.webp");
  });
});
