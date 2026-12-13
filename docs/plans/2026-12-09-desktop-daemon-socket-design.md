# Desktop's daemon checks reach the daemon over its socket, never bare TCP (#4997)

## Intent

Desktop's end-to-end tests and scripts talk to a Harness daemon over the loopback TCP port with no credential
(`x-adapter-local: 1` at most). Since the daemon took a local credential on TCP (`cli/src/lib/localCredential.ts`,
audit H1), such a client gets a cut-down `GET /api/status` (`credentialRequired: true` and who the daemon is, nothing
else), 401 `LOCAL_CREDENTIAL_REQUIRED` on every other route, and 401 on the `/api/local-ws` upgrade. The checks
therefore wait out their deadline or fail before they test anything. A check that cannot start tests nothing.

This is a child of #4989 (approved). #4989 fixes the same cause in `cli`; this item fixes it in `desktop`. #4963's
plan check E1 runs `desktop/test/local_stack_e2e_test.dart` and needs both.

## The rule (from #4989's approved spec)

A client on this computer reaches a daemon over its Unix socket (macOS, Linux) or its pipe (Windows), never over TCP.
It reads no credential. A cut-down answer fails at once with its reason; it is never waited out.

## Goals

- The Desktop sites below reach their daemon over the socket (the pipe on Windows) and read no credential. The
  production-only script whose test never existed is deleted.
- Each check that reaches a daemon in the wrong way, or reaches no socket at all, fails at once and says why.
- Red then green: each changed check fails today against an isolated daemon and passes after.

## Non-goals and anti-goals

- No change to product code: `lib/` stays as it is, including what `kUnderTest` does for the app (PM, #4997).
- No change to the daemon or its credential check. No new workflow.
- No change to `cli/` here. The fixture's `daemonSocket` field is #4989's (leader, Q1).
- Anti-goal: a check that falls back to TCP, or reads the credential to make TCP work.
- Anti-goal: running anything against production. `test-terminal-prod-e2e.sh` runs only against the person's own
  joined daemon. It is never run in this item, not even held for the user (leader, Q2).

## Approaches

1. **Each site uses the transport its runtime already has (chosen).** Dart tests pass the app's own
   `LocalDaemonTransport` explicitly. Bash uses `curl --unix-socket`, with the socket path asked of the cli checkout
   the script already runs. Node uses `http.request({ socketPath })` and `ws+unix:`.
2. **Read the credential and keep TCP.** The daemon would answer, but it breaks the rule and the PM's word (no
   credential read), and the port is the thing audit H1 took away from clients.
3. **Derive the local stack's socket from the fixture's `logs` and `localPort`.** Desktop only, but the socket is
   named for the configured port, and after a fallback or a `/restart` the bound port differs. Leader ruled it out.

## Design

### Dart tests

**One test helper**, `desktop/test/support/daemon_e2e_transport.dart` (the planner may pick the name under the Naming
System): it builds the `LocalDaemonTransport` an e2e test passes to `WsConn.localTransport`.
- macOS and Linux: `LocalDaemonTransport(candidate: () => socketPath)`. A non-null `candidate` makes `portAllowed`
  false, so `WsConn` dials the socket and never the port (`ws_conn.dart` `_localSocket`, `_connectLocalPort`).
- Before the first connect it checks that `socketPath` is a Unix socket
  (`FileSystemEntity.typeSync(path, followLinks: false) == unixDomainSock`). If not, it fails at once naming the path,
  instead of letting `WsConn` retry until the test's 25-second wait runs out.
- A null socket path (no socket can exist for that daemon) fails at once with that reason. It never falls back to
  TCP.
- Windows: `LocalDaemonTransport(trustedPipe: TrustedPipe.forPort(port, environment: …))`, the app's own proven
  pipe. Neither test runs on Windows today (see Platforms), so this branch is typechecked only.

**`test/local_stack_e2e_test.dart`** (local route, `:106-110`): the socket path is the fixture's ready-line field
`daemonSocket` (`unixSocketPath(dataDir, cliPort)`), which #4989 adds to `cli/scripts/local-stack-peer.ts`.
- A ready line without `daemonSocket` fails at once: "the fixture names no daemon socket (needs #4989)".
- The `remote` route dials the fixture's own bridge (`remotePort`), a plain WebSocket server that is not the daemon.
  It stays as it is, with no transport.
- After `/restart` the socket keeps its name (the configured port), so a reconnect finds it again.

**`test/session_search_daemon_e2e_test.dart`** (`:63`): it already has `HARNESS_SEARCH_E2E_PORT` and
`HARNESS_SEARCH_E2E_HOME`. The socket path is `defaultDaemonSocketPath(port, environment: {'HOME': home})`. That is
the app's own rule, the short hashed folder included, and matches a daemon run with that `HOME` and `PORT`. It is the
isolated setup in `docs/research/2026-09-26-session-search.md`.

### Bash scripts

**One sourced file, `desktop/scripts/daemon-socket.sh`** (the planner may pick the name), used by `start-terminal-local-manual.sh` and the verification script:
- `daemon_socket <cli dir> <data dir> <port>` prints the daemon's socket path. It asks the cli checkout the script
  already uses, with one `tsx` call over `cli/src/lib/localSocket.ts` `unixSocketPath(dataDir, port)`. If there is no
  path (the home is too long as well), it fails at once.
  Bash cannot compute the path itself. On macOS, `start-terminal-local-manual.sh`'s data folder
  (`$TMPDIR/terminal-local-manual.XXXXXX/adapter-data`, `TMPDIR` 49 characters) gives a socket path of about 108
  bytes, over 96. The daemon then puts the socket in a hashed folder under its home (`socketPathIn`).
- `daemon_get <socket> <path>` is `curl --silent --fail --unix-socket <socket> http://localhost<path>`. A status answer
  with `credentialRequired: true` cannot come over the socket. If one comes anyway, the function fails at once and
  says the answer was cut down. A missing socket fails like a refused connection does today, so the existing bounded
  wait loops keep waiting while the daemon starts.

**`scripts/start-terminal-local-manual.sh:175, 187, 197`**: the socket is
`daemon_socket "$HARNESS_ROOT/cli" "$RUN_ROOT/adapter-data" "$CLI_PORT"`, computed once after the daemon starts. The
three reads become `daemon_get "$SOCKET" /api/status`. No `x-adapter-local`. The loops, their bounds and their
messages stay.

**`scripts/test-terminal-prod-e2e.sh`: deleted** (leader, 7546851584). After its daemon check it runs
`flutter test integration_test/prod_terminal_e2e_test.dart`, a file that does not exist and never has
(`git log --all -- desktop/integration_test/prod_terminal_e2e_test.dart` prints nothing). It cannot pass whatever
transport it uses, and it can only run against production. Its `terminal-prod-e2e` target in `desktop/Makefile`
(`.PHONY` and `:47-49`) and its lines in `desktop/README.md` (`:371` and the text around it) and `desktop/CLAUDE.md`
(`:120`) go with it. The PR body says why, with the `git log --all` evidence. `daemon-socket.sh` then has one user,
`start-terminal-local-manual.sh`, and the bash verification script.

### `tool/native_benchmark/connected_stack.mjs:163-174`

Landed on `main` first by #5000: the socket read, the 96-byte root check, the WebSocket over the socket and its test
`test_a_root_too_long_for_the_daemon_socket_is_refused`. This branch adds only the fail-at-once on a cut-down status
(`test_cut_down_status_fails_at_once`). As designed:

- The socket is `join(root, 'data', 'daemon-<port>.sock')`. The root is already held to
  `/private/tmp/harness-connected-*` (`:29`), and the data folder is `ADAPTER_DATA_DIR` (`:62`). A path over 96 bytes
  fails at once. The sandbox policy already allows unix sockets under the root (`:48`).
- Status: `http.request({ socketPath, path: '/api/status' })` with a 1-second timeout, in the existing 30-second
  loop. A `credentialRequired: true` answer fails at once.
- The WebSocket: `new WebSocket('ws+unix:' + socketPath + ':/api/local-ws')` (the `ws` package it already loads from
  `cli`).
- The `status.pid === daemon.pid` check stays.
- The benchmark app itself is not a site: `connected_run.py` starts it with `environment.json`, which carries
  `ADAPTER_DATA_DIR`. The app's own transport therefore finds the same socket.

### Swept and out of scope

- `test/orchestrator_local_e2e_test.dart`, `integration_test/native_resume_e2e_test.dart` and
  `test/remote_media_smoke_test.dart` talk to fixture servers (`attachLocalWsServer` with no credential, or plain
  `ws` servers). Those servers take no credential, so these checks still start.
- `tool/measure_connect.dart` already uses the socket.
- Unit tests with fake daemons (`ws_conn_test`, `local_daemon_transport_test`, …) are unchanged.

## Verification

1. **Red then green: `session_search_daemon_e2e_test.dart`.** Run it against an isolated daemon on this Mac (its own
   `HOME` in a temporary folder, its own `PORT`, no backend, `__run`, a few seeded transcripts as the research doc
   does). Red today: the connection is refused (401) and the test times out. Green: it connects over the socket and
   its cases pass.
2. **Red then green: `test_connected_stack.py` `ConnectedStackTests`** (macOS, with `cli/dist/cli.js` built). Red
   today: "Private daemon did not become ready". Green: the fixture gets ready, and its WebSocket opens and creates
   the terminals.
3. **Bash, against an isolated daemon.** `daemon_socket` and `daemon_get` from `daemon-socket.sh`, sourced by a small
   test script, with a daemon in a temporary data folder whose socket path is over 96 bytes (the hashed folder) and
   with one under 96. Red: today's `curl -H 'x-adapter-local: 1'` line gets the cut-down status, with no
   `connected`. Green: `daemon_get` gets the whole status. The test script runs the exact functions the manual stack script
   source, so the scripts' lines are covered. *My call:* that test script is evidence for the pull request, not
   committed. The scripts are themselves opt-in checks that no workflow runs, and a committed test of them would be
   one more opt-in script nobody runs. Its before and after output goes in the PR body.
   - `start-terminal-local-manual.sh` needs an `autonomous-code` backend checkout, which this Mac does not have. Its
     full run is not done, and the PR body says so.
   - `test-terminal-prod-e2e.sh` is deleted (above), never run (leader, Q2).
4. **`local_stack_e2e_test.dart`**, once #4989 has merged and this branch is rebased onto it: on the MacBook Pro,
   which has Docker. That machine is a shared turn the leader arranges.
5. `flutter analyze` on `desktop/`. Whatever `scripts/local-checks.py` names for the changed paths.

## Platforms

- macOS: every check above runs here, apart from the Docker one (the MacBook Pro).
- Linux: the same code paths (Unix socket). The two Dart e2e tests and the bash scripts are run by people on
  macOS/Linux, and `connected_stack.mjs` refuses anything but macOS. No Linux run is planned. Linux CI does not run
  these opt-in checks.
- Windows: `local_stack_e2e_test` needs tmux and Docker, and `connected_stack.mjs` needs macOS. Neither runs on
  Windows. `session_search_daemon_e2e_test` would take the pipe branch, which is typechecked only here. Today it
  cannot connect on Windows at all (`_connectLocalPort` refuses without the pipe).

## Left to the planner

- Helper and file names under the Naming System.
- Seeding transcripts for the session-search isolated daemon (from the research doc's setup).
- How the bash test script starts and stops its isolated daemon (`cli`'s `__run` with `PORT`, `ADAPTER_DATA_DIR`,
  `HOME`, as #4989's verification does).
