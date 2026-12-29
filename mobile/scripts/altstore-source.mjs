// Writes what AltStore and SideStore read to offer the app and its updates:
//   node scripts/altstore-source.mjs INFO.json APP.ipa
// It is attached to each release, so its address always leads to the newest:
// https://github.com/journiv/journiv-app/releases/latest/download/altstore.json
// The format: https://faq.altstore.io/developers/make-a-source
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const [infoFile, ipaFile] = process.argv.slice(2);
const info = JSON.parse(readFileSync(infoFile, "utf8"));
const ipa = readFileSync(ipaFile);
const version = info.CFBundleShortVersionString;
const repository = "https://github.com/journiv/journiv-app";
const iconURL = `https://raw.githubusercontent.com/journiv/journiv-app/v${version}/mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png`;

const source = {
  name: "Journiv",
  subtitle: "Private journaling on your own server",
  iconURL,
  website: "https://journiv.com",
  tintColor: "#405DE6",
  apps: [
    {
      name: "Journiv",
      bundleIdentifier: info.CFBundleIdentifier,
      developerName: "Swalab Tech",
      subtitle: "Private journaling on your own server",
      localizedDescription:
        "Write, record and look back on your journal, kept on your own Journiv server. You need a server that is already running.",
      iconURL,
      tintColor: "#405DE6",
      category: "lifestyle",
      versions: [
        {
          version,
          buildVersion: info.CFBundleVersion,
          date: new Date().toISOString().slice(0, 10),
          localizedDescription: `What's new: ${repository}/releases/tag/v${version}`,
          downloadURL: `${repository}/releases/download/v${version}/${basename(ipaFile)}`,
          size: ipa.length,
          sha256: createHash("sha256").update(ipa).digest("hex"),
          minOSVersion: info.MinimumOSVersion,
        },
      ],
      // AltStore refuses an app that asks for more than is listed here.
      appPermissions: {
        entitlements: [],
        privacy: Object.fromEntries(
          Object.entries(info).filter(([key]) =>
            /^NS.+UsageDescription$/.test(key),
          ),
        ),
      },
    },
  ],
};
console.log(JSON.stringify(source, null, 2));
