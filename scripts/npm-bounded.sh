#!/usr/bin/env bash
# Runs npm in FOLDER on a CI runner (`bash scripts/npm-bounded.sh FOLDER SECONDS ci --no-audit --no-fund`), each attempt
# cut off after SECONDS, up to three attempts.
#
# The backend's install hung 29 minutes on one CLI end-to-end shard (run 47017827062, "added 286 packages in 29m")
# where it takes about 15 seconds, and the shard was cancelled at its 45-minute limit. npm's own deadline is per request
# (five minutes, then retries), none for the install. Each attempt starts without node_modules, so one after a cut-off
# `npm install` does not build on its half-written tree (`npm ci` removes it anyway).
set -uo pipefail

# An empty FOLDER would leave `cd` where it is and remove the caller's node_modules; a SECONDS of 0 or with a unit
# would leave npm unbounded or the log wrong.
if [ "$#" -lt 3 ] || [ -z "$1" ] || ! [[ $2 =~ ^[1-9][0-9]*$ ]]; then
  echo "usage: npm-bounded.sh FOLDER SECONDS NPM-ARGUMENTS..." >&2
  exit 2
fi
cd "$1" || exit 2
name=${PWD##*/}
seconds=$2
shift 2
what="npm $1"
ATTEMPTS=3

for attempt in $(seq "$ATTEMPTS"); do
  rm -rf node_modules
  # A cut-off npm that ignores the TERM is killed 10 seconds later.
  timeout -k 10 "$seconds" npm "$@"
  code=$?
  [ "$code" -eq 0 ] && exit 0
  # 124: the TERM ended it; 137: it needed the KILL.
  if [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
    why="timed out after ${seconds}s"
  else
    why="failed (exit $code)"
  fi
  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    echo "::warning title=$what::$what in $name: attempt $attempt of $ATTEMPTS $why; trying again"
  fi
done
echo "::error title=$what::$what in $name failed after $ATTEMPTS attempts, the last $why"
exit 1
