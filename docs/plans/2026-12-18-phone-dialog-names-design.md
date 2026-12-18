# The phone names every pane dialog as the Desktop does (#5694)

## Intent

When an agent stops on one of its engine's own dialogs (a sign-in, a folder trust, Codex's "Verify it's you?"), the
daemon tells every app with a `commander_question` that carries the dialog's kind and no words (#5479, #5622, #5623).
The Desktop names each kind from a map of its own (`desktop/lib/state/pending_question.dart`, 17 lines, a copy of
`cli/src/cable/dialogLines.ts` held equal by a test). The phone has no map, and it drops the whole frame.

Verified on the iOS simulator (iPhone 16, iOS 18.3.1, `069c705859`, fakes only; #5694 comment 7837990382): for each of
the 17 kinds the phone shows no waiting mark, no line and no notice, so the agent looks idle. An ordinary question
shows "Waiting for you", sits under Find's "needs you" and rings a notice. The cause is
`mobile/lib/state/pending_question.dart` `fromPayload`, which returns null when `questions` is empty and never reads
`dialog`.

AGENTS.md 14: what a person is told is the same whichever computer they sit at. This item makes the phone tell them
of every dialog, by name, from one source.

## Goals

- The phone marks an agent on any dialog as waiting, names it with the dialog's line, and rings the same notice it
  rings for a question.
- One source for the words: the daemon sends each dialog's line in the frame, from the CLI's one table. The Desktop's
  map and its parity test go in the same pull request (the PM's condition).
- A daemon from before this change sends no line: both apps show "Needs you" and still mark the agent waiting.
- Red first per kind, with a Flutter test for both apps.

## Non-goals

- No new dialog kind, reader or wording. The 17 lines stay as they are.
- No answering a dialog from the phone. A dialog is answered in its terminal, as today on the Desktop and the dial.
- The phone's agent page and its Harnesses list draw no question state today, not even for an ordinary question
  (seen on the simulator). They stay as they are.
- The dial and the devices: they already name each kind from the same table and keep doing so.

## Anti-goals

- A second hand-kept copy of the lines, in either app.
- The screen's own words in a frame: they can name the person's accounts (#5479). Only the fixed line travels.
- An app that shows a dialog's line as an answerable question (options, a pad, an answer sheet).

## Approaches

1. **The daemon sends the line (picked by the leader, 2026-12-18).** The frame carries `line` beside `dialog`; both
   apps show the line they are sent. A new kind then needs no app release, and every computer shows the same words.
   The cost: the core's process loads the 17 fixed lines, and an app talking to an older daemon shows "Needs you".
2. **One generated list.** A script writes the CLI's table into a Dart file in each app, with a `--check` spec, as
   `cli/scripts/connector-assets.mjs` does for icons. The core stays untouched and old daemons stay named, but each
   app still carries a copy and a new kind needs an app release.
3. **A copy in the phone with a parity test.** Ruled out: a second hand-kept copy.

## The design

### CLI

- **One table, where the core can read it.** The 17 lines move from `cli/src/cable/dialogLines.ts` into a data-only
  file the core's process loads, `cli/src/lib/dialogLines.ts`, which imports types only. It adds one line to
  `cli/src/architecture.coreFiles.txt`, since any session can stop on a dialog. The pull request says why every session needs it: it is data only, and the
  frame's line is built where the dialog is read (`onDialog`). Builder07 does the core review at the final head. The devices and `agentClient` read the
  same table; `dialogLine()` and `isPersonDialog()` keep their callers. No second table is left.
- **The frame.** `cli/src/core/questions.ts` `onDialog` sends
  `{requestId, questions: [], dialog, line, notification}`, with `line` being the table's line for `dialog`. The same
  object goes to the dial, the local windows and the remote apps, and it is what `reannounceRemote` sends again, so a
  re-announce carries the line too.
- The log stays as it is: it names the kind, never the line.

### Both apps: reading the frame

- `PendingQuestion.fromPayload` accepts `{requestId, questions: [], dialog: <code>}` as the Desktop does today: the
  same code check (`^[a-z_]{1,32}$`), an empty prompt and no options.
- It keeps `line` only when it is a string, trimmed, from 1 to 80 characters (the longest today is 25), so a broken
  or hostile frame cannot draw a wall of text. Otherwise the line is "Needs you".
- `PendingQuestion.line` is the question's words, or for a dialog the line it was sent.

### Desktop

- The `dialogLines` map and its test reading `cli/src/cable/dialogLines.ts` go. Everything that shows a dialog shows
  `PendingQuestion.line`, as now.

### Phone

Each surface shows the dialog the phone's own way, as it shows a question:

- **Waiting:** the agent goes into `blockedAgents`. The machine's agent list says "Waiting for you", Home counts it
  among those asking, and the daemon face counts it as waiting with its line (`observeDaemon`).
- **Find:** the row sits under "needs you" as `<agent> · asking · "<line>"`.
- **Notice:** `agentNotices.questionAsked` with the line as its words. Same title, grace, watching and once-only rules
  as a question, so a re-announce after a reconnect rings nothing.
- **Close:** only by the daemon's word, as on the Desktop: `commander_question_close` and `commander_questions_open`.
  - A turn's end does not close a dialog. The daemon keeps a dialog open past its turn when it is still drawn, and
    a dialog at a resume has no turn at all. The Desktop already ignores turn ends for this
    (`app_state.dart`, `clearQuestion: false`). The phone's `turn_ended` today removes any pending question, which
    would make a dialog the Desktop still shows vanish from the phone.
  - An ordinary question keeps the phone's rule ("a question cannot outlive its turn"): changing that is not this
    item. (The leader's go, 2026-12-18.)
- **Answer:** a tap on the row or the notice opens the agent's page, as for a question, and the person answers in its
  terminal. Nothing offers options for a dialog.

Every phone reader of a pending question's words reads `line`, not `prompt`, so a dialog's empty prompt never shows as
an empty quote.

## On every computer (AGENTS.md 14)

- The line comes from the daemon of the computer the agent lives on, in the frame every app already gets: the local
  Desktop, a Desktop on another computer over the relay, and the phone. Each says the same words, whichever computer
  the person sits at.
- Each screen keeps its own view: the Desktop shows its dot and line, the phone its list row, Find row, Home count and
  notice. Nothing on one screen opens or moves anything on another.
- What differs is an agent on a computer whose daemon is older. Both apps show "Needs you" there, still waiting,
  because only that computer's daemon can name the dialog. It is named once that computer updates.
- An agent on a computer that is off sends nothing, so no app shows its dialog. That is the same as for a question.

## Data (docs/feature-design-rules.md)

- **What is exposed:** one fixed English line from a 17-entry table, keyed by a code the daemon already sends. There
  is no person's content and no screen text.
- **To whom:** the same audience as the frame today: this computer's dial and windows, and over the relay, sealed,
  the owner's apps and a guest's for the guest's own harness. Nothing is stored, synced or sent to the backend.
- **Bounds:** apps keep at most 80 characters of it, and a frame carries one line.

## Compatibility and rollout

- The CLI ships first. An older app ignores the new `line` field: an older Desktop keeps naming from its map, and an
  older phone keeps dropping the frame, as today.
- A new Desktop with an older daemon shows "Needs you" in place of the name, until that daemon updates. The leader
  accepted this (2026-12-18).
- A new phone with an older daemon shows the agent waiting with "Needs you", where today it shows nothing.

## Tests (red first)

- **CLI:** `cli/src/core/questions` spec, per kind: the dialog frame carries the table's line for its kind, and a
  re-announce carries it too. The table spec keeps its 17 lines and its equality with `DIAL_NEEDS_DIALOG_KINDS`.
  `src/architecture.spec.ts` passes with the one new core file.
- **Desktop Flutter, per kind:** the kinds and lines come from reading the CLI's table file. A frame with a kind and
  its line shows that line where a dialog shows today. A frame with no line shows "Needs you". A line over 80
  characters, empty, or not a string shows "Needs you".
- **Phone Flutter, per kind, from the same table file:**
  - The agent reads as waiting.
  - The machine's agent list says "Waiting for you".
  - Find shows `asking · "<line>"` under "needs you".
  - Home counts the agent.
  - A notice carries the line.
  - A `turn_ended` after the dialog leaves the agent waiting; `commander_question_close` takes it all away.
  - Then one click-through, as a person does: tap the Find row, and the agent's page opens. A frame without a line
    shows "Needs you".

## Measures

None new. The dial already counts each dialog kind that rings it (`dial_needs_dialog_*`), and the phone's notice goes
through the question notice's path, measured as it is.

## Platforms

The CLI on macOS, Linux and Windows; the frame is the same on each. The Desktop on all three: its Flutter tests run on
CI's Linux and locally on macOS. The phone on iOS and Android: its Flutter tests run on CI, and the simulator check is
repeated at the end on the iOS simulator, with fakes.

## Left to the builder

- How `cli/src/cable/dialogLines.ts` reads the moved table: re-export, or remove the file and point its callers at
  `lib/dialogLines.ts`, as long as one table remains.
- Where in each app's tests the CLI table file is parsed, following `desktop/test/pending_question_test.dart`.
