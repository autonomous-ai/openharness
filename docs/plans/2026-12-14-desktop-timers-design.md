# Desktop timers: push first, named safety nets (#5298)

## Intent

An idle Desktop keeps asking the backend and the daemons on fixed timers. Pushes already carry most of that news. The
census on #5293 counted one idle Sunday on the Mac Studio:
- `agents_list` 2,892 times;
- product usage 1,437 settings reads and 1,437 reports;
- `usage_read` 576 times;
- about 1,100 backend reads.

Code standard 4 says idle work is push, not poll. This item makes pushes keep the Desktop current. Each of the four
reads keeps one named safety net for the news a push can miss, plus a catch-up when the window comes back into sight.

## Goals

- **Row 2, `agents_list`:** a safety net every 5 min, plus the read a connect already makes.
- **Row 3, product usage:** settings are read at sign-in, when Settings changes them, and before each batch. Reports
  go in a batch every 15 min, when the window hides, and when the app quits. The measures' content does not change.
- **Row 5, `usage_read`:** read a machine after its `turn_ended` and when the menu opens, at most once a minute per
  machine even on a busy day. Safety net every 45 min.
- **Row 7, backend reads:** `/api/machines`, `/api/desk`, `/api/experimental-settings` and `/api/harness-shares`
  share one 15-min tick. `machines_changed` and `desk_changed` push the changes.
- **Numbers:** a fake-clock test counts each kind's requests per simulated idle hour and working hour, before and
  after. The real counts come from the Desktop log after the release.

## Non-goals

- **Daemon-side rows:** `agent_messages_result`, `grid_models_changed`, `commander_questions_open` and
  `agent_synced`. Each has its own item.
- **The parked-machine redial (#5297).** This branch is built now, rebased on #5297 once it merges, and its PR opens
  after that (leader, Q2).
- **Other reads:** the per-profile `usage_read` cache, which runs only while the agent settings are open, and the
  held-launch watch on `agents_list` (3 s rising to 30 s, only while an agent is held). Both stay as they are.
- **No new pushes, backend routes or daemon changes.**

## Anti-goals

- **A measure lost or changed.** A 15-min batch that hits the 1,000 cap on a counter or leaves counters behind changes
  the measures. That is a failure even if requests drop.
- **A report under stale settings.** The PM: the settings are read before each batch.
- **A usage figure blanked by the timer.** The models menu's 1-h age limit stays, so the safety net must come before
  it (leader, Q1).
- **A slower recovery.** A machine, desk or agent change the user would see today must still appear without waiting
  for a safety net, whenever a push carries it.

## Constraints

- **Flutter only:** `desktop/`. Every platform the Desktop runs on: macOS, Linux and Windows. No platform-specific
  code is expected.
- **Tests:**
  - Each row's tests fail first and fake time (`fakeAsync` with `clock`). No fixed sleeps.
  - The push path refreshes, and the timer fires only at its new interval.
  - Existing fixtures: `hidden_window_rereads_test.dart`, `signed_out_polling_test.dart`,
    `hidden_window_controllers_test.dart`, `machine_list_push_test.dart`, `models_menu_test.dart`,
    `experimental_features_test.dart` and the product measurement tests.
- **Shared load:** at most 4 test workers on the shared Mac Studio, and no other load.
- **Shared measurement:** `ProductMeasurement` is one instance for the desktop, web and phone surfaces, so its
  pacing changes for all three.

## Approaches

1. **Lengthen each timer in place, and add push hooks where they are missing (chosen).** Each row keeps its owner:
   - `AppState` owns the agent sync and the backend tick;
   - `ProductMeasurement` owns the report pacing;
   - `ModelsMenuController` owns usage reads.

   It is the smallest change and stays inside today's structure.
2. **One scheduler for all background reads.** One place would show every interval. It moves four owners' code and
   their tests at once for no behaviour gain; rejected as more change than the item needs.
3. **Drop the timers entirely, push only.** This misses news no push carries:
   - usage spent outside Harness;
   - product-usage settings changed elsewhere;
   - agent rows with no visible terminal;
   - a push missed while the backend was offline.

   Rejected: the census verdicts were safety nets.

## Design

### Row 2: `agents_list` (`desktop/lib/state/app_state.dart`)

- `agentSyncInterval` goes from 60 s to 5 min. The per-machine timer and what starts and stops it do not change:
  guests and hidden windows arm nothing, and hiding or signing out stops it.
- **Reconnect:** `_onMachineConnected` already loads the full list (`_loadMachineData(force: true)`). That is the
  "once after a reconnect"; a test pins it.
- **Back in sight:** one read for a machine whose last read is 5 min old or more.
- **Push path:** `agent_synced`, `agent_created`, `agent_deleted`, `agent_renamed`, `agent_activity` and `turn_*`
  already update the list. A test shows a pushed change appears with no `agents_list` request.

### Row 3: product usage (`desktop/lib/measurement/product_measurement.dart`, `product_runtime_health.dart`, `desktop/lib/app_shell.dart`)

- **A batch goes out on the first of these:**
  - 15 min after the first counter waiting in the queue;
  - the window hiding (`AppNotifier.appLifecycleChanged` to hidden or paused);
  - the app quitting (`didRequestAppExit`, inside today's 1-s bounded exit flush);
  - **early, when the batch is full:** a channel has more than 32 counters waiting (the server's limit per report),
    or any counter reaches half its cap (500).
- **Sign-in:** the flush at sign-in stays.
- **The 1-min runtime sample** still counts, but no longer sets the pace. Its comment on learning `proxyVocabulary`
  "each minute" is rewritten for the batch.
- **Settings:** each batch first GETs `/api/product-usage/settings`, as each flush does today (the PM's note). Sign-in
  and the Settings page still read them.
- **Settings fail to load:** the batch is held, as today. Retries back off at 1, 2, 5, then 15 min, instead of every
  60 s.
- **What a batch sends (my call):** one settings read, then report after report until the queue is empty. Today a
  flush sends one report per channel and leaves the rest for a minute later; at 15-min pacing that rest would wait 15
  min, and at hide or quit it would be left behind. The quit flush sends what fits in its 1-s bound.
- **Bound (leader):** a batch sends at most 8 reports, a named constant. What remains waits for the next batch, or for
  the early flush when the batch is full. A test covers it.
- **Content unchanged:** the same counters, days, receipts and 32-counter limit per report. Only the timing changes.
  The quit flush is best-effort inside the 1-s bound; counts lost on a crash stay lost, as today.

### Row 5: `usage_read` (`desktop/lib/usage/models_menu_controller.dart`, `usage_controller.dart`, `app_state.dart`)

- **Per machine:** today one read asks every connected machine and replaces the whole remote list. A read now names
  one machine and merges its answer into the list, keyed by machine. Other machines' rows are untouched.
- **Triggers for one machine:**
  - its `turn_ended`;
  - the menu or another usage view opening: the models panel, model search, the grid picker, Settings → Usage and the
    resource preview. These read every connected machine, each through its own cap.
  - **the machine connecting or reconnecting (my call).** Today the 5-min tick fills the workspace bar's usage soon
    after launch. Without this trigger the bar could stay empty for up to 45 min.
- **Cap:** at most one read a minute per machine. A trigger inside the minute arms one trailing read at the minute's
  end, so the last turn's spend on a busy day is read once, not lost.
- **Safety net:** every 45 min, for each connected machine. The 1-h age limit stays (leader, Q1).
- **Follow-ups (my call):** the daemon keeps a Codex answer that came late for 6 min, because today the Desktop asks
  again within 5 (`CODEX_LATE_MS`, `cli/src/services/usage.ts`). The daemon does not change.
  - A reply that says an answer is late or busy arms one follow-up read for that machine 2 min later.
  - A failed read retries at 1, 2 and 5 min, then waits for the safety net.
  - Each counts against the cap.
- **Rows (my call):**
  - A failed or empty read keeps the machine's last figure, which ages out at the 1-h limit as the menu already does.
  - A machine that disconnects or is removed loses its row at once.
  - Sign-out clears all rows, as `reset()` does today.
- **Sign-out:** the timer stops; today it keeps ticking. A hidden window keeps today's behaviour: the read is owed and
  made on return. A `turn_ended` while hidden also owes its read for the return (my call).

### Row 7: backend reads (`desktop/lib/state/app_state.dart`, `desktop/lib/settings/experimental_features.dart`, `desktop/lib/api/api_client.dart`)

- **One tick:** `machineListSafetyNetInterval` goes from 5 to 15 min. The tick reads the desk, the machines and the
  experimental settings. It still loads Agent Messages when they never loaded.
- **Experimental settings:** `ExperimentalFeaturesStore` loses its own 30-s check. The shared tick asks it to read.
  `desk_changed` already refreshes it.
- **A failed experimental read** retries at 30 s, 1, 2 and 5 min, then waits for the tick.
- **Shares:** `sharesReadInterval` goes from 5 to 15 min, matching the tick. `machines_changed {reason:
  harness_shares}` and `sharesChanged()` still force a read, and the failure backoff stays.
- **Back in sight:** one tick when 15 min have passed.
- **Pushes:** `machines_changed`, with its 2-s collapse, and `desk_changed` refresh at once, as today.
- **#5297:** after the rebase, a test shows a parked machine whose `node_status` goes online comes back with no backend
  tick (leader, Q2).

### Numbers

A fake-clock test drives an `AppState` with two connected machines, a signed-in account and product measurement on:
- an idle hour with no events;
- a working hour with a `turn_ended` every 2 min on one machine.

It counts each kind's requests and prints them. Before and after go in the PR from that test, run on `main` and on the
branch. A test also asserts the after counts:
- idle hour:
  - `agents_list` at most 12 per machine;
  - product-usage settings and report at most 4 each per channel, plus any early flush;
  - `usage_read` at most 2 per machine, with the fake daemon answering normally;
  - each backend read at most 4;
- working hour: `usage_read` at most 60 per machine.

## Left to the builder

- Exact names and where the per-machine usage cap lives (`UsageController` or `ModelsMenuController`).
- Whether the early-flush check runs in `_count` or `_schedule`.
- Which existing tests move from `agentSyncInterval` literals to the constant.

## Planner's questions settled (my calls, sent to the leader)

1. **Late or busy reply:** recognised by matching the daemon's own sentences. `usage_read` carries no reason field, and
   the daemon does not change. A test pins the sentences.
2. **Follow-up chain:** a follow-up read's own late reply arms no further follow-up.
3. **Observation expiry:** product usage gets an observation-expiry timer, so a flow ending 15 to 30 min after it
   starts still counts `unknown`, as today.
4. **Agent list back in sight:** it keeps the code's rule. It reads when the window was away for at least one
   interval.
5. **Shares skipping a tick:** shares can skip a tick, as they do today. This is noted, not changed.
6. **Partial answer:** each provider keeps its own last figure when one answers and the other fails.
7. **The 8-report limit:** it is per batch.
8. **The hide flush:** it hooks the signed-in workspace.
9. **Reconnecting:** a machine that is only `reconnecting` keeps its usage row. A removed or offline machine loses
   it.

## The leader's answers on the plan

- **Accepted:** the nine calls above.
- **No timed settings read.** With sharing on, the read before each batch catches it being turned off elsewhere.
  Sharing turned on elsewhere waits for the next sign-in, launch or Settings visit.
- **Also in this PR:**
  - remove `UsageController`'s unused 60-s timer;
  - fix the daemon's stale `CODEX_FRESH_MS` comment in `cli/src/services/usage.ts`, which says the Desktop asks every
    5 minutes. It is a comment only, with no behaviour change.
- **`mobile/`:** a separate item.
- **Settings unknown at sign-in (my call, from the plan):** a failed settings read retries at 1, 2, 5, then 15 min
  while no read has answered since sign-in, even with nothing waiting. Otherwise a network blip at sign-in stops
  counting for the whole session. Once a read answers, nothing reads on a clock with the queue empty.
- **Call 4 reversed (leader, P4):** the agent list and the backend tick both count "since the last read". Back in
  sight, each reads at once if its interval has passed since its last read, and otherwise arms a one-shot timer for
  the rest, then runs on its interval. Short hides no longer put either off.
