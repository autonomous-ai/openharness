#!/usr/bin/env bash
# Upload one desktop release's Windows files and write their scratch manifests, which release-desktop.yml's
# publish job merges with the other platforms' (docs/superpowers/specs/2026-10-19-windows-installer-design.md §2.2).
# It runs on ubuntu, so the Windows build runners never need gcloud.
#
# Usage: bash desktop/scripts/upload-desktop-windows.sh <X.Y.Z> <folder>
#   <folder> holds Tim-windows-x64.zip, Tim-windows-arm64.zip and Tim-install.exe.
# Environment, from release-desktop.yml's version job: ARTIFACT_PREFIX (harness/desktop/<version>, a candidate's
# prefix, or the disposable promotion check's), SCRATCH_PREFIX (harness/desktop/.ci/<run>-<attempt>),
# CDN_ASSET_BASE_URL and GCS_BUCKET. SIGN_RESULT, the sign-windows job's result, and FILES_SHA256: the upload takes only
# the files the signing job recorded, `<name>=<sha-256>` for the three in the order above with one space between, a
# kept Tim-install.exe's from the windows-installer job (#6363). A dot follows each character of a sum: GitHub may drop
# an output. The line may be empty only when sign-windows was `skipped`.
# INSTALLER_KEPT, `true` when Tim-install.exe is the last release's (#6348), and then INSTALLER_BUILT, who built it.
set -euo pipefail
set +x

VERSION="${1:-}"
DIR="${2:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ -z "$DIR" ] || [ "$#" -ne 2 ]; then
  echo "usage: $0 <X.Y.Z> <folder with Tim-windows-x64.zip, Tim-windows-arm64.zip and Tim-install.exe>" >&2
  exit 2
fi
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
CDN_ASSET_BASE_URL="${CDN_ASSET_BASE_URL:-https://cdn.autonomous.ai}"
ARTIFACT_PREFIX="${ARTIFACT_PREFIX:-harness/desktop/$VERSION}"
SCRATCH_PREFIX="${SCRATCH_PREFIX:-}"
SIGN_RESULT="${SIGN_RESULT:-}"
INSTALLER_KEPT="${INSTALLER_KEPT:-}"
INSTALLER_BUILT="${INSTALLER_BUILT:-}"
FILES_SHA256="${FILES_SHA256:-}"
if [[ ! "$GCS_BUCKET" =~ ^[a-z0-9][a-z0-9._-]*[a-z0-9]$ ]]; then
  echo "error: GCS_BUCKET must be a bucket name without a path; nothing was uploaded." >&2
  exit 2
fi
# The three destinations the version job makes, and nothing else: a release, a candidate, a promotion check.
if [[ ! "$ARTIFACT_PREFIX" =~ ^(harness/desktop/${VERSION//./\\.}|harness/desktop-candidates/[1-9][0-9]*-[1-9][0-9]*-[0-9a-f]{32}|harness/desktop/\.candidate-check/[1-9][0-9]*-[1-9][0-9]*/artifacts)$ ]]; then
  echo "error: ARTIFACT_PREFIX '$ARTIFACT_PREFIX' is not this release's, a candidate's or a promotion check's; nothing was uploaded." >&2
  exit 2
fi
if [[ ! "$SCRATCH_PREFIX" =~ ^harness/desktop/\.ci/[1-9][0-9]*-[1-9][0-9]*$ ]]; then
  echo "error: SCRATCH_PREFIX '$SCRATCH_PREFIX' is not harness/desktop/.ci/<run>-<attempt>; nothing was uploaded." >&2
  exit 2
fi
if [[ ! "$SIGN_RESULT" =~ ^(success|skipped)$ ]]; then
  echo "error: SIGN_RESULT '$SIGN_RESULT' is not success or skipped; nothing was uploaded." >&2
  exit 2
fi
# The signing job cannot run again: it signed its own input, and cleanup has taken the other platforms' parts away.
if [ "$SIGN_RESULT" = success ] || [ "$INSTALLER_KEPT" = true ]; then
  for name in Tim-windows-x64.zip Tim-windows-arm64.zip Tim-install.exe; do
    if [[ " $FILES_SHA256" != *" $name="[!\ ]* ]]; then
      job=sign-windows
      [ "$name $INSTALLER_KEPT" != "Tim-install.exe true" ] || job=windows-installer
      echo "error: $job handed on no sha256 of $name; nothing was uploaded: start a new run;" \
        "a release goes out as the next version." >&2
      exit 2
    fi
  done
fi
SUM='([0-9a-f]\.){64}'
if [ -n "$FILES_SHA256" ] &&
  [[ ! "$FILES_SHA256" =~ ^Tim-windows-x64\.zip=$SUM\ Tim-windows-arm64\.zip=$SUM\ Tim-install\.exe=$SUM$ ]]; then
  echo "error: FILES_SHA256 '$FILES_SHA256' does not name Tim-windows-x64.zip, Tim-windows-arm64.zip and Tim-install.exe" \
    "in this order, once each, as <name>=<64 lower-case hex, a dot after each>; nothing was uploaded." >&2
  exit 2
fi
BUILT='^$'
[ "$INSTALLER_KEPT" != true ] || BUILT='^[0-9]+\.[0-9]+\.[0-9]+$'
if [[ ! "$INSTALLER_BUILT" =~ $BUILT ]]; then
  echo "error: INSTALLER_BUILT '$INSTALLER_BUILT' must be X.Y.Z for a kept Tim-install.exe and empty for a new one; nothing was uploaded." >&2
  exit 2
fi
for tool in gcloud python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is required" >&2; exit 1; }
done

FILES=("$DIR/Tim-windows-x64.zip" "$DIR/Tim-windows-arm64.zip" "$DIR/Tim-install.exe")
for path in "${FILES[@]}"; do
  [ -f "$path" ] || {
    echo "error: $path is missing; nothing was uploaded: start a new run; a release goes out as the next version." >&2
    exit 1
  }
done
# Before any file is opened: each is the one that was recorded, or nothing goes up.
if [ -n "$FILES_SHA256" ]; then
  for path in "${FILES[@]}"; do
    name="$(basename "$path")"
    recorded=" $FILES_SHA256"
    recorded="${recorded#*" $name="}"
    recorded="${recorded%% *}"
    recorded="${recorded//./}"
    sum="$(sha256sum <"$path" | cut -d' ' -f1)"
    if [ "$sum" != "$recorded" ]; then
      echo "error: $name has sha256 $sum, not the recorded $recorded; nothing was uploaded: start a new run;" \
        "a release goes out as the next version." >&2
      exit 1
    fi
  done
fi
for path in "${FILES[@]}"; do
  case "$path" in
    *.zip) python3 -I "$REPO/desktop/scripts/check-windows-zip.py" "$path" "$VERSION" ;;
    *)
      [ "$(head -c 2 "$path")" = MZ ] || {
        echo "error: $path is not a Windows program; nothing was uploaded." >&2
        exit 1
      }
      # The check after publish reads the same, too late to stop a release.
      built="${INSTALLER_BUILT:-$VERSION}"
      python3 -I "$REPO/scripts/verify-desktop-release.py" "$built" --installer "$path" || {
        echo "error: $path is not the installer $built built; nothing was uploaded." >&2
        exit 1
      } ;;
  esac
done

# The one check before every versioned upload (#5382): nothing there uploads create-only, the same sha-256 skips
# (a rerun of the release goes on), other bytes fail naming the path and are never overwritten.
PUT_ONCE="$REPO/scripts/gcs_put_once.py"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/parts"
python3 -I - "$WORK/parts" "$VERSION" "${CDN_ASSET_BASE_URL%/}/${ARTIFACT_PREFIX}" "${INSTALLER_BUILT:-$VERSION}" \
  "${FILES[@]}" <<'PY'
import hashlib
import json
import pathlib
import sys

work, version, base, built, *paths = sys.argv[1:]
files = {pathlib.Path(path).name: pathlib.Path(path) for path in paths}


def entry(name):
    data = files[name].read_bytes()
    return dict(version=version, url=f"{base}/{name}", sha256=hashlib.sha256(data).hexdigest(), size=len(data))


# publish-desktop-manifest.py's PARTS: the installer goes with x64, one x64 program for every PC.
parts = {
    "windows-x64.json": {"tim-windows-x64": "Tim-windows-x64.zip", "tim-windows-installer": "Tim-install.exe"},
    "windows-arm64.json": {"tim-windows-arm64": "Tim-windows-arm64.zip"},
}
for name, keys in parts.items():
    part = {key: entry(file) for key, file in keys.items()}
    if installer := part.get("tim-windows-installer"):
        installer["built"] = built
    (pathlib.Path(work) / name).write_text(json.dumps(part, indent=2) + "\n")
PY

for FILE in "${FILES[@]}"; do
  name="$(basename "$FILE")"
  GCS_PATH="$ARTIFACT_PREFIX/$name"
  echo ">> uploading $name ($(wc -c < "$FILE" | tr -d ' ') bytes) to gs://${GCS_BUCKET}/${GCS_PATH}"
  # A versioned file is immutable, because the CDN keeps the first bytes it served for a path (upload-desktop.sh).
  # A rerun skips this file if it is there with the same bytes.
  python3 -I "$PUT_ONCE" "$FILE" "gs://${GCS_BUCKET}/${GCS_PATH}"
done
for part in "$WORK"/parts/*.json; do
  python3 -I "$PUT_ONCE" "$part" "gs://${GCS_BUCKET}/${SCRATCH_PREFIX}/$(basename "$part")" \
    --cache-control "no-cache, no-store, must-revalidate" --content-type application/json
done
echo ">> Windows desktop $VERSION uploaded to gs://${GCS_BUCKET}/${ARTIFACT_PREFIX}/ and its parts to ${SCRATCH_PREFIX}/"
