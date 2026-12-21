# Hooks and commands end by themselves (#5784): implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: run this plan as hn-crew phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** the three hook scripts, the failure path of the commands agents run (`onError`), and `version`, `help` and
usage end by themselves, with the same codes and whole output, and a guard spec keeps `process.exit` from coming back.

**Architecture:** one way to end: set `process.exitCode`, let go of what still holds the process (close it, or `unref` it
where today's exit cut it), and return. Where the CLI's own code cannot return, `endHere(code)` (`lib/processEnd.ts`)
sets the code and throws a private `Ended` that a capture callback drops. The hooks are self-contained, so each carries
the rule itself. People's commands keep `process.exit` through `onErrorExit`. A guard counts `process.exit` per file
against a table that only shrinks.

**Tech Stack:** TypeScript and plain Node ESM (Node 24), vitest, tsx.

**Spec:** `docs/plans/2026-12-21-exit-deadlock-design.md`, with the leader's eight decisions in this plan's brief (scope
A; no backstop; the guard; (b) for `onError`'s callers; the capture drops `Ended` only; the lean-entry imports spec; the
evidence; Windows placement).

## Global Constraints

- No backstop timer, and no `process.exit` kept beside a natural end (decision 2).
- Exit codes and output stay as today, output whole before the end. No new copy.
- The hook scripts import Node built-ins only and nothing shared; each writes the rule itself.
- Red tests run the real script or command in a child with the `STUCK_EXIT` preload (`import { STUCK_EXIT } from
  '<rel>/lib/windows/__fixtures__/stuckExit.js'`, passed as `--import <STUCK_EXIT>` or in `NODE_OPTIONS`), so today's
  code hangs every time. Each child is bounded by a timeout and killed by its own pid at the bound; no fixed sleeps.
- Every run uses a throwaway home and data folder: never the real daemon (port 18473), `~/.claude`, `~/.codex` or tmux
  server; unset `TMUX`/`TMUX_PANE`, point `TMUX_TMPDIR` at a folder that exists (cli/AGENTS.md rule 6). A test kills only
  the processes it started, by pid, and deletes only folders it made.
- Comments say why and name the measurement: nodejs/node#54918, #5775 (24 of 120 hung with `process.exit` under the two
  V8 switches, 0 of 120 ending by themselves), #5784.
- macOS, Linux and Windows alike; Windows reaches the daemon over a named pipe, where `unref` works too.
- `lib/processEnd.ts` joins `src/architecture.coreFiles.txt` (it is `config/loadEnv.ts`'s own end, moved; the PR says
  so). A task that adds a spec guarding a core file runs `npx tsx scripts/gen-core-specs.ts` in `cli/`.
- After every task, from `cli/`: `npm run typecheck` and the task's specs with `npx vitest run <files>` green.
- The PR names nodejs/node#54918's state when it is opened.

## Checked before this plan (2026-12-21, Node 24.3, from the sources, `process.exit` replaced by a recorder)

| checked | found |
|---|---|
| the 16 commands agents run, on their ordinary failures (no daemon, no pane, an unreadable computer-id, a usage error) | none calls `process.exit`: each returns its own code (1 or 2), in 0.55 to 1.3 s. `agentClient/commands.ts` `run` returns a code for any throw of a verb's body, `messages/command.ts` `paneCommand` and `agentClient/settings.ts` catch theirs; `deviceClaude/command.ts` `runDeviceCommand` has no catch of its own; `mcpCommand` rejects when its input fails |
| `hook/notify.mjs` claude/codex PreToolUse, stdin closed, port closed | at the exit (15 ms) it holds a `PipeWrap` (stdin) and a `Timeout` (`readStdin`'s 1 s timer, never cleared); ends at 1,016 ms without the exit |
| Node 24: a throw in a module a top-level `await import()` loads, and a throw from a `.catch` handler | both reach the capture callback; `process.exitCode` set before is kept; other work already running goes on |
| the same with a `process.on('unhandledRejection')` listener installed | the listener sees the rejection first: the core's fatal guard (`core/main.ts`) and `lib/log.ts` `exitOnFatal` would report an `Ended` |
| `statusline.mjs` today | own command `exit 3` → 3; killed by a signal → 1; a shell that cannot start (`--bash /nonexistent/bash`) → 1 (Node emits `error` then `close`, no `exit`) |

## Review Focus

1. **An engine that closes the hook's stdout (or stderr) before the hook writes** (`{}` for cursor, hermes, agy,
   copilot; the messages hook's JSON; notify's "admission is held" line). Today the exit in the write's callback came
   before the `error` event; ending by itself, an unheard `error` crashes the hook with a stack and code 1, which an
   engine shows as a failed hook. Expected: code 0, nothing on stderr. Tests: Task 5 case 6, Task 7 case 5.
2. **A people's command failing through `onError` by mistake** would now wait on what it holds, with no backstop.
   Expected: only the 16 commands agents run use `onError`. Test: Task 3's dispatch check.
3. **An `Ended` that meets an `unhandledRejection` listener** (the core's fatal guard, `exitOnFatal`) is logged as a
   fault and, under `exitOnFatal`, exits. Expected: `endHere` is called only from `cli.ts`, `config/loadEnv.ts` and
   `lib/commandFailure.ts`, none of which runs after such a listener is installed (`harness start` fails through
   `failForegroundStart` or `onErrorExit`; the core's own start refuses at import, before `runForeground`). Test: Task
   10's callers check.
4. **stdin that delivers part of a payload and never closes, or more than the hook's cap.** Expected: the hook lets go
   of stdin after its wait or past its cap and ends with 0. Tests: Task 5 case 5, Task 7 cases 3 and 4.
5. **A daemon that takes the observed request and never answers**, over the socket or the Windows pipe. Expected: the
   hook ends once the request is written, as today. Tests: Task 5 cases 3 and 7, Task 9 case 2.

---

## Tasks

| Task | Depends on | Effort |
|---|---|---|
| 1. `lib/processEnd.ts`; `loadEnv` uses it | none | high |
| 2. `version`, `help`, `help agents`, usage end by themselves | 1 | high |
| 3. `onError` ends by itself; people's commands fail through `onErrorExit` | 1, 2 | xhigh |
| 4. `mcp` lets go of its running calls when its input fails | 3 | high |
| 5. `hook/notify.mjs` ends by itself | none | xhigh |
| 6. `hook/statusline.mjs` ends by itself | none | high |
| 7. The Agent Messages hook ends by itself | none | high |
| 8. The lean entries' static imports, held to a list | none | medium |
| 9. notify over a real Windows pipe, on Windows | 1, 5 | high |
| 10. The `process.exit` guard | 1, 2, 3, 5, 6, 7 | high |

Longest chain: 1 → 2 → 3 → 4 (or → 10). Tasks 1, 5, 6, 7 and 8 start at once.

### Task 1: `lib/processEnd.ts`, and the refused start uses it

**Files:**
- Create: `cli/src/lib/processEnd.ts`, `cli/src/lib/processEnd.spec.ts`
- Modify: `cli/src/config/loadEnv.ts`, `cli/src/config/loadEnv.spec.ts`, `cli/src/architecture.coreFiles.txt`,
  `cli/src/architecture.coreSpecs.txt` (generated)

**Interfaces:**
- Produces: `endHere(code: number): never` and `isEnded(error: unknown): boolean`, from `cli/src/lib/processEnd.ts`.

- [ ] **Step 1: Write the failing tests** in `processEnd.spec.ts`.
  - In process (coverage; vitest's own error handling untouched): in each case spy
    `process.hasUncaughtExceptionCaptureCallback` (`false` once, then `true`), `process.setUncaughtExceptionCaptureCallback`
    (no-op) and `process.stderr.write`; restore them and `process.exitCode` after.
    ```ts
    it('sets the code, sets the capture once, and throws an end; the capture drops an end and says any other error', () => {
      let first: unknown; try { endHere(3) } catch (e) { first = e }
      expect(isEnded(first)).toBe(true); expect(process.exitCode).toBe(3)
      expect(() => endHere(4)).toThrow(); expect(process.exitCode).toBe(4)
      expect(set).toHaveBeenCalledTimes(1); expect(isEnded(new Error('x'))).toBe(false)
      const capture = set.mock.calls[0]![0]!; capture(first); expect(write).not.toHaveBeenCalled()
      capture(new Error('later fault'))
      expect(String(write.mock.calls[0]![0])).toMatch(/^Error: later fault\n\s+at /); expect(process.exitCode).toBe(1)
    })
    ```
  - In a child (`node --import tsx --import <STUCK_EXIT> --input-type=module -e <script>`, cwd `cli/`, 20 s bound):
    `try { endHere(2) } catch {}; endHere(5); console.log('went on')` → `{ status: 5, stdout: '', stderr: '' }` (a second
    call that threw `ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET` would say so with code 1);
    `Promise.resolve().then(() => endHere(4))` → `{ status: 4, stdout: '', stderr: '' }`;
    `try { endHere(0) } catch {}; setTimeout(() => { throw new Error('later fault') })` → status 1, stdout `''`, stderr
    starts with `Error: later fault`.
  - `loadEnv.spec.ts` 'ends it by an error thrown to the top, which Node does not report': the throw is an end
    (`isEnded`), `process.exitCode` 1, the capture set once (spies as above). The STUCK_EXIT case there stays as it is.
- [ ] **Step 2: Run** `npx vitest run src/lib/processEnd.spec.ts src/config/loadEnv.spec.ts`. Expected: FAIL, the module
  `./processEnd.js` does not exist. Commit (red).
- [ ] **Step 3: Implement.** `processEnd.ts`: a private `class Ended extends Error` (name `Ended`, message
  `ended here with exit code <code>`); `endHere(code)` sets `process.exitCode = code`, installs the capture with
  `process.setUncaughtExceptionCaptureCallback` only when `process.hasUncaughtExceptionCaptureCallback()` is false, and
  throws `new Ended(code)`; the capture returns on an `Ended`, else writes `` `${inspect(error)}\n` `` (`node:util`) to
  stderr and sets `process.exitCode = 1`. The why of `endStart`'s comment moves here. `loadEnv.ts`: `endStart` goes;
  `loadEnvAtStart`'s `end` defaults to `() => endHere(1)`. Add `lib/processEnd.ts` to `architecture.coreFiles.txt` where
  `src/architecture.spec.ts` asks; regenerate `architecture.coreSpecs.txt`.
- [ ] **Step 4: Run** the two specs, `src/architecture.spec.ts` and `src/testing/coreSpecs.spec.ts`. Expected: PASS.
  Commit.

### Task 2: `version`, `help`, `help agents` and usage end by themselves

**Files:**
- Create: `cli/src/cliEnds.spec.ts`
- Modify: `cli/src/cli.ts` (`usage()` at :160-333, `help agents` at :2917, `version` at :2922-2926)

**Interfaces:**
- Consumes: `endHere` (Task 1).
- Produces: `cliEnds.spec.ts`'s helper `harness(args: string[], stuck: boolean, input?: string): { status: number |
  null; stdout: string; stderr: string }`: `src/entry.ts` from the sources through tsx's loader (as `entry.spec.ts`
  runs it), `--import <STUCK_EXIT>` when `stuck`, with an environment built from scratch (PATH; HOME, USERPROFILE,
  ADAPTER_DATA_DIR and HARNESS_AUTH_DIR in a throwaway folder; Windows' TEMP, TMP, SystemRoot), so no agent variable of
  the runner's leaks into `helpFor`; `spawnSync` with a 30 s timeout and `killSignal: 'SIGKILL'`.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  it.each([['version'], ['version', '--json'], ['--version'], ['-v'], ['--help'], ['-h'], ['help'], [],
    ['help', 'agents'], ['nope'], ['auth', 'nope']])('harness %j ends by itself, as it ended with process.exit', (...args) => {
    const stuck = harness(args, true)
    expect(stuck).toEqual(harness(args, false))
    expect(stuck.status).toBe(['nope', 'auth'].includes(args[0]) ? 1 : 0)
  })
  it('says the same words', () => {
    expect(harness(['help', 'agents'], true).stdout).toBe(`${agentsHelp()}\n`)
    expect(harness(['version'], true).stdout).toBe(`${JSON.parse(harness(['version', '--json'], true).stdout).version}\n`)
    const unknown = harness(['nope'], true)
    expect(unknown.stderr).toBe('Unknown command: nope\n'); expect(unknown.stdout).toMatch(/^harness v\S+ — connect this computer/)
  })
  ```
- [ ] **Step 2: Run** `npx vitest run src/cliEnds.spec.ts`. Expected: FAIL, every stuck run killed at the bound
  (`status: null`, stderr `process.exit was called`). Commit (red).
- [ ] **Step 3: Implement.** In `cli.ts`: `usage()` ends with `endHere(exitCode)`; `help agents` prints, then
  `endHere(0)`; the version block prints, then `endHere(0)`. A comment at `usage()` says why (#5784). `start --help`
  (:3039) and the rest keep `process.exit` (scope A): `cli.ts` goes from 129 calls to 126.
- [ ] **Step 4: Run** `npx vitest run src/cliEnds.spec.ts src/entry.spec.ts`. Expected: PASS. Commit.

### Task 3: `onError` ends by itself; people's commands fail through `onErrorExit`

**Files:**
- Modify: `cli/src/lib/commandFailure.ts`, `cli/src/lib/commandFailure.spec.ts`, `cli/src/lib/daemonState.ts`
  (:127-155), `cli/src/cli.ts`, `cli/src/cliEnds.spec.ts`

**Interfaces:**
- Consumes: `endHere`, `isEnded` (Task 1); `harness()` (Task 2).
- Produces: in `daemonState.ts`, `sayFailure(err: unknown, sayFault: () => void): void` (the trust-file lines or
  `sayFault()`, then `removePidFileIf(process.pid)`) and `exitSaying(err: unknown, code: number, sayFault: () => void):
  never` = `sayFailure` then `process.exit(code)`, the file's one call, kept for `failForegroundStart` and `onErrorExit`.
  In `commandFailure.ts`, `onError(err: unknown, code = 1): never` and `onErrorExit(err: unknown, code = 1): never`, both
  saying a fault as `onError` says it today.

- [ ] **Step 1: Write the failing tests.**
  - `commandFailure.spec.ts`: the three cases there become `onErrorExit`'s (unchanged lines, `process.exit` spied).
    New: `it('says why as before, lets go of its own pid file, and ends by itself with the code')`: a pid file naming
    `process.pid` in the throwaway data folder; capture spies as in Task 1; `process.exit` spied to fail the test if
    called; `onError(error, 3)` throws an end; `said.mock.calls` equals `[['Failed to start adapter:', error]]`;
    `process.exitCode` 3; the pid file is gone. `it('passes an end on, saying nothing')`: an end caught from
    `endHere(2)`; `expect(() => onError(end)).toThrow(end as Error)`; `console.error` not called; exitCode stays 2.
  - `cliEnds.spec.ts`: `it('a failure that reaches onError ends by itself, saying why')`: a child from the sources
    under STUCK_EXIT runs `Promise.reject(new Error('could not reach the backend')).catch(onError)` → status 1, stdout
    `''`, stderr starts with `Failed to start adapter: Error: could not reach the backend\n`.
  - `cliEnds.spec.ts`: `it('fails the commands agents run through onError, and people\'s through onErrorExit')`: parse
    `cli.ts` with `typescript`; the `case` labels of the `switch (cmd)` whose clause names the identifier `onError`
    equal, sorted, `close delete device keys mcp ps reply resume route send settings show tell wait watch whoami`, and
    no other place in `cli.ts` but its import names `onError` (`wantedDaemonIdentity` uses `onErrorExit`).
  - `cliEnds.spec.ts`: `it.each` over the 16 (`send abc hi`, `keys abc Enter`, `whoami`, `ps`, `settings`, `mcp`,
    `show abc`, `reply abc hi`, `route abc`, `resume abc`, `tell abc hi`, `wait abc`, `watch abc`, `close abc`,
    `delete abc`, `device claude asked`; stdin `''`, `PORT` a port nobody holds): the stuck run equals the plain run and
    is not killed. Green before this task (they return their own codes): it holds decision 4's in-process run of each.
- [ ] **Step 2: Run** `npx vitest run src/lib/commandFailure.spec.ts src/cliEnds.spec.ts`. Expected: FAIL on the new
  `onError` cases (it calls `process.exit`), the child (killed at the bound) and the dispatch check. Commit (red).
- [ ] **Step 3: Implement.** `daemonState.ts` splits as in Interfaces; `failForegroundStart` unchanged. `commandFailure.ts`:
  a private `sayCommandFault(err)` holds today's three branches; `onError` throws an end it is given as it is, else
  `sayFailure(err, () => sayCommandFault(err))` then `endHere(code)`; `onErrorExit` is `exitSaying(err, code, () =>
  sayCommandFault(err))`; the file's doc says which commands take which and why (#5784, scope A). `cli.ts`: every use of
  `onError` outside the 16 cases becomes `onErrorExit`, the start's `--device-dump` refusal,
  `.catch(foreground ? failForegroundStart : onErrorExit)` and `wantedDaemonIdentity` among them.
- [ ] **Step 4: Read the 16 for what they can still hold when they fail into `onError`.** Start from the table in
  "Checked before this plan": the verbs `run` wraps and `send`, `keys`, `settings` reach `onError` only by a throw outside
  their own catch, before they open anything; read `runDeviceCommand`'s subcommands (its requests clear their timers and
  destroy their sockets: `devices/listenerClient.ts`, `deviceClaude/asked.ts`, `devices/notice.ts`,
  `deviceClaude/command.ts:725-735`; `hookInput` reads stdin to its end); `mcp` is Task 4. Put the table (command, way
  into `onError`, what is open then, released by) in the PR body. A holder found outside these files is reported to the
  main session as a new task, not fixed here.
- [ ] **Step 5: Run** the two specs and `src/lib/daemonState.failedStart.spec.ts`. Expected: PASS. Commit.

### Task 4: `mcp` lets go of its running calls when its input fails

**Files:**
- Modify: `cli/src/agentClient/mcp.ts` (`harnessRunner` :270, `McpDeps` :281, `mcpCommand` :381),
  `cli/src/agentClient/mcp.spec.ts`, `cli/src/cli.ts` (the `mcp` case)

**Interfaces:**
- Consumes: `onError` (Task 3).
- Produces: `harnessRunner(scriptPath: string): Runner & { letGo(): void }`; `McpDeps.letGo?: () => void`, what
  `mcpCommand` calls when its input fails, before it rethrows.

- [ ] **Step 1: Write the failing test** `it('lets go of the calls still running when its input fails, and ends by
  itself (#5784)')`. Two scripts written to a throwaway folder (a file, not `-e`: `harnessRunner` hands the child
  `process.execArgv`): a sleeper that writes its pid to a file and keeps a timer; a server that runs
  `mcpCommand({ run, letGo: run.letGo, env: {}, session: 's' }, input, new PassThrough()).catch(onError)` with
  `run = harnessRunner(sleeper)`, writes one `tools/call` of `harness_list`, waits for the pid file (bounded), then
  `input.destroy(new Error('stdin failed'))`. Run the server from the sources under STUCK_EXIT, 30 s bound: status 1,
  stderr starts with `Failed to start adapter: Error: stdin failed`, and the sleeper still runs
  (`process.kill(pid, 0)`), as today's exit left it; the test then kills the sleeper by that pid.
- [ ] **Step 2: Run** `npx vitest run src/agentClient/mcp.spec.ts`. Expected: FAIL, the server killed at the bound (the
  sleeper's pipes hold it). Commit (red).
- [ ] **Step 3: Implement.** `harnessRunner` keeps its running children (added at spawn, removed at `close`); `letGo()`
  unrefs each and destroys its stdout and stderr. `mcpCommand` catches a throw of its input loop, calls `deps.letGo?.()`
  and rethrows. `cli.ts`: `const run = harnessRunner(SCRIPT_PATH)`, passed as `run` and `letGo: run.letGo`.
- [ ] **Step 4: Run** the spec. Expected: PASS. Commit.

### Task 5: `hook/notify.mjs` ends by itself

**Files:**
- Modify: `cli/hook/notify.mjs` (`readStdin` :325, `postObserved` :548-572, the header :15, `main()`'s end
  :3193-3206), `cli/src/hookNotify.spec.ts`

**Interfaces:**
- Produces: `RunHookOpts` in `hookNotify.spec.ts` gains `stuckExit?: boolean` (NODE_OPTIONS gains
  `--import <STUCK_EXIT>`, and the child is killed by its pid 20 s after its start, the run rejecting with
  `notify.mjs did not end: <stderr>`), `stdinLeftOpen?: string` (written in place of `input`, stdin never ended) and
  `stdoutClosed?: boolean` (the reader closes its end of stdout at once).

- [ ] **Step 1: Write the failing tests**, a `describe('ends by itself, with process.exit stuck (#5784)')`, each with
  `stuckExit: true` and `stderr: []` collected, stand-ins from `collect()`:
  1. claude `Stop` outside a pane, answered: stdout `''`, stderr empty, the stand-in got `/api/hook/observed`.
  2. claude `SessionStart` in a Harness pane (the options an existing in-pane session-start case uses), answered:
     stdout `''`, the stand-in got `/api/hook/session-start`.
  3. claude `Stop` outside a pane, the stand-in reads the request and never answers (its sockets closed in cleanup):
     ends with 0, stdout `''`, and the stand-in got the request.
  4. cursor `stop` outside a pane, answered: stdout exactly `{}\n`.
  5. `stdinLeftOpen: '{"hook_event_name":"Stop"'`: ends with 0 after the 1 s wait, stdout `''`.
  6. cursor `stop` with `stdoutClosed: true`: code 0, stderr empty.
  7. In the W1 describe (`pipeDaemon` faked on a Mac): claude `Stop` outside a pane, the pipe stand-in never answers:
     ends with 0 and the stand-in got the request.
- [ ] **Step 2: Run** `npx vitest run src/hookNotify.spec.ts -t '#5784|W1'`. Expected: FAIL, each killed at the bound.
  Commit (red).
- [ ] **Step 3: Implement.** `readStdin` clears its timer on `end` and `error`; at the timer it resolves and destroys
  stdin. `postObserved`, once the request is written (`finish`), unrefs its socket: the write already handed over still
  reaches the daemon, a daemon that never answers holds nothing. `main()`'s `finally` sets `process.exitCode = 0`, writes
  `{}\n` for cursor, hermes, agy and copilot, and returns. An `error` on stdout and on stderr is listened for and dropped,
  with the comment of Review Focus 1. Any other handle the red tests find is let go the same way. Comments that name
  "the exit" (the header, `postObserved`'s doc) say how it ends now.
- [ ] **Step 4: Run** the whole `src/hookNotify.spec.ts` and `src/hookNotify.question.spec.ts`. Expected: PASS. Commit.

### Task 6: `hook/statusline.mjs` ends by itself

**Files:**
- Modify: `cli/hook/statusline.mjs` (`main()` :143-160), `cli/src/engines/claude/statusLine.spec.ts`,
  `cli/src/config/localPath.hook.spec.ts` (its pinned line, :66-67)

- [ ] **Step 1: Write the failing tests** in `statusLine.spec.ts`: `run` gains Node arguments placed before the script;
  each case passes `['--import', STUCK_EXIT]`:
  - no own command (`--data` alone): `{ status: 0, stdout: '', stderr: '' }`;
  - `--then b64('echo own-line; exit 3')`: `{ status: 3, stdout: 'own-line\n', stderr: '' }`;
  - `it.skipIf(process.platform === 'win32')`: `--then b64('kill -TERM $$')`: status 1;
  - `--bash /nonexistent/bash --then b64('echo x')`: status 1, stdout `''`.
  In `localPath.hook.spec.ts` the pinned line becomes `if (!command || refusedPath(bash)) return`, same order checks.
- [ ] **Step 2: Run** `npx vitest run src/engines/claude/statusLine.spec.ts src/config/localPath.hook.spec.ts`. Expected:
  FAIL, the stuck runs killed at the 15 s bound and the pinned line not found. Commit (red).
- [ ] **Step 3: Implement.** No own command or a refused shell returns; `error` sets `process.exitCode = 1`; `exit` sets
  `process.exitCode = code ?? (signal ? 1 : 0)`; `main().catch(() => {})`, the code 0 by default.
- [ ] **Step 4: Run** the two specs and `src/engines/kit/statusLine.spec.ts`. Expected: PASS. Commit.

### Task 7: The Agent Messages hook ends by itself

**Files:**
- Modify: `cli/src/engines/kit/messagesHook.ts` (`MESSAGES_HOOK_SOURCE`: `readInput` and the last line),
  `cli/src/messages/inbox.spec.ts`

- [ ] **Step 1: Write the failing tests**, a `describe('the messages hook ends by itself (#5784)')` in `inbox.spec.ts`:
  `writeMessagesHook(root)`, then `process.execPath --import <STUCK_EXIT> <root>/hook.mjs --root <root>` with
  `{ PATH, TMUX_PANE: '%3' }`, 20 s bound:
  1. one message waiting (`inbox.put`): stdout is its JSON whole (as the case 'claims what waits…' reads it), status 0,
     stderr `''`;
  2. nothing waiting: `{ status: 0, stdout: '', stderr: '' }`;
  3. a message waiting, `{"session_id":"s1"` written and stdin left open: status 0 after the 1 s wait, its JSON on stdout;
  4. a message waiting, 1 MiB + 1 byte written and stdin left open: status 0, its JSON on stdout;
  5. a message waiting, the reader's end of stdout closed at once: status 0, stderr `''`.
- [ ] **Step 2: Run** `npx vitest run src/messages/inbox.spec.ts`. Expected: FAIL, each killed at the bound. Commit
  (red).
- [ ] **Step 3: Implement** in the source: `readInput` destroys stdin at its 1 s timer and past `MAX_INPUT`; an `error`
  on stdout is listened for and dropped; the write's callback stays (output whole before the end); the last line becomes
  `main().catch(() => {}).finally(() => { process.exitCode = 0 })`. The header comment's "always exits 0" says it ends
  with 0 by itself. The daemon rewrites installed copies (`messagesHookWritten` compares the source).
- [ ] **Step 4: Run** `inbox.spec.ts`, `src/engines/kit/messagesHook.spec.ts`, `src/engines/kit/hookSettings.spec.ts`.
  Expected: PASS. Commit.

### Task 8: The lean entries' static imports, held to a list

**Files:**
- Create: `cli/src/leanEntry.imports.spec.ts`

**Interfaces:**
- Produces: in the spec, `heldTo(file: string, expected: readonly string[], code: string): void`, which throws unless
  `code`'s static imports (import declarations, type-only ones aside, and `export … from`, in order) equal `expected`.
  Its message names each new import: `<file> loads <specifier> statically: it runs before the start's refusal and could
  hold a refused start open (#5775, #5784). Import it after the refusal with import(), or change this list in a
  reviewed pull request.`

- [ ] **Step 1: Write the tests**: `heldTo('leanEntry.ts', LEAN, source + "\nimport './extra.js'\n")` throws a message
  containing `./extra.js`; then `it.each` over `leanEntry.ts` with `['./lib/connectWait.js', 'node:url',
  './config/localPath.js']` and `leanCoreEntry.ts` with `['./lib/connectWait.js', './harnessd/protocol.js',
  './config/localPath.js']`: `heldTo` does not throw on the file as it is.
- [ ] **Step 2: Run** `npx vitest run src/leanEntry.imports.spec.ts`. Expected: FAIL, `heldTo` not defined. Commit (red).
- [ ] **Step 3: Implement** `heldTo` with the `typescript` parser.
- [ ] **Step 4: Run** the spec. Expected: PASS. Commit.

### Task 9: notify over a real Windows pipe, on Windows

**Files:**
- Create: `cli/src/lib/windows/hookEnd.windows.real.spec.ts`
- Modify: `cli/src/architecture.coreSpecs.txt` (generated: the spec imports core files)

A test of Task 5's behavior on the pipe route, which only Windows has: no behavior change, one commit. Its red is Task
5's faked-pipe case 7 on a Mac; it runs green in PR CI's `windows-e2e` (x64), which a change under `cli/hook/` selects.

- [ ] **Step 1: Write the spec**, `describe.runIf(process.platform === 'win32')`: a stand-in as
  `hookCaller.windows.real.spec.ts`'s `daemon()` builds it (its `daemon-token`, `writeDaemonRecord`, a pipe from
  `newPipePath()` served by `listenLocalSocket` with the token), and a variant that reads the request and never answers;
  the hook run as `process.execPath --import <STUCK_EXIT> notify.mjs --port <port> --data-dir <data>`, with
  `hookCaller`'s `hookEnv()` shape, killed by its pid 30 s after its start: (1) claude `Stop` outside a pane, answered:
  `{ code: 0, stdout: '', stderr: '' }`; (2) the same, never answered: ends with 0, the stand-in got the request; (3)
  cursor `stop`, answered: stdout `{}\n`. Imports only `../localSocket.js`, `../daemonRecord.js` and files under
  `lib/windows/`, so `scripts/ci-plan.py` needs no new entry (`cli/hook/` selects `windows-e2e` by its own rule).
- [ ] **Step 2:** regenerate `architecture.coreSpecs.txt`; run `npx vitest run src/lib/windows/hookEnd.windows.real.spec.ts
  src/testing/coreSpecs.spec.ts` (skipped off Windows, list current). Commit.

### Task 10: The `process.exit` guard

**Files:**
- Create: `cli/src/architecture.processExit.spec.ts`
- Modify: `cli/AGENTS.md` (Rules: a rule 11)

**Interfaces:**
- Produces: in the spec, `exitsAgainst(table: Readonly<Record<string, { count: number; why: string }>>, counts:
  ReadonlyMap<string, number>): string[]` (one line per problem) and the table `EXITS`.

- [ ] **Step 1: Write the tests.** On fixtures first: a file with 1 call and no row → `<file> calls process.exit 1 time
  and has no row: end it by itself (set process.exitCode and return, or lib/processEnd.ts endHere) (#5784)`; a count
  above its row → names both counts; a count below its row → `lower <file>'s row to <n>: the list only shrinks`. Then
  the tree: every `.ts`, `.mjs` and `.cjs` under `cli/src` and `cli/hook` (`testing/sourceFiles.ts` `sourceFiles`),
  `*.spec.ts`, `*.test.ts`, `__fixtures__/` and `testing/` aside, comments stripped (`withoutComments`), each
  `process.exit` counted (`/\bprocess\s*\.\s*exit\b/g`: a call or the function handed on; a script source inside a `.ts`
  counts as that file); `exitsAgainst(EXITS, counts)` is `[]`; `EXITS` has no row for `hook/notify.mjs`,
  `hook/statusline.mjs`, `src/engines/kit/messagesHook.ts`, `src/lib/commandFailure.ts`, `src/lib/processEnd.ts`,
  `src/config/loadEnv.ts`; and the files that call `endHere(`, `processEnd.ts` aside, are exactly `src/cli.ts`,
  `src/config/loadEnv.ts`, `src/lib/commandFailure.ts` (Review Focus 3).
- [ ] **Step 2: Run** `npx vitest run src/architecture.processExit.spec.ts`. Expected: FAIL, `exitsAgainst` not defined.
  Commit (red).
- [ ] **Step 3: Implement** `exitsAgainst` and `EXITS`, recounted on the head. The rows expected, each with its why:
  `src/cli.ts` 126 (people's commands, scope A); `config/env.ts` (start-time refusals); `core/main.ts` (the core);
  `harnessd/master.ts`, `masterProcess.ts`, `serviceProcess.ts`, `services/process.ts`, `lib/log.ts` (harnessd and the
  services' processes); `services/updaterProcess.ts` (the updater); `engines/worker/*.ts` and
  `engines/others/readerRequests.ts` (engine reader processes recycled); `lib/connectors/mcpShimSource.ts` (the MCP
  shim); `engines/kit/launchStartup.ts`, `lib/engineProcess.ts` (launch probes); `engines/kit/windowsInstall.ts` (the
  Windows install wrapper); `lib/daemonState.ts` 1 (`failForegroundStart`, and people's commands through `onErrorExit`);
  `entry.ts` (an old Team account's boot job), `homeMove/start.ts` and `lib/daemonStop.ts` (daemon start and stop);
  `e2e/runGridSwitchTrace.ts`, `e2e/runMatrix.ts` (`harness e2e`); `services/agentBrowser/fakePodman.ts` (a stand-in
  podman). `lib/gridCredentials.ts` has its one only in a comment: no row. cli/AGENTS.md rule 11: a hook and a command
  agents run end by themselves; `process.exit` can hang Node for good (nodejs/node#54918, #5784); the spec lists each
  file that still calls it, with its count and why, and the list only shrinks.
- [ ] **Step 4: Run** the spec. Expected: PASS. Commit.

## Verification

Each check runs on the final head, after the final review. Nothing runs against production, a real account or the
real daemon; no check needs the person themselves.

1. **Timings, MacbookPro (this machine).** Two clean worktrees in `~/harnesses`: the branch's base
   (`git merge-base origin/main HEAD`) and the final head, `npm ci` in each `cli/`, each built with
   `node build-bundle.mjs` (`BUNDLE_OUT_DIR` in the scratchpad), and each checkout's Agent Messages `hook.mjs` written
   from its `MESSAGES_HOOK_SOURCE` (`npx tsx -e`). A measuring script in the scratchpad (not committed), on
   `~/harnesses/node-v24.22.3-darwin-arm64/bin/node` for both, runs 100 starts of each, before and after interleaved,
   start to the child's `close`: `notify.mjs` (claude PreToolUse outside a pane, a stand-in daemon on the data folder's
   socket as `hookNotify.spec.ts`'s `collect` and `daemonSocketFor` serve it; also claude `Stop`, which posts, beyond the
   spec for `postObserved`'s path), `statusline.mjs` (`--then` of `echo ok`), `hook.mjs` (one message, put again before
   each start, `TMUX_PANE=%1`), built `cli.js version`. Throwaway HOME, data and tmux folders in the scratchpad; no
   daemon of the builder's and no other suite running; say so if the machine was busy. A person sees a table: target,
   before and after p50/p90/max. Pass: after's p50 and p90 each within the larger of 10% or 5 ms of before's; a slower
   one blocks the PR until explained in its body. No workflow runs it; none is proposed (one-off evidence).
2. **Timings, the Dell (Windows x64, shared: one tester at a time).** From the Mac, copy both builds' `cli.js`, their
   `hook/notify.mjs` and `hook/statusline.mjs`, both `hook.mjs`, the measuring script and a stand-in bundled into one
   file with esbuild from a script that serves the daemon's pipe as `hookCaller.windows.real.spec.ts`'s `daemon()` does,
   into one new folder under the test user's temporary folder, with a Node 24 win-x64 zip unpacked there. Every
   variable and flag points inside it (`USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `ADAPTER_DATA_DIR`,
   `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE`, the hook's `--data-dir` and engine-home flags); Windows takes the
   account's home from its profile (`lib/accountHome.ts`), so list that profile's `.harness` before and check it is
   unchanged after. The same 100 starts, interleaved, `echo ok` through cmd for the status line. No reboot, no Smart App
   Control change, no sign-in; at the end remove that exact folder (a guarded path) and kill only the pids the script
   started. Same table, same pass.
3. **Counts under the two V8 switches, the Dell.** In the same folder, `node --stress-concurrent-allocation
   --no-incremental-marking`, 200 starts each, before and after: built `cli.js version`, and `notify.mjs` (claude
   PreToolUse against the stand-in). A start not ended 30 s after it began is a hang, killed by its pid. A person sees
   hangs out of starts for each of the four runs (#5775's 4 of 48 is the reference). Pass: 0 after; before is reported
   as it comes (a 0 before means the STUCK_EXIT tests carry the red, and the PR says so).
4. **Windows specs in PR CI.** `windows-e2e` (x64), selected by the change under `cli/hook/` and `cli/src/lib/windows/`,
   runs `hookEnd.windows.real.spec.ts` with the `lib/windows/` specs; nothing to start by hand.
5. **Local gates.** `cli-core` applies: `config/loadEnv.ts`, `lib/daemonState.ts` and `engines/kit/messagesHook.ts` are
   core files, `lib/processEnd.ts` joins `architecture.coreFiles.txt`, and core specs change (`config/loadEnv.spec.ts`,
   `lib/processEnd.spec.ts`, `lib/commandFailure.spec.ts`, `hookNotify.spec.ts`, `engines/claude/statusLine.spec.ts`,
   `config/localPath.hook.spec.ts`, `messages/inbox.spec.ts`, `agentClient/mcp.spec.ts`, the Windows spec,
   `architecture.coreSpecs.txt`). In a clean worktree in `~/harnesses` at the final head:
   `PATH=~/harnesses/node-v24.22.3-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4 npm run test:core`, then
   `python3 scripts/local-checks.py --run` from that clean tree, its receipts pasted in the PR body. `test:harnessd` does
   not apply (`src/harnessd/` unchanged).
