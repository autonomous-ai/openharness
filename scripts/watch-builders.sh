#!/usr/bin/env bash
# How the leader of a team tab (docs/joining.md) follows its builders, and its PM while work waits on it: `harness
# watch` on each, ending at the first change the leader must act on: a teammate that needs the person (a dialog, a
# sign-in, a usage limit), is held, stopped or failed, or whose watch ended. Prints "<teammate>\t<the watch JSON line>",
# the teammate as it was given.
# Each teammate's first line (how it stands now) is skipped: the leader reads that with `harness show` when it starts
# this, so a dialog it already told the user about does not fire again at once.
# Usage: bash scripts/watch-builders.sh <builder>[@<machine>]...
#   @<machine>: the teammate's machine as `harness send` lists it, for one on another machine: `harness watch` looks
#   only on this one without it.
set -u
[ "$#" -gt 0 ] || { echo "usage: watch-builders.sh <builder>[@<machine>]..." >&2; exit 2; }

# Fail here rather than print an empty line the leader would read as a teammate's change.
dir="$(mktemp -d)" || exit 1
fifo="$dir/events"
mkfifo "$fifo" || { rmdir "$dir"; exit 1; }
set -m # each follower runs in its own process group, so one kill ends its whole pipeline
pids=()
cleanup() {
  exec 2>/dev/null # the shell's "Terminated" notice for each follower is noise
  # A signal lands during `IFS= read` below, so this runs with IFS empty: only a quoted "${pids[@]}" still splits.
  # The count first: bash 3.2 calls an empty array unbound under set -u.
  [ "${#pids[@]}" -eq 0 ] || for p in "${pids[@]}"; do kill -- "-$p" 2>/dev/null; done
  rm -f "$fifo" && rmdir "$dir"
}
trap cleanup EXIT

follow() { # <builder> [<machine>]
  if [ "$#" -gt 1 ]; then harness watch --machine "$2" "$1" --json; else harness watch "$1" --json; fi
}

for arg in "$@"; do
  {
    if [ "${arg%%@*}" = "$arg" ]; then follow "$arg"; else follow "${arg%%@*}" "${arg#*@}"; fi |
      # The event is the line's first key: anchored there, a teammate's own words that quote one never match.
      awk -v n="$arg" 'NR > 1 && /^\{"event":"(needs_person|held|stopped|failed)"/ { print n "\t" $0; fflush() }'
    # The watch ended (its teammate is gone or this machine lost it): say so, so the leader looks.
    printf '%s\t{"event":"watch_ended"}\n' "$arg"
  } > "$fifo" &
  pids+=("$!")
done

IFS= read -r line < "$fifo"
printf '%s\n' "$line"
