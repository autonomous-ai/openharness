#!/usr/bin/env bash
# Builds and runs test/stress_pro_app.c, the app under its real tasks, with ThreadSanitizer. Args: [seconds] [seed].
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
python3 "$fw/scripts/gen_fonts.py" --font "$fw/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c" >/dev/null
cc -std=c11 -D_DEFAULT_SOURCE -DHOST_THREADS -w -O1 -g -fsanitize=thread -fno-sanitize-recover=all \
   -I"$fw/main/app" -I"$fw/main" -I"$fw/main/display" -I"$here/host_esp" -I"$fw/main/pod" \
   "$here/stress_pro_app.c" "$fw"/main/pod/*.c "$fw"/main/pod/home/*.c "$fw/main/app/pod_glue.c" "$fw/main/app/pro_app.c" \
   "$fw/main/app/pro_touch.c" "$fw/main/audio/pro_voice.c" "$fw/main/display/touch_health.c" \
   "$fw/main/display/pro_canvas.c" "$fw/main/display/terminal.c" "$out/pro_fonts.c" \
   -lpthread -lm -o "$out/stress"
# A Linux kernel that spreads addresses wider than ThreadSanitizer maps would stop it at its start.
run=()
if command -v setarch >/dev/null; then run=(setarch "$(uname -m)" -R); fi
TSAN_OPTIONS="halt_on_error=1 ${TSAN_OPTIONS:-}" ${run[@]+"${run[@]}"} "$out/stress" "$@"
