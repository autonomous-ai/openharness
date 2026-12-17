# Five more Claude Code 2.1.351 waits ring Needs you (#5648) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close #5647's five `open: '#5648'` ledger entries. Three become walked questions in `claude/screen.ts`:
computer use's on/off choice, ultraplan's launch, and Remote Control's send. Their lasting or account rows carry
#5647's answer-on-the-computer mark. Two map to screens already read: the held message and the remote hook line.

**Architecture:**
- **Readers.** Each of the three screens gets one more `WALKED_CHOICES` entry (#5647's walked-question reader), fed by a
  capture or a from-source fixture. The rows the dial must not send carry #5647's mark. There is no new mechanism and
  no new dialog kind.
- **Ledger.** `waitingScreens/claude.ts`: each reader task turns its open entry into a `read: 'question'` outcome. The
  last task moves the two mapped `need:` ids onto `cross-session-message-held` and `tool-permission`, and puts back the
  strict "no screen open" test.
- **Fixtures.** They are captured with a throwaway rig where fakes reach the screen. Otherwise they are built from the
  2.1.351 binary's strings.

**Tech Stack:** TypeScript (cli/), vitest, tmux, npm, Python (`-I`, for reading binary strings). No new dependency.

**Spec:** `docs/plans/2026-12-17-claude-more-waits-design.md`, including its Decisions. Read it before any task.

## Global Constraints

- **Base.** Code starts only after PR #5647 (#5640) merges. The branch `feat/5648-claude-more-waits` is then reset
  onto that `main`. Every step marked **CHECK AT #5647 MERGE** is re-checked against `main` first. A plan update
  changes names only.
- **Paths.** Three placeholders; every brief gives the real path:
  - `<main>`: the item's main checkout;
  - `<rig>`: Task 1's capture rig, outside every checkout;
  - `<cc-linux>`: a task's own temp folder holding `@anthropic-ai/claude-code-linux-x64@2.1.351`'s `claude`, read as
    bytes and never run.
- **The binary.** A task that reads strings fetches the package into its own temp folder:
  `npm pack @anthropic-ai/claude-code-linux-x64@2.1.351 --ignore-scripts --pack-destination <tmp>`, then `tar -xzf`.
  - Strings are read with Python `-I`, from a script kept outside `<tmp>`.
  - The folder is removed afterwards by its exact path, with the variable checked not empty.
  - Node: the brief's Node 24 folder on `PATH`.
  - The research notes' linux-x64 offsets are the starting points, copied in each task below.
- **Offsets.** A from-source fixture cites the linux-x64 package's byte offsets. Its README section says so; #5640's
  sections cite darwin-arm64.
- **Fakes only.** No real account, machine, network or cloud.
  - Never answer a screen's row: leave with Esc. Never press computer use's `Turn on`, ultraplan's Run, or Remote
    Control's `Turn on Remote Control and send`.
  - The rig's Claude Code is 2.1.351, a scratch copy. The installed `claude` (2.1.352) is never used.
  - Every proxy points at a refusing local port. Only the local stub is reachable.
  - Grant no macOS permission (Screen Recording, Accessibility). Ask for no MacbookPro time.
- **No message text.** No message body, plan prompt, sender name or screen body reaches a log, a reading, a row, a
  count or a fixture, beyond what `fixtureRedaction.spec.ts` allows. A reading carries a screen's fixed title and its
  row labels only.
- **Redaction** (as #5640): a home is `<home>`, an account `<account>`, a pid `<pid>`, a host `<host>`, and other
  personal text `x`s of its length. Run `npx vitest run src/engines/claude/fixtureRedaction.spec.ts` after every
  fixture lands.
- **Names.** A capture is `<ledger id>-2.1.351-<cols>x<rows>.txt`, at sizes `100x30`, `80x24` and `60x20`. A
  from-source fixture is `<ledger id>-2.1.351-from-source.txt`, laid out as #5622's README "From source" says.
- **The core.** Change no file in `cli/src/architecture.coreFiles.txt`.
  - `dialogCaptures.spec.ts` is core-listed from #5647 on.
  - A task that changes its imports runs `npx tsx scripts/gen-core-specs.ts` in `cli/` and commits any change.
- **Tests.** `HARNESS_TEST_WORKERS=4` on every vitest run. No fixed sleeps: a rig waits by polling a capture for its
  text, with a bound.
- **TDD.** In each behavior task, the failing test is committed alone, shown failing, then the code. Fixture-only and
  docs-only tasks are one commit.
- **Commits** end with `Harness-Agent: Builder12 (builder, Claude Code, tab openharness-01)`.
- **Code style.** No semicolons, single quotes, 2 spaces. Comments say why, and name 2.1.351, #5648 and a fixture's
  offsets.
- **Platforms.** The readers parse pane text, the same on macOS, Linux and Windows (`❯`, `›` or `>` cursor).
  Computer use is macOS-only. Captures are taken on the Mac Studio.

## What this plan assumes from #5647

At the pushed head `097f3f37bf`, unless marked. Re-check each once #5647 merges, and report a difference before the
first task that uses it:

1. **The mark** (not at `097f3f37bf`; Builder13, #5640, 15:59Z). A walked row that installs something, writes a lasting
   setting, or acts on the account or another machine shows "answer on the computer" in place of an answer. This plan
   calls it **the mark**. Its rows keep their numbers, each number its count of Down presses from the first row.
   **CHECK AT #5647 MERGE:**
   - the mark's name, and where it is set (a `walkedRow` option, a `WalkedChoice` field, or other);
   - how a marked row shows in a reading (a `QuestionRow` field, rows left out, or other);
   - the spec helper #5647 uses to build an expected marked row;
   - what stops the dial and the core's path from sending a marked row, and the test that pins it;
   - whether #5647 already has a test that every walked choice keeps one row the dial may send.
2. **The five open entries** (not at `097f3f37bf`). `CLAUDE_SCREENS` holds one `open: '#5648'` screen per wait line:

   | Wait line | `need:` id | Placeholder id here |
   |---|---|---|
   | `choose: turn computer use on, turn it off, or not now` | `need:f9c91ac0` | `<cu-toggle>` |
   | `choose: run ultraplan in the cloud` | `need:4b74f6bf` | `<ultraplan>` |
   | `choose: turn on Remote Control and send, or not now` | `need:1bb8fc0e` | `<rc-send>` |
   | `A message from another session needs your approval` | `need:dbcbac90` | `<held-line>` |
   | `A hook run for this remote session requires confirmation` | `need:51e8d999` | `<remote-hook>` |

   **CHECK AT #5647 MERGE:**
   - each entry's real id, which also names its fixtures, and its `since`;
   - the comment over the entries;
   - how `claude.spec.ts`'s `leaves no Claude Code screen open` holds them: an id list, a filter on `'#5648'`, or
     other.
3. **Unchanged since `097f3f37bf`:**
   - in `claude/screen.ts`: `WalkedChoice`, `walkedRow(label, drawn?)`, `WALKED_CHOICES`, `walkedChoice` (gated by the
     footer being the capture's last line) and `walkedRows` (cursor on the first row only);
   - in `dialogCaptures.spec.ts`: `own`, `asking`, `walked`, `walkedQuestion`, `titleOut`, `cursorOn`, `keysFor`, and
     the `WALKED` list in `a walked screen coloured word by word`;
   - in `draftDialogWords.spec.ts`: `QUESTIONS`;
   - in `waitingScreens/claude.ts`: `fromSource()`, `sizes()`, `SHAPES` and `FROM_SOURCE_5640`;
   - in the fixtures README: the sections "Claude Code 2.1.351 captures (#5640)" and "From source (#5640)".

   **CHECK AT #5647 MERGE:** these names.

## Shared files

The queue keeps tasks that share a file apart. Sharing is not a dependency.
- **Readers and ledger.** Tasks 6, 7, 8, 9 and 10 share:
  - `cli/src/engines/waitingScreens/claude.ts`;
  - `cli/src/engines/waitingScreens/claude.spec.ts`;
  - `cli/src/engines/claude/__fixtures__/README.md`.
- **Readers only.** Tasks 6, 7, 8 and 9 also share:
  - `cli/src/engines/claude/screen.ts`;
  - `cli/src/engines/claude/dialogCaptures.spec.ts`;
  - `cli/src/engines/claude/draftDialogWords.spec.ts`.
- **The README sections.** The first reader task to run adds "Claude Code 2.1.351 captures (#5648)" (only with a
  capture) and "From source (#5648)", shaped as #5640's. The others add rows.
- **Fixture tasks** (2-5) write only their own fixture files. Tasks 3 and 4 share `<rig>` and may run at once, each
  with its own session name.

## Review Focus

1. **The cursor off the first row.** The person pressed Down at the terminal, then left. No question is read, so the
   dial never walks from the wrong row. Tests: Tasks 6-9 (`cursorOn`).
2. **A screen's words outside the live screen read as nothing.** That covers a draft, a draft taller than the pane,
   the scrollback, Windows' `>` box, a permission prompt's command, and a theme that colours word by word. Tests:
   Tasks 6-9 (`QUESTIONS`, `WALKED`).
3. **A short pane.** The title is pushed out but the rows and footer show: still the same question. Computer use draws
   its own "too small" notice (open question 1). Tests: Tasks 6-9 (`titleOut`), Task 7 (60×20).
4. **Body text never travels.** This covers ultraplan's prompt and git remote, Remote Control's body, computer use's
   body, and the held message's sender and text. Tests: Tasks 6-8 (body substituted, absent from the reading), Task
   10 (held message).
5. **A marked row is never sent from the dial.** The offered rows keep their Down counts: computer use's `Not now` is
   Down, Down, Enter, never a bare Enter. Tests: Tasks 6-8 (`keysFor` on the offered rows, the mark's guard on the
   others).

## Tasks and dependencies

| Task | One line | Depends on | Effort |
|---|---|---|---|
| 1 | The capture rig (no commit) | — | medium |
| 2 | The remote hook line: does it have a screen of its own? (a fixture only if it does) | — | high |
| 3 | Fixture: computer use's on/off choice (capture, else from source) | 1 | high |
| 4 | Fixture: ultraplan's launch question (capture, else from source) | 1 | xhigh |
| 5 | Fixture from source: Remote Control's send | — | high |
| 6 | Reader and ledger: Remote Control's send | 5 | high |
| 7 | Reader and ledger: computer use's on/off choice | 3 | high |
| 8 | Reader and ledger: ultraplan's launch question | 4 | high |
| 9 | Reader and ledger: the remote hook's own screen (only if Task 2 finds one) | 2 | high |
| 10 | Mappings: the held message and the remote hook line; the strict "no screen open" test | 2, 6, 7, 8 (and 9 if it runs) | high |

The longest chain is four tasks: 1 → 3 → 7 → 10 (and 1 → 4 → 8 → 10).

**Stops** (report to the builder, do not guess):
- A screen opens its cursor on a row other than the first. The walked reader reads only from the first row, so this
  needs a decision on #5647's reader.
- Neither the capture nor the source fixes a screen's rows and their order.
- The source shows a mapped wait line belongs to another screen than the spec says.

---

### Task 1: The capture rig

**Files:** none in the repo. Everything lives in `<rig>`, and nothing is committed.

The rig is #5640's (its README, "Claude Code 2.1.351 captures (#5640)", and its plan's Task 1) in a folder of its own:
`run.sh`, `stub.mjs`/`stub-start.sh`/`stub-stop.sh`, `capture.sh`, `keys.sh`, `stop.sh`, `bin/open`, `home-template/`
and `probe.ts`. It uses its own port (18648) and tmux socket names (`rig5648-<name>`).
- **The binary.** `<rig>/package/claude` from `npm pack @anthropic-ai/claude-code-darwin-arm64@2.1.351`, as #5640's.
- **Proxies.** #5640's `HTTPS_PROXY`, `HTTP_PROXY`, `https_proxy` and `http_proxy`, plus `ALL_PROXY` and `all_proxy`,
  all at `http://127.0.0.1:9`. `NO_PROXY` and `no_proxy` are `127.0.0.1,localhost` only.
- **Git.** `GIT_CONFIG_NOSYSTEM=1`, and the throwaway home's `.gitconfig` sets `http.proxy=http://127.0.0.1:9`.
- **Waiting.** `wait-for.sh <name> <text> <seconds>` polls `capture.sh` until the plain text holds `<text>`, then
  exits 0. At the bound it exits 1. Every wait in Tasks 3-4 uses it.

- [ ] **Step 1: Build the rig as above.**
- [ ] **Step 2: Prove it.** `run.sh bypass 100x30 -- --dangerously-skip-permissions`.
  - The capture equals `cli/src/engines/claude/__fixtures__/bypass-warning-2.1.351-100x30.txt` from its rule down.
  - The probe reads `dialog: 'bypass'`.
  - `stub.log` names only loopback requests, and `opened.log` is empty.
  - Stop the session (`stop.sh bypass`).
- [ ] **Step 3: Report the rig's path and the proof's output.**

### Task 2: The remote hook line

**Files:** only if a screen is found, create `cli/src/engines/claude/__fixtures__/<remote-hook>-2.1.351-from-source.txt`.

The spec maps `A hook run for this remote session requires confirmation` (103550211, then `: ` and the hook's reason,
`(nothing printable)` at 103550270 when it gives none) to `tool-permission`. This task checks for a screen of its own.

- [ ] **Step 1: Read the strings within 4 KB of each of these offsets** in `<cc-linux>`:
  - 103550211, the line;
  - 100103384 `hook_ask_reason`;
  - 112281796 `@internal With hook_asked: …`;
  - 108157426 `Device hook_callback request_id= settled with a non-answer`;
  - 108998266 `this remote session runs the hooks configured on its own host`;
  - 103662909 `a thin client's conversation lives on the remote session`.

  Look for a title, rows (`Yes`/`No`/`Allow`/`Deny`/`Run`…) or a footer (`enter to …`, `esc to …`) found in this
  cluster and not among the permission prompt's shared strings.
- [ ] **Step 2: Decide.**
  - **No title, rows or footer of its own:** the outcome is a mapping to `tool-permission`. The report gives the
    offsets read and the reason in one sentence, for Task 10's ledger comment and README line. No commit.
  - **A screen of its own:** build its fixture as #5622's "From source" layout, redact it, and commit it. The commit
    body lists each string with its offset and what is assumed. Task 9 then runs. Its rows follow the spec's dial
    rule: a lasting or "don't ask again" row is marked.
- [ ] **Step 3: Remove `<tmp>` by its exact path, and report.**

### Task 3: Fixture: computer use's on/off choice

**Files:** create `cli/src/engines/claude/__fixtures__/<cu-toggle>-2.1.351-{100x30,80x24,60x20}.txt`, or
`<cu-toggle>-2.1.351-from-source.txt` when no fake reaches the screen.

The strings, at linux-x64 offsets:
- the title `Turn on computer use?` (103556300);
- the body `Claude takes screenshots as it works, …` (103556151), `It can make mistakes or be tricked by websites and
  docs.` (about 103556020), and the UTF-16 `Claude can do anything the apps you allow can do, …` (103556818);
- the rows: `Turn off computer use in all projects` (103565851), and a `Turn on` row and `Not now`, named only by
  `Computer use enable refused: no Turn on in its dialog` (109318891);
- the short-pane notice `This terminal is too small to show the whole question. …` (about 103555xxx);
- the way in: `Computer use still needs your OK. Run /mcp, choose computer-use, then Enable.` (103566290).

- [ ] **Step 1: Try the capture** with `run.sh` at 100×30: `/mcp`, choose `computer-use`, then Enable.
  - Wait for `Turn on computer use?` with `wait-for.sh`. Capture it.
  - Esc, then `stop.sh`. Never `Turn on`.
  - Do the same at 80×24 and 60×20. Record what each size draws: the rows, or the "too small" notice.
- [ ] **Step 2: If the screen is not reached** (no `computer-use` in `/mcp`, a refusal, or a macOS permission asked
  first), build the from-source fixture instead.
  - The layout is #5622's: a rule, two spaces in, `❯` on the first row, `enter to confirm · esc to cancel`.
  - Use exact code points: read each UTF-16 string as UTF-16.
  - The rows' labels and order come only from strings. If the strings cannot fix them, stop (see Stops).
- [ ] **Step 3: Probe and redact.** Run `npx tsx <rig>/probe.ts <files…>` and the redaction spec.
- [ ] **Step 4: Commit.** The body gives for each file:
  - its size;
  - how it was reached, or each string with its offset;
  - what is assumed;
  - where the cursor opens;
  - and, for 60×20, whether rows or the notice are drawn.

### Task 4: Fixture: ultraplan's launch question

**Files:** create `cli/src/engines/claude/__fixtures__/<ultraplan>-2.1.351-{100x30,80x24,60x20}.txt`, or
`<ultraplan>-2.1.351-from-source.txt`.

The strings, at linux-x64 offsets:
- the title `Run ultraplan in the cloud?` (106323805);
- around 108822330: `ultraplan-choice`, `This will try to clone your git remote and fall back to uploading this
  repository.`, `ultraplan-launch`, `turn off Remote Control and run in a cloud session`, `More information: `,
  `Proceed?`, and `This turns off Remote Control for this session.`;
- `Refine local plan` (106288190), beside `tengu_ultraplan_dialog_choice` and `run_with_upload_notice`;
- the trigger: `Usage: /ultraplan <prompt>, or include "ultraplan" anywhere` (106287483);
- the subscription gate: `requires a claude.ai subscription. Run /login…` (106288379).

Run would clone or upload the repository. So this is xhigh: the safety steps come first, and the screen is never
answered.

- [ ] **Step 1: Prepare the home.**
  - `<home>/work` is a git repo with one commit, and its `origin` is `https://example.invalid/rig-fake-org/work.git`.
  - Before starting, `env` in the pane's command shows every proxy variable at `127.0.0.1:9`.
  - If the stub has to answer an account or profile request for the subscription gate, it answers with a fixed fake
    on loopback. Its log names method and path only.
- [ ] **Step 2: Try the capture** at 100×30: type `/ultraplan x`, then Enter.
  - Wait for `Run ultraplan in the cloud?` with `wait-for.sh`. Capture it.
  - Esc, then `stop.sh`. Never Enter on the screen.
  - Do the same at 80×24 and 60×20.
  - After each run, `stub.log` names only loopback paths, and no clone or upload request appears in it.
- [ ] **Step 3: If the screen is not reached** (the subscription gate, or a network refusal first), build the
  from-source fixture as Task 3's Step 2.
  - Its rows are those the strings fix: the Run row, the local row and the decline.
  - The prompt is written `<prompt>` and the remote `<host>`.
  - If the strings cannot fix the rows and their order, stop.
- [ ] **Step 4: Probe, redact, and commit** as Task 3's Steps 3-4. The body also names each row and which one keeps
  the plan local.

### Task 5: Fixture from source: Remote Control's send

**Files:** create `cli/src/engines/claude/__fixtures__/<rc-send>-2.1.351-from-source.txt`.

The screen needs a claude.ai account and its Projects, so it is from source only. The strings, at linux-x64 offsets:
- the title, UTF-16: `Remote Control is off, so this session can't be sent` (102786204). Its apostrophe's code
  point is taken from the bytes;
- the rows `Turn on Remote Control and send` (102786173) and `Not now` (a shared string);
- `remote_callout` (102786159);
- `continue_in_projects_remote_control`, with `/send-to-project needs Remote Control so a Claude Project can read this
  session.` (102786308);
- `send_to_project_remote_control_offer` (98901035);
- the wait line (102455079) and its siblings `confirm: turning Remote Control on to send` (103550169), `choose: the
  project this session is sent to` and `confirm: the message sent to the project`.

- [ ] **Step 1: Read the cluster within 4 KB of each offset.**
  - Confirm the wait line names this step (`remote_callout` / the offer) and not a sibling's screen.
  - Fix the body line(s), the row order, and any footer string.
  - If the line belongs to a sibling screen, stop.
- [ ] **Step 2: Build the fixture.** Use #5622's layout and footer (assumed) unless the cluster holds a footer of its
  own.
- [ ] **Step 3: Redact, probe, and commit.** The body lists each string with its offset, what is assumed, and the
  siblings' offsets. Task 6's README line cites the siblings as grandfathered.

### Tasks 6-8: Readers and their ledger entries

Each task adds one walked screen and closes its ledger entry, the same way.

**Files** (each task):
- Modify: `cli/src/engines/claude/screen.ts`: one `WALKED_CHOICES` entry, with a comment naming the fixture,
  2.1.351, #5648 and the offsets.
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts`: one describe, and one row in `WALKED`.
- Modify: `cli/src/engines/claude/draftDialogWords.spec.ts`: one `QUESTIONS` entry (rule, title, a body line, rows,
  footer).
- Modify: `cli/src/engines/waitingScreens/claude.ts`: the entry's outcome.
- Modify: `cli/src/engines/waitingScreens/claude.spec.ts`: only if #5647 holds the open screens by an id list (drop
  this task's id).
- Modify: `cli/src/engines/claude/__fixtures__/README.md`:
  - a row in "Screens that wait": `question, walked to as the setup review is; <marked rows> answered on the
    computer`;
  - a paragraph on the screen;
  - its fixture rows in the #5648 sections, from the fixture task's commit body.

**Interfaces:**
- Consumes: the fixture of Task 3, 4 or 5, and #5647's `walkedRow`, `WALKED_CHOICES` and the mark (assumption 1).
- Produces: a `WALKED_CHOICES` entry `{ title, footer, rows }`. Its reading is
  `{ kind: 'question', question: title, rows: [{ number: String(index), label, checked: false, walk: 'down', …mark }],
  multi: false, typeRow: null }`.

- [ ] **Step 1: Write the failing tests.**
  - **Ledger.** Change the entry's outcome from `open: '#5648'` to
    `{ read: 'question', captures: sizes('<id>', '2.1.351', SHAPES) }`. From source, it is
    `{ read: 'question', fromSource: FROM_SOURCE_5648, captures: [fromSource('<id>')] }`, with
    `const FROM_SOURCE_5648 = "the Claude Code 2.1.351 linux-x64 binary's strings (#5648)"` added beside
    `FROM_SOURCE_5640` by the first task that needs it. If #5647 holds open screens by id list, drop this id from it.
    **CHECK AT #5647 MERGE:** the id, and the hold's form.
  - **Describe** in `dialogCaptures.spec.ts`, with `ROWS` built with #5647's marked-row helper. **CHECK AT #5647
    MERGE:** the helper. Its `it`s:
    - `reads <fixture> as an open question, its rows walked to, that holds every message`:
      `expect(asking(own(NAME))).toEqual(walkedQuestion(TITLE, ROWS))`, for each size captured;
    - `reads it with its title out of the pane as the same question`:
      `asking(titleOut(own(NAME), TITLE))`, the same;
    - `reads none of its body into the reading`: substitute the task's body text, check it is in the capture, and
      check `JSON.stringify(screen.inspect(capture))` does not match it;
    - `reads it as a reading the worker's protocol carries to the core`:
      `screenReading(structuredClone(screen.inspect(own(NAME))))` is `true`;
    - `answers row %i through the protocol with %j`, for each offered row only: `keysFor(row)` equals Down × index,
      then `Enter`;
    - `offers no marked row to the dial`, for each marked row: #5647's guard. **CHECK AT #5647 MERGE:** its form;
    - `reads no question with the cursor on %s`, for each row but the first: `cursorOn(...)` reads
      `{ dialog: null, question: null }`.
  - **`WALKED`:** `[<fixture>, <second row's start>, TITLE, ROWS]`.
  - **`QUESTIONS`:** `'<screen name>': [RULE, '  <title>', '', '  <body line>', '', '  ❯ <row 0>', '    <row 1>', …,
    '', '  <footer>']`.
  - **First reader task only:** if #5647 has no test that every walked choice keeps a row the dial may send (CHECK AT
    #5647 MERGE), add `it.each(WALKED)('%s offers at least one row the dial may send')` here. It asserts one row of
    the reading is unmarked.
- [ ] **Step 2: Run the tests, and see them fail.**
  `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens/claude.spec.ts src/engines/claude/dialogCaptures.spec.ts src/engines/claude/draftDialogWords.spec.ts`
  - Expected: FAIL. `claude 2.1.351` names `capture … does not read as question`, and the new describe's reading
    tests fail with `question: null`.
  - The `QUESTIONS` and cursor-moved tests already pass: they pin "nothing read", which holds before and after.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add the `WALKED_CHOICES` entry.** It has the title, the footer regex anchored as #5640's, the rows in
  order (with `walkedRow(label, drawn)` where a label varies), and the mark on the rows below. **CHECK AT #5647
  MERGE:** the mark's syntax.
- [ ] **Step 5: Run Step 2's command, plus
  `src/engines/claude/fixtureRedaction.spec.ts src/lib/questionController.spec.ts src/engines/otherScreens.golden.spec.ts`.**
  - Expected: PASS.
  - A golden that changes is a finding to report, never re-recorded silently.
  - If `dialogCaptures.spec.ts`'s imports changed, run `npx tsx scripts/gen-core-specs.ts` and commit its output.
- [ ] **Step 6: Commit the reader, the ledger entry and the README.**

| Task | Screen | Title, rows (marked rows **bold**) | Body text the reading must not carry | Its own notes |
|---|---|---|---|---|
| 6 | `<rc-send>` (Task 5) | `Remote Control is off, so this session can't be sent` (exact apostrophe); **`Turn on Remote Control and send`**, `Not now` | `/send-to-project needs Remote Control` | `Not now` is row 1: Down, Enter. The README paragraph lists the three sibling lines as grandfathered and reported, with their offsets |
| 7 | `<cu-toggle>` (Task 3) | `Turn on computer use?`; **the Turn on row**, **`Turn off computer use in all projects`**, `Not now` (labels and order as Task 3 fixed them) | `takes screenshots`, `changing or deleting files` | `Not now` is row 2: Down, Down, Enter. A 60×20 capture showing the "too small" notice reads as open question 1's answer says, pinned by a test of its own |
| 8 | `<ultraplan>` (Task 4) | `Run ultraplan in the cloud?`; **the Run row**, the local row, the decline (as Task 4 fixed them) | the prompt (substitute `<prompt>` with `refactor the billing module`), `rig-fake-org`, `clone your git remote` | It is drawn after a prompt, so no `ringsOnAttach` test. A prompt that only contains "ultraplan" draws the same screen; one fixture covers both |

### Task 9: Reader and ledger: the remote hook's own screen (only if Task 2 finds one)

**Files:** as Tasks 6-8.

The same steps as Tasks 6-8, on Task 2's fixture. The marked rows are those Task 2 named: a lasting or "don't ask
again" row. The body text the reading must not carry is the hook's reason (substitute `<reason>` with
`deploy guard says no`). With this task, Task 10 maps only the held message.

### Task 10: Mappings and the strict "no screen open" test

**Files:**
- Modify: `cli/src/engines/waitingScreens/claude.ts`;
- Modify: `cli/src/engines/waitingScreens/claude.spec.ts`;
- Modify: `cli/src/engines/claude/waitingDialogs.spec.ts`;
- Modify: `cli/src/engines/claude/__fixtures__/README.md`.

**Interfaces:**
- Consumes: Task 2's report (mapping or Task 9). Tasks 6-8 (and 9) have closed their entries.
- Produces: `CLAUDE_SCREENS` with no `open` outcome.

- [ ] **Step 1: Write the failing test.** In `claude.spec.ts`, put back
  `leaves no Claude Code screen open` as `expect(CLAUDE_SCREENS.filter((screen) => 'open' in screen.outcome).map((screen) => screen.id)).toEqual([])`,
  with no hold. **CHECK AT #5647 MERGE:** the hold's form to remove.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens/claude.spec.ts`.
  - Expected: FAIL, listing `<held-line>` and `<remote-hook>`; only `<held-line>` after Task 9.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Map the lines.**
  - Remove the `<held-line>` entry. Add `'need:dbcbac90'` to `cross-session-message-held`'s `sources`, with a comment:
    the binary's wait line for the held-message screen, read as `held_message`, which rings with its fixed line and
    carries no sender name or text.
  - Unless Task 9 ran, remove the `<remote-hook>` entry. Add `'need:51e8d999'` to `tool-permission`'s `sources`, with
    Task 2's one-sentence reason and offsets as the comment.
  - Remove the comment over the five entries if nothing is left under it.
- [ ] **Step 5: Add the held message's guard** in `waitingDialogs.spec.ts`:
  `it('sends no sender name, socket or message text of a held message')`.
  - Over each `cross-session-held-2.1.351-*` capture, `JSON.stringify(screen.inspect(capture))` matches none of
    `/sender2|uds:|peer claims|cc-socks|Please run the test suite/`.
  - It passes already (a guard), so it goes in the green commit.
- [ ] **Step 6: Update the README.**
  - On the held message's row in "Screens that wait": `also its wait line A message from another session needs your
    approval`.
  - Unless Task 9 ran, a line under the tool permission's row: `A hook run for this remote session requires
    confirmation` is the notice of a permission ask in a session that runs elsewhere, whose pane draws the ordinary
    permission prompt (Task 2's offsets).
- [ ] **Step 7: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/engines/waitingScreens src/engines/claude`.
  - Expected: PASS, including `Claude Code 2.1.351 has every waiting screen read`.
- [ ] **Step 8: Commit.**

## Verification

Every check runs on the final head on the **Mac Studio**, with `HARNESS_TEST_WORKERS=4`.

1. **The local gate: the `cli-core` receipt.** `python3 scripts/local-checks.py --list` on the planned paths printed
   `{}` at `23aa11995c`, because `dialogCaptures.spec.ts` is core-listed only once #5647 merges. Expected after the
   merge: `{ "cli-core": { "command": "npm run test:core", "cwd": "cli", "platform": "macos" } }`.
   - Run `--list` again on `git diff --name-only origin/main...` and run every gate it prints. For `cli-core`, that is
     `python3 scripts/local-checks.py --run` from a clean worktree outside `/tmp`.
   - The receipt goes in the PR body before the push.
2. **The ledger at 2.1.351.** `npx vitest run src/engines/waitingScreens` passes, with no `open` entry left.
3. **The rig's live screens, where captured** (Tasks 3-4). Each fixture is the real 2.1.351 screen in a throwaway
   home, and its reading is pinned by Tasks 7-8. There is no other real Claude Code check: computer use, ultraplan,
   Remote Control and remote sessions never run for real (the spec's anti-goal).
4. **The dial.** No separate check. The reading the dial gets (title, offered rows and marked rows) is pinned at the
   CLI layer by Tasks 6-9. The dial's "answer on the computer" display is #5647's, and its checks cover any walked
   row carrying the mark.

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
- **Found, not done:** Remote Control's three sibling lines (`confirm: turning Remote Control on to send`,
  `choose: the project this session is sent to`, `confirm: the message sent to the project`), grandfathered. Also
  anything a fixture task reports beyond its screen.

## Decided

1. **Computer use's "too small" notice (Leader01, on the plan).** At a short pane it rings with its title and every row
   marked "answer on the computer", so the dial sends nothing over rows it cannot see. If #5647's mark cannot express
   that, the notice reads nothing and goes under Found. Task 3 shows at which sizes it is drawn; Task 7 reads it.
