#!/usr/bin/env bash
# A night by hand, from the person's own computer: their decisions go to the server over ssh and are learned from there
# (nightly.py), and one line comes back: how often recalling had their call, how often what was trained, and which is used.
# The server keeps their adapter and the numbers. The decisions are removed there when it ends, also when it fails, is
# stopped here or is killed there.
#
#   night.sh root@server:/root/chief/devices/harness-pro/training [decisions.jsonl]
#
# With no file it takes Chief's own, and keeps the line beside it, in night.log: a line a night, and none of their words.
set -euo pipefail
umask 077

stop() { echo "night: $1" >&2; exit 1; }

[[ "${1:-}" == *:/* ]] || stop "say where it learns, such as root@server:/root/chief/devices/harness-pro/training"
server=${1%%:*} folder=${1#*:}
[[ "$folder" =~ ^[A-Za-z0-9._/-]+$ ]] || stop "not a folder this can name on the server: $folder"

decisions=${2:-}
if [ -z "$decisions" ]; then
  shopt -s nullglob
  logs=("${ADAPTER_DATA_DIR:-$HOME/.harness/cli/data}"/chief/*/decisions.jsonl)
  [ "${#logs[@]}" -eq 1 ] || stop "${#logs[@]} logs of decisions on this computer: name the one"
  decisions=${logs[0]}
fi
[ -s "$decisions" ] || stop "no decisions in $decisions"
# The folder Chief keeps for an account is a hash that names nobody: the same one there keeps people apart.
person=$(basename "$(cd "$(dirname "$decisions")" && pwd)" | tr -cd 'a-z0-9')
# Where they live is where this computer is.
zone=$(readlink /etc/localtime | sed 's|.*/zoneinfo/||')

there() { ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 "$server" "cd '$folder' && $1"; }

# Stopped here: what runs there is told to stop, which removes them, and is waited for.
cut_short() {
  trap - EXIT
  there "pkill -TERM -f 'nightly[.]py people/$person ' ; for second in \$(seq 60); do [ -e people/$person/work ] || exit 0; sleep 1; done; rm -rf people/$person/work" ||
    echo "night: the server cannot be reached. If it is still learning it removes the decisions when it ends; else the next night does" >&2
}
trap cut_short EXIT
trap 'exit 130' INT TERM HUP

ended=0
line=$(there "home/venv/bin/python nightly.py people/$person --zone '$zone' ; ended=\$? ; rm -rf people/$person/work ; exit \$ended" < "$decisions") || ended=$?
if [ -n "$line" ]; then
  echo "$line"
  [ -n "${2:-}" ] || echo "$(date +%F) $line" >> "$(dirname "$decisions")/night.log"
fi
# 255 is ssh's own: it may be running there still.
[ "$ended" -eq 255 ] && exit 255
trap - EXIT
exit "$ended"
