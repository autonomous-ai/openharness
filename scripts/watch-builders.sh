#!/usr/bin/env bash
# How the leader of a team tab (docs/joining.md) follows its builders: `harness watch` on each, ending at the first
# change the leader must act on: a teammate that needs the person (a dialog, a sign-in, a usage limit), is held,
# stopped or failed, or whose watch ended. Prints "<teammate>\t<the watch JSON line>", the teammate as it was given.
# Each teammate's first line (how it stands now) is skipped: the leader reads that with `harness show` when it starts
# this, so a dialog it already told the user about does not fire again at once. A name Harness refuses is named on
# stderr ("<teammate>: watch refused: <error>: <detail>") and the others are still followed; once every watch was
# refused, it exits 1 with nothing on stdout.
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

# Each follower writes "event\t<teammate>\t<line>" for a change, and ends with that line for watch_ended or with
# "refused\t<words>" when Harness refused the watch. The watch's exit code follows its last line, so awk alone tells a
# refused watch (one {"error":…,"detail":…} line, or none, and a non-zero exit) from one that started and ended.
# The event is the line's first key: anchored there, a teammate's own words that quote one never match.
for arg in "$@"; do
  { # one job, so its pid is its process group
    {
      if [ "${arg%%@*}" = "$arg" ]; then follow "$arg"; else follow "${arg%%@*}" "${arg#*@}"; fi
      printf '\nexit\t%s\n' "$?" # on a line of its own even when the watch did not end its last one
    } | awk -v n="$arg" '
      function field(s, key,   i, c, v) { # a JSON string field, its escapes undone (\n and the like read as a space)
        i = index(s, "\"" key "\":\"")
        if (!i) return ""
        s = substr(s, i + length(key) + 4)
        while (s != "" && (c = substr(s, 1, 1)) != "\"") {
          if (c == "\\") { s = substr(s, 2); c = substr(s, 1, 1); if (c ~ /[bfnrt]/) c = " " }
          v = v c
          s = substr(s, 2)
        }
        return v
      }
      /^$/ { next }
      /^exit\t/ { code = substr($0, 6) + 0; next }
      { lines++ }
      lines == 1 && /^\{"error":/ { error = field($0, "error") ": " field($0, "detail"); next }
      lines > 1 && /^\{"event":"(needs_person|held|stopped|failed)"/ { print "event\t" n "\t" $0; fflush() }
      END {
        if (code != 0 && (lines == 0 || (lines == 1 && error != "")))
          print "refused\t" n ": watch refused: " (error != "" ? error : "exit " code)
        else print "event\t" n "\t{\"event\":\"watch_ended\"}" # its teammate is gone or this machine lost it
      }'
  } > "$fifo" &
  pids+=("$!")
done

# Read again at each end of input: a follower that opens the fifo after the others closed it is still heard, and
# nothing is lost, since a reader sees the end only once the fifo is empty.
refused=0
while :; do
  while IFS= read -r line; do
    case "$line" in
      event$'\t'*) printf '%s\n' "${line#event?}"; exit 0 ;;
      refused$'\t'*)
        printf '%s\n' "${line#refused?}" >&2
        refused=$((refused + 1))
        [ "$refused" -lt "$#" ] || exit 1 ;;
    esac
  done < "$fifo"
done
