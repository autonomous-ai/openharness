# Shared tabs on the phone (#5592) Implementation Plan

> **For agentic workers:** execute with docs/joining/phases.md phase 3, task by task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** a tab another account shared shows on the phone as on the desktop: its chip in Find, its group in Home, its
agents opening over the observer relay, with Type, answer and Esc exactly as the owner's grant allows.

**Architecture:** the phone reads `/api/harness-shares` as the desktop does (same cadence), keeps each shared machine
in memory beside, never inside, its own machines (`machineStates` stays the account's own), and builds its agents
from the grants. A shared agent's terminal rides one `/api/observer-ws?share=<grantId>` socket per attached pane,
sealed by an observer codec on `mobile/lib/e2ee`. Input for a `write` grant follows the CLI guest relay's protocol
(`observer_input`, pieces, pacing), because the desktop's own Dart observer path is read only (see Open question 1).

**Tech Stack:** Flutter/Dart (`mobile/`), one TypeScript vector generator in `cli/scripts/`.

**Spec:** `docs/plans/2026-12-17-shared-tabs-phone-design.md` (its Decisions and Constraints are binding). Red test:
`mobile/test/shared_tab_test.dart` at fffaad1c2f.

## Global Constraints

- Nothing in `cli/src/core/`; no change to grants enforcement (`cli/src/sharing/`, `backend/src/lib/observerWs.ts`). A
  needed one: stop and ask on #5592.
- No new route, frame or field. Routes: `GET /api/harness-shares`, `/api/observer-ws?share=`. Frames and rules:
  `desktop/lib/viewer/observer_relay_codec.dart` (read) and `cli/src/sharing/relay.ts` + `cli/src/sharing/input.ts`
  (a guest's input).
- Memory only: share rows, the owner's machine, its agents, observed screens. Never `mobile/lib/core/machine_cache.dart`
  or any other disk store with another account's names. Cleared at sign-out.
- The phone never dials another account's machine socket (`/api/web-ws` `machine_select`) and never sends a guest any
  RPC: no `agent_close`, rename, fork, model, delete, git or transcript read.
- A `read` grant: no input box, no answer keys, no Esc, no take. A `write` grant: Type, answer keys and Esc as terminal
  input; its take follows #5035 exactly (arrival, reconnect and a warm pane watch; only a person's tap, scroll or send
  takes).
- Copy, the desktop's words: `View only`, `Waiting for the owner to reconnect.`, `Sharing ended`, `Access removed`.
- Another account's strings (machine name, owner name, agent name) pass through `plainSharedText` before they are kept.
- Logs: never a share id, token, name or terminal content; a machine id cut to 8 characters, as `WsConn` logs it.
- #5593 lands first. Tasks marked **after #5593** start only once it is on `main` and the branch is rebased; read the
  named lines again after the rebase. The other tasks keep out of `desk_groups.dart`, `desk_tab_filter_bar.dart`,
  `phone_search_results.dart`, `agent_home.dart`, `phone_desk.dart` and `last_opened_agent.dart`.
- Tests: red first at the layer the behavior lives; fake clocks and fake async, no fixed sleeps. Run on Mac Studio with
  `HARNESS_TEST_WORKERS=4`, from `mobile/` (`env -u TMUX flutter test …`).
- Every commit ends with `Harness-Agent: Builder10 (builder, Claude Code, tab openharness-01)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Platforms: iOS and Android.

## Bounds

| Bound | Limit | Enforced in |
|---|---|---|
| Shares read | ≤ 1 per 15 min, at once on a `harness_shares` push; retry 1, 2, 5 min | Task 1 (`ApiClient`) |
| Share rows kept | ≤ 1,000 grants (the server's `take`) | Task 1 |
| Observer sockets | 1 per attached shared pane; a shared agent is never warmed | Task 7 |
| Observer messages up | 60/s, one at a time; input refused past 256 waiting, socket closed past 512 | Task 5 |
| Input frame | ≤ 512 KiB, in pieces of ≤ 32,832 bytes, ≤ 16 pieces | Task 5 |
| Sealed frame down | `ct` ≤ 3 MiB, counter strictly rising, ≤ 2^53−1 | Task 3 |
| Observer handshake | 15 s | Task 4 |
| Redial | 1 s doubling to 30 s; none while the app is in a pocket | Task 4, Task 7 |
| Harnesses per tab / members / panes per desk tab / observers per harness | 32 / 8 / 20 / 100 (unchanged, server and daemon) | — |

## Review Focus

1. A shares read that answers after sign-out, or after another account signed in: it must change nothing (Task 2).
2. A `write` grant whose owner's welcome lacks `input: true` (an owner from before #5035), and a grant switched to read
   mid-stream (`WRITE_REMOVED`, `observer_input_refused`): the phone stays or turns read at once, queued input dropped
   (Task 5).
3. A write guest's burst (a long paste, an image, held-down keys): pieces and pacing keep it under the server's 120
   messages a second and 64 KiB a message; past 512 KiB or 256 waiting it is refused with a line, not a closed socket
   (Task 5).
4. Another account's names with control or bidi characters, or 160 characters long: one plain line everywhere they show
   (Task 1, Task 8).
5. The owner revokes or lets the share expire while its agent is on screen: `Sharing ended`, no redial loop, and the
   agent leaves Find at the next read (Task 7).

---

### Task 1: The phone reads `/api/harness-shares` into memory, as the desktop does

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
  `_attachSession` (10431, returns early for a shared machine until Task 7), `warmAgentPane` (10226)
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

### Task 3: The observer codec, same protocol as the desktop's and the CLI's

**Effort:** xhigh (crypto). **Depends on:** none.

**Files:**
- Create: `mobile/lib/viewer/observer_frames.dart` (the frame sets and input constants of `cli/src/sharing/relay.ts`
  and `input.ts`)
- Create: `mobile/lib/viewer/observer_relay_codec.dart` (port of `desktop/lib/viewer/observer_relay_codec.dart` on
  `mobile/lib/e2ee`, plus input sealing)
- Create: `cli/scripts/gen-observer-vectors.ts` (as `gen-devack-vectors.ts`: fixed seeds; uses the CLI's real
  `recipientHandshake` and `ObserverCipher`), output `mobile/test/viewer/observer.vectors.json`
- Create: `mobile/test/viewer/observer_owner.dart` (the owner's end in Dart, as `test/e2ee/machine_session.dart`:
  answers a hello with a signed welcome `{ephemeral, signature, input}`, seals down, opens up)
- Test: `mobile/test/viewer/observer_codec_test.dart`, `mobile/test/viewer/observer_frames_cli_test.dart`

**Interfaces:**
- Produces in `observer_frames.dart`: `observerReadFrames`, `observerWriteFrames` (`Set<String>`),
  `bool observerInputFrame(String type, Map<String, dynamic> payload)` (input.ts `inputFrame`: `binary`,
  `terminal_chunked_upload_begin|cancel`, `terminal_resize`, `terminal_scroll`, and `terminal_open` with
  `takeover == true`), `observerInputKinds` (`input`, `paste`, `imagePaste`, `pasteFile`),
  `observerInputPieceBytes = 32 * 1024 + 64`, `observerInputPiecesMax = 16`, `observerInputFrameMaxBytes = 512 * 1024`,
  `observerMessagesPerSecond = 60`, `observerQueuedInputMax = 256`, `observerQueuedMax = 512`.
- Produces: `class ObserverRelayCodec { static Future<ObserverRelayCodec> create({required String machineId,
  required String shareId, required String ownerPublicKey, @visibleForTesting Rng rng}); String get context;
  Map<String, dynamic> helloFrame(); Future<bool> handleWelcome(Map<String, dynamic> payload); bool get ownerReadsInput;
  Map<String, dynamic>? encodeFrame(Map<String, dynamic> frame); Map<String, dynamic>? encodeInput(Map<String, dynamic> frame);
  Map<String, dynamic>? decodeFrame(Map<String, dynamic> message); }`.
  `encodeFrame` seals read frames only, as `observer_frame`; `encodeInput` seals an input frame only (or
  `{type: 'binary', payload: {bytes, piece, pieces}}`), as `observer_input`; both on one counter, AAD type
  `observer_frame`, context `harness-observer-v1:<machineId>:<shareId>` (CLI `crypto.ts`). `ownerReadsInput` is the
  welcome's `input == true`.

- [ ] **Step 1: Write the failing tests**

```dart
test('opens the CLI\'s welcome and frames, and seals as the CLI does', () async {
  final v = vectors('observer.vectors.json');
  final codec = await ObserverRelayCodec.create(machineId: v.machineId, shareId: v.shareId,
      ownerPublicKey: v.ownerPublicKey, rng: seeded(v.recipientSeed));
  expect(codec.helloFrame()['payload']['ephemeral'], v.recipientEphemeral);
  expect(await codec.handleWelcome(v.welcome), isTrue);
  expect(codec.ownerReadsInput, isTrue);
  expect(codec.decodeFrame(v.down), v.downClear);
  expect(codec.encodeInput(v.upClear), v.upSealed);            // byte-identical, counter 0
});
test('a welcome another key signed is refused, and nothing seals before it', ...);
test('only read frames seal as observer_frame', ...);  // terminal_input, agent_close, agent_create → null
test('only input seals as observer_input', ...);       // terminal_open without takeover:true → null; terminal_ack → null
test('frames and input share one rising counter', ...);
test('a replayed, older, oversized or wrongly typed frame down is dropped', ...);
// observer_frames_cli_test.dart, read from the CLI's source like encrypted_down_types_test.dart:
test('the phone\'s frame sets and limits are the CLI guest relay\'s', ...); // READ_FRAMES, WRITE_FRAMES, INPUT,
    // INPUT_KINDS, INPUT_PIECE_BYTES, INPUT_PIECES_MAX, INPUT_FRAME_MAX_BYTES, RELAY_MESSAGES_PER_SECOND,
    // QUEUED_INPUT_MAX, QUEUED_MAX
```

- [ ] **Step 2: Generate the vectors and run the tests, expect failure**

Run: `cd cli && npx tsx scripts/gen-observer-vectors.ts` then `cd ../mobile && env -u TMUX flutter test test/viewer/`
Expected: FAIL, `ObserverRelayCodec` not defined.

- [ ] **Step 3: Implement** `observer_frames.dart` and the codec.
- [ ] **Step 4: Run them, expect pass.**
- [ ] **Step 5: Commit** `feat(mobile): the observer codec, checked against the CLI's vectors (#5592)`

---

### Task 4: The observer socket: dial, handshake, receive, end and redial

**Effort:** xhigh (transport of another account's terminal). **Depends on:** Task 3.

**Files:**
- Create: `mobile/lib/ws/observer_conn.dart`
- Create: `mobile/test/viewer/observer_socket.dart` (a `FakeRelaySocket`, `test/viewer/fake_relay_socket.dart`, playing
  the backend and Task 3's `observer_owner.dart`)
- Test: `mobile/test/ws/observer_conn_test.dart`

**Interfaces:**
- Consumes: Task 1's `SharedHarness`, Task 3's codec.
- Produces: `class ObserverConn { ObserverConn({required String wsBaseUrl, required String autonomousEnv,
  required String machineId, required SharedHarness grant, required AccessTokenProvider accessTokenProvider,
  required void Function(ConnectionStatus) onStatus, required void Function(String code) onEnded,
  required FutureOr<void> Function(String type, Map<String, dynamic> payload) onFrame,
  required FutureOr<void> Function(TerminalBinaryFrame frame) onBinary, void Function()? onShareChanged,
  WsChannelFactory? connectChannel, Future<ClientBuild> Function()? clientBuild});
  Future<void> connect(); Future<bool> sendFrame(String type, Map<String, dynamic> payload);
  bool get isReady; DateTime? get lastHeardAt; void pause(); void reconnectNow(); Future<void> forceReconnect();
  Future<void> close(); }`
- Produces: `String sharedEndText(String code)`: `ACCESS_REMOVED` → `Access removed`, else `Sharing ended`
  (desktop `sharedHarnessEndText`).
- Measures: the dial says `client=mobile` and the build query (`ClientBuild.query`), so the backend's existing observer
  socket counts (`backend/src/lib/wsAttribution.ts`: connects, short, refused, by client) split phone guests. Nothing
  new is measured; no identifier or content.
- End codes: `SHARING_ENDED` (close 4403, `observer_closed` without retry, an unverified welcome or frame),
  `ACCESS_REMOVED` (`observer_closed` reason `Access removed`). Every other close redials (relay.ts 140-215).

- [ ] **Step 1: Write the failing tests** (fake async; the socket records the URL and protocols)

```dart
test('dials the observer route for the grant, the token as the protocol', () async {
  expect(socket.dialled!.path, '/api/observer-ws');
  expect(socket.dialled!.queryParameters, containsPair('share', grant.id));
  expect(socket.dialled!.queryParameters, containsPair('client', 'mobile'));
  expect(socket.dialled!.toString(), isNot(contains('synthetic-token')));
  expect(socket.protocols, ['synthetic-token']);
});
test('says hello on observer_connected and is ready on the owner\'s welcome', ...);
test('a welcome the owner\'s key did not sign ends it, nothing sent', ...);   // onEnded('SHARING_ENDED'), no redial
test('owner frames reach onFrame; observer_binary reaches onBinary as a local frame', ...);
test('owner away (1012, or observer_closed retry) redials 1s, 2s, 4s … 30s', ...);   // onStatus reconnecting
test('4403 ends with SHARING_ENDED; Access removed ends with ACCESS_REMOVED; no redial', ...);
test('a handshake with no welcome in 15s is closed and redialled', ...);
test('in a pocket it does not redial; reconnectNow dials at once', ...);
test('its log lines name no share id and no name', ...);              // appLog captured
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/ws/observer_conn_test.dart` (no `ObserverConn`).
- [ ] **Step 3: Implement** the receive side and `sendFrame` for read frames (the input path is Task 5).
- [ ] **Step 4: Run, expect pass.**
- [ ] **Step 5: Commit** `feat(mobile): the observer socket for another account's harness (#5592)`

---

### Task 5: A guest's input: only with `write`, in pieces, paced, bounded

**Effort:** xhigh (security: read never sends input). **Depends on:** Task 4.

This is the phone's end-to-end view-only refusal: a read send reaches neither the backend nor the owner. Beside it,
the server-side refusals stay proven by `backend/src/lib/observerWs.test.ts` ("drops observer_input for a read share and
keeps the socket", "stops observer_input at once when the share changes to read") and `cli/src/sharing/owner.spec.ts:582`
("refuses input from read, link and derived grants"); the PR names all three.

**Files:**
- Modify: `mobile/lib/ws/observer_conn.dart` (input queue, after relay.ts 217-330)
- Test: `mobile/test/ws/observer_input_test.dart`

**Interfaces:**
- Produces on `ObserverConn`: `bool get writable` (`grant.canWrite && codec.ownerReadsInput`, turned false for good on
  `observer_input_refused` or `terminal_closed {code: WRITE_REMOVED}`, each also calling `onShareChanged`);
  `Future<bool> sendBinary(TerminalBinaryFrame frame)`.
- Local answers, as relay.ts sends them: a take while not writable → `terminal_error {requestId, code: VIEW_ONLY}`;
  any other frame outside the grant's set → `<type>_result {requestId, error: VIEW_ONLY}`; past 256 waiting →
  `terminal_error {streamId, requestId, code: TERMINAL_INPUT_FAILED}`; a binary frame over 512 KiB or of another kind →
  `terminal_transport_error {code: TERMINAL_BINARY_REJECTED}`. Past 512 waiting the socket closes and redials.
- Merging, as relay.ts `merged`: a waiting `terminal_ack` or `terminal_resize` of the same stream is replaced; a
  `terminal_scroll` adds its lines to the input just before it when that scrolls the same stream the same way.

- [ ] **Step 1: Write the failing tests** (Task 4's socket; the owner records each `observer_frame` and `observer_input`)

```dart
test('read: a keystroke, a resize, a scroll and a take reach neither the backend nor the owner', () async {
  await conn.sendBinary(keys('hi'));
  await conn.sendFrame('terminal_resize', {'streamId': s, 'cols': 90, 'rows': 30, 'requestId': 'r'});
  await conn.sendFrame('terminal_open', {'agentId': 'x', 'requestId': 't', 'takeover': true});
  expect(socket.sentTypes, isNot(contains('observer_input')));
  expect(owner.opened, isEmpty);
  expect(local, [('terminal_resize_result', 'VIEW_ONLY'), ('terminal_error', 'VIEW_ONLY')]);
});
test('write: a take goes as observer_input, a polite open as observer_frame', ...);
test('write with an owner whose welcome lacks input stays read', ...);
test('a 100 KiB paste leaves in 4 pieces, each message under 64 KiB', ...);
test('no more than 60 messages leave in any second', ...);            // 300 keystrokes queued, fake clock
test('past 256 waiting, input is refused with TERMINAL_INPUT_FAILED; the socket stays', ...);
test('acks and sizes of one stream fold; same-way scrolls add up', ...);
test('observer_input_refused: write ends, queued input dropped, a queued take answered VIEW_ONLY', ...);
test('WRITE_REMOVED turns it read and calls onShareChanged', ...);
test('over 512 KiB, or an output frame, is rejected locally', ...);
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/ws/observer_input_test.dart`.
- [ ] **Step 3: Implement** the queue, pacing (`Timer`, `(1000 / 60).ceil()` ms), pieces and bounds.
- [ ] **Step 4: Run, expect pass**, and Task 4's tests still pass.
- [ ] **Step 5: Commit** `feat(mobile): a write guest's input over the observer relay, read never sends (#5592)`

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
  (desktop `keepWatchingAfterTakeover = (_) => true`).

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

### Task 7: Opening another account's agent: one observer socket per pane, the #5035 take rule

**Effort:** xhigh (concurrency, security). **Depends on:** Task 2, Task 5, Task 6.

**Files:**
- Create: `mobile/lib/state/shared_agents.dart` (the panes' observer sockets: open, close, pause, reconnect, close all)
- Modify: `mobile/lib/state/app_state.dart`: `_attachSession` (10431: the shared branch replaces Task 2's early
  return), `_detachSession` (10544), `_armOpen` (10153), `selectAgent` (10011: no `agent_update {opened}` and no
  `_redialNow` for a shared agent), the shared-state apply from Task 2 (restart on a grant's change), sign-out,
  `handleAppPaused` (11647), `handleAppResumed` (11549)
- Modify: `mobile/test/viewer_app_fixture.dart` (`viewerApp(observerChannel: …)`, passed to `AppNotifier`)
- Test: `mobile/test/shared_agent_attach_test.dart`

**Interfaces:**
- Consumes: `ObserverConn`, `sharedEndText` (Tasks 4-5), `TerminalSession(readOnly:, guest:)` (Task 6),
  `AppNotifier.isSharedMachine`, `sharedMachines` (Task 2).
- Produces: `AppNotifier({…, WsChannelFactory? observerChannelForTest})`.
- The session: `readOnly: !grant.canWrite`, `guest: true`, `client: null`; `send` and `sendBinary` go to the pane's
  `ObserverConn`; `onOpenStalled` → `forceReconnect`; `lastHeardFromMachine` → `lastHeardAt`.
- Take rule: `AttachIntent.person` and `automatic` → `takeover = false`; `takeControl` → `takeover = true` only for a
  `write` grant, nothing for `read`. A reconnect reopens with `takeover = false` (desktop panel 247-258).
- Status: socket lost → `transportLost('Waiting for the owner to reconnect.')`; ended → `transportLost(sharedEndText(code))`,
  no redial. `onShareChanged` → `api.sharesChanged()` and a machine read; a grant whose permission, id or owner key
  changed restarts its pane's session and socket; a grant gone ends it with `Sharing ended`.

- [ ] **Step 1: Write the failing tests** (rig + Task 4's owner socket; `rig.conns` must never hold `'om'`)

```dart
test('a read agent opens over the observer route, never its machine\'s socket', () async {
  await rig.app.selectAgent('om', 'x');
  expect(observer.dialled!.queryParameters['share'], readGrant.id);
  expect(rig.conns.keys, isNot(contains('om')));
  expect(owner.opens.single.containsKey('takeover'), isFalse);
  expect(owner.opens.single.containsKey('client'), isFalse);
});
test('write: arriving watches; a person\'s take control takes; a reconnect watches again', ...);
test('read: take control sends nothing', ...);
test('owner away mid-stream: Waiting for the owner to reconnect., then live again', ...);
test('Access removed and Sharing ended end the pane; no redial', ...);
test('the owner switches write to read: the pane reopens read only', ...);  // shares re-read: GET count +1
test('a shared agent is never warmed', ...);
test('sign-out closes every observer socket and forgets the agent\'s kept screen', ...);
test('in a pocket no redial; back in front, at once', ...);
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/shared_agent_attach_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass**, then the whole suite.
- [ ] **Step 5: Commit** `feat(mobile): another account's agent opens over the observer relay (#5592)`

---

### Task 8: The agent page for a shared agent: read and write

**Effort:** high. **Depends on:** Task 7.

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart`: `_statusLine` (1197), the answers (`_answersOnScreen`,
  `_answerBands`, `_onLineTap`, 1546-1596), `_sessionForInput` (1887-1903: no take for a read guest), `_MachineAway`
  (2723, 4413), the Chat UI switch and composer (3276-3343), `TerminalInputDock` (3346),
  the sheet (3700-3930: `_agentActions`, `_stopAction`, `_stopAfterAction`, `_purgeAction`, Model, Change agent, Fork,
  Rename, Branches and pull requests, Paste), `_takeControl` (4199)
- Modify: `desktop/design/desktop-design-system.md` (`## Phone`: another account's harness, its lines and what it
  offers)
- Test: `mobile/test/phone_shared_agent_page_test.dart`

**What each grant shows** (the desktop's rules; Stop is Esc, Open question 4):
- Both: no Chat UI, no mic, no sheet row that is an RPC to the owner's machine (Model, Branches and pull requests,
  Interrupt, Change agent, Fork, Rename, Stop this harness, Stop after it finishes, Delete Harness). Copy last reply,
  Find in terminal and Settings stay.
- `read`: no input dock, key bar or Paste; no answer keys even with a question on screen; a tap or scroll takes
  nothing. The status line: `View only · <owner>` (the desktop bar's label and owner).
- `write`: input dock and key bar (its `esc` is Stop), answer keys, Paste; a tap, scroll or send takes (#5035).
- Owner away: the cover reads `Waiting for the owner to reconnect.`, never "turn it on, or run harness start there".
- Ended: `Sharing ended` or `Access removed`.

- [ ] **Step 1: Write the failing widget tests** (the real page over Task 7's rig and owner socket)

```dart
testWidgets('read: watch only', (tester) async {
  await openShared(tester, permission: 'read', question: claudeQuestion);
  expect(find.byType(TerminalInputDock), findsNothing);
  expect(find.bySemanticsLabel(RegExp(r'^Answer ')), findsNothing);   // no answer bands
  expect(find.text('View only · Ann'), findsOneWidget);
  await tester.tap(find.byType(TerminalPanel)); await tester.pump();
  expect(owner.inputs, isEmpty);
  await openSheet(tester);
  for (final row in ['Stop this harness', 'Delete Harness', 'Rename', 'Model', 'Paste from clipboard']) {
    expect(find.text(row), findsNothing);
  }
});
testWidgets('write: type, answer and esc reach the owner as input', ...);   // owner.inputs bytes 'ok\r', '1', '\x1b'
testWidgets('write: no row closes or changes the owner\'s harness', ...);
testWidgets('owner away: Waiting for the owner to reconnect.', ...);
testWidgets('a 160-character name with a bidi mark shows as one plain line', ...);
```

- [ ] **Step 2: Run, expect failure:** `env -u TMUX flutter test test/phone_shared_agent_page_test.dart`.
- [ ] **Step 3: Implement**, and the design doc's Phone section (the gallery draws no phone element; Open question 8).
- [ ] **Step 4: Run, expect pass**, with `phone_sheet_rebuild_test.dart`, `phone_guest_hold_test.dart`.
- [ ] **Step 5: Commit** `feat(mobile): a shared agent's page, view only or with control (#5592)`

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
- Modify: `desktop/design/desktop-design-system.md` (the loading chip, if Open question 3 keeps a visible change)
- Test: `mobile/test/shared_tab_loading_test.dart`

**Interfaces:**
- Consumes: `AppNotifier.sharesSettled`, `machinesAnswered`, `stateOf` (Task 2).
- Produces: `bool AppNotifier.deskPaneComing(DeskPaneRef pane)`: the pane's machine is unknown and this sign-in's
  machine list has not answered or its first shares read has not settled.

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

### Task 10 (after #5593): The Flutter click-through test the issue lists

**Effort:** high. **Depends on:** Task 8, Task 9.

**Files:**
- Test: `mobile/test/shared_tab_click_through_test.dart` (the phone shell over the in-process backend and owner
  socket, as a person taps)

- [ ] **Step 1: Write it** (each step drives the UI; assertions on the screen and on what the owner received):
  1. Find shows the `Launch` chip with `1`; tapping it lists `Fix login`; Home's group holds `om/x` in the desk's order.
  2. Tapping `Fix login` opens it over `/api/observer-ws?share=…`; no socket to `om`.
  3. `write`: tap the terminal (takes), type `ok` and send, tap an answer key, tap `esc`: the owner receives each as
     `observer_input`.
  4. The owner switches to Can view (a shares answer with `read`, then `WRITE_REMOVED`): the input dock goes; a tap
     sends nothing.
  5. The owner's computer sleeps (shares `offline`): back in Find, the chip is dimmed and the group empty; the open
     page says `Waiting for the owner to reconnect.`
  6. Cold start on the kept shared tab: loading, then the agent.
- [ ] **Step 2: Run it, expect pass:** `env -u TMUX flutter test test/shared_tab_click_through_test.dart`. It adds no
  behavior, so it has no red run of its own: each behavior it walks was red in its own task (2, 5, 7, 8, 9).
- [ ] **Step 3: Commit** `test(mobile): a person clicks through a shared tab on the phone (#5592)`

---

### Task 11: Screenshots on the Android emulator (iOS later on the MacbookPro)

**Effort:** medium. **Depends on:** Task 10.

**Files:**
- Create: `mobile/integration_test/shared_tab_tour_test.dart` (Task 10's fixtures on a device: in-process backend
  adapter and owner socket, nothing leaves the device; `binding.takeScreenshot` per state)

- [ ] **Step 1:** Run on the Mac Studio's Android emulator:
  `cd mobile && flutter test integration_test/shared_tab_tour_test.dart -d emulator-5554`. Screens: Find with the shared
  chip; the read agent (`View only · Ann`); the write agent with the key bar; owner away; the dimmed chip; loading.
- [ ] **Step 2:** iOS: ask Leader01 for a MacbookPro slot; the same command with `-d <iOS simulator>` there.
- [ ] **Step 3: Commit** the test only (screenshots go in the PR, not the repo):
  `test(mobile): a device tour of a shared tab, for screenshots (#5592)`

---

### Task 12: Which grant Ken holds on the openharness-pm tab's PM agent (evidence item 4)

**Effort:** medium. **Depends on:** none. No code, no commit; a person's check, needed before the PR is ready.

- [ ] **Step 1:** Ask Leader01 to have Ken, on the MacbookPro's Desktop, open the openharness-pm tab and look at the PM
  agent's pane bar: `View only` shown means `read`; no label, and a click then typing reaches the agent, means `write`.
  No token, file or database is read; a screenshot of the bar alone (cropped above the terminal) is the record.
- [ ] **Step 2:** The PR says which, and what the phone then allows: `read` → watch only; `write` → Type, answer keys
  and Esc. If the Desktop lets Ken type there, the phone must too (Decision 4); Task 10's `write` path is that case.

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list mobile/ desktop/design/desktop-design-system.md
cli/scripts/gen-observer-vectors.ts` answers `{}`: no local check is required for these paths. Run anyway and record in
the PR (PR CI runs `mobile-checks`: `flutter test` and the Dart format check):
- `cd mobile && flutter analyze` (0 issues outside `third_party/xterm`);
- `cd mobile && env -u TMUX HARNESS_TEST_WORKERS=4 flutter test --concurrency 4`;
- `python3 -I scripts/check-dart-format.py mobile`;
- `cd cli && npx tsx scripts/gen-observer-vectors.ts` leaves `mobile/test/viewer/observer.vectors.json` unchanged.

**What PR CI does not run:** none of that table's areas is touched. The branch changes no `cli/src/` file (so no
`test:sharing` or `test:core`), no guest-machine code (`test:guest-real`), no Desktop code (only the design doc) and
nothing under `device-app/`.

**End to end, on a device, with no backend:** Task 11's tour on the Android emulator (Mac Studio) and the iOS simulator
(MacbookPro slot via Leader01). It runs the real app UI and transport over an in-process backend and owner; a person
sees: the `Launch` chip and its agent in Find; `View only · Ann` and no keyboard on a read agent; the key bar and the
owner receiving `ok`, an answer and Esc on a write agent; `Waiting for the owner to reconnect.`; a dimmed chip while the
owner sleeps; loading after a cold start. No isolated stack covers sharing today:
`desktop/scripts/test-terminal-local-e2e.sh` has one account and no observer. A two-account sharing run in that stack
(owner daemon, member phone) is a Found, not done for later PRs.

**Numbers before and after** (hot paths: launch, a new socket, terminal input):
- GETs a launch makes: `/api/machines` 1 → 1, `/api/harness-shares` 0 → 1, then ≤ 1 per 15 min (asserted in Tasks 1-2).
- Own machines' list is never held by the shares read (Task 2's held-`Completer` test); on the emulator, the launch
  trace's `boot.*` spans for an account with and without shares, before and after, in the PR.
- Observer messages ≤ 60/s and ≤ 64 KiB each under a 100 KiB paste and 300 keystrokes (Task 5).

**Needs the user:** Task 12 (Ken looks at his Desktop). No check runs against production (Open question 7).

## Found, not done (for the PR)

- A phone-only member gets no tab group (Decision 2): placing member tabs from the phone would be a second desk writer.
- A two-account sharing run in the isolated local stack.
- A shared harness's live viewer and comments (`observer_viewer`, `observer_comments`) on the phone: not asked for.

## Open questions

1. **The write path has no Dart precedent.** The spec says the codec is "the same protocol as
   `desktop/lib/viewer/observer_relay_codec.dart`", but that codec only reads: the Desktop types into a shared harness
   only through its own daemon's guest relay (`cli/src/sharing/relay.ts`), and keeps a viewer build's direct relay read
   only on purpose (`shared_harness_panel.dart:106-110`, `_canWrite` needs `viewer == null`). Tasks 3 and 5 port the
   relay's input side to Dart: `observer_input`, 32 KiB pieces, 60/s pacing, its queue bounds, frame sets checked
   against the CLI's source. Is that the intended "one path"? And the Desktop's viewer codec stays read only (no Desktop
   change)?
2. **Ids on disk.** Opening a shared agent writes its `(machineId, agentId)` to the phone's state file (last agent,
   pane layout), and #5593's kept pick may hold the shared tab's id. Ids only, the ones the account's desk already
   stores; never a name. Allowed, or must a shared agent's ids stay off the disk too?
3. **Loading, exactly (Decision 3).** Planned: the chip is not dimmed and keeps its count; Find's list for the tab shows
   nothing (no "cannot be reached" line); Home's restore waits as it does for one's own computer. It ends when the first
   shares read ends: a failed read shows the tab as today (dimmed), and the 1-minute retry or a pull fills it. Right
   look, and right end?
4. **Stop is the key bar's `esc`.** The sheet's Interrupt row shows only while the phone knows the agent is working,
   and the phone gets no turn activity for another account's agent, so it never shows there. Chat UI is off for shared
   agents (it reads the transcript over the owner's machine socket). Confirm.
5. **Computers.** Planned: another account's machine is not in Settings ▸ Computers, Profile or New's chooser; its
   agents are in Find and Home only. The spec's "sees the shared agents in the phone's machine list" read as Find's All.
   Confirm.
6. **What `write` covers.** Planned: everything that is terminal input on the Desktop's write pane (#5035: keys, text,
   paste, an image or file within 512 KiB), so the phone's paste and voice-as-text work too. Or keys and text only?
7. **Production.** Is a run on Ken's own phone against the real PM agent wanted before merge? The plan runs no check
   against production; Task 12 is a look at Ken's Desktop.
8. **Design doc and gallery.** The shared states go into the doc's Phone section. The elements gallery draws no phone
   element, so no gallery section changes; the phone's states are pinned by Tasks 8-10 and the screenshots. Acceptable?
