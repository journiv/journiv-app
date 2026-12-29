// The version of a released app, worked out from the server's. Phones compare
// the code, so it has to grow with every release: 0.1.0-beta.34 is 100034 and
// 0.1.0 itself is 100999.
//
//   node scripts/version.mjs name|code
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function versionCode(version) {
  const parts = version.match(/^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/);
  if (!parts) throw new Error(`Can't make a version code from ${version}`);
  const [major, minor, patch] = parts.slice(1, 4).map(Number);
  const beta = parts[4] === undefined ? 999 : Number(parts[4]);
  if (minor > 99 || patch > 99 || (parts[4] !== undefined && beta > 998))
    throw new Error(`${version} has no room in the version code`);
  return ((major * 100 + minor) * 100 + patch) * 1000 + beta;
}

export function serverVersion() {
  const project = readFileSync(
    new URL("../../pyproject.toml", import.meta.url),
    "utf8",
  );
  const version = project.match(/^version = "([^"]+)"/m)?.[1];
  if (!version) throw new Error("No version in pyproject.toml");
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = serverVersion();
  console.log(process.argv[2] === "code" ? versionCode(version) : version);
}
