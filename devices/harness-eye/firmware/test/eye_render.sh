#!/usr/bin/env bash
# Builds test/eye_render.c into OUT/eye_render, with the Eye's faces baked from --font (gen_fonts.py's default when
# none). One build for golden.sh and contact_sheet.py, so the sheet shows exactly what the goldens hash.
#   bash test/eye_render.sh OUT [--font PATH]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
devices="$(cd "$fw/../.." && pwd)"
pro="$devices/harness-pro/firmware"
out="$1"
shift
mkdir -p "$out"
python3 "$pro/scripts/gen_fonts.py" --eye "$@" --out "$out/eye_fonts.c"
# The glass and column groups run.sh builds the screens with.
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4 \
   -I"$fw/main" -I"$pro/main" -I"$pro/main/display" \
   -o "$out/eye_render" "$here/eye_render.c" "$fw"/main/screens/*.c \
   "$pro/main/display/terminal.c" "$pro/main/display/pro_canvas.c" "$pro/main/pod/pod_draw.c" "$out/eye_fonts.c"
