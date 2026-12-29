#!/usr/bin/env bash
# upload-firmware.sh for both boards, offline: synthetic apps and a fake esptool. Nothing is built, read from the
# network or uploaded; curl, gcloud, gsutil and idf.py are shadowed by a stub that fails, should a case fall through to
# the real path.
set -u
cd "$(dirname "$0")/.." || exit 1
S=scripts/upload-firmware.sh
fail=0
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
# The real curl, before the stub shadows it: one publish case reads the manifest with it over file://.
REAL_CURL="$(command -v curl)"

mkdir "$T/bin"
printf '#!/bin/sh\necho "test_upload_checks: $(basename "$0") must not run" >&2; exit 99\n' > "$T/bin/stub"
chmod +x "$T/bin/stub"
for tool in curl gcloud gsutil idf.py; do ln -s stub "$T/bin/$tool"; done
# ESP-IDF 5.5.4, as the tool requires it at IDF_DIR (#5524): a fake one, whose export.sh does nothing and whose
# tools/cmake/version.cmake says 5.5.4 as IDF's own does; the cases that build put the fake idf.py first on PATH.
# fake_idf DIR X Y Z: a fake ESP-IDF X.Y.Z at DIR.
fake_idf() {
    mkdir -p "$1/tools/cmake"; echo "# a fake ESP-IDF $2.$3.$4" > "$1/export.sh"
    printf 'set(IDF_VERSION_MAJOR %s)\nset(IDF_VERSION_MINOR %s)\nset(IDF_VERSION_PATCH %s)\n' "$2" "$3" "$4" \
        > "$1/tools/cmake/version.cmake"
}
fake_idf "$T/idf" 5 5 4
export PATH="$T/bin:$PATH" IDF_DIR="$T/idf" GCS_BUCKET="test-bucket" GCS_PUBLIC_BASE_URL="http://127.0.0.1:9/test"
# The dry run records and the release lock (#5524) live under XDG_STATE_HOME: a temp folder, never the real
# ~/.local/state (each publish case below gets its own). No git config of this machine's reaches the temp trees.
export XDG_STATE_HOME="$T/state" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# app FILE PROJECT VERSION [STAMP]: a 0x100-byte app whose esp_app_desc_t has its magic at 0x20, the version at 0x30
# and the project at 0x50, each NUL-terminated. STAMP, at 0x80, stands for the build time every real build embeds: the
# clock's nanoseconds unless given, so two builds of one version differ. The fake idf.py writes its apps the same way.
cat > "$T/mkapp.py" <<'PY'
import sys, time
path, project, version = sys.argv[1:4]
stamp = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else time.time_ns()
b = bytearray(0x100)
b[0x20:0x24] = bytes.fromhex("3254cdab")
b[0x30:0x30 + len(version) + 1] = version.encode() + b"\0"
b[0x50:0x50 + len(project) + 1] = project.encode() + b"\0"
b[0x80:0x88] = stamp.to_bytes(8, "little")
open(path, "wb").write(b)
PY
app() { python3 -I "$T/mkapp.py" "$@"; }

# The fake esptool, whatever the file: an ESP32-P4 image for revision v3.0, or the chip line's FAKE_CHIP and the
# revision line's FAKE_REV when a case sets them. It is where Harness's flasher keeps the Apple Silicon build, in a temp
# cache, and a fake uname makes this an Apple Silicon Mac: only the build the flasher picks for it is there (#5111).
# The flasher's mirror and release are an unreachable local port, so a cache miss fails at once. It is cached as the
# flasher keeps it, as the vendor's archive, which the flasher checks against its pin on every run (#5167). No archive
# made here has the vendor's sha256, so the shasum on PATH reports the pin for this archive, and every other file's
# real one.
FLASHER=../../../website/src/app/flash-circle.sh/flash-circle.sh
ESPTOOL_SRC="$T/tarsrc/esptool-macos-arm64"
mkdir -p "$ESPTOOL_SRC" "$T/cache" "$T/empty"
cat > "$ESPTOOL_SRC/esptool" <<'SH'
#!/bin/sh
echo "Chip ID: ${FAKE_CHIP:-18 (ESP32-P4)}"
echo "Minimal chip revision: ${FAKE_REV:-v3.0, (legacy min_rev = 3)}"
SH
chmod +x "$ESPTOOL_SRC/esptool"
tar -czf "$T/cache/esptool-v5.3.1-macos-arm64.tar.gz" -C "$T/tarsrc" esptool-macos-arm64
REAL_SHASUM="$(command -v shasum)"
printf '%s %s\n' "$("$REAL_SHASUM" -a 256 "$T/cache/esptool-v5.3.1-macos-arm64.tar.gz" | awk '{print $1}')" \
    "$(sed -n 's/.*esptool-v5\.3\.1-macos-arm64\.tar\.gz) *echo \([0-9a-f]\{64\}\).*/\1/p' "$FLASHER")" > "$T/pins"
cat > "$T/bin/shasum" <<SH
#!/bin/sh
"$REAL_SHASUM" "\$@" | awk 'NR == FNR { pin[\$1] = \$2; next } \$1 in pin { \$1 = pin[\$1] } { print }' "$T/pins" -
SH
printf '#!/bin/sh\ncase "$*" in -s) echo Darwin ;; -m) echo arm64 ;; *) exec /usr/bin/uname "$@" ;; esac\n' > "$T/bin/uname"
chmod +x "$T/bin/shasum" "$T/bin/uname"
unset ESPTOOL_VERSION   # a maintainer's shell may export it
export HARNESS_FLASHER_CACHE="$T/cache" FLASHER_BASE=http://127.0.0.1:9 ESPTOOL_RELEASE_BASE=http://127.0.0.1:9

# Fake python3s for the build's font bake (#5114): each answers the script's probe (-c) as a real python3 does, with
# one tab-separated line: its sys.executable, its X.Y version and its Pillow version ("none" without Pillow). The
# test-only UPLOAD_FW_PYTHONS stands in for the script's candidate list; every case that builds gets the one with CI's
# pin unless it sets its own.
mkdir "$T/py"
# mkpy NAME PYTHON PILLOW [EXECUTABLE [JUNK]]: EXECUTABLE is what sys.executable says (the fake itself unless given),
# as a pyenv or asdf shim names another file; JUNK is a line a sitecustomize prints first.
mkpy() {
    printf '#!/bin/sh\n[ "$1" = -c ] || exit 2\n[ -z "%s" ] || echo "%s"\nprintf "%%s\\t%%s\\t%%s\\n" "%s" %s %s\n' \
        "${5:-}" "${5:-}" "${4:-$T/py/$1}" "$2" "$3" > "$T/py/$1"
}
mkpy no-pil 3.12 none; mkpy no-pil-2 3.12 none; mkpy py39 3.9 none
mkpy pil-11.0.0 3.12 11.0.0; mkpy pil-12.1.10 3.12 12.1.10; mkpy pil-12.1.1 3.12 12.1.1; mkpy pil-12.1.1-b 3.13 12.1.1
mkpy shim 3.12 12.1.1 "$T/py/real-python"; mkpy noisy 3.12 11.0.0 "" "sitecustomize: hello"
# A python3 that answers nothing (broken), and two whose sys.executable is empty, as in some embedded builds.
printf '#!/bin/sh\nexit 1\n' > "$T/py/broken"
for pil in none 12.1.1; do printf '#!/bin/sh\n[ "$1" = -c ] || exit 2\nprintf "\\t3.12\\t%s\\n"\n' "$pil" > "$T/py/noexe-$pil"; done
chmod +x "$T/py"/*
export UPLOAD_FW_PYTHONS="$T/py/pil-12.1.1"

pass() { echo "ok   $1"; }
flunk() { echo "FAIL $1: $2"; fail=1; }

# expect NAME RC NEEDLE ARGS...: the script exits RC and prints NEEDLE.
expect() {
    local name="$1" want="$2" needle="$3" out rc; shift 3
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq "$want" ] && printf '%s' "$out" | grep -qF -- "$needle"; then pass "$name"
    else flunk "$name" "rc=$rc, want $want and '$needle': $out"; fi
}

# expect_only NAME OUT ARGS...: the script exits 0 and prints exactly OUT.
expect_only() {
    local name="$1" want="$2" out rc; shift 2
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq 0 ] && [ "$out" = "$want" ]; then pass "$name"
    else flunk "$name" "rc=$rc, want exactly '$want': $out"; fi
}

app "$T/pro.bin" harness_pro 0.1.0
app "$T/max.bin" harness_max 0.1.0
app "$T/pro-pod.bin" harness_pro 0.0.99-pod
app "$T/max-dev.bin" harness_max 0.0.99-dev
app "$T/max-ci.bin" harness_max 0.0.99-ci

# 1-4. Each board takes its own app and refuses the other's. --board may come before or after the other flags.
expect "pro app, no --board" 0 "ok: $T/pro.bin is harness_pro 0.1.0" --check-only "$T/pro.bin"
expect "max app, --board max" 0 "ok: $T/max.bin is harness_max 0.1.0" --board max --check-only "$T/max.bin"
expect "pro app refused by --board max" 1 "project name is 'harness_pro', want harness_max" \
    --check-only "$T/pro.bin" --board max
expect "max app refused by --board pro" 1 "project name is 'harness_max', want harness_pro" \
    --board pro --check-only "$T/max.bin"
expect "max app refused with no --board" 1 "project name is 'harness_max', want harness_pro" --check-only "$T/max.bin"

# 5. Dev and CI builds never publish.
expect "pro 0.0.99-pod refused" 1 "not plain X.Y.Z" --check-only "$T/pro-pod.bin"
expect "max 0.0.99-dev refused" 1 "not plain X.Y.Z" --board max --check-only "$T/max-dev.bin"
expect "max 0.0.99-ci refused" 1 "not plain X.Y.Z" --board max --check-only "$T/max-ci.bin"

# 5b. Each board takes only an ESP32-P4 image for revision v3.0 or later.
for board in pro max; do
    FAKE_CHIP='9 (ESP32-S3)' expect "$board ESP32-S3 image refused" 1 "chip is not esp32p4" \
        --board "$board" --check-only "$T/$board.bin"
    FAKE_REV='v1.0, (legacy min_rev = 1)' expect "$board revision v1.0 image refused" 1 \
        "minimum chip revision is not v3.0" --board "$board" --check-only "$T/$board.bin"
done

# 5c. Only the flasher's esptool reads the image: an ESPTOOL a shell happens to export never reaches a release's chip
# check.
ESPTOOL="$T/bin/stub" expect "ESPTOOL from the environment is not used" 0 "ok: $T/pro.bin is harness_pro 0.1.0" \
    --check-only "$T/pro.bin"

# 5d. No esptool for this Mac (an empty cache; the real curl, to an unreachable port): exit 1 with the reason, and no
# second way (python3 -m esptool).
mkdir "$T/real-curl"; ln -s "$REAL_CURL" "$T/real-curl/curl"
HARNESS_FLASHER_CACHE="$T/empty" PATH="$T/real-curl:$PATH" expect "no esptool: refused with the reason" 1 \
    "error: no esptool for this Mac (Darwin-arm64)" --check-only "$T/pro.bin"

# 6. The merge sets only the board's key (--merge-test merges through scripts/gcs_manifest.py --local, which also checks
# that every other key is as it was: test_release_uploads.py's ManifestWriteTests).
echo '{"commander":{"version":"1.0.0"},"flasher":{"version":"2.0.0"},"harness-pro":{"version":"0.1.25"}}' > "$T/ok.json"
out="$(bash "$S" --board max --merge-test "$T/ok.json" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && python3 -I -c 'import json,sys;d=json.loads(sys.argv[1]);assert d["commander"]=={"version":"1.0.0"} and d["flasher"]=={"version":"2.0.0"} and d["harness-pro"]=={"version":"0.1.25"} and d["harness-max"]["version"]=="9.9.9",d' "$out"
then pass "max merge keeps commander, flasher and harness-pro, sets harness-max"
else flunk "max merge" "rc=$rc: $out"; fi
out="$(bash "$S" --merge-test "$T/ok.json" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && python3 -I -c 'import json,sys;d=json.loads(sys.argv[1]);assert d["commander"]=={"version":"1.0.0"} and d["flasher"]=={"version":"2.0.0"} and d["harness-pro"]["version"]=="9.9.9" and "harness-max" not in d,d' "$out"
then pass "pro merge keeps commander and flasher, sets harness-pro"
else flunk "pro merge" "rc=$rc: $out"; fi

# 8. The next version: the key's patch + 1, 0.1.0 when the key is absent. Beside it the key's current version, which
# the upload also reads from the bucket's copy and must find unchanged: both are read for the board's own key.
echo '{"harness-pro":{"version":"0.1.25"}}' > "$T/pro-only.json"
expect_only "max's first version is 0.1.0" ">> next version: 0.1.0 (public manifest has: none)" \
    --board max --version-test "$T/pro-only.json"
expect_only "pro's next version is 0.1.26" ">> next version: 0.1.26 (public manifest has: 0.1.25)" \
    --version-test "$T/pro-only.json"
echo '{"harness-pro":{"version":"0.1.25"},"harness-max":{"version":"0.1.0"}}' > "$T/both.json"
expect_only "max's next version is 0.1.1" ">> next version: 0.1.1 (public manifest has: 0.1.0)" \
    --board max --version-test "$T/both.json"
expect_only "pro's next version beside max's is 0.1.26" ">> next version: 0.1.26 (public manifest has: 0.1.25)" \
    --version-test "$T/both.json"
echo '{"harness-max":{"version":"0.1"}}' > "$T/short.json"
expect "max version 0.1 aborts" 1 "not X.Y.Z" --board max --version-test "$T/short.json"

# 8b. Only a missing key or null is absent (#5109), as in the round dial's script. An entry that is not an object,
# falsy or not, stops both reads, naming the key and what it found; an object whose version is missing, null, not a
# string or not ASCII X.Y.Z stops as not X.Y.Z: never a traceback, and never a first version ([] and {} once gave 0.1.0).
# version_read NAME RC NEEDLE BOARD JSON: --version-test on a manifest of JSON exits RC, prints NEEDLE, no traceback.
version_read() {
    local name="$1" want="$2" needle="$3" out rc
    printf '%s\n' "$5" > "$T/entry.json"
    out="$(bash "$S" --board "$4" --version-test "$T/entry.json" 2>&1)"; rc=$?
    if [ "$rc" -eq "$want" ] && printf '%s' "$out" | grep -qF -- "$needle" && ! printf '%s' "$out" | grep -qF Traceback
    then pass "$name"
    else flunk "$name" "rc=$rc, want $want and '$needle' and no traceback: $out"; fi
}
for board in pro max; do
    key="harness-$board"
    for pair in '[1,2]|array [1, 2]' "\"x\"|string 'x'" "\"\"|string ''" '0|number 0' '[]|array []' \
        'false|boolean False'; do
        version_read "$board: a $key entry ${pair%%|*} stops" 1 "abort: manifest $key entry is ${pair#*|}, not an object" \
            "$board" "{\"commander\":{\"version\":\"1.0.0\"},\"$key\":${pair%%|*}}"
    done
    version_read "$board: a $key version 1 stops" 1 "abort: manifest $key version 1 is not X.Y.Z" \
        "$board" "{\"$key\":{\"version\":1}}"
    for entry in '{}' '{"version":null}'; do
        version_read "$board: a $key entry $entry stops" 1 "abort: manifest $key version None is not X.Y.Z" \
            "$board" "{\"commander\":{\"version\":\"1.0.0\"},\"$key\":$entry}"
    done
    # Arabic-Indic digits are digits to Python's \d, never to a device's X.Y.Z.
    version_read "$board: a $key version in non-ASCII digits stops" 1 "is not X.Y.Z" \
        "$board" "{\"$key\":{\"version\":\"\\u0661.\\u0662.\\u0663\"}}"
    version_read "$board: a $key entry null is absent" 0 ">> next version: 0.1.0 (public manifest has: none)" \
        "$board" "{\"commander\":{\"version\":\"1.0.0\"},\"$key\":null}"
    # Only the board's own key is read: another board's entry, however malformed, is that board's release to fix and
    # never stops this one (the merge keeps it as it is), as the round dial's script reads only its own key.
    other="harness-max"; [ "$board" = max ] && other="harness-pro"
    version_read "$board: malformed $other and commander entries do not stop the $key read" 0 \
        ">> next version: 0.1.8 (public manifest has: 0.1.7)" \
        "$board" "{\"commander\":[],\"$other\":{\"version\":null},\"$key\":{\"version\":\"0.1.7\"}}"
    version_read "$board: a malformed $other entry beside no $key is a first release" 0 \
        ">> next version: 0.1.0 (public manifest has: none)" "$board" "{\"$other\":\"x\"}"
    version_read "$board: a manifest that is not JSON stops" 1 "abort: manifest is not valid JSON" "$board" 'not json'
done

# 9. The --dry-run plan names only the board's folder and key.
out="$(bash "$S" --board max --plan-test 0.1.0 "$T/max.bin" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qF 'harness/esp32-max/bin/0.1.0.bin' \
    && printf '%s' "$out" | grep -qF 'fields harness-max ENTRY.json --held harness-max' \
    && ! printf '%s' "$out" | grep -qE 'esp32-pro|harness-pro|harness_pro'
then pass "max plan names esp32-max and harness-max only"
else flunk "max plan" "rc=$rc: $out"; fi
out="$(bash "$S" --plan-test 0.1.0 "$T/pro.bin" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qF 'harness/esp32-pro/bin/0.1.0.bin' \
    && printf '%s' "$out" | grep -qF 'fields harness-pro ENTRY.json --held harness-pro' \
    && ! printf '%s' "$out" | grep -qE 'esp32-max|harness-max|harness_max'
then pass "pro plan names esp32-pro and harness-pro only"
else flunk "pro plan" "rc=$rc: $out"; fi

# 10. A mistyped board gets the usage line before anything is checked, and never falls back to pro. So does a second
# --board: make upload-max ARGS="--board pro" must not publish the Pro.
for args in "--board maxx --check-only $T/max.bin" "--board MAX --check-only $T/max.bin" \
            "--check-only $T/pro.bin --board maxx" "--board" \
            "--board max --board pro --check-only $T/pro.bin"; do
    # shellcheck disable=SC2086 # the cases are word lists
    out="$(bash "$S" $args 2>&1)"; rc=$?
    if [ "$rc" -eq 64 ] && printf '%s' "$out" | grep -q '^usage:' && ! printf '%s' "$out" | grep -qE '^(ok|refused):'
    then pass "usage for: $args"
    else flunk "usage for: $args" "rc=$rc: $out"; fi
done

# 10b. A flag missing its value, or given an empty one, gets the usage line too, and nothing is read.
for args in "--board maxx --check-only" "--check-only" "--board max --check-only" "--merge-test" \
            "--version-test" "--plan-test 0.1.0" "--plan-test"; do
    # shellcheck disable=SC2086 # the cases are word lists
    out="$(bash "$S" $args 2>&1)"; rc=$?
    if [ "$rc" -eq 64 ] && [ "$out" = "usage: $S [--board pro|max] [--no-build] [--dry-run | --check-only BIN] | [--board pro|max] --repoint X.Y.Z [--dry-run] [--sha256 HEX]" ]
    then pass "usage for: $args"
    else flunk "usage for: $args" "rc=$rc: $out"; fi
done
expect "usage for an empty --check-only" 64 "usage:" --check-only ""

# 11. A manifest that is not a JSON object, or not JSON, aborts the merge.
echo '[1,2]' > "$T/arr.json"
expect "non-object manifest aborts" 1 "not a JSON object" --merge-test "$T/arr.json"
echo 'not json' > "$T/bad.json"
expect "unparseable manifest aborts" 1 "bad.json is not a JSON object" --merge-test "$T/bad.json"

# 12. A Max release needs the hello's update offer (README, "Release over the cable"): unless the Max's
# main/CMakeLists.txt defines CABLE_HELLO_OTA=1, --dry-run and the upload refuse before the manifest is read. The
# test-only UPLOAD_FW_HELLO_CMAKELISTS stands in for that file. Past the check, the run's next step is the curl stub.
FLIP="CABLE_HELLO_OTA=1"
# hello_refused NAME ARGS...: exits 1 naming the flip in the Max's main/CMakeLists.txt, and no stub ran.
hello_refused() {
    local name="$1" out rc; shift
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq 1 ] && printf '%s' "$out" | grep -qF "$FLIP in the Max's main/CMakeLists.txt" \
        && ! printf '%s' "$out" | grep -qF "must not run"
    then pass "$name"
    else flunk "$name" "rc=$rc, want 1 naming $FLIP and no stub: $out"; fi
}
# past_hello NAME ARGS...: the hello check let the run through to the manifest read (the curl stub).
past_hello() {
    local name="$1" out rc; shift
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if printf '%s' "$out" | grep -qF "curl must not run" && ! printf '%s' "$out" | grep -qF "$FLIP"
    then pass "$name"
    else flunk "$name" "rc=$rc, want the curl stub reached: $out"; fi
}
hello_file() { printf '%s\n' "# CABLE_HELLO_OTA with the first harness-max image" \
    "target_compile_definitions(\${COMPONENT_LIB} PRIVATE HT_WIDTH=1920)" "$@" > "$T/CMakeLists.txt"; }

hello_file 'target_compile_definitions(${COMPONENT_LIB} PRIVATE "CABLE_BOARD=\"max\"" CABLE_HELLO_OTA=0)'
for args in "--board max --dry-run" "--board max" "--dry-run --board max"; do
    # shellcheck disable=SC2086 # the cases are word lists
    UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" hello_refused "max hello at 0 refuses: $args" $args
done
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" past_hello "pro --dry-run never checks the Max's hello" --dry-run
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" past_hello "pro upload never checks the Max's hello" --board pro
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" expect "max --check-only still runs at hello 0" 0 \
    "ok: $T/max.bin is harness_max 0.1.0" --board max --check-only "$T/max.bin"

hello_file '    target_compile_definitions(${COMPONENT_LIB} PRIVATE "CABLE_BOARD=\"max\"" CABLE_HELLO_OTA=1)'
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" past_hello "max --dry-run passes at hello 1" --board max --dry-run
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" past_hello "max upload passes at hello 1" --board max

# Fail closed: a =1 only in a comment, no define at all, a value other than 1, or no file.
hello_file '# target_compile_definitions(${COMPONENT_LIB} PRIVATE CABLE_HELLO_OTA=1)' \
    'target_compile_definitions(${COMPONENT_LIB} PRIVATE "CABLE_BOARD=\"max\"" CABLE_HELLO_OTA=0)'
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" hello_refused "max hello at 1 only in a comment refuses" --board max --dry-run
hello_file 'target_compile_definitions(${COMPONENT_LIB} PRIVATE "CABLE_BOARD=\"max\"")'
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" hello_refused "max with no hello define refuses" --board max --dry-run
hello_file 'target_compile_definitions(${COMPONENT_LIB} PRIVATE CABLE_HELLO_OTA=yes)'
UPLOAD_FW_HELLO_CMAKELISTS="$T/CMakeLists.txt" hello_refused "max hello not 1 refuses" --board max --dry-run
UPLOAD_FW_HELLO_CMAKELISTS="$T/no-such-CMakeLists.txt" hello_refused "max with no CMakeLists refuses" --board max

# The repository's own Max says CABLE_HELLO_OTA=1 (its hello offers the update path): a dry run passes the hello check
# and reaches the manifest read.
past_hello "max --dry-run passes against the repository's hello" --board max --dry-run

# 13. Publishing, for both boards, against a fake bucket (#5051). Each case runs a copy of the script in a fresh temp
# tree laid out as devices/, so a build lands there and never in this checkout, with fakes first on PATH: gcloud
# (fake_gcloud.py, SDK 516.0.0's messages), curl reading the public manifest over file://, idf.py writing an app of the
# version it is asked for, and mktemp making its files in a scratch folder that must be empty after every run.
REAL_MKTEMP="$(command -v mktemp)"
FAKES="$T/fakes"; mkdir "$FAKES"
printf '#!/bin/sh\nexec python3 -I "%s" "$@"\n' "$PWD/test/fake_gcloud.py" > "$FAKES/gcloud"
printf '#!/bin/sh\n[ $# -eq 0 ] || exit 98\nexec "%s" "$FAKE_SCRATCH/tmp.XXXXXX"\n' "$REAL_MKTEMP" > "$FAKES/mktemp"
# FAKE_REAL_CURL, when a case sets it, is the real curl, run with the script's own arguments; FAKE_PUBLIC_MANIFEST is
# the file the public read gets instead of the bucket's.
cat > "$FAKES/curl" <<'SH'
#!/bin/sh
[ -z "${FAKE_REAL_CURL:-}" ] || exec "$FAKE_REAL_CURL" "$@"
for a; do url="$a"; done
case "$url" in file://*) exec cat "${FAKE_PUBLIC_MANIFEST:-${url#file://}}" ;; esac
echo "fake curl: not a file:// URL: $url" >&2; exit 7
SH
# The fake idf.py: logs the folder it runs in and its arguments, and writes the app of the project its folder names
# (harness-pro/firmware -> harness_pro), stamped with FAKE_BUILD_TIME, else with the clock. Real builds are
# reproducible now (CONFIG_APP_REPRODUCIBLE_BUILD, #5524), so FAKE_BUILD_TIME is constant below, and a case unsets it
# for a build that differs from its dry run's.
# FAKE_BUILD_VERSION, when set, stamps that version instead of the one asked for, as a PROJECT_VER cached in the build
# folder would. FAKE_BUILD_COMMIT, when set, is a commit someone makes in the checkout while it builds: HEAD moves.
# FAKE_BUILD_EDIT, when set, is a tracked file someone edits while it builds.
cat > "$FAKES/idf.py" <<'SH'
#!/bin/sh
echo "PWD=$PWD $*" >> "$FAKE_IDF_LOG"
[ -z "${FAKE_BUILD_EDIT:-}" ] || echo '# during the build' >> "$FAKE_BUILD_EDIT"
[ -z "${FAKE_BUILD_COMMIT:-}" ] || GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t \
    git commit -q --no-verify --allow-empty -m 'during the build' || exit 1
dir=""; ver=""; prev=""
for a; do
    [ "$prev" = -B ] && dir="$a"
    case "$a" in -DPROJECT_VER=*) ver="${a#-DPROJECT_VER=}" ;; esac
    prev="$a"
done
proj="$(basename "$(dirname "$PWD")" | tr - _)"
mkdir -p "$dir" && exec python3 -I "$MKAPP" "$dir/$proj.bin" "$proj" "${FAKE_BUILD_VERSION:-$ver}" "${FAKE_BUILD_TIME:-}"
SH
chmod +x "$FAKES"/*

META=harness/esp32/ota/metadata.json
# Every board's key: an upload changes only its own.
echo '{"commander":{"version":"0.1.15","url":"u-c","sha256":"cc","size":3},"harness-pro":{"version":"0.1.25","url":"u-p","sha256":"pp","size":5},"harness-max":{"version":"0.1.0","url":"u-m","sha256":"mm","size":7}}' > "$T/manifest.json"
# The same after another board published during our run (FAKE_BUMP_AFTER_READ).
python3 -I -c 'import json,sys;d=json.load(open(sys.argv[1]));d["racer"]={"version":"9.9.9"};json.dump(d,open(sys.argv[2],"w"))' \
    "$T/manifest.json" "$T/manifest-racer.json"

export FAKE_BUILD_TIME=7
n=0
# gitw ARGS...: git in the case's tree, as a fixed author.
gitw() { GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t git -C "$W" "$@"; }
# fresh: a new tree with the script's and the flasher's copies and both boards' folders (the Max's hello flipped), an
# empty bucket and empty logs, committed to a git repository of its own (a publish needs a clean tree), and its own
# state folder for the dry run records.
fresh() {
    n=$((n + 1)); W="$T/w$n"
    mkdir -p "$W/devices/harness-pro/firmware/scripts" "$W/devices/harness-max/firmware/main" "$W/bucket" "$W/scratch" \
        "$W/website/src/app/flash-circle.sh"
    cp "$S" "$W/devices/harness-pro/firmware/scripts/upload-firmware.sh"
    # The helper both boards' tools share for the highest version in bin/ (#5361), where the tool finds it.
    mkdir -p "$W/devices/firmware-release"
    cp "$(dirname "$S")/../../../firmware-release/repoint.py" "$W/devices/firmware-release/repoint.py"
    # And the one check before each versioned upload (#5413), at the repository's root.
    mkdir -p "$W/scripts"; cp "$(dirname "$S")/../../../../scripts/gcs_put_once.py" "$W/scripts/gcs_put_once.py"
    # And the one manifest write (#5421), beside it.
    cp "$(dirname "$S")/../../../../scripts/gcs_manifest.py" "$W/scripts/gcs_manifest.py"
    cp ../../../website/src/app/flash-circle.sh/flash-circle.sh "$W/website/src/app/flash-circle.sh/"
    echo 'target_compile_definitions(${COMPONENT_LIB} PRIVATE CABLE_HELLO_OTA=1)' > "$W/devices/harness-max/firmware/main/CMakeLists.txt"
    # And the dry run record (#5524), beside the repoint helper.
    cp "$(dirname "$S")/../../../firmware-release/dry_run_record.py" "$W/devices/firmware-release/dry_run_record.py"
    echo '{"counter": 100, "gens": {}, "headers": {}}' > "$W/state.json"
    : > "$W/gcloud.log"; : > "$W/idf.log"
    # Only the copies are the tree; the bucket, the logs and the case's files beside them are not.
    printf '/*\n!/devices/\n!/scripts/\n!/website/\nbuild-release/\n' > "$W/.gitignore"
    gitw init -q && gitw add -A && gitw commit -q --no-verify -m fresh
    export XDG_STATE_HOME="$W/xdg-state"
    RECORD="$XDG_STATE_HOME/harness/firmware-dryrun"
}
# dry ARGS...: the build dry run a publish needs first (#5524). It must pass; its logs are emptied for the publish's.
dry() {
    pub --dry-run "$@"
    [ "$rc" -eq 0 ] || why="$why; not: the dry run passed: $out"
    : > "$W/gcloud.log"; : > "$W/idf.log"
}
# record_sha BOARD: the sha256 the board's dry run recorded.
record_sha() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["sha256"])' "$RECORD/$1.json"; }
# board_row BOARD: its KEY, PROJ, current version CUR, next version NEXT, image object OBJ and build-release image BUILT.
board_row() {
    case "$1" in
        pro) KEY=harness-pro PROJ=harness_pro CUR=0.1.25 NEXT=0.1.26 ;;
        max) KEY=harness-max PROJ=harness_max CUR=0.1.0 NEXT=0.1.1 ;;
    esac
    OBJ="harness/esp32-$1/bin/$NEXT.bin"
    BUILT="$W/devices/harness-$1/firmware/build-release/$PROJ.bin"
}
# seed OBJECT FILE: FILE is in the bucket as OBJECT, at a new generation.
seed() {
    mkdir -p "$(dirname "$W/bucket/$1")"; cp "$2" "$W/bucket/$1"
    python3 -I -c 'import json,sys;p=sys.argv[1];s=json.load(open(p));s["counter"]+=1;s["gens"][sys.argv[2]]=s["counter"];json.dump(s,open(p,"w"))' \
        "$W/state.json" "$1"
}
gen() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["gens"].get(sys.argv[2],"none"))' "$W/state.json" "$1"; }
# writes OBJECT: the gcloud copies that wrote OBJECT, one per line, their flags before or after its URL
# (scripts/gcs_put_once.py puts them last); fails when there is none.
writes() { grep -F '["storage", "cp", ' "$W/gcloud.log" | grep -F "\"gs://test-bucket/$1\""; }
sha() { shasum -a 256 "$1" | awk '{print $1}'; }
# pub ARGS...: runs the copy with the fakes and sets out and rc.
# From the root, by the path the Makefile's upload-pro and upload-max use: the tool cds to the firmware folder, so a
# helper it names by a path relative to that must already be absolute (#5413). Every run gives back the release lock
# it took (#5524): the locks, and any moved aside, are as they were before it. VIA, when a case sets it, is the path the
# tree is reached by instead of W (a symlink to it).
locks() { (cd "$RECORD" 2>/dev/null && ls -d ./*.lock* 2>/dev/null); }
pub() {
    local held; held="$(locks)"
    out="$(cd "${VIA:-$W}" && PATH="$FAKES:$PATH" GCS_PUBLIC_BASE_URL="file://$W/bucket" FAKE_GCS_ROOT="$W/bucket" \
        FAKE_GCS_STATE="$W/state.json" FAKE_GCS_LOG="$W/gcloud.log" FAKE_IDF_LOG="$W/idf.log" FAKE_SCRATCH="$W/scratch" \
        MKAPP="$T/mkapp.py" bash devices/harness-pro/firmware/scripts/upload-firmware.sh "$@" 2>&1)"; rc=$?
    [ -z "$(ls -A "$W/scratch")" ] || out="$out
LEFTOVER temp files: $(ls "$W/scratch")"
    [ "$(locks)" = "$held" ] || out="$out
LEFTOVER locks: $(locks)"
}
# need WHAT CMD...: CMD must succeed, else WHAT joins the reasons verdict prints. verdict NAME: pass or flunk the case.
why=""
need() { local what="$1"; shift; "$@" >/dev/null 2>&1 || why="$why; not: $what"; }
verdict() {
    if [ -z "$why" ] && ! has "LEFTOVER "; then pass "$1"; else flunk "$1" "rc=$rc$why: $out"; fi
    why=""
}
has() { printf '%s' "$out" | grep -qF -- "$1"; }
not() { ! "$@"; }
# manifest_is BIN [BASE]: the bucket's manifest is BASE ($T/manifest.json) with only KEY set to BIN as NEXT.
manifest_is() {
    python3 -I -c '
import hashlib, json, sys
got, base, key, ver, obj, b, url = sys.argv[1:8]
got, want, data = json.load(open(got)), json.load(open(base)), open(b, "rb").read()
want[key] = {"version": ver, "url": url + "/" + obj, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
assert got == want, (got, want)' "$W/bucket/$META" "${2:-$T/manifest.json}" "$KEY" "$NEXT" "$OBJ" "$1" "file://$W/bucket"
}
# untouched [MGEN]: the manifest is still $T/manifest.json at its generation, and neither it nor the image was written.
untouched() {
    need "manifest unchanged" cmp -s "$W/bucket/$META" "$T/manifest.json"
    need "manifest generation unchanged" [ "$(gen "$META")" = "$1" ]
    need "no manifest write" not writes "$META"
    need "no image write" not writes "$OBJ"
}

for board in pro max; do
    # 13a. A new image and an existing manifest, after a build dry run (#5524): published, the bucket's image is the
    # one the dry run built, and every other board's key is unchanged.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "published" has ">> published $KEY $NEXT"
    need "the build is the bucket's image" cmp -s "$W/bucket/$OBJ" "$BUILT"
    need "the bucket's sha256 is the dry run's" [ "$(sha "$W/bucket/$OBJ")" = "$(record_sha "$board")" ]
    need "says it matches the dry run" has ">> matches the build dry run recorded at "
    need "only $KEY set" manifest_is "$BUILT"
    need "idf.py got the Python with Pillow" grep -qF -- "-DPRO_PYTHON=$T/py/pil-12.1.1 " "$W/idf.log"
    verdict "$board: a new image is published and only $KEY changes"

    # 13b (d). An existing image with the same size and sha256 is accepted: nothing uploaded, the manifest updated.
    # With --no-build: a build bumps past a version already in bin/ (13c2), so only a --no-build run meets one.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    app "$T/same.bin" "$PROJ" "$NEXT" 7; seed "$OBJ" "$T/same.bin"; g="$(gen "$OBJ")"
    pub --board "$board" --no-build
    need "exit 0" [ "$rc" -eq 0 ]
    need "accepted" has "already uploaded: gs://test-bucket/$OBJ (sha256=$(sha "$T/same.bin")); skipped"
    need "no image write" not writes "$OBJ"
    need "image generation unchanged" [ "$(gen "$OBJ")" = "$g" ]
    need "only $KEY set" manifest_is "$T/same.bin"
    verdict "$board (d): an existing image with the same bytes is accepted"

    # 13c (e). An existing image with other bytes stops the upload, naming both sizes and sha256s; nothing is written.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    app "$T/other.bin" "$PROJ" "$NEXT" 8; printf 'x' >> "$T/other.bin"; seed "$OBJ" "$T/other.bin"; g="$(gen "$OBJ")"
    pub --board "$board" --no-build
    need "exit 1" [ "$rc" -eq 1 ]
    need "names the object" has "error: gs://test-bucket/$OBJ already holds different bytes"
    need "bucket's size" has "(257 bytes; this upload: sha256=$(sha "$BUILT"), 256 bytes)"
    need "abort" has "abort: cannot upload gs://test-bucket/$OBJ"
    need "image unchanged" cmp -s "$W/bucket/$OBJ" "$T/other.bin"
    need "image generation unchanged" [ "$(gen "$OBJ")" = "$g" ]
    untouched "$mg"
    verdict "$board (e): an existing image with other bytes stops, naming both"

    # 13c2. A build bumps past a version already in bin/ (#5361): after a repoint the manifest names an older image
    # and the bad one stays there, so the release builds and publishes the version above it; the bad image is kept.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    app "$T/bad.bin" "$PROJ" "$NEXT" 9; seed "$OBJ" "$T/bad.bin"; g="$(gen "$OBJ")"
    dry --board "$board"
    pub --board "$board"
    after="$(python3 -I -c 'import sys; a,b,c=sys.argv[1].split("."); print("%s.%s.%d" % (a,b,int(c)+1))' "$NEXT")"
    need "exit 0" [ "$rc" -eq 0 ]
    need "builds the version above it" has ">> next version: $after"
    need "the bad image is kept" [ "$(gen "$OBJ")" = "$g" ]
    need "publishes it" has ">> published $KEY $after"
    verdict "$board: a build bumps past a version already in bin/"

    # 13d. An image someone uploads after our check stops ours (generation 0, never --no-clobber, which would skip it
    # and let the manifest name their bytes with our sha256); the manifest is unchanged.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    FAKE_RACE_AFTER_DESCRIBE="$OBJ" pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "abort names the upload" has "abort: cannot upload gs://test-bucket/$OBJ"
    need "says the manifest is unchanged" has "the manifest is unchanged"
    need "their image stays" [ "$(cat "$W/bucket/$OBJ")" = "racer image" ]
    need "manifest unchanged" cmp -s "$W/bucket/$META" "$T/manifest.json"
    need "manifest generation unchanged" [ "$(gen "$META")" = "$mg" ]
    need "no manifest write" not writes "$META"
    verdict "$board: an image uploaded by someone else after the check stops the upload"

    # 13d2. An image someone uploads after our check with our very bytes is ours: it is read back and accepted, and the
    # release goes on (#5413, scripts/gcs_put_once.py). Before, a lost race stopped it to be run again with --no-build.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    FAKE_RACE_AFTER_DESCRIBE="$OBJ" FAKE_RACE_CONTENT="$BUILT" pub --board "$board" --no-build
    need "exit 0" [ "$rc" -eq 0 ]
    need "says it was there" has "already uploaded: gs://test-bucket/$OBJ"
    need "published" has ">> published $KEY $NEXT"
    need "only $KEY set" manifest_is "$BUILT"
    verdict "$board: an image uploaded by someone else after the check with the same bytes is accepted"

    # 13e. Only gcloud's own 404 means absent: another describe error that says "not found" or holds 404 stops.
    for what in "$OBJ" "$META"; do
        for err in "ERROR: (gcloud.storage.objects.describe) Unable to read file [/creds/wif.json]: file not found" \
                   "ERROR: (gcloud.storage.objects.describe) HTTPError 503: backend error (request 404b7e)"; do
            fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
            dry --board "$board"
            FAKE_FAIL_DESCRIBE="$what" FAKE_DESCRIBE_ERROR="$err" pub --board "$board"
            need "exit 1" [ "$rc" -eq 1 ]
            if [ "$what" = "$META" ]; then
                need "the write names the describe" has "error: cannot read gs://test-bucket/$what's generation: $err"
                need "abort before any upload" has "abort: cannot publish to gs://test-bucket/$what (the reason is above); nothing was uploaded"
            else
                # The image is described by the one check (#5413), which stops on the error and names it.
                need "the check names the error" has "error: $err"
                need "abort names the upload" has "abort: cannot upload gs://test-bucket/$what"
            fi
            untouched "$mg"
            verdict "$board: describe of $what failing with '${err#*) }' stops"
        done
    done

    # 13f. gcloud's 404 without a URL is its other not-found form: absent, so the image goes up.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    FAKE_FAIL_DESCRIBE="$OBJ" FAKE_DESCRIBE_ERROR="ERROR: (gcloud.storage.objects.describe) HTTPError 404: No such object: test-bucket/$OBJ" \
        pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "only $KEY set" manifest_is "$BUILT"
    verdict "$board: gcloud's 404 without a URL counts as absent"

    # 13g. A notice gcloud prints on stderr after a describe that succeeded is not the generation.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    FAKE_DESCRIBE_STDERR=$'\nUpdates are available for some Google Cloud CLI components.\n' pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "manifest written at its generation" eval 'writes "$META" | grep -qF -- "--if-generation-match=$mg"'
    need "only $KEY set" manifest_is "$BUILT"
    verdict "$board: a stderr notice after describe is not the generation"

    # 13h. A generation that is not a number stops: an empty one would reach the write as --if-generation-match=,
    # which gcloud drops as unset, and the manifest would be overwritten with no precondition.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    FAKE_DESCRIBE_STDOUT_FOR="$META" FAKE_DESCRIBE_STDOUT="" pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "names it" has "error: gs://test-bucket/$META's generation '' is not a number"
    untouched "$mg"
    verdict "$board: a describe that prints no generation stops"

    # 13i. --no-build, in either order with --board, publishes build-release's image as it is, and runs no idf.py: the
    # image its build dry run built and recorded.
    for args in "--no-build --board $board" "--board $board --no-build"; do
        fresh; board_row "$board"; seed "$META" "$T/manifest.json"
        dry --board "$board"; cp "$BUILT" "$T/kept.bin"
        # shellcheck disable=SC2086 # the cases are word lists
        pub $args
        need "exit 0" [ "$rc" -eq 0 ]
        need "no idf.py" not test -s "$W/idf.log"
        need "build-release image kept" cmp -s "$BUILT" "$T/kept.bin"
        need "the bucket's image is the kept one" cmp -s "$W/bucket/$OBJ" "$T/kept.bin"
        need "only $KEY set" manifest_is "$T/kept.bin"
        verdict "$board: $args uploads the existing image without a build"
    done

    # 13j. --no-build refuses an image that is not the next version, naming both, and one check_image refuses.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    mkdir -p "$(dirname "$BUILT")"; app "$BUILT" "$PROJ" "$CUR"
    pub --board "$board" --no-build
    need "exit 1" [ "$rc" -eq 1 ]
    need "names both versions" has "is version $CUR, not the next version $NEXT"
    need "no idf.py" not test -s "$W/idf.log"
    untouched "$mg"
    verdict "$board: --no-build refuses an image of version $CUR"
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    other_proj=harness_max; [ "$board" = max ] && other_proj=harness_pro
    mkdir -p "$(dirname "$BUILT")"; app "$BUILT" "$other_proj" "$NEXT"
    pub --board "$board" --no-build
    need "exit 1" [ "$rc" -eq 1 ]
    need "check_image refuses" has "refused: project name is '$other_proj', want $PROJ"
    untouched "$mg"
    verdict "$board: --no-build still checks the image"

    # 13j2. A build that stamps another version than the next one stops the same way, before any bucket write.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    FAKE_BUILD_VERSION="$CUR" pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "built" test -s "$W/idf.log"
    need "names both versions" has "is version $CUR, not the next version $NEXT"
    untouched "$mg"
    verdict "$board: a build stamped with version $CUR stops"

    # 13k. --dry-run --no-build prints the plan for the existing image: no build, no gcloud, and the image goes up at
    # generation 0. It records nothing for a publish (#5524): only a build dry run does.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    mkdir -p "$(dirname "$BUILT")"; app "$BUILT" "$PROJ" "$NEXT"
    pub --dry-run --no-build --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "no record" not test -e "$RECORD/$board.json"
    need "says none" not has "recorded"
    need "a plan" has ">> DRY RUN: nothing is uploaded"
    need "image through the one check" has "python3 -I scripts/gcs_put_once.py "
    need "no --no-clobber" not has "--no-clobber"
    need "no idf.py" not test -s "$W/idf.log"
    need "no gcloud" not test -s "$W/gcloud.log"
    verdict "$board: --dry-run --no-build prints the plan without building"

    # 13l. Another board publishing between this release's manifest read and its write is read again and kept, and the
    # release is published over the new generation (#5421; before, it stopped to be run again with --no-build).
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    FAKE_BUMP_AFTER_READ="$META" FAKE_BUMP_AT=2 pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "says it read again" has "gs://test-bucket/$META changed since it was read"
    need "published" has ">> published $KEY $NEXT"
    need "only $KEY set beside the racer's key" manifest_is "$BUILT" "$T/manifest-racer.json"
    verdict "$board: another board's write in between is read again and kept"

    # 13l2. Someone publishing this board's key meanwhile stops it: the release counted $NEXT from $CUR. The image stays
    # and the manifest keeps their entry.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    FAKE_BUMP_AFTER_READ="$META" FAKE_BUMP_AT=2 FAKE_BUMP_KEY="$KEY" pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "names it" has "$KEY holds 9.9.9, not $CUR: someone published meanwhile"
    need "says a re-run stops again" has "If $KEY was published meanwhile, a re-run stops again"
    need "the image stayed" cmp -s "$W/bucket/$OBJ" "$BUILT"
    need "their entry stays" eval 'python3 -I -c "import json,sys; assert json.load(open(sys.argv[1]))[sys.argv[2]] == {\"version\": \"9.9.9\"}" "$W/bucket/$META" "$KEY"'
    verdict "$board: its own key published meanwhile stops it"

    # 13m. The user's .curlrc is never read (#5109). Read by the real curl over file://, one that says `include` put
    # the response headers before the body, so the manifest was not JSON and a good release stopped.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    mkdir "$W/home"; echo include > "$W/home/.curlrc"
    dry --board "$board"
    FAKE_REAL_CURL="$REAL_CURL" CURL_HOME="$W/home" HOME="$W/home" XDG_CONFIG_HOME="$W/home" pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "published" has ">> published $KEY $NEXT"
    need "only $KEY set" manifest_is "$BUILT"
    verdict "$board: a .curlrc that says include does not reach the manifest read"

    # 13n. The bucket's copy, read again before the write, stops on a $KEY entry that is not an object with that
    # reason, never "not a JSON object", and nothing is written (#5109). The public copy, read first, is good.
    fresh; board_row "$board"
    python3 -I -c 'import json,sys;d=json.load(open(sys.argv[1]));d[sys.argv[3]]=[1,2];json.dump(d,open(sys.argv[2],"w"))' \
        "$T/manifest.json" "$W/entry-array.json" "$KEY"
    seed "$META" "$W/entry-array.json"; mg="$(gen "$META")"
    FAKE_PUBLIC_MANIFEST="$T/manifest.json" dry --board "$board"
    FAKE_PUBLIC_MANIFEST="$T/manifest.json" pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "the public read was good" has ">> next version: $NEXT (public manifest has: $CUR)"
    need "the reason" has "the manifest's $KEY entry is list [1, 2], not an object"
    need "stops before any upload" has "abort: cannot publish to gs://test-bucket/$META (the reason is above); nothing was uploaded"
    need "no claim of a non-object manifest" not has "not a JSON object"
    need "no traceback" not has "Traceback"
    need "manifest unchanged" cmp -s "$W/bucket/$META" "$W/entry-array.json"
    need "manifest generation unchanged" [ "$(gen "$META")" = "$mg" ]
    need "no manifest write" not writes "$META"
    need "no image write" not writes "$OBJ"
    verdict "$board: a $KEY entry that is not an object in the bucket's copy stops, naming it"

    # 13o. Every absent form reads the same in both copies (#5109): a $KEY null in the public copy and no manifest in
    # the bucket (GEN=0, read as {}) is a first release at 0.1.0, created at generation 0, never "someone published
    # meanwhile". A malformed entry of another key in the public copy does not stop it.
    fresh; board_row "$board"; NEXT=0.1.0; OBJ="harness/esp32-$board/bin/0.1.0.bin"
    echo "{\"$KEY\":null,\"commander\":[]}" > "$W/public-null.json"; echo '{}' > "$W/empty.json"
    FAKE_PUBLIC_MANIFEST="$W/public-null.json" dry --board "$board"
    FAKE_PUBLIC_MANIFEST="$W/public-null.json" pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "a first release" has ">> next version: 0.1.0 (public manifest has: none)"
    need "published" has ">> published $KEY 0.1.0"
    need "manifest created at generation 0" eval 'writes "$META" | grep -qF -- "--if-generation-match=0"'
    need "only $KEY in the new manifest" manifest_is "$BUILT" "$W/empty.json"
    need "no traceback" not has "Traceback"
    verdict "$board: $KEY null publicly and no manifest in the bucket is a first release"
    # The other way round: no $KEY publicly, null in the bucket's copy.
    fresh; board_row "$board"; NEXT=0.1.0; OBJ="harness/esp32-$board/bin/0.1.0.bin"
    echo '{"commander":{"version":"0.1.15"}}' > "$W/public-none.json"; echo "{\"$KEY\":null}" > "$W/bucket-null.json"
    seed "$META" "$W/bucket-null.json"
    FAKE_PUBLIC_MANIFEST="$W/public-none.json" dry --board "$board"
    FAKE_PUBLIC_MANIFEST="$W/public-none.json" pub --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "published" has ">> published $KEY 0.1.0"
    need "only $KEY set" manifest_is "$BUILT" "$W/bucket-null.json"
    verdict "$board: no $KEY publicly and $KEY null in the bucket's copy is a first release"

    # 13p. The publish sends only what its build dry run built (#5524). A rebuild that differs (the build time back in
    # the image) is refused, naming both sha256s, and nothing reaches the bucket.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"; was="$(record_sha "$board")"
    FAKE_BUILD_TIME= pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "rebuilt" test -s "$W/idf.log"
    need "says the build changed" has "refused: the build changed since the dry run"
    need "names this build's sha256" has "this build's sha256 is $(sha "$BUILT")"
    need "names the dry run's" has "the dry run's was $was"
    need "they differ" [ "$(sha "$BUILT")" != "$was" ]
    need "says to dry-run again" has "Dry-run again (--dry-run), then publish."
    untouched "$mg"
    verdict "$board: a build that differs from its dry run's is refused, naming both sha256s"

    # 13q. No record, a record from before HEAD last moved, or one of another version or commit: refused before any
    # bucket call, saying to run a build dry run first.
    first="Run a build dry run first (--dry-run, without --no-build), then publish."
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "says none is recorded" has "refused: no build dry run of $board is recorded ($RECORD/$board.json)"
    need "says to dry-run first" has "$first"
    untouched "$mg"
    verdict "$board: a publish with no dry run record is refused"

    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    # The same commit checked out again, later: the record is older than this checkout.
    GIT_COMMITTER_DATE="@$(($(date +%s) + 100)) +0000" gitw checkout -q --detach HEAD
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "says it is older than the checkout" has "before HEAD last moved"
    need "says to dry-run first" has "$first"
    untouched "$mg"
    verdict "$board: a dry run record older than HEAD's checkout is refused"

    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    dry --board "$board"
    # Someone published $NEXT meanwhile: this publish builds the version above it, which no dry run built.
    python3 -I -c 'import json,sys;d=json.load(open(sys.argv[1]));d[sys.argv[3]]["version"]=sys.argv[4];json.dump(d,open(sys.argv[2],"w"))' \
        "$T/manifest.json" "$W/moved.json" "$KEY" "$NEXT"
    seed "$META" "$W/moved.json"; mg="$(gen "$META")"
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "names both versions" has "the recorded build dry run is $board $NEXT at commit"
    need "says to dry-run first" has "$first"
    need "manifest generation unchanged" [ "$(gen "$META")" = "$mg" ]
    need "no bucket write" not grep -qF '["storage", "cp", ' "$W/gcloud.log"
    verdict "$board: a dry run record of another version is refused"

    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"; old="$(gitw rev-parse HEAD)"
    gitw commit -q --no-verify --allow-empty -m next
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "names the recorded commit" has "the recorded build dry run is $board $NEXT at commit ${old:0:12}; this publish is $board $NEXT at commit $(gitw rev-parse --short=12 HEAD)"
    need "says to dry-run first" has "$first"
    untouched "$mg"
    verdict "$board: a dry run record of another commit is refused"

    # 13r. A dirty tree never publishes: refused before the build, naming what changed.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    dry --board "$board"
    echo 'int x;' > "$W/devices/harness-$board/firmware/extra.c"
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "says the tree has changes" has "refused: the tree has 1 uncommitted change(s) (devices/harness-$board/firmware/extra.c)"
    need "no build" not test -s "$W/idf.log"
    untouched "$mg"
    verdict "$board: a dirty tree is refused"

    # 13r2. A build dry run needs a clean tree too: refused before the build, and nothing is recorded.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    echo 'int x;' > "$W/devices/harness-$board/firmware/extra.c"
    pub --dry-run --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "says the tree has changes" \
        has "refused: the tree has 1 uncommitted change(s) (devices/harness-$board/firmware/extra.c)"
    need "no build" not test -s "$W/idf.log"
    need "no record" not test -e "$RECORD/$board.json"
    verdict "$board: a dry run on a dirty tree is refused"

    # 13r3. An image built from uncommitted code never goes out: a restore after a dirty dry run writes no reflog entry,
    # so only the dry run's own clean tree check stops its record, and the --no-build publish has none. build-release/
    # holds an image of the next version, as a dirty build there would leave it.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    echo '# uncommitted' >> "$W/devices/harness-max/firmware/main/CMakeLists.txt"
    pub --dry-run --board "$board"
    need "the dirty dry run is refused" [ "$rc" -eq 1 ]
    gitw restore .
    mkdir -p "$(dirname "$BUILT")"; app "$BUILT" "$PROJ" "$NEXT" 7
    pub --no-build --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "says none is recorded" has "refused: no build dry run of $board is recorded ($RECORD/$board.json)"
    untouched "$mg"
    verdict "$board: a dirty dry run, a restore, then a --no-build publish is refused"

    # 13r4. A tree changed during the dry run's build is refused after it: the image may hold the change, and a
    # restore then writes no reflog entry, so the record would pass a --no-build publish. Nothing is recorded.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    FAKE_BUILD_EDIT="$W/devices/harness-max/firmware/main/CMakeLists.txt" pub --dry-run --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "built" test -s "$W/idf.log"
    need "says the tree changed during the build" \
        has "refused: the tree changed during the build: it has 1 uncommitted change(s) (devices/harness-max/firmware/main/CMakeLists.txt)"
    need "no record" not test -e "$RECORD/$board.json"
    gitw restore .
    pub --no-build --board "$board"
    need "the --no-build publish after a restore is refused" \
        has "refused: no build dry run of $board is recorded ($RECORD/$board.json)"
    untouched "$mg"
    verdict "$board: a tree changed during the dry run's build is refused, and nothing is recorded"

    # 13s. The record is of the commit and time from before the build: a commit during the dry run's build gives a
    # record the publish refuses.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    first="$(gitw rev-parse HEAD)"
    FAKE_BUILD_COMMIT=1 dry --board "$board"
    need "HEAD moved during the build" [ "$(gitw rev-parse HEAD)" != "$first" ]
    pub --board "$board"
    need "exit 1" [ "$rc" -eq 1 ]
    need "names the commit before the build" has "the recorded build dry run is $board $NEXT at commit ${first:0:12}"
    untouched "$mg"
    verdict "$board: a commit during the dry run's build gives a record the publish refuses"

    # 13t. The lock is taken before the clean tree check: a run started while another release of this board runs in
    # this checkout (its tree changed meanwhile) is told so, and touches nothing; a lock whose process is gone is taken
    # over (test_dry_run_record.py).
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
    python3 -I "$W/devices/firmware-release/dry_run_record.py" lock "$board" $$
    echo 'int x;' > "$W/devices/harness-$board/firmware/extra.c"
    for args in "--board $board" "--dry-run --board $board"; do
        # shellcheck disable=SC2086 # the cases are word lists
        pub $args
        need "exit 1" [ "$rc" -eq 1 ]
        need "says another release is running" \
            has "refused: another release of $board is running (pid $$; lock $RECORD/$board.lock)"
        need "not the tree" not has "uncommitted"
        need "no build" not test -s "$W/idf.log"
        untouched "$mg"
        verdict "$board: $args during another release in this checkout says another is running"
    done
    python3 -I "$W/devices/firmware-release/dry_run_record.py" unlock "$board" $$

    # 13u. ESP-IDF 5.5.4 only: with no export.sh at IDF_DIR, or another release there (its tools/cmake/version.cmake),
    # a run that builds is refused, never built by an idf.py on PATH or by another toolchain.
    for args in "--dry-run --board $board" "--board $board"; do
        fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
        # shellcheck disable=SC2086 # the cases are word lists
        IDF_DIR="$T/no-idf" pub $args
        need "exit 1" [ "$rc" -eq 1 ]
        need "names it" has "refused: no ESP-IDF 5.5.4 at $T/no-idf: $T/no-idf/export.sh is missing."
        need "no build" not test -s "$W/idf.log"
        need "no record" not test -e "$RECORD/$board.json"
        untouched "$mg"
        verdict "$board: $args with no ESP-IDF at IDF_DIR is refused"

        fresh; board_row "$board"; seed "$META" "$T/manifest.json"; mg="$(gen "$META")"
        [ -d "$T/idf-5.5.3" ] || fake_idf "$T/idf-5.5.3" 5 5 3
        # shellcheck disable=SC2086 # the cases are word lists
        IDF_DIR="$T/idf-5.5.3" pub $args
        need "exit 1" [ "$rc" -eq 1 ]
        need "names both versions" has "refused: the ESP-IDF at $T/idf-5.5.3 is 5.5.3, not 5.5.4."
        need "no build" not test -s "$W/idf.log"
        need "no record" not test -e "$RECORD/$board.json"
        untouched "$mg"
        verdict "$board: $args with ESP-IDF 5.5.3 at IDF_DIR is refused"
    done

    # 13v. A checkout reached through a symlink (macOS's /tmp is one) builds at its real paths: IDF maps only the build
    # folder's real path out of the image (-fdebug-prefix-map), so one spelled through the link stayed in every unit's
    # DW_AT_comp_dir, and the same commit built other bytes there.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    ln -s "$W" "$W.link"
    real="$(cd "$W" && pwd -P)/devices/harness-$board/firmware"
    VIA="$W.link" pub --dry-run --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "built in the real folder, into the real build folder" \
        grep -qF -- "PWD=$real -B $real/build-release " "$W/idf.log"
    verdict "$board: a checkout reached through a symlink builds at its real paths"
done

# 14. The build's font bake needs Pillow at CI's pin (#5114). A run that builds picks the first candidate python3 with
# Pillow 12.1.1 and passes its sys.executable to idf.py as -DPRO_PYTHON; with none, it refuses on one line before the
# manifest read and the build (no stub runs), naming every candidate that exists with what it has, and CI's install
# command for the first Python 3.10 or later (Pillow 12.1.1 needs one). A run that builds nothing never asks.
FIX="-m pip install --user --break-system-packages pillow==12.1.1"
NEWER="Fix: install Python 3.10 or later, then python3 $FIX"
# pillow_refused NAME LINE ARGS...: exits 1 with LINE as one whole line of its output, and no stub ran.
pillow_refused() {
    local name="$1" line="$2" out rc; shift 2
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq 1 ] && printf '%s\n' "$out" | grep -qxF -- "$line" && ! printf '%s' "$out" | grep -qF "must not run"
    then pass "$name"
    else flunk "$name" "rc=$rc, want 1, the line '$line' and no stub: $out"; fi
}
NEEDS="refused: the font bake needs Pillow 12.1.1 (CI's pin); no python3 here has it"
for board in pro max; do
    for args in "--board $board --dry-run" "--board $board"; do
        # 14a. No candidate has Pillow: a missing one is skipped, a repeated one is tried once.
        # shellcheck disable=SC2086 # the cases are word lists
        UPLOAD_FW_PYTHONS="$T/py/missing $T/py/no-pil $T/py/no-pil-2 $T/py/no-pil" pillow_refused \
            "no Pillow anywhere refuses: $args" \
            "$NEEDS (tried: $T/py/no-pil: Python 3.12, no Pillow; $T/py/no-pil-2: Python 3.12, no Pillow). Fix: $T/py/no-pil $FIX" $args
        # 14b. Pillow at another version is not CI's pin.
        # shellcheck disable=SC2086 # the cases are word lists
        UPLOAD_FW_PYTHONS="$T/py/pil-11.0.0 $T/py/no-pil" pillow_refused "Pillow 11.0.0 refuses: $args" \
            "$NEEDS (tried: $T/py/pil-11.0.0: Python 3.12, Pillow 11.0.0; $T/py/no-pil: Python 3.12, no Pillow). Fix: $T/py/pil-11.0.0 $FIX" $args
    done
    # 14b2. No candidate exists at all: first a Python 3.10 or later, then CI's command.
    UPLOAD_FW_PYTHONS="$T/py/missing" pillow_refused "$board: no python3 at all refuses" \
        "$NEEDS (tried: no python3 found). $NEWER" --board "$board" --dry-run
    # 14b3. Pillow 12.1.1 never installs on Python 3.9 (Apple's /usr/bin/python3): the fix names the first 3.10 or later.
    UPLOAD_FW_PYTHONS="$T/py/py39 $T/py/no-pil" pillow_refused "$board: the fix skips a Python 3.9" \
        "$NEEDS (tried: $T/py/py39: Python 3.9, no Pillow; $T/py/no-pil: Python 3.12, no Pillow). Fix: $T/py/no-pil $FIX" \
        --board "$board" --dry-run
    UPLOAD_FW_PYTHONS="$T/py/py39" pillow_refused "$board: only a Python 3.9 says to install a newer one" \
        "$NEEDS (tried: $T/py/py39: Python 3.9, no Pillow). $NEWER" --board "$board" --dry-run
    # 14b4. 12.1.10 is not 12.1.1; a line a sitecustomize prints before the probe's never splits the refusal.
    UPLOAD_FW_PYTHONS="$T/py/pil-12.1.10" pillow_refused "$board: Pillow 12.1.10 refuses" \
        "$NEEDS (tried: $T/py/pil-12.1.10: Python 3.12, Pillow 12.1.10). Fix: $T/py/pil-12.1.10 $FIX" --board "$board" --dry-run
    UPLOAD_FW_PYTHONS="$T/py/noisy" pillow_refused "$board: a sitecustomize's line stays out of the refusal" \
        "$NEEDS (tried: $T/py/noisy: Python 3.12, Pillow 11.0.0). Fix: $T/py/noisy $FIX" --board "$board" --dry-run
    # 14b5. A python3 that answers nothing is listed as such and never named in the fix; one whose sys.executable is
    # empty is still read, and named by its path.
    UPLOAD_FW_PYTHONS="$T/py/broken $T/py/no-pil" pillow_refused "$board: a python3 that answers nothing is skipped" \
        "$NEEDS (tried: $T/py/broken: no answer; $T/py/no-pil: Python 3.12, no Pillow). Fix: $T/py/no-pil $FIX" \
        --board "$board" --dry-run
    UPLOAD_FW_PYTHONS="$T/py/noexe-none" pillow_refused "$board: an empty sys.executable is still read" \
        "$NEEDS (tried: $T/py/noexe-none: Python 3.12, no Pillow). Fix: $T/py/noexe-none $FIX" --board "$board" --dry-run

    # 14c. The first candidate with 12.1.1 builds: idf.py gets it as -DPRO_PYTHON, and the dry run finishes.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    UPLOAD_FW_PYTHONS="$T/py/missing $T/py/no-pil $T/py/pil-11.0.0 $T/py/pil-12.1.1-b $T/py/pil-12.1.1" \
        pub --dry-run --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "a plan" has ">> DRY RUN: nothing is uploaded"
    need "idf.py got the first Python with 12.1.1" grep -qF -- "-DPRO_PYTHON=$T/py/pil-12.1.1-b " "$W/idf.log"
    need "no refusal" not has "refused:"
    verdict "$board: the first python3 with Pillow 12.1.1 goes to the build"
    # A shim's python3 runs another file: the build gets the interpreter that was checked, its sys.executable.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    UPLOAD_FW_PYTHONS="$T/py/shim" pub --dry-run --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "idf.py got the shim's sys.executable" grep -qF -- "-DPRO_PYTHON=$T/py/real-python " "$W/idf.log"
    verdict "$board: the build gets the checked interpreter's sys.executable"
    # A python3 that answers nothing, first, does not stop the good one after it.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    UPLOAD_FW_PYTHONS="$T/py/broken $T/py/pil-12.1.1" pub --dry-run --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "idf.py got the good one" grep -qF -- "-DPRO_PYTHON=$T/py/pil-12.1.1 " "$W/idf.log"
    verdict "$board: a python3 that answers nothing before a good one builds"
    # An empty sys.executable: the build gets the candidate's own path.
    fresh; board_row "$board"; seed "$META" "$T/manifest.json"
    UPLOAD_FW_PYTHONS="$T/py/noexe-12.1.1" pub --dry-run --board "$board"
    need "exit 0" [ "$rc" -eq 0 ]
    need "idf.py got the candidate's path" grep -qF -- "-DPRO_PYTHON=$T/py/noexe-12.1.1 " "$W/idf.log"
    verdict "$board: an empty sys.executable builds with the candidate's path"

    # 14d. --check-only, --no-build and the hidden test modes build nothing and never ask for Pillow.
    UPLOAD_FW_PYTHONS="$T/py/no-pil" expect "$board --check-only needs no Pillow" 0 \
        "ok: $T/$board.bin is harness_$board 0.1.0" --board "$board" --check-only "$T/$board.bin"
    UPLOAD_FW_PYTHONS="$T/py/no-pil" expect "$board --version-test needs no Pillow" 0 ">> next version: " \
        --board "$board" --version-test "$T/both.json"
    UPLOAD_FW_PYTHONS="$T/py/no-pil" expect "$board --merge-test needs no Pillow" 0 '"commander"' \
        --board "$board" --merge-test "$T/ok.json"
    UPLOAD_FW_PYTHONS="$T/py/no-pil" expect "$board --plan-test needs no Pillow" 0 ">> DRY RUN" \
        --board "$board" --plan-test 0.1.0 "$T/$board.bin"
    for args in "--no-build --board $board" "--dry-run --no-build --board $board"; do
        fresh; board_row "$board"; seed "$META" "$T/manifest.json"
        dry --board "$board"
        # shellcheck disable=SC2086 # the cases are word lists
        UPLOAD_FW_PYTHONS="$T/py/no-pil" pub $args
        need "exit 0" [ "$rc" -eq 0 ]
        need "no Pillow check" not has "Pillow"
        need "no idf.py" not test -s "$W/idf.log"
        verdict "$board: $args needs no Pillow"
    done
done

exit $fail
