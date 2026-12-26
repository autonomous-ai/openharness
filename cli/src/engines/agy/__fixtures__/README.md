# agy's screens

Panes of Antigravity CLI 1.6.3, captured with `tmux capture-pane -e` as the daemon reads them: `<what it shows>-<version>-<columns>x<rows>.txt`.
A capture can hold a little of the pane's history, so its rows can be more than the pane's. agy ran in a throwaway home and
folder, with no account and a stand-in model. `ended-*` is what a quit, two Ctrl+C and a killed agy leave above the shell.

agy's queue, over the box: `working-queued` holds one short message, whole or cut, and at 30 columns no key; `-long` is a longer one;
`-two`, `-lines` and `-wide` are pastes of 2 rows, 31 rows and one row of 1,188 letters, each drawn as its first line and `...`;
`working-two-queued` holds two, the key on the last. In `working-sent-now` the key was pressed: at 42 columns the row says it is being
sent, at 110 the agent has read it.

`stopped-*` is the box after Ctrl+C in a turn, when agy puts what waited in its queue back into it, several joined by a newline:
`-two` holds two messages, `-theirs` one the person queued, `-at` one typed with a space behind it. A text taller than the box, `-wide`
(1,182 letters in one line) and `-many-lines` (31), shows its last rows under `↑ N more lines`, which counts rows as wrapped. What was typed for the rest is in `stopped-typed.json`.

`working-draft` at 80 columns and `stopped-draft` are a turn with words in the box and the same a second after Esc, `working-queued`
at 80 and `stopped-queued` one with a message in its queue, which Esc puts back in the box, `working-sending` one whose message has its
key pressed and is not read yet, which Esc puts back too (`stopped-sending`), over any words that are there (`working-sending-draft`), `working-list` and
`working-list-closed` one with the `/` list open and after Esc, which only closes it (#6216).

`background-*` (#6127) are a turn that is over with something left: `-waiting` a command, `-helper-waiting` a sub-agent that ended its own
turn to wait for its command, `-helper-working` one at work, `-tasks-open` the `/tasks` list over the first, `-folded` 11 commands, of which the tray
shows 4 at 130 × 40 and 2 at 42 × 24, over `↓ 7 more` and `↓ 9 more`. They ran in `/tmp/work` on a
stand-in model, and nothing in them is written over.

Paths, ids and the conversation's words were written over with neutral ones of the same length. Every escape sequence, rule,
blank row and agy's own words are as captured.

`subagent-*` is agy's main screen while a sub-agent waits for a permission (`permission*`), opened with Alt+J
(`permission-opened`), with the main agent asking too (`main-question`), and after it was approved, denied or the sub-agent was killed. `subagent-quoted` is an answer that quotes
that screen. Its key is made up.
