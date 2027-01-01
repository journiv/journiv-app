#!/usr/bin/env bash
# Builds the iPhone app for AltStore and SideStore, and the source file they
# read: scripts/release-ios.sh FOLDER
# Run `npm run sync:ios` first.
#
# The app isn't signed: AltStore and SideStore sign it with the Apple ID of
# whoever installs it. A free one may have few apps and app parts, so this one
# goes without the share sheet, the widgets and health data (mobile/README.md).
set -euo pipefail
: "${1:?folder for the app}"
mkdir -p "$1"
out=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."

version=$(node scripts/version.mjs name)
code=$(node scripts/version.mjs code)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The bundle ID is given in case there is a Local.xcconfig.
xcodebuild build -quiet -project ios/App/App.xcodeproj -scheme App \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$work/build" CODE_SIGNING_ALLOWED=NO DEVELOPMENT_TEAM= \
  JOURNIV_BUNDLE_ID=com.journiv.app \
  MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$code"

mkdir "$work/Payload"
app="$work/Payload/Journiv.app"
cp -R "$work/build/Build/Products/Release-iphoneos/App.app" "$app"
rm -rf "$app/PlugIns"
# Without this the app doesn't offer health data (HealthData.swift).
plutil -remove NSHealthShareUsageDescription "$app/Info.plist"

# What has been signed could carry someone's Apple team.
if codesign -d "$app" 2>/dev/null || [ -e "$app/embedded.mobileprovision" ] ||
  [ -e "$app/_CodeSignature" ]; then
  echo "The app is signed, but must not be" >&2
  exit 1
fi

ipa="$out/journiv-ios-v$version.ipa"
rm -f "$ipa"
(cd "$work" && zip -qry "$ipa" Payload)
plutil -convert json -o "$work/Info.json" "$app/Info.plist"
node scripts/altstore-source.mjs "$work/Info.json" "$ipa" >"$out/altstore.json"
echo "$ipa"
if [ -z "${CI:-}" ]; then
  echo "Don't publish this one: it has the names of this computer's folders in it." >&2
fi
