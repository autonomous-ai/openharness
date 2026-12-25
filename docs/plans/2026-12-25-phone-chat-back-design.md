# Phone chat: back in the app, nothing is missing (#6179)

By reading the code of `review/phone-chat` (`845b4ef9bd`), which this goes on top of. Phone only: nothing changes on the
computer.

## What is wrong

1. A chat of one's own agent is read once. `ChatConversation.open()` does nothing once it is loaded, and what the agent
   said while the line was down is never sent again.
2. `_redialSocketsSilentSince` keeps a line that heard anything after the app left. iOS lets an app run for some seconds
   before it freezes it, so with an agent at work a line that died since passes for alive.

## How it works

**The line is proved on return.** From the moment the app goes into a pocket (`paused`) no line is proved. Back in front,
each connected computer is asked `terminal_capabilities`, which it answers from flags it holds and always over the relay.
- Any answer proves the line, an error too: an older computer that doesn't know the question has answered.
- No answer within `lineAnswersWithin`, 3 seconds: the line is dialled anew. A new line is proved as it comes up.
- What was heard after the app left counts for nothing, and neither does an answer to an earlier return's question.
- As today, a line with a terminal on it that heard nothing at all for 30 seconds or more away is dialled at once: asking
  it first would cost a dead line 3 seconds more.

**A chat falls behind** as the app goes into a pocket, and as its line is lost or a new one comes. It is up to date again
once its newest page was read on a proved line.
- Only the chat on the screen reads, with the app in front. The others read as they are shown. The app switcher alone
  (`inactive`) reads nothing.
- One read for one return. A return while a read is under way asks for one more after it, never for more than one.
- A read that fails is tried again, `maxTries` 3 times a line, 2 seconds apart. Then it rests until the next return or
  line.
- A chat's first read whose line goes under it is no failure: it goes on loading, and is asked again on the new line.

**No hole.** On a line that was kept nothing is missing: its events come in order. On a new line there may be a hole after
the newest row the chat had.
- The read goes back from the newest page, page by page, until it meets the rows from before the hole, 5 pages at most.
  Most often the first page does: it runs back to the message that began the turn.
- Not met by then: the chat is what was read, and scrolling up reads the rest, as anywhere. Somebody who read further up
  loses their row in this one case, and lands on the newest.
- Until the read lands, what comes live on the new line stands under a line that says so, never right under the old rows.
- The person's own message whose turn began on the new line stays, once, though the page doesn't have it yet.

**Working and Stop.** A new line ends the turn as the phone knew it. The computer's list of agents, asked on every new
line already, says each agent's `activity`; the phone reads it, where today it waits for the next beat (5 s) or for its
own watchdog (12 s). An agent whose turn was heard of since the list was asked goes by that. In a pocket the watchdog
stands still, as the beats may.

**The open question.** The computer says each open question again as a new line comes, then which are open at all
(`commander_questions_open`), so a card that opened or was answered meanwhile is right. Nothing to change; tests hold it.

## What the person sees

```
… the rows from before
Connecting…                     in place of Working… or Worked for 12s, in the same look
```

- `Connecting…` until the chat is up to date and the computer said who works. A computer that isn't in reach has its own
  word there, `Offline` as everywhere (`phoneMachineSummary`).
- Tried 3 times: `Couldn't load the chat.`, until the next return or line. No control: the app has a `Retry` only where
  there is no conversation to show.
- Live rows meanwhile stand under that line, and `Working…` at the foot, once it is known.
- What is typed stays in the message box; a message sent meanwhile waits or goes as any does.

A shared agent's chat keeps what it has today: it reads anew on each open of its window.

Every one of the person's computers has its own line, asked and read alike (AGENTS.md 14).

## Numbers

A return costs each connected computer one small question, and the chat on the screen one page (80 records or its turn).
No timer runs once the chat is up to date.

## Tasks

**T1. The line, and who works** (`mobile/lib/state/app_state.dart`; effort `xhigh`). Tests:
`mobile/test/state/stale_socket_redial_test.dart`, `mobile/test/state/line_proved_test.dart`.
Red first: a frame in the first second away, then silence: the line is dialled anew 3 s after the return.
- `_unproved` (machine ids): all of them at `handleAppPaused`; `lineProved(machineId)`.
- `handleAppResumed`: the 30 s rule as it is, for a line that heard nothing; every other ready line is asked. A timeout
  dials anew through `_redialStaleTransport`; an answer or a refusal proves the line; any other error leaves it to the
  dial under way. An answer that is not this return's is dropped.
- `connected` proves the line, but in a pocket: there the return asks.
- `workKnown(machineId)`: the line is proved, and since the line came up its agent list was answered, or was only slow
  (the branch that asks no redial).
- `_applyNodeStatus` for a new line ends the work it knew (`_endWork`), not the questions.
- The list's rows: `activity.state == 'working'` marks the agent at work, unless `agentActivityAt` is later than the asking.
  Only for the first list of a line.
- The turn watchdogs are cancelled at the pause with their marks kept, and start again once a kept line is proved.

**T2. The conversation** (`mobile/lib/chat/chat_transcript.dart`; effort `xhigh`). Tests:
`mobile/test/chat/chat_transcript_test.dart`, `mobile/test/chat/chat_behind_test.dart`.
Red first: rows said while out of hearing are there after the read `owesRead` asks for; more than a page of them too.
- `fallBehind()`: rows may be missing from now on. `outOfHearing()`: that, and a hole after the newest row, unless an
  older hole is still open; and the turn heard is over, as today. The chat of a conversation the agent left keeps today's
  half alone: its events still come.
- `behind`, `gaveUp`, `owesRead` for both reasons, `catchUp()` (`readAgain`, or `open` where the first read's line went).
- `ChatGap`, a row where the hole is, only while rows stand after it. A run of tools ends there, and streamed words begin
  a row of their own.
- `readNewest(again: true)` reads back until the page meets the rows before the hole, at most `maxFilled` pages. It joins
  only there: two rows that follow each other at or before the hole.
- `startsAnew`: counts the times a page took the place of all rows.
- The newest line of the person's heard live since the chat fell behind stays where the page lacks it.
- `lastTurn` goes with the read, unless the newest row is the one it was.
- `isKnown` beside `isWorking`, told by `workingChanged`.
- `ChatConversations.fallBehind()` for all of one's own chats, `outOfHearing(machineId)` as today.

**T3. The page** (after T1 and T2; effort `high`): `mobile/lib/phone/terminal_page.dart`, `mobile/lib/chat/chat_view.dart`,
the wiring in `app_state.dart`, `desktop/design/desktop-design-system.md`. Tests: `mobile/test/chat/chat_back_test.dart`,
as a person goes through it, and the pictures test.
- `handleAppPaused` lets every own chat fall behind. `_redialStaleTransport` says the chats are out of hearing before the
  dial.
- `_readOwed` waits for a proved line; the page's facts have `lineProved` and `workKnown`.
- The line in the foot and in `ChatGap`, one widget. `startsAnew` moves the list to its end.

**The issue's proofs, all through the page:** the line lost with messages written meanwhile; a frame in the first second
away, then silence; a reader further up; a turn that ended meanwhile, and one that began; a failed first try. Then: more
than a page, more than five; a message sent just before leaving, one that waits, one sent on return before the page is
read, and what is typed; three returns in a row; a notification straight into another agent's chat, held and never read;
a new line with the app open; the app switcher alone; a question opened and one answered meanwhile; an older computer; a
shared chat.

## Verification

- The simulator with a real Claude Code and a stand-in model: away for minutes with the line cut, and back; a kept line;
  a reader further up. Not before build 103 is out.
- A real iPhone from TestFlight, five minutes away with an agent at work, and back, before the build goes to people. A
  simulator doesn't freeze an app as iOS does.
