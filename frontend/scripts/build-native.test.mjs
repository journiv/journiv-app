import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  nativeIndexHtml,
  nativeIndexProblems,
  startupFiles,
} from "./build-native.mjs";

const page = readFileSync(
  path.join(import.meta.dirname, "..", "index.html"),
  "utf8",
);

describe("the mobile app's index.html", () => {
  it("allows scripts only from the app's own files", () => {
    const html = nativeIndexHtml(page);
    expect(nativeIndexProblems(html)).toEqual([]);
    expect(html).toContain("script-src 'self';");
    expect(html).not.toContain('rel="manifest"');
  });

  it("drops the manifest link the build adds to the page's own", () => {
    const built = page.replace(
      "</head>",
      '<link rel="manifest" href="/manifest.json"></head>',
    );
    expect(nativeIndexHtml(built)).not.toContain('rel="manifest"');
    const late = nativeIndexHtml(page).replace(
      "</head>",
      '<link rel="manifest" href="/manifest.json"></head>',
    );
    expect(nativeIndexProblems(late)).toEqual([
      "The page links to a web manifest, which the app has not",
    ]);
  });

  it("is refused without a policy, or with one that comes too late", () => {
    expect(nativeIndexProblems(page)).toEqual([
      "The page has no Content-Security-Policy",
    ]);
    const late = nativeIndexHtml(page).replace(
      "<head>",
      '<head><script src="/early.js"></script>',
    );
    expect(nativeIndexProblems(late)).toEqual([
      "The page loads something before its policy applies",
    ]);
  });

  it.each([
    "'unsafe-inline'",
    "'unsafe-eval'",
    "'wasm-unsafe-eval'",
    "https:",
    "https://cdn.example.com",
  ])("is refused when script-src allows %s", (source) => {
    const html = nativeIndexHtml(page, { "script-src": ["'self'", source] });
    expect(nativeIndexProblems(html)).toEqual([
      `script-src must not allow ${source}`,
    ]);
  });

  it.each([
    ["<script>run()</script>", "The page has an inline script"],
    [
      '<script src="https://cdn.example.com/a.js"></script>',
      "The page loads a script from elsewhere: https://cdn.example.com/a.js",
    ],
    [
      '<script src="//cdn.example.com/a.js"></script>',
      "The page loads a script from elsewhere: //cdn.example.com/a.js",
    ],
    ['<img src="/a.png" onerror="run()">', "inline event handler"],
  ])("is refused with %s", (markup, problem) => {
    const html = nativeIndexHtml(page).replace("</body>", `${markup}</body>`);
    expect(nativeIndexProblems(html).join()).toContain(problem);
  });
});

it("follows static imports from the page, but not lazy ones", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "native-build-"));
  try {
    await mkdir(path.join(directory, "assets"));
    const write = (name, text) => writeFile(path.join(directory, name), text);
    await write("index.html", '<script src="/assets/a.js"></script>');
    await write(
      "assets/a.js",
      'import{x}from"./b.js";import"./c.js";import("./lazy.js")',
    );
    await write("assets/b.js", "export{y}from`./d.js`");
    await write("assets/c.js", "");
    await write("assets/d.js", "");
    expect([...(await startupFiles(directory)).keys()].sort()).toEqual([
      "assets/a.js",
      "assets/b.js",
      "assets/c.js",
      "assets/d.js",
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
