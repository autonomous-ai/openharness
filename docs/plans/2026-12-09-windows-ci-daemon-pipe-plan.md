# The Windows install check, its OpenCode step and the mail sample reach the daemon without TCP (#4999) Implementation Plan

> **For agentic workers:** execute this plan as [docs/joining.md](../joining.md) phase 3 says, task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** The three clients outside `cli/src` that still use the daemon's loopback TCP port reach it only over its
Unix socket (macOS, Linux) or its pipe (Windows), read no `hook-credential`, and fail at once with their reason.

**Architecture:** `check-install.ps1`'s FAIL diagnosis drops its `/api/status` read and ends with
`harness ps --all --json` (a CLI command, so already on the pipe), bounded to 20 s. `cli/scripts/windows-ci/opencode.mjs`
becomes `opencode.mts`, run through `cli`'s tsx, and opens the daemon's WebSocket with #5008's `openLocalDaemonWs`
(`cli/src/testing/localDaemon.ts`). `mail_to_fo.py` finds the daemon's socket by a standard-library copy of the CLI's
rule (`cli/src/lib/localSocket.ts`, `localTransport.ts`, `config/harnessHome.ts`, `config/envFields.ts`), checks it is
private, and speaks its existing handshake over `AF_UNIX`.

**Tech Stack:** PowerShell 5.1, TypeScript under tsx and vitest, the `ws` package, Python 3 standard library.

**Spec:** [docs/plans/2026-12-09-windows-ci-daemon-pipe-design.md](2026-12-09-windows-ci-daemon-pipe-design.md)

**Depends on #5008** (branch `fix/4989-stack-status-credential`). Its helper is not on this branch. The item is
parked at this plan's go until #5008 merges; the branch then rebases onto `main`, and phase 3 runs. Task 4 imports
the helper and starts only after that rebase. Tasks 1, 2 and 3 do not need it. #5008 touches none of this item's
files, so neither order conflicts.

## Global Constraints

- No change to the daemon, its credential check, the pipe protocol or any product code; no new workflow (spec).
- No pipe client written in PowerShell or Python. `mail_to_fo.py` gets no Windows path ("There is no Windows version
  yet", `samples/hackathon-fo/README.md:8`).
- Anti-goals: no fallback to TCP; no read of `hook-credential`; no wait that runs out its deadline on a cut-down answer.
- The Windows pipe's token proof stays, as the CLI does it (`lib/windows/pipeAuth.ts`). "Reads no credential" means
  the TCP local credential (`hook-credential`, `X-Harness-Local`) (leader 7548192077).
- `opencode.mts` builds on `openLocalDaemonWs`; no second helper (leader).
- The sample keeps `DAEMON_REFUSED` (a handshake answered other than 101) and `DAEMON_UNREACHABLE` (PM). Its socket
  rule is a copy of the CLI's, kept to what the sample needs; its comment names the CLI's files it follows
  (`cli/src/lib/localSocket.ts`, `cli/src/lib/localTransport.ts`) (leader 7548339563, 7548715467). Standard library only.
- `store/` is no longer maintained (main's AGENTS.md, `92c1e5921`). No code, comment or test of this item reads,
  mirrors, names or changes a file under it; only the PR body names one stale comment there (leader 7548715467,
  7548728577).
- Default configured port 18473: `PORT` for `opencode.mts`; `--port`, then `HARNESS_PORT`, for the sample.
- A socket path has 96 bytes (`MAX_SOCKET_PATH_BYTES`, `lib/localSocket.ts`; `SOCKET_PATH_ROOM`), counted in bytes.
- `check-install.ps1` stays ASCII. Nothing in `Show-Diagnosis` may end the script or call `Fail`, `Processes` or `exit`.
  Its `harness ps --all --json` runs last, after the log tails, bounded to 20 s and killed past it, printing that it was
  killed. No CLI change (leader 7548728577).
- Tests: no fixed sleeps; every wait bounded.
- Every commit carries `Harness-Agent: Builder32 (builder, Claude Code, tab openharness-02)`.

## Decisions this plan makes (the spec's "Left to the builder")

- **tsx form.** `windows.yml` runs `node --import tsx scripts/windows-ci/opencode.mts <mode> <folder>` with
  `working-directory: cli`, the form #5008 gives `cli/scripts/route-eval/collect.mjs`. One process, so the script's
  own exit timer still ends the step. The spec spawns it the same way (`--import tsx`, `cwd` the `cli` folder), not
  with an absolute loader path: on Windows Node reads `C:\…` given to `--import` as a URL whose scheme is `c:`.
- **`opencodeCi.spec.ts`'s fake daemon** listens with the CLI's own listener, `listenLocalSocket` (`lib/localSocket.ts`):
  - macOS and Linux: `join(<profile>/.harness/cli/data, localSocketName(PORT))`. The profile is `mkdtempSync('/tmp/oc-')`
    so the socket fits (this Mac's `os.tmpdir()` would put it at about 101 bytes).
  - Windows: a pipe from `newPipePath()` with a random 32-byte token (`listenLocalSocket(handler, pipe, { token })`);
    the token in `<data>/daemon-token` (`<hex>\n`), and `writeDaemonRecord(data, PORT, PORT, { pipe, pid: process.pid })`,
    as `hookCaller.windows.real.spec.ts` does. Its `WebSocketServer` adds `x-harness-proof: pipeProofOf(req)` in its
    `headers` event, as `messages/rpc.spec.ts` does.
  - `PORT` is a TCP trap the test holds on `127.0.0.1:0`: it answers a request and an upgrade as the daemon's port
    does since H1 (401 `LOCAL_CREDENTIAL_REQUIRED`) and counts each connection. Every case asserts it heard nothing.
  - A valid-looking `hook-credential` (`'a'.repeat(43)`) is planted in the data folder: the run must never send it.
- **Task order for the shared spec.** Task 3 (the spec on the Windows runners) lands before Task 4, since it needs no
  #5008; Task 4 keeps its case.
- **The sample's code shape.** One new function opens the socket (`open_daemon_socket`); `WebSocket` takes the open
  socket and does the handshake. Its tests stay in `test_mail_to_fo.py`, as new classes.
- **The diagnosis's bound** (leader 7548728577): `Start-Process` with `-NoNewWindow -PassThru` and stdout and stderr to
  two temp files, `WaitForExit(20000)`, and past it `taskkill /PID <pid> /T /F`, which ends the whole tree (a `Kill()`
  in Windows PowerShell 5.1's .NET ends only the one process). Both are in Windows PowerShell 5.1, so it runs the same
  in `windows.yml` and the VM end to end, with no `node_modules`.
- **Copy** is fixed below where a test or the README must match it.

## Review Focus

1. **No daemon at all** for `opencode.mts` (no socket; on Windows no record): it must end at once with the real
   reason, never after its 15 s open timer, and never touch the TCP port. Pinned in Task 4.
2. **A squatter on the pipe** (Windows): something answers the upgrade without the daemon's proof. The run must end
   with a closed connection and send it no frame. Pinned in Task 4 (Windows only).
3. **A stale socket** left by a crashed daemon (the file is there, nothing listens): the sample must say
   `DAEMON_UNREACHABLE` with the path and "Run `harness start`", not a traceback. Pinned in Task 1.
4. **A socket another account could have made**: a socket of mode 0666, or one in a folder of mode 0777. The sample
   must refuse it before connecting and send nothing. Pinned in Task 1.
5. **A wedged daemon at a FAIL** (Windows): `harness ps` has no bound of its own (`agentClient/daemon.ts` `openDaemon`
   waits for `connected` with no timer), so a daemon that takes the pipe and never answers would hold the job to its
   30-minute timeout. The diagnosis must still print the processes, the host and the log tails, then end
   `harness ps` and its children past 20 s and say so. Pinned in Task 2 (Windows only).

---

### Task 1: The mail sample reaches the daemon over its Unix socket

**Effort:** xhigh (a copy of a security rule: the privacy check before connecting). **Depends on:** nothing;
independent of #5008. **Shares files with:** no other task.

**Files:**
- Modify: `samples/hackathon-fo/02-desk-assistant/mail_to_fo.py` (docstring 9-11; constants 37-39; a new section
  before "The daemon's loopback WebSocket" at 252; `WebSocket.__init__` 263-283; `Daemon.__init__` 383-384; the
  `--port` help at 581)
- Modify: `samples/hackathon-fo/02-desk-assistant/test_mail_to_fo.py` (new classes `SocketPath`, `Privacy`, `Connect`)
- Modify: `samples/hackathon-fo/02-desk-assistant/README.md` (line 10, line 111, lines 141-144, line 170)

**Interfaces:**
- Produces, in `mail_to_fo.py`:
  - `MAX_SOCKET_PATH_BYTES = 96`
  - `harness_roots(env: Mapping[str, str], platform: str) -> tuple[str, str]`: (data root, state root)
  - `daemon_data_dir(env: Mapping[str, str] = os.environ, platform: str = sys.platform) -> str`
  - `daemon_socket_path(port: int, env: Mapping[str, str] = os.environ, platform: str = sys.platform) -> Optional[str]`
  - `socket_is_private(path: str) -> bool`
  - `open_daemon_socket(port: int, timeout: float = 10.0) -> socket.socket`: raises `DaemonError("DAEMON_UNREACHABLE", …)`
  - `WebSocket(sock: socket.socket, path: str)`: replaces `WebSocket(host, port, path, timeout)`; raises
    `DAEMON_REFUSED` on a status other than 101, `DAEMON_UNREACHABLE` on a close during the handshake (as today)
  - `Daemon(port=DEFAULT_PORT, machine_id=None, timeout=200.0)`: signature unchanged

The rule, derived from the CLI's sources (never from `store/`):
- home: `env["HOME"]`, else `os.path.expanduser("~")` (Node's `homedir()` reads `HOME` first).
- roots (`config/harnessHome.ts` `roots`, `xdgRoots`, `holdsMarker`): `<home>/.harness` for both unless
  `platform == "linux"`. On Linux, `<home>/.harness` for both when it exists (`os.path.exists`) and
  `<xdg data>/.harness-root` is not a regular file (`os.path.isfile`, through a link, as `statSync` reads it); else the
  XDG roots: `$XDG_DATA_HOME/harness` and `$XDG_STATE_HOME/harness`, each variable used only when set, not empty and
  absolute, else `<home>/.local/share/harness` and `<home>/.local/state/harness`.
- data folder (`config/env.ts:244` `homeRelative`, `config/envFields.ts` `homePath`): `ADAPTER_DATA_DIR` unset or
  `""` → `<data root>/cli/data`; absolute → exactly as written (the short folder hashes its text); else
  `os.path.normpath(os.path.join(home, value))`, as `path.resolve(home, value)`. `daemon_socket_path` passes its
  `platform` on to it.
- socket (`lib/localSocket.ts` `localSocketName`, `socketPathIn`, `shortSocketFolder`, `runtimeShortRoot`):
  `daemon-<port>.sock` in the data folder when that path's UTF-8 length is at most 96 bytes; else
  `<sha256(folder text) hex, first 16>/daemon-<port>.sock` under `<XDG_RUNTIME_DIR>/harness` on Linux when
  `XDG_RUNTIME_DIR` is absolute and its `lstat` is a folder (not a link) of `os.getuid()` with `mode & 0o7777 == 0o700`
  (so 01700 is refused); else under `<state root>/s`. `None` when that does not fit in 96 bytes either.
- private (`lib/localTransport.ts` `socketIsPrivate`): `lstat` of the folder is a folder with `mode & 0o022 == 0`;
  `lstat` of the path is a socket with `mode & 0o077 == 0`; both owned by `os.getuid()`. Any `OSError`: not private.
  The sample checks it on every path, beside the data folder too (spec), where the CLI checks only a short folder's.
- Left out, as the sample does not need it: `localSocketRoute`'s search of `daemon-*.json` for a daemon given another
  port than the one configured. The sample names the configured port.

Copy (`DaemonError` detail strings; the README row quotes the first words):
- no path: ``Harness is not running: no socket at {data folder} (its socket path is too long). Run `harness start`.``
- missing: ``Harness is not running: no socket at {path}. Run `harness start`.``
- not private: ``Harness is not running: {path} is not its private socket. Run `harness start`.``
- refused connect: ``Harness is not running: nothing answers at {path} ({error}). Run `harness start`.``

- [ ] **Step 1: Write the failing tests for the path rule and the privacy check**

In `test_mail_to_fo.py` (`P = 18473`; `long = "/" + "x" * 100`; `h = sha256(long)[:16]`):
- `SocketPath.test_fits_beside_the_data_folder`: `daemon_socket_path(P, {"ADAPTER_DATA_DIR": "/d"}, "linux") == "/d/daemon-18473.sock"`.
- `SocketPath.test_macos_default`: with a temp `home`, `daemon_socket_path(P, {"HOME": home}, "darwin") == f"{home}/.harness/cli/data/daemon-18473.sock"`.
- `SocketPath.test_relative_adapter_data_dir_is_under_home`: `daemon_data_dir({"HOME": "/h", "ADAPTER_DATA_DIR": "data"}, "darwin") == "/h/data"`;
  `"../d/./x"` → `"/d/x"`; `""` → `"/h/.harness/cli/data"`; the absolute `"/d//x"` stays `"/d//x"`, as written.
- `SocketPath.test_linux_roots`, with a temp `home`: nothing there → `f"{home}/.local/share/harness/cli/data"`; after
  `mkdir {home}/.harness` → `f"{home}/.harness/cli/data"`; after also writing the file
  `{home}/.local/share/harness/.harness-root` → `f"{home}/.local/share/harness/cli/data"`; `XDG_DATA_HOME` absolute
  is used, relative is ignored.
- `SocketPath.test_too_long_goes_under_the_state_root`: `(P, {"ADAPTER_DATA_DIR": long, "HOME": "/h"}, "linux")` →
  `f"/h/.local/state/harness/s/{h}/daemon-18473.sock"`; with `XDG_STATE_HOME="/st"` →
  `f"/st/harness/s/{h}/daemon-18473.sock"`; with `HOME="/" + "h" * 100` → `None`.
- `SocketPath.test_long_home_pinned_example` (the example the CLI pins for every client, `cli/src/lib/localSocket.spec.ts`
  "pins the example every client copies", and its next case): `LONG_HOME = "/home/" + "u" * 80`, env
  `{"HOME": LONG_HOME, "ADAPTER_DATA_DIR": LONG_HOME + "/.local/share/harness/cli/data", "XDG_STATE_HOME": "/st",
  "XDG_RUNTIME_DIR": runtime}`, hash `"410894cc1bc77e10"` (checked: `sha256` of that folder's text). `runtime` a temp
  folder at 0700 → `f"{runtime}/harness/410894cc1bc77e10/daemon-18473.sock"`; at 0755, at 01700, a link to it, a file in
  it, a missing path in it, `""`, or the relative `"run/user/1000"` → `"/st/harness/s/410894cc1bc77e10/daemon-18473.sock"`;
  platform `"darwin"` with `HOME="/h"` and the 0700 `runtime` → `"/h/.harness/s/410894cc1bc77e10/daemon-18473.sock"`.
- `Privacy.test_owner_only_socket_in_a_private_folder`: in a 0700 temp folder, a bound `AF_UNIX` socket at 0600 →
  `True`; the socket at 0666 → `False`; the folder at 0777 with the socket at 0600 → `False`; a regular file at 0600
  → `False`; a missing path → `False`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd samples/hackathon-fo/02-desk-assistant && python3 -m unittest -v test_mail_to_fo.SocketPath test_mail_to_fo.Privacy`
Expected: FAIL, `AttributeError: module 'mail_to_fo' has no attribute 'daemon_socket_path'` (and the others).

- [ ] **Step 3: Commit the red tests alone**

- [ ] **Step 4: Implement the rule and the check in `mail_to_fo.py`**

`harness_roots`, `daemon_data_dir`, `daemon_socket_path`, `socket_is_private` as the Interfaces say, in a section
above the WebSocket one. Its comment says the rule is a copy of the CLI's (`cli/src/lib/localSocket.ts` `socketPathIn`,
`shortSocketFolder`, `runtimeShortRoot`, `localSocketName`; `cli/src/lib/localTransport.ts` `socketIsPrivate`; the data
folder of `cli/src/config/harnessHome.ts` and `cli/src/config/env.ts`), kept to what the sample needs, and to change
with it. It names no file under `store/`.

- [ ] **Step 5: Run them and see them pass, then commit**

Run: the Step 2 command. Expected: PASS.

- [ ] **Step 6: Write the failing connection tests**

`Connect` class. Each test: a 0700 folder from `tempfile.mkdtemp(prefix="mf-", dir="/tmp")` (so the socket fits on
macOS) as `ADAPTER_DATA_DIR` (`unittest.mock.patch.dict(os.environ, …)`); a TCP trap the test holds on
`("127.0.0.1", 0)` that answers `HTTP/1.1 401 Unauthorized` and counts connections; its port is `P`, so the socket is
`<folder>/daemon-<P>.sock`. A fake daemon thread on that socket (chmod 0600) records each request head and answers
`HTTP/1.1 101 Switching Protocols` then one unmasked text frame `{"type":"connected"}`. `machine_id="m1"` is passed,
so no `harness` command runs. Every test ends with the trap at 0 connections.
- `test_connects_over_the_socket_never_tcp`: `m.Daemon(P, machine_id="m1")` returns; the head starts
  `b"GET /api/local-ws HTTP/1.1\r\n"`, holds `b"\r\nHost: localhost\r\n"` and no `origin:` (case-insensitive).
- `test_missing_socket_is_unreachable`: no fake daemon. `DaemonError` with `code == "DAEMON_UNREACHABLE"`; its text
  holds the socket path and ``Run `harness start`.``
- `test_socket_not_private_is_unreachable`: the socket at 0666, then (sub-test) the folder at 0777. `DAEMON_UNREACHABLE`,
  `"is not its private socket"`, and the fake daemon accepted no connection.
- `test_stale_socket_is_unreachable`: a socket bound and closed, its file left at 0600. `DAEMON_UNREACHABLE` with
  `"nothing answers at"` and the path.
- `test_refused_handshake`: the fake answers `HTTP/1.1 401 Unauthorized\r\n\r\n`. `code == "DAEMON_REFUSED"`,
  `detail == "HTTP/1.1 401 Unauthorized"`.

- [ ] **Step 7: Run them and see them fail**

Run: `python3 -m unittest -v test_mail_to_fo.Connect`
Expected: FAIL. Today `Daemon` dials `127.0.0.1:P`: the trap answers 401, so the first test raises `DAEMON_REFUSED` and
the trap counts 1; the missing-socket test gets `DAEMON_REFUSED`, not `DAEMON_UNREACHABLE`.

- [ ] **Step 8: Commit the red tests alone**

- [ ] **Step 9: Implement `open_daemon_socket` and the new `WebSocket`**

`open_daemon_socket`: the path from `daemon_socket_path(port)`; `None`, missing, or not private raise before any
connect; else `socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)` with `settimeout(timeout)` and `connect(path)`; an
`OSError` there is the refused-connect copy. `WebSocket(sock, path)` sends the same request with `Host: localhost`
and no `Origin`. `Daemon` opens `WebSocket(open_daemon_socket(port), LOCAL_WS_PATH)`. The module docstring (9-11), the
section title at 253 and the `--port` help say the socket: the help is "the daemon's configured port, which names its
socket".

- [ ] **Step 10: Run the whole file and see it pass, then commit**

Run: `python3 -m unittest -v`
Expected: PASS, every class (the existing `MailToText`, `State`, `Poll`, `Env` unchanged).

- [ ] **Step 11: The README says the socket (copy, one commit, no test)**

The spec's two rows (options, "Stuck?"), and the other two places that name `ws://127.0.0.1:18473` (leader
7548728577):

- Line 10, the diagram: `mail_to_fo.py ──Unix socket──▶ Harness daemon`.
- Line 111: ``--port N` (the daemon's configured port, which names its socket: default 18473, or the `HARNESS_PORT`
  variable)``.
- Lines 141-144, section 6 step 1: the script opens the daemon's socket, `daemon-<port>.sock` in its data folder
  (`~/.harness/cli/data` on macOS), and upgrades `/api/local-ws` on it (no `Origin` header, no token; only your
  account can open it); the lead-in "over the loopback WebSocket" says "over its socket".
- Line 170, the Stuck row: `DAEMON_UNREACHABLE: Harness is not running: …`, with the same fix as today.

---

### Task 2: The install check's diagnosis asks the CLI, not `/api/status`

**Effort:** high (a child process ended with its tree, on Windows only). **Depends on:** nothing; independent of #5008.
**Shares files with:** no other task.

**Files:**
- Modify: `cli/scripts/windows-ci/check-install.ps1:8-57` (`Show-Diagnosis` and the comment above it)
- Modify: `cli/src/scripts/windowsCiChecks.spec.ts:144-189` (`describe('on a FAIL')`)

**Interfaces:** none across tasks.

- [ ] **Step 1: Write the failing spec changes**

In `windowsCiChecks.spec.ts`, `describe('on a FAIL')`:
- `'shows the status, the processes, the host, every log tail and the harnesses'` (renamed): keeps `& $harness status`,
  `Get-Process -Name 'harness*'`, `current-pty`, the three trees, `-Tail 80`; adds
  `-ArgumentList 'ps', '--all', '--json'`; drops `/api/status` and `discoveryError`.
- `'asks only the local API that status names'` becomes `'reaches the daemon only through the CLI'`: the block holds
  no `/api/`, no `Invoke-RestMethod` or `Invoke-WebRequest`, no `18473`.
- New `'asks for the harnesses last, bounded to 20 s, and ends its whole tree past it'`: the index of
  `'ps', '--all', '--json'` is after the last `-Tail 80`; the block holds `WaitForExit(20000)`,
  `taskkill.exe /PID $p.Id /T /F` and `killed after 20 s`.
- The `win32` case `'runs to its end with nothing installed'`: expects `diagnosis done`; the line
  `--- diagnosis: harness ps --all --json` after the `no *.log under` lines; a line matching
  `/^harness ps --all --json: /m` (its `catch` printed the error and the block went on); no longer
  `harness status names no local api`.
- New `win32` case `'ends a harness ps that never answers after 20 s, its children too'` (timeout 60 s): as the case
  above, with `$harness` a `<home>\bin\harness.cmd` the test writes, `@ping -n 119 127.0.0.1 >nul` (a child that
  outlives a kill of `cmd.exe` alone). Expects `harness ps --all --json: killed after 20 s with no answer` and
  `diagnosis done`; then, through `powershell.exe`, no `Win32_Process` named `PING.EXE` whose command line holds
  `-n 119 127.0.0.1` (count `0`).

- [ ] **Step 2: Run it and see it fail**

Run: `cd cli && npx vitest run src/scripts/windowsCiChecks.spec.ts`
Expected: FAIL on macOS: the block has no `'ps', '--all', '--json'`, `WaitForExit(20000)` or `taskkill`, and holds
`/api/status` and `Invoke-RestMethod`. (The `win32` cases skip here.)

- [ ] **Step 3: Commit the red spec alone**

- [ ] **Step 4: Change `Show-Diagnosis`**

Lines 17-29 go (the `local api` parse, `Invoke-RestMethod`, the fields, the session loop, the "terminal created here"
line); `$text` goes with them, so the status call becomes one line. The processes, the host and the log tails follow
as today. Last in the function, after the log-tail loop:

```powershell
  # Last, as only this can hang: harness ps waits for the daemon with no bound of its own. Past 20 s its whole tree ends.
  Write-Host '--- diagnosis: harness ps --all --json'
  $out = $null; $err = $null
  try {
    $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
    $p = Start-Process -FilePath $harness -ArgumentList 'ps', '--all', '--json' -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    if (-not $p.WaitForExit(20000)) {
      & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null
      $null = $p.WaitForExit(5000)
      Write-Host 'harness ps --all --json: killed after 20 s with no answer'
    }
    Get-Content $out, $err -Raw -ErrorAction SilentlyContinue | Write-Host
  } catch { Write-Host "harness ps --all --json: $($_.Exception.Message)" }
  finally { if ($out) { Remove-Item $out, $err -Force -ErrorAction SilentlyContinue } }
```

The comment above the function (8-11) names the harnesses in place of "what its local API says", in the new order,
and says why: the TCP port wants the local credential (audit H1) and answers without it a cut-down status, while
`harness ps`, a CLI command, goes over the pipe. ASCII only. (`WaitForExit` does not trip the block's `\bexit\b` check.)

- [ ] **Step 5: Run it and see it pass, then commit**

Run: the Step 2 command. Expected: PASS (the `win32` cases skip on macOS; they run in `windows.yml`, Verification V4).

---

### Task 3: `opencodeCi.spec.ts` runs on the Windows runners

**Effort:** medium. **Depends on:** nothing; independent of #5008. **Shares files with:** Task 4
(`cli/src/scripts/opencodeCi.spec.ts`): never at the same time; Task 3 first.

The spec counts "the same spec in `windows.yml`'s unit job" as the Windows evidence, and that job runs `WINDOWS_SPECS`
only; the leader confirmed the entry (7548728577). `main` has since changed `scripts/ci-plan.py` (`PR_READS`, not
`WINDOWS_SPECS`), so the rebase meets no conflict there.

**Files:**
- Modify: `scripts/ci-plan.py:117` (`WINDOWS_SPECS`)
- Modify: `cli/src/scripts/opencodeCi.spec.ts`

**Interfaces:**
- Consumes: `windowsRunnerSpecs(): string[]` from `cli/src/testing/windowsRunnerSpecs.ts`.
- Produces: the case `'runs on the Windows runners'` that Task 4 keeps.

- [ ] **Step 1: Write the failing case**

In `opencodeCi.spec.ts`, a case `'runs on the Windows runners'`:
`expect(windowsRunnerSpecs()).toContain('src/scripts/opencodeCi.spec.ts')`. It is the spec's Windows evidence (spec,
Tests): `windows.yml`'s unit step runs `WINDOWS_SPECS` and nothing else.

- [ ] **Step 2: Run it and see it fail**

Run: `cd cli && npx vitest run src/scripts/opencodeCi.spec.ts -t 'Windows runners'`
Expected: FAIL, the list lacks `src/scripts/opencodeCi.spec.ts`.

- [ ] **Step 3: Commit the red case alone**

- [ ] **Step 4: Add `"cli/src/scripts/opencodeCi.spec.ts"` to `WINDOWS_SPECS`, beside `windowsCiChecks.spec.ts`**

- [ ] **Step 5: Run it and the planner's tests, then commit**

Run: `cd cli && npx vitest run src/scripts/opencodeCi.spec.ts` and, from the repository root,
`python3 -m unittest discover -s scripts/tests -p test_ci_plan.py`
Expected: PASS (`test_windows_yml_takes_its_spec_list_from_ci_plan` reads the new entry).

---

### Task 4: The OpenCode step reaches the installed daemon over its pipe

**Effort:** xhigh (a transport on three platforms, the pipe's proof, the credential). **Depends on:** #5008 merged and
this branch rebased onto `main` (it imports `openLocalDaemonWs`); Task 3 (shared spec file). **Shares files with:**
Task 3 (`cli/src/scripts/opencodeCi.spec.ts`).

**Files:**
- Delete: `cli/scripts/windows-ci/opencode.mjs`; Create: `cli/scripts/windows-ci/opencode.mts` (`git mv`, then edit)
- Modify: `cli/src/scripts/opencodeCi.spec.ts` (rewritten)
- Modify: `.github/workflows/windows.yml:411-427` (the two OpenCode steps)
- Modify: `scripts/tests/test_ci_plan.py:526` (`opencode.mjs` → `opencode.mts`)

**Interfaces:**
- Consumes, from #5008's `cli/src/testing/localDaemon.ts` (as on `origin/fix/4989-stack-status-credential`):
  `openLocalDaemonWs(dataDir: string, configuredPort: number, options?: ClientOptions, platform?: NodeJS.Platform): WebSocket`.
  On Windows it returns `pipeWebSocket(target)` or throws `NOT_RUNNING` ("Harness is not running here. Start it with
  `harness start`.") when no running daemon's record names a pipe; elsewhere a `ws+unix://` WebSocket, after
  refusing with `LocalDaemonRefused` a data folder too long for its socket.
- Consumes, for the fake daemon only: `listenLocalSocket`, `localSocketName`, `pipeProofOf` (`lib/localSocket.ts`);
  `newPipePath`, `PIPE_PROOF_HEADER` (`lib/windows/pipeAuth.ts`); `writeDaemonRecord` (`lib/daemonRecord.ts`);
  `NOT_RUNNING` (`lib/unreachable.ts`); `windowsRunnerSpecs` (Task 3).

- [ ] **Step 1: Rewrite `opencodeCi.spec.ts` as the red test**

`run(options)` builds the fixture of "Decisions" (profile, planted credential, `computer-id`, TCP trap, the fake
daemon on the socket or the proving pipe) and spawns
`process.execPath ['--import', 'tsx', ...(faster ? ['--import', fasterClock(faster)] : []), helper, mode, <profile>/project]`
with `cwd` the `cli` folder, `HOME`, `USERPROFILE` the profile and `PORT` the trap's port (the environment cleaned as
today). For this red commit `helper` is still `scripts/windows-ci/opencode.mjs`. Options: `rejectUpgrade`,
`unproven` (no proof header), `noDaemon`, `refusal`, `leftover`, `mode`, `unanswered`, `faster`. It returns `code`,
`stdout`, `stderr`, `requests`, `upgrades`, `tcpHeard`, and `sentCredential` (whether any upgrade carried
`x-harness-local`). The run's kill bound grows from 8 s to 60 s, and the describe timeout to 90 s, for tsx's start on
the slowest runner (windows-11-arm). These are bounds only: a passing run ends on its own.

Cases (every one also asserts `tcpHeard === 0` and `sentCredential === false`):
- `'reaches the daemon over its socket or pipe, never the TCP port, and checks the refusal before any pane is left'`:
  code 0, `ok   refused before a pane opened`, requests `['machine_select', 'agent_create', 'agents_list']`,
  `requests[0].payload` `{ machineId: 'fixture-computer', localProtocolVersion: 1 }`, `agent_create` with
  `{ engine: 'opencode', bypassPermission: false }` and no `prompt`, output never holds the planted credential.
- `'reports a real 401 from the daemon'` (`rejectUpgrade`): code 1, stderr holds `401`, `upgrades === 1`, requests `[]`.
- `'still rejects an incorrect refusal or a leftover OpenCode pane'` (`it.each`, as today): code 1, `FAIL`, the three
  requests.
- `'preserves bind mode prompt, session binding and deletion'`: as today.
- `'ends an unanswered poll as not bound, says why and still deletes the harness'` (`faster: 100`): as today.
- `'with no daemon there, ends at once with the reason'` (`noDaemon`): code 1; stderr has no `did not open within`
  (the 15 s timer never ran out); on Windows it holds `NOT_RUNNING`, elsewhere `ENOENT` and
  `join(data, localSocketName(PORT))`.
- `it.runIf(process.platform === 'win32')` `'sends nothing to a pipe that answers without the daemon\'s proof'`
  (`unproven`): code 1, stderr holds `closed before the connection was established`, requests `[]`.
- `'the install job runs it through tsx from cli/'`: in `windows.yml` (read as `windowsCiChecks.spec.ts` reads it,
  `\r?\n` for a CRLF checkout) both `- name: OpenCode` steps have `working-directory: cli` and run
  `node --import tsx scripts/windows-ci/opencode.mts bind|refused "$env:RUNNER_TEMP\oc-proj"`; no line names
  `opencode.mjs`.
- `'runs on the Windows runners'` (Task 3): kept.
- Gone: the missing and malformed credential cases, and `credentialAfter`.

- [ ] **Step 2: Run it and see it fail**

Run: `cd cli && npx vitest run src/scripts/opencodeCi.spec.ts`
Expected: FAIL on macOS. The script reads the planted credential and dials the trap: code 1 (`Unexpected server
response: 401`) where 0 is expected, and `tcpHeard` 1; the workflow case fails on `node cli/scripts/windows-ci/opencode.mjs`.

- [ ] **Step 3: Commit the red spec alone**

- [ ] **Step 4: `git mv` the script to `opencode.mts` and move it onto the socket**

- `installedCredential()`, its `lstatSync`/`readFileSync` of `hook-credential` and the run-39362659040 comment go.
- `connect()` opens `openLocalDaemonWs(join(root, 'cli', 'data'), Number(process.env.PORT || '18473'))`. The open
  timer, its `error` handler, `machine_select`, the waits and everything after stay as they are. No catch for
  `PipeUnproven` or `LocalDaemonRefused` (spec).
- The header: it speaks to the daemon's local WebSocket over its pipe (its socket elsewhere), through
  `src/testing/localDaemon.ts`; usage `node --import tsx scripts/windows-ci/opencode.mts bind|refused <folder>`, from
  `cli/`; `PORT` is the daemon's configured port (18473 by default); "Uses the installed daemon's existing local
  credential" goes. The shebang goes (plain node cannot run it). Types for the frames and waiters, so `npm run
  typecheck` (which covers `scripts/**`) passes.
- In the spec, `helper` becomes `scripts/windows-ci/opencode.mts`.

- [ ] **Step 5: Follow the rename**

- `windows.yml`: both OpenCode steps get `working-directory: cli` and run
  `node --import tsx scripts/windows-ci/opencode.mts bind "$env:RUNNER_TEMP\oc-proj"` (x64) and `… refused …`
  (arm64); the comment at 414 names `opencode.mts` and its pipe's open.
- `test_ci_plan.py:526`: `"cli/scripts/windows-ci/opencode.mts"` (still Windows-only on both legs: its folder rule).
- Not `store/tools/windows-ci/store-pipe.mjs:6`: its comment still names `opencode.mjs`, and stays (`store/` is no
  longer maintained). The PR body names it.

- [ ] **Step 6: Run the tests of what changed and see them pass**

Run, in `cli`: `npx vitest run src/scripts/opencodeCi.spec.ts src/testing/localDaemonGuard.spec.ts`; `npm run typecheck`.
From the repository root: `python3 -m unittest discover -s scripts/tests -p test_ci_plan.py`.
Expected: PASS (the `win32` case skips on macOS). The guard scans `cli/scripts`, so it now covers `opencode.mts`.

- [ ] **Step 7: Commit**

---

## Verification

Tasks and their order: 1, 2, 3 run independently of #5008 and of each other; 4 runs after 3 and after the rebase onto
`main` with #5008. Longest chain: #5008 merged → rebase → Task 3 → Task 4.

**V1. Each task, on this Mac Studio:** the commands in its steps. The sample's tests run here and nowhere in CI
(`samples/` selects no suite in `scripts/ci-plan.py`).

**V2. The whole branch, on this Mac Studio, after Task 4:**
- `cd samples/hackathon-fo/02-desk-assistant && python3 -m unittest -v`
- `cd cli && npx vitest run src/scripts/opencodeCi.spec.ts src/scripts/windowsCiChecks.spec.ts src/testing/localDaemonGuard.spec.ts src/testing/localDaemon.spec.ts`
- `cd cli && npm run typecheck` (`opencode.mts`; PR CI's `cli-typecheck` runs it too)
- `python3 -m unittest discover -s scripts/tests -p test_ci_plan.py`

**V3. Linux:** PR CI's `cli-tests` runs both specs on Linux. The sample's tests on a Linux computer where the tester
reaches one; otherwise the PR says they ran on macOS only.

**V4. Windows: `windows.yml` once, on the PR head, alone, on the leader's turn.** This tab has no Windows computer
(leader 7548728577), so that run is the first and only Windows run of the `win32` cases; nothing runs them before it.
The branch changes Windows-only files, so PR CI's `windows-e2e` calls `windows.yml` on x64 and arm64. Keep the PR a
draft until the head is final (a draft runs no suite), ask the leader for the turn, then mark it ready. A person
should see:
- `windows-pty`, step "Contract suite against the real host, and the Windows CLI specs", both legs:
  `src/scripts/opencodeCi.spec.ts` and `src/scripts/windowsCiChecks.spec.ts` pass with their `win32` cases run (the
  file's count shows no skip for them): the fake daemon on a proving pipe, the squatter case, and `Show-Diagnosis`
  under Windows PowerShell 5.1, with nothing installed (the `harness ps --all --json` section last) and with a
  `harness ps` that never answers (`killed after 20 s with no answer`, its `ping` child gone).
- `install` arm64, step "OpenCode is refused on Windows on Arm before a pane opens" (gating):
  `[opencode] ok   refused before a pane opened, with B4.12's sentence; no OpenCode harness is listed`.
- `install` x64, step "OpenCode binds its session…" (not gating): `[opencode] created <id> …` (the pipe opened and
  the daemon answered), then `bound` or `not bound` and why; never an open error.
- `install`, step "Check the install": passes on both legs. The diagnosis prints only on a FAIL; its Windows run is
  the `win32` case above.

**V5. What PR CI does not run:** none in this branch's area. No core, services, harnessd or other coverage-gate file;
no serial, PTY or shell code; no e2e file; no Codex hooks, Desktop, Device, VS Code, TUI or OS. The Windows VM end to
end (`docs/testing/windows-cli-e2e.md`, scenario 1) also runs `check-install.ps1`, but V4 covers the script and its
diagnosis; it is not needed.

**V6. Local gates:** `python3 scripts/local-checks.py --list` with every path of this branch prints `{}` on base
`5392cc250`: no local gate. Run `--list` again after the rebase onto `main`, then `--run` from a clean tree for the
receipt in the PR body (spec).

**Not planned:** the sample against a live daemon. It needs the user's own signed-in daemon (and Fo for `--check`);
the spec does not ask for it.

**The pull request says:**
- the platforms: macOS, Linux, Windows x64 and arm64;
- that the diagnosis no longer prints `discoveryReady`, `discoveryError`, `harnessd`, `terminalTargets`, or the line
  "the terminal created here, <id>: listed / NOT listed" (ken-leader01, 7548199557; leader 7548339563);
- that the diagnosis now prints `harness ps --all --json` last, after the log tails, bounded to 20 s (leader
  7548728577);
- that `store/tools/windows-ci/store-pipe.mjs:6` still names `cli/scripts/windows-ci/opencode.mjs`, a stale comment
  left alone as `store/` is no longer maintained (leader 7548728577);
- the V4 run link, the red-then-green commits, and the V6 receipt.

