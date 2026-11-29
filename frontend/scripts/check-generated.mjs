import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const generatedRoot = fileURLToPath(
  new URL("../src/api/generated/", import.meta.url),
);

async function snapshot(root) {
  const files = new Map();
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else {
        // Git's core.autocrlf turns checked-in LF into CRLF on Windows, while
        // the generator emits LF. Compare source content, not checkout EOLs.
        const contents = (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
        const digest = createHash("sha256").update(contents).digest("hex");
        files.set(relative(root, path), digest);
      }
    }
  }
  await visit(root);
  return files;
}

const before = await snapshot(generatedRoot);
const generation = spawnSync("npm", ["run", "api:generate"], {
  encoding: "utf8",
  shell: process.platform === "win32",
  stdio: "inherit",
});
if (generation.status !== 0) process.exit(generation.status ?? 1);
const after = await snapshot(generatedRoot);

const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
  (path) => before.get(path) !== after.get(path),
);
if (changed.length) {
  console.error(`Generated API output changed:\n${changed.join("\n")}`);
  process.exit(1);
}
console.log(`Generated API output is deterministic (${after.size} files).`);
