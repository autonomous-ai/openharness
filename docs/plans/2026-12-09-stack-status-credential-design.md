# Scripts reach the daemon over its socket, never bare TCP (#4989)

## Intent

The `cli` end-to-end and stack scripts wait on, read from and talk to Harness daemons over the loopback TCP port with
only `x-adapter-local: 1`. Since the daemon took a local credential on TCP (lib/localCredential.ts, audit H1), that
header counts for nothing:
- `GET /api/status` answers cut down: `credentialRequired: true` plus who the daemon is (`hookServer.ts`
  `PUBLIC_STATUS_FIELDS`). It has no `connected`, `discoveryReady`, `backendUrl`, `signedIn`, `machineId` or
  `harnessd`, so a wait on any of them never ends.
- Every other route gets 401 `LOCAL_CREDENTIAL_REQUIRED`.
- The `/api/local-ws` upgrade gets 401 (`localWsServer.ts`).

The checks that cover remote viewers, sharing, box claim and the local stack therefore cannot start, and a check that
cannot start tests nothing. #4963's plan check E1 starts `local-stack-peer.ts`; its final review found this.

## The rule

A client on this computer reaches a daemon the way the CLI does (lib/localTransport.ts): over the daemon's Unix socket
on macOS and Linux, and over its pipe on Windows. It never uses the TCP port. Over the socket no credential is read or
sent. This item applies the rule to `cli`. The other components apply it in their own runtimes, as child items (below).

## Goals

- Every one of the 21 `cli` sites below reaches its daemon through one helper built on `daemonFetch` and
  `openLocalWs`.
- Each wait ends: on success at once; on a daemon reached without its socket, with an error that says so, within the
  wait's existing bound.
- The red evidence: a stack start that hangs today, cut by a bounded timeout. The green: the same start returns.

## Non-goals and anti-goals

- No change to the daemon, its credential check or any product code; no new workflow.
- No credential read for this: the socket needs none. Nothing here prints, logs or passes a credential on a command
  line (PM). The `cli/e2e` harness's own `localHeaders()` stays as it is for the specs that already use it.
- Anti-goal: a helper that falls back to TCP and quietly waits out a deadline again.

## Approaches

Across the repository, about 36 sites in 7 components and 6 runtimes break the same way. Only TS run under tsx or
vitest can import `cli/src/lib/localTransport.ts`.
- **A. Everything in one item.** One pull request across 7 components; Desktop, the OS VM workflows and Windows all gate it.
- **B. `cli` here, one child item per other component (picked by the leader).** The same rule, each child with its
  runtime's helper, each verified where it runs.
- **C. All JS and TS here through one shared `.mjs`.** A cross-component module store already holds four copies of;
  more coupling for little gain.

Within `cli`: call `daemonFetch` and `openLocalWs` directly at each site, or through one small helper. The helper wins,
because the bounded refusal of a cut-down or TCP answer must be written once, not 21 times.

## Design

**Helper: `cli/src/testing/localDaemon.ts`** (the planner may pick the name under the Naming System), for scripts and
e2e specs:
- `localDaemonFetch(dataDir, configuredPort): typeof fetch`: `daemonFetch(dataDir, configuredPort)`, plus two checks.
  - **Before sending**, on macOS and Linux: the daemon's socket must lie inside the data folder (its full path fits
    the platform's limit, as `src/testing/socketPathRoom.ts` `assertSocketPathFits` checks for the e2e harness). If it
    does not fit, the helper throws at once, naming the folder. The reason: a socket that does not fit falls back to a
    folder under the daemon's own home (`lib/localSocket.ts` `socketPathIn`, `homedir()`). A script that gives its
    daemon another `HOME` (`box-claim-e2e.ts`) or fakes it (`share-harness-e2e.ts`, through its preload) cannot know
    that folder. It would compute its own, which fits, and wait on a socket that never appears: the anti-goal.
  - **After the answer**: a 401 `LOCAL_CREDENTIAL_REQUIRED`, or a status answer with `credentialRequired: true`, throws
    the same kind of error. It is never retried.
  - A socket that does not exist yet (a daemon still starting) fails as fetch fails today, so the existing wait loops
    keep waiting until their deadline.
- `openLocalDaemonWs(dataDir, configuredPort): WebSocket` (the `ws` package): `openLocalWs` with
  `(url, headers) => new WebSocket(url, { headers })`, with the same up-front refusal of a data folder too long for a
  socket.
- Scripts whose data folder is too long for that check today (with `TMPDIR` at 49 characters on macOS,
  `box-claim-e2e.ts` comes to about 99 and `share-harness-e2e.ts` to about 102, against 96) shorten their temporary
  root or data folder so the socket fits. The planner measures each script's path. No change to `cli/src/lib`.
- The URL each site already uses (`http://127.0.0.1:<port>/api/...`) stays. `daemonFetch` sends it over the socket when
  the port is the configured one or the one in the daemon's record.

**Guard: `cli/src/testing/localDaemonGuard.spec.ts`.** A unit spec scans `cli/scripts` and `cli/e2e` (TS and JS) for a
`fetch(` or `new WebSocket(` whose arguments hold a loopback URL to an `/api/` path, and fails on one that carries no
credential (`localHeaders()`, a bearer, `X-Harness-Local`, the hook token; `x-adapter-local` alone is none). It lets
through calls through the helper, `ws+unix`, `/api/health` and the backend's `/api/ready` and `/api/web-ws`, and an
explicit allowlist by file and URL: the public-field status reads, the refusal tests on purpose (`portHolder`,
`robustness`) and in-process test servers. A URL built in a variable before the call, and `http.request`, are its known
limit. It lands once the 21 sites have moved.

**The developer's own daemon**: the sites that read the daemon at 18473 take its data folder and port as the CLI does
(`src/config/env.ts` `env.ADAPTER_DATA_DIR` and `env.PORT`). An `ADAPTER_DATA_DIR` and `PORT` in the environment
therefore point them at an isolated daemon, which is how they are verified here. They never touch the person's own
daemon during this item.

**Sites (21)**

| Site | Today | Change |
|---|---|---|
| `cli/scripts/local-stack-peer.ts:206` | status `connected`, TCP | helper, `dataDir`, `cliPort` |
| `cli/scripts/remote-viewers-stack.ts:90` | `/api/local-ws`, TCP | `openLocalDaemonWs`, `data`, `configuredPort` |
| `cli/scripts/remote-viewers-stack.ts:215` | status `connected && discoveryReady` | helper |
| `cli/scripts/remote-viewers-stack.ts:355-357` | status `fingerprint`, then `POST /api/revoke` | helper (two sites) |
| `cli/scripts/remote-viewer-peer.ts:21` | the developer's daemon: status `backendUrl`, `webUrl` | helper, `env.ADAPTER_DATA_DIR`, `env.PORT` |
| `cli/scripts/remote-viewer-peer.ts:120` | status `connected && discoveryReady` | helper, `join(root,'data')`, `port` |
| `cli/scripts/share-harness-e2e.ts:58` | status `connected` | helper, `data`, `configuredPort` |
| `cli/scripts/share-harness-e2e.ts:113` | `/api/local-ws` | `openLocalDaemonWs` |
| `cli/scripts/share-harness-e2e.ts:221` | `POST /api/remote-password/set` | helper |
| `cli/scripts/box-claim-e2e.ts:113` | status `signedIn`, `machineId`, `connected`, no header | helper, `join(home,'data')`, `box.port` |
| `cli/scripts/spike-a-stack.ts:75-78` (`local()`) | `GET /api/harness-shares` | helper, `B.daemon.dataDir`, `configuredPort` |
| `cli/scripts/benchmark-terminal-latency.mts:57` | `/api/local-ws` on `--port` (default 18473) | `openLocalDaemonWs`, `env.ADAPTER_DATA_DIR`, `--port` |
| `cli/scripts/pause-resume-e2e.mts:29` | `/api/local-ws` at 18473 | `openLocalDaemonWs`, `env.ADAPTER_DATA_DIR`, `env.PORT` |
| `cli/scripts/relay-sealed-e2e.mts:23` | same | same |
| `cli/scripts/remote-command-e2e.mts:29` | same | same |
| `cli/scripts/terminal-engine-e2e.mts:29` | same | same |
| `cli/scripts/route-eval/collect.mjs:9` | `GET /api/machines` at 18473 | helper; the script runs under tsx (`node --import tsx`), and its usage line says so |
| `cli/scripts/route-eval/collect.mjs:15` | `/api/local-ws` at 18473 (Node's built-in WebSocket) | `openLocalDaemonWs` |
| `cli/e2e/migration.e2e.ts:55` | status `harnessd.*` | helper, `daemon.dataDir`, `daemon.configuredPort` |
| `cli/e2e/releaseRehearsal.e2e.ts:54` | same | same |

The `remote-viewers-stack.ts:355-357` row is two sites, which gives 21. The 22nd counted earlier,
`windows-ci/check-install.ps1`, needs a Windows runner and goes to a child. The planner re-checks each site against
its file and lists any it finds beyond these.

**Children, one item each, opened by the leader:**
- **`daemons/e2e`** (#4996): `client.mjs:43` `http()` (every route), `:54` status `machineId`, `:63-64` TCP WebSocket;
  `daemons.e2e.test.mjs:237, 599, 647, 702` status `daemons`; `sandbox.mjs:263` status `discoveryReady`;
  `desktop_zoo_e2e_test.dart:46-48` (`ApiClient` without a `localTransport`).
- **`desktop`** (#4997):
  - `test/local_stack_e2e_test.dart:106-110` and `test/session_search_daemon_e2e_test.dart:63`: under
    `flutter test`, `kUnderTest` makes `LocalDaemonTransport.detect` drop the socket and the credential, so `WsConn`
    dials the port bare. They need an explicit `localTransport`.
  - `scripts/start-terminal-local-manual.sh:175, 187, 197` and `scripts/test-terminal-prod-e2e.sh:175-178`: curl,
    which can use `--unix-socket`.
  - `tool/native_benchmark/connected_stack.mjs:163-174`: status, then the WebSocket.
- **`os/tests`** (#4998): `memory_guest.py:27` (`os-memory.yml`), `runtime_native.py:264` (`os-runtime.yml`),
  `dsh/exercise.mjs:21, 24` (`os.yml`, dsh).
- **`samples` and `windows-ci`** (#4999): `samples/hackathon-fo/02-desk-assistant/mail_to_fo.py:263-272`;
  `cli/scripts/windows-ci/check-install.ps1:22-24` (failure diagnosis in `windows.yml`, so it belongs to Windows CI's
  pipe; it sits in `cli` but needs a Windows runner); `cli/scripts/windows-ci/opencode.mjs:58` (a TCP WebSocket to
  18473 that reads and sends the installed credential; Windows CI only).

**Out of scope:**
- `tui/tests/viewer-live.mjs:88, 192, 336`: the user's standing word is that the team no longer maintains `tui/`.
  No child item.
- Text only: the instruction `remote-viewer-live.ts:165` prints, and the curl examples in older `docs/plans`.
- Sites that read only public fields or test the refusal on purpose (`portHolder.e2e.ts`, `robustness.e2e.ts`,
  `trust-probe.mjs`, the `pid` and `version` reads).

## For #4963

E1 runs `desktop/test/local_stack_e2e_test.dart` over `local-stack-peer.ts`. This item makes the peer's daemon wait
end. The Dart test's own local route (`:106`, a bare TCP `WsConn`) still fails until the `desktop` child (#4997) lands.
E1 needs both, so the PR body says so.

`local-stack-peer.ts`'s ready line (the JSON line it prints when ready) also gives `daemonSocket`: the daemon's
socket path, `unixSocketPath(dataDir, cliPort)`, or on Windows the pipe the daemon recorded in `daemon-<cliPort>.json`.
The Dart test dials it instead of guessing from the bound port, which can differ after a fallback. A small module,
`cli/src/testing/stackReadyLine.ts`, builds the line so a spec can test it without starting the stack.

## Verification

1. **Red then green, at the helper:** a spec with a fake daemon. It answers the whole status and takes the
   `/api/local-ws` upgrade on a Unix socket at `unixSocketPath(dataDir, port)`. On TCP it answers the cut-down status,
   and 401 for the rest and for the upgrade, as `hookServer.ts` and `localWsServer.ts` do.
   - **Red:** the scripts' read today (`fetch` with `x-adapter-local`) gets no `connected`, and the TCP `ws` gets 401.
   - **Green:** the helper gets the whole status, its `POST` succeeds and its WebSocket opens.
   - **Refusals:** a data folder too long for a socket, and a TCP-only answer, each throw at once with the reason.
   - **The ready line:** a spec of `stackReadyLine` gives the socket of the configured port (not the bound one), and the
     recorded pipe on Windows.
   - **The guard:** its scanner flags today's sites as fixtures, and the tree passes once they have moved.
2. **`npm run typecheck`** (it covers `scripts` and `e2e`, #4954).
3. **A real isolated daemon on this Mac** (`__run`, a temporary data folder and `PORT`, no backend):
   - The old read waits out a bounded 20 s for `connected`. The helper returns the whole status at once
     (`connected: false`).
   - One of the `.mts` scripts, pointed at that daemon by `ADAPTER_DATA_DIR` and `PORT`, gets its WebSocket open and
     its first frame.
4. **Another machine:** the MacBook Pro, in one shared turn of its own tester group (`macbook-stacks`), which the
   builder asks the leader for once the PR is up. It runs `local-stack-peer.ts` (`HARNESS_STACK_E2E=1`),
   `box-claim-e2e.ts`, `share-harness-e2e.ts` and `remote-viewers-stack.ts`, on disposable services only, never
   production. Each passes when its daemon waits end and the script gets past every site this item changed; the plan
   names the output line that proves each. The Desktop test's local route is the `desktop` child's.
5. **`migration.e2e.ts` and `releaseRehearsal.e2e.ts`** run only against a released bundle (`MIGRATION_FROM`,
   `REHEARSE_FROM`), which no workflow sets. Here they are typechecked only, and the PR body says so. The daemon has
   served its full status over its socket since well before the local credential existed, so an older release still
   answers there.
6. **Local gates:** whatever `scripts/local-checks.py` names for the changed paths.

A refusal in `spike-a-stack.ts` surfaces at the e2e harness `until`'s 30 s bound, its reason shown: the shared harness
file stays as it is.

Platforms: macOS and Linux, where these scripts run (tmux). On Windows, `daemonFetch` and `openLocalWs` take the pipe,
unchanged.
