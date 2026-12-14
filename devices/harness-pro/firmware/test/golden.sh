#!/usr/bin/env bash
# Golden hashes of every Pets and Inbox-mode screen pod_render draws (dev tool for refactors that must not change a pixel).
#   test/golden.sh           writes the baseline: test/golden.txt, or test/golden-liberation.txt when PRO_FONT is Liberation
#   test/golden.sh --check   compares a fresh render with that baseline: exit 0 match, 1 differs, 2 no baseline
#   --skin pets              accepted and ignored (Pets is the only interface)
# Builds test/pod_render.c the way pod_render.py does, into test/out/golden/.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
out="$here/out/golden"
disp="$fw/main/display"
check=""
while [[ $# -gt 0 ]]; do
    case "$1" in --skin) shift ;; --check) check=1 ;; esac
    shift
done
case "${PRO_FONT:-}" in *Liberation*) base="$here/golden-liberation.txt" ;; *) base="$here/golden.txt" ;; esac
if [[ -n "$check" && ! -f "$base" ]]; then
    echo "golden: no baseline $base (run test/golden.sh first)" >&2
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
   -o "$out/pod_render" "$here/pod_render.c" "$fw"/main/pod/*.c "$fw"/main/pod/home/*.c "$disp/pro_canvas.c" "$disp/terminal.c" "$out/pro_fonts.c"

screens=(tabs tabs:bell tabs:mock tabs:0+2 tabs:2+2 tabs:long tabs:9 tabs:linkdown tabs:1 tabs:3 tabs:5 tabs:seven tabs:single tabs:notices tabs:working tabs:none
 agent:fw agent:cli agent:be agent:desk agent:kilo agent:fw:long agent:cli:long agent:be:offline agent:fw:banner agent:cli:banner tabs:banner agent:fw:toast@0 agent:fw:toast@200 agent:fw:toast@2500 agent:fw:toast@4900
 recap:desk:toast@200 recap:desk:toast@2500 recap:docs:toast@4900
 recap:desk recap:desk:unread recap:desk:long recap:desk:long:mid recap:desk:long:end recap:desk:scroll recap:desk:viet recap:desk:short recap:desk:medium recap:docs:long recap:docs:unreadfail agent:fw:unread recap:docs recap:kilo recap:desk:testfail recap:desk:extreme recap:desk:banner
 talk:fw talk:fw:quiet talk:fw:send talk:cur talk:cur:send talk:be talk:be:send
 inbox inbox:viet inbox:quiet inbox:failed ota:0 ota:62 ota:100 ota:restart notice:queued
 tabs:switch tabs:notices:switch apps apps:harness apps:noicon apps:nowindow agent:chatgpt:seeit
 need:short need:long need:long:mid need:long:end need:one need:answerin need:pane need:proceed need:line need:offline need:again need:sending need:reply need:ignored need:ignored:last
 inbox:needs agent:fw:need agent:be:needs tabs:needs tabs:notices:needs
 recap:desk:short:need recap:desk:long:need recap:desk:long:mid:need
 needs:calm:standby needs:calm:standby:h12 needs:calm:standby:0 needs:calm:orbit needs:calm:orbit:0 needs:calm:orbit:openapp needs:calm:orbit:nocable
 needs:page needs:page:3 needs:page:long needs:page:said needs:page:sending needs:page:off needs:page:noapp needs:sent
 needs:talk needs:talk:scrolled needs:talk:norecents needs:talk:band needs:talk:offline needs:tabs needs:agents:tab needs:agents:offline needs:agents:app
 needs:pets:fw:talk needs:pets:fw:send needs:pets:fw:w needs:pets:fw:r needs:pets:desk:talk needs:pets:desk:send needs:pets:desk:w needs:pets:desk:r
 needs:pets:cli:talk needs:pets:cli:send needs:pets:cli:w needs:pets:cli:r needs:pets:fw:r:band needs:pets:fw:r:long needs:pets:fw:ask:band
 agent:fw:xmas agent:ota:xmas agent:be:xmas agent:cli:xmas agent:site:xmas agent:fw:ask:xmas agent:be:offline:xmas recap:desk:xmas recap:docs:xmas
 talk:fw:xmas talk:fw:send:xmas talk:be:xmas talk:be:send:xmas tabs:working:xmas tabs:working:codex:xmas inbox:xmas needs:calm:orbit:0:xmas
 needs:page:xmas needs:agents:tab:xmas needs:pets:fw:talk:xmas agent:web:xmas talk:web:xmas agent:fw:builder agent:fw:builder:xmas)
for s in "${screens[@]}"; do
    for now in 0 600 1234 2500 5000; do
        "$out/pod_render" "$s" "$out/r.ppm" "$now" >/dev/null
        echo "$(shasum -a 256 < "$out/r.ppm" | cut -d' ' -f1)  $s@$now"
    done
done > "$out/now.unsorted"
# The holiday look (#5141): every step of every Claude and Codex scene, once each (the step is in the name).
while read -r s; do
    "$out/pod_render" "$s" "$out/r.ppm" >/dev/null
    echo "$(shasum -a 256 < "$out/r.ppm" | cut -d' ' -f1)  $s"
done < <("$out/pod_render" --pet-screens) >> "$out/now.unsorted"
LC_ALL=C sort "$out/now.unsorted" > "$out/now.txt"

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
