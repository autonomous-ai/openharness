#!/bin/sh
# A phone's kept pictures on Linux with real Claude Code and Codex, in containers with no network (keptPictures.e2e.ts).
# The same with docker and podman: builds the image once, runs the proof split over <shards> containers side by side
# (each takes every <shards>th run), copies each one's results out, and leaves no container, image or temporary folder.
#
#   run.sh <docker|podman> <checkout> <bundle folder> <out folder> [shards, 1-4, default 4]
#
# <bundle folder> holds cli.js and notify.mjs, as `BUNDLE_OUT_DIR=<folder> node build-bundle.mjs` writes them, from a
# checkout whose KEEPS_ON has linux. <out folder>, made when missing, gets for each container shard-<n>.log, its own
# output as it comes, with every temporary path (/tmp, /full) taken out (kept when the run is stopped; tail it to
# follow), and shard-<n>/: vitest's result.json and, by engine,
# evidence.log, runs.jsonl (one line a run) and summary.json. KEPT_ROWS=1,3 runs only those
# rows, KEPT_RUNS=1 at most one run of each. KEPT_DEBUG=1 also keeps, in debug/ by engine: each failed run's pane and its
# ask's texts, row 9's pane after each Escape, the reads row 25 saw, and each computer's daemon log, with every kept and
# temporary path (test homes, data folders) taken out. They hold the engines' screens and the probe's made-up words.
# Exit: 0 when every container's proof passed, else 1; 2 on a usage error.
set -eu

usage() {
  echo "usage: run.sh <docker|podman> <checkout> <bundle folder> <out folder> [shards, 1-4]" >&2
  exit 2
}

[ "$#" -eq 4 ] || [ "$#" -eq 5 ] || usage
engine=$1
case "$engine" in docker | podman) ;; *) usage ;; esac
shards=${5:-4}
case "$shards" in 1 | 2 | 3 | 4) ;; *) usage ;; esac
for folder in "$2" "$3"; do [ -d "$folder" ] || usage; done
mkdir -p "$4"
checkout=$(cd "$2" && pwd)
bundle=$(cd "$3" && pwd)
out=$(cd "$4" && pwd)
[ -f "$bundle/cli.js" ] || usage

# One name for this run's image, and its containers after it, so the clean-up removes them and nothing else.
name="kept-pictures-$$"
containers=""
i=1
while [ "$i" -le "$shards" ]; do containers="$containers $name-$i"; i=$((i + 1)); done
context=$(mktemp -d)

# shellcheck disable=SC2086 # the containers' names, each one word
trap '"$engine" rm -f $containers >/dev/null 2>&1 || true; "$engine" rmi -f "$name" >/dev/null 2>&1 || true; rm -rf "${context:?}"' EXIT
trap 'exit 1' INT TERM HUP

# A small context: the image needs only these four files; the checkout's cli/ is mounted at run time.
cp "$checkout/cli/e2e/keptPictures/Containerfile" "$checkout/cli/e2e/keptPictures/kept-slow-line" "$checkout/cli/package.json" \
  "$checkout/cli/package-lock.json" "$context/"

# --no-cache: every layer built anew, the packages as the Containerfile pins them.
"$engine" build --no-cache -t "$name" -f "$context/Containerfile" "$context"

# A container's output with its temporary paths taken out, line by line as it comes: the engines name their throwaway
# homes in their warnings (Codex's CODEX_HOME).
scrub() {
  awk '{ gsub("/(tmp|full)/[^[:space:]\"\047)]*", "<tmp>"); print; fflush() }'
}

# --network none: the engines reach only the stand-in models on 127.0.0.1; the build above was the only step with
# network. NET_ADMIN: the slow line on loopback (row 19). /full: a small disk of its own, to fill (row 24). Read-only
# mounts of the checkout's cli/ and the one file beside it the harness reads, nothing else of the checkout; the results
# copied out after (no bind mount to write through, so no uid mismatch on either engine).
i=1
pids=""
while [ "$i" -le "$shards" ]; do
  "$engine" run --name "$name-$i" --network none --cap-add NET_ADMIN \
    --tmpfs /full:rw,size=96m,mode=1777 \
    -e KEPT_SHARD="$i/$shards" -e KEPT_ROWS="${KEPT_ROWS:-}" -e KEPT_RUNS="${KEPT_RUNS:-}" -e KEPT_DEBUG="${KEPT_DEBUG:-}" \
    -v "$checkout/cli:/repo/cli:ro" \
    -v "$checkout/devices/harness-device/firmware/version.txt:/repo/devices/harness-device/firmware/version.txt:ro" \
    -v "$bundle:/bundle:ro" "$name" 2>&1 | scrub > "$out/shard-$i.log" &
  pids="$pids $!"
  i=$((i + 1))
done

status=0
for pid in $pids; do wait "$pid" || status=1; done
i=1
while [ "$i" -le "$shards" ]; do
  # Each pipe's status is its scrub's: the container's own is read from it.
  [ "$("$engine" inspect -f '{{.State.ExitCode}}' "$name-$i" 2>/dev/null)" = 0 ] || status=1
  mkdir -p "$out/shard-$i"
  "$engine" cp "$name-$i:/out/." "$out/shard-$i/" || status=1
  i=$((i + 1))
done
exit "$status"
