#!/bin/sh
# The weekly sign-in pin guard (#5412): the latest Claude Code's and Codex's logins, run with no network, their pages
# through the daemon's own check. The same on a GitHub runner (docker) and on a Mac (podman): builds the image, runs
# the check, copies its result out, and leaves no container, image or temporary folder behind.
#
#   run.sh <docker|podman> <checkout> <out folder> <Claude Code version> <Codex version>
#
# <out folder>, made when missing, gets result.json (cli/scripts/sign-in-pins.ts). The versions are plain X.Y.Z.
# Exit: the container's status; 2 on a usage error.
set -eu

usage() {
  echo "usage: run.sh <docker|podman> <checkout> <out folder> <Claude Code version> <Codex version>" >&2
  exit 2
}

[ "$#" -eq 5 ] || usage
engine=$1
case "$engine" in docker | podman) ;; *) usage ;; esac
[ -d "$2" ] || usage
for version in "$4" "$5"; do
  # A build argument and a package name: digits and dots alone, the whole value (grep alone reads it a line at a time).
  case "$version" in '' | *[!0-9.]*) usage ;; esac
  echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || usage
done
mkdir -p "$3"
checkout=$(cd "$2" && pwd)
out=$(cd "$3" && pwd)

name="sign-in-pins-$$"
context=$(mktemp -d)

trap '"$engine" rm -f "$name" >/dev/null 2>&1 || true; "$engine" rmi -f "$name" >/dev/null 2>&1 || true; rm -rf "${context:?}"' EXIT
trap 'exit 1' INT TERM HUP

cp "$checkout/cli/e2e/signInPins/Containerfile" "$checkout/cli/package.json" "$checkout/cli/package-lock.json" "$context/"

# --no-cache: the versions given are installed anew, never a cached layer's.
"$engine" build --no-cache --build-arg "CLAUDE_VERSION=$4" --build-arg "CODEX_VERSION=$5" -t "$name" \
  -f "$context/Containerfile" "$context"

# --network none: the logins reach nothing; the build above was the only step with network. The checkout is mounted
# read-only, no variable of the runner's goes in (no token: `run` passes only what -e names, and none is named), and
# only result.json comes out.
status=0
"$engine" run --name "$name" --network none -v "$checkout:/repo:ro" "$name" || status=$?
"$engine" cp "$name:/out/result.json" "$out/result.json" || true
exit "$status"
