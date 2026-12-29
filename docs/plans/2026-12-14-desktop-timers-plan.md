# Desktop timers: push first, named safety nets (#5298) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): a queue of tasks, each in its
> own worktree, its failing test committed before its code. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An idle Desktop stops asking on fixed one-minute and five-minute timers. Pushes keep it current, and each of
the four reads keeps one named safety net.

**Architecture:** Each row keeps its owner (spec, Approach 1). `AppNotifier` owns the agent sync and the backend tick.
`ProductMeasurement` owns the report pacing and reads settings only for a batch. `ModelsMenuController` owns usage
pacing, over a `UsageController` that now holds one entry per machine and has no timer of its own.
`ExperimentalFeaturesStore` loses its own clock and reads when the tick asks. No new pushes or routes, and no daemon
behaviour change: the daemon gets one corrected comment (T11).

**Tech Stack:** Flutter/Dart (`desktop/`), `flutter_test`, `fake_async`, `package:clock`; one TypeScript comment
(`cli/`).

**Spec:** [docs/plans/2026-12-14-desktop-timers-design.md](2026-12-14-desktop-timers-design.md). The spec is the
authority. Executors read both.

Line numbers are this worktree's (`e03f8ba34a`). Every path is under `desktop/` unless it says otherwise.

## Settled calls (spec, last two sections)

The leader accepted the spec's nine calls. Each is a rule in the task named, with no question left open.

1. **Late or busy** is told by the daemon's own sentences, quoted in T4's tests. `usage_read` has no reason field, and
   the daemon does not change. (T4)
2. **Follow-up chain:** a follow-up read's own late answer arms no further follow-up. (T5)
3. **Observation expiry:** product usage gets an expiry timer, so a flow ending 15 to 30 min after it starts still
   counts `unknown`. (T2)
4. **Agents back in sight:** today's rule, with the new constant: one read when the window was away at least one
   interval. (T1)
5. **Shares can skip a tick**, as today: `machines()` stamps `_sharesReadAt` after the `/api/machines` GET
   (`api_client.dart:782`), so a tick that answers faster than the last finds the shares not yet due. Noted in the PR
   body, not changed. (T8)
6. **A partial answer:** each provider keeps its own last figure when one answers and the other fails. (T5)
7. **The 8-report limit** is per batch, across both channels. (T2)
8. **The hide flush** hooks the signed-in workspace (`AppNotifier.appLifecycleChanged`). (T3)
9. **Reconnecting:** a machine that is only `reconnecting` keeps its usage row. A removed or offline (`disconnected`)
   machine loses it. (T6)

The leader's answers on the plan:
- **No timed settings read.** A batch arms only while counters wait. Nothing reads product-usage settings on a clock
  while the queue is empty, and no task adds such a timer. Sharing turned on elsewhere waits for the next sign-in,
  launch or Settings visit. (T2; T9 counts it.) The spec's settings retries (1, 2, 5, then 15 min) hold a batch, so
  they run while counters wait, and also while the settings are still unknown, i.e. no read has answered since sign-in
  (builder's call: otherwise a network blip at sign-in stops counting for the whole session, a lost measure). Once a
  read has answered, a failed read with nothing waiting arms nothing.
- **`UsageController`'s unused 60-s timer goes.** (T5)
- **The daemon's stale `CODEX_FRESH_MS` comment is fixed**, comment only. (T11)
- **`mobile/` is a separate item.**

## Global Constraints

- **Row 2:** `AppNotifier.agentSyncInterval` is 5 min. The reconnect read is `_onMachineConnected` →
  `_loadMachineData(force: true)` (`app_state.dart:5155`). Guests and hidden windows arm nothing.
- **Row 3, when a batch goes:** the first of:
  - 15 min after the first counter waiting;
  - the window going hidden or paused;
  - the app quitting, inside the existing 1-s exit bound;
  - early: a channel has more than 32 counters waiting, or any counter reaches 500.
- **Row 3, no timed settings read:** a batch timer arms only while counters (or an unsent report) wait. With nothing
  waiting, nothing reads settings on a clock.
- **Row 3, what a batch does:**
  - It GETs settings first. Sign-in and the Settings page still read them.
  - Settings that fail to load hold the batch, and retries wait 1, 2, 5, then 15 min. A retry is the held batch, so
    it too arms only while counters wait.
  - It sends report after report, at most 8 per batch (a named constant).
  - The counters, days, receipts and 32-counter limit per report are unchanged.
- **Row 5, reads:** one machine per read, merged by machine. Triggers: that machine's `turn_ended`; a usage view
  opening (models panel, model search, grid picker, Settings → Usage, resource preview), which reads every connected
  machine; the machine connecting.
- **Row 5, pacing:**
  - At most 1 read a minute per machine, plus one trailing read at the end of the minute.
  - Safety net every 45 min. `maxAge` stays 1 h.
  - A late or busy answer reads again 2 min later; a follow-up's own late answer arms none. A failed read retries at
    1, 2 and 5 min. Each counts against the cap.
  - `UsageController` has no timer of its own: its unused 60-s `start()` goes.
- **Row 5, rows:**
  - A failed or empty read keeps the last figure, provider by provider.
  - A machine that is only `reconnecting` keeps its row. One that goes `disconnected`, leaves the list or is removed
    loses its row at once.
  - Sign-out clears every row and stops the timer.
  - Hidden: a read that comes due, a `turn_ended` included, is owed and made on return.
- **Row 7, the tick:** `machineListSafetyNetInterval` is 15 min. The tick reads the desk, the machines and the
  experimental settings, and still loads Agent Messages when they never loaded.
- **Row 7, experimental settings:** the store has no clock of its own. A failed read retries at 30 s, 1, 2 and 5 min,
  then waits for the tick.
- **Row 7, shares and pushes:**
  - `sharesReadInterval` is 15 min. `machines_changed {reason: harness_shares}` and `sharesChanged()` still force a
    read, and the shares' failure backoff stays.
  - Back in sight: one tick when 15 min have passed.
  - `machines_changed` (2-s collapse) and `desk_changed` refresh at once.
- **Out of scope:**
  - daemon, backend and CLI behaviour. The one `cli/` change is T11's comment;
  - the per-profile `usage_read` cache (`app_state.dart:14978-15060`);
  - the held-launch watch (`_watchHeldLaunches`);
  - #5297's redial;
  - `mobile/`'s own copies of `product_measurement.dart` and `models_menu_controller.dart`: a separate item.
- **Tests:**
  - `fakeAsync` with `clock` (`package:clock`). No fixed sleeps or real waits.
  - Each row's tests show the push path refreshing, and the timer firing only at its new interval.
  - At most 4 workers: `cd desktop && flutter test --concurrency=4 <files>`.
  - A test that drives a controller under `fakeAsync` passes `now: clock.now`.
- **Platforms:** macOS, Linux and Windows. No platform-specific code. `dart format` only the files you changed, never
  `lib/` or `test/` wholesale.
- **Copy:** no new UI copy. Comments say why and follow [naming-system.md](../naming-system.md).

## Code facts the spec did not have

- **The vocabulary comment.** The comment about learning `proxyVocabulary` "each minute" is
  `lib/measurement/product_measurement.dart:1003-1007`. `product_runtime_health.dart` needs no change: its 1-min
  sample counts through `health()` and paces nothing.
- **Product measurement under test.**
  - `ProductMeasurement` is built with `automatic: !kUnderTest` (`app_state.dart:4348`).
  - `ProductRuntimeHealth` is never built under test (`app_state.dart:4372`).
  - So a test injects an `automatic: true` measurement, and stands in for the 1-min sample.
- **Experimental settings under test.** The app's `ExperimentalFeaturesStore` never polls under test
  (`pollInterval: kUnderTest ? Duration.zero : …`, `app_state.dart:1592-1597`), and its transport is null unless
  `experimentalSettingsTransport` is passed (`app_state.dart:1613-1623`). The numbers test's experimental "before"
  therefore comes from `test/benchmarks/background_reads_benchmark.dart` on the base.
- **Counting shares.** `ApiClient.machines()` (`api_client.dart:764-830`) reads `/api/harness-shares` inside it.
  Counting shares under a fake clock needs a seam (T9).
- **Existing test to change.** `test/hidden_window_requests_test.dart:211-260` expects one machine read on return
  after about 10 min hidden. With a 15-min tick there is none, so T7 changes it.
- **Who starts the menu.** `ModelsMenuController.start()` is called only from `screens/swarm_screen.dart:871`
  (`!kUnderTest`), and from no test. The new connect and `turn_ended` triggers act only after `start()`, so fixture
  tests issue no `usage_read`.
- **`UsageController`'s 60-s timer.** `start()` (`usage_controller.dart:93-98`) is called by no `lib/` code. The
  constructor's `autoStart` never fires it: the only `lib/` construction passes `autoStart: false`
  (`models_menu_controller.dart:27`), and tests pass `autoStart: false` or run under `kUnderTest`. Its removal takes
  `interval` and `autoStart` with it. `loading` still works: `_refreshLocal` sets `_started`. Three comments elsewhere
  describe the timer and go stale with it: `lib/usage/usage_window.dart:70-72`,
  `lib/usage/ledger/usage_ledger_controller.dart:9-12` and `lib/settings/sections/usage_section.dart:118`.
- **The daemon's comment.** `CODEX_FRESH_MS`'s doc (`cli/src/services/usage.ts:50-51`) says the Desktop asks every 5
  minutes. `CODEX_LATE_MS`'s (`:53`, "past Desktop's next ask") stays true: 6 min is past the 2-min follow-up.

## Review Focus

1. **A full queue on a held channel.** A channel held by a busy refusal, or whose counters wait for the proxy's
   vocabulary, crosses 32 counters or 500 on one counter. It must not start a batch (and a settings GET) on every
   count. Tests: T2, tests 5 and 6.
2. **An observation open past 15 min.** It must still end as `unknown` at 15 min under 15-min batches. Test: T2,
   test 9 (settled call 3).
3. **A machine that goes while a read waits.** A machine gone (disconnect, removal) while its trailing, follow-up or
   retry read waits is not read, and a read that lands after `forgetMachine` or `reset` does not bring its row back.
   Tests: T5, tests 8 and 9.
4. **A busy day.** Triggers every few seconds on one machine: one read now, one trailing read, at most 60 an hour, and
   the last turn's spend still read. Tests: T5, tests 3 and 4, and T9's working hour.
5. **Hidden, then back.** While hidden, triggers, the net, follow-ups and retries read nothing. On return there is one
   read per owed machine, not one per owed trigger. Tests: T5, test 10. T1's and T7's hidden tests cover agents and the
   tick.

---

## Task queue

| Id | Title | Files (code; tests) | Depends on | Never at once with (shared file) | Effort |
|---|---|---|---|---|---|
| T1 | Agent list every 5 min | `lib/state/app_state.dart`; `test/hidden_window_rereads_test.dart`, `test/signed_out_polling_test.dart` | none | T3, T6, T7 | high |
| T2 | Product usage in 15-min batches | `lib/measurement/product_measurement.dart`; `test/product_batch_test.dart` (new), `test/product_delivery_test.dart` (+ measurement tests whose per-flush counts move) | none | none | xhigh |
| T3 | Batch on hide and on quit | `lib/state/app_state.dart`, `lib/app_shell.dart`; `test/product_flush_moments_test.dart` (new) | none | T1, T6, T7 | medium |
| T4 | One machine's `usage_read`, classified | `lib/usage/remote_usage.dart`; `test/usage_read_outcome_test.dart` (new) | none | none | medium |
| T5 | Per-machine usage pacing; `UsageController`'s timer goes | `lib/usage/usage_controller.dart`, `lib/usage/models_menu_controller.dart`, comments in `lib/usage/usage_window.dart`, `lib/usage/ledger/usage_ledger_controller.dart`, `lib/settings/sections/usage_section.dart`; `test/models_menu_pacing_test.dart` (new), `test/usage_test.dart`, `test/models_menu_test.dart`, `test/hidden_window_controllers_test.dart`, `test/remote_usage_test.dart`, `test/new_harness_models_test.dart`, `test/api_connections_test.dart`, `test/usage_no_credentials_test.dart`, `test/models_panel_test.dart`, `test/web/settings_usage_web_test.dart` | T4 | T7 | xhigh |
| T6 | The app triggers usage reads | `lib/state/app_state.dart`; `test/usage_read_triggers_test.dart` (new), `test/resource_picker_test.dart` | T5 | T1, T3, T7 | high |
| T7 | One 15-min tick, experimental settings on it | `lib/settings/experimental_features.dart`, `lib/state/app_state.dart`; `test/experimental_features_test.dart`, `test/hidden_window_controllers_test.dart`, `test/machine_list_push_test.dart`, `test/hidden_window_requests_test.dart`, `test/support/experimental_settings.dart`, `test/store_experiments_test.dart`, `test/devices_tab_test.dart`, `test/benchmarks/background_reads_benchmark.dart` | none | T1, T3, T5, T6 | high |
| T8 | Shares every 15 min | `lib/api/api_client.dart`; `test/api_client_test.dart` | none | T9 | medium |
| T9 | The numbers: idle and working hour | `lib/api/api_client.dart` (seam); `test/background_requests_hour_test.dart` (new) | T1, T2, T6, T7, T8 | T8 | high |
| T11 | The daemon's `CODEX_FRESH_MS` comment says what the Desktop does now | `cli/src/services/usage.ts` (comment only; no test) | none | none | low |
| T10 | After the #5297 rebase: a parked machine is back by push | `test/parked_machine_push_test.dart` (new) | the #5297 rebase, T7 | none | high |

**Queue facts:**
- Longest chain: T4 → T5 → T6 → T9 (4).
- Ready at once: T2, T4, T8, T11, and one of the `app_state.dart` tasks.
- Start order by dependents: T4 first, then T7, then T1, T8 and T2, then T3 and T11; T6 when T5 lands.
- `app_state.dart` serialises T1, T3, T6 and T7. `hidden_window_controllers_test.dart` serialises T5 and T7.
- T1 owns every edit to `hidden_window_rereads_test.dart`, so T7 does not touch it.
- T10 is the last task, after every other task has landed and the branch is rebased on #5297. T11 is new, so it
  takes the next id but is queued before T10.

---

### Task T1: Row 2, the agent list's safety net every 5 minutes

**Files:**
- Modify: `lib/state/app_state.dart:4593` (`agentSyncInterval`). Give it a doc comment: it is a safety net for a
  missed push. The back-in-sight check at `:9993` keeps today's rule (settled call 4): one read when the window was
  away at least one interval. It reads the new constant, so it needs no edit.
- Test: `test/hidden_window_rereads_test.dart`. Add 3 tests, using its `_Asked`, `signedIn`, `hide`, `show` and `done`
  fixtures. Make names and reasons interval-neutral: "every minute" becomes "every agent sync", and "then every five
  minutes again" (`:291-297`) becomes "then every safety net again".
- Test: `test/signed_out_polling_test.dart:244` (reason "the minute agent sync" → "the agent sync").

**Interfaces:** Produces `AppNotifier.agentSyncInterval == Duration(minutes: 5)`.

- [ ] **Step 1: Write the failing tests** (in `hidden_window_rereads_test.dart`)
  - `'the agent sync runs every 5 minutes, not every minute'`:
    - `expect(AppNotifier.agentSyncInterval, const Duration(minutes: 5))`.
    - From `before = asked.agentReads`: elapse 1 min → `before`; to 5 min → `before + 1`; to 10 min → `before + 2`.
  - `'a pushed agent change shows with no agents_list request'`: through `app.handleEventForTest('local-machine', …)`
    send:
    - `agent_created` with
      `{'agent': {'id': 'a2', 'name': 'pushed', 'engine': 'claude', 'terminal': {'available': true}}}`;
    - then `agent_renamed {'agentId': 'a2', 'name': 'renamed'}`;
    - then `agent_deleted {'agentId': 'a2'}`.

    After each, `app.machineStates['local-machine']!.agents` shows it (added, renamed, gone) and `asked.agentReads`
    is unchanged.
  - `'a reconnect reads the agent list once'`:
    - `app.connectionStatusForTest('local-machine', ConnectionStatus.reconnecting)`, then `.connected`, then
      `flushMicrotasks`.
    - `agentReads == before + 1`. After 4 min 59 s, still `before + 1`.
- [ ] **Step 2: Run, expect FAIL.** The first test fails on a read at 1 min. The other two pin today's paths and pass.
  `cd desktop && flutter test --concurrency=4 test/hidden_window_rereads_test.dart`
- [ ] **Step 3: Implement.** `static const agentSyncInterval = Duration(minutes: 5);` with its doc comment. That is the
  whole code change.
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/hidden_window_rereads_test.dart test/signed_out_polling_test.dart test/hidden_window_requests_test.dart test/machine_loading_test.dart test/unlinked_machine_load_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): the agent list's safety net runs every 5 minutes (#5298)`
  - Code: `Desktop: the agent list's safety net every 5 minutes, pushes in between (#5298)`

### Task T2: Row 3, product usage goes in 15-minute batches

**Files:**
- Modify: `lib/measurement/product_measurement.dart`:
  - `_count` `930-943`, `_schedule` `945-964`, `flush` and `_flush` `966-1101`;
  - the vocabulary comment at `1003-1007`, rewritten: each batch carries the runtime sample, so an answer comes within
    a batch;
  - `begin` `613-616` for expiry (settled call 3).
- Create: `test/product_batch_test.dart`.
- Modify: `test/product_delivery_test.dart`. For example, `'transient conflict retries the same receipt…'` (`:140-156`)
  now drains in one flush. Assert `attempts[1]` is the first receipt resent and `attempts[2]` the new one. Keep every
  counter total and receipt assertion; change only per-flush report counts. Same for any measurement test the command
  below turns red for that reason alone.

**Interfaces:** Produces, on `ProductMeasurement`:
```dart
static const batchDelay = Duration(minutes: 15);
static const maxReportsPerBatch = 8;
static const reportCounterLimit = 32; // the server's limit per report (today's literal at :1019)
static const earlyFlushCount = 500;   // half of the 1000 cap (:938-941)
static const settingsRetryDelays = [
  Duration(minutes: 1), Duration(minutes: 2), Duration(minutes: 5), Duration(minutes: 15),
];
Future<void> flush(); // unchanged signature; now one batch
```

**Rules:**
- **Timer: only while counters wait (no timed settings read).** "Waiting" means `_days` or `_pending` is not empty.
  `_schedule` arms nothing when nothing waits, signed in or not: today's `_account == null &&` condition goes. It
  arms when a counter enters an empty queue, `batchDelay` later. After a batch that leaves counters waiting (the
  8-report limit, a refusal), it arms `batchDelay` after that batch.
- **Settings read.** A manual `flush()` (sign-in, hide, quit) reads settings first when anything waits or settings
  are not known yet (`_enabled == null`). Otherwise it returns with no request.
- **Sending.** For each channel in order (setup, ui), send report after report until one of these:
  - the channel's queue is empty;
  - a send fails or is refused;
  - the channel is held (`_heldUntil`);
  - `maxReportsPerBatch` reports went in this batch (total across both channels; settled call 7).
- **Early batch.** In `_count`, when the channel is not held, and either more than `reportCounterLimit` counters wait
  in that channel that the proxy can carry (`_vocabularyOf(metric) <= proxyVocabulary`), or the counter just counted
  reached `earlyFlushCount`: `unawaited(flush())`. An open batch is joined (`_flushing`).
- **Settings failure.** Count the failures in a row. While counters wait, the next batch is
  `settingsRetryDelays[min(n - 1, 3)]` after the failed read. With nothing waiting, the same backoff runs only
  while the settings are still unknown (no read has answered since sign-in); once one has answered, a failed read with
  nothing waiting arms nothing. An answer resets the count.
- **Expiry (settled call 3).** While `automatic`, one timer at the earliest open `_expires` time ends the observations
  that are due as `unknown`, then re-arms. It reads nothing: the `unknown` it counts arms the batch as any count does.
  `_flush` keeps its own pass for manual flushes.

- [ ] **Step 1: Write the failing tests** (`test/product_batch_test.dart`).

  **Fixture**, all inside `fakeAsync`:
  - `ProductMeasurement(surface: 'desktop', automatic: true, now: clock.now, random: () => 0.5,
    context: ProductUsageContext(release: '1.2.77', platform: 'macos', production: true), sendSetup: …)`.
  - `account('scope', choice: …, send: …)`, where both callbacks count their calls. `choice` answers
    `{'enabled': true, 'revision': 0}`. `send` records each report and answers `{'accepted': true}`.
  - "Settings" below counts `choice` calls. The sign-in flush is the first.

  **Tests:**
  1. `'a batch goes 15 minutes after the first waiting counter, not each minute'`:
     - `health(ProductHealthMeasure.rssUnder256m)` every minute.
     - At 14:59: settings 1, reports 0. At 15:00: settings 2, reports 1. At 30:00: settings 3, reports 2.
  2. `'one batch sends report after report until the queue is empty'`:
     - Start the fake clock at 23:50 UTC. Count 16 distinct counters before 00:00 and 16 after.
     - At the batch: settings +1, reports +2 (one per day), and the counters summed are what was counted.
  3. `'a batch sends at most 8 reports; the rest goes in the next batch'`:
     - Set `proxyVocabulary = 1 << 20`. Synchronously count more than 8 × 32 distinct ready counters: every
       `ProductHealthMeasure`, and every `ProductFlow`'s `begin(...)(outcome)`.
     - The early batch sends exactly `ProductMeasurement.maxReportsPerBatch`.
     - The next batch sends the rest, and the totals equal what was counted.
  4. `'more than 32 waiting counters, or one counter at 500, sends the batch at once'`:
     - 33 distinct counters, then `flushMicrotasks`: one batch.
     - Separately: one counter 499 times, no batch; the 500th, one batch.
  5. `'a held channel starts no early batch'` (Review Focus 1):
     - The first report throws
       `ProductReportFailure(ProductHealthMeasure.reportFailureOther, backOff: true, retryAfter: Duration(minutes: 10))`.
       Pick the measure the busy answer maps to.
     - Then count 40 distinct counters and one counter 600 times.
     - No settings read and no report until the hold ends. Then one batch.
  6. `'counters the proxy cannot carry yet start no early batch'` (Review Focus 1):
     - `proxyVocabulary = 1`, with 30 ready counters and 10 newer than 1 (`HachiMeasure`, `LayoutChoice`).
     - No batch before 15:00.
  7. `'settings that fail to load hold the batch, and retry at 1, 2, 5, then 15 minutes'`:
     - The sign-in flush answers `enabled: true`. One `health(...)` at 0:30.
     - From the batch at 15:30 on, `choice` throws.
     - Settings reads at 15:30, 16:30, 18:30, 23:30, 38:30 and 53:30, none between, and reports 0.
     - `choice` answers again: the next retry sends the counter, and the retries stop.
  8. `'a flush with nothing waiting asks nothing once settings are known'`: after the sign-in flush, `flush()` leaves
     settings at 1 and reports at 0.
  9. `'an observation still open at 15 minutes counts unknown, as before'` (Review Focus 2):
     - `begin(ProductFlow.remoteConnect)` at 0, and `finish(ProductOutcome.ok)` at 20:00.
     - After the batches drain: `ui_desktop_remote_connect_unknown == 1`, and no `ui_desktop_remote_connect_ok`.
  10. `'with nothing waiting, nothing reads settings on a clock'` (the leader: no timed settings read):
      - Signed in, `choice` answers `enabled: true`, and nothing is counted after the sign-in flush. 3 h → settings 1,
        reports 0.
      - Again with `enabled: false`, with `health(...)` called every minute (it counts nothing while sharing is
        off). 3 h → settings 1, reports 0.
  11. `'unknown settings retry with backoff until one answers, then nothing'`: `choice` throws at the sign-in
      flush and at the 1-min retry, then answers at the 2-min retry (settings 3). Then 3 h with nothing waiting →
      still settings 3. A second case: settings known, then a failed `flush()` with nothing waiting → no retry in 3 h.
- [ ] **Step 2: Run, expect FAIL** (1, 2, 3, 4, 7, 8, 10 and 11 fail on the base's 1-min pacing; 5, 6 and 9 pin what
  must not break).
  `cd desktop && flutter test --concurrency=4 test/product_batch_test.dart`
- [ ] **Step 3: Implement** the constants and rules above in `product_measurement.dart`, then adapt
  `product_delivery_test.dart` (and any test named in Step 4 that only counted reports per flush).
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/product_batch_test.dart test/product_delivery_test.dart test/product_measurement_test.dart test/product_health_test.dart test/product_feedback_test.dart test/measurement_controls_test.dart test/setup_measurement_transport_test.dart test/setup_preference_store_test.dart test/setup_privacy_flow_test.dart test/setup_step_measurement_test.dart test/sign_in_measurement_test.dart test/remote_connect_measurement_test.dart test/settings_close_keys_test.dart test/shared_tabs_controller_test.dart test/first_arrival_test.dart test/layout_palette_test.dart test/phone_offer_test.dart test/browser/browser_panel_test.dart test/swarm_state_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): product usage goes in 15-minute batches (#5298)`
  - Code: `Desktop: product usage in 15-minute batches, early when full (#5298)`

### Task T3: Row 3, the batch goes when the window hides and when the app quits

**Files:**
- Modify: `lib/state/app_state.dart:1064-1097` (`appLifecycleChanged`). On `AppLifecycleState.hidden` or `.paused`,
  call `unawaited(productMeasurement.flush())`.
- Modify: `lib/app_shell.dart:373-390` (`didRequestAppExit`). Call `app.productMeasurement.flush()` beside
  `app.flushPaneLayout()`, inside the one existing 1-s bound. Use one `Future.wait(...).timeout(...)`, never two
  bounds in a row.
- Create: `test/product_flush_moments_test.dart`.

**Interfaces:** Consumes `ProductMeasurement.flush()`, which exists today. No dependency on T2.

- [ ] **Step 1: Write the failing tests.**

  **Fixture:** `_Flushes extends ProductMeasurement` (`surface: 'desktop', automatic: false`). It overrides `flush()`
  to count its calls and return `gate?.future ?? Future.value()`. Inject it with
  `createApp(productMeasurement: …)` (`test/swarm_state_test.dart:58`).

  **Tests:**
  - `'hiding the window sends the waiting batch at once'`:
    - `appLifecycleChanged(inactive)` → 0. `hidden` → 1. `resumed`, then `paused` → 2.
  - `'quitting sends the waiting batch'`:
    - Use `test/swarm_async_test.dart:297-345`'s `HarnessApp` and `RootShell` pattern. Signed in with
      `status = AppStatus.authenticated`.
    - `didRequestAppExit()` → `flushes == 1`, and the result is `AppExitResponse.exit`.
  - `'a batch that hangs holds the quit no longer than 1 second'`:
    - The gate never completes. Before `pump(1 s)` the quit is not done. After it, the quit completes with
      `AppExitResponse.exit`.
- [ ] **Step 2: Run, expect FAIL** (0 flushes on hide and on quit).
  `cd desktop && flutter test --concurrency=4 test/product_flush_moments_test.dart`
- [ ] **Step 3: Implement** the two calls above.
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/product_flush_moments_test.dart test/swarm_async_test.dart test/login_screen_phone_test.dart test/hidden_window_requests_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): the product batch goes on hide and on quit (#5298)`
  - Code: `Desktop: send the product batch when the window hides and when the app quits (#5298)`

### Task T4: Row 5, one machine's `usage_read`, classified

**Files:**
- Modify: `lib/usage/remote_usage.dart`.
- Create: `test/usage_read_outcome_test.dart`.

**Interfaces:** Produces:
```dart
enum MachineUsageOutcome { answered, late, empty, failed }

class MachineUsageRead {
  const MachineUsageRead(this.outcome, [this.usage]);
  const MachineUsageRead.failed() : outcome = MachineUsageOutcome.failed, usage = null;
  final MachineUsageOutcome outcome;
  final MachineUsage? usage; // null for failed and empty
}

/// One machine's `usage_read` reply, classified for ModelsMenuController's pacing. Never throws.
MachineUsageRead machineUsageReadFrom(
  Map<String, dynamic> reply, {required String machineName, required bool isLocal});
```

**Rules:** applied in this order.
- `reply['error'] != null` → `failed`.
- `parseUsageReadResult(reply)` is empty → `empty`.
- A Codex entry the daemon says is late or busy (settled call 1: its `message` is one of the daemon's `late` or `busy`
  sentences, or starts with `'Codex has been busy for '`) → `late`, with all readings.
- Otherwise `answered`.

- [ ] **Step 1: Write the failing tests.** The daemon's sentences are fixtures, quoted exactly from
  `cli/src/services/usage.ts:64-65` and `busyLong` (`:161-165`).
  - `{'error': 'USAGE_READ_FAILED'}` → `failed`, with `usage == null`.
  - `{'providers': []}`, and an answer that names only an unknown provider → `empty`.
  - Claude `answered`, with Codex `unreachable` and the message
    `'Codex has not answered yet on this machine. Its allowance shows when it does.'` → `late`. The usage has Claude's
    figures and a Codex `UsageStatus.failed`.
  - `'Codex is still running an earlier read on this machine. Try again in a minute.'` → `late`.
  - `'Codex has been busy for 12 minutes on this machine. If it does not end, restart this computer.'` → `late`.
  - Codex `unreachable` with `"Codex is not installed where this machine's daemon can start it."` → `answered`.
  - Both providers answered → `answered`, with `machineName` and `isLocal` as given.
- [ ] **Step 2: Run, expect FAIL** (compile: the names are new).
  `cd desktop && flutter test --concurrency=4 test/usage_read_outcome_test.dart`
- [ ] **Step 3: Implement** `machineUsageReadFrom` beside `parseUsageReadResult`, reading the raw `providers` entries
  for the late and busy check.
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/usage_read_outcome_test.dart test/remote_usage_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): a machine's usage_read is answered, late, empty or failed (#5298)`
  - Code: `Desktop: classify one machine's usage_read (#5298)`

### Task T5: Row 5, per-machine usage reads, a 1-minute cap, follow-ups and a 45-minute safety net; `UsageController`'s unused timer goes

**Files:**
- Modify: `lib/usage/usage_controller.dart`:
  - the remote list (`:41-44`, `:73-91`, `:105-145`) becomes keyed by machine;
  - `refresh()` reads this computer's sources only;
  - the unused 60-s timer goes: `start()` (`:93-98`), `interval` (`:46-47`), `autoStart` and the constructor's
    `start()` call (`:26`, `:31-34`), `_timer` and its cancel in `dispose`;
  - the class doc (`:10-20`) says reads are per machine, asked by `ModelsMenuController`, and that the controller has
    no clock of its own.
- Modify: `lib/usage/models_menu_controller.dart`: the pacing, the class doc (`:14-19`), and its own construction of
  `UsageController` (`:27`), which drops `remote:` and `autoStart:`.
- Modify comments that describe the removed timer (comments only):
  - `lib/usage/usage_window.dart:70-72`: minute granularity because a figure is read at most once a minute per
    machine, not because of a once-a-minute poll;
  - `lib/usage/ledger/usage_ledger_controller.dart:9-12`: `UsageController` no longer runs a timer. The contrast
    becomes the menu's reads after a turn and its 45-min net;
  - `lib/settings/sections/usage_section.dart:118`: "for the reason `UsageController` does not poll there" names the
    reason itself (a test run must not depend on the machine it lands on).
- Create: `test/models_menu_pacing_test.dart`.
- Modify (from `remote:` to `machines:` and `readMachine:`, and drop every `autoStart: false`):
  - `test/models_menu_test.dart:155-330`, and the click-through `'View Models refreshes subscriptions only when the
    shared panel opens'` (`:504-563`), which now also asserts one read per listed machine on open. Also drop
    `autoStart: false` at `:203`, `:364`, `:384`, `:410`, `:436`, `:458`, `:476`, `:490` and `:522`;
  - `test/hidden_window_controllers_test.dart:63-92`: the usage group, "then every 45 minutes";
  - `test/remote_usage_test.dart:136-183` (the `UsageController` group, via `applyMachine`);
  - `test/new_harness_models_test.dart:591-620`;
  - `test/api_connections_test.dart:458` and `:982`.
- Modify (drop `autoStart: false` only): `test/usage_test.dart:173,180`, `test/usage_no_credentials_test.dart:44`,
  `test/models_panel_test.dart:548,727` and `test/web/settings_usage_web_test.dart:17`. Also add one test to
  `test/usage_test.dart` (Step 1).

**Interfaces:**
- Consumes T4: `MachineUsageRead`, `MachineUsageOutcome`.
- Produces:
```dart
// UsageController: `remote`, `interval`, `autoStart` and `start()` are removed. It reads only when asked.
UsageController({List<UsageSource>? sources});
Future<void> refresh();                                      // this computer's sources only
void applyMachine(String machineId, MachineUsageRead read);  // merge by machine id
void forgetMachine(String machineId);
void forgetRemote();                                         // all machines (sign-out)

// ModelsMenuController: `remote` and `interval` are removed.
ModelsMenuController({
  UsageController? usage,
  Future<MachineUsageRead> Function(String machineId)? readMachine,
  Iterable<String> Function()? machines, // the machines a read may ask now
  DateTime Function()? now,              // default clock.now (package:clock), so fakeAsync drives the cap
  ValueListenable<bool>? seen,
});
static const machineCap = Duration(minutes: 1);
static const safetyNet = Duration(minutes: 45);
static const lateFollowUp = Duration(minutes: 2);
static const failureRetries = [Duration(minutes: 1), Duration(minutes: 2), Duration(minutes: 5)];
static const maxAge = Duration(hours: 1); // unchanged
void start();          // every listed machine now, each through its cap; then every safetyNet
Future<void> refresh(); // a usage view opened: local sources (today's 1-min cap) + every listed machine through its cap
void machineConnected(String machineId); // no-op before start()
void turnEnded(String machineId);        // no-op before start()
void forgetMachine(String machineId);    // its row and all its timers go
void reset();                            // sign-out: rows, timers and the net go; start() arms again
```

**Rules:**
- **When a read starts.** Machine X is read only while `machines()` lists it at that moment, with at most one read in
  flight per machine and at most one start per `machineCap`. A trigger inside the cap arms one trailing read at the
  cap's end; a second trigger arms no more.
- **`applyMachine`.** `answered` and `late` merge, provider by provider (settled call 6): a `UsageStatus.failed`
  reading keeps that machine's last reading of that provider when it had figures. `failed` and `empty` change
  nothing.
- **Follow-ups.**
  - `answered` and `empty` clear the failure count.
  - `late` from a trigger's read, the net or a retry arms one follow-up after `lateFollowUp`. A follow-up's own `late`
    answer arms none (settled call 2): the next read waits for a trigger or the net.
  - `failed` retries at `failureRetries[n]` while `n < 3`, then waits for the safety net.
  - Follow-ups and retries go through the cap.
- **Out of sight** (`seen.value == false`): every trigger, the net, trailing reads, follow-ups and retries mark the
  machine owed. Coming back reads each owed machine once, through its cap.
- **Forgotten reads.** A read in flight when its machine is forgotten, or when `reset` runs (the existing `_account`
  counter), lands nowhere.
- **`rows`.** `refreshing` is true while any read is under way. The existing local-sources tests in
  `models_menu_test.dart` (`:197-222`) keep passing unchanged.

- [ ] **Step 1: Write the failing tests** (`test/models_menu_pacing_test.dart`).

  **Fixture**, all inside `fakeAsync`:
  - Machines `m1` and `m2`.
  - A scripted `readMachine` that counts reads per id and answers `MachineUsageRead(answered, MachineUsage(...))`.
    The answer is a Claude reading with `fetchedAt: clock.now()`, unless a test scripts another outcome.

  **Tests:**
  1. `'start reads each machine once, then every 45 minutes, not every 5'`: reads `{m1: 1, m2: 1}`. At 5 min, the same.
     At 45 min, `{2, 2}`. At 90 min, `{3, 3}`.
  2. `'a turn_ended reads that machine at once and no other'`: at 2 min, `turnEnded('m1')` → m1 +1, m2 +0.
  3. `'triggers inside the minute make one trailing read at its end'`:
     - `turnEnded('m1')` at t, then again at t+10 s, t+20 s and t+50 s.
     - Nothing until t+60 s, exactly one read at t+60 s, and nothing after.
  4. `'a busy hour reads a machine at most 60 times'`: `turnEnded('m1')` every 10 s for 1 h → m1's reads between 59 and
     60 (Review Focus 4).
  5. `'a late answer reads that machine again 2 minutes later'`:
     - m1 answers `late` first, then `answered`.
     - Reads at 0 and 2:00, then none until 45:00.
     - Separately, `'a follow-up that is late again arms no further follow-up'`: m1 always answers `late` → reads at 0
       and 2:00, then none until 45:00.
  6. `'a failed read retries at 1, 2 and 5 minutes, then waits for the safety net'`:
     - m1 always `failed`.
     - Reads at 0, 1:00, 3:00 and 8:00, then none until 45:00.
  7. `'a failed or empty read keeps the last figure until it is an hour old'`:
     - m1 answers a figure at 0, then `failed` from 45:00 on.
     - At 50:00, m1's row says `% remaining`. At 62:00, with no read in flight, it says `Usage unavailable`.
     - Separately, a `late` answer with Claude answered and Codex failed keeps the last Codex figure.
  8. `'a machine that goes loses its row and its waiting reads'` (Review Focus 3):
     - With a trailing read armed for m1, `forgetMachine('m1')` → m1's account is gone from `rows`, and no m1 read at
       the minute's end.
     - A read in flight for m1 that lands after `forgetMachine` adds no row.
  9. `'sign-out clears every row and stops the safety net'` (Review Focus 3):
     - `start()`, then `reset()`, then 3 h → no reads, and `rows` are empty of remote rows.
     - `start()` again → `{+1, +1}`.
  10. `'out of sight: triggers are owed and read once per machine on return'` (Review Focus 5):
      - `seen.value = false`. Then `turnEnded('m1')` three times, `machineConnected('m2')`, and elapse past 45 min →
        no reads.
      - `seen.value = true` → m1 +1 and m2 +1.
  11. `'opening a usage view reads every machine, each through its cap'`:
      - `refresh()` → `{+1, +1}`.
      - `refresh()` 30 s later → none now, and one trailing read each at 60 s.
  12. `'connects and turns read nothing before start'`: `machineConnected('m1')` and `turnEnded('m1')` → 0 reads.

  **`test/usage_test.dart`**, in the `controller` group:
  - `'a usage controller reads only when asked'`: inside `fakeAsync`, `UsageController(sources: [counting source])`.
    3 h → 0 source reads. `refresh()` → 1. Then 3 h → still 1.
  - This one passes on the base too: the timer it pins never ran under test (`kUnderTest`). It guards the removal;
    the task's red is the pacing file.
  - Rename `'a controller nobody started is not loading'` to `'a controller nobody has asked is not loading'`,
    keeping its assertion.
- [ ] **Step 2: Run, expect FAIL** (compile: the new parameters).
  `cd desktop && flutter test --concurrency=4 test/models_menu_pacing_test.dart test/usage_test.dart`
- [ ] **Step 3: Implement** `UsageController`, timer removal included, then `ModelsMenuController`, to the interfaces
  and rules above, and the three comments. Then move the test files listed under Files to `machines:`, `readMachine:`
  and `applyMachine`, and drop every `autoStart: false`, keeping each test's assertions. `grep -rn "autoStart"
  desktop/lib desktop/test` finds nothing.
- [ ] **Step 4: Run, expect PASS.**
  - `cd desktop && flutter test --concurrency=4 test/models_menu_pacing_test.dart test/models_menu_test.dart test/hidden_window_controllers_test.dart test/remote_usage_test.dart test/new_harness_models_test.dart test/api_connections_test.dart test/models_panel_test.dart test/usage_test.dart`
  - `cd desktop && flutter test --concurrency=4 test/usage_no_credentials_test.dart test/model_search_catalog_test.dart test/desktop_search_edges_test.dart test/desktop_search_polish_test.dart test/model_use_test.dart test/resting_models_panel_test.dart test/workspace_status_test.dart test/resource_preview_actions_test.dart`
  - `test/web/settings_usage_web_test.dart` runs in a browser: `flutter analyze` covers it here.
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): usage is read per machine, at most once a minute, with a 45-minute net (#5298)`
  - Code: `Desktop: per-machine usage reads with a 1-minute cap, follow-ups and a 45-minute net (#5298)`

### Task T6: Row 5, the app reads a machine's usage on its turn_ended and its connect

**Files:** `lib/state/app_state.dart`:
- `:12157-12165`, the `modelsMenu` getter:
  `ModelsMenuController(readMachine: readMachineUsage, machines: () => usageMachineIds, seen: inSight)`, with its doc
  updated.
- `:14454-14469` and `:14689-14704`: `readRemoteUsage` and `_readMachineUsage` are replaced by the pair below.
- `:5100-5161` `_onMachineConnected`: at its end, `_modelsMenu?.machineConnected(machineId)`.
- `:9297-9299`: `_modelsMenu?.forgetMachine(machineId)` only when `nextStatus == ConnectionStatus.disconnected`
  (offline). A machine that is only `reconnecting` keeps its row (settled call 9). `usageMachineIds` does not list it
  while it reconnects, so nothing reads it then, and its figure ages out at `maxAge` as any figure does.
- `:9817-9830` (left the list) and `:16180-16183` (removed): `_modelsMenu?.forgetMachine(id)`.
- `:22488` `case 'turn_ended'`: at its top, `_modelsMenu?.turnEnded(machineId)`.
- `:7536` `_modelsMenu?.reset()` (sign-out) stays as it is.

Tests:
- Modify: `test/resource_picker_test.dart:66-80`. It overrides the new pair instead of `readRemoteUsage`.
- Create: `test/usage_read_triggers_test.dart`.

**Interfaces:**
- Consumes T5's `ModelsMenuController` and T4's `machineUsageReadFrom`.
- Produces:
```dart
/// The machines whose usage may be read now: connected, linked, the account's own, not a team's
/// (today's filter, app_state.dart:14458-14465).
Iterable<String> get usageMachineIds;
/// One `usage_read` to [machineId], 10-s timeout. A throw is MachineUsageRead.failed().
Future<MachineUsageRead> readMachineUsage(String machineId);
```

- [ ] **Step 1: Write the failing tests** (`test/usage_read_triggers_test.dart`).

  **Fixture**, all inside `fakeAsync`:
  - An `AppNotifier` with `connectionForTest: (id) => _Socket(id, asked)`. The socket is a `WsConn` fake built as in
    `test/machine_list_push_test.dart:87-105`. It counts `usage_read` per machine and answers a Claude figure. Other
    requests get `{'agents': []}`.
  - `status = AppStatus.authenticated`, and `currentUser` set, as `test/remote_connect_measurement_test.dart:72-96`
    does.
  - Machines `m1` and `m2`, each connected with `connectionStatusForTest(id, ConnectionStatus.connected)`.
  - Then `app.modelsMenu.start()`.

  **Tests:**
  - `"a turn_ended reads that machine's usage and no other's"`: at 2 min,
    `handleEventForTest('m1', {'type': 'turn_ended', 'payload': {'agentId': 'a1'}})` → m1 +1, m2 +0.
  - `'a machine that is only reconnecting keeps its row, and is read at once when it is back'`:
    - At 2 min, `connectionStatusForTest('m2', ConnectionStatus.reconnecting)` → m2's account is still in
      `modelsMenu.rows`, and no `usage_read` goes to m2 while it reconnects (a `turn_ended` from it included).
    - `.connected` → m2 +1.
  - `'a machine that goes offline loses its row'`: `connectionStatusForTest('m2', ConnectionStatus.disconnected)` →
    m2's account is gone from `modelsMenu.rows`. `.connected` again → m2 +1, and its row is back.
  - `'a machine that leaves the list loses its row'`: m2 leaves the list (it is removed, as `:16170-16190` does) →
    its row is gone.
  - `'nothing is read on a turn or a connect before the menu starts'`: with no `start()`, a `turn_ended` and a
    reconnect → 0 `usage_read`.
  - `"a team's machine is not asked"`: m3 is a `Machine(..., sessionKind: 'team')` (`isTeamAccount`,
    `core/models.dart:187`), connected. Its `turn_ended` → 0.
- [ ] **Step 2: Run, expect FAIL.**
  `cd desktop && flutter test --concurrency=4 test/usage_read_triggers_test.dart`
- [ ] **Step 3: Implement** the edits above, and update `resource_picker_test.dart`'s override.
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/usage_read_triggers_test.dart test/resource_picker_test.dart test/models_menu_test.dart test/remote_connect_measurement_test.dart test/hidden_window_rereads_test.dart test/machine_list_push_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): a turn's end and a connect read that machine's usage (#5298)`
  - Code: `Desktop: read a machine's usage after its turn and on connect, drop its row when it goes offline (#5298)`

### Task T7: Row 7, one 15-minute tick reads the desk, the machines and the experimental settings

**Files:**
- Modify: `lib/settings/experimental_features.dart:122-212` (constructor, `safetyNet`, `bind`, `_look`), the
  `_read` failure path (`:233-256`), `dispose` (`:333-340`), and the class and comment text that speak of a poll.
- Modify: `lib/state/app_state.dart`:
  - `:1592-1597`, the store's construction: `retryDelays: kUnderTest ? const [] : ExperimentalFeaturesStore.failureRetries`.
  - `:4595-4601`: `machineListSafetyNetInterval = Duration(minutes: 15)`. Its doc says the tick reads the desk, the
    machines (with the shares when due) and the experimental settings.
  - `:9941-9960` `_machineListSafetyNetTick`: `unawaited(experimentalFeatures.refresh())` when not disposed and
    authenticated.
  - The comments at `:4612` ("five minutes") and `:10074` ("5-minute").
- Modify tests:
  - `test/experimental_features_test.dart`: `open()` at `:49-55`, and the three clock tests at `:295-380`.
  - `test/hidden_window_controllers_test.dart:20-60`: the experimental group.
  - `test/machine_list_push_test.dart:332-360`.
  - `test/hidden_window_requests_test.dart:211-260`.
  - `test/support/experimental_settings.dart:43`, `test/store_experiments_test.dart:131,179` and
    `test/devices_tab_test.dart:123`: `pollInterval: Duration.zero` becomes `retryDelays: const []`.
  - `test/benchmarks/background_reads_benchmark.dart:1-4,60,81`: the same, with the header saying experimental
    settings now ride the tick.

**Interfaces:** Produces:
```dart
ExperimentalFeaturesStore({List<Duration> retryDelays = failureRetries, ValueListenable<bool>? seen});
static const failureRetries = [
  Duration(seconds: 30), Duration(minutes: 1), Duration(minutes: 2), Duration(minutes: 5),
];
// removed: pollInterval, retryInterval, safetyNet, and the periodic _poll and _look
AppNotifier.machineListSafetyNetInterval == Duration(minutes: 15)
```

**Rules:**
- A failed read arms one timer at `retryDelays[n]` while `n < retryDelays.length`, then stops.
- A good read, by `refresh()` or a push, resets `n` and cancels the timer. `bind` and `dispose` cancel it.
- A retry that comes due out of sight is owed and read on return. The existing `_owed`/`_seenChanged` handling stays.

- [ ] **Step 1: Write the failing tests.**

  **`experimental_features_test.dart`:**
  - `'with no push the store reads nothing on its own clock'`: `bind` → 1 read. `pump(3 h)` → still 1.
  - `'a failed read retries at 30 s, 1, 2 and 5 minutes, then waits for the tick'`:
    - Reads at 0, 0:30, 1:30, 3:30 and 8:30. None more by 2 h.
    - A good `refresh()`, then a failure: the next retry is at 30 s again.
  - `'a read notifies only when what it shows changes'`: today's `:352-381` assertions, with each read driven by
    `store.refresh()`.

  **`hidden_window_controllers_test.dart`:**
  - `'a retry that comes due out of sight reads once on return'`.
  - `'a glance away reads nothing on return'`.

  **`machine_list_push_test.dart`:**
  - `'the safety net is 15 minutes: no read at 5, one at 15'` replaces `:332-352`.
  - `:354-359` asserts `equals(const Duration(minutes: 15))`.
  - `'the tick reads the experimental settings'`:
    - `_App` built with `experimentalSettingsTransport: AccountSettings('u1')` and
      `currentUser = CurrentUserProfile(id: 'u1', …)`.
    - Settings reads after `bind`: 1. At 5 min: 1. At 15 min: 2.
  - `'desk_changed reads the experimental settings at once, with no tick'`:
    `handleEventForTest(..., {'type': 'desk_changed', 'payload': {'revision': 99}})` → +1 after `pump()`.

  **`hidden_window_requests_test.dart`:** hidden for 15 minutes, so the return is a tick that came due.
- [ ] **Step 2: Run, expect FAIL** (compile and clock: the store's own 5-min read and the 5-min tick).
  `cd desktop && flutter test --concurrency=4 test/experimental_features_test.dart test/hidden_window_controllers_test.dart test/machine_list_push_test.dart test/hidden_window_requests_test.dart`
- [ ] **Step 3: Implement** the interfaces and rules above, plus the `app_state.dart` edits listed.
- [ ] **Step 4: Run, expect PASS.**
  - `cd desktop && flutter test --concurrency=4 test/experimental_features_test.dart test/hidden_window_controllers_test.dart test/machine_list_push_test.dart test/hidden_window_requests_test.dart test/hidden_window_rereads_test.dart test/signed_out_polling_test.dart test/profile_startup_test.dart test/store_experiments_test.dart`
  - `cd desktop && flutter test --concurrency=4 test/devices_tab_test.dart test/setup_privacy_flow_test.dart test/settings_review_render_test.dart test/daemon_off_test.dart test/share_toolbar_test.dart test/memory_companion_recovery_test.dart test/daemon_workspace_test.dart test/settings_screen_test.dart`
  - `cd desktop && flutter test --concurrency=4 test/daemon_review_render_test.dart`
- [ ] **Step 5: Commit** the red tests, then the code.
  - Red: `test(desktop): one 15-minute tick reads the machines, the desk and the experimental settings (#5298)`
  - Code: `Desktop: one 15-minute backend tick; experimental settings read on it and on desk_changed (#5298)`

### Task T8: Row 7, shares every 15 minutes

**Files:**
- Modify: `lib/api/api_client.dart:710-714` (`sharesReadInterval = Duration(minutes: 15)`, and its doc).
- Test: `test/api_client_test.dart`. Add beside `'shared discovery keeps offline grants…'` (`:265-358`), using the
  same local `HttpServer` and `clock: () => now`.

- [ ] **Step 1: Write the failing test** `'shares are read again after 15 minutes, not 5, unless a push says they
  changed'`:
  - `machines()` at t0 → shares 1. At t0+5 min → 1. At t0+14:59 → 1. At t0+15:00 → 2.
  - `sharesChanged()`, then t0+16:00 → 3.
  - No test for a skipped tick: shares can skip one, as today (settled call 5). The PR body notes it.
- [ ] **Step 2: Run, expect FAIL** (a shares read at 5 min).
  `cd desktop && flutter test --concurrency=4 test/api_client_test.dart`
- [ ] **Step 3: Implement** the constant.
- [ ] **Step 4: Run, expect PASS.**
  `cd desktop && flutter test --concurrency=4 test/api_client_test.dart test/machine_list_push_test.dart`
- [ ] **Step 5: Commit** the red test, then the code.
  - Red: `test(desktop): harness shares are read every 15 minutes (#5298)`
  - Code: `Desktop: read harness shares every 15 minutes, with the tick (#5298)`

### Task T9: The numbers, an idle hour and a working hour (one commit)

**Files:**
- Modify: `lib/api/api_client.dart:764-800`. This seam changes no behaviour: `machines()` makes its two GETs through
  it.
  ```dart
  /// The two GETs [machines] makes (`/api/machines`, `/api/harness-shares`): its own method, so a test can answer and
  /// count them under a fake clock.
  @visibleForTesting
  Future<Response<dynamic>> machinesGet(String path) => _dio.get(path);
  ```
- Create: `test/background_requests_hour_test.dart`. It may use only APIs the base has too, plus `machinesGet`, so
  it runs on the base for the "before" numbers.

**Fixture**, all inside `fakeAsync`, with `initialTime` 06:00 UTC:
- `_Api extends ApiClient`, built with `super(config: AppConfig.dev, session: AuthSession(), clock: clock.now)`:
  - `me()` → `{'user': {'id': 'u1', 'email': 'u1@example.invalid'}}`.
  - `desk()` and `deskOps()` answer as `test/support/desk_api.dart`'s `DeskApi` does, and count.
  - `readAgentMessageTabs()` → null. `daemonDevices()` → null.
  - `machinesGet(path)` counts by path. `/api/machines` answers machines `m1` (local) and `m2`; `/api/harness-shares`
    answers none.
  - `productUsageSettings()` counts and answers `{'enabled': sharing, 'revision': 0}`, where `sharing` is the
    hour's.
  - `productUsageReport(report, {onVocabulary})` counts per channel and answers `{'accepted': true}`.
- The `AppNotifier`, booted and connected as `test/hidden_window_rereads_test.dart:180-215` does:
  - `connectionForTest`: one fake socket per machine, counting `agents_list` and `usage_read` per machine.
  - `experimentalSettingsTransport: AccountSettings('u1')`.
  - `productMeasurement: ProductMeasurement(surface: 'desktop', automatic: true, now: clock.now, context: …,
    sendSetup: …)`.
  - Both machines connected with `onMachineConnectedForTest`, then `app.modelsMenu.start()`.
- The 1-min runtime sample, which the app never builds under test: `Timer.periodic(1 min,
  (_) => app.productMeasurement.health(ProductHealthMeasure.rssUnder256m))`.
- Counts start after setup and 1 min of settling, so the sign-in flush's settings read is not in them.
- Each hour runs on a fresh app and fake clock:
  - **Idle hour:** sharing on, no events.
  - **Idle hour, sharing off:** the same with `sharing` false, so nothing is counted and the queue stays empty.
  - **Working hour:** sharing on, `handleEventForTest('m1', {'type': 'turn_ended', 'payload': {'agentId': 'a1'}})`
    every 2 min.
- Each hour prints one JSON line per kind (`// ignore: avoid_print`): `agents_list` and `usage_read` per machine;
  settings and reports per channel; `/api/machines`, `/api/desk`, experimental settings and `/api/harness-shares`.

- [ ] **Step 1: Write the test.**
  - Idle hour: `agents_list` ≤ 12 per machine; product settings ≤ 4 and reports ≤ 4 per channel; `usage_read` ≤ 2 per
    machine; each of the four backend reads ≤ 4.
  - Idle hour, sharing off: product settings == 0 and reports == 0 (no timed settings read while the queue is empty).
  - Working hour: `usage_read` ≤ 60 for `m1`.
- [ ] **Step 2: Before numbers, on the base.**
  - `git -C <main checkout> worktree add --detach <path> e03f8ba34a`, then cherry-pick this task's commit. Clone
    `.dart_tool` from the main checkout, as roles.md says.
  - `cd <path>/desktop && flutter test --concurrency=4 test/background_requests_hour_test.dart` prints the before
    counts, then fails its assertions. That is the red.
  - The experimental row's "before": `flutter test test/benchmarks/background_reads_benchmark.dart` on the same
    worktree, times 6. The base's app store does not poll under test.
  - Remove the worktree with `git worktree remove`.
- [ ] **Step 3: After numbers, on the head.**
  `cd desktop && flutter test --concurrency=4 test/background_requests_hour_test.dart test/api_client_test.dart test/machine_list_push_test.dart`
  passes and prints the after counts. Put both printouts in the report for the PR body.
- [ ] **Step 4: Commit** (one commit; the red is the base run).
  `test(desktop): count each background read in an idle and a working hour (#5298)`

### Task T11: The daemon's `CODEX_FRESH_MS` comment says what the Desktop does now (one commit, no test)

A comment only, with no behaviour change, so there is no test and no red commit. Queued before T10.

**Files:** Modify `cli/src/services/usage.ts:50-51`, the doc comment on `CODEX_FRESH_MS`. Nothing else in the file
changes: the constant's value, `CODEX_LATE_MS` and its comment (`:53`, still true: 6 min is past the 2-min follow-up)
stay.

- [ ] **Step 1: Rewrite the comment.** It says what the Desktop now does and keeps the account picker and the phone.
  It wraps at the file's 120 columns:
  ```ts
  /** How long one Codex read stands for its home. Desktop reads a machine after a turn ends there, when it connects or a
   *  usage menu opens, again about 2 minutes after a late or busy reply, and every 45 minutes as a safety net; the
   *  account picker reads when it opens, and the phone's Usage page each minute. */
  ```
- [ ] **Step 2: Check it is a comment only.** `git diff -U0 -- cli/src/services/usage.ts` shows changed lines inside
  the `/** … */` block alone, and `git diff --stat` names this one file.
- [ ] **Step 3: Commit.** `cli: the CODEX_FRESH_MS comment says when the Desktop reads usage now (#5298)`

### Task T10: After the #5297 rebase, a parked machine comes back by push, with no backend tick (one commit)

Runs only once the feature branch is rebased onto `main` with #5297 merged. #5297's code is what this test guards.

**Files:** Create `test/parked_machine_push_test.dart`. Build on #5297's rigs:
- `test/ws_reconnect_backoff_test.dart` (its local rig and the `openSocket` seam);
- `test/machine_sharing_ended_test.dart` (`_App(onWake:)`);
- `test/offline_machine_poll_test.dart` (the poll's steps under `fakeAsync`).

- [ ] **Step 1: Write the test** `'a parked machine comes back on its node_status push, with no backend tick'`:
  - Park a remote machine: the relay answers `MACHINE_OFFLINE`. Count `/api/machines` reads.
  - Send `handleEventForTest(id, {'type': 'node_status', 'payload': {'online': true}})`.
  - Within 1 s, before the offline poll's first 5-s step and with no `machineListSafetyNetInterval` elapsed:
    - `nodeOnline` is true;
    - the socket is dialled (woken) once;
    - the machine's pending tiles re-attach, as #5297's test 4 asserts;
    - there are 0 `/api/machines` reads.
- [ ] **Step 2: Run, expect PASS** (it guards #5297's code).
  `cd desktop && flutter test --concurrency=4 test/parked_machine_push_test.dart test/ws_reconnect_backoff_test.dart test/machine_sharing_ended_test.dart test/offline_machine_poll_test.dart`
- [ ] **Step 3: Commit.** `test(desktop): a parked machine is back on its node_status push, before any tick (#5298)`

---

## Verification

A tester runs these on the final head, after the #5297 rebase.

1. **The tests of what changed**, each command with at most 4 workers:
   - `cd desktop && flutter test --concurrency=4 test/hidden_window_rereads_test.dart test/signed_out_polling_test.dart test/hidden_window_requests_test.dart test/machine_loading_test.dart test/unlinked_machine_load_test.dart test/profile_startup_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/product_batch_test.dart test/product_delivery_test.dart test/product_measurement_test.dart test/product_health_test.dart test/product_feedback_test.dart test/measurement_controls_test.dart test/setup_measurement_transport_test.dart test/setup_preference_store_test.dart test/setup_privacy_flow_test.dart test/setup_step_measurement_test.dart test/sign_in_measurement_test.dart test/remote_connect_measurement_test.dart test/settings_close_keys_test.dart test/shared_tabs_controller_test.dart test/first_arrival_test.dart test/layout_palette_test.dart test/phone_offer_test.dart test/browser/browser_panel_test.dart test/swarm_state_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/product_flush_moments_test.dart test/swarm_async_test.dart test/login_screen_phone_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/usage_read_outcome_test.dart test/remote_usage_test.dart test/models_menu_pacing_test.dart test/models_menu_test.dart test/hidden_window_controllers_test.dart test/new_harness_models_test.dart test/api_connections_test.dart test/models_panel_test.dart test/usage_test.dart test/usage_no_credentials_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/model_search_catalog_test.dart test/desktop_search_edges_test.dart test/desktop_search_polish_test.dart test/model_use_test.dart test/resting_models_panel_test.dart test/workspace_status_test.dart test/resource_preview_actions_test.dart test/usage_read_triggers_test.dart test/resource_picker_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/experimental_features_test.dart test/machine_list_push_test.dart test/store_experiments_test.dart test/devices_tab_test.dart test/settings_review_render_test.dart test/daemon_off_test.dart test/share_toolbar_test.dart test/memory_companion_recovery_test.dart test/daemon_workspace_test.dart test/settings_screen_test.dart test/daemon_review_render_test.dart`
   - `cd desktop && flutter test --concurrency=4 test/api_client_test.dart test/background_requests_hour_test.dart test/parked_machine_push_test.dart test/ws_reconnect_backoff_test.dart test/machine_sharing_ended_test.dart test/offline_machine_poll_test.dart`
2. **Analyze the changed files:**
   `cd desktop && flutter analyze lib/state/app_state.dart lib/app_shell.dart lib/measurement/product_measurement.dart lib/usage/remote_usage.dart lib/usage/usage_controller.dart lib/usage/models_menu_controller.dart lib/usage/usage_window.dart lib/usage/ledger/usage_ledger_controller.dart lib/settings/sections/usage_section.dart lib/settings/experimental_features.dart lib/api/api_client.dart test/support/experimental_settings.dart test/benchmarks/background_reads_benchmark.dart test/web/settings_usage_web_test.dart`
   followed by every test file listed in 1. `grep -rn "autoStart" desktop/lib desktop/test` finds nothing.
3. **Local gates.** Run `python3 scripts/local-checks.py --list` with every changed path, from the repository root.
   - **Desktop: none.** The only Desktop gate, `desktop-macos`, takes `desktop/macos/*`, `desktop/lib/*/mac_*.dart`,
     `desktop/lib/*/macos*.dart`, `desktop/test/macos*.dart` and `desktop/pubspec.*`, and this branch touches none
     of them.
   - **CLI: `cli-core`**, from T11. Its paths include `cli/src/services/*` (`scripts/local-checks.py:59-60`), so the
     comment-only change to `cli/src/services/usage.ts` needs it: `npm run test:core` in `cli/`, with a macOS receipt
     (its coverage baseline is measured on macOS). Run `python3 scripts/local-checks.py --run` from a clean tree on the
     final head, on a Mac, and paste its `harness-local-checks` fence into the PR body.
   - If `--list` names any other gate, run it the same way.
4. **The numbers.** T9's before printout (the base plus T9's commit, and the benchmark row for experimental settings)
   and its after printout (the head) go in the PR body as one table per hour: idle, idle with sharing off, working.
5. **End to end: none.** No screen or flow changes, only timing. The spec takes the real counts from the Desktop log
   after the release. Of [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run), "Desktop
   tests on macOS" applies only to macOS-specific Desktop code, and there is none.
6. **PR CI.**
   - `desktop-tests` runs, with `flutter analyze` on its first shard.
   - The backend suite runs too: `desktop/lib/measurement/` is in its `PR_READS` (`scripts/ci-plan.py`), and its
     tests read flow names from `product_measurement.dart`, which this branch does not rename.
   - T11's `cli/src/services/usage.ts` selects the CLI suite (`cli-typecheck`, `cli-tests`), which owns it, and the
     `companions` and `pty` suites, whose `PR_READS` take all of `cli/`, plus the cross-read scan. No end-to-end list
     names the file. The plan's reasons on the PR run confirm the set; none of them is skipped or rerun extra.
   - The PR body names the platforms: the Desktop change on macOS, Linux and Windows; the CLI change is a comment.
   - It notes settled call 5: shares can skip a tick, as today.

**Platforms:** macOS, Linux and Windows, from shared Dart code with no platform branch.
- Flutter reports `hidden` when the window is minimised on all three; `paused` is rare on desktop.
- Quit goes through `didRequestAppExit` on all three: today's pane-layout flush path.
- The tests are VM tests and run the same everywhere.
