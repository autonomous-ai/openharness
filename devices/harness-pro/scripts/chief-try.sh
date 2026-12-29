#!/usr/bin/env bash
# Try Chief on your own Mac and Harness Pro, from a checkout of dee/harness-pro-chief.
#
#   devices/harness-pro/scripts/chief-try.sh --firmware harness_pro.bin
#   devices/harness-pro/scripts/chief-try.sh --cli-only      the Pro has Chief's firmware already
#
# Everything is checked first: what is missing is said in a line, and nothing is changed. Then this checkout's Harness is
# built and put in place of yours, and it updates the Pro over the cable, as it does with a release: the Pro checks the
# image, and goes back by itself if it does not run well. Your agents keep running: only Harness's own process starts
# again, twice. chief-leave.sh puts your released Harness and firmware back.
set -uo pipefail
. "$(dirname "$0")/chief-common.sh"

IMAGE=""; CLI_ONLY=0
case "${1:-}" in
    --firmware) [ $# -eq 2 ] || usage; IMAGE="$2" ;;
    --cli-only) [ $# -eq 1 ] || usage; CLI_ONLY=1 ;;
    *) usage ;;
esac

check_key() {
    local file="$HOME/.config/harness/pro-relay.key"
    [ -f "$file" ] && [ ! -L "$file" ] || { refuse "you have no ~/.config/harness/pro-relay.key: ask for one of your own, never use another tester's"; return; }
    [ "$(stat -f '%Lp %u' "$file")" = "600 $(id -u)" ] || { refuse "others can read your key: chmod 600 ~/.config/harness/pro-relay.key"; return; }
    python3 -I -c '
import json, sys
f = json.load(open(sys.argv[1]))
sys.exit(not (isinstance(f["key"], str) and len(f["key"]) > 20 and f["url"].startswith("https://")))' "$file" 2>/dev/null \
        || refuse "your key file does not read {\"key\":\"...\",\"url\":\"https://...\"}"
}

check_firmware() {
    read_image "$IMAGE"
    [ -n "${IMAGE_VERSION:-}" ] || return
    LC_ALL=C grep -qa 'chief\.say' "$IMAGE" || refuse "$(basename "$IMAGE") has no Chief of this version"
    [ -n "${PRO_MAC:-}" ] || { refuse "Harness sees no Harness Pro: plug it into this Mac"; return; }
    [ "$PRO_VERSION" = "$IMAGE_VERSION" ] || newer "$IMAGE_VERSION" "$PRO_VERSION" || refuse "your Pro runs $PRO_VERSION, which $IMAGE_VERSION would not replace"
}

# The image as a release of its own, on 127.0.0.1 alone: MANIFEST_URL.
serve_image() {
    python3 -I - "$IMAGE" "$IMAGE_VERSION" > "$WORK/port" 2>/dev/null <<'PY' &
import hashlib, http.server, json, sys
image = open(sys.argv[1], "rb").read()
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        entry = {"version": sys.argv[2], "url": "http://127.0.0.1:%d/app.bin" % self.server.server_port,
                 "sha256": hashlib.sha256(image).hexdigest(), "size": len(image)}
        body = {"/metadata.json": json.dumps({"harness-pro": entry}).encode(), "/app.bin": image}.get(path)
        self.send_response(200 if body else 404)
        self.send_header("Content-Length", str(len(body or b"")))
        self.end_headers()
        self.wfile.write(body or b"")
    def log_message(self, *_): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
print(server.server_port, flush=True)
server.serve_forever()
PY
    SERVER=$!
    local port tries=0
    until port="$(cat "$WORK/port")" && [ -n "$port" ]; do
        tries=$((tries + 1)); [ "$tries" -le 50 ] || return 1
        sleep 0.1
    done
    MANIFEST_URL="http://127.0.0.1:$port/metadata.json"
}

# Which firmware the Pro last greeted this Mac with, since the log was opened.
greeted() { sed -n 's/.*cable: dial .* on fw \([^ ]*\) proto .* board pro.*/\1/p' "$WORK/log" | tail -n 1; }

check_harness
[ -f "$ROOT/cli/src/chief/host.ts" ] || refuse "this checkout has no Chief: git checkout dee/harness-pro-chief"
command -v claude >/dev/null 2>&1 && claude --version >/dev/null 2>&1 || refuse "Claude Code is not installed: claude.com/claude-code"
xcode-select -p >/dev/null 2>&1 || refuse "Apple's command line tools are not installed: xcode-select --install"
command -v npm >/dev/null 2>&1 || refuse "npm is not installed: nodejs.org"
stop_if_refused
check_key
find_pro
[ "$CLI_ONLY" -eq 1 ] || check_firmware
stop_if_refused

WORK="$(mktemp -d)"; SERVER=""; TAIL=""
# However it ends, Harness is left running, on no address of this script's.
finish() {
    local code=$?
    trap - EXIT
    [ -z "$SERVER$TAIL" ] || kill $SERVER $TAIL 2>/dev/null
    rm -rf "$FLAG" "$WORK"
    [ -z "$SERVER" ] || env -u CABLE_FW_MANIFEST_URL "$LAUNCHER" start --restart >/dev/null 2>&1 || say "Harness did not start: harness start" >&2
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

update=0
[ "$CLI_ONLY" -eq 1 ] || [ "$PRO_VERSION" = "$IMAGE_VERSION" ] || update=1
if [ "$update" -eq 1 ]; then
    serve_image || { say "The image could not be served on this Mac. Nothing was changed." >&2; exit 1; }
    export CABLE_FW_MANIFEST_URL="$MANIFEST_URL"
    (umask 077; printf '%s\n' "$PRO_MAC" > "$TRIED")
    tail -n 0 -F "${ADAPTER_DATA_DIR:-$CLI_DIR/data}/harness.log" > "$WORK/log" 2>/dev/null &
    TAIL=$!
fi
[ "$update" -eq 0 ] || say ">> your Pro goes from $PRO_VERSION to $IMAGE_VERSION, and takes no 0.1 update after that: 0.2.0, the release with Chief, or chief-leave.sh."
hold_daemon
bash "$ROOT/cli/scripts/install-cli.sh" || { say "This Harness was not installed: the reason is above." >&2; exit 1; }
rm -f "$FLAG"

if [ "$update" -eq 1 ]; then
    say ">> updating your Pro to $IMAGE_VERSION: about three minutes. Leave it plugged in."
    waited=0
    until [ "$(greeted)" = "$IMAGE_VERSION" ]; do
        [ "$waited" -lt 600 ] || { say "Your Pro did not take $IMAGE_VERSION in ten minutes, and keeps what it had: $(grep -o 'cable: .*firmware.*' "$WORK/log" | tail -n 1)" >&2; exit 1; }
        sleep 2; waited=$((waited + 2))
    done
    # It keeps an image once it ran a minute with Harness on the cable (fw_update.c), and goes back if it could not.
    say ">> your Pro is trying it: one more minute."
    sleep 75
    [ "$(greeted)" = "$IMAGE_VERSION" ] || { say "Your Pro went back to $(greeted): $IMAGE_VERSION did not run well on it." >&2; exit 1; }
fi
say "Chief is on. Touch the light and talk. To go back: devices/harness-pro/scripts/chief-leave.sh"
