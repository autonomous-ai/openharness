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
# New agents one after the other: each gets its first words, and how long until its answer stands there?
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
round() { local i; for i in one two three; do one "$1" Codex "codex $2 $i"; one "$1" "Claude Code" "claude $2 $i"; done; }
begin; signed "start-$before"; round "$before" old; quit; install "$address" "$version"; begin; signed "start-$version"; round "$version" new
curl -s 127.0.0.1:19564/log | grep -iE "helper|incomplete|IDENTITY" | sort | uniq -c | head
