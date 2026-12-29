# Phone sample: its own chat (#6230 step 2) Implementation Plan

> **For agentic workers:** REQUIRED: follow docs/joining/phases.md phase 3 to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the phone's sample, every agent's chat opens through the real chat screen, its turns told from the same
script its terminal is played from, and Send, Stop and the question card work there.

**Architecture:** The sample's in-process machine (`SampleRuntime`/`SampleConnection`) becomes one more chat source:
it answers `session_get` with events made from each harness's transcript, and as the harness appends to that
transcript it tells the same events live, through the app's ordinary machine-event handler, the one a socket's
frames reach. The chat's Send, Stop and answer already arrive at the sample as a `message` frame, an Esc and a digit
(`SampleHarness.submit`, `interrupt`, `keys`), so they change the one script's state and the terminal and the chat
both draw that. Step 1's guards come out. The sample holds the real Chat UI choices while it is open, as it holds the
real New form (`_realDraft`), so nothing it chooses is saved.

**Tech Stack:** Flutter/Dart (mobile/), `flutter_test` widget tests on a fake clock.

**Spec:** issue #6230 (`gh issue view 6230 --comments`: the body's "Done when" and the PM's approval) and the leader's
and PM's decisions 1-6 in the planner brief, restated in Global Constraints. There is no other spec.

## Global Constraints

- One script: the terminal and the chat are drawn from the same `SampleHarness` transcript and `LiveState`. No
  chat-only state, no second copy of the turns.
- Through the real chat screen (`chat/chat_view.dart`); the sample brings content only. No sample check is added to
  `lib/chat/` or to the app's session path; the sample is reached only through its own connection and the event door
  of Task 4.
- Step 1's guards go: `_chatFor` in `mobile/lib/phone/terminal_page.dart` and Settings ▸ Chat UI in
  `mobile/lib/phone/settings_page.dart`. The removed test "in chat, Stop shows while a harness works, and stops it"
  comes back as it was (`git show 3b8239be0f -- mobile/test/sample_mode_test.dart`).
- In mobile/lib/phone/terminal_page.dart (#6210, Builder10, is changing sending and stopping there): only lines
  2250-2255 (`_chatFor`) and 1326-1332 (`_scheduleEndCard`). Send (`_sendChat` 2316-2333), `_sessionForInput`
  (2562-2578), `_interrupt` (5443-5466) and the composer (4355-4420) are not touched.
- The name of an agent started without a task: "your own" (exact copy).
- Platforms: iPhone and Android, mobile only. Nothing is stored or synced. It goes in phone build 106's batch, with no
  pull request of its own. No new UI element, so the design doc and its gallery do not change.
- No fixed sleeps in tests: the sample runs on its host's timers, and tests move the fake clock (`settle`).

## Review Focus

1. A message sent in the chat while refactor-db's question is up: the harness keeps it until the dialog goes
   (`SampleHarness._waiting`). The chat must show it waiting, then show it and its reply once the question is answered.
   Test in Task 4.
2. fix-login never stops working, so its transcript trims past `SampleHarness.maxEntries` (120). Tool ids and page
   cursors must not move when the front drops off, or the chat's rows jump and tools show twice. Test in Task 1.
3. Switching an agent between chat and terminal mid-turn: both show the same latest line. Test in Task 4.
4. Leaving the sample after changing Settings ▸ Chat UI or one agent's Show chat there: the real app's choice is what
   it was before, in memory and in its file. Tests in Tasks 2 and 5.
5. An entry appended while the chat's first `session_get` is still on its way: it shows once, not twice and not never.
   Test in Task 4.

---

### Task 1: The sample answers `session_get` from each harness's script

**Effort:** medium. **Depends on:** none.

**Files:**
- Create: `mobile/lib/demo/sample_session.dart`
- Modify: `mobile/lib/demo/sample_harness.dart` (entry numbers), `mobile/lib/demo/sample_runtime.dart` (`_request`)
- Test: `mobile/test/sample_session_test.dart` (new)

**Interfaces:**
- Produces, in `sample_harness.dart`: `int get firstNumber` on `SampleHarness`: the number of the transcript's first
  entry, which is how many have dropped off its front. `_append` adds what it trims. Entry `i` of `transcript` is
  number `firstNumber + i`, for as long as the harness lives.
- Produces, in `sample_session.dart`:
  - `List<Map<String, dynamic>> sampleEventsOf(SampleEntry entry, int number)`: the session events a real engine
    records for one entry, each `{'type': …, 'payload': {…}}`, oldest first. Tool ids are `'sample-tool-$number'`.

    | entry | events |
    |---|---|
    | `UserEntry(text)` | `user_message {content: text}` |
    | `SayEntry(text)` | `text_delta {content: text}` |
    | `ToolEntry(tool, arg, out, outcome)` | `tool_start {id, tool, input: {key: arg}}`, then `tool_end {id, isError: true when outcome != ok}`; `key` is `command` for Bash, `file_path` for Read and Write, `query` for the rest (Search) |
    | `DiffEntry(file, lines)` | `tool_start {id, tool: 'Edit', input: {file_path: file, old_string: the ' ' and '-' lines' code joined by '\n', new_string: the ' ' and '+' lines' code}}`, `tool_end {id}` |
    | `TodoEntry(items)` | `tool_start {id, tool: 'TodoWrite', input: {todos: [{content: text, status: done ? 'completed' : 'pending'}]}}`, `tool_end {id}` |
    | `BannerEntry`, `NoteEntry` | none: the chat has no row for them |
  - `Map<String, dynamic> sampleSessionPage(SampleHarness harness, {required int limit, String? before})`: whole
    entries only, never a tool's start without its end. The page is the newest entries whose events number at most
    `limit`, with at least one entry while any with events remain, ending before entry number `int.tryParse(before)`
    (all when null or unreadable). It returns `{'events': […], 'hasMore': an older retained entry has events,
    'oldestCursor': '<number of the page's first entry>'}`.
- Produces, in `sample_runtime.dart`: `_request` answers `session_get` for the harness on that machine whose
  `agent['sessionId']` is `payload['sessionId']`, with `limit` = `payload['limit']` (80 when absent). With no such
  harness it throws `WsRequestFailure(responseType: 'session_get_result', code: 'SESSION_NOT_FOUND')`.

- [ ] **Step 1: Write the failing tests** in `mobile/test/sample_session_test.dart`, using
  `SampleRuntime().connectionFor(…).request('session_get', payload: {...})`:
  - `'session_get reads each harness's turns from its script'`: for refactor-db, `events` as `(type, payload)` equal
    `user_message {content: 'split the sessions table so tokens live in their own table'}`, a `text_delta` starting
    "I'll split", `tool_start {id: 'sample-tool-2', tool: 'Read', input: {file_path: 'db/schema.sql'}}`, its
    `tool_end`, `tool_start` Write with `file_path: 'db/migrations/0042_split_sessions.sql'`, its `tool_end`, and a
    `text_delta` starting "The migration is written". `hasMore` is false. For each of the other four seeds
    (fix-login, api-tests on `sample-studio`; docs-site, mobile-ui on `sample-laptop`) the first event is that seed's
    `UserEntry` as `user_message`. A `DiffEntry` in api-tests gives `tool: 'Edit'` with
    `file_path: 'tests/rate-limit.test.ts'`.
  - `'pages are whole entries, read back by their cursor'`: with `limit: 3`, refactor-db's newest page holds 3 events
    or fewer and never a `tool_start` without its `tool_end`, and has `hasMore: true`. Reading on with
    `before: oldestCursor` until `hasMore` is false gives, joined oldest first, the same events as one read with
    `limit: 80`.
  - `'ids and cursors stay as the transcript trims'` (Review Focus 2), a `testWidgets` on the fake clock: queue 25
    `submit('show the diff')` on docs-site and pump until `harness.firstNumber > 0`. One tool's id read before the
    trim is read after it at the same entry, and the oldest page's `oldestCursor` is `'${harness.firstNumber}'` or
    later.
  - `'a session no harness has is refused'`: `code` is `'SESSION_NOT_FOUND'`.
- [ ] **Step 2: Run and see them fail.** `cd mobile && /Users/macken/harnesses/flutter/bin/flutter test
  test/sample_session_test.dart`. Expected: FAIL with `UNSUPPORTED` from `session_get`.
- [ ] **Step 3: Implement** `firstNumber`, `sampleEventsOf`, `sampleSessionPage` and the `session_get` case as above.
- [ ] **Step 4: Run them, and the sample's other tests.** `flutter test test/sample_session_test.dart
  test/sample_runtime_test.dart test/sample_mode_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: session_get reads each harness's turns from its script (#6230)`.

### Task 2: The sample holds the real Chat UI choices while it is open

> **Replaced in the final review (leader, A):** a hold on the one global store still let the real app's pages under
> the sample turn to chat and read their computers. The sample now has a Chat UI store of its own, in memory, starting
> from the real default, read through `SampleMode.chatViewOf(context, notifier)` (the global store everywhere else);
> `holdUnsaved` went out again. The task text below is what was first built.

**Effort:** high (stored data). **Depends on:** none.

**Files:**
- Modify: `mobile/lib/chat/chat_view_store.dart`, `mobile/lib/demo/sample_mode.dart` (`_SampleModeScreenState`)
- Test: `mobile/test/chat/chat_view_store_test.dart` (new)

**Interfaces:**
- Produces: `VoidCallback ChatViewStore.holdUnsaved()`. Once it is called, choices (`setChatByDefault`,
  `setShowsChat`) are kept for this run only and nothing is written to storage. The returned call puts back the
  default and the per-agent choices as they were when it was held, and notifies listeners. One hold at a time:
  assert none is held already.
- `_SampleModeScreenState.initState` holds (`_releaseChatView = chatViewStore.holdUnsaved()`) beside `_realDraft`;
  `dispose` releases. The sample starts from the real app's choice and leaves it as it was.
- However the sample goes (leader, on the issue): Leave, or taken away without Leave (a sign-in, the route replaced),
  `dispose` releases; the app closed while it is open wrote nothing, so the next start reads the real choice.

- [ ] **Step 1: Write the failing test** `'choices made while held are not saved, and the release puts back the ones
  before'`: a `ChatViewStore(storage: MemoryKeyValueStore())` (from `test/voice_fakes.dart`). After
  `setChatByDefault(true)`, hold, then `setChatByDefault(false)` and `setShowsChat('m', 'a', true)`. While held:
  `chatByDefault` is false and `showsChat('m', 'a')` is true, and storage still reads `chat_ui_default == 'chat'` and
  `chat_ui_agents == '{}'`. After release: `chatByDefault` is true, the override is gone, storage is unchanged, and a
  listener was told.
  And in `sample_mode_test.dart`, `'Chat UI set in the sample is put back however the sample goes'`: open the
  sample over a real choice of terminal, set Settings ▸ Chat UI on in it (with `chatViewStore.setChatByDefault(true)`
  until Task 5 brings the row back), then take the sample away without Leave (`tester.pumpWidget` of another tree):
  `chatViewStore.chatByDefault` is false again and its storage still reads terminal.
- [ ] **Step 2: Run, see it fail.** `flutter test test/chat/chat_view_store_test.dart`. Expected: FAIL, `holdUnsaved`
  is not defined.
- [ ] **Step 3: Implement** `holdUnsaved`, and wire it in `SampleModeScreen`.
- [ ] **Step 4: Run** `flutter test test/chat/ test/sample_mode_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: its chat choices last only while it is open (#6230)`.

### Task 3: Show chat comes back in the sample, and every agent's chat opens

**Effort:** medium. **Depends on:** Task 1 (the history), Task 2 (Show chat would otherwise save sample agents into the
real file).

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart` lines 2250-2255 only. Delete the line
  `      SampleMode.maybeOf(context) == null &&` and the doc comment's second sentence ("Not in the sample, which has no
  chat yet: its choice showed "Couldn't load the chat." (#6230)."). Keep the first sentence.
- Test: `mobile/test/sample_mode_test.dart`

**Interfaces:** consumes Task 1's `session_get`.

- [ ] **Step 1: Write the failing tests** in `sample_mode_test.dart`:
  - Replace step 1's `'the sample offers no chat, and opens terminals with Chat UI on'` with `'every sample agent's
    chat opens with the turns its terminal shows'`, with `chatViewStore.storageForTest = MemoryKeyValueStore()`. For
    each agent below: `open(tester, agent, machine)`, tap `ValueKey('terminal-title')`, tap 'Show chat', settle 2 s.
    Expect `ChatTranscriptView` found, "Couldn't load the chat." not found, and inside the chat (`find.descendant(of:
    find.byType(ChatTranscriptView), …)`, `findRichText: true`) the user line and the answer. Its first run of two
    tools is folded: the tool's words below are not shown until that run (`ChatRunRow`) is tapped, and are shown
    after.

    | machine / agent | user line contains | answer contains | tool in its first folded run |
    |---|---|---|---|
    | studio / sample-fix-login | `log users out after exactly an hour` | `reproduce it first` | `src/auth/session.ts` |
    | studio / sample-refactor-db | `split the sessions table` | `The migration is written` | `db/schema.sql` |
    | studio / sample-api-tests | `run the API tests and fix anything flaky` | `All 58 API tests pass` | `npm test -- api` |
    | laptop / sample-docs-site | `dark-mode toggle to the docs header` | `add the toggle to the header` | `npm run build` |
    | laptop / sample-mobile-ui | `show the machine name under each harness` | `Each row in Find now shows its machine` | `flutter test test/find_test.dart` |
  - Bring back `'in chat, Stop shows while a harness works, and stops it'` from
    `git show 3b8239be0f -- mobile/test/sample_mode_test.dart`, with this added after the stop (leader, on the
    issue): the chat shows the turn ended, with no working row left and Send offered again in its composer. No
    "Stopped after Xs" is expected in the sample's chat for 106 (open question 3, answered).
- [ ] **Step 2: Run, see them fail.** `flutter test test/sample_mode_test.dart`. Expected: FAIL, 'Show chat' is not
  found and no `ChatTranscriptView`.
- [ ] **Step 3: Implement** the two deletions in `terminal_page.dart` 2250-2255.
- [ ] **Step 4: Run** `flutter test test/sample_mode_test.dart test/sample_session_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: every agent's chat opens, told from its script (#6230)`.

### Task 4: What a harness does is told live to its chat: Send and the question card there

**Effort:** high (live events racing the chat's page read; the app's event handler). **Depends on:** Task 1
(`sampleEventsOf`, `firstNumber`), Task 3 (its click-throughs open the chat).

**Files:**
- Modify: `mobile/lib/state/app_state.dart`: one method beside `_handleEvent` (~12909)
- Modify: `mobile/lib/demo/sample_notifier.dart`, `mobile/lib/demo/sample_runtime.dart` (`appended`,
  `SampleConnection`)
- Test: `mobile/test/sample_session_test.dart`, `mobile/test/sample_mode_test.dart`

**Interfaces:**
- `app_state.dart`: `@protected Future<void> machineEvent(String machineId, Map<String, dynamic> event) =>
  _handleEvent(machineId, event);`. Its comment says why: a connection the app did not dial (`connectionForTest`) is
  never wired to `_handleEvent`, and the sample's computers are such connections.
- `SampleNotifier`: `Future<void> told(String machineId, Map<String, dynamic> event) => machineEvent(machineId,
  event);`.
- `SampleConnection`: its constructor's `onEvent` is `(event) => runtime.notifier.told(machineId, event)`.
  `void tell(Map<String, dynamic> event)` calls `onEvent(event)` on a later microtask, as its requests answer (the ⚠️
  note in `SampleConnection`).
- `SampleRuntime.appended(harness, entries)`, besides writing to its streams: for entry `i` of `entries` (number
  `harness.firstNumber + harness.transcript.length - entries.length + i`), each event of `sampleEventsOf` goes to
  `_connectionFor(harness.machineId).tell` as `{'type': t, 'agentId': id, 'dbSessionId': sessionId, 'payload':
  {...payload, 'agentId': id, 'sessionId': sessionId}}`, where `sessionId = harness.agent['sessionId']`.
- Only content events are told (`user_message`, `text_delta`, `tool_start`, `tool_end`), never `turn_started`,
  `turn_ended` or `turn_summary`. The sample already says it is working and its ends directly (`workingChanged`,
  `turnEnded`); told as turns too, every end would be announced twice and the 12 s turn watchdog would need
  heartbeats. A comment on `appended` says so.

- [ ] **Step 1: Write the failing tests** in `sample_session_test.dart` (`testWidgets`, fake clock, `SampleRuntime`
  disposed at the end):
  - `'what a harness does is told to its open chat as it plays'`: `runtime.notifier.chatConversations.open(
    'sample-laptop', 'sample-docs-site', 'session-sample-docs-site')`, pump until its first page lands, then
    `submit('show the diff')` and pump 8 s. Its `items` hold, in order: a user item 'show the diff'; an assistant item
    'Here is what changed.'; a tool item `tool == 'Bash'` whose text contains `git diff --stat`; a tool item
    `tool == 'Edit'`; and a last assistant item starting 'That is the whole diff'.
  - `'an entry appended while the first page is read shows once'` (Review Focus 5): `open(...)`, then `submit(...)`
    before any pump. After pumping 8 s the user item 'show the diff' appears exactly once.
  - In `sample_mode_test.dart`, with Chat UI on (`storageForTest`, `setChatByDefault(true)`, reset in a tearDown),
    `'in chat, a message sent to each sample agent gets its reply there'`: for fix-login, api-tests, docs-site and
    mobile-ui, enter 'show the diff' in the chat composer's `TextField`, tap Send and settle 10 s. The chat shows the
    user line, 'Here is what changed.' and 'That is the whole diff', and `screenOf` shows the same reply. Then New with
    a first task (`startOwn`): that harness's chat shows 'fix the flaky test' and its reply's last words, as its
    terminal does.
  - `'in chat, refactor-db's question is answered from its card'`: open refactor-db, where the card shows 'Yes'.
    Before answering, Send 'show the diff' (Review Focus 1): the chat shows it waiting, with no reply. Tap the card's
    'Yes' and settle 15 s. `notifier.questionFor(_studio, 'sample-refactor-db')` is null, the chat shows 'Migration
    applied', and once that turn ends it shows 'show the diff' with 'That is the whole diff'.
  - `'chat and terminal tell the same turn'` (Review Focus 3): fix-login in chat, settle 6 s while it works. The newest
    `SayEntry` in `harness.transcript` is in the chat; 'Show terminal', and it is in `screenOf(...)` too.
- [ ] **Step 2: Run, see them fail.** Expected: FAIL. The unit tests' items end at the seed's last answer, and the
  click-throughs see no reply in the chat. Any gap a click-through shows beyond the events is fixed in
  `mobile/lib/demo/` only. A gap that needs code outside it goes back to the leader.
- [ ] **Step 3: Implement** the door, `told`, `tell` and `appended` as above.
- [ ] **Step 4: Run** `flutter test test/sample_session_test.dart test/sample_runtime_test.dart
  test/sample_mode_test.dart test/chat/`. Expected: PASS. The 'leaving sample mode cancels timers' test stays green.
- [ ] **Step 5: Commit** `Phone sample: what a harness does is told to its chat as it plays (#6230)`.

### Task 5: Settings ▸ Chat UI comes back in the sample

**Effort:** medium. **Depends on:** Task 2 (the hold), Task 3 (without it the switch still opens terminals).

**Files:**
- Modify: `mobile/lib/phone/settings_page.dart` lines 211-215. The `if (_sample(context) == null) ...[ … ]` wrapper
  goes and its two rows stay; the comment line "Not in the sample, which has no chat yet (#6230)…" goes.
- Test: `mobile/test/sample_mode_test.dart`

- [ ] **Step 1: Write the failing test** `'Settings ▸ Chat UI in the sample opens its agents as chat, and leaving puts
  the choice back'` (Review Focus 4). Start with `storageForTest` and the real default off. Open the sample, go to
  Settings, scroll to 'chat ui' and turn on 'Open agents in Chat UI'. Open fix-login: `ChatTranscriptView` is found.
  Then Settings, 'Leave the sample': `chatViewStore.chatByDefault` is false and the storage reads what it read before
  the sample.
- [ ] **Step 2: Run, see it fail.** Expected: FAIL, 'chat ui' is not found.
- [ ] **Step 3: Implement** the deletion.
- [ ] **Step 4: Run** `flutter test test/sample_mode_test.dart test/settings*`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: Settings ▸ Chat UI again (#6230)`.

### Task 6: An agent started without a task is named "your own"

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `mobile/lib/demo/sample_runtime.dart` (`_create`: the name fallback `'harness-${number + 5}'`, which
  `Agent.displayName` reads as "Untitled Pane")
- Test: `mobile/test/sample_runtime_test.dart`, `mobile/test/sample_mode_test.dart`

**Interfaces:** with no task, or a task with no slug (`sampleSlug` null, e.g. "fix it"), the name is 'your own'. Each
later such harness in the same sample is 'your own 2', 'your own 3' (open question 2).

- [ ] **Step 1: Write the failing tests:**
  - in `sample_runtime_test.dart`, `'a harness started without a task is named your own'`: `agent_create` with no
    `prompt` gives `agent.name == 'your own'` and `Agent.fromJson(...).displayName == 'your own'`; a second gives
    'your own 2'; `prompt: 'fix it'` gives the next one.
  - in `sample_mode_test.dart`, `'the closing card names one's own harness'`: New with no task (the `startOwn` steps
    without `enterText`), settle 10 s, and 'started your own' is found while 'Untitled Pane' is not.
- [ ] **Step 2: Run, see them fail.** Expected: FAIL with 'harness-6' / 'started Untitled Pane'.
- [ ] **Step 3: Implement** the fallback name.
- [ ] **Step 4: Run** `flutter test test/sample_runtime_test.dart test/sample_mode_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: one's own harness started without a task is "your own" (#6230)`.

### Task 7: The keyboard goes down when the closing card comes

**Effort:** medium. **Depends on:** Task 3 (its chat case needs the chat offered).

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart` lines 1326-1332 only (`_scheduleEndCard`). In the timer, after the
  `sample.endCardSeen = true;` line and before `setState(() => _showEndCard = true);`, add `_dismissInput();`. It is
  the page's own way to put the keyboard away (`dismissKeyboardForSwipe`, not a bare `unfocus`; see its ⚠️ at
  3367-3370).
- Test: `mobile/test/sample_mode_test.dart`

- [ ] **Step 1: Write the failing test** `'the keyboard goes down when the closing card comes'`, run twice, once in
  the terminal and once with Chat UI on. Start one's own harness with a task. Raise the keyboard: tap the terminal's
  prompt (as `'words typed in the sample…'` does), or the chat composer's `TextField`, and check
  `tester.testTextInput.isVisible` is true. Settle 10 s. 'That’s Harness.' is found and
  `tester.testTextInput.isVisible` is false.
- [ ] **Step 2: Run, see it fail.** Expected: FAIL, the keyboard is still visible under the card.
- [ ] **Step 3: Implement** the one line.
- [ ] **Step 4: Run** `flutter test test/sample_mode_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** `Phone sample: the keyboard goes down when the closing card comes (#6230)`.

---

## Verification

All of it is local. The sample needs no backend, computer or account: it answers in-process.

1. **Whole phone suite, both time zones** (Mac Studio, `cd mobile`):
   `TZ=UTC /Users/macken/harnesses/flutter/bin/flutter test` and
   `TZ=Asia/Ho_Chi_Minh /Users/macken/harnesses/flutter/bin/flutter test`. All pass, the recorded flaky rows aside.
2. **Desktop parity:** `cd desktop && /Users/macken/harnesses/flutter/bin/flutter test
   test/p2p/mobile_parity_test.dart`. Passes.
3. **Analyze and format:** `cd mobile && /Users/macken/harnesses/flutter/bin/flutter analyze`, with no issues, and
   `dart format --set-exit-if-changed` on the changed Dart files.
4. **A tester's look** (tester, an iPhone simulator wiped first, on this Mac; a fresh test account with no computer,
   never Ken's own). Android is not looked at here (no emulator on our Macs): the leader asks for it with the batch. Settings ▸ Try the sample:
   - For each of fix-login, refactor-db, api-tests, docs-site and mobile-ui: … ▸ Show chat. Its turns, folded tools
     (tap to open) and answers are the ones its terminal shows. Show terminal goes back.
   - docs-site in chat: send "show the diff" and see its reply there.
   - fix-login in chat: Stop shows, and it stops.
   - refactor-db in chat: the card's Yes answers it, and the migration goes on in the chat and in its terminal.
   - Settings ▸ Chat UI on: agents open as chat. Leave the sample: the real Settings ▸ Chat UI is as it was.
   - New Harness with no task: the closing card says "started your own", and the keyboard is down when it comes.
     Set up my computer still opens "On your computer, go to".
5. **What PR CI does not run:** none. The branch touches only `mobile/`, and no row of
   [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run) covers it. `mobile-checks` runs on
   the batch.
6. **Local gates:** `python3 scripts/local-checks.py --list mobile/lib/demo mobile/lib/phone mobile/lib/chat
   mobile/lib/state mobile/test` prints `{}`, so none is required.

## Noted, not done

- `AppNotifier` has two `@visibleForTesting` names for the same door, `handleMachineEventForTest` and
  `handleEventForTest` (app_state.dart ~13371 and ~13400). Task 4 adds the protected one the sample needs and leaves
  them as they are.

## Open questions (answered by the leader on the issue)

1. Chat UI set in the sample ends on leaving, and also when the sample goes another way (Task 2).
2. A second harness without a task is 'your own 2' (Task 6).
3. No "Stopped after Xs" in the sample's chat for 106; the chat still shows the turn ended (Task 3's Stop test).
