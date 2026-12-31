# The clicks and keys. A folder on a Windows computer, by mouse and then by keyboard; one on a Mac, and an agent there; then later starts.
E=/Users/Shared/elsewhere
# The form's own row, left to right: 1 the agent, 2 the computer, 3 the folder.
pill() {
  screencapture -x -R 0,0,1024,768 "$work/now.png"; "$L" words "$work/now.png" 2>/dev/null >"$work/words"
  local y; y="$(grep -F 'Claude Code' "$work/words" | head -1 | cut -d' ' -f2)"; [ -n "$y" ] || { echo "note  no form"; return 1; }
  read -r x y _ <<<"$(awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | sed -n "$1p")"; "$L" click "$x" "$y"; sleep 1.5
}
key() { for k in "$@"; do "$L" key "$k"; sleep 1; done; }
no() { ! has "$1"; say $? "$2"; }
echo "=== Windows, by mouse"
pill 2; see computers; want Book "the Mac is offered"; want Windows "the Windows computer is offered"
has Windows || { echo "note  the wrong button, nothing more to learn"; exit 1; }
tap Windows last; pill 3; tap "Open Folder"; sleep 1; see win-home; want "On Windows" "the picker is the Windows computer's"; want 'Users.user' "it opens in the home there"
tap Up; tap Up; see win-c; want "Program Files" "Up to the top of C:"
tap Up; see win-drives; want 'C:' "Up from C: opens the drives"; want 'E:' "all of them"; no "Program Files" "nothing of C: left"
read -r x y _ <<<"$(grep -F 'C:' "$work/words" | head -1)"; "$L" click "$x" $((y + 36)); sleep 1.5; see win-d; want photos "a click opens D:"; tap work; see win-work; want 'docs' "and a folder on it"
tap "Select this folder"; sleep 1; see win-chosen; no "Choose a folder" "the picker closes"; want work "the folder is on the form"
echo "=== Windows, by keyboard"
pill 3; tap "Open Folder"; sleep 1
path 'D:\closed'; see key-closed; want permission "D:\\closed typed: no right to read, said so"
path 'D:\nothing'; see key-missing; want "could not be found" "D:\\nothing typed: said so"
path 'D:\'; see key-d; want photos "D:\\ typed, Return opens it"
key 125 119 36; see key-work; want 'docs' "Down, End, Return opens the last folder, work"
key 123; see key-back; want photos "Left goes up to D:"; key 123; see key-drives; want 'C:' "Left again: the drives"
key 36; see key-d-again; want photos "Return opens the marked drive"; key 119 36; see key-work-again; want 'docs' "End, Return: work again"
"$L" key 36 cmd; sleep 2; see key-chosen; no "Choose a folder" "Command-Return selects it"; want work "the folder is on the form"
echo "=== a Mac, and an agent there"
pill 2; tap Book last; pill 3; tap "Open Folder"; sleep 1; see picker-home; want "On Book" "the picker is the other Mac's"; want Documents "it opens in the home there"
path /; see top; want Applications "/ typed: the top of the disk"
read -r x y _ <<<"$(grep -F Library "$work/words" | head -1)"; "$L" scroll "$x" "$y" 20; sleep 1; see top-scrolled; want Users "with Users, after a scroll"
tap Users; tap Shared; see shared; tap elsewhere; tap work; see work; want 'elsewhere.work' "clicked down to a folder outside the home"
path $E/locked; see locked; want permission "a folder with no right to read says so"
tap Up; see locked-up; no permission "one press of Up leaves it"; want 'elsewhere.work' "back at the folder shown before"
path /no/such/folder; see missing; want "could not be found" "a missing folder says so"
tap Up; see missing-up; no "could not be found" "one press of Up leaves it"
tap "Select this folder"; sleep 2; see chosen; no "Choose a folder" "the picker closes"; want work "the folder is on the form"
tap "What would you like to work on?"; "$L" type "hello there"; sleep 1; tap "New Harness"; sleep 8; see agent
where="$(curl -s 127.0.0.1:19564/panes)"; echo "panes on the other Mac: $where"; grep -q "worktrees/work/" <<<"$where"; say $? "the agent runs in a worktree of that folder, on the other Mac"
curl -s 127.0.0.1:19564/said | grep -q "hello there"; say $? "its conversation there has the message"
echo "=== later starts"
for i in 2 3; do
  osascript -e 'quit app id "ai.autonomous.harness"'; for _ in $(seq 20); do pgrep -f '^/Applications/Tim.app/Contents/MacOS/' >/dev/null || break; sleep 1; done
  ! pgrep -f '^/Applications/Tim.app/Contents/MacOS/' >/dev/null; say $? "it quits"
  begin; see "start-$i"; no "Continue with" "start $i: no sign-in asked"; want Machines "start $i: the computers are there"; no "Setting up" "start $i: nothing set up again"
done
