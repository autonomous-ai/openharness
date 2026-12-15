#!/usr/bin/env bash
# Full device firmware release: bump version -> build -> upload to a PUBLIC GCS bucket.
# The daemon reads the same manifest and pushes a newer image to a dial over the cable
# (cli/src/cable/fwPush.ts).
#
# Usage:
#   bash scripts/upload-firmware.sh --dry-run    # build into a fresh build-dryrun/, print the version and sha256,
#                                                # and record them for the publish; nothing is uploaded
#   bash scripts/upload-firmware.sh              # auto-bump (0.1.2 -> 0.1.3; 0.1.99 -> 0.2.1)
#   bash scripts/upload-firmware.sh 0.2.0        # release an explicit version, higher than the published one
#   bash scripts/upload-firmware.sh --no-build   # skip the build, upload build-prod/'s image
#   bash scripts/upload-firmware.sh --no-commit  # deprecated no-op (version is no longer git-tracked)
#   bash scripts/upload-firmware.sh --repoint X.Y.Z [--dry-run] [--sha256 HEX]
#       # for a bad release: point the commander entry back at an image this dial published earlier, checked and read
#       # back (devices/firmware-release/repoint.py, the Pro's tool's too). It stops more dials from taking the bad
#       # version; one already on it stays. The next release then bumps from the highest image in harness/esp32/bin/.
#   GCS_BUCKET=other-bucket bash scripts/upload-firmware.sh   # env overrides (see below)
#
# The CURRENT version is read from the remote metadata.json on GCS (single source of truth) and the
# patch is bumped from there — the local version.txt is NOT committed/pushed (only written so the
# build can stamp the firmware). A failed read of metadata.json stops the upload, with any arguments;
# only a readable one with no commander entry yet starts from version.txt. A version that is not higher than
# the published one stops the upload. Steps: (1) resolve+bump version, (2) idf.py build, (3) upload .bin +
# merge metadata.json to GCS. Built or --no-build, the upload stops unless the image's app version is the one
# being published.
# The upload sends only what its build dry run built (#5524, devices/firmware-release/dry_run_record.py): builds are
# reproducible (CONFIG_APP_REPRODUCIBLE_BUILD), a build --dry-run from a clean tree records {board, version, commit,
# sha256, at}, the commit and time from before its build, and the upload, from a clean tree, built or --no-build,
# refuses unless that record is of this version and commit, made since HEAD last moved, with this image's sha256.
# --dry-run --no-build records nothing. No flag skips it.
# Prereqs: `gcloud storage` authenticated (gcloud auth) with WRITE access to the bucket; the bucket/objects
# must be public-read so devices can download without credentials. ESP-IDF 5.5.4 at ~/esp/esp-idf-5.5.4 (IDF_DIR).
set -euo pipefail

# The real path, never one through a symlink (macOS's /tmp is one): IDF maps only the build's real paths out of the
# image (-fdebug-prefix-map), so a build at a linked path keeps that path in it, and one commit builds other bytes.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"    # devices/harness-device/firmware
VER_FILE="$HERE/version.txt"
# A DEDICATED release build dir, so publishing never clobbers the interactive `build/` dir — both stay
# warm (with ccache, near-instant rebuilds). Override BUILD_DIR via env if needed.
BUILD_DIR="${BUILD_DIR:-$HERE/build-prod}"
BIN="$BUILD_DIR/interns_commander.bin"
# The toolchain, as the Pro's script pins it: one commit builds one image only with one ESP-IDF.
IDF_DIR="${IDF_DIR:-$HOME/esp/esp-idf-5.5.4}"

# --- GCS config (all overridable via env) ---
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
GCS_PUBLIC_BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${GCS_BUCKET}}"
METADATA_PATH="${METADATA_PATH:-harness/esp32/ota/metadata.json}"
OTA_KEY="${OTA_KEY:-commander}"   # must match DEVICE_OTA_KEY in main/config_store.h

# WHICH SILICON THIS RELEASE IS FOR, NAMED OUT LOUD.
#
# This script builds into its own fresh directory — so
# nothing in it says which. ESP-IDF then GUESSES, and what it guesses from is a stale `sdkconfig`
# left in the firmware directory by whoever built last. On this desk that happened to say esp32s3
# and the release looked fine; on a clean checkout, where no such file exists, IDF falls back to
# plain `esp32` and the build dies at CMake (verified, 2026-09-28).
#
# Loud rather than silent, so this was never going to ship the wrong image — but it was going to
# stop working the first time it ran anywhere but here, which for a release script is the same
# problem one step later. The pair moves together: OTA_KEY names the manifest entry, and this names
# the chip whose image goes in it.
IDF_TARGET_BOARD="${IDF_TARGET_BOARD:-esp32s3}"

# THE VERSION STAYS A PLAIN NUMBER, and that is load-bearing.
#
# fwPush.ts only offers a version matching ^v?\d+\.\d+\.\d+$, and fw_update.c compares the offered
# string to the image's own esp_app_desc.version. A suffix — `0.0.94-habitat` was one, left in a build
# directory's CMake cache and shipped to a device on 2026-09-29 — is therefore neither offered nor
# installed, and the device holding it can never be updated over the cable again.

next_firmware_version() {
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

# --- Parse args (optional explicit version + flags) ---
NEW_VER=""
DO_BUILD=1
DO_COMMIT=1
DRY=0
REPOINT=""; REPOINT_ARGS=(); NEXT_TEST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build)  DO_BUILD=0 ;;
    --no-commit) DO_COMMIT=0 ;;   # deprecated no-op: version.txt is no longer committed
    --repoint)   [ -n "${2:-}" ] && [ -z "$REPOINT" ] || { echo "error: --repoint takes one X.Y.Z" >&2; exit 1; }
                 REPOINT="$2"; shift ;;
    --dry-run)   DRY=1 ;;
    --sha256)    [ -n "${2:-}" ] && ! printf '%s\n' ${REPOINT_ARGS[@]+"${REPOINT_ARGS[@]}"} | grep -qx -- --sha256 \
                   || { echo "error: --sha256 takes one sha256" >&2; exit 1; }
                 REPOINT_ARGS+=(--sha256 "$2"); shift ;;
    --next-test) [ -n "${2:-}" ] || exit 1; NEXT_TEST="$2"; shift ;;   # hidden, offline tests: the next version
    -*)          echo "error: unknown flag '$1'" >&2; exit 1 ;;
    *)           NEW_VER="$1" ;;
  esac
  shift
done
# The one helper both boards' tools share for the repoint and for the highest version published in a board's bin/.
REPOINT_PY="$HERE/../../firmware-release/repoint.py"
# The one check before each versioned upload (#5413): the same bytes already there skip, other bytes stop.
PUT_ONCE="$HERE/../../../scripts/gcs_put_once.py"
# And the one that ties the upload to its build dry run (#5524), the Pro's tool's too.
RECORD_PY="$HERE/../../firmware-release/dry_run_record.py"
if [ -z "$REPOINT" ] && [ ${#REPOINT_ARGS[@]} -gt 0 ]; then
  echo "error: --sha256 goes with --repoint" >&2; exit 1
fi
[ -z "$REPOINT" ] || [ "$DRY" -eq 0 ] || REPOINT_ARGS+=(--dry-run)
if [ -n "$REPOINT" ] && { [ -n "$NEW_VER$NEXT_TEST" ] || [ "$DO_BUILD" -eq 0 ]; }; then
  echo "error: --repoint takes only --dry-run and --sha256" >&2; exit 1
fi
# The helper writes the one manifest and key, and lists the one folder, of its own table: never a staging copy named
# by an override, so a repoint with one set stops rather than rewrite production.
if [ -n "$REPOINT" ]; then
  [ "${METADATA_PATH:-harness/esp32/ota/metadata.json}" = harness/esp32/ota/metadata.json ] \
    || { echo "error: --repoint ignores METADATA_PATH: unset it" >&2; exit 1; }
  [ "${OTA_KEY:-commander}" = commander ] || { echo "error: --repoint ignores OTA_KEY: unset it" >&2; exit 1; }
  [ -z "${GCS_PATH:-}" ] || { echo "error: --repoint ignores GCS_PATH: unset it" >&2; exit 1; }
fi

# --- GCS client: `gcloud storage`, and only `gcloud storage` ---
# gsutil was retired from this repo on 2026-09-17. It is a standalone Python tool that only
# understands gcloud's *user* and *service-account-key* credentials: it cannot use the
# external-account (federated) credential Workload Identity Federation issues, so every call fails
# under WIF while the identical `gcloud storage` call works — it is the same gcloud binary that
# performed the token exchange. Do not reintroduce it.
command -v gcloud >/dev/null 2>&1 || { echo "error: gcloud not found — install/authenticate the gcloud SDK" >&2; exit 1; }
gcloud storage --help >/dev/null 2>&1 || { echo "error: this gcloud is too old for 'gcloud storage' — update the gcloud SDK" >&2; exit 1; }

# A repoint builds, writes and uploads no image, and never reads version.txt: the helper does all of it.
if [ -n "$REPOINT" ]; then
  exec python3 -I "$REPOINT_PY" repoint circle "$REPOINT" ${REPOINT_ARGS[@]+"${REPOINT_ARGS[@]}"}
fi

# Restore version.txt (if we bumped it), clean temp files and give back the release lock at the end of every run.
# version.txt only stamps the build: a failed or interrupted run (e.g. build error, Ctrl-C) never leaves it advanced
# with nothing published, and a published one leaves the tree clean for the next publish (#5524). It gets back the
# exact bytes it held before the run (#5110), not the published version bumped from: a stale local one stays stale,
# and its newline or CRLF stay as they were. One the run created is removed.
# Every name it reads is set here first: one exported in the caller's shell is not the run's to restore or delete.
VER_SAVED=""; VER_SNAP=""; ENTRY=""; BUILD_LOG=""; LOCKED=0; DONE=0
cleanup() {
  local rc=$?
  # Only a change is undone: a stop before the bump's write, or a write refused (a read-only version.txt, whose
  # put-back would fail too and end cleanup() under set -e), leaves version.txt unwritten. Said unless the run got
  # to its end (DONE): a stop, a failure or an interrupt.
  if [ -n "${VER_SAVED:-}" ]; then
    if [ "$VER_SAVED" = absent ]; then
      if [ -e "$VER_FILE" ]; then
        rm -f "$VER_FILE"
        [ "$DONE" -eq 1 ] || echo ">> removed version.txt, which the run created (release did not complete)" >&2
      fi
    elif ! cmp -s "$VER_SAVED" "$VER_FILE"; then
      cat "$VER_SAVED" > "$VER_FILE"
      [ "$DONE" -eq 1 ] || echo ">> restored version.txt as it was before the run (release did not complete)" >&2
    fi
  fi
  rm -f "${VER_SNAP:-}" "${ENTRY:-}" "${BUILD_LOG:-}"
  [ "$LOCKED" -eq 0 ] || python3 -I "$RECORD_PY" unlock circle $$ || true
  return $rc
}
trap cleanup EXIT

# --- Step 1: resolve + write the version ---
# Source of truth for the CURRENT version = the one already published in the remote metadata.json on
# GCS (public, no auth), NOT the local version.txt (which drifts / isn't committed).
#
# A FAILED READ STOPS THE UPLOAD (#5068, #5069), as a failed read of the manifest does in step 3 (#5051).
# Falling back to version.txt let a stale one be bumped, or published as it is, below the version already
# out. So a curl or HTTP error, invalid JSON, a manifest that is not an object, an OTA_KEY entry that is not
# an object (named with what it is, #5109), or one whose version is not X.Y.Z (as devices/harness-pro's script
# refuses both) stops here, before the build and any bucket call, with version.txt untouched, whatever the
# arguments: an explicit version still needs the read.
# Only a readable manifest with no OTA_KEY entry (the first release of this key) starts from version.txt.
# CUR_PY KEY URL < manifest: the entry's version, nothing when the key is absent; anything else exits non-zero.
CUR_PY='import json,re,sys
key,url=sys.argv[1:3]
try: d=json.load(sys.stdin)
except ValueError as e: sys.exit("abort: cannot read %s: manifest is not valid JSON: %s" % (url, e))
if not isinstance(d,dict): sys.exit("abort: cannot read %s: manifest is not a JSON object" % url)
if d.get(key) is None: sys.exit(0)
e=d[key]
if not isinstance(e,dict):
    kind={bool:"boolean",int:"number",float:"number",str:"string",list:"array"}[type(e)]
    sys.exit("abort: cannot read %s: manifest %s entry is %s %s, not an object" % (url, key, kind, repr(e)[:60]))
cur=e.get("version")
if not isinstance(cur,str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",cur):
    sys.exit("abort: cannot read %s: %s version %r is not X.Y.Z" % (url, key, cur))
print(cur)'
# -q, first (curl honours it nowhere else): the user's .curlrc is not read (#5109). One that says `include` put
# the response headers into the manifest, and one that says `verbose` printed on stderr after a good read.
# curl's stderr stays apart all the same: it is not part of the manifest, and on a failure curl's own error is
# printed just above the abort.
# Cache-Control: no-cache, as devices/harness-pro's script reads it: a cached copy names an older version, and
# step 3's generation check guards only the manifest write, not the version bumped from here.
META_URL="${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
if [ -n "$NEXT_TEST" ]; then MANIFEST="$(cat "$NEXT_TEST")"
else
  MANIFEST="$(curl -q -fsSL -H 'Cache-Control: no-cache' "$META_URL")" \
    || { echo "abort: cannot read $META_URL: curl failed (its error is above)" >&2; exit 1; }
fi
CUR="$(printf '%s' "$MANIFEST" | python3 -I -c "$CUR_PY" "$OTA_KEY" "$META_URL")" || exit 1
# The version a repoint stepped back from (#5361), "" when there is none: no release takes it again.
WITHDRAWN="$(printf '%s' "$MANIFEST" | python3 -I -c 'import json,re,sys
e=(json.load(sys.stdin).get(sys.argv[1]) or {}); w=e.get("withdrawn", [])
if not isinstance(w,list) or not all(isinstance(v,str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",v) for v in w): sys.exit("abort: %s withdrawn %r is not a list of X.Y.Z" % (sys.argv[1], w))
print(max(w, key=lambda v: tuple(map(int, v.split(".")))) if w else "")' "$OTA_KEY")" || exit 1
PREV="$CUR"   # the published entry's version, empty when absent: step 3 checks the bucket still says it
if [ -n "$CUR" ]; then
  echo ">> current published version (from metadata.json): $CUR"
else
  CUR="$(tr -d ' \t\r\n' < "$VER_FILE" 2>/dev/null || echo '0.0.0')"
  echo ">> metadata.json has no $OTA_KEY entry yet (first release of this key) — starting from local version.txt: $CUR"
fi
if [ -n "$NEW_VER" ]; then
  VER="$NEW_VER"                                   # explicit version wins
else
  # Bumped from the highest of CUR and the version a repoint withdrew (#5361), so a build folder still holding the bad
  # image never publishes it again; a build also counts the highest image in the bucket's bin/, where the bad version
  # stays published and is never built or overwritten again. A --no-build run does not list bin/: it publishes the image
  # a lost manifest race left there, under its own version (#5051).
  LIST=(--no-list); [ "$DO_BUILD" -eq 0 ] || LIST=()
  BASE="$(python3 -I "$REPOINT_PY" next-base circle ${LIST[@]+"${LIST[@]}"} "$CUR" "$WITHDRAWN")" || exit 1
  VER="$(next_firmware_version "$BASE")"
fi

[[ "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "error: version '$VER' must look like X.Y.Z" >&2; exit 1; }
# A RELEASE ONLY GOES UP (#5075). The published version given again never reaches the dials already on it, and a
# lower one is a rollback the version number hides. So VER must be strictly higher than PREV, compared as numbers
# (1.2.10 > 1.2.9), and this stops before version.txt is written, the build and any bucket call. No flag skips it:
# to roll back, publish the older code under a higher version. PREV is empty only on a key's first release.
if [ -n "$PREV" ] && ! python3 -I -c 'import sys; v=lambda s: tuple(map(int, s.split("."))); sys.exit(v(sys.argv[1]) <= v(sys.argv[2]))' "$VER" "$PREV"; then
  echo "abort: version $VER is not higher than the published $PREV; to roll back, publish the older code under a higher version" >&2
  exit 1
fi
if [ -n "$WITHDRAWN" ] && ! python3 -I -c 'import sys; v=lambda s: tuple(map(int, s.split("."))); sys.exit(v(sys.argv[1]) <= v(sys.argv[2]))' "$VER" "$WITHDRAWN"; then
  echo "abort: $VER is not above $WITHDRAWN, and $WITHDRAWN was withdrawn by a repoint: release a higher version" >&2
  exit 1
fi
if [ -n "$NEXT_TEST" ]; then echo ">> next version: $VER"; exit 0; fi
# A run that builds or uploads holds the dial's release lock to its exit, taken first, so a run started meanwhile in
# this checkout (whose version.txt a build changes) is named as such; the lock notes HEAD and the time, which a dry
# run's record keeps. Then the tree must be committed (#5524): what is built is a commit, and what is published only
# the build of one. Both before version.txt is written.
if [ "$DRY" -eq 0 ] || [ "$DO_BUILD" -eq 1 ]; then
  python3 -I "$RECORD_PY" lock circle $$ || exit 1
  LOCKED=1
  python3 -I "$RECORD_PY" clean || exit 1
fi
if [ "$VER" != "$CUR" ]; then
  echo ">> version: $CUR -> $VER"
  # Snapshot before the write, so there is no moment with version.txt changed and nothing to restore it from.
  # cleanup() puts it back if the release later fails.
  # VER_SAVED is set only once the copy is whole; cleanup() removes VER_SNAP either way.
  if [ -e "$VER_FILE" ]; then
    VER_SNAP="$(mktemp)"
    cp "$VER_FILE" "$VER_SNAP"
    VER_SAVED="$VER_SNAP"
  else
    VER_SAVED=absent
  fi
  printf '%s\n' "$VER" > "$VER_FILE"
  touch "$VER_FILE"   # force esp_app_desc to pick up the new version on the next build
else
  echo ">> version: $VER (unchanged)"
  [ "$DO_BUILD" -eq 1 ] && echo "   note: version unchanged — devices already on $VER will NOT update"
fi

# --- Step 2: build ---
# A build dry run builds into a fresh folder of its own, so what it records is a clean build of the commit; the
# publish rebuilds in BUILD_DIR, warm, and must come to the same bytes.
if [ "$DRY" -eq 1 ] && [ "$DO_BUILD" -eq 1 ]; then
  BUILD_DIR="$HERE/build-dryrun"
  BIN="$BUILD_DIR/interns_commander.bin"
  rm -rf "$BUILD_DIR"
fi
if [ "$DO_BUILD" -eq 1 ]; then
  # ESP-IDF 5.5.4 (IDF_DIR) only, as the Pro's script: one commit builds one image only with one toolchain, so an
  # idf.py that happens to be on PATH never builds a release.
  [ -f "$IDF_DIR/export.sh" ] || {
    echo "error: no ESP-IDF 5.5.4 at $IDF_DIR: $IDF_DIR/export.sh is missing. Install it there (or set IDF_DIR), or" \
         "pass --no-build" >&2
    exit 1
  }
  export_log="$(mktemp)"
  # shellcheck disable=SC1091
  set +u
  if . "$IDF_DIR/export.sh" >"$export_log" 2>&1; then
    set -u
  else
    set -u
    echo "error: cannot source the ESP-IDF env from $IDF_DIR/export.sh:" >&2
    sed 's/^/   /' "$export_log" >&2
    rm -f "$export_log"
    exit 1
  fi
  rm -f "$export_log"
  # The builds are reproducible (sdkconfig.defaults); a tool that reads it stamps the commit's time, not the clock's.
  SOURCE_DATE_EPOCH="$(git -C "$HERE" log -1 --format=%ct)"
  export SOURCE_DATE_EPOCH
  # The build folder at its real path too, as HERE is: a BUILD_DIR given through a symlink is resolved.
  mkdir -p "$BUILD_DIR"
  BUILD_DIR="$(cd "$BUILD_DIR" && pwd -P)"
  BIN="$BUILD_DIR/interns_commander.bin"
  # Build against a THROWAWAY sdkconfig, regenerated from sdkconfig.defaults on every release.
  #
  # A release must not inherit whatever config this machine happens to have. `sdkconfig` is gitignored and
  # generated, and ESP-IDF seeds it from sdkconfig.defaults ONLY when it does not exist — so a checkout that
  # has been building since before a defaults change keeps the old values indefinitely, with no warning.
  # That is how 0.0.1/0.0.2 shipped with an 8 KiB main task stack two weeks after the fix raising it to
  # 10 KiB landed, producing firmware that crashed mid-OTA and could not update itself.
  #
  # Deleting it costs a reconfigure (~10s) per release and makes the published binary a function of the
  # tracked defaults alone. The developer's interactive devices/harness-device/firmware/sdkconfig is left untouched.
  RELEASE_SDKCONFIG="$BUILD_DIR/sdkconfig.release"
  rm -f "$RELEASE_SDKCONFIG"
  echo ">> building… (build dir $BUILD_DIR, fresh config from sdkconfig.defaults)"
  BUILD_LOG="$(mktemp)"
  if ! idf.py -C "$HERE" -B "$BUILD_DIR" -DIDF_TARGET="$IDF_TARGET_BOARD" -DSDKCONFIG="$RELEASE_SDKCONFIG" build 2>&1 | tee "$BUILD_LOG"; then
    if grep -q "idf.py fullclean" "$BUILD_LOG"; then
      echo ">> build env changed; running idf.py fullclean and retrying once"
      idf.py -C "$HERE" -B "$BUILD_DIR" fullclean
      rm -f "$RELEASE_SDKCONFIG"
      idf.py -C "$HERE" -B "$BUILD_DIR" -DIDF_TARGET="$IDF_TARGET_BOARD" -DSDKCONFIG="$RELEASE_SDKCONFIG" build
    else
      exit 1
    fi
  fi
  rm -f "$BUILD_LOG"
  BUILD_LOG=""
  # Clean again, but the version.txt step 1 bumped: a file edited while it built may be in the image, and a restore
  # after it leaves no reflog entry for the publish's check to see, so its record would pass a --no-build publish.
  python3 -I "$RECORD_PY" built "$VER_FILE" || exit 1
fi

[ -f "$BIN" ] || { echo "error: $BIN not found — build first (drop --no-build)" >&2; exit 1; }

# THE IMAGE MUST BE THE VERSION IT GOES OUT AS, built or not.
#
# The manifest names $VER, and fw_update.c compares the offered version to the image's own. With --no-build,
# $BUILD_DIR may hold a stale image (the last release's, or a dev build) that would go out to every dial under
# the next version (#5067). A build is no proof either: $BUILD_DIR is reused between releases and only its
# sdkconfig is deleted, so a PROJECT_VER cached in its CMake cache beats version.txt, which is how
# `0.0.94-habitat` shipped on 2026-09-29 (#5069). So the image's esp_app_desc_t.version must equal $VER on
# every upload, read the way devices/harness-pro's check_image does (#5066): magic 0xABCD5432 at 0x20,
# version at 0x30. Checked before any bucket call. The hint follows the cause: --no-build uploads an old image;
# a build stamps version.txt, which step 1 has set to $VER (or left alone: a key's first release, with the
# version it holds given), unless a cached PROJECT_VER beats it. A built image that is not version.txt's names
# the cache, and both when version.txt is wrong too.
APP_VER_PY='import sys
path,want,build,built,ver_file=sys.argv[1:6]
d=open(path,"rb").read()[0x20:0x50]
got=d[0x10:].split(b"\0")[0].decode("ascii","replace") if d[:4]==b"\x32\x54\xcd\xab" else None
if got==want: sys.exit(0)
try: txt=open(ver_file).read().strip()
except OSError: txt=""
clean="clean it (idf.py -B %s fullclean, or delete %s)" % (build, build)
if built!="1": fix="--no-build uploads the image an earlier build left in %s: %s and run again without --no-build" % (build, clean)
else:
    fix=[]
    if got!=txt: fix.append("%s holds a PROJECT_VER in its CMake cache, which beats version.txt: %s" % (build, clean))
    if txt!=want: fix.append("The build stamps %s, which holds %s: write %s there" % (ver_file, txt or "nothing", want))
    fix=". ".join(fix)+" and run again"
sys.exit("abort: %s has %s, but %s is being published. %s" % (path, "no app description" if got is None else "app version "+got, want, fix))'
python3 -I -c "$APP_VER_PY" "$BIN" "$VER" "$BUILD_DIR" "$DO_BUILD" "$VER_FILE" || exit 1

# --- Step 3: upload the .bin + merge the manifest ---
GCS_PATH="${GCS_PATH:-harness/esp32/bin/${VER}.bin}"
SHA="$(shasum -a 256 "$BIN" | awk '{print $1}')"
SIZE="$(wc -c < "$BIN" | tr -d ' ')"
URL="${GCS_PUBLIC_BASE_URL%/}/${GCS_PATH#/}"

NOCACHE='--cache-control=no-cache, no-store, must-revalidate'
BIN_GS="gs://${GCS_BUCKET}/${GCS_PATH}"; META_GS="gs://${GCS_BUCKET}/${METADATA_PATH}"

if [ "$DRY" -eq 1 ]; then
  echo ">> DRY RUN: nothing is uploaded. $VER (sha256=$SHA, $SIZE bytes) would go to $BIN_GS"
  [ "$DO_BUILD" -eq 0 ] || python3 -I "$RECORD_PY" write circle $$ "$VER" "$SHA"
  DONE=1
  exit 0
fi
# Only the image the build dry run built, before any bucket call.
python3 -I "$RECORD_PY" check circle "$VER" "$SHA" || exit 1

# Published the way devices/harness-pro's script does (#5051, #5421). The manifest is shared by every board: it is
# written only through scripts/gcs_manifest.py, which reads it at a generation, merges this board's entry, checks that
# every other key is as read, and writes over that generation; another board's write in between is read again and kept.
# One that cannot be read stops the upload instead of starting from {}. --held: the bucket's KEY must still be PREV,
# the version step 1 read publicly (#5068), so someone who published meanwhile is never rolled back. A published
# <ver>.bin is never overwritten: identical bytes are accepted, so a rerun after a stopped manifest write finishes;
# different bytes stop the upload.
MANIFEST_PY="$HERE/../../../scripts/gcs_manifest.py"

echo ">> uploading firmware $VER ($SIZE bytes, sha256=$SHA)"
echo "   dest: $BIN_GS"
ENTRY="$(mktemp)"   # removed by cleanup() on EXIT
# The board's entry, a fields change: these four are set and the versions repoints withdrew (#5361) stay.
python3 -I -c 'import json,sys; v,u,h,n,f=sys.argv[1:6]; json.dump({"version":v,"url":u,"sha256":h,"size":int(n)},open(f,"w"))' \
  "$VER" "$URL" "$SHA" "$SIZE" "$ENTRY"

echo ">> merging manifest: $META_GS  (${OTA_KEY} = {version,url,sha256,size})"
# Read, merged and checked first, so a manifest that cannot be written stops before the image goes up.
python3 -I "$MANIFEST_PY" --check "$META_GS" fields "$OTA_KEY" "$ENTRY" --held "$OTA_KEY" "$PREV" \
  || { echo "abort: cannot publish to $META_GS (the reason is above); nothing was uploaded" >&2; exit 1; }
# A published <ver>.bin is never overwritten (#5051), through the one check (scripts/gcs_put_once.py): nothing there
# uploads create-only; the same bytes already there are accepted, so a --no-build rerun after a lost manifest race
# finishes, and so does a lost race on the image itself; other bytes stop the upload. The manifest names only bytes the
# bucket holds.
python3 -I "$PUT_ONCE" "$BIN" "$BIN_GS" --sha256 "$SHA" "$NOCACHE" \
  || { echo "abort: cannot upload $BIN_GS (the reason is above); the manifest is unchanged. After a lost race, re-run with --no-build: the same bytes are accepted. Other bytes there need a new version." >&2; exit 1; }
python3 -I "$MANIFEST_PY" "$META_GS" fields "$OTA_KEY" "$ENTRY" --held "$OTA_KEY" "$PREV" \
  || { echo "abort: the manifest was not written (the reason is above). Re-run with --no-build: the uploaded image stays and is accepted. If $OTA_KEY was published meanwhile, a re-run stops again: find who published it before a new release." >&2; exit 1; }
# The version is tracked by the remote metadata.json (single source of truth) — we do NOT git-commit
# or push version.txt: cleanup() puts it back (it only stamps the firmware at build time).

echo ""
echo ">> published firmware $VER"
echo "   url:      $URL"
echo "   sha256:   $SHA"
echo "   manifest: ${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
echo "   devices will update to $VER on their next boot or within ~6h."
DONE=1
