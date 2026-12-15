#!/usr/bin/env bash
# Release the desktop app: bump version -> build -> notarize -> zip -> upload to a PUBLIC GCS bucket.
# The running app polls the manifest (DesktopUpdater) and offers to restart when a newer build
# lands. See RELEASE.md.
#
# Usage:
#   bash scripts/upload-desktop.sh              # auto-bump (1.2.3 -> 1.2.4; 1.2.99 -> 1.3.1)
#   bash scripts/upload-desktop.sh --force       # bump the MINOR version (1.2.3 -> 1.3.1), per the
#                                                 # usual semver convention
#   bash scripts/upload-desktop.sh 1.3.0         # release an explicit version
#   bash scripts/upload-desktop.sh --no-bump     # keep the current published version, build + upload
#   bash scripts/upload-desktop.sh --no-build    # upload the existing build/ artifact as-is
#   bash scripts/upload-desktop.sh --no-notarize # skip Apple notarization (Developer ID signed only)
#   bash scripts/upload-desktop.sh --no-build 1.3.0 --no-upload        # package, sign and notarize; upload nothing
#   bash scripts/upload-desktop.sh --no-build 1.3.0 --upload-packaged  # upload exactly what --no-upload packaged
#                                                 # (build-macos-variants.py: both builds package before either uploads)
#   GCS_BUCKET=other bash scripts/upload-desktop.sh   # env overrides (see below)
#
# The CURRENT version is read from the remote metadata.json on GCS (single source of truth) and the
# patch is bumped from there — nothing is git-committed, and `pubspec.yaml`'s `version:` field is
# never touched. The version is stamped into the built bundle's Info.plist via `flutter build`'s
# `--build-name`/`--build-number` flags, and this script asserts the artifact really carries it
# before publishing, so the running release always equals the published manifest version.
#
# Prereqs: `gcloud storage` authenticated with WRITE access on the bucket; the
# bucket/objects must be public-read;
# `flutter` on PATH; the Xcode project signs Release with a "Developer ID Application" identity
# (see macos/Runner.xcodeproj — CODE_SIGN_IDENTITY/DEVELOPMENT_TEAM) whose certificate + private key
# must be in this machine's LOGIN keychain (NOT the System keychain — that one prompts for an admin
# password on every codesign, which a non-interactive build can't answer). For notarization, a
# `notarytool` keychain profile must exist — one-time setup, run once yourself (never pass the
# password as a script argument or env var, it would land in shell history):
#   xcrun notarytool store-credentials "harness-notarize" \
#     --apple-id "you@example.com" --team-id "54DJVWMJCC" --password "xxxx-xxxx-xxxx-xxxx"
# (an app-specific password from appleid.apple.com, not your Apple ID password). Override the
# profile name with NOTARY_PROFILE if you used a different one, or skip notarizing with
# --no-notarize (the build stays Developer ID signed, just without Apple's online-verifiable ticket
# — Gatekeeper is more likely to warn on a copy downloaded fresh by someone else).
set -euo pipefail
set +x

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # desktop/, the Flutter app's root
APP_BUNDLE="${APP_BUNDLE:-$APP_DIR/build/macos/Build/Products/Release/Harness.app}"
OUTPUT_DIR="${OUTPUT_DIR:-$APP_DIR/build}"

# --- GCS config (all overridable via env) ---
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
GCS_PUBLIC_BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${GCS_BUCKET}}"
# The manifest itself stays on the GCS origin (read below, and in the manifest merge) — apps poll it
# every ~60s (lib/update/desktop_updater.dart) and this zone's CDN caps ANY cacheable response at ~31
# days regardless of origin headers (verified live), which would silently delay self-update fleet-wide.
# The zip/dmg it points at are a different story: immutable once published (never re-upload over an
# existing version — see RELEASE.md), so CDN caching them is pure upside. Only URL/DMG_URL below use this.
CDN_ASSET_BASE_URL="${CDN_ASSET_BASE_URL:-https://cdn.autonomous.ai}"
METADATA_PATH="${METADATA_PATH:-harness/desktop/metadata.json}"
OTA_KEY="${OTA_KEY:-tim-macos}"   # must match _otaKey in lib/update/desktop_updater.dart
# The .dmg is the FIRST-INSTALL artifact (download, drag to Applications) and rides a SEPARATE key on
# purpose. DesktopUpdater only ever reads OTA_KEY, and it unpacks with `ditto -x -k` — it has no code
# path for a disk image, and it `mv`s the running bundle in place, which a read-only DMG volume cannot
# host. Keeping the two apart means publishing a DMG can never disturb self-update.
DMG_KEY="${DMG_KEY:-tim-macos-dmg}"
# The package's shape: the bundle's name at the top of the zip and in the dmg. Xcode builds Harness.app; Tim's updater
# unpacks Tim.app, while every install from before Tim unpacks only Harness.app from the old desktop-* keys, which the
# bridge release publishes once (RELEASE.md, "Tim: the bridge release"). The executable inside stays Contents/MacOS/Harness.
APP_NAME="${APP_NAME:-Tim}"
SIGN_IDENTITY="${SIGN_IDENTITY:-Developer ID Application}"

# A shape on the other shape's keys would reach installs that cannot unpack it.
case "$APP_NAME:$OTA_KEY:$DMG_KEY" in
  Tim:tim-macos:tim-macos-dmg|Tim:tim-macos-arm64:tim-macos-arm64-dmg) ;;
  Harness:desktop-macos:desktop-macos-dmg|Harness:desktop-macos-arm64:desktop-macos-arm64-dmg) ;;
  *)
    echo "error: $APP_NAME.app cannot go on $OTA_KEY and $DMG_KEY: Tim.app takes the tim-macos keys, Harness.app the desktop-macos ones; nothing was packaged" >&2
    exit 1 ;;
esac

next_desktop_version() {
  local current="$1" major minor patch
  if [[ ! "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    echo "error: version '$current' must look like X.Y.Z" >&2
    return 1
  fi
  major=$((10#${BASH_REMATCH[1]}))
  minor=$((10#${BASH_REMATCH[2]}))
  patch=$((10#${BASH_REMATCH[3]}))
  if (( patch >= 99 )); then
    printf '%d.%d.1\n' "$major" "$((minor + 1))"
  else
    printf '%d.%d.%d\n' "$major" "$minor" "$((patch + 1))"
  fi
}

# Same "reset to .1, not .0" convention as next_desktop_version()'s patch rollover above — kept
# consistent so "the next minor" means the same thing everywhere.
bump_minor_version() {
  local current="$1" major minor
  if [[ ! "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    echo "error: version '$current' must look like X.Y.Z" >&2
    return 1
  fi
  major=$((10#${BASH_REMATCH[1]}))
  minor=$((10#${BASH_REMATCH[2]}))
  printf '%d.%d.1\n' "$major" "$((minor + 1))"
}

# Deterministic integer CFBundleVersion from X.Y.Z — `flutter build`'s --build-number needs an int,
# and this way it never has to be tracked separately from the version we're actually publishing.
build_number_for() {
  local ver="$1" major minor patch
  IFS='.' read -r major minor patch <<< "$ver"
  printf '%d\n' "$(( (10#$major * 10000) + (10#$minor * 100) + 10#$patch ))"
}

# --- Parse args (optional explicit version + flags) ---
NEW_VER=""
DO_BUMP=1
DO_FORCE=0
DO_BUILD=1
DO_NOTARIZE=1
DO_UPLOAD=1
UPLOAD_PACKAGED=0
for arg in "$@"; do
  case "$arg" in
    --force)       DO_FORCE=1 ;;
    --no-bump)     DO_BUMP=0 ;;
    --no-build)    DO_BUILD=0 ;;
    --no-notarize) DO_NOTARIZE=0 ;;
    --no-upload)   DO_UPLOAD=0 ;;
    --upload-packaged) UPLOAD_PACKAGED=1 ;;
    -*)            echo "error: unknown flag '$arg'" >&2; exit 1 ;;
    *)             NEW_VER="$arg" ;;
  esac
done
if [ "$DO_FORCE" -eq 1 ] && [ "$DO_BUMP" -eq 0 ]; then
  echo "error: --force and --no-bump contradict each other" >&2
  exit 1
fi
if [ "$UPLOAD_PACKAGED" -eq 1 ]; then
  [ "$DO_UPLOAD" -eq 1 ] || { echo "error: --no-upload and --upload-packaged contradict each other" >&2; exit 1; }
  [ "$DO_BUILD" -eq 0 ] || { echo "error: --upload-packaged requires --no-build: it uploads what --no-upload packaged" >&2; exit 1; }
  [ -n "$NEW_VER" ] || { echo "error: --upload-packaged requires the version that was packaged" >&2; exit 1; }
fi

NOTARY_PROFILE="${NOTARY_PROFILE:-harness-notarize}"

# --- GCS client: `gcloud storage`, and only `gcloud storage` ---
# gsutil was retired from this repo on 2026-09-17. It is a standalone Python tool that only
# understands gcloud's *user* and *service-account-key* credentials: it cannot use the
# external-account (federated) credential Workload Identity Federation issues, so every call fails
# under WIF while the identical `gcloud storage` call works — it is the same gcloud binary that
# performed the token exchange. Every release path here runs on WIF now. Do not reintroduce it.
if [ "$DO_UPLOAD" -eq 1 ]; then
  command -v gcloud >/dev/null 2>&1 || {
    echo "error: gcloud not found — install/authenticate the gcloud SDK" >&2
    exit 1
  }
  gcloud storage --help >/dev/null 2>&1 || {
    echo "error: this gcloud is too old for 'gcloud storage' — update the gcloud SDK" >&2
    exit 1
  }
fi
# The one check before every versioned upload (#5382): the same bytes already there skip, other bytes fail.
PUT_ONCE="$APP_DIR/../scripts/gcs_put_once.py"
# exists, fetch_manifest and sha256_of: the publish scripts' one reading of the bucket. A manifest that is not there
# starts from {}; any other failed read stops the run, so a merge never starts from an empty manifest (#5406).
source "$APP_DIR/../cli/scripts/lib/gcs.sh"

# gcs_cp <src> <dst> [cache-control] [content-type].
gcs_cp() {
  local src="$1" dst="$2" cc="${3:-}" ct="${4:-}" args=(storage cp)
  if [ -n "$cc" ]; then args+=("--cache-control=$cc"); fi
  if [ -n "$ct" ]; then args+=("--content-type=$ct"); fi
  gcloud "${args[@]}" "$src" "$dst"
}

command -v python3 >/dev/null 2>&1 || { echo "error: python3 not found" >&2; exit 1; }
if [ "$UPLOAD_PACKAGED" -eq 0 ]; then
  command -v flutter >/dev/null 2>&1 || { echo "error: flutter not found" >&2; exit 1; }
  if [ "$DO_NOTARIZE" -eq 1 ]; then
    command -v xcrun >/dev/null 2>&1 || { echo "error: xcrun not found — install Xcode command line tools" >&2; exit 1; }
  fi
fi

ZIP_PID=""
cleanup() {
  # Reap the compression worker even when DMG creation/notarization fails. The
  # coordinator's existing deadline still bounds this script and its children.
  [ -z "$ZIP_PID" ] || wait "$ZIP_PID" || true
  rm -f "${SRC:-}" "${DST:-}"
  [ -n "${DMG_STAGE:-}" ] && rm -rf "$DMG_STAGE"
  return 0
}
trap cleanup EXIT

# --- Step 1: resolve the version (source of truth = remote metadata.json) ---
META_URL="${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
CUR="$(curl -fsSL "$META_URL" 2>/dev/null | python3 -c '
import json, sys
try:
    print(json.load(sys.stdin).get(sys.argv[1], {}).get("version", ""))
except Exception:
    print("")
' "$OTA_KEY" 2>/dev/null || true)"
CUR="$(printf '%s' "$CUR" | tr -d '[:space:]')"
if [ -n "$CUR" ]; then
  echo ">> current published version (from metadata.json): $CUR"
else
  CUR="1.0.0"
  echo ">> could not read remote metadata — starting from $CUR" >&2
fi
if [ -n "$NEW_VER" ]; then
  VER="$NEW_VER"                                   # explicit version wins
elif [ "$DO_FORCE" -eq 1 ]; then
  VER="$(bump_minor_version "$CUR")"
elif [ "$DO_BUMP" -eq 1 ]; then
  VER="$(next_desktop_version "$CUR")"
else
  VER="$CUR"                                       # --no-bump: keep current
fi
BUILD_NUM="$(build_number_for "$VER")"
echo ">> releasing version: $VER (build $BUILD_NUM)"

ZIP="$OUTPUT_DIR/$APP_NAME-macos-$VER.zip"
DMG="$OUTPUT_DIR/$APP_NAME-macos-$VER.dmg"
# Written last by packaging, once both files passed every check: their sha-256s and whether they were notarized,
# which --upload-packaged holds the files to. Any packaging run removes it first, so a run that fails leaves none.
PACKAGED="$OUTPUT_DIR/$APP_NAME-macos-$VER.packaged"
NOTARIZATION="notarization: $([ "$DO_NOTARIZE" -eq 1 ] && echo on || echo off)"
[ "$UPLOAD_PACKAGED" -eq 1 ] || rm -f "$PACKAGED"

# merge_manifest <manifest read> <manifest to write, or - to check only>: this build's two entries into the manifest,
# held to publish-desktop-manifest.py's shape rule (desktop/RELEASE.md, "Tim: the bridge release"), which a write
# straight to a manifest would otherwise pass by: tim-* keys appear first in the bridge, beside the old ones, so an
# install from before Tim is never left behind; the desktop-* keys never move once tim-* keys are there.
# NOTE: pass paths/values via argv, NEVER pipe the existing JSON into this heredoc — the heredoc
# claims stdin, so the pipe is silently dropped and every upload would blank metadata.json.
# BOTH entries are written in ONE read-modify-write. Merging them in two passes would mean the
# second read racing the first upload, and whichever landed last would drop the other key.
merge_manifest() {
  python3 -I - "$1" "$2" \
    "$OTA_KEY" "$VER" "$URL" "$SHA" "$SIZE" \
    "$DMG_KEY" "$VER" "$DMG_URL" "$DMG_SHA" "$DMG_SIZE" <<'PY'
import json, sys
src, dst = sys.argv[1:3]
rest = sys.argv[3:]
stopped = "nothing was uploaded" if dst == "-" else "nothing was merged"
# fetch_manifest wrote {} for a manifest that is not there. One that is there but does not read as an object stops:
# starting from {} would publish a manifest without every other key (#5406).
with open(src) as f:
    raw = f.read()
try:
    data = json.loads(raw) if raw.strip() else {}
except json.JSONDecodeError as error:
    sys.exit(f"error: metadata.json is not a JSON object ({error}); {stopped}")
if not isinstance(data, dict):
    sys.exit(f"error: metadata.json is not a JSON object; {stopped}")
keys = rest[0::5]
tim_live = any(key.startswith("tim-") for key in data)
if any(key.startswith("tim-") for key in keys) and not tim_live and any(key.startswith("desktop-") for key in data):
    sys.exit("error: installs from before Tim read only the desktop-* keys, so the first tim-* keys come from the bridge "
             f"release (release-desktop.yml); {stopped}")
if any(key.startswith("desktop-") for key in keys) and tim_live:
    sys.exit(f"error: the bridge is already published and the desktop-* keys stay frozen; {stopped}")
if dst == "-":
    sys.exit(0)
# Remaining argv is groups of five: key, version, url, sha256, size.
for i in range(0, len(rest), 5):
    key, version, url, sha, size = rest[i:i + 5]
    data[key] = {"version": version, "url": url, "sha256": sha, "size": int(size)}
with open(dst, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
}

# --- Step 4: upload the artifacts + merge the manifest (run last, or alone by --upload-packaged) ---
publish() {
  GCS_PATH="${GCS_PATH:-harness/desktop/${VER}/${APP_NAME}-macos.zip}"
  URL="${CDN_ASSET_BASE_URL%/}/${GCS_PATH#/}"
  SHA="$(sha256_of "$ZIP")"
  SIZE="$(wc -c < "$ZIP" | tr -d ' ')"

  DMG_GCS_PATH="${DMG_GCS_PATH:-harness/desktop/${VER}/${APP_NAME}-macos.dmg}"
  DMG_URL="${CDN_ASSET_BASE_URL%/}/${DMG_GCS_PATH#/}"
  DMG_SHA="$(sha256_of "$DMG")"
  DMG_SIZE="$(wc -c < "$DMG" | tr -d ' ')"

  # The manifest's shape rule first, so a refusal uploads nothing; the merge below holds the manifest it reads then to
  # it again.
  SRC="$(mktemp)"; DST="$(mktemp)"   # removed by cleanup() on EXIT
  fetch_manifest "gs://${GCS_BUCKET}/${METADATA_PATH}" "$SRC" metadata.json
  merge_manifest "$SRC" -

  echo ">> uploading release $VER"
  # Immutable per-version path — see the CDN_ASSET_BASE_URL note near the top of this script. Long
  # max-age here is what actually lets the CDN cache these instead of hitting GCS on every install/update.
  # A path that already holds other bytes fails here and is never overwritten: the CDN keeps the first bytes
  # it served for a path (1.1.56, 2026-09-18: one path, two zips, self-update broken), so the fix is a new
  # version. A rerun that finds this build's own bytes there skips them.
  # --sha256: the file must still be the bytes the manifest below names.
  python3 -I "$PUT_ONCE" "$ZIP" "gs://${GCS_BUCKET}/${GCS_PATH}" --sha256 "$SHA"
  python3 -I "$PUT_ONCE" "$DMG" "gs://${GCS_BUCKET}/${DMG_GCS_PATH}" --sha256 "$DMG_SHA"

  echo ">> merging manifest: gs://${GCS_BUCKET}/${METADATA_PATH}  (${OTA_KEY}, ${DMG_KEY})"
  fetch_manifest "gs://${GCS_BUCKET}/${METADATA_PATH}" "$SRC" metadata.json
  merge_manifest "$SRC" "$DST"
  gcs_cp "$DST" "gs://${GCS_BUCKET}/${METADATA_PATH}" \
         "no-cache, no-store, must-revalidate" "application/json"

  echo
  echo ">> published desktop app $VER"
  echo "   zip:      $URL"
  echo "   dmg:      $DMG_URL"
  echo "   download: https://harness.autonomous.ai/desktop/download-macos  (redirects to the dmg above)"
  echo "   sha256:   $SHA"
  echo "   manifest: ${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
  echo "   Running apps poll this on their own schedule (DesktopUpdater, every few hours + on launch)."
}

if [ "$UPLOAD_PACKAGED" -eq 1 ]; then
  # Upload exactly what --no-upload packaged, signed and notarized: nothing is built, signed or notarized again.
  [ -f "$PACKAGED" ] || { echo "error: $VER was not packaged in $OUTPUT_DIR (run --no-upload first); nothing was uploaded" >&2; exit 1; }
  grep -Fxq "$NOTARIZATION" "$PACKAGED" || {
    echo "error: $VER was packaged with$([ "$DO_NOTARIZE" -eq 1 ] && echo out) notarization: upload it with the same flags; nothing was uploaded" >&2
    exit 1
  }
  for file in "$ZIP" "$DMG"; do
    [ "$(sha256_of "$file" 2>/dev/null)  $(basename "$file")" = "$(grep -F "  $(basename "$file")" "$PACKAGED")" ] || {
      echo "error: $file changed since it was packaged, or is missing; nothing was uploaded" >&2
      exit 1
    }
  done
  publish
  exit 0
fi

# --- Step 2: build ---
if [ "$DO_BUILD" -eq 1 ]; then
  [ "$APP_BUNDLE" = "$APP_DIR/build/macos/Build/Products/Release/Harness.app" ] \
    || { echo "error: APP_BUNDLE requires --no-build" >&2; exit 1; }
  echo ">> building release $VER"
  # Xcode's incremental build sometimes decides the Info.plist processing step is already
  # up to date and skips re-stamping MARKETING_VERSION/CURRENT_PROJECT_VERSION into it, silently
  # leaving a PREVIOUS build's version (or pubspec.yaml's dev placeholder) in the bundle even
  # though --build-name/--build-number were passed correctly. Removing the bundle first forces a
  # real rebuild instead of trusting the cache — the STAMPED check below still verifies it caught
  # this rather than relying on it never happening again.
  rm -rf "$APP_BUNDLE"
  ( cd "$APP_DIR" && flutter build macos --release --build-name="$VER" --build-number="$BUILD_NUM" )
else
  echo ">> skipping build (--no-build)"
fi
[ -d "$APP_BUNDLE" ] || { echo "error: app bundle missing: $APP_BUNDLE — drop --no-build" >&2; exit 1; }

# The bundle must actually carry the version we are about to advertise; publishing a manifest entry
# that points at a differently-stamped build would make the running app compare against a version it
# never actually receives.
STAMPED="$(plutil -extract CFBundleShortVersionString raw "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null || true)"
[ "$STAMPED" = "$VER" ] || { echo "error: bundle CFBundleShortVersionString is '$STAMPED', expected '$VER'" >&2; exit 1; }

# --- Step 3: package ---
mkdir -p "$OUTPUT_DIR"
# The shape's own copy of the build, renamed: the bundle's folder name is outside its signature, and stapling below
# changes only this copy, so both shapes of one build can package side by side.
SHAPED="$OUTPUT_DIR/$APP_NAME.app"
[ "$SHAPED" != "$APP_BUNDLE" ] || { echo "error: APP_BUNDLE must not be $SHAPED, the copy this run makes" >&2; exit 1; }
rm -rf "$SHAPED"
ditto --clone "$APP_BUNDLE" "$SHAPED"
APP_BUNDLE="$SHAPED"
rm -f "$ZIP"
echo ">> packaging $ZIP"
package_zip() {
  ( cd "$(dirname "$APP_BUNDLE")" && ditto -c -k --sequesterRsrc --keepParent "$@" "$(basename "$APP_BUNDLE")" "$ZIP" )
}
packaging_time() {
  local name="$1" started="$SECONDS" status=0
  shift
  "$@" || status=$?
  # Only fixed phase names and elapsed seconds: never arguments or credentials.
  echo ">> packaging timing: $name start=$started end=$SECONDS status=$status" >&2
  return "$status"
}
# `stapler staple` fetches the ticket and validates it. Apple's connection can drop even after
# notarization is Accepted: candidate 1.3.87 lost all five calls in the old 150s retry window.
# Extend transport failures to a bounded 465s backoff window. Keep the old five attempts for
# other failures: an Accepted ticket may not have reached CloudKit yet. Bad tickets still fail closed.
staple() {
  local attempt output status delay limit
  for attempt in 1 2 3 4 5 6; do
    if output="$(xcrun stapler staple "$1" 2>&1)"; then
      printf '%s\n' "$output"
      return 0
    else
      status=$?
    fi
    printf '%s\n' "$output" >&2
    # Error 68 alone is ambiguous. Require an actual transport diagnostic, including Apple's
    # NSURLErrorDomain codes for timeout, DNS, connect, connection lost and offline failures.
    if grep -Eiq 'NSURLErrorDomain Code=-(1001|1003|1004|1005|1006|1009)([^0-9]|$)|network connection was lost|connection (reset|refused)|network is (unreachable|down)|request timed out' <<< "$output"; then
      limit=6
      delay=$((15 << (attempt - 1)))
    else
      limit=5
      delay=$((attempt * 15))
    fi
    [ "$attempt" -lt "$limit" ] || break
    echo ">> stapling failed (attempt $attempt of $limit) — retrying in ${delay}s" >&2
    sleep "$delay" || return
  done
  echo "error: could not staple the notarization ticket after $attempt attempts" >&2
  return "$status"
}

if [ "$DO_NOTARIZE" -eq 1 ]; then
  # This upload is discarded after stapling. Spend less CPU compressing it;
  # the final downloadable ZIP below still uses ditto's normal compression.
  packaging_time notarization-zip package_zip --zlibCompressionLevel 1
else
  package_zip
fi

# --- Step 3b: notarize + staple ---
# Apple's notary service inspects a zip (or the .app directly) and returns a ticket; stapling
# embeds that ticket INTO the .app so Gatekeeper can verify it offline on first launch, without
# reaching Apple's servers. Stapling changes the .app's contents, so the zip submitted above is
# now stale — it has to be rebuilt from the stapled bundle before it's the thing that gets uploaded.
if [ "$DO_NOTARIZE" -eq 1 ]; then
  echo ">> submitting for notarization (keychain profile: $NOTARY_PROFILE)"
  # `submit --wait` exits 0 once it has a TERMINAL status, even if that status is "Invalid" — a
  # rejected submission is not a tool failure as far as its own exit code is concerned, so the
  # verdict has to be read out of the response instead of trusted from $?.
  NOTARY_JSON="$(packaging_time app-notarization xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY_PROFILE" --wait --output-format json)"
  echo "$NOTARY_JSON"
  NOTARY_STATUS="$(printf '%s' "$NOTARY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))' 2>/dev/null || true)"
  NOTARY_ID="$(printf '%s' "$NOTARY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))' 2>/dev/null || true)"
  if [ "$NOTARY_STATUS" != "Accepted" ]; then
    echo "error: notarization did not succeed (status: ${NOTARY_STATUS:-unknown}) — full reasons:" >&2
    xcrun notarytool log "$NOTARY_ID" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    exit 1
  fi
  echo ">> stapling notarization ticket to $APP_BUNDLE"
  staple "$APP_BUNDLE"

  # Fails closed rather than silently shipping a build Gatekeeper would reject on someone else's Mac.
  spctl -a -vv --type execute "$APP_BUNDLE" || {
    echo "error: Gatekeeper assessment failed on the stapled bundle" >&2
    exit 1
  }
else
  echo ">> skipping notarization (--no-notarize) — Developer ID signed only"
fi

# --- Step 3c: package the .dmg people actually download ---
# Built from the SAME bundle the zip was built from — one `flutter build`, one signature, two
# artifacts. It has to come AFTER stapling: an app stapled later would leave this image carrying an
# unstapled copy, which Gatekeeper can only clear by asking Apple over the network on first launch.
#
# `hdiutil` rather than `create-dmg`: the latter is a dependency the release machine would have to
# install, and all it buys here is window chrome. The `/Applications` symlink is what actually makes
# the drag-to-install gesture obvious, and that is one line.
DMG_STAGE="$(mktemp -d)"   # removed by cleanup() on EXIT
echo ">> packaging $DMG"
ditto --clone "$APP_BUNDLE" "$DMG_STAGE/$(basename "$APP_BUNDLE")"
ln -s /Applications "$DMG_STAGE/Applications"
# No -quiet: it closes hdiutil's stdout and stderr, so 1.4.73's failure was status 1 and no word (#5382). The
# failures seen on hosted runners are brief (the stage or an image still held: "Resource busy") and do not say
# which they are, so every failure is tried again, at most 3 tries, the failed try's image removed first. This runs
# after the app was signed, notarized and stapled and before the image is signed: a retry signs or notarizes nothing.
dmg_create() {
  local attempt output status=1
  for attempt in 1 2 3; do
    rm -f "$DMG"
    if output="$(hdiutil create -srcfolder "$DMG_STAGE" -volname "Tim" -fs HFS+ -format UDZO "$DMG" 2>&1)"; then
      echo ">> dmg-create: try $attempt of 3 passed" >&2
      return 0
    else
      status=$?
    fi
    # hdiutil's own words: paths on the runner and the reason, nothing secret.
    printf '%s\n' "$output" >&2
    echo ">> dmg-create: try $attempt of 3 failed (status $status)" >&2
    [ "$attempt" -lt 3 ] || break
    sleep $((attempt * 5)) || return
  done
  rm -f "$DMG"
  return "$status"
}
packaging_time dmg-create dmg_create

# Sign the image itself. The app inside is already signed and stapled; this is about the FILE the
# browser hands the user — an unsigned disk image is what turns a clean install into a scary one.
echo ">> signing $DMG ($SIGN_IDENTITY)"
codesign --sign "$SIGN_IDENTITY" --timestamp "$DMG"

if [ "$DO_NOTARIZE" -eq 1 ]; then
  # The stapled app is now immutable. Compress its final ZIP during the DMG's
  # network/service wait, after DMG compression has finished competing for CPU.
  # Neither artifact is uploaded until this worker and every DMG check pass.
  echo ">> re-packaging $ZIP with the stapled ticket during DMG notarization"
  rm -f "$ZIP"
  packaging_time final-zip package_zip &
  ZIP_PID=$!

  # A second submission, and it cannot be avoided: stapling only attaches a ticket to the exact thing
  # that was submitted, so the zip's ticket does not cover this image. Apple has already seen this
  # app's cdhash from the first submission, so this pass is usually the quick one.
  echo ">> submitting the dmg for notarization (keychain profile: $NOTARY_PROFILE)"
  DMG_NOTARY_JSON="$(packaging_time dmg-notarization xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait --output-format json)"
  echo "$DMG_NOTARY_JSON"
  # Same trap as the zip above: `--wait` exits 0 on any TERMINAL status, "Invalid" included, so the
  # verdict is read out of the JSON rather than inferred from $?.
  DMG_NOTARY_STATUS="$(printf '%s' "$DMG_NOTARY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))' 2>/dev/null || true)"
  DMG_NOTARY_ID="$(printf '%s' "$DMG_NOTARY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("id",""))' 2>/dev/null || true)"
  if [ "$DMG_NOTARY_STATUS" != "Accepted" ]; then
    echo "error: dmg notarization did not succeed (status: ${DMG_NOTARY_STATUS:-unknown}) — full reasons:" >&2
    xcrun notarytool log "$DMG_NOTARY_ID" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    exit 1
  fi
  echo ">> stapling notarization ticket to $DMG"
  staple "$DMG"
  # Fails closed: this asserts the image passes the check a freshly DOWNLOADED copy will face.
  spctl -a -vv -t open --context context:primary-signature "$DMG" || {
    echo "error: Gatekeeper assessment failed on the dmg" >&2
    exit 1
  }
  if ! packaging_time final-zip-wait wait "$ZIP_PID"; then
    ZIP_PID=""
    echo "error: final ZIP compression failed — nothing uploaded" >&2
    exit 1
  fi
  ZIP_PID=""
else
  echo ">> skipping dmg notarization (--no-notarize) — Developer ID signed only"
fi

# Both files passed every check above: record their hashes, so --upload-packaged uploads exactly these bytes.
printf '%s  %s\n%s  %s\n%s\n' "$(sha256_of "$ZIP")" "$(basename "$ZIP")" "$(sha256_of "$DMG")" "$(basename "$DMG")" \
  "$NOTARIZATION" > "$PACKAGED"
if [ "$DO_UPLOAD" -eq 0 ]; then
  echo ">> packaged $VER: $ZIP and $DMG (--no-upload; --upload-packaged uploads them)"
  exit 0
fi
publish
