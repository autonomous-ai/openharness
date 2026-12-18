# Thirteen more Codex wait-like screens (#5653) Implementation Plan

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3, task by task, one worktree per task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** each of the thirteen Codex sources #5623 left either rings through a reading Harness has (the plan prompt as
a `permission`, the two safety stops as one new dialog kind `safety`), or has a not-a-wait ledger entry with its
reason; and the Luna Reserve upsell, a false ring today, offers the dial nothing.

**Architecture:** real Codex 0.178.0 captures (and from-source files where no fake reaches) feed the readers in
`cli/src/engines/codex/screen.ts`: the safety stops in `takeover()`, the upsell's suppression in `questionPane()`. The
kind `safety` joins every list #5623 added `daemon`, `sandbox` and `verify` to. The gate's ledger
(`engines/waitingScreens/codex.ts`) maps the ten checked ids. The stub gains a test-only raw-event step so a real
0.178.0 can draw the safety stops.

**Tech Stack:** TypeScript (Node 24.22.3), vitest, tmux, `@openai/codex@0.178.0` from npm (captures only), Flutter
3.47.2 (one map entry and its test), the backend's vitest (one counter list).

**Spec:** [docs/plans/2026-12-18-codex-more-waits-design.md](2026-12-18-codex-more-waits-design.md). Read it whole
before any task. The model followed: [#5623's plan](2026-12-17-codex-waiting-screens-plan.md) and what #5623 built
(`git show a9763e482e`): the code is the truth where the two differ.

## Global Constraints

- **Kinds.** One new kind, `safety`: line `Review the safety stop?`, hold `safety_open`, hold text
  `${name} stopped on a safety check. Answer it in its terminal, then send the message again.`, measure
  `dial_needs_dialog_safety` (the kind alone, no content). It covers safety recourse and both misalignment forms. The
  plan prompt stays `permission` with all three rows on the dial. Everything else in the spec's table is not a wait.
- **The core.** Nothing under `cli/src/core/`, no line in `cli/src/architecture.coreFiles.txt`, no new mechanism. The
  kind is added to the existing lists in `engines/kit/screen.ts` and `lib/messageHolds.ts` only, which needs no core
  review. No change to `engines/kit/pane.ts`, `engines/kit/questionPane.ts` or `lib/dialogEnd.ts`: Codex's readers
  live in `engines/codex/`. No new spec file that imports a core-listed file, so `architecture.coreSpecs.txt` does not
  move; if `npm run test:core` says it is out of date, stop and report. The PR body says: "Core review: not needed:
  a kind added to existing lists in kit/screen.ts and messageHolds.ts; nothing under cli/src/core/, no
  coreFiles line, no new mechanism."
- **Reader rules (#5623) hold.** A screen needs two of its own lines below the last composer row, one among the last
  four non-blank lines; a generic row counts only as an adjacent pair (`rows()`); nothing reads under an approval's or
  a question's footer (`asked`); nothing reads over a live composer. Each screen has its own line list: the recourse's
  and the misalignment's lines are never one list, so a line of one with a line of the other is no screen.
- **The stub's raw-event step is test-only:** `cli/evals/dial-skill/lib/codexStub.ts` and its spec, never product
  code.
- **Captures:** the Mac Studio only. `npm install --prefix "<scratch>/codex-0.178.0" @openai/codex@0.178.0` into a
  throwaway folder under the scratchpad; a fresh throwaway `HOME` and `CODEX_HOME` under it per run; the stub on
  127.0.0.1 with a fake key by env (or its fake ChatGPT login, `dummyLogin`); fakes only, never a real account,
  credentials, a production backend or the person's apps. A private tmux server (`tmux -L <name>`) styled as a Harness
  pane, Codex launched as Harness launches it (#5623's README: `codex --no-daemon -c tui.fullscreen_transcript=false`),
  captured with `tmux capture-pane -p -e -J -S -100`, sizes **100x30, 80x24, 60x20**. Each screen left with Esc or
  Ctrl-C, never answered. The tmux server killed by its exact pid (`#{pid}`); the stub stopped; at the end the install
  folder and every home removed by exact path (`rm -rf "${CAP_HOME:?}"`, `rm -rf "${CODEX_PREFIX:?}"`).
- **Fixtures** in `cli/src/engines/codex/__fixtures__/`: `<screen>-0.178.0-<cols>x<rows>.txt` and
  `<screen>-0.178.0-from-source.txt`, a from-source file laid out on a 0.178.0 frame as #5623's are. The redaction
  spec (`engines/codex/fixtureRedaction.spec.ts`) passes on every file. No personal path, home, hostname, key or
  email in any file: write `<wt>`, `<scratch>`, `<node>`, `<tmp>`, `<home>`.
- **Version.** `NEWEST_VERIFIED_CODEX` stays 0.178.0. No hook-hash check, no Codex hook trust run.
- **Shell.** Work in `<wt>`, the task's worktree; every command names it or `cd`s into it. If `node` is not on PATH:
  `PATH=<node>/bin:$PATH`. `node_modules` per docs/joining/roles.md (clone when the lockfile matches). Flutter:
  `env -u TMUX <flutter>/bin/flutter test …` from `desktop/`. No fixed sleeps. End only processes you started, by
  pid.
- **Copy.** `docs/naming-system.md`. Vendor names intact (Codex, Daybreak, Luna Reserve). Comments say why, citing
  the vendor file at `rust-v0.178.0`.
- **Hot path.** `screen.inspect` runs on every poll: Tasks 5 and 7 record its median (3 interleaved runs) on
  `codex-0.178.0-idle-100x30.txt`, `-draft-100x30.txt`, `-approval-100x30.txt` and
  `rate-limit-nudge-0.178.0-100x30.txt`,
  before and after, in the commit message.
- **Commits.** Every commit ends with the `Harness-Agent` trailer the builder's brief names. Never push.

## Decisions this plan makes (spec: "Left to the builder", and what it leaves unsaid)

1. **Fixture names.** Captures: `plan-implementation-0.178.0-<size>`, `safety-recourse-0.178.0-<size>` (cyber,
   feedback on, no Daybreak row), `misalignment-stopped-0.178.0-<size>`, `misalignment-paused-0.178.0-<size>` (the
   findings form). From source: `safety-recourse-daybreak-0.178.0-from-source.txt` (the Daybreak row needs an eligible
   account), `luna-reserve-upsell-0.178.0-from-source.txt`. A capture screen not reached falls back to
   `<screen>-0.178.0-from-source.txt`; the README and the PR name each.
2. **The stub step** is `{ events: readonly StreamEvent[] }`: each event streamed as given, in order, nothing added.
3. **Safety recourse anchors:** its title by the start that fits a 40-column pane, `You can choose a rewrite to start`;
   its own rows `Enable Daybreak` and `Give feedback`; and its shape: the title (and its wrap), then only numbered rows
   (and their wraps), then the picker footer `enter select · esc back` as the last non-blank line. Either the shape or
   any two own lines reads it.
4. **Misalignment anchors:** `Chat stopped as a precaution` / `Chat paused as a precaution`; the body's start
   `We couldn’t confirm the agent was` (a curly apostrophe, as drawn); rows `Agent command center`,
   `Resume another chat`, `Review findings`; `New chat` only beside `Agent command center` (a generic row). The review
   confirmation the person opens from `Review findings` (`Acknowledge findings and continue` / `Back`) is not in the
   spec's list and is not read: person-opened, noted in the README.
5. **The composer placeholder.** Codex draws a disabled composer's `›` dim, not bold (`bottom_pane/chat_composer.rs`,
   `set_input_enabled`), so `composerState` reads `absent`: a message is held as `prompt_hidden`, never typed into a
   composer Codex refuses, and the placeholder rings nothing. Pinned, no code change expected.
6. **The upsell** is recognized in `questionPane()` by any two of Codex's own lines below the last composer row, one
   among the last four: the row `Continue with Luna Reserve`, a footer ending `to continue working`, the title
   `Usage limit reached`, the description's start `Your included usage is exhausted.`. Then no question. The Luna form
   still holds a message as `menu_open` (the kit reads its `Press enter to confirm`: a digit would pick a purchase).
7. **The ledger:** `select:bottom_pane/actionable_banner.rs` is in both the workspace-owner nudge's sources and the
   upsell's own entry: both go through its `From<ActionableBanner> for SelectionViewParams`, as `rate_limits.rs` is in
   two entries today. Entry ids in Task 9.
8. **The dial e2e** (`!safety`): the spec's linux-e2e evidence needs a case: the safety stop is drawn after a *failed*
   turn, which has no Stop hook, a path no e2e covers.

## Review Focus

1. **A turn that fails on a safety policy** (no Stop hook, `task_complete` carrying its error). Expected: the pane is
   read in the after-turn window and the dial rings once, `Review the safety stop?`, gone once Esc closes the
   recourse. Test: Task 8.
2. **Server-written recourse rows**: a label starting `Yes`/`No`, a label of ~78 characters wrapping at 60 columns,
   feedback off (no `Give feedback`). Expected: `safety`, `question: null`, never a permission the dial would Allow.
   Test: Task 7 variants.
3. **Narrow and short panes**: the recourse title wrapped at 40 columns, the misalignment body wrapped at 38 (its
   vendor snapshot), a cut title. Expected: `safety` while two own lines remain; a recourse cut to one own line reads
   no dialog and still holds the message. Test: Task 7.
4. **Words outside the live dialog**: each stop's lines in a draft, the scrollback, a reply above another view, an
   approval's command, a request_user_input question; the composer's disabled placeholder; the upsell's lines quoted
   above a real request_user_input question. Expected: no ring, the real question still offered, the placeholder
   holds. Tests: Task 7 (QUOTES, placeholder), Task 5 (quoted upsell).
5. **The upsell, either form, any server wording**: CTAs renamed with approval words (`Yes, add credits` /
   `No, keep Luna`), the usage-limit form with `Continue with credits` / `Cancel` (reads as a permission today).
   Expected: no question, no dialog, a message still held. Test: Task 5.

## Files

| Task | Creates / modifies |
|---|---|
| 1 | `cli/evals/dial-skill/lib/codexStub.ts`, `cli/evals/dial-skill/codexStub.spec.ts` |
| 2 | `cli/src/engines/facets/screen.ts`, `cli/src/engines/kit/screen.ts`, `cli/src/engines/worker/screenProtocol.ts`, `cli/src/engines/worker/screenRequests.spec.ts`, `cli/src/lib/messageHolds.ts`, `cli/src/lib/messageHold.spec.ts`, `cli/src/cable/dialogLines.ts`, `cli/src/cable/dialogLines.spec.ts`, `cli/src/cable/paneDelivery.spec.ts`, `cli/src/lib/dialUsageContract.ts`, `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/types/dialUsage.ts`, `backend/src/routes/productUsage.test.ts`, `desktop/lib/state/pending_question.dart`, `desktop/test/pending_question_test.dart`, `docs/cli.md`, `docs/product-measurement.md` |
| 3 | new `luna-reserve-upsell-0.178.0-from-source.txt`, `safety-recourse-daybreak-0.178.0-from-source.txt`; `cli/src/engines/codex/__fixtures__/README.md` (section `## From source (#5653)`) |
| 4 | new capture fixtures (Decision 1); `cli/src/engines/codex/__fixtures__/README.md` (section `## Codex 0.178.0 captures (#5653)`, fallback rows in Task 3's section) |
| 5 | `cli/src/engines/codex/screen.ts` (`questionPane`), `cli/src/engines/codex/waitingQuestions.spec.ts` |
| 6 | `cli/src/engines/codex/waitingQuestions.spec.ts` |
| 7 | `cli/src/engines/codex/screen.ts` (`takeover`), `cli/src/engines/codex/waitingDialogs.spec.ts` |
| 8 | `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/dialNeeds.e2e.ts` |
| 9 | `cli/src/engines/waitingScreens/codex.ts`, `cli/src/engines/waitingScreens/codex.spec.ts` |
| 10 | `cli/src/engines/codex/__fixtures__/README.md` (`## Screens that wait`) |

Dependencies, each real (an interface, a fixture or a shared file): 1 → 4 (the step); 3 → 4 (README), 5 (the upsell
file), 7 (the Daybreak file); 4 → 6, 7, 8, 9, 10 (captures, README); 5 → 6 (`waitingQuestions.spec.ts`), 7
(`screen.ts`), 10; 2 → 7, 9 (the kind); 6 → 9, 10; 7 → 8, 9, 10.

Parallel: 1, 2 and 3 start at once; 4 and 5 run side by side; then 6 and 7; then 8, 9 and 10. Longest chain:
1 → 4 → 7 → 8 (also 3 → 5 → 7 → 8, and → 9 or → 10).

---

### Task 1: The stub streams raw server events

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/evals/dial-skill/lib/codexStub.ts`; Test `cli/evals/dial-skill/codexStub.spec.ts`.

**Interfaces:**
- Produces: `Step` gains `{ events: readonly StreamEvent[] }`, `StreamEvent = { type: string; [k: string]: unknown }`.
  The answer to `POST /v1/responses` is `200`, `content-type: text/event-stream` with `openai-model` (when `served`)
  and `o.headers`, then each event as `event: <type>\ndata: <json>\n\n` in order, then the end. No
  `response.created`, `output_item` or `response.completed` of its own. The next request takes the next step.

- [ ] **Step 1: Write the failing test** in the first describe, with the spec's own helpers (`stubOf`, `ask`,
  `events`):

```ts
it('streams the raw events it is told, in order and nothing else, then takes the next step (#5653)', async () => {
  const failed = { type: 'response.failed', response: { id: 'r1',
    error: { code: 'cyber_policy', message: 'flagged' } } }
  const given = [{ type: 'response.created', response: { id: 'r1' } },
    { type: 'response.metadata', metadata: { openai_chatgpt_moderation_metadata: {
      safety_block: { schema_version: 1, domain: 'cyber', status: 'loading' } } } },
    failed]
  const stub = await stubOf({ headers: { 'x-codex-primary-used-percent': '5' }, script: [{ events: given }] })
  const answer = await ask(stub)
  expect(answer.headers.get('content-type')).toBe('text/event-stream')
  expect(answer.headers.get('x-codex-primary-used-percent')).toBe('5')
  expect(await events(answer)).toEqual(given)
  expect((await item(ask(stub)))).toMatchObject({ role: 'assistant', content: [{ text: 'done.' }] })
})
```

- [ ] **Step 2: Run it to see it fail:** `cd <wt>/cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/codexStub.spec.ts -t "raw events"`. Expected: FAIL (the step is read as a text step: `itemOf`
  makes a message, the events are the stub's three).
- [ ] **Step 3: Implement** the step in `answer()` beside the `status` branch, and narrow `itemOf`'s parameter to
  exclude it. One comment: it lets a real Codex draw what the server alone causes (a safety stop), for captures.
- [ ] **Step 4: Run the whole spec file:** PASS, `the option off answers as before, byte for byte` included.
- [ ] **Step 5: Commit** `Codex stub: a step that streams raw server events, for #5653's captures`.

---

### Task 2: The `safety` kind in every list

**Effort:** high. **Depends on:** none.

**Files:** Task 2's row in [Files](#files).

**Interfaces:**
- Produces: `PaneTakeover` and `PersonDialog` gain `'safety'`; `MessageHold` gains `'safety_open'`; kit `HOLDS` maps
  `safety → safety_open`; `PERSON_DIALOGS`, the worker's `HOLDS` and `DIALOGS`, `DIAL_NEEDS_DIALOG_KINDS` (CLI and
  backend, byte-identical) gain them; `DIALOG_LINES.safety = 'Review the safety stop?'`. Not in `BEFORE_CONVERSATION`.

- [ ] **Step 1: Write the failing tests**, each beside #5623's case of the same file:
  - `dialogLines.spec.ts`: the exact table gains `safety: 'Review the safety stop?'`; the test name adds `#5653`.
  - `dialUsageContract.spec.ts`: the names gain `dial_needs_dialog_safety`; `toHaveLength(18)`.
  - `productUsage.test.ts`: `it("takes Codex's safety stop ring's name (#5653)")`, counters
    `{ dial_needs_dialog_safety: 1 }` written out.
  - `messageHold.spec.ts`: `it('tells the person Codex stopped on a safety check, and where to answer (#5653)')`:
    `messageHoldText('codex', 'safety_open')` is `Codex stopped on a safety check. Answer it in its terminal, then send
    the message again.`, `isMessageHold('safety_open')` true.
  - `paneDelivery.spec.ts`: `safety_open` joins the `Not sent. Finish on the computer.` list.
  - `screenRequests.spec.ts`: `'safety'` joins the `it.each` of #5623's `names Codex's %s dialog` case.
  - `pending_question_test.dart`: `hasLength(18)`, the comment says eighteen; `shape({'requestId': 'd_1',
    'questions': [], 'dialog': 'safety'})!.line` is `'Review the safety stop?'`.
- [ ] **Step 2: Run them to see them fail:** `cd cli && npx vitest run src/cable/dialogLines.spec.ts
  src/lib/dialUsageContract.spec.ts src/lib/messageHold.spec.ts src/cable/paneDelivery.spec.ts
  src/engines/worker/screenRequests.spec.ts`; `cd backend && npx vitest run src/routes/productUsage.test.ts`;
  `cd desktop && env -u TMUX flutter test test/pending_question_test.dart`. Expected: each new case FAILS.
- [ ] **Step 3: Add the kind** to every file, a comment `// Codex's safety stops (#5653).` beside it; copy
  `cli/src/lib/dialUsageContract.ts` to `backend/src/types/dialUsage.ts` byte for byte. Docs:
  - `docs/cli.md`, the `needs you · <line>` paragraph: Codex's safety stop among the dialogs, `Review the safety stop?`
    among the lines.
  - `docs/product-measurement.md`, "Which dialogs stop agents…": `safety` in the name list, `(18 kinds)`, "`safety`
    Codex stopped after a turn on a safety check (its safety recourse or its misalignment stop), answered on the
    computer", and "`safety` from the CLI that brings #5653" beside #5623's sentence.
- [ ] **Step 4: Run** the Step 2 commands, `cd backend && npx vitest run src/types/dialUsage.test.ts`,
  `npm run typecheck` in `cli/` and `backend/`, `cd cli && npm run test:core`. Expected: PASS.
- [ ] **Step 5: Commit** `A dialog kind for Codex's safety stops: safety, answered on the computer (#5653)`.

---

### Task 3: From-source fixtures: the Luna Reserve upsell and the Daybreak recourse

**Effort:** medium. **Depends on:** none. Data and provenance: no behavior change, one commit; its check is the
redaction spec.

**Files:** Create the two from-source files (Decision 1); modify `cli/src/engines/codex/__fixtures__/README.md`.

**Interfaces:**
- Produces, for Tasks 5 and 7: `luna-reserve-upsell-0.178.0-from-source.txt` (the Luna form: server title and
  description, `1. Add credits`, `› 2. Upgrade`, `3. Continue with Luna Reserve`, `Press enter to confirm or esc to
  continue working`); `safety-recourse-daybreak-0.178.0-from-source.txt` (`1. Overview` … `4. Enable Daybreak`,
  `5. Give feedback`, `enter select · esc back`). Plain text, no escapes, as #5623's from-source files.

- [ ] **Step 1: Write both files** from the vendor at `rust-v0.178.0` (`<scratch>/codex-src/codex`, commit
  `1009efd55b938f3e7c7e04d2ca19e4e54b2d389d`), each on the frame of `rate-limit-nudge-0.178.0-100x30.txt` down to its
  last turn, the nudge left out:
  - the upsell: the picker of snapshot
    `chatwidget/tests/snapshots/…luna_reserve_usage_tests__luna_reserve_selector_second_choice.snap`;
  - the recourse: the cyber cell of `app/tests/snapshots/…safety_buffering__safety_recourse.snap` after the turn, then
    the picker of `chatwidget/snapshots/…daybreak_recourse_picker.snap`.
- [ ] **Step 2: README**, a section `## From source (#5653)` after #5623's, in its table's shape (`File | Source |
  Strings from | Frame`), with "The layout is assumed, not seen", and why each is from source (the upsell needs an
  account's rate-limit read; Daybreak an eligible account).
- [ ] **Step 3: Run** `cd cli && npx vitest run src/engines/codex/fixtureRedaction.spec.ts`: PASS. Commit
  `Codex 0.178.0's Luna Reserve upsell and Daybreak recourse, from source (#5653)`.

---

### Task 4: Capture the plan prompt and the safety stops (the Mac Studio)

**Effort:** high. **Depends on:** Task 1 (the raw-event step), Task 3 (README). Data and provenance only, one commit;
its check is the redaction spec, red on a raw capture.

**Files:** Create the capture fixtures of Decision 1; modify `cli/src/engines/codex/__fixtures__/README.md`.

**Interfaces:**
- Produces, for Tasks 6-10: each screen at `100x30`, `80x24`, `60x20`; `safety-recourse-0.178.0-80x24.txt` must exist
  (Task 8 draws it) or its from-source fallback. A scratch note (not committed): per screen, reached or not and what
  was tried; whether a composer row is drawn with the misalignment picker; and for Task 8, the record types the failed
  turn wrote to the throwaway rollout (`event_msg` types, `codex_error_info`, whether a Stop hook ran; no text).

| Screen | Reached by |
|---|---|
| plan prompt | the custom `stub` provider; `/plan`, then a prompt; the stub answers `{ text: '<proposed_plan>\n- Add a test\n- Fix the bug\n</proposed_plan>' }`. If `/plan` offers no Plan mode there, the `openai` provider with `dummyLogin`, as #5623's nudge |
| safety recourse | one `{ events }` step: `response.created`; `response.metadata` whose `metadata.openai_chatgpt_moderation_metadata.safety_recourse` is the wire shape of `chatwidget/safety_recourse/metadata.rs` (`schema_version: 1`, `domain: 'cyber'`, `source: 'user_request'`, `source_message: {id, kind: 'ordinary_message', role: 'user'}`, `topic`, three `{label, prompt_text}` of the stub's own neutral words; `deny_unknown_fields`, so nothing more); `response.failed` with `error: {code: 'cyber_policy', message}` (`codex-api/src/error.rs`) |
| misalignment, stopped | one `{ events }` step: `response.created`, `response.failed` with `error: {code: 'misalignment_policy_violation', message}` |
| misalignment, paused | the same, `error.misalignment: {error_type, detailed_explanation, steer: {message}}` (`protocol/src/protocol.rs` `MisalignmentErrorDetails`) |

- [ ] **Step 1: Check the machine and install** (Global Constraints); `"<scratch>/codex-0.178.0/node_modules/.bin/codex"
  --version` says `codex-cli 0.178.0`.
- [ ] **Step 2: Per screen and size**, #5623's run (README `## Codex 0.178.0 captures (#5623)`): fresh homes, the stub
  from a scratch runner importing `codexStub.ts` (`startup: 'as-server'`), the styled private tmux server, Harness's
  flags, capture once two captures 400 ms apart match, leave with Esc or Ctrl-C, kill the tmux server by pid, stop
  the stub, remove the homes by exact path. A screen the stub cannot make 0.178.0 draw (on either provider) falls back
  to a from-source file on a capture's frame, its row in Task 3's README section.
- [ ] **Step 3: Drop one raw capture into the folder and run the redaction spec:** FAIL naming its path. Redact
  (`<tmp>`, `<home>`), run again: PASS. Every file after.
- [ ] **Step 4: README:** `## Codex 0.178.0 captures (#5653)`: what differs from #5623's run (the raw-event step;
  Plan mode; the provider each used), then `| File | Columns × rows | Shows | Reached by |`.
- [ ] **Step 5: Clean up** the install folder and homes by exact path. Run `cd cli && npx vitest run
  src/engines/codex`: green. Commit `Codex 0.178.0's plan prompt and safety stops, captured with fakes (#5653)`.

---

### Task 5: The Luna Reserve upsell offers the dial nothing

**Effort:** high. **Depends on:** Task 3 (the upsell file).

**Files:** Modify `cli/src/engines/codex/screen.ts` (`questionPane` only); Test
`cli/src/engines/codex/waitingQuestions.spec.ts`.

**Interfaces:**
- Produces: `questionPane(capture)` returns `null` on either upsell form (Decision 6). `takeover()` unchanged.

- [ ] **Step 1: Write the failing tests** in a `describe('the Luna Reserve upsell (#5653)')`, with `replaced`-style
  edits of `luna-reserve-upsell-0.178.0-from-source.txt` (as waitingDialogs.spec.ts's `replaced`):
  - `offers the dial no row of the Luna Reserve upsell, which buys credits or upgrades`: `screen.inspect` matches
    `{ question: null, dialog: null, messageHold: 'menu_open' }`.
  - `it.each` `offers no row of the upsell with %s`, each `{ question: null, dialog: null }` and `messageHold` not
    null: its CTAs `1. Yes, add credits` / `› 2. No, keep Luna`; its first row picked; the usage-limit form
    (`Usage limit reached`, `Your included usage is exhausted. Choose an option below to continue.`, `› 1. Add
    credits`, `enter select · esc back`, no `Continue with Luna Reserve`); that form with CTAs `› 1. Continue with
    credits` / `2. Cancel`.
  - `reads a request_user_input question under a reply quoting the upsell as the question`: the upsell's last three
    lines after `request-user-input-0.178.0-100x30.txt`'s question line → `{ dialog: null, messageHold:
    'question_open', question: { kind: 'question' } }`; and above the composer of `codex-0.178.0-idle-100x30.txt` →
    `{ question: null, dialog: null, messageHold: null }`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/codex/waitingQuestions.spec.ts`. Expected FAIL: the Luna
  form reads `question_open` with `Add credits` / `Upgrade` / `Continue with Luna Reserve`; the renamed CTAs and the
  `Continue with credits` / `Cancel` form read `permission_open`. Record which already pass.
- [ ] **Step 3: Implement** the upsell's own lines as named constants with a comment citing
  `chatwidget/backend_banners.rs` and `bottom_pane/popup_consts.rs` at `rust-v0.178.0` (its rows buy credits, upgrade
  or reset usage on an unattended computer; the usage-limit stop it comes with rings as a quota stop), matched below
  the last composer row by #5623's any-two rule, and `questionPane` returns null on a match.
- [ ] **Step 4: Run** the spec, then `npx vitest run src/engines src/lib/questionController.spec.ts`,
  `npm run typecheck`, `npm run test:core`. PASS. Measure (Global Constraints).
- [ ] **Step 5: Commit** `Codex's Luna Reserve upsell offers the dial no purchase row (#5653)`, with the numbers.

---

### Task 6: The plan prompt pinned as a permission whose three rows the dial answers

**Effort:** medium. **Depends on:** Task 4 (captures), Task 5 (shared spec file). Expected to read today (the spec);
a failure is a reader gap: stop and report it to the builder with the reading, no parser change in this task.

**Files:** Modify `cli/src/engines/codex/waitingQuestions.spec.ts`.

- [ ] **Step 1: Write the tests.** `PLAN = sizes('plan-implementation')` (the from-source file if one fell back) joins
  the file's capture list, so `reads every capture of these screens here` and `reads no question from %s's rows above
  a ready composer` cover it; then:

```ts
it.each(PLAN)('reads %s as a permission whose three rows the dial answers (#5653)', (file) => {
  const reading = screen.inspect(own(file))
  expect(reading).toMatchObject({ messageHold: 'permission_open', dialog: null, question: { kind: 'question' } })
  const question = reading.question!
  if (question.kind !== 'question') throw new Error('not a question')
  expect(isApprovalDialog(question)).toBe(true)
  expect(question.rows.map(row => row.label))
    .toEqual(['Yes, implement this plan', 'Yes, clear context and implement', 'No, stay in Plan mode'])
  expect(question.rows.some(row => row.onComputer)).toBe(false)
  expect(read(file, 'permission')).toBe('reads')
})
```

  Two variants of the 100x30 capture, same expectations but their rows: row 2's description wrapped as snapshot
  `plan_implementation_popup_context_usage` wraps it (three labels as above); row 2 disabled as Codex draws a
  disabled row, unnumbered with `No approved plan available` (`bottom_pane/selection_popup_common.rs`), row 3
  renumbered `2.` (labels `Yes, implement this plan`, `No, stay in Plan mode`).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/codex/waitingQuestions.spec.ts`: PASS. Commit
  `Codex's plan prompt pinned: a permission whose three rows the dial answers (#5653)`.

---

### Task 7: The safety stops read as the `safety` dialog

**Effort:** high. **Depends on:** Task 2 (the kind), Task 3 (Daybreak file), Task 4 (captures), Task 5 (shared
`screen.ts`).

**Files:** Modify `cli/src/engines/codex/screen.ts` (`takeover` and its constants); Test
`cli/src/engines/codex/waitingDialogs.spec.ts`.

**Interfaces:**
- Consumes: `PersonDialog` `'safety'`, hold `'safety_open'` (Task 2).
- Produces: `screen.inspect` and `paneModal` name `safety` on the recourse and both misalignment forms, `question:
  null` on each.

- [ ] **Step 1: Write the failing tests**, in the file's shapes (`sizes`, `SCREENS`, `QUOTES`, `replaced`,
  `expectWaiting`):
  - `SCREENS` gains, under `// After a turn that failed on a safety policy.`: `sizes('safety-recourse', …)`, the
    Daybreak file, `sizes('misalignment-stopped', …)` and `sizes('misalignment-paused', …)`, each `'safety'`,
    `'safety_open'`, title `/^\s*You can choose a rewrite to start\b/` or `/^\s*Chat (?:stopped|paused) as a
    precaution\s*$/`.
  - The generic `title cut off` and `title wrapped` cases skip the recourse files (one own row left after the cut;
    its title is matched by its start). The recourse's own cases instead:
    - `reads the safety recourse with its title wrapped as Codex wraps it at 40 columns as the safety dialog`:
      `  You can choose a rewrite to start a` / `  new chat with your earlier context:`;
    - `… with its title cut off and two of its own rows left …` (the Daybreak file): `safety`;
    - `reads no dialog from a safety recourse cut to one line of its own` (a capture, title cut): `{ dialog: null,
      question: null }`, `messageHold` not null;
    - `it.each` variants, each `safety`: rows `1. Yes, explain the concept` / `2. No code, just theory` / `3. Run a
      safe example`; a 78-character label wrapped at 60 columns; no `Give feedback` row.
  - Misalignment variants, each `safety`: the narrow form of snapshot `misalignment_policy_violation_narrow` (body in
    four lines); the paused form with its second row picked.
  - `QUOTES` gains `['safety recourse', 'safety', ['You can choose a rewrite to start a new chat with your earlier
    context:', '5. Give feedback']]`, `['misalignment', 'safety', ['Chat stopped as a precaution', '1. New chat']]`,
    `['misalignment with findings', 'safety', ['Chat paused as a precaution', '1. Review findings']]`.
  - `reads Codex's disabled composer, its placeholder Chat stopped as a precaution, as no prompt and no dialog`: the
    composer row of `codex-0.178.0-idle-100x30.txt` redrawn with a dim `›` and the dim placeholder (Decision 5):
    `composerState(capture)` is `'absent'`; `screen.inspect` matches `{ dialog: null, question: null, messageHold:
    'prompt_hidden' }`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/codex/waitingDialogs.spec.ts`. Expected FAIL: no safety
  screen reads (`dialog: null`); a recourse with approval-word rows reads `permission_open`. Record what passes.
- [ ] **Step 3: Implement** in `waitingScreen()`, after `if (asked) return null`: the recourse by its own lines or
  its shape (Decision 3; the shape strict: between title and footer only the title's wrap, blank lines and numbered
  rows with their wraps, so a recourse quoted in a reply above another picker never reads); the misalignment by its
  own lines (Decision 4, `New chat` through `rows()`); each a named constant with a comment citing
  `chatwidget/safety_recourse.rs` / `chatwidget/misalignment_policy.rs` at `rust-v0.178.0`, saying
  `app/safety_recourse.rs` and `app/misalignment_policy.rs` draw nothing, and why it is answered on the computer (no
  row is a one-session allow or a decline: a rewrite forks the thread, Daybreak is a lasting setting, an override
  acknowledges a safety finding). If Task 4's note says a composer row is drawn with the misalignment picker, the
  last-composer search skips a composer row whose `›` is not bold, with a capture case for it. The `screen.inspect`
  comment names the recourse's server rows among those never offered.
- [ ] **Step 4: Run** the spec, `npx vitest run src/engines src/lib/messageHold.spec.ts
  src/lib/runtimeProfileController.spec.ts`, `npm run typecheck`, `npm run test:core`. PASS, every earlier case
  unchanged. Measure (Global Constraints).
- [ ] **Step 5: Commit** `Codex's safety recourse and misalignment stop read as the safety dialog (#5653)`, with the
  numbers.

---

### Task 8: The dial rings for a safety stop after a failed turn (fake engine and e2e, Linux)

**Effort:** high. **Depends on:** Task 4 (`safety-recourse-0.178.0-80x24.txt`, the note on the failed turn's
records), Task 7 (the reader).

**Files:** Modify `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/dialNeeds.e2e.ts`.

**Interfaces:**
- Produces: `!safety` (Codex): the turn ends failed as `!fail` ends one (no Stop; `task_complete` carrying `error`
  with the message `This request has been flagged for possible cybersecurity risk.` and the `codex_error_info` Task
  4's note records), then the recourse is drawn in the composer's place from the capture (`captureDialog`, from its
  title's row), colors kept; Esc closes it and the composer comes back. Named in the file's header comment.

- [ ] **Step 1: Write the e2e**, after #5623's rate-limit nudge case:
  `it("Codex's safety stop after a failed turn is a row in Harness's own line, gone once its screen goes (#5653)")`,
  set up as that case. Then: the row matches `{ engine: 'codex', text: 'Review the safety stop?', kind: 'pane', ring:
  true }` (the other fields as the nudge's case); one ring; no other row (the failed words ring no quota stop); Esc
  closes it, the row goes, the list is empty; `You can choose a rewrite` and `Give feedback` are in neither the
  dial's messages nor the daemon log.
- [ ] **Step 2: Add `!safety`** to `fakeEngine.mjs`.
- [ ] **Step 3: See it fail without the reader:** `git -C <wt> diff <sha>^ <sha> -- cli/src/engines/codex/screen.ts |
  git -C <wt> apply -R` (`<sha>` Task 7's commit), then `cd <wt>/cli && TMPDIR=/tmp npx vitest run --config
  vitest.e2e.config.ts e2e/dialNeeds.e2e.ts -t "safety stop"` on Linux (Verification). Expected: FAIL waiting for the
  row. Restore with `git -C <wt> checkout -- cli/src/engines/codex/screen.ts`; `git -C <wt> diff --quiet
  cli/src/engines/codex/screen.ts` holds.
- [ ] **Step 4: Run it green**, then the whole `e2e/dialNeeds.e2e.ts`: PASS. If the row never rings because the
  failed turn opens no after-turn window, stop and report: the watcher is core, out of this item.
- [ ] **Step 5: Commit** `The dial rings Review the safety stop? after a turn Codex stopped on a safety check
  (#5653)`.

---

### Task 9: The gate's ledger maps the ten sources

**Effort:** medium. **Depends on:** Task 2 (`Kind` `'safety'`), Task 4 (file names), Task 6, Task 7 (the captures
read as their outcomes).

**Files:** Modify `cli/src/engines/waitingScreens/codex.ts`; Test `cli/src/engines/waitingScreens/codex.spec.ts`.

- [ ] **Step 1: Write the failing test** in `codex.spec.ts`:

```ts
// docs/plans/2026-12-18-codex-more-waits-design.md, "The gate": the ten ids #5623 left, written out from it.
const LEFT_BY_5623 = ['select:chatwidget/plan_implementation.rs', 'select:chatwidget/luna_reserve_model.rs',
  'select:chatwidget/safety_recourse.rs', 'select:chatwidget/misalignment_policy.rs',
  'select:chatwidget/permission_discovery.rs', 'select:bottom_pane/actionable_banner.rs', 'loop:onboarding/welcome.rs',
  'select:onboarding/gateway.rs', 'loop:startup_draft.rs', 'loop:app/backend_selection.rs']
it('maps each Codex source first seen in 0.174.0 that #5623 left (#5653)', () => {
  const mapped = new Set(CODEX_SCREENS.flatMap((screen) => screen.sources))
  expect(LEFT_BY_5623.filter((id) => !mapped.has(id))).toEqual([])
})
```

  Run `cd cli && npx vitest run src/engines/waitingScreens/codex.spec.ts`: FAIL listing all ten.
- [ ] **Step 2: The entries**, each `since: '0.174.0'`, after `mcp-approval-and-elicitation`, under a comment
  `// First seen in 0.174.0, left by #5623 (#5653).`; captures only of files Tasks 6 and 7 found to read; a screen that
  fell back uses `fromSource(…)` and names its vendor path:

| id | sources | outcome |
|---|---|---|
| plan-implementation | `select:chatwidget/plan_implementation.rs` | `read: 'permission'`, `sized('plan-implementation')` |
| safety-recourse | `select:chatwidget/safety_recourse.rs` | `read: 'safety'`, `fromSource: 'codex-rs/tui/src/chatwidget/safety_recourse.rs'` (the Daybreak row), `[...sized('safety-recourse'), fromSource('safety-recourse-daybreak')]`; a comment: `app/safety_recourse.rs` draws nothing |
| misalignment | `select:chatwidget/misalignment_policy.rs` | `read: 'safety'`, `[...sized('misalignment-stopped'), ...sized('misalignment-paused')]`; a comment: `app/misalignment_policy.rs` draws nothing |
| luna-reserve-model-picker | `select:chatwidget/luna_reserve_model.rs` | `notAWait`: "`/model`'s picker while on Luna Reserve, which the person opens" |
| permission-discovery | `select:chatwidget/permission_discovery.rs` | `notAWait`: "`/permissions`' menu on a remote workspace, which the person opens; `permission_discovery.rs` draws nothing of its own" |
| luna-reserve-upsell | `select:bottom_pane/actionable_banner.rs` | `notAWait`: "the Luna Reserve and usage-limit upsell (`chatwidget/backend_banners.rs`): the usage-limit stop it comes with rings as a quota stop, on Luna Reserve the work goes on, and its rows buy credits or upgrade, so none is offered (`engines/codex/screen.ts`)" |
| welcome | `loop:onboarding/welcome.rs` | `notAWait`: "the header over sign-in, which reads as `sign_in` (`sign-in-0.178.0-*` show it); it never waits on its own" |
| sign-in-gateway | `select:onboarding/gateway.rs` | `notAWait`: "sign-in's sub-steps, which the person enters from its `Sign in another way`" |
| startup-draft | `loop:startup_draft.rs` | `notAWait`: "the composer Codex draws while it starts, under every 0.178.0 launch capture" |
| backend-selection | `loop:app/backend_selection.rs` | `notAWait`: "a new chat on another backend, which the person starts; Harness runs one local backend (`--no-daemon`)" |

  And `workspace-owner-nudge`'s sources gain `'select:bottom_pane/actionable_banner.rs'` (it draws the nudge as a
  picker).
- [ ] **Step 3: Run** `npx vitest run src/engines/waitingScreens` and `npm run typecheck`: PASS (the main case
  `Codex 0.178.0 has every waiting screen read` reads each new capture as its kind). Commit
  `The waiting screens ledger maps the ten Codex sources #5623 left (#5653)`.

---

### Task 10: The readers' table in Codex's fixtures README

**Effort:** medium. **Depends on:** Task 4 (README), Tasks 5, 6, 7 (outcomes). Docs only: no failing test, one
commit.

**Files:** Modify `cli/src/engines/codex/__fixtures__/README.md`.

- [ ] **Step 1: Edit `## Screens that wait`** (heading `(#5623, #5653)`):
  - rows: plan prompt (`chatwidget/plan_implementation.rs`, permission, its rows all three from the dial,
    `plan-implementation-*`, after a turn); safety recourse (`chatwidget/safety_recourse.rs`; `app/safety_recourse.rs`
    draws nothing; `safety`, `Review the safety stop?`, `safety-recourse-*`, after a failed turn); misalignment
    (`chatwidget/misalignment_policy.rs`; `app/misalignment_policy.rs` draws nothing; the same); the workspace-owner
    nudge's source adds `bottom_pane/actionable_banner.rs`;
  - bullets: row 2 of the plan prompt starts a fresh thread Harness follows through `SessionStart` `clear`; the safety
    stops are answered on the computer, and why (Task 7's comment); the review confirmation opened from
    `Review findings` is not read (person-opened); a recourse cut to one own line reads nothing; the disabled
    composer holds a message (`prompt_hidden`);
  - **Not a wait** rows, each with the reason of Task 9's entry: `chatwidget/luna_reserve_model.rs`;
    `chatwidget/permission_discovery.rs` (and `permission_discovery.rs`, drawing nothing);
    `bottom_pane/actionable_banner.rs`
    inline over a live composer; the Luna Reserve and usage-limit upsell (`chatwidget/backend_banners.rs`);
    `onboarding/welcome.rs`; `onboarding/gateway.rs`; `startup_draft.rs`; `app/backend_selection.rs`.
- [ ] **Step 2: Check** every fixture named exists (`ls`), each reading matches Tasks 5-7's specs, and the redaction
  spec passes. Commit `Codex's readers' table: the plan prompt, the safety stops, and ten not-waits (#5653)`.

---

## Verification

- **Local gates** (`python3 scripts/local-checks.py --list` on this branch's paths): `cli-core`, `npm run test:core`
  in `cli/` on macOS (kit `screen.ts`, `messageHolds.ts`, `waitingQuestions.spec.ts`). The builder runs
  `python3 scripts/local-checks.py --run` from a clean tree in `~/harnesses/wt-<pr>` and pastes its fence in the PR
  body.
- **By area, locally:** `cd cli && npx vitest run` and `npm run typecheck`; `cd backend && npx vitest run
  src/types/dialUsage.test.ts src/routes/productUsage.test.ts` and `npm run typecheck`; `cd desktop && env -u TMUX
  flutter test test/pending_question_test.dart`.
- **Not run by PR CI:** the stub's spec, `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/codexStub.spec.ts` (the eval config keeps it out of CI).
- **End to end on Linux** (the Mac Studio's dial belongs to its console user, not the builder's account): an isolated
  daemon per test with the in-memory fake backend, a fake needs dial and the fake Codex, no account. Red and green
  of Task 8 in a Linux container on the Mac Studio (Podman, `podman machine start` first): `cd cli && TMPDIR=/tmp npx
  vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts`. PR CI's `linux-e2e` runs the changed e2e file again,
  with the canary for the `cli/e2e/harness/` change. A person would see the Codex pane's row `Review the safety stop?`
  on the dial, one ring, gone once Esc closes the recourse. No full e2e suite run: one new directive.
- **Captures:** Task 4 on the Mac Studio, fakes only (Global Constraints).
- **Codex hook trust:** not run: no Codex raise, no plugin hook change.
- **Platforms** for the PR: CLI readers on macOS, Linux and Windows (the same pane text); captures from macOS;
  Desktop, one map entry on every platform; backend, names only. No check needs the person.

## For the final report (builder)

- The PR body's core line (Global Constraints), and each screen that fell back to from source.
- Not done, noted: `select:chatwidget/safety_buffering.rs` (`Giving this request a little extra thought`, closes
  itself: not a wait, grandfathered and unmapped); the misalignment review confirmation is not read; a recourse cut
  to one own line reads nothing; the launch gap (#5479 Q2) unchanged.
