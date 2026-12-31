# The first message to an agent on the other Mac, in a repository outside its home; three times.
E=/Users/Shared/elsewhere
pill() {
  screencapture -x "$work/now.png"; "$L" words "$work/now.png" 2>/dev/null >"$work/words"
  local y; y="$(grep -F 'Claude Code' "$work/words" | head -1 | cut -d' ' -f2)"; [ -n "$y" ] || { echo "note  no form"; return 1; }
  read -r x y _ <<<"$(awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | sed -n "$1p")"; "$L" click "$x" "$y"; sleep 1.5
}
for i in 1 2 3; do
  echo "=== $i"
  [ "$i" = 1 ] || { "$L" key 17 cmd; sleep 2; }
  pill 2; tap Book last; pill 3; see menu; tap "Open Folder"; sleep 2
  path "$E/work"; tap "Select this folder"; sleep 2; see "chosen-$i"; want work "the folder is on the form"
  tap "What would you like to work on?"; "$L" type "hello number $i"; sleep 1; tap "New Harness"; sleep 1; see "early-$i"; sleep 8; see "agent-$i"
  curl -s 127.0.0.1:19564/said | cut -c1-420; curl -s 127.0.0.1:19564/said | grep -q "answer 1: hello number $i"; say $? "the agent there got the message and answered it"
done
curl -s 127.0.0.1:19564/panes
