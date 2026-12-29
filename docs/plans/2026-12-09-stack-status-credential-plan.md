# Scripts reach the daemon over its socket (#4989) Implementation Plan

> **For agentic workers:** execute this plan as [docs/joining.md](../joining.md) phase 3 says, task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every one of the 21 `cli` sites in the spec's table reaches its daemon through one helper built on
`daemonFetch` and `openLocalWs`, so the stack and end-to-end scripts start again and a misdirected read fails at once
with its reason; a new bare call in `cli/scripts` or `cli/e2e` fails a unit spec.

**Architecture:** One test-side helper, `cli/src/testing/localDaemon.ts`, wraps `daemonFetch` and `openLocalWs`
(`cli/src/lib/localTransport.ts`, unchanged). It refuses at once a data folder too long to hold the daemon's socket,
and any answer that came over TCP (a cut-down status or a 401 `LOCAL_CREDENTIAL_REQUIRED`), with one error class the
scripts' wait loops let through. Each script then swaps its bare `fetch` or `new WebSocket` for the helper; three
scripts shorten their temporary root so the socket fits. `local-stack-peer.ts`'s ready line also names the daemon's
socket, for Desktop (#4997). A guard spec scans `cli/scripts` and `cli/e2e` for a bare daemon call.

**Tech Stack:** TypeScript under tsx and vitest, the `ws` package, Node's `http`.

**Spec:** [docs/plans/2026-12-09-stack-status-credential-design.md](2026-12-09-stack-status-credential-design.md)

## Global Constraints

- No change to the daemon, its credential check, `cli/src/lib` or any product code; no new workflow (PM).
- No credential read, printed, logged or passed on a command line for this: the socket needs none (PM). The up-front
  folder check is what guarantees it: with the socket inside the data folder, `localWsTarget` never takes its TCP
  branch, the one that reads the credential (`localCredentialHeaders`).
- No fallback to TCP and no quiet wait to a deadline (the spec's anti-goal). A refusal is never retried.
- `cli/e2e`'s own `localHeaders()` stays as it is for the specs that use it.
- The URL each site already uses (`http://127.0.0.1:<port>/api/...`) stays; `daemonFetch` sends it over the socket.
- The developer's daemon is read through `env.ADAPTER_DATA_DIR` and `env.PORT` (`cli/src/config/env.ts`), as the CLI
  reads it. No check in this item ever touches the person's own daemon (default data folder, port 18473).
- Socket room: 96 bytes (`SOCKET_PATH_ROOM`, `cli/src/testing/socketPathRoom.ts`), counted in bytes, for
  `join(dataDir, 'daemon-<port>.sock')`. This Mac's `os.tmpdir()` is 48 characters (`TMPDIR` 49 with its slash).
- Platforms: macOS and Linux run these scripts. On Windows the helper adds no up-front check and defers to
  `daemonFetch` / `openLocalWs`, which take the pipe.
- `tui/` is out. The other components are child items: `daemons/e2e` #4996, `desktop` #4997, `os/tests` #4998,
  `samples` and `windows-ci` #4999 (which also takes `cli/scripts/windows-ci/opencode.mjs:58`).
- Every commit carries the trailers in the implementer's brief.

## Decisions this plan makes (within the spec and the leader's answers)

- **One error class, `LocalDaemonRefused`**, for both refusals (the spec: "the same kind of error"), and one function,
  `notYet(error)`, that each wait loop uses in place of its `catch(() => false)`: it rethrows a `LocalDaemonRefused`
  and answers `false` for anything else (a socket not there yet). Without it the scripts' loops, which swallow every
  error today, would turn the refusal back into a quiet wait.
- **The folder check runs when the helper is made**, not per request; each site makes its helper once per daemon,
  before its wait loop where the code allows.
- **`openLocalDaemonWs` takes the `ws` client options** (its third parameter) so `benchmark-terminal-latency.mts`
  keeps its `handshakeTimeout: 10000`; the helper sets `headers` itself.
- **`benchmark-terminal-latency.mts --port` defaults to `String(env.PORT)`** instead of `'18473'`: the same value when
  `PORT` is unset, and the data folder and port then always name the same daemon.
- **`spike-a-stack.ts` keeps the e2e harness's `until`** (leader, answer 1). That `until` keeps the last error and
  throws it at its 30 s bound, so a refusal there surfaces at 30 s with its reason shown: bounded, and within the
  wait's existing bound as the spec's goal says. `cli/e2e/harness/daemon.ts`, which every e2e spec loads, is left alone.
- **The ready line's `daemonSocket`** (leader, answer 5) is `localSocketPath(dataDir, cliPort)` (`lib/localSocket.ts`):
  the Unix socket `unixSocketPath(dataDir, cliPort)` on macOS and Linux, the pipe the daemon recorded in
  `daemon-<cliPort>.json` on Windows. It is named by the configured port, so it holds when the daemon bound another
  port. The script cannot be imported by a spec (a top-level opt-in guard, then it boots Docker, a backend and a
  daemon), so the line is built by a small module of its own, `cli/src/testing/stackReadyLine.ts`, which the spec
  tests and the script calls.
- **The guard spec lands last** (leader, answer 4). Its scan of the tree passes only once Tasks 2 to 11 have moved
  the 21 sites. Landing it first would mean either a red spec in CI until they all land, or an allowlist of the 21
  sites that every site task then edits, which would put one shared file in all ten tasks and run them in sequence.
  Its red is at the layer where its behavior lives, the scanner: fixture strings (copied from today's sites) that a
  stub scanner fails, then the scanner. V7 records it against the base tree.
- **Shortened temporary roots** (worst case: a 5-digit port, `daemon-65535.sock`), measured with this Mac's 48-char
  `os.tmpdir()`:

  | Script | Today | New prefix | Socket path, bytes |
  |---|---|---|---|
  | `box-claim-e2e.ts` | `harness-box-e2e-` → 99 | `hbox-` | 88 |
  | `share-harness-e2e.ts` | `harness-share-e2e-` → 102 | `hshare-` | 91 |
  | `remote-viewers-stack.ts` (not in the spec) | `harness-viewer-stack-` → 106 | `hview-` | 91 |
  | `local-stack-peer.ts` | `harness-stack-` → 92 | unchanged | 92 |

  `spike-a-stack.ts` uses `IsolatedDaemon`, which already asserts the fit (`e2e/harness/daemon.ts:394`).
  `remote-viewer-peer.ts` uses the folder its caller names; the helper refuses one that is too long.

## Review Focus

1. **A daemon still starting** (its socket not there yet): the helper must fail as `fetch` fails (a `TypeError`), and
   `notYet` must answer `false`, so every wait keeps waiting to its bound. Pinned in Task 1.
2. **A daemon that bound another port than it was given**, recorded in `daemon-<configured>.json`: a URL with the bound
   port must still go over the socket, and the ready line's `daemonSocket` must name the configured port's socket, not
   the bound one. Pinned in Tasks 1 and 2.
3. **The caller still reads the body**: the helper's status check must read a clone, never the answer the caller gets.
   Pinned in Task 1.
4. **A folder over the room by bytes but not by characters** (multibyte names): counted in bytes. Pinned in Task 1.
5. **Windows**: no up-front check; a long folder there is the pipe's business, and the ready line gives the recorded
   pipe. Pinned in Tasks 1 and 2.

## Tasks

| # | Title | Files | Effort | Depends on |
|---|---|---|---|---|
| 1 | The helper | `cli/src/testing/localDaemon.ts`, `localDaemon.spec.ts` | high | none |
| 2 | `local-stack-peer.ts` and its ready line | `cli/scripts/local-stack-peer.ts`, `cli/src/testing/stackReadyLine.ts`, `stackReadyLine.spec.ts` | high | 1 |
| 3 | `remote-viewers-stack.ts` | `cli/scripts/remote-viewers-stack.ts` | medium | 1 |
| 4 | `remote-viewer-peer.ts` | `cli/scripts/remote-viewer-peer.ts` | medium | 1 |
| 5 | `share-harness-e2e.ts` | `cli/scripts/share-harness-e2e.ts`, `share-harness-e2e-preload.cjs` | high | 1 |
| 6 | `box-claim-e2e.ts` | `cli/scripts/box-claim-e2e.ts` | medium | 1 |
| 7 | `spike-a-stack.ts` | `cli/scripts/spike-a-stack.ts` | medium | 1 |
| 8 | The four scripts at port 18473 | `cli/scripts/{pause-resume,relay-sealed,remote-command,terminal-engine}-e2e.mts` | medium | 1 |
| 9 | `benchmark-terminal-latency.mts` | `cli/scripts/benchmark-terminal-latency.mts` | medium | 1 |
| 10 | `route-eval/collect.mjs` | `cli/scripts/route-eval/collect.mjs`, `README.md` | medium | 1 |
| 11 | `migration.e2e.ts`, `releaseRehearsal.e2e.ts` | `cli/e2e/migration.e2e.ts`, `cli/e2e/releaseRehearsal.e2e.ts` | medium | 1 |
| 12 | The guard spec | `cli/src/testing/localDaemonGuard.spec.ts` | high | 1-11 |

No two tasks share a file. Tasks 2 to 11 run in parallel after Task 1; Task 12 runs last. Longest chain: 1 → any of
2-11 → 12.

---

### Task 1: The helper, `localDaemon.ts`, and its spec (red then green)

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `cli/src/testing/localDaemon.ts`
- Test: `cli/src/testing/localDaemon.spec.ts`

**Interfaces:**
- Consumes: `daemonFetch`, `openLocalWs` (`../lib/localTransport.js`); `localSocketName` (`../lib/localSocket.js`);
  `LOCAL_CREDENTIAL_REQUIRED` (`../lib/localCredential.js`, the constant only); `SOCKET_PATH_ROOM`
  (`./socketPathRoom.js`); `WebSocket`, `ClientOptions` (`ws`).
- Produces (every later task uses these exact names):
  - `export class LocalDaemonRefused extends Error`
  - `export function localDaemonFetch(dataDir: string, configuredPort: number, platform: NodeJS.Platform = process.platform): typeof fetch`
  - `export function openLocalDaemonWs(dataDir: string, configuredPort: number, options: ClientOptions = {}, platform: NodeJS.Platform = process.platform): WebSocket`
  - `export function notYet(error: unknown): false`

- [ ] **Step 1: Write the spec with a fake daemon.** In a data folder from `mkdtempSync('/tmp/hld-')` (as
  `localTransport.spec.ts` does), a TCP `http` server on `127.0.0.1:0` gives `port`; a second `http` server listens on
  `join(data, localSocketName(port))`. As `hookServer.ts` and `localWsServer.ts` answer:
  - **Socket:** `GET /api/status` → 200 `{ connected: true, discoveryReady: true, machineId: 'm1', version: '9.9.9', pid: 1 }`;
    `POST /api/revoke` → 200 with the JSON body it was sent; any other route → 404 `{ error: 'NOT_FOUND' }`; an upgrade
    on `/api/local-ws` goes to a `WebSocketServer({ noServer: true })` that answers `machine_select` with
    `{ type: 'connected' }`.
  - **TCP:** `GET /api/status` → 200 `{ credentialRequired: true, version: '9.9.9', pid: 1 }`; every other route → 401
    `{ error: 'LOCAL_CREDENTIAL_REQUIRED' }`; an upgrade → `HTTP/1.1 401 Unauthorized`, then destroy. It counts the
    requests it hears.
  - A second TCP-only server (same answers, its own port `tcpOnly`) stands for a daemon reached without its socket.
  - The socket tests run where Unix sockets do: `describe.skipIf(process.platform === 'win32')`.

  Tests, each by name with its assertions:
  - `the scripts' read today gets a status with no connected, and a 401 on the upgrade` (documents the bug; passes
    before and after): `fetch(http://127.0.0.1:${port}/api/status, { headers: { 'x-adapter-local': '1' } })` →
    JSON has `credentialRequired: true` and no `connected` key; `new WebSocket(ws://127.0.0.1:${port}/api/local-ws)`
    emits `unexpected-response` with status 401.
  - `reads the whole status over the socket`: `(await localDaemonFetch(data, port)(url)).json()` matches
    `{ connected: true, discoveryReady: true }`; the TCP server heard 0 requests.
  - `its POST reaches the daemon`: `POST /api/revoke` with `{ id: 'f1' }` → status 200, body `{ id: 'f1' }`.
  - `its WebSocket opens and takes the first frame`: `openLocalDaemonWs(data, port)` opens; after `machine_select` the
    first frame is `{ type: 'connected' }`.
  - `a daemon on the port its record names is reached over the socket too`: `writeDaemonRecord(data, port, port + 1)`;
    a request to `http://127.0.0.1:${port + 1}/api/status` returns the whole status.
  - `other answers pass untouched`: `GET /api/nothing` → a 404 response, not a throw.
  - `a data folder too long for a socket is refused at once, naming it`: with `long = join(data, 'a'.repeat(80))`,
    `localDaemonFetch(long, 65535)` and `openLocalDaemonWs(long, 65535)` each throw `LocalDaemonRefused` with the
    exact message in Step 3; and `'/' + 'é'.repeat(39)` with port 65535 (97 bytes with the name, 58 characters) throws too.
  - `an answer over TCP is refused and never retried`: `localDaemonFetch(data, port)` asked
    `http://127.0.0.1:${tcpOnly}/api/status` rejects with `LocalDaemonRefused`; so does `GET /api/harness-shares`
    there (the 401); the TCP-only server heard exactly 2 requests (one each).
  - `a daemon still starting fails as fetch does, and the wait goes on`: a fresh empty folder and port → the request
    rejects with a `TypeError` (not `LocalDaemonRefused`); `notYet(thatError)` returns `false`;
    `expect(() => notYet(new LocalDaemonRefused('x'))).toThrow('x')`.
  - `Windows adds no folder check` (runs on every platform): `localDaemonFetch(long, 65535, 'win32')` does not throw.

- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/testing/localDaemon.spec.ts` → FAIL: cannot
  find `./localDaemon.js`. Commit the spec alone.

- [ ] **Step 3: Implement `localDaemon.ts`.**
  - The folder check (macOS and Linux only): `path = join(dataDir, localSocketName(configuredPort))`; over
    `SOCKET_PATH_ROOM` bytes it throws `LocalDaemonRefused` with exactly:
    `` `The data folder ${dataDir} is too long to hold the daemon's socket: ${path} would be ${bytes} bytes; a socket path has room for ${SOCKET_PATH_ROOM}. Give the daemon a shorter data folder.` ``
  - `localDaemonFetch`: the check, then `daemonFetch(dataDir, configuredPort, fetch, platform)`. On each answer: a 401
    whose JSON `error` is `LOCAL_CREDENTIAL_REQUIRED`, or a `GET /api/status` 200 whose JSON has
    `credentialRequired: true`, throws `LocalDaemonRefused` with exactly
    `` `The daemon on port ${url.port} answered over TCP, where it wants its local credential: it was not reached over its socket in ${dataDir}. Pass the data folder and configured port the daemon was started with.` ``
    Read the JSON from `response.clone()`; return the response itself otherwise.
  - `openLocalDaemonWs`: the check, then `openLocalWs(dataDir, configuredPort, (url, headers) => new WebSocket(url, { ...options, headers }), platform)`.
  - `notYet`: rethrow a `LocalDaemonRefused`; return `false` for anything else.
  - Its header comment says why (the TCP port wants the credential since audit H1; a folder too long sends the socket
    under the daemon's own home, which a script that gives its daemon another `HOME` cannot find).

- [ ] **Step 4: Run it and see it pass.** Same command → PASS, every test.

- [ ] **Step 5: Commit** `localDaemon.ts`.

---

Tasks 3 to 11 change only how a script reaches its daemon. Their behavior lives in the helper, so none has a red test
of its own: each is one commit, checked by `cd cli && npm run typecheck` and by the Verification items it names. Task
2 also adds the ready line's `daemonSocket`, with its own red test. In each, drop the `x-adapter-local` header the site
sent (it counts for nothing), make the helper once per daemon, and replace each wait's `catch(() => false)` with
`catch(notYet)`.

### Task 2: `local-stack-peer.ts`, and `daemonSocket` in its ready line (red then green)

**Effort:** high. **Depends on:** Task 1. **Verification:** V1, V2, V5a.

**Files:**
- Create: `cli/src/testing/stackReadyLine.ts`
- Test: `cli/src/testing/stackReadyLine.spec.ts`
- Modify: `cli/scripts/local-stack-peer.ts` (`:41-48` `until`, `:199-210` `bootDaemon`, `:266-268` the ready line)

**Interfaces:**
- Consumes: `localDaemonFetch`, `notYet` (Task 1); `localSocketPath` (`../lib/localSocket.js`).
- Produces (Builder10 builds `desktop/test/local_stack_e2e_test.dart` against it for #4997; the name is fixed):
  - `export interface StackReady { machineId: string; workspace: string; localPort: number; remotePort: number; controlPort: number; logs: string }`
  - `export function stackReadyLine(ready: StackReady, dataDir: string, cliPort: number, platform: NodeJS.Platform = process.platform): string`
    → `JSON.stringify({ ...ready, daemonSocket })`, the fields in that order.

- [ ] **Step 1: Write `stackReadyLine.spec.ts`.** A data folder from `mkdtempSync(join(tmpdir(), 'hrl-'))`,
  `cliPort = 41234`, `ready` with `localPort: 50000` (a bound port other than the configured one). Runs on every
  platform (each test passes its platform).
  - `gives the daemon's socket in its data folder`: `JSON.parse(stackReadyLine(ready, data, 41234, 'darwin'))` equals
    `{ ...ready, daemonSocket: join(data, 'daemon-41234.sock') }` (every other field passes through unchanged).
  - `names the configured port's socket, not the port the daemon bound`: the same call's `daemonSocket` does not
    contain `50000`.
  - `on Windows, gives the pipe the daemon recorded`: `writeDaemonRecord(data, 41234, 50000, { pipe, pid: 4321 })`
    with `pipe = '\\\\.\\pipe\\harness-' + 'a'.repeat(32)` (written as `hookNotify.spec.ts:2781` writes one);
    `daemonSocket` of `stackReadyLine(ready, data, 41234, 'win32')` is that pipe.
  - `a daemon with nothing to dial is said, not printed as null`: `'win32'`, no record → throws with exactly
    `` `The daemon of ${dataDir} on port ${cliPort} has no socket or pipe to dial.` ``

- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/testing/stackReadyLine.spec.ts` → FAIL:
  cannot find `./stackReadyLine.js`. Commit the spec alone.

- [ ] **Step 3: Implement `stackReadyLine.ts`**: `localSocketPath(dataDir, cliPort, platform)`; null → the error above.
  Its header comment says why the line names the socket (Desktop dials it; the bound port can differ after a
  fallback). Run the spec → PASS. Commit.

- [ ] **Step 4: Change the script.**
  - Make `localDaemonFetch(dataDir, cliPort)` once, before `bootDaemon`; read status through it at `:206`.
  - `until` (`:44`): `check().catch(notYet)`.
  - The ready line (`:266`): `console.log(stackReadyLine({ machineId, workspace, localPort, remotePort, controlPort, logs: root }, dataDir, cliPort))`.
    It is printed once; after a `/restart` the socket keeps its path, which the configured port names.
- [ ] **Step 5:** `cd cli && npm run typecheck` → passes. Commit.

### Task 3: `remote-viewers-stack.ts` (4 sites and its root)

**Effort:** medium. **Depends on:** Task 1. **Verification:** V2, V4, V5d.

**Files:** Modify `cli/scripts/remote-viewers-stack.ts` (`:36`, `:89-90`, `:211-217`, `:221`, `:229-230`, `:349`,
`:355-357`).

- [ ] Root prefix `hview-` (`:36`).
- [ ] `machine()` makes `api = localDaemonFetch(data, configuredPort)` and returns
  `{ id, port, dir, data, configuredPort, api, env, boot, child }`.
- [ ] `desktop(machine: { data: string; configuredPort: number }, machineId: string)`: `openLocalDaemonWs(machine.data, machine.configuredPort)`; its three callers pass `local` or `remote`.
- [ ] `:215` through `api`, with `.catch(notYet)`; `:355` through `local.api`, `:356` through `remote.api`.
- [ ] Typecheck (this file is checked by `tsconfig.viewer-tests.json`, inside `npm run typecheck`), commit.

### Task 4: `remote-viewer-peer.ts` (2 sites)

**Effort:** medium. **Depends on:** Task 1. **Verification:** V2.

**Files:** Modify `cli/scripts/remote-viewer-peer.ts` (`:21`, `:120-121`).

- [ ] `:21`: `localDaemonFetch(env.ADAPTER_DATA_DIR, env.PORT)` and the URL on `env.PORT`.
- [ ] `:120`: `localDaemonFetch(join(root, 'data'), port)`, made once before the loop; `.catch(notYet)`.
- [ ] Typecheck, commit.

### Task 5: `share-harness-e2e.ts` (3 sites, its root and its preload's guard)

**Effort:** high. **Depends on:** Task 1. **Verification:** V2, V4, V5c.

**Files:** Modify `cli/scripts/share-harness-e2e.ts` (`:28`, `:54-60`, `:112-113`, `:180-212`, `:221-223`, the
`Peer.connect` callers at `:210, 292, 293, 314, 323, 330, 333`), `cli/scripts/share-harness-e2e-preload.cjs` (`:8`).

- [ ] Root prefix `hshare-`; the preload's guard checks `startsWith('hshare-')` (it refuses to fake a home outside this
  script's own root, so the two change together).
- [ ] `daemonPort(label, env)`: status through `localDaemonFetch(env.ADAPTER_DATA_DIR!, Number(env.PORT))`, made before
  `until`; `.catch(notYet)`.
- [ ] `machines` rows gain `data` and `configuredPort`; `Peer.connect(machine: { data: string; configuredPort: number }, machineId, shareId?)` opens `openLocalDaemonWs(machine.data, machine.configuredPort)`; every caller passes the
  machine row instead of its port.
- [ ] `:221`: the `POST /api/remote-password/set` through `localDaemonFetch(host.data, host.configuredPort)`.
- [ ] Typecheck, commit.

### Task 6: `box-claim-e2e.ts` (1 site and its root)

**Effort:** medium. **Depends on:** Task 1. **Verification:** V2, V4, V5b.

**Files:** Modify `cli/scripts/box-claim-e2e.ts` (`:34`, `:45`, `:113`).

- [ ] Root prefix `hbox-`.
- [ ] `daemonStatus`: `localDaemonFetch(join(box.home, 'data'), box.port)`.
- [ ] `until` (`:45`): `ok().catch(notYet)`.
- [ ] Typecheck, commit.

### Task 7: `spike-a-stack.ts`

**Effort:** medium. **Depends on:** Task 1. **Verification:** V2.

**Files:** Modify `cli/scripts/spike-a-stack.ts` (`:75-78`).

- [ ] `local(path)` reads bob's daemon through `localDaemonFetch(B.daemon.dataDir, B.daemon.configuredPort)`, made
  once; `:78` calls `local('/api/harness-shares')`.
- [ ] Its wait stays the e2e harness's `until` (decided above): a refusal surfaces at its 30 s bound, its reason shown.
  This task does not touch `cli/e2e/harness`.
- [ ] Typecheck, commit.

### Task 8: the four scripts at port 18473

**Effort:** medium (the same change in four files). **Depends on:** Task 1. **Verification:** V2, V3.

**Files:** Modify `cli/scripts/pause-resume-e2e.mts:29`, `cli/scripts/relay-sealed-e2e.mts:23`,
`cli/scripts/remote-command-e2e.mts:29`, `cli/scripts/terminal-engine-e2e.mts:29`.

- [ ] Each: `openLocalDaemonWs(env.ADAPTER_DATA_DIR, env.PORT)` in place of `new WebSocket('ws://127.0.0.1:18473/api/local-ws')`;
  the usage comment says `ADAPTER_DATA_DIR` and `PORT` name the daemon (the CLI's own variables).
- [ ] Typecheck, commit.

### Task 9: `benchmark-terminal-latency.mts`

**Effort:** medium. **Depends on:** Task 1. **Verification:** V2.

**Files:** Modify `cli/scripts/benchmark-terminal-latency.mts` (`:18`, `:57`).

**Interfaces:** Produces for Task 12: the `routeAdapter` branch keeps the exact text
`` new WebSocket(`ws://127.0.0.1:${port}/api/local-ws`, { handshakeTimeout: 10000 }) ``, on the guard's allowlist.

- [ ] `--port` default `String(env.PORT)`.
- [ ] `Peer.socket`: with a `routeAdapter` (an in-process test server, `benchmark-route.ts:168`, not the daemon) it
  stays `new WebSocket(ws://127.0.0.1:${port}/api/local-ws, { handshakeTimeout: 10000 })`; otherwise
  `openLocalDaemonWs(env.ADAPTER_DATA_DIR, daemonPort, { handshakeTimeout: 10000 })`.
- [ ] `:260` reads only `version`, a public field: unchanged (the spec's out-of-scope reads).
- [ ] Typecheck, commit.

### Task 10: `route-eval/collect.mjs` (2 sites)

**Effort:** medium. **Depends on:** Task 1. **Verification:** V3.

**Files:** Modify `cli/scripts/route-eval/collect.mjs` (`:5-6`, `:9`, `:15`), `cli/scripts/route-eval/README.md:7`.

- [ ] Import `env` (`../../src/config/env.js`) and the helper (`../../src/testing/localDaemon.js`); it runs under tsx.
- [ ] `:9` through `localDaemonFetch(env.ADAPTER_DATA_DIR, env.PORT)` on `env.PORT`; `:15` `openLocalDaemonWs(env.ADAPTER_DATA_DIR, env.PORT)`
  (the `ws` package's `onopen`/`onmessage` give text frames as strings, as Node's WebSocket did).
- [ ] The usage line (`:6`) and the README's step 1: `node --import tsx scripts/route-eval/collect.mjs <desk.json>`;
  the `:5` comment names the daemon of `ADAPTER_DATA_DIR`/`PORT` instead of `127.0.0.1:18473`.
- [ ] Commit (`.mjs` is not typechecked; V3 loads it).

### Task 11: `migration.e2e.ts` and `releaseRehearsal.e2e.ts`

**Effort:** medium (the same change in two files). **Depends on:** Task 1. **Verification:** V2, V6.

**Files:** Modify `cli/e2e/migration.e2e.ts:54-55`, `cli/e2e/releaseRehearsal.e2e.ts:53-54`.

- [ ] `status()`: `localDaemonFetch(daemon!.dataDir, daemon!.configuredPort)(url)`, and
  `.catch((error) => notYet(error) || null)`.
- [ ] Typecheck, commit.

### Task 12: the guard spec, `localDaemonGuard.spec.ts` (red then green; lands last)

**Effort:** high. **Verification:** V1, V7. **Depends on:** Tasks 1-11 (its tree scan passes only once Tasks 2-11
have moved the 21 sites; its allowlist holds Task 9's kept branch). Why last: see Decisions.

**Files:**
- Create: `cli/src/testing/localDaemonGuard.spec.ts` (the scanner is a function inside it; nothing else uses it).

**Interfaces:**
- Consumes: `sourceFiles` (`./sourceFiles.js`); the tree under `cli/scripts` and `cli/e2e`
  (`join(import.meta.dirname, '..', '..')`, as `isolatedTmux.spec.ts:149` finds `cli`).
- Inside the spec: `function bareDaemonCalls(file: string, source: string): { file: string; line: number; url: string }[]`.

**What it scans for.** Every file under `cli/scripts` and `cli/e2e` ending in `.ts`, `.mts`, `.cts`, `.js`, `.mjs` or
`.cjs` (`.ps1`, `.py`, `.sh` are other runtimes, their child items'; this spec sits in `src/testing`, outside the
scan, so its fixtures never trip it). In each file, each **call**: `fetch(` not preceded by an identifier character,
`.` or `$` (so `localDaemonFetch(...)(`, `api(`, `local.api(` and `this.fetch(` are not calls of it), or
`new WebSocket(`. Its text runs from that `(` to the matching `)`, by counting parentheses, at most 2000 characters
(a call can span lines). A call is a **finding** when its text holds a loopback daemon URL:

```ts
/(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?:\d+|\$\{[^}]*\})(?:\/api\/[\w\-/]*|\$\{[^}]*\})/
```

(scheme, a loopback host, a port as digits or `${…}`, then an `/api/` path or a path from `${…}`, which catches
`spike-a-stack.ts`'s `${port}${path}`), unless one of these holds:
- The call carries a credential: its text matches `/localHeaders\(|authorization|bearer|x-harness-local|x-harness-hook-token/i`.
  `x-adapter-local` alone is not one.
- The URL's `/api/` path is exactly `/api/health` (open on TCP, `hookServer.ts:713`), `/api/ready` or `/api/web-ws`
  (the backend's routes; the daemon serves neither).
- The file and the URL's exact text are on the allowlist.

A `ws+unix://` URL, a call through the helper, a URL built in a variable before the call, and `http.request({ host, port, path })`
are not findings: the last two are this guard's known limit (the e2e specs that use them pass `localHeaders()` or a
hook token, `deviceRoutes.e2e.ts:26`, `accountRoutes.e2e.ts:30`, `keyRoutes.e2e.ts:41`); review catches a new one.

**The allowlist** (file, the URL's exact text as the pattern matches it, why): all it must accept once Tasks 2-11
land, each found by a prototype of this scanner on the base tree:

| File | URL text | Why |
|---|---|---|
| `e2e/cli.e2e.ts` | `` http://127.0.0.1:${portOf(m)}/api/status `` | public fields only (`pid`, `corePid`) |
| `e2e/twodaemons.e2e.ts` | `` http://127.0.0.1:${port}/api/status `` | public fields only (`pid`) |
| `e2e/portHolder.e2e.ts` | `` http://127.0.0.1:${bound}/api/status `` | asks with no credential on purpose: none may reach the port's holder |
| `e2e/robustness.e2e.ts` | `` http://127.0.0.1:${daemon.port}${path} `` | `hook()`: the refusal tests, with the hook token passed in |
| `e2e/robustness.e2e.ts` | `` http://127.0.0.1:${d.port}/api/hook/does-not-exist `` | the hook token in a variable (`headers: token`) |
| `e2e/harness/appEvalCost.ts` | `` http://127.0.0.1:${port}${path} `` | the core's perf server (`x-harness-perf-token`), not the daemon's API |
| `scripts/benchmark-local-ws.mjs` | `` ws://127.0.0.1:${server.address().port}/api/local-ws `` | an in-process test server |
| `scripts/benchmark-terminal-latency.mts` | `` ws://127.0.0.1:${port}/api/local-ws `` | the `routeAdapter` branch only, an in-process test server (Task 9) |
| `scripts/benchmark-terminal-latency.mts` | `` http://127.0.0.1:${daemonPort}/api/status `` | public field only (`version`) |
| `scripts/test-core-harness-upgrade.mjs` | `` http://127.0.0.1:${port}${route} `` | a viewer's own server |

`windows-ci/opencode.mjs:58` carries `X-Harness-Local`, so it is no finding (its move is #4999's).

- [ ] **Step 1: Write the spec with a stub scanner** (`bareDaemonCalls` returns `[]`). Tests:
  - `flags a bare call to the daemon`: each of these fixtures gives exactly one finding, with its URL and line:
    - `` const status = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-adapter-local': '1' }, signal: AbortSignal.timeout(5_000) }) ``
      (today's `local-stack-peer.ts:206`);
    - `` const ws = new WebSocket('ws://127.0.0.1:18473/api/local-ws') `` (today's `pause-resume-e2e.mts:29`);
    - `` fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-adapter-local': '1' } }) `` (today's `spike-a-stack.ts:76`);
    - a call over three lines: `` fetch(\n  `http://localhost:${p}/api/machines`,\n  { method: 'POST' }) ``, its finding on line 1.
  - `passes a call that reaches the daemon as it should`: no finding for each of
    `` localDaemonFetch(data, port)(`http://127.0.0.1:${port}/api/status`) ``,
    `` local.api(`http://127.0.0.1:${local.port}/api/status`) ``,
    `` fetch(`http://127.0.0.1:${d.port}/api/status`, {\n  headers: d.localHeaders() }) ``,
    `` fetch(`http://127.0.0.1:${d.port}/api/x`, { headers: { authorization: `Bearer ${c}` } }) ``,
    `` fetch(`http://127.0.0.1:${d.port}/api/hook/x`, { headers: { 'x-harness-hook-token': t } }) ``,
    `` fetch(`http://127.0.0.1:${port}/api/health`) ``, `` fetch(`http://127.0.0.1:${b}/api/ready`) ``,
    `` new WebSocket(`ws://127.0.0.1:${b}/api/web-ws`, [token]) ``,
    `` new WebSocket(`ws+unix://${p}:/api/local-ws`) ``, `` fetch(`http://127.0.0.1:${port}/`) ``.
  - `no script or e2e file calls the daemon over bare TCP`: the scan of both folders, less the allowlist, equals `[]`;
    its message lists each `file:line url` and says to reach the daemon with `localDaemonFetch` or
    `openLocalDaemonWs` (`src/testing/localDaemon.ts`).
  - `every allowlist entry still matches a call`: each entry is found at least once (a stale entry fails).
- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/testing/localDaemonGuard.spec.ts` → FAIL:
  `flags a bare call to the daemon` (the stub finds nothing) and `every allowlist entry still matches a call`. Commit.
- [ ] **Step 3: Implement `bareDaemonCalls`** as defined above.
- [ ] **Step 4: Run it and see it pass.** Same command → PASS, every test, on the tree with Tasks 2-11. Commit.

---

## Verification

Run on this Mac (Mac Studio, macOS, no Docker, no mongod or redis) unless named otherwise. Every daemon is an isolated
one; none is the person's own (default data folder, port 18473). No test account is needed; no check touches
production.

- **V1. The specs, red then green:** `cd cli && npx vitest run src/testing/localDaemon.spec.ts` (Task 1),
  `src/testing/stackReadyLine.spec.ts` (Task 2), `src/testing/localDaemonGuard.spec.ts` (Task 12), each red on its
  spec's commit and green on the next. PR CI's CLI unit tests run them again on Linux.
- **V2. `cd cli && npm run typecheck`**: covers `scripts`, `e2e` and, through `tsconfig.viewer-tests.json`,
  `remote-viewer-peer.ts` and `remote-viewers-stack.ts` (#4954).
- **V3. A real isolated daemon on this Mac.** A root from `mktemp -d /tmp/h4989-XXXXXX`, a tmux server of its own
  (`tmux -S <root>/tmux.sock new-session -d -s keeper`), a free `PORT` (never 18473), and the environment
  `local-stack-peer.ts` gives its daemon (`daemonEnv`: data, auth, computer-id file, runtime and tmux under the root)
  with `BACKEND_WS_URL=ws://127.0.0.1:9` and `WEB_URL=http://127.0.0.1:9` (no backend). Start it from `cli/` with
  `node --import tsx src/cli.ts __run`. Then, with the same environment (so `env.ts` reads only the root):
  - **Old read:** a scratch script (in the scratchpad, never committed) polls `GET /api/status` on the bound port with
    `x-adapter-local: 1` for `connected` within a 20 s bound. Expected: it times out after 20 s, and the answer's keys
    are the cut-down ones (`credentialRequired`, no `connected`).
  - **Helper:** the same script asks `localDaemonFetch(<data>, PORT)`. Expected: the whole status at once (a few ms),
    with a `connected` key (`false`, no backend). Print the keys and the time, no values.
  - **One `.mts` script:** `npx tsx scripts/pause-resume-e2e.mts <machineId>` with `ADAPTER_DATA_DIR` and `PORT` of that
    daemon, `E2E_CWD=<root>/project`, `<machineId>` the status's `machineId`. Expected: the line
    `connected · engine=terminal`, its WebSocket open and its first frame. What follows creates a terminal in the
    isolated tmux; record how far it goes.
  - **`collect.mjs`:** `node --import tsx scripts/route-eval/collect.mjs <root>/desk.json` in the same environment.
    Expected: it loads, and its `/api/machines` request is answered over the socket (no 401); a signed-out daemon's
    answer may end it after that, which is not this item's.
  - End the daemon and tmux server by their own pids; remove the root by its exact name.
- **V4. Path measures**, printed on this Mac for each shortened root with `os.tmpdir()`: `box-claim-e2e.ts` 88,
  `share-harness-e2e.ts` 91, `remote-viewers-stack.ts` 91, `local-stack-peer.ts` 92 bytes, each at most 96. On Linux
  CI runners `TMPDIR` is `/tmp`, shorter.
- **V5. The MacBook Pro, one shared turn, tester group `macbook-stacks`** (leader, answer 2). The builder asks the
  leader for the turn once the PR is up. On the PR's head, with `cli` and `backend` dependencies installed. Disposable
  services only, never production; each script makes its own temporary root, daemons and tmux servers. The tester
  first checks the prerequisites: Docker (5a's Mongo and Redis containers); a services npm folder with
  `mongodb-memory-server` and `redis-memory-server` for `HARNESS_E2E_SERVICES_DIR` (5b, 5d); a disposable Mongo replica
  set and Redis written to a JSON file for `HARNESS_SHARE_E2E_SERVICES` (5c); Chrome, tmux and ffmpeg (5c, 5d); the
  store dependencies `docs/plans/2026-09-17-004-remote-viewers.md` "Reproduce" lists (5d). A missing one: the tester
  reports which and runs the others. Each check passes when its daemon waits end and the script gets past every site
  this item changed; the tester records the lines named below (no tokens), and the logs' root on a failure.
  - **5a. `local-stack-peer.ts`:** `cd cli && HARNESS_STACK_E2E=1 npx tsx scripts/local-stack-peer.ts`. Pass: (1) it
    prints its ready JSON line, which comes only after the `daemon connection` wait (`:206`), and no
    `Timed out: daemon connection`; (2) the line has `daemonSocket`, and `test -S "<daemonSocket>"` succeeds;
    (3) `curl -s http://127.0.0.1:<controlPort>/restart` answers `{"encryptedFrames":…}` with status 200, not 500
    (`bootDaemon`'s wait passed again after a restart). End it with Ctrl-C (its `SIGINT` cleanup).
  - **5b. `box-claim-e2e.ts`:** `cd cli && HARNESS_BOX_E2E=1 HARNESS_E2E_SERVICES_DIR=<dir> npx tsx scripts/box-claim-e2e.ts`.
    Pass: `PASS blank box: daemon up, this computer only (not signed in)` (the first `daemonStatus` wait, `:113`),
    `PASS daemon restarted onto the machine id and connected to the backend` (the second), and `ALL PASS`.
  - **5c. `share-harness-e2e.ts`:** `cd cli && HARNESS_SHARE_E2E_SERVICES=<file> HARNESS_WORKSPACE_BROWSER_CHECK=<repo>/desktop/scripts/check-workspace.cjs HARNESS_SHARE_BROWSER_ORIGIN=<preview origin> HARNESS_SHARE_BACKEND_PORT=<port> npm run test:sharing-e2e`,
    with the Flutter web preview built and served as `docs/plans/2026-09-27-008-web-release-readiness.md`
    "Reproducible fixture" says (`HARNESS_API_URL=http://127.0.0.1:<port>`). Pass: `Created owner harness <id>` (the
    three `daemonPort` waits, `:58`, and the owner's `Peer.connect` WebSocket, `:113`); the workspace check's output,
    then `Owner input verified; inviting Ken and Diego` (the `:221` POST answered 200, which the script asserts); and
    the final `PASS: public/private browser links → …` line. Without the preview, `:221` is not reached: open question 1.
  - **5d. `remote-viewers-stack.ts`:** `cd cli && HARNESS_VIEWER_STACK=1 HARNESS_E2E_SERVICES_DIR=<dir> node --import tsx scripts/remote-viewers-stack.ts`
    (Chrome at its default path or `HARNESS_VIEWER_BROWSER`). Pass: `PASS revocation removes persisted peer trust and
    closes forwarded access`, which follows the `desktop selected machine` wait (`:90`), the daemon wait (`:215`) and
    the status read and revoke (`:355-357`); and `PASS all test agents deleted through real daemon RPC`.

  `desktop/test/local_stack_e2e_test.dart` dials `daemonSocket` once #4997 lands; #4963's E1 needs both, and the PR
  body says so.
- **V6. `migration.e2e.ts` and `releaseRehearsal.e2e.ts`** need a released bundle (`MIGRATION_FROM`, `REHEARSE_FROM`),
  which no workflow sets: typechecked only (V2), and the PR body says so. PR CI's `linux-e2e` runs them as changed
  files and they skip.
- **V7. The guard against the base tree.** In a scratch worktree at `c46771361d` (under the scratchpad, `node_modules`
  cloned from this checkout, removed by its exact name after), copy in the green `localDaemonGuard.spec.ts` (it needs
  only `sourceFiles.ts`, already there) and run it. Expected: `no script or e2e file calls the daemon over bare TCP` fails
  and lists 20 findings: every site of the spec's table but `benchmark-terminal-latency.mts:57`, nothing else. That
  one is masked: its URL text is the one the allowlist keeps for the `routeAdapter` branch (the guard's other known
  limit, by file and URL text, not by branch). The PR body carries the list.
- **Not run, typechecked only (V2):** `spike-a-stack.ts`, and `remote-viewer-peer.ts` (a hosted backend with a real
  account: never run for this item).
- **What PR CI does not run:** none. The branch touches no area of that table: no `src/core`, `src/services`,
  `src/harnessd` or other gated file, and no user-facing CLI flow beyond the two e2e files above.
- **Local gates:** none. `python3 scripts/local-checks.py --list` over every changed path prints `{}`.
- **Platforms:** macOS (V1, V3, V4, V7 here; V5 on the MacBook Pro), Linux (V1 in PR CI). Windows is unchanged: the
  helper defers to the pipe; V1's `Windows adds no folder check` and `on Windows, gives the pipe the daemon recorded`
  run on every platform.

## Sites beyond the table (re-check of `cli/`)

All 21 table rows match their files at the lines given. Beyond them:
- **`remote-viewers-stack.ts`'s root** is too long as well (106 bytes on this Mac): Task 3 shortens it.
- **`share-harness-e2e-preload.cjs:8`** names the root's prefix: Task 5 changes it with the root.
- **`scripts/route-eval/README.md:7`** gives `collect.mjs`'s usage: Task 10.
- **`scripts/windows-ci/opencode.mjs:58`**: a TCP WebSocket to 18473 with the installed credential. It goes to #4999
  (leader, answer 3), out of this plan; the spec lists it there.
- Left as the spec says (public fields, the refusal on purpose, or already on the socket or credential), and on the
  guard's allowlist where it scans them: `benchmark-terminal-latency.mts:260` (`version`), `e2e/twodaemons.e2e.ts:71`
  and `e2e/cli.e2e.ts:140` (`pid`, `corePid`), `e2e/agentBrowserPodman.e2e.ts:874` (curl inside a container),
  `e2e/portHolder.e2e.ts`, `e2e/robustness.e2e.ts`, `scripts/windows-cli-e2e/trust-probe.mjs`, the specs and harness
  files on `localHeaders()`, `src/e2e/harnessLocal.ts`, `scripts/windows-pty-e2e/driver.mts`,
  `scripts/windows-dial-e2e/desk.mts`, `scripts/check-connection-environment.mjs`.

## Decided (the leader's answers to the draft's questions)

1. `spike-a-stack.ts`: a refusal surfaces at the e2e harness `until`'s 30 s bound, reason shown; `cli/e2e/harness`
   stays as it is (Task 7).
2. The MacBook Pro runs `local-stack-peer.ts`, `box-claim-e2e.ts`, `share-harness-e2e.ts` and
   `remote-viewers-stack.ts` in one shared turn, tester group `macbook-stacks` (V5).
3. `cli/scripts/windows-ci/opencode.mjs:58` goes to #4999.
4. A guard spec, Task 12.
5. The ready line carries `daemonSocket` (Task 2).

## Open questions

1. `share-harness-e2e.ts:221` (the `POST /api/remote-password/set`) runs only with `HARNESS_WORKSPACE_BROWSER_CHECK`
   set, which needs Desktop's Flutter web preview built and served for that run's backend port. If the MacBook Pro
   cannot build it, is 5c accepted without the workspace check (the other two sites reached, `:221` covered by V2 and
   the helper spec's `its POST reaches the daemon`), or must the preview be built for the turn?
