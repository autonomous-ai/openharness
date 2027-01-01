#!/usr/bin/env bash
# Golden hashes of every screen pod_render draws (dev tool for refactors that must not change a pixel).
#   test/golden.sh           writes the baseline: test/golden.txt, or test/golden-liberation.txt when PRO_FONT is Liberation
#   test/golden.sh --check   compares a fresh render with that baseline: exit 0 match, 1 differs, 2 no baseline
# Exit 2 as well with another Pillow than CI's, the pin in scripts/upload-firmware.sh: 13 bakes the letters into other bytes.
# Builds test/pod_render.c the way pod_render.py does, into test/out/golden/.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
out="$here/out/golden"
disp="$fw/main/display"
check=""
while [[ $# -gt 0 ]]; do
    case "$1" in --check) check=1 ;; esac
    shift
done
case "${PRO_FONT:-}" in *Liberation*) base="$here/golden-liberation.txt" ;; *) base="$here/golden.txt" ;; esac
if [[ -n "$check" && ! -f "$base" ]]; then
    echo "golden: no baseline $base (run test/golden.sh first)" >&2
    exit 2
fi
pin="$(sed -n 's/^PILLOW=//p' "$fw/scripts/upload-firmware.sh")"
pillow="$(python3 -c 'import PIL; print(PIL.__version__)' 2>/dev/null)" || pillow="none"
if [[ "$pillow" != "$pin" ]]; then
    echo "golden: needs Pillow $pin (CI's pin), and python3 has $pillow" >&2
    exit 2
fi

mkdir -p "$out"
font_args=()
if [[ -n "${PRO_FONT:-}" ]]; then
    case "$PRO_FONT" in /*) ;; *) PRO_FONT="$fw/$PRO_FONT" ;; esac
    font_args=(--font "$PRO_FONT")
fi
python3 "$fw/scripts/gen_fonts.py" ${font_args[@]+"${font_args[@]}"} --out "$out/pro_fonts.c"
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -I"$disp" -I"$fw/main" \
   -o "$out/pod_render" "$here/pod_render.c" "$fw"/main/pod/*.c "$fw"/main/pod/home/*.c "$disp/pro_canvas.c" "$disp/terminal.c" "$out/pro_fonts.c" -lm

screens=(chief chief:listen chief:listen:low chief:listen:loud chief:listen:late chief:listen:late:talks chief:think chief:speak chief:speak:low chief:sent off off:no waiting
 decisions decisions:none decisions:1 decisions:3 decisions:6 decisions:49 decisions:long decisions:viet decisions:lit decisions:green decisions:drag decisions:down decisions:end
 decisions:off
 decisions:6:advice:pick decisions:6:auto:pick decisions:6:ask:pick decisions:lit:advice:pick decisions:green:auto:pick decisions:long:advice:pick decisions:viet:auto:pick decisions:none:auto
 decisions:off:auto:pick
 live live:note live:sending live:needs live:hundred live:app live:app:needs live:alone live:empty live:offline live:names live:marks
 live:news live:hundred:news live:line:listen live:line:listen:low live:line:listen:loud live:line:think live:line:waits live:line:speak live:line:listen:names live:finger live:news:finger live:line:listen:finger
 live:sends live:marks:line:listen live:still live:still:news live:still:line:waits live:still:line:speak live:names:news live:marks:news live:offline:news live:hundred:line:listen
 live:slides live:slides:all live:news:slides
 live:still:pinned1 live:still:pinned2 live:still:news:pinned3 live:names:pinned3 live:still:news:pinned3:finger live:still:news:pinned3:to live:hundred:news:pinned3:to:far
 ota:0 ota:62 ota:100 ota:restart)
python3 - "$out/pod_render" "${screens[@]}" > "$out/now.txt" <<'EOF'
import concurrent.futures, hashlib, os, subprocess, sys
exe, *screens = sys.argv[1:]
def one(shot):
    px = subprocess.run([exe, shot[0], "-", str(shot[1])], check=True, stdout=subprocess.PIPE).stdout
    return f"{hashlib.sha256(px).hexdigest()}  {shot[0]}@{shot[1]}"
with concurrent.futures.ThreadPoolExecutor(os.cpu_count()) as pool:
    print("\n".join(sorted(pool.map(one, [(s, now) for s in screens for now in (0, 600, 1234, 2500, 5000)]))))
EOF

if [[ -z "$check" ]]; then
    cp "$out/now.txt" "$base"
    echo "golden: wrote $(wc -l < "$base" | tr -d ' ') screens to $base"
elif diff "$base" "$out/now.txt" > "$out/diff.txt"; then
    echo "golden: $(wc -l < "$base" | tr -d ' ') screens match"
else
    echo "golden: differing screens:" >&2
    # The lines only in the fresh render: a diff hunk can repeat a line both files hold (the lists are sorted by hash).
    LC_ALL=C comm -13 "$base" "$out/now.txt" | awk '{print "  " $2}' >&2
    exit 1
fi
