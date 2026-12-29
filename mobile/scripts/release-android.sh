#!/usr/bin/env bash
# Builds the signed Android app for a release: scripts/release-android.sh FOLDER
# Run `npm run sync:android` first. Needs ANDROID_HOME, JAVA_HOME and
#   JOURNIV_KEYSTORE           path of the signing key's file
#   JOURNIV_KEYSTORE_PASSWORD  its password
set -euo pipefail
: "${1:?folder for the app}" "${ANDROID_HOME:?}" "${JOURNIV_KEYSTORE:?}" "${JOURNIV_KEYSTORE_PASSWORD:?}"
export JOURNIV_KEYSTORE_PASSWORD
mkdir -p "$1"
out=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."

version=$(node scripts/version.mjs name)
code=$(node scripts/version.mjs code)
apk="$out/journiv-android-v$version.apk"
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -1)

(cd android && ./gradlew -q :app:assembleRelease \
  -PJOURNIV_VERSION_NAME="$version" -PJOURNIV_VERSION_CODE="$code")
"$tools/zipalign" -f -P 16 4 \
  android/app/build/outputs/apk/release/app-release-unsigned.apk "$apk"
"$tools/apksigner" sign --ks "$JOURNIV_KEYSTORE" \
  --ks-pass env:JOURNIV_KEYSTORE_PASSWORD --v4-signing-enabled false "$apk"

"$tools/apksigner" verify --print-certs "$apk"
built=$("$tools/aapt2" dump badging "$apk")
[[ $built == *"name='com.journiv.app' versionCode='$code' versionName='$version'"* ]]
echo "$apk"
