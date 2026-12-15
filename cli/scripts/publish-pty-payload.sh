#!/usr/bin/env bash
# Publish the Windows pty payload that install.ps1 lays down in %USERPROFILE%\.harness\runtime\pty\<version>\.
# The payload is harness-pty.exe, harness-launch.exe, harness.exe (the `harness` command), the ConPTY pair
# (conpty.dll, OpenConsole.exe) and harness-serial.exe (serial/, the dial's serial port). This script
# publishes:
#   - one zip per architecture, files at its root, under <OBJECT_PREFIX>/pty/<version>/ (OBJECT_PREFIX is harness by
#     default; harness/staging keeps a staging build off the released paths). These are immutable, like every
#     versioned artifact here: the CDN keeps the first bytes it saw.
#   - the `pty` key of a manifest. That is STAGING by default (harness/staging/pty/metadata.json), which the
#     staging install.ps1 reads.
# A prerelease version (0.4.18-dev.win1) is published only with OBJECT_PREFIX and METADATA_PATH both under
# harness/staging/. Its manifest entry names the release core (0.4.18): that is the runtime\pty\<version>\ folder,
# and install.ps1 ($HarnessPtyVersionPattern) and ptyHost/launch.ts (VERSION_DIR) take only dotted numbers there, as
# windows-install-manifest.mjs does for a prerelease CLI.
# release.yml publishes a release here with OBJECT_PREFIX set to its staging prefix (harness/staging, or
# harness/staging-dry-run for a dry run), so a dry run never takes a real version's objects. The production manifest
# (harness/pty/metadata.json) is the owner's step, once the staging E2E passes: promote-pty-payload.sh <version> points
# it at those same objects and uploads nothing (its header gives the owner's whole production order). Each zip goes up
# through scripts/gcs_put_once.py (#5382, #5406): a rerun that builds the same bytes skips them and goes on; zips of
# other bytes at a taken name (running this again for production) are refused, and nothing is overwritten.
# DRY_RUN=1 DRY_RUN_OUT=<dir> builds and checks the zips, writes them and the manifest into <dir>, and touches no bucket.
set -euo pipefail

VERSION="${1:-}"
X64_DIR="${2:-}"
ARM64_DIR="${3:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$ ]] || [ -z "$X64_DIR" ] || [ -z "$ARM64_DIR" ]; then
  echo "usage: $0 <X.Y.Z[-prerelease]> <win32-x64 payload dir> <win32-arm64 payload dir>" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # cli/
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
CDN_ASSET_BASE_URL="${CDN_ASSET_BASE_URL:-https://cdn.autonomous.ai}"
METADATA_PATH="${METADATA_PATH:-harness/staging/pty/metadata.json}"
OBJECT_PREFIX="${OBJECT_PREFIX:-harness}"
DRY_RUN="${DRY_RUN:-0}"
if [ "$DRY_RUN" != 0 ] && [ "$DRY_RUN" != 1 ]; then
  echo "error: DRY_RUN must be 0 or 1, not '$DRY_RUN'; nothing was published." >&2
  exit 2
fi
# Only a pty manifest, production's or a staging prefix's: a typo must never rewrite the cli manifest every daemon polls.
[[ "$METADATA_PATH" =~ ^harness/(staging[a-z0-9-]*/)?pty/metadata\.json$ ]] || { echo "error: METADATA_PATH '$METADATA_PATH' is not a pty manifest (harness/pty/metadata.json, or one under a staging prefix)" >&2; exit 2; }
[[ "$OBJECT_PREFIX" =~ ^harness(/[a-z0-9_-]+)*$ ]] || { echo "error: OBJECT_PREFIX '$OBJECT_PREFIX' is not harness or a folder under it" >&2; exit 2; }
# The version folder install.ps1 lays the payload down in: the release core of a prerelease.
PTY_VERSION="${VERSION%%-*}"
if [ "$PTY_VERSION" != "$VERSION" ]; then
  if [[ ! "$OBJECT_PREFIX/" =~ ^harness/staging/ ]] || [[ ! "$METADATA_PATH" =~ ^harness/staging/ ]]; then
    echo "error: a prerelease ($VERSION) is published only under harness/staging/: set OBJECT_PREFIX and METADATA_PATH there; nothing was published." >&2
    exit 2
  fi
fi
# The payload, as install.ps1 ($HarnessPtyFiles) checks it.
FILES=(harness-pty.exe harness-launch.exe harness.exe conpty.dll OpenConsole.exe harness-serial.exe)

for command in node python3; do
  command -v "$command" >/dev/null 2>&1 || { echo "error: $command is required" >&2; exit 1; }
done
if [ "$DRY_RUN" != 1 ]; then
  command -v gcloud >/dev/null 2>&1 || { echo "error: gcloud not found; install and authenticate the gcloud SDK" >&2; exit 1; }
fi

source "$(dirname "${BASH_SOURCE[0]}")/lib/gcs.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
printf '{}' > "$WORK/entries.json"

PAIRS=("win32-x64=$X64_DIR" "win32-arm64=$ARM64_DIR")
UPLOADS=()
for pair in "${PAIRS[@]}"; do
  key="${pair%%=*}"
  dir="${pair#*=}"
  for file in "${FILES[@]}"; do
    [ -f "$dir/$file" ] || { echo "error: the $key payload in $dir has no $file" >&2; exit 1; }
  done
  zip="harness-pty-${VERSION}-${key}.zip"
  # Python's zipfile: the files at the zip's root, whatever OS this runs on (GNU tar cannot write zip). A fixed time
  # and mode, stored as before: the same files make the same bytes, so a rerun with the payload downloaded again finds
  # its own zip already there and goes on (#5406).
  ( cd "$dir" && python3 -I -c '
import sys, zipfile
out, *names = sys.argv[1:]
with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as archive:
    for name in names:
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.create_system = 3  # Unix, wherever this runs: the same files make the same zip on every OS
        info.external_attr = 0o644 << 16
        with open(name, "rb") as source:
            archive.writestr(info, source.read())
' "$WORK/$zip" "${FILES[@]}" )
  object="${OBJECT_PREFIX}/pty/${VERSION}/${zip}"
  url="${CDN_ASSET_BASE_URL%/}/${object}"
  sha="$(sha256_of "$WORK/$zip")"
  size="$(wc -c < "$WORK/$zip" | tr -d ' ')"
  UPLOADS+=("$zip|$object|$size|$sha")
  node "$ROOT/scripts/lib/runtimeManifest.mjs" entry "$WORK/entries.json" "$key" "$PTY_VERSION" "$url" "$sha" "$size"
done

if [ "$DRY_RUN" != 1 ]; then
  # The existing manifest: start from {} only when it is confirmed absent; any other failure aborts.
  fetch_manifest "gs://${GCS_BUCKET}/${METADATA_PATH}" "$WORK/metadata.json" "$METADATA_PATH"
  # Never back to an older payload: the same zips are skipped, not refused, so this is the check (runtimeManifest.mjs).
  node "$ROOT/scripts/lib/runtimeManifest.mjs" newer "$WORK/metadata.json" "$PTY_VERSION" pty.win32-x64 pty.win32-arm64
  for item in "${UPLOADS[@]}"; do
    IFS='|' read -r zip object size sha <<< "$item"
    echo ">> uploading $zip ($size bytes)"
    python3 -I "$ROOT/../scripts/gcs_put_once.py" "$WORK/$zip" "gs://${GCS_BUCKET}/${object}" --sha256 "$sha"
  done
fi
MANIFEST="$ROOT/../scripts/gcs_manifest.py"

if [ "$DRY_RUN" = 1 ]; then
  out="${DRY_RUN_OUT:?DRY_RUN=1 needs DRY_RUN_OUT, a folder for the zips and the manifest}"
  mkdir -p "$out"
  cp "$WORK"/harness-pty-*.zip "$out/"
  python3 -I "$MANIFEST" --local /dev/null "$out/metadata.json" platforms pty "$WORK/entries.json"
  echo ">> dry run: zips and manifest in $out"
  exit 0
fi
# Written over the generation it was read at, read and merged again when another publish got there first, and never over
# a newer payload published meanwhile (#5421).
python3 -I "$MANIFEST" "gs://${GCS_BUCKET}/${METADATA_PATH}" platforms pty "$WORK/entries.json" \
  --not-older "$PTY_VERSION" pty.win32-x64 pty.win32-arm64
echo ">> published the pty payload $VERSION to https://storage.googleapis.com/${GCS_BUCKET}/${METADATA_PATH}"
