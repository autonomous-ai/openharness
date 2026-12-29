#!/usr/bin/env bash
# Builds the Pro sim (pro_sim.c), the Pro's firmware C for the host with ASan and UBSan: pro_sim.sh <firmware-dir> <out-dir>
# writes <out-dir>/pro_sim. The firmware folder may be another checkout's (the fix the dial eval grades); pro_sim.c and
# host_esp/ are always this checkout's. Needs cc, python3 with Pillow, and cJSON at $IDF_PATH (default
# ~/esp/esp-idf-5.5.4).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$1" && pwd)"
out="$2"
mkdir -p "$out"
cjson="${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}/components/json/cJSON"
if [[ ! -f "$cjson/cJSON.c" ]]; then
    echo "pro_sim.sh: cJSON not found at $cjson (set IDF_PATH to an ESP-IDF checkout that has components/json)" >&2
    exit 1
fi
# The bundled font, never the host's: text wraps the same on every host, as on CI.
python3 "$fw/scripts/gen_fonts.py" --font "$fw/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c" >/dev/null
m="$fw/main"
cc -std=c11 -D_DEFAULT_SOURCE -w -O1 -g -pthread -fsanitize=address,undefined -fno-sanitize-recover=undefined \
   -fno-omit-frame-pointer \
   -I"$m/app" -I"$m" -I"$m/display" -I"$m/pod" -I"$m/cable" -I"$here/host_esp" -I"$cjson" \
   -I"$m/board" -I"$m/sys" "$here/pro_sim.c" "$m/app_main.c" "$m"/pod/*.c "$m"/pod/home/*.c "$m/app/pod_glue.c" "$m/app/pro_app.c" "$m/app/pro_touch.c" \
   "$m/audio/pro_voice.c" "$m/audio/voice_buffer.c" "$m/audio/beep_tone.c" "$m/cable/pro_cable.c" "$m/cable/cable_frame.c" "$m/cable/cable_json_guard.c" \
   "$m/cable/cable_features.c" "$m/cable/cable_machines.c" "$m/cable/cable_scroll.c" "$m/cable/hello_pace.c" \
   "$m/display/scroll.c" "$m/display/touch_health.c" "$m/display/pro_canvas.c" "$m/display/terminal.c" \
   "$out/pro_fonts.c" "$cjson/cJSON.c" \
   -lm -o "$out/pro_sim"
