# Desktop: a watched pane whose stream ended never takes from a guest (#5348) Implementation Plan

> **For agentic workers:** REQUIRED: execute this plan as docs/joining/phases.md phase 3 says, task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Desktop, a pick, a click in another pane or a tab switch never takes a terminal from a guest of a
shared harness just because the owner's watched stream ended. A person's open of a pane whose holder is unknown (its
stream ended, or it has none yet) asks politely first. It takes once the answer names a holder who is not a guest.

**Architecture:** This is #5329's rule, ported from the phone. In `TerminalSession`
(`desktop/lib/terminal/terminal_session.dart`), `_endStream()` forgets the stream's watcher state at every end
(Task 2), and `armArrival()` makes the next open polite, then takes when the answer names a holder who is not a guest
(Task 3). In `AppNotifier` (`desktop/lib/state/app_state.dart`), one helper `_armOpen` decides what a person's open
claims. A pick, Reconnect or Start with files' `takeControlOf` on a closed or failed pane goes through
`_openPaneFor`, #5350's shared dead-pane branch (Task 4). That and a fresh attach (Task 5) arm an arrival. A live
watched pane and a taken-over pane stay forced. A Flutter test clicks through all of it (Task 1).

**Tech Stack:** Dart/Flutter (`flutter_test`).

**Spec:** `docs/plans/2026-12-14-desktop-watch-closed-guest-design.md` (approved by Diego-lead). Read both.

## The leader's answers (Diego-lead, 2026-12-14)

1. **A taken-over pane stays forced.** Only closed and failed panes are arrivals.
2. **The widget test's pick is the closed pane's header Reconnect chip.** The plain `selectAgent` pick is tested at the
   app-state layer.
3. **The by-hand end-to-end check is skipped.** It is noted in the PR as Diego's check after the release.

## Global Constraints

- Desktop only: no CLI, backend, core (`cli/src/core/`) or phone change.
- No new band state or copy, so no change to `desktop/design/desktop-design-system.md` or its gallery. The band and
  chip copy stays exactly as it is: `<name> took control of this terminal`, `Another app took control of this
  terminal`, `Nobody controls this terminal`, `Take control`, `Taking control…`, `Reconnect`.
- `MachineState.terminalNoTakeoverAvailable` false: a person's open takes on its first open (`takeover: true`), as
  today and as on the phone. Only a `noTakeover` daemon gets the polite-then-take arrival.
- Kept forced (#5082): Take control and a click on a live watched pane, the tab arrival's retake of a live watched
  pane, and (Question 1) a `takenOver` pane.
- An arrival spares only `heldBy.kind == 'guest'`. A read-only answer with no `heldBy` takes, as on the phone.
- `desktop/lib/state/attached_task_delivery.dart` is not changed. #5327 merged as #5350 (`e57b199d5e`, this plan's
  base). Its take, at :240-260, claims only when `!session.heldByGuest && (session.watching && session.streamId !=
  null || session.status == takenOver)`, through `app.takeControlOf(pane)`.
  - **What `_endStream` changes there.** Every end of a stream already clears `streamId` on the base, so an ended
    watcher was never claimed, and still is not. One thing does change: `_guestHolds` (:145) reads `heldByGuest`, which
    a link lost or a failure no longer keeps. So a guest-watched pane whose link died and never came back says `The
    harness did not open in time…` at the wait's end, not `A guest controls the harness…`. Its holder is unknown by
    then. No #5350 test covers that case: its guest tests set a live watcher by hand.
  - **Start with files on an ended pane, after this plan.** The delivery waits and claims nothing. The 1 s pane-retry
    sweep reopens politely. A free terminal answers read-write and the files go. A desktop holder answers as a watcher
    with a stream id, and the delivery takes it through `takeControlOf`: forced, because `_openPaneFor`'s watching
    branch is unchanged. A guest holder answers as a watcher with `heldByGuest`, so nothing is taken and the wait ends
    with `A guest controls the harness. Attach the files in its pane.`
  - If anything calls `takeControlOf` on a `closed` or `error` pane, Task 4's dead-pane branch makes it an arrival,
    `takeControl` or not, and it still returns `true` (sent).
  - A new harness's own first open is Task 5's arrival. A free terminal (the usual case) is controlled by the polite
    open itself.
  - #5350's `'takes a dead watcher only once its stream is live again'` sets `watching = true` on an `error` pane by
    hand. `_endStream` makes that state impossible, but the test stays green: nothing resets the fields it sets.
  - **Rerun all of `harness_attachments_test.dart`** (#5350's delivery tests; #5350 added no other test file), and
    also `new_harness_attachments_test.dart`, in Tasks 2, 4 and 5 and in Verification.
- Platforms: Desktop on macOS, Linux and Windows. This is shared Dart with no platform branch.
- Tests: from `desktop/`, `HARNESS_TEST_WORKERS=4 flutter test -j 4 <files>`, only the files named. Never the full
  suite. Flutter is `~/.local/flutter/bin/flutter` if it is not on `PATH`. No fixed sleeps: `tester.pump(duration)` for
  anything timed.
- Format only the files you change (`dart format <file>`). Never `dart format lib test`, never `git add desktop/`.
  Check each commit's file list.
- Every commit carries the brief's `Harness-Agent` trailer. A red test commits as `test: … (red) (#5348)` before its
  fix, as #5329 did.

## Review Focus

1. **A second gesture while the arrival's open is out** (Reconnect pressed twice, or a pick and then a click).
   Expect one open, polite. The status is `opening`, so `selectAgent` sends nothing more and the retake skips the pane.
   Test: Task 4 (e).
2. **The arrival's take loses a race** (its forced open is answered read-only). Expect a watcher whose band names the
   holder, and no third open. Test: Task 3 (d).
3. **The link drops while the arrival's polite open is out, then the machine's reconnect reattaches.** Expect the
   reattach to be polite. A desktop-held answer to it takes nothing: nobody asked since. Test: Task 4 (f).
4. **A person picks the closed pane while the 1 s pane-retry sweep's polite reopen is already out.** Expect nothing
   armed, and a guest-held answer that leaves the guest the terminal. Test: Task 4 (g).
5. **A daemon without `noTakeover`.** Expect a pick on a closed pane and a fresh attach to take on the first open, as
   today. Tests: Task 4 (h), Task 5 (c).

---

## Files

| File | Tasks | Change |
|---|---|---|
| `desktop/test/closed_guest_pane_flow_test.dart` (new) | 1 | the click-through widget test |
| `desktop/lib/terminal/terminal_session.dart` | 2, 3 | `_endStream()`; `armArrival()`, the `takeover` setter, the arrival in `terminal_ready` |
| `desktop/test/terminal_session_test.dart` | 2, 3 | session-layer tests |
| `desktop/test/shared_harness_panel_test.dart` | 2 | "a Take control the link lost is spent", reworked: no band while Reconnecting |
| `desktop/test/closed_guest_pane_test.dart` (new) | 2, 4, 5 | app-state tests with a real session |
| `desktop/lib/state/app_state.dart` | 4, 5 | `_armOpen`; `_openPaneFor` (serves `selectAgent` and `takeControlOf`), `_reattachPane`, the tab arrival's watcher loop; `_attachSession` |
| `desktop/test/attach_intent_test.dart` | 5 | tests that encoded "a person's first open claims" brought to the arrival |
| `desktop/design/super-terminal-interaction.md` | 5 | the two takeover paragraphs (:175-193) say a person's open asks first and spares a guest |

**Shared files, so these never run at once:** Tasks 2 and 3 (`terminal_session.dart`, `terminal_session_test.dart`);
Tasks 2, 4 and 5 (`closed_guest_pane_test.dart`); Tasks 4 and 5 (`app_state.dart`). Task 1 shares no file.

**Dependencies:** Task 3 → Task 2 (shared files). Task 4 → Tasks 2 and 3. Task 5 → Task 4. Task 1 → none. The longest
chain is 2 → 3 → 4 → 5.

---

### Task 1: The click-through test (red on `main`)

**Effort:** high. **Depends on:** none. **Files:** Create `desktop/test/closed_guest_pane_flow_test.dart`.

It runs red on `main` and goes green after Task 4. If Task 2 has already landed when this task runs, take the red run
in a detached worktree at the base `e57b199d5e` with only this file copied in, its `desktop/` dependencies cloned from the main
checkout, and remove that worktree after.

**Interfaces:** Consumes only `main`'s API: `createApp` (`swarm_state_test.dart`), `SwarmScreen(nativeTabs: false)`,
`AppNotifier.handleEventForTest`, `TerminalSession.handleBinary`.

- [ ] **Step 1: Write the test** `'a closed pane a guest held stays hers through a click, a tab switch and Reconnect'`.
  Rig as `attach_intent_test.dart`: a `_Conn` recording `terminal_open` payloads, machine `m` online, terminal
  capability on, `terminalNoTakeoverAvailable = true`, agents `a0` and `a1`, a 1280×800 view, and a second tab made in
  setup (`newSwarm(name: 'Build')`, then back to the first). Steps, each followed by a pump of at most 150 ms, so the
  1 s pane-retry sweep never fires before the Reconnect press:
  1. `addAgentToSwarm` `a0` and `a1` (not awaited), mount, then answer each open read-write plus a keyframe.
  2. Dana takes `a0`: `terminal_closed` `{code: TERMINAL_TAKEN_OVER, takenBy: {kind: guest, name: Dana}}`. Answer the
     rewatch open `readOnly: true, heldBy: Dana`, plus a keyframe. Expect `Dana took control of this terminal`.
  3. Her terminal's stream ends: `terminal_closed` `{streamId, reason: 'tmux pane/control client closed'}`. Expect no
     `Take control` button and no `took control of this terminal` text on `a0`, and its header shows `Reconnect`.
     **This is the line that fails on `main`.**
  4. Clear the recorded opens. Click in `a1`'s `TerminalView`, found as a descendant of the `TerminalPanel` whose
     `session.agentId == 'a1'`.
  5. Switch to `Build` and back, as a person does: tap the tab in the strip by its name, or use the
     next-tab/previous-tab chord from `appShortcuts()`, as `pane_list_click_through_test.dart`'s `_bound` does.
  6. Tap `a0`'s header `Reconnect` (Question 2).
  7. Answer `a0`'s latest open `readOnly: true, heldBy: Dana`, plus a keyframe.

  Expect:
  - Across steps 4-7, no `a0` open with `takeover: true`.
  - Exactly one `a0` open after step 6, with `takeover: false`.
  - After step 7, `Dana took control of this terminal` and a `Take control` button on `a0`.
- [ ] **Step 2: Run it.** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/closed_guest_pane_flow_test.dart` fails at
  step 3: `main` keeps the band (`Another app took control of this terminal`) on the closed pane.
- [ ] **Step 3: Commit** `test: a closed pane a guest held stays hers through a click, a tab switch and Reconnect
  (red) (#5348)`.

---

### Task 2: Every end of a stream forgets who held it (`_endStream`)

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Modify `desktop/lib/terminal/terminal_session.dart`:
  - `_open`'s resets at :524-528;
  - `terminal_closed` at :796-845;
  - the `CONTROL_LEASE_HELD` branch at :914-927;
  - `close()` at :1985-2002;
  - `transportLost` at :2004-2032;
  - `_fail` at :2034-2056;
  - the `watching`, `heldBy` and `holderLeft` docs at :236-251.
- Test: `desktop/test/terminal_session_test.dart`. Create `desktop/test/closed_guest_pane_test.dart`.
- Rework `desktop/test/shared_harness_panel_test.dart`'s `'a Take control the link lost is spent'` (:942-953).

**Interfaces:**
- Produces: `void _endStream()`. It sets `streamId`, `linkMode` and `heldBy` to null, and `watching` and `holderLeft` to
  false.
  - It is called by `terminal_closed` (both branches, before the rewatch's `_open`), `close()`, `transportLost`,
    `_fail`, the polite `CONTROL_LEASE_HELD` branch, and `_open`, whose five assignments it replaces (one way).
  - The rewatch branch still sets `heldBy = takenBy` after its `_open`, so the band names the taker until the new
    `terminal_ready`.
  - Doc: "Forgets what described the stream that just ended, on every way one ends: nobody watches a stream that is
    gone. Only the next open can say who holds it now."
- Produces, for Tasks 4 and 5, the rig in `closed_guest_pane_test.dart`:
  - `_Conn extends WsConn`, recording `opens` (as in `attach_intent_test.dart`).
  - `AppNotifier rig({bool noTakeover = true})`: machine `m` online, terminal capability on, the given
    `terminalNoTakeoverAvailable`, and agents `a0` and `a1` with `terminalAvailable`.
  - `Future<TerminalSession> watchingDana(AppNotifier app)` builds a real `TerminalSession` for `a0`:
    - `send` goes to `conn.sendTerminalFrame`, with `resyncTimeout: Duration(hours: 1)` and
      `keepWatchingAfterTakeover = (by) => by?.kind == 'guest'`;
    - it is adopted with `adoptSessionForTest`, then opened and answered read-write with a keyframe;
    - Dana takes it, and the rewatch is answered `readOnly: true, heldBy: Dana` with a keyframe;
    - it asserts `heldByGuest`, then clears `opens`.
  - `enum _End { daemonCloses, linkLost, terminalFails }` and `Future<void> end(TerminalSession s, _End how)`:
    `terminal_closed {streamId, reason: 'tmux pane/control client closed'}`, `transportLost()`, or
    `terminal_error {streamId, code: 'TERMINAL_RUNTIME_UNAVAILABLE'}`.
  - `Iterable<Map> opensOf(String agentId)` and `Iterable<Map> forcedOf(String agentId)` (`takeover == true`).

- [ ] **Step 1: Write the failing tests.**
  - `terminal_session_test.dart`, group `'every end of a stream'`, for each of `the daemon closes it`
    (`terminal_closed` with a reason), `this app closes it` (`close()`), `the link is lost` (`transportLost()`) and
    `the terminal fails` (`terminal_error TERMINAL_RUNTIME_UNAVAILABLE` for the stream):
    - (a) `'forgets who held it when <end>'`. Open, answer `readOnly: true, heldBy: {guest, Dana}`, send
      `terminal_link_mode p2p`, then end. Expect `streamId`, `linkMode` and `heldBy` null, and `watching` and
      `heldByGuest` false.
    - (b) `'forgets that the holder left when <end>'`. Open, answer read-only `heldBy: {desktop, Mac mini}`, send
      `terminal_free`, then end. Expect `holderLeft` false.
  - `closed_guest_pane_test.dart`, for each `_End`:
    - (c) `'a click in another pane leaves a closed guest pane alone (<end>)'`. `watchingDana`, `end`,
      `await app.retakeTakenOverPanes()`. Expect `opensOf('a0')` empty.
    - (d) `'a tab arrival leaves a closed guest pane alone (<end>)'`. `watchingDana`, note the tab, `end`, `newSwarm()`,
      then `selectSwarm(<that tab>)`. Expect `forcedOf('a0')` empty.
- [ ] **Step 2: Run them:**
  `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/terminal_session_test.dart test/closed_guest_pane_test.dart`.
  (a) fails on `watching` for every end, (b) fails for `close()`, `transportLost` and `_fail`, and (c) and (d) fail
  with a forced `a0` open.
- [ ] **Step 3: Commit the red tests:** `test: every end of a watched stream forgets who held it (red) (#5348)`.
- [ ] **Step 4: Implement `_endStream()`** and call it at the places listed in Interfaces.
- [ ] **Step 5: Rework the guest panel test.** In `shared_harness_panel_test.dart`, `'a Take control the link lost is
  spent'` pressed Take control on the band while Reconnecting. A link lost now drops the band (the spec: "shows its
  closed or reconnect state, not the band"). #5327's builder hit this same test, and reverted its `_endStream` on a
  lost link and on a failure. Here the spec decides the other way. The new flow:
  1. The pane watches `MacBook Pro` (`heldBy` set before `draw`).
  2. Set `daemon.holdOpens = true` and tap `Take control`, so the forced open stays unanswered.
  3. `dropLink`, and expect no `Take control` while `Reconnecting`.
  4. After the reconnect, expect `daemon.opens(1).single` to contain `takeover: false`.
- [ ] **Step 6: Run** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/terminal_session_test.dart
  test/closed_guest_pane_test.dart test/shared_harness_panel_test.dart test/shared_terminal_watch_test.dart
  test/terminal_panel_guest_test.dart test/terminal_control_banner_test.dart test/retake_taken_over_panes_test.dart
  test/share_write_flow_test.dart test/pane_retry_test.dart test/harness_attachments_test.dart
  test/new_harness_attachments_test.dart`. All pass.
- [ ] **Step 7: Commit:** `desktop: every end of a stream forgets who held it (#5348)`.

---

### Task 3: An arrival opens politely and takes unless a guest holds it (`armArrival`)

**Effort:** xhigh. **Depends on:** Task 2 (shared files).

**Files:**
- Modify `desktop/lib/terminal/terminal_session.dart`:
  - the `takeover` field and its doc at :208-229;
  - the constructor at :286;
  - `terminal_ready` at :697-735;
  - the polite `CONTROL_LEASE_HELD` branch;
  - `_recoverByReopen` at :1950-1983.
- Test: `desktop/test/terminal_session_test.dart`.

**Interfaces:**
- Produces (for Tasks 4 and 5):
  - `bool get takeover` and `set takeover(bool value)`. The setter also lowers the arrival: the latest write decides
    what the next open claims. The constructor keeps its public named parameter `takeover` (default `true`).
  - `void armArrival()`: `_takeover = false; _arrival = true;`. The doc follows the phone's (`mobile/lib/terminal/
    terminal_session.dart` `armArrival`): a person arrived, so the next open is polite. Every automatic open lowers it.
- In `terminal_ready`, read `final arrival = _arrival;` **before** the existing `takeover = false;`, which now lowers
  both. Last in the branch (after `_armInitialKeyframeWatchdog()`), when `arrival && watching && heldBy?.kind !=
  'guest'`:
  - Log `appLog.info('terminal', 'arrival takes machine=$machineId agent=$agentId holder=${heldBy?.kind ?? 'unknown'}')`.
    Kind only, never a name.
  - Set `takeover = true`, then call `unawaited(_open(...))` with `reopen`'s arguments.
  - Not `reopen(force: true)`: the session is still `opening` until the first keyframe, and `reopen` returns while
    `opening`.
- The polite `CONTROL_LEASE_HELD` branch lowers `_arrival`, since the open it rode was answered. Its existing
  `if (takeover) reopen(force: true)` stays.
- `_recoverByReopen` lowers `_arrival` before its `_open`. It is an automatic open, and the claim itself is left as
  today.

- [ ] **Step 1: Write the failing tests** in `terminal_session_test.dart`, group `'an arrival'`. Each starts with
  `session.armArrival()` and `session.open(...)`, then checks that the first open says `takeover: false`.
  - (a) `'takes once a desktop is named, and says so'`. Answer read-only `heldBy: {desktop, Mac mini}`. Expect:
    - 2 opens, the last with `takeover: true`;
    - status `opening`, `watching` false;
    - a log line `terminal arrival takes machine=machine-1 agent=agent-1 holder=desktop` (record with a test `AppLog`,
      as `pane_retry_test.dart` does).
  - (b) `'leaves a guest the terminal'`. Answer read-only `heldBy: {guest, Dana}`. Expect 1 open, `watching` and
    `heldByGuest` true, `takeover` false.
  - (c) `'is spent on a read-write answer'`. Answer read-write, then `transportLost()`, `reopen()`, and a read-only
    desktop answer. Expect 2 opens in all, both polite.
  - (d) `'a take that loses the race watches, once'`. After (a), answer the forced open read-only with the desktop.
    Expect still 2 opens, and `watching` true.
  - (e) `'an automatic write of the claim drops it'`. Set `takeover = false` after `armArrival()`, then a read-only
    desktop answer. Expect 1 open.
  - (f) `'a polite refusal spends it'`. Answer `terminal_error CONTROL_LEASE_HELD` (status `takenOver`), then
    `reopen()` and a read-only desktop answer. Expect 2 opens, both polite.
  - (g) `'a recovery reopen drops it'`. Answer `terminal_error {requestId, code: TERMINAL_STREAM_NOT_FOUND}` before any
    ready, then a read-only desktop answer to the recovery's open. Expect 2 opens, both polite.
  - (h) `'a read-only answer naming nobody takes'`. Answer read-only with no `heldBy`. Expect 2 opens, the last
    forced.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/terminal_session_test.dart`. It fails to compile:
  `armArrival` is not defined.
- [ ] **Step 3: Commit the red tests:** `test: an arrival takes only from a holder who is not a guest (red) (#5348)`.
- [ ] **Step 4: Implement** as in Interfaces, and update the `takeover` doc: the claim, the arrival, and who lowers each.
- [ ] **Step 5: Run** the Task 2, Step 6 command. All pass.
- [ ] **Step 6: Commit:** `desktop: a person's arrival opens politely and takes unless a guest holds it (#5348)`.

---

### Task 4: A person's reopen of a closed or failed pane is an arrival

**Effort:** xhigh. **Depends on:** Tasks 2 and 3.

**Files:**
- Modify `desktop/lib/state/app_state.dart`:
  - the `AttachIntent` doc at :736-746;
  - `selectSwarm`'s watcher loop at :3184-3195;
  - the `selectAgent` doc at :18745-18749 and the `takeControlOf` doc at :18765-18770;
  - `_openPaneFor` at :18774-18805;
  - `_reattachPane` at :21442-21455.
- Test: `desktop/test/closed_guest_pane_test.dart`.

**Interfaces:**
- Consumes `TerminalSession.armArrival()` and the `takeover` setter (Task 3), and the rig (Task 2).
- Produces (for Task 5): `void _armOpen(TerminalSession terminal, String machineId, AttachIntent intent)`.
  - `automatic` sets `terminal.takeover = false`.
  - `person` calls `armArrival()` when `machineStates[machineId]?.terminalNoTakeoverAvailable == true`, and otherwise
    sets `terminal.takeover = true`.
  - Doc as the phone's `_armOpen`. Call it only right before an open is sent.
- `_openPaneFor` (#5350; it serves `selectAgent` and `takeControlOf`): the existing branch `else if (terminal.status
  != opening && != controlling && != resyncing)` splits in two, and each half returns `true` as today.
  - `takenOver`: `_canAttachPane`, then `reopen(force: true)`, as today (Question 1).
  - `closed` or `error`: `_canAttachPane`, then `_armOpen(terminal, existing.machineId, AttachIntent.person)`, then
    `reopen()`.
  - With or without `takeControl`. The `heldByGuest` guard and the live `watching` branch are unchanged.
  - The `selectAgent` and `takeControlOf` docs say a closed or failed pane is asked for politely first.
- `_reattachPane`: with a session, `_armOpen(session, pane.machineId, intent)`, then `reopen()`, in place of
  `reopen(force: intent == person)`. It is reached only for a pane `_paneNeedsAttach` says is closed or errored, or has
  no session (`_attachPendingPanes`, `openSavedPane`).
- `selectSwarm`'s watcher loop calls `unawaited(session.reopen(force: true))` directly, as `retakeTakenOverPanes` does.
  It is a live watcher with a known holder who is not a guest, and `_reattachPane` no longer forces.

- [ ] **Step 1: Write the failing tests** in `closed_guest_pane_test.dart`.
  - (a) For each `_End`, `'a pick on a closed guest pane asks politely (<end>)'`. `watchingDana`, `end`,
    `await app.selectAgent('m', 'a0')`. Expect `opensOf('a0')` to be one open, `takeover: false`.
  - (b) `'Reconnect on a closed guest pane asks politely too'`. As (a) with `takeControl: true`, and again through
    `app.takeControlOf(pane)`, which returns `true`.
  - (c) `'the polite answer naming the guest leaves her the terminal'`. After (a), answer read-only `heldBy: Dana`.
    Expect no more `a0` opens, and `heldByGuest` true.
  - (d) `'the polite answer naming a desktop takes it, once'`. After (a), answer read-only `heldBy: {desktop, MacBook
    Pro}`. Expect one more open, forced. Answer that read-only too, and expect no third open.
  - (e) `'a second pick while the arrival is out sends nothing more'`. (a), then `selectAgent` again and
    `retakeTakenOverPanes()`. Expect one `a0` open.
  - (f) `'a reconnect does not carry an unanswered pick'`. (a), then `transportLost()` before any answer. The machine
    answers: `handleEventForTest('m', {type: agent_synced, …a0…})`, as `attach_intent_test.dart`'s `machineAnswers`
    does. Answer the reattach's open read-only with a desktop. Expect `forcedOf('a0')` empty.
  - (g) `testWidgets` `'a pick while the sweep reopens never takes from the guest'`. `watchingDana`, `end(daemonCloses)`,
    then `pump(1100 ms)`: the sweep's polite open is out. Then `selectAgent`, and answer read-only `heldBy: Dana`.
    Expect `forcedOf('a0')` empty, and `heldByGuest` true.
  - (h) `'a machine without noTakeover takes on the pick, as today'` (`rig(noTakeover: false)`). Expect one open,
    forced. It passes before and after: a guard.
  - (k) `'Take control on a pane another desktop took stays forced'`. An adopted `a0` session, `takenOver` by
    `{desktop, MacBook Pro}`, then `selectAgent(takeControl: true)`. Expect one open, forced. A guard (Question 1).
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/closed_guest_pane_test.dart`. (a), (b), (c), (d)
  and (f) fail with a forced first open.
- [ ] **Step 3: Commit the red tests:** `test: a pick on a closed guest pane asks before it takes (red) (#5348)`.
- [ ] **Step 4: Implement** as in Interfaces.
- [ ] **Step 5: Run** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/closed_guest_pane_test.dart
  test/closed_guest_pane_flow_test.dart test/attach_intent_test.dart test/retake_taken_over_panes_test.dart
  test/terminal_panel_guest_test.dart test/terminal_control_banner_test.dart test/pane_retry_test.dart
  test/share_write_flow_test.dart test/harness_attachments_test.dart test/route_screen_test.dart
  test/swarm_reconnect_test.dart`. All pass, Task 1's test included.
- [ ] **Step 6: Commit:** `desktop: a person's reopen of a closed pane asks before it takes (#5348)`.

---

### Task 5: A fresh attach is an arrival too

**Effort:** xhigh. **Depends on:** Task 4.

**Files:**
- Modify `desktop/lib/state/app_state.dart`: `_attachSession` at :19379-19450, and its `takeover:` argument at
  :19420-19422.
- Test: `desktop/test/closed_guest_pane_test.dart`. Update `desktop/test/attach_intent_test.dart`.
- Docs: `desktop/design/super-terminal-interaction.md` :175-193.

**Interfaces:** Consumes `_armOpen` (Task 4). `_attachSession` builds the session without a `takeover:` argument and
calls `_armOpen(terminal, pane.machineId, intent)` before `open(waitForViewportSize: true)`. Its comment ("Only a
person at this window may take…") then says a person's open asks first and spares a guest.

- [ ] **Step 1: Write the failing tests** in `closed_guest_pane_test.dart` (`testWidgets`; the attach waits up to 2 s
  for a viewport, so `pump(3 s)`, as `retake_taken_over_panes_test.dart` does).
  - (a) `'a new tile asks politely while a guest holds the terminal'`. `addAgentToSwarm('m', 'a1')`. Expect one `a1`
    open, polite. Answer read-only `heldBy: Dana`. Expect no more `a1` opens, and `heldByGuest` true.
  - (b) `'a new tile takes from a desktop once answered'`. Answer read-only with a desktop. Expect one more open,
    forced.
  - (c) `'a new tile on a daemon without noTakeover takes at once'`. Expect one open, forced. A guard.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test -j 4 test/closed_guest_pane_test.dart`. (a) and (b) fail:
  the first open is forced.
- [ ] **Step 3: Commit the red tests:** `test: a new tile asks before it takes (red) (#5348)`.
- [ ] **Step 4: Implement** as in Interfaces.
- [ ] **Step 5: Bring `attach_intent_test.dart` to the arrival rule.** These tests encoded "a person's first open on a
  `noTakeover` machine claims". Run the file and change only these, keeping each test's point:
  - `'every tile it restores takes its terminal back'`. Both first opens are polite. Answer each read-only with a
    desktop, then expect one forced open each.
  - `'an agent that is not ready yet keeps its tile's claim'`. `a0`'s open is polite. Its read-only desktop answer
    sends a forced open: the claim was kept.
  - `'a tab nobody is looking at is left alone'`. `a0`'s single open is polite.
  - `'switching to that tab is its own gesture'`. `a1`'s open is polite, and its read-only desktop answer sends a
    forced one. `claimOnFirstAttach` is false as before.
  - `'arriving at the tab takes back what it was watching'`. Answer the arrival's forced open read-only as well (the
    take lost a race), so the tile watches. The rest is unchanged: the tab arrival's retake is forced.
  - `'a click takes back every stream, watchers included'` and the `underTheCard` helper of the Add Phone group. If
    their tiles attach on the person's `selectSwarm`, the read-only answer with no `heldBy` now takes. Answer the
    arrival's forced open read-only too, so they watch. Change them only if the run shows it.

  No other test asserts a person's first open on a `noTakeover` machine (checked: `machine_loading_test`,
  `swarm_reconnect_test`, `twenty_panes_paths_test` and `pane_retry_test` assert no `takeover`). If another file fails,
  read why before changing it.
- [ ] **Step 6: Docs.** In `super-terminal-interaction.md`, change **Only a person at this window may take a
  terminal** and **Opening the app is itself a gesture** by one sentence each. Where the machine supports
  `noTakeover`, a person's open whose holder is unknown asks politely first and takes once the answer names who holds
  it. A guest of a shared harness keeps it until Take control. Nothing else changes.
- [ ] **Step 7: Run** the Task 4, Step 5 command, plus `test/new_harness_attachments_test.dart
  test/machine_loading_test.dart test/twenty_panes_paths_test.dart test/dial_desk_test.dart
  test/shared_tabs_desk_test.dart`. All pass.
- [ ] **Step 8: Commit:** `desktop: a new tile asks before it takes, as every person's open does (#5348)`.

---

## Verification

Run everything from `desktop/` in the main checkout at the final commit, with at most 4 workers.

1. **The changed and nearby tests:**
   ```
   HARNESS_TEST_WORKERS=4 flutter test -j 4 test/closed_guest_pane_flow_test.dart test/closed_guest_pane_test.dart \
     test/terminal_session_test.dart test/attach_intent_test.dart test/shared_harness_panel_test.dart \
     test/shared_terminal_watch_test.dart test/terminal_panel_guest_test.dart test/terminal_control_banner_test.dart \
     test/retake_taken_over_panes_test.dart test/share_write_flow_test.dart test/pane_retry_test.dart \
     test/harness_attachments_test.dart test/new_harness_attachments_test.dart test/route_screen_test.dart \
     test/swarm_reconnect_test.dart test/machine_loading_test.dart test/twenty_panes_paths_test.dart \
     test/dial_desk_test.dart test/shared_tabs_desk_test.dart
   ```
   All pass. `harness_attachments_test.dart` holds #5327's delivery tests (merged as #5350). They run with ours
   because `_endStream` changes the `watching` and `heldBy` the delivery reads. PR CI's desktop suites run the whole VM
   suite on Linux and Windows. Don't run it locally.
2. **Analyze and format the changed files only:** `flutter analyze` and `dart format --output=none
   --set-exit-if-changed` on `lib/terminal/terminal_session.dart lib/state/app_state.dart` and the test files above
   that changed. Expect no issues and no changes.
3. **Numbers for the PR** (connections are a hot path). Opens sent per person's open of a pane on a `noTakeover`
   machine, read off the tests' recorded opens:
   - free terminal: 1 before, 1 after;
   - held by a desktop: 1 before, 2 after (Task 4 (d), Task 5 (b));
   - held by a guest: 1 before, and it took her terminal; 1 after, and she keeps it (Task 4 (c), Task 5 (a)).

   No loop, timer or poll is added.
4. **Local gates:** `python3 scripts/local-checks.py --list desktop/lib/terminal/terminal_session.dart
   desktop/lib/state/app_state.dart` returns `{}` (checked 2026-12-14): none beyond PR CI. Record it in the PR.
5. **What PR CI does not run:**
   - "Desktop tests on macOS" applies only to macOS-specific Desktop code. This is shared Dart, and step 1 runs on the
     Mac Studio anyway.
   - `test:guest-real` covers the CLI side of a guest's harness (launch, environment, Stop, pane titles). It is not
     touched.
   - None needed.
6. **By hand, end to end: skipped (the leader's answer 3); Diego's check after the release, test accounts only, never production:**
   1. Build a debug Desktop from the branch on a Mac, and have a second account hold a Can control share of one of
      its harnesses.
   2. The guest types in it, so the owner's pane watches the guest.
   3. Drop the owner's link (turn the network off and on), or restart the owner's daemon, while the guest keeps
      typing.

   On the owner's Desktop, the pane shows Reconnect, not the band. A click in another pane and a switch to another tab
   and back leave the guest typing. Reconnect opens the pane with the band `<guest> took control of this terminal`
   and Take control. Only Take control takes it. Needs the two test accounts; no workflow runs it.
7. **Platforms in the PR:** Desktop on macOS, Linux and Windows: shared Dart, no platform branch. PR CI's Linux and
   Windows desktop suites run the new tests.
