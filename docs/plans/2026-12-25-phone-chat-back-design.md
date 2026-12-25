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
- Heard over the relay since it was asked, a computer is only slow: it is asked again, and not dialled. Only until
  `lineProvedWithin`, 20 seconds after the return: the question that runs out after that dials, talk or not.
- Away for less than 30 seconds, with requests from before still waiting: it has 10 seconds, as it answers in order.
  Left again before the line is proved, both count from the first time.
- What was heard after the app left counts for nothing, and neither does an answer to an earlier return's question.
- As today, a line with a terminal on it that heard nothing at all for 30 seconds or more away is dialled at once: asking
  it first would cost a dead line 3 seconds more.

**A chat falls behind** as the app goes into a pocket, and as its line is lost. It is up to date again once its newest page
was read on a proved line.
- It hears of the loss at once, whichever way the line ends: its socket closes, the app dials it anew, the computer goes
  off or leaves the account, or its connection is given back and another taken. A new line tells it nothing: a chat opened
  before that is up, as at the app's start, asks for its page on it, and is read once.
- Only the chat on the screen reads, with the app in sight, under a system sheet and beside another app too. The others
  read as they are shown. The app switcher alone reads nothing, for nothing is missing then.
- One read for one return. A return while a read is under way asks for one more after it, never for more than one.
- A read that fails is tried again, `maxTries` 3 times a line, 2 seconds apart. Then it rests until the next return or
  line, or the chat is opened again, or the end of a turn is heard meanwhile, which allows one more try.
- A chat's first read whose line goes under it is no failure: it goes on loading, and is asked again on the new line.

**No hole.** On a line that was kept nothing is missing: its events come in order. On a new line there may be a hole after
the newest row the chat had.
- The read goes back from the newest page, page by page, until it meets the rows from before the hole, 5 pages at most.
  Most often the first page does: it runs back to the message that began the turn.
- Not met by then: the chat is what was read, and scrolling up reads the rest, as anywhere. Somebody who read further up
  loses their row in this one case, and lands on the newest.
- Until the read lands the chat ends at the hole: what comes live on the new line is kept and not shown, so nothing new
  ever stands right under an old row. Most often that is for less than a second. Considered: showing it under a mark in
  the chat. It would say a second time what the line at the end says, and rows would come in over it a moment later.
- The person's own messages are shown all along: one sent on return stays, once, though the page doesn't have it yet.

**Working and Stop.** The computer's list of agents, asked on every new line already, says each agent's `activity`; the
phone reads it, where today it waits for the next beat (5 s) or for its own watchdog (12 s). From the loss of a line until
that list is there an agent stays marked at work as it was, or Stop would go and come back under one that works all
along. Then the marks from before go whose turn the list says is over, and all of them where it is refused or too slow. On a
line that stays lost the watchdog ends them. A computer that went off and is back is no different. An agent whose turn was
heard of since the line came up goes by that. In a pocket the watchdog stands still, as the beats may. An agent that
only waits for its commands reads `Background` as long as its mark stands. `failed`, of a turn from before, goes once that
list or a beat says that the agent works, and stands where the list says `idle`, as it does after a failed turn too.

**A turn that asks.** While a turn waits on the person its computer claims no work: it lists the agent as `unknown`, and
sends no beats. That is an open turn all the same, so Stop, `Working…` and the mark stand from the first list on, while
it asks, and after the answer until the next beat. So `unknown` ends nothing: a mark from before stays for the watchdog's
time, as on a line that lives, in which a beat comes from one that works. It marks an agent anew only with an open
question beside it, as a turn that nobody ended reads so too; the engine's own dialog (trust, sign-in) is of no turn and
marks none. The watchdog ends no mark while the question stands, on a line that stays lost too, and begins its 12 s anew
as it closes. A turn's end or an `idle` ends the mark at once, question or not. A list that is refused or too slow still
ends the marks of those that ask: the first beat after the answer brings them back.

**The open question.** The computer says each open question again as a new line comes, then which are open at all
(`commander_questions_open`), so a card that opened or was answered meanwhile is right. Until then it stands as it was,
or it would go and come back under an agent that waits all along. An answer pressed on it with no line isn't kept for
the next one: the card says `Not sent. Try again.` Everything goes at once for a computer that leaves the account and as
the person signs out.

## What the person sees

The look: one quiet line at the end of the chat, over the message box, nothing to press or pull.

```
… the rows from before
Reconnecting…                   meta size, secondary color; over the message box, wherever the reader is
```

- It shows once a chat that fell behind isn't up to date for more than a second with the app in sight, under a system
  sheet too, and stays until the missed messages are in and the computer said who works, tries that failed included. A
  screen reader hears it once.
- It moves nothing: it lies over the chat's lower edge, in the room under the last row. Somebody further up keeps their row
  and sees it too.
- `Working…`, the dots and `Worked for 12s`, which may be old, aren't drawn while it stands, and keep their room. A tool
  that ran has the dot of one that wasn't told how it went, and isn't heard as `Running`. The spinner in the message box
  stands with Stop, which doesn't wait.
- The rows stay readable: the terminal's blur and spinner (`_Reconnecting`) never lie over the chat.
- A computer that is off keeps the words it has today, and this line isn't drawn. As today they come once the account says
  so too, and until then the line stands.
- A chat that never had a page keeps its spinner, then `Couldn't load the chat.` with `Retry`, as today.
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
- `_onConnectionStatus` at a loss, and `_applyNodeStatus` for a new line, keep the marks from before (`_LineWork.before`)
  until the first list; `phoneActivityOf` keeps the word of one that only waits (`worksFromBefore`). Questions
  stand too (`blockedAgents`).
- The list's rows: `activity.state == 'working'` marks the agent at work, unless `agentActivityAt` is later than the asking.
  Only for the first list of a line. `unknown` keeps a mark from before,
  and marks one that asks (`blockedAgents`), told before that list or after it.
- The turn watchdogs are cancelled at the pause with their marks kept, and start again once a kept line is proved.

**T2. The conversation** (`mobile/lib/chat/chat_transcript.dart`; effort `xhigh`). Tests:
`mobile/test/chat/chat_transcript_test.dart`, `mobile/test/chat/chat_behind_test.dart`,
`mobile/test/chat/chat_random_test.dart`.
Red first: rows said while out of hearing are there after the read `owesRead` asks for; more than a page of them too.
- `fallBehind()`: rows may be missing from now on. `outOfHearing()`: that, and a hole after the newest row, unless an
  older hole is still open; and the turn heard is over, as today. The chat of a conversation the agent left keeps today's
  half alone: its events still come.
- `behind`, `upToDate`, `owesRead` for both reasons, `catchUp()` (`readAgain`, or `open` where the first read's line went).
- `rows` ends at an open hole, with the person's own messages heard since under it. A run of tools ends there, and
  streamed words begin a row of their own.
- `readNewest(again: true)` reads back until the page meets the rows before the hole, at most `maxFilled` pages. It joins
  only there: on three rows in a row, or two with a tool or nothing further back, the one right before the hole met too.
- `startsAnew`: counts the times a page took the place of all rows.
- The newest line of the person's heard live since the chat fell behind stays where the page lacks it. Not one from
  before it last fell behind, where the rows before the hole weren't met: it may be further back too.
- `lastTurn` goes with the read, unless the newest row is the one it was.
- `isKnown` beside `isWorking`, told by `workingChanged`.
- `ChatConversations.fallBehind()` for all of one's own chats, `outOfHearing(machineId)` as today.

**T3. The page** (after T1 and T2; effort `high`): `mobile/lib/phone/terminal_page.dart`, `mobile/lib/chat/chat_view.dart`,
the wiring in `app_state.dart`, `desktop/design/desktop-design-system.md`. Tests: `mobile/test/chat/chat_back_test.dart`,
as a person goes through it, and the pictures test.
- `handleAppPaused` lets every own chat fall behind, and tells the pages. `_dialAnew` says the chats are out of hearing
  before the dial, and `_onConnectionStatus` at whatever is said after a line was up.
- `_readOwed` waits for a proved line; the page's facts have `lineProved`.
- `Reconnecting…` over the chat's lower edge. `startsAnew` moves the list to its end.
- Pictures, light and dark: the line at the end of the chat, and with a reader further up.

**The issue's proofs, all through the page:** the line lost with messages written meanwhile; a frame in the first second
away, then silence; a reader further up; a turn that ended meanwhile, and one that began; a failed first try. Then: more
than a page, more than five; a message sent just before leaving, one that waits, one sent on return before the page is
read, and what is typed; three returns in a row; a notification straight into another agent's chat, held and never read;
a new line with the app open, and with it in sight and not in front; a socket that closes by itself with an agent at
work; the app switcher alone; a question opened and one answered meanwhile; a return while the agent asks, answered at
once and after more than the watchdog's time; an older computer; a shared chat.

## Verification

- The simulator with a real Claude Code and a stand-in model: away for minutes with the line cut, and back; a kept line;
  a reader further up. Not before build 103 is out.
- A real iPhone from TestFlight, five minutes away with an agent at work, and back, before the build goes to people. A
  simulator doesn't freeze an app as iOS does.
