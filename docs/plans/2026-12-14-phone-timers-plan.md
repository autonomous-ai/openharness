# Phone timers follow the Desktop's push-first rules (#5312) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): a queue of tasks, each in its
> own worktree, its failing test committed before its code. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An idle phone in front of someone stops asking on 2-minute, 15-second and 1-minute timers. Pushes keep it
current, the agent list and the desk keep one named safety net each, product usage goes in 15-minute batches, the
Usage page reads only on demand, and a stale relay session is still redialled within 4 minutes.

**Architecture:** Each row keeps its owner. `AppNotifier` owns the agent list's tick and the new silence watch, which
probes a quiet relay with `terminal_capabilities`. `WsConn` tells relay frames from P2P ones. `ProductMeasurement`
owns its batch pacing and its pocket pause. `PhoneDesk` owns its 15-minute net and stops arming it in a pocket.
`UsageController` reads one machine at a time, at most once a minute each, and has no timer of its own. No new
request kind, push, daemon or backend change.

**Tech Stack:** Flutter/Dart (`mobile/`), `flutter_test`, `fake_async`. No new dependency.

**Spec:** [docs/plans/2026-12-14-phone-timers-design.md](2026-12-14-phone-timers-design.md). The spec is the authority.
Executors read both. #5298's [plan](2026-12-14-desktop-timers-plan.md) and code
(`desktop/lib/measurement/product_measurement.dart`) are the reference for row 2.

Line numbers are this worktree's (`12fedb3c5b`). Every path is under `mobile/` unless it says otherwise.

## Settled calls (the brief; not reopened)

- **Row 1:** approach A. `agentSyncInterval` 5 min, keeping read-since-last (`_listedLatelySlack`), the typing hold
  and one read at a time. The silence watch: a 1-min local check, a probe after 2 min of relay silence, probe timeout
  10 s, the second probe at once after a timeout, a redial on its timeout (worst about 3 min 20 s after the last
  frame), at most one probe in flight per machine, P2P terminal traffic does not count as heard, the probe is
  `terminal_capabilities` and adds no core work.
- **Row 2:** 15-min batches; early at more than 32 counters in a channel or a counter at 500; at most 8 reports per
  batch; early batches at least 1 min apart; settings read before each batch, at sign-in and when Settings changes
  them; no timed settings read; failed settings reads retry at 1, 2, 5, 15 min while counters wait or while settings
  are unknown since sign-in; the batch goes on going into a pocket; no timer in a pocket.
- **Row 3:** the desk's net every 15 min, a read on return from a pocket and on a machine's connect; the stale comment
  at `phone_desk.dart:50` is rewritten.
- **Row 6:** `usage_read` when the Usage page opens and after a `turn_ended` while it is open, at most once a minute
  per machine with one trailing read; `UsageController`'s timer goes; no late follow-up, failure retry or 45-min net.
- Numbers for an idle hour; every behaviour change has a fake-clock test that fails first, with no sleeps.

## Global Constraints

- **Out of scope:** `desktop/`, `cli/`, `backend/`; the phone's other timers (offline retries, the key watch, terminal
  heartbeats, the machine-list reads of #5313, the clipboard poll, P2P trials).
- **Tests:** `fakeAsync` with an injected clock, no fixed sleeps or real waits. Mobile has no `package:clock`: a test
  passes `() => async.getClock(epoch).now()` as `test/pocket_hour_test.dart` does. Fixture times stay at 12:00 UTC
  (code fact 6).
- **Workers:** at most 4: `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 <files>`.
- **Platforms:** iOS and Android, from shared Dart code with no platform branch.
- **Copy:** no new UI copy. Comments say why and follow [naming-system.md](../naming-system.md).
- `dart format` only the files you changed, never `lib/` or `test/` wholesale; check the commit's file list.

## Code facts the spec did not have

1. **P2P bytes set `lastHeardFromMachineAt` today.** `_PluginHost.deliverBinary` (`lib/ws/ws_conn.dart:1527-1534`)
   calls `_heardFromMachine()`, the same stamp relay frames set (`:619-620`, `:891-894`). The watch needs a relay-only
   time, so T1 adds `lastHeardOverRelayAt`. `lastHeardFromMachineAt` keeps its meaning for its readers today: the
   terminal's open watchdog and `_redialSocketsSilentSince` (`app_state.dart:11484-11500`).
2. **The agent tick reads the wall clock**, which `fakeAsync` does not move (`_agentSyncTick` `:3165`,
   `_startAgentSyncTimer` `:3114`; tests age lists by hand, `test/background_polling_test.dart` `_ageList`). T3 adds
   one clock seam, `AppNotifier.syncClock`, read by the tick, the two list stamps and the watch.
3. **The probe must carry `protocolVersion`.** A write guest's `terminal_capabilities` without it reaches nothing
   (`cli/src/sharing/guestStreams.ts:245-252`, `needs`): the probe would time out on a healthy session and redial it.
   It sends `{'protocolVersion': TerminalSession.protocolVersion}`, as the negotiation does (`app_state.dart:5729-5733`).
4. **Sending `terminal_capabilities` again changes nothing the negotiation owns**, provided its answer is never applied:
   the daemon's `capabilities()` (`cli/src/lib/terminalStreamManager.ts:430`) only answers from flags; the request and
   its answer carry no `streamId`, so both go over the relay, never P2P (`lib/p2p/terminal_p2p_plugin.dart:783-787`,
   `cli/src/gateway/gateway.ts:1035-1053`); `WsConn._dispatch` hands an answer to its requester alone (`:935-960`).
   The watch never calls `_applyTerminalCapabilities` or `_readTerminalCapabilities`.
5. **The relay answer is heard.** A sealed relay frame sets the heard time (`ws_conn.dart:894`), so a probe's answer
   restarts the machine's silence.
6. **Product usage on the phone is simpler than the Desktop's.** No held channels, proxy vocabulary, health measures
   or observation expiry: `begin` observations end only by their outcome (`product_measurement.dart:386-443`), so
   there is no expiry timer to port. Report days are parsed in local time (`DateTime.parse(day)`, `:503`, `:596`),
   unlike the Desktop's `_utcDayStart`; tests keep the clock at 12:00 UTC so no time zone moves a day (see the
   report's question 8).
7. **Product usage under test.** The app's own measurement is `automatic: !kUnderTest` (`app_state.dart:1392`) and
   `sendMeasurementBeforeBackground = !kUnderTest` (`:11515`). A test injects `ProductMeasurement(automatic: true,
   now: …)` through `viewerApp(productMeasurement: …)` and turns the send on.
8. **The desk's `reset()` and `dispose()` call `pause()`** (`lib/state/phone_desk.dart:602-618`). Once `pause()` means
   "in a pocket", they must stop the timer without it, or a sign-in after a sign-out never arms the net.
9. **A `desk_changed` in a pocket arms the desk poll today** (`refresh()` → `_startPolling()`, `phone_desk.dart:172-178`).
10. **The Usage page never read under test** (`autoStart && !kUnderTest`, `lib/usage/usage_controller.dart:50-55`);
    `test/usage/usage_page_test.dart:45-66` opens it with a pull. Once the page reads on open, it reads in tests too.
11. **`readRemoteUsage` has three callers in `lib/`:** `lib/phone/usage_page.dart:50-52`, `lib/phone/agent_model_controller.dart:52-54`,
    `lib/phone/new_agent_model_sheet.dart:80-84` (through `ModelsMenuController`, which builds its own
    `UsageController(autoStart: false)`, `lib/usage/models_menu_controller.dart:22-30`), and two tests
    (`test/app_state_agent_rpcs_test.dart:2052-2091`). T5 replaces it everywhere.
12. **Find trusts a list for `agentSyncInterval + 30 s`** (`_listStillCurrent`, `app_state.dart:6172-6185`): 2.5 min
    today, 5.5 min after T3 (report's question 5). It keeps reading `DateTime.now()`.
13. **`mobile-checks` runs `flutter test` only** (`.github/workflows/ci.yml:876-901`): no `flutter analyze` in CI.
14. **No `mobile/AGENTS.md` or `CLAUDE.md` exists.** The one doc that names an old interval is `mobile/README.md:59-60`
    (the desk's 15 s), rewritten in T6. No separate docs task.

## Review Focus

1. **A guest's probe.** A probe without `protocolVersion` gets no answer from a write guest's path and redials a
   healthy session every 2 to 3 min. Test: T3, test 9.
2. **A clock set back.** A heard time in the future must count as silence, or stale detection stalls for as long as
   the clock went back. Test: T3, test 11.
3. **A pocket mid-probe.** A first probe that times out as the app goes into a pocket sends no second probe and redials
   nothing from there; its count stays, and the first check after the return goes on from it. Test: T3, test 10.
4. **A pull inside the minute.** Pulling the Usage page right after it opened must end the spinner at once and read
   that machine at the minute's end, not hang or read twice. Test: T5, test 10.
5. **A push or a connect in a pocket.** A `desk_changed` in a pocket reads the desk but arms no timer; a machine that
   connects in a pocket reads nothing until the return. Tests: T6, PhoneDesk test 3 and app test 2.

---

## Task queue

| Id | Title | Files (code; tests) | Depends on | Never at once with (shared file) | Effort |
|---|---|---|---|---|---|
| T1 | `WsConn` tells relay frames from P2P ones | `lib/ws/ws_conn.dart`; `test/ws/ws_conn_relay_test.dart`, `test/ws/ws_conn_plugin_test.dart` | none | none | medium |
| T2 | Product usage in 15-min batches, paused in a pocket | `lib/measurement/product_measurement.dart`; `test/product_batch_test.dart` (new), `test/product_measurement_test.dart` | none | none | xhigh |
| T3 | Agent list every 5 min; the silence watch | `lib/state/app_state.dart`; `test/agent_pager_fixture.dart`, `test/viewer_app_fixture.dart`, `test/phone_stale_session_test.dart`, `test/app_state_phone_paths_test.dart` | T1 | T4, T5, T6 | xhigh |
| T4 | The app pauses product usage in a pocket | `lib/state/app_state.dart`; `test/viewer_app_fixture.dart`, `test/product_pocket_test.dart` (new) | T2 | T3, T5, T6 | medium |
| T5 | Usage read per machine, on demand | `lib/usage/usage_controller.dart`, `lib/usage/models_menu_controller.dart`, `lib/usage/usage_window.dart`, `lib/usage/usage_summary.dart`, `lib/phone/usage_page.dart`, `lib/phone/agent_model_controller.dart`, `lib/phone/new_agent_model_sheet.dart`, `lib/state/app_state.dart`; `test/usage/usage_read_pacing_test.dart` (new), `test/usage_read_triggers_test.dart` (new), `test/usage/usage_controller_test.dart`, `test/usage/models_menu_controller_test.dart`, `test/usage/usage_page_test.dart`, `test/usage/usage_answers_test.dart`, `test/background_polling_test.dart`, `test/app_state_agent_rpcs_test.dart` | none | T3, T4, T6 | xhigh |
| T6 | The desk: a 15-min net, a read on connect and on return, nothing in a pocket | `lib/state/phone_desk.dart`, `lib/state/app_state.dart`, `README.md`; `test/phone_desk_test.dart`, `test/viewer_app_fixture.dart`, `test/desk_reads_test.dart` (new) | none | T3, T4, T5 | high |
| T7 | The numbers: one idle hour | `test/background_requests_hour_test.dart` (new) | T2, T3, T4, T5, T6 | none | high |

**Queue facts:**
- `app_state.dart` serialises T3, T4, T5 and T6; `test/viewer_app_fixture.dart` serialises T3, T4 and T6.
- Ready at once: T1, T2, and one `app_state.dart` task (T5 by plan order: it has no dependency and is the largest).
- Start order: T1 and T2 (two dependents each), then T5; T3 when T1 lands and `app_state.dart` is free; T4 when T2
  lands; T6; T7 last.
- Longest chain: T1 → T3 → T7, but the four `app_state.dart` tasks run one after another, so the critical path is
  T5 → T3 → T4 → T6 → T7.
- Commits: each task commits its red test(s) first, then its code. Messages:
  `test(mobile): <what the test pins> (#5312)`, then `Phone: <what changed> (#5312)`.

---

### Task T1: `WsConn` tells relay frames from P2P ones

**Files:**
- Modify: `lib/ws/ws_conn.dart:197-209` (the getter and its doc), the relay call sites `:619-620` and `:891-894`.
  `_PluginHost.deliverBinary` (`:1527-1534`) keeps calling `_heardFromMachine()` only.
- Test: `test/ws/ws_conn_relay_test.dart` (group `'frames from the machine'`, `:306`),
  `test/ws/ws_conn_plugin_test.dart` (group `'what the wire can ask of the connection'`, `:274`).

**Interfaces:** Produces, on `WsConn`:
```dart
/// When this connection last opened a frame its machine sealed AND the relay carried — the relay session's own proof
/// of life. A terminal on the P2P link moves [lastHeardFromMachineAt], never this.
DateTime? get lastHeardOverRelayAt;
```

- [ ] **Step 1: Write the failing tests.**
  - `ws_conn_relay_test.dart`, `'a sealed frame moves both heard times; a relay frame of its own moves neither'`: after
    `connected()`, record both times; `link.send({'type': 'node_status', 'payload': {'online': true}})` and wait for its
    event → both unchanged; `link.send(link.machine!.target('agent_synced', {'id': 'a'}))` and wait for its event →
    `lastHeardOverRelayAt` is not null and equals `lastHeardFromMachineAt`. Wait with the file's `eventually`, never a
    fixed delay.
  - `ws_conn_plugin_test.dart`, `'bytes the wire delivers are heard from the machine, not over the relay'`: from
    `connected()`, record `conn.lastHeardOverRelayAt`; `await wire.host.deliverBinary(encodeTerminalLocal(input('x'))!)`
    → `lastHeardFromMachineAt` is set and `lastHeardOverRelayAt` equals what was recorded.
- [ ] **Step 2: Run, expect FAIL** (compile: the getter is new).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/ws/ws_conn_relay_test.dart test/ws/ws_conn_plugin_test.dart`
- [ ] **Step 3: Implement** a `_heardOverRelay()` that stamps both times with one `DateTime.now()`, called at `:620`
  and `:894`. Rewrite the doc at `:197-205` to say which time each reader wants.
- [ ] **Step 4: Run, expect PASS.**
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/ws/ test/state/stale_socket_redial_test.dart test/terminal_session_protocol_test.dart test/p2p/terminal_p2p_plugin_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(mobile): a relay frame and a P2P frame are heard apart (#5312)`
  - Code: `Phone: WsConn keeps when it last heard the machine over the relay (#5312)`

### Task T2: Product usage goes in 15-minute batches, and nothing runs in a pocket

**Files:**
- Modify `lib/measurement/product_measurement.dart`: `account` `:222-238`, `savedChoice` `:242-276`,
  `sendBeforeBackground` docs `:349-380` (`:353` "the minute's report" and `:374-375` "the next timer, which keeps
  retries to one a minute" become the batch's), `_count` `:501-518`, `_schedule` `:520-539`, `flush`/`_flush`
  `:541-624` (`_lastAttempt` goes), `dispose` `:626-635`. Port the Desktop's rules from
  `desktop/lib/measurement/product_measurement.dart:226-258` and `:1013-1300`, leaving out what code fact 6 lists.
- Create `test/product_batch_test.dart`.
- Modify `test/product_measurement_test.dart`: `'retry is immutable, current events wait, and batching is bounded'`
  (`:97-121`) now drains in one flush: assert the first resent report is the first receipt and the next is new; keep
  every other assertion. Rename `'a refused report waits for the next minute, not another try at once'` (`:636`) to
  `'… waits for the next batch …'`. Change nothing else unless the Step 4 command turns it red for that reason alone.

**Interfaces:** Produces, on `ProductMeasurement`:
```dart
static const batchDelay = Duration(minutes: 15);
static const maxReportsPerBatch = 8;          // both channels together
static const reportCounterLimit = 32;         // the server's per report (today's literal at :574)
static const earlyFlushCount = 500;           // half of the 1000 cap (:510)
static const earlyBatchSpacing = Duration(minutes: 1);
static const settingsRetryDelays = [
  Duration(minutes: 1), Duration(minutes: 2), Duration(minutes: 5), Duration(minutes: 15),
];
Future<void> flush();  // unchanged signature; now one batch, run in a microtask and joined while open
void pause();          // in a pocket: no timer and no early batch; an explicit flush() still runs
void resume();         // back: the batch at the time it was due, at once if that passed
```

**Rules:**
- **A timer only while something waits** (`_days` or `_pending` not empty), or for a settings retry. Today's arm for a
  signed-in account with nothing waiting (`:524`) goes. A counter entering an empty queue arms the batch
  `batchDelay` later; a batch that leaves something waiting arms the next `batchDelay` after it.
- **What a batch does.** It reads settings first when anything waits or the settings are unknown (`_enabled == null`
  with an account); otherwise it returns with no request. Then for each channel in order (setup, ui) report after
  report until the queue is empty, a send fails or is refused, or `maxReportsPerBatch` went in this batch.
- **Early.** In `_count`, when not paused and no report of that channel is pending, and either the counter just
  reached `earlyFlushCount` or it is new and the channel now holds more than `reportCounterLimit`: a batch now, or at
  the end of `earlyBatchSpacing` after the last early batch. An open batch is joined. A counter at or past
  `earlyFlushCount` that a batch left goes at the end of `earlyBatchSpacing`, not `batchDelay`.
- **Settings failures.** Count them in a row. While something waits, or while no read has answered since `account()`,
  the next batch is `settingsRetryDelays[min(n, 4) - 1]` after the failed read. An answer (`savedChoice`) resets the
  count. Once a read has answered, a failed read with nothing waiting arms nothing.
- **`CHOICE_CHANGED`:** today's clearing (`:615-619`), plus settings unknown again and one read right after this batch.
- **`account()`:** cancels the timer, resets the failure count and the "answered since sign-in" mark; the sign-in
  batch runs after a batch still open
  (`open.whenComplete(flush)`), whose late answers belong to the account before.
- **Pocket.** `pause()` cancels the timer and keeps its due time. While paused, `_schedule` records the due time and
  arms nothing, and `_count` starts no early batch. `resume()` arms at the kept due time, at once if it passed; with
  none, nothing. `dispose()` and `account()` clear the due time.

- [ ] **Step 1: Write the failing tests** (`test/product_batch_test.dart`).

  **Fixture**, all inside `fakeAsync`, `epoch = DateTime.utc(2026, 12, 14, 12)`:
  - `ProductMeasurement(surface: 'phone', automatic: true, now: () => async.getClock(epoch).now(), receipt: <counter>,
    sendSetup: …)`.
  - `account('scope', choice: …, send: …)`; both callbacks count their calls. `choice` answers
    `{'enabled': true, 'revision': 0}`; `send` records each report and answers `{'accepted': true}`.
  - "Settings" counts `choice` calls; the sign-in batch is the first. A distinct counter is `mark(ProductFlow.signIn,
    'm$i')`; a repeated one is `screenOpened(PhoneScreen.find, ScreenOpening.swipe)`.

  **Tests:**
  1. `'a batch goes 15 minutes after the first waiting counter, not each minute'`: `screenOpened` every minute. At
     14:59 settings 1, reports 0. At 15:00 settings 2, reports 1. At 30:00 settings 3, reports 2.
  2. `'with nothing waiting, nothing reads settings on a clock'`: nothing counted after sign-in; 3 h → settings 1,
     reports 0. Again with `enabled: false` and `screenOpened` every minute (it counts nothing): 3 h → settings 1.
  3. `'a batch sends at most 8 reports; the rest goes in the next'`: 300 distinct marks in one go → the early batch
     sends exactly `maxReportsPerBatch`; the batch 15 min later sends the remaining 2; the counter totals equal what
     was counted.
  4. `'more than 32 waiting counters, or one counter at 500, sends the batch at once'`: 33 distinct marks, then
     `flushMicrotasks` → one batch. Separately: one counter 499 times → no batch; the 500th → one.
  5. `'early batches are at least a minute apart'`: 33 distinct marks → a batch at 0; 33 more at 0:10 → none until
     1:00; one at 1:00.
  6. `'a counter at 500 that a batch left goes at the minute's end, not at 15 minutes'`: 300 distinct marks, then the
     repeated counter 600 times, synchronously → the first batch carries 8 reports without it; it goes at 1:00.
  7. `'settings that fail to load hold the batch, and retry at 1, 2, 5, then 15 minutes'`: the sign-in read answers;
     one `screenOpened` at 0:30; from the batch at 15:30 `choice` throws → settings reads at 15:30, 16:30, 18:30,
     23:30, 38:30 and 53:30, none between, reports 0; then `choice` answers → the next retry sends it, and retries stop.
  8. `'unknown settings retry until one answers, then nothing'`: `choice` throws at sign-in and at 1:00, answers at
     3:00 (settings 3); 3 h with nothing waiting → still 3. Second case: settings known, a failed `flush()` with
     nothing waiting → no retry in 3 h.
  9. `'a flush with nothing waiting asks nothing once settings are known'`: after sign-in, `flush()` → settings 1,
     reports 0.
  10. `'CHOICE_CHANGED reads the settings right after the batch'`: `send` answers
      `{'accepted': false, 'reason': 'CHOICE_CHANGED'}` → settings +1 in the same instant, and the counters are gone.
  11. `'an account change while a batch is open: its late answers are dropped, and the new sign-in reads after it'`:
      `send` held on a `Completer`; `account('other', …)`; complete it → no report counted for `other` from it, and
      `other`'s settings read comes after.
  12. `'in a pocket no batch runs; back, it goes at the time it was due'`: `screenOpened` at 0 (due 15:00); `pause()`
      at 5:00; 33 distinct marks at 6:00 → nothing (no early batch); at 125:00 settings 1, reports 0; `resume()` →
      a batch at once. Second case: `pause()` at 5:00, `resume()` at 10:00 → the batch at 15:00, not at 10:00 or 25:00.
  13. `'an explicit flush still runs in a pocket'`: `pause()`, then `sendBeforeBackground()` → the waiting report goes.
- [ ] **Step 2: Run, expect FAIL** (compile: `pause`, `resume` and the constants are new; then 1-10 and 12 on the
  base's 2-s-then-minute pacing; 11 and 13 pin what must not break).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/product_batch_test.dart`
- [ ] **Step 3: Implement** the constants and rules, then adapt `product_measurement_test.dart` as listed.
- [ ] **Step 4: Run, expect PASS.**
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/product_batch_test.dart test/product_measurement_test.dart test/onboarding_measurement_test.dart test/product_resumes_test.dart test/product_connections_test.dart test/launch_measurement_test.dart test/measurement_controls_test.dart test/app_state_flow_measurement_test.dart test/product_feedback_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(mobile): product usage goes in 15-minute batches, and nothing runs in a pocket (#5312)`
  - Code: `Phone: product usage in 15-minute batches, early when full, paused in a pocket (#5312)`

### Task T3: The agent list every 5 minutes; the silence watch owns stale detection

**Files:**
- Modify `lib/state/app_state.dart`:
  - `agentSyncInterval` `:1566-1574`: 5 min; its doc says it is the safety net under the pushes and that stale
    detection is the silence watch's.
  - The clock seam: `_startAgentSyncTimer` `:3114`, `_agentSyncTick` `:3165`, `_resumeBackgroundPolls` `:11357`, and
    the list stamps `:3302` and `:5428` read `syncClock()`. Nothing else moves to it (Find keeps `DateTime.now()`,
    code fact 12).
  - `_syncAgentsOnce` `:3264-3352`: the `on WsRequestTimeout` branch (`:3336-3346`) and the count reset at `:3286` go;
    a timeout is silent like any other failure. Rewrite the docs at `:3142-3157`, `:3229-3250` and `syncAgentsForTest`
    `:2852-2853` ("two minutes", "the only thing left watching for" a timeout).
  - `agentSyncStaleTicks` and `_agentSyncTimeouts` (`:3215-3227`) move to the watch, renamed below.
  - The watch starts and stops inside `_startAgentSyncTimer` (`:3107-3116`), `_stopAgentSyncTimer` and
    `_stopAllAgentSyncTimers` (`:3197-3213`) and `_pauseBackgroundPolls` (`:11432-11450`), so it follows the list
    timer through connect, pocket, return, disconnect, removal (`:2990`, `:7526`), sign-out (`:2103`, `:2417`) and
    `dispose` (`:11734`).
- Modify `test/agent_pager_fixture.dart`: `PagerConn` gets `DateTime Function() clock = DateTime.now` and
  `DateTime? heardOverRelay`, and overrides `lastHeardOverRelayAt` to return it.
- Modify `test/viewer_app_fixture.dart`: `ScriptedConn.request` stamps `heardOverRelay = clock()` when it returns an
  answer (a sealed reply is heard), never when it throws; `viewerApp` builds each `ScriptedConn` with
  `clock: () => app.syncClock()`.
- Rewrite `test/phone_stale_session_test.dart`: keep its header (the real failure's shape); its list-tick tests become
  the watch's tests below.
- Modify `test/app_state_phone_paths_test.dart:694-721`: name `'… re-read every minute …'` becomes `'… re-read on
  every agent sync …'`; add test 1 below beside it.

**Interfaces:** Consumes T1's `WsConn.lastHeardOverRelayAt`. Produces, on `AppNotifier`:
```dart
static const agentSyncInterval = Duration(minutes: 5);
static const silenceCheckInterval = Duration(minutes: 1);   // the watch's local check, which sends nothing itself
static const silenceBeforeProbe = Duration(minutes: 2);     // relay silence that earns a probe
static const staleProbeTimeout = Duration(seconds: 10);
@visibleForTesting
static const staleProbesBeforeRedial = 2;                   // was agentSyncStaleTicks
/// The clock the agent list's tick and the silence watch read: a field only so a test under a fake clock moves it.
@visibleForTesting
DateTime Function() syncClock = DateTime.now;
/// One check of [machineId]'s silence, as its timer makes it.
@visibleForTesting
void checkSilenceForTest(String machineId);
```

**Rules (the watch, per machine):**
- A periodic `silenceCheckInterval` timer per machine whose list timer runs (`_silenceChecks`).
- A check sends nothing unless the machine is `connected`, its connection `isReady`, no probe of it is in flight, and
  it is silent: `lastHeardOverRelayAt` is null, at least `silenceBeforeProbe` before `syncClock()`, or after it (a
  clock set back counts as silence).
- **Probe:** `connection.request('terminal_capabilities', payload: {'protocolVersion':
  TerminalSession.protocolVersion}, timeout: staleProbeTimeout)`. Its answer is dropped, never applied.
- **Outcomes:** an answer clears the machine's count. A timeout with a relay frame heard after the probe went clears it
  (slow, not gone). Any other failure clears it. Otherwise the count goes up; below `staleProbesBeforeRedial` the
  next probe goes at once; at it, the count clears, one `appLog.warn('ws', …)` line names the machine by its short
  id, and `_recoverStaleSession(machine, connection)` runs.
- After an `await`: a timeout counts only while `_machineWorkCurrent(machine, revision)` holds and the machine is still
  `connected`; a second probe or a redial goes only while its check timer runs. So a timeout that lands in a pocket
  counts but sends nothing, and the first check after the return goes on from that count (as `_pauseBackgroundPolls`
  keeps what the list counted). `_stopAgentSyncTimer` and sign-out clear the count.
- At most one probe in flight per machine (`_staleProbing`).

- [ ] **Step 1: Write the failing tests.** In `phone_stale_session_test.dart` unless named otherwise. **Rig**, inside
  `fakeAsync`: `viewerApp()` with `syncClock = () => async.getClock(epoch).now()`, one machine `m` answering
  `agents_list` (`agentJson('a')`) and `terminal_capabilities` (`capabilities()`), the machine-list re-reads put a day
  off as `background_polling_test.dart`'s `_phone()` does, then `bootstrap()` and
  `connectionStatusForTest('m', ConnectionStatus.connected)` at 0:00. "Probes" counts `terminal_capabilities`
  requests after setup. "Stale" replaces both answers with one that waits `staleProbeTimeout` and throws
  `WsRequestTimeout`. "A push" sets `rig.conn('m').heardOverRelay = rig.app.syncClock()`.
  1. (`app_state_phone_paths_test.dart`) `'the agent list is read every 5 minutes, not every 2'`:
     `expect(AppNotifier.agentSyncInterval, const Duration(minutes: 5))`; with the rig's clock, lists +0 at 2:00 and
     4:59, +1 at 5:00, +2 at 10:00.
  2. `'a relay session gone stale is redialled within 3 min 20 s of its last frame'`: a push at 1:01, then stale →
     `redials == 0` at 4:19, `== 1` at 4:21, and `nodeOnline` is false.
  3. `'a machine that pushes gets no probe'`: a push every 90 s for 1 h → probes 0.
  4. `'a quiet machine that answers is probed at most 30 times an hour'`: no pushes, answers on → 1 h: probes between
     1 and 30, redials 0.
  5. `'one timeout sends the second probe at once; its answer starts the count over'`: the first probe times out at
     2:10 → a second probe at 2:10, which answers → redials 0; one more timeout later redials nothing.
  6. `'a frame heard after the probe went is a slow machine, not a stale one'`: stale, with a push 5 s after the probe
     → one probe, no second, redials 0.
  7. `'a failure other than a timeout starts the count over'`: timeout, then a `refusal('BUSY')`, then a timeout →
     redials 0.
  8. `'one probe in flight per machine'`: stale; `checkSilenceForTest('m')` twice in the same instant → 1 probe.
  9. `'the probe asks with protocolVersion, and its answer changes no terminal state'` (Review Focus 1): the probe's
     payload is `{'protocolVersion': TerminalSession.protocolVersion}` and `timeouts['terminal_capabilities']` is
     `staleProbeTimeout`; answer it with `{'available': false}` → `terminalCapabilityAvailable` stays true.
  10. `'in a pocket nothing is checked; a probe that timed out there sends no second one'` (Review Focus 3): stale; the
      first probe goes at 2:00; `handleAppPaused()` at 2:05 → nothing more by 3:00, and redials 0; then 1 h in the
      pocket → probes and redials unchanged; `handleAppResumed()` → the next check's one timeout redials.
  11. `'a heard time after now counts as silence'` (Review Focus 2): `heardOverRelay` one day ahead → a probe at the
      next check.
  12. `'the watch stops with the list'`: after `connectionStatusForTest('m', ConnectionStatus.reconnecting)`, 1 h →
      probes 0; same after the machine leaves the list and after sign-out.
  13. `'two list timeouts in a row no longer redial'`: `agents_list` throws `WsRequestTimeout`;
      `syncAgentsForTest('m')` twice → redials 0, `nodeOnline` true.
- [ ] **Step 2: Run, expect FAIL** (compile: the new names; then 1 on the 2-min interval and 13 on today's list
  redial).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_stale_session_test.dart test/app_state_phone_paths_test.dart`
- [ ] **Step 3: Implement** the interfaces and rules, the fixture changes and the doc rewrites.
- [ ] **Step 4: Run, expect PASS.**
  - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_stale_session_test.dart test/app_state_phone_paths_test.dart test/background_polling_test.dart test/app_state_machines_test.dart test/app_state_machine_events_test.dart test/state/stale_socket_redial_test.dart test/state/pocket_terminal_test.dart test/phone_socket_drop_test.dart test/agent_pager_attach_test.dart`
  - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_edge/ test/app_state_terminals_test.dart test/app_state_events_test.dart test/app_state_push_test.dart test/search_when_test.dart test/phone_guest_hold_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(mobile): the agent list every 5 minutes; a quiet relay is probed and a stale one redialled (#5312)`
  - Code: `Phone: the agent list's net every 5 minutes; a silence watch finds a stale relay session (#5312)`

### Task T4: The app pauses product usage in a pocket

**Files:**
- Modify `lib/state/app_state.dart`:
  - `handleAppPaused` `:11390-11415`: `productMeasurement.pause()` after `_sendMeasurementBeforeBackground()`, whether
    the send is on or not.
  - `handleAppResumed` `:11292-11341`: `if (pausedAt != null) productMeasurement.resume()`, signed in or not (the
    setup channel counts signed out).
- Modify `test/viewer_app_fixture.dart`: `FakeApi` gets `Object? usageReportFailure`; `productUsageReport` records the
  report, then throws it when set.
- Create `test/product_pocket_test.dart`.

**Interfaces:** Consumes T2's `ProductMeasurement.pause()` and `resume()`.

- [ ] **Step 1: Write the failing tests.** **Rig**, inside `fakeAsync`, `epoch = DateTime.utc(2026, 12, 14, 12)`:
  `viewerApp(productMeasurement: ProductMeasurement(surface: 'phone', automatic: true, now: () =>
  async.getClock(epoch).now(), sendSetup: …))`, `sendMeasurementBeforeBackground = true`, no machines, the
  machine-list re-reads a day off, `bootstrap()`. Settings reads are `api.usageChoiceAsks` entries that are null;
  attempts are `api.usageReports.length`.
  1. `'in a pocket the batch does not run; the return sends it when it came due there'`: `screenOpened` at 0;
     `usageReportFailure` set; `handleAppPaused()` at 5:00 → one attempt (the pocket's batch), which fails; 2 h →
     settings and attempts unchanged; clear the failure; `handleAppResumed()` → one batch at once, the report sent.
  2. `'counts made in a pocket start nothing until the return'`: `handleAppPaused()`, then 33 distinct
     `mark(ProductFlow.signIn, 'm$i')` → 1 h: no settings read, no attempt; `handleAppResumed()` → one batch at once
     (it came due in the pocket, 15 min after the first of them).
- [ ] **Step 2: Run, expect FAIL** (T2 alone lets the batch timer run in the pocket).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/product_pocket_test.dart`
- [ ] **Step 3: Implement** the two calls and the fixture field.
- [ ] **Step 4: Run, expect PASS.**
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/product_pocket_test.dart test/app_state_flow_measurement_test.dart test/background_polling_test.dart test/product_batch_test.dart test/state/pocket_terminal_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(mobile): product usage waits in a pocket and goes on the return (#5312)`
  - Code: `Phone: pause product usage in a pocket, resume it on the return (#5312)`

### Task T5: Usage is read per machine, on demand, at most once a minute each; the timer goes

**Files:**
- Modify `lib/usage/usage_controller.dart`: the whole class. The remote list becomes keyed by machine id; the timer,
  `interval`, `autoStart`, `start()`, `_timer`, `_pollingWhenPaused` and the `kUnderTest` guard go; the class doc
  (`:11-40`) says reads are per machine and asked for, with no clock of its own.
- Modify `lib/usage/models_menu_controller.dart:22-30`: `readMachine` and `machineIds` replace `remote`; drop
  `autoStart`. Its own 1-minute gate (`:44-53`) stays (report's question 6).
- Modify callers: `lib/phone/usage_page.dart` (`:41-81`; docs `:41-47`, `:59-63`, `:135`, `:350`),
  `lib/phone/agent_model_controller.dart:49-54`, `lib/phone/new_agent_model_sheet.dart:80-84`.
- Modify comments only: `lib/usage/usage_window.dart:70-72` (minute granularity because a machine is read at most once
  a minute, not because of a poll), `lib/usage/usage_summary.dart:6-10` (no poller to duplicate: the page reads on
  demand).
- Modify `lib/state/app_state.dart`: `readRemoteUsage`/`_readMachineUsage` (`:6187-6226`) become the pair below; at
  `case 'turn_ended':` (`:11086`), first `onTurnEnded?.call(machine.machine.machineId)`.
- Create `test/usage/usage_read_pacing_test.dart` and `test/usage_read_triggers_test.dart`.
- Modify tests to the new API, keeping each test's assertions: `test/usage/usage_controller_test.dart` (its timer
  tests `:304-360` are replaced by the pacing file), `test/usage/models_menu_controller_test.dart` (`:48`, `:199`,
  `:223`, `:235`, `:248`), `test/usage/usage_page_test.dart` (`_Usage` `:13-27`; `openPage` `:45-66` no longer needs
  the pull for a first read, its doc says so), `test/background_polling_test.dart` (`_UsageApp` `:443-460` lists one
  machine; the `'usage: …'` test `:320-353` counts the open read), `test/app_state_agent_rpcs_test.dart:2052-2091`,
  and the comment at `test/usage/usage_answers_test.dart:290`.

**Interfaces:** Produces:
```dart
// UsageController
UsageController({
  List<UsageSource> sources = const [],
  Future<MachineUsage?> Function(String machineId)? readMachine,  // null: nothing to read
  Iterable<String> Function()? machineIds,                        // the machines a read may ask now
  DateTime Function()? now,                                       // default DateTime.now
});
static const machineCap = Duration(minutes: 1);
Future<void> refresh();            // every listed machine, each through its cap; done when the reads it started land
void turnEnded(String machineId);  // that machine through its cap; nothing for one machineIds() does not list
void pause();                      // trailing reads stop; a read under way still lands
void resume();                     // after pause(): refresh(); without one, nothing
List<MachineUsage> get machines;   // in the order machines first answered

// ModelsMenuController
ModelsMenuController({
  UsageController? usage,
  Future<MachineUsage?> Function(String machineId)? readMachine,
  Iterable<String> Function()? machineIds,
  DateTime Function()? now,
});

// AppNotifier (readRemoteUsage is removed)
/// The machines whose usage may be read now: connected (today's filter, app_state.dart:6201-6206).
Iterable<String> get usageMachineIds;
/// One `usage_read` to [machineId], 10-s timeout; null when it does not answer or has nothing to say. Never throws.
Future<MachineUsage?> readMachineUsage(String machineId);
/// Set by the open Usage page: a machine's turn ended.
void Function(String machineId)? onTurnEnded;
```

**Rules:**
- **When a read starts.** Machine X is read only while `machineIds()` lists it, at most one read in flight for it and
  at most one start per `machineCap`. A trigger inside the cap arms one trailing read at the cap's end; more triggers
  arm no more. A trailing read for a machine no longer listed reads nothing.
- **Merging.** An answer replaces that machine's entry, carrying a `UsageStatus.failed` provider's last figures from
  its previous entry; signed out is news and takes the figure down (today's `_keepLastGood`, `:224-268`, per
  machine). A null answer, or a throw, keeps the entry. A read that lands after a newer read of the same machine
  started, or after `dispose`, changes nothing.
- **State.** `loading`: a read was asked and none has landed. `hasAnswer`: one landed, or `refresh()` found nobody to
  ask (it resolves at once, empty, as today). `stale`: some machine's shown entry carries a figure from an earlier
  read.
- **No timer** but the trailing reads' one-shots. `pause()` cancels them; `resume()` calls `refresh()`, which takes
  any machine owed.
- **The page** builds `UsageController(readMachine: notifier.readMachineUsage, machineIds: () =>
  notifier.usageMachineIds)`; `initState` sets `notifier.onTurnEnded = _usage.turnEnded` and calls `_usage.refresh()`
  (the open read); `dispose` clears `onTurnEnded` only if it is still its own. Pull-to-refresh stays `usage.refresh`
  (through the caps). Its lifecycle handling (`:59-73`) stays.
- **The sheets:** `agent_model_controller.dart` passes `readMachine: notifier.readMachineUsage, machineIds: () =>
  notifier.usageMachineIds`; `new_agent_model_sheet.dart` passes the same reader and `machineIds: () =>
  [widget.machineId]`.

- [ ] **Step 1: Write the failing tests.**

  **`test/usage/usage_read_pacing_test.dart`**, inside `fakeAsync`, `now: () => async.getClock(epoch).now()`, machines
  `m1` and `m2`, a scripted `readMachine` counting reads per id and answering a Claude figure unless a test says else:
  1. `'opening reads each listed machine once, and nothing after'`: `refresh()` → `{m1: 1, m2: 1}`; 3 h → the same.
  2. `'a turn_ended reads that machine and no other'`: at 2:00 `turnEnded('m1')` → m1 +1, m2 +0.
  3. `'triggers inside the minute make one trailing read at its end'`: `turnEnded('m1')` at 0:10, 0:20, 0:50 → nothing
     until 1:00, one read at 1:00, nothing after.
  4. `'a busy hour reads a machine at most 60 times'`: `turnEnded('m1')` every 10 s for 1 h after the open → m1's
     reads in that hour between 59 and 60.
  5. `'a machine not listed is not read'`: `turnEnded('m3')` → 0; m1 leaves `machineIds` while its trailing read
     waits → no read at its end.
  6. `'a failed read keeps the last figure and says it is stale; an answer clears it'`.
  7. `"one machine's answer leaves the other's figures as they were"`.
  8. `'in a pocket no trailing read; the return reads what is owed through the cap'`: `turnEnded('m1')` at 0:10,
     `pause()` at 0:20; 5:00 → no read; `resume()` → m1 +1, m2 +1.
  9. `'an older answer never overwrites a newer one of the same machine'`, and `'nothing lands after dispose'` (a
     trailing read armed, `dispose()`, no read at its end).
  10. `"a pull inside the minute ends at once, and the machine is read at the minute's end"` (Review Focus 4):
      `refresh()` at 0, `refresh()` at 0:30 completes with no read; one read each at 1:00.

  **`test/usage_read_triggers_test.dart`** (`testWidgets`, the page on a `signedInWith({'m': ['a'], 'n': ['b']})`
  rig, each machine answering `usage_read` with a Claude figure and counting; each test ends with the page popped and
  `rig.app.dispose()` inside its body, so no timer is left):
  1. `'the Usage page reads every connected machine when it opens'`: `usage_read` m 1, n 1.
  2. `"a machine's turn_ended reads that machine while the page is open"`: after `tester.pump(1 min)`,
     `handleEventForTest('m', {'type': 'turn_ended', 'payload': {'agentId': 'a'}})` → m 2, n 1.
  3. `'an idle hour with the page open reads each machine once'`: 60 × `tester.pump(1 min)` → m 1, n 1.
  4. `'with the page closed a turn_ended reads nothing'`: pop the page, then a `turn_ended` → no read.
- [ ] **Step 2: Run, expect FAIL** (compile: the new API; then the page reads nothing on open under test today).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/usage/usage_read_pacing_test.dart test/usage_read_triggers_test.dart`
- [ ] **Step 3: Implement** `UsageController`, then `ModelsMenuController`, the `AppNotifier` pair and hook, the page
  and the sheets; then move the listed tests to the new API. `grep -rn "autoStart\|readRemoteUsage" mobile/lib
  mobile/test` finds nothing.
- [ ] **Step 4: Run, expect PASS.**
  - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/usage/ test/usage_read_triggers_test.dart test/background_polling_test.dart test/app_state_agent_rpcs_test.dart`
  - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_model_sheet_test.dart test/phone_new_agent_test.dart test/phone_engine_preselection_test.dart test/find_models_test.dart test/settings/`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(mobile): the Usage page reads a machine on open and after its turn, at most once a minute (#5312)`
  - Code: `Phone: usage read per machine on demand; the Usage page's minute timer goes (#5312)`

### Task T6: The desk: a 15-minute net, a read on a connect and on the return, nothing armed in a pocket

**Files:**
- Modify `lib/state/phone_desk.dart`:
  - The constructor default (`:38`) becomes `pollInterval = safetyNetInterval`; the doc at `:42-53` is rewritten: the
    desk follows `desk_changed` and is read on a connect and on the return; this read is a safety net for a push
    missed. The sentence "15s is the beat the desktop reads the desk on" goes.
  - `pause()` (`:184-187`) means "in a pocket": it stops the timer and holds it until `resume()`. While paused,
    `refresh()` (a push, a connect) reads but arms nothing, and so does a first read (`:234`).
  - `reset()` and `dispose()` (`:602-618`) stop the timer without pausing (code fact 8).
- Modify `lib/state/app_state.dart`: `handleAppResumed` `:11317` calls `_desk.resume()`; `_onConnectionStatus`'s
  connected branch (`:2798-2820`) calls `unawaited(_desk.refresh())` when `_pausedAt == null`.
- Modify `README.md:59-60`: the phone follows desk updates over machine relay sockets, reads the desk again when a
  machine connects and when it comes back to the front, and every 15 minutes in the foreground as a safety net.
- Modify `test/phone_desk_test.dart`: the fixture's default (`:138-140`) becomes `PhoneDesk.safetyNetInterval`, its
  comment the 15-minute net's. `'a foreground phone keeps reading the desk on its own'` (`:605`) keeps its short poll.
- Modify `test/viewer_app_fixture.dart`: `FakeApi.desk()` counts `deskReads`.
- Create `test/desk_reads_test.dart`.

**Interfaces:** Produces, on `PhoneDesk`:
```dart
static const safetyNetInterval = Duration(minutes: 15);
void pause();            // in a pocket: no timer until resume()
Future<void> resume();   // back from a pocket: read now, and arm the net again
```

- [ ] **Step 1: Write the failing tests.**

  **`phone_desk_test.dart`**, inside `fakeAsync`, a desk with the default interval:
  1. `"the desk's own read is a 15-minute safety net"`: `expect(PhoneDesk.safetyNetInterval, const Duration(minutes:
     15))`; joined → reads 1; at 14:59 → 1; 15:00 → 2; 30:00 → 3.
  2. `'a desk_changed reads a newer revision at once, between the safety net's reads'`: `noticeRevision(revision + 1)`
     at 1:00 → +1; the same revision again → +0.
  3. `'in a pocket a push reads the desk but arms nothing; the return reads and arms the net'` (Review Focus 5):
     `pause()`; `noticeRevision` newer → +1; 1 h → no more; `resume()` → +1; 15 min later → +1.
  4. `'a sign-in after a sign-out arms the net again'`: `reset()`, `ensure()` → join; 15 min later → a read.

  **`test/desk_reads_test.dart`**, `viewerApp` inside `fakeAsync`, signed in, one machine, the machine-list re-reads a
  day off:
  1. `'a machine that connects reads the desk'`: `connectionStatusForTest('m', ConnectionStatus.connected)` →
     `deskReads` +1.
  2. `'a machine that connects in a pocket reads nothing; the return reads once'` (Review Focus 5):
     `handleAppPaused()`, connect → +0; `handleAppResumed()` → +1.
  3. `'an idle phone in front reads the desk every 15 minutes, not every 15 seconds'`: 1 h → 4.
- [ ] **Step 2: Run, expect FAIL** (compile: `safetyNetInterval`, `resume`; then the 15-s net, no read on a connect,
  and a push arming the poll in a pocket).
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_desk_test.dart test/desk_reads_test.dart`
- [ ] **Step 3: Implement** the interfaces and the edits above.
- [ ] **Step 4: Run, expect PASS.**
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_desk_test.dart test/desk_reads_test.dart test/desk_writes_test.dart test/desk_write_test.dart test/desk_write_bound_test.dart test/desk_groups_test.dart test/desk_full_tab_test.dart test/desk_tab_filter_bar_test.dart test/app_state_machine_events_test.dart test/app_state_phone_paths_test.dart test/background_polling_test.dart test/app_state_sign_in_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code and the README.
  - Red: `test(mobile): the desk's net every 15 minutes, a read on a connect, nothing armed in a pocket (#5312)`
  - Code: `Phone: the desk's safety net every 15 minutes, read on a connect and on the return (#5312)`

### Task T7: The numbers, one idle hour (one commit)

**Files:** Create `test/background_requests_hour_test.dart`.

**Fixture**, inside `fakeAsync`, `epoch = DateTime.utc(2026, 12, 14, 12)`, every clock `() => async.getClock(epoch).now()`:
- `viewerApp(productMeasurement: ProductMeasurement(surface: 'phone', automatic: true, now: …, sendSetup: …))`,
  `syncClock` set, `sendMeasurementBeforeBackground = true`, machines `m` and `n` answering `agents_list`,
  `terminal_capabilities` and `usage_read` and counting each per machine; the machine-list re-reads a day off.
- `bootstrap()`, both machines connected, then 16 min of settling. Counts start after it, so the sign-in's settings
  read and the batch the connects' own counts start (`_measureConnection`, at 15:00) are not in them.
- The Usage page as the page builds it: `UsageController(readMachine: app.readMachineUsage, machineIds: () =>
  app.usageMachineIds)`, `app.onTurnEnded = usage.turnEnded`, `usage.refresh()` at the start of the counted hour.
- `m` pushes: a relay frame (`heardOverRelay = app.syncClock()`) every 90 s. `n` is quiet.
- Two hours, each on a fresh app and clock: **idle** (nothing counted) and **counting** (`screenOpened` every minute).
- Each hour prints one JSON line per kind (`// ignore: avoid_print`): `agents_list`, `usage_read` and probes per
  machine; `/api/desk` (`deskReads`); settings reads and report attempts.

- [ ] **Step 1: Write the test.**
  - Idle hour: `agents_list` ≤ 12 per machine; `deskReads` ≤ 4; settings 0 and reports 0; `usage_read` == 1 per
    machine; probes `m` == 0 and `n` ≤ 30.
  - Counting hour: settings ≤ 4 and reports ≤ 4.
- [ ] **Step 2: Run, expect PASS**, and keep the printout.
  `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/background_requests_hour_test.dart`
- [ ] **Step 3: Commit.** `test(mobile): count each background request in an idle phone hour (#5312)`

  No red of its own: each row's red is in its task. It cannot run on the base, whose agent tick reads the wall clock
  (code fact 2) and whose Usage page never reads under test (code fact 10). The table's "before" column is the base's
  intervals: `agents_list` 30 (120 s), `/api/desk` 240 (15 s), settings 60 (60 s, signed in), reports 60 (one a
  minute when counted each minute), `usage_read` 60 (60 s while open), probes 0.

---

## Verification

A tester runs these on the final head.

1. **The tests of what changed**, each command with at most 4 workers:
   - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/ws/ test/state/ test/terminal_session_protocol_test.dart test/p2p/ test/phone_stale_session_test.dart test/app_state_phone_paths_test.dart test/app_state_machines_test.dart test/app_state_machine_events_test.dart test/phone_socket_drop_test.dart test/agent_pager_attach_test.dart`
   - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/product_batch_test.dart test/product_measurement_test.dart test/product_pocket_test.dart test/onboarding_measurement_test.dart test/product_resumes_test.dart test/product_connections_test.dart test/launch_measurement_test.dart test/measurement_controls_test.dart test/app_state_flow_measurement_test.dart test/product_feedback_test.dart`
   - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/usage/ test/usage_read_triggers_test.dart test/background_polling_test.dart test/app_state_agent_rpcs_test.dart test/phone_model_sheet_test.dart test/phone_new_agent_test.dart test/find_models_test.dart`
   - `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4 test/phone_desk_test.dart test/desk_reads_test.dart test/desk_writes_test.dart test/desk_groups_test.dart test/background_requests_hour_test.dart`
   - Then the whole suite, as `mobile-checks` runs it: `cd mobile && HARNESS_TEST_WORKERS=4 flutter test --concurrency=4`
2. **Analyze and format:** `cd mobile && flutter analyze` (CI does not, code fact 13), and
   `dart format --output=none --set-exit-if-changed` on the changed `.dart` files. `grep -rn
   "autoStart\|readRemoteUsage\|agentSyncStaleTicks\|_agentSyncTimeouts" mobile/lib mobile/test` finds nothing.
3. **Local gates: none.** `python3 scripts/local-checks.py --list` with the branch's paths (`mobile/…`, `docs/plans/…`)
   selects nothing: no `CHECKS` path pattern (`scripts/local-checks.py:56-92`) matches `mobile/` or `docs/`, no
   `CLI_SHARED` file changes, and the core lists name only `cli/` paths. Run `--list` once on the final diff to
   confirm.
4. **The numbers.** T7's printout is the "after" column and its Step 3 note the "before" column, in one PR-body table
   per hour (idle, counting).
5. **End to end: none.** No screen or flow changes, only timing, and every path runs in the VM tests through the same
   lifecycle handlers both platforms call. The spec takes the real counts from phones after the release. No check of
   [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run) covers `mobile/`.
6. **PR CI.** `mobile-checks` (`flutter test`), and the backend suite, whose `PR_READS` take `mobile/lib/measurement/`
   (`scripts/ci-plan.py:532`). Nothing selects `desktop-tests`: `ws_conn.dart` is not among the phone files Desktop's
   tests read (`scripts/ci-plan.py:669-672`). The PR body names the platforms, iOS and Android, from shared Dart code.
