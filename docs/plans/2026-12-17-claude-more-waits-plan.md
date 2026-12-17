# Five more Claude Code 2.1.351 waits ring Needs you (#5648) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close #5647's five `open: '#5648'` ledger entries. Three become questions in `claude/screen.ts`: computer
use's on/off choice, ultraplan's cloud choice, and Remote Control's send. Their lasting or account rows carry #5647's
`onComputer` mark. Two map to screens already read: the held message and the remote hook line.

**Architecture:**
- **Readers.** Computer use's choice and Remote Control's send each get one more `WALKED_CHOICES` entry (#5647's
  walked-question reader). Ultraplan's choice and computer use's "too small" notice have rows no string fixes, so they
  are read by one fixed line of their own and their footer alone, through a small `SHOWN_CHOICES` list read first in
  the same footer gate. Every row such a reading offers is `onComputer`, so it rings and the dial sends nothing. No protocol
  change, no new dialog kind.
- **Ledger.** `waitingScreens/claude.ts`: each reader task turns its open entry into a `read: 'question'` outcome. Task
  10 moves the two mapped `need:` ids onto `cross-session-message-held` and `tool-permission`, and puts back the strict
  "no screen open" test.
- **Fixtures.** All from source (Tasks 3-5, done); none was reachable with fakes.

**Tech Stack:** TypeScript (cli/), vitest. No new dependency.

**Spec:** `docs/plans/2026-12-17-claude-more-waits-design.md`, including its Decisions. Read it before any task.

## Global Constraints

- **Base.** Tasks 6-8, 10 and 11 start only after PR #5647 (#5640) merges, on the base step below. No task reads the
  binary again: every offset comes from a fixture commit or Task 2's report.
- **Fakes only.** No real account, machine, network or cloud (the spec's anti-goal).
- **No message text.** No message body, plan prompt, sender name or screen body reaches a log, a reading, a row, a
  count or a fixture, beyond what `fixtureRedaction.spec.ts` allows. A reading carries a screen's fixed title and fixed
  row labels only, never a line read from the pane.
- **Redaction** (as #5640): a home is `<home>`, an account `<account>`, a pid `<pid>`, a host `<host>`, and other
  personal text `x`s of its length. Run `npx vitest run src/engines/claude/fixtureRedaction.spec.ts` after a fixture
  lands.
- **Names.** A from-source fixture is `<ledger id>-2.1.351-from-source.txt`; a second form of one screen is
  `<ledger id>-<form>-2.1.351-from-source.txt` (as `auto-mode-setup-review-flagged`).
- **The core.** Change no file in `cli/src/architecture.coreFiles.txt` (`lib/questionController.ts` and
  `engines/worker/screenProtocol.ts` are in it). `dialogCaptures.spec.ts` is in `architecture.coreSpecs.txt`: a task
  that changes its imports runs `npx tsx scripts/gen-core-specs.ts` in `cli/` and commits any change.
- **Tests.** `HARNESS_TEST_WORKERS=4` on every vitest run, from `cli/`. No fixed sleeps.
- **TDD.** In each behavior task, the failing test is committed alone, shown failing, then the code. Docs-only work is
  one commit.
- **Commits** end with `Harness-Agent: Builder12 (builder, Claude Code, tab openharness-01)`.
- **Code style.** No semicolons, single quotes, 2 spaces. Comments say why, and name 2.1.351, #5648 and a fixture's
  linux-x64 offsets.
- **Platforms.** The readers parse pane text, the same on macOS, Linux and Windows (`❯`, `›` or `>` cursor). Computer
  use is macOS-only.

## The base step (before Tasks 6-8)

Once #5647 merges, in `<main>` (the item's main checkout), on `feat/5648-claude-more-waits`, with this plan update
committed:
1. `git fetch origin main`, then `git rebase --onto origin/main 23aa11995c` (the branch's spec and plan commits).
2. `git cherry-pick 78fbd0426f bf693d6306 9de159762c` (Tasks 3, 4 and 5's fixtures, from `t3-cu`, `t4-up`, `t5-rc`).
3. `git diff cb257f65dc origin/main -- cli/src/engines/claude/screen.ts cli/src/engines/claude/dialogCaptures.spec.ts
   cli/src/engines/claude/draftDialogWords.spec.ts cli/src/engines/waitingScreens/claude.ts
   cli/src/engines/waitingScreens/claude.spec.ts cli/src/engines/facets/screen.ts cli/src/lib/questionController.ts`
   shows no change to a name in "What this plan takes from #5647"; one that does is reported before Task 6.
4. `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/claude/fixtureRedaction.spec.ts src/engines/waitingScreens`
   passes (the fixtures are not yet named by the ledger).

## What this plan takes from #5647 (head `cb257f65dc`)

1. **The mark** (commits `5c09747df0`, `57642a9e2f`, `e4fa55fbd3`, `11c3561231`):
   - `QuestionRow.onComputer?: true` (`engines/facets/screen.ts`): a row that installs software or changes a lasting
     setting. Set in `claude/screen.ts` by `onComputer(label)` (`{ ...walkedRow(label), onComputer: true }`) in a
     `WalkedChoice`'s `rows`; `walkedRows` copies it onto the reading's row. Rows keep their numbers (Down count from
     the first).
   - Offered to every client by `offeredLabel` (`lib/questionController.ts`) as `<label> (answer on the computer)`. An
     answer to one, reviewed or plain, returns `{ ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the
     computer.' }` and keys nothing: the core's drive refuses it (`keysOnComputer`, one warn line naming the session),
     and the worker's protocol takes no step naming one (`questionControlStep`). `screenProtocol.ts`'s `questionRow`
     takes `onComputer` only as `true`.
   - Pinned by: `lib/questionController.spec.ts` `rows answered on the computer` (including `rings a screen of only such
     rows, each offered as answered on the computer`), `engines/worker/screenRequests.spec.ts`, and in
     `dialogCaptures.spec.ts`: `refusedByProtocol(row)` and the describe `a walked screen's rows as a dial answers them`
     (its `SCREENS` list).
   - Spec helpers in `dialogCaptures.spec.ts`: `ON_COMPUTER` (a `Set` of marked labels) and `walked(...labels)`, which
     marks a row whose label is in `ON_COMPUTER`; `walkedQuestion(title, rows)`; `asking`, `own`, `titleOut`,
     `cursorOn`, `keysFor`, `ringsOnAttach`; the `WALKED` list in `a walked screen coloured word by word`.
   - No test that every walked choice keeps a row the dial may send: Task 6, 7 or 8 adds it (below).
   - So the mark carries a screen whose every row is answered on the computer: the Found branch of the Decisions is not
     taken.
2. **The five open entries** (commits `315e77707a`, `35a204c0e2`), in `CLAUDE_SCREENS` under the comment "The five
   waits below are binary wait lines in 2.1.351 that no capture or fixture reads yet; #5648 reads them…", each
   `since: '2.1.351'`, `outcome: { open: '#5648' }`:

   | Ledger id | `need:` id | Closed by |
   |---|---|---|
   | `computer-use-toggle` | `need:f9c91ac0` | Task 7 (Task 11 adds its notice) |
   | `ultraplan-cloud-choice` | `need:4b74f6bf` | Task 8 |
   | `remote-control-send-choice` | `need:1bb8fc0e` | Task 6 |
   | `cross-session-message-approval` | `need:dbcbac90` | Task 10 |
   | `remote-hook-confirmation` | `need:51e8d999` | Task 10 |

   `claude.spec.ts` holds them with `const OPEN_5648 = ['need:f9c91ac0', …]` and
   `it('maps the five unread binary waits to screens open on #5648')`, which checks the open entries' `sources` equal
   `OPEN_5648` and no other entry is open. Each reader task drops its id from `OPEN_5648`; Task 10 removes both.
3. **Also used:** in `claude/screen.ts`, `WalkedChoice`, `walkedRow(label, drawn?)`, `WALKED_CHOICES`, `walkedChoice`
   (gated by the capture's last line against each footer) and `walkedRows`; in `draftDialogWords.spec.ts`, `QUESTIONS`
   (`Object.entries` of a name → lines map); in `waitingScreens/claude.ts`, `fromSource()`, `sizes()`, `SHAPES`,
   `FROM_SOURCE_5640`; in the fixtures README, "Screens that wait", "Claude Code 2.1.351 captures (#5640)" and "From
   source (#5640)" (darwin-arm64 offsets).

## Shared files

The queue keeps tasks that share a file apart. Sharing is not a dependency.
- Tasks 6, 7, 8, 10 and 11 share `cli/src/engines/waitingScreens/claude.ts` and
  `cli/src/engines/claude/__fixtures__/README.md`; Tasks 6, 7, 8 and 10 share `waitingScreens/claude.spec.ts`.
- Tasks 6, 7, 8 and 11 share `cli/src/engines/claude/screen.ts`, `dialogCaptures.spec.ts` and
  `draftDialogWords.spec.ts`.
- **Firsts.** The first of Tasks 6-8 to land adds `FROM_SOURCE_5648`, the README section "From source (#5648)" (shaped
  as #5640's, saying its offsets are the linux-x64 package's), and the guard test below; the others add to them.
- **The guard** (`dialogCaptures.spec.ts`, in `a walked screen coloured word by word`):
  `const EVERY_ROW_ON_COMPUTER = new Set<string>([…fixture names…])` and
  `it.each(WALKED)('%s offers a row the dial may send, unless read by a line of its own')`:
  `expect(rows.some(row => !row.onComputer)).toBe(!EVERY_ROW_ON_COMPUTER.has(name))`. Task 8 adds its fixture
  name to the set. It passes on #5647's six screens, so it lands in the green commit of the task that adds it.

## Review Focus

1. **The cursor off the first row.** A walked reader (Tasks 6, 7) reads nothing, so the dial never walks from the wrong
   row (`cursorOn`). A shown reading (Tasks 8, 11) offers no row to send, so it still rings.
2. **Another screen read as ultraplan.** A shown reading names no row, so only its own line tells it apart: a screen of
   the same footer and three rows without `Run ultraplan in the cloud?` (the cloud launch question, its siblings)
   reads as itself or nothing. Test: Task 8.
3. **A screen's words outside the live screen** (a draft, a draft taller than the pane, the scrollback, Windows' `>`
   box, a permission prompt's command, a theme colouring word by word) read as nothing. Tests: Tasks 6, 7, 8, 11
   (`QUESTIONS`, `WALKED`).
4. **Body text never travels**: Remote Control's body, computer use's body, the text of ultraplan's unknown rows, the
   held message's sender and text. Tests: Tasks 6, 7, 8, 10.
5. **A marked row is never sent; an offered row keeps its Down count.** Computer use's `Not now` is Down, Down, Enter;
   Remote Control's is Down, Enter; never a bare Enter. Tests: Tasks 6, 7 (`keysFor`, `refusedByProtocol`, the dial's
   `SCREENS`), 8 and 11 (every row refused).

## Tasks and dependencies

| Task | One line | Depends on | Effort | State |
|---|---|---|---|---|
| 1 | The capture rig (no commit) | — | medium | done |
| 2 | The remote hook line: a screen of its own? | — | high | done: a mapping |
| 3 | Fixture: computer use's on/off choice | 1 | high | done, `78fbd0426f` |
| 4 | Fixture: ultraplan's cloud choice | 1 | xhigh | done, `bf693d6306` |
| 5 | Fixture from source: Remote Control's send | — | high | done, `9de159762c` |
| 6 | Reader and ledger: Remote Control's send | #5647 merged, the base step | high | |
| 7 | Reader and ledger: computer use's on/off choice | #5647 merged, the base step | high | |
| 8 | `SHOWN_CHOICES`, reader and ledger: ultraplan's cloud choice | #5647 merged, the base step | high | |
| 9 | Reader: the remote hook's own screen | — | — | does not run (Task 2) |
| 10 | Mappings: the held message and the remote hook line; the strict "no screen open" test | 6, 7, 8 | high | |
| 11 | Computer use's "too small" notice | 7, 8 | high | |

The longest chain after the base step is two tasks: 7 → 11 (and 8 → 11; 6, 7 or 8 → 10).

**Stops** (report to the builder, do not guess):
- The base step's diff changes a name this plan takes from #5647.
- A test shows a from-source fixture reads differently from its commit body's account (rows, cursor, footer).

---

### Tasks 1-5: done

- **Task 1.** The rig is `/private/tmp/claude-502/s/839956984710/scratchpad/rig5648/` (port 18648, tmux sockets
  `rig5648-<name>`, every proxy at `127.0.0.1:9`). No remaining task uses it.
- **Task 2.** `A hook run for this remote session requires confirmation: <reason>` is only the notice line of a
  permission request (`can_use_tool`, `decision_reason_code` `hook_asked`, the reason in `hook_ask_reason`) that a
  remote session sends its thin client, which draws the ordinary permission prompt; the strings hold no title, rows or
  footer of its own. Linux-x64 offsets: 103550211 (the line), 103550270 (`(nothing printable)`), 100103384 and
  100138772 (field names), 112282794 (`@internal` hook_asked doc), 112274591, 104429169, 108157426, 109221281
  (`[RemoteSessionManager] Permission request for tool:`), 103757338 (`card_kept_reason_card_kept_hook_ask`). Outcome:
  mapped to `tool-permission` (Task 10). Task 9 does not run.
- **Task 3.** `computer-use-toggle-2.1.351-from-source.txt` (`78fbd0426f`, branch `t3-cu`): `/mcp` lists no server with
  fakes, so Enable is never reached. Title `Turn on computer use?` (103556300), a two-paragraph body (103556822 UTF-16,
  103555997, 103556167), rows `Turn on` · `Turn off computer use in all projects` (103565851) · `Not now`, in the wait
  line's order (103549266); the footer `enter to confirm · esc to cancel` and the cursor on `Turn on` assumed. The
  short-pane form is unseen: `This terminal is too small to show the whole question. Make it larger or the font smaller
  to turn computer use on.` (103556053) suggests it may drop `Turn on`.
- **Task 4.** `ultraplan-cloud-choice-2.1.351-from-source.txt` (`bf693d6306`, branch `t4-up`): `/ultraplan` is held back
  by a server-side gate. Title `Run ultraplan in the cloud?` (106323881) only, under an empty prompt box; three rows
  written `<row>`, the cursor on the first; the footer `enter to confirm · esc to cancel` assumed; no body. The rows'
  number, labels and order are unknown.
- **Task 5.** `remote-control-send-2.1.351-from-source.txt` (`9de159762c`, branch `t5-rc`): title `Remote Control is
  off, so this session can’t be sent` (102786204, U+2019), body `/send-to-project needs Remote Control so a Claude
  Project can read this session.` (102786343), rows `Turn on Remote Control and send` (102786173) · `Not now`, footer
  assumed. The body line may belong to the confirm step, so the reader must not depend on it. Siblings, grandfathered:
  `confirm: turning Remote Control on to send` (103550169), `choose: the project this session is sent to` (103553669),
  `confirm: the message sent to the project` (103553458). Task 6 renames the file to the ledger id.

### Tasks 6-7: walked readers and their ledger entries

Each task adds one walked screen and closes its ledger entry, the same way.

**Files** (each task):
- Modify: `cli/src/engines/claude/screen.ts`: one `WALKED_CHOICES` entry, with a comment naming the fixture, 2.1.351,
  #5648 and its offsets; and the screen's name in `walkedChoice`'s doc comment.
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts`: one describe; the marked labels in `ON_COMPUTER`; the
  fixture in `WALKED` and in the dial describe's `SCREENS`.
- Modify: `cli/src/engines/claude/draftDialogWords.spec.ts`: one `QUESTIONS` entry.
- Modify: `cli/src/engines/waitingScreens/claude.ts`: the entry's outcome.
- Modify: `cli/src/engines/waitingScreens/claude.spec.ts`: its id out of `OPEN_5648`.
- Modify: `cli/src/engines/claude/__fixtures__/README.md`: a "Screens that wait" row (`question, walked to as the setup
  review is; <marked rows> answered on the computer`), a paragraph on the screen, and its row in "From source (#5648)"
  from the fixture commit's body.

**Interfaces:**
- Consumes: the base step's fixture; `onComputer(label)`, `walkedRow(label)`, `WALKED_CHOICES`.
- Produces: a `WALKED_CHOICES` entry `{ title, footer: /^\s*enter to confirm · esc to cancel\s*$/, rows }`, read as
  `{ kind: 'question', question: title, rows: [{ number: String(index), label, checked: false, walk: 'down',
  onComputer?: true }], multi: false, typeRow: null }`; `FROM_SOURCE_5648` (first task).

- [ ] **Step 1: Write the failing tests.**
  - **Ledger.** The entry's outcome becomes
    `{ read: 'question', fromSource: FROM_SOURCE_5648, captures: [fromSource('<ledger id>')] }`, with
    `const FROM_SOURCE_5648 = "the Claude Code 2.1.351 linux-x64 binary's strings (#5648)"` beside `FROM_SOURCE_5640`
    (first task). Its id leaves `OPEN_5648`.
  - **Describe** in `dialogCaptures.spec.ts`, `ROWS = walked(...)` with the marked labels added to `ON_COMPUTER`:
    - `reads the from-source <screen> as an open question, its rows walked to, that holds every message`:
      `expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))`;
    - `reads it with its title out of the pane as the same question`: `asking(titleOut(own(NAME), TITLE))`, the same;
    - `reads none of its body into the reading`: check the body text is in the capture, and
      `JSON.stringify(screen.inspect(capture))` does not match it;
    - `reads it as a reading the worker's protocol carries to the core`:
      `screenReading(structuredClone(screen.inspect(own(NAME))))` is `true`;
    - `answers row %i through the protocol with %j`, for each unmarked row: `keysFor(row)` equals Down × index, then
      `Enter`;
    - `sends no key for <marked rows>, answered on the computer`: `refusedByProtocol(row)` for each marked row;
    - `reads no question with the cursor on %s`, for each row but the first: `cursorOn(...)` reads
      `{ dialog: null, question: null }`.
  - **`WALKED`:** `[<fixture>, <second row's start>, TITLE, ROWS]`; the fixture in the dial describe's `SCREENS`.
  - **`QUESTIONS`:** `'<screen name>': [RULE, '  <title>', '', '  <body line>', '', '  ❯ <row 0>', '    <row 1>', …,
    '', '  enter to confirm · esc to cancel']`.
- [ ] **Step 2: Run the tests, and see them fail.**
  `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens/claude.spec.ts src/engines/claude/dialogCaptures.spec.ts src/engines/claude/draftDialogWords.spec.ts`
  - Expected: FAIL. `claude 2.1.351` names `capture … does not read as question`; the new describe's reading tests and
    the dial's `SCREENS` case fail with no question read.
  - The `QUESTIONS` and cursor-moved tests already pass: they pin "nothing read", which holds before and after.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add the `WALKED_CHOICES` entry**: the title, the footer, the rows in order, `onComputer(label)` on the
  marked rows and `walkedRow(label)` on the others.
- [ ] **Step 5: Run Step 2's command, plus
  `src/engines/claude/fixtureRedaction.spec.ts src/lib/questionController.spec.ts src/engines/otherScreens.golden.spec.ts`.**
  - Expected: PASS. A golden that changes is a finding to report, never re-recorded silently.
  - If `dialogCaptures.spec.ts`'s imports changed, run `npx tsx scripts/gen-core-specs.ts` and commit its output.
- [ ] **Step 6: Commit the reader, the ledger entry, the guard (first task) and the README.**

| Task | Screen | Title; rows (marked rows **bold**) | Body text the reading must not carry | Its own notes |
|---|---|---|---|---|
| 6 | `remote-control-send-choice` | `Remote Control is off, so this session can’t be sent` (U+2019); **`Turn on Remote Control and send`**, `Not now` | `/send-to-project needs Remote Control` | Step 1 first renames the fixture: `git mv …/remote-control-send-2.1.351-from-source.txt …/remote-control-send-choice-2.1.351-from-source.txt`. `Not now` is row 1: Down, Enter. One more test, `reads it without its body line as the same question` (the body line and the blank under it removed), as the body may be the confirm step's. The README paragraph lists the three sibling lines as grandfathered, with their offsets |
| 7 | `computer-use-toggle` | `Turn on computer use?`; **`Turn on`**, **`Turn off computer use in all projects`**, `Not now` | `takes screenshots`, `changing or deleting files` | `Not now` is row 2: Down, Down, Enter. The README says the short-pane form is unseen; Task 11 reads its notice |

### Task 8: `SHOWN_CHOICES`, and ultraplan's cloud choice read by its title alone

The Decisions (Leader01, 2026-12-18, on T4): read by its title alone, every row "answer on the computer", so it rings
and the dial sends nothing. #5647's mark carries that: a reading may offer only marked rows, and such a screen rings
(pinned in `questionController.spec.ts`). Its rows are unknown, so the reader matches none of them, and the reading's
rows are fixed placeholders, never a line of the pane.

**Files:**
- Modify: `cli/src/engines/claude/screen.ts`: `ShownChoice`, `SHOWN_CHOICES` with ultraplan's entry, `shownRows`, and
  `walkedChoice` reading `SHOWN_CHOICES` before `WALKED_CHOICES` through the same footer gate, so a shown line wins
  over rows drawn under it; its doc comment names both.
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts`, `cli/src/engines/claude/draftDialogWords.spec.ts`,
  `cli/src/engines/waitingScreens/claude.ts`, `cli/src/engines/waitingScreens/claude.spec.ts`,
  `cli/src/engines/claude/__fixtures__/README.md`: as Tasks 6-7.

**Interfaces:**
- Consumes: `ultraplan-cloud-choice-2.1.351-from-source.txt`; `walkedChoice`'s gate (`lastLine`), `claudeBoxBottom`,
  `ruled`.
- Produces (Task 11 uses them):
  - `interface ShownChoice { title: string; shownBy: string; footer: RegExp; rows: readonly string[] }`: a question
    read by one fixed line of its own (`shownBy`) and its footer alone, its rows never read;
  - `const SHOWN_CHOICES: readonly ShownChoice[]`;
  - `function shownRows(lines: string[], choice: ShownChoice): FoundDialog | null`: `from` as `walkedRows` computes it
    (below the prompt box and the last rule); the last non-blank line is `choice.footer`; some line in `[from, footer)`
    has trimmed text starting with `choice.shownBy`. Then `{ view: { kind: 'question', question: choice.title, rows:
    choice.rows.map((label, index) => ({ number: String(index), label, checked: false, walk: 'down', onComputer: true
    })), multi: false, typeRow: null }, at: footer }`. No row, cursor or count is read: nothing is sent from it.
  - Ultraplan's entry: `{ title: 'Run ultraplan in the cloud?', shownBy: 'Run ultraplan in the cloud?', footer:
    /^\s*enter to confirm · esc to cancel\s*$/, rows: ['Choose'] }`: one fixed row, since the rows'
    number is unknown, offered as `Choose (answer on the computer)` (builder's copy: no invented count).

- [ ] **Step 1: Write the failing tests.**
  - **Ledger:** `{ read: 'question', fromSource: FROM_SOURCE_5648, captures: [fromSource('ultraplan-cloud-choice')] }`,
    with a comment: read by its title alone, its rows unknown (106323881); its id leaves `OPEN_5648`.
  - **`ON_COMPUTER`** gains `Choose`. **Describe** `ultraplan's cloud choice`,
    `ROWS = walked('Choose')`:
    - `reads the from-source choice by its title alone, every row answered on the computer`:
      `asking(own(NAME))` equals `walkedQuestion(TITLE, ROWS)`, and every row has `onComputer: true`;
    - `reads the same question whatever its rows say, and none of their text`: the three `<row>` replaced by
      `Run in the cloud`, `Refine local plan`, `refactor the billing module`: the same reading, and
      `JSON.stringify(screen.inspect(capture))` matches none of them;
    - `reads the same question with two rows or four`: one `<row>` line removed, or one added;
    - `reads the same question with the cursor on another row`: `❯` moved to the second row;
    - `reads nothing with its title out of the pane`: `screen.inspect(titleOut(own(NAME), TITLE))` matches
      `{ dialog: null, question: null }` (a title-only reading has nothing else to go by);
    - `reads nothing under another title`: the title replaced by `Run this machine's hooks for cloud sessions?`, or by
      `Run it elsewhere?`, reads `{ dialog: null, question: null }`;
    - `reads it as a reading the worker's protocol carries to the core`;
    - `sends no key for any row`: `refusedByProtocol(row)` for each of the three.
  - **`WALKED`:** `['ultraplan-cloud-choice-2.1.351-from-source.txt', '<row>', TITLE, ROWS]`; the name in
    `EVERY_ROW_ON_COMPUTER`; the fixture in the dial's `SCREENS`.
  - **`QUESTIONS`:** `'ultraplan cloud choice': [RULE, '  Run ultraplan in the cloud?', '', '  ❯ <row>', '    <row>',
    '    <row>', '', '  enter to confirm · esc to cancel']`.
- [ ] **Step 2: Run** Tasks 6-7's Step 2 command. Expected: FAIL, the ledger naming `ultraplan-cloud-choice-2.1.351-from-source.txt`
  `does not read as question`, and the describe's reading tests with no question read. The title-out, other-title and
  `QUESTIONS` tests already pass.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add `ShownChoice`, `SHOWN_CHOICES` and `shownRows` as the Interfaces say, read in `walkedChoice`
  before `WALKED_CHOICES`.**
- [ ] **Step 5: Run** Tasks 6-7's Step 5 commands. Expected: PASS.
- [ ] **Step 6: Commit.** The README: a "Screens that wait" row `question, read by its title alone: its rows are
  unknown and never read, offered as one row `Choose`, answered on the computer; with its title out of the pane,
  nothing`; a paragraph (`/ultraplan` is held back by a server-side gate at 2.1.351, so no capture; the rows' number,
  labels and order are unknown); its "From source (#5648)" row from `bf693d6306`'s body.

### Task 9: does not run

Task 2 found no screen of the remote hook's own.

### Task 10: Mappings and the strict "no screen open" test

**Files:**
- Modify: `cli/src/engines/waitingScreens/claude.ts`;
- Modify: `cli/src/engines/waitingScreens/claude.spec.ts`;
- Modify: `cli/src/engines/claude/waitingDialogs.spec.ts`;
- Modify: `cli/src/engines/claude/__fixtures__/README.md`.

**Interfaces:**
- Consumes: Task 2's result (above). Tasks 6-8 have closed their entries, so `OPEN_5648` holds `need:dbcbac90` and
  `need:51e8d999`.
- Produces: `CLAUDE_SCREENS` with no `open` outcome.

- [ ] **Step 1: Write the failing test.** In `claude.spec.ts`, remove `OPEN_5648` and `maps the five unread binary waits
  to screens open on #5648` with its comment, and put back #5647's removed form:
  ```ts
  // #5640 read the last screens #5622 left open: an open screen is the baseline's own state, which the check lets pass, so
  // this is what holds the ledger to having none.
  it('leaves no Claude Code screen open', () => {
    expect(CLAUDE_SCREENS.filter((screen) => 'open' in screen.outcome).map((screen) => screen.id)).toEqual([])
  })
  ```
  with `#5648` beside `#5640` in its comment.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens/claude.spec.ts`.
  - Expected: FAIL, listing `cross-session-message-approval` and `remote-hook-confirmation`.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Map the lines.**
  - Remove the `cross-session-message-approval` entry. `cross-session-message-held`'s `sources` become
    `['need:dbcbac90']`, with a comment: the binary's wait line for the held-message screen, read as `held_message`,
    which rings with its fixed line and carries no sender name or text.
  - Remove the `remote-hook-confirmation` entry. `tool-permission`'s `sources` become `['need:51e8d999']`, with Task 2's
    reason in one sentence and its first offsets (103550211, 103550270, 109221281) as the comment.
  - Remove the comment over the five entries, now with nothing under it.
- [ ] **Step 5: Add the held message's guard** in `waitingDialogs.spec.ts`:
  `it('sends no sender name, socket or message text of a held message')`.
  - Over each `cross-session-held-2.1.351-*` capture, `JSON.stringify(screen.inspect(capture))` matches none of
    `/sender2|uds:|peer claims|cc-socks|Please run the test suite/`.
  - It passes already (a guard), so it goes in the green commit.
- [ ] **Step 6: Update the README.**
  - On the held message's row in "Screens that wait": `also its wait line A message from another session needs your
    approval`.
  - A line under the tool permission's row: `A hook run for this remote session requires confirmation` is the notice
    of a permission ask in a session that runs elsewhere, whose pane draws the ordinary permission prompt (Task 2's
    offsets).
- [ ] **Step 7: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens src/engines/claude`.
  - Expected: PASS, including `Claude Code 2.1.351 has every waiting screen read`.
- [ ] **Step 8: Commit.**

### Task 11: Computer use's "too small" notice

The Decisions (Leader01, on the plan): at a short pane, computer use's notice rings with its title and every row
"answer on the computer". The short form is unseen (Task 3), so it is read by the notice's own first sentence and its
footer, through Task 8's `SHOWN_CHOICES`; whatever rows it draws are never read.

**Files:**
- Create: `cli/src/engines/claude/__fixtures__/computer-use-toggle-too-small-2.1.351-from-source.txt`, 60 × 20, #5622's
  layout: a rule, `  Turn on computer use?`, a blank, the notice (103556053) wrapped at 56 columns, a blank,
  `  ❯ Turn off computer use in all projects`, `    Not now`, a blank, `  enter to confirm · esc to cancel`. Everything
  but the strings is assumed, the rows from Task 3's reading that the short form may drop `Turn on`.
- Modify: `cli/src/engines/claude/screen.ts`: one `SHOWN_CHOICES` entry.
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts`, `cli/src/engines/claude/draftDialogWords.spec.ts`,
  `cli/src/engines/waitingScreens/claude.ts`, `cli/src/engines/claude/__fixtures__/README.md`.

**Interfaces:**
- Consumes: Task 8's `ShownChoice`, `SHOWN_CHOICES`, `shownRows`; Task 7's `computer-use-toggle` entry.
- Produces: `{ title: 'Turn on computer use?', shownBy: 'This terminal is too small to show the whole question.',
  footer: /^\s*enter to confirm · esc to cancel\s*$/, rows: ['Turn on', 'Turn off computer use in all projects',
  'Not now'] }`: the full form's rows, all marked, as Claude Code names them; no pane text.

- [ ] **Step 1: Write the failing tests** (the fixture lands in this commit).
  - **Ledger:** `computer-use-toggle`'s `captures` gain `fromSource('computer-use-toggle-too-small')`.
  - **Describe** `computer use's on/off choice too small for its pane`, `ROWS` = the three rows, each
    `{ number: String(index), label, checked: false, walk: 'down', onComputer: true }` written out (`walked()` leaves
    `Not now` unmarked, as other screens offer it):
    - `reads the notice as the choice, every row answered on the computer`: `asking(own(NAME))` equals
      `walkedQuestion('Turn on computer use?', ROWS)`;
    - `reads the same question with all three rows drawn, or none`: the notice wins over the full form's rows, so
      `Not now` is never sent from a pane too small for the question;
    - `reads none of the notice into the reading`: `JSON.stringify(screen.inspect(own(NAME)))` does not match
      `/too small|font smaller/`;
    - `reads it as a reading the worker's protocol carries to the core`;
    - `rings once from the watch an attach opens, every row answered on the computer`: `ringsOnAttach(own(NAME))` offers
      `['Turn on (answer on the computer)', 'Turn off computer use in all projects (answer on the computer)', 'Not now
      (answer on the computer)']`;
    - `sends no key for any row`: `refusedByProtocol(row)` for each.
  - Not in `WALKED`: its drawn rows are not the reading's (the coloured test assumes they are). Ultraplan's `WALKED`
    case covers the shared gate.
  - **`QUESTIONS`:** `'computer use too small notice'`: the fixture's lines.
- [ ] **Step 2: Run** Tasks 6-7's Step 2 command. Expected: FAIL, the ledger naming the new fixture `does not read as
  question`, and the describe's reading tests with no question read.
- [ ] **Step 3: Redact, then commit the red tests and the fixture.** The commit body lists the strings with their
  offsets and what is assumed.
- [ ] **Step 4: Add the `SHOWN_CHOICES` entry.**
- [ ] **Step 5: Run** Tasks 6-7's Step 5 commands. Expected: PASS.
- [ ] **Step 6: Commit.** The README: on computer use's row, `at a short pane its notice, read by its first sentence:
  every row answered on the computer`; the fixture's row in "From source (#5648)".

## Verification

Every check runs on the final head on the **Mac Studio**, with `HARNESS_TEST_WORKERS=4`.

1. **The local gate: the `cli-core` receipt.** With #5647's core lists (`cb257f65dc`), `required_checks` on the
   planned paths gives `['cli-core']` (`npm run test:core`, `cwd: cli`, macOS), because `dialogCaptures.spec.ts` is in
   `architecture.coreSpecs.txt`; at `23aa11995c` it gives none.
   - Run `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...)` and every gate it prints;
     `cli-core` by `python3 scripts/local-checks.py --run` from a clean worktree outside `/tmp`
     (`~/harnesses/wt-<pr>`).
   - The receipt goes in the PR body before the push.
2. **The ledger at 2.1.351.** `npx vitest run src/engines/waitingScreens` passes, with no `open` entry left.
3. **No live screen.** Every fixture is from source: none of the five screens was reachable with fakes (Tasks 3-5),
   and computer use, ultraplan, Remote Control and remote sessions never run for real (the spec's anti-goal). The
   readings are pinned at the CLI layer by Tasks 6-8, 10 and 11.
4. **The dial.** No separate check. `(answer on the computer)` on a marked row and the refusal of an answer to one are
   #5647's, pinned for these screens by the dial's `SCREENS` describe (Tasks 6-8) and Task 11's `ringsOnAttach` test.

**Checks PR CI does not run, against this branch:**

| Check | Applies? | Why |
|---|---|---|
| CLI coverage gates | `test:core` only | `dialogCaptures.spec.ts` is in `architecture.coreSpecs.txt` (from #5647); no core-listed file changes |
| Serial, PTY, process images | none | No serial, shell-startup or image code |
| Full CLI end to end | none | Reader-only change in the reader worker; no core path and no e2e flow changes |
| Codex hook trust, guest harness, Desktop, VS Code, Harness Device, TUI, browser, OS | none | Not touched |

**Pull request notes:**
- **Platforms:** macOS, Linux and Windows. The readers read pane text, and the `❯`/`›`/`>` cursor is covered by
  `walkedRow`.
- **Found, not done:**
  - Remote Control's three sibling lines (`confirm: turning Remote Control on to send`, `choose: the project this
    session is sent to`, `confirm: the message sent to the project`), grandfathered.
  - Ultraplan's rows are unknown (`/ultraplan` is server-gated at 2.1.351); with its title out of the pane it rings
    nothing.
  - Computer use's short-pane form is unseen; its notice reading rests on the notice's first sentence and an assumed
    footer.

## Decided

1. **Computer use's "too small" notice (Leader01, on the plan).** It rings with its title and every row marked, so the
   dial sends nothing over rows it cannot see. #5647's mark expresses it; Task 11 reads it.
2. **Ultraplan (Leader01, 2026-12-18, on T4).** Read by its title alone, every row marked. #5647's mark carries it, so
   the Found branch is not taken. The reading's one row is the fixed placeholder `Choose`; the reader reads
   no row (Task 8).
3. **The remote hook line (Task 2).** Mapped to `tool-permission`; Task 9 does not run.
4. **The "one row the dial may send" guard.** The spec's guard holds for every walked screen; ultraplan is its named
   exception, and the notice's describe pins every row marked, by the Decisions above.
