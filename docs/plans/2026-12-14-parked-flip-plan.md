# A parked machine stays offline until it is really back (#5297) Implementation Plan

> **For agentic workers:** REQUIRED: execute this plan as docs/joining.md phase 3 says, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A machine list that says online for a machine whose socket the relay parked (`MACHINE_OFFLINE`) only wakes
the socket. The tiles go online, with one WARN line each way, only when the socket connects or `node_status` says
online. The offline poll keeps its backoff, the safety net's loads leave a parked machine alone, and the park's recheck
stays at 30 s while the list says online.

**Architecture:** Two tasks. **Task 1** is in `WsConn` (`desktop/lib/ws/ws_conn.dart`). `isParked` takes the spec's
meaning: the relay's last answer was `MACHINE_OFFLINE` and no socket has connected since. It stays true through the
dials a wake or a recheck makes. A new `listed(online:)` records the newest list's word and wakes on online. While that
word is online, a recheck does not double the next wait. The test seam `cloudSocket` becomes `openSocket` and opens the
local dials too, so the park runs under `fakeAsync`. **Task 2** is in `AppNotifier` (`desktop/lib/state/app_state.dart`).
`_applyInventoryNodeStatus` ignores an online word for a parked machine. Both list paths call `listed(online:)`. An
unforced `_loadMachineData` returns at once for a parked machine. The numbers test sits in Task 2's test file. It uses
only API that exists on `main`, so the same file runs there for the "before".

**Tech Stack:** Dart/Flutter (`flutter_test`, `fake_async`).

**Spec:** `docs/plans/2026-12-14-parked-flip-design.md` (approved by the leader). Read both.

## Questions for the leader

1. **The first minute of a wake with a waiting tile makes 3 list wakes, not 2.** Each offline-poll read that says
   online wakes the socket (the spec's first goal). The poll keeps its 5, 10, 20, 30 s steps, so it wakes at 5, 15 and
   35 s, then every 30 s. Each poll wake also restarts the park's 30 s recheck, so the recheck adds no dial of its own.
   That is 3 dials in the first minute, then 2 a minute. Today it is about 11. The spec's "at most 2 dials a minute"
   test (Task 1) covers the recheck alone, with no poll. **Proceeding as written** unless you say otherwise. To cap it
   at 2 from the first minute, the list's wake would have to skip a dial inside 30 s of the last one. That would be a
   new rule.

## Global Constraints

- No backend change, no core change (`cli/src/core/`), no CLI change. Desktop only.
- No UI, copy or design change. The tiles' messages stay the same: `Harness is offline. Run harness start on that
  machine to reconnect.` and `Harness reconnected; restoring terminal…`. `TerminalSession` is not changed.
- Don't touch the safety net's interval (`machineListSafetyNetInterval`, 5 min). #5298 changes it and rebases on this
  item.
- `remoteOfflineRetryDelays` stays `[5, 10, 20, 30] s`. `parkedRecheckAfter` stays 30 s, 1, 2, 4, 8, 15 min.
- This computer's own machine (`isLocalMachine`) is not gated and keeps its 5 s probe.
- Forced loads (`reloadMachineData`, `_recoverPendingAgent`, `_onMachineConnected`, the `_applyNodeStatus` restore)
  keep today's path: they wait on the socket and may `_forceRedial`.
- Platforms: Desktop on macOS, Linux and Windows. This is shared Dart with no platform branch. The new tests use no
  real socket, so they run as they are on Windows CI.
- Tests: at most 4 workers (`-j 4`) on the shared Mac Studio. No fixed sleeps: `fakeAsync` for anything timed.
- Format only the files this item changes (`dart format <file>`). Never format `lib/` or `test/` wholesale.

## Review Focus

1. **A list read lands while a wake's dial is in flight.** The relay has not answered yet. Today `wake()` and
   `connect()` clear `_parked` as the dial starts, so an `isParked` read here would let one full flip through. Expect:
   `isParked` stays true through the dial, and nothing changes. Test: Task 1, step 1 (a).
2. **The socket closes for another reason while parked** (the daemon restarts, a 4403, a plain drop). Expect: the park
   ends (`isParked` false), and the list's online word is believed as it is today. Test: Task 1, step 1 (b).
3. **A person's Reload on a parked machine.** Expect: today's path. It waits on the socket and redials on the timeout,
   so it does no less than today. Test: Task 2, step 1 (c).
4. **"Retry now" in the offline guide** (`retryOfflineMachine`) on a parked machine the list says online. Expect: the
   socket is woken once and nothing else changes: still offline, no WARN, the poll's step kept. Test: Task 2, step 1 (a).
5. **A machine that really came back with no list read and no `node_status`.** Expect: the park's own recheck (30 s
   while listed online) dials, the socket connects and the tiles come back. Tests: Task 1, step 1 (c), and Task 2,
   step 1 (d).

---

## Files

Task 1 and Task 2 share no file. Task 2's app code calls Task 1's `WsConn.listed`, so Task 2 starts after Task 1 lands.
Task 2's test file does not need Task 1, and its red commit can be written at any time.

| File | Task | Change |
|---|---|---|
| `desktop/lib/ws/ws_conn.dart` | 1 | `isParked` with its new meaning, `listed(online:)`, recheck stays at 30 s while listed online, `cloudSocket` → `openSocket` used on both paths |
| `desktop/test/ws_reconnect_backoff_test.dart` | 1 | `openSocket` rename; a local rig; four tests |
| `desktop/test/app_dispose_pool_test.dart` | 1 | `cloudSocket:` → `openSocket:` (rename only) |
| `desktop/lib/state/app_state.dart` | 2 | the gate in `_applyInventoryNodeStatus`, `listed` in the two list paths, the unforced-load skip |
| `desktop/test/parked_machine_test.dart` (new) | 2 | tests 1–4 and the numbers test, using `main`'s API only |

---

### Task 1: `WsConn` knows it is parked until it connects, and hears the list

**Effort:** high. **Depends on:** none. **Shares files with:** no other task.

**Files:** Modify `desktop/lib/ws/ws_conn.dart` (the typedef at :30-34, the field at :246-248, the constructor at :419,
`isParked`/`_park`/`wake` at :299-347, `connect` at :578-586, `_markReady` at :737, `_onDone` at :1210, `close` at
:1373). Test: `desktop/test/ws_reconnect_backoff_test.dart`. Rename only: `desktop/test/app_dispose_pool_test.dart:39`.

**Interfaces:**
- Produces:
  - `bool get isParked`. True from `_park()` until `_markReady()`, a `_onDone` for any close whose reason is not a local
    `MACHINE_OFFLINE`, or `close()`. It stays true through the dials a `wake` or a recheck starts, and through a dial
    that fails before it reaches the relay (`connect`'s `catch`). Backed by a new field (e.g. `_offAtRelay`). The
    private `_parked` keeps its job unchanged: a recheck is waiting and no dial is in flight, which is what `wake`
    checks. In `_markReady`, clear the new flag **before** `onStatus(ConnectionStatus.connected)`, because the app's
    connected handler must read it as false.
  - `void listed({required bool online})`. The newest machine list's word on this machine: store it, and when
    `online`, call `wake('listed online')`. It must call the overridable `wake`, because tests fake `wake`
    (`machine_sharing_ended_test.dart`'s `_Connection`). `_markReady` forgets the word, since a connect is newer than
    any list.
  - In `wake`: a `_recheck` wake adds to `_parkedRechecks` only while the stored word is not online. So the park's
    wait stays `parkedRecheckAfter(0)` (30 s) while the list says online, and doubles again once a list says
    offline.
  - `typedef SocketFactory = WebSocketChannel Function(Uri uri, Iterable<String>? protocols);` and
    `@visibleForTesting final SocketFactory? openSocket;` replace `CloudSocketFactory`/`cloudSocket` (same shape).
    When set, it opens every dial's socket, local or cloud, in place of the pipe, the Unix socket and the port. Local
    dials pass `protocols: null`. Doc: "Opens the socket, the backend's or the daemon's. Null dials a real one; tests
    pass a fake."
  - Update the doc comments of `isParked`, `_park` and `wake` to the new meaning.

- [ ] **Step 1: Write the failing tests** in `ws_reconnect_backoff_test.dart`. First rename `cloudSocket:` to
  `openSocket:` in `_Rig` and in `app_dispose_pool_test.dart`. Give `_Socket` a `closeReason` (returned by its getter)
  and a way to answer the select with `connected` instead of a close. Add a local rig: `WsConn(transportKind:
  WsTransportKind.localPlaintext, localWsUri: Uri.parse('ws://127.0.0.1:1/api/local-ws'), allowLocalTcpFixture: true,
  openSocket: …)`. It records each dial's time (`async.elapsed`), and its sockets close the select with
  `(1011, 'MACHINE_OFFLINE')` after `_latency` until the test flips it to accept. All tests run under `fakeAsync` and
  end with `conn.close()`.
  - (a) `'a parked connection reads parked through its own dials until a socket connects'`. Connect and elapse 1 s →
    `isParked` true. `listed(online: true)` → one more dial. Elapse 10 ms (before the answer) → `isParked` still true.
    Elapse 1 s (parked again) → still true. Flip to accept and `listed(online: true)` → after the answer, `isParked`
    false and `isReady` true. `listed(online: true)` on the connection that is up → no new dial.
  - (b) `'a close for another reason ends the park'`. Parked. Then the next dial's socket closes the select with
    `(1011, 'rejected')` → `isParked` false, and the connection keeps redialling on its ordinary backoff (a dial
    within the next 60 s).
  - (c) `'while the list says online a parked connection rechecks every 30 s, and once it says offline the waits double
    again'`. Connect at 0 s (parked). `listed(online: true)` at 1 s. Elapse to 301 s. Every gap between consecutive
    dials from the one at 1 s on is 30 s (`gap.inSeconds == 30`). No 60 s window that starts at or after 1 s holds more
    than 2 dials. Then `listed(online: false)` and elapse 5 min. After the first dial that follows, the next two gaps
    are 60 s and 120 s.
  - (d) `'a connect forgets the list's word'`. `listed(online: true)` while parked. Flip to accept → connected. The
    live socket drops with `closeReason 'MACHINE_OFFLINE'`, and dials answer `MACHINE_OFFLINE` again. The gaps between
    the next three dials are 30 s then 60 s.

- [ ] **Step 2: Run, expect failure.** From `desktop/`: `flutter test -j 4 test/ws_reconnect_backoff_test.dart`. It
  should fail to compile (`openSocket` and `listed` are undefined). Commit the red tests:
  `test(desktop): a parked connection stays parked through its dials and hears the list`.

- [ ] **Step 3: Implement** the Interfaces above in `ws_conn.dart`.

- [ ] **Step 4: Run.** `flutter test -j 4 test/ws_reconnect_backoff_test.dart test/ws_conn_test.dart
  test/app_dispose_pool_test.dart` → all pass. `ws_conn_test`'s `'a relayed machine that is off waits to be woken
  instead of redialling'` and the `parkedRecheckAfter` test are unchanged.

- [ ] **Step 5: Commit:** `fix(desktop): a parked connection stays parked until it connects, and rechecks at 30 s
  while listed online`.

### Task 2: The list alone never sets a parked machine online

**Effort:** high. **Depends on:** Task 1 (`WsConn.listed`, `isParked`'s meaning) for the code. The red test commit
depends on nothing. **Shares files with:** no other task.

**Files:** Modify `desktop/lib/state/app_state.dart`: the list handler at :9870-9881, `_pollOfflineMachine` at
:11612-11618, `_loadMachineData` at :12523-12531, and `_applyInventoryNodeStatus` at :18205-18215. Create
`desktop/test/parked_machine_test.dart`.

**Interfaces:**
- Consumes: `WsConn.isParked`, `WsConn.listed({required bool online})` (Task 1).
- Produces (all private, no new public API):
  - `_applyInventoryNodeStatus(machine, true)` returns without change when `!machine.isLocalMachine` and
    `_connectionOf(id)?.isParked == true`. That means no `nodeOnline` change, no `_stopOfflineRetry`, no wake, no WARN
    and no recovery. The offline branch is unchanged.
  - The list handler (:9877-9881): for a machine that is not local and has `reportedOnline != null`, call
    `_connectionOf(id)?.listed(online: reportedOnline)`. This replaces the bare `wake('listed online')`. Update the
    comment, which names `WsConn.isParked`.
  - `_pollOfflineMachine`, remote branch: call `_connectionOf(machineId)?.listed(online: reportedOnline)`, then
    `_applyInventoryNodeStatus` as today. A gated online word leaves the poll's timer in place, so
    `_scheduleRemoteOfflinePoll` goes on to `attempt + 1`.
  - `_loadMachineData`: right after the `needsLink` check, `!force && !machine.isLocalMachine &&
    _connectionOf(id)?.isParked == true` → return. No `waitUntilReady`, no `_forceRedial`, and the load state is left
    as it is.

- [ ] **Step 1: Write the failing tests** in `desktop/test/parked_machine_test.dart`. **The file must compile and run
  on `origin/main` (e03f8ba34a)**, because the numbers test's "before" is this file run there. Use only API that exists
  there: `connectionForTest`, `connectionStatusForTest`, `handleEventForTest`, `adoptSessionForTest`,
  `refreshMachines`, `reloadMachineData`, `retryOfflineMachine`, `WsConn.isParked`/`wake`/`waitUntilReady`/
  `forceReconnect`/`request`/`isReady`, and `WsRequestTimeout`. Never override or call `listed` in the test. On the
  branch the app reaches the fake through `WsConn.listed` → `wake`.

  Fixtures, as in `machine_sharing_ended_test.dart` (copy them, don't import):
  - `_Api`: counts `machines()` reads, returns `listed`, and answers `me`/`desk`/`daemonDevices` with null.
  - `_Discovery`.
  - `_App`, with `ensureCliDaemonReady` a no-op.
  - Remote machine `m` (`authMode: remote`, `status: 'online'` while listed online, `'offline'` otherwise).
  - One tile: `adoptSessionForTest(TerminalSession(machineId: 'm', agentId: 'a', …)..status = controlling)`.
  - WARN lines are captured as in `cancel_discards_worktree_test.dart`'s `_captureLog`. Count entries whose level is
    `AppLogLevel.warn` and whose message starts with `transport lost`.

  `_Link extends WsConn` is the parked socket, **one instance per machine id** (a map in `connectionForTest`). It
  reports its statuses through `app.connectionStatusForTest(id, …)`:
  - `isParked` returns its `parked` field.
  - `isReady` returns `ready`.
  - `wake(reason)` records the reason. If `parked` and no dial is in flight, it dials: report `connecting`, and after
    500 ms either re-park (report `reconnecting`) or, when `back` is set, connect (see `connectNow`).
  - `forceReconnect()` counts, and dials the same way whatever `parked` is.
  - `waitUntilReady` counts. It completes when `ready`, else throws `WsRequestTimeout('machine_select')` after its
    timeout.
  - `request` records the type. `agents_list` answers agent `a` (`terminalAvailable: true`). `terminal_capabilities`
    answers `{protocolVersion: TerminalSession.protocolVersion, backend: 'tmux', available: true}`. Anything else
    answers `{}`.
  - `connectNow()` sets `parked = false` and `ready = true`, completes the waiters and reports `connected`.

  "Park at 0 s" means: `nodeOnline = true`, `parked = true`, then `connectionStatusForTest('m', reconnecting)`. This
  writes the first WARN (offline) and starts the poll at step 0. All tests run under `fakeAsync` and end with
  `app.dispose()`.
  - (a) `'a list that says online for a parked machine only wakes its socket'` (spec test 1). Park at 0 s. The list
    says online, then `refreshMachines()` and flush. Expect:
    - `nodeOnline` false;
    - 1 WARN;
    - the tile's `errorMessage` is still the offline line;
    - the wakes are exactly `['listed online']`;
    - no `agents_list` request since the park;
    - `pendingOfflineAgentId == 'a'`.

    Then `retryOfflineMachine('m')` → one more wake, and still offline with 1 WARN.
  - (b) `'the offline poll keeps its backoff while the list says online for a parked machine'` (spec test 2). Park at
    0 s. The list says online. Elapse 125 s one second at a time and note the seconds with a read. Expect
    `[5, 15, 35, 65, 95, 125]`, 1 WARN and `nodeOnline` false.
  - (c) `'the safety net neither waits on nor redials a parked machine; a Reload still does'` (spec test 3). Park at
    0 s and set `agentLoadStatus = AgentLoadStatus.error`. The list says offline. `refreshMachines()`, then elapse
    15 s → `waitUntilReady` calls 0, `forceReconnect` calls 0. Then `reloadMachineData('m')` and elapse 15 s →
    `waitUntilReady` calls 1, `forceReconnect` calls 1.
  - (d) `'a parked machine whose socket connects goes online and its tile comes back'` (spec test 4a). Park at 0 s.
    The list says online and `refreshMachines()` runs. `connectNow()`, then elapse 2 s. Expect `nodeOnline` true,
    `pendingOfflineAgentId` null, and exactly 2 WARN (the offline line, then the restore line).
  - (e) `'a parked machine that node_status says is online goes online and its tile comes back'` (spec test 4b). Park
    at 0 s and set `back = true`. `handleEventForTest('m', {'type': 'node_status', 'payload': {'online': true}})`,
    then elapse 2 s. Expect `nodeOnline` true, the wakes include `'online'`, and `pendingOfflineAgentId` null.
  - (f) `'numbers: one wake, the list online for 34 s before the socket connects'` (spec test 6). Park at 0 s. The list
    says online from 0 s. `refreshMachines()` at 1 s (the backend's push). Elapse to 34 s, then `connectNow()`, then
    elapse to 60 s. **Print before expecting:**
    `print('parked wake (1 tile): transport lost WARN=$warns, /api/machines reads=$reads, dials=${wakes + forced}');`
    with `// ignore: avoid_print`. Then expect `warns == 2` and `reads == 3` (the push, plus the poll at 5 and 15 s).

- [ ] **Step 2: Run, expect failure.** `flutter test -j 4 test/parked_machine_test.dart`. Today (a), (b), (c) and (f)
  fail. (d) fails only on its WARN count, because today the list's read flips the tile. (e) is a guard and passes
  before and after. Commit the red file:
  `test(desktop): a parked machine the list says online stays offline until its socket connects`.

- [ ] **Step 3: Implement** the Interfaces above in `app_state.dart`.

- [ ] **Step 4: Run.** `flutter test -j 4 test/parked_machine_test.dart test/machine_sharing_ended_test.dart
  test/offline_machine_poll_test.dart test/machine_tree_widget_test.dart` → all pass.

- [ ] **Step 5: Commit:** `fix(desktop): the machine list only wakes a parked socket; online comes from the machine`.

---

## Dependencies

| Task | Depends on |
|---|---|
| 1 | none |
| 2 | 1 (code only; its red test file needs nothing) |

## Verification

Run everything from `desktop/` in the item worktree at the final commit, with at most 4 workers.

1. **The changed and nearby tests:**
   ```
   flutter test -j 4 test/ws_reconnect_backoff_test.dart test/ws_conn_test.dart test/app_dispose_pool_test.dart \
     test/parked_machine_test.dart test/machine_sharing_ended_test.dart test/offline_machine_poll_test.dart \
     test/machine_tree_widget_test.dart test/machine_loading_test.dart test/machine_list_push_test.dart \
     test/machine_list_sockets_test.dart test/hidden_window_rereads_test.dart test/swarm_reconnect_test.dart \
     test/pane_retry_test.dart test/harness_join_guide_widget_test.dart test/profile_startup_test.dart \
     test/signed_out_polling_test.dart test/twenty_panes_paths_test.dart test/boot_flow_widget_test.dart
   ```
   All pass. PR CI's `desktop-tests` runs the whole VM suite. Don't run it locally.
2. **Analyze and format the changed files only:**
   ```
   flutter analyze lib/ws/ws_conn.dart lib/state/app_state.dart test/ws_reconnect_backoff_test.dart \
     test/app_dispose_pool_test.dart test/parked_machine_test.dart
   dart format --output=none --set-exit-if-changed lib/ws/ws_conn.dart lib/state/app_state.dart \
     test/ws_reconnect_backoff_test.dart test/app_dispose_pool_test.dart test/parked_machine_test.dart
   ```
   Expect no issues and no changes.
3. **The numbers, before and after.** Use the same test file both times, in the item worktree. Never touch the shared
   clone.
   - **After:** `flutter test -j 4 test/parked_machine_test.dart --plain-name "numbers"` → passes. Record its
     `parked wake (1 tile): …` line.
   - **Before:** in a separate worktree at `e03f8ba34a` (`git -C <clone> worktree add --detach <clone>-wt/5297-before
     e03f8ba34a`), with only `desktop/test/parked_machine_test.dart` copied in from the branch, run the same command
     there (its `desktop/` dependencies installed). It fails at `expect(warns, 2)`, and its printed line is the
     "before". Record it, then remove that worktree. The item worktree is never switched to `main`'s code.
     *(Builder08's call, replacing the planner's in-place checkout.)*
   - Both lines go in the PR, next to the 12-13 log (#5293: ~55 WARN and a read every ~5.5 s per wake). The test
     counts one tile, and the log's wakes had several. Say so.
4. **Local gates:** `python3 scripts/local-checks.py --list desktop/lib/ws/ws_conn.dart desktop/lib/state/app_state.dart`
   from the repo root. Run what it names (expected: none beyond PR CI for these paths), and record it in the PR.
5. **Platforms in the PR:** Desktop on macOS, Linux and Windows. This is shared Dart with no platform branch, and PR
   CI's Linux and Windows desktop suites run the new tests.
6. **A real wake (after merge):** look for the next wake of the MacBook in the Mac Studio's Desktop log. Expect one
   `transport lost` line each way per tile, and `parked … recheck in 30s` while the list says online. Note it on the
   issue.
