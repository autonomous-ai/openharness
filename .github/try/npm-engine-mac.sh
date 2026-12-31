#!/bin/bash
# Claude Code installed by npm alone, in a folder only .zshrc puts on the PATH, and Harness started as its app starts it.
# bash npm-engine-mac.sh released|new <folder for the pictures>
set -uo pipefail
side="${1:?}"; out="${2:?}"; mkdir -p "$out"; bad=0; work="$out/.."; tools="$HOME/tools/npm"; bare=/usr/bin:/bin:/usr/sbin:/sbin
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "BAD   $2"; bad=1; fi; }
swiftc -O -o "$work/look" .github/try/look.swift || exit 1
echo "=== this Mac"; sw_vers -productVersion; uname -m; sudo dscl . -create "/Users/$USER" UserShell /bin/zsh; dscl . -read "/Users/$USER" UserShell   # a Mac gives a person zsh
[ ! -e "$HOME/.harness" ]; say $? "Harness was never here"
! which -a claude; say $? "no Claude Code on it"
echo "=== npm alone"
npm install -g --prefix "$tools" --no-audit --no-fund @anthropic-ai/claude-code >"$work/npm.log" 2>&1; say $? "npm installs Claude Code"
printf '\nexport PATH="%s/bin:%s:$PATH"\n' "$tools" "$(dirname "$(which node)")" >>"$HOME/.zshrc"
clean() { env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh TERM=xterm-256color PATH="$bare" "$@"; }
clean zsh -lic 'which -a claude; claude --version' 2>/dev/null | sed "s|$HOME|~|" | tee "$work/found"
[ "$(grep -c '/claude$' "$work/found")" = 1 ] && grep -q '^~/tools/npm/bin/claude$' "$work/found"; say $? "a terminal has that one, and no other"
! clean sh -c 'command -v claude'; say $? "without .zshrc there is none"
echo "=== Harness"
curl -fsSL --retry 2 -o "$work/install.sh" https://cdn.autonomous.ai/harness/cli/install.sh
clean sh "$work/install.sh" --desktop >"$work/install.log" 2>&1; say $? "the released installer, as the app runs it"
clean sh "$work/install.sh" --host >>"$work/install.log" 2>&1; say $? "and its other half"
if [ "$side" = new ]; then cp cli/dist/cli.js cli/dist/notify.mjs "$HOME/.harness/cli/"; say $? "the CLI built from $(git rev-parse --short=10 "$(git log -1 --format=%P)") put in its place"; fi
node="$(cat "$HOME/.harness/runtime/current-node")"; echo "version: $("$node" "$HOME/.harness/cli/cli.js" version)"
# launchd starts it with what it gives an app: its own bare PATH, the launcher's folder before it (harness_cli_runner.dart).
plist="$HOME/Library/LaunchAgents/try.harness.start.plist"; mkdir -p "$(dirname "$plist")"
python3 -I - "$plist" "$node" "$HOME" "$bare" "$work" <<'PY'
import plistlib, sys
to, node, home, bare, work = sys.argv[1:]
plistlib.dump({'Label': 'try.harness.start', 'ProgramArguments': [node, home + '/.harness/cli/cli.js', 'start'], 'RunAtLoad': True, 'AbandonProcessGroup': True,
  'EnvironmentVariables': {'PATH': home + '/.local/bin:' + bare, 'LC_ALL': 'C.UTF-8', 'SHELL': '/bin/zsh'}, 'WorkingDirectory': '/',
  'StandardOutPath': work + '/start.log', 'StandardErrorPath': work + '/start.log'}, open(to, 'wb'))
PY
launchctl bootstrap "gui/$(id -u)" "$plist"; say $? "launchd starts it"
data="$HOME/.harness/cli/data"; for _ in $(seq 60); do ls "$data"/daemon-*.sock >/dev/null 2>&1 && break; sleep 1; done
pid="$(clean "$HOME/.local/bin/harness" status 2>/dev/null | sed -nE 's/.*pid +([0-9]+).*/\1/p' | head -1)"; [ -n "$pid" ] && kill -0 "$pid"; say $? "the daemon runs"
its="$(ps -Eww -o command= -p "$pid" | tr ' ' '\n' | sed -n 's/^PATH=//p' | head -1)"; echo "its PATH: ${its//$HOME/~}"
[ -n "$its" ] && ! grep -q tools/npm <<<"$its"; say $? "npm's folder is not on it"
! env -i PATH="$its" /bin/sh -c 'command -v claude'; say $? "and no claude is found on it"
echo "=== adding a Claude Code account"
(cd cli && exec node ../.github/try/ask.mjs "$work/seen") >"$work/ask.log" 2>&1 & asking=$!
for _ in $(seq 200); do grep -q '^page shown' "$work/ask.log" && break; kill -0 $asking 2>/dev/null || break; sleep .5; done
if grep -q '^page shown' "$work/ask.log"; then
  seen=1
  for i in 1 2 3 4 5; do
    sleep 5
    # From under the address bar down: the page alone.
    screencapture -x -R 0,150,1024,600 "$out/sign-in-$i.png"; "$work/look" words "$out/sign-in-$i.png" 2>/dev/null | cut -d' ' -f3- | grep -v -E '[=@]|://' | cut -c1-70 >"$work/words"
    if grep -qi claude "$work/words" && grep -qiE 'continue with|log ?in|sign ?in|email' "$work/words"; then seen=0; break; fi
  done
  echo "on the page: $(tr '\n' '|' <"$work/words" | cut -c1-500)"; [ "$seen" = 0 ] || echo "note  the browser did not show the sign-in's own words"
fi
touch "$work/seen"; wait $asking; code=$?; cat "$work/ask.log"
if [ "$side" = new ]; then [ "$code" = 0 ]; say $? "it gets as far as Claude's own sign-in page"; [ "${seen:-1}" = 0 ]; say $? "and that page stands in the browser"
else [ "$code" = 4 ]; say $? "red: it says that Claude Code isn't installed"; fi
echo "=== an agent"
clean "$HOME/.local/bin/harness" new claude npm-try >"$work/new.log" 2>&1; code=$?; grep -v -E '://' "$work/new.log" | sed "s|$HOME|~|g" | cut -c1-200; say "$code" "harness new claude"
for _ in $(seq 60); do
  runs="$(for p in $(pgrep -i claude); do lsof -a -p "$p" -d txt -Fn 2>/dev/null; done | grep -m1 "^n.*/tools/npm/")"; [ -n "$runs" ] && break; sleep 1
done
echo "its program: ${runs//$HOME/~}"; [ -n "$runs" ]; say $? "Claude Code from npm's folder runs"
tmux="$(cat "$HOME/.harness/runtime/current-tmux" 2>/dev/null)"; [ -x "$tmux" ] || tmux="$(clean zsh -lic 'whence -p tmux' 2>/dev/null)"
for _ in $(seq 20); do
  pane="$(clean "$tmux" list-panes -a -F '#{pane_id} #{session_name}' | awk '/harness-claude/{print $1; exit}')"
  clean "$tmux" capture-pane -p -t "$pane" 2>/dev/null >"$work/screen"; grep -qiE 'text style|login method|claude code' "$work/screen" && break; sleep 1
done
grep -v -E '://|@' "$work/screen" | sed "s|$HOME|~|g" | cut -c1-140 | grep . | head -30 | tee "$work/pane"
grep -qiE 'claude code|text style|login method' "$work/pane"; say $? "its first screen stands in the pane"
clean "$HOME/.local/bin/harness" status 2>&1 | grep -v -E '://|@' | sed "s|$HOME|~|g" | cut -c1-140 | head -12
grep -rhE '^\S* ?\[engine' "$data"/*.log "$data"/logs/*.log 2>/dev/null | cut -c1-160 | tail -12
launchctl bootout "gui/$(id -u)/try.harness.start" 2>/dev/null; clean "$HOME/.local/bin/harness" stop >/dev/null 2>&1
[ "$bad" = 0 ] && echo "ALL OK ($side)" || { echo "NOT OK ($side)"; tail -5 "$work/install.log" | cut -c1-200; tail -8 "$work/start.log" | grep -v '://' | cut -c1-200; exit 1; }
