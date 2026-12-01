# Claude Code's and Codex's one-shots, and Codex's provider move, are never ended by Harness: implementation plan (2b-1)

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness ends a `claude --print` or `codex exec` started for one answer, nor the `codex app-server` and `codex
debug models` of a provider move; their callers have what they have today, when they have it; one that never ends is said and bounded.

**Architecture:** In `cli/src/lib/oneshot.ts` the two workers get a base of their own, `RenewingWorker`, which closes an input where
`ProcessWorker` sends SIGKILL; macOS and Linux start them with `startEngine` (`cli/src/lib/engineProcess.ts`, #4689), Windows as today.
One set of the module's holds the abandoned ones. `cli/src/engines/codex/providerMove.ts` starts both commands with `startEngine`, and
answers once the server has ended.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-12-01-engine-rest-kill-design.md](2026-12-01-engine-rest-kill-design.md), "2b-1", beside this file in `docs/plans/`; the
two are the branch's first commit. 2b-2 is another plan. The branch starts from `main` once #4696 is merged. The code was read on
fb6627cd54 (#4696's head). First read `git diff fb6627cd54 origin/main -- cli/src/lib/oneshot.ts cli/src/lib/disposableOneShotPool.ts
cli/src/lib/voiceRouter.ts cli/src/lib/engineProcess.ts cli/src/lib/sleepAware.ts cli/src/engines/codex cli/src/engines/worker
cli/src/engines/providerMoves.ts cli/e2e/harness/fakeEngine.mjs cli/vitest.setup.ts docs/windows-rules.md`.

## Global Constraints

- **Hard limits, whole in every brief:**
  - Public text (spec, plan, commits, comments, pull request): plain; no figure of a Codex or Claude login being lost, nothing about what
    either vendor does of its own with a renewal it gave up; only the spec's own sentences, with "no real login has been seen lost by any
    of this". No how-to.
  - Never run codex or claude, on this Mac or anywhere. Never open `~/.codex`, `~/.claude`, `~/.harness`, a keychain, or Orca's
    `claude-profiles` folders (Claude homes). Never read a session log or transcript of any profile.
  - Every write is inside the agent's own scratch folder or worktree; every path in a command is a variable checked not empty before use
    (`: "${X:?}"`); look before removing anything, in a separate step.
  - A guard that refuses a command for its FORM: plain commands instead, or Read/Edit/Write in the own worktree, and report it. Refused
    for what it would DO: stop and report. A refused command is never put in a script and run, not even a part, not even one that only
    reads its own results.
  - NOTHING that starts an engine, a daemon or a runner runs under the person's real HOME. No string in code or tests names a login file
    or its fields (`src/loginReads.spec.ts`). No fixed sleeps (fake clocks or watched events), no CPU-hog loops, no mutation loops. A test
    leaves no process: a fake ends by itself after 60 s, and one still there is ended by the spec by its exact pid, never one that noted
    its end. Names looked up on a search path of the case's own folder alone; CLAUDE_PATH and CODEX_PATH set empty before any import. No
    full suites locally, only the files a task names.
- Every spec this plan adds or changes that can start one begins with `vi.hoisted(() => { process.env.HARNESS_ENV_FILE =
  process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })`, in the red commit too.
- Product files: `cli/src/lib/oneshot.ts`, `cli/src/lib/voiceRouter.ts` (one log line), `cli/src/engines/codex/providerMove.ts`. Not
  changed: `disposableOneShotPool.ts`, `engineProcess.ts`, `sleepAware.ts`, `tied.ts`, `windowNames.ts`, `devices.ts`, `providerMoves.ts`
  (both), `providerMoveProtocol.ts`, `retarget.ts`, `restartAgent.ts`, and the specs of these. Core untouched:
  `src/architecture.coreFiles.txt` has no diff.
- Cursor's, OpenCode's, Pi's, Command Code's, Kilo's and Grok's one-shots keep the tie, the kill and their failure line.
- The numbers, exact, constants and no setting: budgets 12, 20, 45 and 60 s, the callers', as today; a warm Claude Code's input not before
  30 s after its start, awake time in 1 s ticks (`awakeTimeout`); one that answered counts 10 s later when it still runs; *left* 60 s
  after its input was closed; one abandoned an engine. The move: 30 s a request and for `debug models`, 10 s to its end, *left* at 60 s,
  with one left refused.
- Log lines, exact, each once: `[one-shot] claude left running · pid N`, then `[one-shot] claude ended · pid N` (`codex` for Codex);
  `[retarget] codex left running · pid N`, then `[retarget] codex ended · pid N`. No prompt, path or output.
- macOS, Linux and Windows; the pull request names all three. `cd cli && npm ci` once in each worktree. Comments say why, in plain
  sentences. Docs in English.

## Decided here (builder's choices the spec leaves)

**One-shots**

- **The split:** `abstract class RenewingWorker extends ProcessWorker`, which `ClaudeWorker` and `CodexWorker` extend: it overrides
  `isAlive` and `dispose`. `ready()`, `onExit` and their moments stay `ProcessWorker`'s: `startEngine`'s child gives `spawn`, `error`,
  `exit` and `close` as any. `killGroup`, the five other workers and Grok's function are not touched, nor is the pool: what differs is
  inside a worker.
- **One start for both, `startOneShot`**: the refusal, then `oneShotProgram`, then `startEngine` off Windows and on Windows `spawnTied`
  with `ownProcessGroup()`, which there is the plain hidden spawn of today. `stderr` is `'ignore'` on every platform: one failure line,
  and nothing reads it. `oneShotFailure`'s `stderr` becomes optional: left out, the message has no `stderr=NB` and the error no
  `stderrBytes`; `voiceRouter.ts` names the bytes only when there are some.
- **`startEngine` throws where spawn gave an `error` event.** `createOneShotWorker` is async, so both are the same rejection: `ENOENT`,
  `WindowsProgramRefused` and `ENGINE_NOT_INSTALLED` reach the pool's `failures` and its log line with the same words. One differs: a path
  that is there and not executable reads ENOENT (was EACCES). Out of fds the child has no pipes and its `error` follows, as today.
- **What counts as abandoned, and when it stops.** From its `dispose`: at once when it was given a prompt and has not answered (budget,
  abort, a write that failed) or when its input is still held open (a Claude Code dropped warm before 30 s); else (it answered, or it was
  dropped warm and its input is closed) 10 s later, if it still runs. Until its exit (`ended`, not its output's `close`:
  something it started may hold that).
- **The refusal** is thrown by `startOneShot`: `Object.assign(new Error('a claude one-shot is still running'), { code: 'ONE_SHOT_RUNNING'
  })`, so every log names that code. It is asked at a start: a ready warm worker is handed out all the same. So it is the
  start gate, not a ceiling: those already running can still be abandoned. The set is the process's, shared by the pool and the cold
  starts: the devices process and the edge host (window names) have one each. **At most two an
  engine and process, for words one after another**: the one, and the worker that was ready when it was abandoned, as none starts
  meanwhile. Words at one moment, each already running, can each add one: said in the pull request, and not more than run today.
- **The pool when refused:** its own backoff and quiet, unchanged: seven lines, then one start a minute. It is not told when the place is
  back, so it is warm again within a minute; a word meanwhile starts cold, as its start is not held by the backoff.
- **An engine change drops only the old engine's warm worker.** Today it starts the new engine's, drops that one at once
  (`recycleReady` moves the generation on while it starts) and starts another 1 s later. With the rules above a Claude Code dropped so
  would be held 30 s and refuse every start meanwhile. `pinRouterEngine` has already dropped the old one, so `recycleReady` is for the
  same engine alone.
- **The 30 s** are one `awakeTimeout` from each Claude Code's start, gone at its prompt and at its end. A Claude Code dropped later, and a
  Codex, is closed at once. `shutdown` drops as any: what it holds open closes with the process, whatever the 30 s.
- **`isAlive`:** it runs, its input is open and it is not dropped. `run` on one that is not, or whose input is destroyed, fails at once,
  as today.
- **Nothing ends a process too early or keeps one:** the caller's budget timer keeps its process, as today, and every other timer, the
  child and its pipes do not. A worker ready and unasked keeps none.
- **After `dispose` its output is read and dropped**, so a full pipe does not hold its end.
- **Codex's output file** is its worker's to remove, once its Codex has ended, answered or not: Codex 0.172 opens the file as its turn
  starts and, as it ends, refuses one that was replaced. The file of a Codex whose service went first is removed by a later Codex one-shot
  in that folder when it is over an hour old (`.codex-recap-*.txt`, one look a start); a one-word turn is long over then.

**The move**

- **`argv` and `command` stay as they are:** `startCodex` gives `startEngine` the file and arguments `argv` gave (Windows: the shim
  `windowsEngineArgv` already read; a path `startEngine`'s own look finds as it is). `CodexMove` gains `start?: typeof startEngine`, as
  the other reads have.
- **A failure is thrown at once, as today** (a refusal, 30 s without an answer, an exit): its input is closed, and nothing waits for its
  end, as the plain fork resumes nothing it holds. Only a fork that worked waits. The 10 s timer keeps its process.
- **Left** is the process's too; from the close of the server's input, and from the start of `debug models`, which has none. `debug
  models` gives up at 30 s with what it has printed by then, as today.
- **150 s still cover it:** four steps of 30 s and the 10 s are 130 s, a case says so. `providerMoveProtocol.ts` is a core file: not
  changed.
- **Limits, beside the spec's:** a move that fails after its fork leaves that fork in Codex's list; on Windows a move home starts a second
  small Node, for `debug models`, gone with it.

**Both**

- **What stood for the kill:** no end-to-end fake answers as a one-shot: `fakeEngine.mjs` takes `claude --print` and `codex exec` for a
  launch, draws its screen and never ends. Task 3 teaches it. Its `app-server` ends with its input already, and so do the fakes of the
  five rigs run by hand (#4694, #4696). `oneshot.spec.ts` has one (`exec sleep 30`): Task 1. `hungCodex.ts` hangs on `app-server` by
  intent and stays. `leftBehind.e2e.ts` starts no one-shot and no move: not changed.
- **The tied specs:** `oneshot.tied.spec.ts` loses the rows `claude` and `codex` and keeps the six; `providerMove.tied.spec.ts` goes
  whole. What becomes of the two engines is in the new real-process specs.
- **One pull request.** The two parts share no product file and run apart (Tasks 1 and 2), but they share the Windows VM session, the
  by-hand end-to-end run, the fake and the docs line; two would double them.
- **Tried on a copy of fb6627cd54** (macOS, fakes only): both drafts whole. One-shots: the main clock cases (red before: nothing is
  started through `startEngine`; green after) and 11 real-process ones (11 red before: no end of input, or SIGTERM noted; 11 green). The
  move: 5 clock cases, the 8 of `providerMove.spec.ts` unchanged. `disposableOneShotPool`, `voiceRouter`, `windowNames`,
  `providerMoveRequests`, `loginReads`, `noWindow` and the architecture specs pass unchanged. With the recycle as it is today, an engine
  change to Claude Code refused every start for 40 s of the clock.

## Review Focus

1. A word meets a warm worker past its 10 minutes, before the sweep: that one is dropped, and the word has a cold one (Task 1).
2. The person opens their first Claude Code while the router is on Codex: one start, kept warm, nothing refused (Task 1).
3. A word after one that missed its budget: the ready warm worker answers it, and the next goes by name matching at once, not at 12 s
   (Task 1).
4. The service goes in the middle of a Codex turn: Codex ends by itself, and the file it then writes does not stay (Task 1).
5. A fork that worked, and a server still there 10 s later: the move fails, nothing of it is ended, the next move starts (Task 2).

---

### Task 1: the one-shots

**Files:** Modify `cli/src/lib/oneshot.ts`, `cli/src/lib/voiceRouter.ts`, `cli/src/lib/oneshot.spec.ts`,
`cli/src/lib/oneshot.program.spec.ts`, `cli/src/lib/oneshot.tied.spec.ts`, `cli/src/lib/voiceRouter.spec.ts`; create
`cli/src/lib/oneshot.ends.spec.ts`, `cli/src/lib/oneshot.real.spec.ts`.

**Depends on:** none. **Effort:** xhigh. **Brief carries:** the Hard limits, whole, the spec's "What is known" and "2b-1", "Decided here".

**Consumes:** `startEngine(start: EngineStart): EngineProcess` (`./engineProcess.js`): `{ child, pid, ended }`, throws ENOENT, unrefs
child and pipes, hears their errors; `awakeTimeout(fn, ms, { tickMs })` (`./sleepAware.js`), unref'd; `computerSleeps(ms)`
(`../testing/computerSleep.js`). **Produces:** every export of `oneshot.ts` as it is.

- [ ] **Step 1: the existing specs.**
  - `oneshot.program.spec.ts` stands in for `./engineProcess.js` (`startEngine: vi.fn(() => { throw new Error('not started in this spec')
    })`) **from the red commit on**, and its case off Windows stubs `PATH` with the case's own folder: without both it would look for a
    real Claude Code once the code changes. That case: `startEngine` called once, its `env` without `SystemRoot`. On Windows, Claude's and
    one for Codex: `spawnTied` given the program found and `toEqual({ cwd: dir, env: expect.any(Object), windowsHide: true, stdio:
    ['pipe', 'pipe', 'ignore'] })` (Codex `'ignore'` for stdout), `startEngine` not called.
  - `oneshot.spec.ts`: Claude's and Codex's rows expect `{ failure: 'exited 3', stderrBytes: undefined }` and the message `claude one-shot
    exited 3`; the five others and Grok as they are. `claude that never answers`: its fake's body is `exec cat >/dev/null`, so it ends
    with its input; `stderrBytes` undefined.
  - `oneshot.tied.spec.ts`: the rows `claude` and `codex` go.
  - `voiceRouter.spec.ts`, two more throws in the log case: `{ failure: 'exited 3' }` gives `[voice-route] claude one-shot failed (Error ·
    exited 3) → name matching`; `{ code: 'ONE_SHOT_RUNNING' }` gives `… failed (ONE_SHOT_RUNNING) → name matching`, its decision `via`
    `heuristic (claude failed)`.
- [ ] **Step 2: the failing cases on the clock**, `oneshot.ends.spec.ts`, `./engineProcess.js` and `./tied.js` stood in for. A module of
  its own each case (`vi.resetModules()`), `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'Date', 'performance'] })`, `console.log` spied, `process.kill` **stood for from the red commit on** (a fake's pid can be a real
  process's, and the old code signals its group). `fake(options)` notes its `EngineStart` and gives a child (an `EventEmitter` with
  PassThrough pipes as `options` says, `kill: vi.fn()`, `spawn` emitted in a microtask) with `text()`, `inputEnded()`, `answer(result)`,
  `exit(code)`, `end(code)`. `turn()` is a real `setImmediate`. In every case, but where said, `kill` and `process.kill` are never called.
  `describe.skipIf(win32)`, Windows' own last.
  - `starts both with startEngine`: Claude `toEqual({ file: 'claude', args: <today's, whole>, env: expect.any(Object), cwd, stdin: 'pipe',
    stdout: 'pipe', stderr: 'ignore' })`; Codex the same with today's `args` and `stdout: 'ignore'`. `spawnTied` not called; Cursor's
    still is.
  - `its answer settles it, and its input is closed`: undefined, then `answer('yes')`: `yes` with no timer moved, `inputEnded()`. Codex:
    the file it names written, `end(0)`: its text, `inputEnded()` since the prompt; `end(3)` and no file: `failure` `exited 3`.
  - `over its budget` `it.each` both: undefined at 11 999, at 12 000 the message `claude one-shot timed out after 12000ms`, no
    `stderrBytes`; input ended; an `answer` after it changes nothing, and Claude's output leaves `readableLength + writableLength` 0 after
    1 MiB more. Left out, the budget is 60 000.
  - `aborted` `it.each` both: before it starts, AbortError and no start; with its prompt, AbortError and input ended; between the start
    and its prompt, AbortError, `text()` empty.
  - `cannot start` `it.each` a throw `{ code: 'ENOENT' }`, `{ code: 'EACCES' }`, an `error` event after the start, a child with no pipes
    and its `error` (EMFILE): the rejection has that code, `vi.getTimerCount()` 0, and the next ask starts one. In the pool:
    `[router-pool] claude warm spawn failed (1): ENOENT · retry in 1000ms`.
  - `takes no prompt`: a warm one that `exit`s, its output open: the next ask starts another; one whose stdin is destroyed: `claude recap
    worker is not writable`.
  - **One abandoned an engine.** `an answer counts 10 s later`: answered, running: an ask at once starts one, at 9 999 ms too, at 10 000
    it is refused (`code` `ONE_SHOT_RUNNING`, nothing started); `exit(0)` with no `close`: the next starts. `at once` `it.each` over its
    budget, aborted with its prompt: the next ask is refused with no timer moved; the other engine starts, and Cursor; `exit(0)`: starts.
    `a process that ended, its output held open, takes no place` and says nothing. `the pool's and a cold one share it`: a cold one of
    another folder abandoned: the pool's start is refused, and the other way round.
  - **The pool** (`configureRouterOneShot`, `setRouterOneShotDeviceConnected(true)`). `an answer's refill is not refused`: a hit, its
    answer, its `dispose`: `warm ready=1/1`, no failure line. `a word after a missed budget`: the first at 12 000; the second has the
    ready one's answer; the third is refused with no timer moved. `two at most, one word after another`: the second misses its
    budget too: two abandoned, a third and a fourth refused, nothing started; one ends: still refused; both end: the next starts. `refused, it backs off and goes quiet`: 5 minutes with one
    abandoned: the seven lines `warm spawn failed (1): ONE_SHOT_RUNNING · retry in 1000ms` … `(7): ONE_SHOT_RUNNING · backing off to 60s
    and staying quiet`, no more; its end: within 60 s `warm ready=1/1`.
  - **Dropped warm, Codex:** `it.each` an engine change, its device gone 5 minutes, 10 minutes old, `shutdown`: input ended at once.
    **Claude Code:** the same four at 5 s of its age (the device: a word 5 s before the 5 minutes end starts it; 10 minutes old: after a
    sleep of an hour): open at 29 999 ms of awake age, ended at 30 000; dropped after 30 s: ended at once. `a computer asleep` `it.each`
    an hour and 20 s, at 5 s: open after it, ended once 30 s are awake (the tick of the sleep counts 1 s). `a warm one dropped before 30 s
    counts at once`: a model change at 5 s: the start is refused, a word too; its end: both start. `dropped later, it counts 10 s later`.
    `the start of one dropped while it starts` (`it.each` a model change in the turn it is started, `shutdown` there): no
    prompt, held to 30 s.
  - `an engine change keeps the new one's`, both ways: Codex to Claude Code: two starts in all, Codex's input ended, Claude's open 40 s
    on, no failure line; Claude Code (past its 30 s) to Codex: two starts in all, Claude's input ended, Codex's open, no failure line. From Cursor to Claude Code: `process.kill` of Cursor's group, as today.
  - `the 10 minutes`: by the sweep: input ended, a new one started in that step, no failure line; by a word before the sweep:
    `dropped a stale warm worker`, and the word's own start answers it.
  - `is left 60 s after its input was closed` `it.each` Claude answered, Claude over its budget (72 s after its start), Claude dropped at
    5 s (90 s), Codex (60 s after its prompt): nothing 1 ms before, then exactly the left line with its pid; `end(0)`: the ended line; an
    hour on, nothing more. One that ends 1 ms before says nothing.
  - **Codex's file:** over its budget, the file written before that is still there at 12 000 and 60 000; `end(0)`: gone. Answered: gone.
    Of two others in the folder, one 61 and one 59 minutes old (`utimesSync`), the next start takes the first; a file of another name
    stays.
  - `its timers`: asked, the budget's alone (Claude's 30 s are gone at its prompt), `hasRef()` true; warm 1, `hasRef()` false; answered 2,
    both false; ended 0.
  - `on Windows` (`process.platform` stood for, a `claude.exe` in the case's folder, `spawnTied` giving the fake): over its budget and
    answered: input ended, nothing signalled; a second is refused, its end gives the place back; a warm one is held to 30 s; `startEngine`
    not called.
- [ ] **Step 3: the failing real-process spec**, `oneshot.real.spec.ts`, `describe.skipIf(process.platform === 'win32')`, shaped as
  `engineAccount.real.spec.ts` (`soon` on the real clock). The fake is a Node script made with `writeExecutable` as `claude` or `codex` in
  a `realpathSync.native(mkdtempSync(...))` folder, which is `PATH` whole: it notes `signals`, `prompt`, `eof`, `exited` and, last, its
  `pid`; ends by itself after 60 s; after the end of its input looks for `go` every 20 ms and exits 0. As Codex it creates the file it is
  given at its input's end and, told to go, writes it only if it is still there, else exits 4. Modes `answers`, `floods` (1 MiB more),
  `silent`.
  - `goes by itself after its answer` `it.each` `answers`, `floods`; `over its budget` `it.each` both engines (`advance(12_000)`): the
    failure, alive, `eof`; `go`; `code 0`, `signals` null; Codex: no `.codex-recap-` file. `aborted`.
  - `a warm Claude Code dropped at its start`: no `eof` at 29 s, `eof` at 30 s; `go`; `code 0`, `signals` null.
  - `goes by itself when the process that asked is …` `it.each` SIGKILLed, SIGINTed with its group, SIGHUPed with its group, for Claude
    asked, Claude warm and Codex asked (a starter: `--import tsx`, `detached`, `PATH` the folder); `when it ends with a warm one`: a
    starter that calls `shutdownRouterOneShot()` at its `exit`. Each: `eof`, `go`, `code 0`, `signals` null.
  - `a process that only asks has its answer and ends`: exit code 0, the answer in a file, then `eof`, `go`, `code 0`. `a ready worker
    keeps no process`.
- [ ] **Step 4:** `npx vitest run src/lib/oneshot.spec.ts src/lib/oneshot.program.spec.ts src/lib/oneshot.tied.spec.ts
  src/lib/voiceRouter.spec.ts src/lib/oneshot.ends.spec.ts src/lib/oneshot.real.spec.ts`: the new cases fail as said (nothing started
  through `startEngine`; `eof` null or `exited` null after the SIGKILL; SIGTERM noted at a starter's end); every other passes. No process
  is left. Commit the red.
- [ ] **Step 5: implement** as "Decided here" says, in `oneshot.ts`:

```ts
type RenewingEngine = 'claude' | 'codex'
/** Those no one waits for any more that still run: while an engine has one, none of it starts. */
const abandoned = new Set<RenewingWorker>()
function startOneShot(engine: RenewingEngine, command: () => string, args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdout: 'pipe' | 'ignore' }): Pick<EngineProcess, 'child' | 'ended'>
abstract class RenewingWorker extends ProcessWorker {
  abstract override readonly engine: RenewingEngine
  constructor(started: Pick<EngineProcess, 'child' | 'ended'>, renewMs: number) // Claude Code RENEW_MS, Codex 0
  protected ask(prompt: string, last: boolean): void  // writes it; `last` closes the input with it
  protected hasAnswered(): void
}
```

  On Windows `ended` is the child's `error` (null) or `exit`. `configureRouterOneShot` recycles when `changed` and the engine is the same
  one. Comments: the import's "Every worker is tied" becomes what is so now; the class says in a few sentences what it does and why (spec,
  "Intent", with "no real login has been seen lost by any of this"); each constant why it is that long.
- [ ] **Step 6:** Step 4's specs, `src/lib/disposableOneShotPool.spec.ts`, `src/lib/kiloOneShot.spec.ts`, `src/lib/grokOneShot.spec.ts`,
  `src/lib/opencodeOneShot.spec.ts`, `src/engines/cursor/home.spec.ts`, `src/services/windowNames.spec.ts`, `src/leanEntry.spec.ts`,
  `src/loginReads.spec.ts`, `src/architecture.spec.ts`, `src/architecture.failureLogs.spec.ts`, `src/lib/windows/noWindow.spec.ts` pass;
  `npm run typecheck`. Commit.

### Task 2: the provider move

**Files:** Modify `cli/src/engines/codex/providerMove.ts`, `cli/src/engines/codex/providerMove.spec.ts`; create
`cli/src/engines/codex/providerMove.real.spec.ts`; delete `cli/src/engines/codex/providerMove.tied.spec.ts`.

**Depends on:** none. **Effort:** high. **Brief carries:** the Hard limits, whole, the spec's "The move" and "2b-1", "Decided here".

**Consumes:** `startEngine`, `EngineProcess` (`../../lib/engineProcess.js`). **Produces:** `moveCodexConversation`, `appServerArgs`,
`GRID_SHELL_INSTRUCTION` as they are, and `CodexMove.start?: typeof startEngine`.

- [ ] **Step 1: the failing cases on the clock**, `describe('how its Codex ends')` in `providerMove.spec.ts` (the existing cases stay word
  for word: their fake ends with its input). A module of its own each case, `setTimeout`, `clearTimeout` and `performance` faked,
  `console.log` spied, a `fakeStart` as in `codexRateLimits.spec.ts` with `reply(result)`, `refuse(message)`, `exit(code)`, `end(code)`.
  `kill` is never called.
  - `starts both with startEngine`: `toEqual({ file: '/fixture/codex', args: ['app-server', '-c', 'x=1'], env, stdin: 'pipe', stdout:
    'pipe', stderr: 'ignore' })`; the catalog's: `args: ['debug', 'models', '-c', 'x=1']`, `stdin: 'ignore'`. `argv`'s answer is used
    whole.
  - `answers once the server has ended`: the fork answered: `inputEnded()`, undefined at 9 999 ms; `exit(0)` with no `close`: the new id,
    `vi.getTimerCount()` 0. `it.each` exit codes 0, 1, null: the same id.
  - `still there at 10 s`: undefined at 9 999, at 10 000 rejects `Codex did not end after the fork`; a second move then starts and
    answers.
  - `a failure is thrown at once, its input closed` `it.each` a refused fork (`no such thread`), no id in its answer (`Codex returned no
    conversation id for the fork`), `exit` before its answer (`Codex exited during the move`).
  - `a request without an answer fails at 30 s` `it.each` `initialize`, `model/list`, `thread/fork`: undefined at 29 999, then `Codex did
    not answer <method>`, `inputEnded()`.
  - `cannot start` `it.each` a throw ENOENT, a child with no pipes: rejects, no timer, and the next move starts.
  - `the catalog's read gives up at 30 s`: undefined at 29 999; at 30 000 the fork is asked without `baseInstructions`; with its catalog
    printed and no end, with them. `end(0)`: at once. What it prints after is dropped.
  - `is left 60 s after its input was closed, and a move is refused` `it.each` the server, the catalog's read (60 s after its start): no
    line 1 ms before, then exactly `[retarget] codex left running · pid N`; a new move rejects and starts nothing; `end(0)`: `[retarget]
    codex ended · pid N`, and a move starts. One that ends 1 ms before says nothing.
  - `every bound together is inside core's wait`: three requests at 29 999, the catalog's 30 000, the end at 9 999: the id, and
    `performance.now()` moved less than `PROVIDER_MOVE_WAIT_MS`.
  - `what it writes after the fork is dropped`, 1 MiB: `readableLength + writableLength` 0. `an output that breaks is heard`.
- [ ] **Step 2: the failing real-process spec**, `providerMove.real.spec.ts`, off Windows, `codex` a Node script in the case's folder, as
  in Task 1 (`signals`, `eof`, `exited`, `pid`; `go`), answering `initialize`, `model/list` and `thread/fork`; `debug models` prints its
  catalog, or hangs until `go`. The clock is faked.
  - `answers only once its server has ended, with no signal`: undefined with `eof` noted and the fake alive; `go`; the id; `code 0`,
    `signals` null.
  - `nothing is ended at 10 s` / `at 30 s without an answer` / `by a refused fork`: it rejects, alive, `eof`; `go`; `code 0`, `signals`
    null. `nor the catalog's read at 30 s`: the move goes on, its fake alive; `go`; `code 0`, `signals` null.
  - `goes by itself when the process that asked is …` `it.each` SIGKILLed, SIGINTed with its group, SIGHUPed with its group, for the
    server (`eof`, `go`) and the catalog's read (`go`): `code 0`, `signals` null.
  - `a process that only moves has its answer and ends`: exit code 0 and the id in a file.
  - `providerMove.tied.spec.ts` is deleted in this commit: what it holds is no longer so.
- [ ] **Step 3:** `npx vitest run src/engines/codex/providerMove.spec.ts src/engines/codex/providerMove.real.spec.ts`: the new cases fail
  as said (nothing started through `start`; the answer before the end; SIGTERM noted), the existing pass. Commit the red.
- [ ] **Step 4: implement:** `END_MS` 10 000, `LEFT_MS` 60 000, `left = new Set<EngineProcess>()`; `startCodex(move, args, stdin):
  EngineProcess`; `watchEnd(engine)` (the unref'd 60 s, both lines, `left`). `appServer` gives `{ request, notify, close, ends }`: `close`
  ends the input, closes the lines, resumes stdout and watches; `ends(ms): Promise<boolean>`. `moveCodexConversation`: refused with one
  left; `finally` closes; a fork's id is returned when `ends(END_MS)`. `spawnTied` goes. The header says why in a few sentences (spec,
  "Intent", "The move").
- [ ] **Step 5:** both specs, `src/engines/worker/providerMoveRequests.spec.ts`, `src/core/agents/retarget.spec.ts`,
  `src/lib/restartAgent.spec.ts`, `src/loginReads.spec.ts`, `src/architecture.spec.ts` pass; `src/architecture.coreFiles.txt` has no diff;
  `npm run typecheck`. Commit.

### Task 3: the end-to-end fake, real Windows, docs

**Files:** Modify `cli/e2e/harness/fakeEngine.mjs`, `docs/windows-rules.md`; create `cli/src/testing/fakeEngineOneShot.spec.ts`,
`cli/src/lib/windows/oneshot.windows.real.spec.ts`, `cli/src/lib/windows/providerMove.windows.real.spec.ts`.

**Depends on:** 1 and 2 (the Windows specs test what they build). **Effort:** high. **Brief carries:** the Hard limits, whole, "Decided
here".

- [ ] **Step 1: the fake, red:** `fakeEngineOneShot.spec.ts` on `fakeEngineStatus.spec.ts`'s pattern, `it.each` `claude --print --verbose
  --input-format stream-json --output-format stream-json` (exit 0) and `codex exec --json -` (exit 1, so a voice word goes by name
  matching as it does today): a line written, its input ended: that code, nothing printed, no `launch-argv`, no hook log. Both fail: still
  running at 10 s. Commit.
- [ ] **Step 2: green:** in `fakeEngine.mjs`, beside `app-server`: it reads its input, answers nothing and ends with it; the header's list
  gets a line. `fakeEngineOneShot.spec.ts`, `fakeEngineStatus.spec.ts`, `fakeCodexAppServer.spec.ts` pass. Commit.
- [ ] **Step 3: the Windows specs**, one commit, no red (their failing is shown on the VM), `describe.runIf(win32)`, the helpers of
  `claudeLists.windows.real.spec.ts`, the fakes behind npm's shim, `PATH` (however spelled), `HOME`, `USERPROFILE`, `LOCALAPPDATA` and
  `APPDATA` the case's own, as `oneShotProgram` looks in the home's install folders too; the clock faked.
  - One-shots: `answered`, `over its budget` (both engines; Codex's file gone after), `a warm Claude Code dropped at its start` (no `eof`
    at 29 s, `eof` at 30): alive until `go`, `code 0`; a second refused meanwhile. `it is a plain child`: the pid of the left line is the
    fake's own (no small Node). `its service's end ends it`, the limit kept: the asker's TerminateProcess: the fake is gone and noted no
    end.
  - The move, through `providerMoveFor('codex')!`: `answers once both have ended` (the fake's and the runner's pid); `nothing is ended at
    10 s`; `goes by itself when the process that asked is ended`, for the server and for the catalog's read (today libuv's job ends both);
    `no codex`: refused, nothing started.
  - `npm run typecheck`; both collect and skip here. `windows.yml` names the folder: no workflow changes.
- [ ] **Step 4: docs**, one commit: `docs/windows-rules.md` rule 1, "Still elsewhere": `one-shots` and `the provider move` leave the list.
  In their place: "on Windows the one-shots of Claude Code and Codex, which no signal ends and which go with their service (Node's job)";
  the other engines' one-shots are among "the other engines' commands". `cli/AGENTS.md`, `cli/README.md` and `cli/src/services/AGENTS.md`
  say nothing of it (searched).

---

## Verification

Fake engines everywhere. Isolation, every local check: a temporary `HOME` (`USERPROFILE`), data folder and `TMPDIR`, a `PATH` with the
fakes first or alone; the e2e harness makes its own daemon, tmux server, port and root, with the in-memory backend and no account. Nothing
reaches production or a person's daemon. No check needs the user.

1. **Local checks PR CI does not run: none by path.** `python3 scripts/local-checks.py --list` of every file above answers `{}` (asked on
   fb6627cd54). Asked again of the final diff; `--run` from a clean tree, its output into the pull request before it is ready.
2. **PR CI** (automatic; no run is started beside it): `cli-typecheck`; `cli-tests`, with the new specs collected and
   `disposableOneShotPool.spec.ts`, `windowNames.spec.ts` and `leanEntry.spec.ts` unchanged and green; `cross-read-scan`; `linux-e2e` (the
   canary for `e2e/harness/`); `windows-e2e` on x64 and arm64 with both new specs. By hand, only if the automatic one did not run: Actions
   → Windows, and CI with scope `linux-e2e`.
3. **macOS, locally**, final head: `oneshot.real.spec.ts`, `providerMove.real.spec.ts` and `oneshot.tied.spec.ts` (PR CI runs them on
   Linux); and `npx vitest run --config vitest.e2e.config.ts e2e/leftBehind.e2e.ts`, a short `TMPDIR` the orchestrator allows (one `mktemp
   -d /tmp/ekl-XXXXXX` a run), `HOME` not set. Green; processes that name a test root: the same number before and after (0). **Never on
   the Mac:** a file that starts a fake Codex agent holding a rollout open, or a daemon with a stand-in dial.
4. **Linux, end to end:** Actions → CLI end to end → Run workflow, once, on the final head, when the orchestrator gives it: a file whose
   daemon has a commander and a Claude Code or Codex agent warms the fake's one-shot. Green; the link goes into the pull request. A person
   sees what they see today.
5. **Windows VM, held** until the orchestrator gives it (Windows 11 arm64, one VM at a time, one session, signed out of Harness, a
   throwaway folder with its own `npm ci` and a temporary Standard user, all removed after):
   - **The specs can fail.** Copied with `cli/scripts/windows-pty-e2e/vm-sync.sh --cli` both pass; with `origin/main`'s `oneshot.ts` `over
     its budget` and the 30 s fail, with its `providerMove.ts` `answers once both have ended` and `goes by itself …`.
   - **No window.** In the person's session (`cli/scripts/windows-dial-e2e/console.ps1`): visible windows of `ConsoleWindowClass`,
     `CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` every 40 ms through 10 moves home and 10 one-shots whose fakes start `ping
     -n 2 127.0.0.1`. None; one opened on purpose is seen.
   - The numbers of 6.
6. **Numbers, before and after**, scripts of the same folder for both trees, not committed (before: `git archive` of the branch's base,
   `cli` alone), bundled with the CLI's own esbuild; 30 asks, three passes of each tree in turn, medians and p95. Linux arm64 container
   (Podman, 2 CPU, 4 GiB, a plain Node 24 image, no network, no engine in it) and the VM (npm shims):
   - **A voice answer, cold and warm** (`runRouterOneShot`, Claude and Codex): call to answer, starts an ask, call to its process gone; a
     warm worker's processes and memory beside the asker.
   - **Over its budget** (1 s, a fake that goes on 10 s): call to the failure; processes beside the asker 5 s on (before 0, after 1); what
     a second ask gets, and how soon.
   - **A move**, to a grid and home: call to answer, starts, processes beside, gone after.
   - **Expected:** a voice answer is not slower (Linux: the tie's 0.3 ms gone; Windows: the same start); its process is gone as soon after
     its answer as the fake ends; a move takes longer by its fake's end, and on Windows by 85 to 122 ms a start (one to a grid, two home).
     A cold or warm voice answer more than 5 ms slower at the median on Linux, or past the passes' own spread on Windows: stop, and the
     orchestrator has the table. The medians go into the pull request. **macOS: not measured.**
7. **Real engines: none.** What real ones do is in the spec (Claude Code 2.1.332, codex 0.172.0, Linux, Podman, dummy login and stub; no
   real login has been seen lost by any of this).
8. **Proposal, not built** (as #4689's, #4694's and #4696's): a later change to `oneshot.ts` or `providerMove.ts` alone does not select
   `windows-e2e`. Naming their real specs (they skip there) in `windows.yml`'s list and `WINDOWS_SPECS` would, in its own pull request.

## Open questions

None. Answered on 2026-12-01: a warm worker dropped with its input closed counts 10 s later; a ready warm worker is handed out with one
abandoned (two at most an engine and process, a case holds it); `configureRouterOneShot` stops dropping the worker it has just started
(one condition, a case for both engines). The count is a process's, and a move home starts a second small Node on Windows: both are said in
the pull request.
