# A desk write refused for good no longer blocks the desk (#4966) Implementation Plan

> **For agentic workers:** execute with [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Desktop and the phone drop a desk write the backend refuses with 400 or 413, log it by status and count,
read the desk again, send what queued behind it, and say `A tab change did not sync.` at most once a minute; every
write fits the route's limits.

**Architecture:** Each client's pure `desk_sync.dart` gains the write's two bounds and `deskWriteLength`, which sizes a
write from the front of the queue. Each client's flush (`AppNotifier._deskFlush` on Desktop, `PhoneDesk._flush` on the
phone) sends writes of that length and treats an `ApiException` of 400 or 413 as a refusal: drop, log, notice, read,
flush. Desktop alone remembers refused ops (`DeskSyncState.refused`) and keeps a refused seed's tabs outside the desk
for the session (`DeskSyncState.untracked`, read by `_deskTracks`). Desktop's notice is a broadcast stream the
workspace screen turns into a SnackBar; the phone's is a callback the phone shell sets.

**Tech Stack:** Flutter/Dart (`desktop/`, `mobile/`), `flutter_test`, `package:clock` and `fake_async` on Desktop, an
injected clock on the phone; one Python edit (`scripts/ci-plan.py`).

**Spec:** [2026-12-09-desk-ops-permanent-refusal-design.md](2026-12-09-desk-ops-permanent-refusal-design.md)

**Base:** `main` with #4963 merged. No task starts before. What #4963 makes is named here as its plan (comments on
issue #4963) names it, and each task confirms it on the base: `desktop/test/support/desk_api.dart` and its class,
`deskMaxPanes` in both `desk_sync.dart`, and the exact form of the `POST /api/desk/ops` body bound in
`cli/src/core/api.ts` and `backend/src/routes/desk.ts` (planned: 2 MiB in both).

## Global Constraints

- Only 400 and 413 from `POST /api/desk/ops` are permanent. 409, 5xx and network errors keep today's backoff (5 s,
  doubling, at most 60 s). 401 and 404 keep today's "desk off" (`deskOps` answers null).
- A refusal, in this order: the batch leaves the queue; `failures` is 0 and the retry timer is cancelled; the log line;
  the notice; the desk is read (`GET /api/desk`) and applied; the next write goes. A refusal that answers after the
  account changed (Desktop `_authWorkCurrent`, phone `_generation`) does none of it.
- Log lines, exact: `appLog.warn('desk', 'write refused ($status, ${batch.length} ops), dropped')`; Desktop only:
  `appLog.warn('desk', 'refused ops full ($deskRefusedMemory), oldest forgotten')`, once per refusal that forgets, never
  once per op. No line carries op content (tab names, agent or tab ids) or the server's message for a refusal.
- Copy, exact: `A tab change did not sync.` One line, no action, no close icon. At most once a minute: nothing within
  60 s of the last one shown, by the client's clock.
- A write holds at most `deskWriteMaxOps` (200) ops and at most `deskWriteMaxBytes` bytes of its body
  (`{"ops":[…]}` as UTF-8 JSON, as Dio sends it), and always at least one op.
- The body bound is one value, held in TypeScript by #4963. The Dart constants are copies; one test,
  `mobile/test/desk_write_bound_test.dart`, holds both copies to it. No generator.
- Desktop only: the refused-op memory (by exact JSON, at most `deskRefusedMemory` = 50, oldest forgotten) and the
  refused seed's tab ids live in `DeskSyncState`; `reset()` (sign-out, account switch) clears both, and a start begins
  empty. A rejoin under the same sign-in (the desk turned off and back) keeps them.
- No change under `backend/`, `cli/` or `tui/`.
- Tests: red first, at the layer of the behavior. No fixed sleeps: time moves by `withClock`, `fakeAsync` or the
  phone's injected `now`. Size tests pass a small bound in; none builds a 2 MiB queue.
- Comments say why; names and copy follow [the Naming System](../naming-system.md). Each commit carries the builder's
  `Harness-Agent` trailer.
- Platforms: Desktop on macOS, Windows and Linux, and its browser build, which shares `AppNotifier` and `SwarmScreen`;
  the phone on iOS and Android. Same Dart on each; the PR names them.

## Overlap with #4963

- `desktop/lib/state/app_state.dart`: #4963 changes `deskTabFull`, adds `harnessRoom`, and changes the paths that add a
  pane. This plan changes `_deskTracks` (D4), `_deskFlush` and a new `_deskDropRefused` beside it (D2–D4), and adds a
  stream beside `_deviceJoins` (D2). `deskTabFull` reads `_deskTracks`, so a refused seed's tab counts as a local tab,
  held to 64 as when signed out: intended.
- Both `desk_sync.dart`: #4963 adds `deskMaxPanes`; the new constants go beside it.
- `mobile/lib/state/phone_desk.dart`: #4963 caps `addToTab` and `adopt` at 20; this plan changes the constructor and
  `_flush` only.
- `desktop/test/support/desk_api.dart`: #4963 creates it (one fake desk that applies ops as the backend does); D2 adds
  the hooks this plan needs where it lacks them. `desktop/test/desk_sync_test.dart`: #4963 edits it; this plan's tests
  are in new files.

## Review Focus

1. A refused change the read cannot undo on screen (a name on a tab whose desk name is derived, a layout) is diffed
   again on every apply: Desktop must never send it again, through any number of later reads (no write loop).
   Test: D3 (a).
2. Edits made while the refused write was out are sent after the read, in order, not dropped with it.
   Tests: D2 (2), M2 (2).
3. After a refused seed: an edit to one of its tabs made while the seed was out, and `_desk.synced` still listing its
   tabs, must send nothing about them (no rename, no `tab.close`). Test: D4 (b).
4. Tab names in any script: the body bound counts UTF-8 bytes of the JSON, not UTF-16 units. Tests: D1 (4), M1.
5. A refusal that answers after a sign-out or account switch logs, reads and says nothing for the next account.
   Tests: D2 (8), M2 (7).

## Tasks at a glance

| Task | What | Depends on | Effort |
|---|---|---|---|
| D1 | Desktop sizes a desk write | none | high |
| D2 | Desktop drops a refused write, reads again, sends the rest, raises the notice | D1 | xhigh |
| D3 | Desktop leaves out an op it saw refused until a read undoes it | D2 | high |
| D4 | A refused seed keeps its tabs on screen, outside the desk | D3 | xhigh |
| D5 | The workspace's snackbar, its click-through, the design doc and gallery | D2 | high |
| M1 | The phone sizes a desk write; the one bound test | D1 | high |
| M2 | The phone drops a refused write, reads again, sends the rest | M1 | xhigh |
| M3 | The phone shell's snackbar | M2 | high |

---

### Task D1: Desktop sizes a desk write

**Files:**
- Modify: `desktop/lib/state/desk_sync.dart` (beside `deskMaxPanes`)
- Create: `desktop/test/desk_write_test.dart`

**Interfaces:**
- Produces, in `desktop/lib/state/desk_sync.dart`:
  - `const int deskWriteMaxOps = 200;`, its comment naming `deskOpsBodySchema`'s `.max(200)` (`backend/src/lib/desk.ts`).
  - `const int deskWriteMaxBytes = 2 * 1024 * 1024;`, its comment naming the bound of `POST /api/desk/ops` in the
    daemon's route table (`cli/src/core/api.ts`) and the backend (`backend/src/routes/desk.ts`), #4963, and that
    `mobile/test/desk_write_bound_test.dart` holds this copy to them.
  - `int deskWriteLength(List<Map<String, dynamic>> pending, {int maxOps = deskWriteMaxOps, int maxBytes = deskWriteMaxBytes})`:
    how many ops from the front of [pending] the next write carries. 0 for an empty queue, else at least 1.

The body is counted as Dio sends it, `jsonEncode({'ops': ops})` in UTF-8: 10 bytes for `{"ops":[` and `]}`, each op's
`utf8.encode(jsonEncode(op)).length`, one byte per comma between ops. Ops are taken from the front while the count
stays at most `maxOps` and the body at most `maxBytes` (a body of exactly `maxBytes` goes: the daemon and Fastify
refuse only what is over). The first op goes whatever its size, so one op over the bound goes alone and its refusal is
handled as any other.

**Depends on:** none. **Effort:** high.

- [ ] **Step 1: Write the failing tests**, `group('deskWriteLength')` in `desktop/test/desk_write_test.dart`, with
  `body(ops) => utf8.encode(jsonEncode({'ops': ops})).length`:
  1. `an empty queue writes nothing`: `deskWriteLength([])` is 0.
  2. `a short queue goes in one write`: 3 `tab.rename` ops → 3.
  3. `a write carries at most 200 ops`: 250 small ops → 200; the 50 left → 50.
  4. `the body stays within the bound, counted in UTF-8 bytes`: 12 renames whose names are 40 CJK characters
     (`'漢字' * 20`), `maxBytes: 1000` → n with `body(first n) <= 1000` and `body(first n + 1) > 1000`; and a
     `maxBytes` chosen so the first n + 1 ops' JSON is within it in UTF-16 units (`String.length`) but not in bytes → n.
  5. `a body of exactly the bound goes whole`: `maxBytes: body(all 5)` → 5; `maxBytes: body(all 5) - 1` → 4.
  6. `one op over the bound goes alone`: first op 5,000 bytes, `maxBytes: 1000` → 1.
- [ ] **Step 2: Run** `cd desktop && flutter test --no-pub test/desk_write_test.dart`. Expected: FAIL to compile,
  `deskWriteLength` is not defined.
- [ ] **Step 3: Implement** the two constants and `deskWriteLength` as above.
- [ ] **Step 4: Run** the Step 2 command and `flutter test --no-pub test/desk_sync_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task D2: Desktop drops a refused write, reads the desk again and sends the rest

**Files:**
- Modify: `desktop/lib/state/app_state.dart`: `_deskFlush` (about line 20210 before #4963) and a new
  `_deskDropRefused` beside it; the notice stream beside `_deviceJoins` (about 10571) and its close in `dispose`
  (about 22480); `deskWriteMaxBytesForTest` beside `deskFlushForTest` (about 1678)
- Modify: `desktop/test/support/desk_api.dart` (#4963's fake): the hooks below, where it lacks them
- Create: `desktop/test/desk_refusal_test.dart`

**Interfaces:**
- Consumes: `deskWriteLength`, `deskWriteMaxBytes` (D1).
- Produces, on `AppNotifier`:
  - `Stream<void> get deskWriteRefusals`: broadcast, as `deviceJoins` is (with nobody listening an event is dropped);
    one event per refusal, none within a minute of the last (`clock.now()`, the time kept in memory); closed in
    `dispose`.
  - `@visibleForTesting int? deskWriteMaxBytesForTest;` the flush sizes a write by
    `deskWriteMaxBytesForTest ?? deskWriteMaxBytes`.
  - `Future<void> _deskDropRefused(List<Map<String, dynamic>> batch, int status)`, which D3 and D4 extend.
- Produces, on the fake desk API (names as #4963's fake has them where it has them): `final List<int> refusals`
  (statuses the next writes are refused with, first first: such a write records its ops in `batches` and throws
  `ApiException('refused', status: s)` without applying them); `Object? failWith` (every call throws it);
  `final List<List<Map<String, dynamic>>> batches` (every write's ops, refused or taken); `int reads` (calls of
  `desk()`); `Completer<void>? writeGate` (a write waits on it before it answers).

`_deskFlush` sends `_desk.pending.sublist(0, deskWriteLength(...))` instead of the whole queue; on success it is
today's code. In the catch, after today's `_disposed`/`_authWorkCurrent` check, an `ApiException` whose `status` is 400
or 413 goes to `await _deskDropRefused(batch, status)`, and every other error takes today's backoff path. Its "Kept,
not dropped" comment now says why 400 and 413 are not kept: the same body cannot pass (a 400 is the schema or the
daemon's body bound, a 413 the backend's). `_deskDropRefused` does the Global Constraints' order: remove `batch.length`
ops from the front of `pending`, `failures = 0`, cancel and clear `_deskRetry`, the line, the notice, `await
_deskFetch()`, `await _deskFlush()`.

**Depends on:** D1. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests** in `desktop/test/desk_refusal_test.dart`. Each: `createApp()` (from
  `swarm_state_test.dart`) with the fake, whose desk holds tab `d1` named `Hardware` by hand (`nameIsCustom`) with
  agent `b0`; `deskStartForTest()`; the log captured as `cancel_discards_worktree_test.dart`'s `_captureLog` does.
  1. For 400 and 413, `a write refused with <status> is dropped, logged by count, read again, and the next edit is
     sent`: `refusals = [status]`, `app.renameSwarm('d1', 'Secret plan')`, `pumpEventQueue()`. `pending` is empty;
     `reads` is one more than before the rename; `d1` shows `Hardware`; the `desk` warn lines are exactly
     `['write refused (<status>, 1 ops), dropped']`; no `desk` entry's message or error contains `Secret plan` or
     `d1`. Then
     `renameSwarm('d1', 'Lab')` → the fake's `d1` is `Lab`.
  2. `an edit made while a refused write is out is sent after the read`: `writeGate` set, `refusals = [400]`, rename
     `d1` (out), `newSwarm(name: 'Notes')` (queued), complete the gate. The fake's desk has `Notes` and `d1` named
     `Hardware`; the writes after the refused one carry `Notes`'s ops in the order queued.
  3. `409, 503 and a lost connection keep the write and retry it`: `refusals = [409]`, then `[503]`, then
     `failWith = DioException(requestOptions: RequestOptions(), type: DioExceptionType.connectionError)`. Each:
     `pending` keeps the rename, `reads` is unchanged, no notice, the line starts `write failed (1 ops, retry in 5s)`;
     then with nothing failing, `deskFlushForTest()` sends it. (Passes before the change: it guards today's path.)
  4. `a refusal stops the retry an earlier failure armed`, in `fakeAsync`: `refusals = [503, 400]`; rename → retry
     armed; `deskFlushForTest()` → refused; `elapse(const Duration(seconds: 70))` → no write after the refused one
     carries the rename.
  5. `250 queued edits go as a write of 200, then one of 50`: `writeGate`; one rename (out); 250 renames `n0`…`n249`;
     complete the gate → the write sizes are `[1, 200, 50]`, the renames in order.
  6. `a queue past the body bound goes in writes within it`: `deskWriteMaxBytesForTest = 600`; `writeGate`; one rename
     (out); 12 renames of 60-character names; complete → every write's `utf8.encode(jsonEncode({'ops': ops})).length`
     is at most 600, there are at least 2 after the first, all 12 arrive in order.
  7. `two refusals within a minute say so once; one after a minute says so again`: under
     `withClock(Clock(() => now))`, count `deskWriteRefusals` events; `refusals = [400, 400]`, two renames → 1 event;
     `now += 61 s`, `refusals = [400]`, a rename → 2 events.
  8. `a refusal that answers after sign-out does nothing for the next account`: `writeGate`, `refusals = [400]`,
     rename (out), `await app.logout()` (as `desktop_account_transition_test.dart` signs out), complete the gate → no
     `write refused` line, no event, `reads` unchanged.
- [ ] **Step 2: Run** `cd desktop && flutter test --no-pub test/desk_refusal_test.dart`. Expected: FAIL; 1, 2 and 4–8
  fail (the batch is kept and retried, one write of 251, no `deskWriteRefusals`); 3 passes.
- [ ] **Step 3: Implement** the flush, `_deskDropRefused`, the stream and the fake's hooks as above.
- [ ] **Step 4: Run** the Step 2 command and `flutter test --no-pub test/desk_sync_test.dart
  test/shared_tabs_desk_test.dart test/shared_tab_panes_test.dart test/desktop_account_transition_test.dart
  test/twenty_panes_test.dart test/twenty_panes_paths_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task D3: Desktop leaves out an op it saw refused until a read undoes it

**Files:**
- Modify: `desktop/lib/state/desk_sync.dart` (`DeskSyncState`, `deskRefusedMemory`)
- Modify: `desktop/lib/state/app_state.dart` (the start of `_deskFlush`; `_deskDropRefused`; `_deskApply`)
- Test: `desktop/test/desk_write_test.dart`, `desktop/test/desk_refusal_test.dart`

**Interfaces:**
- Consumes: `_deskDropRefused`, the fake's hooks (D2).
- Produces, in `desktop/lib/state/desk_sync.dart`:
  - `const int deskRefusedMemory = 50;`
  - `DeskSyncState.refused`: `final Set<String> refused = {}`, each refused op's `jsonEncode`, oldest first.
  - `bool DeskSyncState.rememberRefused(Iterable<Map<String, dynamic>> ops)`: adds each, forgets the oldest past
    `deskRefusedMemory`; true when it forgot any.
  - `bool DeskSyncState.wasRefused(Map<String, dynamic> op)`: whether an identical op (same JSON) is remembered.
  - `void DeskSyncState.keepRefused(Iterable<Map<String, dynamic>> again)`: forgets every refused op but those in
    `again`.
  - `reset()` clears `refused`.

`_deskFlush`, before it sizes a write: `if (_desk.refused.isNotEmpty) _desk.pending.removeWhere(_desk.wasRefused);`,
then returns when nothing is pending. Its comment says why: a change the read cannot undo on screen is diffed again on
the next apply, and is left out here so it is never refused twice. `_deskDropRefused`, after the refused line: when
`rememberRefused(batch)` forgot any, the `refused ops full` line. `_deskApply`, after the reconcile: keeps in
`refused` only the ops its diff of screen against the document just applied would write again, so an op the read undid
is forgotten and a person repeating it is tried again (the leader's decision B, 2026-12-10).

**Depends on:** D2. **Effort:** high.

- [ ] **Step 1: Write the failing tests.**
  - `desk_write_test.dart`, `remembers refused ops by their JSON, 50 at most, the oldest forgotten first`: 50 distinct
    ops → `rememberRefused` false, each `wasRefused`; a 51st → true, the first is no longer `wasRefused`, the other 50
    are; an equal op built anew is `wasRefused`; `reset()` forgets them all.
  - `desk_refusal_test.dart`:
    - (a) `a refused rename the read cannot undo is never sent again; a different one is`: the desk's `d1` named
      `Tab` and not by hand; `refusals = [400]`; `renameSwarm('d1', 'Mine')` → after the read the tab still shows
      `Mine`; `deskFetchForTest()` twice; exactly one write ever carried the rename to `Mine` and `pending` is empty.
      Then `renameSwarm('d1', 'Ours')` → the fake's `d1` is `Ours`.
    - (b) `the 51st refused op forgets the first, with one log line; a change the read undid is sent again`:
      `writeGate`, `refusals = [400, 400]`; rename `d1` to `hold` (out); renames `n0`…`n50` (queued); complete the
      gate → the first write is refused, the read applied, the 51 sent and refused; the
      `refused ops full (50), oldest forgotten` line appears exactly once. The read put `Hardware` back, so a rename to
      `hold` is sent, then a rename to `n1` is too (the leader's decision B, 2026-12-10).
    - (c) `a tab closed in a refused write, reopened by the read and closed again is sent`.
    - (d) `a refused rename the read cannot undo is not sent again when a read answers while a write is out`: the
      read's apply queues the rename again behind the write that is out; the apply after that write's answer still
      remembers it, since `_deskApply` diffs the screen against the desk's own tabs, not with the pending ops laid over.
- [ ] **Step 2: Run** `cd desktop && flutter test --no-pub test/desk_write_test.dart test/desk_refusal_test.dart`.
  Expected: FAIL; `desk_write_test.dart` does not compile (`rememberRefused`); in `desk_refusal_test.dart`, (a) finds
  the rename sent again on each read and (b) finds no line.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the Step 2 command and `flutter test --no-pub test/desk_sync_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task D4: A refused seed keeps its tabs on screen, outside the desk for the session

**Files:**
- Modify: `desktop/lib/state/desk_sync.dart` (`DeskSyncState.untracked`, `reset`)
- Modify: `desktop/lib/state/app_state.dart` (`_deskTracks`, about line 19943; `_deskDropRefused`)
- Test: `desktop/test/desk_refusal_test.dart`

**Interfaces:**
- Consumes: `_deskDropRefused`, the fake's hooks (D2); D3's additions to the same function and class.
- Produces: `DeskSyncState.untracked`: `final Set<String> untracked = {}`, the tab ids of a refused `seed`; `reset()`
  clears it, so they are seeded again at the next sign-in or start. `_deskTracks(swarm)` is also false for a tab whose
  id is in it: `_deskProjection`, `_deskReconcile`, `_freezeDeskLayouts`, the shared placement and `deskTabFull` all
  treat it as this window's own.

`_deskDropRefused`, before the read: the ids of the tabs of every `seed` op in the batch (each `op['tabs']` entry's
`id` string). When there are any: add them to `untracked`; take them out of `_desk.synced`, else the next diff sends a
`tab.close` for each; and remove from `pending` every op whose `id` or `tabId` is one of them (edits made while the
seed was out). Its comment names the PM's decision (issue comment 7545630939) and why: `_deskReconcile` closes tracked
tabs the desk lacks. The refusal's line and notice are D2's, one each.

**Depends on:** D3. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests** in `desktop/test/desk_refusal_test.dart`. The fixture: before the join, 25
  tabs named by hand `Work 0`…`Work 24`, each holding agent `a<i>` (`newSwarm(name:)`, `addAgentToSwarm('m', 'a<i>')`);
  the desk holds `d1` `Hardware` with `b0`; `refusals = [400]`.
  - (a) `a refused seed of 25 tabs keeps each on screen with its name and panes, and sends nothing about them`:
    `deskStartForTest()` → the first write's seed carries the 25 and is refused. The 25 tabs are on screen with their
    ids, names and panes, beside `d1`; one `write refused (400, …)` line; one `deskWriteRefusals` event. Then
    `deskFetchForTest()` → the 25 are still there. Then rename `Work 3`, add an agent to `Work 4`, close `Work 5` → no
    write after the refusal carries an op whose `id` or `tabId` is one of the 25. Then `renameSwarm('d1', 'Lab')` →
    the fake's `d1` is `Lab`.
  - (b) `an edit to a seeded tab made while the seed is out is never sent`: `writeGate`; start the join without
    awaiting it (the seed write is out); rename `Work 1` to `Edited`; complete the gate → no write carries `Work 1`'s
    id, and none carries a `tab.close`.
  - (c) `a seed refused again at the next sign-in keeps its tabs the same way`: after (a)'s refusal,
    `deskSyncForTest.reset()` (what sign-out does to the desk, `_clearAccountWorkspace`) and, with `refusals = [400]`
    and the clock moved 2 minutes (`withClock`), `deskStartForTest()` → the seed carries the 25 again and is refused;
    the 25 stay; 2 `write refused` lines and 2 events in all.
- [ ] **Step 2: Run** `cd desktop && flutter test --no-pub test/desk_refusal_test.dart`. Expected: FAIL; (a) and (c)
  find the 25 tabs closed by the read, (b) finds a rename or `tab.close` sent.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the Step 2 command and `flutter test --no-pub test/desk_sync_test.dart
  test/shared_tabs_desk_test.dart test/shared_tab_panes_test.dart test/twenty_panes_test.dart
  test/twenty_panes_paths_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task D5: The workspace says a tab change did not sync

**Files:**
- Create: `desktop/lib/widgets/desk_sync_snack_bar.dart`
- Modify: `desktop/lib/screens/swarm_screen.dart` (`initState` beside `_deviceWindowRequests`, about line 841;
  `dispose`, about 1051)
- Create: `desktop/test/desk_refusal_screen_test.dart`
- Modify: `desktop/test/elements_gallery_test.dart` (a `desk-sync` section after `hachi-tab`)
- Create: `desktop/test/goldens/elements/desk-sync-light.png`, `desktop/test/goldens/elements/desk-sync-dark.png`
- Modify: `desktop/design/desktop-design-system.md` (the Elements gallery list, about line 296; a Desk sync table
  after Hachi's, about line 805)

**Interfaces:**
- Consumes: `AppNotifier.deskWriteRefusals` and the fake's hooks (D2).
- Produces: in `desktop/lib/widgets/desk_sync_snack_bar.dart`, the one SnackBar the screen shows and the gallery draws:

  ```dart
  const deskSyncSnackBar = SnackBar(
    key: ValueKey('desk-sync-refused'),
    content: Text('A tab change did not sync.'),
  );
  ```

The screen keeps `StreamSubscription<void>? _deskRefusals`, set in `initState` to
`app.deskWriteRefusals.listen(...)`, which shows `deskSyncSnackBar` through `ScaffoldMessenger.maybeOf(context)` when
mounted, as `_showPaneActionHint` does; `dispose` cancels it. The gallery draws
`deskSyncSnackBar.withAnimation(kAlwaysCompleteAnimation)` in a `SizedBox(width: 560)`, inside a `ScaffoldMessenger`
and `Scaffold` of that size if Flutter asks for one. The design doc's gallery list gains `desk-sync` after `hachi-tab`,
and after Hachi's table:

```markdown
## Desk sync

| Element | Where | Rule |
|---|---|---|
| Not synced | the workspace's one-line snackbar (`deskSyncSnackBar`); gallery `desk-sync` | `A tab change did not sync.` when the desk refuses a tab change for good. At most once a minute, with nothing to click: the tab already shows the desk's state again. |
```

**Depends on:** D2. **Effort:** high.

- [ ] **Step 1: Write the failing test**, `desktop/test/desk_refusal_screen_test.dart`,
  `testWidgets('a refused rename says so once, the tab takes the desk\'s name back, and the next rename syncs')`:
  `createApp()` with the fake, whose desk holds `d1` `Hardware` (by hand) with agent `a0`; `deskStartForTest()`;
  `refusals = [400]`; `mount(tester, app)` (`swarm_screen_test.dart`). As a person: click the `Hardware` tab; ⇧⌘R
  (`chord(tester, LogicalKeyboardKey.keyR, shift: true)`, `swarm_interactions_test.dart`); type `Refused` into
  `Key('tab-rename-input')`; Enter; pump. Then: `A tab change did not sync.` shows once, with no button in the
  SnackBar; the tab shows `Hardware` and no `Refused`; the fake's `d1` is `Hardware`. Pump 5 s so the line goes. ⇧⌘R,
  type `Lab`, Enter, pump → the tab shows `Lab`, the fake's `d1` is `Lab`, the line does not show. End with
  `tester.pumpWidget(const SizedBox())`.
- [ ] **Step 2: Run** `cd desktop && flutter test --no-pub test/desk_refusal_screen_test.dart`. Expected: FAIL, the
  line is not found.
- [ ] **Step 3: Implement** the SnackBar, the screen's subscription, the gallery section, and the design doc lines.
  Draw the images with `flutter test --no-pub --update-goldens test/elements_gallery_test.dart` and look at both.
- [ ] **Step 4: Run** the Step 2 command and `flutter test --no-pub test/elements_gallery_test.dart
  test/swarm_interactions_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green (the green commit carries the images and the doc).

### Task M1: The phone sizes a desk write, and one test holds both copies of the bound to the route's

**Files:**
- Modify: `mobile/lib/state/desk_sync.dart` (beside `deskMaxPanes`)
- Create: `mobile/test/desk_write_test.dart`
- Create: `mobile/test/desk_write_bound_test.dart`
- Modify: `scripts/ci-plan.py` (`DEPENDS["mobile"]`, `PR_READS["mobile"]`)

**Interfaces:**
- Consumes: D1's `const int deskWriteMaxOps = …;` and `const int deskWriteMaxBytes = …;` lines in
  `desktop/lib/state/desk_sync.dart`, read as text.
- Produces, in `mobile/lib/state/desk_sync.dart`: `deskWriteMaxOps`, `deskWriteMaxBytes` and `deskWriteLength`, the
  same declarations, signatures and comments as D1's.

The bound test is one test, `a desk write is bounded as its route is, on the phone and Desktop`. It reads
`../cli/src/core/api.ts`, `../backend/src/routes/desk.ts`, `../backend/src/lib/desk.ts` and
`../desktop/lib/state/desk_sync.dart`, failing with the path when one is missing ("run from mobile/ in the monorepo"),
as `desktop/test/hub_usage_contract_test.dart` does. A value written as an integer product (`2 * 1024 * 1024`,
`2_097_152`) is read as its product. It expects: the desk ops route's body bound in `api.ts` equals
`deskWriteMaxBytes`; the desk ops route's `bodyLimit` in `routes/desk.ts` equals `deskWriteMaxBytes`; the `N` of
`ops: z.array(deskOpSchema).min(1).max(N)` in `lib/desk.ts` equals `deskWriteMaxOps`; Desktop's two constants equal the
phone's. A pattern that finds nothing fails naming what is gone. **To confirm on the base:** the form #4963 gives the
two bounds (planned: `maxBodyBytes` of 2 MiB on `account(/^\/api\/desk\/ops$/, ['POST'])` in the core's route table,
and `bodyLimit` of 2 MiB in the `/api/desk/ops` route's options). Where #4963 names a constant, the pattern reads its
definition and the Dart comments name it.

`scripts/ci-plan.py`: `DEPENDS["mobile"]` gains `"backend/src/lib/desk.ts"` and `"backend/src/routes/desk.ts"`;
`PR_READS["mobile"]` gains those two, `"cli/src/core/api.ts"` and `"desktop/lib/state/desk_sync.dart"`, with a comment:
the bound test reads the route's bounds and Desktop's copy.

**Depends on:** D1. **Effort:** high.

- [ ] **Step 1: Write the failing tests:** `mobile/test/desk_write_test.dart` with D1's six cases for the phone's copy;
  `mobile/test/desk_write_bound_test.dart` as above.
- [ ] **Step 2: Run** `cd mobile && env -u TMUX flutter test --no-pub test/desk_write_test.dart
  test/desk_write_bound_test.dart`. Expected: FAIL to compile, `deskWriteLength` is not defined. Run
  `cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -c 'import unittest, test_ci_plan; unittest.main(module="test_ci_plan", argv=["scan", "-v", *test_ci_plan.FullCheckoutTests.NAMES])'`.
  Expected: FAIL, the new reads are undeclared.
- [ ] **Step 3: Implement** the phone's constants and `deskWriteLength`, and the `ci-plan.py` entries.
- [ ] **Step 4: Run** both Step 2 commands and `python3 -m unittest discover -s scripts/tests -p 'test_ci_plan.py'`.
  Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task M2: The phone drops a refused write, reads the desk again and sends the rest

**Files:**
- Modify: `mobile/lib/state/phone_desk.dart` (the constructor, `_flush` about line 429, a new `_dropRefused` beside it,
  `renameTab`'s comment about 343)
- Test: `mobile/test/phone_desk_test.dart`

**Interfaces:**
- Consumes: `deskWriteLength`, `deskWriteMaxBytes` (M1).
- Produces: `PhoneDesk({required read, required write, required onChanged, this.onRefused, this.pollInterval = const Duration(seconds: 15), this.writeMaxBytes = deskWriteMaxBytes, this.now = DateTime.now})`:
  - `final VoidCallback? onRefused`: a write refused for good was dropped; called at most once a minute by `now()`.
  - `final int writeMaxBytes`: the body bound writes are sized by.
  - `final DateTime Function() now`.
- Produces, on the test's `_Backend`: `final List<int> refusals` (as D2's fake), `final List<List<Map<String, dynamic>>> batches`,
  `Completer<void>? writeGate`.

The same change as D2 on the phone: writes of `deskWriteLength(pending, maxBytes: writeMaxBytes)`; in the catch, after
today's `_disposed`/`_generation` check, an `ApiException` (`mobile/lib/api/api_client.dart`) of 400 or 413 goes to
`_dropRefused(batch, status)` in the Global Constraints' order, its read `_read(first: false)`; other errors keep
today's path. `renameTab`'s comment: a name the backend refuses would be refused with every op in its write.

**Depends on:** M1. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests** in `mobile/test/phone_desk_test.dart`, the log captured with an `AppLog` that
  records lines, as `mobile/test/core/swarm_leftovers_test.dart`'s `_Log` does:
  1. For 400 and 413, `a write refused with <status> is dropped, logged by count, read again, and the next write is
     sent`: join; `refusals = [status]`; `renameTab('t1', 'Secret plan')` → `t1` shows `Desktop`; `reads` one more;
     the line exact; no `desk` line contains `Secret plan` or `t1`; `renameTab('t1', 'Lab')` → the backend's `t1` is
     `Lab`.
  2. `a write made while a refused one is out is sent after the read`: `writeGate`; rename (out, refused);
     `addToTab('t2', (machineId: 'm', agentId: 'z'))` (queued); complete → the backend's `t2` holds `z`.
  3. `409, 503 and no network keep the write and retry it`: `refusals = [409]`, `[503]`, then `offline` → the rename
     stays on screen, `reads` unchanged, `onRefused` not called; with nothing failing, the next write carries it.
  4. `250 queued writes go as one of 200, then one of 50`: `writeGate`; one rename (out); 250 renames; complete →
     write sizes `[1, 200, 50]`.
  5. `a queue past the body bound goes in writes within it`: `deskOver(backend, writeMaxBytes: 600)`; as D2 (6).
  6. `two refusals within a minute say so once; one after a minute says so again`: `now: () => at`, as D2 (7).
  7. `a refusal that answers after a sign-out does nothing`: `writeGate`; rename (out); `desk.reset()`;
     `refusals = [400]`; complete → `onRefused` not called, `reads` unchanged, no `write refused` line.
- [ ] **Step 2: Run** `cd mobile && env -u TMUX flutter test --no-pub test/phone_desk_test.dart`. Expected: FAIL; 1, 2
  and 4–7 fail; 3 passes.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the Step 2 command and `env -u TMUX flutter test --no-pub test/desk_writes_test.dart
  test/find_tab_actions_test.dart test/desk_groups_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

### Task M3: The phone says a tab change did not sync

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (the `PhoneDesk` it makes, about line 655; a field beside it)
- Modify: `mobile/lib/phone/phone_shell.dart` (`initState`, `dispose`)
- Modify: `mobile/test/desk_fixture.dart` (`DeskApi.refusals`, as D2's fake)
- Create: `mobile/test/phone/phone_shell_desk_refusal_test.dart`

**Interfaces:**
- Consumes: `PhoneDesk.onRefused` (M2).
- Produces: `VoidCallback? onDeskWriteRefused` on the phone's `AppNotifier`, "set by the phone shell", as
  `onBrowserOpen` is; the `PhoneDesk` is made with `onRefused: () => onDeskWriteRefused?.call()`, read lazily so a
  shell set later is called. `PhoneShell` sets it in `initState` to a method that shows
  `const SnackBar(content: Text('A tab change did not sync.'))` through `ScaffoldMessenger.maybeOf(context)`, as its
  `BrowserHandoff` line does, and clears it in `dispose` when it is still its own.

Which screen (the spec left it here): the phone shell, the signed-in root that holds `AgentHome` and Find, the screens
that show the tabs; its messenger shows the line over whichever of them is up.

**Depends on:** M2. **Effort:** high.

- [ ] **Step 1: Write the failing test**,
  `testWidgets('a refused tab change shows one line with nothing to click, and the tab keeps the desk\'s name')`:
  `deskApp(PagerConn(), opensTerminals: false, tabs: [deskTab('t1', 'Desktop', ['a'])])`;
  `deskApiOf(app).refusals.add(400)`; pump `MaterialApp(home: PhoneShell(notifier: app))`;
  `app.renameDeskTab('t1', 'Deep work')`; pump → `A tab change did not sync.` shows once, no `SnackBarAction`;
  `app.deskTabs.single.name` is `Desktop`. Unmount and pump 30 s. If `PhoneShell` needs more of an app than `deskApp`
  gives, build it as `test/phone/phone_shell_terminal_back_test.dart` does, set its `api` to a `DeskApi` and
  `syncDesk(app)`.
- [ ] **Step 2: Run** `cd mobile && env -u TMUX flutter test --no-pub test/phone/phone_shell_desk_refusal_test.dart`.
  Expected: FAIL, the line is not found.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the Step 2 command and `env -u TMUX flutter test --no-pub
  test/phone/phone_shell_terminal_back_test.dart test/phone/phone_shell_device_notice_test.dart
  test/find_tab_actions_test.dart`. Expected: PASS.
- [ ] **Step 5: Commit** red, then green.

---

## Verification

### Security reviews of the merge planner (phase 4)

M1 edits `scripts/ci-plan.py`, and `make merge-pr` runs the PR's own copy of it, so the PM merges this PR only with
two fresh, independent security reviews of that change (validation-and-release.md, "Reuse after update-branch"; as
#4955 had). Phase 4 dispatches them at `xhigh`, `P4 review ci-plan-security#1` and `#2`, each a reviewer that wrote
none of the branch and does not see the other's findings. Their findings and verdicts go in the PR body (the leader,
issue comment 7546149157).

### Local gates

`python3 scripts/local-checks.py --list` with every path above prints `{}` (checked at `c46771361`): no gate covers
them (no `cli/src/core/`, no macOS-specific Desktop code). The tester still runs `python3 scripts/local-checks.py
--run` from the clean worktree on the final head and pastes its block.

### PR CI

Expected from the paths: `desktop-tests` (`desktop/`), `mobile-checks` (`mobile/`), `process-checks`
(`scripts/ci-plan.py`) and `cross-read-scan`. The PR's plan job is the authority.

### What PR CI does not run

- Desktop tests on macOS: none, no macOS-specific code; D5's click-through runs on the Linux shards.
- The cross-read scan's full-checkout tests: run locally in M1 too.
- The CLI gates, CLI end to end, Codex hook trust, guest, VS Code, Harness Device, TUI and OS rows: none, no file in
  their areas changes.

### End-to-end checks

All on the Mac, isolated per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing): never
port 18473, never `~/.harness`, the stack's fixture identity only (no real account, no production). Each check's
processes are ended by their own pid, each folder removed by its exact path. No workflow runs these on GitHub.

**E1. The statuses a refusal comes with, through the daemon, on the head.** Build this head's `backend/` and `cli/`
(`npm ci` or clones). Start the disposable stack `cd cli && HARNESS_STACK_E2E=1 node --import tsx
scripts/local-stack-peer.ts` in the background with stdin held open, and read `localPort` from its ready line; the
stack daemon's `harness status` shows the local backend and the fixture account. `POST /api/desk/ops` through the
daemon's door with the local credential and `x-adapter-local: 1`, as Desktop sends it: (a) 200 small ops within the
bound → HTTP 200; (b) 201 ops → 400; (c) a seed of 25 tabs → 400; (d) a body of valid JSON over 2 MiB (a padding
field) → 400 or 413. Paste each status line: these are the answers the clients now treat as permanent. If the stack never reports ready (#4963 found its wait for `connected` may not
end), report E1 not run.

**E2. Desktop joins with 25 tabs (best effort).** A debug Desktop of this head built with
`--dart-define=HARNESS_DAEMON_PORT=<localPort>`, run with `HOME` and `CFFIXED_USER_HOME` set to a fresh folder, on
E1's stack with its daemon signed out (`harness logout` with the stack's environment). Make 25 tabs, each holding a
`terminal` harness. Sign the daemon in again with the fixture identity: the window joins and its seed is refused.
Expect: `A tab change did not sync.` once, nothing to click; all 25 tabs with their names and harnesses; the app log
has `write refused (400, …), dropped` and no tab name; `GET /api/desk` through the daemon lists none of the 25; a new
tab made now is listed. Quit and start the app again: the 25 are seeded again and refused again, with one line and one
snackbar. Screenshots. If the stack cannot sign its daemon out and in, or the app replaces the stack's daemon (its pid
changes) or asks for a real sign-in, stop and report E2 not run: D4's tests and D5's click-through are the gate.

**Phone:** no device check. The phone has no run against an isolated backend (`mobile/README.md`: app interaction
uses only the offline sample and the simulator), and its writes are a person's single edits; M2's tests and M3's
widget test are the gate.

**Windows and Linux:** none by hand. The change has no platform branch; PR CI runs the Desktop suite on Linux.

## Open questions

None.
