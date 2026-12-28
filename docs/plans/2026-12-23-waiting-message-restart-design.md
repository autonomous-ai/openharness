# A message that waits for an agent isn't lost when Harness restarts (#6058)

Status: approved by the leader and the PM, 2026-12-23. The build waits for #6057. It builds on #6057's `messageId` and `message_outcome`.

**No message text is stored,** nor anything made from it, such as a hash or a length. One mark on the agent's registry
row is all that is kept. The person's text stays in the app that sent it (#6057).

## Why

Measured at main `93e77d3b14`, isolated daemon, stand-in engines, a stop and a start:

- Antigravity, a turn open or a permission open in it: the waiting message was lost, 6 of 6, and nobody was told.
- Claude Code and Codex, typed with its Enter held back: the words stayed in the box and the next message was sent
  joined to them, 6 of 6.

What waits is only in memory: the queue in `cli/src/lib/sessionInput.ts`, which 13 of the 16 engines use while a turn is
open (the dial's words wait there too, under `dial:` ids), and the words in a box in `cli/src/core/leftInBox.ts`. The
Wi-Fi device has a queue of its own (`cli/src/core/deviceInput.ts`) and, by its code, is told `DAEMON_RESTART` after one.

## What must hold

1. Harness types a message once at most. After a restart its sender hears what became of it, or their app says it
   doesn't know. On `harness stop` an app on the relay is in the second case: its connection stops beside the core.
2. Words Harness left in a box are not joined to the next message, but for the open cases below and the 24-hour bound.
3. Harness never clears or sends a person's own draft.
4. A teammate's message keeps what it has today.
5. With nothing waiting, a stop and an update take no longer than now.
6. A mark never holds an agent for good.

Not goals: typing a waiting message after the restart; an engine whose box Harness doesn't read (all but Claude Code, Codex
and Antigravity), where words left in the box are joined to the next message today even without a restart.

## A. At a stop or an update: answer what waits

One step, first in both teardowns, while the connections are open. From then on the controller takes no new message.

| The message is | It gets |
|---|---|
| waiting, never typed | `refused`: "Harness restarted before this message was sent. Send it again." |
| being typed | up to 1 s to finish, then as one of these rows; not over by then, by the last step its pane told of: paste not begun `refused`, Enter not begun `in_prompt`, else `unknown` |
| in the box, its Enter not pressed | `in_prompt`, with today's words, and the mark (B) |
| sent with Enter, its turn not seen yet | `unknown`; the app looks in the conversation (#6057); the mark (B) |

- An older app hears the same words in `error`, as for any refusal.
- The dial's waiting messages are refused as deliveries (`rejected`). On `harness stop` the devices, signalled beside the
  core, wait for that answer before they close, about 1 s at most and only while words of theirs are unanswered. Today
  each ends as `unknown` there (`cable/paneDelivery.ts` `stop`), which the dial does not show, by its code.
- `team:` deliveries that weren't typed are left alone: their mailbox takes them back when it meets the new core, and a
  refusal it doesn't know would end them as unconfirmed. One that was typed, or may have been, tells its mailbox so, or it
  would be typed again.
- An agent's first task not typed yet goes back to its row.
- With nothing waiting the step returns at once: no wait, no write.
- A message the person's Stop came before (#6050) is told of that Stop, as with no restart, and never of the restart as well.
- After its answer nothing goes in, on any engine: a message still being typed after 1 s stops where it is, its Enter
  unpressed, and one whose paste has not begun is never pasted. A message still being typed for an agent closed
  meanwhile is answered too. Whatever is marked, at a stop or before, whoever sent it (the dial's own route included), is
  marked only in the process it was typed into, noted as its paste begins. A look at the box that may press an Enter
  held back is waited for as a message being typed is, and answered by whether that Enter began. A Stop whose key isn't
  in yet, one that waits for the pane included, presses none, and the person reads "Stop did not reach this agent." Nor
  is any other key of Harness's pressed: the clear of an engine's echo, or an Enter pressed again. Nor is a command of
  the engine's own typed: not Codex's `/stop` after a Stop (#6069), whose person is told how to end what still runs.
- A plain Terminal's messages (#6067) wait outside `sessionInput.ts`, for the pane or for its move: the same step answers them
  the same way. One being typed is waited for up to 1 s, then answered by how far it got, as above.

## B. The mark: Harness's words may be in this box

One optional field on the agent's registry row: which engine process it was typed into, and when. Only for an engine whose box
Harness reads: Claude Code, Codex and, since #6050, Antigravity.

**Set**
- when a message's Enter is held back, or was never seen taken;
- at a stop, for a message in the box or sent with its turn not seen yet (A);
- when a Stop put a teammate's words back in the box (#6050), or may have: its key was on its way as Harness stopped. The
  person's own message sent into the turn it ends is marked too then. Put back by a Stop that has settled, it's their draft,
  as with no restart.

A plain Terminal has no mark: its line is the shell's, which Harness doesn't read, and words left there with their Enter held
back are joined to the next message with or without a restart, as their sender was told when it happened.

**Removed**
- once the words are seen to have left the box, as `leftInBox.ts` sees it today;
- at the first read that finds the box empty. The box is read when a message comes and when a turn begins, never on a
  timer. A person who presses Enter begins a turn; one who clears the box leaves it empty;
- when the row's engine process is another one, or the row goes;
- 24 hours after it was set, whatever the box shows. Words this daemon typed itself and can still send are sent, however
  old, as today. The ways out above take one act of the person's, who was told
  which. A day later a mark still standing is more likely wrong than right, and a wrong one blocks every message to that
  agent. The cost: if Harness's words really are still there after a day, the next message is joined to them.

**While it stands after a restart** and the box isn't empty, the next message waits, as it does today behind words
Harness isn't sure of, and its sender is told: "Waiting: words are still in Claude Code's prompt. Clear them there."
Never to press Enter: Harness doesn't know they are a whole message (#6162 review), and sent there, the same message goes again
as the one that waits (#6394). It goes on
by itself once the box is empty. This
replaces the refusal in my sketch: waiting is what the core already does without a restart. A teammate's message
already waits for an empty box.

Harness never presses Enter on a box because of a mark: without the text it can't tell whose words they are.

**Open:** a row with no process identity yet can't be marked. Words left then can be joined after a restart.

**One wrong hold is possible.** The person clears Harness's words with no turn beginning, then types a draft of their own
before the box is read again. Their next message from the app waits, with the words above, until they send or clear that
draft.

## A crash or a kill, step by step

No step runs, so the app gets no outcome. It then follows #6057: look in the conversation, else say it doesn't know and
keep the text. Harness types nothing by itself after a restart, so only a person can send it again.

| The crash comes | In the box | If the person sends it again |
|---|---|---|
| while it waits | nothing | typed once |
| after the Enter was held back | the words, marked | the same message sent again: its one Enter (#6394). Another waits behind them; they send or clear those first |
| between the paste and the Enter | the words, no mark | the same message sent again: its one Enter, or it waits where the box does not show it whole (#6394). Another: **typed behind them, and sent as one** |
| after the Enter, the turn in the conversation | nothing | the app finds it there and doesn't offer it |
| after the Enter, not yet in the conversation (queued in the engine behind a turn) | nothing | **it could be sent twice** |

Two rows stay open. Between the paste and the Enter, another message than the one left there is still joined to it; closing
that would take a registry write before every message, too much for a crash in those few seconds. The last row can't be closed
from here: neither Harness nor the app can see the engine's queue. In both the app says it doesn't know, and the person
decides. An app closed at that moment, or at a stop, loses its text, as today.

## Design (docs/feature-design-rules.md)

1. **Growth.** One field per row, never a list; no file or store of its own. Set, removed and lost as in B; deleted with
   the row. The queue keeps today's limits: 8 messages and 24 KB per agent, 5 minutes each.
2. **Concurrency.** The mark changes under the pane's write lock, as the box does, so no two messages set or remove it at
   once. A row write that fails is logged by name and tried again by the registry; the message is not held for it.
3. **Read cost.** One look at the box when a turn begins, only while a mark stands. Nothing else is read.
4. **Scale.** The registry is written for a mark only when an Enter is held back, was never seen taken, or at a stop with
   such a message. An ordinary message writes nothing more than today. An
   app's `/clear` does twice, set and taken away, as its turn is never seen.
5. **Compatibility.** The apps read #6057's frames only. Each reader of a registry row is listed in the plan; the mark is
   never on the agent's frame.
6. **Migration and rollback.** None needed. An older release ignores the field and may drop it at its next write of the row: the
   next message is then joined, as before this change. A mark that stays goes at the first empty read.
7. **Audience.** The registry file is already private to the person. The mark holds a process identity the row already
   has. The words go where a refusal goes today.
8. **Identity.** Nothing runs as anybody new.
9. **Failure.** The step at a stop is bounded at 1 s, inside the 2.5 s a stop has; past it the message is `in_prompt` or
   `unknown`, never silent. An app not connected at the stop, or on the relay at a `harness stop`, follows its
   reconnect rule.
10. **Platforms.** macOS, Windows and Linux alike.

**Logs:** counts and states only. No text, words or `messageId`, with a test over a stop with messages waiting.

## Approaches

1. **Answer at the stop, one mark, no text (chosen).** Nothing new on disk that a person wrote; the core gets no second queue.
2. **Save the text and type it after the restart.** The message arrives without the person, but their text is on disk, the
   core gets a second queue, and after a crash it can't always tell typed from not typed.
3. **Carry it in the teammates' saved deliveries.** A hook can hand those over as a teammate's words, they enter the tab's
   history, and they sleep when Agent Messages is off.

## Tests, red first

Over a real stop and start with stand-in engines:
1. Command Code, a turn open (Antigravity takes typing mid-turn since #6050): answered `refused` once, never typed after.
2. The same with a permission open in the turn.
3. Claude Code and Codex, a turn open: still typed once (green today).
4. Claude Code and Codex, Enter held back (#5716's case): `in_prompt`, and the next message is never joined.
5. The dial's waiting message, for Command Code (a turn open) and Claude Code (a draft in the box): refused, not silent. Red
   today, 4 of 4. It runs on Linux, and on a Mac whose screen belongs to the account that runs the test.
6. A teammate's message waiting over the restart: delivered once (green today, by its code).
7. The update's teardown as well as the stop.
8. A kill after an Enter was held back: the next message isn't joined.

Any order of messages, Stops, dialogs, slow panes, moves and closed agents, then a stop: from fixed seeds, through the real
input code (`cli/src/core/inputRandom.spec.ts`).

Units: the mark goes at an empty read, at another process, after the person's Enter, and at 24 hours; the stored row
holds no text, hash or length; nothing waiting means no wait and
no write; no text in any log.

**Times:** a stop and an update with nothing waiting, before and after, side by side.

**Core review, naming the line hash:** `sessionInput.ts`, `leftInBox.ts`, `registry.ts`, `hostMove/gate.ts`, `core/input.ts`,
`main.ts` (two teardown lines and the mark's wiring).
