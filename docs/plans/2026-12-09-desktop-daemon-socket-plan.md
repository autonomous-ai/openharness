# Desktop's daemon checks over the socket (#4997) Implementation Plan

> **For agentic workers:** execute per docs/joining.md phase 3. Steps use checkbox (`- [ ]`) syntax for tracking.
> Every commit ends with `Harness-Agent: Builder10 (builder, Claude Code, tab 8d84c1)`.

**Goal:** Desktop's end-to-end tests and scripts reach their daemon over its Unix socket (the pipe on Windows), read
no credential, and fail at once with a reason when they cannot; the production-only script is deleted.

**Architecture:** Each site uses the transport its runtime already has. Dart tests hand `WsConn.localTransport` a
`LocalDaemonTransport` built by one test helper; bash reads over `curl --unix-socket`, the path asked of the cli
checkout with one `tsx` call over `cli/src/lib/localSocket.ts`; the benchmark fixture uses `http.request({ socketPath })`
and `ws+unix:`.

**Tech Stack:** Dart/Flutter tests, bash, Node (ESM), Python `unittest`.

**Spec:** `docs/plans/2026-12-09-desktop-daemon-socket-design.md`

## Global Constraints

- No change to `desktop/lib/` (incl. what `kUnderTest` does for the app) and none to `cli/`. No new workflow.
- Never fall back to TCP; never read the local credential (`hook-credential`, `readDaemonCredential`).
- A cut-down answer (`credentialRequired: true`) fails at once with its reason; a missing socket either fails at once
  (Dart, which checks before connecting) or reads as "not up yet" inside an existing bounded wait (bash, Node).
- A socket path is at most 96 bytes (`_maxSocketPathBytes`, `MAX_SOCKET_PATH_BYTES`).
- Nothing runs against production. Nothing touches the person's own daemon: never port 18473, never `~/.harness`,
  never their `HOME`. Every daemon below is an isolated one under a fresh `/tmp/h4997-*` or `/private/tmp/harness-connected-*` root.
- `local_stack_e2e_test.dart` reads the fixture's ready-line field `daemonSocket`, which #4989 adds; this branch does
  not add it and does not derive the path from `logs` + `localPort`.
- Any `tsx` call from bash imports `cli/src/lib/localSocket.ts` only, never `cli/src/config/env.ts` (it migrates
  state in the real home). Its import closure today: `config/envFields`, `config/harnessHome`, `lib/daemonRecord`,
  `lib/log`, `lib/processProof`, `lib/removePath`, `lib/secureState`, `lib/windows/{daemonPipe,pipeAuth,pipeClient}`.
- Dependencies: the main checkout has no `cli/node_modules` or `desktop/.dart_tool` to clone, so run `npm ci` in
  `cli/` and `flutter pub get` in `desktop/` of the worktree. Tools: node (cli's version), tmux, curl, jq, flutter.

## Review Focus

1. **The daemon restarted under a running local-stack test** (`/restart`): `connect` builds a fresh transport, whose
   check runs again; the fixture answers 200 only after its daemon is up again (#4989 V5a), so the socket exists.
   Pinned by V6 only (Docker).
2. **A stale socket file** (the daemon died and left it): the helper's type check passes, the dial is refused,
   `WsConn` throws "The local daemon socket is unavailable" and retries within the test's bounded wait. It never
   reaches the port. Pinned by `ws_conn` unit tests already. No new test.
3. **bash run under another `HOME` than the daemon's:** the hashed folder differs, and the wait loop runs out its
   bound. The manual script runs both under the same `HOME`. Task 4's scratch check runs the hashed-folder case with
   the daemon's `HOME`.
4. **A benchmark root too long for the socket:** refused before anything is made. Pinned by Task 6's new
   `test_root_too_long_for_daemon_socket_is_refused`; `main`'s #5000 landed this first, with its own
   `test_a_root_too_long_for_the_daemon_socket_is_refused`.
5. **Windows:** the helper takes the pipe and ignores the socket path. Pinned by Task 1's `isWindows: true` case
   (construction only; no Windows run of the e2e tests, per the spec's Platforms).

---

## Isolated daemon recipe (used by Tasks 2 and 4; scratch, never committed)

Run as a scratch bash script in your scratchpad. Never port 18473 and never the person's `HOME`.

- **Root:** `ROOT="$(mktemp -d /tmp/h4997-XXXXXX)"` (short, so `$H/.harness/cli/data/daemon-<port>.sock` is about 58
  bytes). `H="$ROOT/home"`. Make `$H`, `$ROOT/bin`, `$ROOT/node`, `$ROOT/t`, `$ROOT/work` with mode 0700.
- **Port:** `PORT=28473` (or another), and before starting, `lsof -nP -iTCP:$PORT -sTCP:LISTEN` prints nothing.
- **Node alone on its PATH:** `ln -s "$(command -v node)" "$ROOT/node/node"`. Node's own folder may hold a real `claude`.
- **Own tmux:** `tmux -S "$ROOT/tmux.sock" -f /dev/null new-session -d -s keeper -x 120 -y 40 /bin/sh`, and
  `$ROOT/bin/tmux` = `exec <real tmux> -S "$ROOT/tmux.sock" "$@"` (as `connected_stack.mjs:43` writes it).
- **Stubs in `$ROOT/bin`:** `security` (`exit 44`), `gh` and `sudo` (`exit 1`), as `cli/e2e/harness/daemon.ts` writes them.
- **Data folder:** `DATA` defaults to `$H/.harness/cli/data`. That is the folder the Dart side derives from `HOME`
  alone, so Task 2 must use it.
- **Start** (`set -m` first, so the daemon leads its own process group):
  `(cd "$CLI" && exec env -i HOME="$H" ZDOTDIR="$H" TMPDIR="$ROOT/t" PATH="$ROOT/bin:$ROOT/node:/usr/bin:/bin:/usr/sbin:/sbin" LANG=en_US.UTF-8 TERM=xterm-256color SHELL=/bin/zsh PORT="$PORT" ADAPTER_DATA_DIR="$DATA" TMUX="$ROOT/tmux.sock,0,0" TERMINAL_BACKENDS=tmux BACKEND_WS_URL=ws://127.0.0.1:9 WEB_URL=http://127.0.0.1:9 ADAPTER_UPDATE_DISABLE=true ANALYTICS_ENABLED=false DISABLE_GRID_INSTALL=true CABLE_DISABLE=true CABLE_FW_DISABLE=true node --import tsx src/cli.ts __run) >"$ROOT/daemon.log" 2>&1 &`,
  then `DAEMON_PID=$!`. `CLI` is the worktree's `cli/`.
- **Ready:** poll `test -S "<socket>"` every 0.2 s, for at most 30 s. The socket is `$DATA/daemon-$PORT.sock`, or the
  hashed path `daemon_socket` prints (Task 4). Fail with the log's last 40 lines if it does not appear.
- **Stop:** `kill -TERM -- -"$DAEMON_PID"`. Poll `kill -0` for up to 10 s, then `kill -KILL -- -"$DAEMON_PID"`. Then
  `tmux -S "$ROOT/tmux.sock" kill-server`. Then, only if `[[ -n "$ROOT" && "$ROOT" == /tmp/h4997-* ]]`,
  `rm -rf -- "$ROOT"`. Put this in a `trap … EXIT`.

**Seeding for Task 2's green run.** Add these before the daemon starts:
- `$ROOT/bin/claude`: the text `fakeEngineShim('claude', config)` writes (`cli/e2e/harness/daemon.ts:336`), with the
  shebang `#!<real node path>` and config
  `{"port":PORT,"dataDir":DATA,"claudeProjectsDir":"$H/.claude/projects","codexHome":"$H/.codex","root":ROOT,"hookLog":"$ROOT/fake-engine-hooks.log"}`.
  Mode 0755.

After the socket is up, run a scratch `seed-search.mts` from `$CLI` under the same `env -i …` environment, so that
anything an import writes goes into `$H`:
`node --import tsx <scratch>/seed-search.mts "$SOCKET" "$(cat "$H/.harness/computer-id")"`.
- It calls `LocalClient.over(new WebSocket(\`ws+unix://${socket}:/api/local-ws\`), machineId, { tool: true })` from
  `cli/e2e/harness/client.ts`.
- For each seed below, as `cli/e2e/lean.e2e.ts:74-91` does:
  - `agent_create {engine:'claude', cwd:$ROOT/work/<n>, name, bypassPermission:true}` (make the folder first);
  - wait until its `agents_list` row has a `sessionId` and `status === 'active'` (at most 60 s);
  - send `message {agentId, content}` and wait for `turn_ended` (at most 45 s);
  - wait until `session_search {query: word}` names the `sessionId` (at most 30 s).
- It prints `seeded 3` and exits 0.
- If no agent binds, stop and report. Do not improvise another seeding.

| name | content | word |
| --- | --- | --- |
| Ledger audit | `reconcile the quarterly ledger for zebrafish imports` | zebrafish |
| Hangar doors | `the hangar door sensor reads marmalade when closed` | marmalade |
| Glacier tiles | `render glacier tiles with the periwinkle palette` | periwinkle |

`HARNESS_SEARCH_E2E_CASES` for the run (one per line):
`zebrafish => zebrafish`, `marmalade => marmalade`, `periwinkle palette => periwinkle`, `qwxzvplk => -`.

---

### Task 1: The e2e transport helper

**Effort:** high · **Depends on:** none

**Files:**
- Create: `desktop/test/support/daemon_e2e_transport.dart`
- Test: `desktop/test/daemon_e2e_transport_test.dart`

**Interfaces:**
- Produces:
  ```dart
  /// The transport an end-to-end test hands [WsConn.localTransport]: the daemon's
  /// Unix socket (its pipe on Windows), never its loopback port.
  LocalDaemonTransport e2eDaemonTransport({
    required int port,              // the daemon's configured PORT (names its pipe on Windows)
    required String? socketPath,    // ignored on Windows
    required String noSocket,       // why there is no socket path, for the failure
    Map<String, String>? environment, // Windows: whose data folder holds the pipe record
    bool? isWindows,                // tests; Platform.isWindows by default
  })
  ```
  Behavior:
  - Windows: `LocalDaemonTransport(trustedPipe: TrustedPipe.forPort(port, environment: environment))`.
  - Otherwise, a null `socketPath` → `fail(noSocket)`.
  - `FileSystemEntity.typeSync(socketPath, followLinks: false) != FileSystemEntityType.unixDomainSock` →
    `fail('No daemon socket at $socketPath')`.
  - Else `LocalDaemonTransport(candidate: () => socketPath)`, which makes `portAllowed` false.
  - `fail` is `package:flutter_test`'s, so the reason is the test's failure message. The doc comment says why there
    is no TCP fallback (audit H1, #4997).

- [ ] **Step 1: Write the failing test**, `desktop/test/daemon_e2e_transport_test.dart`. The Unix cases are
  `skip: Platform.isWindows`. Make a short temp folder with `Directory('/tmp').createTempSync('e2e-')` (bind needs
  ≤104 bytes) and delete it in `tearDown`.
  - `a missing socket path fails at once with its reason`: `socketPath: null, noSocket: 'why', isWindows: false` →
    `throwsA(isA<TestFailure>().having((f) => f.message, 'message', 'why'))`.
  - `nothing at the path fails at once naming it`: `'$dir/daemon-1.sock'` → a TestFailure whose message is
    `'No daemon socket at $dir/daemon-1.sock'`.
  - `a file that is not a socket fails at once`: a regular file there → the same message for its path.
  - `a socket is dialled, never the port`: `ServerSocket.bind(InternetAddress(path, type: InternetAddressType.unix), 0)`
    → `transport.candidate == path`, `transport.portAllowed` false, `transport.socketPresent` true. Close the server.
  - `Windows takes the daemon's pipe`: `isWindows: true, socketPath: null` → no failure; `transport.trustedPipe` isNotNull.
- [ ] **Step 2: Run it and see it fail.** `cd desktop && flutter test test/daemon_e2e_transport_test.dart` → it fails
  to compile: `Error when reading 'test/support/daemon_e2e_transport.dart'`. Commit the test alone.
- [ ] **Step 3: Implement `e2eDaemonTransport`** as in Interfaces.
- [ ] **Step 4: Run it and see it pass.** Same command → all 5 pass. `flutter analyze test/support/daemon_e2e_transport.dart test/daemon_e2e_transport_test.dart` → no issues.
- [ ] **Step 5: Commit.**

### Task 2: `session_search_daemon_e2e_test.dart` over the socket

**Effort:** high · **Depends on:** Task 1

**Files:**
- Modify: `desktop/test/session_search_daemon_e2e_test.dart` (`:50-64`, and the usage comment `:12-21`)

**Interfaces:**
- Consumes: `e2eDaemonTransport` (Task 1); `defaultDaemonSocketPath` (`lib/ws/local_daemon_transport.dart`).

- [ ] **Step 1: Red, against an isolated daemon, on the unchanged file.** Start the [recipe](#isolated-daemon-recipe-used-by-tasks-2-and-4-scratch-never-committed)
  daemon with the default `DATA`, the fake `claude` and the seed, and see `seeded 3`. Then
  `cd desktop && HARNESS_SEARCH_E2E_PORT=$PORT HARNESS_SEARCH_E2E_HOME=$H HARNESS_SEARCH_E2E_CASES="$CASES" flutter test test/session_search_daemon_e2e_test.dart`.
  Expected: FAIL in `setUpAll` with `Timed out: connected` after about 10 s. WsConn dials TCP with no credential,
  and the upgrade gets a 401. Record the output for the PR.
- [ ] **Step 2: Change the test.** Parse `port` once to an int. Pass
  `localTransport: e2eDaemonTransport(port: port, socketPath: defaultDaemonSocketPath(port, environment: {'HOME': home}), noSocket: 'No daemon socket can exist for HOME $home', environment: {'HOME': home})`.
  Keep `localWsUri` (WsConn needs a loopback URI and takes its path). The usage comment names the socket, says the
  daemon must use the default data folder under that `HOME`, and points to docs/research/2026-09-26-session-search.md.
- [ ] **Step 3: Green.** Run the same command against the same daemon. Expected: PASS, and the printed report shows
  `✓` on all 4 cases.
- [ ] **Step 4: Fails at once.** `HARNESS_SEARCH_E2E_PORT=<a free port, no daemon>` with the same `HOME`. Expected:
  FAIL in under 2 s, with `No daemon socket at <H>/.harness/cli/data/daemon-<port>.sock` and no `Timed out`.
- [ ] **Step 5:** Stop the daemon (recipe). `flutter analyze test/session_search_daemon_e2e_test.dart` → no issues.
  Commit (one commit; the red was the file as it was).

### Task 3: `local_stack_e2e_test.dart`'s local route over the fixture's socket

**Effort:** medium · **Depends on:** Task 1

**Files:**
- Modify: `desktop/test/local_stack_e2e_test.dart` (`connect`, `:91-111`)

**Interfaces:**
- Consumes: `e2eDaemonTransport` (Task 1); the ready line's `daemonSocket` (#4989's `cli/scripts/local-stack-peer.ts`).

- [ ] **Step 1: Change `connect`.** For `route == 'local'` only, pass
  `localTransport: e2eDaemonTransport(port: config['localPort'] as int, socketPath: config['daemonSocket'] as String?, noSocket: 'the fixture names no daemon socket (needs #4989)')`.
  The `remote` route dials the fixture's own bridge and keeps no transport. The transport is built in every `connect`,
  so a reconnect after `/restart` checks the socket again (same name, the configured port).
- [ ] **Step 2:** `flutter analyze test/local_stack_e2e_test.dart` → no issues. Commit.
- **Red then green** needs Docker and #4989, so it runs as V6 on the MacBook Pro. Red is main + #4989 without this
  branch: `Timed out: local connection`. Green is this branch rebased: both routes pass. The missing-field failure is
  pinned by Task 1's null case.

### Task 4: bash reads over the socket (`daemon-socket.sh`, the manual stack)

**Effort:** high · **Depends on:** none

**Files:**
- Create: `desktop/scripts/daemon-socket.sh` (sourced; no `set -e` of its own; header comment says what it is, and why never the port)
- Modify: `desktop/scripts/start-terminal-local-manual.sh` (source it after `DESKTOP_ROOT`; `:173-198`)

**Interfaces:**
- Produces:
  - `daemon_socket <cli dir> <data dir> <port>` prints the daemon's socket path.
    - It makes one `"$cli/node_modules/.bin/tsx"` call, with `cd "$cli"`, that imports only `src/lib/localSocket.ts`
      and prints `unixSocketPath(dataDir, port)`.
    - The data folder and port go in as argv, never into the code text.
    - `unixSocketPath` uses the caller's `HOME`, which must be the daemon's.
    - Null or empty: print `daemon_socket: no socket can exist for <data> on port <port>` to stderr and return 1.
  - `daemon_get <socket> <path>` prints the body of
    `curl --silent --fail --max-time 2 --unix-socket <socket> http://localhost<path>`.
    - curl fails (no socket yet, refused): return 1, so a wait loop goes on waiting.
    - The body is an object with `credentialRequired == true`: print
      `daemon_get: <socket> gave a cut-down answer (credentialRequired)` to stderr and `exit 70`.
    - That `exit` ends the script only when `daemon_get` runs in the script's own shell. So callers redirect it to a
      file (`daemon_get … >"$RUN_ROOT/status.json"`), never `$(…)` or a pipe.

- [ ] **Step 1: Write the scratch check** (scratchpad, `4997-bash-check.sh`; PR evidence, never committed). It runs
  the [recipe](#isolated-daemon-recipe-used-by-tasks-2-and-4-scratch-never-committed) twice, one after the other, with
  no fake engine:
  - **A:** `DATA="$ROOT/d"`, a short path beside the data.
  - **B:** `DATA="$ROOT/<a 70-character folder name>/d"`, over 96 bytes, so the daemon uses `$H/.harness/s/<hash>/`.

  For each run it does three things:
  - **Old line (red):** `curl --silent --fail -H 'x-adapter-local: 1' http://127.0.0.1:$PORT/api/status | jq -c 'keys'`.
    It prints the cut-down keys, with `credentialRequired` and without `connected`.
  - **New:** it sources `desktop/scripts/daemon-socket.sh`, then:
    - `SOCKET="$(HOME="$H" daemon_socket "$CLI" "$DATA" "$PORT")"`;
    - `test -S "$SOCKET"` (B: the path contains `/.harness/s/`);
    - `daemon_get "$SOCKET" /api/status >"$ROOT/status.json"`, with
      `jq -e 'has("connected") and has("sessions") and (has("credentialRequired") | not)' "$ROOT/status.json"`.

  Once:
  - `daemon_get "$ROOT/none.sock" /api/status` returns 1 in under 3 s, and the script goes on.
  - In a subshell, `daemon_get` against a scratch Python stand-in exits 70 with the cut-down message. The stand-in
    is an `AF_UNIX` HTTP server that answers `{"credentialRequired":true}`.

  Print keys and timings only, never values.
- [ ] **Step 2: Red.** Run it before `daemon-socket.sh` exists. Expected: the old line prints the cut-down keys, and
  sourcing fails with `No such file or directory`. Record the output.
- [ ] **Step 3: Implement** `daemon-socket.sh` as in Interfaces. In `start-terminal-local-manual.sh`:
  - after `HARNESS_PID=$!`, `SOCKET="$(daemon_socket "$HARNESS_ROOT/cli" "$RUN_ROOT/adapter-data" "$CLI_PORT")"`
    (under `set -e` its failure ends the script with its message);
  - the three reads become
    `daemon_get "$SOCKET" /api/status >"$RUN_ROOT/status.json"`, followed by the same `jq` on that file;
  - no `x-adapter-local`. The loops, bounds and messages stay.
- [ ] **Step 4: Green.** Run the scratch check. Expected:
  - A and B both print the whole status's keys, with `connected` and without `credentialRequired`;
  - B's socket is under `/.harness/s/`;
  - the missing socket returns 1;
  - the stand-in exits 70 with the message.

  Then:
  - `bash -n desktop/scripts/start-terminal-local-manual.sh desktop/scripts/daemon-socket.sh`;
  - `shellcheck` on both, if it is installed;
  - `bash desktop/scripts/start-terminal-local-manual.sh` on this Mac stops at
    `MISSING AUTONOMOUS_CODE_ROOT`, exit 69. That is before the changed lines; its full run needs the backend
    checkout this Mac lacks, and the PR says so.
- [ ] **Step 5: Commit** (one commit; the red is in the PR body).

### Task 5: Delete the production-only terminal script

**Effort:** medium · **Depends on:** none · No red test (removes a script whose test file never existed); one commit.

**Files:**
- Delete: `desktop/scripts/test-terminal-prod-e2e.sh`
- Modify:
  - `desktop/Makefile`: drop `terminal-prod-e2e` from `.PHONY` (`:1`), and `:46-49` (the blank line, the
    `## terminal-prod-e2e` comment and the target).
  - `desktop/README.md`:
    - the heading `## Local and production terminal E2E` (`:349`) becomes `## Local terminal E2E`;
    - drop the `PROD_TERMINAL_E2E=1 …` line (`:371`);
    - drop the paragraph "The production script deliberately requires…" (`:374-375`).
  - `desktop/CLAUDE.md`: drop `make terminal-prod-e2e …` (`:120`).

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2: Check.**
  - `git grep -n -e terminal-prod-e2e -e PROD_TERMINAL_E2E -e prod_terminal_e2e` → nothing.
  - `git log --all --oneline -- desktop/integration_test/prod_terminal_e2e_test.dart` → nothing (for the PR body).
  - `make -n -C desktop terminal-local-e2e` → prints `bash scripts/test-terminal-local-e2e.sh`.
- [ ] **Step 3: Commit.**

### Task 6: The benchmark's private stack reads its daemon over the socket

**Landed on `main` first by #5000**, except the fail-at-once on a cut-down status, which this branch adds with
`test_cut_down_status_fails_at_once`.

**Effort:** high · **Depends on:** none

**Files:**
- Modify: `desktop/tool/native_benchmark/connected_stack.mjs` (after `:29`; `:157-174`)
- Test: `desktop/tool/native_benchmark/test_connected_stack.py` (`ConnectedStackTests`)

**Interfaces:** none beyond the file. `daemonSocket = join(root, 'data', \`daemon-${port}.sock\`)`.

- [ ] **Step 1: Write the failing test** `test_root_too_long_for_daemon_socket_is_refused` in `ConnectedStackTests`.
  - Root: `/private/tmp/harness-connected-lifecycle-<32 hex>` plus `x` × 8 (the standard root is exactly 96 bytes with
    a 5-digit port).
  - Start it with `self.command` for that root, then close stdin.
  - Expected: `child.wait(timeout=5)`, a non-zero return code, stderr containing `daemon socket`, and the root does
    not exist.
- [ ] **Step 2: Red.** Build the bundle first: `cd cli && node build-bundle.mjs`. Then
  `cd desktop/tool/native_benchmark && python3 -m unittest test_connected_stack.ConnectedStackTests -v`. Expected:
  - the new test FAILS, since today the root is accepted and made;
  - `test_eof_after_ready_stops_only_the_private_stack` FAILS with `Fixture exited before stack.json`; its stderr
    holds `Private daemon did not become ready with its own identity` (the cut-down status has no
    `discoveryReady`/`machineId`).

  The fixture owns its isolated daemon: sandboxed, under its root, stopped on stdin EOF by the test's cleanup.
  Commit the new test alone.
- [ ] **Step 3: Implement.**
  - **Root length:** right after the root check (`:29`), and before anything is made,
    `assert(Buffer.byteLength(join(root, 'data', 'daemon-65535.sock')) <= 96, …)` with a message naming the
    daemon socket and its byte count.
  - **Status (`:162-168`):** `http.request({ socketPath: daemonSocket, path: '/api/status', signal: AbortSignal.timeout(1000) })`
    in the same 30-second loop. A connection error keeps waiting. A parsed `credentialRequired === true` fails at
    once with `assert`, outside the `try`.
  - **WebSocket (`:174`):** `new WebSocket(\`ws+unix://${daemonSocket}:/api/local-ws\`)` (the form
    `cli/e2e/harness/client.ts:63` uses).
  - `status.pid === daemon.pid` stays.
- [ ] **Step 4: Green.** Same command → every `ConnectedStackTests` test passes, and
  `python3 -m unittest test_connected_stack.ConnectedRunnerPreflightTests` still passes.
- [ ] **Step 5: Commit.**

---

## Verification

All checks run on this Mac (Mac Studio, macOS) unless named otherwise. Each daemon is an isolated one, never the
person's own, and nothing runs against production. No test account is needed.

- **V1. `flutter analyze`** in `desktop/` → no issues.
- **V2. The helper's unit test:** `cd desktop && flutter test test/daemon_e2e_transport_test.dart` (Task 1).
  PR CI's Desktop tests run it again (Linux; on Windows only the pipe case runs).
- **V3. `session_search_daemon_e2e_test.dart`, red then green**, against the isolated, seeded daemon (Task 2).
  - Red: `Timed out: connected`.
  - Green: 4 `✓` cases.
  - With no daemon: `No daemon socket at …` in under 2 s.
- **V4. `test_connected_stack.py ConnectedStackTests`, red then green** (Task 6), with `cli` bundled
  (`node build-bundle.mjs`).
- **V5. Bash:** the scratch check against two isolated daemons, red then green (Task 4), with its output in the PR
  body.
  - `start-terminal-local-manual.sh`: `bash -n`, and its run here stops at exit 69 (no `autonomous-code` checkout).
    The PR says its full run is not done.
  - `test-terminal-prod-e2e.sh` is deleted and never run.
- **V6. `local_stack_e2e_test.dart` on the MacBook Pro (Docker)**, a shared turn the leader arranges. It runs after
  #4989 merges and this branch is rebased onto it, with `cli` and `backend` dependencies installed:
  `cd desktop && bash scripts/test-terminal-local-e2e.sh`.
  - Red, on main with #4989: `Timed out: local connection`.
  - Green: both routes' tests pass, the local one's `/restart` included.
  - #4963's E1 needs this run.
- **V7. Deletion evidence** (Task 5): the `git grep` and `git log --all` lines, in the PR body.
- **Local gates:** `python3 scripts/local-checks.py --list desktop/test/support/daemon_e2e_transport.dart desktop/test/daemon_e2e_transport_test.dart desktop/test/session_search_daemon_e2e_test.dart desktop/test/local_stack_e2e_test.dart desktop/scripts/daemon-socket.sh desktop/scripts/start-terminal-local-manual.sh desktop/scripts/test-terminal-prod-e2e.sh desktop/Makefile desktop/README.md desktop/CLAUDE.md desktop/tool/native_benchmark/connected_stack.mjs desktop/tool/native_benchmark/test_connected_stack.py`
  prints `{}`: none (run again on the final diff).
- **What PR CI does not run:**
  - No CLI coverage gate applies, since nothing under `cli/` changes.
  - "Desktop tests on macOS" is for macOS-specific Desktop code, which this branch does not change. Its macOS-only
    checks are V3 and V4, run here, and V6 on the MacBook Pro.
  - No workflow runs these opt-in checks, and the spec adds none (non-goal), so no workflow is proposed.
- **Platforms:** macOS, run here and on the MacBook Pro. Linux has the same code paths; no run is planned, and Linux
  CI runs V2. Windows: the pipe branch is typechecked, and V2's construction case is the only Windows run.
