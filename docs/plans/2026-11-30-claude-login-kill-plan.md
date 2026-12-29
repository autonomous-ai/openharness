# Claude Code's lists are never ended by Harness: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness ends the `claude -p` asked for the `/model` and `/` lists; its input stays open 10 s after its
answer, so a renewal of up to about 12 s is saved; the lists come when they do today; one that never ends is said and bounded.

**Architecture:** `cli/src/engines/claude/lists.ts` starts it on `startEngine` (`cli/src/lib/engineProcess.ts`, #4689), untied,
input and output pipes. The answer settles the read at once. Then one unref'd timer closes its input, and one more says when it
is still running. A set (waiting) and a map (left) are all that is kept. These timers, and the 3 minutes of #4689's Codex read,
count awake time with the repository's own `awakeTimeout` (`cli/src/lib/sleepAware.ts`, not changed).

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-11-30-claude-login-kill-design.md](2026-11-30-claude-login-kill-design.md), beside this file in `docs/plans/`; the
two are the branch's first commit. The branch starts from `main` at 197caf09a9 (#4689 merged), not after 2a-1 (the sign-in status
read), which runs beside it and shares no file with it but the "Still elsewhere" lines of `docs/windows-rules.md`: Task 3 edits those
once 2a-1 is merged and the branch has that main. The code was read on 5e4aad6325, #4689's head; what is named here is the same at
197caf09a9. When the branch takes a newer main: first read `git diff 197caf09a9 origin/main -- cli/src/engines/claude
cli/src/lib/engineProcess.ts cli/src/lib/codexRateLimits.ts cli/src/lib/codexRateLimits.spec.ts cli/src/lib/sleepAware.ts
cli/src/lib/windows cli/vitest.setup.ts cli/e2e/harness/fakeEngine.mjs docs/windows-rules.md
docs/plans/2026-11-30-engine-login-kill-design.md`.

## Global Constraints

- **Hard limits, whole in every brief:** never run codex or claude. Tests use fake engine programs in temporary folders. Never
  open `~/.codex`, `~/.claude`, `~/.harness` or a keychain, nor Orca's `claude-profiles` folders, which are Claude homes. Never
  read a session log of any profile, for any reason. Every write is in the agent's own scratch folder or worktree; every path is a
  variable checked not empty before it is used (`: "${X:?}"`); look before removing, in a separate step. No fixed sleeps (fake
  clocks or watched events), no CPU-hog loops. A test leaves no process: a fake ends by itself after 60 s, and one still there is
  ended by the spec by its exact pid, never one that noted its end. No string names a login file or a login's fields
  (`src/loginReads.spec.ts`). No full suites locally, only the files a task names. Public text (commits, comments, the pull
  request) stays plain: nothing about how a login is lost beyond the spec's own sentences. Guards: a command refused for its FORM
  may be split, or done with Read/Edit/Write on files in the agent's own worktree, and is reported; one refused for what it would
  DO is never done another way; a refused command is never put in a script.
- Every case names a `claudePath` of its own, in the red commit too (`/fixture/claude`, which is not there, or a fake in its
  folder). A case that looks for a bare name has a search path of its own folder alone (Windows: and System32).
- Two product files change: `cli/src/engines/claude/lists.ts`, and `cli/src/lib/codexRateLimits.ts` for its 3 minutes alone (Task 0:
  the rest of what it does stays). `sleepAware.ts` (a core file: it is used, not changed), `engineProcess.ts`, `engineAccount.ts`,
  `runtimeProfile.ts` (`LISTED_WAIT_MS`), `services/models.ts`, `vitest.setup.ts`, the end-to-end fake and their specs do not
  change. The core is untouched: `src/architecture.coreFiles.txt` does not change.
- The numbers, exact: the caller has null at 15 s; its input closes 10 s after its answer, 25 s after its start when unanswered; at
  most 4 wait in one Harness process, and a fifth closes its input at its answer; *left* when still running 10 s after its input
  was closed; with 4 left in a home a new ask there is answered from the cache whatever its age, else null; past 8 MiB
  (8 388 608 bytes) with no answer its output is read and dropped. Nothing is queued. No setting: they are constants, and tests
  move the clock. All but the 15 s are awake time, counted each second: never early but for a sleep's own 2 s (Decided here), and up
  to 1 s late.
- Log lines, exact, each once: `[lists] claude left running · pid N`, then `[lists] claude ended · pid N`. No path, output or account.
- The cache and its 30 minutes, its keys, one read in flight per key and the parsers do not change. No signal, no kill, no tie.
  Every timer is unref'd: the engine worker and the models service have their own sockets, and the read keeps no process.
- macOS, Linux and Windows; the pull request names all three. Where a measurement of a real engine is cited, only what the spec
  states, and with it: no real login has been seen lost by any of this.
- `cd cli && npm ci` once in each worktree. Comments say why, in plain sentences. Docs in English.

## Decided here (builder's choices the spec leaves)

- **The timers that end it count awake time, with `awakeTimeout(then, ms, { tickMs: 1_000 })`.** What was asked to be checked first was
  checked ("The sleep claim", below): a plain timer is spent by a sleep on macOS and Windows. `awakeTimeout` is the repository's
  way for exactly this (the core's safe-mode clock, after an incident of 2026-09-28), so it is the one for both places, no new
  helper and no change to it. It counts in ticks of 1 s: one that comes over 2 s after the last counts 1 s. So each sleep takes at most 2 s off
  it, and a sleep shorter than what was left is no hole. A busy process only leaves the input open longer, and it
  always ends. A tick early by a fraction of `performance.now()` gives 1 s more. The earlier draft's "set again, whole" goes: it
  missed a sleep shorter than what was left, and was a second way. **Limit:** what was left when the computer slept is what is left
  when it wakes: asleep in the ninth second, the input closes about 1 s after the wake. On Linux the plain timer already counts
  awake time, and `awakeTimeout` there is a plain timer.
- **What stays plain:** the 15 s (the caller's: after a sleep null comes, and a late answer still fills the cache), and in the Codex
  read the 10 s of `late` and the 60 s of *left*, which end nothing.
- **The bound of bytes is #4689's, at 8 MiB** (its `count` and `drop`): counted after the lines, so an answer in the chunk
  that passes it still counts; it ends nothing and settles nothing: null at 15 s, the input closed at 25 s.
- **"4 left a home" is the start gate, as the spec's rule says, not a ceiling** (confirmed). Design line 1 is corrected (Task 3).
- **The "left running" words stay local.** What the three reads share is one timer and two `console.log`s. 2a-1's clock starts at the
  answer and refuses nothing for being left; #4689's words name 60 s, and its left ones are of every home. A helper would be one
  more product file that carries all of it as options. When plugin-no-kill's record takes these in, that pull request makes
  the one way.
- **The order of an ask:** a fresh answer, the read in flight for its key, then the 4 left, then a start. One in flight is joined
  even with 4 left: it starts nothing.
- **A late answer fills the cache until it is left.** From its answer, or from the moment it is left, its output is read and dropped;
  else a process that never ends could be collected from for ever.
- A place among the 4 waiting is taken at the answer and given up at the first of: its input closing, its exit (`ended`, not its
  output's `close`: something it started may hold that). One that answers after its input closed, or after its exit, takes none.
  A refusal is an answer: its input stays open 10 s too.
- `left` is a `Map` from each left process to its home: an end takes it out, says so, and frees the home's place.
- `ClaudeListOptions.spawn` becomes `start?: typeof startEngine`, as #4689's and 2a-1's. `timeoutMs` (the 15 s), `claudePath`, `now` stay.
- **Specs:** the clock and the pipes in `lists.spec.ts`; real processes off Windows in `lists.real.spec.ts`; Windows in
  `lib/windows/`, which `windows.yml` runs. `vitest.setup.ts` stands in for `lists.js`, so a module of a case's own is
  `vi.resetModules()` and then `vi.importActual('./lists.js')`.
- **No end-to-end file changes.** The fake Claude Code (`answerClaudeLists`) ends with its input, so it goes with its daemon.
  The fakes of the rigs run by hand (`cli/scripts/remote-viewer-peer.ts`, `remote-viewers-stack.ts`, `tui/tests/viewer-live.mjs`, and
  for Codex's read `cli/scripts/local-stack-peer.ts`, `share-harness-e2e.ts`) now end with theirs.
- **A sleep in a spec** is fake-timers' own `clock.jump(ms)`: the clock goes on and each timer that fell due runs once, at the first turn
  after. Vitest does not export it; the faked `setTimeout` carries its clock (`setTimeout.clock`; Vitest 4.1.10). `awakeTimeout` is a
  `setInterval`, so a spec that moves the clock fakes `setInterval` and `clearInterval` too, or its timers never come.
- Tried on a copy of 5e4aad6325 (macOS): **Task 0 whole** (both cases red with the plain timer, green with the change; the other
  cases of `codexRateLimits.spec.ts`, its tied spec, `usage.spec.ts`, `sleepAware.spec.ts` and the architecture spec pass). With the
  earlier draft's own timer, not yet with `awakeTimeout` or the 8 MiB: a draft of Task 1, each kind of its real-process cases (red
  before, green after) and the clock's main ones. `lists.spec.ts` passes with `start` alone changed; `leanEntry.spec.ts`, the architecture specs and both
  cases of `engineModelControl.e2e.ts` that wait for Claude Code's own list pass unchanged.

## The sleep claim: what was measured, and what is shown

**How the earlier planner measured it:** `node -e 'process.hrtime()'` beside macOS's two clocks, once: Node's was the one that counts
sleep (5 868 507 s, and 3 159 128 s without the sleeps). That shows a clock, **not** that a `setTimeout` fires at wake.

**Checked since, this Mac never put to sleep:**

| OS | The clock of `uv_timer` and `performance.now()` | How long the loop's wait goes on | So a plain timer |
|---|---|---|---|
| macOS | `mach_continuous_time`, counts sleep (libuv 1.49.2, 1.51.0, 1.52.1, `darwin.c`; `uv__update_time` in `internal.h`) | `kevent`'s deadline is `clock_absolutetime_interval_to_deadline`, which stands still asleep (XNU, `kern_event.c`) | overdue by the sleep; fires at the **first turn of the loop after the wake** |
| Linux | `CLOCK_MONOTONIC`(`_COARSE`), stands still (`linux.c`) | the same | counts awake time: no problem |
| Windows | `QueryPerformanceCounter`, which counts sleep and hibernate (libuv `win/core.c`, `win/util.c`; Microsoft, "Acquiring high-resolution time stamps") | `GetQueuedCompletionStatusEx` does not count sleep since Windows 8 (Microsoft) | as on macOS |

The first turn is the first thing that wakes the loop: any byte, any other timer. With nothing else in the process the timer comes
when its wait is over, so not early. **Run:** a dylib put into Node moves `mach_continuous_time` alone an hour ahead 3 s after the
start, as a sleep does (`sleepclock/probe` in the scratchpad). A 10 s `setTimeout`, a byte on stdin at 5 s: fired at **4.94 to 4.98
s** (Node 22.23.2, 24.3.0; 26.12.1 seen once). No byte: at 10.0 s (22.23.2, 24.3.0). No jump: 10.0 s. `awakeTimeout` in 1 s ticks, with the
jump and the byte: 10.02 s (24.3.0). **In the product:** `sleepAware.ts` and `core/main.ts` record the safe-mode clock that a closed lid spent, firing on the first loop turn after the wake (2026-09-28).

**How sure:** macOS, shown (source, run, and that incident; the run stands in for a sleep, it is not one; the daemon's and the workers'
sockets and timers give the turn after a wake). Windows and Linux, read from source and Microsoft's words, not run. Nothing hangs on it: where a clock does not count sleep, `awakeTimeout` is a plain timer.
So no suspend test is planned and Task 0 builds at once. The check shows the problem, so `codexRateLimits.ts` changes.

## Review Focus

1. The computer sleeps during the 10 s, the 25 s or Codex's 3 minutes, for long or for less than is left: the sleep does not close
   the input (Tasks 0 and 1).
2. The command ended and something it started holds its output: its place is free, nothing is said, null at 15 s when it had not
   answered, and no timer stays (Task 1).
3. Two processes for one key, the first unanswered at 15 s: each settles as itself, and the late answer of the first is served
   while the second is still out (Task 1).
4. Out of file descriptors, or a refused program: null, no place used, no timer (Task 1).
5. A process that only asks, with nothing else to do: it ends at once, and Claude Code goes by itself (Task 1, real).

---

### Task 0: a sleep does not spend the Codex read's 3 minutes

**Files:** Modify `cli/src/lib/codexRateLimits.ts`, `cli/src/lib/codexRateLimits.spec.ts`; create `cli/src/testing/computerSleep.ts`.

**Depends on:** none. **Effort:** high. **Brief carries:** the Hard limits, whole, and "The sleep claim".

**Consumes:** `awakeTimeout(fn: () => void, ms: number, opts?: { tickMs?: number; now?: () => number }): { cancel(): void }`, unref'd
(`./sleepAware.js`). **Produces**, for Task 1, with a comment that says what it stands for:

```ts
export const computerSleeps = (ms: number): void => { (setTimeout as unknown as { clock: { jump(ms: number): number } }).clock.jump(ms) }
```

- [ ] **Step 1: the failing cases.** The spec's `toFake` takes `'setInterval', 'clearInterval'` as well. In a `describe('a computer asleep')`,
  `it.each` an hour, 90 s and 30 s (less than is left), `its 3 minutes are awake time`: a read unanswered, `advance(2 * MINUTE)`,
  `computerSleeps(ms)`, `advance(0)`: `inputEnded()` false, and the reply is `late`; `advance(59 * SECOND - 1)`: still open (the tick of the
  sleep counts 1 s); `advance(1)`: closed, and `settled` is `FAILED`. Once: `a timer that is plain is spent by it`: a `setTimeout` of 3 minutes
  has run after `computerSleeps(HOUR)`, so the cases cannot pass by a jump that runs nothing. In `its timers go once they no longer matter`,
  the `hasRef()` look takes what `setInterval` gave as well.
- [ ] **Step 2:** `npx vitest run src/lib/codexRateLimits.spec.ts`: the two fail at the first `inputEnded()` (true), every other passes. Commit.
- [ ] **Step 3:** `const unanswered = awakeTimeout(() => finish('unanswered', FAILED), UNANSWERED_MS, { tickMs: 1_000 })`, and in `finish`
  `unanswered.cancel()`. The header and `UNANSWERED_MS` say the 3 minutes are awake time, and why. Nothing else.
- [ ] **Step 4:** that spec, `codexRateLimits.tied.spec.ts`, `src/services/usage.spec.ts`, `src/lib/sleepAware.spec.ts`, `src/architecture.spec.ts` pass,
  `src/lib/windows/codexRateLimits.windows.real.spec.ts` collects and skips; `git diff` of `sleepAware.ts` and `architecture.coreFiles.txt` is
  empty; `npm run typecheck`. Commit.

### Task 1: the lists read

**Files:** Modify `cli/src/engines/claude/lists.ts`, `cli/src/engines/claude/lists.spec.ts`; create
`cli/src/engines/claude/lists.real.spec.ts`.

**Depends on:** 0 (`computerSleeps`). **Effort:** xhigh. **Brief carries:** the Hard limits, whole, and the spec's "Decided" and "What is known".

**Consumes:** `startEngine(start: EngineStart): EngineProcess` (`../../lib/engineProcess.js`): `{ child, pid, ended }`; throws ENOENT and
`WindowsProgramRefused`; starts in a session of its own; unrefs child and pipes; `ended` never rejects.
**Produces:** `listClaudeModels`, `listClaudeCommands`, `resetClaudeListCache` as they are, and

```ts
export interface ClaudeListOptions { start?: typeof startEngine; timeoutMs?: number; claudePath?: string; now?: () => number }
```

- [ ] **Step 1: the existing cases of `lists.spec.ts`** take `start` and keep every expectation. `spawnNode` becomes `startNode:
  typeof startEngine = ({ file, args, ...rest }) => …startEngine({ ...rest, file: process.execPath, args: [file, ...args] })`, which
  keeps what it starts. `afterEach`: `resetClaudeListCache()`, then for each kept one `child.stdin!.end()` and
  `expect(await ended).toBe(0)`, so no fake waits out its 10 s.
- [ ] **Step 2: the failing cases on the clock**, a new `describe('how its Claude Code ends')` there. `beforeEach`: the module of its own,
  `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })`, `console.log` spied; `afterEach` puts all back,
  envs too. `fakeStart(pid = 4242)`, `advance` and `outcome` are cut from `codexRateLimits.spec.ts`, with `kill: vi.fn()` on the child;
  `answer()` says `{ type: 'control_response', response: { subtype: 'success', request_id: 'harness-lists', response: { models: [{ value:
  'opus', displayName: 'Opus' }], commands: [] } } }`, `refuse()` the same id with `subtype: 'error'`. `ask(fake, cwd = '/fixture/one')` is
  `listClaudeModels({ cwd, cliVersion: 'x' }, { start: fake.start, claudePath: '/fixture/claude' })`. A second home is
  `vi.stubEnv('CLAUDE_CONFIG_DIR', '/fixture/home-two')`.
  - `starts it with startEngine`: `starts` `toEqual([{ file: '/fixture/claude', args: <the ten of today>, env: expect.any(Object), cwd:
    '/fixture/one', stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' }])`, one line written, the `initialize` request; in the second home
    its `env.CLAUDE_CONFIG_DIR` is that folder.
  - `its answer settles the read at once, and its input is open until 10 s after it` `it.each` answer and refusal: the list, or null, with
    no timer moved; `inputEnded()` false at 9 999 ms, true at 10 000; `kill` never called, in any case here.
  - `the 10 s are the answer's, not the start's`: answered at 14 s: open at 23 999, closed at 24 000. Answered at 24 999: open at
    34 998, closed at 34 999.
  - `unanswered: null at 15 s, and its input closes at 25 s`: undefined at 14 999, null at 15 000; open at 24 999, closed at 25 000.
  - `a late answer fills the cache` `it.each` 20 s and 30 s: the read was null; `answer()`; the next ask has the list and starts nothing. At
    20 s the input closes at 30 s. At 30 s, its input closed already, it is left at 35 s all the same.
  - `past 15 s the next ask starts another`: A is null at 15 s, B starts; A answers at 20 s: an ask has A's list, B's read is still
    undefined; B answers another list: B's read and the next ask have it.
  - `an answer written just before the exit, and read after it`: `exit(0)`, undefined, `answer()`: the list, `vi.getTimerCount()` 0.
  - `one that ends before it answers is null`: first a line that is no JSON, `null`, another id's response: undefined; `end(1)`: null,
    no timer, and the next ask starts one.
  - `null when it cannot start` `it.each` a `start` that throws `{ code: 'ENOENT' }`, `new WindowsProgramRefused('claude.cmd')`, `{ code:
    'EACCES' }`; one that gives `{ child: new ChildProcess(), pid: null, ended: Promise.resolve(null) }`: null and no timer, five times; then
    four answered ones all wait.
  - `the fifth waiting one closes its input at its answer`: five folders, two of them in the second home, all answered: each has its list at
    once, `inputEnded()` `[false, false, false, false, true]`. One `exit(0)` with no `close`: the next answered one waits. The 10 s of one
    over: the next waits. `unanswered ones take no place`: five unanswered, then four answered: all four wait.
  - `is left 10 s after its input was closed, and said` `it.each` answered (line at 20 s), the fifth of a burst (10 s), unanswered (35 s):
    nothing 1 ms before, then exactly `[lists] claude left running · pid 4242`; `end(0)`: one more, `[lists] claude ended · pid 4242`;
    after an hour nothing more. One that ends 9 999 ms after its input closed says nothing.
  - `one that ended, its output held open`: `exit(0)` unanswered: null at 15 s; by 35 s no line and no timer, and a 1 MiB `write` after
    that is dropped. The same with its answer before the `exit`: its place is free at once, no line.
  - `with 4 left in a home`: four answered in four folders of one home; just before 20 s a fifth asks in another folder of it and is
    unanswered. At 20 s: four lines. An ask for a new folder is null; for a listed folder, the system time set an hour on, the old list;
    one for the fifth's folder joins it, and both have its answer; none of these starts one. The second home starts one. One
    of the four ends: the home starts again. `those already running are left too`: five answered, all five left at their times: one
    end is not enough, two are.
  - `what it writes after its answer is dropped`: `stdout.listenerCount('data')` 0, a 1 MiB `write` leaves `readableLength +
    writableLength` 0; `it.each` the same for an unanswered one once it is left.
  - `an output that breaks is heard` `it.each` before and after the answer: `stdout.emit('error', EIO)` does not throw; before: undefined, and null at
    15 s or at its `end(1)`.
  - `a computer asleep` `it.each` an hour and 6.5 s (less than is left of each), asleep 3 s into the timer, whose tick of the sleep counts 1
    s: answered: open after the sleep, open at 5 999 ms after it, closed at 6 000. Unanswered: the same at 20 999 and 21 000 (its read
    null at the wake for the hour, 5 500 ms after it for the 6.5 s). Its input closed at 10 s: no line 5 999 ms after the sleep, the left
    line at 6 000. Red: closed, or said, by the sleep's end or before its time.
  - `8 MiB with no answer is read and dropped`: one line without end, 8 MiB and one byte: `stdout.listenerCount('data')` 0, 1 MiB more
    leaves `readableLength + writableLength` 0, `kill` not called; undefined at 14 999, null at 15 000; open at 24 999, closed at 25 000. `at
    the bound it is still read`: lines that make 8 MiB exactly: the answer after them is taken; and an answer that ends the chunk which passes
    8 MiB is taken too.
  - `its timers`: asked 2, answered 1, ended 0, and every one `setTimeout` and `setInterval` gave has `hasRef()` false.
- [ ] **Step 3: the failing real-process spec**, `lists.real.spec.ts`, `describe.skipIf(process.platform === 'win32')`, the shape of
  `codexRateLimits.spec.ts`' "on real processes" (the real `setTimeout` and `performance.now` kept from before the clock is faked, `soon`
  on them with 20 s, never `vi.waitFor`). The fake is a Node script made with `writeExecutable` (`#!${process.execPath}`) as `claude` in a
  `realpathSync.native(mkdtempSync(...))` folder: it notes each SIGTERM, SIGINT and SIGHUP in `signals`, the end of its input in `eof`
  and its own in `exited` (its code), ends by itself after 60 s, and notes its `pid` last. After the end of its input it looks for the
  file `go` every 20 ms and exits 0 (Claude Code's own 2 s, stood for). Modes: `answers`; `floods`, which writes 1 MiB on
  with `writeSync` after its answer; `silent`. `afterEach` as there.
  - `gets no signal after its answer, and ends by itself once its input closes` `it.each` `answers`, `floods`: the list; `advance(9_999)`: alive, `eof`
    null; `advance(1)`: `eof`; `go`; `exited` `code 0`, `signals` null, no line. Red: SIGKILLed at its answer, `eof` never comes.
  - `gets no signal at 15 s nor at 25 s`: `silent`: at 15 s null, alive, `eof` null; at 25 s `eof`; `go`; `code 0`, `signals` null. Red:
    SIGKILLed at 15 s.
  - `one that stays is left, and says so`: `answers` and no `go`: 20 s: the line with its pid, alive, `signals` null; the spec
    ends it by that pid (and forgets it): the ended line.
  - `goes by itself when the process that asked is …` `it.each` `SIGKILLed`, `SIGINTed with its group`, `SIGHUPed with its group`, each before its answer
    (`silent`) and after it (`answers`, the starter having written the answer to a file): a `starter` as in `engineProcess.spec.ts`
    (`--import tsx`, `detached`, its environment this worker's, which `vitest.setup.ts` has isolated); after the starter's exit: `eof`; `go`;
    `code 0`, `signals` null. Red: before its answer the tie's SIGTERM is noted, after it `eof` never comes.
  - `a process that only asks is not kept by it`: a starter that asks of the `silent` fake, writes what it was told to a file and has
    nothing else to do: exit code 0 and no such file; then `go`, `exited`, `signals` null. Red: kept until the 15 s, which writes `null`.
- [ ] **Step 4:** `npx vitest run src/engines/claude/lists.spec.ts src/engines/claude/lists.real.spec.ts`: every new case fails as said; of the
  existing ones those that start a fake fail (no start through `start`) and the parsers' pass. No process is left. Commit the red.
- [ ] **Step 5: implement.** Constants `RENEW_MS` 10 000, `UNANSWERED_MS` 25 000, `LEFT_MS` 10 000, `MAX_WAITING` 4, `MAX_LEFT_IN_HOME` 4,
  `MAX_UNANSWERED_BYTES` 8 MiB; `waiting = new Set<EngineProcess>()`, `left = new Map<EngineProcess, string>()`. `listClaude` after its look at `reading`: with
  4 of `left` in this home, `hit?.lists ?? null`. `readOnce(home, cwd, options, keep)`: the start inside one `try`, any throw is null; no
  pipes: `ended.then(() => null)`. One timer of the process: `after(ms, then)` cancels it and sets `awakeTimeout(then, ms, { tickMs: 1_000
  })`. Its output is counted and dropped as in `codexRateLimits.ts` (`count`, `drop`). At the start: the caller's plain unref'd 15 s, and
  `after(UNANSWERED_MS, close)`. At the first response of `REQUEST_ID` (a later line is nothing, even of the same chunk): the 15 s
  cleared, `keep(lists)` when there are any, `drop()`, and unless it has ended or its input
  is closed, `close()` when 4 wait, else it waits and `after(RENEW_MS, close)`; the read settles. `close`: out of `waiting`, `stdin.end()`,
  `after(LEFT_MS, leave)`. `leave`: `drop()`; while it runs, into `left` and the line. `ended`: out of `waiting`; its timer
  cleared once it has answered; out of `left` and the line. `close` of the child: both timers cleared, null if not settled. Errors of
  stdin, stdout and the lines are heard and dropped, as in `codexRateLimits.ts`. `killGroup`, `spawnTied`, `windowsEngineArgv`,
  `ownProcessGroup` and `ChildProcess` go. The header says in a few plain sentences what is so now and why (spec, "Intent",
  "Promised, and not", with "no real login has been seen lost by this"); each constant says why it is that long or that many.
- [ ] **Step 6:** both specs, `src/lib/runtimeProfile.spec.ts`, `src/services/models.spec.ts`, `src/engines/worker`, `src/loginReads.spec.ts`,
  `src/architecture.spec.ts`, `src/architecture.failureLogs.spec.ts`, `src/lib/windows/noWindow.spec.ts` and `src/leanEntry.spec.ts` pass;
  `src/architecture.coreFiles.txt` has no diff from the branch's base; `npm run typecheck`. Commit.

### Task 2: the lists read on Windows, on real processes

**Files:** Create `cli/src/lib/windows/claudeLists.windows.real.spec.ts`.

**Depends on:** 1. **Effort:** high. A test of what Task 1 built: one commit, no red. That it can fail is shown on the VM
(Verification 4). **Brief carries:** the Hard limits, whole.

**How it is run:** `windows.yml`'s list names the folder `src/lib/windows/`, and a file under `cli/src` with `windows` in its name runs on
x64 and arm64 (`scripts/ci-plan.py`). No workflow changes. Off Windows it skips (`describe.runIf`).

- [ ] **Step 1: write it**, with the helpers of `codexRateLimits.windows.real.spec.ts` (`searchPath`, `pid` and `exited` notes, cleanup by exact
  pid, `gone`, `removeRoot`) and the clock faked as in Task 1 with a `soon` on the real one, so a slow runner never reaches a bound. The fake
  is Task 1's without its signals, as `node_modules\@anthropic-ai\claude-code\cli.js` behind npm's shim: `fixtures/npm-codex.cmd`'s text
  with its script path replaced by that one, written as `claude.cmd`. `cwd` is the case's folder; `start` is `startEngine`, the runner's pid
  kept. Cases:
  - `answers through the runner, and both go on until its input closes 10 s after`: bare name `claude` on the search path; the list, both
    alive at 9 999 ms and `eof` null; at 10 000 `eof`; `go`; both gone, `ended` 0.
  - `nothing is ended at 15 s nor at 25 s` (`silent`): null at 15 s, both alive; at 25 s `eof`; `go`; both gone.
  - `what it writes on after its answer does not hold it` (`floods`): `eof` at 10 s; `go`; both gone.
  - `one that stays is left, and says so`: the runner's pid in both lines.
  - `goes by itself when the process that asked is ended` (`child.kill()`, TerminateProcess), before its answer and after it: `eof`, `go`, both
    gone, `exited` noted. Today libuv's job ends it.
  - `no claude is null`, `a claude.cmd that is no shim is null` (no Node folder on the path in these two): null, nothing started.
- [ ] **Step 2:** `npm run typecheck`; `npx vitest run src/lib/windows/claudeLists.windows.real.spec.ts` collects and skips here. Commit.

### Task 3: docs

**Files:** Modify `docs/plans/2026-11-30-claude-login-kill-design.md`, `docs/plans/2026-11-30-claude-login-kill-plan.md` (both are there
since the branch's first commit), `docs/plans/2026-11-30-engine-login-kill-design.md`, `docs/windows-rules.md`.

**Depends on:** no other task; step 2 on 2a-1 merged and the branch having that main. **Effort:** medium. Two commits, no test (no
behavior changes).

- [ ] **Step 1, at any time: the plan files.** In the spec: Design line 1 becomes "1 growth: at most 4 waiting processes, and a home with
  4 left starts none (those already running can still become left), in memory."; its Decided says the 8 MiB, and that all its timers
  but the 15 s count awake time, as Codex's 3 minutes now do; Limits has the sleep's remainder (Decided here); "Constraints" names the
  second product file. This plan changes only where one of these corrections would contradict it. In #4689's design the sentence "A
  computer that sleeps during a read may count the sleep against the 3 minutes (not measured)." becomes "Each sleep of the
  computer takes at most 2 s of the 3 minutes (2026-11-30-claude-login-kill-plan.md)." No other doc describes the read (searched: `docs/` beside old
  plans, `cli/AGENTS.md`, `cli/README.md`, `cli/src/services/AGENTS.md`). Commit.
- [ ] **Step 2, only after 2a-1 is merged and the branch has that main:** `docs/windows-rules.md` rule 1, "Still elsewhere", as 2a-1 left
  it (`status` is gone from it): `Claude's lists` leaves the list, the rest stays. Commit. The final review and the checks on the final
  head come after it.

---

## Verification

Fake engines everywhere. Isolation, every local check: a temporary `HOME` (`USERPROFILE`), data folder and `TMPDIR`, a `PATH` with the
fake first or alone; the e2e harness makes its own daemon, tmux server, port and root, with the in-memory backend and no account.
Nothing reaches production or a person's daemon. No check needs the user.

1. **Local checks PR CI does not run: none by path.** `python3 scripts/local-checks.py --list` of these files answers `{}` (asked on
   5e4aad6325, Task 0's files too); no file of `test:core`'s gate changes. Asked again of the final diff; `python3 scripts/local-checks.py --run` from a
   clean tree there, and its output into the pull request before it is ready.
2. **PR CI** (automatic; no run is started beside it): `cli-typecheck`; `cli-tests`, with `leanEntry.spec.ts`, `runtimeProfile.spec.ts` and
   `models.spec.ts` unchanged and green, `codexRateLimits.spec.ts` with Task 0's cases; `cross-read-scan`; `windows-e2e` on x64 and arm64, with the new spec among the collected files. By
   hand, only if the automatic one did not run: Actions → Windows.
3. **End to end.** A person sees what they see today: the model picker and the `/` list. No `e2e` file changes, so PR CI selects none.
   - **macOS, locally**, isolated as above, final head: `cd cli && npx vitest run --config vitest.e2e.config.ts
     e2e/leftBehind.e2e.ts` (for Codex's read; it starts no Codex agent, only the fake rate-limit read). Green; processes that name a
     test root: the same number before and after (0). `engineModelControl.e2e.ts`, `engineReaders.e2e.ts` and
     `serviceProcesses.e2e.ts` run on Linux alone: a fake Codex there holds a rollout open, which is not run on a person's Mac.
   - **Linux:** Actions → CLI end to end → Run workflow, once, on the branch's final head: any of its files can ask for a list, whose
     fake now lives up to 10 s beside its daemon. Green (`engineModelControl.e2e.ts` asserts that Claude Code's own list reaches the
     picker); the link goes into the pull request.
4. **Windows: the CI job for correctness; the VM for what CI cannot show, held** until the orchestrator gives it (Windows 11 arm64, one VM
   at a time, signed out of Harness, a throwaway folder with its own `npm ci` and `USERPROFILE`, all removed after). It can share a
   session with 2a-1's. Fakes are npm's shim.
   - **The picker's second, first, as soon as Task 1 is green: it can stop the pull request.** A *miss* is an ask whose answer comes
     after `LISTED_WAIT_MS` (1 000 ms, call to answer, the asker's own clock). The *share* is misses over all asks of one tree. Each ask is a
     first ask (its own folder), one at a time, as the worker asks; the fake answers N ms after its own start and exits. One script (5).
     **The delays** are the two kinds of answer measured on Linux: no renewal, N of 180 to 300 ms (recorded: 0.18 to 0.29 s); with a
     renewal, N of 1 650 to 1 700 ms (recorded: 1.67 to 1.74 s; all of it is past the second in both trees). **The mix is 95 % no
     renewal and 5 % renewal. That is an ASSUMPTION: there are no figures from real users, and the pull request says so.**
     **The order:** a pass is 160 delays, 152 of the first kind and 8 of the second, whole ms drawn evenly within the kind (no shape is
     recorded), then shuffled; a fixed seed, written in the report. Each pass draws its own order once and both trees get that one,
     interleaved: each delay is asked of the old tree and of the new one before the next, which goes first alternating. 4 passes:
     **640 asks a tree** (608 and 32). **Then each kind alone**, as pure numbers, reported and not judged: one pass of 160 of each, drawn and
     interleaved the same way; they are not in the mixed share.
     The trees are compared ask by ask: with *b* asks missed only after and *c* only before, the rise is `(b - c) / 640` (one point is
     6.4 asks), its 95% bound `1.96 * sqrt(b + c - (b - c)^2 / 640) / 640`: about 1.7 points at a rise of 5. With b and c 0 the formula
     gives 0; what 640 asks can then rule out is a rise over about 0.5 point, and the pull request says that, not 0.
     **Passes:** a mixed rise of at most 5 points, and with its bound added not over 5. Bound across 5: 4 more passes, once, and the
     1 280 pairs decide by the rise alone. **A mixed rise over 5 points: stop, nothing is marked ready, and the orchestrator has the
     table.** **Every result, whatever it is, is written in the pull request:** of the mix both shares, the rise with its bound, b and
     c, and the share by kind; of the mix and of each kind alone call to answer (median, p95) of both trees, and the added time at
     the median. And that the mix is an assumption and the answer times are a fake's, with Linux numbers.
     **Expected, said before it runs:** #4689's numbers on this VM (a read of a fake that answers at once, median 110 to 136 ms before
     and 223 to 258 ms after: 113 to 122 ms a start) put an answer with no renewal at about 0.4 to 0.56 s after, so it is in time in
     both trees, and one with a renewal is late in both. So **a rise of about 0 on the mix**, both shares about 5 %, and the added
     113 to 122 ms seen in the medians. Alone: about 0 % and 100 % in both trees.
     **What such a pass does not show:** when a real Claude Code answers on Windows is not measured. The mix has no answer near the
     second, which is where 0.12 s more would lose one, so a pass says that a start this much slower does not lose an answer that
     takes Linux's time on this VM, and nothing about a Windows where Claude Code answers later, nor about how often people's logins
     are due.
   - **The spec can fail.** Copied with `cli/scripts/windows-pty-e2e/vm-sync.sh --cli` it passes; with `origin/main`'s `lists.ts` there,
     `answers through the runner …` and `goes by itself …` fail.
   - **No window.** In the person's session (`cli/scripts/windows-dial-e2e/console.ps1`): visible windows of `ConsoleWindowClass`,
     `CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` every 40 ms through 10 asks whose fake starts `ping -n 2 127.0.0.1`. None; one
     opened on purpose during the recording is seen.
5. **Numbers, before and after**, one script for both trees, not committed: `listsCost.mts` in the scratchpad imports `listClaudeModels` from
   the tree it measures (before: `git archive` of 197caf09a9, `cli` alone), bundled with the CLI's own esbuild as #4689's was, and
   keeps itself alive, as nothing of the read does. In a Linux arm64 container (Podman, 2 CPU, 4 GiB, a plain Node 24 image pulled
   before, no network, no engine in it), `HOME` of its own:
   - call to answer (median, p95) and starts an ask: a `#!/bin/sh` fake that reads a line, answers and exits; 30 asks, each in a folder of
     its own, three passes of each tree in turn;
   - while one waits: one that answers and then `exec cat >/dev/null`: 5 s after its answer the processes beside the asker and their
     memory (`Pss` of `/proc/<pid>/smaps_rollup`), and when it is gone; then six asked together: how many wait 5 s on.
   Expected: the answer is not slower (the tie and its watcher are gone: 1.7 to 3.7 ms is macOS' figure;
   on Linux the gain was about 0.3 ms, 0.9 to 0.6 ms at the median); one process for 10 s where there was none, and
   four of the six. The fake's memory is the fake's: Claude Code's own (one 168 MB, four 456 to 459 MB) is the spec's, and cited as such.
   **macOS: not measured.** Windows: 4's table, and one waiting (the runner's and the fake's resident memory). The medians go into the pull
   request.
6. **Real engines: none.** What a real one does is in the spec (Claude Code 2.1.332, Linux, Podman, dummy login and stub; no real login
   has been seen lost). A sleep is not tested on a machine ("The sleep claim"; this Mac is never put to sleep).
7. **Proposal, not built** (as #4689's and 2a-1's): a later change to `cli/src/engines/claude/lists.ts` alone does not select `windows-e2e`.
   Naming `src/engines/claude/lists.real.spec.ts` (it skips there) in `windows.yml`'s list and `WINDOWS_SPECS` selects on the spec, and
   the module beside it by `WINDOWS_SPEC_MODULES`. In its own pull request.

## Open questions

None. Answered: the picker's share is taken over Linux's measured answers, 95 % no renewal and 5 % renewal (Verification 4); before it
the 8 MiB bound, the start gate, the 5 points and the sleep.
