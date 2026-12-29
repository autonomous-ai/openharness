# Desktop and phone terminal sessions: a lease-held refusal names no taker, Start with files spends its take early, a heartbeat timer leaks (#5358)

Issue: https://github.com/autonomous-ai/openharness/issues/5358. Design approved by Diego-lead, 2026-12-14 (https://github.com/autonomous-ai/openharness/issues/5358#issuecomment-7699350784): "go, as designed, at xhigh across both apps. Each red first, a live-timer count test, and a Desktop click-through."

PM's terms: each fix covers its whole cause; the phone is checked for the same leak and early take, one rule for both apps; the Desktop releases with it.


Base: `main` at 4c8d607723, which includes #5357. I checked all three causes on both apps.

### 1. A polite open refused with `CONTROL_LEASE_HELD` names no holder (both apps)
**Cause:** the daemon's `CONTROL_LEASE_HELD` frame carries no holder (`cli/src/lib/terminalStreamManager.ts:615-619`); only a watcher's `terminal_ready` has `heldBy`. On today's CLI, a polite open gets this only in a placement race. Older `noTakeover` CLIs that had no watchers got it every time someone held the terminal.
- **Desktop** (`terminal_session.dart:974`): the pane goes to `takenOver` with `takenOverBy` null, so `heldByGuest` is false. Then each of these forces it, even if a guest holds it:
  - a plain pick (`_openPaneFor`'s takenOver branch);
  - a click elsewhere (`retakeTakenOverPanes`);
  - Start with files (`takeControlOf`).
- **Phone** (`terminal_session.dart:1158`, `_heldElsewhere`): the same state. `_openPaneFor` (`app_state.dart:10070-10077`) turns a person's pick on a `takenOver` pane into a take, so the same gestures force it.

**Fix, one rule for both apps:** extend #5357's rule.
- **A gesture not aimed at the pane forces only a holder it can name who is not a guest:** a pick, a click elsewhere, a tab arrival, Start with files.
- **A `takenOver` pane with no taker named is a pane whose holder is unknown,** so a person's open there is an arrival:
  - a modern daemon answers it as a watcher with `heldBy`, and the arrival takes unless that is a guest;
  - an older daemon refuses again, and the pane stays as it is.
- **Take control, or a click in that pane, stays forced,** as #5082 says: the person aimed at it.
- **A `takenOver` pane whose taker is named and is not a guest stays forced,** as the leader's answer on #5348 says.

### 2. Start with files spends its take early (Desktop only)
**Cause:** `reopen(force: true)` raises `takeover`, then returns without sending while the pane is `opening` or `resyncing`. A watcher is `opening` from `terminal_ready` until its first keyframe; a resync keeps `watching`.
- `_openPaneFor` still reports the open as sent, so the delivery marks its take spent and ends with "did not open in time".
- The raised claim rides the next open nobody asked for, such as a keyframe-timeout recovery or a reconnect later.
- The same early return hits Take control, the tab arrival, `retakeTakenOverPanes` and a shared guest pane's Take control on a watcher in that window.

**The phone has no such gap:** its `reopen(force: true)` always sends a fresh open.

**Fix, the phone's rule:** a claim is raised only with the open it rides.
- `reopen(force: true)` on a watcher sends a fresh forced open whatever the status, as on the phone.
- A `reopen` that sends nothing leaves `takeover` as it was.
- `_openPaneFor` returns true only when it sent an open.

The arrival's "a second gesture sends nothing more" from #5357 is unchanged: an arrival's open is not a watcher until it is answered.

### 3. The heartbeat timer leaks (Desktop only)
**Cause:** `terminal_ready` (`terminal_session.dart:767`) re-arms `_heartbeat` without cancelling it. A second `terminal_ready` for the same resent open (`_handleOpenTimeout` resends the same `requestId`) is accepted while the pane is still `opening`, and the first timer beats forever, past `dispose`.

**Fix:** cancel before re-arming, as the phone does (`mobile/.../terminal_session.dart:972`). No other timer is re-armed without a cancel.

### Tests, each red on `main` first
- **(1)** On both apps: a polite open refused with `CONTROL_LEASE_HELD` while a guest holds the terminal. Then a pick, a click elsewhere and Start with files send no forced open, and a person's open is polite. Take control on that pane still takes.
- **(2)** On the Desktop: a watcher between `terminal_ready` and its keyframe, and one that is resyncing. Start with files and Take control each send one forced open; `_openPaneFor` reports sent only when it sent; no claim is left raised. A guard test pins the phone's behavior.
- **(3)** On the Desktop: a second answer to the same open leaves one heartbeat, and none after dispose. This is the phone's test at `mobile/test/terminal_session_protocol_test.dart:372`.

**UI:** none. A `takenOver` pane with no taker keeps its band and copy.

**Platforms:** the Desktop on macOS, Linux and Windows, and the phone on iOS and Android. The change is Dart only; tests run on macOS with `HARNESS_TEST_WORKERS=4`.

**Size:** full: two components, and it touches the take rules. The plan is hard, so the planner runs at `xhigh`.

### The leader's additions to the tests
- **A live-timer count test** for (3): it counts the heartbeat timers alive after a second `terminal_ready` for the same open, and after dispose (one, then none).
- **A Desktop click-through** widget test, as a person does: the pane taken over with no taker named; a click in another pane and a pick leave it; Take control on it takes.
