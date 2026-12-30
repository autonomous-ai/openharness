#!/usr/bin/env bash
# How long a frame takes to make, screen by screen: the scene, the light's picture and the whole 720 x 720 glass in 24-row
# strips, as on the panel (-O2, best of many). None may take longer than its limit in test/ph_perf_baseline.txt, which is
# half as much again as it measured there.
#   PH_PERF=1 test/test_ph_perf.sh   check. Opt-in: run.sh skips it otherwise, because microseconds recorded on one Mac mean
#                                     little on another or on a CI machine
#   PH_PERF_RECORD=1                 print fresh limits in the baseline's format instead of checking
#   PH_PERF_RUNS=N                   tool runs per screen (default 7; the tool itself takes the best of 50 frames in each)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
if [[ "${PH_PERF:-}" != 1 && "${PH_PERF_RECORD:-}" != 1 ]]; then echo "perf check skipped (set PH_PERF=1)"; exit 0; fi
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
disp="$fw/main/display"
python3 "$fw/scripts/gen_fonts.py" --font "$fw/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c"
# Every function starts on a 64-byte line, so a change elsewhere in the code that shifts where a screen's drawing lands cannot
# move its time: #5086 changed only a wake time and one screen's strips went from 57 to 71 us from placement alone.
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O2 -falign-functions=64 -I"$disp" -I"$fw/main" \
   -o "$out/pod_render" "$here/pod_render.c" "$fw"/main/pod/*.c "$fw"/main/pod/home/*.c \
   "$disp/pro_canvas.c" "$disp/terminal.c" "$out/pro_fonts.c" -lm

screens=(chief chief:listen:loud chief:think chief:speak off decisions decisions:49 live live:news live:line:listen live:hundred look:fw look:cli look:desk ota:62)
runs="${PH_PERF_RUNS:-7}"
measure() {   # measure <screen>: the best frame over $runs runs
    local best=999999999 i us
    for ((i = 0; i < runs; i++)); do
        us="$("$out/pod_render" "time:$1" /dev/null | sed -n 's/.*best frame \([0-9]*\) us.*/\1/p')"
        (( us < best )) && best=$us
    done
    echo "$best"
}
if [[ "${PH_PERF_RECORD:-}" == 1 ]]; then
    echo "# test_ph_perf.sh: the longest each screen's frame may take on the host, in us. PH_PERF_RECORD=1 prints this file."
    for s in "${screens[@]}"; do echo "$s $(( $(measure "$s") * 3 / 2 ))"; done
    exit 0
fi
fail=0
for s in "${screens[@]}"; do
    limit="$(awk -v s="$s" '$1 == s { print $2 }' "$here/ph_perf_baseline.txt")"
    [[ -n "$limit" ]] || { echo "perf: no limit for $s" >&2; exit 1; }
    now="$(measure "$s")"
    if (( now > limit )); then echo "perf: $s took $now us, limit $limit us" >&2; fail=1
    else echo "perf: $s $now us <= $limit us"; fi
done
exit $fail
