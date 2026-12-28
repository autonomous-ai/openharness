#!/usr/bin/env bash
# Promote a released Windows pty payload from staging to production, uploading nothing.
#
# release.yml's windows-staging job publishes the payload's zips under harness/staging/pty/<version>/ and points the
# STAGING manifest's `pty` key at them (publish-pty-payload.sh). Those objects are immutable, and a second
# publish-pty-payload.sh run would build zips of other bytes (zip file times) and be refused. So production names the
# same objects: this script reads the staging `pty` entries, checks that both are <version>, fetches each URL and
# checks its sha256 and size, then merges the two entries into the PRODUCTION manifest (harness/pty/metadata.json),
# keeping every other key and platform there. Production then depends on those staging objects: they must never be
# removed from harness/staging/pty/<version>/ while production names them. A version older than the one production
# holds is refused unless --allow-downgrade is given.
#
# Only a zip whose every file Windows found signed is promoted: PTY_SIGNED_ZIPS names them, `<key>=<sha256>` each,
# space-separated, a dot after each character of a sum, as cli/scripts/windows-ci/check-pty-signatures.ps1 prints them
# (release.yml's pty-signatures job runs it on a Windows runner). From 2026-11-04 to 11-09 production named an unsigned
# host, and Smart App Control then blocked harness-launch.exe, so Harness could neither start nor update itself on those
# computers.
#
# The owner's production order for Windows, once the staging E2E (docs/testing/windows-cli-e2e.md) has passed, and
# after the merge to main. Each step reads what the one before it published:
#   1. the Node runtime: run the "Node runtime for Windows" workflow (release-node-runtime-windows.yml) with
#      metadata_path harness/runtime/metadata.json;
#   2. the pty payload: run the "Release" workflow (release.yml) for <version> with promote_pty, which runs this
#      script on CI's federated credential after that run's staging read-back verified the zips and its pty-signatures
#      job their signatures; a maintainer's own gcloud still works too, with PTY_SIGNED_ZIPS from
#      check-pty-signatures.ps1 run on Windows (DRY_RUN=1 DRY_RUN_OUT=<dir> checks and writes nothing);
#   3. the installer: release.yml's promote-pty job publishes it after the host when <version> is the live CLI's
#      (bash cli/scripts/upload-install-ps1.sh --production by hand otherwise)
#
# Environment: GCS_BUCKET; STAGING_METADATA_PATH (harness/staging/pty/metadata.json); METADATA_PATH, the manifest
# promoted into (harness/pty/metadata.json); PTY_SIGNED_ZIPS, the zips found signed (above); DRY_RUN=1 with
# DRY_RUN_OUT=<dir> reads and checks, and writes nothing to the bucket. Needs gcloud (authenticated), curl and node.
set -euo pipefail

ALLOW_DOWNGRADE=0
if [ "${1:-}" = --allow-downgrade ]; then ALLOW_DOWNGRADE=1; shift; fi
VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ "$#" -ne 1 ]; then
  echo "usage: $0 [--allow-downgrade] <X.Y.Z>   (a release version: a prerelease stays on staging)" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # cli/
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
STAGING_METADATA_PATH="${STAGING_METADATA_PATH:-harness/staging/pty/metadata.json}"
METADATA_PATH="${METADATA_PATH:-harness/pty/metadata.json}"
DRY_RUN="${DRY_RUN:-0}"
if [ "$DRY_RUN" != 0 ] && [ "$DRY_RUN" != 1 ]; then
  echo "error: DRY_RUN must be 0 or 1, not '$DRY_RUN'; nothing was promoted." >&2
  exit 2
fi
# Only a pty manifest, production's or a staging prefix's: never the fleet's cli manifest or the Node one.
PTY_MANIFEST='^harness/(staging[a-z0-9-]*/)?pty/metadata\.json$'
[[ "$STAGING_METADATA_PATH" =~ $PTY_MANIFEST ]] || { echo "error: STAGING_METADATA_PATH '$STAGING_METADATA_PATH' is not a pty manifest" >&2; exit 2; }
[[ "$METADATA_PATH" =~ $PTY_MANIFEST ]] || { echo "error: METADATA_PATH '$METADATA_PATH' is not a pty manifest" >&2; exit 2; }
[ "$STAGING_METADATA_PATH" != "$METADATA_PATH" ] || { echo "error: the staging and the target manifest are the same ($METADATA_PATH)" >&2; exit 2; }

for command in node curl gcloud python3; do
  command -v "$command" >/dev/null 2>&1 || { echo "error: $command is required" >&2; exit 1; }
done
source "$(dirname "${BASH_SOURCE[0]}")/lib/gcs.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The staging manifest must be there: a promotion of nothing is a mistake, not a first publish.
if ! exists "gs://${GCS_BUCKET}/${STAGING_METADATA_PATH}"; then
  echo "error: there is no staging manifest at gs://${GCS_BUCKET}/${STAGING_METADATA_PATH}; nothing was promoted." >&2
  exit 1
fi
gcloud storage cp "gs://${GCS_BUCKET}/${STAGING_METADATA_PATH}" "$WORK/staging.json" >/dev/null
MANIFEST="$ROOT/../scripts/gcs_manifest.py"
# Never back to an older payload by mistake: a production entry newer than <version> needs --allow-downgrade.
NOT_OLDER=(--not-older "$VERSION" pty.win32-x64 pty.win32-arm64)
[ "$ALLOW_DOWNGRADE" != 1 ] || NOT_OLDER=()
# The one read of the target manifest before the zips are checked (gcs_manifest.py --check, #5434): one that cannot be
# read stops here ({} only when it is confirmed absent), and so does an older payload without --allow-downgrade.
printf '{}' > "$WORK/none.json"
if ! checked="$(python3 -I "$MANIFEST" --check "gs://${GCS_BUCKET}/${METADATA_PATH}" fields pty "$WORK/none.json" \
                  ${NOT_OLDER[@]+"${NOT_OLDER[@]}"} 2>&1)"; then
  printf '%s\n' "$checked" >&2
  case "$checked" in
    *"is older than the published"*) echo "error: to go back to $VERSION, run again with --allow-downgrade. Nothing was promoted." >&2 ;;
    *) echo "error: nothing was promoted (the reason is above)." >&2 ;;
  esac
  exit 1
fi

printf '{}' > "$WORK/entries.json"
for key in win32-x64 win32-arm64; do
  # version, url, sha256 and size of the staging entry, one per line, or an error saying what is wrong with it.
  if ! fields="$(node - "$WORK/staging.json" "$key" "$VERSION" <<'JS'
const [file, key, version] = process.argv.slice(2)
const entry = (JSON.parse(require('node:fs').readFileSync(file, 'utf8')).pty || {})[key]
if (!entry) { console.error(`the staging manifest has no pty entry for ${key}`); process.exit(1) }
if (entry.version !== version) { console.error(`the staging ${key} pty entry is ${entry.version}, not ${version}`); process.exit(1) }
// The zip release.yml published for this version and architecture, over https.
const zip = `/pty/${version}/harness-pty-${version}-${key}.zip`
if (typeof entry.url !== 'string' || !entry.url.startsWith('https://') || !entry.url.endsWith(zip)) {
  console.error(`the staging ${key} pty entry's url is not this version's zip over https: ${entry.url}`); process.exit(1)
}
console.log([entry.version, entry.url, entry.sha256, entry.size].join('\n'))
JS
)"; then
    echo "error: nothing was promoted." >&2
    exit 1
  fi
  { read -r version; read -r url; read -r sha; read -r size; } <<< "$fields"
  case " ${PTY_SIGNED_ZIPS:-} " in
    *" $key=$(printf %s "$sha" | sed 's/./&./g') "*) ;;
    *) echo "error: the $key zip of $VERSION (sha256 $sha) is not one Windows found signed (PTY_SIGNED_ZIPS): rerun the job pty-signatures, or run cli/scripts/windows-ci/check-pty-signatures.ps1 -Version $VERSION on Windows; nothing was promoted." >&2
       exit 1 ;;
  esac
  echo ">> checking $key: $url"
  curl -fsSL --retry 3 --retry-all-errors --max-time 300 -H 'Cache-Control: no-cache' "$url" -o "$WORK/$key.zip" \
    || { echo "error: could not fetch $url; nothing was promoted." >&2; exit 1; }
  got_sha="$(sha256_of "$WORK/$key.zip")"
  got_size="$(wc -c < "$WORK/$key.zip" | tr -d ' ')"
  if [ "$got_sha" != "$sha" ] || [ "$got_size" != "$size" ]; then
    echo "error: $url serves $got_size bytes with sha256 $got_sha, where the staging manifest says $size bytes, $sha; nothing was promoted." >&2
    exit 1
  fi
  # The same checks every publish makes on an entry (https, a hex sha256, a real size).
  node "$ROOT/scripts/lib/runtimeManifest.mjs" entry "$WORK/entries.json" "$key" "$version" "$url" "$sha" "$size"
done

if [ "$DRY_RUN" = 1 ]; then
  out="${DRY_RUN_OUT:?DRY_RUN=1 needs DRY_RUN_OUT, a folder for the manifest}"
  mkdir -p "$out"
  # The manifest the write would make, from the bucket's own (gcs_manifest.py --check --preview).
  python3 -I "$MANIFEST" --check "gs://${GCS_BUCKET}/${METADATA_PATH}" fields pty "$WORK/entries.json" \
    --preview "$out/metadata.json" ${NOT_OLDER[@]+"${NOT_OLDER[@]}"}
  echo ">> dry run: the manifest for gs://${GCS_BUCKET}/${METADATA_PATH} is in $out/metadata.json; nothing was promoted"
  exit 0
fi
# Written over the generation it was read at, read and merged again when another publish got there first, and never
# over a newer payload published meanwhile unless --allow-downgrade (#5421).
python3 -I "$MANIFEST" "gs://${GCS_BUCKET}/${METADATA_PATH}" fields pty "$WORK/entries.json" ${NOT_OLDER[@]+"${NOT_OLDER[@]}"}
echo ">> promoted the pty payload $VERSION to https://storage.googleapis.com/${GCS_BUCKET}/${METADATA_PATH}"
