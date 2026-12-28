#!/usr/bin/env bash
# Check that a release job's files are the ones an earlier job recorded, before it signs or uploads them.
#
# Usage: bash scripts/check-recorded.sh <job> <signed|uploaded> <folder> <file>...
#   <job> recorded them; signed or uploaded is what the caller does next, for the refusal to name. Each file is a path
#   under folder.
# Environment: RECORDED, `<file>=<sha256>` of each, in that order with one space between. A dot follows each character of
# a sum: GitHub may drop an output that contains a masked value.
set -euo pipefail

job="$1" next="$2" folder="$3"
shift 3
again="nothing was $next: start a new run; a release goes out as the next version"
taken=
for name in "$@"; do
  if [[ " $RECORDED" != *" $name="[!\ ]* ]]; then
    echo "::error::$job handed on no sha256 of $name; $again"
    exit 1
  fi
  if [[ ! -f "$folder/$name" ]]; then
    echo "::error::$name, which $job recorded, is not there; $again"
    exit 1
  fi
  taken+=" $name=$(sha256sum <"$folder/$name" | cut -d' ' -f1 | sed 's/./&./g')"
done
if [[ -z "$taken" || "${taken# }" != "$RECORDED" ]]; then
  echo "::error::The files are not the ones $job recorded; $again"
  exit 1
fi
