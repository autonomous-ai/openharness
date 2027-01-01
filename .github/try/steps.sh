# The clicks and keys. Signed in on the version before: two agents and an empty tab; then the update, and the same again.
no() { ! has "$1"; say $? "$2"; }
signed() { see "$1"; no "Continue with" "$1: no sign-in asked"; want Machines "$1: the computers are there"; no "Setting up" "$1: nothing set up again"; }
snap() { screencapture -x -R 0,0,1024,768 "$work/now.png"; "$L" words "$work/now.png" 2>/dev/null >"$work/words"; }
# The words in the bar of tabs, from left to right.
tabs() { snap; awk '$2>34 && $2<60 && $1>90 && $1<930' "$work/words" | sort -n | cut -d' ' -f3- | sed -E 's/ [^ ]*[A-Z0-9%][^ a-z]*$//; s/^New$/New Tab/' | tr '\n' '|'; }
plus() { "$L" key 17 cmd; sleep 2; }
pill() {
  snap; local y; y="$(grep -F 'Claude Code' "$work/words" | head -1 | cut -d' ' -f2)"; [ -n "$y" ] || { echo "note  no form"; return 1; }
  read -r x y _ <<<"$(awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | sed -n "$1p")"; "$L" click "$x" "$y"; sleep 1.5
}
# The list of engines may come a moment later the first time.
codex() { local i; for i in 1 2 3 4; do pill 1; sleep "$i"; snap; grep -qiF Codex "$work/words" && { tap Codex; sleep 1; return 0; }; "$L" key 53; sleep 1; done; see no-codex; return 1; }
now() { perl -MTime::HiRes=time -e 'printf "%.3f", time'; }
# A click, then the screen again and again: when do these words stand on it?
quick() { # name, words, x, y
  local i t0 t; rm -f "$work"/q-*.png; t0="$(now)"; "$L" click "$3" "$4"
  for i in $(seq 10 24); do screencapture -x -R 0,0,1024,768 "$work/q-$i.png"; t="$(now)"; echo "$t" >"$work/q-$i.t"; done
  for i in $(seq 10 24); do
    if "$L" words "$work/q-$i.png" 2>/dev/null | grep -qi -- "$2"; then
      echo "time  $1: \"$2\" on the screen within $(perl -e 'printf "%d", 1000*($ARGV[0]-$ARGV[1])' "$(cat "$work/q-$i.t")" "$t0") ms, picture $((i - 9)) of 15"; return 0; fi
  done; say 1 "$1: \"$2\" did not come in $(perl -e 'printf "%.1f", $ARGV[0]-$ARGV[1]' "$t" "$t0") s"; return 1
}
at() { snap; grep -i -- "$1" "$work/words" | head -1 | cut -d' ' -f1,2; }
lists() { # version, name of the agent, a word of its model in the pane's head
  local xy; xy="$(at "$3")"; [ -n "$xy" ] || { say 1 "$1, $2: no model in the pane's head"; see "$1-$2-nohead"; return; }
  quick "$1, $2, its model list" Longlist $xy; sleep 1; see "$1-$2-list"
  want Longlist "$1, $2: the API with 600 models is in the list"; want "600" "$1, $2: with its number of models"
  xy="$(at Longlist)"; [ -n "$xy" ] && { quick "$1, $2, the 600 opened" "model-0" $xy; sleep .5; see "$1-$2-open"; }
  local m; for m in model-000 model-300 model-599; do "$L" type "$m"; sleep 1.2; snap; grep -v "^[0-9]* [0-9]* *$m\$" "$work/words" | grep -q -- "$m"; say $? "$1, $2: $m is found"; [ "$m" = model-599 ] && see "$1-$2-found"; for _ in 1 2 3 4 5 6 7 8 9; do "$L" key 51; done; sleep .5; done
  "$L" key 53; sleep .8; "$L" key 53; sleep .8; "$L" key 53; sleep .8
}
app_home="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["HOME"])' "$work/app-env.json")"
runs() { pgrep -f '^/Applications/Tim.app/Contents/MacOS/' >/dev/null; }
# Ended right after a click that the log tells of: is that in it, whole?
end_by() { # version, quit|close
  local log lines t0 t xy; log="$(ls -t "$app_home"/.harness/logs/app-*.log | head -1)"; xy="$(at '^.*Models')"; lines="$(wc -l <"$log")"
  t0="$(now)"; "$L" click $xy; sleep .25; lines2="$(wc -l <"$log")"
  if [ "$2" = quit ]; then "$L" key 12 cmd; else "$L" click 19 44; fi; t="$(now)"
  for _ in $(seq 100); do runs || break; sleep .1; done; ! runs; say $? "$1, $2: it ends, $(perl -e 'printf "%.1f", $ARGV[0]-$ARGV[1]' "$(now)" "$t") s after"
  echo "log   $1, $2: $lines lines before the click, $lines2 as it was told to end, $(wc -l <"$log") after; click at $(date -r "${t0%.*}" +%T)"; tail -3 "$log" | cut -c1-170
  [ "$(wc -l <"$log")" -gt "$lines2" ]; say $? "$1, $2: lines were written at the end"; [ "$(tail -c1 "$log" | xxd -p)" = 0a ]; say $? "$1, $2: the last line is whole"
  last="$(tail -1 "$log" | sed -nE 's/^\[[0-9-]+ ([0-9:]+)\].*/\1/p')"; [[ ! "$last" < "$(date -r "${t0%.*}" +%T)" ]]; say $? "$1, $2: the last line is from the click or after it ($last)"
  kept="$(wc -c <"$log")"
}
again() { begin; signed "$1"; t="$(tabs)"; [ "$t" = "$tabs" ]; say $? "$1: the tabs are as they were ($t)"; }
engine() { # the engine's name: picked on the form, whichever it shows
  local i y x _; for i in 1 2 3 4; do
    snap; y="$(grep -F 'This Mac' "$work/words" | head -1 | cut -d' ' -f2)"; [ -n "$y" ] || { sleep 1; continue; }
    read -r x y _ <<<"$(awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | head -1)"
    awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | head -2 | grep -qF "$1" && return 0
    "$L" click "$x" "$y"; sleep $((i + 1)); tap "$1"; sleep 1
  done; say 1 "the engine $1 could not be picked"; return 1
}
one() { # version, engine, words: the same moments on both versions, the words its own
  local t0 k; plus; snap; grep -qF "in your pocket" "$work/words" && { "$L" click 987 149; sleep 1; }; engine "$2"; tap "What would you like to work on?" 1 .5; "$L" type "$3"; sleep 1
  tap "New Harness" 1 0; t0="$(now)"; : > "$work/all"
  for k in 1 2 3 4 5 6 7 8; do
    snap; grep -qF "install is incomplete" "$work/words" && echo "line  $1, $2, $3: says incomplete, $(perl -e 'printf "%.1f", $ARGV[0]-$ARGV[1]' "$(now)" "$t0") s after the button"
    curl -s 127.0.0.1:19564/screens >> "$work/all"; [ "$k" = 1 ] && see "$1-early-${3// /-}"; sleep 1
  done
  grep -q "answer 1: $3" "$work/all"; say $? "$1, a new $2 agent takes \"$3\" and answers"
  see "$1-late-${3// /-}"; "$L" type "again $3"; "$L" key 36; sleep 3; see "$1-second-${3// /-}"; want "answer 2" "$1, $2: its second answer is on the screen"
}
echo "=== the version before, signed in"; begin; signed "start-$before"
tap "What would you like to work on?"; "$L" type "hello there"; sleep 1; tap "New Harness"; sleep 10; see "$before-claude"; want "hello there" "a Claude Code agent works"
plus; codex; tap "What would you like to work on?"; "$L" type "good day"; sleep 1; tap "New Harness"; sleep 10; see "$before-codex"; want "good day" "a Codex agent works"
plus; see "$before-three"; tabs="$(tabs)"; echo "note  the tabs: $tabs"
end_by "$before" quit
echo "=== updated"; install "$address" "$version"; again "start-$version"
"$L" key 18 cmd; sleep 2; see "$version-claude"; want "hello there" "the Claude Code agent is there"
"$L" key 19 cmd; sleep 2; see "$version-codex"; want "good day" "the Codex agent is there"
# Typed fast while the log is written: 20 sentences, and the log grows meanwhile.
typed="$(for i in $(seq 101 120); do printf 'w%s the quick brown fox ' $i; done)end"; log="$(ls -t "$app_home"/.harness/logs/app-*.log | head -1)"; was="$(wc -l <"$log")"
"$L" click 400 400; "$L" type "$typed"; sleep 3; see "$version-typed"; echo "log   lines while typing: $was to $(wc -l <"$log")"
said="$(curl -s 127.0.0.1:19564/screens | tr -d ' \n│')"; grep -qF "$(tr -d ' ' <<<"$typed")" <<<"$said"; say $? "$version: ${#typed} letters typed into the agent, whole and in order"
"$L" key 36; sleep 4; see "$version-sent"
echo "=== new agents on $version"; one "$version" Codex "codex words"; one "$version" "Claude Code" "claude words"
tabs="$(tabs)"; echo "note  the tabs: $tabs"
for how in close quit close quit; do end_by "$version" "$how"; again "after-$how"; done
echo "log   lines of its own faults:"; grep -hE ' (WARN|ERROR) ' "$app_home"/.harness/logs/app-*.log | cut -d' ' -f3- | cut -c1-150 | sort | uniq -c | sort -rn | head -12
