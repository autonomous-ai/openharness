# The daemons e2e reaches harnessd over its socket, never bare TCP (#4996)

Child of #4989 (the same cause, in `daemons/e2e`). Builds on #4989's helper (PR #5008,
`cli/src/testing/localDaemon.ts`) and #4997's Dart helper (PR #5009); the code waits for both to merge.

## Intent

The daemons sandbox e2e (`daemons/e2e`, plain `node --test` `.mjs`, docs/research/2026-09-27-daemons-e2e.md) talks to
the sandbox's harnessd over its loopback TCP port with only `x-adapter-local: 1`. Since the daemon took a local
credential on TCP (audit H1), that header counts for nothing:
- `GET /api/status` answers cut down (`credentialRequired: true`, no `discoveryReady`, `machineId`, `daemons`), so
  `sandbox.mjs`'s `until('harnessd ready')` waits out its 90 s and the suite never starts;
- every other route, and the `/api/local-ws` upgrade, get 401 `LOCAL_CREDENTIAL_REQUIRED`.

A check that cannot start tests nothing. This item applies #4989's approved rule to the suite: a client on this
computer reaches a daemon over its Unix socket (macOS, Linux) or its pipe (Windows), never over TCP; it reads no
credential; a cut-down answer fails at once with its reason, never waited out.

## Goals

- Every site below reaches harnessd through #5008's helper (`localDaemonFetch`, `openLocalDaemonWs`) in the `.mjs`
  suite, and #5009's `desktop/test/support/daemon_e2e_transport.dart` in the Dart test. No new socket client.
- `until('harnessd ready')` ends at once when the daemon is up; a daemon the suite cannot reach over its socket ends it
  at once with the reason.
- A6, A9 and A11 again test the daemon's guard: a credentialed TCP window gets `LOCAL_SOCKET_REQUIRED` for
  `daemon_act`, `daemon_confirm` and `daemon_talk` (PM's answer A).

## Non-goals and anti-goals

- No change to the daemon, its credential check, or any product code (PM). No change to `cli/src`: the helper is
  used as #5008 merges it.
- This item adds no dependency on `store/` (no longer maintained, AGENTS.md; change of item,
  issuecomment-7548714824). Scenario A10's existing use of `store/starter` is out of scope.
- No new workflow; the suite stays opt-in (`HARNESS_DAEMONS_E2E=1`), run by hand.
- Anti-goal: a path that falls back to TCP and quietly waits out a deadline again.
- Anti-goal: a credential read from anywhere but the throwaway sandbox, or one that reaches a log, an error or an
  assertion message.

## Constraints

- **Platforms.** The suite runs on macOS and Linux (tmux, docker). Nothing here runs on Windows.
- **The socket fits.** The sandbox keeps harnessd's data folder short through its `dataLink` (`/tmp/hde2e-<id>`, a link
  to `$E2E_DIR/home/.harness/cli`): the socket is `/tmp/hde2e-<id>/data/daemon-<port>.sock`, inside the helper's
  `SOCKET_PATH_ROOM` (96 bytes).
- **Importing the helper loads `cli/src/config/env.ts`**, which reads the process's environment and moves legacy files
  of the default data folder when `ADAPTER_DATA_DIR` is not set. Every process that imports it (the test process,
  `sandbox.mjs`) sets `ADAPTER_DATA_DIR` to the sandbox's data folder first, so it never touches the person's own
  `~/.harness`.
- **`cli/node_modules` must be installed** wherever the suite or its test runs: the helper needs `tsx` (to be loaded)
  and `ws`. It already must be, for `ws` and the cli build.
- **The person's daemon is never touched:** every call names the sandbox's data folder and port.

## Approaches

The helper is TypeScript whose imports name `.js` files that are `.ts` on disk, so Node cannot load it bare from the
suite's `.mjs`.
1. **Picked: `client.mjs` loads it through tsx's `tsImport`** (`tsx/esm/api`, resolved from `cli/` with
   `createRequire`, as `client.mjs` already takes `ws`), once, lazily, after `ADAPTER_DATA_DIR` points into the
   sandbox. The run command stays `node --test daemons/e2e/daemons.e2e.test.mjs`.
2. Run the suite under `node --import tsx`: every run line changes (file header, research doc, `sandbox.mjs`'s spawn),
   and `tsx` does not resolve from the repo root, where it is not installed.
3. `store/tools/local-daemon.mjs`, a plain `.mjs` socket client: picked first, then dropped (change of item,
   issuecomment-7548714824): `store/` is no longer maintained and may only be removed, so this item must add no
   dependency on it.
4. A new `.mjs` socket client in `daemons/e2e`: a second helper; out.

## Design

### Reaching harnessd (`daemons/e2e/client.mjs`)

One lazy loader, used by every site in `client.mjs` and `sandbox.mjs`:
- Takes the sandbox `state`; its data folder is `join(state.dataLink, 'data')` and its configured port
  `state.ports.daemon`, the `ADAPTER_DATA_DIR` and `PORT` `sandbox.mjs` `harnessdEnv` gives harnessd.
- Before the first import it sets `process.env.ADAPTER_DATA_DIR` to that folder when unset, and throws when it is set
  to another folder (`env.ts` would then describe another daemon).
- Imports `cli/src/testing/localDaemon.ts` with `tsImport` once and caches the module.

The helper does the rest: it refuses at once (`LocalDaemonRefused`, with the reason) a data folder too long to hold the
socket, and an answer that came over TCP all the same (the cut-down status, a 401 `LOCAL_CREDENTIAL_REQUIRED`); a
daemon still starting fails as `fetch` does. **`until`** rethrows `LocalDaemonRefused` at once (the helper's `notYet`
rule) and waits on every other error, as today.

### Sites

| Site | Today | Change |
|---|---|---|
| `client.mjs:41-50` `http()` | `fetch` over TCP, `x-adapter-local` | `localDaemonFetch(dataDir, port)`; same URL, same `{ status, body }` result (the helper sets `x-adapter-local`) |
| `client.mjs:53-55` `machineId()` | status over TCP (cut down: no `machineId`) | unchanged code, fixed through `http()` |
| `client.mjs:57-64` `connect()`, `transport: 'unix'` (default) | `ws` on `ws+unix://` built by hand (`socketPath`) | `openLocalDaemonWs(dataDir, port)` (a `ws` WebSocket, so the frame handling stays) |
| `client.mjs:57-64` `connect()`, `transport: 'tcp'` | `ws://127.0.0.1:<port>/api/local-ws`, no credential: 401 | see "The guard's own tests" |
| `client.mjs:31-39` `until()` | catches every error and waits on | rethrows `LocalDaemonRefused` at once |
| `daemons.e2e.test.mjs:237, 599, 647, 702` | `http(S(), 'GET', '/api/status').body.daemons` | unchanged code, fixed through `http()` |
| `sandbox.mjs:262-265` harnessd ready | `fetch` status over TCP, `discoveryReady` | `http(state, 'GET', '/api/status')` from `client.mjs` |
| `sandbox.mjs:62-69` its own `until` | swallows every error (`catch { /* not yet */ }`) | goes: `sandbox.mjs` imports `until` (and `http`) from `client.mjs`, keeping its 250 ms poll where it passes one, so the refusal ends `harnessd ready` at once |
| `desktop_zoo_e2e_test.dart:45-50` | `ApiClient` with no `localTransport` | `localTransport: e2eDaemonTransport(port:, socketPath: HARNESS_DAEMONS_E2E_SOCKET, noSocket: …)` |
| `daemons.e2e.test.mjs:191-200` `desktopCheck` | passes `HARNESS_DAEMONS_E2E_PORT` | also passes `HARNESS_DAEMONS_E2E_SOCKET`, the sandbox's socket path |

The planner re-checks each site against its file and lists any it finds beyond these (a `fetch`, `http.request` or
`WebSocket` to the daemon's port in `daemons/e2e`). Out of scope: `sandbox.mjs:168` (the backend's `/api/ready`, not a
daemon), `sandbox.mjs:287, 291` (`lsof` on the port, not a client), `sandbox.mjs status` printing the socket path.

### The guard's own tests (A6, A9, A11; PM's answer A)

`connect(state, { transport: 'tcp' })` stays, for these three scenarios only, on the `ws` package as today. It opens
the TCP WebSocket with the sandbox daemon's own credential in `X-Harness-Local`, as `cli/e2e/harness/client.ts:64` does
for its `tcp` windows:
- read from `<dataDir>/hook-credential`, only after checking that the file's real path (links resolved) lies inside
  the real path of `$E2E_DIR`; otherwise it throws, naming the path, never the content;
- never printed, logged, or put in an error or an assertion message;
- each of the three scenarios carries a comment saying why: a test of the daemon's guard, not a client;
- each asserts `LOCAL_SOCKET_REQUIRED` exactly (they already do), so a 401 coming first fails it.

### The Dart test

`desktop_zoo_e2e_test.dart` imports `support/daemon_e2e_transport.dart` (relative to the desktop build's `test/`, where
the suite copies it; #5009 puts it there) and hands `ApiClient` its `localTransport`. With no
`HARNESS_DAEMONS_E2E_SOCKET`, it fails at once naming the variable. Its header gives the new variable and says the
desktop build needs #5009.

### Docs

The `daemons.e2e.test.mjs` header and docs/research/2026-09-27-daemons-e2e.md say that the suite reaches harnessd over
its socket, that `cli/node_modules` must be installed, and the new Dart variable. The run command is unchanged.

## Verification

1. **Red then green, at `client.mjs`**: a new `daemons/e2e/client.test.mjs` (`node --test`), added to `daemons-checks`
   in `ci.yml` beside the other `daemons` tests (it runs on Linux there). That job installs nothing today: it gains the
   cli's dependencies (`npm ci --ignore-scripts` in `cli/`, cached by `setup-node`), which the helper needs. The read
   from `daemons/e2e` into `cli/src/testing/` and `cli/package.json` is declared where `scripts/ci-plan.py` wants a
   cross-read declared, so a change to the helper runs this test too. A fake daemon in a short temp folder answers as
   `hookServer.ts` and `localWsServer.ts` do (as #5008's `localDaemon.spec.ts` builds one): the whole status and the
   `/api/local-ws` upgrade on its Unix socket at `<data>/daemon-<port>.sock`; on TCP the cut-down status and 401s, and
   the upgrade only with the right `X-Harness-Local`.
   - **Red:** today's `http()` gets no `machineId`; today's `until` waits out a short bound on the cut-down status.
   - **Green:** `http()` gets the whole status and a `POST` succeeds; the default `connect()` opens over the socket and
     gets a frame; a data folder too long for its socket, and a TCP-only answer, make `http()` and `until` fail at once
     with the helper's reason.
   - **The loader:** `ADAPTER_DATA_DIR` set to another folder is refused.
   - **The credential guard:** a `hook-credential` whose real path is outside `E2E_DIR` (a link out) is refused,
     without its content in the error; inside, the TCP upgrade carries it.
2. **The whole suite on this Mac** (docker, tmux; `HARNESS_DAEMONS_E2E=1`, `E2E_DIR` a scratch folder), every
   scenario, with `E2E_OLD_CLI` and `E2E_OLD_BACKEND` built from `origin/main` by `daemons/e2e/build-ref.sh` so the C
   (mixed versions) scenarios run too: the sandbox comes up past `harnessd ready`, and every scenario that goes through
   `http()` or `connect()` passes, A6, A9 and A11 included. A scenario that fails for a reason this item did not touch
   is named in the PR body with its line, not fixed here. (Builder's call: an old ref from before the daemon had its
   socket in the data folder is out of scope; `origin/main` has it.)
3. **The Dart test**, `D1` to `D4` (the same Dart file) with `E2E_DESKTOP` a desktop build that has #5009 and `E2E_FLUTTER`: each passes. If no
   such build is at hand, the PR body says so, and `flutter analyze` of the copied file in a checkout with #5009
   stands in.
4. **Local gates:** whatever `scripts/local-checks.py` names for the changed paths.

## Left to the planner

- Names under the Naming System (the loader), and whether `socketPath()` survives.
- Whether `client.test.mjs` copies pieces of `cli/src/testing/localDaemon.spec.ts`'s fake (it cannot import a vitest
  spec; a copied fake in a test is fine).
- The order of tasks. The `.mjs` part needs #5008 merged (the helper), the Dart part #5009; a task that needs neither
  may land before the item parks.
