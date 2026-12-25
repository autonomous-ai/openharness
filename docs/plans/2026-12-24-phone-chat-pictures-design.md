# Phone chat: a picture stands in the box until Send (#6162)

By reading the code of `review/6149` (`47d00051d8`), which this goes on top of. Nothing is built yet. A fresh
builder read the first draft; what they found is worked in. **Decided on 24 December: a picture goes in by the clipboard and
Ctrl+V, not by its path.** The proof for that, **P0**, ran the same day with the real Claude Code and Codex on Linux and
passed; its numbers are in here. A Mac's clipboard is still by reading.

## What it is for

A person picks a picture in an agent's chat and sees nothing, so they think it wasn't picked. In fact it is already in
the agent's own prompt, on the computer, where they can't see it or take it back. It should be as in any chat: picked, it
stands in the box; Send sends it with the words; if it doesn't go, it is back in the box.

## The idea

1. **Put down.** On Send, each picture and file goes to the computer as a file. Nothing is typed anywhere. New harness
   sends its files over the same line today.
2. **One message.** Once all are there, the phone sends one message as today: the words, and under them the path of each
   file, one a line. The computer puts the pictures in one by one, then types the words as it types every message, with the
   same looks for an open question.

So a picture that never arrives needs no cleaning up: nothing was typed yet. And as the message is plain text, the
computer's queue, its held messages and its restart carry it as they carry every message now.

## How a picture gets into the prompt

**By copy and paste, as today: the computer's clipboard, then Ctrl+V. settled.** For each picture in turn: onto the
clipboard, Ctrl+V, wait until the agent's box shows one `[Image #n]` more. Then the words, a last look, Enter.

Files that aren't pictures go as their path, under the words. Where there is no clipboard (Windows, WSL, Linux without a
screen, a Mac nobody is signed in at) the phone keeps today's way: pasting a picture's path there comes as an item of its own,
with its own proof.

**One clipboard for the whole computer** makes three rules:
- **One picture at a time on a computer,** from the clipboard's write until its mark shows, over all its agents, and the
  terminal's own picture key waits in the same line. So no agent gets another's picture. Words alone wait for nobody.
- **Still ours when the mark showed.** A mark says that a picture came, not whose. So before Enter the computer knows that
  nobody copied anything in between, without reading what they copied:
  - Linux: the program that holds the clipboard (`xclip`) runs until somebody else copies. It still runs: ours. It may say
    "done" before it holds the clipboard, so a picture counts as written only once the program that held our last one has
    ended. Where none of ours runs it is written twice, and the end of the first proves the second.
  - Mac: the clipboard counts its changes. The count after our write and the count at the mark are the same: ours.
  - Else the message stops: what stands in the box is taken out, nothing is sent, and it is back on the phone.

  This is careful on purpose. Where somebody copied in between, our picture had often gone in all the same (P0: 18 of 32 in
  Claude Code, 20 of 32 in Codex), but nobody can tell whose stands there without reading what was copied. So the pictures
  come back although they may have been the right ones, and **the phone never calls that a failure,** of the picture, the
  agent or the person: it says what happened and that Send does it again.
- **It stays there afterwards,** as today: the last picture lies on that computer's clipboard until somebody copies
  something else, in place of what they had.

## What a person sees

```
Picked                              Sending                            In the chat
+-----------------------------+     +-----------------------------+            [ 2 pictures     ]
| [pic x] [pic x]             |     | [pic o] [pic]               |            [ Fix the button ]
| report.pdf                x |     | report.pdf                  |                       Waiting
| Fix the button              |     | Fix the button              |
| (+) Claude Opus    (mic) (^)|     | (+) Claude Opus    (mic) (x)|
+-----------------------------+     +-----------------------------+
```

- **Picked:** a small picture; a file as New harness shows it, its name and a cross. In the order picked. A spinner while
  the phone makes a picture ready, a tap opens it large. Send waits for the spinner.
- **The box stays low,** with the keyboard up too: the pictures stand in one row that scrolls sideways, files at most
  three lines, then they scroll. Ten of either don't push the conversation off a small iPhone.
- **The cross** is a 44-point target, and a near miss on it doesn't open the picture.
- **Photos** lets the person choose several at once, up to the 10.
- **Sending:** everything stays in the box until the computer has it all, a spinner on the one on its way. Send is a cross
  that stops it. Nothing was typed, so stopping leaves nothing behind.
- **Sent:** the box is empty, and the message stands in the chat with "1 picture", "2 pictures" or the file's name over
  its words, the app's picture icon before it, and Waiting as #6149 has it. Read back later it looks the same, in place of
  `[Image #1]` or a long path.
- **It didn't go:** pictures, files and words are in the box again, in their order, with the line that says why.
- **A picture alone** can be sent.
- **The spinner beside the microphone goes** (settled with #6149's pictures): `Working…` and Stop say it already.
- **Left and opened again:** the box still has them while the app runs. Closed for good, they are gone, as no copy is kept.

**The look** is the app's own: the box and the bubble as they are, New harness's row for a file, the 14-point spinner and
cross. New is only the small picture, which goes into the design doc and its gallery with this.

**When it doesn't go**

| What happened | Pictures and words | What it says |
|---|---|---|
| Before anything was typed: the line broke, the person stopped it, another window took the terminal | back in the box | ✗ not sent *(as today)* |
| The agent asks something when its turn comes | back in the box | the computer's words of today |
| The agent didn't take a picture: nothing new stands in its box, or it was taken out again | back in the box | Not sent: Claude Code didn't take the picture. |
| Somebody copied something on the computer in between, and it was taken out again | back in the box | Something else was copied on the computer just then. Send it again. *(in the quiet colour, no error)* |
| The same, or a question between two pictures, and one still stands in the prompt | back in the box | The picture may still be in the agent's prompt. Check before adding it again. *(as today)* |
| All of it is typed, and a question holds its Enter | in the agent's prompt, so not in the box too | the computer's words of today; it presses Enter once the question is gone |
| Nobody can say: the computer restarted while typing | looked for in the conversation, as words are today; not there: back in the box | This may not have been sent. Check the agent first. *(as today)* |

**Other words:** `Up to 10 at a time.` · `Over 50 MB not sent yet. Send or take off some first.` · `report.pdf is over 20 MB.`
*(as today)* · an older computer, and another agent than Claude Code and Codex, right after picking: `The picture is in the agent's prompt on the computer.` · back after the app was closed:
today's line, then `Its picture wasn't kept. Add it again.`

## Bounds

- **10 pictures and files** in a message.
- **A picture** goes as PNG, at most 1,600 pixels long and 8 MB, as today. **A file** is at most 20 MB, as today.
- **50 MB** for everything unsent on the phone, over all agents, waiting messages included. Past it a new one is refused;
  nothing already there is dropped to make room.
- **On the computer** 24 hours and 500 MB (below).

## A picture's place and time

- **Photos and Camera: taken out.** The phone draws the picture again as PNG and sends only that, so place, time and
  camera don't go along. By reading; a test with a photo that has them proves it.
- **Turned pictures** must stay upright and not squashed. The code gives the new size before the turn is known, so this
  gets a red test first.
- **Files: sent as they are,** name and bytes. Someone who adds `logo.png` to a project wants that very file. A photo
  chosen under Files keeps its place and time.
- **The phone's own copies.** The system's pickers leave the original, place included, in the app's cache folder. The app
  deletes that copy once it has read it. It doesn't today.

## On the phone

- What the box holds lives beside its words in `SentMessages`: per agent, in memory alone. Never in `sent-waiting.json`, a
  log or a measure. Of a waiting message that file gets only how many pictures, and the files' names.
- They go where the words go today: out of the box as the message begins, back with it, off again if it turns out read,
  unless the person changed the box meanwhile. A box with pictures and no words counts as full everywhere an empty text
  counts as nothing today: Send, the guard against a double tap, the lines over the box, what comes back.
- **Send** takes the terminal back first where another window has it, as today's Send does, and the upload runs in it.
- **Leaving the page** doesn't stop an upload. Opening another agent, or swiping on, closes the panes nobody looks at; one
  with an upload in it is closed when that ends. The line gives up after 30 s without an answer, as today.
- **Taken over, or the line lost, in the middle:** not sent, all back in the box. It isn't resumed.
- **A message with no words** ends its wait by its marks: a line that is only N pictures is the earliest waiting one with N
  pictures and no words; a file by its name. Two the same are two, in order, as #6149 has it.
- **The mic.** With pictures in the box and nothing typed, the spoken words go with the pictures: pick a screenshot, say
  what is wrong. With words typed too, the box stays as it is and the spoken message goes alone, as today.
- **A message that starts with `/`** goes alone and the pictures stay: behind a picture it is no command.
- Reused: `HarnessAttachments` for picking, bounds and words; the preview page's zoom for the large picture.

## On the computer

- **Upload:** `terminal_chunked_upload_begin` gets `keep: true`: write the file, type nothing, answer with its path, as a
  pasted file's answer has it today. The same chunks and answers as now. A name with a line break in it loses it.
- **Message:** the frame doesn't change. Its last lines may be paths of files in the computer's own drop folder. One of
  those that is gone, or a link, refuses the message.
- **Who may put files down and name them:** the owner's own app on a phone or in a browser, and nobody else. Another computer of the owner's has a
  session of the same kind, and the agents on it speak over it, so "the owner, from outside" is not enough. The gateway tells
  the core which session is such an app's, from the kind its key was paired under: one optional word on the session,
  `viewer`, in `core/api.ts`. Nothing is stored and nothing new leaves the computer. A session without the word, as one paired
  by a code alone until the account's list names it and it connects again, keeps today's way. The kind is what a key said of itself
  when it was paired: it tells an app from a computer, and doesn't stop a computer of the owner's that lies, which has the owner's
  rights here already.
- **Typing, for Claude Code and Codex.** The message writer takes the pictures' lines off the text and, before the words:
  1. waits for its turn at the clipboard, then looks for an open question;
  2. puts one picture on the clipboard, looks again for an open question, presses Ctrl+V, waits until the box shows one `[Image #n]` more, and sees that the
     clipboard is still its own; then the next;
  3. pastes the words and what other paths are left, or nothing if there are none;
  4. looks as today before Enter, and that every picture still stands there.
- **An agent that was just opened.** Codex takes no picture while it starts, though its box stands there and takes words
  (its own code: `tui/src/startup_draft.rs`, 0.180.0). So where nothing at all shows within a second, the picture is put on
  the clipboard and Ctrl+V pressed again, **up to 15 seconds,** and only then it counts as not taken: all is back on the
  phone. Each try waits its own turn at the clipboard, so an agent that starts keeps no other agent waiting. Before **every**
  press, the fifteenth too, the same looks: no open question, the box as it was. A dialog can open while a Codex starts. A picture that shows twice is a failure, never sent. For the
  person the message is Waiting, as any other. **Measured:** first pressed half a second after the box shows, the picture was
  in once and right 50 of 50 times: a new Codex after 1.6 to 2.7 s, a resumed one at the first press, one with its status
  line changed after 1.7 to 2.8 s, one opened beside eight others after 1.7 to 3.9 s, and on 2 cores after 6.5 to 9.7 s. A
  fixed wait would not do: a single press was dropped at 0.5 and 1 s each time, and on a busy computer at 2 s too. Codex's
  status line shows its model only once it takes pictures, but a person can change that line, so nothing leans on it.
  Claude Code took all, from half a second on.
- **60 seconds for the whole message,** however many pictures it has, and the first one that fails ends it. While it runs
  the message stands in the chat as Waiting, and the phone doesn't give up on it: the computer says that it is going in.
- **A message without pictures** is typed as today: the same calls to tmux in the same order, shown by a test, and its time
  before and after. Every message takes that way.
- **Two in a row.** Codex ignores a second Ctrl+V within 250 ms of the last, and an ignored one starts that anew
  (`tui/src/chatwidget/clipboard.rs`). So there are 300 ms between two presses into one Codex. Without them the
  second picture was lost 20 of 20 times.
- **One isn't shown in time.** Two cases, told apart by the box and logged by name. **Nothing new in it:** the agent took no
  picture, also where the agent can't reach the clipboard that Harness writes to. **Something new, but no mark we know:** a
  new version names pictures otherwise. Then nothing is sent, and the phone says that the picture may still stand there.
- **Taken out** by Backspace until no mark is left (10 of 10 in both agents, a draft kept), if the box was empty before and nothing asks, and the box has to read empty.
  Else it is said that the picture may still stand there. A draft of the person's own is never cleared, as today.
- **A question between two pictures:** nothing more is put in, nothing waits for it, and the phone is told what may stand.
  **Claude Code's permission is the one exception:** over a box that holds something it says `Send or clear your message to
  answer`, takes no answer, and leaves the keys to the box. There the pictures are taken out at once, so that the person can
  answer: only where that row of Claude Code's own stands, only while the box holds our marks and nothing else, a look before
  each Backspace, never another key, and it stops the moment the row is gone. After each one it waits until the box has changed,
  so that no key meant for the box reaches the dialog. Not changed within a second: it stops, the marks stay, and the phone is told so. That row is read once, by #6173 (`draft_open`).
  A clean-up hours later, when the question is gone, could hit what the person has typed since.
- **An answer to a question** waits 5 seconds at most for what is being written (#6176). So a question ends the pictures within a
  second, also while they wait for their turn at the clipboard.
- **How long it takes:** a picture shows about 45 ms after the press that takes it, 60 at the longest. Ten and Enter take
  0.8 s in Claude Code and 3.9 s in Codex.
- **Enter held back:** as today. What the later look compares is what the box shows, the marks and the words.
- **What counts as sent:** the turn's words against the message without its picture lines. Pictures before a message
  already count as that message (`sentBehind`); one of pictures alone is known by their number.
- **A stop of the computer's Harness** while pictures are typed is a step of its own, so it says "may not have been sent",
  never "not sent".
- **Every other agent** keeps today's way whole: a picked picture goes into its prompt at once, by the clipboard and Ctrl+V,
  and the chat says so (`The picture is in the agent's prompt on the computer.`). Harness can't read pictures in their boxes,
  so it can't know that one came, or whose. Each gets the new way once it can, as an item of its own.
- **The files** lie in `paste-drops` in the daemon's own data folder, readable by the person's account alone. Those the
  phone put down have names of their own kind (`picture-…`, `file-…`), so an older phone's text that ends in a path of the
  folder stays text. A picture that
  went by the clipboard goes once its message is read or has come back: the agent has its own copy (Codex's stays in the
  computer's temp folder, as with every picture pasted into it). One that went by its
  path, and every other file, goes after 24 hours, as today.
- **The folder's mend.** Today files go only when somebody pastes again, so the last ones stay for good. From now on also at
  the daemon's start and by a timer set when a file is put down, and past 500 MB the oldest go first, what a guest pasted before any of the owner's. **One that a message
  still waiting names stays,** whatever its age or the size: else a message that waited through a long turn is refused for
  its picture, which by then the phone may not have either. The terminal's own pastes land there too and get the same rule.
  No work while the folder is empty.
- **In the core,** since typing into an agent is the core's own work: `terminalStreamManager.ts`, `osClipboard.ts` (the turn,
  and whether it is still ours), `pasteDropFiles.ts`, `core/input.ts`, `sessionInput.ts` (the step and what counts as sent),
  and one new reading from the two engines' own code: the pictures in the box. The PM's yes is there, on P0's numbers.
- **Each way it fails has a name of its own,** in the log and in the counts, with no content: question open, not taken,
  shown twice, a mark nobody knows, clipboard not ours, over 60 seconds, not taken out again. So a new version of an agent
  that names pictures otherwise is seen on its first day.

**Whose agent**
- **Another account's agent** (a shared tab): its chat has no `+` today, and gets none. A guest's message is typed as
  text, whatever its lines say.
- **A computer shared with the person:** an agent started there runs as another user of that computer, who can't open the
  file. The phone knows such a pane, and keeps today's way there.
- **Any other computer of the person's:** the same as this one. A box not sent yet is this phone's alone.
- **An older computer:** today's way, and the chat says where the picture went. The phone knows a computer that can by its
  word `keepFiles`.
- **A system not proved yet** doesn't say `keepFiles`, so there the phone keeps today's way too. Linux with X11 is proved
  (P0). A Mac says it once its proof is done, the last commit of the computer's part. Wayland, Windows, WSL and no screen
  don't yet.

The terminal's own picture key waits its turn at the clipboard, and is as today otherwise. New harness and the Desktop don't
change.

## P0: the proof

The real Claude Code 2.1.358 and Codex 0.180.0 in Linux containers with a virtual screen and no network, typed into through
tmux as the daemon types, against a stand-in model that writes down what it is sent. Each test picture has one plain colour
of its own, so the request itself says which came, whose, and where. **All cases passed in both agents:**

| Case | Runs, each agent |
|---|---|
| A picture and words; two in order; ten; one alone; a file's path alone | 10, 20, 5, 10, 10 |
| Two while the agent works | 10 |
| A permission opens after the first picture, or after the words | 5 and 5 |
| Taken out again, a draft kept | 10 |
| Two that came over a slow line; the second never arrives, so nothing is typed | 5 and 5 |
| Three agents of one computer at once, taking turns (without turns 10 of 10 failed) | 10 |
| The person copies a picture, or words, in between: never taken for ours | 32 and 16 |
| An agent just opened (above) | 50 in Codex |

**Not proved there:** a Mac's clipboard and its count, `wl-copy` on Wayland, and the path where there is no clipboard. The
Mac's count comes first when the computer's part is built, on a pasteboard with a name of its own, never the person's.

## Tests

Red first for each line of the issue. On the phone: a click-through as a person does it (pick two, take one off, write,
send, see it wait, see it read; each row of "When it doesn't go"; leave in the middle of an upload and come back; a picture
alone; the mic). In the daemon: the order, all or nothing, a question before and between, paths outside the folder, a
guest's message, the files going, two agents at once with the picture key between, somebody else's copy in between. End to
end with the phone's real send, real Claude Code and Codex, over the slow and the cut line of P0. Pictures of the page:
picked, two with words, sending, sent, failed, in light and dark, on an iPhone and drawn as on Android.

## Order

1. **The computer's part,** a branch of its own, red first, out with a CLI before the phone's build. Its first commit proves
   the Mac's count and the order of the turns, on a pasteboard with a name of its own; the core's commit is read only after
   that. The core's commit stands alone: both readers of the core and a security read, at one head.
   It starts from `main` at `aa540c12d5`: #6153 and #6173, whose screen reading it stands on, and #6176, whose rules for the pane it keeps, are there.
2. **The phone's part,** on top of #6163 in the chat's one pull request. The build that has it waits until Macs say
   `keepFiles` (their proof green on GitHub's Mac): nearly everybody's computer is one.

Size: full, two components.
