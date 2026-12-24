#!/usr/bin/env bash
# Clones one submodule of a checkout on a CI runner (`bash scripts/submodule-bounded.sh FOLDER SUBMODULE`) at the commit
# FOLDER pins, riding out a short refusal by GitHub.
#
# GitHub answered 403 to the clone of ESP-IDF's cJSON, git tried again at once and got another, and a CLI shard failed
# before any test ran (run 51465118718, #6078). So it is tried up to four times with a wait that doubles between them,
# each cut off after 20 seconds where a healthy one takes a few: 35 seconds of waiting, and 2 minutes 35 at the very
# most. The CLI shards that need it took up to 8 of their 10 minutes in that run, so it cannot wait longer.
set -uo pipefail

usage() {
  echo "usage: submodule-bounded.sh FOLDER SUBMODULE" >&2
  exit 2
}
[ "$#" -eq 2 ] && [ -n "$1" ] && [ -n "$2" ] || usage
folder=$1
submodule=$2
# The pinned commit, from FOLDER's own. A path that is no submodule is refused here, before anything is removed.
entry=$(git -C "$folder" ls-tree HEAD -- "$submodule") || usage
[[ $entry =~ ^160000\ commit\ ([0-9a-f]{40})$'\t'(.*)$ ]] && [ "${BASH_REMATCH[2]}" = "$submodule" ] || usage
pinned=${BASH_REMATCH[1]}
git_dir=$(git -C "$folder" rev-parse --absolute-git-dir) || exit 1

ATTEMPTS=4
ATTEMPT_S=20
attempt=1
wait_s=5
# A cut-off git that ignores the TERM is killed 10 seconds later.
until timeout -k 10 "$ATTEMPT_S" git -C "$folder" submodule update --init --depth 1 -- "$submodule"; do
  code=$?
  # 124: the TERM ended it; 137: it needed the KILL.
  if [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
    why="timed out after ${ATTEMPT_S}s"
  else
    why="failed (exit $code)"
  fi
  if [ "$attempt" -ge "$ATTEMPTS" ]; then
    echo "::error title=submodule::$submodule could not be cloned after $ATTEMPTS attempts, the last $why: no test ran"
    exit 1
  fi
  # From nothing: one cut off with the commit checked out and files missing would read as done.
  if ! rm -rf "${folder:?}/$submodule" "$git_dir/modules/$submodule"; then
    echo "::error title=submodule::$submodule: attempt $attempt of $ATTEMPTS $why and could not be removed"
    exit 1
  fi
  echo "::warning title=submodule::$submodule: attempt $attempt of $ATTEMPTS $why; trying again in ${wait_s}s"
  sleep "$wait_s"
  attempt=$((attempt + 1))
  wait_s=$((wait_s * 2))
done

# git checks the pinned commit out itself; this says so of what is there, whatever the attempts before it left.
got=$(git -C "$folder/$submodule" rev-parse HEAD)
if [ "$got" != "$pinned" ]; then
  echo "::error title=submodule::$submodule is at ${got:-no commit}, not at the pinned $pinned"
  exit 1
fi
if ! git -C "$folder/$submodule" diff --quiet HEAD; then
  echo "::error title=submodule::$submodule does not hold the files of the pinned $pinned"
  exit 1
fi
