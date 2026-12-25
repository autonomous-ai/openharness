# Phone chat: what stands between the words folds (#6163)

By reading the code of `review/phone-chat` (`60c49f4656`: #6149's phone half), which this goes on top of. Nothing was run
and nothing is built. A fresh builder read the first draft against the code; what they found is worked in.

## What it is for

A person opens the chat to read what the agent says. Between two things it says stand its commands, a line each, eleven
in one picture, all beginning `Bash cd /Users/…`. They push the words off the screen; so does a long paste of the
person's own. The chat should show what was said, and what was done in one quiet line that opens.

**Not in it:** a command's output (not sent to the phone, on purpose), colours in code, anything the computer sends.

## The parts, each a commit of its own

1. **The check mark.** Right behind #6149's commit, and out with it.
2. **A tool's words:** the agent's description of the command before the command.
3. **A run of tools is one row.**
4. **A long message of the person's folds.**
5. **Code gets a frame.** One ground in place of two comes with it.

## 1. The check mark

The computer holds a tool's end back while no terminal app is open, so a command seen live never gets its mark
([why](https://github.com/autonomous-ai/openharness/issues/6163#issuecomment-8036312798)). A page of history has it.

- **The chat owes a read** of its newest page (`readAgain`, #6149's) once the agent is no longer in its turn and the chat
  holds a tool that ran before its eyes and whose end it wasn't told. Told by that state and not by one event: a turn also
  ends by a cancel, or unheard while the phone was out of reach.
- **Once for those tools, and only the chat on the screen,** with the app in front and the computer in reach. Any other
  chat held open reads when it is shown, and one from the background when the app is back. Several turns owe one read. A
  read that fails leaves the chat as it is, and the next turn's end asks again.
- **What it costs.** I wrote on the issue that a page is 80 records; that is wrong. It runs back to the message that began
  the turn, so a turn's end sends that whole turn once more, each tool with up to 2,000 characters of output the phone
  doesn't draw. So there is a bound: a page that would hold more than 100 tools isn't read again, and the dots stay. Over the
  line a usual turn of 40 tools costs 50 KB, one of 100 costs 123 KB (the plan has the table).
- **The reading place.** `readAgain` finds a row it had by its words. A long path comes cut live and whole in a page, so
  such a tool would count as another one, and the older pages and the place could go with it. So a tool is found by its id,
  in this same commit; its mark and what it was given are then taken over from the page.
- A guest's copy is never held back, so it never owes a read.
- **Stays:** while the turn runs, a finished command has the dot.

## 2. A tool's words

- **The line:** the agent's own description where the tool has one, alone and without the tool's name. Else the name and
  what it was given, as today (`Read  mobile/lib/chat/chat_view.dart`).
- **Codex's patch** says the file it changes. Today it says `*** Begin Patch`.
- **Whole:** beside its line a tool keeps what it was given, the command, path or search, up to 2,000 characters. Seen
  live it comes cut at 200, which ends `…`; the read of part 1 brings the whole.
- **A guest** gets what they get today: the owner's computer sends a line with the command in it and no description.
- **The question card** is read off the agent's screen and doesn't change: the command first.

## 3. A run of tools is one row

```
Folded              >_ Edited 2 files, ran 9 commands  ›
One failed          >_ Ran 11 commands · 1 failed  ›
At work             ◌  Find where the phone draws the list  ›
Open                >_ Ran 11 commands  ⌄
                    ✓  Find where the phone draws the list
                    ✓  Read the evidence on the item
                          gh issue view 6163 --comments        <- this line was tapped
                    ✗  Bash  grep -rn onAnswer lib
```

- **A run** is every tool between two messages, whatever the message: also what Codex says on the way. Folded from the
  start.
- **What was done,** in this order, a kind with none left out: `Edited 2 files` · `ran 9 commands` · `read 4 files` ·
  `searched` · `used 2 tools`. What changes files comes first (the PM's point).
  - Edited: Edit, Write, MultiEdit, NotebookEdit, ApplyPatch, as the computer counts changed files today
    (`handoffChangedFiles.ts`). Ran: Bash, Shell (Cursor's name for it). Read: Read. Searched: Grep, Glob, LS,
    WebSearch. Used: every other, sub-agents and web pages too.
  - Files are counted by path: one file edited five times is one. Where a patch came cut, so that its files can't be
    counted, it says `Edited files`, without a number.
- **At work:** while the run is the newest thing in the chat and the agent works, the row says its newest step with that
  step's mark, the spinner while it runs. It says what was done once the agent says something or its turn ends. So the row
  doesn't jump between the two after each step.
- **Failed:** `· 1 failed`, never cut off, however long the rest. Quiet, as the PM asks. Red "only where the turn itself
  ended with an error" can't be told apart: a turn's end says only whether it was stopped. So quiet it is, never red.
- **A run of one** is its own line, in the same place and height. When a second tool comes, the run's row stands there.
  If the command was open, the run is open and the command is a line of it, still open, its text where it was.
- **Open:** each tool is a line under the row, with the mark it has today. A tap on a line shows what it was given, whole,
  under it, wrapped, in the code type. It can be selected. In the line the agent's description then stands whole; a tool
  without one has its name alone there, so what it was given stands once.
- **Waiting for a permission:** the row says the step and spins, the question card stands as today.
- **An older page** that begins or ends in the middle of a run joins it: one row.

## 4. A long message of the person's

- Over 8 lines as this screen and text size break them, the bubble shows 8 and `Show more`, open `Show less`, inside the
  bubble under the words. A waiting message too.
- Folded, the bubble doesn't scroll inside: a finger on it moves the chat.
- Select all, then Copy, gives all of a folded message.
- The agent's answers never fold.

## 5. Code

```
+--------------------------------------+
| dart                       [⇥]  [⧉] |     wrap · copy
| final rows = _rowsOf(items);         |
+--------------------------------------+
```

- **The head:** the language the agent named, else `Code`; then wrap and copy. Once copied, copy is a check mark for two
  seconds and a screen reader hears `Copied`.
- **Long lines** scroll sideways inside the block, as today. Wrap breaks them at the block's edge, for that block alone,
  and stays with it while the answer still comes. While it is on, its icon is in the words' colour: on short code nothing
  else shows that the tap did something.
- **One ground:** the block's. The second, darker one behind the words goes. Code inside a sentence keeps its own.
- Copy gives the code alone, as the agent wrote it.
- A quote stays as it is.

## The look: what the app has

| | From |
|---|---|
| The row and its lines | meta size (13), secondary ink, `AppType.caption`, as the lines in the chat's foot. The tool's name in it semibold. What it was given in the small code type, as today |
| Marks | 14 points: `>_` (`squareTerminal`, as New harness's Terminal), the four of today, chevrons as in the lists |
| `Show more` | the app's text button; the words are already in it |
| The code's frame | today's ground and corner (8), `Copied` as elsewhere in the app |
| New | the wrap mark, from the same set of icons |

No new colour or size. The tool's name goes from 17 points, bold, to 13, so a list of lines reads as one. The row, the fold
and the frame go into the design doc and its gallery.

- **Height:** the run's row, and a single command's, is drawn about 32 points high. A touch reaches over the 6-point gap
  above and below it too, which makes 44, the size of a target. A run of eleven goes from about 290 points to 32; a single
  command from about 26 to 32.
- **The lines of an open run** stand under each other with no gap to reach over: 36 points, picked from pictures of 36 and
  44. It reads as one list, and a wrong tap only opens the neighbour.
- **Large text:** the row stays one line and is cut at its end, before `· 1 failed`. A screen reader hears it all.
- **No motion:** a fold is there at once.

## The reading place (#6101)

- **Rows of the list are the run's row and, open, each of its lines.** So an open run of 200 builds only what is on the
  screen.
- **Reading further up:** the topmost line on the screen is held today, whatever changes under it. One thing is added: the
  row of an open run is never the one held while a line of it is in sight. Else older tools that join the run would come
  between that row and the lines being read, and push them down.
- **What was tapped stays under the finger,** at the end too, where the list is laid out from its foot and would push it
  up and away. The run's row, a line, `Show more` and wrap keep what is over them; what opens comes under it. `Show less`
  stands at the foot of a long message, so there the foot stays and the words over it come down.
- **A command open alone** keeps its text in place, and what is selected in it, as a second tool joins it: the run's row
  comes over it, and the lines over that go up by the row's height.
- **A long waiting message** that the agent reads while its middle is on the screen comes into the conversation folded,
  and the chat goes to the end, where it stands.
- **A page shorter than the screen.** Folded, a page is often a few rows. While the room over the oldest row is in sight,
  the page before it is read by itself, five in a row at most until the reader scrolls, and only in the chat in front. None
  comes by itself once the chat holds 750 messages and tools, half of what it keeps: past 1,500 the oldest go, and none
  before them can be asked for. One that failed is asked for again only by a scroll. The spinner turns only while a page is
  being read; its room stays.
- **The chat's own ends win,** in the same frame and with no spring: where the whole chat fits the screen there is nothing
  under the row to give way, so it moves up as far as the lines need. No blank room is made under the last message.
- After an opening at the end the reader is up, ↓ shows, and the chat doesn't follow. It follows again as today, once the
  reader is at the end: by ↓, by hand, or by a fold that brings them there.
- A screen reader's tap does the same as a finger's.

## How it is held

- `ChatConversation` keeps its items as they are, and beside them the rows drawn from them: a message, or a run. A run is
  an object of its own that stays the same while tools come to it, an older page joins it, its oldest go or the page is
  read again: it is known by the tools in it. So its row stays the same row, open or folded. A command alone is known by its
  tool, so it is the same row once it is a line of the run.
- What is open or wrapped lies on the message, the tool or the run, in memory. Kept while the app holds the chat (the last
  6 opened, as today); nothing is stored or sent. A waiting message opened folds once it is read.
- **Changed:** `chat_transcript.dart`, `chat_view.dart`, `chat_place.dart` (what a tap holds, and which row is held for a
  reader further up), the call for part 1 in `terminal_page.dart`. Two new files beside them: the run's row, the code's
  frame.
- **With the others:** the foot, the waiting bubble and `chat_place.dart` are #6149's, the question card #6150's. This goes
  on top of them, in the phone's one branch.

## Other ways looked at

| | Why not |
|---|---|
| The run as one tall row with its lines inside | An older page that joins it, or a tool that comes, moves the lines inside; 200 lines are built at once |
| Fold only runs of 3 and more | Two looks for one thing; a pair of long commands is what the picture shows too |
| Open while at work, folded when done | It grows and falls together under the reader each time |
| Tell the phone each tool's end again | Brings back about 12,000 messages a day for all apps, though most of the time no chat is open |

## Tests

Red first, by tapping as a person does, light and dark:

- **Check mark:** a tool told live without its end, the turn ends: its mark comes; the same by a cancel, and for a turn that
  ended out of reach; one read for two turns, and for an end told twice; none for a chat not shown, then one when it is;
  none in the background, then one; none for 101 tools; a long path stays the same row, with the older pages and the place;
  a failed read changes nothing.
- **Run:** folds, opens, folds; the step at work, then what was done; edited before read; one failed; a run of one, then
  two, open and folded; a permission in it; an older page joining it; read again while open; a touch in the gap above and
  below the row opens it; what a screen reader hears.
- **Place:** each of opening, folding, a line, `Show more`, `Show less` and wrap, from the end and from further up, by a
  finger and by a screen reader; in a chat shorter than the screen; a fold with an answer come meanwhile; a run that grows,
  and older tools that join an open one, while reading further up; scrolled away and back.
- **Message:** 8 lines and 9, in a narrow phone and in large text; copy of a folded one; a waiting one.
- **Code:** copy, wrap, no language, a language, in a list and in a quote; one ground.
- **Guest:** the same words as today in their lines.

**Smooth:** there is no Android emulator on our Macs, so by a widget benchmark: a chat of 1,500 items, half of them tools,
before and after, the same flicks from the end to the top: the rows built and the time per frame's build (middle, slowest
tenth, slowest hundredth). None may be worse by more than a tenth. Also the time to draw the rows from 1,500 items at each
event: under 0.5 ms. One real iPhone at the phone check. What was not measured (Android, drawing on the graphics chip) is
said on the issue.

**Pictures**, before and after, light and dark, iPhone and Android: a run folded, at work, open with a command
shown, its lines at 36 and at 44, `1 failed`; a long message; code, wrapped and not.

## Design (docs/feature-design-rules.md)

Nothing is stored, synced or newly exposed. 1. **Growth:** in memory, gone with the item; 2,000 characters a tool at most.
2. **Concurrency:** N/A, one screen. 3. **Read cost:** part 1's one page a turn, for the chat on the
screen, and none past 100 tools in it. 4. **Scale:** 1,500 items a chat, as today; measured above. 5. **Compatibility:** works with every computer out there; part 1 is what
older ones need too. 6. **Rollback:** none needed. 7. **Audience:** a guest sees no more than today. 8. **Identity:** N/A.
9. **Failure:** a failed read leaves the dots. 10. **Platforms:** iPhone and Android.

## Settled (24 December)

1. **At the end, a tap holds the row, and the chat stops following** until the reader is at the end again. Yes; else the
   row flies out from under the finger.
2. **The row is about 32 points high and is touched on 44.** The lines of an open run: 36, picked from pictures of both.
3. **The tool's name at 13 points,** and none before a description. Yes.
4. **Sub-agents count under `used 2 tools`.** Yes for now; the issue names five kinds.
5. **Past 100 tools in the page, the dots stay.** Yes, until the computer can send the ends alone.
6. **`1 failed` is quiet.** No red.
