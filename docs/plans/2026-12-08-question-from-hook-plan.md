# A cut-off Claude Code question from its AskUserQuestion hook: Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **docs/joining.md phase 3**, task by task. A task that changes
> behavior is a red commit (the failing test), then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Claude Code AskUserQuestion dialog cut off on screen (a `partial` view) is announced whole on the dial, the
app here and the owner's apps over the relay, with its hook's question and option labels, and is answered from them by
key n as a whole dialog is, also for an option scrolled off screen.

**Architecture:** `cli/hook/notify.mjs` (the hook, its own process) turns AskUserQuestion's `tool_input` into a masked,
bounded `{ question, options }[]` and posts it to a new core route, `/api/hook/question`, after the wait post. The
route (`cli/src/hookServer.ts`) checks that one typed shape for a bound Claude Code session and hands it to the question
watcher, which keeps the latest list per session in memory (`cli/src/lib/questionController.ts`) and drops it at turn
end, session end, or when a newer hook replaces it. On a `partial` Claude Code view, the watcher (announce) and the
answer drive (keys) both run one pure join, `joinHookQuestion`, which gives a whole view when the rows on screen match
one hook question by number; otherwise everything stays as today.

**Tech Stack:** TypeScript (Node 24, vitest) in `cli/`; `hook/notify.mjs` is plain ESM with Node built-ins only.

**Spec:** `docs/plans/2026-12-08-question-from-hook-design.md` (approved by the PM, decisions of 2026-12-08). Read it
beside this plan.

**Base:** `feat/4874-question-from-hook` at `a8f5d1536a` (main). Line numbers below are of that head. #4872 (the Claude
reader producing `partial` for a cut dialog) is not merged: Tasks 1-5 build partial Claude views by hand; Task 6 runs
after the branch is rebased onto a main that has #4872.

## Decisions this plan takes (spec "Left to the builder")

- **No `header`, no `multiSelect`.** The announce takes `multi` from the screen's view, as for a whole dialog; nothing
  needs the header. The shape is labels only.
- **The mask rules in the hook are a copy, held equal by a test.** `notify.mjs` runs with Node built-ins only and ships
  as one file (`build-bundle.mjs` copies it; the installers, the manifest and the self-updater carry `cli.js`,
  `notify.mjs` and `inbox.mjs`), so it cannot import `lib/secretMask.ts`, and a second shipped file would break every
  older installer's update. It keeps a copy of `maskSecrets` and of `maskPaneView`'s two prefix rules in one marked
  block; `cli/src/hookNotify.question.spec.ts` runs that block against `lib/secretMask.ts` and `lib/paneQuestionMask.ts`
  (the pattern of `REGISTRY_ENGINES`, `ENGINE_NAMES` and `homePath`, hookNotify.spec.ts:1690-1711, 2574-2585).
- **Route name** `/api/hook/question`, not in `FOLLOW_UP_ROUTES`: it is never held behind a session's admission; a
  question for a session not bound yet is refused 403 and nothing is announced (today's behavior). It is held behind
  its session's hooks still waiting or running, its own wait among them, so the wait's drop never runs after it (fix
  review).
- **Where the list lives:** in `QuestionWatcher`, beside the other per-session maps it already clears in `stop()` (turn
  end, an agent gone, a cancel). Session end clears it from `core/main.ts`. At most 64 sessions, oldest dropped.
- **Request id:** `questionRequestId(sessionId, joined)` of the joined view (the hook's words, the screen's arity), the
  same function on every poll and when an answer is keyed; the joined view carries no `dialog`, so a repaint of the
  visible rows never moves it. A whole Claude Code dialog joins too when its question line ends the hook's question and
  every option is on screen: whole, the reader has only a wrapped question's last line, so a pane growing or shrinking
  past the dialog made it a new question under a new id, and an answer to the first was refused (fix review).

## Readings of the spec to confirm (open questions; the plan is written with these answers)

1. **Claude Code's own rows.** Decision 2 says no row on screen may be numbered past the hook question's option count
   k, but every cut Claude Code dialog shows its own `k+1. Type something.` and `k+2. Chat about this` at its bottom
   (lib/__fixtures__/question-single.txt, question-multi.txt): read literally, nothing would ever match. Plan: those
   rows are not option rows (the whole view reads them apart too, `engines/kit/questionPane.ts:85-91`), and the join
   requires `Type something.` on screen numbered k+1 (and `Chat about this`, when on screen, k+2). That also keeps a
   cut permission prompt, which has no such row, from ever taking the words of an AskUserQuestion answered earlier in
   the turn whose labels its rows repeat (`Yes`/`No`).
2. **Several hook questions match.** Two questions of one call whose labels match the rows on screen (two Yes/No
   questions) but whose words differ: nothing is announced (the tab bar that says which is cut off). Identical ones
   join as one.
3. **Multi-select.** A row scrolled off screen shows no checked state, and an answer toggles rows by their state
   (`questionController.ts:446-449`), so a guessed state can toggle the wrong way. Plan: a multi-select cut dialog joins
   only when all k option rows are on screen (only its top is cut); a single-select one keys n for any option, as
   decision 2 says.
4. **The reader's cut mark.** A wrapped label's first line that reaches the pane's edge with a long word is cut by the
   screen's mask, which drops the run and ends the label in `…` (`lib/paneQuestionMask.ts` `maskBroken`). Plan: one
   trailing `…` of the screen's label is dropped before the start test, so `Use the staging…` is the start of
   `Use the staging environment variables`.
5. **The dials' limits.** A hook question longer than the dials take (see "Readers of the announced question") shows on
   the dial as a row that sends the person to the app, as a long screen question does today. Plan: kept; raising them
   is another item.

## Global Constraints

- Hook question shape, exactly: `{ engine: 'claude', sessionId, tmuxPane?, runtimeHints, callerPid?, questions }`
  (the wait's mutation fields plus `questions`), `questions` 1-4 entries, each exactly `{ question, options }`,
  `question` 1-2,000 UTF-16 units, `options` 1-8 strings of 1-200 UTF-16 units, each one line as the hook folds it,
  with no control character (C0, DEL or C1, `/[\u0000-\u001f\u007f-\u009f]/`) or lone surrogate (final review). Body
  limit of its own: `48 * 1024` bytes (4 x (2,000 + 8 x 200) units at 3 bytes each is 43,200, plus the mutation
  fields). Every other input refused 400; a session not bound 403; no token 401.
- These five numbers live in one exported constant, `HOOK_QUESTION_BOUNDS` in `cli/src/hookServer.ts`
  (`{ questions: 4, options: 8, question: 2000, label: 200, bodyBytes: 49152 }`), which `notify.mjs`'s copy equals.
- `/api/hook/wait` takes what it took: `HOOK_BODY_FIELDS`, `FOLLOW_UP_TAKES.wait` and the lock test at
  `hookServer.spec.ts:649-660` stay as they are. Its one new effect: a Claude Code PreToolUse wait for AskUserQuestion
  drops the session's last hook questions (final review), so a newer question whose own post never comes (past a
  bound, a failed post) is not joined with the words of the one before it.
- The hook masks before it sends and sends nothing when any bound is passed (before or after shaping), never a cut
  text. The core loads no mask code and no new file: `cli/src/architecture.coreFiles.txt` does not change.
- The hook never sends a question on its own: the screen decides a dialog is open and when it closes; a hook question
  with no matching `partial` Claude Code view is never announced. A whole view is announced from the screen, as today.
- Claude Code only: Codex's `request_user_input` and every other engine send and join nothing.
- Log lines are fixed words and `sid()` only, never a question's or a label's words (`architecture.failureLogs.spec.ts`).
- Fake keys in tests are joined at run time (`secretMask.spec.ts:9`).
- No fixed sleeps in tests. Comments say why. English in code and commits. Commit only the task's own paths.
- Platforms: macOS, Linux, Windows (the hook runs wherever Claude Code does; the post is the wait's `post()`).

## Review Focus

1. **A cut permission prompt after an answered AskUserQuestion in the same turn** whose rows repeat its labels
   (`1. Yes`, `2. No`): must not join, or `1` approves a command under the question's words. Task 1:
   `never joins a cut dialog with no Type something row`.
2. **The person scrolls or moves the cursor in the terminal** while the joined question is on the dial: the rows on
   screen change but the question is the same, so it keeps its id and is not announced again. Task 2:
   `a cut dialog that scrolls keeps its id and is not announced again`.
3. **Text at the bounds:** a label of 100 emoji is 200 UTF-16 units (accepted), one more character is not; a question
   with a newline or a tab is folded to one line; one with an escape character is not sent. Task 3 (route) and Task 5
   (hook): `takes each bound exactly, and refuses one unit more`, `folds whitespace and sends nothing with a control
   character`.
4. **A hook question that outlives its dialog** (answered at once in the terminal) and a newer AskUserQuestion in the
   same turn: the newer hook replaces it, so the old words never join the newer dialog. Task 2:
   `a newer hook question replaces the older one`. The newer one's own post past a bound or failing: its wait drops
   the old list first (final review), `drops the last question's words at the wait of a newer AskUserQuestion`.
5. **An answer that arrives after the turn ended:** the list is gone, the cut dialog no longer joins, and the answer is
   refused as scrolled out of view with nothing typed. Task 2: `refuses an answer once the turn's end dropped the hook
   question`.

---

## Files and order

| Task | Files | Depends on | Effort |
|---|---|---|---|
| 1 Join | `cli/src/lib/questionController.ts`, `cli/src/lib/questionController.spec.ts`, `cli/src/engines/kit/questionPane.ts` | none | `xhigh` |
| 2 Watcher and answer | `cli/src/lib/questionController.ts`, `cli/src/lib/questionController.spec.ts` | 1 | `xhigh` |
| 3 Route | `cli/src/hookServer.ts`, `cli/src/hookServer.spec.ts` | 1 | `xhigh` |
| 4 Core wiring | `cli/src/core/questions.ts`, `cli/src/core/questions.spec.ts`, `cli/src/core/main.ts` | 2, 3 | `high` |
| 5 Hook | `cli/hook/notify.mjs`, `cli/src/hookNotify.spec.ts`, `cli/src/hookNotify.question.spec.ts` (new) | 3 | `xhigh` |
| 6 End to end | `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/questions-edges.e2e.ts` | 4, 5, the rebase onto a main with #4872 | `high` |

No two tasks that run at once share a file: Task 2 runs beside Tasks 3 and 5, Task 4 beside Task 5. Longest chain:
1 → 2 → 4 → 6, or 1 → 3 → 5 → 6 (four tasks), plus the rebase after #4872 before Task 6.

---

### Task 1: the join, a pure function

**Files:**
- Modify: `cli/src/engines/kit/questionPane.ts:5,12`: export `CHAT_ROW` and `TYPE_ROW` (unchanged regexes), so the
  join reads Claude Code's own rows with the reader's own rule.
- Modify: `cli/src/lib/questionController.ts`: add `HookQuestion` and `joinHookQuestion` near `matchRow` (:62).
- Test: `cli/src/lib/questionController.spec.ts`, a new `describe('joinHookQuestion')`.

**Interfaces:**
- Produces: `export interface HookQuestion { question: string; options: string[] }` (masked and bounded by the hook).
- Produces: `export function joinHookQuestion(view: QuestionView, hooks: readonly HookQuestion[]): QuestionView | null`.

Fixture for every case (hand-built: #4872 is not merged):

```ts
const REGION = 'Which region should the deploy use?'
const HOOK = [{ question: REGION, options: ['us-east-1', 'eu-west-1', 'ap-south-1', 'sa-east-1'] }]
const row = (number: string, label: string, checked = false) => ({ number, label, checked })
// Rows 1-2 and the question scrolled off; Claude Code's own rows at the bottom.
const CUT: QuestionView = { kind: 'question', partial: true, question: '', multi: false, typeRow: null,
  rows: [row('3', 'ap-south-1'), row('4', 'sa-east-1'), row('5', 'Type something.'), row('6', 'Chat about this')] }
const WHOLE = { kind: 'question', question: REGION, multi: false, typeRow: row('5', 'Type something.'),
  rows: [row('1', 'us-east-1'), row('2', 'eu-west-1'), row('3', 'ap-south-1'), row('4', 'sa-east-1')] }
```

- [ ] **Step 1: Write the failing tests**

```ts
it('joins a cut dialog to the hook question whose options its rows show, by number', () => {
  expect(joinHookQuestion(CUT, HOOK)).toEqual(WHOLE)
  // The reader may keep its type row apart, as a whole view does: the same join.
  expect(joinHookQuestion({ ...CUT, rows: CUT.rows.filter((r) => r.number !== '5'), typeRow: row('5', 'Type something.') }, HOOK)).toEqual(WHOLE)
})
it('matches a label the screen shows the start of, whitespace folded, and the reader\'s cut mark dropped', () => {
  const hook = [{ question: REGION, options: ['us-east-1', 'eu-west-1', 'Use the staging environment variables', 'sa-east-1'] }]
  for (const shown of ['Use the staging environment', 'Use  the   staging', 'Use the staging…']) {
    expect(joinHookQuestion({ ...CUT, rows: [row('3', shown), ...CUT.rows.slice(1)] }, hook)?.rows[2].label).toBe(hook[0].options[2])
  }
})
it('joins nothing when a row is not the hook\'s option of its number', () => {
  for (const rows of [
    [row('3', 'eu-west-1'), row('4', 'sa-east-1')],               // another label at 3
    [row('4', 'sa-east-1')],                                     // fewer than two option rows
    [row('3', 'ap-south-1'), row('4', 'sa-east-1'), row('5', 'me-central-1')], // a row past the hook's 4
    [row('3', '(3) ap-south-1'), row('4', 'sa-east-1')],         // masks that differ: the screen's prefix
    [row('3', 'ap-south-1x'), row('4', 'sa-east-1')],            // longer than the hook's label
  ]) expect(joinHookQuestion({ ...CUT, rows: [...rows, row(String(Number(rows.at(-1)!.number) + 1), 'Type something.')] }, HOOK)).toBeNull()
})
it('never joins a cut dialog with no Type something row, or with Claude Code\'s own rows at other numbers', () => {
  const yesNo = [{ question: 'Ship it?', options: ['Yes', 'No'] }]
  expect(joinHookQuestion({ ...CUT, rows: [row('1', 'Yes'), row('2', 'No')] }, yesNo)).toBeNull()   // a cut permission prompt
  expect(joinHookQuestion({ ...CUT, rows: [...CUT.rows.slice(0, 2), row('6', 'Type something.')] }, HOOK)).toBeNull()
  expect(joinHookQuestion({ ...CUT, rows: [...CUT.rows.slice(0, 3), row('7', 'Chat about this')] }, HOOK)).toBeNull()
})
it('joins nothing when two hook questions match with other words, and one when they are the same', () => {
  const twice = [{ question: REGION, options: HOOK[0].options }, { question: 'And the backup region?', options: HOOK[0].options }]
  expect(joinHookQuestion(CUT, twice)).toBeNull()
  expect(joinHookQuestion(CUT, [HOOK[0], HOOK[0]])).toEqual(WHOLE)
  // The other question of the call does not match: the one that does is joined.
  expect(joinHookQuestion(CUT, [{ question: 'Size?', options: ['S', 'M'] }, HOOK[0]])).toEqual(WHOLE)
})
it('joins a multi-select cut dialog only with every option row on screen, keeping each row\'s checked state', () => {
  const multi = { ...CUT, multi: true }
  expect(joinHookQuestion(multi, HOOK)).toBeNull()
  const all = { ...multi, rows: [row('1', 'us-east-1', true), row('2', 'eu-west-1'), row('3', 'ap-south-1', true), row('4', 'sa-east-1'),
    row('5', 'Type something'), row('6', 'Chat about this')] }
  expect(joinHookQuestion(all, HOOK)).toMatchObject({ multi: true, rows: [{ checked: true }, { checked: false }, { checked: true }, { checked: false }] })
})
it('joins nothing for a whole view, a permission prompt, or no hook question', () => {
  expect(joinHookQuestion({ ...WHOLE, partial: undefined } as QuestionView, HOOK)).toBeNull()
  expect(joinHookQuestion({ ...CUT, permission: true }, HOOK)).toBeNull()
  expect(joinHookQuestion(CUT, [])).toBeNull()
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/lib/questionController.spec.ts -t joinHookQuestion`
Expected: FAIL, `joinHookQuestion` is not exported.

- [ ] **Step 3: Implement `joinHookQuestion(view, hooks): QuestionView | null`**

Null unless `view.partial` and not `view.permission`. Option rows: `view.rows` whose label matches neither `TYPE_ROW`
nor `CHAT_ROW`. The type row: `view.typeRow ?? ` the row whose label matches `TYPE_ROW`; the chat row: the row whose
label matches `CHAT_ROW`. Null with fewer than 2 option rows, a repeated row number, or no type row. A hook question
with k options matches when the type row's number is k+1, the chat row's (when on screen) k+2, every option row's
number n is a whole number 1..k whose label is the start of option n, and, for `view.multi`, the option rows are all k.
A label is the start of another when `start(screen)`, the screen's label with whitespace folded
(`replace(/\s+/g, ' ').trim()`) and one trailing `…` dropped, is not empty and the hook's label, folded, starts with
it. No lowercasing: both sides were masked by the same rules. Matches whose `JSON.stringify` differ: null. Return
`{ kind: 'question', question, rows: options.map((label, i) => ({ number: String(i + 1), label, checked })), multi:
view.multi, typeRow }`, `checked` from the screen's row of that number (false when off screen), `enterSubmits` only when
the view has it; no `partial`, no `dialog`, no `permission`.

- [ ] **Step 4: Run them and see them pass**

Run: `cd cli && npx vitest run src/lib/questionController.spec.ts src/engines/kit`
Expected: PASS.

- [ ] **Step 5: Commit** (red commit after Step 2, code commit now): `feat(questions): join a cut Claude Code dialog to its hook question (#4874)`.

---

### Task 2: the watcher keeps the hook questions, announces a joined view, and the answer keys it

**Files:**
- Modify: `cli/src/lib/questionController.ts`: `QuestionWatcher` (the store, `tick` :815, `stop`, `stopAll`),
  `AskQuestionDeps` and `drive` (:337-352).
- Test: `cli/src/lib/questionController.spec.ts`, a new `describe('a cut Claude Code dialog and its hook question')`.

**Interfaces:**
- Consumes: `HookQuestion`, `joinHookQuestion` (Task 1).
- Produces on `QuestionWatcher`: `noteHookQuestions(sessionId: string, questions: HookQuestion[]): void` (replaces the
  session's list; at most 64 sessions, the oldest dropped), `hookQuestions(sessionId: string): readonly HookQuestion[] |
  undefined`, `forgetHookQuestions(sessionId: string): void`. `stop(sessionId)` and `stopAll()` drop them too.
- Produces on `AskQuestionDeps`: `hookQuestions?: (sessionId: string) => readonly HookQuestion[] | undefined`.

Tests use Task 1's `CUT`, `HOOK`, `REGION` and a Claude `RegisteredSession` `s1`; ticks are driven as
`askQuestion.more.spec.ts:695-713` does (`(w as unknown as { tick }).tick('s1')`).

- [ ] **Step 1: Write the failing tests**

```ts
it('announces a cut Claude Code dialog whole, with its hook question\'s words, once', async () => {
  const asked = vi.fn()
  const w = watcher({ readQuestion: async () => CUT, onQuestion: asked })
  w.noteHookQuestions('s1', HOOK)
  await tick(w); await tick(w)
  expect(asked).toHaveBeenCalledOnce()
  expect(asked).toHaveBeenCalledWith('s1', questionRequestId('s1', joinHookQuestion(CUT, HOOK)!),
    [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }], { permission: false, dialog: REGION })
})
it('a cut dialog that scrolls keeps its id and is not announced again', async () => { /* views: CUT, then rows 2-4 + type and chat rows: one call */ })
it('announces nothing for a cut dialog with no hook question, or none that matches, and says so once', async () => {
  // log lines: '[question] s1 cut dialog not announced · no hook question' / '· no hook question matches', each once
})
it('never joins another engine\'s cut dialog', async () => { /* codex session, CUT, a list noted: onQuestion not called */ })
it('announces a whole dialog from the screen, not from its hook question', async () => { /* whole view, other words in HOOK */ })
it('drops the hook questions at the turn\'s end, on forget and on stopAll', async () => {
  // noteHookQuestions, then stop('s1') (turn_ended), then tick on CUT: onQuestion not called; same after forgetHookQuestions
  // and after stopAll; hookQuestions('s1') undefined each time
})
it('a newer hook question replaces the older one', async () => { /* note {other words, other labels}, then HOOK: joins HOOK only */ })
it('keeps at most 64 sessions\' hook questions, dropping the oldest', () => { /* 65 notes: the first is undefined */ })
it('keys an option scrolled off screen by its number', async () => {
  // controller with hookQuestions: () => HOOK, readQuestion: CUT then null, native apply spy
  // answer({ requestId: <announced id>, sessionId: 's1', answers: { [REGION]: 'us-east-1' } }) -> { ok: true }
  // apply called with { kind: 'select', row: { number: '1', label: 'us-east-1', checked: false }, enterSubmits: undefined }
  // the reviewed form (expectedQuestions = the announced question, selectedLabels) -> ok, same step
  // a typed answer goes to the type row: { kind: 'text', row: { number: '5', label: 'Type something.', checked: false }, text }
})
it('refuses an answer once the turn\'s end dropped the hook question', async () => {
  // hookQuestions: () => undefined -> { ok: false, error: 'ANSWER_FAILED', detail: 'The question is scrolled out of view.' }, nothing applied
})
it('answers the first question of a cut call and leaves the next cut one for its own announce', async () => {
  // hook of two questions; views: CUT (joins Q1), then Q2's cut rows (joins Q2): answers only Q1 -> ok, one select
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/lib/questionController.spec.ts -t "cut Claude Code dialog"`
Expected: FAIL, `noteHookQuestions` is not a function.

- [ ] **Step 3: Implement**

- `QuestionWatcher`: a `Map<string, readonly HookQuestion[]>` (a set deletes first, so the order is the age; past 64,
  the first key goes) and the three methods above. `stop()` and `stopAll()` clear it; `reset()` does not.
- `tick`: at the `partial` branch (:815), for a session whose engine (`?? 'claude'`) is `claude`, `view =
  joinHookQuestion(view, list ?? [])`; joined, it goes on down the whole-view path (fingerprint, pre-turn, held id,
  announce) unchanged. Not joined: as today (`misses.delete`, return), and once per partial fingerprint per session
  `console.log('[question] <sid> cut dialog not announced · no hook question')` or `· no hook question matches`
  (a second map, cleared where `last` is). Joined and newly announced: `[question] <sid> cut dialog announced from its
  hook question`.
- `drive`: right after `readQuestion` (:337), for engine `claude`, a `partial` view becomes
  `joinHookQuestion(view, this.deps.hookQuestions?.(current.sessionId ?? '') ?? []) ?? view`, before every other
  check; the request-id check, `pickAnswer`, `matchRow`, the reviewed path and the type row then run as for a whole
  view. An unjoined partial view keeps today's branch (:345).

- [ ] **Step 4: Run them and see them pass, with the question suites beside them**

Run: `cd cli && npx vitest run src/lib/questionController.spec.ts src/lib/askQuestion*.spec.ts src/engines/screenQuestionMask.spec.ts`
Expected: PASS (the Codex partial cases at askQuestion.more.spec.ts:554-575 and :695 unchanged).

- [ ] **Step 5: Commit** (red, then code): `feat(questions): announce and answer a cut Claude Code dialog from its hook question (#4874)`.

---

### Task 3: the route `/api/hook/question`

**Files:**
- Modify: `cli/src/hookServer.ts`: `HookServerHandlers` (:141), the constant and validator near `validHookBody` (:222),
  `unbound`'s route type (:526), the route beside `/api/hook/observed` (:1114).
- Test: `cli/src/hookServer.spec.ts`, a new `describe('the question route')` using `start()` (:43) and a `bound()` as in
  :607.

**Interfaces:**
- Consumes: `type HookQuestion` (Task 1).
- Produces: `export const HOOK_QUESTION_BOUNDS = { questions: 4, options: 8, question: 2000, label: 200, bodyBytes: 49152 }
  as const`; handler `onHookQuestion?: (body: { sessionId: string; questions: HookQuestion[] }) => void`.

- [ ] **Step 1: Write the failing tests**

```ts
const asked = { engine: 'claude', sessionId: 'real-session', tmuxPane: '%1', callerPid: 123,
  questions: [{ question: 'Which region?', options: ['us-east-1', 'eu-west-1'] }] }
it('hands a bound Claude Code session\'s questions on', async () => {
  // 200 { ok: true }; onHookQuestion called once with { sessionId: 'real-session', questions: asked.questions }
})
it('refuses every other shape, before it asks who sent it', async () => {
  for (const body of [
    { ...asked, input: {} }, { ...asked, prompt: 'x' }, { ...asked, toolName: 'AskUserQuestion' }, { ...asked, hookEvent: 'PreToolUse' },
    { ...asked, engine: 'codex' }, { ...asked, engine: undefined }, { ...asked, sessionId: undefined }, { ...asked, questions: undefined },
    { ...asked, questions: 'Which region?' }, { ...asked, questions: [] },
    { ...asked, questions: [{ ...asked.questions[0], header: 'Region' }] }, { ...asked, questions: [{ ...asked.questions[0], multiSelect: false }] },
    { ...asked, questions: [{ question: '', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: [] }] },
    { ...asked, questions: [{ question: 'Q', options: [''] }] }, { ...asked, questions: [{ question: 'Q', options: [{ label: 'a' }] }] },
    { ...asked, questions: [{ question: 'Q\nnext', options: ['a'] }] }, { ...asked, questions: [{ question: 'Q', options: ['a\u007f'] }] },
  ]) { /* 400 { error: 'invalid hook question' } */ }
  // onHookQuestion and resolveHookAgent never called; one '[hooks] question refused · invalid' line each, without the words
})
it('takes each bound exactly, and refuses one unit more', async () => {
  // 4 questions x 8 options, question '😀'.repeat(1000) (2,000 units), label '😀'.repeat(100) (200 units): 200
  // 5 questions, 9 options, a question of 2,001 units, a label of 201 units: 400 each
})
it('refuses a body past its own limit', async () => { /* 49,153 bytes of valid-looking JSON: 400, handler not called */ })
it('refuses a question for a session its sender is not bound to, and without the hook token', async () => {
  // forged session as at :546-569: 403 { error: 'UNBOUND_HOOK' }, '[hooks] real-ses question refused · unbound' (rate limited as the others)
  // no x-harness-hook-token: 401
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/hookServer.spec.ts -t "question route"`
Expected: FAIL, 404 on `/api/hook/question`.

- [ ] **Step 3: Implement**

`hookQuestionBody(value: unknown)`: null unless a plain object whose keys are within `engine, sessionId, tmuxPane,
runtimeHints, callerPid, questions`, `engine === 'claude'`, `sessionId` present, `validHookBody` of it without
`questions` true, and `questions` within the Global Constraints' shape (UTF-16 units are `.length`). The route:
`hookOk` or 401; `readBody(req, HOOK_QUESTION_BOUNDS.bodyBytes)` parsed or 400 `bad json`; shape or 400
`invalid hook question` with `console.warn('[hooks] question refused · invalid')`; `verifiedBoundMutation` or
`unbound(sessionId, 'question')` (its route type widened to `WaitingRoute | 'question'`); then
`handlers.onHookQuestion?.({ sessionId: owner.sessionId, questions })` and 200 `{ ok: true }`. Rewrite the comment at
:454-455 (`what the person is asked stays in the pane`): the wait still carries none of it; a cut Claude Code dialog's
words come only through this route, masked by the hook.

- [ ] **Step 4: Run them and see them pass, the wait's lock test with them**

Run: `cd cli && npx vitest run src/hookServer.spec.ts src/hookServer.wait.spec.ts src/hookServer.hermes.spec.ts src/architecture*.spec.ts`
Expected: PASS; `refuses a wait that carries a tool's input or a prompt` (:649) unchanged and green.

- [ ] **Step 5: Commit** (red, then code): `feat(hooks): a core route for a Claude Code question's masked words (#4874)`.

---

### Task 4: wiring in the core

**Files:**
- Modify: `cli/src/core/questions.ts:47-58`: the controller's `hookQuestions: (sessionId) => questionWatcher.hookQuestions(sessionId)`,
  read lazily as `heldRequestId` is.
- Modify: `cli/src/core/main.ts:2319,2324`: `onHookQuestion: ({ sessionId, questions }) => questionWatcher.noteHookQuestions(sessionId, questions)`
  and `onSessionEnd: (sessionId, reason) => { questionWatcher.forgetHookQuestions(sessionId); engineHooks.onSessionEnd(sessionId, reason) }`
  (`questionWatcher` is `asking.questionWatcher`, :1573).
- Test: `cli/src/core/questions.spec.ts`.

**Interfaces:**
- Consumes: Task 2's watcher methods and `AskQuestionDeps.hookQuestions`; Task 3's `onHookQuestion`.

- [ ] **Step 1: Write the failing tests**

```ts
it('puts a cut Claude Code dialog in front of every client with its hook question\'s words', async () => {
  const { deps, asking } = setup({ readQuestion: async () => CUT })   // Task 1's fixture, copied or shared
  asking.questionWatcher.noteHookQuestions('s1', HOOK)
  await (asking.questionWatcher as unknown as { tick: (id: string) => Promise<void> }).tick('s1')
  for (const send of [deps.clients.sendCommander, deps.clients.sendLocal, deps.clients.sendRemote]) {
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'commander_question', agentId: 'a1',
      payload: expect.objectContaining({ questions: [{ key: REGION, q: REGION, options: HOOK[0].options, multi: false, canText: true }] }) }))
  }
})
it('answers from the hook questions the watcher keeps', () => {
  const { asking } = setup()
  asking.questionWatcher.noteHookQuestions('s1', HOOK)
  expect(given(asking.questions).hookQuestions('s1')).toEqual(HOOK)
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/core/questions.spec.ts`
Expected: FAIL, `hookQuestions` is not a function on the controller's deps.

- [ ] **Step 3: Implement** the two wiring changes above. `main.ts` is wiring only (outside the per-file coverage);
  Task 6 runs it end to end.

- [ ] **Step 4: Run the core gate**

Run: `cd cli && npm run test:core`
Expected: PASS, 100% in every file of `src/core` and `src/services`; `npx vitest run src/architecture.spec.ts` green
(no new core file).

- [ ] **Step 5: Commit** (red, then code): `feat(core): hand a Claude Code question's hook words to the watcher (#4874)`.

---

### Task 5: the hook shapes, masks and posts the question

**Files:**
- Modify: `cli/hook/notify.mjs`: a marked block of pure code near `ENGINE_NAMES` (:2219), and the post after the wait
  (:2743-2747); rewrite the comment at :2737-2740 (`never a tool's input or what is asked`): the wait carries none of it;
  AskUserQuestion's questions go to `/api/hook/question`, masked.
- Test: `cli/src/hookNotify.spec.ts` (in `describe('hook notify: waits, turn ends and subagents from a pane')`, :4345).
- Create: `cli/src/hookNotify.question.spec.ts`: the block, run in a `vm` context, against the daemon's own rules.

**Interfaces:**
- Consumes: `HOOK_QUESTION_BOUNDS` (Task 3), `maskSecrets` (`lib/secretMask.ts`), `maskPaneView`
  (`lib/paneQuestionMask.ts`).
- The block, between `// ---- AskUserQuestion's questions, as the daemon is told them (src/hookNotify.question.spec.ts) ----`
  and `// ---- end of AskUserQuestion's questions ----`, uses no import (only the global `Buffer`) and defines
  `QUESTION_BOUNDS` (equal to `HOOK_QUESTION_BOUNDS`), `maskSecrets(text): { text, count }` (a copy of
  `lib/secretMask.ts`, every constant and regex as there; its comment points there for each rule's reason), `norm`,
  `alike` and `DIAL_LABEL_BYTES` (copies of `lib/paneQuestionMask.ts`), and
  `askedQuestions(toolInput): Array<{ question: string, options: string[] }> | null`.

`askedQuestions` (an algorithm the tests do not fully fix):

```js
// null unless toolInput.questions is an array of 1..QUESTION_BOUNDS.questions, each { question: string,
// options: 1..QUESTION_BOUNDS.options objects with a string label }, every raw question <= the question bound and
// every raw label <= the label bound (checked before masking, so a huge input is never masked).
// fold = s => s.replace(/\s+/g, ' ').trim(); null when a folded text is empty or holds /[\u0000-\u001f\u007f]/.
// Per question i of n: masked = maskSecrets(folded).text; the question is `(${i + 1}) ${masked}` when masked !==
// folded and n >= 2, else masked (maskPaneView's place rule). Labels: read = masked labels by norm, raw = folded labels
// by norm; label j is `(${j + 1}) ${masked[j]}` when some read[m] is alike(read[m], read[j]) while raw[m] and raw[j] are
// not alike, else masked[j] (maskPaneView's row rule). null when a shaped text passes its bound.
```

The post, in the Claude Code / Codex block after the wait:

```js
await post(port, '/api/hook/wait', { sessionId, hookEvent: event, toolName: input.tool_name, ...mutationFields })
// After the wait: an older daemon has no such route, and its 404 leaves the wait in. Nothing past a bound is sent.
const questions = engine === 'claude' && event === 'PreToolUse' ? askedQuestions(input.tool_input) : null
const body = questions && { sessionId, questions, ...mutationFields }
if (body && Buffer.byteLength(JSON.stringify(body)) <= QUESTION_BOUNDS.bodyBytes) await post(port, '/api/hook/question', body)
```

- [ ] **Step 1: Write the failing tests**

`hookNotify.spec.ts` (each runs the real hook against `collect()`):

```ts
it('claude AskUserQuestion\'s PreToolUse posts its questions, masked, after the wait', async () => {
  // tool_input.questions: two questions, options { label, description }, header, multiSelect; one label holds a key
  // built at run time (fake('sk-', 'F4keKey0'.repeat(4)))
  // urls: ['/api/hook/wait', '/api/hook/question']; second body exactly
  //   { engine: 'claude', sessionId: 'sess-1', tmuxPane: '%4', runtimeHints: [...], callerPid?, questions: [{ question, options: [labels] }] }
  // no description, header or multiSelect; the key's label is 'Use [secret]'; no 6-character piece of the key in the body
  // stdout '' (the engine reads no decision)
})
it('folds whitespace and sends nothing with a control character', async () => { /* '\n'/'\t' folded; '\u001b' -> only the wait */ })
it.each([/* 5 questions, 9 options, a 2,001-unit question, a 201-unit label, a label not a string, no questions */])(
  'sends only the wait when AskUserQuestion\'s input passes a bound: %s', async () => { /* urls ['/api/hook/wait'] */ })
it('codex request_user_input and claude PermissionRequest send no question', async () => { /* only the wait */ })
```

The existing cases at :4362-4369 (a wait with `tool_input: { command }`) and :4394-4402 stay as they are and green.

`hookNotify.question.spec.ts` (reads `hook/notify.mjs`, takes the block between its markers, `runInNewContext(block +
';({ maskSecrets, askedQuestions, QUESTION_BOUNDS })', { Buffer })`):

```ts
it('keeps its bounds equal to the route\'s', () => expect(block.QUESTION_BOUNDS).toEqual(HOOK_QUESTION_BOUNDS))
it('masks every text as the daemon does', () => {
  // a table, one case per rule of lib/secretMask.ts (each SHAPES entry, AUTH_TOKEN with and without a scheme, a short
  // token kept, URL_PASSWORD, AWS_SECRET alone and in a path, TOKENS random and a long name, an integrity string), fake
  // keys joined at run time, plus 500 strings from a seeded generator mixing words, separators and token-like runs:
  for (const text of corpus) expect(block.maskSecrets(text)).toEqual(maskSecrets(text))
})
it('shapes a question as the screen\'s mask shapes a whole dialog', () => {
  // for calls of one and of two questions, with labels that read alike only once masked, and a question the mask changes:
  // expected = maskPaneView({ kind: 'question', question, rows: labels as rows 1..k, multi: false, typeRow: null }, capture, place)
  // where capture is a rule holding none of the words (so no run counts as cut at the pane's edge), place = n >= 2 ? i + 1 : null
  // block.askedQuestions({ questions }) equals [{ question: expected.question, options: expected.rows' labels }]
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd cli && npx vitest run src/hookNotify.question.spec.ts src/hookNotify.spec.ts -t "AskUserQuestion|question|bound"`
Expected: FAIL, no block between the markers; one request where two are expected.

- [ ] **Step 3: Implement** the block and the post as above.

- [ ] **Step 4: Run them and see them pass, the whole hook spec with them**

Run: `cd cli && npx vitest run src/hookNotify.spec.ts src/hookNotify.question.spec.ts src/lib/secretMask.spec.ts src/lib/paneQuestionMask.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (red, then code): `feat(hook): send AskUserQuestion's questions, masked and bounded, after the wait (#4874)`.

---

### Task 6: end to end (after the rebase onto a main with #4872)

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`: two Claude Code directives beside `!ask` (:2022) and their drawing in
  `drawDialog` (:1240); add them to the directive list in the header comment (:36-60).
- Modify: `cli/e2e/questions-edges.e2e.ts`: two cases.

**Interfaces:**
- Consumes: the whole feature (Tasks 1-5) and #4872's reader, which reads a cut Claude Code dialog as `partial`.

`!askcut`: asks one AskUserQuestion of four options (`REGION` and its labels, each with a description) through
`askQuestion` (:1743), so the real hook gets the whole question, then draws the dialog cut as #4872's cut fixtures show a
Claude Code dialog whose top is out of the pane (rows 3-4 with their descriptions, `5. Type something.`, the rule,
`6. Chat about this`, the footer; no tab bar, no question, no rows 1-2). Digits 1-4 pick an option (1 and 2 too, though
not drawn, as Claude Code takes them), 5 the free-text row, Esc cancels; it answers `you chose <label>`.
`!askcutother`: the same drawing, but its hook is told a question whose option 3 is another label.

This task changes no product code (Tasks 1-5 did): it is one commit, the fake's directives and the two cases together.
Its proof is the pass below on the rebased head, and the first case failing when `drive`'s join (Task 2) is stubbed out
locally (not committed).

- [ ] **Step 1: Write the two cases**

```ts
it('claude: a question cut off on screen reaches the window whole, and an option scrolled off is answered by its number', async () => {
  // commander_question for the agent: q === REGION, options === the four labels; answer { [REGION]: 'us-east-1' }
  // question_response_result has no error; question-keys-claude ends with '1'; the pane shows 'you chose us-east-1'
})
it('claude: a cut dialog whose rows are not its hook question\'s is not announced', async () => {
  // until the daemon log says 'cut dialog not announced · no hook question matches'; no commander_question for the
  // agent among the frames received by then; Escape cancels and the turn ends
})
```

- [ ] **Step 2: Implement** the two directives.

- [ ] **Step 3: Run them and see them pass**

Run: `cd cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/questions-edges.e2e.ts`
Expected: PASS, the file's other cases too.

- [ ] **Step 4: Commit** (one commit): `test(e2e): a cut Claude Code question answered from the window (#4874)`.

---

## Readers of the announced question

The joined question goes out through the same `announce` (`questionController.ts` `QuestionWatcher.announce`) and the
same `onQuestion` (`core/questions.ts:100-150`) as a whole one: `commander_question` with `{ requestId, questions: [one
{ key, q, options, multi, canText? }], notification }`, then `commander_question_close` and `commander_questions_open`
as today. What is new is only how long its texts may be (a question up to 2,000 units, labels up to 200, up to 8
options) and that they may hold `[secret]`.

Checked reader by reader (2026-12-08, at `a8f5d1536a`): none refuses or drops the shape, no reader reads `partial`,
and no frame cap on the way drops a question of 4-18 KB (USB cable frames carry a 239-byte summary and a question state
held under 6,500 bytes; the Wi-Fi device link takes 64 KiB; the relay takes 16 MiB from the CLI and only routes the
sealed frame; sealing has no cap). **No reader needs a change; no task is added for one.**

| Reader | What it does with the question | Verdict |
|---|---|---|
| `cli/src/localWsServer.ts:449-457`, `core/toolWatches.ts:43-49`, `core/api.ts:1502`, `agentClient/daemon.ts:54`, `services/hachi.ts:62-64`, `gateway/harnessWatch.ts:127-128`, `lib/e2ee/manager.ts:405-421` | replay, pass through, keep only `requestId`, or seal; no bound | no change |
| The USB dials: `services/devices.ts:3749-3776`, `cable/cableHost.ts:1936-1960`, `cable/questionInbox.ts:87-127`, `device/deviceFleet.ts:444-452` | answerable with 1-4 questions, 1-6 options and `[id, questions]` within 6,500 bytes; past that a summary row (239 bytes) that sends the person to the app | no change (limit below) |
| Round dial firmware, `devices/harness-device/firmware/main/ui/habitat/ui_habitat.c:5089-5118` | `key`, `q` and each label under 256 bytes of UTF-8, at most 6 options; past that "This question needs the desktop." | no change (limit below) |
| Pro and Max firmware, `devices/harness-pro/firmware/main/cable/pro_cable.c:830-841` | the ring's 239-byte summary only | no change |
| Wi-Fi device, `lib/autonomous-device/service.ts:577-591` | passes the questions on into `question.open`; no bound here | no change (its own screen's limits are the device's) |
| Desktop, `desktop/lib/state/pending_question.dart:75-108`, `app_state.dart:22077-22125` | first question, all options; one preview shows 6 options (`swarm_search_preview.dart:781-784`), others cut lines | no change |
| Mobile, `mobile/lib/state/pending_question.dart`, `app_state.dart:10812-10872`, `notify/system_notices.dart` | as the desktop; the notice body is its last paragraph, folded, 180 units (the hook folds whitespace, so one paragraph) | no change |
| Mobile terminal page, `mobile/lib/terminal/question_pane.dart`, `phone/terminal_page.dart:647-700` | reads its own terminal buffer, not the frame; offers no keys for a cut dialog, as today | no change |
| hn TUI, `tui/src/fleet.rs:431-445`, `app.rs:1879-1934` | first question, all options, one-line preview (the hook's text has no newline) | no change |
| Backend, web | no reader: the relay routes the sealed frame | no change |

**Limit (open question 5):** the dials answer a question only within their limits, the same as today for a long
one-line screen question: on the round dial a question or label of 256 bytes of UTF-8 or more, or 7-8 options, and on
any USB dial more than 6 options or about 6,500 bytes of words (`key` repeats `q`), show as a row that sends the person
to the app, which answers it. Hook questions are often longer than one screen line, so this happens more often. The plan
keeps it (the spec's whole question, the same frame); raising the dials' limits would be its own item (firmware and
`questionInbox.ts`).

## Verification

**Local gates** (`python3 scripts/local-checks.py --list` with every path above): `cli-core`, `npm run test:core` in
`cli/`, from a clean tree at the final commit; its output goes into the PR body before the final push.

**End to end, needed** (core rule 5: a person sees this). All run against isolated daemons (`cli/e2e/harness/daemon.ts`:
throwaway homes and data folders, a private tmux server, fake engines, `BACKEND_WS_URL` at a closed local port): no
backend, account, secret or real Claude Code, per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing).
- Task 6's two cases, `cli/e2e/questions-edges.e2e.ts`, locally on macOS:
  `cd cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/questions-edges.e2e.ts`. PR CI's `linux-e2e`
  runs this file (the PR modifies it), and also `hookWait.e2e.ts` and the dial app eval's tier B files, which
  `scripts/ci-plan.py` selects for `cli/src/hookServer.ts` and `cli/hook/notify.mjs` (`LINUX_E2E_HOOK_WAIT_PATHS`,
  `LINUX_E2E_APP_EVAL_PATHS`).
- The question flow every engine rides changed (the watcher's poll and the answer's drive): one run of the full
  **CLI end to end** workflow on the final head, by hand, as [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run)
  asks for user-facing CLI flows beyond the PR's own e2e files:
  `gh workflow run cli-e2e.yml --ref feat/4874-question-from-hook` (no inputs), then
  `gh run list --workflow cli-e2e.yml --branch feat/4874-question-from-hook --event workflow_dispatch --json databaseId,headSha,createdAt`
  and `gh run watch <id> --exit-status` in the background. A heavy workflow: one at a time across builders. The files
  that ride the question flow (`questions.e2e.ts`, `questions-edges.e2e.ts`, `questionsPhone.e2e.ts`,
  `engineQuestionControl.e2e.ts`, `hookStatus.e2e.ts`, `devicesProcess.e2e.ts`, `wifiDevice.e2e.ts`, `cloudAgents.e2e.ts`)
  must be green there.
- **Needs the user (optional, their own Claude Code login):** a real Claude Code in a pane too short for a four-option
  AskUserQuestion, on this branch's dev daemon kept apart (`ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`,
  `ADAPTER_COMPUTER_ID_FILE` and port of its own) and pointed at a local backend or none: the app here shows the whole
  question; option 1, scrolled off, picked in the app, is the one Claude Code gets. Screenshot for the PR. Not run by a
  tester.

**What PR CI does not run, by area:** the CLI coverage gate is above; the serial, PTY and shell specs, the guest's
harness, Desktop on macOS, the VS Code extension, Harness Device, the TUI, browser checks and OS images: none, the
branch touches none of their areas. Windows: no Windows-only code; the question post is the wait's own `post()`, whose
pipe route `hookNotify.spec.ts` covers ('hook notify posts over the daemon's pipe on Windows (W1)', :2681), so
`windows-e2e` is not needed (`scripts/ci-plan.py` does not select it for these paths).

**Numbers:** none needed. No listed hot path changes: the hook adds one local post per AskUserQuestion (the dialog is
drawn after its PreToolUse hook, within the hook's 4.5 s budget), and the join reads one list of at most 4 x 8 short
strings per 1.5 s poll while a cut dialog is open.

**PR body:** the red-then-green tests of Tasks 1-5, Task 6's end-to-end pass, the `test:core` receipt, the CLI end to end run link, platforms
macOS, Linux and Windows, the Review Focus line 4 known limit, and that the readers of `commander_question` needed no
change (the section above).
