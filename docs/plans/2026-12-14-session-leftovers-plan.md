# Desktop and phone terminal sessions: an unnamed taker, an early take, a leaked heartbeat (#5358) Implementation Plan

> **For agentic workers:** REQUIRED: execute this plan as docs/joining/phases.md phase 3 says, task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three fixes, each covering its whole cause.
1. On both apps, a gesture not aimed at a taken-over pane whose taker nobody named asks politely and never forces it.
2. On the Desktop, a take on a watcher always sends its open, and a reopen that sends nothing claims nothing.
3. On the Desktop, one heartbeat runs per stream, and none after dispose.

**Architecture:**
- **(1)** `TerminalSession.takenByUnknown` (Desktop) names the state. The Desktop's `_openPaneFor`, `takeControlOf`,
  `retakeTakenOverPanes` (Task 4) and `TerminalPanel._autoTakeControl` (Task 5) send an arrival there:
  `_armOpen(…, AttachIntent.person)`, then a plain `reopen()`. The phone's `_openPaneFor` and `takeControlOf` do the
  same with its own `_armOpen` (Task 6).
- **(2)** The Desktop's `TerminalSession.reopen` takes the phone's rule (Task 3).
- **(3)** One `cancel()` in the Desktop's `terminal_ready` (Task 2).
- A Flutter test clicks through (1) as a person does (Task 1).

**Tech Stack:** Dart/Flutter (`flutter_test`, `fake_async`).

**Spec:** `docs/plans/2026-12-14-session-leftovers-design.md` (approved by Diego-lead). Read both.

## The leader's answers (Diego-lead, 2026-12-14: "go, 7 tasks, with your three picks. Drop the Docker e2e.")

1. **Focus by keys and a tab switch are a plain pick or a tab arrival.** On a `takenOver` pane with no taker named they
   ask politely (Task 5).
2. **No UI change.** The band keeps "Taking control…" while the polite ask is out.
3. **The by-hand check is Diego's, after the release**, as for #5348.
4. **The Docker-based local e2e (`test-terminal-local-e2e.sh`) is dropped** from Verification.

## Global Constraints

- Desktop (`desktop/`) and phone (`mobile/`) only. Nothing changes in the CLI, backend, daemon core
  (`cli/src/core/`), design system, gallery or copy.
- The band and chip copy stays exactly as it is: `Another app took control of this terminal`, `<name> took control of
  this terminal`, `Take control`, `Taking control…`, `Reconnect`.
- **Rule (1), both apps:**
  - A `takenOver` pane whose taker is unknown (`takenOverBy == null`) gets an arrival from a gesture not aimed at it:
    polite first, then a take unless the answer names a guest. Never forced. Two things leave it in that state: a
    polite open refused with `CONTROL_LEASE_HELD`, or a `TERMINAL_TAKEN_OVER` with no `takenBy` or a malformed one.
  - The gestures not aimed at it: a pick, a click in another pane (`retakeTakenOverPanes`), a tab arrival, and
    Start with files (`takeControlOf`).
  - What stays forced (#5082): Take control on that pane, a click in it, ⏎ on it, and its header chip.
  - A `takenOver` pane whose taker is named and is not a guest stays forced on every gesture (the leader's answer on
    #5348).
- **Rule (2), Desktop:**
  - A claim is raised only with the open it rides.
  - `reopen(force: true)` on a watcher sends a fresh forced open, whatever its status: `opening` between
    `terminal_ready` and the keyframe, or `resyncing`. This is the phone's rule (mobile `terminal_session.dart`
    :643-656).
  - A `reopen` that sends nothing leaves `takeover` and a pending arrival as they were.
  - `_openPaneFor` returns true only when it sent an open.
  - #5357's "a second gesture while an arrival's open is out sends nothing more" stays true: until it is answered, an
    arrival's open is not a watcher.
- **Rule (3), Desktop:** `terminal_ready` cancels `_heartbeat` before it arms a new one, as the phone does (mobile
  `terminal_session.dart` :972).
- A machine without `noTakeover` (`MachineState.terminalNoTakeoverAvailable == false`) is unchanged. There, `_armOpen`
  raises the claim on a person's open, and an older daemon takes on every open anyway.
- Platforms: the Desktop on macOS, Linux and Windows, and the phone on iOS and Android. This is shared Dart with no
  platform branch, and the tests run on the Mac Studio.
- **Running tests:**
  - From `desktop/` or `mobile/`: `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4 <files>`.
    Name only the files a task names, and never run the full suite.
  - No fixed sleeps: `tester.pump(duration)` or `fakeAsync` for anything timed.
  - Dependencies are already resolved in the main checkout (`flutter pub get --offline` was done).
- **Formatting:**
  - `dart format <file>` on the files you change, and keep only your own lines.
  - This Flutter's formatter also rewrites some untouched lines (desktop `lib/state/app_state.dart` ~:12438 and
    `test/pane_retry_test.dart`). Revert those hunks.
  - Never `dart format lib test`, and never `git add desktop/` or `git add mobile/`. Check each commit's file list.
- **Commits:**
  - Every commit carries the brief's `Harness-Agent` trailer.
  - A red test commits first, as `test: … (red) (#5358)`, then its fix.
  - A red run whose fix has already landed on the branch is taken in a detached worktree at the base `4c8d607723`, with
    only that test file copied in and its app's `.dart_tool` cloned from the main checkout (`cp -c -R`). Remove the
    worktree after.

## Review Focus

1. **Take control, a click or ⏎ on a pane nobody named.** The same gesture also runs the app-wide retake first
   (`_takeControl`, terminal_panel.dart ~:984-1000), and that retake now sends arrivals. Expect one forced open on the
   aimed pane and polite opens on the others. Tests: Task 4 (n), (o); Task 1 step 6.
2. **A second gesture while the polite open on such a pane is out** (a pick, then Take control; a click elsewhere
   twice). Expect one polite open, whose answer decides. Test: Task 4 (g).
3. **An older `noTakeover` CLI that refuses every polite open while someone holds the terminal.** Expect one polite
   open per gesture, and the pane stays `takenOver`: no loop, no `error`, no retry sweep. Tests: Task 4 (f); Task 1
   steps 3-5; Task 3 (e).
4. **Take control pressed twice on a watcher before its first screen** (or a tab switch, then a click). Expect one
   forced open, then nothing more while it opens. Test: Task 3 (f).
5. **A duplicate `terminal_ready` for an arrival's polite open** (the open-timeout path resends the same request).
   Expect at most one take and one heartbeat. Test: Task 2 (b).

---

## Files

| File | Tasks | Change |
|---|---|---|
| `desktop/test/closed_guest_pane_flow_test.dart` | 1 | the click-through: a second `testWidgets` |
| `desktop/lib/terminal/terminal_session.dart` | 2, 3, 4 | heartbeat cancel; `reopen`, the arrival take, the `CONTROL_LEASE_HELD` branch; `takenByUnknown` |
| `desktop/test/terminal_session_test.dart` | 2, 3 | session-layer tests |
| `desktop/lib/state/app_state.dart` | 3, 4 | `_openPaneFor` (null branch; `takenOver` branch), `takeControlOf`, `retakeTakenOverPanes` |
| `desktop/test/watcher_take_test.dart` (new) | 3 | app-state tests for a take on a watcher |
| `desktop/test/harness_attachments_test.dart` | 3, 4 | Start with files on a watcher before its screen; the flipped test; an unnamed taker |
| `desktop/lib/widgets/terminal_panel.dart` | 4, 5 | `_takeControl` passes `except`; `_autoTakeControl` |
| `desktop/test/terminal_panel_guest_test.dart` | 3, 4, 5 | panel tests: a guest's take before the screen (3), guards (4), red focus tests (5) |
| `desktop/test/closed_guest_pane_test.dart` | 4 | app-state tests for a pane nobody named |
| `desktop/test/retake_taken_over_panes_test.dart` | 4 | the retake's arrival |
| `desktop/lib/state/attached_task_delivery.dart` | 4 | comment at ~:221-228 only |
| `desktop/design/super-terminal-interaction.md` | 4 | one clause at :176-181 |
| `mobile/lib/state/app_state.dart` | 6 | `_openPaneFor` (~:10047-10120), `takeControlOf` (~:10030-10042) |
| `mobile/lib/state/attached_task_delivery.dart` | 6 | comment at ~:152-159 only |
| `mobile/test/phone_guest_hold_test.dart` | 6 | app-state tests for a page nobody named |
| `mobile/test/attached_task_delivery_test.dart` | 6 | Start with files on a page nobody named |
| `mobile/test/terminal_session_protocol_test.dart` | 6 | two guard lines in an existing test |
| `mobile/test/state/pocket_terminal_test.dart` | 7 | guards: the phone's take on a watcher |

**Shared files, so these tasks never run at once:**
- Tasks 2, 3 and 4: `terminal_session.dart`.
- Tasks 2 and 3: `terminal_session_test.dart`.
- Tasks 3 and 4: `app_state.dart` and `harness_attachments_test.dart`.
- Tasks 3, 4 and 5: `terminal_panel_guest_test.dart`.
- Tasks 4 and 5: `terminal_panel.dart`.
- Tasks 1, 6 and 7 share no file.

**Dependencies:**
- Task 1: none. It is red on `main` and goes green after Task 5.
- Task 2: none.
- Task 3 → Task 2 (shared files).
- Task 4 → Task 3. It needs Task 3's rule (its arrival answers rely on it) and shares files with it.
- Task 5 → Task 4. It uses `takenByUnknown` and the retake's arrival.
- Task 6: none.
- Task 7: none. Its guards pass before and after Task 6.

The longest chain is 2 → 3 → 4 → 5.

**Tests that flip** (they assert a forced take on a `takenOver` pane with no taker named, where the new rule makes an
arrival):
- Desktop: one, `harness_attachments_test.dart` `'takes a pane another window took from this one'` (~:538). Task 4
  handles it.
- Phone: none. No phone test picks a page taken by nobody named and asserts the claim.
- Checked and unaffected:
  - These rigs leave `terminalNoTakeoverAvailable` false, so an arrival there still claims `takeover: true`, and they
    count opens only: `retake_taken_over_panes_test`, `terminal_control_banner_test`,
    `terminal_panel_guest_test.ownerTakesGuestPane`.
  - `attach_intent_test` sets its watchers to `controlling` by hand.
  - `dial_desk_test` and `pane_retry_test` send nothing.
  - `shared_terminal_watch_test` and `shared_harness_panel_test`: their forced reopens are on live watchers or dead
    panes.
  - On the phone: `focus_behavior_test` (its taker has no `kind`, and the gesture is a scroll, which is
    `takeControl`), `app_state_terminals_test`, `stale_socket_redial_test` and `phone_reclaim_test`.
- If another file fails, read why before changing it.

---

### Task 1: The Desktop click-through (red on `main`)

**Effort:** high. **Depends on:** none.

**Files:** Modify `desktop/test/closed_guest_pane_flow_test.dart`: add a second `testWidgets`, and widen the header
comment to cover it.

**Interfaces:** Uses only `main`'s API and the file's own helpers: `_Conn`, `_bound`, `_press`, `panelOf`,
`inPanel`, `sessionOf`, `opensOf`, `answer`, the 100 ms `step` and the setUp rig (`terminalNoTakeoverAvailable =
true`, agents `a0` and `a1`). Add one helper:
- `refuse(tester, agentId)`: `terminal_error {requestId: opensOf(agentId).last['requestId'], code:
  'CONTROL_LEASE_HELD'}` to the session, then `pump(step)`.

- [ ] **Step 1: Write** `'a pane taken by nobody named is asked for, not taken, until Take control'`. The view is
  1280×800, and the second tab `Build` is made in setup, as the first test does. Each step pumps at most `step`.
  1. `addAgentToSwarm` `a0` and `a1` (not awaited), mount `SwarmScreen(nativeTabs: false)`, and answer `a1`
     read-write with its keyframe (`answer`).
  2. `refuse(tester, 'a0')`, the polite first open's refusal. Expect, on `a0`: `Another app took control of this
     terminal`, a `Take control` button, and `sessionOf('a0').takenOverBy` null. Then clear `conn.opens`.
  3. Click in `a1`'s `TerminalView`. Expect exactly one `a0` open, with `takeover: false`. **This line fails on
     `main`:** that open is forced. Then `refuse(tester, 'a0')`. The band is unchanged and no further `a0` open goes
     out.
  4. A pick of `a0` by keys. First assert that `a0`'s tile is left of `a1`'s (`tester.getCenter(panelOf(...)).dx`),
     then `_press(tester, _bound(ShortcutAction.focusPaneLeft))`. Expect `app.focusedPane?.agentId == 'a0'`, and one
     more `a0` open with `takeover: false`. Then `refuse`.
  5. To `Build` and back, by `_bound(ShortcutAction.nextSwarm)` and `previousSwarm`, with `a0` focused. Expect one
     more `a0` open with `takeover: false`. Then `refuse`.
  6. Tap `a0`'s `Take control` (`inPanel('a0', find.widgetWithText(FilledButton, 'Take control'))`). Expect exactly
     one more `a0` open, with `takeover: true`.
  7. `answer(tester, 'a0', …)` read-write with its keyframe. Expect no `Take control` on `a0`, and
     `sessionOf('a0').status == controlling`.

  Across steps 3-5, expect no `a0` open with `takeover: true`, and no `a1` open after step 1. Tear down as the first
  test does: an empty widget, `app.dispose()`, `projects.dispose()`, then `pump(20 s)`.
- [ ] **Step 2: Run it red.** `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/closed_guest_pane_flow_test.dart`. Expect the new test to fail at step 3 (a forced open), and the first test
  to pass. If Tasks 4-5 have already landed, take this run at the base (Global Constraints).
- [ ] **Step 3: Commit:** `test: a pane taken by nobody named is asked, not taken, until Take control (red) (#5358)`.

---

### Task 2: One heartbeat per stream (Desktop)

**Effort:** high. **Depends on:** none.

**Files:**
- Modify `desktop/lib/terminal/terminal_session.dart`: the `terminal_ready` branch at ~:766-771.
- Test: `desktop/test/terminal_session_test.dart`.

**Interfaces:** No new API. `terminal_ready` calls `_heartbeat?.cancel()` before `_heartbeatTick = 0` and the new
`Timer.periodic`. Its comment says why, as the phone's at :965-971 does: the open-timeout path resends the same
`requestId`, so two answers can match before the first screen.

- [ ] **Step 1: Write the failing tests** in `terminal_session_test.dart`, next to the other `fakeAsync` tests.
  - (a) `'a second answer to the same open leaves one heartbeat, and none after dispose'`. This is the phone's test
    at `mobile/test/terminal_session_protocol_test.dart:372`, and it also counts live timers, as the leader asked.
    - Inside `fakeAsync`, build a session of its own with a recording `send`, and dispose it in the body, not in
      tearDown: setUp's `session` is disposed at tearDown.
    - `open()`, then `flushMicrotasks`. Answer `terminal_ready` twice with the same `requestId`: first with stream id
      `'aaaaaaaa-0000-4000-8000-000000000001'`, then with the file's `streamId`. Then send a keyframe for `streamId`
      (`output(0, …, keyframe: true, cols: 100, rows: 30)`) and `flushMicrotasks`. The keyframe cancels the
      watchdog, so only beats are periodic.
    - Expect `async.periodicTimerCount == 1`. Then `elapse(5 s)`, and expect one `terminal_alive` frame.
    - `dispose()`. Expect `async.periodicTimerCount == 0`. Then `elapse(20 s)`, and the `terminal_alive` count is
      still 1.
    - On `main`: two timers, two beats, one timer left after dispose, and beats after dispose. If another periodic
      timer turns out to be alive at either count, report it as a leak of its own; do not loosen the count.
  - (b) `'a second answer to an arrival's open takes once'` (Review Focus 5), a guard.
    - `armArrival()`, `open()`, then `readyAs({'readOnly': true, 'heldBy': {'kind': 'desktop', 'name': 'Mac
      mini'}})`. Expect two opens, the last forced.
    - Answer `terminal_ready` again with the first open's `requestId`. Expect still two opens, and the session
      `opening`.
    - It passes on `main`, and must still pass after Task 3 reroutes the arrival's take.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/terminal_session_test.dart`. (a) fails as described; (b) passes.
- [ ] **Step 3: Commit the red test:** `test: a second answer to the same open leaves one heartbeat (red) (#5358)`.
- [ ] **Step 4: Implement** as in Interfaces.
- [ ] **Step 5: Run** the Step 2 command. All pass.
- [ ] **Step 6: Commit:** `desktop: a second terminal_ready replaces its heartbeat, never leaks it (#5358)`.

---

### Task 3: A claim rides only the open it is sent with (Desktop)

**Effort:** xhigh. **Depends on:** Task 2 (shared files).

**Files:**
- Modify `desktop/lib/terminal/terminal_session.dart`:
  - `reopen` (~:520-542) and its doc comment;
  - the arrival's take in `terminal_ready` (~:773-794);
  - the `CONTROL_LEASE_HELD` branch (~:961-988).
- Modify `desktop/lib/state/app_state.dart`: `_openPaneFor`'s `terminal == null` branch (~:18794-18798).
- Test: `desktop/test/terminal_session_test.dart`, `desktop/test/watcher_take_test.dart` (new),
  `desktop/test/harness_attachments_test.dart` and `desktop/test/terminal_panel_guest_test.dart`.

**Interfaces:**
- **`Future<void> reopen({bool force = false, bool redial = true})`.** The signature is unchanged; the rule is new:
  - It returns at once, writing nothing, when the session is disposed. It does the same when the status is
    `opening`, `controlling` or `resyncing`, unless `force && watching`.
  - `force && watching` goes on whatever the status.
  - Only when it goes on to `_open` does `force` raise `takeover = true`.
  - Its doc says this, and that a reopen that sends nothing leaves the claim and a pending arrival as they were.
- **The arrival's take in `terminal_ready`** becomes `unawaited(reopen(force: true))`, replacing `takeover = true;
  unawaited(_open(…))`. Drop the comment that says why it could not use `reopen`. The log line stays. The arguments
  `_open` gets are the same as before.
- **The `CONTROL_LEASE_HELD` branch** loses `if (takeover) unawaited(reopen(force: true));` and its comment
  ("Somebody landed on this pane while the polite open was still out…"). Now nothing raises the claim while a polite
  open is out, so that line can never run. The other writers of `takeover = true` are `_armOpen`, which runs only
  right before an open is sent, and `reopen`, which now raises it only with its own open. A press that landed while the
  open was out is dropped, as #5357 drops it on an arrival.
- **`_openPaneFor`'s null branch** returns `existing.session != null` after `await _attachSession(existing)`.
  `_attachSession` declines silently when the machine is offline, the terminal unverified or the machine shared. Every
  other branch now sends whenever it calls `reopen`.
- **Every Desktop caller of `reopen(force: true)` was checked.** Each now sends on a watcher whatever its status, and
  none needs a code change of its own:

  | Caller | Test |
  |---|---|
  | `_openPaneFor` (Take control; Start with files through `takeControlOf`) | (f), (g) |
  | `selectSwarm`'s watcher loop, the tab arrival | (i) |
  | `retakeTakenOverPanes` | (h) |
  | `TerminalPanel._takeControl` on a shared guest pane | (s) |
  | the arrival's take | the `'an arrival'` group and Task 2 (b) |
  | `attached_task_delivery.dart`, through `takeControlOf` | Step 3 |

- [ ] **Step 1: Write the failing session tests** in `terminal_session_test.dart`: a group `'a take on a watcher
  (#5358)'`, using `readyAs` and `output`. Here `desktop` is `{'kind': 'desktop', 'name': 'Mac mini'}`.
  - (a) `'is sent before its first screen'`. `session.takeover = false`, `open`, then `readyAs({'readOnly': true,
    'heldBy': desktop})`. Expect `status == opening` and `watching`. `await session.reopen(force: true)`. Expect two
    opens, the last `takeover: true`.
  - (b) `'is sent while it resyncs'`. As (a), plus a keyframe `output(0, …, keyframe: true)` and then `output(2, …)`,
    a gap. Expect `status == resyncing` and `watching`. `reopen(force: true)`: two opens, the last forced.
  - (c) `'a reopen that sends nothing claims nothing'`. `ready()`, then a keyframe, so the session controls and does
    not watch, and `takeover` is false. `reopen(force: true)`: still one open, and `takeover` is false. Then
    `transportLost()` and `reopen()`: the last open has `takeover: false`.
  - (d) `'a Take control while an arrival's open is out leaves the arrival to its answer'`. `armArrival()`, `open`,
    then `reopen(force: true)`: one open. Then `readyAs({'readOnly': true, 'heldBy': desktop})`: two opens, the last
    forced. A second test does the same with `heldBy` Dana (`{'kind': 'guest', 'name': 'Dana'}`): one open, and
    `heldByGuest`.
  - (e) `'a Take control while a polite open is out leaves its refusal refused'`. `session.takeover = false`, `open`,
    then `reopen(force: true)`: one open. Then `terminal_error {requestId, code: CONTROL_LEASE_HELD}`: `status ==
    takenOver`, and still one open.
- [ ] **Step 2: Write the failing app-state tests** in a new `desktop/test/watcher_take_test.dart`, with the header
  comment "A take on a watcher sends its open whatever the watcher is doing (#5358)".
  - **Rig:** copy `closed_guest_pane_test.dart`'s rig:
    - `_Conn` recording `terminal_open` payloads;
    - `rig({noTakeover = true})` with agents `a0` and `a1`;
    - `forcedOf` and `finish`.
  - **Helper** `watcherBeforeScreen(app)`: a real `TerminalSession` for `a0`, adopted with `adoptSessionForTest`. Its
    `send` is `conn.sendTerminalFrame` and its `resyncTimeout` an hour.
    - `takeover = false`, `open()`, then `terminal_ready` read-only with `heldBy` a desktop, and no keyframe.
    - Expect `opening` and `watching`, then `conn.opens.clear()`.
  - **Helper** `resyncingWatcher(app)`: the same, plus a keyframe (seq 0) and an output at seq 2. Expect `resyncing`.
  - Use `testWidgets` (the pane-retry sweep is timer-driven).
  - **Tests (f)-(i), for each of the two helpers:**
    - (f) `'Start with files takes a watcher (<state>)'`. `await app.takeControlOf(app.panes.single)` returns true, and
      `forcedOf('a0')` has length 1. A second `takeControlOf` returns false, and the count is still 1 (Review Focus 4).
    - (g) `'Take control takes a watcher (<state>)'`. `selectAgent('m', 'a0', takeControl: true)`: one forced `a0`
      open.
    - (h) `'a click elsewhere takes a watcher (<state>)'`. `retakeTakenOverPanes()`: one forced `a0` open.
    - (i) `'a tab arrival takes a watcher (<state>)'`. `newSwarm()`, then `selectSwarm(<first tab>)`: one forced `a0`
      open.
  - (j) `'Start with files on a pane that cannot attach yet says it sent nothing'`. Set
    `terminalCapabilityAvailable = false` on `m`, then `addAgentToSwarm('m', 'a0')`. It places the tile and returns
    before attaching (app_state.dart ~:19390-19393), so the tile's session is null. `takeControlOf(pane)` returns
    false, and nothing is opened. On `main` it returns true.
- [ ] **Step 2b: Write the failing panel test** in `terminal_panel_guest_test.dart`, for the one caller that calls
  `reopen(force: true)` from the widget.
  - (s) `'a guest's Take control on its pane before the first screen takes it'`. Build the guest session as
    `guestTakesSharedPane` (~:302) does: `sessionFor('shared', 'agent', …)` with its opens recorded, `watching =
    true` and `heldBy` MacBook Pro. Then set `status = opening` (`sessionFor` leaves it `controlling`): the state
    between a read-only `terminal_ready` and its keyframe. The band still shows, because `_inputBlocked` keys on
    `watching`.
  - `pump(tester, target: guest, sharedGuest: true)`, then tap `takeControl`. Expect one guest open, with `takeover:
    true`. On `main` there are 0 opens.
  - The remaining callers are covered elsewhere: the arrival's take by the `'an arrival'` group and Task 2 (b), and
    `attached_task_delivery.dart` by Step 3.
- [ ] **Step 3: Write the failing delivery test** in `harness_attachments_test.dart`'s `deliverAttachedTask` group:
  `'takes a watcher before its first screen'`.
  - Use a plain `TerminalSession` on `box`, not `_RecordingSession`, whose `reopen` is a fake. Its `send` records
    `terminal_open` payloads into a list.
  - `takeover = false`, `open()`, then `terminal_ready` read-only with `heldBy` a desktop, and no keyframe.
  - `deliverAttachedTask(…)` (not awaited), then pump `kAttachedTaskSettle + 10 ms`. Expect exactly one more open,
    with `takeover: true`. On `main` there is none, and the delivery waits out its timeout.
  - End the wait by closing the pane (`app.closePane`), then pump past `kAttachedTaskOpenTimeout`, so no timer is left
    pending.
- [ ] **Step 4: Run** from `desktop/`: `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/terminal_session_test.dart test/watcher_take_test.dart test/harness_attachments_test.dart
  test/terminal_panel_guest_test.dart`.
  - Fail: (a), (b), (c), (d) desktop, (e), (f)-(i) for both states, (j), (s) and the delivery test.
  - Pass: (d) with Dana's answer.
- [ ] **Step 5: Commit the red tests:** `test: a take on a watcher before its screen or mid-resync sends its open
  (red) (#5358)`.
- [ ] **Step 6: Implement** as in Interfaces.
- [ ] **Step 7: Run** the Step 4 files, plus `test/closed_guest_pane_test.dart test/attach_intent_test.dart
  test/retake_taken_over_panes_test.dart test/terminal_panel_guest_test.dart test/terminal_control_banner_test.dart
  test/shared_terminal_watch_test.dart test/shared_harness_panel_test.dart test/share_write_flow_test.dart
  test/pane_retry_test.dart`. All pass, including the `'an arrival'` group and Task 2's (b).
- [ ] **Step 8: Commit:** `desktop: a take on a watcher sends its open; a reopen that sends nothing claims nothing
  (#5358)`.

---

### Task 4: A pane nobody named is asked for, not taken (Desktop app state)

**Effort:** xhigh. **Depends on:** Task 3.

**Files:**
- Modify `desktop/lib/terminal/terminal_session.dart`: add `takenByUnknown` next to `heldByGuest` (~:313-319).
- Modify `desktop/lib/state/app_state.dart`:
  - `_openPaneFor`'s `takenOver` branch (~:18806-18810);
  - `takeControlOf` (~:18774-18782) and its doc;
  - `selectAgent`'s doc (~:18750-18757);
  - `retakeTakenOverPanes` (~:21514-21555) and its doc.
- Modify `desktop/lib/widgets/terminal_panel.dart`: `_takeControl`'s retake call (~:992), and its doc.
- Modify `desktop/lib/state/attached_task_delivery.dart`: the comment at ~:221-228 only.
- Modify `desktop/design/super-terminal-interaction.md`: :176-181.
- Test: `closed_guest_pane_test.dart`, `retake_taken_over_panes_test.dart`, `harness_attachments_test.dart` and
  `terminal_panel_guest_test.dart`.

**Interfaces:**
- **`bool get takenByUnknown`** (`TerminalSession`): `status == TerminalSessionStatus.takenOver && takenOverBy ==
  null`. Its doc:
  - Taken, with no taker named: a polite open refused, an older daemon's takeover, or a taker that did not introduce
    itself.
  - Whoever holds the terminal is unknown here, possibly a guest, so only a gesture aimed at this pane forces it
    (#5358).
- **`_openPaneFor`'s `takenOver` branch.** When `takeControl || !terminal.takenByUnknown`, it returns after
  `reopen(force: true)`, as today. Otherwise it runs `_armOpen(terminal, existing.machineId, AttachIntent.person)`
  and returns after `reopen()`. `_canAttachPane` is checked first, as now.
- **`Future<bool> takeControlOf(TerminalPane pane) => _openPaneFor(pane, takeControl: false);`**
  - Start with files is a person's open not aimed at the pane: a pick's rule, without moving focus or tab.
  - Its doc says so: a holder it can name who is not a guest is taken at once, one nobody named is asked first, and a
    guest is never taken (#5035, #5358).
  - The doc also says it returns false when it sent nothing.
  - The one caller, `attached_task_delivery.dart` ~:240, already skips `heldByGuest`, so nothing else changes for it.
- **`Future<void> retakeTakenOverPanes({TerminalSession? except})`.**
  - It skips `except`: the pane the gesture is aimed at, which that gesture opens itself.
  - A `takenByUnknown` session gets `_armOpen(session, pane.machineId, AttachIntent.person)`, then `reopen()`. Every
    other pane it reopens still gets `reopen(force: true)`.
  - Its doc says both.
- **`_takeControl`** calls `widget.notifier.retakeTakenOverPanes(except: session)`. Without it, the retake (which runs
  first) would open the aimed pane politely, and `selectAgent(takeControl: true)` would then find it `opening` and
  send nothing.
- **The design doc**, :178-179. `(a new tile, or one whose stream ended)` becomes `(a new tile, one whose stream
  ended, or one another app took without saying who)`. Then add one sentence: `Take control, or a click in that pane,
  takes it at once.`
- **The delivery comment** says the take is a pick's: it takes a holder it can name, asks one nobody named, and never
  takes from a guest.

- [ ] **Step 1: Write the failing app-state tests** in `closed_guest_pane_test.dart`, as a group `'a pane nobody
  named took (#5358)'`, with the file's rig, `answer`, `claims` and `forcedOf`.
  - **Two sources of the state:**
    - `refused(app)`: a real `a0` session, adopted. Use `takeover = false` and `open()`, then `terminal_error
      {requestId, code: CONTROL_LEASE_HELD}`.
    - `takenBy(app, const {})`: the existing helper, with an empty `takenBy`.
    - Each expects `status == takenOver` and `takenByUnknown`, then clears `conn.opens`.
  - **For each source:**
    - (a) `'a pick asks politely (<source>)'`. `selectAgent('m', 'a0')`: `claims('a0') == [false]`.
    - (b) `'Start with files asks politely, and says it sent (<source>)'`. `takeControlOf(app.panes.single)` returns
      true: `[false]`.
    - (c) `'Take control takes it (<source>)'`. `selectAgent('m', 'a0', takeControl: true)`: `[true]`. A guard.
  - **After a pick on `refused`:**
    - (d) `'the polite answer naming the guest leaves her the terminal'`. `answer(session, 's2', {'readOnly': true,
      'heldBy': _dana})`: `[false]`, and `heldByGuest`.
    - (e) `'the polite answer naming a desktop takes it, once'`. Answer with `_macBookPro`: `[false, true]`. Answer
      read-only again: still `[false, true]`.
    - (f) `'a daemon refusing again leaves the pane as it is'`. `CONTROL_LEASE_HELD` again: `status == takenOver`,
      `[false]`, and no further open after `pump(3 s)`.
    - (g) `'a second gesture while its arrival is out sends nothing more'`. A second pick, `selectAgent(takeControl:
      true)`, `takeControlOf` (false) and `retakeTakenOverPanes()`: still `[false]`. Then answer with `_macBookPro`:
      `[false, true]`.
  - **Guards:**
    - (h) `'a machine without noTakeover takes on the pick, as today'`. `rig(noTakeover: false)`, then `takenBy(app,
      const {})`, then a pick: `[true]`.
    - (i) Extend the existing loop `'… on a pane another desktop took stays forced'` (~:363-379) with Start with files
      (`takeControlOf`) and a click elsewhere (`retakeTakenOverPanes()`). Each gives `[true]`.
- [ ] **Step 2: Write the retake test** in `retake_taken_over_panes_test.dart`: (j) `'asks politely for a pane nobody
  named took, where the machine can'`.
  - Set `terminalNoTakeoverAvailable = true` on `m`, then `a0 = session('a0')` (taker unknown) and `a1 =
    session('a1')..takenOverBy = desktop`.
  - `retakeTakenOverPanes()`: `payloads['a0']!.single['takeover']` is false and `payloads['a1']!.single['takeover']`
    is true.
- [ ] **Step 3: Write the delivery test, and bring the flipped one to the rule,** in `harness_attachments_test.dart`.
  - (k) `'asks for a pane nobody named took, and leaves a guest it'`. A plain `TerminalSession` on `box`, with
    `terminalNoTakeoverAvailable = true` on `box`. Its open is polite and refused with `CONTROL_LEASE_HELD`.
    - `deliverAttachedTask` (not awaited), then pump the settle. Expect one more open, with `takeover: false`.
    - Answer read-only with `heldBy` `{'kind': 'guest', 'name': 'Lan'}` and a keyframe. Pump past
      `kAttachedTaskOpenTimeout`. Expect no forced open, and the problem `'A guest controls the harness. Attach the
      files in its pane.'`
  - (l) `'takes a pane another window took from this one'` (~:538) flips: `takeControlOf` now makes an arrival there,
    and its fake `reopen` records `reopen:false`. Give its session `..takenOverBy = const
    TerminalClientDescriptor(kind: 'desktop', name: 'MacBook Pro')`. That keeps its point (another of the person's
    windows took it, so it is taken at once) and its expected `reopen:true`. Change nothing else in it.
- [ ] **Step 4: Write the panel guards** in `terminal_panel_guest_test.dart`. Both pass on `main`. They pin Review
  Focus 1: without `except`, the retake's polite open on this pane would go out first, and Take control would then
  find the pane `opening` and send nothing forced.
  - Shared setup: set `terminalNoTakeoverAvailable = true` on `m`. Take `session` over with `terminal_closed {code:
    TERMINAL_TAKEN_OVER}` and no `takenBy`.
  - (n) `'Take control on a pane nobody named took takes it'`. `tester.tap(takeControl)`: `opens().single['takeover']`
    is true, and `taking` is shown.
  - (o) `'a click in a pane nobody named took takes it'`. `click(tester)`: the same.
- [ ] **Step 5: Run** `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/closed_guest_pane_test.dart test/retake_taken_over_panes_test.dart test/harness_attachments_test.dart
  test/terminal_panel_guest_test.dart`.
  - Fail: (a), (b), (d), (e), (f), (g), (j) and (k), each with a forced open where a polite one is expected.
  - Pass: (c), (h), (i), (l), (n) and (o).
- [ ] **Step 6: Commit the red tests:** `test: a pane nobody named is asked for, not taken (red) (#5358)`. (l)'s edit
  goes in this commit too.
- [ ] **Step 7: Implement** as in Interfaces, the design-doc clause and the delivery comment included.
- [ ] **Step 8: Run** the Step 5 files, plus `test/terminal_session_test.dart test/watcher_take_test.dart
  test/closed_guest_pane_flow_test.dart test/terminal_control_banner_test.dart test/attach_intent_test.dart
  test/new_harness_attachments_test.dart test/share_write_flow_test.dart test/pane_retry_test.dart
  test/dial_desk_test.dart`.
  - All pass, except Task 1's new test, which still fails at its step 4 (focus by keys) until Task 5.
- [ ] **Step 9: Commit:** `desktop: a pick, a click elsewhere or Start with files asks for a pane nobody named
  (#5358)`.

---

### Task 5: Focus that is not a click asks too (Desktop panel)

**Effort:** xhigh. **Depends on:** Task 4. **Open question 1 decides this task.**

**Files:**
- Modify `desktop/lib/widgets/terminal_panel.dart`: `_autoTakeControl` (~:1012-1044) and its doc.
- Test: `desktop/test/terminal_panel_guest_test.dart`. Add `bool visible = true` to its `pump` helper, passed to
  `TerminalPanel(visible:)`.

**Interfaces:**
- **Consumes** `TerminalSession.takenByUnknown` and `retakeTakenOverPanes()` (Task 4).
- **`_autoTakeControl({bool click = false})`:**
  - A blocked pane goes through `_takeControl()` only when `click || !session.takenByUnknown`.
  - Otherwise, unless the pane is `sharedGuest`, it calls `retakeTakenOverPanes()` with no `except`. That opens this
    pane as an arrival together with the tab's other taken panes.
  - The early return for `sharedGuest`, `heldByGuest` and `rewatching` focus is unchanged.
  - Its doc says that, like a guest's pane, a pane nobody named is forced only by a gesture aimed at it.

- [ ] **Step 1: Write the failing tests** in `terminal_panel_guest_test.dart`. Use Task 4's setup:
  `terminalNoTakeoverAvailable = true`, and `session` taken with no `takenBy`.
  - (p) `'focus by key on a pane nobody named took asks politely'`. Call `takeOverOther()`, then `pump(tester,
    focusRequest: 1)`. Expect `opens().single['takeover'] == false`, and `opensOther()` with length 1: the app's other
    taken pane comes back with it.
  - (q) `'a pane nobody named took, shown again, asks politely'`. Call `pump(tester, visible: false)`, take the pane
    over, then `pump(tester, visible: true)`. Expect `opens().single['takeover'] == false`.
  - (r) `'focus by key on a pane another desktop took takes it'`, a guard. Use `takenBy` `{'kind': 'desktop',
    'name': 'MacBook Pro'}`, then `focusRequest: 1`. Expect `opens().single['takeover'] == true`.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/terminal_panel_guest_test.dart`. (p) and (q) fail with a forced open; (r) passes.
- [ ] **Step 3: Commit the red tests:** `test: focus by keys or a tab asks for a pane nobody named (red) (#5358)`.
- [ ] **Step 4: Implement** as in Interfaces.
- [ ] **Step 5: Run** `test/terminal_panel_guest_test.dart test/closed_guest_pane_flow_test.dart
  test/terminal_control_banner_test.dart test/terminal_control_banner_hints_test.dart
  test/retake_taken_over_panes_test.dart test/closed_guest_pane_test.dart test/attach_intent_test.dart
  test/dial_desk_test.dart test/shared_harness_panel_test.dart`.
  - All pass, Task 1's test included.
  - The `terminal_control_banner_test` focus tests (`'focusing the tile by key takes control back'` and the ones near
    it) stay green: their rig has no `noTakeover`, so the arrival claims `takeover: true` and the open count is
    unchanged.
- [ ] **Step 6: Commit:** `desktop: focus that is not a click asks for a pane nobody named (#5358)`.

---

### Task 6: A page nobody named is asked for, not taken (phone)

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Modify `mobile/lib/state/app_state.dart`:
  - `_openPaneFor` (~:10047-10120): the upgrade at ~:10070-10077, the `takenOver` branch's comment (~:10089-10093) and
    the doc comment above it;
  - `takeControlOf` (~:10030-10042) and its doc.
- Modify `mobile/lib/state/attached_task_delivery.dart`: the comment at ~:152-159 only.
- Test: `mobile/test/phone_guest_hold_test.dart`, `mobile/test/attached_task_delivery_test.dart` and
  `mobile/test/terminal_session_protocol_test.dart`.

**Interfaces:**
- **`_openPaneFor`**: the person's upgrade to `takeControl` keys on a holder it can name. Replace `heldElsewhere` with
  `takeAtOnce = terminal.watching || (terminal.status == TerminalSessionStatus.takenOver && terminal.takenOverBy !=
  null)`, used in `arm()` the same way.
  - A watcher whose holder is unnamed stays as it is: an arrival's read-only answer that names nobody takes.
  - A `takenOver` page with no taker named and a person intent arms an arrival (`_armOpen(…, AttachIntent.person)`)
    before the plain `reopen()` already there.
  - The `takenOver` branch's comment says a named holder is asked for again as the band's button does, and one nobody
    named is asked first.
- **`Future<void> takeControlOf(String machineId, String agentId)`** calls `_openPaneFor(pane, AttachIntent.person)`
  where it used to pass `AttachIntent.takeControl`. `_redialNow` stays.
  - Its doc: a person arriving on the page, without its focus. A holder it can name who is not a guest is taken at
    once, one nobody named is asked first, and a guest is never taken.
  - Start with files' only call (~:165) already skips `heldByGuest`.
  - Take control on the page is `selectAgent(intent: AttachIntent.takeControl)` (`terminal_page.dart` ~:4199). It is
    unchanged, and stays forced.
- **The delivery comment** says the take is a person's arrival on the page, not Take control.

- [ ] **Step 1: Write the failing tests.**
  - **`phone_guest_hold_test.dart`:** a group `'a page nobody named took (#5358)'`.
    - Two sources:
      - `refused(rig)`: `selectAgent('m', 'a', intent: AttachIntent.automatic)`, then `settle()`,
        `reportViewport(80, 24)` and the select awaited. Then push `terminal_error {requestId, code:
        CONTROL_LEASE_HELD}`.
      - `nameless(rig)`: `openAgent(rig, 'm', 'a')`, then push `terminal_closed {streamId, code:
        TERMINAL_TAKEN_OVER}` with no `takenBy`.
      - Each expects `status == takenOver` and `takenOverBy == null`.
    - For each source:
      - (a) `'picking it asks politely (<source>)'`. `selectAgent('m', 'a')`, then `settle()`. Expect one more open,
        and `opensFor(rig, 'a').last['takeover'] == false`. A forced phone open has no `takeover` key.
      - (e) `'Take control takes it (<source>)'`. `selectAgent(intent: AttachIntent.takeControl)`: the last open has
        no `takeover` key. A guard.
    - After a pick on `refused`:
      - (b) `'the polite answer naming the guest leaves her the terminal'`. `answerWatching(rig, 'a', guest)`: no more
        opens, and `heldByGuest`.
      - (c) `'the polite answer naming a desktop takes it, once'`. `answerWatching(rig, 'a', desktop)`: one more open,
        with no `takeover` key. Answer read-only again: no more opens.
      - (d) `'a daemon refusing again leaves the page as it is'`. `CONTROL_LEASE_HELD` again: `takenOver`, and no more
        opens.
    - (f) `'on a machine older than watching, a pick takes as before'`, a guard. `signedInWith(…, noTakeover: false)`,
      then `nameless`, then a pick: the last open has no `takeover` key.
  - **`attached_task_delivery_test.dart`**, in the group `'Start with files on a terminal another app holds'`:
    - (g) `'a terminal whose polite open was refused is asked for politely'` (the `refused` source, built inline);
    - (h) `'a terminal taken by nobody named is asked for politely'` (the `nameless` source).
    - Each: `startWithFiles(rig)`, then `settle()`. Expect one more open, with `takeover: false`. Then push a
      read-only `terminal_ready` with `heldBy` `guest` (`{'kind': 'guest', 'name': 'Dana'}`): no more opens, and
      `heldByGuest`.
  - **`terminal_session_protocol_test.dart`:** in `'a polite open refused waits for a person'` (~:1266), add
    `expect(s.takenOverBy, isNull)` and `expect(s.heldByGuest, isFalse)`. A guard on what the app reads.
- [ ] **Step 2: Run** from `mobile/`: `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/phone_guest_hold_test.dart test/attached_task_delivery_test.dart test/terminal_session_protocol_test.dart`.
  - Fail: (a), (b), (c), (d), (g) and (h), each with a forced open.
  - Pass: (e), (f) and the guard.
- [ ] **Step 3: Commit the red tests:** `test: a page nobody named is asked for, not taken (red) (#5358)`.
- [ ] **Step 4: Implement** as in Interfaces.
- [ ] **Step 5: Run** the Step 2 files, plus `test/app_state_terminals_test.dart test/terminal_session_guest_hold_test.dart
  test/state/pocket_terminal_test.dart test/phone_reclaim_test.dart test/phone_takeover_strip_test.dart
  test/phone_edge/focus_behavior_test.dart test/state/stale_socket_redial_test.dart`. All pass.
- [ ] **Step 6: Commit:** `phone: a pick or Start with files asks for a page nobody named (#5358)`.

---

### Task 7: The phone's take on a watcher, pinned (guards)

**Effort:** high. **Depends on:** none.

**Files:** Modify `mobile/test/state/pocket_terminal_test.dart` (tests only).

**Interfaces:** Uses the file's rig: `app`, `conn`, `answer`, `goLive`, `lastOpen`, and the `politeOpenOut` pattern.
No code changes; the phone already sends on a take ("no such gap" in the spec).

- [ ] **Step 1: Write the guards:** a group `'a take on a watcher sends its open (#5358)'`.
  - Each test starts with an automatic select, the panel measuring itself, and `answer(session, heldBy: {'kind':
    'desktop', 'name': 'Studio'})`.
  - Two states:
    - before its first screen: no `goLive`, so `status == opening` and `watching`;
    - resyncing: `goLive`, then `session.handleBinary` an output at seq 2 on `'stream-a'`, so `status == resyncing`.
  - For each state:
    - `'Start with files takes it (<state>)'`: `app.takeControlOf('m', 'a')`.
    - `'Take control takes it (<state>)'`: `app.selectAgent('m', 'a', intent: AttachIntent.takeControl)`.
  - Each expects one more open, and `lastOpen().containsKey('takeover')` false (forced). Then `answer(session)` and
    `goLive(session)`: `takeover` is false, so no claim is left raised.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4
  test/state/pocket_terminal_test.dart` from `mobile/`. All pass.
  - If one fails, the phone has the gap too: stop and report it. Do not change `lib/`.
  - The phone's heartbeat already has its guard (`terminal_session_protocol_test.dart:372`). Task 6, Step 5 runs it.
- [ ] **Step 3: Commit:** `test: the phone's take on a watcher sends its open, pinned (#5358)`.

---

## Verification

Run everything in the main checkout at the final commit, with at most 4 workers. Run nothing from the shared clone.

1. **The changed and nearby tests.**
   - Desktop, from `desktop/`:
     ```
     HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4 test/terminal_session_test.dart \
       test/watcher_take_test.dart test/closed_guest_pane_test.dart test/closed_guest_pane_flow_test.dart \
       test/retake_taken_over_panes_test.dart test/harness_attachments_test.dart test/new_harness_attachments_test.dart \
       test/terminal_panel_guest_test.dart test/terminal_control_banner_test.dart test/terminal_control_banner_hints_test.dart \
       test/attach_intent_test.dart test/pane_retry_test.dart test/shared_terminal_watch_test.dart \
       test/shared_harness_panel_test.dart test/share_write_flow_test.dart test/dial_desk_test.dart test/swarm_reconnect_test.dart
     ```
   - Phone, from `mobile/`:
     ```
     HARNESS_TEST_WORKERS=4 ~/.local/flutter/bin/flutter test --no-pub -j 4 test/terminal_session_protocol_test.dart \
       test/terminal_session_guest_hold_test.dart test/phone_guest_hold_test.dart test/attached_task_delivery_test.dart \
       test/app_state_terminals_test.dart test/state/pocket_terminal_test.dart test/phone_reclaim_test.dart \
       test/phone_takeover_strip_test.dart test/phone_edge/focus_behavior_test.dart test/state/stale_socket_redial_test.dart
     ```
   - All pass. PR CI runs the whole Desktop VM suite on Linux and Windows, and the phone's suite (`mobile-checks`).
     Don't run either suite locally.
2. **Analyze and format the changed files only.** Run `flutter analyze <files>` and `dart format --output=none
   --set-exit-if-changed <files>` on every `lib/` and `test/` file the branch changed, in each app. Expect no issues
   and no changes to your own lines. The known formatter drift on untouched lines stays out of the branch.
3. **Numbers for the PR** (connections are a hot path), read off the tests' recorded opens and frames:
   - **A person's open of a pane nobody named, on a `noTakeover` machine** (a pick, a click elsewhere, a tab arrival,
     Start with files):
     - Before: 1 forced open, which took the terminal from a guest.
     - After: 1 polite open. One more forced open follows only when the answer names a holder who is not a guest
       (Task 4 (e); Task 6 (c)).
   - **Start with files or Take control on a watcher before its first screen, or while it resyncs:**
     - Before: 0 opens. The claim was left raised, and the delivery ended `did not open in time`.
     - After: 1 forced open (Task 3 (f)-(i)).
   - **Heartbeats after a second `terminal_ready` for the same open:**
     - Before: 2 timers, 2 beats every 5 s, and 1 timer still beating after dispose.
     - After: 1 timer, 1 beat, and 0 after dispose (Task 2 (a)).
   - No loop, poll or timer is added.
4. **Local gates:** `python3 scripts/local-checks.py --list desktop/lib/terminal/terminal_session.dart
   desktop/lib/state/app_state.dart desktop/lib/widgets/terminal_panel.dart desktop/lib/state/attached_task_delivery.dart
   desktop/design/super-terminal-interaction.md mobile/lib/state/app_state.dart mobile/lib/state/attached_task_delivery.dart`
   returned `{}` on 2026-12-14. No gate applies beyond PR CI. Record it in the PR.
5. **What PR CI does not run:**
   - "Desktop tests on macOS" applies only to macOS-specific Desktop code. This is shared Dart, and step 1 runs it on
     the Mac Studio anyway.
   - `test:guest-real` covers the CLI side of a guest's harness, which is not touched.
   - So nothing else is needed.
6. **End to end.**
   - **Local stack:** dropped by the leader's answer 4.
   - **By hand: Diego's check after the release (the leader's answer 3).** Test accounts only, never production, and it needs the user's second test account.
     1. Build a debug Desktop from the branch on a Mac, and a debug phone build.
     2. The owner shares one harness with a second test account, as Can control.
     3. The guest types in it, and the owner's pane is taken by nobody named. Do this with a taker that does not
        introduce itself, or a placement race on the polite open.
     4. On the owner's Desktop, check:
        - a click in another pane, ⌘H onto it, and a tab switch away and back each leave the guest typing, and the
          band names her after the polite answer;
        - Take control takes it.
     5. The same on the phone: a swipe onto the page and Start with files leave her typing, and a tap takes it.

     No workflow runs this.
7. **Platforms in the PR:** the Desktop on macOS, Linux and Windows; the phone on iOS and Android. This is shared Dart
   with no platform branch.
8. **Release** (PM's terms): the Desktop releases with this change after merge, as docs/validation-and-release.md
   says. That is the leader's step, not a task here.
