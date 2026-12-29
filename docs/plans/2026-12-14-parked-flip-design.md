# A parked machine stays offline until it is really back (#5297)

## Intent

When another computer wakes, the backend's machine list says it is online about 34 s before the relay lets its socket
in. The Desktop trusts the list, sets the machine online, re-attaches its tiles and redials; the relay parks the socket
again, the tiles flip back to offline, and the offline poll starts over at 5 s. The tiles flip every ~5.5 s for the
whole wake: ~55 `transport lost` WARN lines per wake instead of one, and an `/api/machines` read every ~5.5 s
(#5293's census: 260 of the 270 WARN lines on 12-13 came from 6 wakes).

The same cause runs all day on a machine that is simply off: the 5-minute machine-list safety net loads each offline
machine, the load times out on the parked socket and forces a redial, and the redial clears the park without counting
it. The park's recheck (480 s by then) never fires: 1,734 `ws parked` lines a day.

## The loop today (sources at `e03f8ba34a`)

1. The relay closes the dial with `MACHINE_OFFLINE`; `WsConn._park()` (`desktop/lib/ws/ws_conn.dart`) reports
   `reconnecting`. `_onConnectionStatus` (`app_state.dart`) calls `_applyNodeStatus(false, 'socket reconnecting')`:
   the tiles get `transport lost: offline…` (WARN) and `_startOfflineRetry` starts the remote offline poll at step 0.
2. The poll (`_scheduleRemoteOfflinePoll`, 5 s) reads `/api/machines` (`_pollOfflineMachine`). The list says online,
   so `_applyInventoryNodeStatus(true)` → `_applyNodeStatus(true)`: the poll stops, the socket is woken
   (`wake('online')`), the tiles get `transport lost: reconnected, restoring…` (WARN) and the pending agent
   re-attaches. The relay parks the dial again: back to 1, with the poll at step 0 again.
3. The machine-list read itself (push or the 5-minute safety net, `_reconcileMachines` path) does the same through
   `_applyInventoryNodeStatus` and also wakes the socket (`'listed online'`).
4. Row 8: `_loadMachineData` on an offline machine waits 10 s in `waitUntilReady`, times out (`WsRequestTimeout`) and
   calls `_forceRedial` → `forceReconnect` → `connect()`, which clears `_parked` and its recheck timer without
   counting a recheck.

## Goals

- **The list alone never sets a parked machine online.** A list that says online for a machine whose socket is
  parked wakes the socket (`'listed online'`) and changes nothing else: no `nodeOnline`, no WARN, no attach, no
  recovery of the pending agent.
- **Online comes from the machine itself:** the socket connecting (`_onMachineConnected` →
  `_applyNodeStatus(true, 'socket connected')`) or a `node_status` online push. Both paths are unchanged and keep
  re-attaching the tiles (the PM's note: a machine that really comes back still shows online).
- **The offline poll keeps its backoff** (5, 10, 20, then every 30 s; leader: keep it as it is, #5298 changes only the
  5-minute safety net and rebases on this item) through list reads that say online for a parked
  machine. It still ends on a real online.
- **The safety net leaves a parked machine alone:** an unforced `_loadMachineData` (the list's own loads) does not wait
  on or redial a parked socket. The park's own recheck, `'listed online'` or `node_status` online wakes it. A forced
  load (a person's Reload, a recovery) keeps today's path. *(Builder's call: the gate is on unforced loads only, so a
  person's Reload still reaches a parked socket as it does today.)*
- **One WARN line each way per outage per tile** (leader): the `offline` line when it goes and the
  `reconnected, restoring` line when it is really back, with no flips between. The restore line stays.
- **A machine that is really back shows online as soon as the daemon's relay backoff allows** (leader, after the final
  review; about 90 s in the census's 34 s case). The Desktop's rechecks send a plain `machine_select`, which the daemon
  answers from its own refusal backoff (30 s, 60, 120 s… at most 5 min, `cli/src/lib/remoteRelay.ts`); the Desktop
  does not overrule it with `forceReconnect`, which protects the backend when a list says online for hours. While the
  newest machine list says a parked machine is online, its socket's recheck stays at 30 s (the relay's own retry-after, backend
  `OFFLINE_RETRY_AFTER_MS`) instead of doubling, and goes back to doubling once the list says offline. At most 2 dials
  a minute while the list says online; none extra once it says offline.

## Non-goals

- The backend saying online before the relay accepts the socket (the root). Another component; this item makes the
  Desktop trust the relay over the list.
- The other census rows (#5293) and the safety net's interval.
- This computer's own machine (local transport): it never parks on the relay and keeps its own 5 s probe.

## Anti-goals

- A machine that really came back staying offline, or its tiles staying on "Attaching…".
- A person's own action (Reload, a tile's Retry) doing less than today: those keep their path to the socket.
- Hiding the WARN lines instead of removing the flips.

## Approaches

- **Chosen: gate the list on the park in the Desktop.** The list's online word only wakes a parked socket; online
  comes from the socket or `node_status`. The poll keeps its step; the load skips a parked machine. Small, local to
  the code that flips, and the relay stays the witness of whether a socket gets in.
- Backend: list a machine as online only once the relay takes it. The root, but another component, and the Desktop
  should not trust a list over the relay in any case.
- Quieten the logs. Hides the flips and keeps the extra reads.

## Tests (fail first)

1. A parked machine plus a list that says online: no WARN, no attach, `nodeOnline` unchanged, the socket woken once.
2. The offline poll keeps its backoff while the list says online and the socket stays parked (reads at 5, 10, 20, 30 s
   steps, not every ~5 s).
3. The safety net's load neither waits on nor redials a parked machine (no `forceReconnect`, the recheck counted).
4. Parked, then the socket connects, or `node_status` says online: the machine goes online and its tiles re-attach.
5. While the list says online and the socket stays parked, the recheck stays at 30 s (at most 2 dials a minute, under
   a fake clock); once the list says offline, the recheck doubles again (30, 60, 120 s…).
6. **The numbers test:** one wake replayed with a fake clock (parked, the list says online for 34 s, then the socket
   connects), counting WARN lines and `/api/machines` reads. It runs on `main` (the leader's "before" beside the 12-13
   log: ~55 WARN and a read every ~5.5 s) and on the branch (the "after"); both counts go in the PR.

Existing harnesses to build on: `test/machine_sharing_ended_test.dart` (a list waking a parked connection,
`_App(onWake:)`), `test/offline_machine_poll_test.dart` (the poll's steps under `fakeAsync`), `test/ws_conn_test.dart`
(`closeReasonOnSelect = 'MACHINE_OFFLINE'`).

## Numbers

- **Before:** the 12-13 Desktop log on the Mac Studio (#5293): ~55 WARN lines and an `/api/machines` read every
  ~5.5 s per wake; 1,734 `ws parked` lines a day.
- **After:** test 6 on `main` and on the branch. No machine is put to sleep by hand (leader).
- **A real wake:** after the merge, the next wake of the MacBook in the Mac Studio's Desktop log; noted on the issue.

## Platforms

The Desktop on macOS, Linux and Windows: the change is in shared Dart state code with no platform branch. Tests run in
`flutter test` on every platform CI runs.

## The gate

"Parked" for this item means **the relay's last answer was `MACHINE_OFFLINE` and the socket has not connected since**,
not only `WsConn.isParked`: `wake()` and `connect()` clear `_parked` as a dial starts, so a list read landing during
that dial would pass an `isParked` check and cause one full flip. The flag is set only by the park and cleared by a
connect or a close for any other reason, so a socket in ordinary backoff is unaffected. *(Builder's call.)*

## Left to the builder

- Where exactly the park is read (`WsConn.isParked` through `_connectionOf`), and whether `_applyInventoryNodeStatus`
  or its callers hold the gate.
- How the poll keeps its step (not stopping and restarting the timer on a list that says online for a parked machine).
