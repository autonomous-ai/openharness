# The daemons e2e reaches harnessd over its socket (#4996) Implementation Plan

> **For agentic workers:** execute per docs/joining.md phase 3. Steps use checkbox (`- [ ]`) syntax for tracking.
> Every commit ends with `Harness-Agent: Builder33 (builder, Claude Code, tab openharness-02)`.

**Goal:** `daemons/e2e` reaches the sandbox's harnessd over its Unix socket only, reads no credential, and fails at once
with the reason when it cannot; A6, A9 and A11 alone open a TCP window, with the sandbox's own credential, to test the
daemon's guard.

**Architecture:** `daemons/e2e/client.mjs` calls `store/tools/local-daemon.mjs` (`daemonFetch`, `DaemonWebSocket`,
`daemonSocketPath`) with the sandbox's env, after one up-front check that the socket is the one in the sandbox's data
folder; `until` ends at once on that check's error. `sandbox.mjs` drops its own `until` and uses `client.mjs`'s. The
Dart test hands `ApiClient` #5009's `e2eDaemonTransport`. One PR for every site.

**Tech Stack:** Node ESM (`node --test`, Node 24.22.2 in CI), Dart/Flutter test, Python `unittest`, GitHub Actions YAML.

**Spec:** `docs/plans/2026-12-09-e2e-daemon-socket-design.md`

**Sites, re-checked against the files:** none beyond the spec's table. `services.mjs` proxies the backend, not
harnessd; `fake-claude.mjs` runs the hooks harnessd installed (product code). One thing the spec did not list: the
new import from `client.mjs` into `store/tools/` is a cross-read the `cross-read-scan` job fails on until
`scripts/ci-plan.py` declares it for `daemons` (Task 4).

## Global Constraints

- No product code: nothing in `cli/`, `desktop/`, `backend/`; no change to `store/tools/local-daemon.mjs` (its copies are
  pinned by `store/tools/port-holder.test.mjs`); nothing changes in how the daemon checks a client.
- No new workflow; the suite stays opt-in (`HARNESS_DAEMONS_E2E=1`), run by hand.
- Never a fallback to TCP: every call to the helper is preceded by the check (`socketPath(state)`), which requires
  `daemonSocketPath(port, env) === join(dataDir, \`daemon-${port}.sock\`)` (96 bytes at most).
- The credential: only `connect(state, { transport: 'tcp' })` reads it, only from `<dataDir>/hook-credential` whose real
  path lies inside the real path of `$E2E_DIR`; never printed, logged, or in an error or assertion message; only A6, A9
  and A11 open that window.
- The person's daemon is never touched: the helper always gets `daemonEnv(state)`, never `process.env`.
- `client.mjs` loads with nothing installed: it imports only `node:` built-ins and `../../store/tools/local-daemon.mjs`
  (no `createRequire`, no `ws`). `daemons-checks` runs bare `node --test` with nothing installed.
- Platforms: macOS and Linux. Nothing here runs on Windows.
- Dependencies: neither the main checkout nor the primary has `cli/node_modules`. Task 1's red run needs today's `ws`:
  `(cd cli && npm ci --ignore-scripts)`; every green run needs nothing. Task 5 needs `flutter pub get` in its desktop
  build.

## Review Focus

1. **A harnessd restart** (B1, B2, C1, C2) leaves its socket missing or stale for a moment: `until('harnessd ready')`
   must keep waiting, with the helper's reason on timeout; only the does-not-fit error ends it at once. Task 1, test 6.
2. **`E2E_DIR` reached through a link** (macOS `/tmp` is `/private/tmp`; a scratch folder under a linked home): the
   credential inside it is still read. Task 2, test 2.
3. **Node's own WebSocket on the TCP window** sending an `Origin` or losing the header: the daemon answers 403/401 and
   A6/A9/A11 fail before their assertion. The fake refuses both exactly as `cli/src/localWsServer.ts` does. Task 2, test 1.
4. **A credential the daemon refuses** (a stale file): the error says the window failed, never the credential. Task 2,
   test 4.
5. **A route that answers no body** (204) or a non-JSON body: `http()` gives `body: null`, as today. Task 1, test 3.

---

### Task 1: `client.mjs` reaches harnessd over its socket only

Effort `high`. Depends on: none.

**Files:**
- Modify: `daemons/e2e/client.mjs` (header comment; imports; `socketPath` 27-29; `until` 31-39; `http` 41-50;
  `connect` 57-64 and its listeners)
- Create: `daemons/e2e/client.test.mjs`

**Interfaces:**
- Produces (in `client.mjs`):
  - `daemonEnv(state) → { ADAPTER_DATA_DIR: join(state.dataLink, 'data'), HOME: join(resolve(E2E_DIR), 'home') }`, not
    exported; `E2E_DIR` read from `process.env` at call time; throws `E2E_DIR is not set` without it.
  - `export function socketPath(state) → string`: the check. Returns `join(dataDir, \`daemon-${port}.sock\`)` when
    `daemonSocketPath(state.ports.daemon, daemonEnv(state))` equals it; otherwise throws `SocketDoesNotFit`.
  - `class SocketDoesNotFit extends Error` (not exported), `name = 'SocketDoesNotFit'`, message exactly
    `` `harnessd's socket does not fit in ${dataDir}: daemon-${port}.sock needs a path of 96 bytes at most, and the suite never reaches harnessd over TCP` ``.
  - `until(label, check, ms, every)`: unchanged signature and result; a `SocketDoesNotFit` from `check` is rethrown at
    once; any other error is kept as `last` and the wait goes on.
  - `http(state, method, path, body) → { status, body }`: `socketPath(state)` first, then
    `daemonFetch(\`http://127.0.0.1:${port}${path}\`, { method, headers, body: JSON.stringify(body), env: daemonEnv(state) })`;
    headers as today (`x-adapter-local: 1`, `content-type` with a body); `body: null` when the answer is not JSON.
  - `connect(state, { transport, tool, machine })`: same signature and client object. Default: `socketPath(state)`,
    then `new DaemonWebSocket(\`ws://127.0.0.1:${port}/api/local-ws\`, { env: daemonEnv(state) })`. `'tcp'`: Node's
    global `WebSocket` on that URL, no headers yet (Task 2 adds the credential).
- Produces (in `client.test.mjs`, for Task 2): `MACHINE = 'm-e2e'`; `box() → { dir, dataDir, state }`;
  `fakeHarnessd(box, { credential } = {}) → { port, tcpConnections(), tcpUpgrades() }`, which also sets
  `box.state.ports.daemon = port`.

- [ ] **Step 1: Write the failing tests** in `daemons/e2e/client.test.mjs`

The fake is copied from `store/tools/local-daemon.test.mjs`'s `daemon()` (101 by hand, the masked-frame reader; no `ws`
server, nothing imported from outside `daemons/e2e`), with a comment that it answers as `cli/src/hookServer.ts` and
`cli/src/localWsServer.ts` do:
- `box()`: `E2E_DIR` = a new folder under `tmpdir()` when that is 60 bytes or fewer, else under `/tmp` (the
  `store/tools/test-folders.mjs` rule); `<dir>/home/.harness/cli/data` mode 0700; `state.dataLink` = link `<dir>/l` to
  `<dir>/home/.harness/cli` (as the sandbox's `/tmp/hde2e-<id>`). It does not touch `process.env`: a `beforeEach` sets
  `process.env.E2E_DIR = b.dir`, and a test on another box sets it to that box's `dir` first. Folders removed in
  `after`, once every server is closed.
- `fakeHarnessd`: one handler on two servers, TCP `127.0.0.1:0` first, then the Unix socket
  `<state.dataLink>/data/daemon-<port>.sock`, chmod 0600. Counts TCP connections and TCP upgrades.

| | over the socket | over TCP |
|---|---|---|
| `GET /api/status` | 200 `{ machineId: MACHINE, discoveryReady: true, daemons: { on: true, server: 'on', killed: false } }` | 200 `{ credentialRequired: true }` |
| `GET /api/none` | 204, no body | 401 `{ error: 'LOCAL_CREDENTIAL_REQUIRED' }` |
| `POST /api/zoo/ops` | 200 `{ local: <x-adapter-local>, type: <content-type>, got: <parsed body> }` | 401 as above |
| `/api/local-ws` upgrade | any `Origin`: 403; else 101 | any `Origin`: 403; `x-harness-local` !== `credential`: 401; else 101 |
| frame `machine_select` | `{ type: 'connected', payload: {} }` only when `payload.machineId === MACHINE` | same |
| frame with `payload.requestId` | `<type>_result { requestId, ok: true }` | `<type>_result { requestId, ok: false, error: 'LOCAL_SOCKET_REQUIRED' }` |
| close frame (opcode 8) | echoes it and ends the socket, so `close()` resolves at once | same |

Tests (each asserts `fake.tcpConnections() === 0` at its end unless said):

```js
test('http() reads harnessd\'s whole status over its socket', async () => {
  const r = await http(b.state, 'GET', '/api/status')
  assert.equal(r.status, 200); assert.equal(r.body.machineId, MACHINE); assert.equal(r.body.discoveryReady, true)
})
test('a POST over the socket is taken, with x-adapter-local and its JSON body', async () => {
  const ops = [{ op: 'zoo.habit', key: 'turn' }]
  assert.deepEqual(await http(b.state, 'POST', '/api/zoo/ops', { ops }),
    { status: 200, body: { local: '1', type: 'application/json', got: { ops } } })
})
test('an answer with no body reads as null', async () => {
  assert.deepEqual(await http(b.state, 'GET', '/api/none'), { status: 204, body: null })
})
test('until on the status ends as soon as harnessd is ready', async () => {
  assert.equal(await until('harnessd ready', async () => (await http(b.state, 'GET', '/api/status')).body?.discoveryReady === true, 2_000), true)
})
test('a data folder too long for its socket fails http(), connect() and until at once, and TCP hears nothing', { timeout: 10_000 }, async () => {
  const long = { ...b.state, dataLink: join(b.dir, 'x'.repeat(80)) }
  const refused = { name: 'SocketDoesNotFit', message: new RegExp(`does not fit in ${escape(join(long.dataLink, 'data'))}`) }
  await assert.rejects(http(long, 'GET', '/api/status'), refused)
  await assert.rejects(connect(long), refused)
  await assert.rejects(until('harnessd ready', () => http(long, 'GET', '/api/status'), 60_000), refused)
})
test('a socket not there yet keeps until waiting, and its timeout names why', async () => {
  const empty = box(); empty.state.ports.daemon = fake.port      // no socket; the fake's TCP port is right there
  await assert.rejects(until('harnessd ready', async () => (await http(empty.state, 'GET', '/api/status')).body?.discoveryReady, 300, 50),
    { message: 'timed out: harnessd ready (The Harness socket is missing or not private.)' })
})
test('the default connect() opens over the socket, selects harnessd\'s machine and is answered there', async () => {
  const win = await connect(b.state)
  assert.equal(win.machineId, MACHINE)
  assert.equal((await win.request('daemon_act', { id: 'need:x', choice: 'y' })).ok, true)
  assert.equal(typeof (await win.close()).code, 'number')
})
```

(`escape` is a regexp-escape of the path; `b`/`fake` come from one `box()` + `fakeHarnessd()` in `before`.)

- [ ] **Step 2: Run them to verify they fail**

Run: `(test -d cli/node_modules/ws || (cd cli && npm ci --ignore-scripts)) && node --test daemons/e2e/client.test.mjs`
Expected: FAIL. `machineId` undefined (cut-down status over TCP); the POST and `/api/none` get 401; `until` times out;
the too-long case resolves instead of rejecting; the missing-socket timeout has no reason; `connect()` times out
waiting for `connected` (no machine id). Each case shows `tcpConnections() > 0`.

- [ ] **Step 3: Commit the tests alone**

```bash
git add daemons/e2e/client.test.mjs
git commit -m "Daemons e2e: client.mjs's tests against a fake harnessd on its socket and its TCP port (#4996)"
```

- [ ] **Step 4: Implement the Interfaces above in `daemons/e2e/client.mjs`**

Listeners move from `ws`'s `.on` to `addEventListener` (both `DaemonWebSocket` and Node's `WebSocket` are
EventTarget-style): `message` keeps only `typeof e.data === 'string'` (the suite already ignores binary); `close`
resolves `closed` with `{ code: e.code, reason: e.reason }`; the open wait settles on `open`, or rejects on `error`
(`e.error` when it is an `Error`, else `new Error(e.message || 'The connection to harnessd failed to open.')`) or on a
`close` before `open`. Drop `createRequire` and `ws`. The header comment says: over the socket only, through
`store/tools/local-daemon.mjs`; the TCP window exists for the daemon's guard tests alone.

- [ ] **Step 5: Run them to verify they pass, and that nothing installed is loaded**

Run: `node --test daemons/e2e/client.test.mjs && ! grep -n "createRequire\|'ws'" daemons/e2e/client.mjs`
Expected: PASS, and no grep output.

- [ ] **Step 6: Commit**

```bash
git add daemons/e2e/client.mjs
git commit -m "Daemons e2e: client.mjs reaches harnessd over its socket only; a folder too long for it fails at once (#4996)"
```

---

### Task 2: the TCP window carries the sandbox's own credential, for the guard's tests

Effort `xhigh` (a credential). Depends on: Task 1.

**Files:**
- Modify: `daemons/e2e/client.mjs` (`connect`'s `'tcp'` branch; one new function)
- Modify: `daemons/e2e/client.test.mjs` (`box()` writes the credential; four tests)
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (one comment above each `connect(S(), { transport: 'tcp' })`: A6 line 352,
  A9 line 443, A11 line 519)

**Interfaces:**
- Consumes: Task 1's `daemonEnv`, `connect`, and in tests `box`, `fakeHarnessd`, `MACHINE`.
- Produces: `sandboxCredential(state) → string`, not exported: `<daemonEnv(state).ADAPTER_DATA_DIR>/hook-credential`,
  read only when its real path is inside `realpathSync(resolve(E2E_DIR))`, else it throws
  `` `Not read: ${file} resolves to ${real}, outside E2E_DIR ${root}` ``. `connect(state, { transport: 'tcp' })` opens
  `new WebSocket(url, { headers: { 'X-Harness-Local': sandboxCredential(state) } })`.

- [ ] **Step 1: Write the failing tests** in `daemons/e2e/client.test.mjs`

`box()` now also writes `<dataDir>/hook-credential`, mode 0600, a fresh `randomBytes(32).toString('base64url')`, and
returns it as `credential`; `fakeHarnessd(b, { credential: b.credential })`.

```js
test('a TCP window carries the sandbox\'s own credential and is refused daemon_act there', async () => {
  const tcp = await connect(b.state, { transport: 'tcp' })
  assert.equal((await tcp.request('daemon_act', { id: 'need:x', choice: 'y' })).error, 'LOCAL_SOCKET_REQUIRED')
  await tcp.close()
  assert.equal(fake.tcpUpgrades(), 1)
})
test('E2E_DIR reached through a link still reads the credential inside it', async () => {
  process.env.E2E_DIR = linkTo(b.dir)      // a new link in the temp root
  const tcp = await connect(b.state, { transport: 'tcp' }); await tcp.close()
})
test('a hook-credential that links out of E2E_DIR is refused by its path, its content in no error, and TCP hears nothing', async () => {
  // Box c with its own fake (cFake); SECRET is written, 0600, to a file in another temp folder, and
  // <c.dataDir>/hook-credential is replaced by a link to it. process.env.E2E_DIR = c.dir.
  const err = await connect(c.state, { transport: 'tcp' }).then(() => null, (e) => e)
  assert.match(err.message, /Not read: .*hook-credential resolves to .* outside E2E_DIR/)
  assert.ok(!err.message.includes(SECRET) && !String(err.stack).includes(SECRET))
  assert.equal(cFake.tcpConnections(), 0)
})
test('a credential the daemon refuses stays out of the error', async () => {
  // Box d with fakeHarnessd(d, { credential: <another token> }); process.env.E2E_DIR = d.dir.
  const err = await connect(d.state, { transport: 'tcp' }).then(() => null, (e) => e)
  assert.ok(err)
  assert.ok(!err.message.includes(d.credential) && !String(err.stack).includes(d.credential))
})
```

The last one passes before the change too (no credential is sent yet): it pins that a refusal never carries it.

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test daemons/e2e/client.test.mjs`
Expected: FAIL on the first three: the TCP upgrade has no `X-Harness-Local`, so the fake answers 401 and `connect`
rejects; the third's error names no path and the fake's TCP heard one connection.

- [ ] **Step 3: Commit the tests alone**

```bash
git add daemons/e2e/client.test.mjs
git commit -m "Daemons e2e: tests that the TCP window carries only the sandbox's own credential (#4996)"
```

- [ ] **Step 4: Implement `sandboxCredential` and the `'tcp'` branch in `daemons/e2e/client.mjs`**

Inside means `relative(root, real)` neither starts with `..` nor is absolute. Read the real path that was checked (not
the link), trimmed. A comment at the branch says why it exists: the daemon's guard (A6, A9, A11; PM's answer A on
#4996), not a client; the credential is never printed, logged or put in a message.

Above each of the three `connect(S(), { transport: 'tcp' })` in `daemons.e2e.test.mjs`, exactly:

```js
// A test of the daemon's guard, not a client: a TCP window with the sandbox's own credential must get LOCAL_SOCKET_REQUIRED.
```

- [ ] **Step 5: Run the tests, and check only the three scenarios open a TCP window**

Run: `node --test daemons/e2e/client.test.mjs && grep -c "transport: 'tcp'" daemons/e2e/daemons.e2e.test.mjs`
Expected: PASS, then `3`.

- [ ] **Step 6: Commit**

```bash
git add daemons/e2e/client.mjs daemons/e2e/daemons.e2e.test.mjs
git commit -m "Daemons e2e: A6, A9 and A11's TCP window sends the sandbox's own credential, read only inside E2E_DIR (#4996)"
```

---

### Task 3: `sandbox.mjs` waits for harnessd over its socket, with `client.mjs`'s `until`

Effort `high`. Depends on: Task 1.

**Files:**
- Modify: `daemons/e2e/sandbox.mjs` (imports; remove `sleep` 48 and `until` 62-69; `until` calls at 85, 86, 168, 262-265,
  291)
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (header, lines 1-18)
- Modify: `docs/research/2026-09-27-daemons-e2e.md` ("How to re-run it")

**Interfaces:**
- Consumes: Task 1's `http(state, method, path, body)` and `until(label, check, ms, every)`.

No red test: this is wiring. The behavior it relies on (the refusal ends `until` at once, the status over the socket)
is tested at `client.mjs`'s layer (Task 1); the sandbox coming up past `harnessd ready` is Verification 2.

- [ ] **Step 1: Change `daemons/e2e/sandbox.mjs`**

`import { http, until } from './client.mjs'`; delete its own `until` and `sleep` (no other use). Each call keeps its
cadence: `mongo up` and `mongo primary` keep `1000`; `backend readiness`, `harnessd ready` and `harnessd gone` pass
`250`, which was the default. `harnessd ready` becomes
`async () => { const r = await http(state, 'GET', '/api/status'); return r.status === 200 && r.body?.discoveryReady === true }`.
`sandbox.mjs:168` (the backend), `287, 291` (`lsof`) and `status` stay as they are.

- [ ] **Step 2: The docs**

`daemons.e2e.test.mjs` header, after "…and this file as the window.", add: "It reaches harnessd over its Unix socket
only (client.mjs); A6, A9 and A11 also open a TCP window, with the sandbox's own credential, to test that the daemon
refuses daemon keys there."

`docs/research/2026-09-27-daemons-e2e.md`, after the paragraph that follows the run command, add: "The test reaches
harnessd over its Unix socket only, HTTP and WebSocket both (`daemons/e2e/client.mjs`, through
`store/tools/local-daemon.mjs`): on its TCP port the daemon answers a client without its credential with a cut-down
status and 401s (#4996). A6, A9 and A11 open a TCP window with the sandbox's own `hook-credential`, read only from
inside `E2E_DIR`, to check that the daemon refuses daemon keys there."

- [ ] **Step 3: Check it loads with nothing installed**

Run: `node --check daemons/e2e/sandbox.mjs && d=$(mktemp -d) && E2E_DIR="$d" node daemons/e2e/sandbox.mjs status; rmdir "$d"`
Expected: `{}`, exit 0.

- [ ] **Step 4: Commit**

```bash
git add daemons/e2e/sandbox.mjs daemons/e2e/daemons.e2e.test.mjs docs/research/2026-09-27-daemons-e2e.md
git commit -m "Daemons e2e: the sandbox waits for harnessd over its socket and ends at once when it cannot (#4996)"
```

---

### Task 4: CI runs `client.test.mjs`, and a change to the Store's socket client runs it

Effort `high`. Depends on: Task 1 (`client.test.mjs` exists; `client.mjs` imports `store/tools/local-daemon.mjs` and
loads with nothing installed).

The cross-read scan (`test_ci_plan.CrossReadTests.test_every_cross_read_in_this_repository_is_declared`, the
`cross-read-scan` job) fails on Task 1's import until `daemons` declares it; and `daemons-checks` must run when
`local-daemon.mjs` changes.

**Files:**
- Modify: `.github/workflows/ci.yml:814` (`daemons-checks`)
- Modify: `scripts/ci-plan.py` (`DEPENDS["daemons"]` ~404, `PR_READS["daemons"]` ~498)
- Modify: `scripts/tests/test_ci_plan.py` (`SelectionTests`, beside the Store pipe tests ~545)

- [ ] **Step 1: Write the failing test** in `SelectionTests`

```python
def test_the_store_socket_client_the_daemons_e2e_imports_selects_daemons(self):
    # daemons/e2e/client.mjs reaches harnessd through store/tools/local-daemon.mjs, and daemons-checks runs it (#4996).
    self.assertIn("daemons", planner.select(["store/tools/local-daemon.mjs"])[0])
    self.assertTrue(planner.reads("daemons", "store/tools/local-daemon.mjs"))
```

- [ ] **Step 2: Run it and the scan to verify they fail**

Run: `cd scripts/tests && python3 -m unittest -v test_ci_plan.SelectionTests.test_the_store_socket_client_the_daemons_e2e_imports_selects_daemons test_ci_plan.CrossReadTests.test_every_cross_read_in_this_repository_is_declared`
Expected: FAIL; the scan names `('daemons/e2e/client.mjs', 'store/tools/local-daemon.mjs')`.

- [ ] **Step 3: Commit the test alone**

```bash
git add scripts/tests/test_ci_plan.py
git commit -m "CI plan: a test that the Store's socket client selects the daemons checks (#4996)"
```

- [ ] **Step 4: Declare the read, and run the test in CI**

Add `"store/tools/local-daemon.mjs"` last in both `DEPENDS["daemons"]` and `PR_READS["daemons"]`, under the comment
`# daemons/e2e/client.mjs reaches the sandbox's harnessd through the Store's socket client; daemons-checks runs it.`
In `ci.yml`: `- run: node --test daemons/tools/card.test.mjs daemons/tools/generate.test.mjs daemons/e2e/client.test.mjs`.

- [ ] **Step 5: Run to verify they pass**

Run: the Step 2 command, then `cd scripts/tests && python3 -m unittest test_ci_plan -q`
Expected: PASS, both.

- [ ] **Step 6: Commit**

```bash
git add scripts/ci-plan.py .github/workflows/ci.yml
git commit -m "CI: daemons-checks runs the daemons e2e client's tests, and the Store's socket client selects them (#4996)"
```

---

### Task 5: the desktop's zoo test reaches harnessd over its socket (needs #5009 merged)

Effort `high`. Depends on: Task 1 (`socketPath`), Task 3 (the same header and doc lines), and **#5009 merged**: rebase
the feature branch onto a `main` that has `desktop/test/support/daemon_e2e_transport.dart` first. Until then the item
parks here (docs/joining.md). The signature below is #5009's head `e45c74730`; follow the merged file if it changed.

**Files:**
- Modify: `daemons/e2e/desktop_zoo_e2e_test.dart`
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (header lines 10-12; `desktopCheck` 191-200; the import from `client.mjs`)
- Modify: `docs/research/2026-09-27-daemons-e2e.md` (the desktop build line in the recipe, and the standalone command)

**Interfaces:**
- Consumes: `socketPath(state)` (Task 1); #5009's
  `e2eDaemonTransport({ required int port, required String? socketPath, required String noSocket, … }) → LocalDaemonTransport`;
  `ApiClient(…, localTransport:)` (on `main`).

- [ ] **Step 1: Change the Dart test**

`import 'support/daemon_e2e_transport.dart';` (relative to the build's `test/`, where the run copies the file). In the
test body (not `main`, so a missing variable fails the test, not the load), `ApiClient` gets
`localTransport: e2eDaemonTransport(port: int.parse(port), socketPath: Platform.environment['HARNESS_DAEMONS_E2E_SOCKET'], noSocket: 'Set HARNESS_DAEMONS_E2E_SOCKET to the sandbox harnessd\'s socket (sandbox.mjs status prints it).')`.
`localCliBaseUrl` stays: the adapter maps paths from it. The header's command gains
`HARNESS_DAEMONS_E2E_SOCKET=<the sandbox harnessd's socket>` and says the build needs #5009's
`test/support/daemon_e2e_transport.dart`, and that the test reaches harnessd over that socket, never its port.

- [ ] **Step 2: Pass the socket from the run, and the docs**

`desktopCheck`'s env gains `HARNESS_DAEMONS_E2E_SOCKET: socketPath(S())`. The header's desktop lines: "in a desktop
build that has #5009's test/support/daemon_e2e_transport.dart; the run hands it HARNESS_DAEMONS_E2E_SOCKET". The research
doc: the desktop build comes from a ref with #5009 (`git archive origin/main desktop`), and the standalone command adds
`HARNESS_DAEMONS_E2E_SOCKET=<socket from sandbox.mjs status>`.

- [ ] **Step 3: Check it in a desktop checkout with #5009**

Run, in the worktree after `(cd desktop && flutter pub get)`:
`cp daemons/e2e/desktop_zoo_e2e_test.dart desktop/test/ && (cd desktop && flutter analyze test/desktop_zoo_e2e_test.dart && HARNESS_DAEMONS_E2E_PORT=1 HARNESS_DAEMONS_E2E_EXPECT=on flutter test test/desktop_zoo_e2e_test.dart); rm desktop/test/desktop_zoo_e2e_test.dart`
Expected: analyze clean; the test fails at once with "Set HARNESS_DAEMONS_E2E_SOCKET …". (Before the change the same
run waits about 22 s and fails on `ZooSource.account`.) D1 to D4 against the sandbox are Verification 2.

- [ ] **Step 4: Commit**

```bash
git add daemons/e2e/desktop_zoo_e2e_test.dart daemons/e2e/daemons.e2e.test.mjs docs/research/2026-09-27-daemons-e2e.md
git commit -m "Daemons e2e: the desktop's zoo test reaches harnessd over its socket (#4996)"
```

---

## Verification

1. **`client.test.mjs`, nothing installed.** On MacStudio: `node --test daemons/e2e/client.test.mjs` in a fresh
   worktree of the head with no `cli/node_modules` (the tester's): every test passes. On Linux: `daemons-checks` in
   PR CI runs it with nothing installed; `cross-read-scan` and `process-checks` run `test_ci_plan`.
2. **The whole daemons suite, D1 to D4 included**, on MacStudio (docker running, tmux, flutter), isolated per
   [isolated end-to-end testing](../development.md#isolated-end-to-end-testing): a throwaway MongoDB and Redis in
   uniquely named containers, a stub SSO with one random test token, harnessd on its own port and data folder under a
   scratch `E2E_DIR`; never the person's daemon, account or production.
   ```
   (cd cli && npm ci && node build.mjs) && (cd backend && npm ci && node build.mjs)
   daemons/e2e/build-ref.sh origin/main "$SCRATCH/old-main"
   mkdir -p "$SCRATCH/desk" && git archive origin/main desktop | tar -x -C "$SCRATCH/desk" && (cd "$SCRATCH/desk/desktop" && flutter pub get)
   HARNESS_DAEMONS_E2E=1 E2E_DIR="$SCRATCH/e2e" \
   E2E_OLD_CLI="$SCRATCH/old-main/cli" E2E_OLD_BACKEND="$SCRATCH/old-main/backend" \
   E2E_DESKTOP="$SCRATCH/desk/desktop" E2E_FLUTTER="$(command -v flutter)" \
     node --test daemons/e2e/daemons.e2e.test.mjs 2>&1 | tee "$SCRATCH/run.log"
   ! grep -qF -f "$SCRATCH/e2e/home/.harness/cli/data/hook-credential" "$SCRATCH/run.log" "$SCRATCH/e2e/results.json"
   ```
   Expected: the sandbox comes up past `harnessd ready` in seconds; every scenario passes (A1-A13, B1, B2, C1-C3,
   D1-D4), A6, A9 and A11 with `LOCAL_SOCKET_REQUIRED`; the last line finds no credential in the output or results. A
   scenario that fails for a reason this item did not touch is named in the PR body with its line, not fixed here. If
   `origin/main` has no #5009 yet, D1-D4 are not run and Task 5 Step 3's `flutter analyze` stands in, said in the PR
   body. No workflow runs this suite, and none is proposed: the spec keeps it opt-in.
3. **What PR CI does not run:** none. The branch changes no file under `cli/`, `desktop/`, `device-app/` or the other
   areas of [that table](../validation-and-release.md#what-pr-ci-does-not-run); the daemons suite is check 2.
4. **Local gates:** `python3 scripts/local-checks.py --list daemons/e2e/client.mjs daemons/e2e/client.test.mjs
   daemons/e2e/sandbox.mjs daemons/e2e/daemons.e2e.test.mjs daemons/e2e/desktop_zoo_e2e_test.dart
   .github/workflows/ci.yml scripts/ci-plan.py scripts/tests/test_ci_plan.py docs/research/2026-09-27-daemons-e2e.md`
   answers `{}` (on `main` 5392cc250): none. The PR body still carries `--run`'s fence.

Platforms: macOS (1, 2 on MacStudio), Linux (1 in PR CI). Windows: nothing here runs there.
