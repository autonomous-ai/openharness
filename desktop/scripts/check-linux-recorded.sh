#!/usr/bin/env bash
# Check that both Linux AppImages are the ones an earlier job of release-desktop.yml recorded.
#
# Usage: bash desktop/scripts/check-linux-recorded.sh <job> <signed|uploaded> <folder>
#   <job> recorded them; signed or uploaded is what the caller does next, for the refusal to name.
# Environment: RECORDED, `<name>=<sha256>` for x64 then arm64 with one space between. A dot follows each character of a
# sum: GitHub may drop an output.
set -euo pipefail

job="$1" next="$2" folder="$3"
again="nothing was $next: start a new run; a release goes out as the next version"
taken=
for name in Tim-linux-x64.AppImage Tim-linux-arm64.AppImage; do
  if [[ " $RECORDED" != *" $name="[!\ ]* ]]; then
    echo "::error::$job handed on no sha256 of $name; $again"
    exit 1
  fi
  # A file that isn't there is left out, so the line differs.
  [ ! -f "$folder/$name" ] || taken+=" $name=$(sha256sum <"$folder/$name" | cut -d' ' -f1 | sed 's/./&./g')"
done
if [[ "${taken# }" != "$RECORDED" ]]; then
  echo "::error::The AppImages are not the ones $job recorded; $again"
  exit 1
fi
