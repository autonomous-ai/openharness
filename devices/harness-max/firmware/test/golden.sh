#!/usr/bin/env bash
# Golden hashes of Harness Max's screens on the 1920 x 480 glass: unlinked (Not connected), empty (No agents yet with
# the Orca row), the Overview's two pages (page1, page2) of six agents, an agent's page working with three steps
# (page-working) and before its first (page-working-start), done (page-done), asking (page-needs, Answer its question first.), failed (page-failed) and resting
# (page-resting), a done agent's recap of frame 07
# (recap), a longer one after a 2-row drag (recap-scrolled) and a resting agent's that fills the box
# (recap-resting), and Talk 8 s in (a whole wave), listening
# (talk-listening) and after the send tap (talk-sending). Needs you: the card with Reply and Clarify (card), Reply alone
# (card-reply-alone), Answer in Orca (card-answer-in), page 2 of 3 (card-kn), Clarify on its way (card-sending), Again
# after a Reply heard nothing (card-again), Not sent. Try again. after a Clarify (card-not-sent), a Reply's Talk 8 s in
# under its agent's name alone (card-reply-talk), a Vietnamese question cut at a whole letter with its "…" (card-viet),
# Claude Code's usage-limit menu (#5326): its choices (card-menu), Wait picked before Send (card-menu-picked), its Send on its
# way (card-menu-sending), the lines its last choice's and a closed menu's answers leave (card-menu-upgrade, card-menu-closed), the
# toast over the Overview (toast), and the bell at the app column's foot
# with two and twelve waiting (bell-2, bell-12). The Overview of 1, 3 and 7 agents under Tim's icon with
# nothing waiting (overview-1, overview-3, overview-7), its count drawn as 99 (overview-99), page 1 under Ghostty
# (overview-ghostty) and under a name wider than the column (overview-long-name). The
# update to 0.1.4 over page 1: at its begin (update-0), at 42 % (update-42), restarting (update-restarting), and the
# Overview back with the failure notice (update-failed). The Apps page of frame 09 from page 1: six cards with Orca shown
# (apps), the second page of nine apps (apps-page2), and its header and Back alone with no app (apps-none). Page 1 with
# flaky-e2e's turn filed as one that asked to be told: the bell counting its entry (overview-bell-done). Page 1 with the
# daemon's toast "Queued for fix-login." in the notice's pill (notice-queued, #5364). The seven under Tim with three
# working, the column's "3 working" (overview-working), and Tim's tabs (#5922): the picker of four with Leader shown
# (tabs), the second page of eight (tabs-page2), and Leader picked, its agents under its name (overview-tab).
#   test/golden.sh --record   writes the baseline, test/golden.txt
#   test/golden.sh --check    compares a fresh render with it: exit 0 match, 1 differs, 2 no baseline
# Builds test/max_render.c with the Max's feed, Talk and view, and the Pro's compositor, Pod model and pets, into
# test/out/golden/. The fonts are always baked from the Pro's bundled Liberation Sans and the Max's committed Inter
# faces, so the render is the same on every machine.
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
python3 "$pro/scripts/gen_fonts.py" --max --out "$out/max_fonts.c"
# needs.c and the card view agree on the letter (needs.h)
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12 \
   -DHT_NEEDS_PITCH=48 -DHT_NEEDS_WINDOW=336 -DHT_NEEDS_WINDOW_LINE=288 \
   -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" -o "$out/max_render" "$here/max_render.c" \
   "$fw/main/app/max_feed.c" "$fw/main/app/max_talk.c" "$fw/main/app/max_view.c" "$fw/main/app/max_app_icons.c" \
   "$pro/main/pod/pod_card.c" "$pro/main/pod/pod_apps.c" \
   "$out/max_fonts.c" "$out/pro_fonts.c" "$pro/main/display/terminal.c" "$pro/main/display/pro_canvas.c" \
   "$pro/main/pod/pod_draw.c" "$pro/main/pod/pod_pet.c" "$pro/main/pod/pets.c" "$pro/main/pod/pets_ask.c" \
   "$pro/main/pod/pets_codex.c" "$pro/main/pod/pets_xmas.c" "$pro/main/pod/engine_logos.c" "$pro/main/pod/pod_shared.c" \
   "$pro/main/pod/pod_time.c" "$pro/main/pod/pod_model.c" "$pro/main/pod/needs.c" "$pro/main/audio/voice_buffer.c"

for s in unlinked empty page1 page2 page-working page-working-start page-done page-needs page-failed page-resting recap recap-scrolled recap-resting \
         talk-listening talk-sending \
         card card-reply-alone card-answer-in card-kn card-sending card-again card-not-sent card-reply-talk card-viet toast \
         card-menu card-menu-picked card-menu-sending card-menu-upgrade card-menu-closed \
         bell-2 bell-12 overview-1 overview-3 overview-7 overview-ghostty overview-99 overview-long-name \
         update-0 update-42 update-restarting update-failed apps apps-page2 apps-none overview-bell-done notice-queued \
         overview-working tabs tabs-page2 overview-tab; do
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
