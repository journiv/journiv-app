#!/usr/bin/env bash
# Download the pinned Journiv Plus module and check it before a release build.
#
#   GH_TOKEN=<token that can read the Plus repository> scripts/fetch_plus_module.sh
#
# Nothing is copied into app/plus/ unless every file matches its checksum below.
#
# To ship a new Plus build, replace the CHECKSUMS lines with the output of this
# command, and open a PR:
#
#   gh release view latest -R journiv/journiv-plus-features --json assets --jq \
#     '.assets[] | select(.name | contains("cpython-312")) | "\(.digest | ltrimstr("sha256:"))  \(.name)"'
#
# `latest` is a rolling release: publishing a new Plus build replaces its files.
# Until the checksums are updated, image builds then stop here and `:main` stays
# as it is. If RELEASE is changed to another tag, use that tag above too.
set -euo pipefail

REPO=journiv/journiv-plus-features
RELEASE=latest
CHECKSUMS="\
01107ea9af0e82051011d03d424f1a0e7f9b870befe92632377bd746d24c99f4  plus_features.cpython-312-aarch64-linux-gnu.so
c2631fdf3d00dd50222770cb8a50ab856f0d0c6db20decbab4be5f5ee9e4c05e  plus_features.cpython-312-x86_64-linux-gnu.so"

DEST="$(cd "$(dirname "$0")/.." && pwd)/app/plus"
DOWNLOADS="$(mktemp -d)"
trap 'rm -rf "$DOWNLOADS"' EXIT

patterns=()
while read -r _ name; do
  patterns+=(-p "$name")
done <<<"$CHECKSUMS"

gh release download "$RELEASE" -R "$REPO" "${patterns[@]}" -D "$DOWNLOADS"

# Also fails if a file is missing from the release.
if ! (cd "$DOWNLOADS" && sha256sum --strict -c - <<<"$CHECKSUMS"); then
  echo "ERROR: The Plus module in release '$RELEASE' isn't the pinned one."
  echo "If a new Plus build was published on purpose, update the checksums in scripts/fetch_plus_module.sh."
  exit 1
fi

mv "$DOWNLOADS"/*.so "$DEST/"
ls -lh "$DEST"/*.so
