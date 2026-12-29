#!/usr/bin/env bash
# Publish the `harness` adapter CLI that bundle-cli.sh left in cli/dist to a PUBLIC GCS bucket.
# Running daemons poll the manifest (ADAPTER_UPDATE_URL) and self-update within ~1 min. See RELEASE.md.
#
# Usage: METADATA_PATH=harness/cli/metadata.json bash cli/scripts/upload-cli.sh <X.Y.Z>
#   <X.Y.Z> is the version bundle-cli.sh baked in. This only reads the three files' bytes: it builds nothing and runs
#   none of them. GCS_BUCKET and the others below can be set from the environment.
# Prereqs: `gcloud storage` authenticated with WRITE access on the bucket; the
# bucket/objects must be public-read; `node` and `python3`.
set -euo pipefail

ADAPTER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # this package
CLI="$ADAPTER_DIR/dist/cli.js"
NOTIFY="$ADAPTER_DIR/dist/notify.mjs"
INBOX="$ADAPTER_DIR/dist/inbox.mjs"   # the Windows inbox follower; harness.exe runs it on its own

# --- GCS config (all overridable via env) ---
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
GCS_PUBLIC_BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${GCS_BUCKET}}"
# The manifest itself stays on the GCS origin (read below, and in the merge step) — daemons poll it
# every ~60s and this zone's CDN caps ANY cacheable response at ~31 days regardless of origin headers
# (verified live), which would silently delay self-update fleet-wide. The bundle files it points at are
# a different story: immutable once published (never re-upload over an existing version — see
# RELEASE.md), so CDN caching them is pure upside. Only CLI_URL/NOTIFY_URL/INBOX_URL below use this.
CDN_ASSET_BASE_URL="${CDN_ASSET_BASE_URL:-https://cdn.autonomous.ai}"
# Named by the caller: a dry run that forgot it must never write the manifest every daemon reads.
METADATA_PATH="${METADATA_PATH:?name the manifest to write, harness/cli/metadata.json for a release}"
OTA_KEY="${OTA_KEY:-cli}"   # must match ADAPTER_UPDATE_KEY in src/config/env.ts

VER="${1:-}"
if [[ $# -ne 1 || ! "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: $0 <X.Y.Z>" >&2
  exit 2
fi
for file in "$CLI" "$NOTIFY" "$INBOX"; do
  [ -f "$file" ] || { echo "error: cli/dist/${file##*/} is missing: run bundle-cli.sh first" >&2; exit 1; }
done

command -v node >/dev/null 2>&1 || { echo "error: node not found" >&2; exit 1; }

# --- GCS client: `gcloud storage`, and only `gcloud storage` ---
# gsutil was retired from this repo on 2026-09-17. It is a standalone Python tool that only
# understands gcloud's *user* and *service-account-key* credentials: it cannot use the
# external-account (federated) credential Workload Identity Federation issues, so every call fails
# under WIF while the identical `gcloud storage` call works — it is the same gcloud binary that
# performed the token exchange. Every release path here runs on WIF now. Do not reintroduce it.
command -v gcloud >/dev/null 2>&1 || {
  echo "error: gcloud not found — install/authenticate the gcloud SDK" >&2
  exit 1
}
gcloud storage --help >/dev/null 2>&1 || {
  echo "error: this gcloud is too old for 'gcloud storage' — update the gcloud SDK" >&2
  exit 1
}

# sha256_of: the publish scripts' one hash. gcs_manifest.py reads and writes the manifest (#5421, #5434), and
# gcs_put_once.py is the one check before every versioned upload (#5382): the same bytes already there skip, other bytes
# fail, and nothing is overwritten.
source "$ADAPTER_DIR/scripts/lib/gcs.sh"
PUT_ONCE="$ADAPTER_DIR/../scripts/gcs_put_once.py"
command -v python3 >/dev/null 2>&1 || { echo "error: python3 not found" >&2; exit 1; }

cleanup() { rm -f "${DST:-}"; }
trap cleanup EXIT

META_URL="${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
echo ">> releasing adapter version: $VER"

# --- Upload the three files + merge the manifest ---
CLI_GCS="harness/cli/${VER}/cli.js"
NOTIFY_GCS="harness/cli/${VER}/notify.mjs"
INBOX_GCS="harness/cli/${VER}/inbox.mjs"
CLI_URL="${CDN_ASSET_BASE_URL%/}/${CLI_GCS}"
NOTIFY_URL="${CDN_ASSET_BASE_URL%/}/${NOTIFY_GCS}"
INBOX_URL="${CDN_ASSET_BASE_URL%/}/${INBOX_GCS}"
CLI_SHA="$(sha256_of "$CLI")";     CLI_SIZE="$(wc -c < "$CLI" | tr -d ' ')"
NOTIFY_SHA="$(sha256_of "$NOTIFY")"; NOTIFY_SIZE="$(wc -c < "$NOTIFY" | tr -d ' ')"
INBOX_SHA="$(sha256_of "$INBOX")";   INBOX_SIZE="$(wc -c < "$INBOX" | tr -d ' ')"

# The entry first, then the one read of the manifest before any upload (gcs_manifest.py --check, #5434): a manifest
# that cannot be read or merged stops here, and so does a release older than the published one (the same bytes are
# skipped, not refused, so this is the check).
DST="$(mktemp)"   # removed by cleanup() on EXIT
# Pass paths/values via argv (NOT a heredoc through stdin — that would claim the pipe and blank the file).
node "$ADAPTER_DIR/scripts/cli-entry.mjs" "$DST" "$OTA_KEY" "$VER" \
  "$CLI_URL" "$CLI_SHA" "$CLI_SIZE" \
  "$NOTIFY_URL" "$NOTIFY_SHA" "$NOTIFY_SIZE" \
  "$INBOX_URL" "$INBOX_SHA" "$INBOX_SIZE"
python3 -I "$ADAPTER_DIR/../scripts/gcs_manifest.py" --check "gs://${GCS_BUCKET}/${METADATA_PATH}" keys "$DST" \
  --not-older "$VER" "$OTA_KEY"

echo ">> uploading cli.js ($CLI_SIZE bytes) + notify.mjs ($NOTIFY_SIZE bytes) + inbox.mjs ($INBOX_SIZE bytes)"
# Immutable per-version path — see the CDN_ASSET_BASE_URL note above. Long max-age here is what
# actually lets the CDN cache these instead of hitting GCS on every daemon's install/update.
# A path that already holds other bytes fails here and is never overwritten: the CDN keeps the first bytes it served
# for a path, so the fix is a new version. A rerun after a partial upload finds this build's own bytes and goes on.
# --sha256: each file must still be the bytes the manifest below names.
python3 -I "$PUT_ONCE" "$CLI"    "gs://${GCS_BUCKET}/${CLI_GCS}"    --sha256 "$CLI_SHA"
python3 -I "$PUT_ONCE" "$NOTIFY" "gs://${GCS_BUCKET}/${NOTIFY_GCS}" --sha256 "$NOTIFY_SHA"
python3 -I "$PUT_ONCE" "$INBOX"  "gs://${GCS_BUCKET}/${INBOX_GCS}"  --sha256 "$INBOX_SHA"

echo ">> merging manifest: gs://${GCS_BUCKET}/${METADATA_PATH}  (${OTA_KEY})"
# Written over the generation it was read at, read and merged again when another publish got there first, and never
# over a newer release published meanwhile (#5421).
python3 -I "$ADAPTER_DIR/../scripts/gcs_manifest.py" "gs://${GCS_BUCKET}/${METADATA_PATH}" keys "$DST" \
  --not-older "$VER" "$OTA_KEY"

echo ""
echo ">> published adapter $VER"
echo "   cli:      $CLI_URL  (sha256 $CLI_SHA)"
echo "   notify:   $NOTIFY_URL"
echo "   inbox:    $INBOX_URL"
echo "   manifest: $META_URL"
echo "   running daemons self-update to $VER within ~1 min."
