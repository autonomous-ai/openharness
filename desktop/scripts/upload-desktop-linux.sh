#!/usr/bin/env bash
# Upload one desktop release's Linux AppImages and write their two scratch manifests, which release-desktop.yml's
# publish job merges with the other platforms'. It holds the bucket write and no signing key: package-desktop-linux.sh
# built the files with neither, and sign-desktop-linux.sh signed them with the key and no bucket write.
#
# Usage: bash desktop/scripts/upload-desktop-linux.sh <X.Y.Z> <folder> [--bridge]
#   <folder> holds, for x64 and arm64, Tim-linux-<arch>.AppImage, its .sha256 (sha256sum form) and its .sig.
#   --bridge: the bridge release (RELEASE.md, "Tim: the bridge release") also uploads Harness-linux-<arch>.AppImage, with
#   its own .sha256 and .sig, on the old desktop-linux-<arch> keys every install from before Tim reads.
# Environment, from release-desktop.yml's version job: ARTIFACT_PREFIX (harness/desktop/<version>, a candidate's
# prefix, or the disposable promotion check's), SCRATCH_PREFIX (harness/desktop/.ci/<run>-<attempt>),
# CDN_ASSET_BASE_URL and GCS_BUCKET.
set -euo pipefail
set +x

VERSION="${1:-}"
DIR="${2:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ -z "$DIR" ] || [ "$#" -lt 2 ] || [ "$#" -gt 3 ] \
    || { [ "$#" -eq 3 ] && [ "$3" != --bridge ]; }; then
  echo "usage: $0 <X.Y.Z> <folder with Tim-linux-<x64|arm64>.AppImage, .sha256 and .sig> [--bridge]" >&2
  exit 2
fi
# Each shape: the file name's app and the parts' prefix. The keys follow: tim-linux-<arch>, desktop-linux-<arch>.
SHAPES=(Tim)
[ "$#" -eq 2 ] || SHAPES+=(Harness)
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

# The one check before every versioned upload (#5382): nothing there uploads create-only, the same sha-256 skips
# (a rerun of the release goes on), other bytes fail naming the path and are never overwritten.
PUT_ONCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/gcs_put_once.py"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Every file is checked, and both parts written, before the first upload, so a bad file uploads nothing.
python3 -I - "$WORK" "$VERSION" "${CDN_ASSET_BASE_URL%/}/${ARTIFACT_PREFIX}" "$DIR" "${SHAPES[@]}" <<'PY'
import base64
import hashlib
import json
import pathlib
import re
import sys

work, version, base, folder, *apps = sys.argv[1:]
# publish-desktop-manifest.py's PARTS and BRIDGE_PARTS.
SHAPES = {"Tim": ("tim", ""), "Harness": ("desktop", "harness-")}


def refuse(message):
    sys.exit(f"error: {message}; nothing was uploaded.")


for app, arch in ((app, arch) for app in apps for arch in ("x64", "arm64")):
    key_prefix, part_prefix = SHAPES[app]
    name = f"{app}-linux-{arch}.AppImage"
    path = pathlib.Path(folder) / name
    if not path.is_file():
        refuse(f"{path} is missing")
    with path.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    sums = pathlib.Path(folder) / f"{name}.sha256"
    # The whole line, file name included: sums that hold for the other arch's file must not pass for this one.
    if not sums.is_file() or sums.read_bytes() != f"{digest}  {name}\n".encode():
        refuse(f"{name} does not match its sums")
    try:
        text = (pathlib.Path(folder) / f"{name}.sig").read_text()
        if not re.fullmatch(r"[A-Za-z0-9+/]+={0,2}\n?", text):
            raise ValueError
        base64.b64decode(text.strip(), validate=True)
    except (OSError, ValueError):
        refuse(f"{name}.sig is not one line of base64")
    part = {f"{key_prefix}-linux-{arch}": dict(version=version, url=f"{base}/{name}", sha256=digest,
                                               size=path.stat().st_size, signature=text.strip())}
    (pathlib.Path(work) / f"{part_prefix}linux-{arch}.json").write_text(json.dumps(part, indent=2) + "\n")
PY

for app in "${SHAPES[@]}"; do
  for arch in x64 arm64; do
    OUTPUT="$DIR/$app-linux-$arch.AppImage"
    GCS_PATH="$ARTIFACT_PREFIX/$app-linux-$arch.AppImage"
    echo ">> uploading $app-linux-$arch.AppImage ($(wc -c < "$OUTPUT" | tr -d ' ') bytes) to gs://${GCS_BUCKET}/${GCS_PATH}"
    # A versioned file is immutable, because the CDN keeps the first bytes it served for a path (measured on 1.1.56,
    # 2026-09-18: one path, two zips, self-update broken). A rerun skips this file if it is there with the same bytes.
    python3 -I "$PUT_ONCE" "$OUTPUT" "gs://${GCS_BUCKET}/${GCS_PATH}"
  done
done
for part in "$WORK"/*.json; do
  python3 -I "$PUT_ONCE" "$part" "gs://${GCS_BUCKET}/${SCRATCH_PREFIX}/$(basename "$part")" \
    --cache-control "no-cache, no-store, must-revalidate" --content-type application/json
done
echo ">> Linux desktop $VERSION uploaded to gs://${GCS_BUCKET}/${ARTIFACT_PREFIX}/ and its parts to ${SCRATCH_PREFIX}/"
