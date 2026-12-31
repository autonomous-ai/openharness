# The clicks. A new agent on the other computer, its folder chosen outside the home.
E=/Users/Shared/elsewhere
tap "This Mac"; see computers; want Book "the other computer is offered"
tap Book last; see on-book
tap "New folder"; tap "Open Folder"; sleep 1; see picker-home; want "On Book" "the picker is the other computer's"; want Documents "it opens in the home there"
tap Up; see up-1; ! has "home directory"; say $? "Up leaves the home, no refusal"
path /; see top; want Applications "the top of the disk is listed"; want Users "with Users"
tap Users; tap Shared; see shared; tap elsewhere; tap work; see work; want "$E/work" "clicked down to a folder outside the home"; want src "its folders are listed"
path $E/locked; see locked; want permission "a folder with no right to read says so"
tap Up; see locked-up; ! has permission; say $? "one press of Up leaves it"; want src "back at the folder shown before"
path /no/such/folder; see missing; want "could not be found" "a missing folder says so"
tap Up; see missing-up; ! has "could not be found"; say $? "one press of Up leaves it"
path "$E/work"; see typed-work; want src "a typed path opens"; ! has "Showing"; say $? "the typed folder is the one shown"
tap "Select this folder"; sleep 2; see chosen; ! has "Choose a folder"; say $? "the picker closes"; want work "the folder is on the form"
tap "What would you like to work on?"; "$L" type "hello there"; sleep 1; tap "New Harness"; sleep 8; see agent
where="$(curl -s 127.0.0.1:19564/panes)"; echo "panes on the other computer: $where"; grep -qF "$E/work" <<<"$where"; say $? "the agent runs in that folder, on the other computer"
