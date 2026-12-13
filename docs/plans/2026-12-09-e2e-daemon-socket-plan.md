# The daemons e2e reaches harnessd over its socket (#4996) Implementation Plan

> **For agentic workers:** execute per docs/joining.md phase 3. Steps use checkbox (`- [ ]`) syntax for tracking.
> Every commit ends with `Harness-Agent: Builder33 (builder, Claude Code, tab openharness-02)`.

**Goal:** `daemons/e2e` reaches the sandbox's harnessd through #5008's helper (`cli/src/testing/localDaemon.ts`) over
its Unix socket, reads no credential there, and fails at once with the reason when it cannot; A6, A9 and A11 alone open
a TCP window, with the sandbox's own credential, to test the daemon's guard.

**Architecture:** `daemons/e2e/client.mjs` loads the helper once, lazily, through tsx's `tsImport` (resolved from `cli/`
with `createRequire`, as it takes `ws`), after pointing `ADAPTER_DATA_DIR` at the sandbox's data folder; `http()` and
`connect()` call `localDaemonFetch` and `openLocalDaemonWs`; `until` ends at once on a refusal. `sandbox.mjs` drops its
own `until` and uses `client.mjs`'s. The Dart test hands `ApiClient` #5009's `e2eDaemonTransport`. One PR for every site.

**Tech Stack:** Node ESM (`node --test`, Node 24.22.2), tsx 4.23 `tsx/esm/api`, `ws`, Dart/Flutter test, Python
`unittest`, GitHub Actions YAML.

**Spec:** `docs/plans/2026-12-09-e2e-daemon-socket-design.md`

**This replaces the draft built on `store/tools/local-daemon.mjs`** (change of item, issuecomment-7548714824). None of
the draft landed: no revert task.

**Order.** The item waits for #5008 (head e68196bf7) and #5009 (head e45c74730), both open.
- Now, neither needed: Task 1, then Task 2. They land before the item parks.
- After #5008 merges: rebase the feature branch onto a `main` that has it, once, before the first of these starts. Then
  Task 3 and Task 4 (in parallel), then Task 5.
- After #5009 merges: rebase the feature branch onto a `main` that has it first. Then Task 6.
- Signatures below are #5008's and #5009's heads; follow the merged files where they changed.

**Sites, re-checked against the files:** none beyond the spec's table. `services.mjs` proxies the backend, not
harnessd; `fake-claude.mjs` reaches harnessd only through the hooks harnessd installed (product code); `harnessCli()`
runs the product CLI. Spec point that cannot occur through `client.mjs`: "a TCP-only answer". `http()`'s URL always names
the configured port, which `daemonFetch` sends over the socket on macOS and Linux (a missing socket fails as `fetch`
does), so no answer comes over TCP. #5008's `localDaemon.spec.ts` tests that refusal; `until`'s rethrow is the same
`notYet` the too-long case pins (Task 3).

## Global Constraints

- No product code, no change to `cli/src` (PM): the helper is used as #5008 merges it. Nothing in `desktop/`: the Dart
  test lives in `daemons/e2e`.
- Nothing in `daemons/e2e` depends on `store/` (no longer maintained, AGENTS.md on `origin/main`).
- No new workflow; the suite stays opt-in (`HARNESS_DAEMONS_E2E=1`), run by hand.
- Never a fallback to TCP: every request and WebSocket to harnessd goes through the helper, except the guard's TCP
  window (`connect(state, { transport: 'tcp' })`), which only A6, A9 and A11 open.
- The credential: read only by that window, only from `<dataDir>/hook-credential` whose real path lies inside the real
  path of `$E2E_DIR`; never printed, logged, or put in an error or assertion message.
- The person's daemon and data folder are never touched: `ADAPTER_DATA_DIR` names the sandbox's data folder before the
  helper loads (its import loads `cli/src/config/env.ts`), and every call names the sandbox's folder and port.
- `cli/node_modules` must be installed wherever the suite or its test runs (`ws`, `tsx`). In a worktree, clone it from
  the main checkout when `cli/package-lock.json` matches (docs/joining.md, Roles).
- Platforms: macOS and Linux. Nothing here runs on Windows.

## Review Focus

1. **A harnessd restart** (B1, B2, C1, C2) leaves its socket missing, or a file nobody answers on, for a moment:
   `until('harnessd ready')` keeps waiting (`fetch failed` is "not yet"); only a refusal ends it. Task 3, test 6.
2. **`E2E_DIR` reached through a link** (macOS `/tmp` is `/private/tmp`; a scratch folder under a linked home): the
   credential inside it is still read. Task 1, test 2.
3. **A credential the daemon refuses** (a stale file): the error says the window failed, never the credential.
   Task 1, test 5.
4. **`ADAPTER_DATA_DIR` inherited from the person's shell**, naming their own data folder: the helper never loads with
   it, and the wait it is in ends at once naming it. Task 3, test 8.
5. **A route that answers no body** (204) or a non-JSON body: `http()` gives `body: null`, as today. Task 3, test 3.

---

### Task 1: the TCP window carries the sandbox's own credential, for the guard's tests

Effort `xhigh` (a credential). Depends on: none. Needs neither PR: runs now.

**Files:**
- Modify: `daemons/e2e/client.mjs` (header comment 1-8; imports; `connect` 61-64; two new functions)
- Create: `daemons/e2e/client.test.mjs`
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (one comment above each `connect(S(), { transport: 'tcp' })`: A6 line 352,
  A9 line 443, A11 line 519)

**Interfaces:**
- Produces (in `client.mjs`, neither exported):
  - `dataDir(state) → string`: `join(state.dataLink, 'data')`, the `ADAPTER_DATA_DIR` `sandbox.mjs` `harnessdEnv` gives
    harnessd.
  - `sandboxCredential(state) → string`: `E2E_DIR` read from `process.env` at call time, else throws exactly
    `E2E_DIR is not set`. `root = realpathSync(resolve(E2E_DIR))`, `file = join(dataDir(state), 'hook-credential')`,
    `real = realpathSync(file)`. Inside means `relative(root, real)` is not `''`, not `..`, does not start with `../`,
    and is not absolute; otherwise it throws exactly `` `Not read: ${file} resolves to ${real}, outside E2E_DIR ${root}` ``.
    It reads `real` (the path it checked, not the link), trimmed.
- `connect(state, { transport = 'unix', tool = false, machine } = {})`: same signature and client object. `'tcp'` reads
  the credential first, before anything is sent, then opens `new WebSocket(url, { headers: { 'X-Harness-Local': … } })`
  (the `ws` package, as today). `'unix'` is unchanged here (Task 3).
- Produces (in `client.test.mjs`, for Task 3): `MACHINE = 'm-e2e'`; `box() → { dir, dataDir, state, credential }`;
  `fakeHarnessd(b, { credential }) → { port, tcpHeard() }`, which sets `b.state.ports.daemon = port`.

- [ ] **Step 1: Write the failing tests** in `daemons/e2e/client.test.mjs`

`ws`'s `WebSocketServer` from `createRequire(join(REPO, 'cli', 'package.json'))`, as `client.mjs` takes `ws`. The header
says the fake answers as `cli/src/hookServer.ts` and `cli/src/localWsServer.ts` do since audit H1 (#4996).
- `box()`: `dir = mkdtempSync('/tmp/hde2e-t-')` (short, so Task 3's socket fits); `<dir>/home/.harness/cli/data` mode
  0700; `state = { dataLink: <dir>/l, ports: { daemon: 0 } }` with `<dir>/l` a link to `<dir>/home/.harness/cli`, as
  the sandbox's `/tmp/hde2e-<id>`; `dataDir = join(state.dataLink, 'data')`; `credential =
  randomBytes(32).toString('base64url')`, written with a trailing newline to `<dataDir>/hook-credential`, mode 0600.
- `fakeHarnessd(b, { credential })`: an HTTP server on `127.0.0.1:0`. Every request: 401
  `{ error: 'LOCAL_CREDENTIAL_REQUIRED' }`. The `/api/local-ws` upgrade: any `Origin` 403; `x-harness-local` other than
  `credential` 401; else upgraded. Frames: `machine_select` gets `{ type: 'connected', payload: {} }` only when
  `payload.machineId === MACHINE`; a frame with `payload.requestId` gets `<type>_result`
  `{ requestId, ok: false, error: 'LOCAL_SOCKET_REQUIRED' }`. `tcpHeard()` counts requests and upgrades.
- `before`: `b = box()`, `fake = await fakeHarnessd(b, { credential: b.credential })`. `beforeEach`:
  `process.env.E2E_DIR = b.dir`. `after`: close servers and clients, then remove each folder made, by its exact path.
  Counts are taken as deltas within a test.

```js
test('a TCP window carries the sandbox\'s own credential, and the daemon refuses daemon_act there', async () => {
  const heard = fake.tcpHeard()
  const tcp = await connect(b.state, { transport: 'tcp', machine: MACHINE })
  assert.equal((await tcp.request('daemon_act', { id: 'need:x', choice: 'y' })).error, 'LOCAL_SOCKET_REQUIRED')
  await tcp.close()
  assert.equal(fake.tcpHeard() - heard, 1)
})
test('E2E_DIR reached through a link still reads the credential inside it', async () => {
  process.env.E2E_DIR = linkTo(b.dir)                // <mkdtempSync('/tmp/hde2e-k-')>/e2e, a link to b.dir
  await (await connect(b.state, { transport: 'tcp', machine: MACHINE })).close()
})
test('a hook-credential that links out of E2E_DIR is refused by its path, its content in no error, and TCP hears nothing', async () => {
  // c = box(); c.state.ports.daemon = fake.port; SECRET (random) written 0600 to <mkdtempSync('/tmp/hde2e-o-')>/secret,
  // and <c.dataDir>/hook-credential replaced by a link to it; process.env.E2E_DIR = c.dir.
  const heard = fake.tcpHeard()
  const err = await connect(c.state, { transport: 'tcp', machine: MACHINE }).then(() => null, (e) => e)
  assert.match(err.message, /^Not read: .*hook-credential resolves to .*, outside E2E_DIR /)
  assert.ok(!err.message.includes(SECRET) && !String(err.stack).includes(SECRET))
  assert.equal(fake.tcpHeard() - heard, 0)
})
test('with no E2E_DIR the TCP window reads nothing', async () => {
  delete process.env.E2E_DIR
  await assert.rejects(connect(b.state, { transport: 'tcp', machine: MACHINE }), { message: 'E2E_DIR is not set' })
})
test('a credential the daemon refuses stays out of the error', async () => {
  // d = box() (its own credential); d.state.ports.daemon = fake.port, whose credential is b's; E2E_DIR = d.dir.
  const err = await connect(d.state, { transport: 'tcp', machine: MACHINE }).then(() => null, (e) => e)
  assert.ok(err)
  assert.ok(!err.message.includes(d.credential) && !String(err.stack).includes(d.credential))
})
```

The last one passes before the change too (no credential is sent yet): it pins that a refusal never carries one.

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test daemons/e2e/client.test.mjs`
Expected: FAIL on the first four: the upgrade carries no `X-Harness-Local`, so the fake answers 401 and `connect`
rejects with `Unexpected server response: 401`; the third's error names no path and the fake heard one upgrade.

- [ ] **Step 3: Commit the tests alone**

```bash
git add daemons/e2e/client.test.mjs
git commit -m "Daemons e2e: tests that the TCP window carries only the sandbox's own credential (#4996)"
```

- [ ] **Step 4: Implement `dataDir`, `sandboxCredential` and the `'tcp'` branch in `daemons/e2e/client.mjs`**

A comment at the branch says why it exists: the daemon's guard (A6, A9, A11; PM's answer A on #4996), not a client; the
credential is never printed, logged or put in a message. The header's TCP clause becomes: "or over loopback TCP with the
sandbox's own credential, only to test that the daemon refuses daemon keys there (A6, A9, A11)".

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

### Task 2: `daemons-checks` installs the cli's dependencies and runs `client.test.mjs`

Effort `high`. Depends on: Task 1 (`client.test.mjs` exists). Needs neither PR: runs now.

`client.mjs` and `client.test.mjs` take their packages from `cli/` through `createRequire(join(REPO, 'cli',
'package.json'))`, a path built from parts the cross-read scan cannot see, so it is declared by hand.

**Files:**
- Modify: `.github/workflows/ci.yml:799-814` (`daemons-checks`)
- Modify: `scripts/ci-plan.py` (`DEPENDS["daemons"]` ~404, `PR_READS["daemons"]` ~498)
- Modify: `scripts/tests/test_ci_plan.py` (`SelectionTests`)

- [ ] **Step 1: Write the failing test** in `SelectionTests`

```python
def test_the_cli_dependencies_the_daemons_e2e_client_loads_select_daemons(self):
    # daemons/e2e/client.mjs and its test load ws (and tsx) from cli/, and daemons-checks installs them (#4996).
    for path in ("cli/package.json", "cli/package-lock.json"):
        with self.subTest(path=path):
            self.assertIn("daemons", planner.select([path])[0])
            self.assertTrue(planner.reads("daemons", path) or planner.shared_input(path))
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd scripts/tests && python3 -m unittest -v test_ci_plan.SelectionTests.test_the_cli_dependencies_the_daemons_e2e_client_loads_select_daemons`
Expected: FAIL on both paths: `'daemons' not found` in the selection.

- [ ] **Step 3: Commit the test alone**

```bash
git add scripts/tests/test_ci_plan.py
git commit -m "CI plan: a test that the cli's dependencies select the daemons checks (#4996)"
```

- [ ] **Step 4: Declare the reads, and install and run in CI**

`scripts/ci-plan.py`: `"cli/package.json"` in `DEPENDS["daemons"]`; `"cli/package.json"` and `"cli/package-lock.json"`
in `PR_READS["daemons"]` (for reuse a lockfile already reruns every suite), each in sorted place, under the comment
`# daemons/e2e/client.mjs and its test load their packages from cli/ (a path built from parts); daemons-checks installs them.`

`ci.yml` `daemons-checks`: `setup-node` gains `cache: npm` and `cache-dependency-path: cli/package-lock.json`; a step
`- run: npm ci --ignore-scripts --no-audit --no-fund` with `working-directory: cli`, under the comment
`# daemons/e2e/client.test.mjs loads its packages from the cli's dependencies, as client.mjs does.`; the test step
becomes `node --test daemons/tools/card.test.mjs daemons/tools/generate.test.mjs daemons/e2e/client.test.mjs`.

- [ ] **Step 5: Run to verify they pass**

Run: `cd scripts/tests && python3 -m unittest -v test_ci_plan.SelectionTests.test_the_cli_dependencies_the_daemons_e2e_client_loads_select_daemons test_ci_plan.SelectionTests.test_every_declared_input_selects_the_suite_that_reads_it test_ci_plan.SelectionTests.test_every_declared_input_exists`
Expected: PASS, all three.

- [ ] **Step 6: Commit**

```bash
git add scripts/ci-plan.py .github/workflows/ci.yml
git commit -m "CI: daemons-checks installs the cli's dependencies and runs the daemons e2e client's tests (#4996)"
```

---

### Task 3: `client.mjs` reaches harnessd through #5008's helper, over its socket only

Effort `xhigh` (it guards the person's data folder). Depends on: Task 1. **Needs #5008 merged:** rebase the feature
branch onto a `main` that has `cli/src/testing/localDaemon.ts` first.

**Files:**
- Modify: `daemons/e2e/client.mjs` (header comment; imports; `until` 31-39; `http` 41-51; `connect` 61-64; the loader)
- Modify: `daemons/e2e/client.test.mjs` (the fake's TCP status and its socket; eight tests)

**Interfaces:**
- Consumes: Task 1's `dataDir`, and in tests `box`, `fakeHarnessd`, `MACHINE`; #5008's
  `localDaemonFetch(dataDir, configuredPort) → typeof fetch`, `openLocalDaemonWs(dataDir, configuredPort) → WebSocket`,
  `notYet(error) → false` (throws a `LocalDaemonRefused`).
- Produces (in `client.mjs`):
  - `localDaemon(state) → Promise<module>`, not exported, the one loader. Until the import has started: if
    `process.env.ADAPTER_DATA_DIR` is set and `resolve()`s to another folder than `dataDir(state)`, it rejects with
    `DataFolderRefused` and starts nothing; else it sets `ADAPTER_DATA_DIR = dataDir(state)` and keeps, synchronously,
    before any `await`, the one promise of
    `require('tsx/esm/api').tsImport(pathToFileURL(join(REPO, 'cli/src/testing/localDaemon.ts')).href, import.meta.url)`
    (`require` is the `createRequire` from `cli/package.json`; the helper's path named in full, so the cross-read scan
    sees it, Task 4). Once started, every call returns that promise, whatever its state: a second `tsImport` would load
    a second `LocalDaemonRefused` class (measured: tsx 4.23 gives a new module per call). On load it keeps the module
    where `until` can see it.
  - `class DataFolderRefused extends Error` (not exported), `name = 'DataFolderRefused'`, message exactly
    `` `ADAPTER_DATA_DIR names ${set}, not this sandbox's data folder ${dataDir(state)}. Unset it: the suite sets it to the sandbox's.` ``
  - `until(label, check, ms, every)`: same signature and result. A `DataFolderRefused`, or an error the loaded helper's
    `notYet` throws on, is rethrown at once; any other is kept as `last` and the wait goes on, as today (spec Goals: a
    daemon the suite cannot reach over its socket ends the wait at once with the reason).
  - `http(state, method, path, body) → { status, body }`: `localDaemonFetch(dataDir(state), state.ports.daemon)` on the
    same URL; `content-type: application/json` and the JSON body when there is a body (the helper sets
    `x-adapter-local`); `body: null` when the answer is not JSON.
  - `connect(state, …)`, `'unix'` (default): `(await localDaemon(state)).openLocalDaemonWs(dataDir(state),
    state.ports.daemon)`; the `ws` handling stays. `'tcp'` as Task 1.
  - `socketPath(state)` stays exported and unchanged: Task 6 hands it to the Dart test.

- [ ] **Step 1: Write the failing tests** in `daemons/e2e/client.test.mjs`

At load, `delete process.env.ADAPTER_DATA_DIR` (a developer's shell may set one; the first `http()` sets it to the
fake's folder). The fake gains, as #5008's `localDaemon.spec.ts` builds its daemon:
- on TCP: `GET /api/status` 200 `{ credentialRequired: true }` (the cut-down status); the rest as Task 1;
- a second HTTP server with the same `WebSocketServer`, listening, after the TCP port is known, on
  `<b.dataDir>/daemon-<port>.sock`, chmod 0600: `GET /api/status` 200
  `{ machineId: MACHINE, discoveryReady: true, daemons: { on: true, server: 'on', killed: false } }`; `GET /api/none`
  204, no body; a write without `x-adapter-local: 1` 403 `{ error: 'FORBIDDEN' }`; `POST /api/zoo/ops` 200
  `{ local: <x-adapter-local>, type: <content-type>, got: <parsed body> }`; the rest 404; the `/api/local-ws` upgrade
  taken, and there a request is answered `<type>_result { requestId, ok: true }`.

Each socket test ends with `fake.tcpHeard()` unchanged across it.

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
test('a data folder too long for its socket fails http(), connect() and until at once, naming it', { timeout: 10_000 }, async () => {
  const long = { ...b.state, dataLink: join(b.dir, 'x'.repeat(80)) }
  const refused = { name: 'LocalDaemonRefused', message: new RegExp(`^The data folder ${escape(join(long.dataLink, 'data'))} is too long to hold the daemon's socket`) }
  await assert.rejects(http(long, 'GET', '/api/status'), refused)
  await assert.rejects(connect(long), refused)
  await assert.rejects(until('harnessd ready', () => http(long, 'GET', '/api/status'), 60_000), refused)
})
test('a socket not there yet, or one nobody answers on, keeps until waiting, and its timeout says why', async () => {
  const e = box(); e.state.ports.daemon = fake.port            // no socket; the fake's TCP port is right there
  const wait = () => until('harnessd ready', async () => (await http(e.state, 'GET', '/api/status')).body?.discoveryReady, 300, 50)
  await assert.rejects(wait(), { message: 'timed out: harnessd ready (fetch failed)' })
  writeFileSync(join(e.dataDir, `daemon-${fake.port}.sock`), '')   // a file left behind, nobody listening
  await assert.rejects(wait(), { message: 'timed out: harnessd ready (fetch failed)' })
})
test('the default connect() opens over the socket, selects harnessd\'s machine and is answered there', async () => {
  const win = await connect(b.state)
  assert.equal(win.machineId, MACHINE)
  assert.equal((await win.request('daemon_act', { id: 'need:x', choice: 'y' })).ok, true)
  await win.close()
})
test('a process whose ADAPTER_DATA_DIR names another folder is refused at once, before the helper loads', () => {
  // A child, so this process's own first load is not the one refused.
  const other = join(b.dir, 'elsewhere')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { http, until } from ${JSON.stringify(pathToFileURL(join(HERE, 'client.mjs')).href)}
     await until('harnessd ready', () => http(${JSON.stringify(b.state)}, 'GET', '/api/status'), 60_000)
       .then(() => console.log('reached'), (e) => { console.log(e.message); process.exitCode = 3 })`],
    { env: { ...process.env, ADAPTER_DATA_DIR: other }, encoding: 'utf8', timeout: 20_000 })
  assert.equal(r.status, 3)
  assert.equal(r.stdout.trim(), `ADAPTER_DATA_DIR names ${other}, not this sandbox's data folder ${b.dataDir}. Unset it: the suite sets it to the sandbox's.`)
})
```

(`escape` is a regexp escape of the path; `HERE` is this file's folder. The too-long message is #5008's; match its
merged copy.)

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test daemons/e2e/client.test.mjs`
Expected: FAIL on all eight, Task 1's tests still passing: `machineId` undefined (the cut-down status over TCP); the
POST and `/api/none` get 401; `until` times out on the status; the too-long case resolves instead of rejecting; the
waits time out naming no reason and the fake's TCP heard them; `connect()` times out waiting for `connected` (no
machine id); the child prints `reached` and exits 0.

- [ ] **Step 3: Commit the tests alone**

```bash
git add daemons/e2e/client.test.mjs
git commit -m "Daemons e2e: client.mjs's tests against a fake harnessd on its socket and its TCP port (#4996)"
```

- [ ] **Step 4: Implement the Interfaces above in `daemons/e2e/client.mjs`**

The header says: harnessd is reached over its Unix socket only, through `cli/src/testing/localDaemon.ts` loaded with
tsx from `cli/node_modules`, after `ADAPTER_DATA_DIR` names the sandbox's data folder (the helper's import loads
`config/env.ts`); the TCP window is for the daemon's guard alone.

- [ ] **Step 5: Run them to verify they pass**

Run: `node --test daemons/e2e/client.test.mjs`
Expected: PASS, every test (Task 1's included).

- [ ] **Step 6: Commit**

```bash
git add daemons/e2e/client.mjs
git commit -m "Daemons e2e: client.mjs reaches harnessd through the cli's local daemon helper; a refusal ends a wait at once (#4996)"
```

---

### Task 4: a change to the helper runs `daemons-checks`

Effort `high`. Depends on: Task 2 (the same entries and tests). **Needs #5008 merged:** rebase the feature branch onto
a `main` that has it first (`test_every_declared_input_exists` needs the helper's files).

**Files:**
- Modify: `scripts/ci-plan.py` (`DEPENDS["daemons"]`, `PR_READS["daemons"]`)
- Modify: `scripts/tests/test_ci_plan.py` (`SelectionTests`)

- [ ] **Step 1: Write the failing test** in `SelectionTests`

```python
def test_the_daemon_helper_the_daemons_e2e_client_loads_selects_daemons(self):
    # daemons/e2e/client.mjs reaches the sandbox's harnessd through cli/src/testing/localDaemon.ts, and daemons-checks
    # runs its tests (#4996). Reuse counts every file the helper imports.
    for path in ("cli/src/testing/localDaemon.ts", "cli/src/testing/socketPathRoom.ts"):
        with self.subTest(path=path):
            self.assertIn("daemons", planner.select([path])[0])
    self.assertTrue(planner.reads("daemons", "cli/src/lib/localTransport.ts"))
    self.assertNotIn("daemons", planner.select(["cli/src/lib/localTransport.ts"])[0])
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd scripts/tests && python3 -m unittest -v test_ci_plan.SelectionTests.test_the_daemon_helper_the_daemons_e2e_client_loads_selects_daemons`
Expected: FAIL: `'daemons' not found` for both helper files.

- [ ] **Step 3: Commit the test alone**

```bash
git add scripts/tests/test_ci_plan.py
git commit -m "CI plan: a test that the cli's local daemon helper selects the daemons checks (#4996)"
```

- [ ] **Step 4: Declare them**

`"cli/src/"` in `DEPENDS["daemons"]` (the helper's whole import graph); `"cli/src/testing/localDaemon.ts"` and
`"cli/src/testing/socketPathRoom.ts"` in `PR_READS["daemons"]`; each in sorted place, Task 2's comment extended:
`… and client.mjs loads cli/src/testing/localDaemon.ts with tsx (#4996).`

- [ ] **Step 5: Run to verify they pass**

Run: the Step 2 command, then `cd scripts/tests && python3 -m unittest -v test_ci_plan.SelectionTests test_ci_plan.CrossReadTests`
Expected: PASS. Once Task 3 has landed too, the scan's `('daemons/e2e/client.mjs', 'cli/src/testing/localDaemon.ts')`
is declared; before it, the scan passes without that read.

- [ ] **Step 6: Commit**

```bash
git add scripts/ci-plan.py
git commit -m "CI: a change to the cli's local daemon helper runs the daemons checks (#4996)"
```

---

### Task 5: `sandbox.mjs` waits for harnessd over its socket, with `client.mjs`'s `until`

Effort `high`. Depends on: Task 3. **Needs #5008 merged** (through Task 3).

**Files:**
- Modify: `daemons/e2e/sandbox.mjs` (imports; remove `sleep` 48 and `until` 62-69; `until` calls at 85, 86, 168,
  262-265, 291)
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (header, lines 1-18)
- Modify: `docs/research/2026-09-27-daemons-e2e.md` ("How to re-run it")

**Interfaces:**
- Consumes: Task 3's `http(state, method, path, body)` and `until(label, check, ms, every)`.

No red test: this is wiring. The behavior it relies on (the status over the socket, a refusal ending `until` at once)
is tested at `client.mjs`'s layer (Task 3); the sandbox coming up past `harnessd ready` is Verification 2.

- [ ] **Step 1: Change `daemons/e2e/sandbox.mjs`**

`import { http, until } from './client.mjs'`; delete its own `until` and `sleep` (no other use). Each call keeps its
cadence: `mongo up` and `mongo primary` keep `60_000, 1000`; `backend readiness` (60 s), `harnessd ready` (90 s) and
`harnessd gone` (15 s) pass `250`, which was the default. `harnessd ready` becomes
`async () => { const r = await http(state, 'GET', '/api/status'); return r.status === 200 && r.body?.discoveryReady === true }`.
`sandbox.mjs:168` (the backend), `287, 291` (`lsof`) and `status` stay as they are.

- [ ] **Step 2: The docs**

`daemons.e2e.test.mjs` header, after "…and this file as the window.": "It reaches harnessd over its Unix socket only,
through cli/src/testing/localDaemon.ts (client.mjs), so cli/node_modules must be installed; A6, A9 and A11 also open a
TCP window, with the sandbox's own credential, to test that the daemon refuses daemon keys there."

`docs/research/2026-09-27-daemons-e2e.md`, after the paragraph that follows the run command: "The test reaches harnessd
over its Unix socket only, HTTP and WebSocket both, through `cli/src/testing/localDaemon.ts`, which `client.mjs` loads
with tsx from `cli/node_modules` (the `npm ci` above): on its TCP port the daemon answers a client without its
credential with a cut-down status and 401s (#4996). A6, A9 and A11 open a TCP window with the sandbox's own
`hook-credential`, read only from inside `E2E_DIR`, to check that the daemon refuses daemon keys there."

- [ ] **Step 3: Check it loads without loading the helper, and that nothing of the old wait is left**

Run: `node --check daemons/e2e/sandbox.mjs && d=$(mktemp -d) && E2E_DIR="$d" node daemons/e2e/sandbox.mjs status; rmdir "$d"; grep -nE '^const sleep|^async function until|ports\.daemon\}/api/status' daemons/e2e/sandbox.mjs; node --test daemons/e2e/client.test.mjs`
Expected: `{}`, no grep output, PASS.

- [ ] **Step 4: Commit**

```bash
git add daemons/e2e/sandbox.mjs daemons/e2e/daemons.e2e.test.mjs docs/research/2026-09-27-daemons-e2e.md
git commit -m "Daemons e2e: the sandbox waits for harnessd over its socket and ends at once when it cannot (#4996)"
```

---

### Task 6: the desktop's zoo test reaches harnessd over its socket

Effort `high`. Depends on: Task 5 (the same header and doc lines). **Needs #5009 merged:** rebase the feature branch
onto a `main` that has `desktop/test/support/daemon_e2e_transport.dart` first.

**Files:**
- Modify: `daemons/e2e/desktop_zoo_e2e_test.dart`
- Modify: `daemons/e2e/daemons.e2e.test.mjs` (header lines 10-12; `desktopCheck` 191-200; the import from `client.mjs`)
- Modify: `docs/research/2026-09-27-daemons-e2e.md` (the desktop build line in the recipe, and the standalone command)

**Interfaces:**
- Consumes: `socketPath(state)` (`client.mjs`, unchanged); #5009's
  `e2eDaemonTransport({ required int port, required String? socketPath, required String noSocket, … }) → LocalDaemonTransport`;
  `ApiClient(…, localTransport:)` (on `main`).

- [ ] **Step 1: Run today's file against no socket, to see it fail slowly**

Run, in the worktree after `(cd desktop && flutter pub get)`:
`cp daemons/e2e/desktop_zoo_e2e_test.dart desktop/test/ && (cd desktop && HARNESS_DAEMONS_E2E_PORT=1 HARNESS_DAEMONS_E2E_EXPECT=on flutter test test/desktop_zoo_e2e_test.dart); rm desktop/test/desktop_zoo_e2e_test.dart`
Expected: FAIL after about 22 s on `ZooSource.account`, naming no cause (it dialed port 1 over TCP).

- [ ] **Step 2: Change the Dart test**

`import 'support/daemon_e2e_transport.dart';` (relative to the build's `test/`, where the run copies the file). In the
test body (not `main`, so a missing variable fails the test, not the load), `ApiClient` gets
`localTransport: e2eDaemonTransport(port: int.parse(port), socketPath: Platform.environment['HARNESS_DAEMONS_E2E_SOCKET'], noSocket: 'Set HARNESS_DAEMONS_E2E_SOCKET to the sandbox harnessd\'s socket (sandbox.mjs status prints it).')`.
`localCliBaseUrl` stays: the adapter maps paths from it. The header's command gains
`HARNESS_DAEMONS_E2E_SOCKET=<the sandbox harnessd's socket>`, and says the build needs #5009's
`test/support/daemon_e2e_transport.dart` and that the test reaches harnessd over that socket, never its port.

- [ ] **Step 3: Pass the socket from the run, and the docs**

`desktopCheck`'s env gains `HARNESS_DAEMONS_E2E_SOCKET: socketPath(S())`. The header's desktop lines: "in a desktop
build that has #5009's test/support/daemon_e2e_transport.dart; the run hands it HARNESS_DAEMONS_E2E_SOCKET". The research
doc: the desktop build comes from a ref with #5009 (`git archive origin/main desktop`, replacing
`refs/heads/daemons-desktop`), and the standalone command adds `HARNESS_DAEMONS_E2E_SOCKET=<socket from sandbox.mjs status>`.

- [ ] **Step 4: Run it again**

Run: `cp daemons/e2e/desktop_zoo_e2e_test.dart desktop/test/ && (cd desktop && flutter analyze test/desktop_zoo_e2e_test.dart && HARNESS_DAEMONS_E2E_PORT=1 HARNESS_DAEMONS_E2E_EXPECT=on flutter test test/desktop_zoo_e2e_test.dart); rm desktop/test/desktop_zoo_e2e_test.dart`
Expected: analyze clean; the test fails at once with "Set HARNESS_DAEMONS_E2E_SOCKET …". D1 to D4 against the sandbox
are Verification 2.

- [ ] **Step 5: Commit**

```bash
git add daemons/e2e/desktop_zoo_e2e_test.dart daemons/e2e/daemons.e2e.test.mjs docs/research/2026-09-27-daemons-e2e.md
git commit -m "Daemons e2e: the desktop's zoo test reaches harnessd over its socket (#4996)"
```

---

## Verification

1. **`client.test.mjs` and the CI plan.** On MacStudio, in the head's worktree with `cli/node_modules`:
   `node --test daemons/e2e/client.test.mjs`, every test passing; and, on a full checkout,
   `cd scripts/tests && python3 -m unittest test_ci_plan`, the cross-read scan included. On Linux: PR CI's
   `daemons-checks` runs `client.test.mjs` after installing the cli's dependencies; `cross-read-scan` and
   `process-checks` run `test_ci_plan`.
2. **The whole daemons suite, D1 to D4 included**, on MacStudio (docker running, tmux, flutter), isolated per
   [isolated end-to-end testing](../development.md#isolated-end-to-end-testing): a throwaway MongoDB and Redis in
   uniquely named containers, a stub SSO with one random test user's token, harnessd on its own port and data folder
   under a scratch `E2E_DIR`; never the person's daemon, account or production. After both merges, on the head:
   ```
   (cd cli && npm ci && node build.mjs) && (cd backend && npm ci && node build.mjs)
   daemons/e2e/build-ref.sh origin/main "$SCRATCH/old-main"
   mkdir -p "$SCRATCH/desk" && git archive origin/main desktop | tar -x -C "$SCRATCH/desk" && (cd "$SCRATCH/desk/desktop" && flutter pub get)
   HARNESS_DAEMONS_E2E=1 E2E_DIR="$SCRATCH/e2e" \
   E2E_OLD_CLI="$SCRATCH/old-main/cli" E2E_OLD_BACKEND="$SCRATCH/old-main/backend" \
   E2E_DESKTOP="$SCRATCH/desk/desktop" E2E_FLUTTER="$(command -v flutter)" \
     node --test daemons/e2e/daemons.e2e.test.mjs 2>&1 | tee "$SCRATCH/run.log"
   CRED="$SCRATCH/e2e/home/.harness/cli/data/hook-credential"
   test -s "$CRED" && test -s "$SCRATCH/run.log" && test -s "$SCRATCH/e2e/results.json" \
     && ! grep -qF -f "$CRED" "$SCRATCH/run.log" "$SCRATCH/e2e/results.json" && echo "credential: not in the log or results"
   ```
   Expected: the sandbox comes up past `harnessd ready` in seconds; every scenario passes (A1-A13, B1, B2, C1-C3,
   D1-D4), A6, A9 and A11 with `LOCAL_SOCKET_REQUIRED`; the last line prints `credential: not in the log or results`
   (nothing ever prints the credential itself). A scenario that fails for a reason this item did not touch is named in
   the PR body with its line, not fixed here. If no desktop build can be made, D1-D4 are not run, Task 6 Step 4's
   `flutter analyze` stands in, and the PR body says so. No workflow runs this suite, and none is proposed: the spec
   keeps it opt-in.
3. **What PR CI does not run:** none. The branch changes no file under `cli/`, `desktop/`, `device-app/` or the other
   areas of [that table](../validation-and-release.md#what-pr-ci-does-not-run); the daemons suite is check 2.
4. **Local gates:** `python3 scripts/local-checks.py --list daemons/e2e/client.mjs daemons/e2e/client.test.mjs
   daemons/e2e/sandbox.mjs daemons/e2e/daemons.e2e.test.mjs daemons/e2e/desktop_zoo_e2e_test.dart
   .github/workflows/ci.yml scripts/ci-plan.py scripts/tests/test_ci_plan.py docs/research/2026-09-27-daemons-e2e.md`
   answers `{}` (on `origin/main` 92c1e5921): none. The PR body still carries `--run`'s fence.

Platforms: macOS (1, 2 on MacStudio), Linux (1 in PR CI). Windows: nothing here runs there.
