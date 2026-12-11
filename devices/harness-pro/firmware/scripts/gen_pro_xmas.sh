#!/usr/bin/env bash
# The holiday look (#5141) -> main/pod/pets_xmas.c: builds scripts/gen_pro_xmas.c with the Pro's player and writes what it prints.
#   scripts/gen_pro_xmas.sh           write main/pod/pets_xmas.c
#   scripts/gen_pro_xmas.sh --check   exit 1 when main/pod/pets_xmas.c is not what the tool prints (run.sh runs this)
# The player draws no text here, but it links the fonts: they are generated like run.sh's (python3 with Pillow).
set -euo pipefail
fw="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
disp="$fw/main/display" pod="$fw/main/pod"
python3 "$fw/scripts/gen_fonts.py" --out "$out/pro_fonts.c" >/dev/null
# -ffp-contract=off: no fused multiply-add, so the art's float geometry rounds alike on every host that checks it.
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -ffp-contract=off -I"$disp" -I"$fw/main" -o "$out/gen_pro_xmas" \
   "$fw/scripts/gen_pro_xmas.c" "$pod/pod_pet.c" "$pod/pod_draw.c" "$pod/pets.c" "$pod/pets_ask.c" "$pod/pets_codex.c" \
   "$pod/engine_logos.c" "$disp/pro_canvas.c" "$disp/terminal.c" "$out/pro_fonts.c" -lm   # libm: sqrtf, floorf, ceilf (Linux links it only when asked)
if [[ "${1:-}" == --check ]]; then   # quiet when current: its sprite and byte count are not printed on every run.sh, its errors are
    "$out/gen_pro_xmas" > "$out/pets_xmas.c" 2> "$out/log" || { cat "$out/log" >&2; exit 1; }
    cmp -s "$out/pets_xmas.c" "$pod/pets_xmas.c" || { echo "main/pod/pets_xmas.c is stale: run scripts/gen_pro_xmas.sh" >&2; exit 1; }
else
    "$out/gen_pro_xmas" > "$out/pets_xmas.c"
    cp "$out/pets_xmas.c" "$pod/pets_xmas.c"
fi
