#!/usr/bin/env bash
# flash-circle — download the published CIRCLE firmware from GCS and flash it over USB.
#
# Written for operations, not for developers: no repo, no ESP-IDF, no Python, no build. It fetches a
# standalone esptool binary and the firmware from the same public bucket, checks esptool against the
# sha256 this script pins and the firmware against its published one, finds the board itself, and
# refuses to write to anything that is not an ESP32-S3.
#
#   curl -fsSL https://harness.autonomous.ai/flash-circle.sh -o flash-circle.sh
#   bash flash-circle.sh
#
# Requires only curl, tar and bash — every macOS and Linux ships all three.
#
#   --detect-only     find the board and print what it is; write nothing
#   --no-flash        download + verify the firmware, then stop (prints the cached path)
#   --version X.Y.Z   flash a specific published version instead of the newest
#   --port /dev/...   skip auto-detection (needed when two boards are plugged in)
#   --yes             don't ask for confirmation (required when stdin is not a terminal; `harness
#                     flash` always passes it — the ESP32-S3 check below is the real guard, and a
#                     prompt in front of a customer converting their own device is friction, not safety)
#   --erase-nvs       ALSO wipe pairing + saved WiFi. Off by default: a normal flash keeps them
#   --no-verify       don't reopen the port afterwards to confirm the running version
#   --version-info    print this tool's version and exit
#   --esptool-path    print the path of this machine's pinned esptool (installed first if missing) and
#                     exit; touches no board. The Harness Pro's flash and upload scripts take theirs here
#
# SCOPE — this UPDATES a board that already works. The published artifact is the app image only; it
# carries no bootloader or partition table, so a virgin board still needs a one-time `idf.py flash`
# from the repo. If this tool ever reports the board as anything other than ESP32-S3, stop: that is
# the square board (ESP32-P4) or someone else's device, and writing to it would take a USB cable and
# a person to undo.
# Started with `sh flash-circle.sh`? That is what people type, and on Linux /bin/sh is dash: this
# script uses bash arrays and `set -o pipefail`, so it would die on the very next line. Re-exec under
# bash before anything else runs. (On macOS /bin/sh IS bash, so BASH_VERSION is already set there.)
if [ -z "${BASH_VERSION:-}" ]; then exec bash "$0" "$@"; fi
set -euo pipefail

FLASHER_VERSION="1.3.1"

# --- Where things live (all overridable; names match scripts/upload-firmware.sh) ---
GCS_BUCKET="${GCS_BUCKET:-s3-autonomous-upgrade-3}"
GCS_PUBLIC_BASE_URL="${GCS_PUBLIC_BASE_URL:-https://storage.googleapis.com/${GCS_BUCKET}}"
METADATA_PATH="${METADATA_PATH:-harness/esp32/ota/metadata.json}"
OTA_KEY="${OTA_KEY:-commander}"                 # must match DEVICE_OTA_KEY in main/config_store.h
FIRMWARE_PATH_PREFIX="${FIRMWARE_PATH_PREFIX:-harness/esp32/bin}"   # <prefix>/<ver>.bin
FLASHER_BASE="${FLASHER_BASE:-${GCS_PUBLIC_BASE_URL%/}/harness/flasher}"
ESPTOOL_VERSION="${ESPTOOL_VERSION:-5.3.1}"
ESPTOOL_RELEASE_BASE="${ESPTOOL_RELEASE_BASE:-https://github.com/espressif/esptool/releases/download}"
CACHE_DIR="${HARNESS_FLASHER_CACHE:-$HOME/.harness/flasher}"

# --- Flash geometry. Source of truth: apps/esp32-circle/partitions.csv ---
# Deliberately hardcoded rather than read from build/flash_args: an operations machine has no build
# directory. The values are asserted against flash_args in CI-adjacent use (see RELEASE.md).
CHIP="esp32s3"                 # circle. The square board is esp32p4 — that mismatch is a hard stop.
APP_OFFSET="0x20000"           # ota_0
OTADATA_OFFSET="0xf000"        # otadata
OTADATA_SIZE="0x2000"
NVS_OFFSET="0x9000"            # pairing token + saved WiFi live here — never touched unless --erase-nvs
NVS_SIZE="0x6000"
FLASH_MODE="dio"; FLASH_FREQ="80m"; FLASH_SIZE="16MB"

DETECT_ONLY=0; NO_FLASH=0; ASSUME_YES=0; ERASE_NVS=0; NO_VERIFY=0; ESPTOOL_PATH=0
WANT_VERSION=""; PORT=""

say()  { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }

while [ $# -gt 0 ]; do
  case "$1" in
    --detect-only)  DETECT_ONLY=1 ;;
    --no-flash)     NO_FLASH=1 ;;
    --yes|-y)       ASSUME_YES=1 ;;
    --erase-nvs)    ERASE_NVS=1 ;;
    --no-verify)    NO_VERIFY=1 ;;
    --version-info) say "flash-circle $FLASHER_VERSION"; exit 0 ;;
    --esptool-path) ESPTOOL_PATH=1 ;;
    --version=*)    WANT_VERSION="${1#*=}" ;;
    --port=*)       PORT="${1#*=}" ;;
    --version)      shift; [ $# -gt 0 ] || die "--version needs X.Y.Z"; WANT_VERSION="$1" ;;
    --port)         shift; [ $# -gt 0 ] || die "--port needs a device path"; PORT="$1" ;;
    --help|-h)      usage ;;
    *) die "unknown argument '$1' (try --help)" ;;
  esac
  shift
done
[ -z "$WANT_VERSION" ] || [[ "$WANT_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--version must look like X.Y.Z"

# Every curl here starts with -q (curl honours it only first): the user's ~/.curlrc is not read, as one
# that says `include` or `output` would corrupt the download or the manifest (#5109).
command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar  >/dev/null 2>&1 || die "tar is required"
mkdir -p "$CACHE_DIR"

# sha256 of a file. macOS ships shasum, most Linux ships sha256sum — accept either.
sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else die "need shasum or sha256sum to verify downloads"
  fi
}

# One field out of the published manifest. Uses python3 when present (exact), else flattens the JSON
# and cuts the value out — the file is machine-generated by upload-firmware.sh with a fixed shape, so
# the fallback is reliable for it and NOT a general-purpose parser.
json_field() {  # <json-file> <key> <field>
  local file="$1" key="$2" field="$3"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$file" "$key" "$field" <<'PY'
import json, sys
path, key, field = sys.argv[1:4]
try:
    with open(path) as f:
        entry = json.load(f).get(key) or {}
except Exception:
    entry = {}
value = entry.get(field, "")
sys.stdout.write("" if value is None else str(value))
PY
    return
  fi
  tr -d ' \n\t\r' < "$file" \
    | sed -n "s/.*\"${key}\":{\([^}]*\)}.*/\1/p" \
    | sed -n "s/.*\"${field}\":\"\{0,1\}\([^,\"]*\)\"\{0,1\}.*/\1/p"
}

# --- esptool: prefer the pinned mirror, fall back to whatever the machine already has --------------
# The mirror is what makes this work on a bare operations laptop; the fallback is what makes it work
# for a developer whose ESP-IDF is already on PATH (and before the mirror is first populated).
esptool_asset() {
  local os arch
  os="$(uname -s)"; arch="$(uname -m)"
  case "$os" in
    Darwin) os="macos" ;;
    Linux)  os="linux" ;;
    *) die "unsupported OS '$os' — this tool runs on macOS and Linux" ;;
  esac
  case "$arch" in
    arm64|aarch64) [ "$os" = macos ] && arch="arm64" || arch="aarch64" ;;
    x86_64|amd64)  arch="amd64" ;;
    armv7l)        arch="armv7" ;;
    *) die "unsupported CPU '$arch'" ;;
  esac
  printf 'esptool-v%s-%s-%s.tar.gz' "$ESPTOOL_VERSION" "$os" "$arch"
}

# sha256 of each esptool asset, taken from the vendor's own release digests. Pinned rather than
# fetched so an auto-install is verified against something this script carries, not against whatever
# the download server chooses to say today. Bumping ESPTOOL_VERSION means replacing this block —
# `upload-flasher.sh --mirror-esptool` prints the new one, so it is a copy-paste, not arithmetic.
esptool_pinned_sha() {
  case "$1" in
    esptool-v5.3.1-macos-arm64.tar.gz)   echo f63f7203d88cfe4c17aea34d6cf82769458ce204e49a05816c6384c2d299e6ca ;;
    esptool-v5.3.1-macos-amd64.tar.gz)   echo f8ec4fcaf7d79845a0e8ad60b24be9f584d8fe03f341b5ad4ec0df0ec855e670 ;;
    esptool-v5.3.1-linux-amd64.tar.gz)   echo e9cc641f8e4a0b644b52836d7a6b59f3c6d3261213c5ccc41f8f3c3035d06aa4 ;;
    esptool-v5.3.1-linux-aarch64.tar.gz) echo dd2613cdc8e73d1200a3daff2025ff51daa5bbdb3a352fe35d6b7377891aecc8 ;;
    esptool-v5.3.1-linux-armv7.tar.gz)   echo 54a2f902acf47dd4542c1ed6958eb9442fe818a16a7ecfaeaab57b872e7e8460 ;;
    *) echo "" ;;
  esac
}

# Whether <dir> holds the files of the archive <tgz> and nothing else, byte for byte. The archive holds only files and
# folders, and diff reads a link as the bytes it points at, so any other entry is a difference. A subshell, so its EXIT
# trap removes the temp folder however the run ends, a Ctrl-C included, and leaves the script's own traps alone.
esptool_unpacked() (  # <tgz> <dir>
  [ -d "$2" ] && [ -z "$(find "$2" ! -type f ! -type d)" ] || exit 1
  fresh="$(mktemp -d)" && [ -n "$fresh" ] || exit 1
  trap 'rm -rf "$fresh"' EXIT
  tar -xzf "$1" -C "$fresh" && diff -r -q "$fresh" "$2" >/dev/null 2>&1
)

# Check the cached archive <tgz> against the pinned <want-sha> and print the esptool in <dir>, as unpacked from it. The
# pin is the archive's sha256, not the binary's: the archive stays in the cache, and the esptool that runs is byte for
# byte one in an archive checked on this run, never one something else could have changed since. Under the lock only.
# Returns 1 on any miss.
esptool_unpack_checked() {  # <tgz> <want-sha> <asset> <dir>
  local tgz="$1" want="$2" asset="$3" dir="$4" got found
  got="$(sha256_of "$tgz")"
  if [ "$got" != "$want" ]; then
    rm -f "$tgz"; rm -rf "$dir"
    warn "   sha256 mismatch for $asset in the cache (pinned ${want:0:12}, got ${got:0:12}) — fetching again"
    return 1
  fi
  # Unpacked afresh only when <dir> differs from the archive: another run may be running the esptool in it (a second
  # flash, or a Harness Pro script with the path --esptool-path printed), and a binary rewritten under it ends that run.
  if ! esptool_unpacked "$tgz" "$dir"; then
    rm -rf "$dir"; mkdir -p "$dir"
    # A failed unpack takes the folder and the archive with it: the next run fetches both again.
    tar -xzf "$tgz" -C "$dir" || { rm -f "$tgz"; rm -rf "$dir"; return 1; }
  fi
  # A browser download tags files with com.apple.quarantine and Gatekeeper then refuses to run the
  # binary with a message operations cannot act on. curl does not set it; strip it anyway.
  [ "$(uname -s)" = Darwin ] && xattr -dr com.apple.quarantine "$dir" 2>/dev/null || true
  found="$(find "$dir" -maxdepth 2 -name esptool -type f 2>/dev/null | head -1 || true)"
  [ -n "$found" ] && chmod +x "$found" && printf '%s\n' "$found"
}

# Whether process <pid> is running. Another user's answers kill -0 with EPERM, and is running too.
running() {  # <pid>
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || ps -p "$1" >/dev/null 2>&1
}

# Take the lock <lock>: a link whose target names its holder, "<pid>:<token>". ln -s makes the link and its target in
# one step, so no lock is ever seen without its holder. A lock whose holder is no longer running (killed with -9) is
# removed under a second lock, <lock>.break, by one waiter at a time, and only while it still names that same holder: of
# two waiters that saw it, one removes it, and the other then finds it gone or taken anew. Then all compete again.
# A .break whose own holder is no longer running is removed as it is: that holder held it for milliseconds and was
# killed with -9, and two waiters removing it at once is the one race left. Polls for about 120 s, then says so and
# returns 75. A lock that cannot be made where there is none (a cache folder the run cannot write) is no other flash
# to wait for: ln's own error is said, and it returns 1.
esptool_lock() {  # <lock> <me>
  local lock="$1" me="$2" polls=600 holder error
  until ln -s "$me" "$lock" 2>/dev/null; do
    if [ ! -L "$lock" ]; then
      # Once more, to have ln's error: a lock let go a moment ago is taken by this try, or another run's, and waited for.
      error="$(ln -s "$me" "$lock" 2>&1)" && return 0
      [ -L "$lock" ] || { warn "$error"; return 1; }
    fi
    if [ "$polls" -eq 0 ]; then
      # A holder's pid that another program has since taken holds the lock for ever: name it, to delete by hand.
      warn "error: another flash is unpacking esptool — wait for it to finish, then run this again (none running? delete $lock)"
      return 75
    fi
    polls=$((polls - 1))
    holder="$(readlink "$lock" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! running "${holder%%:*}"; then
      if ln -s "$me" "$lock.break" 2>/dev/null; then
        [ "$(readlink "$lock" 2>/dev/null || true)" != "$holder" ] || rm -f "$lock"
        rm -f "$lock.break"
        continue
      fi
      holder="$(readlink "$lock.break" 2>/dev/null || true)"
      [ -z "$holder" ] || running "${holder%%:*}" || rm -f "$lock.break"
    fi
    sleep 0.2
  done
}

# This run's temp download and its locks, if still its own.
esptool_let_go() {  # <part> <lock> <me>
  [ -z "$1" ] || rm -f "$1"
  [ "$(readlink "$2.break" 2>/dev/null || true)" != "$3" ] || rm -f "$2.break"
  [ "$(readlink "$2" 2>/dev/null || true)" != "$3" ] || rm -f "$2"
}

# The pinned esptool for <asset> in <dir>, from the cached archive, or with <url> from a download: printed, or 1 on any
# miss, or 75 when another run held the lock past the wait. A download is fetched to a name of this run's own beside the
# cache's archive and checked there, so one killed midway leaves only a .part file that nothing reads. One run at a
# time, under the lock <dir>.lock: a checked download moved onto the archive (one rename in one folder), the archive's
# pin check, the compare and any unpack or delete. A second flash waits, then finds the folder unchanged. A subshell,
# so its EXIT trap removes the temp file and lets go of the lock however it ends: bash runs it on a Ctrl-C or TERM too,
# then dies of that signal (an INT or TERM trap would run and then carry on), and leaves the script's own traps alone.
esptool_cached() (  # <asset> <dir> <want-sha> [<url>]
  tgz="$CACHE_DIR/$1" lock="$2.lock" part="" got="" found=""
  me="$(exec sh -c 'echo $PPID'):$RANDOM$RANDOM"   # bash 3.2 has no $BASHPID: this subshell's own pid
  trap 'esptool_let_go "$part" "$lock" "$me"' EXIT
  if [ -n "${4:-}" ]; then
    part="$(mktemp "$tgz.part.XXXXXX")" || exit 1
    curl -q -fsL --retry 2 -o "$part" "$4" || exit 1
    got="$(sha256_of "$part")"
    if [ "$got" != "$3" ]; then
      warn "   sha256 mismatch for $1 from $4 (pinned ${3:0:12}, got ${got:0:12}) — not installing"
      exit 1
    fi
  fi
  esptool_lock "$lock" "$me" || exit
  # A run killed with -9 mid-download leaves its .part file: one over a day old has no download still writing it.
  find "$CACHE_DIR" -maxdepth 1 -type f -name "$1.part.*" -mmin +1440 -exec rm -f {} + 2>/dev/null || true
  [ -z "$part" ] || mv -f "$part" "$tgz" || exit 1
  if [ -f "$tgz" ]; then
    found="$(esptool_unpack_checked "$tgz" "$3" "$1" "$2")" || exit 1
    # Let go before the path is printed: a run whose own process alone was ended has no reader for it, and the print
    # then ends this subshell before its EXIT trap can. The trap lets go again, of nothing: the lock no longer names it.
    esptool_let_go "$part" "$lock" "$me"
    printf '%s\n' "$found"
  elif [ -e "$2" ]; then
    # Every cache a flasher before #5167 left: the folder alone, with nothing to check it against.
    rm -rf "$2"
    warn "   cached esptool $2 has no archive to check — fetching again"
    exit 1
  else
    exit 1
  fi
)

# Sets ESPTOOL from esptool_cached. A lock held past the wait ends the run there, its error said: every source needs it.
# So does a signal (a Ctrl-C, a kill): a flash traps INT to end esptool and goes on, and the next source downloads.
esptool_take() {  # <asset> <dir> <want-sha> [<url>]
  local found rc=0
  found="$(esptool_cached "$@")" || rc=$?
  [ "$rc" -lt 128 ] || exit "$rc"
  [ "$rc" -ne 75 ] || exit 1
  [ "$rc" -eq 0 ] && [ -n "$found" ] || return 1
  ESPTOOL="$found"
}

ESPTOOL=""
# The pinned esptool for <asset>: from the cached archive, else the mirror, else the vendor release,
# each checked against its pin. Sets ESPTOOL and returns 0, or returns 1 when none can be had.
pinned_esptool() {  # <asset>
  local asset="$1" dir pinned
  dir="$CACHE_DIR/${asset%.tar.gz}"
  pinned="$(esptool_pinned_sha "$asset")"
  # Only the pin vouches for an esptool, never the mirror's own .sha256: whoever can write the bucket,
  # or export GCS_BUCKET or FLASHER_BASE, could vouch for their own. With no pin, nothing is
  # downloaded and nothing cached runs: an older flasher installed one on the mirror's word.
  if [ -n "$pinned" ] && esptool_take "$asset" "$dir" "$pinned"; then return 0; fi

  say ">> installing esptool $ESPTOOL_VERSION ($asset)"
  if [ -z "$pinned" ]; then
    warn "   (no pinned sha256 for esptool $ESPTOOL_VERSION — refusing to install an unverified binary)"
    return 1
  fi

  # 1. Our mirror first: it is reachable from networks that block GitHub.
  if esptool_take "$asset" "$dir" "$pinned" "${FLASHER_BASE%/}/esptool/${ESPTOOL_VERSION}/${asset}"; then
    say "   installed from the mirror ✓"; return 0
  fi

  # 2. Vendor release, checked against the same pin. This is what makes the tool self-sufficient
  #    before the mirror exists — no pip, no Python, no toolchain.
  if esptool_take "$asset" "$dir" "$pinned" "${ESPTOOL_RELEASE_BASE}/v${ESPTOOL_VERSION}/${asset}"; then
    say "   installed from the esptool release ✓ (sha256 pinned)"; return 0
  fi
  return 1
}

ensure_esptool() {
  local asset
  asset="$(esptool_asset)"   # here, not inside the && below, so an unsupported OS or CPU still stops the run
  pinned_esptool "$asset" && return

  warn "   (no pinned esptool from the mirror or the esptool release — falling back to a local esptool)"
  if command -v esptool.py >/dev/null 2>&1; then ESPTOOL="esptool.py"; return; fi
  if command -v esptool >/dev/null 2>&1; then ESPTOOL="esptool"; return; fi
  if command -v python3 >/dev/null 2>&1 && python3 -m esptool version >/dev/null 2>&1; then
    ESPTOOL="python3 -m esptool"; return
  fi
  # A developer box usually has esptool inside ESP-IDF but NOT on PATH unless export.sh was sourced.
  # Source it in a subshell-safe way and look again, so the tool works from a plain terminal.
  local idf
  for idf in "${IDF_PATH:-}" "$HOME/esp/esp-idf" "$HOME/esp/v5.5/esp-idf"; do
    [ -n "$idf" ] && [ -f "$idf/export.sh" ] || continue
    say "   (trying ESP-IDF at $idf)"
    # shellcheck disable=SC1091
    if . "$idf/export.sh" >/dev/null 2>&1; then
      if command -v esptool.py >/dev/null 2>&1; then ESPTOOL="esptool.py"; return; fi
      if command -v esptool >/dev/null 2>&1; then ESPTOOL="esptool"; return; fi
    fi
  done
  die "no esptool available: no pinned esptool from the mirror or the esptool release, and none on
  this machine. Check the network, or install esptool (pip install esptool) and re-run."
}

# --esptool-path: the Harness Pro's scripts take their esptool from here, so the build for the machine
# and its sha256 are picked in one place. Only a pinned version counts, installed against its pin; never
# a local esptool, and never a version this script has no pin for. Progress goes to stderr: stdout
# carries the absolute path alone.
if [ "$ESPTOOL_PATH" -eq 1 ]; then
  exec 3>&1 1>&2
  asset="$(esptool_asset)"
  [ -n "$(esptool_pinned_sha "$asset")" ] || die "esptool $ESPTOOL_VERSION has no pinned sha256 in this flasher
  (${asset%.tar.gz}): the Harness Pro takes only a pinned esptool. Unset ESPTOOL_VERSION and re-run."
  pinned_esptool "$asset" || die "no esptool for this machine (${asset%.tar.gz}): none from the mirror
  ($FLASHER_BASE) or the esptool release matched its pinned sha256 (a mismatch is named above;
  otherwise neither download came through). It installs into $CACHE_DIR on a run that gets one."
  printf '%s/%s\n' "$(cd -P "$(dirname "$ESPTOOL")" >/dev/null && pwd)" "$(basename "$ESPTOOL")" >&3
  exit 0
fi

esp() { $ESPTOOL "$@"; }   # keeps the invocation in ONE place if esptool renames its flags again

# The child this script is currently waiting on, so it can be cleaned up on the way out.
#
# ⚠️ WITHOUT THIS, CANCELLING LEAKS. A TERM to this script runs its traps and exits, and esptool —
# a GRANDCHILD, blocked on a serial read — is reparented to init and keeps the port. Cancelled probes
# were seen stacking up three at a time on one port, each making the next one slower, so pressing the
# button again made things worse rather than better.
CHILD_PID=""

kill_child() {
  [ -n "$CHILD_PID" ] || return 0
  # ⚠️ THE WHOLE GROUP, NOT THE PID. esptool runs a child of its own, so killing the process we
  # started leaves that grandchild holding the serial port — which is exactly the shape of the
  # orphans found stacked on one port. `run_bounded` puts the job in its own process group so the
  # negative pid below can reach all of it; the plain-pid form is the fallback if it did not.
  #
  # TERM, then KILL, because an esptool blocked in a serial read does not answer TERM at all.
  # `-s SIG -- -PID`, and the punctuation is load-bearing: written as `kill -TERM -1234`, bash reads
  # `-1234` as a SIGNAL NAME, reports success, and signals nothing. That form was tried and the
  # process survived it.
  kill -s TERM -- "-$CHILD_PID" 2>/dev/null || kill -s TERM -- "$CHILD_PID" 2>/dev/null || true
  local waited=0
  while kill -0 "$CHILD_PID" 2>/dev/null && [ "$waited" -lt 3 ]; do sleep 1; waited=$((waited + 1)); done
  kill -s KILL -- "-$CHILD_PID" 2>/dev/null || kill -s KILL -- "$CHILD_PID" 2>/dev/null || true
  CHILD_PID=""
}

# Run a command with a hard time limit, portably.
#
# macOS ships no `timeout`(1) — that is why this is hand-rolled rather than a one-liner, and why the
# probe below had no bound at all until now.
run_bounded() {  # <seconds> <command…>
  local secs="$1"; shift
  # Job control on for the spawn only, so the child leads its OWN process group and `kill -- -PID`
  # reaches the whole tree. Without it every job shares this shell's group and killing "the group"
  # would take this script down with it.
  set -m
  "$@" &
  CHILD_PID=$!
  set +m
  local waited=0 rc=0
  while kill -0 "$CHILD_PID" 2>/dev/null; do
    if [ "$waited" -ge "$secs" ]; then
      kill_child
      return 124
    fi
    sleep 1; waited=$((waited + 1))
  done
  wait "$CHILD_PID" 2>/dev/null || rc=$?
  CHILD_PID=""
  return "$rc"
}

# --- find the board -------------------------------------------------------------------------------
candidate_ports() {
  case "$(uname -s)" in
    Darwin) ls /dev/cu.usbmodem* /dev/cu.wchusbserial* /dev/cu.SLAB_USBtoUART* 2>/dev/null || true ;;
    Linux)  ls /dev/ttyACM* /dev/ttyUSB* 2>/dev/null || true ;;
  esac
}

# Ask a port what it is. Read-only: chip_id neither erases nor writes. It does pulse DTR/RTS, which
# resets whatever is on the other end — harmless, but it is why we report what we found rather than
# silently probing a stranger's board.
# How long one port is given to answer. Generous — a real board syncs in a second or two — and
# BOUNDED, which is the part that was missing: a port that never answers used to hang the probe for
# ever, and the dialog just span.
PROBE_TIMEOUT="${HARNESS_PROBE_TIMEOUT:-25}"

probe_port() {  # <port> → echoes the detected chip name, or nothing
  local out log; log="$(mktemp)"
  # `--connect-attempts 1`: esptool retries the sync handshake several times by default, and every
  # one of those attempts resets the board. Once is enough to answer "is there an ESP32-S3 here", and
  # it keeps the whole probe inside the bound above.
  run_bounded "$PROBE_TIMEOUT" \
    esp --port "$1" --before default_reset --after hard_reset --connect-attempts 1 --no-stub chip_id \
    > "$log" 2>&1 || true
  out="$(cat "$log" 2>/dev/null || true)"; rm -f "$log"
  if printf '%s' "$out" | grep -qi "esp32-s3"; then printf 'ESP32-S3'; return; fi
  printf '%s' "$out" | sed -n 's/.*Detecting chip type\.\.\.* *//p' | head -1 | tr -d '\r'
}

pick_port() {
  [ -n "$PORT" ] && { say ">> using port $PORT (given)"; return; }
  local ports=() p chip matches=()
  while IFS= read -r p; do [ -n "$p" ] && ports+=("$p"); done <<< "$(candidate_ports)"
  [ "${#ports[@]}" -gt 0 ] || die "no USB serial device found. Plug the board in and check the cable carries data (some are charge-only)."
  say ">> probing ${#ports[@]} serial port(s)…"
  for p in "${ports[@]}"; do
    if [ ! -r "$p" ] || [ ! -w "$p" ]; then
      warn "   $p — no permission"
      [ "$(uname -s)" = Linux ] && warn "     fix: sudo usermod -aG dialout \$USER   (then log out and back in)"
      continue
    fi
    chip="$(probe_port "$p")"
    case "$chip" in
      *ESP32-S3*) say "   $p → ESP32-S3 ✓"; matches+=("$p") ;;
      "")         say "   $p → no ESP chip answered — skipped" ;;
      *)          say "   $p → $chip — NOT a circle board, skipped" ;;
    esac
  done
  [ "${#matches[@]}" -gt 0 ] || die "found no ESP32-S3. The circle board is esp32s3; the square board is esp32p4 and must NOT be flashed with this image."
  if [ "${#matches[@]}" -gt 1 ]; then
    warn "more than one ESP32-S3 is connected:"; for p in "${matches[@]}"; do warn "  $p"; done
    die "pass --port <one of the above> so the right board is written"
  fi
  PORT="${matches[0]}"
  say ">> board: $PORT"
}

# --- resolve + fetch the firmware -----------------------------------------------------------------
FW_VER=""; FW_URL=""; FW_SHA=""; FW_SIZE=""; FW_FILE=""
resolve_release() {
  local meta; meta="$(mktemp)"
  curl -q -fsSL --retry 2 "${GCS_PUBLIC_BASE_URL%/}/${METADATA_PATH#/}" -o "$meta" \
    || die "cannot read the release manifest (network? bucket?)"
  if [ -n "$WANT_VERSION" ]; then
    FW_VER="$WANT_VERSION"
    FW_URL="${GCS_PUBLIC_BASE_URL%/}/${FIRMWARE_PATH_PREFIX#/}/${FW_VER}.bin"
    FW_SHA=""; FW_SIZE=""
    warn "note: --version bypasses the manifest, which is the only place a sha256 is published."
    warn "      The download can be checked for shape but NOT for authenticity."
  else
    FW_VER="$(json_field "$meta" "$OTA_KEY" version)"
    FW_URL="$(json_field "$meta" "$OTA_KEY" url)"
    FW_SHA="$(json_field "$meta" "$OTA_KEY" sha256)"
    FW_SIZE="$(json_field "$meta" "$OTA_KEY" size)"
    [ -n "$FW_VER" ] && [ -n "$FW_URL" ] || die "manifest has no usable '$OTA_KEY' entry"
  fi
  rm -f "$meta"
  say ">> release: $OTA_KEY $FW_VER"
  say "   $FW_URL"
}

fetch_firmware() {
  local dir got magic
  dir="$CACHE_DIR/firmware/$OTA_KEY"; mkdir -p "$dir"
  FW_FILE="$dir/${FW_VER}.bin"
  if [ -f "$FW_FILE" ] && [ -n "$FW_SHA" ] && [ "$(sha256_of "$FW_FILE")" = "$FW_SHA" ]; then
    say ">> cached: $FW_FILE"
  else
    say ">> downloading…"
    curl -q -fL --retry 2 --progress-bar -o "$FW_FILE.part" "$FW_URL" || { rm -f "$FW_FILE.part"; die "download failed"; }
    mv -f "$FW_FILE.part" "$FW_FILE"
  fi
  if [ -n "$FW_SHA" ]; then
    got="$(sha256_of "$FW_FILE")"
    [ "$got" = "$FW_SHA" ] || { rm -f "$FW_FILE"; die "firmware sha256 mismatch (expected $FW_SHA, got $got) — refusing to flash"; }
    say "   sha256 ✓"
  fi
  if [ -n "$FW_SIZE" ]; then
    got="$(wc -c < "$FW_FILE" | tr -d ' ')"
    [ "$got" = "$FW_SIZE" ] || die "firmware size mismatch (expected $FW_SIZE, got $got)"
  fi
  # An ESP app image starts with magic 0xE9. Cheap shape check that catches an HTML error page saved
  # as a .bin — the failure mode when a bucket path is wrong and the CDN returns 404 HTML with 200.
  magic="$(od -An -tx1 -N1 "$FW_FILE" | tr -d ' \n')"
  [ "$magic" = "e9" ] || die "'$FW_FILE' is not an ESP firmware image (first byte 0x$magic, expected 0xe9)"
  [ -z "$FW_SHA" ] && say "   shape ✓ (unverified: no published sha256 for this version)"
  say "   $(wc -c < "$FW_FILE" | tr -d ' ') bytes"
}

# --- write ----------------------------------------------------------------------------------------
confirm() {
  [ "$ASSUME_YES" -eq 1 ] && return 0
  # Under `curl … | bash` stdin IS the script, so a plain `read` would consume the script or return
  # instantly. Ask the terminal directly; with no terminal, demand --yes rather than assume consent.
  [ -e /dev/tty ] || die "not a terminal — re-run with --yes if this is intentional"
  local reply=""
  printf 'Flash %s %s to %s? [y/N] ' "$OTA_KEY" "$FW_VER" "$PORT" > /dev/tty
  read -r reply < /dev/tty || true
  case "$reply" in y|Y|yes|YES) return 0 ;; *) die "cancelled" ;; esac
}

# The Harness adapter watches USB devices and can keep the board's serial port open. harness flash
# runs this script as a child of the one-shot CLI command, so stopping the background adapter here does
# not interrupt this flasher. It also makes the direct curl script safe on a computer with Harness
# installed. Do not do this for read-only modes.
HARNESS_STOPPED=0

stop_harness_for_flash() {
  command -v harness >/dev/null 2>&1 || return 0
  say ">> stopping Harness to release USB serial ports…"
  # ⚠️ THE FLAG GOES DOWN BEFORE THE STOP, and that order is the point: the desktop app supervises the
  # daemon on a five-second timer and starts anything it finds missing. Stop the daemon without saying
  # why and the app puts it straight back, it reopens the dial, and esptool loses the port mid-write —
  # the flash then fails with "No more data to read from the serial port", which reads like broken
  # hardware. The app reads this file and leaves the daemon alone while it is fresh.
  #
  # A timestamp, not a lock: a script killed with -9 cannot clean up after itself, and a stale flag
  # that switched supervision off for ever would be a worse fault than the one it prevents.
  printf '%s\n' "$(date +%s)" > "$CACHE_DIR/flashing" 2>/dev/null || true
  harness stop >/dev/null || die "could not stop Harness. Run 'harness stop', then retry the flash."
  HARNESS_STOPPED=1
  # ⚠️ ARMED AS A TRAP, NOT AS A LINE AT THE END, because there are several ways out of this script after
  # the daemon is already down: --no-flash exits early, `die` aborts on any failure from here on, and the
  # user can interrupt a two-minute write. Every one of those used to leave Harness stopped — the dial
  # then sits dark and the computer has no idea it exists, which is a worse outcome than never having
  # flashed at all, and it does not look like a flasher problem when someone reports it later.
  trap flash_cleanup EXIT INT TERM
  # Give macOS/Linux a moment to release the serial file descriptor before esptool probes it.
  sleep 1
}

# Everything this script must undo on the way out, in the order it must be undone: let go of the
# board first, then give the daemon its port back.
flash_cleanup() {
  kill_child
  start_harness_after_flash
}

start_harness_after_flash() {
  [ "$HARNESS_STOPPED" -eq 1 ] || return 0
  HARNESS_STOPPED=0   # idempotent: EXIT still fires after an INT that already ran this
  rm -f "$CACHE_DIR/flashing" 2>/dev/null || true
  say ">> starting Harness again…"
  harness start >/dev/null 2>&1 || warn "could not start Harness — run 'harness start' yourself."
}

do_flash() {
  say ""
  say ">> flashing $FW_VER → $PORT"
  # Erase otadata FIRST. Without this a board that has taken an OTA is running from ota_1, and writing
  # ota_0 changes nothing it will ever boot: the flash "succeeds" and the old firmware keeps running.
  # A blank otadata makes the bootloader fall back to ota_0, which is exactly what we just wrote.
  say "   erase otadata ($OTADATA_OFFSET +$OTADATA_SIZE)"
  esp --chip "$CHIP" --port "$PORT" --before default_reset --after no_reset \
      erase_region "$OTADATA_OFFSET" "$OTADATA_SIZE" >/dev/null
  if [ "$ERASE_NVS" -eq 1 ]; then
    warn "   erase NVS ($NVS_OFFSET +$NVS_SIZE) — pairing and saved WiFi will be gone"
    esp --chip "$CHIP" --port "$PORT" --before default_reset --after no_reset \
        erase_region "$NVS_OFFSET" "$NVS_SIZE" >/dev/null
  fi
  say "   write app ($APP_OFFSET)"
  esp --chip "$CHIP" --port "$PORT" -b 460800 --before default_reset --after hard_reset \
      write_flash --flash_mode "$FLASH_MODE" --flash_size "$FLASH_SIZE" --flash_freq "$FLASH_FREQ" \
      "$APP_OFFSET" "$FW_FILE"
  say ">> flashed."
}

# Reopen the port and read the boot banner. ESP-IDF prints `App version: X.Y.Z` from the app
# descriptor before any network exists, so this confirms what is RUNNING, not what we think we sent.
verify_running() {
  [ "$NO_VERIFY" -eq 1 ] && return 0
  command -v stty >/dev/null 2>&1 || return 0
  local log seen; log="$(mktemp)"
  say ">> confirming the running version…"
  case "$(uname -s)" in
    Darwin) stty -f "$PORT" 115200 raw -echo 2>/dev/null || true ;;
    Linux)  stty -F "$PORT" 115200 raw -echo 2>/dev/null || true ;;
  esac
  cat "$PORT" > "$log" 2>/dev/null &
  local pid=$!
  sleep 15
  kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
  # The serial boot stream can contain invalid UTF-8 bytes before the ESP-IDF banner. BSD sed uses
  # the current UTF-8 locale by default and aborts on those bytes, even though the version line is
  # plain ASCII. Parse this one binary log in the C byte locale instead.
  seen="$(LC_ALL=C sed -n 's/.*App version: *//p' "$log" | head -1 | tr -d '\r')"
  rm -f "$log"
  if [ -z "$seen" ]; then
    warn "   could not read a version from the boot log (not fatal — power-cycle and check the screen)"
  elif [ "$seen" = "$FW_VER" ]; then
    say "   running $seen ✓"
  else
    warn "   running $seen but $FW_VER was flashed — the board did not boot what we wrote"
    warn "   (if this repeats, the app may be rolling back; report it with this output)"
  fi
}

# --- run ------------------------------------------------------------------------------------------
# esptool is only needed to TALK to a board; --no-flash is a pure download + verify and must work on
# a machine that has none.
if [ "$NO_FLASH" -eq 0 ]; then
  # Armed BEFORE anything can spawn esptool, and unconditionally.
  #
  # The daemon-restart trap below is armed inside stop_harness_for_flash, which --detect-only skips
  # entirely — so a cancelled detection had no trap at all, and its esptool was reparented to init
  # still holding the port. Three of those were seen stacked on one port at once, each making the
  # next attempt slower. stop_harness_for_flash replaces this with a trap that does both.
  trap kill_child EXIT INT TERM
  [ "$DETECT_ONLY" -eq 1 ] || stop_harness_for_flash
  ensure_esptool
  pick_port
fi
if [ "$DETECT_ONLY" -eq 1 ]; then say ">> detect-only: nothing was written."; exit 0; fi

resolve_release
fetch_firmware
if [ "$NO_FLASH" -eq 1 ]; then say ">> --no-flash: stopping. Image at $FW_FILE"; exit 0; fi

confirm
do_flash
verify_running
say ""
say "Done. $OTA_KEY $FW_VER is on $PORT."
[ "$ERASE_NVS" -eq 1 ] && say "NVS was erased — the device will ask to be set up again."
exit 0
