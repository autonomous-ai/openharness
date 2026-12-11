#!/usr/bin/env bash
# Golden hashes of every screen eye_render draws, as the Pro's test/golden.sh: a change to a scene, a face or the
# compositor that moves a pixel shows here by name.
#   test/golden.sh           writes the baseline: test/golden.txt, or test/golden-liberation.txt when PRO_FONT is Liberation
#   test/golden.sh --check   compares a fresh render with that baseline: exit 0 match, 1 differs, 2 no baseline
# The screens are eye_render --list's, so the list has one home (contact_sheet.py reads it too). Recorded on macOS
# arm64, where CI checks: the ring's float maths differ in their last bits elsewhere.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
pro="$(cd "$fw/../../harness-pro/firmware" && pwd)"
out="$here/out/golden"
check=""
[[ "${1:-}" == "--check" ]] && check=1
case "${PRO_FONT:-}" in *Liberation*) base="$here/golden-liberation.txt" ;; *) base="$here/golden.txt" ;; esac
if [[ -n "$check" && ! -f "$base" ]]; then
    echo "golden: no baseline $base (run test/golden.sh first)" >&2
    exit 2
fi

mkdir -p "$out"
font_args=()
if [[ -n "${PRO_FONT:-}" ]]; then
    case "$PRO_FONT" in /*) ;; *) PRO_FONT="$pro/$PRO_FONT" ;; esac
    font_args=(--font "$PRO_FONT")
fi
bash "$here/eye_render.sh" "$out" ${font_args[@]+"${font_args[@]}"}

"$out/eye_render" --list | while read -r s; do
    "$out/eye_render" "$s" "$out/r.ppm"
    echo "$(shasum -a 256 < "$out/r.ppm" | cut -d' ' -f1)  $s"
done > "$out/now.unsorted"
LC_ALL=C sort "$out/now.unsorted" > "$out/now.txt"

if [[ -z "$check" ]]; then
    cp "$out/now.txt" "$base"
    echo "golden: wrote $(wc -l < "$base" | tr -d ' ') screens to $base"
elif diff -q "$base" "$out/now.txt" > /dev/null; then
    echo "golden: $(wc -l < "$base" | tr -d ' ') screens match"
else
    # By name, both ways: a screen that draws differently, one gone from --list, one new to it.
    echo "golden: differing screens:" >&2
    LC_ALL=C comm -3 <(awk '{print $2, $1}' "$base" | LC_ALL=C sort) <(awk '{print $2, $1}' "$out/now.txt" | LC_ALL=C sort) \
        | awk '{print $1}' | LC_ALL=C sort -u | sed 's/^/  /' >&2
    exit 1
fi
