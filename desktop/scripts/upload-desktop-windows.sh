#!/usr/bin/env bash
# Upload one desktop release's Windows files and write their scratch manifests, which release-desktop.yml's
# publish job merges with the other platforms' (docs/superpowers/specs/2026-10-19-windows-installer-design.md §2.2).
# It runs on ubuntu, so the Windows build runners never need gcloud.
#
# Usage: bash desktop/scripts/upload-desktop-windows.sh <X.Y.Z> <folder> [--bridge]
#   <folder> holds Tim-windows-x64.zip, Tim-windows-arm64.zip and Tim-install.exe.
#   --bridge: the bridge release (RELEASE.md, "Tim: the bridge release") also uploads Harness's shape on the old
#   desktop-windows-* keys, which every install from before Tim reads: each zip again with its launcher and icon named
#   Harness.exe and Harness.ico, the only root names an old updater takes, and the installer again as
#   harness-install.exe. Every byte inside is the same, so a signature made on Tim's files holds for these too.
# Environment, from release-desktop.yml's version job: ARTIFACT_PREFIX (harness/desktop/<version>, a candidate's
# prefix, or the disposable promotion check's), SCRATCH_PREFIX (harness/desktop/.ci/<run>-<attempt>),
# CDN_ASSET_BASE_URL and GCS_BUCKET.
set -euo pipefail
set +x

VERSION="${1:-}"
DIR="${2:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ -z "$DIR" ] || [ "$#" -lt 2 ] || [ "$#" -gt 3 ] \
    || { [ "$#" -eq 3 ] && [ "$3" != --bridge ]; }; then
  echo "usage: $0 <X.Y.Z> <folder with Tim-windows-x64.zip, Tim-windows-arm64.zip and Tim-install.exe> [--bridge]" >&2
  exit 2
fi
BRIDGE="${3:-}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
CDN_ASSET_BASE_URL="${CDN_ASSET_BASE_URL:-https://cdn.autonomous.ai}"
ARTIFACT_PREFIX="${ARTIFACT_PREFIX:-harness/desktop/$VERSION}"
SCRATCH_PREFIX="${SCRATCH_PREFIX:-}"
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
for tool in gcloud python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "error: $tool is required" >&2; exit 1; }
done

FILES=("$DIR/Tim-windows-x64.zip" "$DIR/Tim-windows-arm64.zip" "$DIR/Tim-install.exe")
for path in "${FILES[@]}"; do
  [ -f "$path" ] || { echo "error: $path is missing; nothing was uploaded." >&2; exit 1; }
done
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [ -n "$BRIDGE" ]; then
  mkdir "$WORK/bridge"
  # Entries are rewritten with their own names, times, modes and order, so a rerun derives the same bytes and skips
  # what it uploaded before.
  python3 - "$DIR" "$WORK/bridge" <<'PY'
import shutil
import sys
import zipfile

folder, out = sys.argv[1:3]
ROOT = {"Tim.exe": "Harness.exe", "Tim.ico": "Harness.ico"}
for arch in ("x64", "arm64"):
    with zipfile.ZipFile(f"{folder}/Tim-windows-{arch}.zip") as source, \
            zipfile.ZipFile(f"{out}/Harness-windows-{arch}.zip", "w") as target:
        for info in source.infolist():
            data = source.read(info)
            info.filename = ROOT.get(info.filename, info.filename)
            target.writestr(info, data, compress_type=info.compress_type)
shutil.copyfile(f"{folder}/Tim-install.exe", f"{out}/harness-install.exe")
PY
  FILES+=("$WORK/bridge/Harness-windows-x64.zip" "$WORK/bridge/Harness-windows-arm64.zip" "$WORK/bridge/harness-install.exe")
fi
for path in "${FILES[@]}"; do
  name="$(basename "$path")"
  case "$name" in
    *-windows-*.zip) python3 "$REPO/desktop/scripts/check-windows-zip.py" "$path" "$VERSION" "${name%%-*}" ;;
    *)
      [ "$(head -c 2 "$path")" = MZ ] || {
        echo "error: $path is not a Windows program; nothing was uploaded." >&2
        exit 1
      } ;;
  esac
done

# The one check before every versioned upload (#5382): nothing there uploads create-only, the same sha-256 skips
# (a rerun of the release goes on), other bytes fail naming the path and are never overwritten.
PUT_ONCE="$REPO/scripts/gcs_put_once.py"
mkdir "$WORK/parts"
python3 - "$WORK/parts" "$VERSION" "${CDN_ASSET_BASE_URL%/}/${ARTIFACT_PREFIX}" "${FILES[@]}" <<'PY'
import hashlib
import json
import pathlib
import sys

work, version, base, *paths = sys.argv[1:]
files = {pathlib.Path(path).name: pathlib.Path(path) for path in paths}


def entry(name):
    data = files[name].read_bytes()
    return dict(version=version, url=f"{base}/{name}", sha256=hashlib.sha256(data).hexdigest(), size=len(data))


# publish-desktop-manifest.py's PARTS and BRIDGE_PARTS: the installer comes from the x64 job, one x64 program for every PC.
parts = {
    "windows-x64.json": {"tim-windows-x64": "Tim-windows-x64.zip", "tim-windows-installer": "Tim-install.exe"},
    "windows-arm64.json": {"tim-windows-arm64": "Tim-windows-arm64.zip"},
}
if "harness-install.exe" in files:
    parts.update({
        "harness-windows-x64.json": {"desktop-windows-x64": "Harness-windows-x64.zip",
                                     "desktop-windows-installer": "harness-install.exe"},
        "harness-windows-arm64.json": {"desktop-windows-arm64": "Harness-windows-arm64.zip"},
    })
for name, keys in parts.items():
    part = {key: entry(file) for key, file in keys.items()}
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
