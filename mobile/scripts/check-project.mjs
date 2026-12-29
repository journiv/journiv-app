// Checks what must agree between this folder, ../frontend and the server, and
// that nobody's own signing details got into the project.
import { readFileSync } from "node:fs";
import { serverVersion, versionCode } from "./version.mjs";

const read = (file) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const problems = [];

const mobile = JSON.parse(read("package.json")).dependencies;
const frontend = JSON.parse(read("../frontend/package.json")).dependencies;
// The page talks to the native half of each plugin, so both must be the same.
for (const [name, version] of Object.entries(frontend))
  if (name.startsWith("@capacitor/") && mobile[name] !== version)
    problems.push(
      `${name} is ${version} in frontend/package.json but ${mobile[name] ?? "missing"} here`,
    );

const server = read("../pyproject.toml").match(/^version = "(\d+\.\d+\.\d+)/m);
const settings = read("ios/App/Journiv.xcconfig");
const gradleSettings = read("android/gradle.properties");
for (const [file, app] of [
  ["Journiv.xcconfig", settings.match(/^MARKETING_VERSION = (.+)$/m)?.[1]],
  [
    "gradle.properties",
    gradleSettings.match(/^JOURNIV_VERSION_NAME=(.+)$/m)?.[1],
  ],
])
  if (app !== server?.[1])
    problems.push(
      `The version in ${file} is ${app}, but the server is ${server?.[1]}`,
    );

// A release takes its version code from it (version.mjs).
try {
  versionCode(serverVersion());
} catch (error) {
  problems.push(error.message);
}

// iOS shows this one, not the display name, when someone signs in with single
// sign-on.
let plist = read("ios/App/App/Info.plist")
  .replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "")
  .replace(/<dict\s*>/, "");
// Leaves only the file's own keys: removes dictionaries from the inside out.
for (let before; before !== plist; ) {
  before = plist;
  plist = plist.replace(/<dict\s*>(?:(?!<dict\s*>)[\s\S])*?<\/dict\s*>/g, "");
}
if (!/<key>CFBundleName<\/key>\s*<string>Journiv<\/string>/.test(plist))
  problems.push("CFBundleName in Info.plist isn't Journiv");
const names = JSON.parse(read("ios/App/App/InfoPlist.xcstrings")).strings
  .CFBundleName?.localizations;
for (const [language, { stringUnit }] of Object.entries(names ?? {}))
  if (stringUnit?.value !== "Journiv")
    problems.push(`CFBundleName in InfoPlist.xcstrings isn't Journiv (${language})`);

for (const [file, text] of [
  ["Journiv.xcconfig", settings],
  ["project.pbxproj", read("ios/App/App.xcodeproj/project.pbxproj")],
])
  if (/DEVELOPMENT_TEAM|DevelopmentTeam|PROVISIONING_PROFILE/.test(text))
    problems.push(
      `${file} names an Apple team or profile. Put it in Local.xcconfig (README.md)`,
    );

for (const [file, text] of [
  ["gradle.properties", gradleSettings],
  ["build.gradle", read("android/app/build.gradle")],
])
  if (/signingConfig|storeFile|storePassword|keyPassword/.test(text))
    problems.push(`${file} names a signing key. It doesn't belong in git`);

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
