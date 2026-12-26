import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  offerSharedContent,
  onSharedContent,
  sharedOps,
  takeSharedContent,
} from "./sharedContent";

const shell = vi.hoisted(() => ({
  takeSharedContent: vi.fn(),
  clearSharedContent: vi.fn(),
}));
vi.mock("../../platform/nativePlugins", () => ({
  Capacitor: { convertFileSrc: (path: string) => path },
  JournivShell: shell,
}));

const url = "https://example.com/seeds";

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

it("waits for the editor of a new entry and is delivered once", () => {
  offerSharedContent();
  const first = vi.fn();
  onSharedContent(first)();
  expect(first).toHaveBeenCalledTimes(1);

  const second = vi.fn();
  const stop = onSharedContent(second);
  expect(second).not.toHaveBeenCalled();
  offerSharedContent();
  expect(second).toHaveBeenCalledTimes(1);
  stop();
});

it("shows a link by its page's title", () => {
  expect(sharedOps({ text: "Seeds", url, files: [] })).toEqual([
    { insert: "Seeds", attributes: { link: url } },
    { insert: "\n" },
  ]);
});

it("keeps other text next to the link", () => {
  const link = [{ insert: url, attributes: { link: url } }, { insert: "\n" }];
  expect(sharedOps({ url, files: [] })).toEqual(link);
  expect(sharedOps({ text: url, url, files: [] })).toEqual(link);
  expect(sharedOps({ text: "One\nTwo", url, files: [] })).toEqual([
    { insert: "One\nTwo\n" },
    ...link,
  ]);
});

it("never makes a link of an unsafe address", () => {
  const unsafe = "javascript:alert(1)";
  expect(sharedOps({ text: "Hi", url: unsafe, files: [] })).toEqual([
    { insert: "Hi\n" },
  ]);
  expect(sharedOps({ url: unsafe, files: [] })).toEqual([]);
});

it("reads the files, then lets the shell delete them", async () => {
  shell.takeSharedContent.mockResolvedValue({
    shares: [
      { files: [{ path: "/a/1.png", name: "Tree.png", type: "image/png" }] },
      { text: "Later", files: [] },
    ],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("bytes")),
  );
  const { ops, files } = await takeSharedContent();
  expect(ops).toEqual([{ insert: "Later\n" }]);
  expect(files.map(({ name, type, size }) => [name, type, size])).toEqual([
    ["Tree.png", "image/png", 5],
  ]);
  expect(shell.clearSharedContent).toHaveBeenCalledTimes(1);

  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("gone")));
  await expect(takeSharedContent()).rejects.toThrow("gone");
  expect(shell.clearSharedContent).toHaveBeenCalledTimes(2);
});
