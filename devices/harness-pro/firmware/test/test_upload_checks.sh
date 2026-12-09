#!/usr/bin/env bash
# upload-firmware.sh for both boards, offline: synthetic apps and a fake esptool. Nothing is built, read from the
# network or uploaded; curl, gcloud, gsutil and idf.py are shadowed by a stub that fails, should a case fall through to
# the real path.
set -u
cd "$(dirname "$0")/.." || exit 1
S=scripts/upload-firmware.sh
fail=0
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

mkdir "$T/bin"
printf '#!/bin/sh\necho "test_upload_checks: $(basename "$0") must not run" >&2; exit 99\n' > "$T/bin/stub"
chmod +x "$T/bin/stub"
for tool in curl gcloud gsutil idf.py; do ln -s stub "$T/bin/$tool"; done
export PATH="$T/bin:$PATH" IDF_DIR="$T/no-idf" GCS_BUCKET="test-bucket" GCS_PUBLIC_BASE_URL="http://127.0.0.1:9/test"

# app FILE PROJECT VERSION: a 0x100-byte app whose esp_app_desc_t has its magic at 0x20, the version at 0x30 and the
# project at 0x50, each NUL-terminated.
app() {
    python3 -I - "$@" <<'PY'
import sys
path, project, version = sys.argv[1:4]
b = bytearray(0x100)
b[0x20:0x24] = bytes.fromhex("3254cdab")
b[0x30:0x30 + len(version) + 1] = version.encode() + b"\0"
b[0x50:0x50 + len(project) + 1] = project.encode() + b"\0"
open(path, "wb").write(b)
PY
}

# The fake esptool, whatever the file: an ESP32-P4 image for revision v3.0, or the chip line's FAKE_CHIP and the
# revision line's FAKE_REV when a case sets them.
cat > "$T/esptool" <<'SH'
#!/bin/sh
echo "Chip ID: ${FAKE_CHIP:-18 (ESP32-P4)}"
echo "Minimal chip revision: ${FAKE_REV:-v3.0, (legacy min_rev = 3)}"
SH
chmod +x "$T/esptool"
export UPLOAD_FW_ESPTOOL="$T/esptool"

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

# 5c. Only the test-only UPLOAD_FW_ESPTOOL replaces the flasher's esptool: an ESPTOOL a shell happens to export never
# reaches a release's chip check.
ESPTOOL="$T/bin/stub" expect "ESPTOOL from the environment is not used" 0 "ok: $T/pro.bin is harness_pro 0.1.0" \
    --check-only "$T/pro.bin"

# 6. The merge sets only the board's key (--merge-test merges and verifies).
echo '{"commander":{"version":"1.0.0"},"flasher":{"version":"2.0.0"},"harness-pro":{"version":"0.1.25"}}' > "$T/ok.json"
out="$(bash "$S" --board max --merge-test "$T/ok.json" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && python3 -I -c 'import json,sys;d=json.loads(sys.argv[1]);assert d["commander"]=={"version":"1.0.0"} and d["flasher"]=={"version":"2.0.0"} and d["harness-pro"]=={"version":"0.1.25"} and d["harness-max"]["version"]=="9.9.9",d' "$out"
then pass "max merge keeps commander, flasher and harness-pro, sets harness-max"
else flunk "max merge" "rc=$rc: $out"; fi
out="$(bash "$S" --merge-test "$T/ok.json" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && python3 -I -c 'import json,sys;d=json.loads(sys.argv[1]);assert d["commander"]=={"version":"1.0.0"} and d["flasher"]=={"version":"2.0.0"} and d["harness-pro"]["version"]=="9.9.9" and "harness-max" not in d,d' "$out"
then pass "pro merge keeps commander and flasher, sets harness-pro"
else flunk "pro merge" "rc=$rc: $out"; fi

# 7. A merge that touches any other key aborts (--verify-test only verifies).
echo '{"commander":{"version":"1.0.0"},"flasher":{"version":"2.0.0"},"harness-pro":{"version":"9.9.9"},"harness-max":{"version":"9.9.9"}}' > "$T/changed.json"
expect "max merge that changes harness-pro aborts" 1 "changed or dropped a key other than harness-max" \
    --board max --verify-test "$T/ok.json" "$T/changed.json"
echo '{"commander":{"version":"1.0.1"},"harness-pro":{"version":"9.9.9"}}' > "$T/dropped.json"
expect "pro merge that drops or changes a key aborts" 1 "changed or dropped a key other than harness-pro" \
    --verify-test "$T/ok.json" "$T/dropped.json"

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

# 9. The --dry-run plan names only the board's folder and key.
out="$(bash "$S" --board max --plan-test 0.1.0 "$T/max.bin" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qF 'harness/esp32-max/bin/0.1.0.bin' \
    && printf '%s' "$out" | grep -qF 'data["harness-max"]' \
    && ! printf '%s' "$out" | grep -qE 'esp32-pro|harness-pro|harness_pro'
then pass "max plan names esp32-max and harness-max only"
else flunk "max plan" "rc=$rc: $out"; fi
out="$(bash "$S" --plan-test 0.1.0 "$T/pro.bin" 2>&1)"; rc=$?
if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qF 'harness/esp32-pro/bin/0.1.0.bin' \
    && printf '%s' "$out" | grep -qF 'data["harness-pro"]' \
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
            "--verify-test $T/ok.json" "--verify-test" "--version-test" "--plan-test 0.1.0" "--plan-test"; do
    # shellcheck disable=SC2086 # the cases are word lists
    out="$(bash "$S" $args 2>&1)"; rc=$?
    if [ "$rc" -eq 64 ] && [ "$out" = "usage: $S [--board pro|max] [--dry-run | --check-only BIN]" ]
    then pass "usage for: $args"
    else flunk "usage for: $args" "rc=$rc: $out"; fi
done
expect "usage for an empty --check-only" 64 "usage:" --check-only ""

# 11. A manifest that is not a JSON object, or not JSON, aborts the merge.
echo '[1,2]' > "$T/arr.json"
expect "non-object manifest aborts" 1 "not a JSON object" --merge-test "$T/arr.json"
echo 'not json' > "$T/bad.json"
expect "unparseable manifest aborts" 1 "not valid JSON" --merge-test "$T/bad.json"

# 12. A Max release waits for the hello's flip (README, "Release over the cable", step 1): until the Max's
# main/CMakeLists.txt defines CABLE_HELLO_OTA=1, --dry-run and the upload refuse before the manifest is read. The
# test-only UPLOAD_FW_HELLO_CMAKELISTS stands in for that file. Past the check, the run's next step is the curl stub.
FLIP="CABLE_HELLO_OTA=1"
# hello_refused NAME ARGS...: exits 1 naming the flip, and no stub ran.
hello_refused() {
    local name="$1" out rc; shift
    out="$(bash "$S" "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq 1 ] && printf '%s' "$out" | grep -qF "$FLIP" && printf '%s' "$out" | grep -qF "step 1" \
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

# The repository's own Max says CABLE_HELLO_OTA=0 until its first release: a dry run refuses before the network. The
# first release's PR, which flips it, turns this case into past_hello.
hello_refused "max --dry-run refuses against the repository's hello" --board max --dry-run

exit $fail
