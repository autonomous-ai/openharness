# Shared tabs on the phone (#5592) Implementation Plan

> **For agentic workers:** execute with docs/joining/phases.md phase 3, task by task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** a tab another account shared shows on the phone as on the desktop: its chip in Find, its group in Home, its
agents opening through one of the account's own computers, with exactly the controls the Desktop gives each grant.

**Architecture:** the phone reads `/api/harness-shares` as the desktop does (same cadence), keeps each shared machine
in memory beside, never inside, its own machines (`machineStates` stays the account's own), and builds its agents
from the grants. A shared agent's terminal goes the Desktop's native way: through one of the account's own daemons,
whose Share relay (`cli/src/sharing/relay.ts`) holds the observer socket to the owner and carries both watching and
typing. The phone reaches that daemon as it reaches its own agents (`/api/web-ws`, end-to-end sealed), on one
connection per open shared pane, bound to the share by one new frame. On the daemon, the binding is a sharing
component class run by the gateway process; nothing in `cli/src/core/`, no backend change, no Dart port of the relay.

**Tech Stack:** Flutter/Dart (`mobile/`), TypeScript (`cli/src/sharing/`, `cli/src/gateway/`).

**Spec:** `docs/plans/2026-12-17-shared-tabs-phone-design.md` (its Decisions and Constraints are binding). Red test:
`mobile/test/shared_tab_test.dart` at fffaad1c2f.

## Global Constraints

- Nothing in `cli/src/core/`, and no file listed in `cli/src/architecture.coreFiles.txt` changes (`localWsServer.ts`,
  `backendSocket.ts`, `lib/relayFrames.ts` included). No change to grants enforcement (`cli/src/sharing/relay.ts`,
  `owner.ts`, `guestStreams.ts`, `input.ts`, `backend/src/lib/observerWs.ts`). A needed one: stop and ask on #5592.
- No backend change. The phone's frames ride `/api/web-ws` as today: `machine_select` with the existing
  `relayIsolation` and `offline: 'refuse'` (`backend/src/lib/webWs.ts:599-600`), terminal frames the backend already
  takes, and two new frame types the backend forwards untouched (`webWs.ts` forwards any type outside the `__`,
  `terminal_`, `p2p_` and browser namespaces; `adapterWs.ts:595` sends any targeted frame back).
- One path, the Desktop native's: watching and typing both go through an own daemon's Share relay. The phone never
  dials `/api/observer-ws`, never dials another account's machine (`machine_select` of the owner's machine), and never
  sends a guest any RPC: no `agent_close`, rename, fork, model, delete, git or transcript read.
- New frames, and only these: up `shared_window_open {requestId, machineId, shareId}`; down
  `shared_window_open_result {requestId, readOnly}` or `{requestId, error}`, and `shared_window_closed {code}`.
  Codes: `NOT_ALLOWED`, `BUSY`, `SHARING_ENDED`, `ACCESS_REMOVED`, `OWNER_OFFLINE`, `SHARE_UNAVAILABLE`; an older daemon
  answers `UNSUPPORTED` (`cli/src/backendSocket.ts:1427-1429`).
- Controls: exactly the spec's table "What another account's agent offers", row by row, with the Desktop's labels.
- Memory only: share rows, the owner's machine, its agents, observed screens. Never
  `mobile/lib/core/machine_cache.dart`, `KeptScreenStore` or any other disk store with another account's names or
  screens. Ids may go to the phone's state file (Decision 5). Cleared at sign-out.
- Copy, the desktop's words: `View only`, `Waiting for the owner to reconnect.`, `Sharing ended`, `Access removed`.
  The no-computer cover's words: Open question 1.
- Another account's strings (machine name, owner name, agent name) pass through `plainSharedText` before they are kept.
- Logs: never a share id, token, name or terminal content; a machine id cut to 8 characters, as `WsConn` logs it. The
  daemon's lines are fixed words and codes (`[sharing] remote_window_…`), as `guestStreams.ts` `ShareMeasure`.
- #5593 lands first. Tasks marked **after #5593** start only once it is on `main` and the branch is rebased; read the
  named lines again after the rebase. The other tasks keep out of `desk_groups.dart`, `desk_tab_filter_bar.dart`,
  `phone_search_results.dart`, `agent_home.dart`, `phone_desk.dart` and `last_opened_agent.dart`.
- Tests: red first at the layer the behavior lives; fake clocks and fake async, no fixed sleeps. Flutter on Mac Studio
  with `HARNESS_TEST_WORKERS=4`, from `mobile/` (`env -u TMUX flutter test …`); CLI from `cli/` (`npx vitest run …`).
- Every commit ends with `Harness-Agent: Builder10 (builder, Claude Code, tab openharness-01)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Platforms: the phone on iOS and Android; the carrying daemon on macOS, Linux and Windows (no platform code: the
  gateway's frame path is the same on each).

## Bounds

| Bound | Limit | Enforced in |
|---|---|---|
| Shares read | ≤ 1 per 15 min, at once on a `harness_shares` push; retry 1, 2, 5 min | Task 1 (`ApiClient`) |
| Share rows kept | ≤ 1,000 grants (the server's `take`) | Task 1 |
| Shared windows a phone holds | 1 per attached shared pane, ≤ 4 (`sharedWindowsMax`); a shared agent is never warmed | Task 7 |
| Share windows one daemon carries for remote apps | 1 per connection, ≤ 16 (`REMOTE_WINDOWS_MAX`) | Task 3 |
| E2EE sessions one daemon holds | 64, every remote app together (`cli/src/lib/e2ee/manager.ts:93`), unchanged | — |
| Open's answer | 15 s, then the next computer | Task 5 |
| Computers tried | the account's own online computers, each once a round; none left: wait for the machine list | Task 5 |
| Reopen while the owner is away | 1 s doubling to 30 s on the same connection; none while the app is in a pocket | Task 5 |
| Input: frame, pieces, pace, queue | 512 KiB, 32,832-byte pieces, 60 messages/s, 256 waiting: the carrying daemon's relay, unchanged (`relay.ts:51-59`, `input.ts:13-24`) | — |
| Share list read by the carrying daemon | kept 60 s for every window (`relay.ts:36`), unchanged | — |
| Harnesses per tab / members / panes per desk tab / observers per harness | 32 / 8 / 20 / 100 (unchanged, server and daemon) | — |

## Review Focus

1. A phone whose first computer is a machine another account shares with it, or a team computer: the daemon there
   answers `NOT_ALLOWED` (or its list lacks the share and says `SHARING_ENDED`). Expected: the phone never offers such a
   computer, and a `NOT_ALLOWED` moves on to the next; it never reads a computer's refusal as the share ending (Tasks
   3, 5).
2. The carrying computer goes to sleep mid-stream: its select is refused `MACHINE_OFFLINE` and `WsConn` would redial it
   forever. Expected: the window moves to the next online computer, or says no computer is on (Task 5).
3. A `write` grant the carrying daemon answers `readOnly: true` (an owner from before #5035), and a grant switched to
   read mid-stream (`WRITE_REMOVED`): the phone turns read at once and types nothing more (Tasks 5, 7).
4. Another account's names with control or bidi characters, or 160 characters long: one plain line everywhere they show
   (Task 1, Task 8).
5. The owner revokes or lets the share expire while its agent is on screen: `Sharing ended`, no reopen loop, and the
   agent leaves Find at the next read (Tasks 5, 7).

---

### Task 1: The phone reads `/api/harness-shares` into memory, as the desktop does

**Running now in its own worktree; unchanged by the answers.**

**Effort:** xhigh (data from another account). **Depends on:** none.

**Files:**
- Create: `mobile/lib/core/shared_text.dart` (port of `plainSharedText`, `desktop/lib/agent_messages/shared_tab_placement.dart:81-93`)
- Modify: `mobile/lib/core/models.dart` (`SharedHarness`; `Machine` gains `ownerName`, `shares`)
- Modify: `mobile/lib/api/api_client.dart` (`harnessShares()` and its cadence, from `desktop/lib/api/api_client.dart:700-830`)
- Modify: `mobile/test/viewer_app_fixture.dart` (`FakeApi.onShares`, `sharesFetches`)
- Test: `mobile/test/api/harness_shares_test.dart`

**Interfaces:**
- Produces: `String plainSharedText(String text)`.
- Produces: `class SharedHarness { final String id, agentId, name; final String? engine; final DateTime expiresAt;
  final String? ownerPublicKey; final String permission; bool get canWrite; static SharedHarness? fromJson(Object? raw) }`
  (null for a malformed row; anything but `'write'` is `'read'`).
- Produces: `Machine.ownerName` (`String?`), `Machine.shares` (`List<SharedHarness>`, default `const []`), kept by `copyWith`.
- Produces on `ApiClient`: `Future<List<Machine>> harnessShares()`, `void sharesChanged()`, `void resetAccountCache()`,
  `static const sharesReadInterval = Duration(minutes: 15)`, `static const sharesRetryDelays = [1, 2, 5 min]`,
  constructor param `DateTime Function()? clock`.
- Produces on `FakeApi`: `Future<List<Machine>> Function() onShares = () async => const []`, `int sharesFetches`.

- [ ] **Step 1: Write the failing tests** (real `ApiClient` over an in-process `HttpClientAdapter`, as `shared_tab_test.dart`'s `_Backend`, counting GETs; fake clock)

```dart
test('reads each row: machine, owner and grants, names made plain', () async {
  // row: name '‮Ann\nMac', ownerName 'Ann​', one write grant, one grant with no permission
  final [m] = await api.harnessShares();
  expect((m.machineId, m.shared, m.name, m.ownerName), ('om', true, 'Ann Mac', 'Ann'));
  expect([for (final s in m.shares) (s.agentId, s.permission)], [('x', 'write'), ('y', 'read')]);
});
test('a malformed grant is skipped, the rest kept', ...);           // no id: 1 of 2 kept
test('reads at most once in 15 minutes unless a push says the shares changed', () async {
  await api.harnessShares(); await api.harnessShares();
  expect(gets('/api/harness-shares'), 1);
  api.sharesChanged(); await api.harnessShares();
  expect(gets('/api/harness-shares'), 2);
  clock = clock.add(const Duration(minutes: 15)); await api.harnessShares();
  expect(gets('/api/harness-shares'), 3);
});
test('a failed read keeps the last answer and waits 1, 2, then 5 minutes', ...);
test('a failure before any answer throws', ...);
test('404 reads as no shares', ...);                                  // []
test('a read in flight across resetAccountCache is dropped', ...);   // throws StateError; next call GETs again
test('keeps at most 1,000 grants', ...);                              // 1,200 served → 1,000 kept
```

- [ ] **Step 2: Run them, expect failure**

Run: `cd mobile && env -u TMUX flutter test test/api/harness_shares_test.dart`
Expected: FAIL, `harnessShares` / `SharedHarness` not defined.

- [ ] **Step 3: Implement** `plainSharedText`, `SharedHarness`, the `Machine` fields (`Machine.fromJson` reads `ownerName`
  and `shares`; on a `shared` row it passes `name`, `ownerName` and each grant's `name` through `plainSharedText`), and
  `harnessShares()` with the desktop's `_sharesDue` / `_requireAccount` rules. Unauthorized errors rethrow.
  `FakeApi` overrides `harnessShares()` to count and call `onShares` (no network in any existing test).

- [ ] **Step 4: Run them, expect pass;** then `flutter analyze` (0 issues outside `third_party/xterm`).

- [ ] **Step 5: Commit** `feat(mobile): read harness shares into memory, as the desktop does (#5592)`

---

### Task 2: Shared machines in the app's memory; the red test goes green

**Effort:** xhigh (data, and the never-dialled rule). **Depends on:** Task 1.

**Files:**
- Modify: `mobile/lib/state/app_state.dart`: `stateOf` (1631), `_invalidateAuthWork` (638-649), `refreshMachines` /
  `_refreshMachines` (2972-3105), `_conn` (4718), `_handleEvent` `machines_changed` (11113), sign-out (2470-2516),
  `_attachSession` (10428, returns early for a shared machine until Task 7), `warmAgentPane` (10226)
- Modify: `mobile/lib/phone/agent_index.dart` (84, 125, 293: iterate `listedMachines`)
- Modify: `mobile/lib/phone/phone_status.dart` (`phoneMachineStatusOf`: a shared machine is `offline` or `ready`)
- Modify: `mobile/lib/phone/phone_search_catalog.dart` (54-67: the memo also reads `sharedMachines` and their states)
- Test: `mobile/test/shared_tab_test.dart` (the red test, unchanged), `mobile/test/shared_machines_test.dart`

`agent_index.dart` and `phone_search_catalog.dart` are not named by #5593's spec; if its plan touches them, rebase first.

**Interfaces:**
- Consumes: Task 1's `ApiClient.harnessShares()`, `sharesChanged()`, `resetAccountCache()`, `Machine.shares`.
- Produces on `AppNotifier`: `List<Machine> sharedMachines` (memory only), `List<Machine> get listedMachines`
  (own, then shared), `bool isSharedMachine(String machineId)`, `bool get sharesSettled` (the first shares read of this
  sign-in finished, answered or failed), `MachineState? stateOf(id)` now answering own, then shared.
- A shared `MachineState`: agents `Agent(id: g.agentId, name: g.name, engine: g.engine, terminalAvailable: true)` in
  grant order; `agentLoadStatus = loaded`, `needsLink = false`, `nodeOnline = status == 'running'`,
  `terminalCapabilityAvailable = true`, `terminalNoTakeoverAvailable = true` (desktop `app_state.dart:9869-9891`).
- `_conn(id)` throws `StateError` for a shared machine: a programming error the tests catch, never a dial.
- Another account's machine stays out of Settings ▸ Computers, Profile and New's chooser (Decision 8): those read
  `machineStates`, which never holds it.

- [ ] **Step 1: Write the failing tests** (`viewerApp()` rig; shares from `FakeApi.onShares`)

```dart
test('another account\'s machine is never dialled and never cached', () async {
  // own 'm', shared 'om' with grant x; machineCache over MemorySnapshotStore
  expect(rig.conns.keys, isNot(contains('om')));
  expect(await savedCacheMachineIds(), ['m']);
});
test('a shared machine the owner put to sleep lists no agents', ...);  // status 'offline' → agentIndex lacks om/x,
                                                                        // deskGroups 'Launch' empty, tab still there
test('a share taken back leaves at the next read', ...);               // second read without 'om' → stateOf('om') null
test('a shared row naming one of the account\'s own machines is ignored', ...);
test('another account\'s machine is in no computer list', ...);       // Settings ▸ Computers, Profile, New's chooser
test('a harness_shares push reads the shares again; another push does not', () async {
  await push(rig, 'm', 'machines_changed', {'reason': 'harness_shares'});
  expect(sharesGets, 2);                                                // real ApiClient over an adapter, fake clock
  await push(rig, 'm', 'machines_changed', {'reason': 'machines'});
  expect(sharesGets, 2);
});
test('sign-out forgets shared machines; a read answering after it changes nothing', ...);
test('a slow shares read never holds back the account\'s own machines', ...);  // shares Completer never completes:
                                                                               // 'm' agents listed, machinesAnswered
test('sharesSettled: false until the first read ends, true after an answer or a failure', ...);
```

- [ ] **Step 2: Run them and the red test, expect failure**

Run: `cd mobile && env -u TMUX flutter test test/shared_tab_test.dart test/shared_machines_test.dart`
Expected: FAIL, the red test's `Actual: ['Launch: ']`.

- [ ] **Step 3: Implement.** `refreshMachines` starts the shares read beside `/api/machines` (one read at a time,
  joined), never awaiting it before the own list lands; it applies the answer only while `_authWorkCurrent(revision)`.
  `_invalidateAuthWork` calls `api.resetAccountCache()`; sign-out clears `sharedMachines` and the shared states.
  `machines_changed` with `reason: 'harness_shares'` calls `api.sharesChanged()` before the re-read. `warmAgentPane`
  returns for a shared machine.

- [ ] **Step 4: Run them, expect pass**, then the whole suite: `env -u TMUX flutter test --concurrency 4` (no existing
  test may change behavior: `FakeApi` serves no shares).

- [ ] **Step 5: Commit** `feat(mobile): another account's shared machines and agents, in memory only (#5592)`

---

### Task 3: The sharing component carries a share window for one of the account's own remote apps

**Effort:** xhigh (security: another account's terminal, and who may open it). **Depends on:** none.

The Desktop's native window binds its local socket to a share with `machine_select {machineId, shareId}`
(`cli/src/localWsServer.ts:395-408`), and the core hands it to the gateway's Share relay (`core/api.ts:2122`,
`core/gatewayLink.ts:373`, `gateway/gatewayProcess.ts:140`, `gateway/share.ts:18-29`, `sharing/relay.ts:89`). A
remote app's frames reach the gateway first, sealed (`gateway/gateway.ts:597-707`), so this class binds a remote
connection to the same `acquire`, in the gateway's process, and the core never hears that connection's frames.

**Files:**
- Create: `cli/src/sharing/remoteWindows.ts`
- Test: `cli/src/sharing/remoteWindows.spec.ts`

**Interfaces:**
- Consumes: `WindowRelaySink`, `WindowRelaySession`, `WindowRelay['acquireShare']` (types, `cli/src/core/api.ts:2102-2123`);
  `SHARE_CODES` (`sharing/relay.ts:28`); `RelayConnectError` (`lib/relayFrames.ts:61`); `decodeTerminalLocal`,
  `TerminalBinaryClear` (`lib/terminalBinary.ts`).
- Produces:
  ```ts
  export const SHARED_WINDOW_OPEN = 'shared_window_open'
  export const SHARED_WINDOW_CLOSED = 'shared_window_closed'
  export const REMOTE_WINDOWS_MAX = 16
  export type RemoteWindowCode = 'NOT_ALLOWED' | 'BUSY' | 'SHARING_ENDED' | 'ACCESS_REMOVED' | 'OWNER_OFFLINE' | 'SHARE_UNAVAILABLE'
  export type RemoteWindowMeasure = 'remote_window_opened' | `remote_window_refused ${RemoteWindowCode}`
    | `remote_window_closed ${RemoteWindowCode}`
  export interface RemoteAsker { accountOwner: boolean; transport: 'relay' | 'p2p' }
  export interface RemoteWindowsDeps {
    acquire: NonNullable<WindowRelay['acquireShare']>
    toClient(connId: string, type: string, payload: Record<string, unknown>): void
    binaryToClient(connId: string, clear: TerminalBinaryClear): void
    measure(word: RemoteWindowMeasure): void
  }
  export class RemoteShareWindows {
    constructor(deps: RemoteWindowsDeps)
    holds(connId: string): boolean
    frame(connId: string, frame: Record<string, unknown>, asker: RemoteAsker): Promise<void>
    binary(connId: string, clear: TerminalBinaryClear): Promise<void>
    drop(connId: string): void
    close(): void
  }
  ```
- Rules:
  - `shared_window_open {requestId, machineId, shareId}`, each a string of 1 to 128 characters, else `NOT_ALLOWED`.
    Refused `NOT_ALLOWED` unless `asker.accountOwner && asker.transport === 'relay'`: a guest of this machine, a
    device, a machine shared with this account, or a P2P frame never opens one, and `acquire` is not called.
    `BUSY` while this connection has a window open or opening, or `REMOTE_WINDOWS_MAX` are open on the daemon.
  - Opened: `shared_window_open_result {requestId, readOnly}`, `readOnly` from the relay's own `connected` frame
    (`relay.ts:140`), which is not passed on. Refused: `{requestId, error}`, the error a `RelayConnectError`'s message
    when it is in `SHARE_CODES`, else `SHARE_UNAVAILABLE` (never another program's words).
  - From its first `shared_window_open`, whatever the answer, `holds(connId)` is true until `drop(connId)`: each of its
    frames goes to its open window (`session.send`), or nowhere while none is open. None reaches anything else.
  - The window's frames go to `toClient` as they are (the relay already keeps its local-only types back,
    `relay.ts:204`); its output goes to `binaryToClient` once `decodeTerminalLocal` reads it, else nowhere.
  - The relay's `onClosed(code, reason)`: `shared_window_closed {code}` with `reason` if in `SHARE_CODES`, else
    `SHARE_UNAVAILABLE`; the connection may open again.
  - A window that opens after `drop` of its connection is detached at once (as `localWsServer.ts:401`).
  - `measure` gets each open, refusal and close by its fixed word and code only.

- [ ] **Step 1: Write the failing tests** (fake `acquire` returning a spied `WindowRelaySession`)

```ts
it('opens the share the account\'s own app asks for, and says whether it may type', async () => {
  acquire.mockImplementation(async (_m, _s, sink) => { sink.sendFrame({ type: 'connected', payload: { readOnly: false } }); return session })
  await windows.frame('c1', open('r1', 'om', 'g1'), owner)
  expect(acquire).toHaveBeenCalledWith('om', 'g1', expect.anything(), expect.any(Function))
  expect(told).toEqual([['c1', 'shared_window_open_result', { requestId: 'r1', readOnly: false }]])
})
it('refuses a guest, a device or a shared machine\'s app, and a P2P frame: NOT_ALLOWED, nothing dialled', ...)
it('a connection that asked once reaches nothing but its window, even refused', ...)   // holds('c1') after NOT_ALLOWED
it('frames and keystrokes go to the window; its frames and output come back to that connection alone', ...)
it('says why it could not open by a code alone', ...)  // RelayConnectError('SHARING_ENDED', 4403) → SHARING_ENDED;
                                                      // Error('private words') → SHARE_UNAVAILABLE, words nowhere
it('the owner going away closes it with OWNER_OFFLINE, and the connection may open it again', ...)
it('one window a connection, 16 a daemon: BUSY past them', ...)
it('a window that opens after its connection left is let go at once', ...)
it('drop and close detach every window', ...)
it('measures name no share, machine or connection', ...)
```

- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/sharing/remoteWindows.spec.ts` (no module).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass**, then the gate: `npm run test:sharing` (100% lines, branches, functions, statements
  over `src/sharing/**`).
- [ ] **Step 5: Commit** `feat(sharing): carry a share window for one of the account's own remote apps (#5592)`

---

### Task 4: The gateway hands a remote share window to Share, never to the core

**Effort:** xhigh (security on the relay's trust edge). **Depends on:** Task 3.

**Files:**
- Modify: `cli/src/gateway/gateway.ts`: a `serveShareWindows` method; `dispatchDown` (after the role, 676, before P2P
  signals, 678); `enqueueTerminalBinary` (577-592, before `core.binary`); `__client_disconnected` (744);
  `onSessionDropped` (226); `linkGone` (263)
- Modify: `cli/src/gateway/start.ts` (after the Share relay, 280-290: `gateway.serveShareWindows(shareWindows(shareRelay))`)
- Modify: `cli/src/testing/relaySocket.ts` (export `pairedClient`, moved from `gateway/gateway.spec.ts:84-105`)
- Modify: `cli/src/gateway/gateway.spec.ts` (imports the moved helper)
- Test: `cli/src/gateway/remoteShare.spec.ts`

**Interfaces:**
- Consumes: Task 3's `RemoteShareWindows`, `SHARED_WINDOW_OPEN`; `shareWindows` (`gateway/share.ts:18`).
- Produces: `RelayGateway.serveShareWindows(acquire: NonNullable<WindowRelay['acquireShare']>): void`, building a
  `RemoteShareWindows` whose `toClient` seals with `e2ee.wrapTarget` and sends `{t: 'up', targetConnId, webEligible:
  true, commanderEligible: false}` by `link.sendBestEffort`, whose `binaryToClient` seals with `wrapTerminalBinary` and
  sends `encodeTerminalHop(up, …)` by `link.sendBinary` (never P2P), and whose `measure` logs `[sharing] <word>`.
- The asker: `accountOwner` as the session's registration computes it (`gateway.ts:217-221`: a `web` session whose
  paired peer is not `shared`), and the frame's transport.
- Routing: in `dispatchDown`, a frame of type `SHARED_WINDOW_OPEN`, or any frame of a connection `holds` names, goes to
  `remoteWindows.frame` and returns. In `enqueueTerminalBinary`, bytes of such a connection go to
  `remoteWindows.binary`. `__client_disconnected` and `onSessionDropped` call `drop(connId)`; `linkGone` calls `close()`.
  With no `serveShareWindows`, nothing changes: an open reaches the core, which answers `UNSUPPORTED`.

- [ ] **Step 1: Write the failing tests** (real keys: `relaySocket`, `pairedClient`; `ws` mocked as `relay.spec.ts:5-17`
  does; the real `HarnessShareRelay` over a fake share list and the owner's end from `sharing/crypto.ts`
  `ownerHandshake`; `socket.fromGateway.frame` and `.binary` spied)

```ts
it('the account\'s phone watches and types through this daemon\'s Share relay; the core hears none of it', async () => {
  const phone = await pairedClient(socket, 'phone-1')
  await dispatchDown(socket, phone.seal('shared_window_open', { requestId: 'r', machineId: 'om', shareId: 'g1' }), 'phone-1')
  await ownerWelcomes({ input: true })                                   // a write grant
  expect(phone.open(lastTo('phone-1', 'shared_window_open_result'))).toEqual({ requestId: 'r', readOnly: false })
  await dispatchDown(socket, phone.seal('terminal_open', { requestId: 't', agentId: 'x', takeover: true, cols: 80, rows: 24, protocolVersion: 3 }), 'phone-1')
  gatewayOf(socket)['enqueueTerminalBinary']('phone-1', phone.sealBinary(keys('ok')))
  expect(ownerOpened()).toEqual([['observer_input', 'terminal_open'], ['observer_input', 'binary']])
  expect(core.frame).not.toHaveBeenCalledWith('phone-1', expect.anything(), expect.anything(), expect.anything())
  expect(core.binary).not.toHaveBeenCalled()
})
it('a read share: the phone\'s keystroke and take reach no owner; it is told VIEW_ONLY', ...)
it('a guest of this machine, a device and a shared machine\'s app are refused NOT_ALLOWED; nothing is dialled', ...)
it('the phone leaving, its session dropped, or the link down closes the owner socket', ...)
it('an app that opens no share window still reaches the core as before', ...)
it('without Share windows served, an open reaches the core, which answers UNSUPPORTED', ...)
```

- [ ] **Step 2: Run, expect failure:** `cd cli && npx vitest run src/gateway/remoteShare.spec.ts`.
- [ ] **Step 3: Implement**, and move `pairedClient`.
- [ ] **Step 4: Run, expect pass**, with `src/gateway/` and `src/sharing/` whole, and the core's walk unchanged:
  `npx vitest run src/gateway src/sharing src/architecture.spec.ts`.
- [ ] **Step 5: Commit** `feat(gateway): a phone's share window goes to Share, never the core (#5592)`

---

### Task 5: The phone's shared window: one of the account's own computers carries the share

**Effort:** xhigh (transport of another account's terminal, and choosing who carries it). **Depends on:** Task 1.

**Files:**
- Modify: `mobile/lib/ws/ws_conn.dart` (constructor `bool isolated = false`; its `machine_select` (473-477) adds
  `relayIsolation: true` and `offline: 'refuse'` when isolated)
- Create: `mobile/lib/sharing/shared_window.dart`
- Test: `mobile/test/ws/ws_conn_isolated_test.dart`, `mobile/test/sharing/shared_window_test.dart`

**Interfaces:**
- Consumes: Task 1's `SharedHarness`.
- Produces:
  ```dart
  const sharedWindowOpen = 'shared_window_open';
  const sharedWindowClosed = 'shared_window_closed';
  enum SharedWindowStatus { connecting, live, ownerAway, noComputer, ended }
  typedef SharedWindowDial = WsConn Function(String machineId, {
    required FutureOr<void> Function(Map<String, dynamic> event) onEvent,
    required void Function(ConnectionStatus status) onStatus,
    required Future<void> Function(Uint8List localFrame) onBinary});
  class SharedWindow {
    SharedWindow({required String ownerMachineId, required SharedHarness grant,
      required List<String> Function() computers, required SharedWindowDial dial,
      required void Function() onChanged,
      required FutureOr<void> Function(String type, Map<String, dynamic> payload) onFrame,
      required Future<void> Function(Uint8List localFrame) onBinary, void Function()? onShareChanged});
    SharedWindowStatus get status;
    bool get readOnly;        // true for a read grant, until the carrying daemon says it may type, and for good after WRITE_REMOVED
    String? get endedText;    // sharedEndText(code) once ended
    DateTime? get lastHeardAt; // the carrying connection's lastHeardFromMachineAt
    Future<void> open();
    Future<bool> sendFrame(String type, Map<String, dynamic> payload);
    Future<bool> sendBinary(Uint8List localFrame);
    void computersChanged();
    Future<void> forceReconnect(); // a stalled open: the carrying connection dialled again (desktop panel 163)
    void pause();
    void resume();
    Future<void> close();
  }
  String sharedEndText(String code); // 'ACCESS_REMOVED' → 'Access removed', else 'Sharing ended'
                                     // (desktop sharedHarnessEndText, shared_harness_panel.dart:29-30)
  ```
- Rules:
  - `computers()` (Task 7 passes it): the account's own machines, never `shared`, never `sessionKind == 'team'`,
    `nodeOnline == true`, linked, in the machine list's order. The window dials the first not yet tried this round.
  - On its connection's `connected` status: `request(sharedWindowOpen, {machineId: owner, shareId: grant.id}, 15 s)`.
    `{readOnly}` → `live`, `readOnly = answer || !grant.canWrite`.
  - `UNSUPPORTED`, `NOT_ALLOWED`, `BUSY`, no answer in 15 s, a `machine_select_error` for that computer, or its
    connection refusing the link: close it and try the next. None left: `noComputer`, until `computersChanged` or
    `resume` (no timer).
  - `SHARING_ENDED`, `ACCESS_REMOVED` (an open's error or `shared_window_closed`): `ended`, connection closed, never again.
  - `OWNER_OFFLINE`, `SHARE_UNAVAILABLE`: `ownerAway`; open again on the same connection after 1 s, doubling to 30 s.
  - The connection lost: `connecting`; on its next `connected`, open again.
  - `terminal_closed {code: WRITE_REMOVED}`: `readOnly` for good, then `onChanged`; `observer_share_changed`:
    `onShareChanged`. Every other frame goes to `onFrame`, output to `onBinary`.
  - `sendFrame` before `live` is false; `sendBinary` while `readOnly` is false and nothing leaves the phone.
  - Logs: no share id or name; machine ids cut to 8.

- [ ] **Step 1: Write the failing tests** (`ws_conn_isolated_test.dart`: a real `WsConn` over `FakeRelaySocket`;
  `shared_window_test.dart`: a fake dial handing back a `ScriptedConn` and its callbacks; fake async)

```dart
test('an isolated connection selects its machine as a background relay that refuses an offline machine', () async {
  expect(socket.sent.first, {'type': 'machine_select', 'payload': {'machineId': 'm', 'relayIsolation': true, 'offline': 'refuse'}});
});                                                    // and a default WsConn still sends {'machineId': 'm'} alone
test('opens the share through the first of the account\'s own computers', () async {
  await window.open(); conns['m1']!.up();
  expect(conns['m1']!.payloadsOf('shared_window_open'), [{'machineId': 'om', 'shareId': 'g1'}]);
  expect((window.status, window.readOnly), (SharedWindowStatus.live, false));
  expect(conns.keys, isNot(contains('om')));
});
test('a read grant stays read whatever the computer says; nothing typed leaves the phone', ...);
test('an older computer, a refusal, or no answer in 15 s: the next computer', ...);  // UNSUPPORTED, NOT_ALLOWED, BUSY, timeout
test('the carrying computer goes offline mid-stream: the next computer carries it', ...);  // machine_select_error MACHINE_OFFLINE
test('no computer of the account can carry it: noComputer, and a new machine list tries again', ...);
test('owner away: opens again after 1 s, 2 s, 4 s … 30 s, on the same connection', ...);
test('Sharing ended and Access removed end it for good', ...);
test('WRITE_REMOVED turns it read for good', ...);
test('in a pocket it opens nothing; back in front, at once', ...);
test('its log lines name no share id and no name', ...);             // appLog captured
```

- [ ] **Step 2: Run, expect failure:** `cd mobile && env -u TMUX flutter test test/ws/ws_conn_isolated_test.dart test/sharing/shared_window_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass**, with the other `test/ws/` tests.
- [ ] **Step 5: Commit** `feat(mobile): a shared harness opens through one of the account's own computers (#5592)`

---

### Task 6: A terminal session for a guest: read only, or always saying whether it takes

**Effort:** xhigh (security). **Depends on:** none.

**Files:**
- Modify: `mobile/lib/terminal/terminal_session.dart` (constructor 233-250; open payload 750-760; `acceptsInput` 593;
  the `TERMINAL_TAKEN_OVER` branch 1059-1090)
- Test: `mobile/test/guest_terminal_session_test.dart`

**Interfaces:**
- Produces: `TerminalSession({…, bool readOnly = false, bool guest = false})`.
  `readOnly`: opens carry no `takeover` key (the owner reads them on the read path, #5035 answer 3); no binary,
  resize, scroll or upload frame is ever sent; `acceptsInput` is false.
  `guest` (and not `readOnly`): every open carries `takeover` as a bool, `true` included (the phone's own opens send
  only `false`, which an observer would read as read); any `TERMINAL_TAKEN_OVER` reopens politely to keep watching
  (desktop `keepWatchingAfterTakeover = (_) => true`, `shared_harness_panel.dart:167`).

- [ ] **Step 1: Write the failing tests**

```dart
test('read only: the open says nothing of taking, and nothing is ever typed', () async {
  final s = session(readOnly: true, guest: true);
  await s.open();
  expect(sent('terminal_open').single.containsKey('takeover'), isFalse);
  ready(s, readOnly: false);                       // even a ready that says it controls
  expect(s.acceptsInput, isFalse);
  s.terminal.textInput('x'); s.resize(90, 30);
  expect(binary, isEmpty); expect(sent('terminal_resize'), isEmpty);
});
test('guest: an arrival opens with takeover false, a take with takeover true', ...);
test('guest: taken over by anyone, it reopens politely and keeps watching', ...);
test('the phone\'s own session still sends takeover only as false', ...);   // unchanged
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/guest_terminal_session_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass**, with `app_state_terminals_test.dart`, `phone_open_claims_test.dart` and
  `phone_guest_hold_test.dart`.
- [ ] **Step 5: Commit** `feat(mobile): a guest's terminal session, read only or saying when it takes (#5592)`

---

### Task 7: Opening another account's agent: one shared window per pane, the Desktop's take rule

**Effort:** xhigh (concurrency, security). **Depends on:** Task 2, Task 5, Task 6.

**Files:**
- Create: `mobile/lib/state/shared_agents.dart` (the panes' shared windows: open, close, pause, resume, computers
  changed, close all; at most `sharedWindowsMax`)
- Modify: `mobile/lib/state/app_state.dart`: `_attachSession` (10428: the shared branch replaces Task 2's early
  return), `_detachSession` (10541: a shared pane's screen goes to `_keptScreens` only, never `_keptScreenStore`),
  `_armOpen` (10153), `selectAgent` (10011: no `agent_update {opened}` and no `_redialNow` for a shared agent), the
  shared-state apply from Task 2 (restart on a grant's change), the own machine list's apply (`computersChanged`),
  sign-out, `handleAppPaused` (11647), `handleAppResumed` (11549), the constructor
- Modify: `mobile/test/viewer_app_fixture.dart` (`viewerApp(sharedWindowDial: …)`, passed to `AppNotifier`)
- Test: `mobile/test/shared_agent_attach_test.dart`

**Interfaces:**
- Consumes: `SharedWindow`, `SharedWindowStatus`, `SharedWindowDial`, `sharedEndText` (Task 5);
  `TerminalSession(readOnly:, guest:)` (Task 6); `AppNotifier.isSharedMachine`, `sharedMachines` (Task 2).
- Produces: `AppNotifier({…, SharedWindowDial? sharedWindowDialForTest})`; `static const sharedWindowsMax = 4`;
  `SharedWindowStatus? AppNotifier.sharedWindowStatus(TerminalPane pane)` and `bool sharedPaneReadOnly(TerminalPane
  pane)` for the page (Task 8).
- The dial (outside tests): `WsConn(isolated: true, relayCodecs: viewer.relayCodecs, transportPlugins: null, …)`, the
  app's own `wsBaseUrl`, `autonomousEnv`, token and build, one per window, outside the `WsPool`.
- The session: `readOnly: window.readOnly`, `guest: true`, `client: null`; `send` → `window.sendFrame`; `sendBinary` →
  `window.sendBinary(encodeTerminalLocal(frame))`; `onOpenStalled` → `window.forceReconnect()`; `lastHeardFromMachine` →
  `window.lastHeardAt`.
- Take rule: `AttachIntent.person` and `automatic` → `takeover = false`; `takeControl` → `takeover = true` only for a
  writable window, nothing for a read one. A reconnect reopens with `takeover = false` (desktop panel 246-250).
- Status: `ownerAway` → `transportLost('Waiting for the owner to reconnect.')`; `ended` →
  `transportLost(endedText)`, no reopen; `noComputer` → the page's cover (Task 8); `live` → reopen.
  `onShareChanged` → `api.sharesChanged()` and a machine read; a grant whose permission, id or owner key changed, or a
  window turned read, restarts its pane's session and window (desktop panel 340-383); a grant gone ends it with
  `Sharing ended`.
- A fifth shared window closes the one least recently shown; its pane opens it again when shown.

- [ ] **Step 1: Write the failing tests** (rig + Task 5's fake dial; `rig.conns` must never hold `'om'`)

```dart
test('a read agent opens through the account\'s own computer, never the owner\'s', () async {
  await rig.app.selectAgent('om', 'x');
  expect(windows.dialled, ['m']);
  expect(windows['m']!.payloadsOf('shared_window_open'), [{'machineId': 'om', 'shareId': readGrant.id}]);
  expect(rig.conns.keys, isNot(contains('om')));
  expect(opens.single.containsKey('takeover'), isFalse);
  expect(opens.single.containsKey('client'), isFalse);
});
test('write: arriving watches; a person\'s take control takes; a reconnect watches again', ...);
test('read: take control sends nothing', ...);
test('no computer of the account is on: the pane says so, and opens when one comes back', ...);
test('owner away mid-stream: Waiting for the owner to reconnect., then live again', ...);
test('Access removed and Sharing ended end the pane; no reopen', ...);
test('the owner switches write to read: the pane reopens read only', ...);  // WRITE_REMOVED, and a shares answer
test('a shared agent is never warmed', ...);
test('at most 4 shared windows: a fifth pane closes the one least recently shown', ...);
test('sign-out closes every shared window; no shared screen is kept on disk', ...);
test('in a pocket no reopen; back in front, at once', ...);
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/shared_agent_attach_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass**, then the whole suite.
- [ ] **Step 5: Commit** `feat(mobile): another account's agent opens through the account's own computer (#5592)`

---

### Task 8: The agent page for a shared agent, control by control as the Desktop

**Effort:** high. **Depends on:** Task 7.

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart`: `_statusLine` (1197), the answers (`_answersOnScreen`,
  `_answerBands`, `_onLineTap`, 1546-1596), `_sessionForInput` (1887-1903: no take for a read guest), `_MachineAway`
  (2723, 4413), the Chat UI switch and composer (3276-3343), `TerminalInputDock` (3346), the sheet (3700-3930:
  `_agentActions`, `_stopAction`, `_stopAfterAction`, `_purgeAction`, Interrupt (3852), Model, Change agent, Fork,
  Rename, Branches and pull requests, Paste), `_takeControl` (4199)
- Modify: `mobile/lib/phone/terminal_key_bar.dart`, `mobile/lib/phone/question_keys.dart`, as the table needs
- Modify: `desktop/design/desktop-design-system.md` (`## Phone`: another account's harness, the table's rows, its
  lines; the gallery draws no phone element, Decision 11)
- Test: `mobile/test/phone_shared_agent_page_test.dart`

**What each grant shows:** the spec's table "What another account's agent offers", every row, with the Desktop's
labels. Where the phone's own idiom differs, the Desktop's wins on a shared page:
- Taking: a tap in the terminal or the key bar's ⏎ takes; a scroll does not (the phone's own pages take on a scroll,
  2995-3010), and a typed key or a dock send while watching is not sent: the status line says
  `Keys are ignored — tap here to take control.`
- While watching or taken over, the status line carries the Desktop band's title and `Typing is paused. Tap here to
  take control.` (`desktop/lib/widgets/terminal_panel.dart:4290-4316`, its touch words), in place of the phone's
  `<name> controls this terminal`.
- No answer bands, no `tap an answer · or say it`, no mic, no Chat UI switch, no Interrupt row: a question is answered
  by typing.
- The header reads as the Desktop's bar: the agent's name; `<engine> · <owner>`; `Live`, `Reconnecting`, `Not running`
  or `Sharing ended`; `View only` for read; the bar's notice under it.
- Owner away: `Reconnecting`, and `Waiting for the owner to reconnect.` in the terminal; never "turn it on, or run
  harness start there".
- No computer of the account on: the no-computer cover (Open question 1's words), live region, as `_MachineAway`.
- Ended: `Sharing ended` or `Access removed`; `Retry` while the grant is still listed.
- Image paste and attach (`Choose from library`, `Take a photo`, `Choose a file`): as Open question 2 decides.

- [ ] **Step 1: Write the failing widget tests** (the real page over Task 7's rig and fake dial), one per table row
  for each grant, and:

```dart
testWidgets('read: watch only', (tester) async {
  await openShared(tester, permission: 'read', question: claudeQuestion);
  expect(find.byType(TerminalInputDock), findsNothing);
  expect(find.text('View only'), findsOneWidget);
  await tester.tap(find.byType(TerminalPanel)); await tester.pump();
  expect(window.sentBinary, isEmpty);
  await openSheet(tester);
  for (final row in ['Interrupt', 'Stop this harness', 'Delete Harness', 'Rename', 'Model']) {
    expect(find.text(row), findsNothing);
  }
});
testWidgets('write: every row the Desktop gives, and no other', ...);
testWidgets('write, watching: a typed key is not sent and the line says so; a tap takes, a scroll does not', ...);
testWidgets('a question on screen: no answer band; typing its number while controlling answers it', ...);
testWidgets('no row closes or changes the owner\'s harness, and nothing is labelled Stop or Interrupt', ...);
testWidgets('owner away: Waiting for the owner to reconnect.', ...);
testWidgets('no computer of the account on: the cover says so', ...);
testWidgets('a 160-character name with a bidi mark shows as one plain line', ...);
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/phone_shared_agent_page_test.dart`.
- [ ] **Step 3: Implement**, and the design doc's Phone section.
- [ ] **Step 4: Run, expect pass**, with `phone_sheet_rebuild_test.dart`, `phone_guest_hold_test.dart`.
- [ ] **Step 5: Commit** `feat(mobile): a shared agent's page, with the Desktop's controls for its grant (#5592)`

---

### Task 9 (after #5593): A shared tab after a cold start shows as loading, not asleep

**Effort:** high. **Depends on:** Task 2, #5593 merged and rebased.

**Files** (re-read after the rebase; #5593 moves the picked tab into one kept value):
- Modify: `mobile/lib/state/app_state.dart` (one getter)
- Modify: `mobile/lib/phone/desk_groups.dart` (`DeskTabFilter` / `DeskGroup` gain `coming`)
- Modify: `mobile/lib/phone/desk_tab_filter_bar.dart` (`DeskTabFilterChoice.loading`: not dimmed)
- Modify: `mobile/lib/phone/phone_search_results.dart` (a loading tab draws no empty line; today's 473-477)
- Modify: `mobile/lib/phone/agent_home.dart` (`_machineStillComing`, 398-428: an unknown machine is coming while the
  shares are not settled)
- Modify: `desktop/design/desktop-design-system.md` (the loading chip: not dimmed, its count kept)
- Test: `mobile/test/shared_tab_loading_test.dart`

**Interfaces:**
- Consumes: `AppNotifier.sharesSettled`, `machinesAnswered`, `stateOf` (Task 2).
- Produces: `bool AppNotifier.deskPaneComing(DeskPaneRef pane)`: the pane's machine is unknown and this sign-in's
  machine list has not answered or its first shares read has not settled.
- Decision 6: a failed first read ends the loading, and the tab then dims as today.

- [ ] **Step 1: Write the failing tests** (cold start: storage with the kept tab = the shared tab; shares read held
  on a `Completer`)

```dart
testWidgets('Find reopens on the shared tab: loading, not dimmed, until the shares answer', ...);
testWidgets('the shares answer: the tab\'s agent appears', ...);
testWidgets('the first shares read fails: the tab reads as today (dimmed, cannot be reached)', ...);
test('a pane on a machine the account removed is not loading once both reads settled', ...);
```

- [ ] **Step 2: Run, expect failure;** **Step 3: implement;** **Step 4: run, pass, whole suite;**
- [ ] **Step 5: Commit** `feat(mobile): a shared tab loads after a cold start instead of reading asleep (#5592)`

---

### Task 10 (after #5593): The Flutter click-through test, row by row

**Effort:** high. **Depends on:** Task 8, Task 9.

**Files:**
- Test: `mobile/test/shared_tab_click_through_test.dart` (the phone shell over the in-process backend, Task 7's fake
  dial playing the account's computer and the owner behind it, as a person taps)

- [ ] **Step 1: Write it** (each step drives the UI; assertions on the screen and on what reached the owner):
  1. Find shows the `Launch` chip with `1`; tapping it lists `Fix login`; Home's group holds `om/x` in the desk's order.
  2. Tapping `Fix login` opens it through the account's own computer `m` (`shared_window_open` for `om`); no socket to
     `om`.
  3. `write`: for each row of the spec's table that `write` shows, a person uses it and the owner receives it as
     terminal input (a tap takes; typing `ok` and sending; answering a question on screen by typing its number; a
     paste; the key bar's `esc` as a key); for each row it does not show, the control is absent: no answer band, no
     mic, no Chat UI, and nothing labelled Stop or Interrupt anywhere on the page or its sheet. Before the tap, a typed
     key reaches no one and the line says `Keys are ignored — tap here to take control.`
  4. The owner switches to Can view (a shares answer with `read`, then `WRITE_REMOVED`): `View only` shows, the input
     dock goes, a tap sends nothing; each `read` row checked the same way.
  5. The owner's computer sleeps (shares `offline`): back in Find, the chip is dimmed and the group empty; the open
     page says `Waiting for the owner to reconnect.`
  6. The account's own computer goes offline (machine list push): the page shows the no-computer cover; it comes back:
     the agent is live again.
  7. Cold start on the kept shared tab: loading, then the agent.
- [ ] **Step 2: Run it, expect pass:** `env -u TMUX flutter test test/shared_tab_click_through_test.dart`. It adds no
  behavior, so it has no red run of its own: each behavior it walks was red in its own task (2, 5, 7, 8, 9).
- [ ] **Step 3: Commit** `test(mobile): a person clicks through a shared tab on the phone (#5592)`

---

### Task 11: Screenshots on the Android emulator (iOS later on the MacbookPro)

**Effort:** medium. **Depends on:** Task 10.

**Files:**
- Create: `mobile/integration_test/shared_tab_tour_test.dart` (Task 10's fixtures on a device: in-process backend
  adapter and fake carrying computer, nothing leaves the device; `binding.takeScreenshot` per state)

- [ ] **Step 1:** Run on the Mac Studio's Android emulator:
  `cd mobile && flutter test integration_test/shared_tab_tour_test.dart -d emulator-5554`. Screens: Find with the shared
  chip; the read agent (`View only`); the write agent with its controls; owner away; no computer on; the dimmed chip;
  loading.
- [ ] **Step 2:** iOS: ask Leader01 for a MacbookPro slot; the same command with `-d <iOS simulator>` there.
- [ ] **Step 3: Commit** the test only (screenshots go in the PR, not the repo):
  `test(mobile): a device tour of a shared tab, for screenshots (#5592)`

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list mobile/ cli/src/sharing/remoteWindows.ts cli/src/gateway/
cli/src/testing/relaySocket.ts desktop/design/desktop-design-system.md` answers `{}`. Run anyway and record in the PR
(PR CI runs `mobile-checks` and the CLI's tests):
- `cd cli && npm run test:sharing` (the sharing gate, 100% over `src/sharing/**`: Task 3's file is in it);
- `cd cli && npx vitest run src/gateway src/architecture.spec.ts` (the gateway, and the core's import walk unchanged);
- `cd cli && npx tsc --noEmit`;
- `cd mobile && flutter analyze` (0 issues outside `third_party/xterm`);
- `cd mobile && env -u TMUX HARNESS_TEST_WORKERS=4 flutter test --concurrency 4`;
- `python3 -I scripts/check-dart-format.py mobile`.

**What PR CI does not run:** `test:sharing` (above, run locally). `test:core` is not needed: no file of
`cli/src/architecture.coreFiles.txt` or `architecture.coreSpecs.txt` changes, which `architecture.spec.ts` shows.
`test:guest-real` is not needed: guest machine sharing, a guest's launch and Stop are untouched. No Desktop code
changes (only the design doc), nothing under `device-app/`.

**End to end, on a device, with no backend:** Task 11's tour on the Android emulator (Mac Studio) and the iOS simulator
(MacbookPro slot via Leader01), over an in-process backend and a fake carrying computer. A person sees: the `Launch`
chip and its agent in Find; `View only` and no keyboard on a read agent; the write agent's controls, row by row;
`Waiting for the owner to reconnect.`; the no-computer cover; a dimmed chip while the owner sleeps; loading after a
cold start.

**End to end, daemon side:** Task 4's spec runs the real gateway, the real E2EE sessions and the real Share relay, with
the owner's end in the test: a phone's sealed keystroke reaches the owner as `observer_input`, and a read share's
reaches no one. No isolated stack covers two accounts today (`desktop/scripts/test-terminal-local-e2e.sh` has one
account and no observer): a two-account run there (owner daemon, member daemon, member phone) is Found, not done.

**Numbers before and after** (hot paths: launch, a new socket, terminal input):
- GETs a launch makes: `/api/machines` 1 → 1, `/api/harness-shares` 0 → 1, then ≤ 1 per 15 min (asserted in Tasks 1-2).
- Own machines' list is never held by the shares read (Task 2's held-`Completer` test); on the emulator, the launch
  trace's `boot.*` spans for an account with and without shares, before and after, in the PR.
- Sockets: opening a shared agent costs one `/api/web-ws` connection to the account's computer (with its token, TLS and
  E2EE handshake) and, on that computer, one observer socket; the phone's own machines' sockets are unchanged
  (asserted in Task 7).
- A keystroke's path: phone → backend → the account's computer → backend → owner. The PR gives the keystroke-to-echo
  time on the emulator against the Task 11 fake (no network), and names the second hop as the cost of one path.

**Needs the user:** after the release, Ken checks on his own phone against the real PM agent in the openharness-pm
tab (Decision 9); nothing before merge runs against production. The PR states the grant as: "no View only label on
the Desktop (2026-12-17)" (Decision 10).

## Found, not done (for the PR)

- A phone-only member gets no tab group (Decision 2): placing member tabs from the phone would be a second desk writer.
- A two-account sharing run in the isolated local stack.
- A shared harness's live viewer and comments (`observer_viewer`, `observer_comments`) on the phone: not asked for,
  though the Desktop shows them (Open question 3).
- Images and files for `write` (Decision 7), unless Open question 2 brings them in as the Desktop has them. Voice:
  the Desktop has none either.
- The Desktop's refusals on a write grant still say "view-only" (`app_state.dart:16275`, `16522`, `17263`, `17367`),
  and its Branches and pull requests command is offered on a shared harness though its read always fails
  (`app_state.dart:12418-12419`): Desktop copy and a dead command, for whoever owns the Desktop.

## Open questions

1. **None of the account's computers can carry the share.** The phone then neither watches nor types (one path, as
   the Desktop). Proposed: Find and Home list the agent by its owner's computer as today; its page shows a cover,
   title `Your computers are offline`, hint `turn one on, or run harness start there · this opens by itself when it’s
   back`, in the words of `_MachineAway` (`terminal_page.dart:4433-4447`). When the computers on are too old to carry
   it (they answer `UNSUPPORTED`): the same cover with hint `update Harness there · this opens by itself when it’s
   ready`. Right words? And no read-only fallback straight to `/api/observer-ws` (that would be the second path the
   answer to question 1 ruled out)?
2. **Images and files for `write`.** The answer to question 6 left them out, but the Desktop gives a write guest both
   while it controls: image paste (`desktop/lib/widgets/terminal_panel.dart:2125-2174`, `guest ||` at 2133) and file
   or image drop (`shared_harness_panel.dart:500-505`, built only for write). The carrying computer's relay already
   passes them (`relay.ts:48-49`, `input.ts:9-10`). Proposed: follow the Desktop, so a write guest on the phone gets
   image paste and the key bar's `Choose from library`, `Take a photo`, `Choose a file` while it controls; none for
   read. Voice stays off (the Desktop has none). Yes, or keep them under Found, not done?
3. **Comments and the live viewer.** The Desktop shows both to `read` and `write` (`Comments` ⇄ `Watch`, the comment
   box when the backend allows; `Terminal` / `Viewer`: `shared_harness_bar.dart:199-221`). The issue asks for neither,
   and the plan lists them under Found, not done. The relay would carry them (`relay.ts:44-45`). Keep them out?
