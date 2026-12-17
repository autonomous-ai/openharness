# Needs you for a Codex question queued while it works (#5520) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Codex question queued under the working line (`request_user_input_async`) becomes one Needs you row and one
ring per agent, oldest first, answered from the dial through the core's drive and from the phone and the Desktop in the
agent's terminal, with no key typed unless the pane shows the queued line's own hint.

**Architecture:**
- Codex's PostToolUse for the tool goes from `hook/notify.mjs` to `/api/hook/question` (`engine: 'codex'`, a `callId`),
  and the hook server hands the call's questions to the question watcher.
- The Codex reader (engine worker) adds a generic `queued` part to its screen reading: the queued line and its key, a
  queued message, the opened view, and the titles waiting under `Messages to be submitted…`.
- The watcher announces the session's oldest unanswered question on the existing question path, flagged
  `queued: true`, only while the reading shows the block. It moves to the next one in place and closes by the pane.
- An answer by `question_response` to a queued id takes a drive of its own in `AskQuestionController`: open with the
  hint's key, check the title, press the option's digit, confirm under `Messages to be submitted…`, and press the
  footer's `main prompt` key when Codex leaves its view open.
- The devices ring once per agent's row. A next queued question of that agent comes in place and quiet on the dial
  only: it has its own request id, and the Desktop and the phone may alert for it (plan Q1 (a)). The ring is
  counted as `dial_needs_question_queued`.
- A refused answer keeps the dial's line of today (plan Q2). Its `question_response_result` detail names the
  computer for a local client.

**Tech Stack:** TypeScript (cli/, backend/), vitest 4, Rust (term/, one test), Flutter (desktop/, mobile/, tests
only). No new dependency.

**Spec:** `docs/plans/2026-12-16-codex-queued-question-design.md`. Read its Decisions and Design before any task. Every
decision here comes from it; where this plan picks a name the spec leaves to the builder, the name is fixed below and
used the same in every task.

## Global Constraints

- **Base.** The build starts after #5513 (#5479) merges. Line numbers below are those of `feat/5479-dialog-needs-you` at
  `62f38e5779` (a merge of `origin/main`). Rebase onto `main` once #5513 lands and re-read each named spot before
  editing it.
  - No file whose lines this plan cites changed from `6939c024f8` to `62f38e5779`: every cited line still holds.
  - Files of these tasks that did change there, with what the builder meets:
    - #5407's rename shows the product as `Tim` in copy: `cable/cableHost.spec.ts` and `services/devices.spec.ts`
      (Task 14) and `e2e/dialNeeds.e2e.ts` (run by Task 17) expect `where: 'Tim'` and the app name `Tim`. A new row
      assertion in Tasks 14 and 17 says `Tim` where the existing ones do.
    - `backend/src/routes/productUsage.test.ts` (Task 13) gained a Hachi case; Task 13's case goes beside the #5479
      one as planned.
    - `src/architecture.coreSpecs.txt` (Task 11) gained `lib/paneQuestionMask.spec.ts`: regenerate it, never edit by
      hand.
    - `scripts/ci-plan.py`: still selects mobile for `cli/src/` (Task 6).
  - #5529 changed `engines/kit/questionPane.ts` (core) and `lib/paneQuestionMask.ts`, which Codex's `questionPane`
    calls: an option's real wrap is now joined to its label. Task 5 records today's readings on this base and reads an
    option's wrap by the same rule.
- **Plan Q1 to Q4** are the leader's answers to this plan's draft (issue #5520, 2026-12-16). The spec's own "Q1 (a)"
  (one row per agent) is the issue's earlier answer.
  - Q1 (a): the next queued question is quiet on the dial only. The Desktop and the phone may alert for it.
  - Q2: the dial keeps today's refused line. The draft's Task 15 is dropped; task numbers are kept, so earlier
    references hold.
  - Q3: navigation in the opened view drops nothing; the last question's title under `Messages to be submitted…`
    closes the row at once.
  - Q4: E1 also captures the missing 0.175.0 states.
- **Text rules.** The names the builder's brief bans stay out of every line written: code, comments, test names,
  commits, fixtures, READMEs and the PR. Never name the terminal application: say "the pane".
- **Identity.** Every commit ends with `Harness-Agent: Builder07 (builder, Claude Code, tab 8d84c1)`.
- **Words, verbatim:**
  - the dial's refused line stays today's `Could not confirm the answer. Check the terminal.`
    (`services/fleetRouter.ts:587`, `cable/questionInbox.ts:258`). This branch does not change it (plan Q2,
    over the spec's `Not sent. Answer on the computer.`);
  - a refused answer's result detail: `Answer it on the computer.`;
  - the core's log line: `[question] <sid> asking the user · queued question <n> chars · req=<id>`;
  - the drive's log line: `[question] <sid8> queued answer · <code> · keys <k1,k2|none> (req=<id>)`;
  - the devices' log line: `[device] question queued · <rang|quiet|same|kept>`;
  - the measure: `dial_needs_question_queued`.
- **Never in a log, a measure, an error or a fixture:** a question's words beyond the stub's own (`Which database should
  I use?`, `Ship it today?` and their options), a home path (fixtures say `<tmp>`), an id of a real session.
- **The core.**
  - No new file joins the core's process: `cli/src/architecture.coreFiles.txt` does not change.
  - No tool name, hint text, key glyph or engine name in `cli/src/core/`, `lib/questionController.ts` or
    `hookServer.ts` but the hook route's `engine: 'codex'` check. Task 11 adds a spec that fails on them.
  - Core files this plan touches: `lib/terminalTypes.ts`, `lib/terminalKeys.ts`, `lib/terminalBackendCoordinator.ts`,
    `engines/worker/questionControlProtocol.ts`, `engines/worker/screenProtocol.ts`, `core/engines/screens.ts`,
    `hookServer.ts`, `engines/codex/hookContract.ts`, `lib/questionController.ts`, `core/questions.ts`,
    `core/main.ts`. `core/questions.ts` changes only for Task 10's flag and Task 12's deps: it keeps no notification
    id for the next question (plan Q1 (a)). Each needs the independent core review and the `cli-core` receipt
    on the PR head.
  - Coverage: every core file stays at 100% or under its counts in `cli/coverage-baseline.core.json`, which only
    shrinks. A new spec that guards a core file joins `src/architecture.coreSpecs.txt`: run
    `npx tsx scripts/gen-core-specs.ts` and commit its output in the same task.
- **The drive** never sends Esc and never Enter. Its keys are only the queued hint's key, one digit of the question's
  own options (never Codex's added `Other`), and the opened view's footer `main prompt` key.
- **Names fixed by this plan** (the spec leaves them to the builder):
  - `QueuedKey = 'S-Left' | 'S-Right'` (`engines/facets/questionControl.ts`, a type);
    `QUEUED_KEYS: readonly QueuedKey[]` (`engines/worker/questionControlProtocol.ts`);
  - terminal logical keys `'shift-left'`, `'shift-right'`;
  - `QueuedReading` and `ScreenReading.queued?` (`engines/facets/screen.ts`);
  - `queuedRequestId(sessionId, callId, index)` returns `` `qu_${hash(`${sessionId}|${callId}|${index}`)}` ``;
  - `HOOK_QUESTION_BOUNDS.callId = 128`; the handler `onQueuedQuestion`;
  - `DIAL_NEEDS_QUESTION_KINDS = ['queued'] as const`, `DialNeedsQuestionKind`, `DialUsage.needsQuestion(kind)`.
- **Bounds:** at most `HOOK_QUESTION_BOUNDS.questions` (4) per call, 16 queued questions per session (past it the newest
  is dropped and logged), 64 sessions (`HOOK_SESSIONS_MAX`, oldest out), body 48 KiB. `SCREEN_VERSION` stays 1.
- **Codex versions:** fixtures of 0.175.0 and 0.174.0 (macOS) and one Windows capture. `NEWEST_VERIFIED_CODEX` stays
  0.174.0. Every other version fails closed: no row, nothing typed.
- **Setup.** Run every command in the main checkout (the item worktree)
  or your own worktree as your brief says.
  - First `export PATH=<node 24.22.3 bin>:$PATH HARNESS_TEST_WORKERS=4` and check
    `node -v` prints v24.
  - `node_modules`: clone from the main checkout when the lockfile matches (`cp -c -R`), else `npm ci` (`cli/`,
    `backend/`). Flutter: `flutter pub get` in `desktop/` or `mobile/`.
  - CLI commands run from `cli/`. Code style: no semicolons, single quotes, 2 spaces. Comments say why and name #5520.
- **Platforms:** macOS, Windows and Linux. The only platform difference is the hint's spelling (`⇧←` on macOS,
  `shift+←` elsewhere) and how ConPTY draws the pane (H1, Task 18).

## Review Focus

The five inputs no task's test would otherwise meet that are most likely to bite a person. Each line's test is in the
named task.

1. **The footer's other keys.** On `2 of 2` the footer's `⇧→` is `prev question`, and on `1 of 2` its `⇧←` is
   `next question`. Neither is ever read as the `main prompt` key or as the queued line's key: pressed after an answer,
   `prev question` would move the person's view. Task 5 reads `mainPrompt: null` for `2 of 2` and `line: null` for
   `1 of 2`.
2. **The person's own navigation drops nothing.** Moving between `1 of 2` and `2 of 2` takes a title out of the view
   without answering it. Only a fall in the view's count with its title gone drops a question (plan Q3).
   Task 11.
3. **A title the pane wraps or cuts never passes for another.** The reader joins a wrapped title. A title cut with `…`
   or broken mid-word does not match, and the drive closes the view it opened and types nothing more. Tasks 5 and 12.
4. **An existing `hooks.json` upgrades cleanly.** With Agent Messages' PostToolUse block already there, and a person's
   own PostToolUse block first, the install leaves exactly one notify block and one Messages block, each recorded as
   reviewed with its own hash, and the person's block in place and unrecorded. Task 9.
5. **The same title twice.** Two calls can ask the same thing, and the drive's own answer stays under `Messages to be
   submitted…` for later ticks. Each title shown there drops exactly one question. Task 11.

## Tasks, dependencies and shared files

No two tasks that share a file run at once. A dependency is listed only where a task needs another's code or data.

| Task | One line | Depends on | Shares a file with | Effort |
|---|---|---|---|---|
| E1 | Evidence: Codex 0.174.0 captures, the missing 0.175.0 sequence, `hooks/list` hashes (the builder's Mac) | none | none | high |
| 1 | Fixtures: captures, hook payloads, rollout lines, README | E1 | 18 (README) | medium |
| 2 | Shift+Left and Shift+Right as terminal keys | none | none | high |
| 3 | The question control's `press` step | none | 10, 11, 12 (`lib/questionController.ts`) | high |
| 4 | The generic queued reading: facet, protocol check, the core's pane read | 3 | none | high |
| 5 | The Codex reader | 1, 4 | 18 | high |
| 6 | The phone's parser over the captures (test only) | 1 | 18 | medium |
| 7 | The hook route takes a Codex call's questions | none | none | high |
| 8 | The hook posts PostToolUse's questions | 1, 7 | none | high |
| 9 | The hook matcher entry and its reviewed hash | E1 | none | high |
| 10 | The core's queued flag | none | 3, 11, 12 | xhigh |
| 11 | The watcher keeps, announces and closes queued questions | 4, 7, 10 | 3, 10, 12 | xhigh |
| 12 | The drive | 3, 4, 5, 11 | 3, 10, 11 | xhigh |
| 13 | The measure `dial_needs_question_queued` | none | none | high |
| 14 | The devices: one ring per row, the next in place and quiet on the dial | 13 | none | high |
| 16 | Desktop click-through (test only) | none | none | medium |
| 17 | End to end on the fake engine | 2, 5, 8, 9, 11, 12, 14 | none | high |
| H1 | **Held, tester:** the Windows capture on the VM, in the leader's window | none | none | n/a |
| 18 | The Windows captures join the fixtures and the readers' tables | H1, 5, 6 | 1, 5, 6 | high |
| V1 | Check: real Codex 0.175.0 with this branch's daemon (the builder's Mac, the leader's go) | 17 | none | n/a |
| V2 | **Held check:** the round dial on the team's test Mac, through the leader | 17 | none | n/a |
| E2 | Evidence: the final report | V1, V2, 18 | none | high |

Longest chain: Task 3 → 4 → 11 → 12 → 17 → V1 → E2 (and E1 → 1 → 5 → 12 → 17 → V1 → E2), seven steps.

---

### E1: Evidence: Codex 0.174.0 captures, the missing 0.175.0 sequence, `hooks/list` hashes

Effort: high. Machine: the builder's Mac. The leader approved the 0.174.0 capture on the stub in a throwaway home, and
the 0.175.0 sequence on the spike's bounds (plan Q4): "first answered, view left on the second", then "back at the
queued line", then the second question's own view. No repository file changes and nothing is committed.

**Why:** the drive's two-in-one-call path needs "the first of two answered, Codex's view left open on the second" and
"back at the queued line after the `main prompt` key". The spike answered the second first
(`answered-two-in-one-call-q2`), so those states exist on neither version. Task 9 needs Codex's own hash of the new
PostToolUse block.

- [ ] **Step 1: Set up as the spike did.** Make an evidence folder outside the repository, and inside it a throwaway
  `HOME` and `CODEX_HOME` that are separate folders from where captures are kept. Use the spike's files in
  the spike's evidence folder (local, not committed):
  - `setup-config.toml.txt` as `config.toml`, the stub's port filled in;
  - `setup-hooks.json` with its logging hook;
  - `setup-runner.mts.txt` as the stub runner, with its import pointed at this checkout's
    `cli/evals/dial-skill/lib/codexStub.ts`.

  Codex 0.175.0 is the binary the spike ran (`codex --no-daemon`). Install 0.174.0 with
  `npm install --prefix <evidence>/codex-0.174.0 @openai/codex@0.174.0`. Use a fake key, no sign-in, and nothing beyond
  127.0.0.1. Run each Codex in a pane of 100x30 on a private terminal server with its own socket, never the person's.
- [ ] **Step 2: Capture, on each version.** Scenario `twoInOne`, then `one`. Capture the pane with its escapes after
  each step:
  1. `queued-two-in-one-call`: the queued line `? 2 questions`;
  2. `opened-1-of-2`: after Shift+Left;
  3. `answered-first-view-left-on-second`: after the first option's digit, with Codex's view left on the second;
  4. `back-to-queued-line`: after the footer's `main prompt` key (Shift+Right);
  5. `opened-second`: after Shift+Left from that queued line, the remaining question's own view;
  6. `answered-both`: after the second's digit;
  7. 0.174.0 only, scenario `one`: `queued`, `opened`, `answered`.

  Keep each run's hook log (the PostToolUse and PreToolUse lines). If 0.174.0 draws something else at any step (no
  view left open, another footer), capture what it draws and write down what differs.
- [ ] **Step 3: `hooks/list` on each version.** In a fresh throwaway `CODEX_HOME`, write `hooks.json` holding one
  PostToolUse block exactly as Task 9's contract writes it: matcher `request_user_input_async`, one command hook running
  `COMMAND` of `cli/src/engines/kit/hookReview.spec.ts`, timeout 5. Run `codex app-server` and send `hooks/list`.
  Record `currentHash` for `post_tool_use`, and confirm that the same block with no matcher lists another hash.
- [ ] **Step 4: Leave it clean.** Copy the captures, hook lines and a `versions.txt` (both versions and both hashes)
  into the evidence folder. End the stub and both Codex processes by their own pids. Remove the throwaway homes by
  their exact paths, each variable checked not empty (`rm -rf "${HOME_DIR:?}"`). Tell the builder the evidence folder's
  absolute path.

---

### Task 1: Fixtures

Effort: medium. No behavior changes, so there is no red test: one commit.

**Files:**
- Create in `cli/src/engines/codex/__fixtures__/`:
  - the captures `async-question-<state>-<version>-<cols>x<rows>.txt` (table below);
  - `async-question-hook-post-one-0.175.0.json`, `async-question-hook-post-two-in-one-call-0.175.0.json`,
    `async-question-hook-pre-two-in-one-call-0.175.0.json`: one PostToolUse or PreToolUse stdin each, as the spike's
    hook logs hold them (the `post-async` / `pre-async` lines of `one-100x30-hooks.log` and `two-in-one-call-hooks.log`);
  - `async-question-rollout-two-in-one-call-0.175.0.jsonl`: three lines of `two-in-one-call-rollout.jsonl`, the
    `function_call` named `request_user_input_async`, its `{"accepted":true}` output, and the
    `<send_user_message_question_reply>` user message;
  - `README.md`: one line per set, naming the Codex version, the platform, the throwaway home, the local stub and no
    sign-in.

**Captures** (the spike folder above, and E1's folder for the rows marked E1):

| Source | Fixture state |
|---|---|
| `queued-0.175.0-{100x30,80x24}` | `queued` |
| `queued-two-in-one-call-0.175.0-{100x30,80x24}` | `queued-two-in-one-call` |
| `queued-two-calls-0.175.0-100x30` | `queued-two-calls` |
| `opened-0.175.0-{100x30,80x24}` | `opened` |
| `opened-two-in-one-call-0.175.0-{100x30,80x24}` | `opened-1-of-2` |
| `opened-two-in-one-call-next-0.175.0-100x30` | `opened-2-of-2` |
| `opened-two-calls-0.175.0-100x30` | `opened-two-calls-1-of-2` |
| `opened-other-0.175.0-100x30` | `opened-other` |
| `answered-0.175.0-{100x30,80x24}` | `answered` |
| `answered-two-in-one-call-q2-0.175.0-100x30` | `answered-second-view-left-on-first` |
| `answered-two-in-one-call-both-0.175.0-100x30` | `answered-both` |
| `answered-released-0.175.0-{100x30,80x24}` | `released` |
| `interrupted-0.175.0-100x30`, `interrupted-ctrl-c-0.175.0-80x24` | `interrupted` |
| `turn-ended-unanswered-0.175.0-100x30` | `turn-ended` |
| `draft-queued`, `draft-shift-left`, `draft-answered` (0.175.0, 100x30) | `draft-queued`, `draft-opened`, `draft-answered` |
| `queued-message-and-question-0.175.0-100x30` | `queued-message` |
| `queued-message-shift-left-0.175.0-100x30` | `queued-message-edited` |
| `queued-message-edited-cleared-0.175.0-100x30` | `queued-message-cleared` |
| `steer-message-and-question-0.175.0-100x30` | `steer` |
| `remapped-queued-0.175.0-100x30` (hint `⌥↑ to answer`) | `remapped-queued` |
| `remapped-opened-0.175.0-100x30` (`⌥s skip`) | `remapped-skip-opened` |
| `back-to-prompt-two-calls-0.175.0-100x30` | `back-to-queued-line-two-calls` |
| `skipped-two-calls-q2-0.175.0-100x30` | `skipped-second-two-calls` |
| E1: 0.175.0 steps 3 to 6 | `answered-first-view-left-on-second`, `back-to-queued-line`, `opened-second`, `answered-both-in-order` |
| E1: 0.174.0 steps 1 to 7 | `queued-two-in-one-call`, `opened-1-of-2`, `answered-first-view-left-on-second`, `back-to-queued-line`, `opened-second`, `answered-both-in-order`, `queued`, `opened`, `answered` |

- [ ] **Step 1: Copy and redact.** Copy each source to its fixture name. Then
  `grep -lE '/Users/|/private/|/home/' cli/src/engines/codex/__fixtures__/async-question-*` must print nothing.
  The spike already wrote paths as `<tmp>`. Keep the escapes: the reader strips them.
- [ ] **Step 2: Check none is ignored.** `git check-ignore cli/src/engines/codex/__fixtures__/*` prints nothing.
- [ ] **Step 3: Commit.**
  `git add cli/src/engines/codex/__fixtures__ && git commit -m "test(codex): real captures and hook payloads of a question queued while Codex works, 0.175.0 and 0.174.0 on the stub #5520" -m "Harness-Agent: Builder07 (builder, Claude Code, tab 8d84c1)"`

---

### Task 2: Shift+Left and Shift+Right as terminal keys

Effort: high (core).

**Files:**
- Modify (core): `cli/src/lib/terminalTypes.ts:165-195` (`TerminalLogicalKey`), `cli/src/lib/terminalKeys.ts:8-38` (the
  key table), `cli/src/lib/terminalBackendCoordinator.ts:57-67` (`LEGACY_KEYS`).
- Test: `cli/src/lib/terminalBackendCoordinator.spec.ts`, `term/src/keys.rs` (tests module).

**Interfaces:**
- Produces: `TerminalLogicalKey` gains `'shift-left' | 'shift-right'`. The key table maps them to `'S-Left'` and
  `'S-Right'`. `terminalLogicalKey('S-Left') === 'shift-left'` and `terminalLogicalKey('S-Right') === 'shift-right'`.
  Both backends send them by that one table.

- [ ] **Step 1: Write the failing tests.**
  - `terminalBackendCoordinator.spec.ts`, `it('names Shift+Left and Shift+Right for both backends, and no other shifted key (#5520)')`:
    - `terminalLogicalKey('S-Left')` is `'shift-left'`, `terminalLogicalKey('S-Right')` is `'shift-right'`;
    - `terminalLogicalKey('S-Up')` and `terminalLogicalKey('S-Tab')` are null;
    - the key table's `'shift-left'` is `'S-Left'` and its `'shift-right'` is `'S-Right'`;
    - `coordinator.sendLegacyKey(row, 'S-Left')` calls the backend's `sendKey` with `'shift-left'`, as the `'Enter'`
      case beside it does.
  - `term/src/keys.rs`, `#[test] fn shift_arrows_for_a_queued_question()`:
    - `bytes_for("S-Left", false)` is `b"\x1b[1;2D"` and `bytes_for("S-Right", false)` is `b"\x1b[1;2C"`;
    - the same with `app_cursor` true (a modifier keeps the CSI form).
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/terminalBackendCoordinator.spec.ts` fails:
  `terminalLogicalKey('S-Left')` is null. Run `cargo test --manifest-path ../term/Cargo.toml shift_arrows`. If it
  passes before any change, it stays as the guard of what the pty host sends (spec, Platforms).
- [ ] **Step 3: Implement.** Add the two names to the type, the table and `LEGACY_KEYS`. Nothing else in either
  backend changes.
- [ ] **Step 4: Run them and see them pass.** Run the commands of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(terminal): Shift+Left and Shift+Right are keys both terminal backends send #5520`, with the
  trailer.

---

### Task 3: The question control's `press` step

Effort: high (core protocol). Shares `lib/questionController.ts` with Tasks 10, 11 and 12: never at the same time.

**Files:**
- Modify: `cli/src/engines/facets/questionControl.ts:4-8` (types only),
  `cli/src/engines/worker/questionControlProtocol.ts:16-41` (core), `cli/src/engines/kit/questionControl.ts`,
  `cli/src/lib/questionController.ts:553-572` (core: `applyLegacyStep`, one branch).
- Test: `cli/src/engines/worker/questionControlRequests.spec.ts:40-67`, `cli/src/core/engines/questionControls.spec.ts`.

**Interfaces:**
- Produces:
  - `export type QueuedKey = 'S-Left' | 'S-Right'` in `engines/facets/questionControl.ts`;
  - `QuestionStep` gains `| { kind: 'press'; key: QueuedKey }`;
  - `export const QUEUED_KEYS: readonly QueuedKey[] = ['S-Left', 'S-Right']` in `questionControlProtocol.ts`;
  - `questionControlStep` takes `{ kind: 'press', key }` only with a key of `QUEUED_KEYS` and no other field;
  - `questionControlAction` takes the key actions `'S-Left'` and `'S-Right'` beside today's list;
  - `numberedQuestionControl` applies a press as one `host.key(step.key)` and then the 350 ms repaint wait.

- [ ] **Step 1: Write the failing tests.**
  - `questionControlRequests.spec.ts`:
    - in the Codex worker's round trip, `{ kind: 'press', key: 'S-Left' }` and `{ kind: 'press', key: 'S-Right' }` each
      send exactly one key action, `'S-Left'` and `'S-Right'`, and answer `{ version: 1, ok: true }`;
    - `questionControlStep` refuses `{ kind: 'press', key: k }` for each of `'Escape'`, `'Enter'`, `'S-Up'`, `'2'`, `''`,
      and `{ kind: 'press', key: 'S-Left', row }`;
    - `questionControlAction` takes `{ kind: 'key', key: 'S-Left' }` and `'S-Right'`, and still refuses `'C-c'` and
      `'Escape'`.
  - `core/engines/questionControls.spec.ts`: an inline Codex control applying `{ kind: 'press', key: 'S-Right' }` calls
    the core's `key(agentId, 'S-Right', allowed)` once.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/engines/worker/questionControlRequests.spec.ts src/core/engines/questionControls.spec.ts` fails:
  the press step is refused as malformed.
- [ ] **Step 3: Implement.** Add the type, the list and both checks. In `applyLegacyStep`, a press is
  `this.deps.sendKey(target, step.key)` and then `wait(STEP_MS)`. It is reached only by an engine with no worker
  control, which never queues a question, but the union must be total.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(questions): the question control presses Shift+Left or Shift+Right as a step of its own, and no other shifted key #5520`, with the trailer.

---

### Task 4: The generic queued reading

Effort: high (core: the check of what a worker hands the core).

**Files:**
- Modify: `cli/src/engines/facets/screen.ts:80-92` (types only), `cli/src/engines/worker/screenProtocol.ts:46-59` (core),
  `cli/src/core/engines/screens.ts:30-36` (core).
- Test: `cli/src/engines/worker/screenRequests.spec.ts`, `cli/src/core/engines/screens.spec.ts`.

**Interfaces:**
- Consumes: `QueuedKey`, `QUEUED_KEYS` (Task 3).
- Produces:

  ```ts
  /** A question queued under the working line while the turn goes on (#5520), as an engine's reader sees the pane. */
  export interface QueuedReading {
    /** `? N question(s)` with its own `<key> to answer` hint; key null when Harness cannot name it. */
    line: { key: QueuedKey | null } | null
    /** A queued message's `edit last queued message` hint: the same key would edit the message. */
    message: boolean
    /** The opened question view: its title, its numbered rows (the engine's added row included), `k of N` when drawn,
     *  and the footer's `main prompt` key (null when the footer has none, or one Harness cannot name). */
    view: { title: string; options: string[]; of: { k: number; n: number } | null; mainPrompt: QueuedKey | null } | null
    /** The question titles waiting under `Messages to be submitted…`, oldest first. */
    submitted: string[]
  }
  ```

  - `ScreenReading` gains `queued?: QueuedReading`. It is absent when nothing of the block shows and for every other
    engine, so no golden of the other engines changes.
  - `PaneAsk = Pick<ScreenReading, 'question' | 'dialog' | 'queued'>`.
  - `createScreens(…).question(session, capture)` resolves `{ question, dialog, queued }`, with `queued` copied from
    the reading when present.

- [ ] **Step 1: Write the failing tests.**
  - `screenRequests.spec.ts`, `describe('a queued question in a screen reading (#5520)')`. `screenReading()` takes a
    reading with each of:
    - a line with `key: 'S-Left'`, and one with `key: null`;
    - `message: true` alone;
    - a view with `of: { k: 1, n: 2 }` and `mainPrompt: 'S-Right'`;
    - two submitted titles.

    It refuses:
    - a line and a view together;
    - a key `'Escape'`;
    - a title holding `\u0007` or `\u009b`, or longer than 4,096 units;
    - more than 9 options, or more than 16 submitted titles;
    - `of` with `k > n`, `k < 1` or `n > 99`;
    - an extra field at either level;
    - a `queued` with nothing in it (no line, no message, no view, no submitted title).
  - `screens.spec.ts`: `question()` on a reading with `queued` resolves it, and on one without resolves
    `{ question: null, dialog: null }` (the field absent). An unreadable pane still rejects `ENGINE_UNAVAILABLE`.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/engines/worker/screenRequests.spec.ts src/core/engines/screens.spec.ts` fails: `screenReading`
  refuses the `queued` field as unknown.
- [ ] **Step 3: Implement.** Bounds: texts 1 to 4,096 UTF-16 units with no C0 or C1 control character, at most 9
  options and 16 submitted titles, `1 <= k <= n <= 99`, keys from `QUEUED_KEYS` or null. Keep `SCREEN_VERSION` at 1:
  the core and its readers are one build.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(screens): a screen reading says what of a queued question the pane shows, each field checked and bounded #5520`, with the trailer.

---

### Task 5: The Codex reader

Effort: high. Engine worker code, not core.

**Files:**
- Create: `cli/src/engines/codex/asyncQuestions.ts`, `cli/src/engines/codex/asyncQuestions.spec.ts`.
- Modify: `cli/src/engines/codex/screen.ts:13-35` (`questionPane`, `screen`, `withCodexLabels`).

**Interfaces:**
- Consumes: `QueuedReading`, `QueuedKey` (Tasks 3 and 4); the fixtures (Task 1).
- Produces:
  - `export function readQueued(capture: string): QueuedReading | undefined`;
  - `export function isQueuedView(capture: string): boolean`;
  - `questionPane(capture)` returns null when `isQueuedView(capture)`;
  - `screen.inspect(capture)` returns `assembleScreen(…)` plus `queued` when `readQueued` gives one.

The reading rules. The regexes are the builder's (spec, Left to the builder), within these:
- Read the capture with escapes stripped and NBSP as a space.
- The block sits under the last working line (`Working (… esc to interrupt)`) and over the composer. A block anywhere
  else is none, as is a layout no capture shows: fail closed, `undefined`.
- **Queued line:** under `• Queued follow-up inputs`, `? N question(s)`, then `<key> to answer`. For the last 20 s of
  the 30 s timer Codex starts for a queued question, the line ends in a countdown, `· 20s` down to `· 1s`; it is the
  same line, and its end changes nothing (the question still waits). `⇧←`, `shift+←` and
  `shift + ←` read as `'S-Left'`; any other key (the remapped capture's `⌥↑`) reads as null.
  `<key> edit last queued message` sets `message: true` and is never a question's line.
- **Opened view:** under `• Queued follow-up inputs`: an optional `k of N`, the title (its wrapped lines joined with one
  space), the numbered rows, and a footer starting `enter submit`. `mainPrompt` is the key in front
  of the footer's `main prompt` segment (`⇧→`, `shift+→` read as `'S-Right'`). A footer with no `main prompt` segment
  (`2 of 2` says `prev question`) gives null. `next question` and `prev question` keys are never read as anything.
- **Options:** the rows come from the shared parser, `locateQuestionPane(capture)`, which the view's `enter submit`
  footer anchors, with labels cut by `withCodexLabels` (moved from `screen.ts` into `asyncQuestions.ts`, which
  `screen.ts` imports, so one cut exists). So an option the pane wraps joins by #5529's rule
  (`readRow` in `engines/kit/questionPane.ts`) and no second row parser exists. `engines/kit/questionPane.ts` (core)
  does not change.
- **Submitted:** under `• Messages to be submitted after next tool call`, each `↳ > <title>`, its wrapped lines joined.
  `↳ <text>` with no `>` is a message, never a title.
- Titles and option labels are folded and masked with `maskSecrets` of `lib/secretMask.ts`, as the hook masks them
  (Task 8), so they compare as the hook's words.
- `isQueuedView` is true when the last footer line starts `enter submit` and names `skip`, `main prompt`,
  `next question` or `prev question`. That keeps the opened view from ever reading as a stopping question, whose footer
  the shared parser's `enter submit` anchor also matches.

- [ ] **Step 1: Record today's readings.** Before any change, run the base reader once over every fixture: a throwaway
  script outside the repository, never committed. Write down `composerState(capture)`, `paneModal(capture)` and
  `questionPane(capture)` as literals in the new spec's table. Note which fixtures `questionPane` reads as a question
  today: expected, the `opened*` ones, each with its rows read (the Options rule needs them).
- [ ] **Step 2: Write the failing tests.** `asyncQuestions.spec.ts`, `describe('a question queued while Codex works (#5520)')`:
  - **Every fixture's reading,** as a table of fixture name to the whole expected `QueuedReading` or `undefined`
    (`it.each`). Among them:
    - `queued*`, `back-to-queued-line*` and `draft-queued`: `{ line: { key: 'S-Left' }, message: false, view: null, submitted: [] }`;
    - `opened-0.175.0-100x30`: `view: { title: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL', 'Other'], of: null, mainPrompt: 'S-Right' }`;
    - `opened-1-of-2*`: `of: { k: 1, n: 2 }`, `mainPrompt: 'S-Right'`, `line: null` (Review Focus 1);
    - `opened-2-of-2-0.175.0-100x30`: title `Ship it today?`, options `['Yes', 'No', 'Other']`, `of: { k: 2, n: 2 }`,
      `mainPrompt: null` (Review Focus 1);
    - `answered*`: `submitted: ['Which database should I use?']`, `view: null`, `line: null`;
    - `answered-second-view-left-on-first`: the view on `Which database should I use?` with `mainPrompt: 'S-Right'`,
      and `submitted: ['Ship it today?']`;
    - `answered-both`: `submitted: ['Ship it today?', 'Which database should I use?']`, and `answered-both-in-order`
      the two the other way round;
    - `opened-second` and `answered-first-view-left-on-second`: the view on `Ship it today?`, options
      `['Yes', 'No', 'Other']`, `of: null`, `mainPrompt: 'S-Right'`, the latter with `submitted` holding the first
      title (as E1 finds them drawn);
    - `queued-message`: `{ line: null, message: true, view: null, submitted: [] }`;
    - `remapped-queued`: `line: { key: null }`;
    - `released*`, `interrupted*`, `turn-ended*`, `steer`, `queued-message-cleared`: `undefined`;
    - every 0.174.0 fixture as its 0.175.0 state reads.
  - **Spellings:** the `queued` capture with `⇧←` replaced by `shift+←` and by `shift + ←` reads `'S-Left'`. The
    `opened` capture with `⇧→` replaced by `shift+→` reads `mainPrompt: 'S-Right'`.
  - **Fail closed:** the `queued` capture with its working line removed reads `undefined`.
  - **Wrapped title (Review Focus 3):** the `opened-0.175.0-80x24` capture with its title replaced by a 120-character
    title wrapped at a space reads that title joined. The same title broken mid-word reads a title that is not equal to
    it.
  - **Never a stopping question:** `questionPane(c)` is null and `screen.inspect(c).question` is null for every fixture.
  - **Today's readings unchanged:** `composerState` and `paneModal` equal Step 1's literals for every fixture.
- [ ] **Step 3: Run it and see it fail.** `npx vitest run src/engines/codex/asyncQuestions.spec.ts` fails:
  `asyncQuestions.ts` does not exist, and `questionPane` reads the opened views as questions.
- [ ] **Step 4: Implement** `readQueued` and `isQueuedView` in `asyncQuestions.ts`, the `questionPane` guard and the
  `inspect` field in `screen.ts`.
- [ ] **Step 5: Run it and see it pass.** Run `npx vitest run src/engines/codex src/engines/screenQuestionMask.spec.ts src/lib/paneQuestionMask.spec.ts src/lib/composerScreen.spec.ts`,
  then `npm run typecheck`. The composer's `status_and_queued_messages` case still reads `ready`.
- [ ] **Step 6: Commit.** `feat(codex): the reader reads a queued question's line and key, its opened view and its submitted titles, and never takes the opened view for a stopping question #5520`, with the trailer.

---

### Task 6: The phone's parser over the captures

Effort: medium. A test of today's code: no red phase. If a row fails, that is a finding: report it to the leader before
anything in `mobile/lib` changes (spec, Verification).

**Files:**
- Create: `mobile/test/codex_queued_question_captures_test.dart`. It reads `../cli/src/engines/codex/__fixtures__/`, as
  `mobile/test/first_task_test.dart` reads `../cli/`. `scripts/ci-plan.py` already selects mobile for `cli/src/engines/`.

- [ ] **Step 1: Write the test.** Strip each capture's escapes and split it into lines.
  `parseQueuedQuestions(lines)` gives:
  - `QueuedQuestions(count: 1, answerKey: KeyChord.parse('⇧←')!)` for `queued-*` (both versions, both sizes) and
    `back-to-queued-line*`;
  - `count: 2` for `queued-two-in-one-call*` and `queued-two-calls*`;
  - null for every `opened*`, `answered*`, `queued-message*`, `turn-ended*` and `remapped-queued` (a key the phone
    cannot press).
- [ ] **Step 2: Run it.** `cd mobile && flutter test --no-pub test/codex_queued_question_captures_test.dart`.
  It passes, or a row fails and is reported as above.
- [ ] **Step 3: Commit.** `test(phone): the phone reads Codex's queued question on the 0.175.0 and 0.174.0 captures #5520`, with the trailer.

---

### Task 7: The hook route takes a Codex call's questions

Effort: high (core: the core's one opening for what a person is asked).

**Files:**
- Modify (core): `cli/src/hookServer.ts`: `HookServerHandlers` (`:73-150`), `HOOK_QUESTION_BOUNDS` (`:288`),
  `HOOK_QUESTION_FIELDS` (`:291`), `hookQuestionBody` (`:309-327`), the route (`:1179-1206`).
- Test: `cli/src/hookServer.spec.ts` (`:800` and a new describe).

**Interfaces:**
- Produces:
  - `HOOK_QUESTION_BOUNDS = { questions: 4, options: 8, question: 2000, label: 200, callId: 128, bodyBytes: 49152 }`;
  - `HookServerHandlers.onQueuedQuestion?: (body: { sessionId: string; callId: string; questions: HookQuestion[] }) => void`;
  - the route takes `engine: 'codex'` only with `callId`, a line of text of 1 to 128 units, and `engine: 'claude'`
    only without one. The questions' shape and bounds are Claude's.

- [ ] **Step 1: Write the failing tests.** `hookServer.spec.ts`:
  - `:800`: the bounds equal the object above.
  - `describe('a Codex question queued while it works (#5520)')`:
    - `it('takes a call\'s questions with its call id, in order, after its session\'s admission, and hands them on')`:
      POST `/api/hook/question` with `{ engine: 'codex', sessionId, callId: 'c1', questions: [q1, q2] }` plus the pane
      fields a wait carries (`HOOK_QUESTION_FIELDS`), for a bound Codex session, answers 200. `onQueuedQuestion` is called once with
      `{ sessionId, callId: 'c1', questions: [q1, q2] }`, and `onHookQuestion` never.
    - `it('refuses every other shape, naming the refusal without the words')`: each answers 400, calls neither handler,
      and logs `[hooks] question refused · invalid` with no question word:
      - codex with no `callId`, or with a `callId` holding a line break, or 129 units long;
      - claude with a `callId`;
      - codex with 5 questions, or an option of 201 units;
      - a codex body past 48 KiB (refused as `bad json`, as Claude's is).
    - `it('a Codex post for a session bound to another engine is unbound')`, as the Claude case beside it.
    - `it('waits behind the session\'s hooks still running, as Claude\'s question post does')`: held while a hook of
      that Codex session runs, then taken (`waits.hold` keyed by the body's engine).
  - Claude's existing question tests pass unchanged.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/hookServer.spec.ts` fails: the bounds lack `callId`,
  and a Codex body is refused.
- [ ] **Step 3: Implement.** `hookQuestionBody` returns `{ body, questions, callId? }`. The route skips Claude's wait on
  the delivery id for a Codex post, since no wait came first, holds it behind `sessionKey(body.engine, sessionId)`, and
  after `verifiedBoundMutation` calls `onQueuedQuestion` for Codex and `onHookQuestion` for Claude.
- [ ] **Step 4: Run it and see it pass.** Run the command of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(hooks): the question route takes a Codex call's queued questions with its call id, held to Claude's bounds #5520`, with the trailer.

---

### Task 8: The hook posts PostToolUse's questions

Effort: high (outside text into the daemon).

**Files:**
- Modify: `cli/hook/notify.mjs`: `QUESTION_BOUNDS` (`:2276-2277`), the block between its markers (`:2271-2410`), and the
  Claude and Codex branch (`:2930-2965`).
- Test: `cli/src/hookNotify.question.spec.ts`, `cli/src/hookNotify.spec.ts`.

**Interfaces:**
- Consumes: `HOOK_QUESTION_BOUNDS` with `callId` (Task 7); the hook payload and rollout fixtures (Task 1).
- Produces:
  - inside the block, `queuedQuestions(toolInput)`. It maps `{ questions: [{ title, options: string[] }] }` to
    `askedQuestions({ questions: [{ question: title, options: options.map(label => ({ label })) }] })`, the same fold,
    mask and bounds, and is null for any other input;
  - outside the block, for `engine === 'codex' && event === 'PostToolUse' && input.tool_name === 'request_user_input_async'`,
    when `JSON.parse(input.tool_response)?.accepted === true`, `input.tool_use_id` is a line of 1 to 128 units, and
    `queuedQuestions` gives questions: post `/api/hook/question` with
    `{ sessionId: input.session_id, callId: input.tool_use_id, questions, ...mutationFields }`, only when its JSON is at
    most `QUESTION_BOUNDS.bodyBytes`. Nothing to stdout, exit 0.

- [ ] **Step 1: Write the failing tests.**
  - `hookNotify.question.spec.ts`, beside the block's tests:
    - `queuedQuestions` of the fixtures' `tool_input` gives the titles and options as `askedQuestions` shapes them,
      with a fake key in a title masked as the daemon masks it;
    - it is null for no questions, 5 questions, a title of 2,001 units, an option that is not a string, an option of
      201 units, or a control character;
    - the bounds test (`QUESTION_BOUNDS` equals `HOOK_QUESTION_BOUNDS`) covers `callId`.
  - `hookNotify.spec.ts`, `describe('Codex\'s PostToolUse for a question queued while it works (#5520)')` with
    `runHook`:
    - `async-question-hook-post-two-in-one-call-0.175.0.json` posts once to `/api/hook/question` with
      `engine: 'codex'`, `callId` equal to the rollout fixture's `call_id`, and both questions in order;
    - it posts nothing for:
      - `async-question-hook-pre-two-in-one-call-0.175.0.json` (PreToolUse: never a row from it);
      - the same PostToolUse with `tool_name: 'exec_command'`;
      - `tool_response` `'{"accepted":false}'`, `'not json'` or absent;
      - `tool_use_id` absent, holding a line break, or 129 units long;
      - a body past 48 KiB;
    - stdout is empty and the exit code 0 in every case.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/hookNotify.question.spec.ts src/hookNotify.spec.ts` fails: `queuedQuestions` is not in the block,
  and nothing is posted.
- [ ] **Step 3: Implement.** Copy the `callId` bound into `QUESTION_BOUNDS`. Comments name #5520 and say why
  PostToolUse: Codex fires PreToolUse before it validates the input.

  A title masked in a call of two or more gains its `(i)` place from `askedQuestions`. The pane does not draw that
  place, so the drive's title check refuses that question: it fails closed, and the dial says to answer on the
  computer (the local client's detail; the dial shows its line of today, plan Q2). Say so in the comment.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2.
- [ ] **Step 5: Commit.** `feat(hooks): Codex's PostToolUse for a queued question posts its questions, masked and bounded, never from PreToolUse #5520`, with the trailer.

---

### Task 9: The hook matcher entry and its reviewed hash

Effort: high (core: `hookContract.ts`; it is the one Codex config change).

**Files:**
- Modify (core): `cli/src/engines/codex/hookContract.ts:19-23` (`events`), `:83` (`matcherEvents`), and its comment.
- Test:
  - `cli/src/engines/kit/hookReview.spec.ts`;
  - `cli/src/engines/hooks.spec.ts:30-34`;
  - `cli/src/engines/hookInstallers.golden.spec.ts:40-41` and `cli/src/engines/__fixtures__/hook-installers.golden.json`
    (recorded again with `RECORD_HOOK_GOLDEN=1`, said in the commit);
  - `cli/src/engines/kit/windowsHooks.spec.ts:283-286`.

**Interfaces:**
- Consumes: E1's `post_tool_use` hash for 0.175.0 (and 0.174.0's, which must be the same).
- Produces: `events` gains `{ event: 'PostToolUse', matcher: 'request_user_input_async' }` after the PreToolUse entry.
  `reviewed.matcherEvents` becomes `['SessionStart', 'PreToolUse', 'PostToolUse']`.

- [ ] **Step 1: Write the failing tests.**
  - `hookReview.spec.ts`:
    - `const CODEX_0_175 = { post_tool_use: '<E1 hash>' }` with a comment naming the run (`codex app-server`
      `hooks/list`, 0.175.0 and 0.174.0, 2026-12-16);
    - `reviewHash(record, 'PostToolUse', 'request_user_input_async', { command: COMMAND, timeout: 5 })` equals it, and
      with matcher `'other'` it differs;
    - the Messages block (no matcher) hashes as before;
    - the install test lists PostToolUse among notify's events, and records `:post_tool_use:0:0` (notify's) and
      `:post_tool_use:1:0` (Messages'), each with its block's hash;
    - a second install over the first changes nothing and says the hooks are current (`messages.current`);
    - `it('upgrades a hooks.json Harness wrote before: one notify and one Messages block, each recorded, the person\'s own left where it was (#5520)')`
      (Review Focus 4): start from a `hooks.json` whose PostToolUse holds a person's own block and then Harness's
      Messages block, and a `config.toml` recording the old Messages key. After `installHookSettings`, PostToolUse is
      `[person's, notify's, Messages']`, both of Harness's are recorded with their own hashes, and the person's is
      unrecorded and unchanged.
  - `engines/hooks.spec.ts`: the declared events equal the new list.
  - `hookInstallers.golden.spec.ts`: the Codex events constant equals the new list. The golden is recorded again.
  - `windowsHooks.spec.ts`: on win32, `PostToolUse: block(5, 'request_user_input_async')`, with no Messages block.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/engines/kit/hookReview.spec.ts src/engines/hooks.spec.ts src/engines/hookInstallers.golden.spec.ts src/engines/kit/windowsHooks.spec.ts`
  fails: no PostToolUse event, and its hash leaves out the matcher.
- [ ] **Step 3: Implement.** Add the entry and the matcher event. Rewrite the contract's comment where it says
  PreToolUse is the only tool hook. Record the golden again.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2, then `npm run typecheck`. Keep, for the PR
  body, the block as written to a throwaway `hooks.json` and its `[hooks.state."…:post_tool_use:0:0"]` line in
  `config.toml` (paths as `<tmp>`).
- [ ] **Step 5: Commit.** `feat(codex): the hook matcher entry for a question queued while Codex works, recorded as reviewed with Codex 0.175.0's own hash #5520`, with the trailer.

---

### Task 10: The core's queued flag

Effort: xhigh (core). Shares `lib/questionController.ts` with Tasks 3, 11 and 12.

**Files:**
- Modify (core): `cli/src/core/questions.ts:106-140` (`onQuestion`), `cli/src/lib/questionController.ts:600` (the
  `onQuestion` detail type).
- Test: `cli/src/core/questions.spec.ts`.

**Interfaces:**
- Produces:
  - `QuestionWatcherDeps.onQuestion`'s detail becomes `{ permission: boolean; dialog: string; queued?: true }`;
  - with `queued`, the frame's payload is `{ requestId, questions, notification: { id: requestId, kind: 'needsYou' }, queued: true }`.
    It goes to the three sends, `openQuestions` and `askedRemotely`, as any question. The request is remembered and
    the recaps are told. `pending` is not set. The log line is the queued one.

- [ ] **Step 1: Write the failing tests.** `core/questions.spec.ts`:
  - `it('shows a queued question as a question with its own options, flagged queued, holding no message behind it (#5520)')`:
    `given(asking.questionWatcher).onQuestion('s1', 'qu_1', [{ key: 'Ship it today?', q: 'Ship it today?', options: ['Yes', 'No'], multi: false }], { permission: false, dialog: 'Ship it today?', queued: true })`.
    Assert:
    - each send got the payload above, with no `canText` and no `permission`;
    - `pendingQuestion('s1')` is null;
    - `monitorActivity('s1') === 'needsInput'`;
    - `openQuestionFrames()` holds it;
    - an answer with `requestId: 'qu_1'` and no session reaches the controller for `s1`;
    - the log line matches `/\[question\] .* asking the user · queued question 14 chars · req=qu_1$/`.
  - `it('a stopping question still holds a message behind it')`: the same call with no `queued` sets `pending`.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/core/questions.spec.ts` fails: the payload has no
  `queued`, `pending` is set, and the log says `question`.
- [ ] **Step 3: Implement.** Only these lines. No word of the question goes into the log.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(questions): a queued question goes out on the question path flagged queued, and holds no message behind it #5520`, with the trailer.

---

### Task 11: The watcher keeps, announces and closes queued questions

Effort: xhigh (core, timing). Shares `lib/questionController.ts` with Tasks 3, 10 and 12.

**Files:**
- Modify (core): `cli/src/lib/questionController.ts`:
  - `QuestionWatcherDeps` (`:592-619`);
  - after `noteHookQuestions` (`:788-803`);
  - `stop` (`:818-830`), `stopAll` (`:833-849`), `reset` (`:856-860`), `noteGone` (`:893-910`);
  - `tick` (`:913-997`), `announce` (`:1039-1057`).
- Modify (core): `cli/src/core/main.ts:2316`, one wiring line beside `onHookQuestion`.
- Create: `cli/src/lib/questionController.queued.spec.ts`, then `npx tsx scripts/gen-core-specs.ts` (it guards a core
  file).

**Interfaces:**
- Consumes: `PaneAsk.queued` (Task 4), `onQueuedQuestion` (Task 7), the detail's `queued` (Task 10).
- Produces:
  - `export function queuedRequestId(sessionId: string, callId: string, index: number): string`;
  - `export interface QueuedQuestion { requestId: string; callId: string; index: number; question: string; options: string[] }`;
  - `export function sameTitle(shown: string, asked: string): boolean`: folded equal; never a prefix match, so a
    title cut with `…` does not match (Review Focus 3);
  - `QuestionWatcher.noteQueuedQuestions(sessionId: string, callId: string, questions: readonly HookQuestion[]): void`;
  - `QuestionWatcher.queuedQuestion(sessionId: string, requestId: string): QueuedQuestion | undefined`: the question
    held under that id, while it is the one announced;
  - `QuestionWatcher.queuedAnswered(sessionId: string, requestId: string): void`: called by the drive on success;
  - `forgetHookQuestions` drops the session's queued questions too (the session's end);
  - `core/main.ts`: `onQueuedQuestion: ({ sessionId, callId, questions }) => questionWatcher.noteQueuedQuestions(sessionId, callId, questions)`.

The rules. The tests below pin each one:
- **Keeping.** A call's questions are appended in order. A call id already seen this turn is ignored. A session holds at
  most 16: past that the newest is dropped and logged as `[question] <sid> queued question dropped · 16 held`, with no
  words. At most `HOOK_SESSIONS_MAX` sessions, oldest out. A hook that lands while the session is being driven only
  appends.
- **The block shows** while `queued.line` or `queued.view` is there. `message` or `submitted` alone is no block.
- **Order in `tick`:** a stopping question first (as today), then a #5479 dialog, then the queued block, then
  `noteGone`.
- **Dropping answered or skipped ones,** on a tick that shows the block:
  - for each title in `submitted`, drop the oldest kept question with `sameTitle`, unless that title is already
    accounted for. Keep per session the titles dropped as answered (by the drive or by this rule) since `submitted` was
    last empty, and drop only past their count. Clear the list when `submitted` reads empty (Review Focus 5);
  - when the view the last tick read showed title T with count N (`of?.n ?? 1`), and this tick's view shows another
    title with a count below N, drop the oldest kept question titled T: it was skipped or answered there. Navigation
    keeps the count and drops nothing (plan Q3, Review Focus 2);
  - forget the last view read on `queuedAnswered`, a turn's end, `stop` and a confirmed miss.
- **Announcing.** The oldest kept question, as `onQuestion(sessionId, queuedRequestId(...), [{ key: q, q, options, multi: false }], { permission: false, dialog: q, queued: true })`.
  The fingerprint is `queued|<requestId>`, so a repaint is not news.
  - A held queued id that differs is replaced in place: no `onQuestionGone` between.
  - A held id that is not a queued one (a stopping question's `q_`, a dialog's `d_`) is first confirmed gone by
    `noteGone`'s two misses, as today, so a one-tick repaint never closes it. The queued one is announced at the tick
    after that close.
- **Closing.**
  - The block missing for `GONE_TICKS` (two) closes the held id, as today, and drops all the session's queued
    questions. A miss before the block was ever seen drops nothing (the hook can come before the pane draws it). A
    stopping question or a dialog confirmed gone while the block shows drops none.
  - When the held question is dropped as answered (by `queuedAnswered`, or its title under `submitted`) and none is
    left, close it at once, as after the drive (plan Q3).
  - A turn's end (`linger('turn')`, its `endTurn`) forgets the session's queued questions and closes a queued row with
    no read, except queued questions whose block showed: they are held until the batch is done (a microtask), taken on
    by a turn that starts in it (a queued answer Codex sends at once ends the turn and starts the next, in one batch),
    and closed as it ends otherwise, before the recaps decide the turn's done notice. The turn that takes them on says
    the oldest again at once, under its id, before the recaps tell its start: the devices keep a queued row through a
    turn's start only then (Task 14). `stop` (a turn cancelled, the agent removed) closes and forgets everything of the
    session at once.
- **`reset`** re-announces under the same id.

- [ ] **Step 1: Write the failing tests.** `lib/questionController.queued.spec.ts`,
  `describe('a question queued while the turn goes on (#5520)')`. Use fake timers, a `readPane` mock and
  `vi.advanceTimersByTimeAsync(1_500)` per tick.
  - Questions: `Q1 = { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] }` and
    `Q2 = { question: 'Ship it today?', options: ['Yes', 'No'] }`. Ids: `A = queuedRequestId('s1', 'c1', 0)`,
    `B = queuedRequestId('s1', 'c1', 1)`.
  - Readings: `LINE = { line: { key: 'S-Left' }, message: false, view: null, submitted: [], sent: [] }` and
    `VIEW(title, of) = { line: null, message: false, view: { title, options: [...], of, mainPrompt: 'S-Right' }, submitted: [], sent: [] }`.

  | it | Setup and panes per tick | Asserts |
  |---|---|---|
  | `names a queued question by its session, its call and its place in the call` | `queuedRequestId` | `A` is `qu_` and 8 hex; `A`, `B`, `c2`'s first and `s2`'s first all differ |
  | `a title matches only whole: its spacing aside, never cut or a start of it` | `sameTitle` | spacing folded matches; cut with `…`, a start of it, or another case does not |
  | `announces nothing on the hook alone, nor on the block alone` | hook `c1 [Q1]`, no block ×3; a second watcher: no hook, LINE ×3 | `onQuestion` never |
  | `announces the oldest once the block shows, flagged queued, with only its own options` | hook `c1 [Q1, Q2]`; LINE ×3 | `onQuestion` once: `('s1', A, [{ key: Q1.question, q: Q1.question, options: Q1.options, multi: false }], { permission: false, dialog: Q1.question, queued: true })`, no `canText` |
  | `the same call posted twice adds its questions once` | hook `c1 [Q1]` twice; LINE; `queuedAnswered('s1', A)` | `onQuestionGone('s1', A)` at once; no second announce |
  | `the next comes in place after the drive's answer` | hook `c1 [Q1, Q2]`; LINE; `queuedAnswered(A)`; LINE | calls in order: question `A`, question `B`; `onQuestionGone` never |
  | `the last one answered by the drive closes at once` | hook `c1 [Q1]`; LINE; `queuedAnswered(A)` | `onQuestionGone('s1', A)` before the next tick |
  | `answered on the computer: its title under Messages drops it, the next in place` | hook `c1 [Q1, Q2]`; LINE; `{ ...LINE, submitted: [Q1.question] }`; `{ line: null, message: false, view: null, submitted: [Q1.question, Q2.question] }` | question `A`, question `B`, gone `B`, in that order |
  | `a title the drive answered, still under Messages, drops no other question of that title` | hooks `c1 [Q1]`, `c2 [Q1]`; LINE; `queuedAnswered(A)`; `{ ...LINE, submitted: [Q1.question] }` | question `A`, then question `queuedRequestId('s1', 'c2', 0)`; no gone |
  | `skipped in the opened view: its count falls and its title leaves` | hook `c1 [Q1, Q2]`; `VIEW(Q1, {1,2})`; `VIEW(Q2, null)` | question `A`, question `B` |
  | `answered in the opened view: its title under Messages drops it once, though it left the view too` | hooks `c1 [Q1, Q2]`, `c2 [Q1]`; `VIEW(Q1, {1,3})`; `VIEW(Q2, {1,2})` with `submitted: [Q1.question]`; `queuedAnswered(B)`; LINE | question `A`, question `B`, question `queuedRequestId('s1', 'c2', 0)` |
  | `the person's own navigation drops nothing` | hook `c1 [Q1, Q2]`; `VIEW(Q1, {1,2})`, `VIEW(Q2, {2,2})`, `VIEW(Q1, {1,2})` | question `A` once; no `B`; no gone |
  | `two misses of the block close it, and the session's queued questions go` | hook `c1 [Q1, Q2]`; LINE; none ×2; LINE ×2 | question `A`, gone `A`; nothing after |
  | `a one-tick flicker closes nothing and says it again under its id` | hook `c1 [Q1]`; LINE, none, LINE | question `A` twice; no gone |
  | `a pane that could not be read breaks a run of misses` | hook `c1 [Q1]`; LINE, none, unreadable, none; none | question `A`; gone `A` only at the last |
  | `%s is no block`: `Messages to be submitted alone`, `a queued message alone` | after `A`: `{ line: null, message: false, view: null, submitted: ['x'], sent: [] }` ×2, or with `{ message: true }` ×2 | gone `A` after the second tick |
  | `a stopping question takes the slot, and the queued one comes back as a new row after it went` | hook `c1 [Q1]`; LINE; a question view; LINE ×3 | question `A`; question `q_…`; gone `q_…` at the second LINE; question `A` at the third |
  | `a one-tick repaint of a stopping question closes nothing, and keeps the queued questions` | hook `c1 [Q1]`; a question view; LINE; a question view | question `q_…` once; no gone; `queuedQuestion` later finds `A` once announced |
  | `a dialog takes the slot` | hook `c1 [Q1]`; LINE; `dialog: 'trust'`; LINE ×3 | question `A`; gone `A`; dialog `d_…`; gone `d_…`; question `A` |
  | `%s between two misses of the block keeps the queued questions`: a stopping question, a dialog, a question cut off at its top | hook `c1 [Q1]`; LINE, none, it, none, LINE ×2 | the queued one back after it, its questions kept |
  | `a turn starting drops queued questions whose block never showed` | `linger('s1', 'turn')`; hook `c1 [Q1]`; `start`, `noteTurnStart`; hook `c2 [Q2]`; LINE | question `queuedRequestId('s1', 'c2', 0)` alone |
  | `a turn seen to start once its block showed keeps its queued questions` | hook `c1 [Q1]`; LINE; `noteTurnStart`; LINE | question `A` once; `queuedQuestion` finds `A` |
  | `an answer that ends the turn and starts the next keeps the call's others: the next comes in place, answerable` | hook `c1 [Q1, Q2]`; LINE; driving, `VIEW(Q2, null)`; `linger('turn')`, `start`, `noteTurnStart`, `queuedAnswered(A)`; LINE ×2; none ×2 | question `A`, `A` again at the start, `B` in place; gone `B` after the two misses |
  | `a turn that takes the row over says it again at once: %s`: the one held, under its id; the next in its place, the one held answered before | hook `c1 [Q1, Q2]`; LINE; (`queuedAnswered(A)`); `linger('turn')`, `start`; LINE | `A` again, or `B`, before any tick; nothing more at the next |
  | `a turn that ends with none starting in its batch closes the row as the batch ends, and forgets the session's queued questions` | hook `c1 [Q1, Q2]`; LINE; `linger('turn')`; the batch done; LINE | gone `A` then, not before; `queuedQuestion` undefined; nothing said in the window after |
  | `a turn that ends with its queued question open, no turn after, is still told done (its end %i ms after a read)` | `AgentNotifications` beside it; hook `c1 [Q1]`; LINE; 0, 700 or 1,499 ms; `linger('turn')`, `ended`, `decide` | told `done` |
  | `a turn that starts in a later batch finds the session's queued questions gone` | hook `c1 [Q1]`; LINE; `linger('turn')`; the batch done; `start`, `noteTurnStart`; LINE ×2 | question `A`, gone `A`; nothing after |
  | `holds a turn's end for its batch alone, and closes its row once` | hook `c1 [Q1]`; LINE; `linger('turn')` twice; hooks for 64 more sessions | no timer but the polls' one; gone `A` once |
  | `a turn's end drops at once what the block never showed, and the queued questions behind a question that is not a queued one` | hook `c1 [Q1]`, none, `linger('turn')`, LINE ×2; and hook `c1 [Q1]`, LINE, a question view, `linger('turn')`, LINE ×3 | nothing said; question `A`, question `q_…`, gone `q_…` after two misses, and no `A` again |
  | `a turn cancelled, or its agent removed, closes its queued row at once and drops its questions` | hook `c1 [Q1, Q2]`; LINE; `stop`; `start`; LINE ×2 | question `A`, gone `A` at once; nothing after |
  | `a device joining has it said again under the same id` | hook `c1 [Q1]`; LINE; `reset()`; LINE | question `A` twice |
  | `holds 16 a session and 64 sessions, and logs a drop with no words` | 17 questions in calls `c1`..`c5` for `s1`; then hooks for 65 sessions | the 17th never announced; the log line holds no title; `s1`'s questions gone after the 65th session |
  | `names the held question only while it is held` | after `A`: `queuedQuestion('s1', A)`; `queuedQuestion('s1', B)`; after `queuedAnswered(A)`: `queuedQuestion('s1', A)` | `Q1` with `A`; undefined; undefined |
  | `an answer to a question not held, or of a session with none, changes nothing` | hook `c1 [Q1]`; LINE; `queuedAnswered('s1', B)`, `queuedAnswered('s2', A)`; LINE | question `A` once; `queuedQuestion` still finds `A` |
  | `a hook during a drive only appends, and the oldest still goes first` | `isDriving` true; hooks `c1 [Q1]`, `c2 [Q2]`; LINE; `isDriving` false; LINE | no announce while driving; then question `A` |
  | `an old Codex: hooks installed, a pane with only a queued message, announces nothing` | no hook; `{ line: null, message: true, view: null, submitted: [] }` ×3 | `onQuestion` never |
  | `the session's end drops its queued questions` | hook `c1 [Q1]`; `forgetHookQuestions('s1')`; LINE | `onQuestion` never |

  Also `it('names no engine\'s tool, hint text or key glyph in the core\'s question code')`: read the text of
  `lib/questionController.ts`, `core/questions.ts` and `hookServer.ts`. None holds `request_user_input`,
  `Queued follow-up`, `Messages to be submitted`, `to answer`, `main prompt`, `⇧` or `shift+`. `hookServer.ts` may hold
  `'codex'` in the route's engine check only.
- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/questionController.queued.spec.ts` fails:
  `queuedRequestId` and `noteQueuedQuestions` do not exist.
- [ ] **Step 3: Implement** the rules above. Comments say why: the PO's oldest first, the spec's Q1 (a) one row per
  agent, why a miss before the block drops nothing, why navigation drops nothing.
- [ ] **Step 4: Run them and see them pass.**
  `npx vitest run src/lib/questionController.queued.spec.ts src/lib/questionController.spec.ts src/core/questions.spec.ts src/lib/askQuestion*.spec.ts`,
  then `npm run typecheck` and `npx tsx scripts/gen-core-specs.ts`.
- [ ] **Step 5: Commit.** `feat(questions): the watcher keeps a session's queued questions from its hook and shows the oldest while the pane shows the block, the next in place, closed by the pane #5520`, with the trailer.

---

### Task 12: The drive

Effort: xhigh (core, typing into a terminal). Shares `lib/questionController.ts` with Tasks 3, 10 and 11, and
`core/questions.ts` with Task 10.

**Files:**
- Modify (core): `cli/src/lib/questionController.ts`: `AskQuestionDeps` (`:254-269`), `answer` (`:300-378`), and a new
  private `driveQueued` beside `drive`. Modify (core): `cli/src/core/questions.ts:45-62` (the controller's deps).
- Test: `cli/src/lib/questionController.queued.spec.ts` (a second describe), `cli/src/core/questions.spec.ts`.

**Interfaces:**
- Consumes: the `press` step (Task 3), `PaneAsk` with `queued` (Task 4), the Codex reader (Task 5, in the test's
  scripted pane), `queuedQuestion`, `queuedAnswered`, `sameTitle` and `queuedRequestId` (Task 11).
- Produces:
  - `AskQuestionDeps` gains:
    - `readPane?(session: RegisteredSession, capture: string): PaneAsk | Promise<PaneAsk>`;
    - `queuedQuestion?(sessionId: string, requestId: string): QueuedQuestion | undefined`;
    - `queuedAnswered?(sessionId: string, requestId: string): void`;
  - `core/questions.ts` passes `readPane: readQuestion` and the two watcher calls;
  - `const ON_COMPUTER: QuestionAnswerResult = { ok: false, error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' }`;
  - the drive's codes: `'submitted' | 'view_left_open' | 'no_line' | 'queued_message' | 'no_key' | 'view_open' | 'not_opened' | 'wrong_title' | 'not_an_option' | 'stuck' | 'keys_failed' | 'busy'`.

The drive, in `answer()`:
- **The check.** After today's checks of the session and the answer, a `requestId` starting `qu_` takes `driveQueued`.
  `queuedQuestion` must name it for one of the owners, else `STALE_GONE` with no capture and no key.
- **The answer.** Exactly one answer, whose value equals one of the question's own options exactly, else `ON_COMPUTER`
  (`not_an_option`). A reviewed answer must carry exactly that one question, its words and options equal, with no
  `freeTextKeys`.
- **The run.** It runs inside the same `driving` set, `acquireControl(…, { forAnswer: true })` and `native` port as
  `drive`, so a second answer is `ANSWER_BUSY` and the watcher pauses. `queuedQuestion` is read again inside, before
  the first capture.
- **The steps.**
  1. Capture and `readPane`. It types only with no stopping question, no dialog, `queued.line` present with a key,
     no `queued.view` and `queued.message` false. Else `ON_COMPUTER` with `view_open`, `queued_message`, `no_key`
     or `no_line`.
  2. Apply `{ kind: 'press', key: line.key }`.
  3. Capture. `queued.view` with `sameTitle(view.title, question.question)` goes on. A view with another title:
     press its `mainPrompt` when it has one, capture once, and return `ON_COMPUTER` (`wrong_title`). No view:
     `ON_COMPUTER` (`not_opened`).
  4. Apply `{ kind: 'select', row: { number: String(i + 1), label, checked: false }, enterSubmits: false }`, `i` the
     option's place among the question's own options.
  5. Capture, then up to two more after `wait(STEP_MS)`. Success is `submitted.some(t => sameTitle(t, question.question))`.
     Else `STUCK` (`stuck`).
  6. On success, when `queued.view` is still there, press its `mainPrompt` if it has one, and capture once. The queued
     line back is `submitted`; a view still there is `view_left_open`. The answer is in either way:
     `queuedAnswered(owner, requestId)`, then `{ ok: true }`.
- **Failures.** A step whose port answers `refused` is `BUSY` (`busy`); `failed` or `uncertain` is `KEYS_FAILED`
  (`keys_failed`), and nothing more is typed.
- **The log.** One line per answer:
  `[question] <sid8> queued answer · <code> · keys <the keys pressed, comma-joined, or none> (req=<id>)`.

- [ ] **Step 1: Write the failing tests.** `lib/questionController.queued.spec.ts`,
  `describe('the drive types only behind the queued line (#5520)')`.
  - The scripted pane: a state per fixture name, and per key the next state. `capture` returns the state's fixture
    text. `readPane` is `(s, c) => { const r = screen.inspect(c); return { question: r.question, dialog: r.dialog, queued: r.queued } }`
    with Codex's `screen` (Task 5).
  - `questionControlFor` returns a port whose `apply(step)` turns the step into keys as Codex's control does (a press
    into its key, a select into its digit), records each key in `keys`, and moves the pane.
  - `wait` resolves at once.
  - `queuedQuestion` returns the held question for its id. `queuedAnswered` is a `vi.fn()`.

  | it | Pane script | Asserts |
  |---|---|---|
  | `one question: the hint's key, the option's digit, done when its title waits under Messages` | `queued` →S-Left→ `opened` →2→ `answered` | `{ ok: true }`; keys `['S-Left', '2']`; `queuedAnswered('s1', A)` |
  | `types nothing with no queued line` | `turn-ended` | `ON_COMPUTER`; keys `[]` |
  | `types nothing behind a queued message` | `queued-message` | `ON_COMPUTER`; keys `[]`; the log says `queued_message` |
  | `types nothing into a view it did not open` | `opened` (the person's) | `ON_COMPUTER`; keys `[]` |
  | `types nothing for a key Harness cannot name` | `remapped-queued` | `ON_COMPUTER`; keys `[]` |
  | `types nothing for an id no longer held` | `queued`; `queuedQuestion` gives undefined | `STALE_QUESTION`; keys `[]`; no capture |
  | `an answer that is not exactly one of its own options types nothing` | `queued`; answers `'sqlite'`, then `'Other'` | `ON_COMPUTER` both; keys `[]` |
  | `a wrong title: closes the view it opened with the main-prompt key, types nothing else` | held `Q2`; `queued` →S-Left→ `opened` →S-Right→ `queued` | `ON_COMPUTER`; keys `['S-Left', 'S-Right']` |
  | `no title under Messages within two more reads is STUCK` | `queued` →S-Left→ `opened` →2→ `opened` | `STUCK`; keys `['S-Left', '2']`; three captures after the digit |
  | `two from one call: the main-prompt key after the first, back at the queued line, the second from there` | `queued-two-in-one-call` →S-Left→ `opened-1-of-2` →2→ `answered-first-view-left-on-second` →S-Right→ `back-to-queued-line`; then held `Q2`: →S-Left→ `opened-second` →1→ `answered-both-in-order` | first `{ ok: true }`, keys `['S-Left', '2', 'S-Right']`; second `{ ok: true }`, keys `['S-Left', '1']` |
  | `a draft does not block` | `draft-queued` →S-Left→ `draft-opened` →2→ `draft-answered` | `{ ok: true }`; keys `['S-Left', '2']` |
  | `a view left open that the main-prompt key does not close is left and logged, and the answer stands` | as the two-in-one-call case, but S-Right leaves `answered-first-view-left-on-second` | `{ ok: true }`; the log says `view_left_open` |
  | `a second answer while one drives is ANSWER_BUSY` | the first capture held on a promise | the second `ANSWER_BUSY`; keys only the first's |
  | `the log names the outcome and the keys, never the words` | every case above | each log line matches the drive's format and holds no title or option |

  Run the two-in-one-call case on the 0.174.0 fixtures too, with whatever E1 found 0.174.0 draws there. An `afterEach`
  asserts that every key of every case is `'S-Left'`, `'S-Right'` or a digit from 1 to 9: never Esc, never Enter.

  `core/questions.spec.ts`: `it('gives the controller the pane\'s whole reading and the watcher\'s queued question')`,
  checking the three new deps.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/lib/questionController.queued.spec.ts src/core/questions.spec.ts` fails: a `qu_` answer takes the
  stopping drive and returns `STALE_QUESTION`.
- [ ] **Step 3: Implement** `driveQueued` as above, beside `drive`, leaving `drive` unchanged. Comments say why: never
  Esc (in the composer it interrupts the turn), why no Enter (the digit submits), why the main-prompt key (the
  leader's call on Decision 5 step 3).
- [ ] **Step 4: Run them and see them pass.**
  `npx vitest run src/lib/questionController.queued.spec.ts src/lib/questionController.spec.ts src/core/questions.spec.ts src/lib/askQuestion*.spec.ts src/engines/codex`,
  then `npm run typecheck` and `npm run test:core`.
- [ ] **Step 5: Commit.** `feat(questions): an answer to a queued question opens it by the hint's own key, checks its title, presses its digit and confirms it, typing nothing anywhere else #5520`, with the trailer.

---

### Task 13: The measure `dial_needs_question_queued`

Effort: high (a contract two components hold byte for byte).

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts:66-76,144-149`, `cli/src/cable/dialUsage.ts:81-87,630-636`,
  `backend/src/types/dialUsage.ts` (the byte-identical copy), `docs/product-measurement.md`.
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsage.spec.ts`,
  `backend/src/routes/productUsage.test.ts`, `backend/src/types/dialUsage.test.ts` (existing equality).

**Interfaces:**
- Produces:
  - `export const DIAL_NEEDS_QUESTION_KINDS = ['queued'] as const`;
  - `export type DialNeedsQuestionKind = typeof DIAL_NEEDS_QUESTION_KINDS[number]`;
  - `DIAL_DEVICE_METRICS` gains `...DIAL_NEEDS_QUESTION_KINDS.map(k => \`dial_needs_question_${k}\` as const)`;
  - `DialUsage.needsQuestion(kind: DialNeedsQuestionKind): void`, which adds `dial_needs_question_<kind>`.

- [ ] **Step 1: Write the failing tests.**
  - `dialUsageContract.spec.ts`, `it('names the queued question ring: one count, no flag (#5520)')`, written out from the
    spec, not from the list: `DIAL_DEVICE_METRICS.filter(m => /^dial_needs_question_/.test(m))` equals
    `['dial_needs_question_queued']`. It is in `DIAL_USAGE_METRICS`, not in `DIAL_FLAG_METRICS`, at most 64
    characters, and matches `/^dial_[a-z0-9_]+$/`.
  - `dialUsage.spec.ts`, `it('counts each queued question ring by its kind alone, with no dial attached (#5520)')`:
    `needsQuestion('queued')` twice adds that name twice and arms no timer.
  - `productUsage.test.ts`, `it('takes the queued question ring\'s name (#5520)')`, as the #5479 case beside it.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts` in `cli/` fails: the name is missing.
  `npm test -- src/routes/productUsage.test.ts` in `backend/` fails: the name is unknown.
- [ ] **Step 3: Implement.** Copy the contract to the backend byte for byte:
  `cmp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts` prints nothing, as the existing equality spec
  holds. Add a `docs/product-measurement.md` row after the dialog rings' row:
  - question: "Do queued Codex questions reach the dial?";
  - name: `dial_needs_question_queued`;
  - text: a Needs you row for a question an agent queued while it works (#5520) that rang a dial that says `needs`;
    one count a row and an agent; a re-announce of the same request, a quiet row (within the 5 s after the first
    dial attaches), and the next queued question of the same agent in the same turn, which comes in place, count
    nothing; the Desktop and the phone are not counted; never an id, agent, words, engine or version; from the CLI
    that brings #5520, the backend takes the name first.
- [ ] **Step 4: Run them and see them pass.** Run the commands of Step 2, then `npm test -- src/types/dialUsage.test.ts`
  and `npm run typecheck` in both.
- [ ] **Step 5: Commit.** `feat(dial): the ring count of a queued question, dial_needs_question_queued (backend takes the name) #5520`, with the trailer.

---

### Task 14: The devices: one ring per agent's row, the next in place and quiet

Effort: high. `services/devices.ts` is under the `cli-core` gate.

**Files:**
- Modify:
  - `cli/src/cable/cableHost.ts:2162-2174` (`cableQuestionFor`);
  - `cli/src/cable/needs.ts:146-159` (`Needs.pane`);
  - `cli/src/services/devices.ts`: `paneAsked` (`:4063-4068`), `toCable` (`:4098-4130`), the turn's start
    (`:4140-4150`), the agent's deletion (`:4166`);
  - `devices/harness-pro/docs/cable.md` (one sentence in the `needs` section).
- Test: `cli/src/cable/cableHost.spec.ts`, `cli/src/cable/needs.spec.ts`, `cli/src/services/devices.spec.ts`.

**Interfaces:**
- Consumes: `DialUsage.needsQuestion` (Task 13). The core's frame payload `queued: true` (Task 10's shape, no code
  import).
- Produces:
  - `cableQuestionFor` returns `queued: true` beside `questions` when the payload's `queued === true`, and nothing for
    any other value;
  - `Needs.pane(agentId, requestId, text, kind = 'question', follows = false): 'rang' | 'quiet' | 'same' | 'kept'`.
    With `follows` and an entry held for that agent under another request, the entry keeps its row id, `at` and
    `newAt`, takes the new request and text, loses `hidden`, and the call returns `'kept'`;
  - in `services/devices.ts`, the agents whose open question is queued, `queuedOpen`, each with whether it was said
    again since its turn last started:
    - `follows = queued && queuedOpen.has(agentId) && questionsOpen.has(agentId) && questionsOpen.get(agentId) !== requestId`;
    - a queued frame adds its agent, said again when it was there already; any other question, the open question's
      close and the agent's deletion remove it. A turn's start keeps it only when said again (the watcher says it as a
      turn takes the row over, and closes it itself), and clears that; else it closes the row as any question's (a
      close lost with a core that went). `farQueued` keeps another computer's the same way at its first `processing`;
    - with `follows`, the cable gets `cable.hold(agentId, requestId, questions)` (a question read when its row is
      opened, never asked) in place of `cable.question(…)`, and no alert tally;
    - `count(usage => usage.needsQuestion('queued'))` only when `Needs.pane` answers `'rang'` for a queued frame and
      `cable.wantsNeeds()`;
    - one log line `[device] question queued · <said>` per queued frame.

- [ ] **Step 1: Write the failing tests.**
  - `cableHost.spec.ts`: `cableQuestionFor` carries `queued: true` for `payload.queued === true`, and leaves it out for
    `'yes'`, `1` and absent.
  - `needs.spec.ts`, `describe('a queued question\'s next in place (#5520)')`:
    - after `pane('a1', 'qu_1', 'Which database…', 'question')` rang, `pane('a1', 'qu_2', 'Ship it today?', 'question', true)`
      returns `'kept'`;
    - `rows()` has one row for `a1`, with the first row's id and `newAt` and the new text;
    - a dial's frame after it has no `ring` for that row;
    - a row hidden by `ignore` comes back, quiet;
    - with no entry held, `follows` acts as today (`'rang'` or `'quiet'`);
    - the same request is `'same'`.
  - `devices.spec.ts`, `describe('a question queued while Codex works (#5520)')`, with a dial that says `needs`:
    - a queued frame rings the dial once, counts `dial_needs_question_queued` once, and the round dial gets its
      question frame;
    - the next queued frame of that agent with no close between keeps the row's id, has no `ring` and counts nothing.
      The cable gets `hold` for it, not `question`. The log says `kept`;
    - after the open question's close, a queued frame rings as a new row and counts;
    - after a stopping question took the slot and closed, a queued frame rings as a new row;
    - after a turn ends and the next starts, the row said again between, the next queued frame takes the row in
      place, with no ring; not said again, the row closes at the start and the next rings as a new row, here and from
      another computer;
    - the same request again counts nothing (`same`), and a frame within the 5 s after the first dial attaches counts
      nothing (`quiet`);
    - no log line holds a question's words.
- [ ] **Step 2: Run them and see them fail.**
  `npx vitest run src/cable/cableHost.spec.ts src/cable/needs.spec.ts src/services/devices.spec.ts` fails: `queued` is
  not carried, `'kept'` does not exist, and the next frame rings.
- [ ] **Step 3: Implement.** Comments say why: Decision 3, the quiet next question, and the row id kept so the dial's
  `told` record holds the first ring. Add the sentence to `cable.md`'s `needs` section: a queued question of an agent
  that follows its open queued question in the same turn keeps the row's id with its new line and does not ring again,
  and its `question` frame is held, read when the row is opened.
- [ ] **Step 4: Run them and see them pass.** Run the command of Step 2, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(devices): a queued question rings an agent's row once, the next of that turn comes in place and quiet, and the ring is counted #5520`, with the trailer.

---

### Task 16: Desktop click-through

Effort: medium. A test of today's code on the new frame: no red phase, and no `desktop/lib` change. If it fails, that
is a finding to report before any Desktop code changes. The design doc and its gallery do not change (spec, Non-goals).

**Files:**
- Create: `desktop/test/queued_question_needs_you_test.dart`, on the model of `desktop/test/dialog_needs_you_test.dart`.

- [ ] **Step 1: Write the test.**
  `testWidgets('a question an agent queued while it works shows Needs you on its pane and tab, and a click opens its terminal (#5520)')`,
  for macOS, Linux and Windows. Mount two panes in List, as #5479's test does. Then
  `handleMachineEventForTest('m', …)` with
  `{ type: 'commander_question', agentId: p[1].agentId, payload: { requestId: 'qu_x', questions: [{ key: 'Which database should I use?', q: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'], multi: false }], notification: { id: 'qu_x', kind: 'needsYou' }, queued: true } }`.
  Assert:
  - the pane's line says `Needs your input` in the needs-input ink, its alert shows once, and the tab reads needs-input;
  - a click on its row shows `pane-frame:<id>` (its terminal), and it still needs the person;
  - the next question in place (`qu_y`, `Ship it today?`, no close between) leaves the pane's one alert mark, still
    the needs-you kind. The test does not assert that the Desktop stays quiet for it: it may alert again (plan Q1 (a));
  - `commander_question_close` for `qu_y` leaves it idle with no alert.
- [ ] **Step 2: Run it.** `cd desktop && flutter test --no-pub --concurrency=2 --timeout=60s test/queued_question_needs_you_test.dart`,
  then `flutter analyze test/queued_question_needs_you_test.dart`.
- [ ] **Step 3: Commit.** `test(desktop): a queued question's frame gives its pane and tab Needs you, and a click opens its terminal #5520`, with the trailer.

---

### Task 17: End to end on the fake engine

Effort: high.

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`:
  - `MATCHED_FIELD` gains `PostToolUse: 'tool_name'`, so the fake honors the matcher as Codex does;
  - the directive list in the header comment;
  - a Codex directive `!queued [two]`.
- Create: `cli/e2e/codexQueuedQuestion.e2e.ts`.

**The directive** draws the block in the 0.175.0 captures' words, under a working line that keeps running, after
running PostToolUse with the stdin of `async-question-hook-post-*-0.175.0.json` (its own session and turn ids).
- `!queued` asks Q1; `!queued two` asks Q1 and Q2 in one call.
- Shift+Left (`\x1b[1;2D`) opens the view, with `1 of 2` for two, the numbered options with `Other`, and the footer
  `enter submit   ⌃] skip   ⇧→ main prompt`, or `⇧← next question` beside it for two.
- A digit of an option moves its title to `Messages to be submitted after next tool call` as `↳ > <title>` and its
  option. With two, the view stays on the other with the `main prompt` footer, as measured.
- Shift+Right (`\x1b[1;2C`) closes the view back to the queued line.
- Every key goes to `question-keys-codex`, as the other dialogs log theirs. The turn ends when the test writes the
  directive's release file.

- [ ] **Step 1: Write the failing test.** `codexQueuedQuestion.e2e.ts`, an `IsolatedDaemon` with a fake dial that says
  `needs` (`harness/desk.ts`, as `dialNeeds.e2e.ts` uses it).
  - `it('rings a needs dial once for the agent, oldest first; the answer opens it with the hint\'s key and its digit; the next comes in place with no ring (#5520)')`:
    1. Send `!queued two`. A `commander_question` with `payload.queued === true` and `questions[0].q` equal to Q1
       comes, and its `options` are Q1's own, with no `Other`.
    2. The dial's `needs` frame has one row for the agent, with Q1's line and `ring: true` once.
    3. `harness ps` lists the agent `needs-input`, and `harness show <name>` says the same state.
    4. Send `question_response` `{ requestId, agentId, answers: { [Q1]: 'SQLite' } }` from the local client. It
       answers ok, and the keys logged are Shift+Left, `2`, Shift+Right.
    5. A `commander_question` for Q2 follows with no `commander_question_close` between. The dial's row keeps its id
       and gets Q2's line with no `ring`.
    6. Answer Q2 with `Yes`: Shift+Left and `1` are added, and a close follows.
    7. Release: the turn ends. `dial-usage.json` holds `dial_needs_question_queued: 1`.
    8. Neither the daemon's log nor any frame but the questions' own holds a title outside its question frame.
  - `it('a view the person opened is not the drive\'s: the answer types nothing and says to answer on the computer (#5520)')`:
    after the row is announced, the test presses Shift+Left into the pane itself, then answers from the client. The
    result is `{ error: 'ANSWER_FAILED', detail: 'Answer it on the computer.' }`, the keys log holds only the test's
    own Shift+Left, and the row stays.
- [ ] **Step 2: Run it and see it fail.** `npm run test:e2e -- e2e/codexQueuedQuestion.e2e.ts` fails: the fake has no
  `!queued`, then no row comes.
- [ ] **Step 3: Implement** the directive faithfully to the captures (cli/AGENTS.md rule 5: extend the fake engine, never
  loosen the test).
- [ ] **Step 4: Run it and see it pass.**
  `npm run test:e2e -- e2e/codexQueuedQuestion.e2e.ts e2e/questions.e2e.ts e2e/questions-edges.e2e.ts e2e/dialogNeedsYou.e2e.ts e2e/dialNeeds.e2e.ts`.
- [ ] **Step 5: Commit.** `test(e2e): a queued Codex question rings once, oldest first, is answered behind its own hint, and the next comes in place #5520`, with the trailer.

---

### H1 (held, tester): the Windows capture on the VM

Not an implementer task. The builder asks the leader for a window on the Windows VM. The run is on the stub in a
throwaway home, never a Codex sign-in, as E1, with the Windows build of Codex 0.175.0 (or the newest the VM can run;
write down which). ConPTY draws the pane differently, so the four states are captured as the pane shows them: queued
(two in one call), opened `1 of 2`, the first answered with the view left on the second, back at the queued line after
the `main prompt` key. Keep the PostToolUse hook line of the run too. The tester hands the folder's path to the
builder.

### Task 18: The Windows captures join the fixtures

Effort: high (the reader may need a change). Shares `__fixtures__/README.md` with Task 1, `asyncQuestions.spec.ts`
and `codex/screen.ts`/`asyncQuestions.ts` with Task 5, and the phone test with Task 6.

**Files:** `cli/src/engines/codex/__fixtures__/async-question-*-<version>-windows-<cols>x<rows>.txt` and the README
line; `cli/src/engines/codex/asyncQuestions.spec.ts`; `mobile/test/codex_queued_question_captures_test.dart`; and only
if a row fails, `cli/src/engines/codex/asyncQuestions.ts`.

- [ ] **Step 1: Write the failing rows.** Add the four Windows captures to Task 5's table and Task 6's test, each with
  its expected reading. The hint likely reads `shift+←`.
- [ ] **Step 2: Run them.** `npx vitest run src/engines/codex/asyncQuestions.spec.ts`, and the phone test. If they pass at
  once, the commit is the fixtures and rows alone. If a reader row fails, fix the reader inside `engines/codex/`. If the
  phone's row fails, report it to the leader before any `mobile/lib` change.
- [ ] **Step 3: Commit.** `test(codex): the Windows capture of a queued question, read by the reader and the phone #5520`, with the trailer.

---

## Verification

None of these checks uses a backend: the daemon runs signed out with a fake or real dial, and the stub answers on
127.0.0.1. Test accounts only, and no production check.

1. **V1: real Codex, with the leader's go** (the builder's Mac, after Task 17). No workflow: it runs locally.
   - **How:** a scratchpad script, never committed, modeled on `cli/e2e/codexHookTrust.e2e.ts`:
     - an `IsolatedDaemon` from this branch's bundle (`npm run bundle`), with a `Desk` fake dial that says `needs`;
     - the stub with the spike's `twoInOne` and `twoCalls` scripts;
     - real Codex 0.175.0 in a throwaway `HOME` and `CODEX_HOME`, with a fake key and no sign-in. The daemon installs
       its own hooks there.
   - **What it checks:**
     - no hook review dialog over the session;
     - the row rings the dial once, with the question's own options, oldest first;
     - answers by the dial's `answer.reviewed` land: Shift+Left, the digit, and Shift+Right after the first of two;
     - the next comes in place with no ring;
     - a view the person opened, and a queued message, both refuse with nothing typed, and the dial's receipt is
       today's `Could not confirm the answer. Check the terminal.`;
     - interrupting the turn closes the row.
   - **Evidence:** keep the daemon's `[question] … queued answer` and `[device] question queued` lines and each
     capture. Remove the throwaway homes by exact path after.
2. **V2: the round dial on the team's test Mac** (held, after Task 17, through the leader, who schedules the team's test Mac and
   the dial).
   - **How:** the Codex agent there runs against the stub in a throwaway home, never the machine's Codex login.
   - **What a person should see:**
     - the dial rings once;
     - the row shows the question, and opening it shows its own options with no `Other`;
     - an answer from the dial goes in;
     - with two from one call, the second takes the row with no ring;
     - the row closes when the last is answered;
     - after the person opens the view in the pane, a press on the dial shows today's
       `Could not confirm the answer. Check the terminal.`, nothing is typed, and the row stays (plan Q2).
     - the dial does not ring for the next question; the Desktop or the phone may alert for it (plan Q1 (a)).
3. **Windows (H1, Task 18).** Mark it as needing the leader's window.
4. **Full CLI end to end:** **Actions → CLI end to end → Run workflow**, one run on the branch. The question watcher and
   the answer path are shared with every question flow.
5. **Codex hook trust:** **Actions → Codex hook trust → Run workflow**, `cli_ref` empty, one run on the branch. Its daemon
   installs Harness's own Codex hooks, whose `hooks.json` entry and reviewed record this branch changes. Its summary
   names the result for real Codex 0.172.0 and the latest. No account: a stub, a dummy key, no network.
6. **Independent core review** of the core files in Global Constraints, by a reviewer who did not write them. Record
   it in the PR.
7. **E2: the final report** (the leader's ask, before ready to merge). On the issue, from V1, V2 and the e2e run:
   - the ring log shows one ring per agent row and the next quiet;
   - the oldest is announced first;
   - every `queued answer` line's keys are only the hint's key, a digit and the main-prompt key;
   - every refusal shows `keys none` with the queued line absent;
   - the Codex versions and platforms checked: 0.175.0 and 0.174.0 on macOS, and Windows.

**Of what PR CI does not run,** this branch touches:
- `test:core`: the `cli-core` receipt, on macOS;
- the CLI PTY specs: `cli-pty`, for `term/src/keys.rs` and `lib/terminalBackendCoordinator.ts`;
- the full e2e suite (item 4);
- Codex hook trust (item 5).

It touches none of these: CLI serial code, the guest harness, Desktop macOS-specific code, the VS Code extension,
Harness Device, the TUI, or Harness OS.

### Local gates

`python3 scripts/local-checks.py --list` over the branch's paths names exactly:

```
cli-core  npm run test:core   (cli/, macOS)
cli-pty   cargo build --locked --manifest-path ../pty/Cargo.toml --target-dir ../pty/target && HARNESS_PTY_BIN="$PWD/../pty/target/debug/harness-pty" npm run test:terminal-contract   (cli/, macOS)
```

Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit, and paste its receipt into the PR
body before pushing.

### Gates on the final head

1. In `cli/`:
   - `npm run typecheck`;
   - `npx vitest run src/engines src/lib/questionController*.spec.ts src/lib/askQuestion*.spec.ts src/lib/terminalBackendCoordinator.spec.ts src/lib/dialUsageContract.spec.ts src/lib/composerScreen.spec.ts src/lib/paneQuestionMask.spec.ts src/core/questions.spec.ts src/core/engines src/hookServer.spec.ts src/hookNotify*.spec.ts src/cable src/services/devices.spec.ts src/services/fleetRouter.spec.ts src/architecture*.spec.ts`
     (`fleetRouter.spec.ts` unchanged: it holds today's refused line).
2. `cargo test --manifest-path term/Cargo.toml`.
3. `cli-core` and `cli-pty` (above).
4. `npm run test:e2e -- e2e/codexQueuedQuestion.e2e.ts e2e/questions.e2e.ts e2e/questions-edges.e2e.ts e2e/dialogNeedsYou.e2e.ts e2e/dialNeeds.e2e.ts`.
5. In `backend/`: `npm test -- src/types/dialUsage.test.ts src/routes/productUsage.test.ts`, then `npm run typecheck`.
6. In `desktop/`: the Task 16 test, then `flutter analyze` on it. In `mobile/`: the Task 6 test.

**The PR body** has:
- the platforms (macOS, Windows, Linux) and the Codex versions checked;
- the `hooks.json` entry as written and its reviewed `config.toml` line;
- that the backend releases before the CLI, and that the Desktop and the phone need no release;
- each task's red-then-green test, and the receipts;
- a screenshot of the Desktop's Needs you dot on a queued question;
- the core review;
- the final report's link.

## Self-review

- **Spec coverage.**
  - Goals: Goal 1 (row, words, show/ps, one ring) is Tasks 10, 11, 14, 16 and 17; Goal 2 (answer paths) is Tasks 12, 6
    and 16; Goal 3 (close by the pane) is Task 11; Goal 4 (oldest first) is Task 11; Goal 5 (the measure) is Tasks 13
    and 14.
  - Decisions: 2 is Tasks 7 and 8; 3 is Tasks 11 and 14; 4 is Tasks 8, 10 and 11; 5 is Tasks 2, 3 and 12; 6 is
    Task 11; 7 is Tasks 4, 10, 11 and 12; 8 is Task 5; 9 is Task 9; 10 and 11 are Task 11; 12 is Tasks 14 and 16;
    13 is Tasks 13 and 14; 14 is E1, H1 and Task 18.
  - Verification's layers each have a task: fixtures Task 1, reader 5, hook 7 and 8, contract 9, watcher 11, drive 12,
    devices 14, Desktop 16, phone 6, e2e 17, real Codex V1, round dial V2, gates and the final report.
- **Names across tasks.** These are used the same way in every task: `QueuedKey`, `QUEUED_KEYS`, `press`,
  `QueuedReading`, `PaneAsk.queued`, `readQueued`, `isQueuedView`, `onQueuedQuestion`, `HOOK_QUESTION_BOUNDS.callId`,
  `queuedQuestions` (hook), `queuedRequestId`, `QueuedQuestion`, `sameTitle`, `noteQueuedQuestions`, `queuedQuestion`,
  `queuedAnswered`, `ON_COMPUTER`, `'kept'`, `queuedOpen`, `needsQuestion` and `DIAL_NEEDS_QUESTION_KINDS`.
- **Proportion.** Code appears only for the reading's type and the frame's payload. Every other step gives a signature,
  its values, and its tests' assertions.
- **Where the plan departs from the spec, by the leader's answers.** The dial's refused line stays today's (plan Q2,
  over the spec's Words table). The next question is quiet on the dial only (plan Q1 (a)).
- **Open questions:** none.
- **A note on the spike's remap.** The spec says the spike remapped skip only. Its `remapped-queued` and
  `remapped-shift-left` captures show the hint `⌥↑ to answer`, and Shift+Left does not open the view there. Task 5 uses
  them as the fixtures of "a key Harness cannot name".
