#!/usr/bin/env bash
# Runs `npm ci` in FOLDER on a CI runner (`bash scripts/npm-ci.sh FOLDER SECONDS`), each attempt cut off after SECONDS,
# up to three attempts.
#
# The backend's install hung 29 minutes on one CLI end-to-end shard (run 47017827062, "added 286 packages in 29m")
# where it takes about 15 seconds, and the shard was cancelled at its 45-minute limit. npm's own deadline is per request
# (five minutes, then retries), none for the install. `npm ci` removes node_modules first, so an attempt after a cut-off
# one starts clean.
set -uo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: npm-ci.sh FOLDER SECONDS" >&2
  exit 2
fi
cd "$1" || exit 2
name=${PWD##*/}
seconds=$2
ATTEMPTS=3

for attempt in $(seq "$ATTEMPTS"); do
  # A cut-off npm that ignores the TERM is killed 10 seconds later.
  timeout -k 10 "$seconds" npm ci --no-audit --no-fund
  code=$?
  [ "$code" -eq 0 ] && exit 0
  if [ "$code" -eq 124 ]; then
    why="timed out after ${seconds}s"
  else
    why="failed (exit $code)"
  fi
  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    echo "::warning title=npm ci::npm ci in $name: attempt $attempt of $ATTEMPTS $why; trying again"
  fi
done
echo "::error title=npm ci::npm ci in $name failed after $ATTEMPTS attempts, the last $why"
exit 1
