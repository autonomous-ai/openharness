# The dial keeps a Needs you row until the core closes its question (#5687)

## Why

A dial's Needs you row must stay while the agent waits on the person, and go when it no longer does. At each turn's
start, the devices process guesses: a question still open then is taken as left over, and its row is dropped. The guess
is wrong when the start is told late, after a dialog drawn in that same turn. #5682 repaired it where the core's failure
card proves the order. These orders are still wrong:

1. **No dial streams this computer** (new with #5682): a dialog asked in a running turn that then fails keeps its row
   one start too long if its close is lost.
2. **The turn does not fail:** its start is told late (about 7 s was seen under load), and the row goes while the dialog
   waits.
3. **The failure is told first,** then a dialog, then the late start, right after another dialog was closed.
4. **The dial leaves in the middle of a turn,** so its end is never told here: a later dialog can lose its row at a late
   start.

The core knows the answer: it reads the pane, and it holds each agent's open question.

## Goals

- A row is dropped at a turn's start only when the core no longer has that question open, at any lag and with any dial.
- One way to decide it. What guessed before goes.
- The core grows by one read of what it already holds.

## Not goals

- When a ring sounds, the quota row, and `failedAhead` (which serves both).
- How the core reads a pane, or when it closes a question.
- The path between computers (#5597).

## Design

**Core.** `CoreApi.questions.open(agentId)` resolves the request id of the question that agent has open, or null. It is
one lookup in the map of open questions the core keeps today, by the agent's session id, or by its agent id before its
conversation is bound. It returns the id and nothing else: no words, no kind. The devices link answers it as the query
`openQuestion`. No new state, timer or pane read.

**Devices.** At a `turn_started` for an agent with a question open:

1. Note the newest question open at that moment. An older one it replaced has its wait ended at once.
2. Ask the core once. An agent with no open question asks nothing.
3. On the answer, end the noted question if the core does not have it open: its row, its wait, and the notice held
   behind it, as today. If the core has it open, it stays.
4. A question announced between the ask and the answer is not the noted one, so it is never touched.

Everything else in that block still runs at once: the other card, the quota row, the counts and the token read.

**No answer.** A core that does not know the query, or one that has gone, reads as null, so the row goes at the start as
it does today. A core that comes back reads the pane and says a dialog still drawn again.

**What goes:** `askedStopped`, `noteAsked`, `turnsRunning` and the error card's mark, all from #5682.

## Approaches

| Way | Trade |
|---|---|
| **Ask the core at the start (picked)** | Right at any lag. One small read in the core, approved by the PM. |
| Keep adding signs in the devices | No core change, but each review of #5682 found another order it misses. |
| The core marks each start with the question it found open | Saves the round trip, but every client's turn card then carries something only the devices use. |

## Decided by the leader

**1. Claude Code's usage-limit menu closes when the core closes it,** as every other question does. A start the core
answers with "still open" keeps the menu; otherwise the menu goes at that start.

- The core reads the pane every 1.5 s in a running turn and closes a menu that has gone after two reads, about 3 s in.
- **The condition:** once the menu has left the pane, its row goes within a few seconds of the next start, also when the
  person's only dial is on another computer of the account and no window is open here. The core reads no pane while it
  counts nobody there to see a question, and a menu that went would then stay open until the turn's end.
- **How:** the plan first checks whether a linked dial elsewhere already counts. If it does not, the first choice is to
  make it count where presence is decided today, or to read the pane once when the devices ask. Nothing new is kept in
  the core. The plan says which, and how many reads it adds with 128 agents.
- The other choice, always closing the menu at a start, would drop a menu that still waits when its own turn's start is
  late. A row that stays a little too long is better than a lost one.
- The plain quota row is not a question. It still closes at the next start (#5681).

**2. The queued question (#5520) uses the same read.** The devices kept a queued row through a start only if the core
said it again just before: a second way to learn the same thing. That mark goes, and the devices ask instead.

The core's `sayHeld`, which says it again, was to go too. It stays, as the review of the branch proved it has two other
listeners:

- **The phone** lets go of a question at its turn's end. Codex ends a turn and starts the next in one batch when an
  answer or a message comes in the middle of one. Not said again, a queued question that still waits would be lost on
  the phone until it reconnects, on phones already installed too.
- **The devices of the person's other computer** keep a queued question's place through a start only when it is said
  again, and nothing new is sent between computers.

Only `sayHeld`'s comments change in `cli/src/lib/questionController.ts`.

## On the person's other computers (AGENTS.md 14)

The computer the agent lives on decides its row, and the rows that reach the person's other computers follow it. Nothing
new is sent between computers. A computer that is off cannot answer, and its cards close after a minute, as today.

## Tests, failing first

- **Devices, one case for each order above,** order 1 first, as the leader asked: the row stays while the core has the
  question open, and goes at the start when it does not.
- **Devices, the read:** one ask at a start with a question open, and none without one; a question announced before the
  answer comes stays; a core that refuses the query or is gone drops the row.
- **The usage-limit menu:** kept at a late start, gone at a start once the core closed it.
- **The condition above:** the only dial is on another computer, no window is open here, and the menu has left the pane:
  its row goes within a few seconds of the next start.
- **Core:** `open` gives the id for a bound agent, for one not bound yet, and null after the close. The link answers
  `openQuestion` with the id alone.
- **Existing cases stay green:** #5682's, #5681's and #5520's, changed only where they assumed the old mark.

## Verification

- `npm run test:core` at the final head.
- Linux, with fakes only: `dialNeeds.e2e.ts` and `dialStopped.e2e.ts`.
- A core review by Builder07 on the final head, with the core diff's line hash recorded.

## Size

Full: it touches the core and more than three code files. About four tasks. Nothing is stored, synced or newly exposed
outside this computer. Every platform the CLI runs on shares this code.
