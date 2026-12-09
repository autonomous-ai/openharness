# The daemons e2e reaches harnessd over its socket, never bare TCP (#4996)

Child of #4989 (the same cause, in `daemons/e2e`). Reuses the plain `.mjs` socket client
`store/tools/local-daemon.mjs` (as #4998 does) and #4997's Dart helper (PR #5009); the Dart part waits for #5009.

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

- Every site below reaches harnessd through an existing helper: `store/tools/local-daemon.mjs` in the `.mjs` suite,
  #5009's `desktop/test/support/daemon_e2e_transport.dart` in the Dart test. No new socket client.
- `until('harnessd ready')` ends at once when the daemon is up; a daemon the suite cannot reach over its socket ends it
  at once with the reason.
- A6, A9 and A11 again test the daemon's guard: a credentialed TCP window gets `LOCAL_SOCKET_REQUIRED` for
  `daemon_act`, `daemon_confirm` and `daemon_talk` (PM's answer A).

## Non-goals and anti-goals

- No change to the daemon, its credential check, or any product code (PM). No change to `cli/src` or to
  `store/tools/local-daemon.mjs` (its copies are pinned by `store/tools/port-holder.test.mjs`).
- No new workflow; the suite stays opt-in (`HARNESS_DAEMONS_E2E=1`), run by hand.
- Anti-goal: a path that falls back to TCP and quietly waits out a deadline again.
- Anti-goal: a credential read from anywhere but the throwaway sandbox, or one that reaches a log, an error or an
  assertion message.

## Constraints

- **Platforms.** The suite runs on macOS and Linux (tmux, docker). Nothing here runs on Windows.
- **The socket fits.** The sandbox keeps harnessd's data folder short through its `dataLink` (`/tmp/hde2e-<id>`, a link
  to `$E2E_DIR/home/.harness/cli`): the socket is `/tmp/hde2e-<id>/data/daemon-<port>.sock`, inside the 96 bytes
  `local-daemon.mjs` allows.
- **The person's daemon is never touched:** every call passes the sandbox's env (`ADAPTER_DATA_DIR`, `HOME`) to the
  helper, never the test process's own.

## Approaches

1. **Picked: `store/tools/local-daemon.mjs`** (`daemonFetch`, `DaemonWebSocket`, `daemonSocketPath`). Plain `.mjs`, no
   dependencies, already reused across components (#4998 too). It takes the daemon's env as an argument, so it needs no
   change to the test process's environment and loads nothing of the CLI's. Its one gap: where the data folder is too
   long for a socket it falls back to Node's `fetch` / `WebSocket` on the TCP URL. The suite closes that gap with one
   up-front check (below). Over the socket the daemon never answers cut down, so the cut-down answer cannot reach the
   suite once that check holds.
2. #5008's `cli/src/testing/localDaemon.ts`, loaded through tsx's `tsImport`. It also refuses a cut-down answer after
   the fact, but it is TypeScript that the `.mjs` suite can load only through tsx, and importing it loads
   `cli/src/config/env.ts`, which moves legacy files of the default data folder unless the test process's
   `ADAPTER_DATA_DIR` is set first. More moving parts for the same result here, and it waits for #5008.
3. A new small `.mjs` socket client in `daemons/e2e`: a second helper; out.

The leader asked for 1 if it covers the suite's needs (issuecomment-7548118754); it does.

## Design

### Reaching harnessd (`daemons/e2e/client.mjs`)

`client.mjs` imports `daemonFetch`, `DaemonWebSocket` and `daemonSocketPath` from `../../store/tools/local-daemon.mjs`.

- **The sandbox's env**: `{ ADAPTER_DATA_DIR: join(state.dataLink, 'data'), HOME: join(E2E_DIR, 'home') }`, the values
  `sandbox.mjs` `harnessdEnv` gives harnessd. One function builds it, from `state` (and `E2E_DIR`).
- **The up-front check** (one function, used before every call): `daemonSocketPath(port, env)` must equal
  `join(dataDir, 'daemon-<port>.sock')`. Anything else (null, or a short path elsewhere) means the helper would fall
  back to TCP or dial a socket the sandbox does not own: it throws at once an error whose message names the data
  folder and says the socket does not fit there. This error is of a kind `until` recognises.
- **`until`** rethrows that error at once instead of waiting on (a daemon still starting, whose socket is missing,
  keeps the wait going as today, with the helper's "socket is missing" as the last reason on timeout).

### Sites

| Site | Today | Change |
|---|---|---|
| `client.mjs:41-50` `http()` | `fetch` over TCP, `x-adapter-local` | the check, then `daemonFetch(url, { method, headers, body, env })`; same URL, same `{ status, body }` result; `x-adapter-local` stays (the local API's CSRF gate asks it over the socket too) |
| `client.mjs:53-55` `machineId()` | status over TCP (cut down: no `machineId`) | unchanged code, fixed through `http()` |
| `client.mjs:57-64` `connect()`, `transport: 'unix'` (default) | `ws` on `ws+unix://` built by hand (`socketPath`) | the check, then `new DaemonWebSocket(url, { env })`; the frame handling moves from `ws`'s `.on('message', (data, isBinary))` to the helper's `addEventListener('message', (e) => e.data)` (text only; the suite already ignores binary), `open`, `error`, `close` likewise |
| `client.mjs:57-64` `connect()`, `transport: 'tcp'` | `ws://127.0.0.1:<port>/api/local-ws`, no credential: 401 | see "The guard's own tests" |
| `client.mjs:31-39` `until()` | catches every error and waits on | rethrows the check's error at once |
| `daemons.e2e.test.mjs:237, 599, 647, 702` | `http(S(), 'GET', '/api/status').body.daemons` | unchanged code, fixed through `http()` |
| `sandbox.mjs:262-265` harnessd ready | `fetch` status over TCP, `discoveryReady` | `http(state, 'GET', '/api/status')` from `client.mjs` |
| `sandbox.mjs:62-69` its own `until` | swallows every error (`catch { /* not yet */ }`) | goes: `sandbox.mjs` imports `until` (and `http`) from `client.mjs`, keeping its 250 ms poll where it passes one, so the refusal ends `harnessd ready` at once |
| `desktop_zoo_e2e_test.dart:45-50` | `ApiClient` with no `localTransport` | `localTransport: e2eDaemonTransport(port:, socketPath: HARNESS_DAEMONS_E2E_SOCKET, noSocket: …)` |
| `daemons.e2e.test.mjs:191-200` `desktopCheck` | passes `HARNESS_DAEMONS_E2E_PORT` | also passes `HARNESS_DAEMONS_E2E_SOCKET`, the sandbox's socket path |

The planner re-checks each site against its file and lists any it finds beyond these (a `fetch`, `http.request` or
`WebSocket` to the daemon's port in `daemons/e2e`). Out of scope: `sandbox.mjs:168` (the backend's `/api/ready`, not a
daemon), `sandbox.mjs:287, 291` (`lsof` on the port, not a client), `sandbox.mjs status` printing the socket path.

### The guard's own tests (A6, A9, A11; PM's answer A)

`connect(state, { transport: 'tcp' })` stays, for these three scenarios only. It opens the TCP WebSocket with Node's
built-in `WebSocket` (Node 22 and later take `{ headers }`, as `local-daemon.mjs`'s own fallback does; CI runs Node 24),
so `client.mjs` no longer loads the `ws` package and `sandbox.mjs` can import it with nothing installed. It sends the
sandbox daemon's own credential in `X-Harness-Local`, as `cli/e2e/harness/client.ts:64` does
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
its socket, and give the new Dart variable. The run command is unchanged.

## Verification

1. **Red then green, at `client.mjs`**: a new `daemons/e2e/client.test.mjs` (`node --test`), added to `daemons-checks`
   in `ci.yml` beside the other `daemons` tests (it runs on Linux there). A fake daemon in a short temp folder answers
   as `hookServer.ts` and `localWsServer.ts` do: the whole status and the `/api/local-ws` upgrade on an owner-only
   Unix socket at `<data>/daemon-<port>.sock`; on TCP the cut-down status and 401s, and the upgrade only with the
   right `X-Harness-Local`.
   - **Red:** today's `http()` gets no `machineId`; today's default `connect()` and `until` on the status are shown
     against the same fake.
   - **Green:** `http()` gets the whole status and a `POST` succeeds; the default `connect()` opens over the socket and
     gets a frame; a data folder too long for its socket makes `http()` and `until` fail at once with the reason, and
     the fake's TCP port hears nothing.
   - The test needs nothing installed (`daemons-checks` runs bare `node --test`): the fake's socket answers the
     WebSocket upgrade by hand (a `101` with the accept key, then one text frame), with no `ws` server.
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

- Names under the Naming System (the env builder, the check, its error), and whether `socketPath()` survives.
- Whether `client.test.mjs` copies pieces of `cli/src/testing/localDaemon.spec.ts`'s fake (it cannot import a vitest
  spec; a copied fake in a test is fine).
- The order of tasks. The `.mjs` part needs nothing unmerged; the Dart part waits for #5009.
