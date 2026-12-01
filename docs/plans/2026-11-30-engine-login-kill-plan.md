# A Codex rate-limit read is never ended while it may be saving the login: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness ends a Codex rate-limit read; a slow one still delivers its number, and one that never
ends is bounded, named and blocks no other home.

**Architecture:** `cli/src/lib/engineProcess.ts` is how an engine process that may hold the login is started, in a
session of its own, with nothing of Harness's that ends it: new ones start here; `docs/windows-rules.md` names those that
do not yet. `cli/src/lib/codexRateLimits.ts` reads on it and ends a read by closing its input once it has answered.
`cli/src/services/usage.ts` keeps a late answer and says `late` and `busy`.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-11-30-engine-login-kill-design.md](2026-11-30-engine-login-kill-design.md). Section numbers are its. Line
numbers and code are on 98303cc8c6.

## Global Constraints

- **Hard limits, whole in every brief:** never run codex or claude. Tests use fake engine programs in temporary folders.
  Never open `~/.codex`, `~/.claude` or `~/.harness`. No fixed sleeps, no CPU-hog loops. A test leaves no process: a fake
  that ignores the end of its input is ended by the spec by its exact pid, and a unit spec's waiting fake ends itself after
  60 s (the e2e's by the harness's sweep and reaper, as today).
  No full suites locally, only the files a task names. Public text (commits, comments, the pull request) stays plain.
- Only the read, `usage.ts` and `engineProcess.ts` change. Claude's lists, one-shots, the provider move, the queue,
  sign-in, status, connectors, plugin commands and the Dart apps are later pull requests. The second runner,
  `devices/runToEnd.ts`'s, is plugin-no-kill's to remove.
- The core is untouched: `src/architecture.coreFiles.txt` does not change, nor `src/lib/binaryOnPath.ts`. `src/lib/tied.ts`
  behaves the same for every caller (its only changes: `export` on `startable`, and its comments).
- The numbers, exact: overdue at 10 s; input closed at 3 minutes unanswered; an answer serves 60 s; *left* 60 s after its
  input was closed; with 8 left in the process none starts (readers already running can still become left); at most 2
  readers a home; no cap on readers at once; busy says the way out past 10 minutes. No new setting: the numbers are
  constants, and tests move the clock.
- Log lines, exact: `[usage] codex read left running 60 s after its input closed · pid N` and `[usage] codex read ended · pid N`,
  each once. No path, output, account or error words in any.
- Copy, exact: late "Codex has not answered yet on this machine. Its allowance shows when it does." · busy, up to and at 10
  minutes since `since`, "Codex is still running an earlier read on this machine. Try again in a minute." · busy, longer,
  "Codex has been busy for 3 hours on this machine. If it does not end, restart this computer.", the duration rounded down:
  "12 minutes" under an hour, "1 hour", then "3 hours".
- macOS, Linux, Windows; the pull request names all three.
- Where a measurement of a real engine is cited, only what the spec's table states, and with it: dummy login and stub; no
  real login has been seen lost.
- `cd cli && npm ci` once in each worktree. Comments say why, in plain sentences. Docs in English.

## Decided here (builder's choices the spec leaves)

- `startable` stays in `lib/tied.ts` and is exported: one look for a program, no second copy.
- `pid` is `number | null` (null when nothing started), the type plugin-no-kill's plan already has for it.
- The late answer is carried by the answer itself: `{ ok: false, reason: 'late', settled }`.
- A `busy` carries `since`: when the oldest reader that makes it busy started, in ms of `Date.now()`. `usage.ts` words it with
  `deps.now()`, taken when the reply is made. The 10 minutes are plugin-no-kill's (`lib/engineLines.ts` on its branch): exactly
  10:00 is still "Try again in a minute.". That file is not on this base, so the few lines are `usage.ts`'s own.
- A refusal (signed out, or any other error reply) is an answer for closing the input and for the 60 s.
- A late answer (`ok` or signed out) is kept 6 minutes. A late `failed` is kept 3, as every failed read is today, so a Codex
  that fails slowly is not started more often than now.
- The Windows specs are in `cli/src/lib/windows/`, as plugin-no-kill's: `windows.yml` runs that folder, and a file named
  `*windows*` runs it on x64 and arm64. No workflow or `ci-plan.py` change.

## Review Focus

1. Codex that writes without end after its answer: its output is read and dropped, so a full pipe never holds its end and
   nothing grows in the daemon (Task 3).
2. An `initialize` answer that comes after the input was closed at 3 minutes, or after the process exited: nothing is
   written to it, and nothing throws (Task 3).
3. Out of file descriptors at the start: no pipes, the error a tick later. The read is `failed`; the service does not crash
   (Tasks 1 and 3).
4. A Windows environment copy that spells the search path `Path`, or holds both `Path` and `PATH` (the login shell's over the
   daemon's): the program is looked for on the one the child is given (Tasks 1, 2 and 6).
5. A read that fails after 10 s: never kept or shown as a late answer, nor for 6 minutes (Task 4).

---

### Task 1: `startEngine`

**Files:**
- Create: `cli/src/lib/engineProcess.ts`, `cli/src/lib/engineProcess.spec.ts`
- Modify: `cli/src/lib/tied.ts` (`export function startable`, that word alone), `cli/src/lib/windows/noWindow.spec.ts` (one
  `ALLOWED` line: `'lib/engineProcess.ts': 'a runner that must outlive the daemon, and starts the engine itself with windowsHide'`)

**Depends on:** none. **Effort:** xhigh. **Brief carries:** the Hard limits, whole. Its two commits hold these four files
and nothing else: plugin-no-kill takes them as soon as they are there.

**Produces:**

```ts
export type EngineStdio = 'pipe' | 'ignore' | number
export interface EngineStart {
  file: string; args: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  stdin: EngineStdio; stdout: EngineStdio; stderr: EngineStdio
}
/** `pid`: null when nothing started; on Windows the small Node's, which lives exactly as long as the engine.
 *  `ended`: its exit code; null when it could not start or a signal ended it. Never rejects. */
export interface EngineProcess { child: ChildProcess; pid: number | null; ended: Promise<number | null> }
export function startEngine(start: EngineStart): EngineProcess
```

- [ ] **Step 1: the failing spec.** The fake is a Node script made with `writeExecutable` (`#!${process.execPath}`) in a
  `realpathSync.native(mkdtempSync(...))` folder: it notes its pid in `pid`, appends each SIGTERM, SIGINT, SIGHUP it gets to
  `signals`, echoes each stdin line as `got <line>`, writes `eof` to `eof` when its stdin ends and exits 7 then (mode
  `echo`); in mode `wait` it does not read stdin, looks for the file `go` every 20 ms, then writes `done` and exits 0. Both
  exit by themselves after 60 s. Cleanup: the pid in `pid`, by that pid, then the folder. A starter is a Node process of the
  test's own (`--import tsx`, in a group of its own) that calls `startEngine`; the spec waits for the file `pid`. The pattern to
  follow: `git show a226535d96:cli/src/lib/uninstall/runToEnd.spec.ts`. Cases:

  On macOS and Linux (`describe.skipIf(process.platform === 'win32')`), each also with `platform: 'win32'` where it says so
  (a fake named `codex.exe`: the runner runs here too):
  - `goes on, with no signal, once its starter is …` `it.each`: SIGKILLed; its group SIGINTed (`process.kill(-starter.pid,
    'SIGINT')`); its group SIGHUPed; ended by itself. Both platforms. After the starter's `exit`: write `go`, wait for `done`,
    `expect(read('signals')).toBeNull()`.
  - `its input is open until it is closed, and its exit code is ended`: both platforms; `stdin` and `stdout` `'pipe'`; write
    `one\n`, wait for `got one`, `expect(read('eof')).toBeNull()`, then `child.stdin.end()`; `expect(await ended).toBe(7)`.
  - `gives its output to open descriptors`: `stdout` and `stderr` the number of an open file; its text is in the file.
  - `two starts are two processes, each leading a group of its own`: two starts; pids differ; each row of `processTable()` has
    `pgid === pid`.
  - `lets its starter end, pipes and all`: a starter with three `'pipe'`s and nothing else to do exits 0 while the fake lives.
  - `a signal that ended it is null`: the fake SIGKILLs itself; `expect(await ended).toBeNull()`. Both platforms.
  - `is not found: ENOENT` `it.each`: a bare name on no PATH entry of the env given; a path with no file; a `cwd` with no
    folder; a script whose `#!` names a program that is not there. Each:
    `expect(() => startEngine({ … })).toThrow(expect.objectContaining({ code: 'ENOENT' }))`, and the message names the file's
    last part only.
  - `a start refused later is ended: null, and no unhandled error`: `spawn` stood in for once by a child never started whose
    EMFILE comes a tick later (as `tied.spec.ts` `outOfFds`): `pid` null, `child.stdin` undefined, `ended` null.

  As Windows (`platform: 'win32'`, run here):
  - `pid is the runner's`: not the one in `pid`; `ended` is the fake's 7.
  - `an engine that cannot start is null`: a file `codex.exe` with no execute bit.
  - `looks on the Path the child is given` `it.each`: `{ Path: dir }`; `{ path: dir }`; `{ Path: other, PATH: dir }` (Node gives
    a child the first of the spellings in sort order). A bare `codex` starts the one in `dir`.
  - `starts what an npm shim runs`: `windows/fixtures/npm-codex.cmd` as `codex.cmd`, its `codex.js` the fake, a `node.exe` link
    to `process.execPath` beside it: the fake gets the arguments whole, `fix&calc` among them.
  - `is not found: ENOENT` `it.each`: a bare name, a bare name with `.exe`, a path with no program there, a `cwd` with no folder.
  - `any other batch file is refused`: `toThrow(WindowsProgramRefused)`.
- [ ] **Step 2:** `npx vitest run src/lib/engineProcess.spec.ts src/lib/windows/noWindow.spec.ts` fails: no
  `./engineProcess.js`, and the `ALLOWED` line nothing needs. Commit the red.
- [ ] **Step 3: implement.** The start mechanics of `git show da3115e7af:cli/src/devices/runToEnd.ts` (its Windows runner and
  exit code 213), with the stdio passed straight through: the runner starts the engine with `windowsHide: true, stdio: [0, 1,
  2]` and never touches its own stdin. Off Windows `tied.ts` `startable(file, { cwd, env })`, then `spawn(file, args, { env, cwd,
  detached: true, windowsHide: true, stdio })`. On Windows: take the search path's value from the first key, in sort order,
  that is `path` in any case; `windowsLaunchCommand(file, { PATH: value }, platform)` (a path is resolved against `cwd` first; a
  bare name that already has its extension is looked for in that value's folders); nothing there throws ENOENT; what was
  found goes through `windowsProgram` with `{ ...env, PATH: value }`; the child gets `env` as given, or the program's own when
  it names one. A start `spawn` refuses at once (ENOTDIR, EINVAL) is thrown as it is. `ended` is made before `startEngine`
  returns, from `exit` and `error`, and 213 on Windows is null. `child.unref()`, and `unref()` of each pipe.
- [ ] **Step 4:** `npx vitest run src/lib/engineProcess.spec.ts src/lib/windows/noWindow.spec.ts src/lib/tied.spec.ts
  src/architecture.spec.ts` passes; `npm run typecheck`. Commit.

### Task 2: `startEngine` on Windows, on real processes

**Files:** Create `cli/src/lib/windows/engineProcess.windows.real.spec.ts`.

**Depends on:** 1. **Effort:** high. A test of what Task 1 built: one commit, no red. That it can fail is shown on the VM
(Verification 4). **Brief carries:** the Hard limits, whole.

**How it is run:** `windows.yml`'s spec list names the folder `src/lib/windows/` (Vitest takes it as a part of a path), and
`scripts/ci-plan.py` runs `windows-e2e` on x64 and arm64 for a file under `cli/src` with `windows` in its name. Nothing is
listed by hand. Off Windows the file skips (`describe.runIf(process.platform === 'win32')`), so here it is only type-checked.

- [ ] **Step 1: write it.** The fake is npm's shape: `fixtures/npm-codex.cmd` as `codex.cmd`, its
  `node_modules\@openai\codex\bin\codex.js` the script, `Path` = the shim's folder, `dirname(process.execPath)` and System32.
  It notes `pid`, `eof` and `done`, and answers lines, as Task 1's. Cases:
  - `its stdio passes through and its code comes back`: `stdin`, `stdout` pipes: `got one`, no `eof` file; after `stdin.end()`,
    `eof`, `ended` is 7, `pid` is not the fake's, and both pids are gone.
  - `its output goes to open descriptors`.
  - `an environment copy that spells it Path finds a bare npm-shim name`: `env` is `{ ...process.env }` with every spelling of
    the search path deleted and `Path` set; `expect(Object.keys(env)).not.toContain('PATH')`; `file: 'codex'` starts the fake.
  - `nothing to start throws ENOENT`, bare and by path; `any other batch file throws WindowsProgramRefused`.
  - `the starter ended leaves the engine running` `it.each`: the starter ended by `child.kill()` (TerminateProcess); the starter
    that exits by itself with its pipes open. Then `go`, and `done` is written; the runner and the fake are gone after it.
  - `a starter's pipe that closes is the engine's end of input`: the starter (mode `echo`) is ended: the fake writes `eof`.
- [ ] **Step 2:** `npm run typecheck`; `npx vitest run src/lib/windows/engineProcess.windows.real.spec.ts` collects and skips
  here. Commit.

### Task 3: the read

**Files:**
- Modify: `cli/src/lib/codexRateLimits.ts`, `cli/src/lib/codexRateLimits.spec.ts`, `cli/src/lib/codexRateLimits.tied.spec.ts`
- Modify: `cli/src/testing/tiedStandIn.ts` (one method), `cli/src/lib/tied.ts` (its comment names `gridExec.ts,
  codexRateLimits.ts` as the callers that tell "not installed": now `gridExec.ts` alone)
- Modify: `cli/src/services/usage.ts` (the two lines of `CODEX_UNREACHABLE`, late and the first busy sentence, so the new reasons have words
  and it type-checks; how long busy has lasted is Task 4's),
  `cli/src/services/usage.spec.ts` (one case)

**Depends on:** 1. **Effort:** xhigh. **Brief carries:** the Hard limits, whole, and section 2.

**Consumes:** `startEngine` (Task 1). **Produces:**

```ts
export type CodexRateLimits =
  | { ok: true; accountId: string | null; primary: CodexWindow | null; secondary: CodexWindow | null }
  | { ok: false; reason: 'missing' | 'signedOut' | 'failed' }
  /** `since`: when the oldest reader in the way started, in ms (Date.now()). */
  | { ok: false; reason: 'busy'; since: number }
  /** Not answered 10 s after its start. `settled` is what it comes to: never rejects, never late or busy. */
  | { ok: false; reason: 'late'; settled: Promise<CodexRateLimits> }
export interface CodexRateLimitsOptions { codexHome?: string; start?: typeof startEngine; codexPath?: string }
export function readCodexRateLimits(options?: CodexRateLimitsOptions): Promise<CodexRateLimits>
```

**What a call in a home is told**, the first line that holds (one map by home, one set of left readers, in this module):

| The home | The call |
|---|---|
| answered less than 60 s ago | that answer, nothing started, its process there or not |
| a reader that has not answered, input open | that reader's: its answer, or `late` from 10 s after its start (at once when past it) |
| a reader that never answered, input closed at 3 minutes, still running | `busy`, until it ends; `since` is the start of the home's oldest reader still running, this one or an older one that answered |
| 2 readers running | `busy`; `since` is the older one's start |
| 8 left in the process | `busy`; `since` is the earliest start among the left ones, whichever home they are in |
| else | starts one; ENOENT is `missing`, any other throw (`WindowsProgramRefused`) is `failed` |

**What a reader does:** its input closes (`stdin.end()`) at its answer, its refusal, or 3 minutes after its start, never
before. It settles at the first of: its answer or refusal; `failed` at the child's `close` (after its output is read: an
answer written just before the exit counts), or at `ended` when it got no pipes; `failed` at 3 minutes. Once settled its lines
are read no more and its stdout is resumed (dropped). It leaves its home once it is settled and `ended`. 60 s after its input
closed and not ended it is left; at `ended` it is not. Nothing is written to a reader whose input is closed or that ended.
Timers are cleared when they can no longer matter, and unref'd.

- [ ] **Step 1: the failing specs.** A fresh module each test (`vi.resetModules()`, then `await import('./codexRateLimits.js')`),
  `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })`, `await vi.advanceTimersByTimeAsync(ms)`. Real
  processes are waited for with the real `setTimeout`, taken before the clock is faked, never `vi.waitFor` (it moves a fake
  clock). `fakeStart(answer)` replaces `fakeServer`: a `start` that returns `{ child, pid, ended }` on PassThroughs, with
  `say(message)`, `end(code)`, `inputEnded()`, the requests received and the starts it was given.
  - Kept from today, on `fakeStart`: the three requests in order; `CODEX_HOME` only when a home is named, with `stdin: 'pipe',
    stdout: 'pipe', stderr: 'ignore'` and `args: ['app-server']`; windows reported as null and odd ones; signed out; other
    errors, at `initialize` too; a server that ends first, lines that are not JSON; an answer just before the exit. The
    process group case goes (Task 1 has it).
  - `missing` when `start` throws `{ code: 'ENOENT' }`; `failed` when it throws `WindowsProgramRefused` or EACCES, and when it
    gives no pipes and `ended` null.
  - `its input stays open until it answers, and is closed then`, and the same for a refusal and for an `initialize` error.
  - `is late at 10 s, and delivers its answer`: `toMatchObject({ ok: false, reason: 'late' })` at 10 000 ms, not at 9 999; input
    open; `say` at 20 s: `await read.settled` is the answer; the input is closed; a call then is that answer, one start.
  - `two callers share one process`; one that comes at 9 s gets the answer, or `late` at 10 s from the start (1 s later);
    `one that joins an overdue reader is late at once`, with no timer moved, and its `settled` is the same answer.
  - `at 3 minutes unanswered its input is closed and the read has failed`: `settled` is `failed`; while it runs a call
    `toEqual({ ok: false, reason: 'busy', since })`, `since` its start (the same an hour later, not the 3 minutes' close), and
    starts nothing; once it ended, a call starts one. Beside an older reader that answered and lingers, `since` is the older
    one's start; once that one ended, its own.
  - `after its answer a second call within 60 s starts nothing`, also once its process ended and for a refusal; at 60 s it
    starts one.
  - `a home may start one more while one lingers, never a third`: second start at 60 s; at 120 s, both running, `busy`
    with the first's start as `since`; the first ends: the next call starts a third process, and 60 s after its answer `busy`
    has the second's start.
  - `at most 8 are left`: 8 homes started 1 s apart that never end; the first answers at 2 minutes, the others at once, so the
    first to start is the last to be left; at 3 minutes 8 lines, each
    `[usage] codex read left running 60 s after its input closed · pid N` (`console.log` spied); a ninth home is `busy`, `since` the
    first's start (not that of the first to be left), no start; the first ends: one
    `[usage] codex read ended · pid N`, and the ninth home starts. A reader that ended within 60 s says nothing.
  - `two homes are read apart`: one that never answers does not delay or block the other.
  - `nothing is written after its end`: the `initialize` answer said after the 3 minutes' close, and between `exit` and `close`: no
    write, no error event unheard.
  - Real processes, off Windows (Task 6 has Windows): `start: o => startEngine({ ...o, file: process.execPath, args: [script,
    ...o.args] })`, a fake app-server that notes `signals`, `eof` and its exit: `a completed read is given no signal, and what it
    writes on after its answer does not hold it` (1 MiB of lines after the answer, then exit 0 at `eof`: the read is ok, `ended` 0, no
    `signals`);
    `leaves one that never ends, and says so` (the old "kills a hung server and its process group"): late at 10 s, `eof` noted after
    3 minutes, the left line 60 s on, the process alive and no `signals`; then the spec ends it by its pid and waits for the
    `ended` line.
  - `codexRateLimits.tied.spec.ts`: `the rate-limit read's Codex` · `gets no signal and the end of its input when the process that
    started it is killed, and goes by itself`. `tiedStandIn.ts` gains `killsItsProcess(body, options): Promise<number[]>`: the
    stand-in started, its pids awaited, SIGKILLed, the pids returned; `endsWithItsProcess` becomes it plus `gone`. The fake:
    `#!/bin/sh`, `trap` of TERM, INT and HUP that appends the name to `signals`, its pid to the scene's log, `cat >/dev/null`, then
    `eof` to a file and exit. Expect `eof`, no `signals`, the pid gone within 10 s.
  - `usage.spec.ts`, `usage_read: Codex late or still busy, each said`: for `{ ok: false, reason: 'late', settled: new Promise(() =>
    {}) }` and `{ ok: false, reason: 'busy', since: NOW - 60_000 }`, `providers[1]` `toEqual({ provider: 'codex', account: null,
    outcome: 'unreachable', source: 'cli', message })` with the exact copy (busy: "Try again in a minute."): no key more, `since`
    neither, which is the older app's shape.
- [ ] **Step 2:** `npx vitest run src/lib/codexRateLimits.spec.ts src/lib/codexRateLimits.tied.spec.ts src/services/usage.spec.ts`
  fails: a SIGKILL at the answer and at 10 s, a TERM from the tie, no `late`, no message. Commit the red.
- [ ] **Step 3: implement.** `killGroup`, `ownProcessGroup`, `spawnTied`, `windowsEngineArgv`, `timeoutMs` and `spawn` go. One promise
  a reader (`settled` against its 10 s timer) is what every caller before and after the 10 s is given, so a late joiner needs
  no clock of its own. The file's comment says why nothing ends a read (the spec's Intent, one paragraph).
- [ ] **Step 4:** the three specs, `src/lib/tied.spec.ts` and `src/architecture.spec.ts` pass; `git diff --exit-code
  src/architecture.coreFiles.txt`; `npm run typecheck`. Commit.

### Task 4: `usage_read`

**Files:** Modify `cli/src/services/usage.ts`, `cli/src/services/usage.spec.ts`.

**Depends on:** 3. **Effort:** high. **Brief carries:** the Hard limits, whole, and section 3.

**Consumes:** `CodexRateLimits` (Task 3), with `since` of `busy`. `UsageDeps` keeps its members, and the reply its shape.

- [ ] **Step 1: the failing tests**, beside the ones there (`usage({ codex, now })`, the clock a variable):
  - `usage_read: a late or busy read is not kept`: the next ask, at the same clock, asks `codex` again.
  - `usage_read: a late answer is kept 6 minutes from when it came`: `settled` resolves when the clock is at +60 s; asks then and 1 ms short
    of 6 minutes later are answered from it, `codex` called once in all; at 6 minutes it is asked again. The same for `signedOut`.
  - `usage_read: a read that failed late is kept 3 minutes, as any failed one`: message `failed`; asked again at + 3 min.
  - `usage_read: two asks while Codex is late`: both replies carry Claude's figures, and one late answer serves both after.
  - `usage_read: a late Codex in one home leaves another home's kept answer`.
  - `usage_read: a busy Codex says how long` `it.each` on `NOW - since`: 9 min 59 s and exactly 10 min, "… Try again in a minute.";
    10 min and 1 ms, "Codex has been busy for 10 minutes on this machine. If it does not end, restart this computer."; then the
    same sentence with: 12 min 59 s, "12 minutes"; 59 min 59 s, "59 minutes"; 60 min, "1 hour"; 1 h 59 min 59 s, "1 hour"; 2 h,
    "2 hours"; 3 h 59 min, "3 hours". A `since` after `NOW` (the clock was set back): "Try again in a minute.".
  - `usage_read: nothing hides how long Codex has been busy`: one `startUsage`, the clock moved, `codex` busy with one `since`: asks at
    9:59, 10:00, 10:00.001, 1 h and 3 h each have the words of their own moment, and each asked `codex`. And from a read that was
    late and failed at 3 minutes: `failed` until 1 ms short of 6 minutes, at 6 "Try again in a minute.", past 10 "10 minutes".
  - Today's cases unchanged: 3 minutes for a timely one, `USAGE_READ_FAILED` for a throw (and no unhandled rejection).
- [ ] **Step 2:** `npx vitest run src/services/usage.spec.ts` fails: one call for two asks, no late answer kept, "Try again in a
  minute." past 10 minutes. Commit the red.
- [ ] **Step 3: implement.** `codexReads` holds `{ value, until }`. A read that comes back late or busy sets its own entry's `until`
  to 0; a late one's `settled`, when it resolves, is the home's entry from `deps.now()`, `CODEX_LATE_MS = 6 * 60_000` for `ok` and
  signed out, `CODEX_FRESH_MS` for the rest. `codexReading(read, now)` words `busy` from `now - since`
  (`BUSY_LONG_MS = 10 * 60_000`; more than it is long; whole minutes have no singular, since they start at 10).
  Comments: the router line over `CODEX_FRESH_MS` says who asks now (Desktop every 5
  minutes in sight, the account picker, the phone's Usage page each minute), and the one in `usage_read` says up to 10 s and that a
  slower read is kept when it comes.
- [ ] **Step 4:** `npx vitest run src/services/usage.spec.ts src/lib/codexRateLimits.spec.ts` passes; `usage.ts` is at 100%
  (`npx vitest run src/services/usage.spec.ts --coverage --coverage.include=src/services/usage.ts`);
  `npm run typecheck`. Commit.

### Task 5: end to end, what a hung read leaves now

**Files:** Modify `cli/e2e/harness/hungCodex.ts`, `cli/e2e/harness/abandonedWorker.ts` (its comment), `cli/e2e/leftBehind.e2e.ts`,
`cli/src/testing/rootProcesses.ts` (its comment alone).

**Depends on:** 3. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `hungRateLimitRead(daemon): Promise<NamedRow[]>` gives two rows, the read's Codex (it leads its group) and its child:
the tie's watcher is gone. `writeHungCodex(daemon, { refuses }?: { refuses?: boolean })`: with `refuses` the Codex answers the first
line with `{"id":1,"error":{"code":-32600,"message":"refused"}}` and then never ends, its input closed or not.

- [ ] **Step 1: red.** On the head of Task 3, `npx vitest run --config vitest.e2e.config.ts e2e/leftBehind.e2e.ts` fails as it
  stands: the wait for "the rate-limit read's Codex, its watcher and its child" finds no watcher. Commit, as the red, the changed
  expectations and the new case:
  - `started.escaped` has length 2; `ends what left its process groups: a Codex rate-limit read the close left` (renamed, its
    asserts as now: the close's sweep ends both, nothing left); the three worker cases as they are: the reaper still finds both.
  - new, `says in the log a Codex read still running 60 s after its input closed, and that it ended`: `writeHungCodex(d, { refuses:
    true })`, `hungRateLimitRead`, then `until(… d.log().includes('[usage] codex read left running 60 s after its input closed · pid ' +
    codex.pid) …, 90_000, 250)`; both alive; `process.kill(-codex.pid, 'SIGKILL')` (this test's own group); `until` the line `[usage]
    codex read ended · pid ` + that pid. Both pids in `watched`.
- [ ] **Step 2:** the new case and the changed ones fail (no `refuses`, three rows awaited).
- [ ] **Step 3:** `hungCodex.ts` as above. Comments: `hungCodex.ts`, `abandonedWorker.ts` ("its tie's watcher" goes) and
  `rootProcesses.ts` (a read is in a session of its own, `lib/engineProcess.ts`, and nothing of the product ends it).
  `reaperProcess.mjs`, `daemon.ts` and `fakeEngine.mjs` say nothing that became untrue: untouched.
- [ ] **Step 4:** the file passes on macOS, and `npx vitest run src/testing/rootProcesses.spec.ts src/testing/reaperProcess.spec.ts
  src/testing/ownTreeOnly.spec.ts`. No process of the run is left: the file's own asserts. Commit.

### Task 6: the read on Windows, on real processes

**Files:** Create `cli/src/lib/windows/codexRateLimits.windows.real.spec.ts`.

**Depends on:** 3. **Effort:** high. A test of what Tasks 1 and 3 built: one commit, no red. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: write it**, run and skipped as Task 2's. A fake app-server behind `codex.cmd` (npm's shape), found by the bare name
  `codex` on a stubbed search path, `codexHome` a temporary folder of each case's own (so the read's environment is a copy, and no
  case is served another's answer):
  - `answers through the runner, and goes once its input is closed`: ok, `usedPercent` 42; the fake notes `eof` and exits; its pid is
    gone; a second call starts nothing.
  - `one that ignores the end of its input is not ended`: the fake answers and waits for `go`; after the answer it has noted `eof` and
    is alive; `go`, and it writes `done`.
  - `no codex is missing`; `a codex.cmd that is no shim is failed`.
- [ ] **Step 2:** `npm run typecheck`; it collects and skips here. Commit.

### Task 7: docs

**Files:** Modify `docs/windows-rules.md`.

**Depends on:** none. **Effort:** medium. One commit, no test (no behavior changes).

No doc describes the read (searched: `docs/`, `cli/AGENTS.md`, `cli/README.md`, `cli/src/services/AGENTS.md`), so none changes for it.

- [ ] Rule 1, "A process that must outlive Node": beside `cli/src/engines/kit/windowsInstall.ts`, name
  `cli/src/lib/engineProcess.ts`: an engine process that may hold the login starts there, its stdio passed straight through and
  nothing ending it. New ones start there; those that do not yet are named. Commit.

---

## Verification

Fake engines everywhere. Isolation, every local check: a temporary `HOME` (`USERPROFILE`), `CODEX_HOME`, data folder and `TMPDIR`, a
stripped `PATH` with the fake first; the e2e harness makes its own daemon, tmux server, port and root, with the in-memory backend
and no account. Nothing reaches production or a person's daemon. No check needs the user.

1. **Required local check PR CI does not run**, once, on the final head from a clean tree, on this Mac:
   `python3 scripts/local-checks.py --run`. The branch's paths need `cli-core` (`npm run test:core`: `src/services/usage.ts` is under
   the 100% gate). `src/harnessd/` is not touched, so `test:harnessd` is not needed. Paste its output into the pull request before it
   is marked ready.
2. **PR CI** (automatic; no run is started beside it): `cli-typecheck`, `cli-tests`, `linux-e2e` (`leftBehind.e2e.ts`, and the canary
   for `e2e/harness/`), `windows-e2e` on x64 and arm64. Expected green, the new specs among the collected files. By hand, only if the
   automatic one did not run: Actions → Windows, and Actions → CLI end to end. No other e2e file starts a read (`usage_read` is
   asked in `leftBehind` alone, and in `services.e2e.ts` with the service off), so the full suite is not run.
3. **macOS e2e**, locally (PR CI runs Linux only): `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/leftBehind.e2e.ts`.
   Green: its own asserts say that nothing of it is left.
4. **Windows: the CI Windows job for correctness, the VM for what CI cannot show.** The job runs both real specs on real Windows on
   both architectures, each in a clean machine. The VM (Windows 11 arm64; free now, and the tester asks the orchestrator when it needs it; one VM
   at a time; signed out of Harness, a throwaway folder with its own `npm ci` and `USERPROFILE`, all removed after; a fake
   `codex.cmd` npm shim over a Node script) for three things:
   - **The specs can fail.** Both real specs, copied with `cli/scripts/windows-pty-e2e/vm-sync.sh --cli`, pass; then with
     `engineProcess.ts` changed there to a plain hidden `spawn` of the engine, "the starter ended leaves the engine running" fails.
   - **No window.** In the person's session, not SSH (`cli/scripts/windows-dial-e2e/console.ps1`): visible windows of
     `ConsoleWindowClass`, `CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` listed every 40 ms with their owners through 10 reads
     whose fake starts a console program (`ping -n 2 127.0.0.1`), as npm's Codex starts its own. None appears. A console opened on
     purpose during the recording is seen: the recorder works.
   - **The numbers** of 5.
5. **Numbers, before and after**, on this Mac and on that VM, one script for both trees, not committed. `readCost.mts` in the
   scratchpad imports `readCodexRateLimits` from the tree it measures (before: `git archive 98303cc8c6 cli`,
   unpacked in the scratchpad), bundled with the CLI's own esbuild (`--bundle --platform=node --format=esm`, a `createRequire`
   banner) so the VM needs Node alone. The fake answers both requests at once and ends at the end of its
   input, noting its pid: a `#!/bin/sh` one on macOS, the npm shim on Windows. 30 reads one after another, each with a `codexHome` of its own:
   - time from call to answer (median, p95); starts per read (lines in the fake's log / 30); process lifetime (call to pid gone, looked
     at every 5 ms);
   - one more read whose fake waits 1 s after the end of its input: the processes of the read and the resident memory of each (the
     process group on macOS; the runner, node and fake by pid on Windows).
   Expected: macOS after is not slower than before (the tie's 1.7 to 3.7 ms are gone, and so is its watcher). On Windows the small
   Node's start is in the number people see: its cost in milliseconds and memory is **reported to harness-pm, not judged here**. The
   medians go into the pull request and, as one line, into the spec's Constraints.
6. **Real engines: none.** What a real Codex does at the end of its input, at a signal during a renewal, and after its answer is in
   the spec's table (codex 0.172.0 and 0.166.0, Podman; dummy login and stub; no real login has been seen lost). This change only
   stops sending signals and moves the end of input to after the answer, which the table measured, so it is not measured again. If
   the orchestrator wants it, it is the orchestrator's to run.
7. **Proposal, not built:** a change to `cli/src/lib/engineProcess.ts` or `codexRateLimits.ts` alone does not select `windows-e2e`
   (`scripts/ci-plan.py` goes by the spec list). Naming their specs in `windows.yml`'s list and `WINDOWS_SPECS` would. One line each,
   for its own pull request once plugin-no-kill's is in.

## Open questions

None.
