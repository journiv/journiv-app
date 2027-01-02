import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetSharedContent,
  offerSharedContent,
  onSharedContent,
  releaseSharedFile,
  returnSharedContent,
  sharedOps,
  takeSharedContent,
} from "./sharedContent";

const shell = vi.hoisted(() => ({
  takeSharedContent: vi.fn(),
  clearSharedContent: vi.fn(),
  discardSharedContent: vi.fn(),
}));
vi.mock("../../platform/nativePlugins", () => ({
  Capacitor: { convertFileSrc: (path: string) => path },
  JournivShell: shell,
}));

const url = "https://example.com/seeds";

beforeEach(() => {
  vi.resetAllMocks();
  shell.clearSharedContent.mockResolvedValue(undefined);
  shell.discardSharedContent.mockResolvedValue(undefined);
});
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

it("lets the shell delete a file once it is released, not before", async () => {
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
  expect(shell.clearSharedContent).not.toHaveBeenCalled();
  for (const file of [files[0], files[0], new File([], "Other.png")])
    releaseSharedFile(file);
  await vi.waitFor(() => expect(shell.clearSharedContent).toHaveBeenCalled());
  expect(shell.clearSharedContent.mock.calls).toEqual([
    [{ paths: ["/a/1.png"] }],
  ]);
});

const photo = (path: string) => ({ path, name: path, type: "image/png" });

it("keeps the rest when one file can’t be read", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  shell.takeSharedContent.mockResolvedValue({
    shares: [
      { files: [photo("bad"), photo("good")] },
      { text: "Hi", files: [] },
    ],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path === "bad") throw new Error("gone");
      return new Response("bytes");
    }),
  );
  const content = await takeSharedContent();
  expect(content.files.map(({ name }) => name)).toEqual(["good"]);
  expect(content.ops).toEqual([{ insert: "Hi\n" }]);
  expect(content.incomplete).toBe(true);
  // It would fail again at each start.
  expect(shell.clearSharedContent.mock.calls).toEqual([[{ paths: ["bad"] }]]);
  warn.mockRestore();
});

it("takes one share at a time", async () => {
  const steps: string[] = [];
  let finishReading = () => {};
  shell.takeSharedContent.mockImplementation(async () => {
    steps.push("take");
    return { shares: [{ files: [photo("a")] }] };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finishReading = resolve;
      });
      return new Response("bytes");
    }),
  );
  const first = takeSharedContent();
  const second = takeSharedContent();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(steps).toEqual(["take"]);
  finishReading();
  await first;
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  finishReading();
  await second;
  expect(steps).toEqual(["take", "take"]);
});

it("offers what an editor gave back to the next one, once", async () => {
  shell.takeSharedContent.mockResolvedValue({ shares: [] });
  const file = new File(["bytes"], "Tree.png");
  returnSharedContent({ ops: [], files: [file], incomplete: false });
  const next = vi.fn();
  onSharedContent(next)();
  expect(next).toHaveBeenCalledTimes(1);
  expect((await takeSharedContent()).files).toEqual([file]);
  expect((await takeSharedContent()).files).toEqual([]);
});

it("forgets what waits, was given back or is being read", async () => {
  shell.takeSharedContent.mockResolvedValue({ shares: [] });
  shell.takeSharedContent.mockResolvedValueOnce({
    shares: [{ text: "Secret", files: [photo("a")] }],
  });
  let finishReading = (_: Response) => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve) => {
          finishReading = resolve;
        }),
    ),
  );
  const reading = takeSharedContent();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  returnSharedContent({
    ops: [],
    files: [new File(["bytes"], "Tree.png")],
    incomplete: false,
  });
  await forgetSharedContent();
  expect(shell.discardSharedContent).toHaveBeenCalledTimes(1);
  finishReading(new Response("bytes"));

  const nothing = { ops: [], files: [], incomplete: false };
  expect(await reading).toEqual(nothing);
  const next = vi.fn();
  onSharedContent(next)();
  expect(next).not.toHaveBeenCalled();
  expect(await takeSharedContent()).toEqual(nothing);
});
