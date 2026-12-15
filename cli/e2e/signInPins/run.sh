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
context=""
copied=""

# Set before anything is made. A folder the container's archive left with no permissions is opened first, so it goes.
trap '"$engine" rm -f "$name" >/dev/null 2>&1 || true; "$engine" rmi -f "$name" >/dev/null 2>&1 || true; [ -z "$copied" ] || chmod -R u+rwx "$copied" 2>/dev/null; rm -rf ${context:+"$context"} ${copied:+"$copied"}' EXIT
trap 'exit 1' INT TERM HUP
context=$(mktemp -d)
copied=$(mktemp -d)

# No last run's result stands for this one, whatever fails below.
rm -rf "$out/result.json"

cp "$checkout/cli/e2e/signInPins/Containerfile" "$checkout/cli/package.json" "$checkout/cli/package-lock.json" "$context/"

# --no-cache: the versions given are installed anew, never a cached layer's.
"$engine" build --no-cache --build-arg "CLAUDE_VERSION=$4" --build-arg "CODEX_VERSION=$5" -t "$name" \
  -f "$context/Containerfile" "$context"

# --network none: the logins reach nothing; the build above was the only step with network. The checkout is mounted
# read-only, no variable of the runner's goes in (no token: `run` passes only what -e names, and none is named), no
# capability, no privilege gained, bounded processes and memory. What the container prints is the packages' too: on
# GitHub it can name no workflow command (::stop-commands:: with a token it cannot know, as it is made here after the
# build). Not --read-only: /out must be on the container's own layer for the copy below.
status=0
stop=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
[ "${#stop}" -eq 32 ] || { echo "run.sh: no stop-commands token" >&2; exit 1; }
echo "::stop-commands::$stop"
# Its stderr into its stdout: one ordered stream, so no line of it can come after the token that resumes commands.
"$engine" run --name "$name" --network none --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 \
  --memory 2g -v "$checkout:/repo:ro" "$name" 2>&1 || status=$?
# On a line of its own, whatever the container's last line ended with.
printf '\n::%s::\n' "$stop"
# Only result.json comes out, and only as a small regular file: the container controls what /out holds (a link comes
# out as a link, to be read through here). It comes as an archive cut at 128 KiB, so no size of it fills this disk. The
# copy's and the archive's own words are not printed: the container names what is in it, after the resume token.
if "$engine" cp "$name:/out/result.json" - 2>/dev/null | head -c 131072 | tar -xf - -C "$copied" 2>/dev/null \
  && [ -f "$copied/result.json" ] && [ ! -L "$copied/result.json" ] \
  && [ "$(wc -c < "$copied/result.json")" -le 65536 ]; then
  mv "$copied/result.json" "$out/result.json"
else
  echo "run.sh: no result.json came out (none, not a small regular file, or not copied)" >&2
fi
exit "$status"
