#!/usr/bin/env bash
# Full device firmware release: bump version -> build -> upload to a PUBLIC GCS bucket.
# The daemon reads the same manifest and pushes a newer image to a dial over the cable
# (cli/src/cable/fwPush.ts).
#
# Usage:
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
# Prereqs: `gcloud storage` authenticated (gcloud auth) with WRITE access to the bucket; the bucket/objects
# must be public-read so devices can download without credentials. `idf.py` on PATH (or IDF_PATH set).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"    # devices/harness-device/firmware
VER_FILE="$HERE/version.txt"
# A DEDICATED release build dir, so publishing never clobbers the interactive `build/` dir — both stay
# warm (with ccache, near-instant rebuilds). Override BUILD_DIR via env if needed.
BUILD_DIR_FROM_ENV="${BUILD_DIR:-}"
BUILD_DIR="${BUILD_DIR:-$HERE/build-prod}"
BIN="$BUILD_DIR/interns_commander.bin"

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
REPOINT=""; REPOINT_ARGS=(); NEXT_TEST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build)  DO_BUILD=0 ;;
    --no-commit) DO_COMMIT=0 ;;   # deprecated no-op: version.txt is no longer committed
    --repoint)   [ -n "${2:-}" ] && [ -z "$REPOINT" ] || { echo "error: --repoint takes one X.Y.Z" >&2; exit 1; }
                 REPOINT="$2"; shift ;;
    --dry-run)   REPOINT_ARGS+=(--dry-run) ;;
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
if [ -z "$REPOINT" ] && [ ${#REPOINT_ARGS[@]} -gt 0 ]; then
  echo "error: --dry-run and --sha256 go with --repoint" >&2; exit 1
fi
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

# Restore version.txt (if we bumped it) and clean temp files when the release doesn't finish — so a
# failed or interrupted run (e.g. build error, Ctrl-C) doesn't leave version.txt advanced with nothing published.
# It gets back the exact bytes it held before the run (#5110), not the published version bumped from: a stale
# local one stays stale, and its newline or CRLF stay as they were. One the run created is removed.
# Every name it reads is set here first: one exported in the caller's shell is not the run's to restore or delete.
VER_SAVED=""; VER_SNAP=""; PUBLISHED=0; SRC=""; DST=""; REMOTE_BIN=""; DESCRIBE_ERR=""; BUILD_LOG=""
cleanup() {
  local rc=$?
  # Only a change is undone: a stop before the bump's write, or a write refused (a read-only version.txt, whose
  # put-back would fail too and end cleanup() under set -e), leaves version.txt unwritten.
  if [ -n "${VER_SAVED:-}" ] && [ "${PUBLISHED:-0}" -ne 1 ]; then
    if [ "$VER_SAVED" = absent ]; then
      if [ -e "$VER_FILE" ]; then
        rm -f "$VER_FILE"
        echo ">> removed version.txt, which the run created (release did not complete)" >&2
      fi
    elif ! cmp -s "$VER_SAVED" "$VER_FILE"; then
      cat "$VER_SAVED" > "$VER_FILE"
      echo ">> restored version.txt as it was before the run (release did not complete)" >&2
    fi
  fi
  rm -f "${VER_SNAP:-}" "${SRC:-}" "${DST:-}" "${REMOTE_BIN:-}" "${DESCRIBE_ERR:-}" "${BUILD_LOG:-}"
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
e=(json.load(sys.stdin).get(sys.argv[1]) or {}); w=e.get("withdrawn") or []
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
if [ "$DO_BUILD" -eq 1 ]; then
  if ! command -v idf.py >/dev/null 2>&1; then
    # Auto-source the ESP-IDF env from IDF_PATH or common install locations.
    for cand in "${IDF_PATH:+$IDF_PATH/export.sh}" "$HOME/esp/esp-idf/export.sh" "$HOME/esp/v5.5/esp-idf/export.sh"; do
      if [ -n "$cand" ] && [ -f "$cand" ]; then
        export_log="$(mktemp)"
        # shellcheck disable=SC1091
        set +u
        if . "$cand" >"$export_log" 2>&1; then
          set -u
          rm -f "$export_log"
          break
        fi
        set -u
        echo ">> warning: failed to source ESP-IDF env from $cand" >&2
        sed 's/^/   /' "$export_log" >&2
        rm -f "$export_log"
      fi
    done
  fi
  command -v idf.py >/dev/null 2>&1 || {
    echo "error: idf.py not found. Source the ESP-IDF env first (. \$IDF_PATH/export.sh) or pass --no-build" >&2
    exit 1
  }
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

# Published the way devices/harness-pro's script does (#5051). The manifest is shared by every board, so
# one that cannot be read stops the upload instead of starting from {} (which dropped the other boards'
# keys and stopped their cable updates), and the write lands only on the generation it was read at. A
# published <ver>.bin is never overwritten: identical bytes are accepted, so a rerun after a lost manifest
# race finishes; different bytes stop the upload. This script's own copy: devices/ has no shared folder.
# MERGE_PY: SRC -> DST with only data[key] set. CHECK_PY: every other key of SRC must be unchanged in DST.
MERGE_PY='import json,sys
src,dst,key,version,url,sha,size=sys.argv[1:8]
try: data=json.load(open(src))
except (OSError,ValueError) as e: sys.exit("abort: manifest is not valid JSON: %s" % e)
if not isinstance(data,dict): sys.exit("abort: manifest is not a JSON object")
old=data.get(key); w=old.get("withdrawn") if isinstance(old,dict) else None
data[key]={"version":version,"url":url,"sha256":sha,"size":int(size)}
if w: data[key]["withdrawn"]=w   # the versions repoints withdrew (#5361) outlive the release
json.dump(data,open(dst,"w"),indent=2); open(dst,"a").write("\n")'
CHECK_PY='import json,sys
src,dst,key=sys.argv[1:4]
a,b=json.load(open(src)),json.load(open(dst))
if not isinstance(b,dict) or any(k != key and (k not in b or b[k] != v) for k,v in a.items()):
    sys.exit("abort: merge changed or dropped a key other than %s" % key)'
# SAME_PY SRC KEY PREV: the bucket copy's KEY version must be PREV, the one step 1 read publicly (#5068), as
# devices/harness-pro's script checks: the generation match guards only against a write after our read, so
# someone who published between step 1 and that read (an explicit higher version mid-build) would otherwise
# be rolled back. Absent equals absent only (an empty PREV, a manifest without KEY, or none: {}).
SAME_PY='import json,sys
src,key,prev=sys.argv[1:4]
v=json.load(open(src)).get(key)
got=None if v is None else (v.get("version") if isinstance(v,dict) else v)
show=lambda x: "absent" if x is None else "%r" % str(x)
if got!=(prev or None):
    sys.exit("abort: %s is %s in the bucket but %s publicly; someone published meanwhile. Re-run." % (key, show(got), show(prev or None)))'

# gcs_generation gs://obj -> prints the generation, or 0 when the object does not exist; any other failure aborts.
# Not-found is gcloud's own 404 only ("gs://<object> not found: 404.", or "HTTPError 404:" without a URL), never
# any message that merely says "not found" or holds "404". stderr is kept apart: gcloud may print a notice
# there after a describe that succeeded, and it is not part of the generation.
gcs_generation() {
  local out
  if out="$(gcloud storage objects describe "$1" --format='value(generation)' 2>"$DESCRIBE_ERR")"; then
    [[ "$out" =~ ^[0-9]+$ ]] || { echo "abort: cannot describe $1: generation '$out' is not a number" >&2; return 1; }
    printf '%s' "$out"
  elif grep -qE 'not found: 404\.|HTTPError 404:' "$DESCRIBE_ERR"; then echo 0
  else echo "abort: cannot describe $1: $(cat "$DESCRIBE_ERR")" >&2; return 1; fi
}

echo ">> uploading firmware $VER ($SIZE bytes, sha256=$SHA)"
echo "   dest: $BIN_GS"
SRC="$(mktemp)"; DST="$(mktemp)"; REMOTE_BIN="$(mktemp)"; DESCRIBE_ERR="$(mktemp)"   # removed by cleanup() on EXIT
BIN_GEN="$(gcs_generation "$BIN_GS")" || exit 1
if [ "$BIN_GEN" != 0 ]; then
  gcloud storage cp "$BIN_GS#$BIN_GEN" "$REMOTE_BIN" || { echo "abort: cannot fetch $BIN_GS#$BIN_GEN to compare" >&2; exit 1; }
  REMOTE_SHA="$(shasum -a 256 "$REMOTE_BIN" | awk '{print $1}')"
  REMOTE_SIZE="$(wc -c < "$REMOTE_BIN" | tr -d ' ')"
  if [ "$REMOTE_SIZE" != "$SIZE" ] || [ "$REMOTE_SHA" != "$SHA" ]; then
    echo "abort: $BIN_GS already exists with different bytes (bucket: $REMOTE_SIZE bytes, sha256=$REMOTE_SHA; local: $SIZE bytes, sha256=$SHA); a published image is never overwritten" >&2
    exit 1
  fi
  echo "   $BIN_GS already exists with the same size and sha256: accepted, nothing uploaded"
fi

echo ">> merging manifest: $META_GS  (${OTA_KEY} = {version,url,sha256,size})"
GEN="$(gcs_generation "$META_GS")" || exit 1
if [ "$GEN" = 0 ]; then
  echo "   (no existing metadata.json — creating a new one)"
  printf '{}' > "$SRC"
else
  gcloud storage cp "$META_GS#$GEN" "$SRC" || { echo "abort: cannot fetch $META_GS#$GEN" >&2; exit 1; }
fi
python3 -I -c "$MERGE_PY" "$SRC" "$DST" "$OTA_KEY" "$VER" "$URL" "$SHA" "$SIZE" || exit 1
python3 -I -c "$CHECK_PY" "$SRC" "$DST" "$OTA_KEY" || exit 1
python3 -I -c "$SAME_PY" "$SRC" "$OTA_KEY" "$PREV" || exit 1   # after MERGE_PY has checked SRC is a JSON object
if [ "$BIN_GEN" = 0 ]; then
  # Generation 0 = create only. Not --no-clobber: it skips an object someone uploaded since our check and
  # exits 0, and the manifest would then name their bytes with our sha256 (gcloud refuses both together).
  gcloud storage cp --if-generation-match=0 "$NOCACHE" "$BIN" "$BIN_GS" \
    || { echo "abort: cannot upload $BIN_GS (another upload may have created it since it was checked); the manifest is unchanged. Re-run with --no-build: identical bytes are accepted, different bytes stop the upload." >&2; exit 1; }
fi
gcloud storage cp --if-generation-match="$GEN" --content-type=application/json "$NOCACHE" "$DST" "$META_GS" \
  || { echo "abort: manifest changed since it was read (generation $GEN); someone else published. Re-run with --no-build: the uploaded image stays and is accepted." >&2; exit 1; }
PUBLISHED=1   # release completed — cleanup() must NOT revert version.txt

# The version is tracked by the remote metadata.json (single source of truth) — we do NOT git-commit
# or push version.txt. It stays modified locally (used only to stamp the firmware at build time).

echo ""
echo ">> published firmware $VER"
echo "   url:      $URL"
echo "   sha256:   $SHA"
echo "   manifest: ${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}"
echo "   devices will update to $VER on their next boot or within ~6h."
