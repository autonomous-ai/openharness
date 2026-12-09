# The Windows install check, its OpenCode step and the mail sample reach the daemon without TCP (#4999)

## Intent

#4989's rule, applied to the three clients outside `cli/src` that still use the daemon's loopback TCP port. Since audit
H1, the daemon wants its local credential on that port. Without it:
- `GET /api/status` answers cut down (`credentialRequired: true`, no `discoveryReady`, `harnessd`, sessions);
- every other route answers 401 `LOCAL_CREDENTIAL_REQUIRED`;
- the `/api/local-ws` upgrade answers 401.

A check that cannot reach the daemon tests nothing, and a diagnosis that reads a cut-down answer explains nothing.
This item is #4989's child for these sites (help wanted from tab 8d84c1). It lands on its own, after #5008, and is
verified where each site runs.

## The rule (from #4989's approved spec, PM)

A client on this computer reaches a daemon the way the CLI does (`cli/src/lib/localTransport.ts`): over its Unix socket
on macOS and Linux, and over its named pipe on Windows. It never uses the TCP port. A cut-down answer fails at once,
with its reason; it is never waited out.

"Reads no credential" means the TCP local credential (`hook-credential`, `X-Harness-Local`). On Windows, each request
over the pipe proves the daemon's token (`lib/windows/pipeAuth.ts`). That proof stays, as the CLI, `cli/hook/notify.mjs`
and #5008's helper already do it (leader, 7548192077).

## Sites

| Site | Runs | Today | After |
|---|---|---|---|
| `cli/scripts/windows-ci/check-install.ps1:19-29` (`Show-Diagnosis`) | `windows.yml` install job, on a FAIL; the Windows VM end to end (scenario 1) | `Invoke-RestMethod "$api/api/status"` on the port `harness status` names | prints `harness ps --all --json` |
| `cli/scripts/windows-ci/opencode.mjs:40-58` (`installedCredential`, `connect`) | `windows.yml` install job: `bind` on x64 (not gating), `refused` on arm64 | reads `cli/data/hook-credential`, sends it over TCP as `X-Harness-Local` | #5008's `openLocalDaemonWs` over the pipe; no credential |
| `samples/hackathon-fo/02-desk-assistant/mail_to_fo.py:263-283` (`WebSocket`) | a person's Mac or Linux computer | `socket.create_connection(("127.0.0.1", port))` | `AF_UNIX` connect to the daemon's socket |

## Goals

- Each site reaches the daemon only over its socket or pipe. None reads `hook-credential` or opens the TCP port.
- `check-install.ps1`'s FAIL diagnosis lets a Windows CI failure be acted on: it prints `harness status` (as today) and
  `harness ps --all --json` in place of `/api/status`. Both are CLI commands, so they already go over the pipe.
- `opencode.mjs` builds on #5008's `cli/src/testing/localDaemon.ts`. It adds no second helper.
- `mail_to_fo.py` keeps its codes:
  - `DAEMON_REFUSED` for a real refusal (a handshake answered other than 101) (PM);
  - `DAEMON_UNREACHABLE` for no daemon (no socket, or nothing listening on it);
  - its README's "Stuck?" row says the socket, not a port.

## Non-goals and anti-goals

- No change to the daemon, its credential check, the pipe protocol or any product code. No new workflow.
- No pipe client written in PowerShell or Python: that would be a second copy of `pipeAuth.ts`'s protocol.
- `mail_to_fo.py` gets no Windows path. Its guide says "There is no Windows version yet"
  (`samples/hackathon-fo/README.md:8`).
- Anti-goals:
  - any fallback to TCP;
  - any read of `hook-credential`;
  - a wait that runs out its deadline on a cut-down answer.

## Approaches

Picked in the brainstorm (leader, 7548192077, 7548199557):
- **`check-install.ps1`.**
  - **Picked:** print `harness ps --all --json`. It works in `windows.yml` and in the VM end to end, with no new
    client. Tab 8d84c1 (ken-leader01) needs no `/api/status` field there.
  - **Not picked:** keep the terminal-backend fields through node and #5008's helper. That works only where the repo
    has `node_modules`, which the VM end to end lacks.
  - **Not picked:** a pipe client in PowerShell, a second copy of the protocol.
- **`opencode.mjs`.**
  - **Picked:** run it as TypeScript through `cli`'s `tsx` (the install job already runs `npm ci` in `cli`), importing
    #5008's `openLocalDaemonWs`.
- **`mail_to_fo.py`.**
  - **Picked:** standard-library `AF_UNIX`, finding the socket by the CLI's rule.
  - **Not picked:** asking the `harness` CLI for the socket's path: no command prints it.
  - **Not picked:** TCP with the credential, against the rule.

## Design

**`check-install.ps1`** (`Show-Diagnosis`):
- Lines 19-29 go: the `local api` parse, `Invoke-RestMethod`, the `/api/status` fields and the session loop.
- In their place: `--- diagnosis: harness ps --all --json`, then its output.
- The line "the terminal created here, <id>: listed / NOT listed" goes. `harness ps` lists no terminal
  (`agentClient/model.ts` `isAgent` drops `engine: 'terminal'`), so it would always say NOT listed, and no CLI command
  lists terminals. My call, inside ken-leader01's "the PR says so": the process list, the terminal host's discovery
  file and its log, which the block keeps, still show whether a host started. The PR names it with the fields it drops.
- Every call keeps the block's rule: nothing in the diagnosis may end the script. Each call sits in its own
  `try`/`catch` that prints the message.
- The comment above the block says why: the TCP port wants the local credential, and the CLI goes over the pipe.
- The pull request says what the diagnosis no longer prints: `discoveryReady`, `discoveryError`, `harnessd`,
  `terminalTargets` (ken-leader01, 7548199557).

**`opencode.mjs` becomes `opencode.mts`:**
- `installedCredential()` and its file read go.
- `connect()` opens `openLocalDaemonWs(<data folder>, <configured port>)` from `cli/src/testing/localDaemon.ts`:
  - the data folder is `%USERPROFILE%\.harness\cli\data`, the installed daemon's;
  - the port is `PORT`, 18473 by default.
- Its open timer, `machine_select` and waits stay as they are.
- A failed open ends the run at once with the error it gets, as today's `error` handler does. With no pipe,
  `openLocalWs` throws "Harness is not running". An unproven answer makes `pipeWebSocket` terminate the socket, so the
  run reports a closed connection. No catch for `PipeUnproven` or `LocalDaemonRefused`: neither reaches this path on
  Windows, and the pipe client stays unchanged (no product code).
- `windows.yml`'s two steps run it through `cli`'s `tsx`, after the install job's `npm ci` in `cli`. The header comment
  ("Uses the installed daemon's existing local credential") goes, and the run-39362659040 comment goes with it.

**`mail_to_fo.py`:**
- `WebSocket` connects with `socket.socket(AF_UNIX)` to the daemon's socket path, using the same handshake.
- `Host` stays `localhost`, as the CLI sends it over the socket. The daemon refuses any `Origin`; none is sent, as
  today.
- The socket path for the configured port (`--port`, `HARNESS_PORT`, 18473) follows the CLI's rule
  (`cli/src/lib/localSocket.ts` `socketPathIn` and `shortSocketFolder`, `cli/src/lib/localTransport.ts`, the data
  folder of `cli/src/config/harnessHome.ts`):
  - data folder: `ADAPTER_DATA_DIR`; else `<data root>/cli/data`. The data root is `~/.harness` on macOS. On Linux it
    is the XDG data root when it holds `.harness-root` or `~/.harness` does not exist, else `~/.harness`;
  - `daemon-<port>.sock` in that folder when the path fits in 96 bytes;
  - else `<16-hex sha256 of the folder>/daemon-<port>.sock`, under a private `XDG_RUNTIME_DIR/harness` on Linux, else
    under `<state root>/s`.
- That rule is a copy, since a standalone sample cannot import the CLI. It is kept to what the sample needs, and its
  comment names the CLI's rule (`cli/src/lib/localSocket.ts`, `localTransport.ts`) as the one it follows, so a later
  change finds it (leader, 7548339563, 7548715467). Nothing in this item reads from `store/`, which main's AGENTS.md
  marks as no longer maintained.
- Before connecting, the socket must be private, as `socketIsPrivate` checks: a socket of this user, owner only, in a
  folder nobody else can write.
- Errors:
  - no path, a path that is not there, or a socket that is not private: `DAEMON_UNREACHABLE`, naming the path and
    "Run `harness start`";
  - a refused connect: `DAEMON_UNREACHABLE`;
  - a handshake answered other than 101: `DAEMON_REFUSED`, as today.
- Comments that name a port or `ws://127.0.0.1:18473` say the socket. The README's options and "Stuck?" rows say the
  same.

## Tests (red then green)

- **`mail_to_fo.py`.** `test_mail_to_fo.py` starts a fake daemon on a temp `AF_UNIX` socket that answers the upgrade
  with 101, then a `connected` frame. Red today: the client dials TCP. Green: it connects through the socket.
  - Cases: the socket path rule (fits, too long, Linux XDG), a missing socket (`DAEMON_UNREACHABLE`), a socket that is
    not private (`DAEMON_UNREACHABLE`), a 401 handshake (`DAEMON_REFUSED`).
  - Run with `python3 -m unittest` in the sample's folder, on macOS here and on Linux where a tester reaches one.
- **`opencode.mts`: `cli/src/scripts/opencodeCi.spec.ts` is its red-then-green test.** It runs the real script on
  every unit platform against a fake daemon that today checks `X-Harness-Local` over TCP.
  - Rewritten: the fake daemon listens where `openLocalDaemonWs` connects for the profile's data folder. That is the
    Unix socket on macOS and Linux, and on Windows the pipe that proves the token, with the CLI's own listener
    (`lib/localSocket.ts`) and pipe auth. The planner picks how.
  - Red: today's script dials TCP and never reaches it. Green: it binds and refuses as before.
  - The credential cases go (nothing reads it). The real-refusal case stays as the upgrade answered 401.
  - `scripts/tests/test_ci_plan.py:526` names the new path.
  - Evidence on Windows: the same spec in `windows.yml`'s unit job, then the install job's `refused` step (arm64,
    gating) and `bind` step (x64) against the installed daemon.
- **`check-install.ps1`: `cli/src/scripts/windowsCiChecks.spec.ts` changes with it.**
  - Its checks that `Show-Diagnosis` holds `/api/status` and `discoveryError` go; it now checks the block calls
    `ps --all --json` and no `/api/status`.
  - Its Windows case extracts `Show-Diagnosis` and runs it under Windows PowerShell. It now expects the `harness ps`
    section, in place of "harness status names no local api". That case, in `windows.yml`'s unit job, is the
    diagnosis's run on Windows.
  - The install job shows the script still passes its checks (leader: the proof is the `windows.yml` run).

## Verification

- `windows.yml` once, on the PR head (a heavy workflow: the leader's turn).
- The sample's unit tests on macOS.
- `opencodeCi.spec.ts` and `windowsCiChecks.spec.ts` on macOS, and on Windows in that `windows.yml` run.
- `cli`'s typecheck for `opencode.mts`.
- `python3 scripts/local-checks.py --run` for the receipts.

## Left to the builder

- The `tsx` invocation form in `windows.yml`.
- How `opencodeCi.spec.ts`'s fake daemon listens on each platform.
- The test file layout.
