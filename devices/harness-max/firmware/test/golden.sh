#!/usr/bin/env bash
# Golden hashes of Harness Max M0's Not connected screen, plain and with the touch dot, on the 1920 x 480 glass.
#   test/golden.sh --record   writes the baseline, test/golden.txt
#   test/golden.sh --check    compares a fresh render with it: exit 0 match, 1 differs, 2 no baseline
# Builds test/max_render.c with the Pro's compositor into test/out/golden/. The fonts are always baked from the Pro's
# bundled Liberation Sans, so the render is the same on every machine.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
pro="$(cd "$fw/../../harness-pro/firmware" && pwd)"
out="$here/out/golden"
base="$here/golden.txt"
case "${1:-}" in
    --check) check=1 ;;
    --record) check="" ;;
    *) echo "usage: test/golden.sh --check | --record" >&2; exit 2 ;;
esac
if [[ -n "$check" && ! -f "$base" ]]; then
    echo "golden: no baseline $base (run test/golden.sh --record first)" >&2
    exit 2
fi

mkdir -p "$out"
python3 "$pro/scripts/gen_fonts.py" --font "$pro/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c"
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12 \
   -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -o "$out/max_render" "$here/max_render.c" \
   "$fw/main/app/max_m0_scene.c" "$pro/main/display/terminal.c" "$pro/main/display/pro_canvas.c" \
   "$pro/main/pod/pod_draw.c" "$out/pro_fonts.c"

for s in plain dot; do
    "$out/max_render" "$s" "$out/$s.ppm" >/dev/null
    echo "$(shasum -a 256 < "$out/$s.ppm" | cut -d' ' -f1)  $s"
done | LC_ALL=C sort > "$out/now.txt"

if [[ -z "$check" ]]; then
    cp "$out/now.txt" "$base"
    echo "golden: wrote $(wc -l < "$base" | tr -d ' ') screens to $base"
elif diff "$base" "$out/now.txt" > "$out/diff.txt"; then
    echo "golden: $(wc -l < "$base" | tr -d ' ') screens match"
else
    echo "golden: differing screens:" >&2
    grep '^>' "$out/diff.txt" | awk '{print "  " $3}' >&2
    exit 1
fi
