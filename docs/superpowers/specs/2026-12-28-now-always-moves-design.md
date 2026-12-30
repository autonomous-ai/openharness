# Now always moves the agent (#6398)

Design, 29 December 2026. The core change was approved that day. On top of #6397.

**Aim.** Whoever presses `Now` has decided: one press moves the agent, whatever it is doing. It is refused only for the place
it goes to, or where there is no agent to move, and then nothing was stopped.

A restart that keeps the words in the box is another item, later.

**Tried** with throwaway code on Claude Code 2.1.358 and Codex 0.180.0, in Linux containers with no network and a made-up
model service. The built code there: 28 of 28 states moved, 90 runs with a message each had it once, and 27 stops of the service
in between ended right. On a hosted Mac (macOS 15.8), in a sandbox: 23 of 23 states moved and no command of the old engine was left.
Two of the first 54 messages there were said to be lost: an engine that a script starts (section 4), mended; 36 of 36 since.
On an Intel Mac (macOS 15.4): 42 of 42 switches and 47 of 47 messages right.
Windows is not tried yet.

## 1. What turns a Now back today, and what each becomes

| Today | With a person's Now |
|---|---|
| More background commands than it was told of | Goes. They stop, and the agent is told which |
| The pane didn't take Esc | Goes. No Esc is pressed |
| Still at work or asking 30 s after Esc | Goes at once |
| Unsent text in the box | Goes. The text is lost, as the line under the button says |
| The screen can't be read | Goes |
| Something typed or a turn begun meanwhile | Goes, once what is being typed is in (section 3) |
| The core doesn't know the agent yet | Stays: there is no process to move. Waits as today, and the consent is over |
| Not signed in there, no room, account being removed, open in two panes or another app, conversation not shared by both accounts, disk full | Stays a refusal, found before anything is stopped |

## 2. Whose Now

A new field of `accounts_switch`, `stopsWork: true`, says: a person pressed it, at a place that shows the line of section 5.
Without it a Now is exactly today's.

| Way in | Field |
|---|---|
| Desktop and phone: `Now` under a waiting switch, and Move all · Now | Yes |
| `harness switch --now` typed by a person; `--help` has the line | Yes |
| The same from an agent, a script or a routine, or where that can't be told; `harness_switch` with `now` | Never. As an agent's: stops the turn as today, and with background work running or not countable it is refused before Esc. The refusal says that the person can press Now |
| An older Desktop or phone; the dial (it offers no Now) | No |
| An automatic switch, an agent's switch of itself | Never a Now. Both stay as they are |

The consent is for the agent, its conversation and the engine it was pressed for, and for the one that follows it. It lives in the
service's memory for 20 s, counted until the core is asked to end that engine, and ends with the service. A move not asked for by then, or whose
agent runs another engine, waits for the turn's end, and its row says so. In another conversation the switch is over, as today.
An older `harness` command sends no field and gets today's Now. A script counts as an agent (`by: 'agent'`), with an agent's other
refusals.

**Move all** covers the agents that ran as it was pressed. Four go side by side, each with a consent made as its own move
begins. One that wasn't reached is named with the reason, as today. The record of a Move all names one agent under way today; it
names up to four, and a service that finds the older form reads it as one.

## 3. The core: what every restart does

No new file, nothing on disk, no new state. The first two are the same for a plain Restart, a move to a grid or another terminal
host, and a Now: there is one pane swap (`core/agents/swap.ts`), and they are in it. A plain Restart ends and loses nothing more than before.

1. **The turn it cut is over.** Once the new engine is up, the conversation is read, as after every restart into another home. For
   Claude Code and Codex a turn still open in it is ended there, once, as a Stop ends it: no ring and no recap. The other engines
   that keep a file had this already, and one with a database is as before. Its question and sub-agents end with it. One that had
   ended just before, with nothing of it left at work, is told as ended; one whose own last record says that it was cut, as cut. A turn that began
   after the restart is the new engine's, however late the reading. The turn is marked by its opening,
   as an Interrupt marks one (#6395), so a later reading leaves it closed; the same words can be sent again. A plain Restart is over
   once this was read, 5 s at most; it lets a message in with the new engine, as today. Where a sub-agent still ran, or the lead went
   on after one, the turn is told as cut. A plain Restart left the row Working,
   or blank, until the next message. So did a resume of an agent that ended in the middle of a turn: mended too.
2. **What is being typed goes in first.** Before the first signal: until nothing has been typed for 0.5 s, 3 s at most. No message
   begins meanwhile: one sent then waits for the new engine, and one with pictures until that is on the agent's row, as it goes in by
   several writes. Claude Code
   writes a message down about 0.1 s after its prompt hooks are done, ours among them: 63 to 110 ms after its Enter, and up to 1.5 s on
   a computer that is very busy. Stopped before that, it is lost. The 0.5 s
   count from the end of the last write into the pane, a window's keystrokes too, and for a message Harness typed from the engine's
   own word that it took it, where its contract has such a word: with none just before, a restart goes at once. After 3 s it goes on, and what is
   being typed or not taken then can be lost. A message sent while a home restart is under way waits, 88 s at most, and is delivered or
   given back to its sender with the reason.
A restart into another home still goes only at rest, with the size of the transcript as it was copied. The core has no word, rule
or record for a Now: the service makes one of two restarts that anybody can ask for (section 4).

## 4. The accounts service

1. **Two restarts.** Every check of the new account first. An agent at rest is then moved as in any switch, by one restart. Any other
   gets a plain Restart where it is, the one of its menu, which waits for nothing. It is at rest after that, and is moved. No Esc in any
   state: pressed at a question it is kept as the person's no, and it starts what waits in the queue only to cut it off again.
   - **A message between the two** is the agent's, on its old account, like any other. Where it began a turn, the core refuses the move
     with nothing stopped, and that engine is restarted too, three times at most. One sent during a restart is held by the core.
   - **What the old engine left running.** A Codex's commands outlive a plain Restart on a Mac. So the service notes what that engine
     started, until it ends, each by its pid and its start, and ends those and what they started since, nothing else. One that doesn't
     go is said, as a command that didn't stop. Nothing is ended while that engine still runs, or where that can't be told.
     A program whose own shell had gone before the press (`npm run dev &`) runs on, as after any Restart: nothing links it to the agent.
   - **An agent in a folder that is no account now** comes back on System default, as from any Restart. Where that is the account it goes
     to, one restart is all; else System default's sign-in is the one looked at first.
   - **An account that is signed out** would come back to a sign-in, from where no agent is moved. So a Now stops nothing of a working
     agent there, and it waits for the turn's end.
2. **The words to go on, first.** Once the agent is at rest on the new account: `Continue where you left off. …`, with the
   commands that stopped, as today. Also where it is already at work on another agent's message. Only the person's own words,
   taken by the new engine, replace it.
3. **Then what waited in the engine,** in order, each once, under an id that stays the same for that message. Of Claude Code's own queue the
   conversation's file has a record as a message joins and as it leaves. It is read for each engine that was ended. Replayed: joined, at the end; begun as a turn, the
   oldest; taken or removed, by its text. Only records from the start of the engine that ended to the start of the new one,
   both by the process's own start time. What left the queue counts for nothing;
   more than 1,000 waiting at once, or 4 MiB, is not followed. The engine's own notices (`<task-notification>`) are left out. A shortened paste
   is whole there, in a tag that is taken off. Only the person's own messages are sent again: any other that waited,
   as Claude Code marks it, is lost, and said so.
   **Codex** keeps in its memory what is sent while its model says nothing, and writes it into the conversation once the model does.
   But as each message is typed, it puts it in `history.jsonl` in its folder: the conversation, the second, the words. So what waited
   is what was typed since that engine's start and no turn took, in the order it was typed. One held to the end of a turn is typed down a second
   time as it is sent, alone or as one with those beside it: the message that a turn begins with settles all before it. After a stop, those
   that waited are back in the box. Whatever can't be told apart by that is lost, and said so, as is a picture. A message whose line comes
   up to 10 s after a turn took it, as on a computer that is very busy, is not sent twice: it is called lost. `!…` and `/goal` run at once, and wait for nothing.
4. A queue that can't be read whole, or holds a picture, is not sent again in part. A waiting command, of the engine's own (`/…`) or a
   shell's (`!…`), also as a paste,
   is not sent again either, as it could do its work at another moment than was meant; the messages beside it are. Where one is
   refused, the rest still go, for 60 s together. One the core can't tell the end of is not called lost. The row and `harness switch` say
   `A waiting message was lost.` of a message that couldn't be sent again, `A waiting command was not run.` of such a command, and
   both where both happen. The command's own text is never shown, logged or in the JSON. Where the old engine's start isn't known,
   nothing is sent, and the row says so only if the records show something waiting.
5. The text read from either file is outside text, and is copied nowhere: bounded (20 messages, 64 KiB for all of them together, the last 64 MiB of a file), never in a log.
6. **It stays after the first restart:** the move is refused, or the new account doesn't start. The row says so and what was stopped, as
   where a start fails today. The agent is told to go on on its old account, and what waited in its queue is sent again there, by the same
   rules. Nothing is typed at a question, such as a sign-in. Where the first restart is refused with
   the same engine there, nothing was stopped, and it waits as long as it would have without the Now; with another engine there it goes on.
   Whether it is there is asked of the computer's processes, not of its row, which can name an engine that ended.
   Where it leaves no engine, the agent is a stopped one once the core takes its row off, and once it is started again its row says what was lost. The line stays past the turn the agent goes on with.

On a Mac a process's start is known to the second only, and the old engine's last records and the new one's first can be of the
same second. The new one's are the last of them, from where they can be an engine's first: its own notices alone, in a queue of
their own. Every other record of that second is the old one's. A
message that the conversation shows as begun in that second is not sent again: it is said to be lost. So is one that came in that
second and left the queue after it.

Codex's history has whole seconds everywhere. A message held through a restart is typed into the next engine at once, in the second it
started: whatever that engine took of that second, then or later, never waited in the old one and is not sent again. Where the same
words were typed again later, or the next engine still runs and can hold it, it is said to be lost.

An engine that a person's own script starts, after half a second or more of its own, has no name on its row as the first restart
ends. Its start is then taken from its row once that names it, and only where it had begun as the service looked, just after.

**The switch ends another way, or the service stops meanwhile.** The record on the disk names each engine
a restart ends, when it began and when the next one did. A service that starts again asks the core how that restart ended, moves the agent
where that is still to be done, tells it to go on and sends what waited, or, 30 minutes later or where it
had begun to, sends nothing twice and says that a message was lost where one waited. So does every other end of the switch: no
engine starts, the lab's own screen, another conversation. What was lost stays on the row through the turn it goes on with, or until `Dismiss`.

**Named limits.** Some messages to a Codex are in no file while they wait, and are lost with nothing said: those it puts in its queue of
follow-ups, as with Tab, and with Enter while only a `!` command runs, while a plan is being written, while a menu is open, or in the moment
before a turn starts; every one where Codex's own history is turned off (`[history] persistence = "none"`); one of more than 1 MiB. So is a message that
an engine has not said it took 3 s after it was typed, one typed on a Harness Device or by hand in the terminal less than about a second
before a Now on a computer that is very busy, or typed by Harness right after such a one, and one whose person's own prompt hooks take longer than ours.
A message whose typing outlasts the 3 s, as a picture's on such a computer, is typed no further, and its sender is told that it was not sent or
could not be confirmed. Codex says no such word: one entered just before it is stopped is told sent. Where an engine that has such a word does not speak, its hooks being
off or the message being a command, a restart less than 3 s after a message waits for the rest of them. A message that begins with a tag is not sent again: the queue is lost, and said so. A switch that the service finds again
more than 24 hours after it was cut short is over, and its row says nothing of it. One that the service finds again with the agent in a
conversation of another project folder says that a message was lost, also where none waited. Another agent's message
sent after the press, or one that Harness itself still held then, comes before the older ones that waited. Half an answer on the screen is written again by the agent.
Around a sub-agent's work a restart can tell a cut turn as ended, or an ended one as cut: where the lead that a sub-agent woke has
written words and its next call isn't written yet, where a sub-agent's end is heard late, or where the new engine starts one at
once. Only the ring and the recap go by that. A Restart that the person presses before the service has seen the next engine
is taken for the Now's own: its engine is stopped too if it is at work, a message they typed again there comes a second time, and one
that waited can be lost with nothing said.
A Codex agent in a folder that is no account now, with a copy on System default, comes back on that copy: what its old file took
between the Restart's look at both and the old engine's end is not in it, as with any Restart there today, now 3 s longer at most.

## 5. What is said

- **Before the press,** one line under `Now`, true in every state: `Stops everything it runs. Unsent text is lost.` (Move all: `they
  run`). It replaces the count in the button. The same on Desktop, phone, Move all and in `harness switch --help`.
  Only the text in the agent's own terminal is lost: a draft in the chat box of the phone or the Desktop stays whole, with its
  own test.
- **After, to the person:** nothing after a smooth move. A line only for a command that didn't stop, a waiting message that was
  lost, a waiting command that was not run, or back on the old account; the first three have `Dismiss`, as #6380 gave the
  first. `harness switch` says the same lines, also where it
  ends in a refusal because the new account didn't start.

## 6. Data

No new file, and no text of anybody's. A Move all's record names up to four agents (section 2). The switch's record says of a Now that stops work which engines it
ends, three at most, when each began, which conversation it was in and, of a Codex, the folder it ran in, so that a service that starts again can finish it, and types nothing
into another conversation; the consent itself is not in it. Measures: a
Now's end, its seconds, messages sent again as a count, whether the 3 s were used up. No text, no ids.

One of a Move all that a service restart leaves unsettled shows `unsure`, as any switch does today. An older service, after going
back a version, drops a record in the new form: that Move all ends there, and the agents it had not reached stay. The release
note says so.

## 7. Tests, red first

- **Core** (`swap.spec.ts`, `restartHome.spec.ts`, `transcripts/attach*.spec.ts`): through a plain Restart and
  a move: the quiet 0.5 s, the 3 s; the cut turn, its question and sub-agents stay over at the second reading, and the next turn is told.
- **Service** (`switcher.spec.ts`, `messageQueue.spec.ts` of both engines, `held*.spec.ts`, `services/accounts.spec.ts`, `askByLabel.spec.ts`, `mcp`): table 1 and table 2, row by row; no Esc;
  every refusal of the place before the first restart; each thing that can come between the two; the words first, then the queue, once, in order; what can't be read is said;
  the consent's end by time, engine and restart; 40 agents, four at a time.
- **Apps:** clicks on Desktop and phone; the line in both looks; the field is sent only from places that show it.
- **End to end:** the switch cases and the message cases of the tries, on Linux, macOS and Windows, with seconds.
