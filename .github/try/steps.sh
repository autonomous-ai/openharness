# The clicks and keys. A signed-in start of the version before, the update, and the branch list of folders on this Mac.
no() { ! has "$1"; say $? "$2"; }
signed() { see "$1"; no "Continue with" "$1: no sign-in asked"; want Machines "$1: the computers are there"; no "Setting up" "$1: nothing set up again"; }
pill() {
  screencapture -x -R 0,0,1024,768 "$work/now.png"; "$L" words "$work/now.png" 2>/dev/null >"$work/words"
  local y; y="$(grep -F 'Claude Code' "$work/words" | head -1 | cut -d' ' -f2)"; [ -n "$y" ] || { echo "note  no form"; return 1; }
  read -r x y _ <<<"$(awk -v y="$y" '$2>y-12 && $2<y+12' "$work/words" | sort -n | sed -n "$1p")"; "$L" click "$x" "$y"; sleep 1.5
}
# The round arrow has no words: it stands at the right end of the search row, the list being 240 wide.
arrow() {
  screencapture -x -R 0,0,1024,768 "$work/now.png"; local left y rest
  read -r left y rest <<<"$("$L" words "$work/now.png" left 2>/dev/null | grep -F 'Search branches' | head -1)"; [ -n "$left" ] || { echo "note  no search row"; return 1; }
  case "$rest" in Search*) left=$((left - 42));; *) left=$((left - 16));; esac
  echo "note  the arrow at $((left + 240 - 30)) $y"; "$L" click $((left + 240 - 30)) "$y"; sleep "${1:-3}"
}
g() { git -c user.name=A -c user.email=a@example.invalid -c init.defaultBranch=trunk "$@"; }
push() { g -C "$work/seed" push -q origin "trunk:refs/heads/$1"; say $? "another computer pushes $1"; }
app_home="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["HOME"])' "$work/app-env.json")"
g init -q "$work/seed"; echo '# Garden' >"$work/seed/README.md"; g -C "$work/seed" add .; g -C "$work/seed" commit -q -m first
branches() { # name of the folder, the folder
  local name="$1" folder="$2" remote="$work/$1.git"
  echo "=== $name: $folder"
  git init -q --bare -b trunk "$remote"; git -C "$work/seed" remote remove origin 2>/dev/null; git -C "$work/seed" remote add origin "$remote"
  g -C "$work/seed" push -q origin trunk "trunk:refs/heads/oldone"; git clone -q "$remote" "$folder"; say $? "a clone of a repository with trunk and oldone"
  g -C "$work/seed" push -q origin :oldone; push early
  pill 3; tap "Open Folder"; sleep 2; "$L" key 5 cmdshift; sleep 1.5; "$L" type "$folder"; sleep 1; see "$name-dialog"; "$L" key 36; sleep 2; "$L" key 36; sleep 3
  see "$name-chosen"; want "$name" "the folder is on the form"; want "From" "with its branch"
  tap From; sleep 3; see "$name-list"; want early "the opened list has the branch pushed since the clone"; no oldone "and not the one deleted there"
  push later; sleep 1; see "$name-before"; no later "a branch pushed just now is not there yet"
  arrow; see "$name-arrow"; want later "the arrow clicked: it is there"; no "refresh remote" "no fault told"
  push last; "$L" key 15 cmd; sleep 3; see "$name-key"; want last "Command-R: the next one is there too"
  mv "$remote" "$remote.away"; arrow; see "$name-away"; want "refresh remote" "the remote gone: said so"; want trunk "and the saved branches stay"
  mv "$remote.away" "$remote"; arrow; see "$name-back"; want later "the remote back: the list is whole again"; no "refresh remote" "and nothing told any more"
  "$L" key 53; sleep 1; "$L" key 53; sleep 1
}
echo "=== the version before, signed in"; begin; signed "start-$before"; quit
echo "=== updated"; install "$address" "$version"; begin; signed "start-$version"
mkdir -p "$app_home/projects"; branches garden "$app_home/projects/garden"
mkdir -p /Users/Shared/outside; branches meadow /Users/Shared/outside/meadow
echo "=== an agent from a branch only the remote has"
tap From; sleep 2; "$L" type later; sleep 1.5; see pick; "$L" key 36; sleep 1.5; see picked; want later "the branch is chosen"
tap "What would you like to work on?"; "$L" type "hello there"; sleep 1; tap "New Harness"; sleep 10; see agent
where="$(curl -s '127.0.0.1:19564/panes?m=a')"; echo "panes on this Mac: $where"; grep -q "meadow" <<<"$where"; say $? "the agent runs in that repository's worktree"
echo "=== later starts"; for i in 2 3; do quit; begin; signed "start-$i"; done
