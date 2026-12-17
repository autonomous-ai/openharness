#!/usr/bin/env bash
# Host tests for the STT test firmware's pure code: the WAV header, Parakeet's protobuf and gRPC frame,
# and the JSON pickers. No ESP-IDF build and no board: a plain cc with ESP-IDF's own cJSON source.
#
#   devices/harness-device/stt-test/test/run.sh
#
# cJSON comes from $IDF_PATH, else ~/esp/esp-idf-5.5.4.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
idf="${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}"
cjson="$idf/components/json/cJSON"
[ -f "$cjson/cJSON.c" ] || { echo "no cJSON at $cjson: set IDF_PATH" >&2; exit 1; }
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

san=-fsanitize=address,undefined
# cJSON is ESP-IDF's, not ours: built without -Werror (macOS marks its sprintf deprecated).
cc -std=c11 -O1 -g $san -w -c -o "$out/cJSON.o" "$cjson/cJSON.c"
cc -std=c11 -Wall -Wextra -Werror -O1 -g $san \
   -I "$here/../main" -I "$cjson" \
   -o "$out/test_codec" "$here/test_codec.c" "$here/../main/stt_codec.c" "$out/cJSON.o"
"$out/test_codec"

# gen_keys.py on a made-up keys file (never the real one): the values reach C exactly, and none is printed.
cat > "$out/keys.env" <<'EOF'
# a comment
WIFI_SSID="Cafe "Phở" 2.4"
WIFI_PASSWORD=p;a\ss=wo#rd
export DEEPGRAM_API_KEY = dg-test
NVIDIA_API_KEY=
OPENAI_API_KEY='sk-test'
UNKNOWN_KEY=ignored
EOF
python3 -I -B "$here/../gen_keys.py" "$out/keys.env" "$out/keys/stt_keys.h" > "$out/gen.log"
if grep -qE "dg-test|sk-test|wo#rd" "$out/gen.log" "$out/keys/stt_keys.h"; then
    echo "FAIL gen_keys.py printed a value, or wrote one in clear"; exit 1
fi
cc -std=c11 -Wall -Wextra -Werror -I "$out/keys" -o "$out/test_keys" "$here/test_keys.c"
"$out/test_keys"
if python3 -I -B "$here/../gen_keys.py" "$out/missing.env" "$out/keys/x.h" 2>/dev/null; then
    echo "FAIL gen_keys.py took a missing keys file"; exit 1
fi
