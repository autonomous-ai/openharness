#!/bin/sh
# Real Codex against a CLI bundle's Codex plugin, in a container with no network (codexHookTrust.e2e.ts). The same on a
# GitHub runner (docker) and on a Mac (podman): builds the image, runs the check, copies its results out, and leaves no
# container, image or temporary folder behind.
#
#   run.sh <docker|podman> <checkout> <bundle folder> <out folder>
#
# <bundle folder> holds cli.js, notify.mjs and inbox.mjs, as `BUNDLE_OUT_DIR=<folder> node build-bundle.mjs` writes
# them. <out folder>, made when missing, gets result.json (vitest's JSON reporter) and one folder per Codex install with its evidence.
# Exit: the container's (vitest's) status; 2 on a usage error.
set -eu

usage() {
  echo "usage: run.sh <docker|podman> <checkout> <bundle folder> <out folder>" >&2
  exit 2
}

[ "$#" -eq 4 ] || usage
engine=$1
case "$engine" in docker | podman) ;; *) usage ;; esac
for folder in "$2" "$3"; do [ -d "$folder" ] || usage; done
# The out folder is made when missing: the workflow names one under the runner's temp folder.
mkdir -p "$4"
checkout=$(cd "$2" && pwd)
bundle=$(cd "$3" && pwd)
out=$(cd "$4" && pwd)
[ -f "$bundle/cli.js" ] || usage

# One name for this run's image and container, so the clean-up removes them and nothing else.
name="codex-hook-trust-$$"
context=$(mktemp -d)

trap '"$engine" rm -f "$name" >/dev/null 2>&1 || true; "$engine" rmi -f "$name" >/dev/null 2>&1 || true; rm -rf "${context:?}"' EXIT
trap 'exit 1' INT TERM HUP

# A small context: Podman on a Mac sends the whole context into its machine, and the image needs only these three
# files. The checkout itself is mounted at run time.
cp "$checkout/cli/e2e/codexHookTrust/Containerfile" "$checkout/cli/package.json" "$checkout/cli/package-lock.json" "$context/"

# --no-cache: `@openai/codex@latest` is read anew at each run, never a cached layer's older Codex.
"$engine" build --no-cache -t "$name" -f "$context/Containerfile" "$context"

# --network none: Codex reaches only the stub model on 127.0.0.1; the image build above was the only step with network.
# Read-only mounts, and the results copied out after (no bind mount to write through, so no uid mismatch on either
# engine).
status=0
"$engine" run --name "$name" --network none \
  -v "$checkout:/repo:ro" -v "$bundle:/bundle:ro" "$name" || status=$?
"$engine" cp "$name:/out/." "$out/"
exit "$status"
