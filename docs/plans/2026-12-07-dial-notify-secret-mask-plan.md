# Mask secrets before agent text reaches the dial: Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the permission asks of Claude Code and Codex and the AskUserQuestion forms of a Harness pane reach the dial
with every key masked as `[secret]`, while the pane's answer still goes back in the words the agent asked; the masker
learns Stripe's key shape.

**Architecture:** one pure masker (`cli/src/lib/secretMask.ts` `maskSecrets`, already on this branch) is called by each
producer before its own cut: `askedLine` in the hook's own process, and `QuestionInbox.set` and `paneAsked` in the
devices process. The inbox keeps two forms of a pane question: the masked one every dial frame reads, and the original
one the answer and a sibling dial get. The older `answer` path reads the dial's words against the masked reading of
each asked word. No core, firmware or frame change.

**Tech Stack:** TypeScript (Node 24), vitest. Run from `cli/`: `npx vitest run <spec>`; `npm run typecheck`.

**Spec:** `docs/plans/2026-12-07-dial-notify-secret-mask-design.md` (approved, with the coordinator's update of
2026-12-07). Read it beside this plan.

**Base:** `fix/dial-notify-secret-mask` at `fe3ea65184` (PR #4775, held). Producer 1 (`harness device notify`) is done
there; this plan adds producers 2 to 4 and the Stripe shape. Line numbers below are of that head.

## Global Constraints

- The mask word is `[secret]`; `maskSecrets(text) → { text, count }` is the only masker.
- Stripe's shape, exactly: `(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}`.
- Mask the whole text before any cut, never after: a key the cut would split is masked whole.
- Never refuse: a masked ask still rings and still answers.
- No change under `cli/src/core/`, nothing new in `cli/src/architecture.coreFiles.txt` (`questionInbox.ts` is reached
  from the core by type alone; `secretMask.ts` must stay out of the core's closure).
- No change to the dials' firmware or to any frame's fields.
- Asks print nothing: no stderr line from `harness device claude asked` or `codex asked` (a hook's output is the agent's).
- Only pane questions are masked in the inbox: an id that starts with `SHOWN_ONLY_PREFIX` (a notice card, an outside
  agent's wait) was masked by its producer before its cut and is kept in its own words.
- Fixtures: every fake secret with a vendor prefix (`sk-`, `sk_live_`/`rk_test_`, `ghp_`, `xox?-`, `AKIA`, `glpat-`,
  `AIza`, a JWT's `eyJ…`, a PEM header) is joined at run time by a `fake(...parts)` helper
  (`const fake = (...parts: string[]) => parts.join('')`, as `lib/secretMask.spec.ts` has), never whole on one source
  line: GitHub's push protection rejects a token-shaped literal.
- Fixtures never start with a top-level folder of the repository (`cli/…`, `docs/…`, `desktop/…`, …) in a quoted string:
  CI's `cross-read-scan` reads that as a file read.
- Comments say why (cli/AGENTS.md rule 7); commit messages follow the branch's style (`Dial asks: … (red)`,
  `Dial questions: …`).
- Platforms: macOS, Linux and Windows; every change is platform-free TypeScript.
- Not in this plan (spec, Details): the Codex ask dedupe stays on the masked line, no task; producers 5 to 10 are the
  remainder item.

## Review Focus

1. **The same pane question id asked again with only a key changed.** Its masked form is unchanged, but the answer must
   go back in the new words: a new entry, a new token. Task 3 tests it.
2. **A pane question too large to answer from the dial.** Its summary is cut from the masked words (a key across the
   239-byte cut is masked whole), and that summary is its only form: what a sibling dial is handed holds no key either.
   Task 3 tests it.
3. **A shown-only question** (a notice card, an outside agent's wait) holding a token-shaped word is never masked again
   in the inbox, or its drawer row and its question would read apart. Task 3 tests it.
4. **Two questions or options that mask to the same words.** The reviewed path answers by position, each under its own
   original key; the older `answer` path refuses. Tasks 3 and 4 test it.
5. **An original form past 6500 bytes whose masked form would fit** (a PEM key pasted in an option): kept as its
   summary, as today, so the inbox never holds more than 6500 bytes a question. Task 3 tests it (green before the change:
   it guards the bound).

## Files and order

| Task | What | Files | Depends on | Effort |
|---|---|---|---|---|
| 1 | Stripe shape | `cli/src/lib/secretMask.ts`, `cli/src/lib/secretMask.spec.ts`, `docs/cli.md` | none | medium |
| 2 | Ask lines masked before their cut | `cli/src/deviceClaude/asked.ts`, `cli/src/deviceClaude/asked.spec.ts`, `cli/src/deviceClaude/codexAsked.spec.ts` | none | high |
| 3 | The inbox keeps both forms | `cli/src/cable/questionInbox.ts`, `cli/src/cable/questionInbox.spec.ts`, `cli/src/cable/cableSession.ts`, `cli/src/cable/cableSession.spec.ts` | none | xhigh |
| 4 | The older answer path reads masked words back | `cli/src/cable/cableSession.ts`, `cli/src/cable/cableSession.spec.ts` | 3 | high |
| 5 | A sibling dial is handed the original words | `cli/src/cable/cableFleet.ts`, `cli/src/cable/cableFleet.spec.ts` | 3 | high |
| 6 | The pane question's Needs row is masked | `cli/src/services/devices.ts`, `cli/src/services/devices.spec.ts` | 3 | high |

Tasks 1, 2 and 3 start at once. After 3, tasks 4, 5 and 6 run in parallel (they share no file). Longest chain: 2.

---

### Task 1: Stripe key shape

**Files:** modify `cli/src/lib/secretMask.ts` (`SHAPES`, `:15-25`), `cli/src/lib/secretMask.spec.ts`, `docs/cli.md`
(line 33, the shape list in `harness device notify`'s row).

**Interfaces:** none new; `maskSecrets` gains one shape.

- [ ] **Step 1: Write the failing tests** in `secretMask.spec.ts` (fixtures by `fake`, 24 characters after the prefix
  as `'F4ke'.repeat(6)`):
  - `masks %s` table, each `{ text, count: 1 }`: `a Stripe secret key` (`sk_` `live_`) → `[secret]`; `a Stripe test key`
    (`sk_` `test_`) → `[secret]`; `a Stripe restricted key` (`rk_` `live_`) → `[secret]`; `a Stripe restricted test key`
    (`rk_` `test_`) → `[secret]`; `a Stripe key after _` (`KEY_sk_` `live_` …) → `KEY_[secret]`.
  - `leaves %s` table: `ordinary sk_ and rk_ words`:
    `'sk_live_mode rk_test_helpers sk_test_fixture_for_payments_in_staging task_live_updates_for_every_customer_account sk_live_abc123'`.
- [ ] **Step 2: Run** `npx vitest run src/lib/secretMask.spec.ts`. Expected: FAIL, the five Stripe cases with
  `count: 0` (the repeated tail is not random enough for the token rule).
- [ ] **Step 3: Commit the red test** (`Dial notify: test that a Stripe secret or restricted key is masked (red)`).
- [ ] **Step 4: Implement**: add the exact shape to `SHAPES`; one line in the comment above it on why (Stripe's secret
  and restricted keys; a publishable `pk_` key is not secret). In `docs/cli.md` the list reads "an OpenAI, Anthropic,
  GitHub, Slack, Stripe, AWS, GitLab or Google key".
- [ ] **Step 5: Run** `npx vitest run src/lib/secretMask.spec.ts src/devices/notice.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** the shape and the docs line.

### Task 2: Ask lines masked before their cut

**Files:** modify `cli/src/deviceClaude/asked.ts` (`askedLine` `:105-108`, the file's header comment),
`cli/src/deviceClaude/asked.spec.ts`, `cli/src/deviceClaude/codexAsked.spec.ts`. `codexAsked.ts` is not changed: every
Codex line goes through `askedLine`.

**Interfaces:** `askedLine(shown: string, tool: string): string` keeps its signature; it becomes
`cutBytes(oneLine(maskSecrets(shown).text) || oneLine(tool), MAX_SUMMARY_BYTES)`: the mask runs on the raw `shown`,
before `oneLine` and the 200-byte cut. Nothing is printed.

- [ ] **Step 1: Write the failing tests.** Fixtures: `KEY = fake('sk-', 'F4keKey0'.repeat(4))`,
  `LONG_KEY = fake('sk-', 'F4keKey0'.repeat(5))`.
  - `asked.spec.ts`, `askedSummary`, a new `it.each('masks a key in %s')`:
    - Bash `curl -H "Authorization: Bearer F4keT0kenF4keT0ken" https://api.example.dev/v1` →
      `curl -H "Authorization: Bearer [secret]" https://api.example.dev/v1`;
    - Bash `` `export OPENAI_API_KEY=${KEY} && npm test` `` → `export OPENAI_API_KEY=[secret] && npm test`;
    - Bash whose first line opens a PEM key:
      `fake("echo '-----BEGIN OPENSSH ", "PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH ", "PRIVATE KEY-----'")`
      → `echo '[secret]` (`askedSummary` keeps the BEGIN line alone, and the shape runs to the text's end);
    - AskUserQuestion `{ questions: [{ question: \`Rotate ${KEY} now?\`, header: 'Key' }] }` → `Rotate [secret] now?`;
    - Edit `{ file_path: \`/tmp/${KEY}.json\` }` → `/tmp/[secret].json`.
  - `asked.spec.ts`: `it('masks a key the 200-byte cut would split, whole')`:
    `askedSummary('Bash', { command: \`echo ${'a'.repeat(180)} ${LONG_KEY}\` })` is `` `echo ${'a'.repeat(180)} [secret]` ``
    (the key spans bytes 186 to 229).
  - `asked.spec.ts`, `runAsked`: `it('sends a key in the command as [secret], never the key, and prints nothing')`:
    `hookInput({ tool_input: { command: \`export OPENAI_API_KEY=${KEY} && npm test\` } })` through `recording()`; the body's
    `summary` is `export OPENAI_API_KEY=[secret] && npm test`, `JSON.stringify(bodies)` does not contain `KEY`, and a
    `vi.spyOn(process.stderr, 'write')` was not called.
  - `codexAsked.spec.ts`, `codexAskedSummary`: the same Bearer and `export` Bash lines; `request_user_input`
    `{ questions: [{ id: 'q1', header: 'Key', question: \`Rotate ${KEY} now?\`, options: [{ label: 'Yes', description: 'Now' }] }] }`
    → `Rotate [secret] now?`; and `it('masks a key the 200-byte cut would split, whole')` with a `request_user_input`
    question `` `Use ${'a'.repeat(180)} ${LONG_KEY}` `` → `` `Use ${'a'.repeat(180)} [secret]` ``.
  - `codexAsked.spec.ts`, `runCodexAsked`: a Plan-mode `request_user_input` (the `QUESTION` input with the question
    above, `codexHome([PLAN_LINE])`) posts `summary: 'Rotate [secret] now?'`, and the bodies' JSON does not contain `KEY`.
- [ ] **Step 2: Run** `npx vitest run src/deviceClaude/asked.spec.ts src/deviceClaude/codexAsked.spec.ts`. Expected:
  FAIL, each summary holding `sk-` or `BEGIN`, the cut one ending in a piece of the key.
- [ ] **Step 3: Commit the red tests** (`Dial asks: test that a key in an ask's line is masked before its cut (red)`).
- [ ] **Step 4: Implement** `askedLine` as above (import `maskSecrets` from `../lib/secretMask.js`). The header comment's
  "What leaves this process" paragraph gains why: the summary is masked before its cut, so a key the cut would split
  is masked whole, and nothing is printed, as a hook's output is the agent's.
- [ ] **Step 5: Run** the same command. Expected: PASS, the existing summary tables unchanged.
- [ ] **Step 6: Commit.**

### Task 3: The inbox keeps both forms

**Files:** modify `cli/src/cable/questionInbox.ts`, `cli/src/cable/questionInbox.spec.ts`, `cli/src/cable/cableSession.ts`
(only the `SHOWN_ONLY_PREFIX` move, `:50-52`), `cli/src/cable/cableSession.spec.ts`.

**Interfaces — Produces:**

```ts
// questionInbox.ts
export const SHOWN_ONLY_PREFIX = 'shown:'   // moved from cableSession.ts with its doc comment
open(): Array<{ agentId: string; id: string; questions: ReviewQuestion[]; original: ReviewQuestion[]; held?: true }>
```

`cableSession.ts` imports `SHOWN_ONLY_PREFIX` from `./questionInbox.js` and re-exports it
(`export { SHOWN_ONLY_PREFIX }`), so `noticeFile.ts` and the specs keep their import. `questions` (in `read`, `open`,
every frame) is the shown form; `original` is the words the agent asked, which `submit` sends and Task 5 hands a sibling
dial. The entry's existing `asked?: boolean` keeps its meaning; the new field is `original`.

`set(agentId, id, raw, held)`, in order:
1. `original` is today's `reviewable` (the raw questions copied, when `valid`).
2. For a pane question (an id that does not start with `SHOWN_ONLY_PREFIX`), the shown form is `original` with each
   `key`, `q` and option replaced by `maskSecrets(…).text`; for a shown-only id it is `original`.
3. `whole` holds when there is an `original` and both `[id, original]` and `[id, shown]` are at most 6500 bytes of JSON.
4. Otherwise the entry is its summary: `summaryOnly` reads the first `q` of `raw`, masks it (pane questions only), then
   cuts it with `noticeSummary`. A summary has one form: its `original` is the same masked summary.
5. The 6500-byte signature bound stays on `[id, shown]` as today. An entry is kept (same token) only when its signature
   and its `original`'s JSON are both unchanged; both forms are frozen.

`submit` checks and picks the masks against `entry.original` and sends `questions: entry.original`; `answers`,
`selections` and `freeTextKeys` are keyed by the original keys, and a draft's text is sent as typed. `read`, `canSpeak`,
`draft`, `asked()` (the raw JSON for the older path) are unchanged. `resendQuestions` (`cableSession.ts:3534`) and the
drawer (`replaceNotifications`, `:4064`) read `questions[0].q` of `open()`/`owedQuestions()`: the shown form, no change.

- [ ] **Step 1: Write the failing tests.** Fixtures: `KEY = fake('sk-', 'F4keKey0'.repeat(4))`,
  `KEY2 = fake('sk-', 'S3condK3y'.repeat(3))`, a question
  `Q = [{ key: \`k ${KEY}\`, q: \`Use ${KEY}?\`, options: [\`use ${KEY}\`, 'skip'], multi: false }]` and its masked form
  `M = [{ key: 'k [secret]', q: 'Use [secret]?', options: ['use [secret]', 'skip'], multi: false }]`; each of the two
  spec files defines its own `fake` and these fixtures.
  - `questionInbox.spec.ts`, `describe('a pane question holding a key')`:
    - `it('is read and opened masked, and opened in its original words too')`: `read().questions` equals `M`;
      `open()` equals `[{ agentId: 'a', id: 'q', questions: M, original: Q }]`.
    - `it('a reviewed answer goes back in the original words')`: `submit(token, [1])`; `send` gets `questions: Q`,
      `answers: { [\`k ${KEY}\`]: \`use ${KEY}\` }`, `selections: { [\`k ${KEY}\`]: [\`use ${KEY}\`] }`.
    - `it('a spoken draft is sent as typed, under the original key')`: `Q` with `canText: true`; a draft `'my words'`
      submitted (`[0]`, its draft id) sends `answers: { [\`k ${KEY}\`]: 'my words' }`, `freeTextKeys: [\`k ${KEY}\`]`.
    - `it('two questions whose keys mask the same are answered by position, each under its own key')`: keys `KEY` and
      `KEY2`, options `['a', 'b']` each; both read `[secret]`; `submit([1, 2])` sends `selections: { [KEY]: ['a'], [KEY2]: ['b'] }`.
    - `it('the same id asked again with another key is a new entry, answered in the new words')`: `set` `Q`, then the
      same id with `KEY2` in place of `KEY`: a new token, the same `read().questions`, and `submit([1])` sends
      `` `use ${KEY2}` ``; setting it a third time unchanged keeps that token.
    - `it('a question too large is the summary of its masked words, with no key in either form')`:
      `q: \`${'x '.repeat(110)}${LONG_KEY} ${'y'.repeat(7000)}\`` (the key across the 239-byte cut,
      `LONG_KEY = fake('sk-', 'F4keKey0'.repeat(5))`): `read().questions[0].q` contains `[secret]`;
      `JSON.stringify(inbox.open())` does not contain `sk-`; `open()[0].original` equals `open()[0].questions`.
    - `it('a question past the bound as asked is its summary, though it would fit masked')`: an option
      `fake('-----BEGIN ', 'PRIVATE KEY-----\n', 'F4ke'.repeat(1750), '\n-----END ', 'PRIVATE KEY-----')` beside `'skip'`,
      `q: 'Use this key?'`: `read().questions` is `summaryOnly('Use this key?')` and `submit` is refused. (Green before
      the change: it guards the bound once two forms are checked.)
    - `it('a shown-only question is kept in its own words')`: `` set('a', `${SHOWN_ONLY_PREFIX}n1`, [{ key: 'notice', q: TOKEN, options: ['In Terminal'], multi: false }]) ``
      with `TOKEN = 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA'`: `read().questions[0].q` is `TOKEN`. (Green before: it guards the
      shown-only rule.)
    - Existing `open()` expectations (`:114`, `:214`) gain `original`, equal to their `questions`.
  - `cableSession.spec.ts`, `describe('a pane question holding a key')`, with an `asked()` helper as the half-emoji
    block's (`:473`: hello, wait for `agents.end`, `session.question('a1', 'q1', Q)`):
    - `it('is shown masked in its frame, its read and its drawer row, and no frame holds the key')`: the `question`
      frame's `questions[0].q` is `Use [secret]?`; `question.read` answers `question.state` with `questions: M`;
      `session.replaceNotifications([])` sends a `notif.replace` whose `a1` row has `summary: 'Use [secret]?'`,
      `question: true`; `JSON.stringify(port.sent)` does not contain `KEY`.
    - `it('is given again masked to a dial that lost it')`: a second `hello` (a greeting: the dial lost its RAM) is
      followed by a `question` frame for `a1` whose `q` is `Use [secret]?` (`resendQuestions`).
    - `it('a reviewed answer picking the option holding the key reaches the host in the original words')`: through
      `question.read` and `answer.reviewed` with `choices: [1]`, `answerReviewed` is called with
      `expect.objectContaining({ questions: Q, selections: { [\`k ${KEY}\`]: [\`use ${KEY}\`] } })`.
- [ ] **Step 2: Run** `npx vitest run src/cable/questionInbox.spec.ts src/cable/cableSession.spec.ts`. Expected: FAIL:
  reads and frames hold the key, `open()` has no `original`, the summary holds a piece of the key, the re-asked id keeps
  its token.
- [ ] **Step 3: Commit the red tests** (`Dial questions: test that a pane question is shown masked and answered in its
  original words (red)`).
- [ ] **Step 4: Implement** `set`, `open` and `submit` per the rules above, and move `SHOWN_ONLY_PREFIX`. The class
  comment says why there are two forms (the dial sees keys masked; the pane matches its answer against the words it
  asked; a sibling dial masks again from the original).
- [ ] **Step 5: Run** the same command, then `npx vitest run src/cable/noticeFile.spec.ts src/architecture.spec.ts`.
  Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 4: The older answer path reads masked words back

**Files:** modify `cli/src/cable/cableSession.ts` (`dialReads` `:263-265`, `asAsked`'s comment `:267-271`),
`cli/src/cable/cableSession.spec.ts`.

**Interfaces:** `dialReads(text)` (one caller, `asAsked`) becomes the text as the dial reads it now:
`JSON.parse(dialJson(maskSecrets(text).text))`. `asAsked` is otherwise unchanged: a key or option is put back in its
original words, two that read the same once masked are refused (`null`), and words the person typed stay as typed.

- [ ] **Step 1: Write the failing tests** in `cableSession.spec.ts`,
  `describe('an answer to a pane question holding a key, which the dial read masked')`, its `asked()` helper as in
  Task 3, with `Q`, `KEY`, `KEY2` as there:
  - `it('reaches the host in the original words')`: `answer` with `answers: { 'k [secret]': 'use [secret]' }` →
    `host.answer('a1', 'q1', { [\`k ${KEY}\`]: \`use ${KEY}\` })`.
  - `it('reaches the host in the original words when several options are chosen')`: `multi: true`, options
    `` [`a ${KEY}`, 'b', 'c'] ``, `answers: { k: 'a [secret], b' }` → `{ k: \`a ${KEY}, b\` }`.
  - `it.each` `'is refused when two %s read the same once masked'`: options `` [`use ${KEY}`, `use ${KEY2}`] `` with
    `{ k: 'use [secret]' }`, and two questions keyed `KEY` and `KEY2` with `{ '[secret]': 'a' }`: a `toast` frame,
    `host.answer` not called.
- [ ] **Step 2: Run** `npx vitest run src/cable/cableSession.spec.ts -t 'which the dial read masked'`. Expected: FAIL:
  the host gets `use [secret]` as typed words, and the refused cases reach the host.
- [ ] **Step 3: Commit the red tests** (`Dial questions: test that an answer in masked words goes back in the original
  words (red)`).
- [ ] **Step 4: Implement** `dialReads` as above; its comment and `asAsked`'s say the dial reads keys masked now.
- [ ] **Step 5: Run** `npx vitest run src/cable/cableSession.spec.ts`. Expected: PASS, the half-emoji block included.
- [ ] **Step 6: Commit.**

### Task 5: A sibling dial is handed the original words

**Files:** modify `cli/src/cable/cableFleet.ts` (`:298-300`), `cli/src/cable/cableFleet.spec.ts`.

**Interfaces — Consumes:** `open()`'s `original` (Task 3). The fleet hands `open.original` to the new dial's `hold` and
`question`; that dial's own `set` masks it again, so its frames hold no key and its answers go back in the original
words.

- [ ] **Step 1: Write the failing test** in `cableFleet.spec.ts`, `describe('a dial plugged in beside one already attached')`
  (`:632`): `it('is handed a pane question holding a key: no frame to it holds the key, and its answer goes back in the original words')`.
  This file defines its own `fake`, `KEY` and `Q` as Task 3 does.
  `firstAlone()`; `f.host.answerReviewed = vi.fn(async () => ({ ok: true as const }))` (the fleet's host proxy reads it
  at each call); `f.fleet.question('a', 'q1', Q)`; `plugSecond(f)`; on `f.ports[1]`, `question.read` then `answer.reviewed` with the
  token and `choices: [1]`. Expected: `answerReviewed` called with `selections: { [\`k ${KEY}\`]: [\`use ${KEY}\`] }`
  and `questions: Q`; `JSON.stringify(f.ports[1].sent)` does not contain `KEY`.
- [ ] **Step 2: Run** `npx vitest run src/cable/cableFleet.spec.ts`. Expected: FAIL: the second dial answers
  `use [secret]` (it was handed the masked form).
- [ ] **Step 3: Commit the red test** (`Dial questions: test that a dial plugged in beside answers a pane question in
  its original words (red)`).
- [ ] **Step 4: Implement**: pass `open.original` in both branches; the comment above says why.
- [ ] **Step 5: Run** the same command. Expected: PASS, the block's other tests unchanged.
- [ ] **Step 6: Commit.**

### Task 6: The pane question's Needs row is masked

**Files:** modify `cli/src/services/devices.ts` (`paneAsked` `:3649-3654`), `cli/src/services/devices.spec.ts`.

**Interfaces — Consumes:** the masked `question` frame (Task 3). `paneAsked` builds the row from
`noticeSummary(maskSecrets(q).text)` for a string `q` (else `'Needs your answer'`, as today), so the row and the
question read the same words.

- [ ] **Step 1: Write the failing test** beside `:11607` (`a pane's question is a row with no button…`):
  `it('a pane question holding a key: its row, its Needs item and its frame read the same masked words')`, with this
  file's own `fake` and `KEY = fake('sk-', 'F4keKey0'.repeat(4))`. With
  `port.card(question('r1', [{ key: 'k', q: \`Use ${KEY}?\`, options: ['Yes', 'No'] }]))`: `rows()`
  texts are `['Use [secret]?']`; on `plugged([ROUND, NEEDS], …)` each dial's `question` frame has `q: 'Use [secret]?'`
  and the `needs` frame's item has `text: 'Use [secret]?'`; no frame heard holds `KEY`.
- [ ] **Step 2: Run** `npx vitest run src/services/devices.spec.ts -t 'holding a key'`. Expected: FAIL: the row's text
  holds the key.
- [ ] **Step 3: Commit the red test** (`Dial questions: test that a pane question's Needs row is masked (red)`).
- [ ] **Step 4: Implement** as above; the comment says the row is masked as the inbox masks the question
  (cable/questionInbox.ts), so the two read the same.
- [ ] **Step 5: Run** the same command. Expected: PASS.
- [ ] **Step 6: Commit.**

---

## Verification

**1. Local, by a tester, at the final head** (macOS or Linux; on the Mac, ask the PM for the slot first: no big suite
during a dial eval). From `cli/`:
- `npm run typecheck` → exit 0.
- `npx vitest run src/lib/secretMask.spec.ts src/devices/notice.spec.ts src/deviceClaude/asked.spec.ts
  src/deviceClaude/codexAsked.spec.ts src/cable/questionInbox.spec.ts src/cable/cableSession.spec.ts
  src/cable/cableFleet.spec.ts src/cable/noticeFile.spec.ts src/services/devices.spec.ts src/architecture.spec.ts`
  → all pass; `architecture.spec.ts` proves the core's closure and `architecture.coreFiles.txt` unchanged.
- `npm run test:core` → exit 0, `src/services/devices.ts` at 100%. This is the gate
  `python3 scripts/local-checks.py --list` names for these paths (`cli-core`); PR CI does not run it.
- Then, from a clean tree at the repository root, `python3 scripts/local-checks.py --run` and paste its fence into the
  PR body before the push that marks it ready.

**2. On GitHub:** the pull request's own CI runs the CLI suites, `cross-read-scan`, and `windows-e2e` (x64) for the
`cli/src/cable/` changes; nothing to start by hand.

**3. End to end: none.** Every changed behavior is a pure transform at the layer that owns it: the hook's summary
function, the inbox, the cable session's frames and answer reading, the fleet's hand-off and the devices' Needs row,
each driven in its spec through the real classes with fake dials and ports. No flow, frame, process, route or platform
path is new: the dial e2e suites (`devicesProcess`, the dial hosts) carry the same frames with masked words. No check
needs a person's login or eye.
