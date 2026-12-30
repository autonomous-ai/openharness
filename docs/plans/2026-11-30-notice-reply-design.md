# The round dial: a Needs you notice takes the screen, with Voice and Clarify

Status: approved by the PM on 2026-11-30 for the plan. **On 2026-12-02 Diego took every pick: P1 to P22, C1 to C8, and the
plan's O1 to O26.** That turns nothing on: Clarify and typing stay off, and turning on either, a real agent's run (T.3,
T-cron, an eval), a core change, a merge and a release each still wait for Diego's own word. Where the plan's "What the spec gets wrong" differs from this
text, the plan binds.

**Changed on 2026-12-01: what Clarify is.** Diego: the person read the notice and it did not say enough to decide; a press
of Clarify has the agent ask that question again, with all of it, **in its own app**. The notice leaves the dial, the
person goes on in the app, and **nothing of it rings on the dial again**. Text A, which had the agent ring again, is gone,
and with it all that let that ring through. Where an older part of the plan still says otherwise, this text binds; where
the plan's group R (2026-12-01, checked in the code) differs from this text, group R binds.

**No build, test, Claude Code, Codex or device was run for this document.** What it says of today's code was read in the
code; what it says of an engine's behavior was read in #4690's design and the Part 5 plan, whose authors measured it.

Written against `fd01e2c3c0` (#4690). Read again before the code starts:
- **#4686** (open, head `581b69b0e3`): `cableSession.ts`, `cableHost.ts`, `services/devices.ts`, the Pro's
  `pro_cable.c`. It moves "the agent the dial shows" on a Pro to the swipe, which `outsidePresent` reads, so "Who takes
  the screen" and every line number in those files is checked again after it merges.
- Anything after 0.7.6 that touches `notices.ts`, `hook/notify.mjs`, `observed.ts` or the dial skill.

Words used here: **card** = one `harness device notify` notice. **Needs you card** = a `--waiting` or a plain card.
**Wait** = the prompt an outside agent's hook says it waits on (`shown`, `devices.ts:2052`). **Pane question** = a
question of an agent in a Harness pane. **Reached** = the route said it took the words ("Sending", below). **The person
with the agent** = `present` (`devices.ts:1749`). **Needs you row** = the row of a Needs you card, a wait or a pane
question. `PROPOSED` (P1 to P22) = written as the author's pick, listed at
the end, and taken by Diego on 2026-12-02.

## Why

A card is one line the person reads on the dial and then has to answer somewhere else. Two things are missing on the
glass: answering by voice with the card attached, so the agent knows which of its asks the words are for; and asking
"what do you mean?" without talking.

## What Diego decided (2026-11-30)

1. Needs you in text only: `--waiting` and plain. A finished turn's notice stays as it is.
2. A new card opens its own screen, with Voice and Clarify side by side. The screen opens only for a new card or from
   the bell. ✕, a swipe or the physical button set it aside, and it never comes back by itself.
3. It does not take the screen while the person is with that agent, nor for `--proceeding`.
   Changed on 2026-12-02 by D1 of `2026-12-02-notice-long-design.md`: a waiting or plain card takes it also then, and rings nothing.
4. Voice or Clarify reached the agent: that card goes. Failed, cancelled, nothing heard: it stays.
5. Clarify (2026-12-01) asks the agent for the question again, in full, in its own app. The card goes as Clarify reaches
   it and is not given back. During that turn nothing of that agent rings or opens a screen on any dial.
6. A typed prompt to the agent, or plain voice from its face that reached it, takes away **all** that agent's cards.
7. `--done`, the agent off, `/clear` (also in a Harness pane and in Codex), 24 hours and the caps take a card away.
8. After Voice, with another card waiting: the next page.
   Changed on 2026-12-03 (Diego): Voice or Clarify that reached goes to that agent's face; other cards stay behind the bell.
9. A permission, a plan or a question with choices: no buttons, "Answer in <app>", and it takes the screen when the
   person is away. A Harness pane keeps its own answer screens.
10. Clarify sends the text in "The text" (2026-12-01), and its app comes to the front as it was sent, as a tap on the
    card's text does. Clarify stays off by its constant until Diego turns it on.

### Not met yet, and why

Said plainly, so nobody finds it later:
- **4 and 6 in a Harness pane**: no buttons, and neither typing nor plain voice closes a card, until Ken opens the core's
  two doors (Q5, Q6). Today nothing tells the devices whether words arrived or who wrote a start.
  *For the person:* the screen opens and says `Answer in Harness`; after they answer there, or by voice from the agent's
  face, a waiting card still sits behind the bell until the agent runs `--done`.
- **6 while the agent works, with a cron or a `/loop`, with no report, or while the dial's words are on their way**:
  typing closes nothing (see "Typing").
  *For the person:* they type an answer and the card stays; the agent's `--done`, a press of Voice or Clarify, or plain
  voice takes it away.
- **7 for `/clear` in Codex outside a pane**: nothing names the thread it replaced.
  *For the person:* after `/clear` or `/new` in Codex the old question is still on the dial, and a Voice on it is refused
  when its thread is gone, for up to 24 hours.
- **5 across a restart of the devices in the middle of a send**: the card can come back as a row.
  *For the person:* a question they just answered is behind the bell again, silent, and answering it twice tells the
  agent twice.
- **5 where Clarify's turn is not known for certain** ("Clarify's turn"): nothing is held back there, so the agent may
  ring. *For the person:* a ring they did not need. The other way round a question they never saw would be swallowed.
- **5 when the person does not go to the app:** the question is nowhere on the dial. It is in the agent's app, by decision.

Each errs the same way: the card stays, and `--done`, the buttons where there are any, or 24 hours end it.

Anti-goals: a card closed that nobody answered; words or a quote in another session; an agent's text read as the
person's words; a screen change under a finger.

Non-goals: Reply on a finished turn, an Undo, an "answered" state, drafts kept after a refused Voice, the Harness Pro's
own buttons, agents of another computer (`harness device notify` rings only the dial of the computer it runs on).

## A card's life

### States, in the devices process

| State | How it gets there | On the dial (`needs: "v1"`, below) |
|---|---|---|
| `rung` | shown, the person not with the agent, kind waiting or plain | row with `ring` once, `take` while it may take the screen |
| `row` | shown, kind proceeding, the person not with the agent | row with `ring` |
| `quiet` | shown while the person is with the agent | row, no ring, no take. Changed on 2026-12-02 by D1 of `2026-12-02-notice-long-design.md`: `take` and no ring, but on a proceeding card |
| `rung` from `quiet` | its turn ended with the person gone (`rouse`) | the same; a proceeding card has no `take` |
| `restored` | back from `dial-notices.json` after a restart | row, no ring, no take; no row until its agent is listed |
| `sending` | Voice's words or Clarify are on their way | row, unchanged; a second press of either is refused |
| ended | one of the ends below | no row |

`sending` is one claim a card, in memory, released when the send answers: a second press of either button, on any dial,
is refused while it holds. A restart does not keep it.

**Two states a card, side by side.** Today's marks (`quiet`, `silent`, `asked`, `restored`, `faces`, `(1/m)`) stay as they
are and feed the dials without `needs: "v1"`. Each card also carries its own `need`: `new` (to ring), `quiet`, `rung` or
`restored`, which no other card of its agent touches (`settle` turns every card but the face to `silent` and drops its
`quiet`, `notices.ts:444`, so the two cannot be one). `rouse` asks every card of that agent whose `need` is `quiet`, each
one of the hour's twenty.

**Whether it rang.** `rang` in `notify` (the hour's slot, the wait's opening, `card.rang`) is `!present` when a
`needs: "v1"` dial is attached, else today's `reaches && !present`. With both kinds attached the new dial rings and the
old one stays silent behind a waiting card, counted once.

**Behind another question** (`held`): as today, its row is left out on every dial until that question closes, and a card
that has not rung rings then.

### Ends

| End | Who | Cards | Today | Reason (see "Counts") |
|---|---|---|---|---|
| `replied` | Voice reached the agent | that card | new | `voice` |
| `clarified` | Clarify reached the agent | that card | new | `clarify` |
| `spoken` | plain voice, or a draft, reached the agent | all that agent's | other card only | `voice` |
| `typed` | the person's own prompt (see "Typing") | all that agent's | other card only | `typed` |
| `cleared` | the session that rang is over: `/clear`, `/new` | all that session's | outside Claude Code only | `gone` |
| `done` | `--done` | as today | as today | `done` |
| `gone`, `expired`, `sixth`, `full`, `replaced`, `tapped`, `detached` | as today | as today | as today | `gone`, `expired`, `dropped` |

- All: waiting, plain and proceeding. Today's `prompted` end stays for what it closes today: the other card at a Harness
  agent's `turn_started` (it may be another session's message, `devices.ts:3495`), and at an outside agent's `person` or
  `dial` start. It does **not** run for the start of a Voice with a card or of a Clarify, outside or (with Q5) in a pane:
  each closes its own card alone. Nothing in this spec closes a waiting card at a `turn_started`.
- Not closed by: `relayed` starts, a start whose writer is not known, a tap, ✕, a swipe, the physical button, a
  recording cancelled or not heard, a send refused, timed out or unknown.
- A card that ends while its Voice records: the recording goes on and is sent with its quote, pinned at its begin
  (Diego approved this drawing: "You are recording and someone types").

### The same card, seen from the dial

`ahead` (a `take` row arrived, the screen may not change yet) → `open` → `recording` → `sending` → gone, or back to
`open` with a line; `open` → `sending` (Clarify) → gone or back; `open` → `aside` (✕, swipe up from the bottom, physical
button) → `open` only from the bell. `aside` and `ahead` live in the dial's RAM, keyed by the row's id. After a reboot
or a replug every row arrives without `take`, so all are behind the bell.

## Who takes the screen

A Needs you row may take the screen from the moment it rings (or, for a wait and a pane question, is first asked), while:
1. the person is not with that agent (`present`, also for a wait and a pane question, whose ring itself does not change);
   changed on 2026-12-02 by D1 of `2026-12-02-notice-long-design.md`: for a wait and a pane question alone;
2. it is new on this dial: it came after the dial's greeting was answered. Never a restored card, an attach, a list sent
   again, a card coming up behind another, or one that was set aside, also after a tab covered it. `PROPOSED P8`: a card
   that rang, or a wait that came, while no `needs: "v1"` dial was attached never takes a screen later. A pane question
   first heard within 5 s of the first dial's attach takes none either: the core tells that dial what is still asked;
3. no `needs` frame since has withdrawn it.

`take` on a row is that state, not an event: the daemon sends the list again without it when the person comes to the
agent, so a card that waited behind a guard does not open over someone who is there. The dial opens an id at most once.
Changed on 2026-12-02 by D1 of `2026-12-02-notice-long-design.md`: that is a wait's and a pane question's; a waiting or plain card keeps its `take`.
A quiet card whose turn ends with the person gone is new at that moment.

**One id a wait.** A wait keeps one id from when its hook said it until it is over (`outsideWaits`, by the hook), however
often a window's tab covers it, its line changes, or the last dial goes and comes. A changed line changes the text only.

The dial opens it when none of these holds, else keeps it `ahead` and looks again at each change and each tick:
- an update is being shown or written; boot; no session;
- voice open, sending, or a review before sending; a question's own screens; a form; a draft; an answer being sent;
- selecting or carrying text; "Stop this turn?"; a machine, tab or app switch in flight;
- a finger down, or the last touch under 2 s ago (`PROPOSED P2`).

The needs screen itself is no reason to wait, but a card that arrives while it is open only raises the count: it does not
push the page under the finger. On Settings and the pickers it opens once the 2 s are over. Asleep: the glass wakes.
Mute stops only the sound. `quiet` (the dial's own setting) keeps its meaning: no celebration.

For 0.7 s after the screen opened by itself nothing on it takes a touch, and a contact that began before it opened counts
for nothing (`PROPOSED P2`, the same two numbers).

Several `ahead`: the newest first, as pages run newest first over all agents (Diego, 2026-12-03).

The row of the page that is up goes, and no Voice or Clarify of it is on its way: the screen goes to a page that has been on
it or that is `ahead`, the next of those, else the nearest before; with none it closes, to the view it came from. A row
behind the bell or set aside does not come by itself there either (decisions 2 and 3). With its Voice on its way, what
becomes of the words says which: reached, the agent's face ("Voice, pressed", 3); else a page that has been on the screen,
else it closes.

## The screen

Changed on 2026-12-02 by `2026-12-02-notice-long-design.md` ("The page"), which this section follows: no machine and
age row; the mark and name right under ✕ (row top y 54), fitted to the glass there; under them the text in six lines of
Inter 30 in 340 px (y 94..352), scrolled with a vertical drag, faded at the edge that has more; the two pills at y 362
(Reply x 97 w 128, Clarify x 241 w 128, h 48; touch 165 × 78 each at x 60 and x 241, y 352), the page count under them
at y 416. The text is the card's whole text when the dial holds it, else its line; a short one starts at y 94. The tap
area on the text is x 60..406, y 94..352. One line, when there is one, stands in the name row (Inter 20). The list
behind the bell keeps the line, the machine and the age.

| Row | Buttons | A tap on the text |
|---|---|---|
| Needs you card, `act: "vc"` | Reply, Clarify | opens the agent in its app, the card stays (`PROPOSED P1`, today's tap) |
| Needs you card, `act: "v"` | Reply, centred | the same |
| Needs you card, `act: ""` | none; `Answer in <app>` | the same; a caller no list holds: `Open it in its app.`, and the card stays where the dial has a ✕, else goes (#6459) |
| proceeding card | none; nothing in their place (`PROPOSED P3`) | the same |
| wait | none; `Answer in <app>` | opens the agent in its app |
| pane question | none; `Tap to open` | today's own answer screens, when the agent is on the roster (the dial moves to it first: `open_question` reads `active()`); else it opens the agent, as a notice does today |

Reply and Clarify are both disabled, drawn dim, while either sends, and with no session. `Reply` reads `Again` after a
recording in which nothing was heard, until the page turns.

### Voice, pressed

1. The voice screen as it is today: a tap ends it, a hold opens the review before sending, the physical button cancels,
   600 s ends it. The recipient is the card's agent, also when it is not on the roster (name and engine come from the
   row).
2. `voice.begin` carries `agentId` and `replyId`. The daemon pins the card then (below).
3. Sent: the card goes, and the dial shows that agent's face, as after any voice turn, also with another Needs you row
   open; those already seen stay behind the bell (Diego, 2026-12-03). One never seen still takes the screen once the
   last touch is 2 s old: an unseen card pushed behind the bell could be missed (Diego D1, 2026-12-02: a Needs you card
   must pop up; the PM, 2026-12-03). An agent not on the roster: the next page, same place, also of a
   row set aside; none, the view the screen came from.
4. Cancelled, or "Didn't catch that": back on the same page (`Again`). Any other error: its sentence on the message
   screen, then back on the same page on a tap. 65 s without an answer: today's sentence, then the same.
5. Reviewed first: a hold while recording opens it here too (today only from a face and the selection). The draft names
   the recipient by the pin's name. Its Send does what 3 does, with the same checks; Discard goes back to the page.
6. An action queue that is full (8) leaves the page as it is with `Not sent. Try again.`, and opens no message screen.

### Clarify, pressed

One tap sends (Diego: no Undo). `clarify {id, requestId}`; the button reads `Sending`. `clarify.result` ok: the row is
gone with the `needs` sent before it, and the dial goes straight to that agent's face, also with another Needs you row
open; those already seen stay behind the bell and one never seen still takes the screen, as after Voice (Diego D1,
2026-12-02; the PM, 2026-12-03). With that list lost the face comes from the card's own page: no next page is turned to,
and so taken as seen, on the way. An agent not on the roster: the next page, else the view it came from. The daemon then opens the agent in its app, by the same call as a tap on the card's text and after the
result is sent, so a slow app never holds the dial. An open that fails, or an agent nothing can open, changes nothing:
Clarify was sent. A resend of the same request opens nothing again. Not ok: the page stays with the daemon's line in the name row. No answer in 80 s (the longest route, Herdr Core's, is 75 s):
`No answer. Check your computer.` on that line, both buttons on again; a press while the first still holds its claim is
answered `Still sending.` A Voice keeps today's 65 s, which ends only the wait: the card still goes if the words reached.

### The bell

On a `needs: "v1"` session every open Needs you row counts and has its bell, read or not, also on that agent's own face.
Today the face's agent and a read row do not count, and at zero there is no bell: a card set aside there could not be
opened again. The bell counts each open Needs you row, plus today's news of each agent with no row counted, one an agent
(Diego, 2026-12-03). A needs row keeps no read mark. `PROPOSED P21`.

### Copy

`Reply`, `Clarify`, `Again`, `Sending`, `Answer in <app>`, `Tap to open`, `Not sent. Try again.`, `Answered elsewhere.`,
`No answer. Check your computer.`, `Still sending.` and the routes' own sentences, which exist today. No plan and no voice limit is named.

## Sending

The daemon writes every word but the person's own. The dial sends an id and which button, never text.

### The pin

`Notices.pin(id)` gives, for a Needs you card that is listed and not `sending`:
`{id, agentId, engine, session, line, at}`. `session` is the card's first key when it names one (`<engine>:<id>`,
`noticeKeys`); a card without it has no buttons. At the send, in the same tick as the route is called:
1. the agent is still listed under `agentId`, live, and its session key equals `session`; else `Not sent. Its session changed.`, and nothing is sent;
2. no other send of that card is on its way; else `Still sending.`. Clarify only: the card is still open; else
   `Answered elsewhere.` (a Voice whose card went meanwhile is still sent, as pinned);
3. the words go to `agentId` by its own route, never to the window's selection (`plain` in `voice.begin`,
   `cableSession.ts:2051`, is false whenever `replyId` is present, well formed or not). A malformed `replyId`, or one
   beside another purpose, is refused at Done with nothing uploaded, as today's purposes are;
4. (the final review) the list says which session an agent id is, not which one a terminal holds. A route that types asks
   that too, after its own last look and before its Enter, and one that cannot say refuses the words and keeps the card:
   "Routes". Plain voice goes as it did.

### The text

Voice:

```
<the words>

My reply to your dial notice <id>, asked <age>:
> <quote>
```

Clarify (the PM's draft of 2026-12-01 with the four changes below; Diego took the words with C1 on 2026-12-02, and turning
Clarify on is still a word of its own):

```
Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.

Your dial notice <id>, asked <age>:
> <quote>
```

Against the draft: (1) `You may read to get this right.` is new: "do not start anything" could keep it from looking up
what the person is missing. (2) `this turn` for `for it`: every notice of that turn is held back, not that ask's alone, so
the words must not invite another. (3) `That card is closed;` is new: it is, and the skill would have the agent close it,
where `--done all` takes its other cards. (4) `Then end your turn.` is last, after all it must do before.

`<id>`: 8 hex digits, from the desk. `<age>`: `just now`, `N min ago`, `N h ago`, by the wall clock at the send, never
negative. `<quote>`: `JSON.stringify(line)` of the desk's own line.

### What the quote cannot do

- **Leave its quote.** `"` and `\` are escaped, and every control character, U+2028 and U+2029 became a space before the
  line was kept (`dialNotice.clean`); the desk runs it again before it quotes, so a line from an older file is clean
  too. It is one line, and nothing follows it.
- **Become a command or a key.** It is never first: the person's words, or Clarify's fixed text, come before it, so no
  `/`, `!`, `#` or `@` of the agent's starts the prompt. Where words are typed as one line, each control character
  becomes a space after the text is composed (`hosts/text.ts`), so the quote cannot press Enter or end a paste.
- **Be taken for an engine's own prompt.** #4690's marks and `<cross-session-message ` are read from the prompt's start.
- **Grow.** At most 120 letters and 239 bytes, beside 20,000 for any route. The line is cut by the desk between letters.
- **Reach another session.** The pin above, and what each route that types asks right before it does ("Routes"); the quote
  goes only to the session that rang the card. Left: the moment between `/clear` and its hook being heard, for a terminal
  typed into or a mod's poll answered in it (up to 25 s in a Claude Code whose hooks are never heard but whose mod polls),
  and words Claude Code took and holds behind a turn, which are the person's queue there.
- **Show what the round dial cannot draw.** The line is `roundDrawable` already: such a letter is `?`, also in the quote.

### Routes

| Agent | Buttons | Reached when | Busy | Refused, and what the dial says |
|---|---|---|---|---|
| Claude Code, plugin's mod polling | `vc` | the mod took the text (`toMod` `taken`) | taken now, run after the turn | `busy`: "… has not taken your last words yet."; no poll in 5 s: typed if it can, else "… is not listening yet. …" |
| Codex, its own queue | `v` | `codex queue` said queued | queued | timed out: **unknown**, so "… did not answer." and the card stays; failed, missing, or a home Harness does not trust: "Codex could not take it. Try again." (the app's: "Update ChatGPT, then try again."), and never typed: `/new` sends no hook before the new thread's first turn. No queue: no button |
| Claude Code whose hooks are heard, typed into by Orca, tabs, kitty, WezTerm, Zellij, Rex, VS Code, Cursor or cmux | `vc` | the adapter's `type` said `true` | refused: "… is busy. Say it when it is done." | their own sentences; another session that started or took a prompt in its process or terminal since it last did: "… did not answer.", asked again after the adapter's last look and before its Enter |
| Claude Code in herdr | `vc` where its hooks and Harness's plugin were heard, else `v` | herdr took the prompt | refused, the same | herdr's read of the pane right before it (`agent.get`) does not name the session that rang, or names none: "… did not answer." A pane or a row herdr's list gives no session (its Claude Code integration is not in), or Codex's: no button |
| Herdr's and cmux's own rows; Claude Code in Herdr with no mod; Claude Code with no mod that only the scan found | none | | | `Answer in <app>`: nothing there says which conversation the words would reach |
| The Claude app, the ChatGPT app at rest, each by its session's own id | `v` | the source's `send` said ok | the source's own | the source's own |
| Harness pane | none until Q5 is answered (`PROPOSED P6`) | the core's delivery said `delivered` or `started` | taken back after 20 s: "… is busy. Say it when it is done." | `rejected`: `Not sent. Try again.`; `unknown`: "… did not answer.", the card stays |
| Claude Code no route reaches (`voiceRefusal`), an app that only holds words (`held`), caps without `v` | none | | | `Answer in <app>` |
| A caller with no session, a card no list holds (`who`) | none (`PROPOSED P5`) | | | `Answer in the app` |
| Another computer, cloud | no card exists | | | |

`act` is computed from what the source says of its own route for a card (`HostSource.takesCard`) for the agent's own entry,
read once for all the rows, not from the ring the dial holds: with a window open on its tab an outside agent is on no ring,
and its card still has buttons. It chooses no sentence and reads no file; a source that does not say takes no card's words.

Buttons that are there and refuse, each with the card kept: in a terminal typed into, while an agent this one started in
it runs and up to 40 s after; a Codex from before `codex queue`, each time ("Codex could not take it. Try again."); a
resting Claude app session whose plugin is not on, after 30 s ("… did not open in Claude. Try again.").

A Codex timeout may have queued the words, or may still: since #4702 nothing ends a `codex queue` that is past its 10 s. The
card stays. Until that process has ended, the conversation answers `… has not taken your last words yet.`, and while four
of them are past 60 s every Codex conversation does. Pressed again once it has ended, or after a restart of the devices,
which forgets it, the agent can get the words twice. A late one reads as the person's prompt, and marks that agent's waiting
cards prompted. Plain words that come late close its plain or proceeding card, never a waiting one while typing is off. A
card's close none, for 10 minutes from the send and until another turn of that agent and 5 s of rest; later they close the
same. Read in `codexQueue.ts` at `bd659ca571`. That is the price of never closing on a guess (decision 4); the sentence says
it did not answer, not that it failed.

### A Harness pane

`core.turns.send` answers nothing: the paste, a hold (an open permission prompt), a refusal and an expiry are told later
to the windows alone. The core already has the door that answers: `turns.deliver(agentId, text, deliveryId)` with
`onDelivery` (`core/deliveries.ts`), used by Agent Messages, the agent browser and the orchestrator. The devices are not
in `TURN_DELIVERERS` (`core/api.ts:967`) and run with `DELIVERIES_OFF`. Adding them is one word in the core and is Ken's
(Q5). Until then a pane's card takes the screen with `Answer in Harness` and no buttons, and plain voice to a pane closes
nothing (its `ok` is not "reached").

With the door: both buttons and plain voice to a pane go by `deliver`, and only for an agent that has an open card; every
other dial voice keeps `send`. A delivery under an id waits for the running turn to end (it does not steer), so after
20 s still `queued` it is taken back with `cancelDelivery` and the dial says the agent is busy; one the pane is already
taking is waited for, at most 65 s in all.

## Clarify's turn

The words say not to ring. That is not enough: the dial skill and the session-start line tell the agent to ring before it
ends a turn that leaves the person something to decide, the second look tells it so again, and every turn's end may ring by
itself. So the devices hold that turn quiet. **The risk is the other way round: a real Needs you swallowed.** Each rule
below ends the quiet on doubt.

### When it begins

The start of the turn Clarify's words make, as its own prompt hook tells it (`observed.ingest` answers `clarify`). A hook
says nothing of its prompt's words, so a start is known to be Clarify's only by its place, and only when **all** hold:

1. the agent's own hooks and Harness's plugin have been heard since the devices started, and the route records the send in the line of the
   agent's starts (`Entry.dialPrompts`). Elsewhere Clarify has no button (`act` `v`): its turn could not be told;
2. nothing at all was heard of that session since the send (a start, a stop, a prompt, a subagent, a second look's yes), and
   no other words of the dial are in the line;
3. the agent was at rest at the send, 2 s after its last stop or change by its hooks (`TURN_SETTLE_MS`), and Claude Code's
   own record says idle by then: one that is missing, half written, another process's or not read in 1 s tells nothing, and
   then nothing is sure. And the start came within 15 s of the send, or of the route's answer once there is one.

**Clarify goes at once, in any state** (Diego, 2026-12-03). Pressed while a turn is under way (the agent is writing its
last words, most often, or a background task keeps it working), it is queued behind that turn as words a person types in
its chat are, and its card goes. Its turn is held quiet only when sure: the agent known at rest and its record idle as the
words are sent (3 above). Sent while it works, its start could not be told from a cron's round, a message of the person's
or a turn another plugin's hook goes on with, so its turn rings as usual: the accepted trade-off. Typed into a pane, it
follows the busy rule of Reply and Voice: an agent that works there, or whose rest is not known, is refused with
`<name> is busy. Say it when it is done.` and the card stays.

Else the record is used up and nothing is held back. The start reads `clarify` all the same: the words were the daemon's, so
nobody is taken to be there by it and no ring is kept quiet ("Its start, for the rest"). The 15 s is `CLARIFY_START_MS`; a
start that comes later, when `/compact` or a long Stop hook stood between, is not held quiet. A press from an old list, where
no button was drawn, is refused with `Not sent. Try again.` and its card stays.

Left, and said plainly: a prompt of someone, a cron's or a `/loop`'s round, that comes in that very session between the send
and its start (a moment for a typed route, up to 5 s for the mod's poll; also one whose hook was in flight as the words went)
is taken for Clarify's, and by the mod it can last that whole turn. Clarify's own start
then follows and ends it. Also left: a question of an MCP server answered within 6 s, whose prompt is not seen; on Windows
under load, a prompt seen after its answer;
and, after Clarify's end whose own report was lost, a turn with no start heard (a background task wakes the agent) whose
report beats its stop: its second look can be withheld for up to 10 minutes, while its notice rings. And a Stop whose hook was
lost, its report heard: the end the next Stop tells is silent. All of it is in the release note.

The other way, never a swallow: a Claude Code found open whose own record says no state counts as busy
(`OpenSessions.busy`), whatever its hooks say, so Clarify's turn there is not sure and rings. And a report of the turn
before that comes after Clarify's start (the first stop since the devices started, on Windows) is taken for Clarify's own:
its turn may ring.

### When it ends

At the first of: its turn's end as told (done, error, aborted, idle by the transcript where Claude Code says no Esc);
**any next start** of that session, whoever wrote it; a prompt that waited in it being over (the person answered a
question, a plan or a permission: what comes after is work, in the same turn, and its ring is real); `session-end`, the
agent leaving the list; 10 minutes from its start (`CLARIFY_TURN_MS`); a restart of the devices. It is kept in memory, one
an agent, 20 agents, the oldest out. After it, everything is as usual at once.

**A notice and a prompt ring from its first Stop on,** for good, its subagents running or not: a turn another plugin's Stop
hook goes on with, or its lead after its subagents, is work. The Stop's own hook or the plugin's report of it says that it
came, whichever is heard first. That Stop's one report is still withheld and its end still silent, until a subagent's start, a
further Stop, a failure or a yes says that the turn went on: from there nothing of it is quiet. A notice also rings while the
agent waits on a prompt of that turn: it may be the answered agent's.

| Where the agent is | Begins by | Ends by | Not certain |
|---|---|---|---|
| Claude Code in Orca, Terminal, iTerm2, Ghostty, kitty, WezTerm, Zellij, Rex, cmux, VS Code or Cursor terminal, typed into or by the mod, its hooks heard | its prompt hook | its Stop hook; Esc by the transcript | a Stop and an Esc both lost: the next start, else 10 min |
| VS Code's and Cursor's Claude panel, the Claude app, with the mod and the hooks heard | the same | the same | the same |
| Claude Code in herdr listed by herdr alone, or any session with no hook heard since the devices started, or a route that keeps no record | not known | | no Clarify button |
| Codex anywhere | | | no Clarify button (Diego said yes to Claude Code alone) |
| A Harness pane, Orca's chats, opencode, Herdr's and cmux's own rows | | | no button at all, as before |

A background process of that session that rings during the turn, and a subagent of it, are held back too: their caller is
the session.

### What is held back, in that turn and for that agent alone

1. **`harness device notify`**, every kind: no card, no ring, no row, nothing of the limits taken, `rangThisTurn` not set.
   It answers a fourth word, **`not needed`**, exit 0, nothing on stderr, no id. Not `limited` or `no dial`, which an agent
   may read as "try again"; not `shown`, which is untrue and has an id to close. The skill already says the answer carries
   the ask whichever word it prints, so its text does not change. An older `harness` on the agent's PATH prints `no dial`
   for a word it does not know, and exits 0. `--done` and `--list` work as ever.
2. **The second look:** a stop of that turn that asks is answered `nudged` (no block, no `dial_nudge_*`), also when its
   report comes after the turn's end. One report alone, as the next is of a further Stop, and none for a turn that failed. It
   is over at the next start of the session, whoever wrote it, and 10 minutes at most.
   Not while a prompt of the turn still reads as waiting: an agent that stops was answered, and what it did since is work.
   By the stop's caller, as the notice is: a session a Harness pane holds is nudged.
3. **The turn's own end.** The card is gone, so the rule that kept its agent's ends silent (`rule:notice`) no longer
   holds: without this the end would ring as any turn's. It is `silent`, its tile and answer drawn, in All and in Needs
   you. A turn that **failed** is put in the drawer without a ring (`list`): nothing was asked again, and the card is gone.
4. **A question, plan or permission it waits on:** no ring and no screen, on every dial. Its row stays in the list, behind
   the bell, with `Answer in <app>` (decided by the PM's order of 2026-12-01): it really blocks the agent, and the bell is
   then the only way back to it. On a dial without `needs` the same question is held for its row and not asked. A wait that
   came in that turn does not become new when the turn's quiet ends.
5. **Its other cards.** None rings by what Clarify did: not a card that stood behind the one that went (`settle`, `held`),
   not a quiet one at that turn's end (`rouse`): it stays quiet and is asked at the next turn's end.

### Its start, for the rest

Clarify's start is nobody being there and no answer: it is not `byPerson`, closes no card (`prompted`), takes no voice or
draft that waits to be counted (`usage.turnStarted` is not called for it), leaves nothing `unwaited`, and clears
`rangThisTurn` as any prompt does. For presence it is any start that is not the person's. Nothing is excused: the limits
(`NoticeLimits`), presence and the skill's "One notice per ask, never twice" have no exception any more.

## Typing

### What #4690 tells us, and what it does not

`observed.ingest` answers, for a hooked turn start, `person`, `relayed`, `dial`, or nothing:

| Start | Answer | Why |
|---|---|---|
| The person types, Claude Code or Codex | `person` | the prompt hook |
| A message typed while Claude Code works | `person`, **at Enter** | measured: the hook runs per queued prompt as it is queued; it may run a second time when the mode or the hooks change before delivery |
| A background command's, subagent's or Monitor's end, a subagent's message, a hook's feedback, an idle or delivery notice, another session's message | `relayed` | the text's own start and end |
| A **cron** prompt, a **`/loop`** round | `person` | no mark in the input: **wrong** |
| An Artifact's comment, some notices without a tag, a text Claude Code changes later | `person` | #4690 says so: **wrong or unknown** |
| A program that types into the terminal (an Orca orchestrator, `tmux send-keys`, another agent driving a pane) | `person` | it is typing: the hook and the transcript both look the same |
| Voice from the dial | `dial` | in order; a sentence typed while the dial's words wait can be taken for them |
| Codex: anything it submits itself | no hook | #4690: none seen (goals and auto-compaction were not driven) |
| Harness pane, any engine | not here | `turn_started` says nothing of who; #4690 does not change it |
| agy, commandcode, engines with no hook | nothing | no prompt event |

### The rule

A `person` start closes all of that agent's cards only when we can say it was a person. **Not known keeps the card.** All
of these must hold:

1. **An outside Claude Code or Codex session.** A Harness pane: nothing until the core says who wrote the start
   (`PROPOSED P4`, Q6). No hook, or none heard: nothing (`PROPOSED P4`).
2. **The agent was not working as it came** (`PROPOSED P7`). A prompt sent while it works is heard at Enter, and its hook
   can run a second time at delivery, behind a ring the person has not seen; what Codex's hook does for a queued prompt
   is not known. This replaces the mockup's 2 s rule (R1). Left: a second run that comes once the session is idle, after
   a ring at that turn's end (only when the mode or the hooks changed in between).
3. **No words of the dial are on their way to it.** The dial's words are told apart only by being next in line: a
   sentence typed meanwhile takes their place, their own start then reads `person`, and after 10 minutes, a Codex
   timeout or a wake (`appWake.ts`) there is no record at all. From any send but a definite refusal, on every route and
   the wakes too, until the session has been idle for 5 s, `person` closes nothing. After a Voice with a card or a
   Clarify, today's `prompted` end does not run either in that time. herdr's, Herdr's, cmux's and opencode's own lists
   say one sentence of words refused before they were typed and of words that were not answered: theirs is never one.
4. **Claude Code: the report of its last Stop said it has no scheduled prompt** (`PROPOSED P10`). Its Stop hook's input
   has `session_crons` (measured, `2026-11-27-needs-you-right-part5-plan.md:198`). The plugin's Stop command
   (`deviceClaude/stop.ts`) already reads that input and reports every stop to the devices' listener (`nudge`): it adds
   one bit, `crons`, never the text. The devices keep it per session, in memory, 64 at most, and drop it at every turn
   start (after it was read for that start), error, abort and `session-end`, so a cron made in a turn whose report was
   lost, or that was interrupted, is never read as none. No report since, an older plugin, the skill off, or `crons`
   true: typing closes nothing there.

Why the Stop's bit and not the transcript's `promptSource` (the mockup's pick for R10): the line is not in the file when
the hook runs, and whether a cron round carries `system` is not known. The bit is there before any round can fire, as a
round fires only once the session is idle, after a Stop. Two facts are checked on a real Claude Code before this ships
(T-cron in the plan): a `/loop` and its wake-up are in `session_crons`, and a removed one leaves it. If not, typing closes
nothing for Claude Code and Diego is asked again.

`PROPOSED P9`: a program that types looks like the person and closes cards unseen. Diego's own setup has one (the PM
types into its children with `orca terminal send`). Diego's children do not ring today (the notify command is forbidden
to them), so nothing of theirs is lost; but anyone else who drives, through Orca, agents that do ring loses their cards
unseen. Nothing in the hook or the transcript can tell. Written: accepted, and said in the release note; the alternative is that typing closes nothing for an agent in Orca.

### Open before typing is turned on (the maintainer's side, 2026-12-01)

Not checked here and not in the branches, as typing is not in them. Each is settled, or shown wrong, before it is:
- a durable cron and a routine may not be in `session_crons` (`.claude/scheduled_tasks.json` of the folder, also another
  session's): their file being there, stat alone, would have to count as a cron;
- a Stop that is blocked goes on with no turn start, so its bit has to go as the yes is answered;
- T-cron also measures a one-shot and a `/loop`'s wake-up, which leave the list as they fire, close to a typed prompt;
- `background_tasks` that holds an agent, an Artifact's comment, "Background agent … was stopped by the user." and
  "Continue from where you left off.": not known, so nothing closes;
- a `codex queue` past its 10 s can queue its words after item 3's 10 minutes: their start then reads as typed, and a Voice on
  one card would close them all;
- Codex's goals, auto-compaction, the ChatGPT app's automations and a program's `codex queue` were not driven: Codex closes
  nothing by typing until they were;
- P9: the maintainer's own PM wakes children with `orca terminal send`, and those may ring.

## `/clear` and `/new`

- Claude Code outside a pane: `session-end` (today).
- Harness pane: the agent keeps its id and its list entry's `sessionId` changes. `look(true, …)`, which already runs at
  each read of the core's agents, ends a card whose session key names another session of the same engine than the entry
  does now (`cleared`). An entry with no session, a different engine (a retarget) or the same session ends nothing.
  `PROPOSED P12`: a fork or an engine's resume that takes a new session id in the same agent also counts as a new
  conversation.
- Codex outside a pane: **not met**. It sends no `session-end`, its `SessionStart` does not name the thread it replaced,
  and since 0.167 one daemon with no terminal runs every thread's hooks (`observed.ts:1243`), so neither the process nor
  a terminal says which thread went. Its card stays until another end (`PROPOSED P13`).

## Plain voice

Words from the dial that reached an agent outside a pane as a turn close all its cards: a press on its face, a carry or a
selection spoken to it, a draft sent, words the window routed (`inWindow.sent` names the agent). Not: a question's
answer, a form, a search, a draft's edit. A pane: nothing until Q5. Every dial's, the Pro's too. In the session's order the cards go after the send
answered and before the dial is told, its rows first, so its answer and its rows agree.

## Two cards, two dials, two presses

- Two cards of one agent: two pages, each its own ring (a `needs: "v1"` dial). Voice and Clarify close one; typing and
  plain voice close both.
- Voice on one while the agent has not taken the last words: the route refuses, that card stays.
- A round dial and a Pro, or two round dials: every `needs: "v1"` dial gets the rows and may take its screen. The Pro
  and older dials get today's frames. The first press claims the card; Clarify on the other says `Answered elsewhere.`
  or `Still sending.` while the first is on its way. A Voice recorded on the other dial takes its own claim at its send:
  it goes when none holds, also when the card is gone, and is refused while one does.
- A tap names the row (`agent.open.id`), so it ends, or counts as answered, the card that was tapped and no other of that
  agent; a Voice with a card counts that card's wait alone as answered on the dial, too. Callers with no session in one folder share an agent id.
- The same `clarify` frame twice (a resend): the same `requestId` is answered with the first one's result and sends
  nothing.

## Losing the link

| When | What happens |
|---|---|
| Unplugged while recording | today: the recording dies, nothing is sent, the card stays |
| Unplugged after Done | the words may still go; the card goes when they reached, and is missing from the next attach's rows |
| Unplugged while Clarify is on its way | the same |
| A `needs` frame lost | the next one is the whole list, and a press that is refused is answered after one; a lost `ring`/`take` is not sent again (as a lost question today) |
| A `clarify.result` lost | the 80 s line; the rows say the truth |
| The devices restart | a card in `sending` is back as `restored`; words already taken are with the agent. At most 1 s of ends not yet written can come back as rows (today's write delay) |
| The last dial unplugs | a Harness agent's cards go (today) |
| The agent's computer sleeps | nothing new: the card is local to it |

## Old and new

| Dial | Daemon | What happens |
|---|---|---|
| old | old | today |
| old (or a Pro) | new | no `needs` in the hello: today's question frames and rows, one an agent, `(1/m)`. New ends apply: plain voice, typing, `/clear` |
| new | old | no `needs` in `welcome.features`: today's screens, no buttons, no `replyId`, no `clarify` |
| new | new | this spec |

A dial that said `needs: "v1"` and a daemon that goes back to an older one: the next `welcome` has no `needs`, and the
dial drops its rows with the session. The agent, the skill and the plugin of an older release: Clarify still works (its
words carry the rule); typing closes nothing for Claude Code without the plugin's new bit.

## Counts

Checked against `cable/dialUsage.ts` and the maintainer side's table of 2026-11-30. No backend event, name or allowlist
changes here.

- **Every close keeps its reason**, in the log (`[device] notice · <reason>`, one fixed word) and in the desk's memory (a
  count a reason since its start, for tests and the log's daily line; nothing on disk): `done`; `typed` (`typed`, and
  today's `prompted` by a start the person wrote); `voice` (`replied`, `spoken`, and `prompted` by a start that is the dial's words); `clarify`; `turn` (`prompted` by a Harness pane's
  turn start, which does not say who wrote it); `gone` (`gone`, `cleared`, `detached`, `tapped`);
  `expired`; `dropped` (`sixth`, `full`, `replaced`). Eight words. These words replace the log words in "Ends".
- **Answered** (`waitEnded` `answered`): `done`, `typed`, `voice`, and `turn`, as today. One prompt or one
  voice that closes N cards counts N: each card was a ring that asked. **Clarify is no answer**: it ends
  its card's wait as `gone`, is not presence, and never goes through `tapped` or `voiceEnded`.
- **What a waiting card became** (`dial_notice_waiting_<kind>_*`, #4697, joined on 2026-12-01; the rest is
  `2026-12-01-waiting-answered-counts-design.md`'s table), by its end:

  | End | `claude`, `codex` | Panes, `other` |
  |---|---|---|
  | `replied`: a Voice on it that reached | `answered_<time>`, also where no prompt was heard | `answered_<time>` |
  | `spoken`, `typed`: words that close every card of the agent (`said`: an other card's alone) | `maybe`, each one | `unknown` |
  | `cleared` and a new conversation, `gone`, `expired`, `sixth`, `full`, `detached`, `turned` | prompted `maybe`, else `none` | `unknown` |
  | `tapped` | `maybe` | `unknown` |
  | `clarified` | nothing: no outcome and no name | nothing |

- **To mark and to close are two things.** A start by the person or the dial marks its session's waiting cards prompted,
  always, also while a card's words are on their way to its agent; it closes the agent's other cards only when none are.
  So the start of a Voice on one card marks the others too, whichever side of the send's answer it is heard on. A start
  that takes Clarify's record marks none and closes none. The mark and that close find the session by the key its hook
  names, though no list holds it; a typed prompt does not, and closes no card back from a restart then.
- **Use of the dial** (`dial_used_*`): a press of Voice or Clarify, a tap on the text, and the bell's tap where it opens
  an agent. Not: a screen that opens by itself, ✕, a swipe or the physical button that sets it aside, turning pages. The
  dial tells the daemon nothing of those.
- **Nudges:** Clarify's turn gets no second look (above), so `dial_nudge_*` does not move by it. A notice answered `not needed`
  is in the log's tally and in no usage count.
- **The plugin's Stop reports (#4704):** counted as `main` counts them, whatever is answered. With Clarify on, a report
  of its turn that asks is an ask that did not ring (`dial_stop_claude_ask`, no `_ask_rang`), as its notice is no ring.
  Whether that is to be told apart is settled when Clarify is turned on (4.6); off, nothing differs.
- **Cron and `/loop`:** with typing on, a round that were read as typing would close every card, waiting ones too, and no
  count could tell it from typing. The gate in "Typing" exists so that it does not; what it cannot see stays a limit.
- **Not comparable:** from its release on, `dial_wait_*`,
  `dial_wait_*_dial_*`, `dial_value_ring_*_answered_*`, `dial_wait_none`, `dial_notice_present`, `_present_roused`, `_limited` and
  `dial_nudge_*_rang_*` cannot be compared with the days before, and
  more turn ends ring (`rule:notice` is silent less, as cards close sooner). The pull requests and the release note say so.

**Proposed to Diego, not done here** (each needs new events, a backend allowlist change and its review):

| Count today | What it would mean after, with nothing done | What would fix it |
|---|---|---|
| `dial_notice_shown`, `_waiting`, `_limited` | a second card of one agent rings by itself, so more take a part of the limits | nothing |
| `dial_wait_*` | a wait ends at the first answer by voice: shorter, nobody answered faster | a new meaning from the release day, written in the README |
| `dial_wait_none` | also a wait Clarify ended | a name of its own for it |
| `dial_notice_present`, `_roused` | changed on a `needs: "v1"` dial: every quiet card is asked at the turn's end, and a second card rings by itself | nothing |

## The cable

All in `cableSession.ts` and the firmware; `CABLE_PROTO_VERSION` stays 3 (a capability, not a new envelope).

- **hello** `needs: "v1"` (round dial). Any other value is off. Per session, reset as the others.
- **welcome.features** gains `needs`, only to a dial that said so. The firmware reads no feature at all past 16 names
  (`cable_features.c`); a round dial gets at most 11 today and 12 with this one. A test holds the count.

**`needs`, daemon to dial**: the whole list, replaced at every change, and at attach after the drawer. A row added or gone
is sent at once, and before the `voice.transcript` or `clarify.result` of the press that took it, in that session's
order; a change of text, `act` or `take` alone waits up to a second.

| Field | Type | Limit | Meaning |
|---|---|---|---|
| `t` | `"needs"` | | |
| `total` | int | 0..999 | all rows, for `n/m` past eight |
| `items` | array | 8 | the eight newest, a ringing row always among them, sent newest first (Diego, 2026-12-03); the oldest are dropped first when the frame would pass 7,936 B |
| `.id` | string | 1..15 B | a card: its 8 hex digits; a wait: `w` and 8 hex of a UUID made as it opened; a pane question: `q` and 8 hex of its request id's SHA-256 |
| `.agentId` | string | 1..47 B | a longer one is not sent (`dialKeepsId`) |
| `.name`, `.machine` | string | 39 B | `whoIs`, cut by `dialText` |
| `.engine` | string | 11 B | |
| `.text` | string | 1..239 B | the card's own line, never `(1/m)`; through `noticeSummary` |
| `.ageS` | int | 0..86400 | at the send |
| `.kind` | `card`, `wait`, `pane` | | |
| `.act` | `""`, `"v"`, `"vc"` | | unknown letters ignored |
| `.where` | string | 23 B | the app's name, for `Answer in <app>`; `""` draws nothing |
| `.ring` | `true` or absent | | in one frame, once |
| `.take` | `true` or absent | | while it may take the screen; the dial opens an id once |
| `.once` | integer or absent | 0..999999999999 | a Harness pane's waiting or plain card: on the bell until a person saw its page, and again once this stamp of its last newness differs (C7). 0: never new; else the monotonic ms it became new, whole, + 1. On every frame of the row; any other value is read as none |

**Beside the old frames.** Every session keeps its `QuestionInbox` whole, so `owedQuestions` still fills a dial plugged
in beside another. A `needs` session suppresses cards and waits only as it writes: in `giveQuestion` and `resendQuestions`
(marking them asked and told, so nothing rings them later) and in `replaceNotifications`. Drawer rows of cards and waits
carry a `need` tag on the daemon's side; the list is built for each kind of dial before `cableHost.listUnread` lets a row
displace its agent's news and before the cut to eight, so a `needs` dial keeps that news. `reholdNotice` (Pro) does not
change. A pane question keeps its `question` frame (its ring, its face, its screens); its `needs` row adds the page, and
the dial shows one page for the two. `questionsOpen` (an id alone today) keeps its first question's text and time too.
Only this computer's pane questions have a row; another machine's, and a cloud agent's, stay as today (`PROPOSED P22`).

**`needsText` and `needs.text`** (2026-12-02, `2026-12-02-notice-long-design.md`, "The cable"): `welcome.features`
gains `needsText`, only beside `needs`. The dial then asks `{t: "needs.text", id}` for a card row's whole text, the page
on the glass and the next, and the daemon answers `{t: "needs.text", id, text}`, the card's whole text (1..956 B) else
its line. An unknown id gets nothing; at most 4 asks a second a session. The row's `text` stays the line.

**`agent.open.id`**, dial to daemon: the row's id, optional.

**`voice.begin.replyId`**, dial to daemon: 8 hex digits, with `agentId`, alone of the purposes.

**`clarify`**, dial to daemon: `{t, id: 8 hex, requestId: 1..23 B}`. Unchanged on 2026-12-03: on ok the dial goes to
the agent's face, and the daemon opens the app. Answered always:
**`clarify.result`** `{t, id, requestId, ok: bool, message?: 1..119 B}`. At most one a second a dial; a faster one is
answered `Not sent. Try again.`

The table goes to `devices/harness-pro/docs/cable.md`, section 2 (the only cable contract in the repo: the
`docs/specs/cable-protocol.md` the sources name does not exist), as a round-only capability the Pro does not say, and
section 5's list of ignored messages gains `needs` and `clarify.result`.

## Firmware (round)

- `ui/habitat/needs.c`, `needs.h`: the rows, their order, `ahead`/`aside`, the guards' decision, paging and the dead
  time. No LVGL, no FreeRTOS: a host test compiles it alone.
- Memory: 8 rows of 16+48+40+12+40+240+24 B and 24 B of state, about 3.6 KB in PSRAM BSS, and one static parse buffer of
  the same size in the reader task's file. Both are whole, so a row is never half written. No heap.
- The scene: the inbox page's 26 runs, two boxes and two labels for the pills and one line: 31 of 40 (`HT_RUNS`). A test
  counts them.
- `cable_client.c`: `needs`, `clarify.result`, `replyId`, `clarify`, `hello`. A `needs` frame with a row that does not
  fit its field drops that row, never cuts an id.
- Voice: `action_t.value` 8, `audio_client_start_reply(agent, card)`; `voice_return` is the needs screen. `voice_target`
  and `voice_engine` come from the row.
- The face and the bell: `is_question`, `question_prompt` and `notice_unread` read the needs rows too, so an agent with a
  wait or a pane question still looks asking. A card never shows on the agent's face, which keeps the agent's last recap
  (Diego, 2026-12-03, replaces D2 of `2026-12-02-notice-long-design.md`). The bell counts as "The bell" says.
- The physical button on the needs screen sets it aside; on a recording it cancels, as today.
- The bell opens the newest needs row (Diego, 2026-12-03), else today's inbox. The pages are the needs rows, newest first, then today's news rows.
- Nothing is written to flash. No new setting.

## Where the code goes

| File | Change |
|---|---|
| `cli/src/cable/notices.ts` | `pin`, `claim`, `need`, the new ends, `needs()` rows; today's marks untouched |
| `cli/src/cable/noticeReply.ts` (new) | the two texts, the quote, the age: pure |
| `cli/src/lib/dialNotice.ts` | the answer `not needed` |
| `cli/src/cable/cableSession.ts`, `cableFleet.ts` | the capability, `needs`, `clarify`, `replyId`, `agent.open.id`, the suppression |
| `cli/src/cable/cableHost.ts`, `hosts/types.ts`, `hosts/observed.ts` | `act` of an agent; what a send is for; the `clarify` source; words on their way (`appWake.ts` too); `listUnread` by kind of dial |
| `cli/src/services/devices.ts` | wiring only: rows, take, ends, typing |
| `cli/src/deviceClaude/stop.ts`, `services/devicesListener.ts` | the `crons` bit |
| `cli/src/services/devicesProcess.ts`, `core/api.ts` | only with Q5's yes |
| `devices/harness-device/firmware/main/…` | above |
| `docs/cli.md`, `devices/harness-pro/docs/cable.md`, the 2026-11-27 design (rule 5) | the words that change |

`services/devices.ts` is 4,000 lines: the new logic lives in the desk and in `noticeReply.ts`, and the file gains only
calls.

The core does not change, but for Q5 and Q6, each Ken's to allow. No backend change. No new usage name.

## Design (docs/feature-design-rules.md)

Reviewed revision: ______  Reviewer: ______

1. **Growth.** No new record. A card ends as above; `dial-notices.json` keeps its format, 20 cards. In memory: one claim and one `need` a card; `crons` bits,
   64 sessions, gone at the next start; "words on their way", one flag a listed session; Clarify's turn, one an agent, 10
   minutes, 20 agents at most (the oldest out); the last `requestId` and its result a dial. Rows: 8 sent.
2. **Concurrency.** One process, one desk; a press claims its card synchronously before the route is awaited, and every
   send re-reads the pin in the tick it calls the route. Ends are idempotent: a card gone is gone.
3. **Read cost.** Rows are built from the desk's map (20) and the entries held; a `needs` frame is 8 × about 800 B at
   worst, 7,936 B, and is sent only when it changed but for its ages. Whether a card has a route is asked at most once a
   second an agent, over one merge of the list for all the rows, and reads no file.
4. **Scale.** 10x: 200 cards is past the cap of 20, which holds. The rows a frame cannot hold are said by `total`.
5. **Compatibility.** The table above. Readers of `NoticeEnd`, `PromptSource`, `nudge` and `notif.replace` are listed in
   the plan's tasks, each with a test.
6. **Migration and rollback.** None stored. Order: CLI, then firmware. Back: an older CLI sends no `needs`; the firmware
   of the day before ignores it. Clarify is off by the daemon alone (`act`), without a firmware.
7. **Audience.** A card's text goes to this computer's dials only, as today. The quote goes to the session that wrote it.
8. **Identity.** Words go under the agent's own login, by the routes the dial uses today. Nobody else's work runs.
9. **Failure.** Each refusal is a sentence on the page and leaves the card. Each end is one fixed word in the log. No
   line, id, session, app or folder is logged; `voice →` lines keep `(refused in <app>)`.
10. **Platforms.** macOS, Linux, Windows: the same. Windows' mod follower and the typed routes answer as today. Codex's
    `/clear` by its process is read the same on the three; a Windows Codex without a terminal of its own ends nothing.

Privacy: nothing new is stored, logged or sent off the computer. Audio goes where voice goes today, and the quote is
added after it, here. `crons` is a bit. The usage counts: Voice ends a wait as words do since #4683; Clarify ends it as
`gone`, so "answered on the dial" keeps meaning an answer (`PROPOSED P14`: the count alone; the card goes all the same,
by decision 5).

## Against today's rules, one question each for Ken

Settled 2026-11-30: the maintainer takes Diego's direction, so Q1 to Q4 and Q7 to Q9 are answered as this spec writes
them. Open: Q5 and Q6, which touch the core, and the cron and `/loop` half of Q2. The maintainer reads this spec before any
pull request is opened. Releases follow our own
rhythm: the hour is told to the maintainer's side before, and the nightly is green before a CLI release.

| # | Rule | This spec | The question |
|---|---|---|---|
| Q1 | #4679 rule 5: only the agent (or its leaving, or 24 h) closes a waiting card | Voice and Clarify that reached close theirs; plain voice that reached closes all that agent's | Do you accept these two ends, given that "reached" is the route's own answer and everything else keeps the card? |
| Q2 | #4679 rule 5, removed on purpose: the person's prompt does not close a waiting card | It closes all of that agent's cards, only when it is idle, no words of the dial are on their way, and, for Claude Code, its last Stop said no crons | Do you accept it behind the `crons` bit? Is there a better mark than `session_crons`, and does it hold a `/loop`'s wake-up? |
| Q3 | #4679 rules 3 and 4: one card an agent on the dial, the next one silent | On a `needs: "v1"` dial each card is a page and rings by itself; others unchanged | Do you accept two behaviors by capability? |
| Q4 | Limits (`NoticeLimits`), presence, "one notice per ask, never twice" | **No longer asked (2026-12-01):** nothing rings after Clarify, so nothing is excused and the skill does not change | none |
| Q5 | The devices deliver no turn under an id (`DELIVERIES_OFF`) | They would, for an agent with an open card, to know words reached a pane | May `devices` join `TURN_DELIVERERS`? If not, is `turn_started` within 10 s of a send, with no other send open, enough to say "reached"? |
| Q6 | `turn_started` of a pane says nothing of who wrote it | Typing in a pane closes nothing until it does | Can the reader put who wrote it (person, engine, another agent, unknown) on `turn_started`? A pane's own paste (the window, the phone, Agent Messages) is typed too, so only the core can tell |
| Q7 | #4650: a wait always rings, with no presence read | It still rings, and does not take the screen while the person is there | Any objection to reading `present` for a wait and a pane question? |
| Q8 | `look` finds a restored card's agent and ends nothing | It ends a card whose agent has another session now | Does any pane change its session id without a new conversation? |
| Q9 | #4683: words that reached count as a dial answer | Clarify's do not (unchanged on 2026-12-01: it asks, it does not answer) | Is `gone` right for a wait Clarify ended, or do you want a word of its own? |

The maintainer's side on Q5 and Q6 (2026-12-01): do not open the core for a first version; the maintainer decides. A pane's
agents are the largest group in the counts of 2026-11-30, so the first version's buttons serve the smaller ones.

## Trial of Clarify's text

The trial of 2026-12-01 (v8): **its result is not used: it measured text A, which Clarify is no longer for.** Its rows stay
as they are.
A new one is designed in the plan (task T.3) and **not run**: it measures that the agent acts on nothing, runs no
`harness device notify` at all, and asks the question again in its answer, with what is going on and why it needs the
person, each option with what it leads to, and its suggestion with a reason. Nothing sends Clarify before Diego turns it on.

## Testing

Red first, each at the layer the behavior lives. `notices.spec.ts`, `noticeReply.spec.ts` (the hostile lines: quotes,
newlines, ESC `[201~`, backticks, U+2028, RTL marks, 239 bytes, an empty age), `cableSession.spec.ts` (the four old/new
pairs), `cableFleet.spec.ts`, `observed.spec.ts`, `stop.spec.ts`, `devicesListener.spec.ts`, `devices.spec.ts`,
`dialSkill.spec.ts`; firmware `test_needs.c` and new cases in `test_touch_ui.py`, `test_voice_ui.py`,
`test_cable_outbound.py`, `test_agent_snapshot.py`; e2e `deviceNotify.e2e.ts` with fake engines. The dial eval
(`testing/dialAppEval`): the dial it drives says no `needs`, so no score should move; what could: the `needsYou` checks of
the Claude, Orca, VS Code and iTerm2 (I17) scenarios (a wait's row) and the `wait.*` checks, through the new ends. A red
there is a bug here: no scenario, grader or baseline is edited to pass.

## The picks (Diego, 2026-12-02: all of them)

Each is written above as the pick. Diego's answer is yes to all. A pick that speaks of Clarify or of typing is how it works
once it is on; it does not turn it on.

- **P1** A tap on the text opens the agent in its app, and the card stays.
- **P2** 0.7 s of dead time after the screen opens by itself; 2 s without a touch before it may.
- **P3** A `--proceeding` page has no buttons.
- **P4** In a Harness pane, or where no hook is heard, typing closes nothing.
- **P5** A caller with no session (Cursor and others): no buttons; a tap takes the card away, as today.
- **P6** A Harness pane has no buttons until Ken opens the door that tells whether words arrived.
- **P7** A prompt typed while the agent works closes nothing (instead of the mockup's 2 s rule).
- **P8** A card that rang while no new dial was attached stays behind the bell.
- **P9** A program that types into an agent's terminal counts as you, and takes its cards away unseen. Your PM types into
  its children with `orca terminal send`: they are forbidden to ring, so nothing is lost today. Anyone else who drives
  agents that ring, through Orca, loses their cards.
- **P10** Claude Code with a cron or a `/loop`, or whose plugin did not report: typing closes nothing in that session.
- **P11** A card longer than four lines ends in `…`.
- **P12** A fork or a resume that takes a new session id in the same pane ends its cards, as `/clear` does.
- **P13** `/clear` in Codex outside a Harness pane ends nothing (decision 7 is not met there).
- **P14** In the day's counts only, Clarify is not an answer on the dial. The card still goes (decision 5). Stands.
- **P15** While Clarify is on its way the card still shows; if the computer says nothing for 80 s, both buttons are back. Stands.
- **P16** A Codex send that timed out keeps its card, so a second press may say it twice.
- **P17** Two dials: both take the screen.
- **P18** Plain voice from a Harness Pro closes cards too.
- **P19** A question in a Harness pane takes the screen as a page that says `Tap to open`.
- **P20** Until Diego turns Clarify on, the screen ships with Voice alone, in the middle. The trial it waits for is the new one.
- **P21** The bell always counts an open Needs you card, also on that agent's own face.
- **P22** A question in a pane of another of your computers does not take the screen.

From the mockup's list: R1 → P7, R2 and R3 → P4, R4 → P5, R5 → not needed (a card is always of this computer; unplug as
today), R6 → `act: ""`, R7 → P1, R8 → P2, R9 → P3, R10 → P10. New: P6, P8, P9, P11 to P22.

**Closed on 2026-12-01:** whether Clarify's own turn gets a second look. It does not: nothing is to ring.

New with Clarify's new meaning, each written above as the pick, and taken with the rest:

- **C1** The words of Clarify ("The text").
- **C2** A press of Clarify brings the agent's app to the front once it was sent.
- **C3** A question, plan or permission in Clarify's turn: no ring, no screen, its row in the list.
- **C4** A notice of that turn is answered `not needed` and makes nothing.
- **C5** A turn that failed is in the drawer without a ring.
- **C6** Where the turn cannot be told, no Clarify button.
- **C8** Clarify goes at once in any state, queued behind a turn as the mockup of 2026-12-01 in the morning showed; sent
  while the agent works, its turn rings as usual (Diego, 2026-12-03, in place of the 20 s wait for rest).
- **C7** `P21` and a Harness pane: until Q6 is answered a pane's card keeps the bell lit up to 24 hours, as nothing there
  closes a waiting card but `--done`. The pick: the row stays in the list, and a pane's card counts on the bell only until
  its page was shown. Built on 2026-12-02 with the PM's yes: the daemon says `once` on a Harness pane's waiting or plain
  card; seen is a person's open, turn, or touch or press past the dead time, never a page that came by itself and left
  untouched; a turn marks only the page the pages come to rest on with the glass lit, not those a drag passed (the PM's
  answer d); `once` is the stamp of the row's last newness on every frame, and another stamp under the same id makes it
  count again, rung or not, as the frame that rang may be lost (the PM's answer e); the pull from the top opens the rows
  at a bell of 0. Known limits, left so by the PM: a list that adds or drops rows between the page and the one the pages
  are sliding to can rest them on another row than the person aimed at, which then counts as seen; the glass turned off
  and on again within one tick (about 16 ms) of a slide still finishes that slide and marks the page it rests on. After an
  unplug or a reboot every such row counts again.
