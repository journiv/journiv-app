// Turns the web build (dist/) into the files the mobile app bundles
// (dist-native/), and checks both. The two run the same code; only index.html
// differs, plus the service worker and web manifest, which the app has no use
// for.
//
//   npm run build:native     build, then package
//   npm run native:package   package an existing dist/
import { cp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The server's address is chosen by the user at runtime, so connections, images
// and media can go to any host. Scripts can't: `script-src` must stay exactly
// 'self'. Vault journals will add 'wasm-unsafe-eval' and nothing else.
const POLICY = {
  "default-src": ["'self'"],
  "script-src": ["'self'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "https:", "http:", "data:", "blob:"],
  "media-src": ["'self'", "https:", "http:", "blob:"],
  "font-src": ["'self'", "data:"],
  "connect-src": ["'self'", "https:", "http:"],
  "worker-src": ["'self'"],
  "frame-src": ["'none'"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
};
const ALLOWED_SCRIPT_SOURCES = new Set(["'self'"]);

const WEB_ONLY_FILES = ["service-worker.js", "manifest.json"];

function policyText(policy) {
  return Object.entries(policy)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

export function nativeIndexHtml(html, policy = POLICY) {
  const charset = /<meta charset="[^"]*"\s*\/?>/i;
  if (!charset.test(html)) throw new Error("index.html has no charset meta");
  // First thing after the charset: a policy covers only what follows it.
  return (
    html
      .replace(
        charset,
        (tag) =>
          `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${policyText(policy)}" />`,
      )
      // The build adds a second one to the one in the source.
      .replace(/\s*<link rel="manifest"[^>]*>/gi, "")
  );
}

/** What is wrong with the app's index.html, as a list of messages. */
export function nativeIndexProblems(source) {
  const html = source.replace(/<!--[\s\S]*?-->/g, "");
  const problems = [];
  const tag = html.match(
    /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/i,
  );
  if (!tag) return ["The page has no Content-Security-Policy"];
  const firstLoad = html.search(/<(script|link|style)\b/i);
  if (firstLoad !== -1 && firstLoad < tag.index)
    problems.push("The page loads something before its policy applies");

  const directives = new Map(
    tag[1].split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  const scripts = directives.get("script-src") ?? [];
  if (!scripts.includes("'self'")) problems.push("script-src lacks 'self'");
  for (const name of ["script-src", "script-src-elem", "script-src-attr"])
    for (const value of directives.get(name) ?? [])
      if (!ALLOWED_SCRIPT_SOURCES.has(value))
        problems.push(`${name} must not allow ${value}`);

  for (const [, attributes] of html.matchAll(/<script\b([^>]*)>/gi)) {
    const src = attributes.match(/\bsrc="([^"]*)"/i)?.[1];
    if (!src) problems.push("The page has an inline script");
    else if (!/^\/(?!\/)/.test(src))
      problems.push(`The page loads a script from elsewhere: ${src}`);
  }
  if (/<link rel="manifest"/i.test(html))
    problems.push("The page links to a web manifest, which the app has not");
  if (/<[^>]+\son[a-z]+\s*=/i.test(html))
    problems.push("The page has an inline event handler");
  return problems;
}

/** Files the web app downloads at startup: index.html's scripts and everything
 *  they import statically. */
export async function startupFiles(directory) {
  const html = await readFile(path.join(directory, "index.html"), "utf8");
  const queue = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(
    ([, file]) => file,
  );
  const seen = new Map();
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    const code = await readFile(path.join(directory, file), "utf8");
    seen.set(file, code);
    // `import{…}from"./x.js"`, `import"./x.js"`, `export{…}from"./x.js"`. A
    // dynamic `import("./x.js")` has a bracket and doesn't match.
    for (const [, target] of code.matchAll(
      /(?:\bfrom|\bimport)\s*["'`]\.\/([^"'`]+\.js)["'`]/g,
    ))
      queue.push(path.posix.join(path.posix.dirname(file), target));
  }
  return seen;
}

const isDirectory = (target) =>
  stat(target).then(
    (info) => info.isDirectory(),
    () => false,
  );

async function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const from = path.join(root, "dist");
  const to = path.join(root, "dist-native");
  if (!(await isDirectory(from)))
    throw new Error("dist/ is missing. Run `npm run build` first.");

  // Capacitor's own code, found by a name it keeps when minified.
  const marker = "CapacitorCustomPlatform";
  const assets = await readdir(path.join(from, "assets"));
  const nativeChunk = assets.find((name) =>
    /^nativePlugins-.*\.js$/.test(name),
  );
  if (
    !nativeChunk ||
    !(await readFile(path.join(from, "assets", nativeChunk), "utf8")).includes(
      marker,
    )
  )
    throw new Error("The app's native code is not in its own file any more");
  for (const [file, code] of await startupFiles(from))
    if (code.includes(marker))
      throw new Error(
        `The web app loads the mobile app's native code at startup (${file}). ` +
          "Import src/platform/nativePlugins.ts only with import().",
      );

  await rm(to, { recursive: true, force: true });
  await cp(from, to, { recursive: true });
  for (const name of WEB_ONLY_FILES)
    await rm(path.join(to, name), { force: true });

  const index = path.join(to, "index.html");
  const html = nativeIndexHtml(await readFile(index, "utf8"));
  const problems = nativeIndexProblems(html);
  if (problems.length > 0)
    throw new Error(`dist-native/index.html:\n  ${problems.join("\n  ")}`);
  await writeFile(index, html);
  console.log("Mobile app files are in dist-native/");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
