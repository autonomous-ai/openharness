# The phone names every pane dialog as the Desktop does (#5694) Implementation Plan

> **For agentic workers:** execute this plan per docs/joining/phases.md phase 3. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** The daemon sends each dialog's line in its `commander_question` frame from the CLI's one table; the Desktop
and the phone show that line, and the phone marks, lists, counts and announces an agent on any dialog as it does for a
question.

**Architecture:** The 17 lines move into a data-only `cli/src/lib/dialogLines.ts` that the core's process loads;
`core/questions.ts` `onDialog` adds `line` beside `dialog`. Both apps' `PendingQuestion.fromPayload` keep that line under
one rule and fall back to "Needs you"; the Desktop's hand-kept map goes. On the phone a dialog closes only by the
daemon's close frames, never by a turn's end.

**Tech Stack:** TypeScript (CLI daemon, vitest), Flutter/Dart (Desktop and phone, `flutter_test`), Python (CI planner).

**Spec:** `docs/plans/2026-12-18-phone-dialog-names-design.md`

## Global Constraints

- The 17 lines stay word for word as in `cli/src/cable/dialogLines.ts` today. No new kind, reader or wording.
- Frame: `commander_question` payload `{requestId, questions: [], dialog, line, notification: {id: requestId, kind: 'needsYou'}}`.
  The same object goes to the dial, the local windows and the remote apps, and `reannounceRemote` sends it again.
- The daemon's log line stays `[question] <sid> asking the user · dialog <kind> · req=<id>`: it names the kind, never the line.
- The core loads `lib/dialogLines.ts` only. It imports types only: `lib/knownLine.ts` (`lineOf`) never runs in the
  core's process.
- Both apps keep a dialog only when `dialog` matches `^[a-z_]{1,32}$` and `questions` is an empty list.
- Both apps keep `line` only when it is a String that is 1 to 80 characters once trimmed, counted by code point
  (`runes.length`). Otherwise the line is exactly `Needs you`.
- A dialog has an empty prompt, no options and an empty answer key. No app offers options, a pad or an answer sheet
  for one.
- Phone copy stays as today: the machine's list says `Waiting for you`, Find's row is `<agent> · asking · "<line>"`
  under `needs you`, and the title says `<name> asking` or `<n> asking`.
- An ordinary question on the phone keeps its rule: it ends at its turn's end (`a question cannot outlive its turn`,
  `mobile/test/app_state_machine_events_test.dart`).
- Changed Dart files are `dart format`ted (CI checks both apps). Every commit carries the builder's `Harness-Agent` trailer.
- No Codex-spawning run on this MacbookPro (a Codex eval climb runs here). `npm run test:core` and any `cli/e2e` run go
  to the Mac Studio through the leader. `paneLaunchScreens.e2e.ts` and other fake-codex e2e files are never run here.

## Review Focus

1. **A newer daemon's kind this app has never heard of, sent with its line.** The app shows that line, with no app
   release. Pinned in Task 2 and Task 3.
2. **A dialog still drawn across its turn's end and recap, on the phone.** The agent stays waiting and its question mark
   stays. No "done" is told over it. Only `commander_question_close` or `commander_questions_open` take it down.
   Pinned in Task 4.
3. **A reconnect.** The phone's sweep empties `blockedAgents`, then the daemon re-announces the same dialog with its line.
   The agent is waiting again and no second notice rings. Pinned in Task 4.
4. **One agent's dialog replaced by an ordinary question.** The question's words show. The dialog's stale close changes
   nothing, and the question still ends at its turn's end. Pinned in Task 4.
5. **Lines and the log.** The daemon's log never holds the line. Every line in the table fits the apps' bound of 1 to
   80 characters, so no shipped kind falls back to "Needs you". Pinned in Task 1.

---

## Files

| Path | Change | Task |
| --- | --- | --- |
| `cli/src/lib/dialogLines.ts` | Create: `DIALOG_LINES`, data only | 1 |
| `cli/src/lib/dialogLines.spec.ts` | Create: the table's spec (moved) | 1 |
| `cli/src/cable/dialogLines.ts` | Modify: no table; `dialogLine`, `isPersonDialog` read the lib table | 1 |
| `cli/src/cable/dialogLines.spec.ts` | Modify: function tests only | 1 |
| `cli/src/core/questions.ts`, `cli/src/core/questions.spec.ts` | Modify: `line` in the dialog frame | 1 |
| `cli/src/architecture.coreFiles.txt`, `cli/src/architecture.coreSpecs.txt` | Modify: one line; regenerated | 1 |
| `cli/e2e/dialogNeedsYou.e2e.ts` | Modify: the real daemon's frame carries the line | 1 |
| `scripts/ci-plan.py` | Modify: `PR_READS` desktop (Task 1), mobile (Task 3) | 1, 3 |
| `desktop/test/pending_question_test.dart` | Modify: path only (Task 1); rewrite of the dialog tests (Task 2) | 1, 2 |
| `desktop/lib/state/pending_question.dart` | Modify: map goes, line from the frame | 2 |
| `desktop/test/support/cli_dialog_lines.dart` | Create: reads the CLI table | 2 |
| `desktop/test/notification_parity_test.dart` | Modify: mark text per kind | 2 |
| `mobile/lib/state/pending_question.dart` | Modify: accepts a dialog, `dialog`, `dialogLine`, `line` | 3 |
| `mobile/test/support/cli_dialog_lines.dart` | Create: reads the CLI table | 3 |
| `mobile/test/state/pending_question_test.dart` | Create | 3 |
| `mobile/lib/state/app_state.dart` | Modify: notice uses `line`; turn end keeps a dialog | 4 |
| `mobile/lib/notify/agent_announcer.dart` | Modify: turn end keeps a dialog's mark | 4 |
| `mobile/test/agent_pager_fixture.dart` | Modify: `systemNotices` parameter | 4 |
| `mobile/test/dialog_wait_test.dart` | Create | 4 |
| `docs/phone-notifications.md` | Modify: row 2 names dialogs | 4 |
| `mobile/lib/phone/phone_search_results.dart`, `mobile/lib/phone/daemon_scope.dart` | Modify: read `line` | 5 |
| `mobile/test/dialog_find_test.dart` | Create: Find per kind, the click-through | 5 |
| `mobile/test/daemons/daemon_watch_test.dart` | Modify: the face per kind | 5 |

| Task | What | Depends on | Effort |
| --- | --- | --- | --- |
| 1 | CLI: one table the core loads; the frame carries `line` | none | high |
| 2 | Desktop: the line from the frame, the map goes | 1 | high |
| 3 | Phone: `PendingQuestion` accepts a dialog and its line | 1 | high |
| 4 | Phone: waiting, notice and close rules for a dialog | 3 | high |
| 5 | Phone: Find row, daemon face, the click-through | 3 | high |

Real dependencies only. Task 2 and Task 3 read the table at its new path. Task 3 also edits `scripts/ci-plan.py`
after Task 1 does. Tasks 4 and 5 need Task 3's `dialog` and `line`.

---

### Task 1: CLI: one table the core loads; the frame carries `line`

**Files:**
- Create: `cli/src/lib/dialogLines.ts`, `cli/src/lib/dialogLines.spec.ts`
- Modify: `cli/src/cable/dialogLines.ts`, `cli/src/cable/dialogLines.spec.ts`, `cli/src/core/questions.ts:152-171`,
  `cli/src/core/questions.spec.ts:224-252`, `cli/src/architecture.coreFiles.txt`, `cli/src/architecture.coreSpecs.txt`
  (regenerated), `cli/e2e/dialogNeedsYou.e2e.ts:61-64`, `scripts/ci-plan.py:682-683` (`PR_READS["desktop"]`),
  `desktop/test/pending_question_test.dart:171-187` (path and anchor only)

**Interfaces:**
- Produces:
  - `cli/src/lib/dialogLines.ts`: `export const DIALOG_LINES: KnownLines<PersonDialog>`. It has exactly two imports,
    `import type { PersonDialog } from '../engines/facets/screen.js'` and `import type { KnownLines } from './knownLine.js'`.
    There is no function and no other export.
  - The form the apps' tests parse, kept as today: `export const DIALOG_LINES` and then `{`, one `kind: 'line'` a line
    (double-quoted when the line holds an apostrophe), `//` comments allowed between, no `}` before the closing one.
    The file's header comment does not contain the text `DIALOG_LINES`.
  - `cli/src/cable/dialogLines.ts`: `dialogLine(kind: PersonDialog): string` and
    `isPersonDialog(value: unknown): value is PersonDialog`, both unchanged in signature and callers (devices,
    agentClient, cableHost, hosts/dialogLook, the e2e).
  - The frame per Global Constraints.

- [ ] **Step 1: Write the failing tests**

  - `core/questions.spec.ts`: `it.each(Object.entries(DIALOG_LINES) as [PersonDialog, string][])('says each dialog with its line, and again to an app that joins: %s (#5694)', ...)`.
    - Do `onDialog('s1', 'd_1', kind)`. Then `asked = { type: 'commander_question', agentId: 'a1', dbSessionId: 's1', payload: { requestId: 'd_1', questions: [], dialog: kind, line, notification: { id: 'd_1', kind: 'needsYou' } } }`.
    - `sendCommander`, `sendLocal` and `sendRemote` each have `mock.calls` equal to `[[asked]]`, and
      `openQuestionFrames()` equals `[asked]`.
    - After `reannounceRemote('joined')`, the first `sendRemote` call equals `[asked, 'joined']`.
    - The last log call matches `` new RegExp(`· dialog ${kind} · req=d_1$`) `` and does not contain `line`.
  - In the existing #5479 test (`shows a dialog on the dial, ...`), add `line: 'Choose a Claude account'` to `asked`.
  - `lib/dialogLines.spec.ts` holds the table's two tests, moved word for word from `cable/dialogLines.spec.ts`: the
    exact `toEqual` of the 17 lines, and the equality of the kinds with `DIAL_NEEDS_DIALOG_KINDS`. Add
    `it('each line fits every app and fills no slot (#5694)')`. For every line: `line === line.trim()`,
    `[...line].length` is from 1 to 80, and it does not match `/[{}]/`.
  - `cable/dialogLines.spec.ts` keeps `knows only its own kinds`. It gets
    `it('names each kind from the one table')`: `dialogLine(kind) === DIALOG_LINES[kind]` for every kind, and
    `dialogLine('account') === 'Choose a Claude account'`.

- [ ] **Step 2: Run them to see them fail**

  Run in `cli/`: `npx vitest run src/core/questions.spec.ts src/lib/dialogLines.spec.ts`
  Expected: FAIL. `lib/dialogLines.js` is not found, then the frame has no `line`.

- [ ] **Step 3: Move the table**

  Move `DIALOG_LINES` and its doc comment from `cable/dialogLines.ts` into `lib/dialogLines.ts`. Its comment says why
  the file is here: the core's process loads it to send each dialog's line in its frame (#5694), so it holds data only
  and imports types only, and a line is never logged. In `cable/dialogLines.ts`, `dialogLine` returns
  `DIALOG_LINES[kind]` and the `lineOf` import goes. A comment says why. The known-line check
  (`lib/knownLine.check.spec.ts`) does not walk the core's files, so `lineOf` over this table would be a
  `table-argument` finding. These lines hold no slot.

- [ ] **Step 4: Send the line**

  In `core/questions.ts` `onDialog`, import `DIALOG_LINES` from `'../lib/dialogLines.js'` and add
  `line: DIALOG_LINES[dialog]` after `dialog`. Update the comment above `onDialog`: the client is sent the kind and
  Harness's own fixed line for it, never the screen's words. Leave the log line as it is.

- [ ] **Step 5: List the file the core now loads**

  Add `lib/dialogLines.ts` to `cli/src/architecture.coreFiles.txt` after `lib/dialogEnd.ts`. Then run
  `npx tsx scripts/gen-core-specs.ts` in `cli/` and keep its output.

- [ ] **Step 6: Point the readers at the new path**

  - `desktop/test/pending_question_test.dart`: the parity test reads `'../cli/src/lib/dialogLines.ts'`, and its
    regex starts `export const DIALOG_LINES`. Task 2 replaces this test.
  - `scripts/ci-plan.py` `PR_READS["desktop"]`: replace `"cli/src/cable/dialogLines.ts"` with
    `"cli/src/lib/dialogLines.ts"`. Place it after `"cli/src/lib/__fixtures__/github-repository-vectors.json"`, with the
    comment `# The Desktop's dialog tests read the kinds and lines the daemon sends (#5479, #5694).`
    `DIAL_HOST_PATHS` stays: `cable/dialogLines.ts` still exists, and `hosts/dialogLook.ts` imports it.
  - `cli/e2e/dialogNeedsYou.e2e.ts`: read `line` beside `requestId` from `payloadOf(await asked)` and
    `expect(line).toBe(LINE)`. PR CI's `linux-e2e` runs it. Do not run it on this MacbookPro.

- [ ] **Step 7: Run the tests and the checks they touch**

  - In `cli/`, run `npx vitest run src/core/questions.spec.ts src/lib/dialogLines.spec.ts src/cable/dialogLines.spec.ts src/architecture.spec.ts src/lib/knownLine.check.spec.ts src/testing/coreSpecs.spec.ts`,
    then `npm run typecheck`.
  - In `scripts/tests/`, run `python3 -I run_tests.py test_ci_plan`, then
    `CROSS_READ_SCAN_REQUIRED=1 python3 -I run_tests.py -v test_ci_plan.full_checkout_suite`.
  - In `desktop/`, run `flutter test test/pending_question_test.dart`.

  Expected: all PASS. The known-line walk still finds at least 11 tables and 14 table arguments (12 tables are left
  outside the core).

- [ ] **Step 8: Commit** the red tests, then the code (implementer role).

The PR body says why `lib/dialogLines.ts` joins the core's process, as cli/AGENTS.md Protect the core rule 6 asks. It
holds data only: 17 fixed lines and type-only imports. The frame's line is built where the dialog is read
(`core/questions.ts` `onDialog`), and any session can stop on a dialog.

### Task 2: Desktop: the line from the frame, the map goes

**Files:**
- Modify: `desktop/lib/state/pending_question.dart`, `desktop/test/pending_question_test.dart`,
  `desktop/test/notification_parity_test.dart:357-390`
- Create: `desktop/test/support/cli_dialog_lines.dart`

**Interfaces:**
- Consumes: Task 1's `cli/src/lib/dialogLines.ts` and its parse form.
- Produces:
  - `PendingQuestion({..., String? dialog, String? dialogLine})` and `final String? dialogLine`. This is the line the
    daemon sent, kept under the Global Constraints rule, and null when none was kept.
  - `String get line => dialog == null ? prompt : dialogLine ?? 'Needs you'`.
  - `withSince` carries `dialogLine`.
  - `Map<String, String> cliDialogLines()` in the support file. It parses
    `RegExp(r'export const DIALOG_LINES[^{]*\{([^}]*)\}')`, then `RegExp(r'''(\w+): (?:'([^']*)'|"([^"]*)")''')`.

- [ ] **Step 1: Write the failing tests**

  In `pending_question_test.dart`, delete `a dialog's lines are the CLI's, word for word` and add:
  - `each kind shows the line its daemon sent (#5694)`: `cliDialogLines()` has length 17. For each `(kind, line)`, a
    payload `{'requestId': 'd_$kind', 'questions': [], 'dialog': kind, 'line': line}` gives `.dialog == kind`,
    `.line == line`, and `.withSince(DateTime(2027)).line == line`.
  - `a daemon from before #5694 sends no line: Needs you`: for each kind, the same payload without `line` gives
    `.line == 'Needs you'`.
  - `the line sent wins, for a kind this window knows or not`: `{'dialog': 'trust', 'line': 'Trust it?'}` gives
    `'Trust it?'`, and `{'dialog': 'later', 'line': 'Do the new thing?'}` gives `'Do the new thing?'`.
  - `a line is kept only as 1 to 80 characters of a string, trimmed`, with `dialog: 'sign_in'`:
    `'  Sign in  '` gives `'Sign in'`, and `'x' * 80` is kept. Each of `''`, `'   '`, `'x' * 81`, `42`, `null`,
    `['Sign in']` gives `'Needs you'`.
  - Existing tests: in `a dialog payload is a wait with no words`, the `daemon` case sends `'line': "Fix Codex's server?"`.
    In `a wait's line is its words, ...`, the `trust` and `bypass` frames send their lines, and `later` with no line
    stays `'Needs you'`.

  In `notification_parity_test.dart` `a dialog's mark, as the dial is told it`:
  - For each `(kind, line)` from `cliDialogLines()`, `told({... 'dialog': kind, 'line': line})` gives
    `mark['text'] == line` and `mark['question']` is true.
  - `told` without `line` gives `mark['text'] == 'Needs you'`.

- [ ] **Step 2: Run them to see them fail**

  Run in `desktop/`: `flutter test test/pending_question_test.dart test/notification_parity_test.dart`
  Expected: FAIL. The map still names a kind with no line, `later` reads `Needs you`, and bad lines read the map's words.

- [ ] **Step 3: Implement**

  - Delete `dialogLines` and its comment.
  - `fromPayload` keeps `payload['line']` under the Global Constraints rule, in one private top-level helper.
  - Rewrite the doc comments on `dialog` and `line`: the daemon sends the kind and its line, and a daemon from before
    #5694 sends none.

- [ ] **Step 4: Run the tests**

  Run in `desktop/`: `flutter test test/pending_question_test.dart test/notification_parity_test.dart test/dialog_needs_you_test.dart test/harness_activity_test.dart test/swarm_search_preview_test.dart`.
  Expected: PASS. `dialog_needs_you_test.dart` is the Desktop click-through for a dialog. It stays green unchanged:
  its pane line reads `Needs your input`. Then run `dart format` on the changed files.

- [ ] **Step 5: Commit** the red tests, then the code.

### Task 3: Phone: `PendingQuestion` accepts a dialog and its line

**Files:**
- Modify: `mobile/lib/state/pending_question.dart`, `scripts/ci-plan.py` (`PR_READS["mobile"]`)
- Create: `mobile/test/support/cli_dialog_lines.dart`, `mobile/test/state/pending_question_test.dart`

**Interfaces:**
- Consumes: Task 1's table file and its parse form.
- Produces, the same as the Desktop's:
  - `PendingQuestion({..., String? dialog, String? dialogLine})`, `final String? dialog`, `final String? dialogLine`.
  - `String get line => dialog == null ? prompt : dialogLine ?? 'Needs you'`.
  - `withSince` carries both. `fromPayload` keeps its signature.
  - `Map<String, String> cliDialogLines()` in the support file, parsing as Task 2's does. It reads
    `'../cli/src/lib/dialogLines.ts'`, from `mobile/`.

- [ ] **Step 1: Write the failing tests** in `mobile/test/state/pending_question_test.dart`

  - The four tests of Task 2 Step 1, the same names and the same values.
  - `a dialog is a wait with no words`: `prompt == ''`, `answerKey == ''`, `options` is empty and `multi` is false.
  - `a dialog code the daemon would never send is no wait`: `{'questions': [], 'dialog': 'account'}` with no
    `requestId`, and dialogs `''`, `'Not a code'`, `'a' * 33` and a missing `dialog`, each give null.
  - `a question is unchanged`: a payload with one question gives `dialog == null` and `line == prompt`.

- [ ] **Step 2: Run them to see them fail**

  Run in `mobile/`: `flutter test test/state/pending_question_test.dart`
  Expected: FAIL. `fromPayload` returns null for every dialog.

- [ ] **Step 3: Implement**

  In `fromPayload`, an empty `questions` list is a dialog when its code passes. It takes `line` under the rule, the
  same as the Desktop's. Update the class's doc comment: a dialog is the engine's own screen, answered in its terminal.

- [ ] **Step 4: Declare the cross-read**

  Add `"cli/src/lib/dialogLines.ts"` to `PR_READS["mobile"]`, after `"cli/src/engines/"`.

- [ ] **Step 5: Run the tests**

  - In `mobile/`, run `flutter test test/state/pending_question_test.dart test/app_state_machine_events_test.dart test/notify/app_notice_test.dart`.
  - In `scripts/tests/`, run `CROSS_READ_SCAN_REQUIRED=1 python3 -I run_tests.py -v test_ci_plan.full_checkout_suite`.

  Expected: PASS. Then run `dart format` on the changed files.

- [ ] **Step 6: Commit** the red tests, then the code.

### Task 4: Phone: waiting, notice and close rules for a dialog

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (`_cancelTurnActivity` near 6396, `turn_ended` near 11939,
  `_announceTurnEnd` near 12080, `_announceQuestion` near 12121), `mobile/lib/notify/agent_announcer.dart`
  (`turnEndedAwaitingTier`), `mobile/test/agent_pager_fixture.dart` (`pagerApp`), `docs/phone-notifications.md`
  (row 2)
- Create: `mobile/test/dialog_wait_test.dart`

**Interfaces:**
- Consumes: Task 3's `dialog` and `line`, and `cliDialogLines()`.
- Produces:
  - `pagerApp(PagerConn conn, {bool online = true, LocalKeyValueStore? storage, SystemNotices? systemNotices})`,
    passed to `AppNotifier(systemNotices:)`.
  - `AgentAnnouncer.turnEndedAwaitingTier(NoticeAgent agent, TurnEnd end, {required bool Function() watching, bool dialogOpen = false})`.
    When `dialogOpen` is true it does not call `questionClosed(agent.ref)`, so `tierDecided` sees the agent asking
    and tells no "done".
  - Private `_cancelTurnActivity(String machineId, String agentId, {bool keepDialog = false})` removes the agent's
    entry unless `keepDialog` is true and the entry is a dialog. Only `turn_ended` passes `keepDialog: true`. A
    disconnect, a deleted agent and an agent gone from the list still clear it.

- [ ] **Step 1: Write the failing tests** in `mobile/test/dialog_wait_test.dart`

  Set up with `pagerApp(PagerConn(), systemNotices: recording)` and `liveAgent(app, 'a')`, so `a` is on screen and `b`
  asks. Frames go through `app.handleEventForTest('m', {...})` with the agent at the top level. A dialog frame is
  `{'requestId': 'd_$kind', 'questions': [], 'dialog': kind, 'line': line, 'notification': {'id': 'd_$kind', 'kind': 'needsYou'}}`.
  For each `(kind, line)` from `cliDialogLines()`:
  - `a $kind dialog makes its agent wait, by its line`:
    - `questionFor('m', 'b')!.line == line`.
    - The `agentIndex(app)` entry for `b` has `isWaiting` true, and `waitingAgents(agentIndex(app))` holds `b` (the
      title's count).
    - `phoneAgentSummary(machine, b).label == 'Waiting for you'`.
    - `agentNotices.unread.kindFor(b) == NoticeKind.question`.
  - `a $kind dialog rings a notice with its line, once` (`testWidgets`): put the app away first (resumed, inactive,
    hidden, as `notify/announcer_lifecycle_test.dart` does), then send the frame.
    - `recording.shown.single` has title = b's display name, `body == line` and `kind == NoticeKind.question`.
    - The same frame again (a re-announce) leaves `shown` at length 1.
    - Bring the app back to resumed at the end.
  - `a $kind dialog outlives its turn; only the daemon closes it`:
    - Send `turn_started`, the dialog, `turn_ended`, then `turn_summary {}`. `questionFor('m', 'b')` is not null and
      `kindFor(b) == NoticeKind.question`.
    - Then `commander_question_close {'requestId': 'd_$kind'}`. `questionFor('m', 'b')` is null and `b` is not unread.
  - `the open list takes a $kind dialog down`: the dialog, then
    `commander_questions_open {'requestIds': <String>[]}`, leaves `questionFor('m', 'b')` null.

  Once, not per kind:
  - `a dialog from a daemon before #5694 waits, as Needs you`: no `line` gives `line == 'Needs you'` and the notice
    body `'Needs you'`.
  - `a reconnect re-announcing a dialog waits again and rings nothing new`: after the frame, clear `blockedAgents` as
    the sweep does, then send the same frame again. `b` is waiting and `shown` is still length 1.
  - `a question that replaces a dialog shows its own words`:
    - Send the `trust` dialog, then a question `'Which database?'` with `requestId: 'q1'`. Then a stale
      `commander_question_close {'requestId': 'd_trust'}`.
    - `questionFor('m', 'b')!.line == 'Which database?'`.
    - A `turn_ended` for `b` then removes it (an ordinary question's rule).

- [ ] **Step 2: Run them to see them fail**

  Run in `mobile/`: `flutter test test/dialog_wait_test.dart`
  Expected: FAIL. The notice body is empty, `turn_ended` removes the dialog, and the turn's end withdraws its mark.

- [ ] **Step 3: Implement**

  - `_announceQuestion` passes `prompt: asked.line`.
  - The `turn_ended` case calls `_cancelTurnActivity(..., keepDialog: true)`. `_announceTurnEnd` passes
    `dialogOpen: machine.blockedAgents[agentId]?.dialog != null`.
  - The comment in `_cancelTurnActivity` gains a reason. A dialog is the engine's screen: the daemon keeps it past its
    turn while it is drawn and closes it itself, as the Desktop's `clearQuestion: false` reads.

- [ ] **Step 4: Update `docs/phone-notifications.md` row 2**

  - Triggered by: also a dialog the engine draws for the person (a sign-in, a folder's trust, Codex's
    "Verify it's you?").
  - Conditions: a dialog stays past its turn's end until its close.
  - Content: the question, or the dialog's line ("Needs you" from a daemon before #5694).
  - Test evidence: add `dialog_wait_test.dart`.

- [ ] **Step 5: Run the tests**

  Run in `mobile/`: `flutter test test/dialog_wait_test.dart test/app_state_machine_events_test.dart test/notify/`.
  Expected: PASS, with `a question cannot outlive its turn` unchanged. Then run `dart format`.

- [ ] **Step 6: Commit** the red tests, then the code.

### Task 5: Phone: Find row, daemon face, the click-through

**Files:**
- Modify: `mobile/lib/phone/phone_search_results.dart:630`, `mobile/lib/phone/daemon_scope.dart:39`,
  `mobile/test/daemons/daemon_watch_test.dart`
- Create: `mobile/test/dialog_find_test.dart`

**Interfaces:**
- Consumes: Task 3's `PendingQuestion.fromPayload`, `line` and `cliDialogLines()`, and the fixtures `deskApp`,
  `pagerApp` and `PagerConn`.

- [ ] **Step 1: Write the failing tests**

  In `dialog_find_test.dart`, name `m`'s agents alpha, bravo, charlie and delta, as `find_keeps_tab_test.dart`'s
  `name()` does, and pick no tab.
  - Per kind, `Find lists a $kind dialog under needs you, by its line`. Set
    `blockedAgents['b'] = PendingQuestion.fromPayload(...)` with the kind and its line. Mount Find as that file's
    `Find in a tab` group mounts it.
    - `find.text('needs you')` finds one widget.
    - bravo's `FindRow` says `asking` and `"$line"`.
  - Once, `a dialog with no line reads "Needs you" in Find`.
  - The click-through, once, as a person does (`testWidgets`). Use `PhoneShell` over `deskApp(PagerConn(), opensTerminals: false)`,
    as that file's `through the phone` group does.
    - Open `a`. Send the `verify` dialog frame for `b` with its line from the table.
    - The title says `bravo asking`.
    - Swipe Find in. `needs you` shows, and bravo's row says `asking` and `"Verify it's you?"`.
    - Tap bravo's row. Find closes, and the `TerminalPage` on screen is `b`'s.

  In `daemon_watch_test.dart`, for each kind, `the daemon counts a $kind dialog as waiting, by its line`:
  - `blockedAgents[second] = fromPayload(dialog + line)`.
  - `observeDaemon(app).watch.needs == {'m/$second#d_$kind'}` and `facts.waiting.single.q == line`.
  - With no line, `q == 'Needs you'`.

- [ ] **Step 2: Run them to see them fail**

  Run in `mobile/`: `flutter test test/dialog_find_test.dart test/daemons/daemon_watch_test.dart`
  Expected: FAIL. Find shows no quote, because the prompt is empty, and the face's `q` is null.

- [ ] **Step 3: Implement**

  Both readers read `line` in place of `prompt`.

- [ ] **Step 4: Run the tests**

  Run in `mobile/`: `flutter test test/dialog_find_test.dart test/daemons/daemon_watch_test.dart test/find_keeps_tab_test.dart test/phone_search_test.dart test/phone_edge/find_layout_test.dart`.
  Expected: PASS. Then run `dart format`.

- [ ] **Step 5: Commit** the red tests, then the code.

---

## Verification

**End to end: the iOS simulator check, with fakes only.** It runs on this MacbookPro after the final review, against
no backend: `ScriptedConn`, `FakeApi` and `FakeViewer`, per docs/development.md#isolated-end-to-end-testing. There is
no GitHub workflow for it. No person is needed. If the notification prompt shows, allow it on the simulator.

- Device: iPhone 16, iOS 18.3.1, `9BE59D25-05D2-4C63-A8A9-3B490816243D`. Boot it with `xcrun simctl boot`. There is no
  Simulator.app on this Xcode, so screenshots are `xcrun simctl io <id> screenshot`.
- Copy the probe `/private/tmp/claude-502/s/208359365349/scratchpad/5694-shots/dialog_kinds_probe_test.dart.txt` to
  `mobile/integration_test/dialog_kinds_probe_test.dart` in the tester's worktree. Never commit it. Set `shots` to the
  tester's own scratchpad.
- Changes to the probe:
  - Each kind's frame carries `'line'`, with the 17 lines from `cli/src/lib/dialogLines.ts` (copied in, or read by
    that file's absolute path).
  - Add an agent `k-old` with a `trust` dialog and no `line`.
  - Log `line=` in place of `prompt=`.
  - After Find, send `turn_ended` for `k-trust` and log its state. Then send
    `commander_question_close {requestId: 'req-trust'}` and log it again.
- Run in `mobile/`: `flutter test integration_test/dialog_kinds_probe_test.dart -d 9BE59D25-05D2-4C63-A8A9-3B490816243D`,
  answering its `PROBE-SHOT` lines as before.
- What a person should see, for each kind:
  - The agent is waiting with its line: `STATE ... blocked=true line="<line>"`. `k-old` shows `line="Needs you"`.
  - Home's title counts it (`<n> asking`), and the machine's list says `Waiting for you`.
  - Find's `needs you` row reads `asking · "<line>"`.
  - A notice shows with title `Agent <kind>` and the line as its body.
  - After `turn_ended`, `k-trust` is still waiting. After its close, it is not, and its notice is gone.
- The Harnesses list and the agent page draw no question state, as today (out of scope).

**The daemon's frame end to end:** `cli/e2e/dialogNeedsYou.e2e.ts` (Task 1) runs in PR CI's `linux-e2e`, which runs
a PR's own e2e files. No full **CLI end to end** run is needed. The change adds one field to one frame. The other
dialog e2e files match that frame with `toMatchObject`, and the devices, which name kinds from the same table, are
unchanged.

**What PR CI does not run, for the areas this branch touches:**
- `npm run test:core` (cli-core) is needed for `cli/src/core/questions.ts`, `architecture.coreFiles.txt` and
  `architecture.coreSpecs.txt`. It runs on the **Mac Studio, through the leader**, never on this MacbookPro, because
  the core's specs include Codex ones and a Codex climb runs here. Its receipt (`python3 scripts/local-checks.py --run`
  on that clean head) goes into the PR body before Ready.
- Desktop tests on macOS: none. No macOS-specific Desktop code changes, and PR CI runs the Desktop suite on Linux.
- None of the other rows apply: the serial, PTY or login-shell code, Codex hook trust, guest sharing, the VS Code
  extension, the Device app, the TUI, OS images.

**Local gates:** `python3 scripts/local-checks.py --list` was run over every path in the Files table. It answered:

```json
{"cli-core": {"command": "npm run test:core", "cwd": "cli", "platform": "macos"}}
```

**Core review:** Builder07 reviews the core change (`core/questions.ts`, `lib/dialogLines.ts`, the core's two lists)
at the final head. This is not a task in this plan.

**Platforms for the PR:**
- The CLI on macOS, Linux and Windows. The frame is the same on each.
- The Desktop on all three. Its Flutter tests run on CI's Linux.
- The phone on iOS and Android. Its Flutter tests run on CI, and the simulator check runs on iOS.
