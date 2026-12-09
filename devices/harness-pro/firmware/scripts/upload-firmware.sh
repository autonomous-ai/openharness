#!/usr/bin/env bash
# Publish the Harness Pro or Harness Max firmware OTA. MAINTAINER ONLY (needs gcloud auth + ESP-IDF 5.5.4).
#
#   scripts/upload-firmware.sh [--board pro|max] --check-only BIN   image checks only; exit 0 ok / 1 refused
#   scripts/upload-firmware.sh [--board pro|max] --dry-run          next version + build + checks; PRINT the gcloud commands
#   scripts/upload-firmware.sh [--board pro|max]                    the same, then upload for real
#
# --board is pro by default and given at most once. Writes only the board's key of the shared manifest (data["harness-pro"] or
# data["harness-max"]); every other key, the round dial's included, is never touched.
set -euo pipefail

USAGE="usage: $0 [--board pro|max] [--dry-run | --check-only BIN]"
BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${BUCKET}}"
METADATA_PATH="harness/esp32/ota/metadata.json"
IDF_DIR="${IDF_DIR:-$HOME/esp/esp-idf-5.5.4}"
BUILD_DIR="build-release"
# UPLOAD_FW_ESPTOOL is for test_upload_checks.sh's fake only; a plain ESPTOOL some shell exports is never read.
ESPTOOL="${UPLOAD_FW_ESPTOOL:-$HOME/.harness/flasher/esptool-v5.3.1-macos-amd64/esptool-macos-amd64/esptool}"

usage() { echo "$USAGE" >&2; exit 64; }
# A flag's value missing or empty is the usage line: an empty --check-only would otherwise fall through to a release.
BOARD=""; DRY=0; CHECK_ONLY=""; MERGE_TEST=""; VERIFY_TEST=""; VERSION_TEST=""; PLAN_TEST=""
while [ $# -gt 0 ]; do
    case "$1" in
        # A second --board is refused, never the last one wins: make upload-max ARGS="--board pro" adds one.
        --board) [ -n "${2:-}" ] && [ -z "$BOARD" ] || usage; BOARD="$2"; shift 2 ;;
        --dry-run) DRY=1; shift ;;
        --check-only) [ -n "${2:-}" ] || usage; CHECK_ONLY="$2"; shift 2 ;;
        --merge-test) [ -n "${2:-}" ] || usage; MERGE_TEST="$2"; shift 2 ;;   # hidden, offline tests
        --verify-test) [ -n "${2:-}" ] && [ -n "${3:-}" ] || usage; VERIFY_TEST="$2"; VERIFY_DST="$3"; shift 3 ;;
        --version-test) [ -n "${2:-}" ] || usage; VERSION_TEST="$2"; shift 2 ;;
        --plan-test) [ -n "${2:-}" ] && [ -n "${3:-}" ] || usage; PLAN_TEST="$2"; PLAN_BIN="$3"; shift 3 ;;
        *) usage ;;
    esac
done
BOARD="${BOARD:-pro}"

# The board's row: its manifest key, its app's project name and its folder in the bucket. A board not in the table
# stops here, before anything is read, and never falls back to pro. Both boards are an ESP32-P4 >= v3.0.
case "$BOARD" in
    pro) OTA_KEY="harness-pro"; PROJECT="harness_pro"; GCS_DIR="harness/esp32-pro/bin" ;;
    max) OTA_KEY="harness-max"; PROJECT="harness_max"; GCS_DIR="harness/esp32-max/bin" ;;
    *) usage ;;
esac

# MERGE_PY: SRC -> DST with only data[key] set. CHECK_PY: every other key of SRC must be unchanged in DST.
MERGE_PY='import json,sys
src,dst,key,version,url,sha,size=sys.argv[1:8]
try: data=json.load(open(src))
except (OSError,ValueError) as e: sys.exit("abort: manifest is not valid JSON: %s" % e)
if not isinstance(data,dict): sys.exit("abort: manifest is not a JSON object")
data[key]={"version":version,"url":url,"sha256":sha,"size":int(size)}
json.dump(data,open(dst,"w"),indent=2); open(dst,"a").write("\n")'
CHECK_PY='import json,sys
src,dst,key=sys.argv[1:4]
a,b=json.load(open(src)),json.load(open(dst))
if not isinstance(b,dict) or any(k != key and (k not in b or b[k] != v) for k,v in a.items()):
    sys.exit("abort: merge changed or dropped a key other than %s" % key)'
# NEXT_PY KEY < manifest: the version the release builds, the key's patch + 1, or 0.1.0 when the key is absent.
NEXT_PY='import json, re, sys
key = sys.argv[1]
d = json.load(sys.stdin)
if not isinstance(d, dict): sys.exit("manifest is not a JSON object")
cur = (d.get(key) or {}).get("version")
if cur is None: print("0.1.0")
else:
    m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", cur)
    if not m: sys.exit("manifest %s version %r is not X.Y.Z" % (key, cur))
    print("%s.%s.%d" % (m[1], m[2], int(m[3]) + 1))'
# KEY_PY KEY < manifest: the key's version, "" when the key is absent; fails unless the manifest is a JSON object.
KEY_PY='import json, sys
d = json.load(sys.stdin)
if not isinstance(d, dict): sys.exit("manifest is not a JSON object")
print((d.get(sys.argv[1]) or {}).get("version", ""))'
NOCACHE='--cache-control=no-cache, no-store, must-revalidate'

# gcs_generation gs://obj -> prints the generation, or 0 when the object does not exist; any other failure aborts.
gcs_generation() {
    local out
    if out="$(gcloud storage objects describe "$1" --format='value(generation)' 2>&1)"; then printf '%s' "$out"
    elif printf '%s' "$out" | grep -qiE 'not found|404|No URLs matched'; then echo 0
    else echo "abort: cannot describe $1: $out" >&2; return 1; fi
}

if [ -n "$MERGE_TEST" ]; then
    D="$(mktemp)"; python3 -I -c "$MERGE_PY" "$MERGE_TEST" "$D" "$OTA_KEY" 9.9.9 u s 1 || exit 1
    python3 -I -c "$CHECK_PY" "$MERGE_TEST" "$D" "$OTA_KEY" || exit 1
    cat "$D"; rm -f "$D"; exit 0
fi
if [ -n "$VERIFY_TEST" ]; then python3 -I -c "$CHECK_PY" "$VERIFY_TEST" "$VERIFY_DST" "$OTA_KEY"; exit $?; fi

# key_version < manifest: the board key's version, the one reader of both PREV (public) and GOT (the bucket's copy).
key_version() { python3 -I -c "$KEY_PY" "$OTA_KEY"; }

# versions: VER and PREV from the manifest text in MANIFEST, and the line the release prints for them.
versions() {
    VER="$(printf '%s' "$MANIFEST" | python3 -I -c "$NEXT_PY" "$OTA_KEY")" || return 1
    PREV="$(printf '%s' "$MANIFEST" | key_version)" || return 1
    echo ">> next version: $VER (public manifest has: ${PREV:-none})"
}

if [ -n "$VERSION_TEST" ]; then MANIFEST="$(cat "$VERSION_TEST")"; versions || exit 1; exit 0; fi

# release_facts: what VER's image BIN publishes and where, for the plan and the upload alike.
release_facts() {
    SHA="$(shasum -a 256 "$BIN" | awk '{print $1}')"
    SIZE="$(wc -c < "$BIN" | tr -d ' ')"
    GCS_PATH="$GCS_DIR/${VER}.bin"
    URL="${BASE_URL%/}/$GCS_PATH"
    BIN_GS="gs://$BUCKET/$GCS_PATH"; META_GS="gs://$BUCKET/$METADATA_PATH"
}

# print_plan: the gcloud commands the upload would run for release_facts' image; PREV is the key's public version.
print_plan() {
    echo ">> DRY RUN: nothing is uploaded. Would run:"
    echo "gcloud storage objects describe $BIN_GS   # must be not-found, else abort"
    echo "gcloud storage cp --no-clobber '$NOCACHE' '$BIN' $BIN_GS"
    echo "GEN=\$(gcloud storage objects describe $META_GS --format='value(generation)')   # 0 only if not found; other errors abort"
    echo "gcloud storage cp $META_GS#\$GEN SRC.json   # {} only when GEN=0; aborts unless $OTA_KEY version == '${PREV:-none}'"
    echo "python3 -I -c '<set data[\"$OTA_KEY\"]={version:$VER,url:$URL,sha256:$SHA,size:$SIZE}; abort if not an object>' SRC.json DST.json"
    echo "python3 -I -c '<abort if any other key of SRC.json is missing or changed in DST.json>' SRC.json DST.json"
    echo "gcloud storage cp --if-generation-match=\$GEN --content-type=application/json '$NOCACHE' DST.json $META_GS"
}

# The plan --dry-run prints, for a given version and app: no manifest read, no build.
if [ -n "$PLAN_TEST" ]; then VER="$PLAN_TEST"; BIN="$PLAN_BIN"; PREV=""; release_facts; print_plan; exit 0; fi

# check_image BIN -> prints every reason it is refused; returns 1 if any.
check_image() {
    local bin="$1" info bad=0
    [ -f "$bin" ] || { echo "refused: $bin not found" >&2; return 1; }
    if [ -x "$ESPTOOL" ]; then info="$("$ESPTOOL" image-info "$bin" 2>&1)"
    else info="$(python3 -m esptool image-info "$bin" 2>&1)" || { echo "refused: no esptool (flasher or python -m esptool)" >&2; return 1; }
    fi
    printf '%s' "$info" | grep -q 'Chip ID: 18 (ESP32-P4)' || { echo "refused: chip is not esp32p4" >&2; bad=1; }
    printf '%s' "$info" | grep -q 'Minimal chip revision: v3\.0,' || { echo "refused: minimum chip revision is not v3.0" >&2; bad=1; }
    # esptool 5.3.1 does not print the app description, so read esp_app_desc_t directly:
    # version at 0x30, project_name at 0x50 (24-byte header + 8-byte segment header + 16 bytes), magic 0xABCD5432 at 0x20.
    local desc magic ver proj
    desc="$(python3 -I - "$bin" <<'PY'
import sys
d = open(sys.argv[1], "rb").read()[0x20:0x70]
f = lambda b: b.split(b"\0")[0].decode("ascii", "replace")
print(d[:4].hex(), f(d[0x10:0x30]) or "-", f(d[0x30:0x50]) or "-")
PY
)"
    read -r magic ver proj <<<"$desc"
    [ "$magic" = "3254cdab" ] || { echo "refused: no app description (bad magic $magic)" >&2; return 1; }
    [ "$proj" = "$PROJECT" ] || { echo "refused: project name is '$proj', want $PROJECT" >&2; bad=1; }
    [[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "refused: version '$ver' is not plain X.Y.Z" >&2; bad=1; }
    [ "$bad" -eq 0 ] && echo "ok: $bin is $PROJECT $ver, esp32p4 >= v3.0"
    return "$bad"
}

if [ -n "$CHECK_ONLY" ]; then check_image "$CHECK_ONLY" && exit 0 || exit 1; fi

# hello_offers_ota FILE: whether FILE defines CABLE_HELLO_OTA=1 on a target_compile_definitions line, and nowhere 0
# or another value. A missing file or no define says no.
hello_offers_ota() {
    local vals
    vals="$(grep -E '^[[:space:]]*target_compile_definitions[[:space:]]*\(' "$1" 2>/dev/null | sed 's/#.*//' \
        | grep -oE 'CABLE_HELLO_OTA=[^[:space:])"]*' | cut -d= -f2)" || return 1
    [ -n "$vals" ] && ! printf '%s\n' "$vals" | grep -qvx 1
}

# A Max image published while its hello says no update is never offered a later one; only a USB reflash moves it. So
# the Max releases nothing, not even a dry run, until the first release's PR flips the hello. The Pro's hello already
# offers updates. UPLOAD_FW_HELLO_CMAKELISTS is for test_upload_checks.sh's synthetic file only.
if [ "$BOARD" = max ]; then
    HELLO_CMAKELISTS="${UPLOAD_FW_HELLO_CMAKELISTS:-$(dirname "$0")/../../../harness-$BOARD/firmware/main/CMakeLists.txt}"
    hello_offers_ota "$HELLO_CMAKELISTS" || {
        echo "refused: the Max's hello offers no update: $HELLO_CMAKELISTS does not define CABLE_HELLO_OTA=1." >&2
        echo "Flip it first, in the first release's PR (README, \"Release over the cable\", step 1). An image" \
             "published before the flip is never offered an update and needs a USB reflash." >&2
        exit 1
    }
fi

# --- next version from the live manifest: patch+1, 0.1.0 when this key is absent ---
MANIFEST="$(curl -fsS -H 'Cache-Control: no-cache' "$BASE_URL/$METADATA_PATH")" \
    || { echo "error: cannot read $BASE_URL/$METADATA_PATH" >&2; exit 1; }
versions || exit 1

# --- build (fresh config each time: sdkconfig is gitignored and can be stale) ---
# The board's firmware folder, from its name: harness-<board>/firmware beside the Pro's under devices/.
FW_DIR="$(cd "$(dirname "$0")/../../../harness-$BOARD/firmware" && pwd)"
cd "$FW_DIR"
# shellcheck disable=SC1091
[ -f "$IDF_DIR/export.sh" ] && . "$IDF_DIR/export.sh" >/dev/null
rm -rf "$BUILD_DIR"
# throwaway sdkconfig: only sdkconfig.defaults applies, never the local project-root sdkconfig
idf.py -B "$BUILD_DIR" -DSDKCONFIG="$BUILD_DIR/sdkconfig.release" -DPROJECT_VER="$VER" build
BIN="$FW_DIR/$BUILD_DIR/$PROJECT.bin"
check_image "$BIN" || exit 1
release_facts

if [ "$DRY" -eq 1 ]; then print_plan; exit 0; fi

echo ">> uploading $VER ($SIZE bytes, sha256=$SHA)"
[ "$(gcs_generation "$BIN_GS")" = 0 ] || { echo "abort: $BIN_GS already published" >&2; exit 1; }
SRC="$(mktemp)"; DST="$(mktemp)"; trap 'rm -f "$SRC" "$DST"' EXIT
GEN="$(gcs_generation "$META_GS")" || exit 1
if [ "$GEN" = 0 ]; then printf '{}' > "$SRC"
else gcloud storage cp "$META_GS#$GEN" "$SRC" || { echo "abort: cannot fetch $META_GS#$GEN" >&2; exit 1; }
fi
GOT="$(key_version < "$SRC")" || { echo "abort: fetched manifest is not a JSON object" >&2; exit 1; }
[ "$GOT" = "$PREV" ] || { echo "abort: $OTA_KEY is '$GOT' in the bucket but '$PREV' publicly; someone published meanwhile" >&2; exit 1; }
python3 -I -c "$MERGE_PY" "$SRC" "$DST" "$OTA_KEY" "$VER" "$URL" "$SHA" "$SIZE" || exit 1
python3 -I -c "$CHECK_PY" "$SRC" "$DST" "$OTA_KEY" || exit 1
gcloud storage cp --no-clobber "$NOCACHE" "$BIN" "$BIN_GS"
gcloud storage cp --if-generation-match="$GEN" --content-type=application/json "$NOCACHE" "$DST" "$META_GS" \
    || { echo "abort: manifest changed since it was read (generation $GEN); someone else published. Re-run." >&2; exit 1; }
echo ">> published $OTA_KEY $VER: $URL"
