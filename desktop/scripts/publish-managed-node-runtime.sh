#!/usr/bin/env bash
# Publish the macOS and Linux Node archives consumed by Harness Desktop's
# first-run provisioner. The desktop app trusts the sha256 in this manifest,
# never a downloaded checksum file at install time.
#
# Publishes to the STAGING manifest (harness/staging/runtime/metadata.json) unless METADATA_PATH says otherwise;
# production is an explicit METADATA_PATH=harness/runtime/metadata.json, after the staging E2E passes.
# Before any archive, SHASUMS256.txt's signature is checked against the pinned Node release keyring
# (cli/scripts/lib/verify-node-shasums.sh, which the Windows publisher shares), so it needs gpgv (GnuPG).
# DRY_RUN=1 downloads and verifies, prints the object paths and touches no bucket.
#
# Usage: bash scripts/publish-managed-node-runtime.sh 24.22.3
set -euo pipefail
set +x

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <Node version, e.g. 24.22.3>" >&2
  exit 2
fi

DRY_RUN="${DRY_RUN:-0}"
if [ "$DRY_RUN" != 0 ] && [ "$DRY_RUN" != 1 ]; then
  echo "error: DRY_RUN must be 0 or 1, not '$DRY_RUN'; nothing was published." >&2
  exit 2
fi

for command in curl shasum python3; do
  command -v "$command" >/dev/null 2>&1 || {
    echo "error: $command is required" >&2
    exit 1
  }
done
command -v gpgv >/dev/null 2>&1 || {
  echo "error: gpgv is required to check Node's signed SHASUMS256; install GnuPG" >&2
  exit 1
}

# --- GCS client: `gcloud storage`, and only `gcloud storage` ---
# gsutil was retired from this repo on 2026-09-17. It is a standalone Python tool that only
# understands gcloud's *user* and *service-account-key* credentials: it cannot use the
# external-account (federated) credential Workload Identity Federation issues, so every call fails
# under WIF while the identical `gcloud storage` call works — it is the same gcloud binary that
# performed the token exchange. Do not reintroduce it.
if [ "$DRY_RUN" != 1 ]; then
  command -v gcloud >/dev/null 2>&1 || { echo "error: gcloud not found — install/authenticate the gcloud SDK" >&2; exit 1; }
  gcloud storage --help >/dev/null 2>&1 || { echo "error: this gcloud is too old for 'gcloud storage' — update the gcloud SDK" >&2; exit 1; }
fi

# gcs_put_once.py: the one check before every versioned upload (#5382, #5406): the same bytes already there skip, other
# bytes fail, and nothing is overwritten. gcs_manifest.py: the one read and write of the manifest (#5421, #5434).
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
PUBLIC_BASE="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${GCS_BUCKET}}"
METADATA_PATH="${METADATA_PATH:-harness/staging/runtime/metadata.json}"
NODE_BASE="${NODE_DIST_BASE:-https://nodejs.org/dist}/v${VERSION}"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

# The one read of the manifest before any upload (#5434): one that cannot be read, or whose node entry is no object,
# stops here. Each archive goes up as it is fetched, so the change it checks is the node entry alone.
if [ "$DRY_RUN" != 1 ]; then
  printf '{}' > "$WORK_DIR/none.json"
  python3 -I "$REPO/scripts/gcs_manifest.py" --check "gs://${GCS_BUCKET}/${METADATA_PATH}" fields node "$WORK_DIR/none.json"
fi
curl -fsSL "$NODE_BASE/SHASUMS256.txt" -o "$WORK_DIR/SHASUMS256.txt"
curl -fsSL "$NODE_BASE/SHASUMS256.txt.sig" -o "$WORK_DIR/SHASUMS256.txt.sig"
bash "$REPO/cli/scripts/lib/verify-node-shasums.sh" "$WORK_DIR/SHASUMS256.txt" "$WORK_DIR/SHASUMS256.txt.sig"

declare -a ENTRIES=()
for pair in \
  "darwin:arm64:darwin-arm64" \
  "darwin:x64:darwin-x64" \
  "linux:arm64:linux-arm64" \
  "linux:x64:linux-x64"; do
  IFS=: read -r platform upstream_arch manifest_arch <<< "$pair"
  archive="node-v${VERSION}-${platform}-${upstream_arch}.tar.gz"
  archive_path="$WORK_DIR/$archive"
  curl -fsSL "$NODE_BASE/$archive" -o "$archive_path"
  expected="$(awk -v name="$archive" '$2 == name { print $1 }' "$WORK_DIR/SHASUMS256.txt")"
  actual="$(shasum -a 256 "$archive_path" | awk '{print $1}')"
  [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || {
    echo "error: official SHASUMS256.txt has no checksum for $archive" >&2
    exit 1
  }
  [[ "$actual" == "$expected" ]] || {
    echo "error: checksum mismatch for $archive" >&2
    exit 1
  }

  object_path="harness/runtime/node/v${VERSION}/$archive"
  url="${PUBLIC_BASE%/}/${object_path}"
  size="$(wc -c < "$archive_path" | tr -d ' ')"
  if [ "$DRY_RUN" = 1 ]; then
    echo ">> would upload $archive ($size bytes) to ${object_path}"
  else
    echo ">> uploading $archive ($size bytes)"
    python3 -I "$REPO/scripts/gcs_put_once.py" "$archive_path" "gs://${GCS_BUCKET}/${object_path}" --sha256 "$actual"
  fi
  ENTRIES+=("$manifest_arch|v$VERSION|$url|$actual|$size|node-v${VERSION}-${platform}-${upstream_arch}")
done

if [ "$DRY_RUN" = 1 ]; then
  echo ">> dry run: would merge the four entries into ${METADATA_PATH}; nothing uploaded"
  exit 0
fi


python3 -I - "$WORK_DIR/entries.json" "${ENTRIES[@]}" <<'PY'
import json, sys
dst, *entries = sys.argv[1:]
node = {}
for entry in entries:
    key, version, url, sha256, size, archive_root = entry.split("|", 5)
    node[key] = {"version": version, "url": url, "sha256": sha256, "size": int(size), "archiveRoot": archive_root}
with open(dst, "w") as f:
    json.dump(node, f)
PY
# Written over the generation it was read at, and read and merged again when another publish got there first: the
# Windows Node publisher writes this manifest too (#5421). Every other key and platform stays as read.
python3 -I "$REPO/scripts/gcs_manifest.py" "gs://${GCS_BUCKET}/${METADATA_PATH}" fields node "$WORK_DIR/entries.json"

echo ">> published managed Node v${VERSION}"
echo ">> manifest: ${PUBLIC_BASE%/}/${METADATA_PATH}"
