#!/usr/bin/env bash
# Publish the Harness Pro or Harness Max firmware OTA. MAINTAINER ONLY (needs gcloud auth, ESP-IDF 5.5.4 and, to
# build, a python3 with Pillow 12.1.1).
#
#   scripts/upload-firmware.sh [--board pro|max] --check-only BIN   image checks only; exit 0 ok / 1 refused
#   scripts/upload-firmware.sh [--board pro|max] --dry-run          next version + build + checks; PRINT the gcloud
#                                                                   commands, and record the build for the publish
#   scripts/upload-firmware.sh [--board pro|max]                    a clean tree, the same build, then upload for real
#   scripts/upload-firmware.sh [--board pro|max] --repoint X.Y.Z [--dry-run] [--sha256 HEX]
#     for a bad release: point the board's manifest entry back at its own image X.Y.Z, published earlier, checked and
#     read back (devices/firmware-release/repoint.py, the dial's tool's too). It stops more boards from taking the bad
#     version; one already on it stays. The next release then takes the version above the highest image in bin/.
#   --no-build, with --dry-run or the upload: skip the build and publish build-release/'s image as it is, once it
#     passes the checks and its app version is the next one (#5051): after a lost manifest race, the image uploaded.
#
# The upload sends only what its build dry run built (#5524, devices/firmware-release/dry_run_record.py): builds are
# reproducible (CONFIG_APP_REPRODUCIBLE_BUILD), a build --dry-run from a clean tree records {board, version, commit,
# sha256, at}, the commit and time from before its build, and the upload, from a clean tree, built or --no-build,
# refuses unless that record is of this board, version and commit, made since HEAD last moved, with this image's
# sha256. --dry-run --no-build records nothing. No flag skips it.
#
# --board is pro by default and given at most once. Writes only the board's key of the shared manifest
# (data["harness-pro"] or data["harness-max"]); every other key, the round dial's included, is never touched.
set -euo pipefail

USAGE="usage: $0 [--board pro|max] [--no-build] [--dry-run | --check-only BIN] | [--board pro|max] --repoint X.Y.Z [--dry-run] [--sha256 HEX]"
BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${BUCKET}}"
METADATA_PATH="harness/esp32/ota/metadata.json"
IDF_DIR="${IDF_DIR:-$HOME/esp/esp-idf-5.5.4}"
BUILD_DIR="build-release"

usage() { echo "$USAGE" >&2; exit 64; }
# A flag's value missing or empty is the usage line: an empty --check-only would otherwise fall through to a release.
BOARD=""; DRY=0; NO_BUILD=0; CHECK_ONLY=""; MERGE_TEST=""; VERSION_TEST=""; PLAN_TEST=""
REPOINT=""; SHA_PIN=""; NEXT_TEST=""
while [ $# -gt 0 ]; do
    case "$1" in
        # A second --board is refused, never the last one wins: make upload-max ARGS="--board pro" adds one.
        --board) [ -n "${2:-}" ] && [ -z "$BOARD" ] || usage; BOARD="$2"; shift 2 ;;
        --dry-run) DRY=1; shift ;;
        --no-build) NO_BUILD=1; shift ;;
        --check-only) [ -n "${2:-}" ] || usage; CHECK_ONLY="$2"; shift 2 ;;
        --repoint) [ -n "${2:-}" ] && [ -z "$REPOINT" ] || usage; REPOINT="$2"; shift 2 ;;
        --sha256) [ -n "${2:-}" ] && [ -z "$SHA_PIN" ] || usage; SHA_PIN="$2"; shift 2 ;;
        --next-test) [ -n "${2:-}" ] || usage; NEXT_TEST="$2"; shift 2 ;;     # hidden, offline tests
        --merge-test) [ -n "${2:-}" ] || usage; MERGE_TEST="$2"; shift 2 ;;   # hidden, offline tests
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

# The one helper both boards' tools share for the repoint and for the highest version published in a board's bin/.
REPOINT_PY="$(dirname "$0")/../../../firmware-release/repoint.py"
# And the one that ties the upload to its build dry run (#5524). Absolute: the tool cds to the board's firmware folder.
RECORD_PY="$(cd "$(dirname "$0")/../../../firmware-release" && pwd)/dry_run_record.py"
# The one check before each versioned upload (#5413): the same bytes already there skip, other bytes stop. Absolute:
# the tool cds to the board's firmware folder before it uploads, and the Makefile names it by a relative path.
PUT_ONCE="$(cd "$(dirname "$0")/../../../../scripts" && pwd)/gcs_put_once.py"
# The one manifest write of every release (#5421), beside it: generation-checked, read and merged again when another
# board published meanwhile.
MANIFEST_PY="$(dirname "$PUT_ONCE")/gcs_manifest.py"
if [ -n "$REPOINT" ]; then
    # Only --dry-run and --sha256 go with it: a repoint builds, checks and uploads no image.
    [ "$NO_BUILD" -eq 0 ] && [ -z "$CHECK_ONLY$MERGE_TEST$VERSION_TEST$PLAN_TEST$NEXT_TEST" ] || usage
    REPOINT_ARGS=(repoint "$BOARD" "$REPOINT")
    [ "$DRY" -eq 0 ] || REPOINT_ARGS+=(--dry-run)
    [ -z "$SHA_PIN" ] || REPOINT_ARGS+=(--sha256 "$SHA_PIN")
    exec python3 -I "$REPOINT_PY" "${REPOINT_ARGS[@]}"
fi
[ -z "$SHA_PIN" ] || usage

# The build's font bake needs Pillow at CI's pin (#5114). A run that builds picks the first python3 that has it, from
# CMake's list minus the IDF venv (no Pillow by default), with the python3 on PATH resolved before the IDF export
# changes PATH, and passes the checked interpreter, its sys.executable, to idf.py as -DPRO_PYTHON. With none it stops
# here, before the manifest read and the IDF export, not halfway through the build. A run that builds nothing never
# asks. UPLOAD_FW_PYTHONS is for test_upload_checks.sh's fakes only.
PILLOW=12.1.1
# PROBE_PY: one line, "sys.executable<TAB>X.Y<TAB>Pillow's version or none". Only the last line is read: a
# sitecustomize may print before it.
PROBE_PY='import sys
try:
    import PIL; pil = PIL.__version__
except Exception: pil = "none"
print("%s\t%d.%d\t%s" % (sys.executable, sys.version_info[0], sys.version_info[1], pil))'
# PROBE_RE: that line, split on its tabs alone, so an empty sys.executable is still a field.
PROBE_RE=$'^(.*)\t([0-9]+)\\.([0-9]+)\t([^\t]+)$'
BAKE_PY=""
if [ "$NO_BUILD" -eq 0 ] && [ -z "$CHECK_ONLY$MERGE_TEST$VERSION_TEST$PLAN_TEST$NEXT_TEST" ]; then
    if [ -n "${UPLOAD_FW_PYTHONS:-}" ]; then read -ra CANDIDATES <<<"$UPLOAD_FW_PYTHONS"
    else CANDIDATES=(/usr/local/bin/python3 /opt/homebrew/bin/python3 /usr/bin/python3 "$(command -v python3 || true)"); fi
    # tried: what each candidate has. fix_py: the first that is Python 3.10 or later, the oldest Pillow 12.1.1 takes.
    tried=""; fix_py=""; seen="|"
    for py in "${CANDIDATES[@]}"; do
        [ -x "$py" ] || continue
        case "$seen" in *"|$py|"*) continue ;; esac
        seen="$seen$py|"
        probe="$("$py" -c "$PROBE_PY" 2>/dev/null)" || probe=""
        [[ "${probe##*$'\n'}" =~ $PROBE_RE ]] || { tried="${tried:+$tried; }$py: no answer"; continue; }
        major="${BASH_REMATCH[2]}"; minor="${BASH_REMATCH[3]}"; pil="${BASH_REMATCH[4]}"
        # An empty sys.executable (some embedded builds) leaves the candidate's own path.
        [ "$pil" = "$PILLOW" ] && { BAKE_PY="${BASH_REMATCH[1]:-$py}"; break; }
        tried="${tried:+$tried; }$py: Python $major.$minor, $([ "$pil" = none ] && echo "no Pillow" || echo "Pillow $pil")"
        if [ -z "$fix_py" ] && { [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -ge 10 ]; }; }; then fix_py="$py"; fi
    done
    [ -n "$BAKE_PY" ] || {
        install="-m pip install --user --break-system-packages pillow==$PILLOW"
        if [ -n "$fix_py" ]; then fix="$fix_py $install"; else fix="install Python 3.10 or later, then python3 $install"; fi
        echo "refused: the font bake needs Pillow $PILLOW (CI's pin); no python3 here has it" \
             "(tried: ${tried:-no python3 found}). Fix: $fix" >&2
        exit 1
    }
fi

# READ_PY KEY < manifest, the start of NEXT_PY and KEY_PY: cur, the key's version, and m, its X.Y.Z parts; cur is None
# only when the key is missing or null, as in the round dial's script (#5109). Anything else stops with the reason: not
# JSON, not an object, an entry that is not an object (a falsy one too: [] once gave 0.1.0), or one whose version is
# not an ASCII X.Y.Z string (a missing or null version too: {} once gave 0.1.0).
READ_PY='import json, re, sys
key = sys.argv[1]
try: d = json.load(sys.stdin)
except ValueError as e: sys.exit("abort: manifest is not valid JSON: %s" % e)
if not isinstance(d, dict): sys.exit("abort: manifest is not a JSON object")
e = d.get(key)
if e is not None and not isinstance(e, dict):
    kind = {bool: "boolean", int: "number", float: "number", str: "string", list: "array"}[type(e)]
    sys.exit("abort: manifest %s entry is %s %s, not an object" % (key, kind, repr(e)[:60]))
cur = None if e is None else e.get("version")
m = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)", cur) if isinstance(cur, str) else None
if e is not None and not m: sys.exit("abort: manifest %s version %r is not X.Y.Z" % (key, cur))
'
# NEXT_PY KEY < manifest: the version the release builds, the key's patch + 1, or 0.1.0 when the key is absent.
NEXT_PY="$READ_PY"'print("0.1.0" if cur is None else "%s.%s.%d" % (m[1], m[2], int(m[3]) + 1))'
# KEY_PY KEY < manifest: the key's version, "" when the key is absent.
KEY_PY="$READ_PY"'print(cur or "")'
# WITHDRAWN_PY KEY < manifest: the highest version repoints withdrew (#5361), "" when there is none.
WITHDRAWN_PY="$READ_PY"'w = (e or {}).get("withdrawn", [])
if not isinstance(w, list) or not all(isinstance(v, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", v) for v in w):
    sys.exit("abort: manifest %s withdrawn %r is not a list of X.Y.Z" % (key, w))
print(max(w, key=lambda v: tuple(map(int, v.split(".")))) if w else "")'
NOCACHE='--cache-control=no-cache, no-store, must-revalidate'

# entry_json FILE: the board's release entry, for gcs_manifest.py's fields change: these four fields are set and every
# other field the entry holds stays (the versions repoints withdrew, #5361, outlive the release).
entry_json() {
    python3 -I -c 'import json,sys; v,u,h,n,f=sys.argv[1:6]; json.dump({"version":v,"url":u,"sha256":h,"size":int(n)},open(f,"w"))' \
        "$VER" "$URL" "$SHA" "$SIZE" "$1"
}

if [ -n "$MERGE_TEST" ]; then
    D="$(mktemp)"; E="$(mktemp)"; VER=9.9.9 URL=u SHA=s SIZE=1 entry_json "$E"
    python3 -I "$MANIFEST_PY" --local "$MERGE_TEST" "$D" fields "$OTA_KEY" "$E" || { rm -f "$D" "$E"; exit 1; }
    cat "$D"; rm -f "$D" "$E"; exit 0
fi

# key_version < manifest: the board key's version, read from the public copy (PREV).
key_version() { python3 -I -c "$KEY_PY" "$OTA_KEY"; }

# versions: VER and PREV from the manifest text in MANIFEST, and the line the release prints for them. VER is one patch
# above the highest of PREV and the version a repoint withdrew (#5361), so a build-release/ still holding the bad image
# never publishes it again. With LOOKUP=1, a build, the highest image in the board's bin/ counts too: the bad version
# stays published there, and is never built or overwritten again. A --no-build run does not list bin/: it publishes the
# image a lost manifest race left there, under its own version (#5051), and its --dry-run calls no gcloud.
# --version-test stays offline.
LOOKUP=0
versions() {
    VER="$(printf '%s' "$MANIFEST" | python3 -I -c "$NEXT_PY" "$OTA_KEY")" || return 1
    PREV="$(printf '%s' "$MANIFEST" | key_version)" || return 1
    local withdrawn base major minor patch list=--no-list
    withdrawn="$(printf '%s' "$MANIFEST" | python3 -I -c "$WITHDRAWN_PY" "$OTA_KEY")" || return 1
    [ "$LOOKUP" -eq 0 ] || list=""
    base="$(python3 -I "$REPOINT_PY" next-base "$BOARD" $list "$PREV" "$withdrawn")" || return 1
    if [ -n "$base" ]; then IFS=. read -r major minor patch <<<"$base"; VER="$major.$minor.$((10#$patch + 1))"; fi
    echo ">> next version: $VER (public manifest has: ${PREV:-none})"
}

if [ -n "$VERSION_TEST" ]; then MANIFEST="$(cat "$VERSION_TEST")"; versions || exit 1; exit 0; fi
if [ -n "$NEXT_TEST" ]; then MANIFEST="$(cat "$NEXT_TEST")"; LOOKUP=1; versions || exit 1; exit 0; fi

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
    echo "ENTRY.json = {version:$VER,url:$URL,sha256:$SHA,size:$SIZE}"
    echo "python3 -I scripts/gcs_manifest.py --check $META_GS fields $OTA_KEY ENTRY.json --held $OTA_KEY '$PREV'   # reads, merges, checks; writes nothing"
    echo "python3 -I scripts/gcs_put_once.py '$BIN' $BIN_GS --sha256 $SHA '$NOCACHE'   # nothing there: create-only; the same bytes: accepted; other bytes: abort"
    echo "python3 -I scripts/gcs_manifest.py $META_GS fields $OTA_KEY ENTRY.json --held $OTA_KEY '$PREV'   # generation-checked; another board's write is read again and kept"
}

# The plan --dry-run prints, for a given version and app: no manifest read, no build.
if [ -n "$PLAN_TEST" ]; then VER="$PLAN_TEST"; BIN="$PLAN_BIN"; PREV=""; release_facts; print_plan; exit 0; fi

# Every run from here reads an image with esptool: the one Harness's flasher picks for this machine and pins (#5111),
# so an Apple Silicon Mac gets the arm64 build and needs no Rosetta. Resolved before the manifest read and the build. A
# plain ESPTOOL some shell exports is never read.
ESPTOOL="$(bash "$(dirname "$0")/../../../../website/src/app/flash-circle.sh/flash-circle.sh" --esptool-path)" || {
    echo "error: no esptool for this Mac ($(uname -s)-$(uname -m))" >&2   # the flasher's reason is the line above
    exit 1
}

# check_image BIN -> prints every reason it is refused; returns 1 if any.
check_image() {
    local bin="$1" info bad=0
    [ -f "$bin" ] || { echo "refused: $bin not found" >&2; return 1; }
    info="$("$ESPTOOL" image-info "$bin" 2>&1)"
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
    IMAGE_VER="$ver"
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
# the Max releases nothing, not even a dry run, unless its main/CMakeLists.txt defines CABLE_HELLO_OTA=1 (it does): a
# hello turned off stops the release here. The Pro's hello always offers updates (pro_cable.c's default).
# UPLOAD_FW_HELLO_CMAKELISTS is for test_upload_checks.sh's synthetic file only.
if [ "$BOARD" = max ]; then
    HELLO_CMAKELISTS="${UPLOAD_FW_HELLO_CMAKELISTS:-$(dirname "$0")/../../../harness-$BOARD/firmware/main/CMakeLists.txt}"
    hello_offers_ota "$HELLO_CMAKELISTS" || {
        echo "refused: the Max's hello offers no update: $HELLO_CMAKELISTS does not define CABLE_HELLO_OTA=1." >&2
        echo "Set CABLE_HELLO_OTA=1 in the Max's main/CMakeLists.txt first. An image published while its hello" \
             "offers no update is never offered one and needs a USB reflash." >&2
        exit 1
    }
fi

# --- next version from the live manifest: patch+1, 0.1.0 when this key is absent ---
# -q, first (curl honours it nowhere else): the user's .curlrc is not read, as one that says `include` would put the
# response headers into the manifest (#5109).
MANIFEST="$(curl -q -fsS -H 'Cache-Control: no-cache' "$BASE_URL/$METADATA_PATH")" \
    || { echo "error: cannot read $BASE_URL/$METADATA_PATH" >&2; exit 1; }
[ "$NO_BUILD" -eq 1 ] || LOOKUP=1
versions || exit 1

# --- build (fresh config each time: sdkconfig is gitignored and can be stale) ---
# The board's firmware folder, from its name: harness-<board>/firmware beside the Pro's under devices/. Its real path,
# never one through a symlink (macOS's /tmp is one): IDF maps only the build's real paths out of the image
# (-fdebug-prefix-map), so a build at a linked path keeps that path in it, and one commit builds other bytes.
FW_DIR="$(cd "$(dirname "$0")/../../../harness-$BOARD/firmware" && pwd -P)"
cd "$FW_DIR"
# A run that builds or uploads holds the board's release lock to its exit, taken first, so a run started meanwhile in
# this checkout is named as such; the lock notes HEAD and the time, which a dry run's record keeps. Then the tree must
# be committed (#5524): what is built is a commit, and what is published only the build of one.
ENTRY=""; LOCKED=0
on_exit() {
    rm -f "${ENTRY:-}"
    [ "$LOCKED" -eq 0 ] || python3 -I "$RECORD_PY" unlock "$BOARD" $$ || true
}
trap on_exit EXIT
if [ "$DRY" -eq 0 ] || [ "$NO_BUILD" -eq 0 ]; then
    python3 -I "$RECORD_PY" lock "$BOARD" $$ || exit 1
    LOCKED=1
    python3 -I "$RECORD_PY" clean || exit 1
fi
if [ "$NO_BUILD" -eq 0 ]; then
    # ESP-IDF 5.5.4 (IDF_DIR) only, by its own version file: one commit builds one image only with one toolchain, so
    # an idf.py that happens to be on PATH, or another release at IDF_DIR, never builds a release.
    python3 -I "$RECORD_PY" idf "$IDF_DIR" || exit 1
    # shellcheck disable=SC1091
    . "$IDF_DIR/export.sh" >/dev/null
    # The builds are reproducible (sdkconfig.defaults); a tool that reads it stamps the commit's time, not the clock's.
    SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)"
    export SOURCE_DATE_EPOCH
    rm -rf "$BUILD_DIR"
    # throwaway sdkconfig: only sdkconfig.defaults applies, never the local project-root sdkconfig
    idf.py -B "$FW_DIR/$BUILD_DIR" -DSDKCONFIG="$FW_DIR/$BUILD_DIR/sdkconfig.release" -DPROJECT_VER="$VER" \
        -DPRO_PYTHON="$BAKE_PY" build
    # Clean again: a file edited while it built may be in the image, and a restore after it leaves no reflog entry for
    # the publish's check to see, so its record would pass a --no-build publish.
    python3 -I "$RECORD_PY" built || exit 1
fi
BIN="$FW_DIR/$BUILD_DIR/$PROJECT.bin"
check_image "$BIN" || exit 1
# A --no-build image left from another release is never published as VER (#5051).
[ "$IMAGE_VER" = "$VER" ] || { echo "abort: $BIN is version $IMAGE_VER, not the next version $VER" >&2; exit 1; }
release_facts

if [ "$DRY" -eq 1 ]; then
    print_plan
    [ "$NO_BUILD" -eq 1 ] || python3 -I "$RECORD_PY" write "$BOARD" $$ "$VER" "$SHA"
    exit 0
fi
# Only the image the build dry run built, before any bucket call.
python3 -I "$RECORD_PY" check "$BOARD" "$VER" "$SHA" || exit 1

echo ">> uploading $VER ($SIZE bytes, sha256=$SHA)"
ENTRY="$(mktemp)"
entry_json "$ENTRY"
# The manifest is read, merged and checked first, so a manifest that cannot be written stops before the image goes up.
# --held: the release counted VER from PREV; a key that moved since (someone published or repointed it) stops it.
python3 -I "$MANIFEST_PY" --check "$META_GS" fields "$OTA_KEY" "$ENTRY" --held "$OTA_KEY" "$PREV" \
    || { echo "abort: cannot publish to $META_GS (the reason is above); nothing was uploaded" >&2; exit 1; }
# A published <ver>.bin is never overwritten (#5051), through the one check (scripts/gcs_put_once.py): nothing there
# uploads create-only; the same bytes already there are accepted, so a --no-build rerun after a stopped manifest write
# finishes, and so does a lost race on the image itself; other bytes stop the upload. The manifest names only bytes the
# bucket holds.
python3 -I "$PUT_ONCE" "$BIN" "$BIN_GS" --sha256 "$SHA" "$NOCACHE" \
    || { echo "abort: cannot upload $BIN_GS (the reason is above); the manifest is unchanged. After a lost race," \
              "re-run with --no-build: the same bytes are accepted. Other bytes there need a new version." >&2; exit 1; }
# Written over the generation it was read at: another board's write in between is read again and kept (#5421).
python3 -I "$MANIFEST_PY" "$META_GS" fields "$OTA_KEY" "$ENTRY" --held "$OTA_KEY" "$PREV" \
    || { echo "abort: the manifest was not written (the reason is above). Re-run with --no-build: the uploaded image" \
              "stays and is accepted. If $OTA_KEY was published meanwhile, a re-run stops again: find who published" \
              "it before a new release." >&2; exit 1; }
echo ">> published $OTA_KEY $VER: $URL"
