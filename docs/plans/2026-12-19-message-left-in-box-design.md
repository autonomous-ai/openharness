# A message left in an agent's box is finished, never joined with the next one (#5716)

## Why

Harness types a message, reads the screen again, then presses Enter. When that second read fails, or a dialog opened in
between, it presses nothing and forgets the message. The text stays in the box, and the person's next message is typed
after it: the engine gets one prompt made of both. Shown on Codex and Claude Code (issue #5716).

A restart asked for while Harness first learns an agent's permission mode is refused with `AGENT_CHANGED`, though nothing
about the agent changed.

## The message

Claude Code and Codex, whose boxes Harness reads. The other engines keep today's behavior.

**Remember.** `core/input.ts` keeps, per agent, the words it typed without their Enter. One entry per agent, its words in
memory only. Every writer passes there: the person's messages, Agent Messages, the dial.

**Look.** Under the pane's write lock, the screen is read, then the box:

| The box | What Harness does |
|---|---|
| Not readable, or a dialog is open | Waits. Types nothing |
| Exactly its own words | Presses Enter, once |
| Could be its own words, but not provably | Waits. Presses nothing |
| Empty | Forgets it: the person sent or cleared it |
| Anything else | Forgets it: it is the person's draft, left as it is |

Harness never presses a key that clears the box.

**Its own words when the engine folds them.** The box then shows a label and not the text.
- Codex, `[Pasted Content 1200 chars]`: its own when the label stands alone and its count is the message's length.
- Claude Code, `[Pasted text #1 +4 lines]`: never provable, since a person's paste of as many lines looks the same. A label
  standing alone whose line count fits could be its own. Any other is the person's.
- A long message the box shows only a part of could be its own when that part is in the message.

**When it looks.** Each second, for that agent only, while a message is held, for 3 minutes (`PANE_WAIT_MAX_MS`). Nothing
tells the core that an unwatched pane changed, so there is no signal to use in place of the second. After that it looks when
something happens: a message is sent to the agent, a turn starts or ends, or a control is let go.

**When the box cannot be read** (added after `cli-e2e` on main, 2026-12-19). A message given up after its Enter is kept as
maybe still there, and a reader that keeps failing never says otherwise: every later message waited for good. Each way out
(*only for words whose Enter Harness pressed; one held back may be of the same words as a turn queued before it, or typed
as its conversation was bound):

| What happens | The words left there | The next message |
|---|---|---|
| Their own turn begins, as typed or inside the engine's envelope* | let go | typed |
| Another conversation in the same process (`/clear`, `/new`)* | let go: such a command is typed into an emptied box | typed |
| The agent restarts, or its process changes | lost with it | typed |
| The box is read again | sent, or let go, as the box says | typed after them |
| None of these for 3 minutes, such as an engine that says no turn | kept | refused, untyped, and the person told what to do; so is each one after it, at once, until one of the above |

Another message's turn lets nothing go: it may have been queued before. While the box can be read only the box decides.

**What waits.** Messages sent meanwhile wait behind it in order, within today's limits (8 messages, 24 KB; one more is
refused, and said so). The person is told when a message is held, with what lets it through, and once more after 3 minutes.
While something is open over the box they are told to finish that first, then press Enter: that Enter would answer it.

**Stop.** A held message is cancelled, as a typed one is today: Harness never presses its Enter, whether the Stop came while
it waited, while its box was being looked at, or while it was still being typed. Every Enter of a message, the first, a late
one or a second try, asks about a Stop last, once the pane is this write's. The core keeps each agent's last Stop for it, so
the app's route and the dial's follow one rule. Its words may still be in
the box, so what is sent next waits until they are gone, and the person is told to clear them.
A message sent before the Stop and typed nowhere yet (in its checks, waiting for the pane, behind another) is never typed,
whether or not the Stop's key goes in: the person's goes back to the app's box, a teammate's to its mailbox (#6050).

**A teammate's words at a Stop** (#6050). Typed into a running turn, they may still be in the engine's queue, which a Stop
puts back in the box (Antigravity, and Codex, which is pressed Ctrl-C while messages wait). Nobody took them back, so they
are kept too. What becomes of one whose Enter the Stop held back is each engine's own (Antigravity puts its queue in its
place, Claude Code and Codex leave it there), so the box is read once the Stop's key is in, for about a second, three while
it does not say: not there, it was never sent and goes back to its mailbox; still there, or the box not read, it is kept.
Nothing is sent until a message comes, whoever it is from: they go first, on their own, and it after them. While a dialog is
open or the screen cannot be read, that message is refused with the reason, as with nothing kept, and they stay. Another
teammate's message never waits behind words that only the person can send or clear: it goes back to its mailbox. The
person's own words, a program's `harness reply` included, stay stopped.

A Stop may stop nothing: on Claude Code, Antigravity and Codex with nothing going on or their screen not read (#6069, #6216), on
Codex with messages waiting and words in the box too, and on any engine whose terminal refuses its key. Nothing moved then, so what the engine queued stays there,
for a later Stop to find, and a teammate's words alone in the box are kept in the same way, to go first.

**Dropping one.** Clear the box in the terminal, or Stop. Once typed, a message is not taken back with Cancel, on the dial's
route as on the app's: its words are in the box already.

**A message given up after its Enter** (the checks that end in "could not be confirmed" or "did not accept") is remembered
the same way. If the box still holds exactly its words when the next message comes, its Enter is pressed first. If the next
message is the same text sent again, that one Enter sends it, and it is not typed twice.

**After a restart** (#6058). The words are forgotten, as keeping them would write message text to disk, but the agent's row
still says that some may be there, a teammate's put back by a Stop included: nothing is sent on them, and the next message
waits until the box is empty ([design](2026-12-23-waiting-message-restart-design.md)).

**One way for each box.** This memory is for an Enter Harness did not press, on the engines whose box it can compare with its
own words. OpenClaw's refused message is another case and keeps its own handling (`clearRefused` in `lib/sessionInput.ts`):
its Enter was pressed, OpenClaw put the words back, and no Enter sends them until `/session` loads the history, which is
typed only into an empty box. So there the words are cleared and typed again, and the message is never forgotten meanwhile:
it stays the one awaiting confirmation, then the next to type. An agent has one engine, so the two never meet in one box.

That `/session` was refused when the discovery pass asked for it while the waiting message was reading its pane, which on a
busy computer is often, and each refusal cost one of its 5 tries and 35 s. Refused with nothing written, it now costs no try:
the next pass, 5 s later, asks again. The message's own 3 minutes still bound it.

**Every computer** works the same: the daemon that owns the agent does the typing.

## The restart

`launchAuthority` compares the agent's record before and after the launch is prepared. A permission mode learned where the
record had none, for the same process, is no longer a change. `bypassPermission` is read from the same command line at the
same moment, so it may turn on with that mode. Every other difference still refuses. The restart then uses the mode just
learned, so the agent comes back as it was running. Only the plain restart is built that way: a model switch, a fork and a
move to another home are built from the record as it was, so there a learned mode still refuses, rather than be lost.

## Logs

The kind only, never the text: `Enter held · <kind>`, then `left in box · sent | gone | the person's | waits · <kind>`.

## Tests

- End to end, Codex and Claude Code: the screen unreadable between the text and the Enter; each message arrives once, alone.
- The box reading, on real captures: the words, a label, a part, an edited draft, an empty box.
- The writer: a draft there before, an edit, an emptied box, a dialog answered, Stop, the same text sent again.
- The controller: the 3 minutes running out, what waits behind, what wakes it. The dial's path.
- The restart: a learned mode goes on and is used; a changed one refuses.
