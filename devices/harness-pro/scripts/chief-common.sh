# What chief-try.sh and chief-leave.sh share: this Mac's Harness, and the one Harness Pro on its cable. Sourced, never run.
# macOS's bash 3.2.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
FIRMWARE="$ROOT/devices/harness-pro/firmware"
CLI_DIR="${ADAPTER_CLI_DIR:-$HOME/.harness/cli}"
LAUNCHER="${HARNESS_BIN_DIR:-$HOME/.local/bin}/harness"
# While this is fresh, the desktop app starts no daemon it finds missing (desktop/lib/core/serial_port_lease.dart).
FLAG="${HARNESS_FLASHER_CACHE:-$HOME/.harness/flasher}/flashing"
# The Pro chief-try.sh wrote, by its MAC: one whose test image cannot greet Harness is still known by it.
TRIED="$HOME/.harness/chief-pro"

say() { printf '%s\n' "$*"; }
refuse() { printf 'refused: %s\n' "$*" >&2; REFUSED=1; }
stop_if_refused() { [ "${REFUSED:-0}" -eq 0 ] || { say "Nothing was changed." >&2; exit 1; }; }
usage() { sed -n '2,/^set /p' "$0" | sed -n 's/^# \{0,1\}//p' >&2; exit 64; }
hold_daemon() { mkdir -p "$(dirname "$FLAG")" && date +%s > "$FLAG"; }

check_harness() {
    [ "$(uname -s)" = Darwin ] || refuse "this is for a Mac"
    [ -x "$LAUNCHER" ] && [ -f "$CLI_DIR/cli.js" ] || refuse "Harness is not installed here: harness.autonomous.ai"
    # launchd starts it with an environment of its own, and again whenever it stops.
    [ ! -f "$HOME/Library/LaunchAgents/ai.autonomous.harness.harnessd.plist" ] || refuse "Harness runs as a service here: harness service uninstall, then harness start"
    stop_if_refused
}

# The one Harness Pro Harness reads on this Mac's cable: PRO_MAC and PRO_VERSION, both empty when there is none.
find_pro() {
    local machine rows
    machine="$("$LAUNCHER" auth status --json 2>/dev/null | python3 -I -c 'import json, sys; print(json.load(sys.stdin).get("machineId") or "")' 2>/dev/null)"
    [ -n "$machine" ] || { refuse "Harness is not signed in on this Mac: harness login"; return; }
    rows="$("$LAUNCHER" hardware list --json 2>/dev/null | python3 -I -c '
import json, sys
for host in json.load(sys.stdin)["hosts"]:
    status = host.get("status") or {}
    for device in (status.get("devices") or [status]) if host["machineId"] == sys.argv[1] else []:
        if device.get("attached") and device.get("board") == "pro": print(device["mac"].lower(), device["fw"])' "$machine" 2>/dev/null)"
    [ "$(printf '%s\n' "$rows" | wc -l)" -eq 1 ] || { refuse "two Harness Pros are plugged in: leave one"; return; }
    read -r PRO_MAC PRO_VERSION <<<"$rows"
}

# newer A B: whether version A is above B.
newer() { python3 -I -c 'import sys; a, b = ([int(n) for n in v.split(".")] for v in sys.argv[1:]); sys.exit(not a > b)' "$1" "$2" 2>/dev/null; }

# Whether FILE is an app for a Harness Pro, by its own header: the chip, the product, a plain X.Y.Z version, IMAGE_VERSION.
# The Pro checks it again once it has it, and holds it to the version it was offered as.
read_image() {
    [ -f "$1" ] || { refuse "no such file: $1"; return; }
    IMAGE_VERSION="$(python3 -I -c '
import re, sys
head = open(sys.argv[1], "rb").read(0x70)
text = lambda at: head[at:at + 32].split(b"\0")[0].decode("ascii", "replace")
is_app = head[:1] == b"\xe9" and head[12:14] == b"\x12\0" and head[0x20:0x24] == b"\x32\x54\xcd\xab" and text(0x50) == "harness_pro"
print(text(0x30) if is_app and re.fullmatch(r"\d+\.\d+\.\d+", text(0x30)) else "")' "$1")"
    [ -n "$IMAGE_VERSION" ] || refuse "$(basename "$1") is no Harness Pro update"
}
