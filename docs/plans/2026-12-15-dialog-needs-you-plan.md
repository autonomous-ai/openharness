# Needs you when Claude Code or Codex waits on a dialog (#5479) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When an engine waits on one of five known dialogs, Harness shows Needs you on the Desktop, on the dial, and
in `harness ps` and `harness show`. It uses a fixed line per dialog, sends no screen words anywhere, and never answers.

**Architecture:**
- The engine's screen reader adds a code to its reading: `dialog: 'account' | 'trust' | 'sign_in' | 'update' | 'model' | null`.
- The core's question watcher already reads the pane at attach and while a turn is open. That read now carries the
  code, and the watcher announces it on the existing path: `commander_question` with `questions: []` and `dialog`. It
  closes through the same two-tick miss.
- Clients map the code to their own words:
  - the devices make a pane row with a fixed line;
  - `agentClient` prints `needs you · <line>`;
  - the Desktop shows its existing dot.

**Tech Stack:** TypeScript (cli/, backend/), vitest 4, Flutter (desktop/). No new dependency.

**Spec:** `docs/plans/2026-12-15-dialog-needs-you-design.md`. Read its Decisions before any task.

## Global Constraints

- **Base and branch.** Base `1ec4386b87`, branch `feat/5479-dialog-needs-you`. Line numbers below are the base's.
  Implementers work in their own worktrees and are landed by cherry-pick. Never `rm -rf`; remove a worktree with
  `git worktree remove`.
- **Off-limits files** (#5466 is changing them):
  - Never touch `desktop/lib/state/app_state.dart`, `desktop/lib/state/pane_name.dart`,
    `desktop/lib/widgets/pane_grid.dart`, `cli/src/core/api.ts` or `cli/src/messages/*`.
  - Touch `cli/src/core/main.ts`, `cli/src/core/input.ts` and `cli/src/lib/sessionInput.ts` only in Task 11, and only
    after the leader approves it.
- **The core.**
  - No new core file: `cli/src/architecture.coreFiles.txt` is unchanged.
  - `cable/dialogLines.ts` is imported only by `cable/`, `services/devices.ts` and `agentClient/`.
  - No new timer, list or record in the core.
- **Words.**
  - The five lines are exactly:
    - `account`: `Choose a Claude account`
    - `trust`: `Trust this folder?`
    - `sign_in`: `Sign in`
    - `update`: `Update Codex?`
    - `model`: `Switch model?`
  - The hold text is exactly: `Claude Code is asking which Claude account to use. Answer it in its terminal, then send
    the message again.`
  - CLI output is `needs you · <line>`.
  - No screen word, account name or line in any frame, log line or measure: a log names the kind.
- **Code style.** No semicolons, single quotes, 2 spaces. Comments say why and name #5479.
- **Node and setup.**
  - Before any `npm` or `npx`, run `export PATH=/Users/macken/harnesses/node-v24.22.2-darwin-arm64/bin:$PATH
    HARNESS_TEST_WORKERS=4`, then check `node -v` prints v24.
  - The worktree has no installs. Run `npm ci` in `cli/` (and in `backend/` for Task 2), and
    `/Users/macken/harnesses/flutter/bin/flutter pub get` in `desktop/` for Task 8.
  - Run every CLI command from `cli/`.
- **Coverage.** These files are core-listed: `engines/kit/screen.ts`, `lib/messageHolds.ts`,
  `engines/worker/screenProtocol.ts`, `core/engines/screens.ts`, `lib/questionController.ts`, `core/questions.ts`,
  `lib/closeAgentService.ts` and `core/agents/close.ts`. With `services/devices.ts`, they stay at or under their
  counts in `cli/coverage-baseline.core.json`, which only shrinks.
  - New tests for them go in specs already listed in `src/architecture.coreSpecs.txt`: `lib/messageHold.spec.ts`,
    `engines/worker/screenRequests.spec.ts`, `lib/questionController.spec.ts`, `core/questions.spec.ts`,
    `core/engines/screens.spec.ts`, `lib/closeAgentService.spec.ts`, `core/agents/close.spec.ts` and
    `services/devices.spec.ts`.
  - If a listed spec's imports change, run `npx tsx scripts/gen-core-specs.ts` and commit its output.
- **Platforms.** macOS, Windows and Linux. There is no platform-specific code.

## Review Focus

1. **The account dialog's options never become a question.** If its rows parsed as a question, the dial would offer
   Reply with account names on it. Task 1 asserts `question === null` for the fixture. Task 3's watcher announces only
   `onDialog` for it.
2. **A repaint flicker (one miss) never rings twice.** Task 3 asserts that a flicker re-announces under the same id and
   closes nothing. Task 6 asserts that the same request rings nothing and counts nothing.
3. **A dialog that replaces an announced question, or the other way round, leaves nothing stale.** Task 3 asserts that
   the held id is closed before the new kind is announced.
4. **An answer sent to a dialog's id types nothing.** Task 3 asserts `STALE_QUESTION` with no key and no text sent.
5. **A dialog inside an open turn reads as needs-you, not working.** Task 4 asserts this for inspect, and Task 9 for
   `show` and `ps` end to end.

## Dependencies and waves

| Task | One line | Depends on |
|---|---|---|
| 1 | Reader: account dialog, `ScreenReading.dialog`, `account_open` | none |
| 2 | Lines (`cable/dialogLines.ts`) and the measure (contract, backend copy, `needsDialog`, doc) | 1 (type) |
| 3 | Watcher reads the dialog and the core announces it on the question path | 1 |
| 4 | Inspect names the dialog: `needs_input` first, `{ activity, dialog }` | 1 |
| 5 | Dial rows: `Needs.pane(…,'dialog')`, `cableQuestionFor` dialog, `question.read` line | 1, 2 |
| 6 | Devices wiring: dialog row, ring count, Wi-Fi device and fleet guards | 2, 5 |
| 7 | `harness show` and `harness ps` print `needs you · <line>` (ps capped at 16) | 2 |
| 8 | Desktop: `PendingQuestion` takes a dialog payload; click-through test of the dot | none |
| 9 | End to end: the fake engine's `!account`, a window, `show` and `ps` | 1, 3, 4, 7 |
| 10 | `harness ps` timing with `PERF_PS=1`, before and after, 12+ live agents | 7 |
| 11 | **Blocked on the leader's Q1:** a delivery's read that finds a dialog starts the watcher | 3 |

Waves:
- **Wave 1:** Tasks 1 and 8.
- **Wave 2:** Tasks 2, 3 and 4.
- **Wave 3:** Tasks 5 and 7.
- **Wave 4:** Tasks 6, 9 and 10.

No two tasks of one wave touch the same file. Task 11 is run only if the leader says yes.

---

### Task 1: Reader: the account dialog, `ScreenReading.dialog`, `account_open`

Effort: high.

**Files:**
- Modify:
  - `cli/src/engines/facets/screen.ts:72-87`: types.
  - `cli/src/engines/claude/screen.ts:76-96`: `takeover()`.
  - `cli/src/engines/kit/screen.ts:6-9,12-27,57-60`.
  - `cli/src/lib/messageHolds.ts:5-7,43-76`.
  - `cli/src/engines/worker/screenProtocol.ts:13-15,46-56`.
  - `cli/src/lib/__fixtures__/takeoverScreens.ts`: append `CLAUDE_ACCOUNT_PROMPT`.
- Test: `cli/src/lib/messageHold.spec.ts:139-175` and `cli/src/engines/worker/screenRequests.spec.ts:73-79`.
- Churn: add `dialog: null` to every `ScreenReading` literal in specs. `npm run typecheck` lists them, among them
  `core/input.spec.ts`, `core/agents/closeCleanup.spec.ts`, `engines/claude/*.spec.ts` and
  `engines/codex/shortPane.spec.ts`.

**Interfaces:**
- Produces, in `engines/facets/screen.ts`:
  - `PaneTakeover` gains `'account'`.
  - `export type PersonDialog = 'account' | 'trust' | 'sign_in' | 'update' | 'model'`.
  - `MessageHold` gains `'account_open'`.
  - `ScreenReading.dialog: PersonDialog | null`.
  - `export type PaneAsk = Pick<ScreenReading, 'question' | 'dialog'>`.
- Produces, in the readers: `assembleScreen` sets `dialog`, and `uncapturedScreen().dialog === null`.

- [ ] **Step 1: Write the failing tests**

Add the fixture first, because the tests import it. Name it `CLAUDE_ACCOUNT_PROMPT`. Its doc comment says: transcribed
from a screenshot of Claude Code 2.1.347 (Ken, 2026-12-15), not a pane capture; the accounts are redacted to
`<account>`; a live capture can replace it.

Use these rows, in order, styled as `CLAUDE_TRUST_PROMPT` is (rule, bold title, `❯` row highlighted):

```
<rule>
 This session belongs to another account
 Started as <account>
 Logged in as <account>
 ❯ Exit Claude Code
   Change login
   Copy to <account> and continue
   Continue, and don't ask again for <account> → <account>
 enter to confirm · esc to exit
```

In `lib/messageHold.spec.ts`:
- Add `CLAUDE_ACCOUNT_PROMPT: 'account_open'` to the `expected` map of `'holds a message back from each one…'`.
- Add three tests:

```ts
it('names the dialog that waits on the person by its kind, and no other screen (#5479)', () => {
  const kind = (name: keyof typeof TAKEOVER) => (name.startsWith('CLAUDE') ? claudeScreen : codexScreen).inspect(TAKEOVER[name]).dialog
  expect(kind('CLAUDE_ACCOUNT_PROMPT')).toBe('account')
  expect(kind('CLAUDE_TRUST_PROMPT')).toBe('trust'); expect(kind('CLAUDE_MCP_SERVER_PROMPT')).toBe('trust')
  expect(kind('CLAUDE_SIGN_IN')).toBe('sign_in'); expect(kind('CODEX_SIGN_IN')).toBe('sign_in')
  expect(kind('CODEX_TRUST_PROMPT')).toBe('trust'); expect(kind('CODEX_TRUST_PROMPT_0147')).toBe('trust')
  expect(kind('CODEX_UPDATE_PROMPT')).toBe('update'); expect(kind('CODEX_MODEL_MIGRATION')).toBe('model')
  for (const name of ['CLAUDE_HISTORY_SEARCH', 'CLAUDE_HISTORY_SEARCH_NO_MATCH', 'CODEX_HISTORY_SEARCH', 'CODEX_TRANSCRIPT_FIND', 'CODEX_TRANSCRIPT_OVERLAY'] as const)
    expect(kind(name), name).toBeNull()
  // Rewind, a view and a menu are the person's own: no dialog (CLAUDE_REWIND_LIST, CLAUDE_TRANSCRIPT, CODEX_MODEL_MENU, the prompts).
  expect(claudeScreen.inspect(CLAUDE_REWIND_LIST).dialog).toBeNull(); expect(claudeScreen.inspect(CLAUDE_TRANSCRIPT).dialog).toBeNull()
  expect(codexScreen.inspect(CODEX_MODEL_MENU).dialog).toBeNull(); expect(claudeScreen.inspect(CLAUDE_PROMPT).dialog).toBeNull()
})
it('reads Claude Code\'s account dialog as the person\'s, with none of its words (#5479)', () => {
  const reading = claudeScreen.inspect(TAKEOVER.CLAUDE_ACCOUNT_PROMPT)
  expect(reading).toMatchObject({ question: null, messageHold: 'account_open', dialog: 'account', teamHold: 'team_waiting_user', pane: { dialog: true, idle: false } })
  expect(JSON.stringify(reading)).not.toMatch(/<account>|Change login|another account/)
})
it('is not fooled by the account dialog\'s words in the conversation (#5479)', () => {
  const said = `⏺ It said: This session belongs to another account\n⏺ Then: Change login\n${CLAUDE_PROMPT}`
  expect(claudeScreen.inspect(said)).toMatchObject({ dialog: null, messageHold: null })
})
```

In the same file's `messageHoldText` tests, assert `messageHoldText('claude', 'account_open')` equals the hold text
(Global Constraints) and that `isMessageHold('account_open')` is true.

In `engines/worker/screenRequests.spec.ts` `'rejects malformed UI facts…'`, let
`const account = screenFor('claude').inspect(TAKEOVER.CLAUDE_ACCOUNT_PROMPT)` and assert:
- `screenReading(account)` is `true`;
- `false` for each of:
  - `{ ...account, dialog: 'rewind' }`;
  - `{ ...account, dialog: undefined }`;
  - `{ ...account, pane: { ...account.pane, dialog: false } }`;
  - `{ ...account, messageHold: null }`;
  - `{ ...account, question: <any QuestionView>, messageHold: 'question_open' }`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/lib/messageHold.spec.ts src/engines/worker/screenRequests.spec.ts`

Expected: FAIL.
- `CLAUDE_ACCOUNT_PROMPT`'s hold is not `account_open`: it reads as `menu_open`, or null.
- `reading.dialog` is `undefined`.
- `screenReading(account)` is false, because the field is unknown or missing.

- [ ] **Step 3: Implement**

- **`takeover()`.** Return `'account'` when
  `shown(/^\s*This session belongs to another account\s*$/, /^\s*(?:❯\s*)?(?:\d+\.\s*)?Change login\s*$/)` holds.
  Place it after the search check and before trust, using the same `shown` rule (below the prompt box, or anywhere
  with no box).
- **`assembleScreen`.**
  - Add `HOLDS.account = 'account_open'`.
  - Add `const PERSON_DIALOGS: ReadonlySet<string> = new Set<PersonDialog>(['account', 'trust', 'sign_in', 'update', 'model'])`.
  - Set `dialog: !question && modal && PERSON_DIALOGS.has(modal) ? modal as PersonDialog : null`.
  - `uncapturedScreen()` sets `dialog: null`.
- **`messageHolds.ts`.** Add `'account_open'` to `HOLDS` and a `case 'account_open'` that returns the exact text.
- **`screenProtocol.ts`.**
  - Add `'account_open'` to `HOLDS`.
  - Add `const DIALOGS = ['account', 'trust', 'sign_in', 'update', 'model']`.
  - Add `'dialog'` to the reading's field list.
  - Require `(value.dialog === null || DIALOGS.includes(value.dialog))`.
  - Require `!(value.dialog !== null && (!value.pane.dialog || value.messageHold === null || value.question))`.
  - `SCREEN_VERSION` stays 1 (design, decision 2).
- If `claudeScreen.inspect(CLAUDE_ACCOUNT_PROMPT).question` is not null, make the takeover win in
  `engines/claude/screen.ts` `questionPane`, and say why in a comment. Review Focus 1.

- [ ] **Step 4: Run the tests and see them pass, then typecheck and fix the churn**

Run:
- `npx vitest run src/lib/messageHold.spec.ts src/engines/worker/screenRequests.spec.ts src/engines/claude src/engines/codex src/engines/otherScreens.golden.spec.ts src/lib/legacyScreen.spec.ts src/core/engines/screenTransport.spec.ts`
- `npm run typecheck`

Expected: PASS, and no type error. Each spec `ScreenReading` literal has `dialog: null`.

- [ ] **Step 5: Commit**

`git add -A cli/src && git commit -m "feat(5479): the reader names a dialog that waits on the person; Claude Code's account dialog holds a message"`

---

### Task 2: Lines and the measure

Effort: medium.

**Files:**
- Create: `cli/src/cable/dialogLines.ts` and `cli/src/cable/dialogLines.spec.ts`.
- Modify:
  - `cli/src/lib/dialUsageContract.ts:68-72,142`.
  - `backend/src/types/dialUsage.ts`: a byte-identical copy.
  - `cli/src/cable/dialUsage.ts:83,626-628`.
  - `docs/product-measurement.md`: a row after line 158.
- Test:
  - `cli/src/lib/dialUsageContract.spec.ts:162-175`;
  - `cli/src/cable/dialUsage.spec.ts`, near 1790;
  - `backend/src/routes/productUsage.test.ts`, near 452;
  - `backend/src/types/dialUsage.test.ts`, unchanged; it must pass.

**Interfaces:**
- Consumes: `PersonDialog` (Task 1).
- Produces:
  - `DIALOG_LINES: KnownLines<PersonDialog>`;
  - `dialogLine(kind: PersonDialog): string`, which is `lineOf(DIALOG_LINES, kind)`;
  - `isPersonDialog(value: unknown): value is PersonDialog`, which checks `Object.hasOwn(DIALOG_LINES, value)` for a string;
  - `DIAL_NEEDS_DIALOG_KINDS = ['account', 'trust', 'sign_in', 'update', 'model'] as const`;
  - `type DialNeedsDialogKind`;
  - `dial_needs_dialog_<kind>` in `DIAL_DEVICE_METRICS`;
  - `DialUsage.needsDialog(kind: DialNeedsDialogKind): void`.

- [ ] **Step 1: Write the failing tests**

`cable/dialogLines.spec.ts`:
- `it('has one fixed line for each dialog that waits on the person (#5479)')`: asserts `DIALOG_LINES` equals exactly the
  five lines (Global Constraints) and `dialogLine('account') === 'Choose a Claude account'`.
- `it('knows only its own kinds')`: `isPersonDialog('trust')` is true. `isPersonDialog` is false for `'rewind'`,
  `'toString'`, `''` and `1`.
- `it('the contract counts the same kinds')`:
  `expect(Object.keys(DIALOG_LINES).sort()).toEqual([...DIAL_NEEDS_DIALOG_KINDS].sort())`.

`lib/dialUsageContract.spec.ts`:
- Change the filter of `'names the Needs you rows a dial cleared…'` to `/^dial_needs_ignored_/`.
- Add `it('names the dialog rings: five counts by kind, no flag (#5479)')`, the twin of that test, over the five names
  written out (`dial_needs_dialog_account` … `dial_needs_dialog_model`).

`cable/dialUsage.spec.ts`: `usage.needsDialog('trust')` twice adds `['dial_needs_dialog_trust', 'dial_needs_dialog_trust']`.

`backend/src/routes/productUsage.test.ts`: `it('takes the dialog rings\' names (#5479)')`. The five names, written out,
each `1`, in a `cli` context, are answered 200 and reach `ingestProductUsage` unchanged.

- [ ] **Step 2: Run the tests and see them fail**

Run:
- in `cli/`: `npx vitest run src/cable/dialogLines.spec.ts src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts`
- in `backend/`: `npm test -- src/routes/productUsage.test.ts`

Expected: FAIL.
- The `dialogLines.js` module is not found.
- The dialog names are not in `DIAL_DEVICE_METRICS`.
- `needsDialog` is not a function.
- The backend drops the five names.

- [ ] **Step 3: Implement**

- **`cable/dialogLines.ts`.**
  - The table and the two functions. The doc comment says it is the one place the lines are written, the core never
    imports it, and a line is never logged.
  - Type-import `PersonDialog` from `../engines/facets/screen.js`.
- **The contract.**
  - Add `DIAL_NEEDS_DIALOG_KINDS` after `DIAL_NEEDS_ROW_KINDS`, with a doc comment naming #5479 and "counted when a
    dial row rings".
  - Add `...DIAL_NEEDS_DIALOG_KINDS.map(k => \`dial_needs_dialog_${k}\` as const)` after the ignored names.
  - Export `type DialNeedsDialogKind`.
  - Then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
- **`dialUsage.ts`.** Add `needsDialog` to the interface and the sink.
- **`docs/product-measurement.md`.** Add the row:
  - Question: "Which dialogs stop agents where the dial rings?"
  - Names: `dial_needs_dialog_<account|trust|sign_in|update|model>`
  - When it counts: a Needs you row for a dialog in a Harness pane that rang a dial that says `needs`.
  - Once a row each time the dialog appears. A re-announce of the same open dialog counts nothing; a return after its
    close counts again.
  - Never within the 5 s after the first dial attaches.
  - The Desktop dot is not counted.
  - Bounds and crash loss as `dial_needs_ignored_*`.
  - Never an id, agent, line or app: the kind alone.
  - From the CLI that brings #5479; the backend takes the names first.

- [ ] **Step 4: Run the tests and see them pass**

Run:
- in `cli/`: `npx vitest run src/cable/dialogLines.spec.ts src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/lib/knownLine.check.spec.ts src/architecture.spec.ts`
- in `backend/`: `npm test -- src/types/dialUsage.test.ts src/routes/productUsage.test.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): the dialog lines, and the dial's ring count by dialog kind (backend takes the names)"`

---

### Task 3: The watcher reads the dialog; the core announces it on the question path

Effort: xhigh (core, concurrency).

**Files:**
- Modify:
  - `cli/src/core/engines/screens.ts:30-35`;
  - `cli/src/lib/questionController.ts:584-607` (deps), `:881-898` (noteGone), `:901-982` (tick) and `:1001-1015` (announce);
  - `cli/src/core/questions.ts:15-35` (deps) and `:94-130`;
  - `cli/src/lib/askQuestion.ts:10,21`.
- Test:
  - `cli/src/lib/questionController.spec.ts`: a new describe;
  - `cli/src/core/questions.spec.ts`;
  - `cli/src/core/engines/screens.spec.ts:20,48`.
- Churn: rename `readQuestion` to `readPane` where a spec builds a `QuestionWatcher`. That is
  `lib/questionController.spec.ts` (4 watchers), `engines/screenQuestionMask.spec.ts` (3) and `lib/askQuestion.spec.ts`
  (1). A mock returning a `PaneView` becomes `{ question: view, dialog: null }`.

**Interfaces:**
- Consumes: `PaneAsk` and `PersonDialog` (Task 1).
- Produces:
  - `createScreens(…).question(session, capture): Promise<PaneAsk>`. It still throws `EngineReadError('ENGINE_UNAVAILABLE')`
    when unreadable. `core/main.ts:1544` is not edited.
  - `QuestionWatcherDeps.readPane(session, capture): PaneAsk | Promise<PaneAsk>`, which replaces the watcher's
    `readQuestion`. `AskQuestionDeps.readQuestion` is unchanged.
  - `QuestionWatcherDeps.onDialog?: (sessionId: string, requestId: string, dialog: PersonDialog) => void`.
  - `export function dialogRequestId(sessionId: string, dialog: PersonDialog): string`, which returns
    `` `d_${hash(sessionId + '|' + dialog)}` ``.
  - `QuestionDeps.readQuestion: (session, capture) => PaneAsk | Promise<PaneAsk>`. `core/questions.ts` gives
    `AskQuestionController` `async (s, c) => (await readQuestion(s, c)).question`, and the watcher `readPane: readQuestion`.
  - The frame:

    ```ts
    { type: 'commander_question', agentId, dbSessionId: sessionId,
      payload: { requestId, questions: [], dialog, notification: { id: requestId, kind: 'needsYou' } } }
    ```

    It goes to `sendCommander`, `sendLocal` and `sendRemote`, and into `openQuestions` and `askedRemotely`.

- [ ] **Step 1: Write the failing tests**

`lib/questionController.spec.ts`, `describe('a dialog that waits on the person (#5479)')`. Use fake timers, a
`readPane` mock and `vi.advanceTimersByTimeAsync(1_500)` per tick. Let `D = dialogRequestId('s1', 'account')`.

| it | Panes per tick | Asserts |
|---|---|---|
| `announces it once, by its kind, under a stable id` | dialog ×3 | `onDialog` once with `('s1', D, 'account')`; `onQuestion` never |
| `closes it after two misses, once` | dialog, none ×3 | `onQuestionGone` once with `('s1', D)` |
| `a one-tick flicker says it again under the same id and closes nothing` | dialog, none, dialog | `onDialog` twice, both with `D`; `onQuestionGone` never |
| `back after its close, it is announced again under its id` | dialog, none, none, dialog | calls in order: dialog `D`, gone `D`, dialog `D` |
| `a dialog in a question's place closes the question first, and the other way` | question view, dialog, question view | calls in order: question `q`, gone `q`, dialog `D`, gone `D`, question `q` |
| `the turn's end closes an open dialog` | dialog, then `watcher.stop('s1')` | `onQuestionGone('s1', D)` |
| `a device joining has it said again, under its id` | dialog, then `reset()`, dialog | `onDialog` twice, both with `D`; no gone |
| `an answer to a dialog's id types nothing` | an `AskQuestionController` whose `readQuestion` returns `null` | `answer({ requestId: D, sessionId: 's1', answers: { x: 'y' } })` resolves `{ ok: false, error: 'STALE_QUESTION' }`, or `AGENT_NOT_FOUND`, whichever the code gives; `sendKey` and `sendText` never called |

`core/questions.spec.ts`:
- `it('shows a dialog on the dial, the windows here and the apps away as needs-you, with its kind and no words (#5479)')`.
  Call `given(asking.questionWatcher).onDialog('s1', 'd_1', 'account')`, then assert:
  - each of `sendCommander`, `sendLocal` and `sendRemote` got exactly the frame above, with `agentId: 'a1'`;
  - `openQuestionFrames()` holds it, and `monitorActivity('s1') === 'needsInput'`;
  - `pendingQuestion('s1')` is null, and no `waiting('s1', 'a1')` frame was sent;
  - `deviceInput.setUserAction` was called with `('a1', true)`;
  - the log line matches `/\[question\] .* asking the user · dialog account · req=d_1$/`.
- `it('closes a dialog on every client as a question')`: `onQuestionGone('s1', 'd_1')` sends three close frames and
  empties `openQuestionFrames()`.
- `it('reads the pane once for both: the drive takes its question, the watcher its dialog')`. A `readQuestion` mock
  returns `{ question: null, dialog: 'account' }`. `given(asking.questions).readQuestion(row, 'pane')` resolves `null`,
  and `given(asking.questionWatcher).readPane(row, 'pane')` resolves the whole `PaneAsk`.

`core/engines/screens.spec.ts`: at `:20`, `question()` resolves `{ question: null, dialog: null }`. Add the account
fixture read inline, which resolves `{ question: null, dialog: 'account' }`. At `:48`, it still rejects with
`ENGINE_UNAVAILABLE`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/lib/questionController.spec.ts src/core/questions.spec.ts src/core/engines/screens.spec.ts`

Expected: FAIL.
- `dialogRequestId` is not exported.
- `onDialog` is never called.
- `question()` resolves a bare `null`.

- [ ] **Step 3: Implement**

In `tick`, read `{ question: view, dialog }` from `readPane`. Where the code now calls `noteGone` because nothing
announceable is on screen, call `this.dialogShown(sessionId, dialog)` first when `dialog` is set, and return. The
`partial` and `joined` branches stay as they are.

The order matters, so here is the algorithm:

```ts
private dialogShown(sessionId: string, dialog: PersonDialog): void {
  this.misses.delete(sessionId)
  this.told.delete(sessionId)
  const fingerprint = `dialog|${dialog}`
  if (this.last.get(sessionId) === fingerprint) return
  this.last.set(sessionId, fingerprint)
  const requestId = dialogRequestId(sessionId, dialog)
  const held = this.lastId.get(sessionId)
  if (held && held !== requestId) this.deps.onQuestionGone?.(sessionId, held) // the question it replaces (Review Focus 3)
  this.lastId.set(sessionId, requestId)
  this.lastWords.delete(sessionId)
  const baseline = this.pendingBaselines.get(sessionId)
  if (baseline) baseline.cancelled = true
  this.deps.onDialog?.(sessionId, requestId, dialog)
}
```

In `announce()`, when the held id starts with `d_` and differs from the new one, call `onQuestionGone` for it first.
A question replacing a question keeps today's behaviour.

`core/questions.ts` `onDialog` (design, decision 4):
- `setUserAction(agentId, true)`;
- `heard?.('asked', …)`;
- the three sends;
- `openQuestions` and `askedRemotely`;
- the log line.

It does not call `questions.remember`, `pending.set` or `showAwaitingAnswer`.

`askQuestion.ts`'s default is `readPane: (s, c) => ({ question: parseEngineQuestionPane(s.engine ?? 'claude', c), dialog: null })`.

- [ ] **Step 4: Run the tests and see them pass**

Run:
- `npx vitest run src/lib/questionController.spec.ts src/core/questions.spec.ts src/core/engines/screens.spec.ts src/lib/askQuestion*.spec.ts src/engines/screenQuestionMask.spec.ts`
- `npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): the question watcher reads a waiting dialog with the question and announces it as needs-you, closed as a question is"`

---

### Task 4: Inspect names the dialog

Effort: high.

**Files:**
- Modify: `cli/src/lib/closeAgentService.ts:12-28,65-80,126-127,310-319,369,378,423` and `cli/src/core/agents/close.ts:80-95`.
- Test: `cli/src/lib/closeAgentService.spec.ts` and `cli/src/core/agents/close.spec.ts:103-160`.
- Churn: `activity` mocks become `{ activity, dialog: null }` (about 23 sites across `closeAgentService.spec.ts`,
  `close.spec.ts` and `closeCleanup.spec.ts`). Add a spec helper `seen(activity, dialog = null)`.

**Interfaces:**
- Consumes: `ScreenReading.dialog` and `PersonDialog` (Task 1).
- Produces:
  - `export interface Inspected { activity: CloseActivity; dialog: PersonDialog | null }`.
  - `CloseAgentServiceDeps.activity(s): Promise<Inspected>`.
  - `AgentCloseResult.dialog?: PersonDialog`. `inspect` answers `{ activity, dialog }` only when `dialog` is set;
    otherwise it answers as today.
  - `inspectCloseActivity`'s signature is unchanged. Its new rule is
    `if (screen?.dialog) return 'needs_input'`, right after `needsInput` and before `turnOpen`.

- [ ] **Step 1: Write the failing tests**

`lib/closeAgentService.spec.ts`:
- `it('a dialog on screen is the person\'s, even inside an open turn (#5479)')`:
  `inspectCloseActivity(claudeSession, claudeScreen.inspect(TAKEOVER.CLAUDE_ACCOUNT_PROMPT), true, false)` is
  `'needs_input'`. Today it is `'working'`.
- `it('an inspect of a harness at a dialog names its kind; a close of it is refused as not idle')`. With
  `activity → { activity: 'needs_input', dialog: 'account' }`:
  - `request({ …, mode: 'inspect' })` resolves `{ activity: 'needs_input', dialog: 'account' }`;
  - `mode: 'idle'` resolves `{ error: 'SESSION_NOT_IDLE', activity: 'needs_input' }`.

`core/agents/close.spec.ts`, under `'what an agent is doing'`: `it('names the dialog its screen shows, and no dialog
otherwise (#5479)')`.
- A reading with `dialog: 'trust'` and an open turn gives `{ activity: 'needs_input', dialog: 'trust' }`.
- The existing readings give `{ activity: <as before>, dialog: null }`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/lib/closeAgentService.spec.ts src/core/agents/close.spec.ts`

Expected: FAIL.
- The new rule's case gives `'working'`.
- `inspect` answers `{ activity: 'needs_input' }` with no `dialog`.

- [ ] **Step 3: Implement**

- `core/agents/close.ts`'s `activity` returns
  `{ activity, dialog: activity === 'needs_input' ? reading?.dialog ?? null : null }`.
- The early `'unknown'` returns give `dialog: null`.
- The service's other callers (`:369`, `:378`, `:423`) read `.activity`.

- [ ] **Step 4: Run the tests and see them pass**

Run:
- `npx vitest run src/lib/closeAgentService.spec.ts src/core/agents/close.spec.ts src/core/agents/closeCleanup.spec.ts src/lib/messageHold.spec.ts`
- `npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): inspect says needs_input at a waiting dialog, even in a turn, and names its kind"`

---

### Task 5: Dial rows for a dialog

Effort: high.

**Files:**
- Modify:
  - `cli/src/cable/needs.ts:58` (ids) and `:154-161` (`pane`);
  - `cli/src/cable/cableHost.ts:2150-2165`;
  - `cli/src/cable/cableSession.ts:2286-2299`.
- Test: `cli/src/cable/needs.spec.ts`, `cli/src/cable/cableHost.spec.ts` and `cli/src/cable/cableSession.spec.ts`,
  near the `question.read` tests at `:540-700`.

**Interfaces:**
- Consumes: `isPersonDialog` and `dialogLine` (Task 2), and `PersonDialog` (Task 1).
- Produces:
  - `Needs.pane(agentId, requestId, text, kind: 'question' | 'dialog' = 'question'): 'rang' | 'quiet' | 'same'`.
    A dialog's row id is `d` + the same 8 hex. `'same'` is a request already held; `'rang'` when `newAt` was set.
  - `export const DIALOG_ROW_ID = /^d[0-9a-f]{8}$/`.
  - `cableQuestionFor(frame)` returns `{ agentId, requestId, questions, dialog?: PersonDialog } | null`:
    - with `dialog` when `payload.dialog` passes `isPersonDialog`;
    - `null` when `payload.dialog` is present but fails it;
    - unchanged without `dialog`.
  - `question.read`: with no question read, it answers the line of the agent's quota row **or** dialog row:
    `{ ok: false, error: <row text> }`.

- [ ] **Step 1: Write the failing tests**

`needs.spec.ts`, `describe('a dialog in a pane (#5479)')`:
- `its row`: `pane('a1', 'd_1', 'Choose a Claude account', 'dialog')`. The row has
  `id` matching `DIALOG_ROW_ID`, `kind: 'pane'`, `act: ''`, `text: 'Choose a Claude account'` and `where` from
  `place('a1', 'harness')`.
- `rings only past the settle`:
  - `'quiet'` with no dial attached;
  - `'quiet'` within `PANE_SETTLE_MS` (5 s) of `attached(true)`;
  - `'rang'` after;
  - `'same'` for the same request again.
- `✕ hides it until it closes`: after `ignore(id, 'pane')`, `rows()` lacks it, and the same request again gives `'same'`
  and stays hidden.
- `back after its close it rings once`:
  - A `NeedsDial` frame rang it.
  - Then `paneClosed('a1', 'd_1')`, then `pane('a1', 'd_1', …, 'dialog')`, which gives `'rang'`.
  - The next frame's item has `ring: true`. One more frame with no change gives `undefined`.

`cableHost.spec.ts`:
- `cableQuestionFor({ type: 'commander_question', agentId: 'a1', payload: { requestId: 'd_1', questions: [], dialog: 'account' } })`
  returns `{ agentId: 'a1', requestId: 'd_1', questions: [], dialog: 'account' }`.
- With `dialog: 'rewind'` it returns `null`.
- Without `dialog` there is no `dialog` key.

`cableSession.spec.ts`: `it('a dialog row is read as its line, shown with no answer (#5479)')`. A dial that says
`needs`, `needRows` holding `{ id: 'd0a1b2c3d', agentId: 'a1', text: 'Choose a Claude account', … }` and an empty
inbox. `question.read` for `a1` answers `question.state` with `ok: false, error: 'Choose a Claude account'`, plus the
name, engine and machine. With a question in the inbox, the question is answered.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/cable/needs.spec.ts src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts`

Expected: FAIL.
- `pane` returns `undefined`.
- The id starts with `q`.
- `dialog` is missing.
- `question.state` is the inbox's refusal.

- [ ] **Step 3: Implement** to the interfaces above. `QUOTA_ROW_ID`'s comment gains the `d` prefix.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run src/cable/needs.spec.ts src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): a dialog is a Needs you pane row with its line and no Reply; the dial reads its line"`

---

### Task 6: Devices wiring: the dialog row, its ring count, the other device paths

Effort: high.

**Files:**
- Modify:
  - `cli/src/services/devices.ts:4060-4065` (`paneAsked`) and `:4091-4113` (`toCable`);
  - `cli/src/lib/autonomous-device/service.ts:577`;
  - `cli/src/device/deviceFleet.ts:448-453`.
- Test:
  - `cli/src/services/devices.spec.ts`: a new describe beside `'on a quota stop\'s row (#5343)'`, near `:13919`,
    reusing its needs-dial setup;
  - `cli/src/lib/autonomous-device/service.spec.ts`;
  - `cli/src/device/deviceFleet.spec.ts`.

**Interfaces:**
- Consumes:
  - `cableQuestionFor`'s `dialog` and `Needs.pane(…,'dialog')` (Task 5);
  - `dialogLine` and `DialUsage.needsDialog` (Task 2).
- Produces: in `toCable`, a frame with `dialog` does this:
  1. `questionsOpen.set`;
  2. `const said = needs.pane(agentId, requestId, dialogLine(kind), 'dialog')`;
  3. if `said === 'rang' && cable.wantsNeeds()`, `count(usage => usage.needsDialog(kind))`;
  4. `cableHost.harness.noteCard(agentId, 'question')`;
  5. `log(\`[device] dialog · ${kind} · ${said}\`)`;
  6. `needsChanged()`;
  7. return.

  It never calls `cable.question`, `questionAsked` or `tally`. The close path is unchanged.

- [ ] **Step 1: Write the failing tests**

`services/devices.spec.ts`, `describe('a dialog in a Harness pane (#5479)')`. Each test sends
`port.card({ type: 'commander_question', agentId: 'h1', payload: { requestId: 'd_1', questions: [], dialog: 'account' } })`
past the 5 s settle unless it says otherwise.

| it | Asserts |
|---|---|
| `rings a dial that says needs once, with its line and no Reply, and asks it no question` | the needs frame holds one item `{ kind: 'pane', act: '', text: 'Choose a Claude account', ring: true }`; no `question` frame went to the dial; the usage adds `dial_needs_dialog_account` once |
| `its close leaves no row and no ring` | after `commander_question_close` with `requestId: 'd_1'`, the next needs frame has no row for `h1`, and nothing rang |
| `said again while open, it rings and counts nothing` | the same card again sends no new ring and no second count |
| `✕ hides it; back after its close, it rings once more` | `needs.ignore` of its id, then close, then the card again: one ring, counts total 2 |
| `counts nothing within the settle or with no dial that says needs` | a card inside 5 s of the attach, and with only a dial older than `needs`: no count, no ring |
| `a tap on its row answers no wait` | no `dial_wait_*` or `dial_value_*` count after a tap on the row |
| `a dialog the devices do not know makes no row and no question` | `dialog: 'rewind'`: no needs row, no `question` frame |

`autonomous-device/service.spec.ts`: `commander()` with a dialog frame emits no `question.open`.

`deviceFleet.spec.ts`: a remote frame with `dialog` emits no `question` event.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/services/devices.spec.ts -t "dialog in a Harness pane" src/lib/autonomous-device/service.spec.ts src/device/deviceFleet.spec.ts`

Expected: FAIL.
- The dial gets an empty `question` frame and a row with `Needs your answer`.
- There is no count.
- The Wi-Fi device emits `question.open`.

- [ ] **Step 3: Implement** the `toCable` branch above. In `service.ts` and `deviceFleet.ts`, skip a
  `commander_question` whose payload carries `dialog`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run src/services/devices.spec.ts src/lib/autonomous-device/service.spec.ts src/device/deviceFleet.spec.ts && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): the devices ring a dialog's row once, count it by kind, and keep it from the Wi-Fi device and the fleet"`

---

### Task 7: `harness show` and `harness ps` say `needs you · <line>`

Effort: high.

**Files:**
- Modify:
  - `cli/src/agentClient/commands.ts:509-521` (`inspect`), `:776-801` (`formatRows`, `describeRows`),
    `:803-837` (`psCommand`) and `:1022-1083` (`show`);
  - `cli/src/agentClient/model.ts`: `Row`.
- Test: `cli/src/agentClient/commands.spec.ts`, describes `'harness ps'` (`:116`) and `'harness show'` (`:307`). The
  fake daemon's `agent_close` is at `:42`. Use `d.extra.agent_close` for a dialog answer.

**Interfaces:**
- Consumes: `isPersonDialog` and `dialogLine` (Task 2). It reads the wire field `dialog` from `agent_close` inspect,
  so it does not wait for Task 4.
- Produces:
  - `inspect(t, waitMs?: number): Promise<{ screen: Screen | null; background: number | null; dialog: PersonDialog | null }>`;
  - `const INSPECT_MAX = 16`;
  - `Row.needsYou?: string`;
  - `show`'s JSON `needsYou`.

- [ ] **Step 1: Write the failing tests**

`'harness show'`: `it('says needs you and the dialog\'s line, never idle (#5479)')`. The inspect answers
`{ activity: 'needs_input', dialog: 'account' }`.
- The first out line ends `: needs you · Choose a Claude account · Claude Code · started by you`. Match the describe's
  existing head-line form.
- `--json` has `state: 'needs-input'`, `needsPerson: true` and `needsYou: 'Choose a Claude account'`.
- With `dialog: 'rewind'`, the line says `needs the person` and the JSON has no `needsYou`.

`'harness ps'`: `it('reads the screens of its live harnesses, at most 16, and says needs you with the line (#5479)')`.
The setup has 17 live frames and 1 stopped, and `a3`'s inspect answers `{ activity: 'needs_input', dialog: 'trust' }`.
- Exactly 16 `agent_close` requests have `mode: 'inspect'`, none for the stopped row.
- `a3`'s row shows `needs-input` in STATE, and the line under it is `  needs you · Trust this folder?`.
- The `--json` row has `needsYou: 'Trust this folder?'`.
- A row whose inspect throws keeps its frame's state.

Update any existing `ps` test that pins its request list.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/agentClient/commands.spec.ts -t "harness ps|harness show"`

Expected: FAIL.
- `show` prints `needs the person`.
- `ps` sends no `agent_close`.
- There is no line.

- [ ] **Step 3: Implement**

- **`ps`.** It inspects rows whose listed state is idle or working: not cloud, not held, starting, failed, stopped or
  offline, and not `engineLiveness` unknown, the same exclusion `show` uses.
  - It takes the first 16, in parallel with `describeRows`, each with `waitMs` 3 000.
  - For each, it sets `row.state` the way `show` does: `screen === 'draft' ? 'idle' : screen ?? row.state`.
  - It sets `row.needsYou = dialogLine(dialog)`.
  - `formatRows` puts `needs you · <line>` first in the row's second line, after a failure.
- **`show`.** The head line's state part is `needs you · <line>` when a dialog is read, and JSON gains `needsYou`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run src/agentClient && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): harness show and ps say needs you with the dialog's line; ps reads at most 16 screens"`

---

### Task 8: Desktop: the dot for a dialog, clicked through

Effort: high. No dependency; run it in wave 1.

**Files:**
- Modify: `desktop/lib/state/pending_question.dart:17-112`.
- Test:
  - `desktop/test/pending_question_test.dart` and `desktop/test/harness_activity_test.dart`;
  - create `desktop/test/dialog_needs_you_test.dart`.
- Not touched: `app_state.dart`, which already routes `commander_question` and its close through `fromPayload` and
  `blockedAgents` (`:22557-22610`).

**Interfaces:**
- Produces:
  - `PendingQuestion.dialog` (`String?`).
  - `fromPayload` accepts `questions: []` when `payload['dialog']` is a `String` matching `^[a-z_]{1,32}$`. The result
    has `prompt: ''`, `answerKey: ''`, `options: const []`, `multi: false` and `dialog` set.
  - Anything else with no question still gives `null`.
  - `withSince` keeps `dialog`.

- [ ] **Step 1: Write the failing tests**

`pending_question_test.dart`: `test('a dialog payload is a wait with no words (#5479)')`.
- `{requestId: 'd_1', questions: [], dialog: 'account'}` gives a non-null result with `dialog == 'account'`,
  `prompt == ''` and empty options.
- Null for `{requestId: 'd_1', questions: []}`, `dialog: ''` and `dialog: 'Not a code'`.

`harness_activity_test.dart`: `test('a dialog makes its agent need you, as a question does (#5479)')`. Set
`machine.blockedAgents['a0']` to the dialog's `PendingQuestion`; then `harnessActivity(app, 'm', 'a0')` is `needsInput`.

`dialog_needs_you_test.dart`:
`testWidgets('a dialog in an agent\'s terminal shows Needs you on its pane and tab until it leaves (#5479)')`. Mount it
as `pane_list_click_through_test.dart` does: its `mount`, `terminal` and `createApp` helpers, and its way into List.
1. Two panes `p[0]` and `p[1]`.
2. `app.handleMachineEventForTest('m', {'type': 'commander_question', 'agentId': p[1].agentId, 'payload': {'requestId': 'd_x', 'questions': [], 'dialog': 'account', 'notification': {'id': 'd_x', 'kind': 'needsYou'}}})`,
   then pump. Assert:
   - `paneListLineInks(tester, p[1]).first == ('Needs your input', paneListActivityInk(HarnessActivity.needsInput))`;
   - `find.byKey(ValueKey('pane-list-alert:${p[1].id}'))` finds one widget;
   - `tabActivity(app, app.activeSwarm) == HarnessActivity.needsInput`.
3. The person clicks `p[1]`'s row (`tester.tap`, mouse). Its frame shows and its line still says needs input: looking
   is not answering.
4. The same frame again gives one alert key still, and `agentUnread.kindFor('m', p[1].agentId) == AlertKind.needsYou`.
5. `commander_question_close` with `{'requestId': 'd_x'}`. The line is back to its idle ink, the alert key is gone, and
   `tabActivity` is not `needsInput`.
6. `expect(tester.takeException(), isNull)`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `cd desktop && /Users/macken/harnesses/flutter/bin/flutter test --no-pub --concurrency=2 --timeout=60s test/pending_question_test.dart test/harness_activity_test.dart test/dialog_needs_you_test.dart`

Expected: FAIL. `fromPayload` returns null, so the line stays `Idle` and no alert key is found.

- [ ] **Step 3: Implement** `fromPayload`'s dialog branch and the field.

- [ ] **Step 4: Run the tests and see them pass**

Run:
- the same command, plus `test/pane_list_click_through_test.dart`;
- `/Users/macken/harnesses/flutter/bin/flutter analyze lib/state/pending_question.dart test/dialog_needs_you_test.dart`.

Expected: PASS, no issues.

- [ ] **Step 5: Commit**

`git commit -m "feat(5479): the Desktop shows Needs you for a dialog an agent waits on"`

---

### Task 9: End to end

Effort: high.

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`. Add a `!account` directive (Claude Code only) beside `!ask`, near `:2038`.
- Create: `cli/e2e/dialogNeedsYou.e2e.ts`, using `questions.e2e.ts`'s `create`/`fresh` setup and
  `agentClient.e2e.ts`'s way of running `harness`.

**Interfaces:**
- Consumes: everything from Tasks 1, 3, 4 and 7.
- Produces: `!account` waits 2 s, then draws the account dialog in place of the prompt box.
  - It uses `CLAUDE_ACCOUNT_PROMPT`'s words, with the fake email `dana@example.com` for each `<account>`.
  - It waits for Esc, then clears the dialog and ends the turn with `(account kept)`.

- [ ] **Step 1: Write the failing test**

`it('claude: the account dialog reaches the window as needs-you with its kind and none of its words, show and ps say needs you, and Esc in the pane clears it (#5479)')`:
1. Create a Claude agent and send `!account`.
2. Wait up to 15 s for a frame with `type === 'commander_question'`, `agentId` the agent's,
   `payload.dialog === 'account'` and `payload.questions.length === 0`.
3. No frame the client received, and no line of `d.log()`, contains `dana@example.com`.
4. `harness show <name>` prints a line containing `needs you · Choose a Claude account`.
5. `harness ps` prints `needs you · Choose a Claude account` under the agent's row.
6. `d.tmux.run('send-keys', '-t', agent.tmuxPane, 'Escape')`, then within 10 s a `commander_question_close` arrives with
   the same `requestId`.
7. `harness show` no longer prints `needs you`.

- [ ] **Step 2: Run it and see it fail on the base**

Run on a checkout of `1ec4386b87` with only this task's two files:
`npm run test:e2e -- e2e/dialogNeedsYou.e2e.ts`

Expected: FAIL, timing out waiting for the `commander_question` with `dialog`.

- [ ] **Step 3: Land it on the branch head** (Tasks 1, 3, 4 and 7 in).

- [ ] **Step 4: Run it and see it pass**

Run: `npm run test:e2e -- e2e/dialogNeedsYou.e2e.ts e2e/questions.e2e.ts e2e/questions-edges.e2e.ts e2e/agentClient.e2e.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "test(5479): end to end, the account dialog as needs-you on a window, show and ps, cleared by Esc"`

---

### Task 10: `harness ps` timing, before and after

Effort: medium. A measurement, not a behaviour; its check is that the window runs and reports.

**Files:** Modify `cli/e2e/perf.e2e.ts`.
- Add `PERF_PS=1`: after the warmup, run the bundle's `harness ps` against the isolated core 20 times, one after
  another.
- Record `ps_ms_p50` and `ps_ms_p95` in the report.
- Document it in the header comment.

- [ ] **Step 1:** Add the window, plus an assertion that it ran 20 times and wrote both numbers.
- [ ] **Step 2: Before.** Build a bundle from `1ec4386b87` and run
  `PERF=1 E2E_BUNDLE=1 PERF_PS=1 PERF_AGENTS=12 PERF_ACTIVE=0 PERF_BUNDLE_SOURCE=<main bundle> PERF_REPORT=<scratchpad>/ps-before.json npm run test:e2e -- e2e/perf.e2e.ts`.
- [ ] **Step 3: After.** Run the same on the branch head with `PERF_REPORT=<scratchpad>/ps-after.json`.
- [ ] **Step 4:** Put both p50 and p95 in a table in the PR body.
  - If after-p95 is more than 500 ms over before-p95, lower `INSPECT_MAX` (Task 7) to 8, run again, and report both
    runs.
  - Run it alone, not beside other suites.
- [ ] **Step 5: Commit**

`git commit -m "test(5479): PERF_PS times harness ps with live agents"`

---

### Task 11 (blocked on the leader's Q1): a delivery's read that finds a dialog starts the watcher

Do not start this task until the leader answers Q1 yes; it touches files #5466 changes. Effort: high.

**Files:**
- Modify:
  - `cli/src/core/input.ts:57-60` (`InputDeps`), `:97-104` (`messageWriter`) and `:183-189` (`readTeamHold`);
  - `cli/src/core/main.ts`: one line in the `createInput` call, near `:1475-1530`.
- Test: `cli/src/core/input.spec.ts`.

**Interfaces:**
- Produces: `InputDeps.dialogHeld?: (session: RegisteredSession) => void`.
  - It is called once per read that has `screen.dialog`, in `messageWriter` and `readTeamHold`, before the hold is
    returned.
  - The wiring is `dialogHeld: (session) => { if (session.sessionId) questionWatcher.start(session.sessionId) }`.

- [ ] **Step 1:** `it('a message held at a dialog tells the watcher, once a read; one held at another hold does not (#5479)')`.
  A reading with `dialog: 'account'`, `messageHold: 'account_open'` gives one `dialogHeld` call. A reading with
  `messageHold: 'menu_open'` and `dialog: null` gives none.
- [ ] **Step 2:** `npx vitest run src/core/input.spec.ts`. Expected: FAIL, `dialogHeld` is never called.
- [ ] **Step 3:** Implement the call and the wiring line.
- [ ] **Step 4:** `npx vitest run src/core/input.spec.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**

`git commit -m "feat(5479): a message held at a dialog starts the question watcher for its session"`

---

## Gates (final head)

Pick them once, run them together within the machine's capacity, and record each in the PR.

1. **CLI unit and typecheck,** in `cli/`, after the `PATH` export:
   - `npm run typecheck`
   - `npx vitest run src/engines src/lib/messageHold.spec.ts src/lib/questionController.spec.ts src/lib/askQuestion*.spec.ts src/lib/closeAgentService.spec.ts src/lib/dialUsageContract.spec.ts src/lib/knownLine.check.spec.ts src/core/questions.spec.ts src/core/engines src/core/agents src/cable src/services/devices.spec.ts src/lib/autonomous-device src/device src/agentClient src/architecture*.spec.ts`
2. **`test:core`** (`cli-core`, macOS, Node 24, `HARNESS_TEST_WORKERS=4`).
   - `python3 scripts/local-checks.py --list <changed paths>` names only `cli-core` for these paths (checked on the
     base).
   - Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit, and paste its receipt at the top
     level of the PR body before pushing.
3. **End to end:**
   `npm run test:e2e -- e2e/dialogNeedsYou.e2e.ts e2e/questions.e2e.ts e2e/questions-edges.e2e.ts e2e/agentClient.e2e.ts`
4. **Backend,** in `backend/`: `npm test -- src/types/dialUsage.test.ts src/routes/productUsage.test.ts`, then
   `npm run typecheck`. PR CI runs `backend-desk`.
5. **Desktop,** in `desktop/`:
   - `/Users/macken/harnesses/flutter/bin/flutter test --no-pub --concurrency=2 --timeout=60s test/pending_question_test.dart test/harness_activity_test.dart test/dialog_needs_you_test.dart test/pane_list_click_through_test.dart`
   - `flutter analyze` on the changed files.
   - Run one `flutter test` at a time in that folder.
6. **The `ps` timing** (Task 10): the table in the PR.
7. **The round dial,** on hardware: a dialog row rings, shows its line with `[ on desktop ]`, ✕ hides it, and Esc in
   the pane clears it. The dial is a shared device, so ask the leader for the turn and give it back.

**The PR body** has:
- the platforms: macOS, Windows, Linux;
- that the backend releases before the CLI (the PM orders releases), and that the Desktop part follows in its next
  release;
- the red-then-green tests;
- the `ps` numbers;
- a screenshot of the Desktop dot;
- the fixture's "transcribed, not captured" note;
- the receipts;
- Found, not done: the accepted gap, plus Q2 if the leader rules it Found.

## Self-review

- **Spec coverage.** Each goal has a task:
  - reader: 1;
  - announce and close: 3;
  - Desktop: 8;
  - dial: 5 and 6;
  - `show`/`ps`: 7;
  - hold text: 1;
  - measure: 2 and 6.

  The design's tests have tasks too:
  - clear both ways: 3 and 6;
  - one ring per return: 3, 5 and 6;
  - ring count by kind, dial only: 6;
  - Flutter click-through: 8;
  - `ps`/`show` line and cap: 7;
  - timing: 10.

  The fixture is Task 1, end to end is Task 9, and the delivery read is Task 11 (blocked).
- **Names across tasks.** These are used the same way in every task: `PersonDialog`, `PaneAsk`, `dialogRequestId`,
  `readPane`, `onDialog`, `DIALOG_LINES`, `dialogLine`, `isPersonDialog`, `DIALOG_ROW_ID`, `Needs.pane(…, 'dialog')`,
  `needsDialog`, `DIAL_NEEDS_DIALOG_KINDS`, `INSPECT_MAX` and `Inspected`.
- **Proportion.** Code appears only for the fixture's words, the test assertions and the watcher's ordering. Every other
  step gives a signature and its values.
