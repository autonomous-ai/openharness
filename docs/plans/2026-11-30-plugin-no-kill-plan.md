# An engine's plugin command is never killed while it may be saving a login: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness and no exit of a Harness process ends a `claude plugin|mcp` or `codex plugin` command; a
hung one is named, bounded, and blocks nothing but its own engine's plugin commands.

**Architecture:** Three new files in `cli/src/lib/`. `engineRuns.ts` is the record in the data folder: one command
of an engine at a time on this computer, whatever the home, and what still runs. `engineCommand.ts` runs one command on
`startEngine`, its output in two private files, its turn taken from the record. `engineLines.ts` holds the words. Every caller
goes through `engineCommand.ts`; 4685's `devices/runToEnd.ts` is deleted.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-11-30-plugin-no-kill-design.md](2026-11-30-plugin-no-kill-design.md). Section numbers below are its.

## Bases

- **B1**: PR 4685 in this branch (`origin/fix/win-uninstall-truth`, read at `7cf65c03e0` with `git show`). Tasks 6-11 need it for
  their files.
- **B2**: `cli/src/lib/engineProcess.ts` (`startEngine`) in this branch, from `fix/engine-login-kill`. Tasks 5, 12, 13 need it.
- Tasks 3, 4 and 18 need neither. Tasks 6-11 are built on fake runs and start at B1: only Task 13 puts the real
  runner under them. A signature that changed as a base landed is taken as it is there.

## State

Landed: 1 (`68e251404e`, `3362e4143a`), 2 (`5b6d3320fb`, `28663c8a80`), 17 (`4e5b1c1e29`, `74f6c74258`). Dropped: 16 (how a
command's stdin is given was measured to change nothing; it is `'ignore'`). Being built: 3. `lib/connectors/store.ts` and
`daemonSpawnLock.ts` (their locks) are separate work, not here. No code counts on a wait being long enough for a renewal: past
it a command is left, never ended.

## Global Constraints

- **Hard limits, whole in every brief:** Never run codex or claude with any home, never put a stub of them on the real
  PATH, nor otherwise run them on this Mac. Tests use fake engine programs (throwaway scripts in temporary folders) and
  temporary homes only. Never open ~/.codex, ~/.claude, ~/.harness or a keychain. No CPU-hog loops. A test cleans up every
  process it starts by its own pid. A command a guard refuses is not run another way. No full suites locally, only tests
  of what changed. Public text (commits, comments, PR) stays plain: "an engine's plugin command is never killed while it
  may be saving a login"; no how-to of losing one.
- The core is untouched: no line added to `src/architecture.coreFiles.txt`, no door, nothing in `src/core/` or
  `src/services/`. `src/architecture.spec.ts` and `src/leanEntry.spec.ts` pass unchanged.
- macOS, Linux, Windows. No new setting. No wait of the event loop (`Atomics.wait`) in the new files: on Windows the devices
  run in the core's process.
- One command of an engine at a time, whatever the home, the devices and the connectors alike. Nothing here compares homes,
  and the record knows none. The other engine never waits for it.
- **No code, test or comment names a login file** of either engine, nor reads one (`src/loginReads.spec.ts`).
- `TURN_WAIT_MS = 15_000`, every caller's but a status's (0). `OUTPUT_MAX_BYTES = 16 * 1024 * 1024`, answers read up to
  1 MiB (devices) and 4 MiB (connectors). A command's own time starts once it runs.
- Copy, exact, one line for every caller: "Codex has been working (plugin add) for 3 minutes. Try again in a minute." up to 10
  minutes · "Codex has been working (plugin add) for 3 hours. If it does not end, restart this computer." over 10 · "Harness
  could not write its data folder (ENOSPC), so it did not run Codex." Claude Code's the same with its name. Reasons counted:
  `still running`, `busy`, `record ENOSPC`.
- Nothing recorded, logged or counted holds a path, an argument, output or an account.
- Comments say why; no emoji; every temporary name the code makes is removed by it.
- A quoted string in a source or a spec that reads as another component's path blocks the pull request: before the commit of a
  task that adds a file or a `devices/...` string (3, 4, 5, 11, 13, 14, 15), its files staged, the cross-read scan of Verification 1 passes.

## Decided here (builder's choices the spec leaves)

- Tally words are the spec's, literally: these three reasons are counted alone (`failed · busy`), with no step before them.
- A dial's setup asks each home on its own even when another home just answered busy: the call starts nothing, and waits at
  most 15 s while the running command is in time.
- `timedOut` **with** `running` is a command left. `timedOut` alone stays what it is today: a call not made because its
  step's time was up (uninstall); its reason stays `timeout`.
- A status that did not ask Claude Code says `supported: false`: its version is not known.
- The record's lock not had within 5 s is `unrecorded` with code `EBUSY`; output files that cannot be made are `unrecorded`
  with their code. Nothing is started in either.
- The record is a `cache` state file: a power cut that empties it also ended every command in it.
- Output is emptied only once its command is left. `emptied` is saved in the entry first, so a starter that still reads (a
  computer woken from sleep) answers with no code.
- An output folder is `<temporary folder>/harness-engine-<entry id>`; a process with another `TMPDIR` does not find it, and
  the OS clears it.

## Review Focus

Each has its test in the task named.

1. The computer sleeps through a command's time: another process empties its output before the starter's timer fires; the
   answer has no code, never a cut one (Task 4).
2. `harness uninstall` while the devices' install has run 2 s: the uninstall waits its turn, then removes the plugin
   (Task 11).
3. A left command ends after the uninstall took the data folder: nothing is made there again (Task 3).
4. The Connections page's list (in time for up to 5 minutes) runs as the person types `harness device codex enable`: it waits
   15 s, then says the line with `plugin list` and starts nothing (Task 10).
5. Two processes find a dead process's lock at the same moment: one takes it over, never both (Task 1).

Asked for by the orchestrator: one hung command of an engine and a daemon restarted: still listed, still said, none of that
engine started, the other engine's started (Task 3 the record, 5 real processes, 15 the built CLI). `unrecorded` said as its own
cause (4, and each caller's: 6-12). The uninstall names every command the record holds before the data folder goes (11, 15).

## File structure

| File | Holds |
|---|---|
| `cli/src/lib/fileLock.ts` | one lock file told stale by its process; moved out of `agentClient/program.ts` |
| `cli/src/lib/engineLines.ts` | a command's fixed words, durations, the lines |
| `cli/src/lib/engineRuns.ts` | the record: turns, what runs, what is left, its output files |
| `cli/src/lib/engineCommand.ts` | run: one command, its answer; the minute look |
| `cli/src/testing/engineRunRecord.ts`, `fakeEngineProgram.ts` | a record entry of this test's; a fake engine that notes its signals and its end |

---

### Task 1: one file lock, reaped by one contender (landed)

**Files:** Create `cli/src/lib/fileLock.ts`, `cli/src/lib/fileLock.spec.ts`. Modify `cli/src/agentClient/program.ts`,
`cli/src/agentClient/program.spec.ts`.
**Depends on:** nothing. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Produces:**
```ts
export class FileLockBusy extends Error {}
export interface FileLockOptions { waitMs: number; stepMs?: number
  /** Windows: whether the owner's live pid is another process by now; none: a live pid holds. */
  reused?(owner: { pid: number; since: number }): Promise<boolean> }
export function withFileLock<T>(lock: string, body: () => Promise<T> | T, options: FileLockOptions): Promise<T>
export function withFileLockSync<T>(lock: string, body: () => T, options: { waitMs: number; stepMs?: number }): T
```

- [x] **Step 1: red.** `fileLock.spec.ts`, two lock bodies in two real Node processes (tsx loader, as
  `runToEnd.spec.ts` starts one) and in one:
  - `runs one body at a time, in one process and across two`: a log of `in`/`out` lines alternates over 20 bodies each.
  - `a lock whose process is gone is taken over, by one contender only`: a lock naming a dead pid; a first contender paused
    (by a hook on its re-read) between reading it and removing it, a second that finds it: the log still alternates.
  - `a live owner's lock is waited for, then FileLockBusy`; `an owner line cut short counts as no one once 1 s old`.
  - `a live pid that reused() says is another process is taken over; one it says is not is not`.
  - `a body that throws releases the lock`; `a release never removes another owner's lock`.
- [x] **Step 2:** `npx vitest run src/lib/fileLock.spec.ts` fails: no such module.
- [x] **Step 3:** Move `tryLock`, `takeOver`, `lockOwner` out of `program.ts`. The owner line gains `since` and a token;
  release compares it before removing. Reaping is guarded: a contender first creates `<lock>.reap` (`wx`, its own owner
  line), re-reads the lock under it, removes the lock only if unchanged, then removes the guard; a guard whose process is
  gone is removed. `program.ts` keeps its API and maps `FileLockBusy` to its two `BUSY` errors, words unchanged.
- [x] **Step 4:** `npx vitest run src/lib/fileLock.spec.ts src/agentClient/program.spec.ts` passes. Commit.

### Task 2: the words (landed; Task 18 revises its lines)

**Files:** Create `cli/src/lib/engineLines.ts`, `cli/src/lib/engineLines.spec.ts`.
**Depends on:** nothing. **Effort:** medium. **Brief carries:** the Hard limits, whole.

**Produces:**
```ts
export type EngineName = 'claude' | 'codex'
export function commandWords(args: readonly string[]): string
export function howLong(ms: number): string
export function stillWorking(engine: EngineName, of: { words: string; began: number }, now?: number): string
export function stillBusy(engine: EngineName, of: { began: number }, now?: number): string
export function notRecorded(engine: EngineName, code: string): string
/** A running command as a status lists it. */
export function listed(of: { words: string; pid: number | null; began: number }, now?: number): { command: string; pid: number | null; minutes: number }
```

- [x] **Step 1: red.** Each copy line word for word, for both engines, at 10 minutes and at 10 minutes and 1 ms.
  `commandWords`: `['plugin','add','harness-device@openharness','--json']` is `plugin add`;
  `['plugin','marketplace','add','/Users/x']` is `plugin marketplace add`; `['plugin','marketplace','remove', 'openharness']`
  is `plugin marketplace remove`; `['mcp','list']`, `['--version']` are themselves; anything else is `command`. `howLong`: `1
  minute` up to `59 minutes`, then `1 hour` up to `47 hours`, then `2 days` (rounded down, at least 1 minute).
- [x] **Step 2:** fails: no such module. **Step 3:** implement; words come from a fixed list of verbs, never from an
  argument. **Step 4:** passes. Commit.

### Task 3: the record

**Files:** Create `cli/src/lib/engineRuns.ts`, `cli/src/lib/engineRuns.spec.ts`, `cli/src/testing/engineRunRecord.ts`.
Modify `cli/src/lib/stateWrites.guard.spec.ts` (one line).
**Depends on:** 1, 2. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Consumes:** `withFileLock`; `atomicWriteFileAsync`, `requireState`, `StateFileUnreadable` (`secureState.ts`);
`lockOwnerAlive`, `processStartMarker`, `processExists` (`processLiveness.ts`); `processRows`, `startedNoLaterThan`.

**Produces:**
```ts
export interface RunningCommand { engine: EngineName; words: string; pid: number | null; began: number; left: boolean }
export type EngineHold = { busy: RunningCommand } | { unrecorded: string }
export interface EngineRunAsk { engine: EngineName; words: string; timeMs: number; waitMs: number }
export interface EngineRuns {
  /** [start] runs under the lock, after the entry is written; what it throws is thrown, the entry gone. */
  start<T extends { pid: number | null }>(ask: EngineRunAsk, start: (id: string) => T): Promise<{ id: string; began: number; run: T } | EngineHold>
  /** The command ended: its entry and output files go; whether its output had been emptied. Makes nothing in a folder that is gone. */
  ended(id: string): Promise<{ emptied: boolean }>
  /** Waits for [engine]'s turn as start does, and starts nothing. null: free. */
  hold(engine: EngineName, waitMs: number): Promise<EngineHold | null>
  /** What runs, of 'command' kind, oldest first; none when the record cannot be read. Writes nothing. */
  running(engine?: EngineName): Promise<RunningCommand[]>
  /** Takes out what ended, empties what a left command wrote past OUTPUT_MAX_BYTES; how many are left. */
  look(): Promise<number>
}
export function engineRuns(dataDir: string, log?: (line: string) => void, deps?: Partial<EngineRunsDeps>): EngineRuns
export function outputFolder(id: string): string
// testing/engineRunRecord.ts: an entry that reads as running, its pid this test's own process
export function recordRunning(dataDir: string, of: { engine: EngineName; words: string; minutes?: number; inTime?: boolean }): () => void
```
`EngineRunsDeps`: `now`, `sleep`, and `runs(pid, start, by)`: off Windows `lockOwnerAlive`; on Windows a pid that exists and
whose row in the process table started no later than `by` + 2 s (a table that cannot be read proves nothing: it runs). An
entry: `{ id, kind, engine, words, pid, start, by, byStart, began, until, emptied? }` in `engine-runs.json`, lock
`engine-runs.lock`, both in the data folder. Every entry made here is of kind `command`; one of any other kind is kept as it is,
and neither blocks, counts nor shows. At most one `command` of an engine is in it.

`start` does what `look` does, once. Its order, per look: read; ask `runs()` for entries **before** the lock; under the lock
read again, take out the entries found dead (a pid with no process, or an entry with no pid whose starter is gone), decide (a
command of this engine past its time, or whose wait is used up: busy; in time, its starter gone or not: release, `sleep(250)`,
look again), write the entry, call `start(id)`, write its pid, start and `began`, release. A start with `pid: null` leaves no
entry. A second write that fails leaves the entry with no pid: it counts while its starter lives.

- [ ] **Step 1: red.** With a fake clock and fake `runs()` unless said:
  - `two processes, one engine, two homes, never two at once` (two real Node processes, each its own home in the fake's
    environment, a fake program of 50 ms, 5 each: its log alternates); `the other engine's runs beside it`;
  - `waits up to 15 s for one in time, then busy with its words` and `starts as soon as it has ended`;
  - `one past its time answers busy at once`, also after 3 days; `one whose starter is gone and whose time is not up is waited
    for`;
  - `one hung for codex, seen again by a new engineRuns on the same folder (a restarted daemon)`: still in `running()`, its words
    and pid the same, codex's start busy at once and not called, claude's start called; the same after 3 days;
  - `an entry of another kind stays as it is, blocks no command of its engine, is not in running(), and is not counted as left`;
  - `an entry whose process is gone leaves at the next call with its output folder`; `a reused pid leaves` (off Windows by its
    start; as win32 by its row; a table that cannot be read keeps it);
  - `the lock's holder killed under it (a real process): the next start goes on`;
  - `unrecorded, start not called`: a data folder with no write permission (skipped as root), a record that cannot be read
    (EACCES), a lock held 5 s (`EBUSY`), a write that fails ENOSPC (faked);
  - `a start that throws leaves no entry and throws on`; `pid null leaves no entry`;
  - `look: 16 MiB and 1 byte by a left command is emptied, logged once, emptied saved before the file is cut; in time: kept; a
    link at its path is not followed`;
  - `ended after the data folder is gone makes no file and no folder`;
  - `a left command found ended is logged once: [engine] codex plugin add ended after 12 minutes · pid 123`;
  - `the file is 0600 and holds no path, argument or output` (asserted on its whole text).
- [ ] **Step 2:** fails: no such module. **Step 3:** implement, and list `lib/engineRuns.ts` in the guard's `STATE_MODULES`.
- [ ] **Step 4:** `npx vitest run src/lib/engineRuns.spec.ts src/lib/stateWrites.guard.spec.ts src/loginReads.spec.ts` passes.
  Commit.

### Task 4: run

**Files:** Create `cli/src/lib/engineCommand.ts`, `cli/src/lib/engineCommand.spec.ts`,
`cli/src/testing/fakeEngineProgram.ts`.
**Depends on:** 3, 18. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Produces:**
```ts
export interface EngineAnswer { code: number | null; stdout: string; stderr: string; refused?: true; timedOut?: true
  busy?: true; running?: RunningCommand; unrecorded?: string }
export interface EngineRun {
  (args: string[], timeMs: number, waitMs?: number): Promise<EngineAnswer>
  /** Waits for its engine's turn, starts nothing (EngineRuns.hold). None: a test's run that records nothing. */
  readonly hold?: (waitMs?: number) => Promise<EngineHold | null>
}
export type StartEngine = (o: { file: string; args: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  stdin: 'ignore' | 'pipe' | number; stdout: number; stderr: number }) => { child: ChildProcess; pid: number | null; ended: Promise<number | null> }
export interface EngineRunnerOptions { engine: EngineName; bin: string; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  maxBytes: number; dataDir?: string; log?: (line: string) => void }   // dataDir: env.ADAPTER_DATA_DIR; log: none
export function engineRunner(options: EngineRunnerOptions, deps: { start: StartEngine; runs?: EngineRuns }): EngineRun
/** Why a call is not over or was not recorded, and its whole line; null for any other answer. */
export function notOver(engine: EngineName, answer: EngineAnswer): { reason: string; line: string } | null
export function heldAs(hold: EngineHold): Pick<EngineAnswer, 'code' | 'stdout' | 'stderr' | 'busy' | 'running' | 'unrecorded'>
/** One look at the record now; while a command is left, one each minute (unref'd), in this process. */
export function watchLeftCommands(dataDir: string, log: (line: string) => void): Promise<void>
// testing/fakeEngineProgram.ts (the fake of 4685's runToEnd.spec.ts, its modes `wait`, `flood`, answer; only a mode `stdin` reads stdin)
export function fakeEngineProgram(dir: string): { bin: string; go(): void; pid(): Promise<number>; signals(): string | null; ended(): Promise<string>; cleanup(): Promise<void> }
```
[waitMs] is TURN_WAIT_MS when left out. Output: folder 0700, two files 0600 opened `ax+`, made
inside `start(id)`; the caller's fds are closed once it has its answer. The child is unref'd; the timer holds the process.
At its time: answer `{ timedOut, running }`, one log line `[engine] codex plugin add left running after 60 s · pid 123`, a
look, the minute look; its end is still heard while this process lives (`runs.ended`). Nothing in the file sends a signal.
Stdin is `'ignore'`.

- [ ] **Step 1: red.** `start` is a stand-in in the spec (a plain `spawn` in a session of its own); fake programs only:
  - `one that ends in time answers code, stdout and stderr; its entry and files are gone`;
  - `its stdin is at its end from the start`;
  - `output past maxBytes is no code, its end is its own`; `env and cwd reach it`;
  - `past its time: timedOut and running, the engine busy at once to the next call in any home, the other engine's runs, it
    gets no signal, ends by itself, its entry and files then go`;
  - `the process that left it exits while it runs` (a real Node process, `process.exitCode` only);
  - `busy and unrecorded start nothing` (start not called) and carry words, pid and began, or the code; `waitMs 0 never sleeps`;
  - `the time starts once it runs, not while it waits`;
  - `refused` for `WindowsProgramRefused`; `ENOENT thrown, and ended = null, are no answer`: no entry, no file left;
  - `woken from sleep (Review Focus 1): emptied by another EngineRuns before the timer, it ends 0: no code`;
  - `a left command past 16 MiB is emptied at the leaving, and at the minute look (fake timers), not once none is left`;
  - `the log line word for word; no log given, nothing is written to stdout or stderr`;
  - `unrecorded is its own cause`: `notOver` names `record ENOSPC` and its own line, never busy's;
  - `notOver` for each of the three, word for word, and for `{ code: null, timedOut: true }` alone (null).
- [ ] **Step 2:** fails: no such module. **Step 3:** implement. **Step 4:** `npx vitest run src/lib/engineCommand.spec.ts
  src/loginReads.spec.ts` passes, and leaves no process and no `harness-engine-*` folder. Commit.

### Task 5: run on startEngine, proven on real processes (B2)

**Files:** Modify `cli/src/lib/engineCommand.ts`. Create `cli/src/lib/engineCommand.real.spec.ts`,
`cli/src/lib/windows/engineCommand.windows.real.spec.ts` (that folder and name run on CI's Windows job, x64 and arm64, with
no workflow or `ci-plan.py` change).
**Depends on:** 4, B2. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Produces:** `engineRunner(options, deps = { start: startEngine })`; `StartEngine` becomes `typeof startEngine`.

- [ ] **Step 1: red** (both specs; a starter is a real Node process of the test's, its group its own; the fake notes every
  signal and its end; take what fits from `lib/uninstall/runToEnd.spec.ts` at `a226535d96`):
  - `SIGKILL of its starter`, `SIGINT and SIGHUP of its starter's process group` (not on Windows), `the starter's exit`, `too
    much output`, `its time`: no signal noted, `wrote it all`, its entry gone at the next call;
  - `a restarted daemon`: a starter in a child of a parent that is ended by SIGKILL, then a new process: still
    listed, its line said (`notOver`), none of that engine started in another home either, the other engine's started;
  - Windows alone: the fake behind npm's `.cmd` shim; no window while it runs (class list read before, during, after); the
    hidden Node lives as long as the fake and goes with it; emptying a file it holds open; its output folder goes once it ended.
- [ ] **Step 2:** fails: `engineRunner` takes no default start. **Step 3:** the one import and default.
- [ ] **Step 4:** `npx vitest run src/lib/engineCommand.real.spec.ts src/lib/engineCommand.spec.ts src/architecture.spec.ts`
  passes; `npm run typecheck`. Commit.

### Task 6: Claude Code's plugin code: not known, and not over (B1)

**Files:** Modify `cli/src/devices/claudePlugin.ts`, `cli/src/devices/claudePlugin.spec.ts`.
**Depends on:** 4, B1. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `ClaudeAnswer = EngineAnswer & { stillRunning?: true }` (that last field until Task 13), `ClaudeRun = EngineRun`
(`runToEnd`'s and the fakes' plain functions still fit). `ClaudeFailure` gains `whole?: true` ([error] is the whole line to
say) and `left?: true` (this very call's command was left: `timedOut` with `running`). `failureReason` answers `notOver`'s
reason first; `failureWords` is the reason alone when `whole`.
`claudeStatus(deps, seen?: { running: readonly RunningCommand[]; settings: string })`.

- [ ] **Step 1: red.**
  - Each of `timedOut`+`running`, `busy`, `unrecorded` at each call of `claudeEnable`, `claudeSetUp`, `claudeUpdate`,
    `claudeDisable`, `claudeHomeEnable`, `claudeHomeDisable`, `claudeMarketplaceRemove`: the failure's line and reason
    (`unrecorded`'s its own: `record ENOSPC`), and **no call after it** (the fake's calls end there). `claudeMarketplace` too.
    Named cases: `--version` so (a failure at step `launcher`, not "2.1.287 or later is needed"); the marketplace list so (no
    add); an install left (no marketplace update, no second install).
  - `failureWords`: `busy`, `still running`, `record ENOSPC`; a plain timeout is still `list · timeout`.
  - Status: with a command in `seen.running` nothing is run, `installed`/`enabled` from the settings (`on`; turned off is
    installed, not enabled), `claudeVersion: null`; with none it is asked, each call with `waitMs` 0; a call left, busy or
    unrecorded there ends it with no further call, and the one left or busy is in `running`. `running` is left out when empty,
    and is `[{ command, pid, minutes }]`.
  - The spec cases that expect a call after a timed-out one are rewritten, not left.
- [ ] **Step 2:** fails. **Step 3:** implement. **Step 4:** `npx vitest run src/devices/claudePlugin.spec.ts
  src/lib/uninstall/runToEnd.spec.ts` passes; `npm run typecheck`. Commit.

### Task 7: Codex's plugin code (B1)

**Files:** Modify `cli/src/devices/codexPlugin.ts`, `cli/src/devices/codexPlugin.spec.ts`.
**Depends on:** 6. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `CodexFailure` gains `whole?`, `left?` as Claude's; `codexFailureWords` takes the failure and is the reason
alone when `whole`. `bringCurrent`, `codexRemove` and `codexMarketplaceRemove` first ask `run.hold?.()`: held is their
failure, before `config.toml` is read.

- [ ] **Step 1: red.**
  - Codex held (`run.hold`): `codexSetUp`, `codexUpdate`, `codexRemove` (with the plugin absent from its file, and present) and
    `codexMarketplaceRemove` fail with the line; no call, no folder written, no trust record written.
  - `plugin add` left: no trust record, `left: true`, no `added`; the marketplace add left: no `plugin add`.
  - A `busy` or `unrecorded` `--version` is never kept for another home; a left one is kept 15 s, as a hang is today.
  - `unrecorded` fails with its own line, never as busy.
- [ ] **Step 2:** fails. **Step 3:** implement. **Step 4:** `npx vitest run src/devices/codexPlugin.spec.ts` passes. Commit.

### Task 8: Claude Code's setup owes what it left (B1)

**Files:** Modify `cli/src/cable/dialPluginSetup.ts`, `cli/src/cable/dialPluginSetup.spec.ts`.
**Depends on:** 6. **Effort:** high. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: red.**
  - A busy or left default home counts `failed · busy`, `failed · still running` (`record ENOSPC` too), waits its hour, and the
    Orca homes of the same pass are still asked; a busy Orca home waits its own hour and the next one is asked.
  - An install left, then `disable`: nothing at the passes of its hour; after it, still running: `failed · busy`, owed still;
    ended: uninstalled, owed no more.
  - An install left, then ended and found set up at the next pass while wanted: nothing is owed, so a later `disable` and a
    plugin the person then installs by hand stays.
- [ ] **Step 2:** fails. **Step 3:** `undoOwed` set on `left`, cleared on a done setup. **Step 4:** `npx vitest run
  src/cable/dialPluginSetup.spec.ts` passes. Commit.

### Task 9: Codex's setup, and the devices' look (B1)

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts`, `cli/src/cable/dialCodexPluginSetup.spec.ts`,
`cli/src/cable/dialSetup.ts`, `cli/src/cable/dialSetup.spec.ts`, `cli/AGENTS.md` (the devices row: each call is waited for up
to 60 s and never ended, one of an engine at a time, the two reasons and `record <code>`, the minute look).
**Depends on:** 7. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `DialCodexPluginSetupDeps.held(): Promise<boolean>` (`engineRuns(dataDir).hold('codex', 0)` in
`dialSetup.ts`; `unrecorded` is held too), asked at most once a pass and only when a stat changed or an owed home is wanted
again. `dialSetup`'s `started()` calls `watchLeftCommands(deps.dataDir, deps.log)`, never awaited, its failure its own.

- [ ] **Step 1: red.**
  - A left `plugin add` is owed; after its hour, wanted again **and Codex still held**: still owed (a later `disable` takes it out
    once it ended); wanted and not held: owed no more.
  - With Codex held, the re-check of a home whose stat changed writes no trust record and says nothing, in any home; the next
    pass after it ends does. A pass where no stat changed does not ask.
  - `busy`, `still running`, `record ENOSPC` are counted alone; the next home is asked.
  - `dialSetup`: with an entry left in the data folder (`recordRunning`), `started()` looks once and then each minute until it
    is gone; with none it reads once and no more (fake timers).
- [ ] **Step 2:** fails. **Step 3:** implement; `recheck` becomes async. **Step 4:** `npx vitest run
  src/cable/dialCodexPluginSetup.spec.ts src/cable/dialSetup.spec.ts src/services/devices.spec.ts -t "dial"` passes. Commit.

### Task 10: `harness device claude|codex` (B1)

**Files:** Modify `cli/src/deviceClaude/command.ts`, `cli/src/deviceClaude/command.spec.ts`, `docs/cli.md` (the two `device`
rows: `running`, the lines, "never ended"; `(timeout)` leaves the Claude row's example).
**Depends on:** 6, 7. **Effort:** high. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: red** (entries by `recordRunning` in the test's data folder):
  - `enable` and `disable` for each engine, on a left, a busy and an unrecorded answer, and over 10 minutes: one line on
    stderr, the line alone (no reason in parentheses), exit 1; `unrecorded` says the data folder's line, never busy's; `disable`
    saved its mark first; the skill is written or removed as now; an Orca home keeps its own line, and the default home's line
    from an Orca terminal too.
  - Codex with several homes: the line once, whatever the homes; after it no other home is asked.
  - `codex disable` with Codex held and nothing of Harness's in any home's file: the line, exit 1, no home's file read.
  - Review Focus 4: an entry `plugin list` in time, the waited clock faked: `codex enable` after 15 s says `Codex has been working
    (plugin list) for 1 minute. Try again in a minute.`, nothing started.
  - `claude status --json` and `codex status --json`: `running` with words, pid and minutes; left out when none; the other
    engine's not in it; Claude Code is not asked with one of its own running, in whatever home; neither status waits.
- [ ] **Step 2:** fails. **Step 3:** `deps.err(failure.whole ? failure.error : ...)`; the status reads
  `engineRuns(deps.dataDir).running(engine)` first; `codexPluginOff` asks `hold` once, before any home's file. `cli.ts` does
  not change.
- [ ] **Step 4:** `npx vitest run src/deviceClaude/command.spec.ts` passes. Commit.

### Task 11: the uninstall (B1)

4685's rule (its head, `7cf65c03e0`): once an engine's command is left running, that engine is asked nothing more in any home,
no `config.toml` is edited, each home left for it is named and keeps its skill. The rule, its words and its tests stay. What
changes is who says so: `Step.running` (`Map<DialEngine, { command; home: Home | null }>`) is filled from the record's answer
alone, and `stillRunning` is read nowhere. Of this step's own call (`timedOut` and `running`): the command as typed and its
home, as now. Of another's (`busy`, or the hold below): `` `codex plugin add` ``, its fixed words, and no home, as the record
holds none (no "in ~/x" after "is still running"; each home left is named in "is still there in ~/x"). `engineIn`'s guard,
`waitFor`, `unfinished`, `dropTrust` and `removeSkills` then do as they do.

**Files:** Modify `cli/src/lib/uninstall/dialPlugin.ts`, `cli/src/lib/uninstall/dialPlugin.spec.ts`,
`cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/command.spec.ts`, `cli/src/lib/uninstall/deps.ts`,
`cli/src/lib/uninstall/deps.spec.ts`.
**Depends on:** 6, 7. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `DialPluginDeps.hold(engine, waitMs): Promise<EngineHold | null>`, asked once an engine, before its first home's
file; `UninstallDeps.runningCommands(): Promise<RunningCommand[]>` (both `engineRuns(env.ADAPTER_DATA_DIR)` in `deps.ts`).

- [ ] **Step 1: red.**
  - 4685's `a command still running past its time` cases, on `{ timedOut, running }` in place of `stillRunning`.
  - Someone else's command of the engine, found by the hold: every home of that engine that a record names (its skill is
    recorded before the plugin is added), or whose file shows something of Harness's, is left and named with the command's fixed
    words; a home with neither gets no problem line (a person who never had a dial). Nothing is run, edited or forgotten in any
    of them; the other engine's homes are done. The same when it is met later, by a call's `busy`: the homes left from
    there on as 4685 has it.
  - Review Focus 2: held in time and then ended within 15 s: the plugin is removed, nothing is said of it; the hold is asked with
    the smaller of 15 s and what is left of the step's 120 s.
  - `unrecorded`, by the hold or by a call: `(record ENOSPC)` in the problem of each home with something to take out, never "is
    still running", and no `running: true`; `--keep-data` no different.
  - `command.ts`: with entries of both engines, one in time and one left, each is on stdout as `` `· ${working(...)}` ``
    (the first sentence alone: Harness is gone by the time one would try again) before the first file of a root is removed (call order asserted), with `--keep-data` too, and whoever
    started it; on Windows a command in the record alone makes the line of what may stay; on macOS and Linux it alone does not
    fail the uninstall. An entry of another kind is not named.
- [ ] **Step 2:** fails. **Step 3:** implement; in the comments of these files
  (`command.ts` `mayStay`, `deps.spec.ts` too) `devices/runToEnd.ts` becomes `lib/engineCommand.ts`. **Step 4:** `npx vitest run
  src/lib/uninstall` passes. Commit.

### Task 12: Gmail, Calendar, Drive, Microsoft 365 (B2)

**Files:** Modify `cli/src/lib/connectors/elsewhere.ts`, `cli/src/lib/connectors/elsewhere.spec.ts`, `cli/src/lib/tied.ts`
(comment: what is tied, and that an engine's own commands are not: `engineCommand.ts`). Delete
`cli/src/lib/connectors/elsewhere.tied.spec.ts`. Create `cli/src/lib/connectors/elsewhere.left.spec.ts`.
**Depends on:** 5. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `Run = (command, args, timeoutMs, engine: Via) => Promise<string>` (the specs' fakes of three parameters still
fit). The default is `engineRunner` (4 MiB, `cwd` the home folder, the same environment, `log: console.warn`), each call
waiting its engine's turn for TURN_WAIT_MS beside the devices' commands; an answer that `notOver` names rejects with
`ConnectorError(its line)`, which `connectVia` and `disconnectVia` pass on; any other with no code 0 rejects as today.

- [ ] **Step 1: red.**
  - `elsewhere.left.spec.ts` (replaces the tied one): the read goes on when the process that started it is killed, gets no
    signal, ends by itself; past 4 MiB it rejects and runs to its end; not on Windows.
  - `connectVia`/`disconnectVia` on busy, left and unrecorded: each line word for word (`stillWorking` with the running command's
    words, over 10 minutes too; `unrecorded` its own), never "could not install its plugin"; at once when the engine's command is
    past its time, after 15 s when it is in time; of Microsoft 365's three, none after the one that was left.
  - A devices' command of Codex in time: the read waits for it and then runs; Claude's read runs beside it.
  - The list: held or left reads as not connected and is logged by kind as now; the read waits its turn; two pages still share
    one.
  - A page read after an add that is busy opens ChatGPT's list.
- [ ] **Step 2:** fails. **Step 3:** implement. **Step 4:** `npx vitest run src/lib/connectors/elsewhere.spec.ts
  src/lib/connectors/elsewhere.left.spec.ts src/lib/connectors/connectors.spec.ts src/services/connectors.spec.ts
  src/lib/tied.spec.ts src/leanEntry.spec.ts src/architecture.spec.ts` passes. Commit.

### Task 13: the swap: one runner, 4685's own gone (B1, B2)

**Files:** Modify `cli/src/devices/claudePlugin.ts`, `cli/src/devices/claudePlugin.spec.ts`, `cli/src/devices/codexPlugin.ts`,
`cli/src/devices/codexPlugin.spec.ts`, `cli/src/devices/claudePlugin.windows.real.spec.ts`, `cli/src/lib/uninstall/deps.ts`,
`cli/src/lib/windows/noWindow.spec.ts` (its `devices/runToEnd.ts` line goes), `cli/src/lib/logBundleFacts.ts` (its comment
names no `claudeRunner` kill), `docs/windows-rules.md` (the runner it names is `cli/src/lib/engineProcess.ts`),
`scripts/ci-plan.py` (4685's `NOT_READS` line for `noWindow.spec.ts` goes: no `devices/` string is left in it). Delete
`cli/src/devices/runToEnd.ts`, `cli/src/lib/uninstall/runToEnd.spec.ts` (its cases that fit are in Tasks 4 and 5).
**Depends on:** 5, 7, 11. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `claudeRunner(bin, env?, platform?, cwd?, engine: EngineName = 'claude', log?): ClaudeRun` =
`engineRunner({ engine, bin, env, platform, cwd, maxBytes: MAX_OUTPUT_BYTES, log })`. `codexRunner` passes `'codex'` and keeps
`bin` beside `hold`. `claudeFound` and `codexFound` (the devices') log by `console.log`; `claudeRun`, `claudeRunIn`,
`codexRunIn` and `claudePointed`/`codexPointed` as the uninstall calls them log nothing. `toEnd` and `stillRunning` go.

- [ ] **Step 1: red.** In `claudePlugin.spec.ts` the four kill cases of `describe('claudeRun')` are replaced: `a call past its
  time is left: named, no signal, its own end`, `a second call, in another home too, is busy at once`, `the other engine's
  runs`, `a claude that ignores TERM is never sent one`. `codexRunIn` the same for `CODEX_HOME`. The Windows shim case goes
  (startEngine's own); a refused batch file is `refused` and leaves no entry. `claudePlugin.windows.real.spec.ts` asserts each
  run's answer and an empty record, not `execFile`'s calls.
- [ ] **Step 2:** fails (a signal is noted). **Step 3:** implement; no import of `node:child_process` is left in either file.
- [ ] **Step 4:** `npx vitest run src/devices/claudePlugin.spec.ts src/devices/codexPlugin.spec.ts src/lib/uninstall
  src/lib/windows/noWindow.spec.ts src/cable/dialSetup.spec.ts src/architecture.spec.ts src/leanEntry.spec.ts` and
  `npm run typecheck` pass; `grep -rn runToEnd src ../docs/windows-rules.md`, and `grep -rnw "stillRunning\|toEnd"
  src/devices/*Plugin*.ts src/lib/uninstall` find nothing; the cross-read scan passes. Commit.

### Task 14: the import rule

**Files:** Create `cli/src/architecture.engineCommands.spec.ts`.
**Depends on:** 12, 13. **Effort:** medium. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: red.** For `devices/claudePlugin.ts`, `devices/codexPlugin.ts`, every source file of `deviceClaude/`,
  `lib/uninstall/dialPlugin.ts`, `lib/connectors/elsewhere.ts`: no static, dynamic, type or `require` import of
  `child_process`, `node:child_process` or `lib/tied` (by resolved path). `lib/engineCommand.ts` and `lib/engineRuns.ts` hold no
  `.kill(` and no `process.kill(` but with signal 0. One list, with a line saying another pull request adds its files. A case
  each on sample text that must be caught. No string in it names a login file or another component's path.
- [ ] **Step 2:** red shown by running the spec against this branch's base in a worktree of its own (`git worktree add` in the
  scratchpad, removed after): it names `claudePlugin.ts` and `elsewhere.ts`. The output goes in the report.
- [ ] **Step 3:** passes here. Commit (a guard: one commit).

### Task 15: end to end on the built CLI

**Files:** Create `cli/e2e/engineLeft.e2e.ts`.
**Depends on:** 9, 10, 11, 13. **Effort:** high. **Brief carries:** the Hard limits, whole.

One `IsolatedDaemon` with a fake dial and the file's own bundle (`e2e/deviceDialSkill.e2e.ts` is the pattern), its own homes,
PATH, data folder and port. A fake codex of the test's own in the daemon's `bin`; the left command is started by the spec
through `engineRunner` (300 ms) on the daemon's data folder, so no 60 s wait is needed.

- [ ] **Step 1: red** (run on the commit before Task 13: the CLI's old runner reads no record, so `enable` starts a second
  command of that engine):
  - `codex status --json` lists it; `codex enable` prints `Codex has been working (plugin add) for 1 minute. Try again in a
    minute.`, exit 1; `codex disable` too, its mark saved; with another `CODEX_HOME` the same;
  - the daemon, with a dial attached, logs `failed · busy` for Codex, and sets Claude Code up (a fake `claude` notes its calls);
    stopped and started again: still listed, still said, the fake codex started no more, the fake claude started by `claude
    enable`;
  - the fake has noted no signal through all of it; let go, it ends by itself, and the next `status` has no `running`;
  - a copy of the same: `harness uninstall --yes` (the machine of `cli.e2e.ts`' uninstall case) names it on stdout and stderr,
    exit 1, takes the rest, and the fake lives on until let go.
- [ ] **Step 2:** `E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/engineLeft.e2e.ts` fails there.
- [ ] **Step 3:** passes on the head. Commit (a test of what the other tasks built: one commit).

### Task 17: the agent ledger's lock is the shared one (landed)

**Files:** Modify `cli/src/agentClient/ledger.ts`, `cli/src/agentClient/ledger.spec.ts`.
**Depends on:** 1. **Effort:** high. **Brief carries:** the Hard limits, whole.

The ledger's own copy of the takeover has the race Task 1 fixed. Red: two writers that find one dead process's lock run one after
the other. Then `takeOver`, `lockText` and `ownerlessStale` go and the write runs in `withFileLockSync`. The wait, the step, the
`LedgerBusyError` and its words, the lock's path, the order of lines and the rotation stay. If anything beyond the lock would
change for agentClient, stop and report (orchestrator's word).

### Task 18: the line, one shape for every caller

**Files:** Modify `cli/src/lib/engineLines.ts`, `cli/src/lib/engineLines.spec.ts`.
**Depends on:** 2 (landed). **Effort:** medium. **Brief carries:** the Hard limits, whole.

**Produces:** `stillWorking(engine: EngineName, of: { words: string; began: number }, now?: number): string`, its one shape.
`working(engine, of, now?)`: that line's first sentence alone, which `stillWorking` starts with (the uninstall's naming line).
`stillBusy` goes. `commandWords`, `howLong`, `notRecorded`, `listed` are untouched (Task 3 is built on them now).

- [ ] **Step 1: red.** For both engines: at 0 ms and at 1 minute `Codex has been working (plugin add) for 1 minute. Try again in a
  minute.`; at 3 minutes `... for 3 minutes. Try again in a minute.`; at 10 minutes `... for 10 minutes. Try again in a minute.`;
  at 10 minutes and 1 ms `... for 10 minutes. If it does not end, restart this computer.`; at 3 hours `... for 3 hours. If it
  does not end, restart this computer.`; with `began` 1 minute ahead (a clock set back) `... for 1 minute. Try again in a
  minute.` The `stillBusy` cases go.
- [ ] **Step 2:** `npx vitest run src/lib/engineLines.spec.ts` fails: the short line is "is still working". Commit the red.
- [ ] **Step 3:** one template, the advice alone by LONG_MS; that constant's comment says so.
- [ ] **Step 4:** it passes; `grep -rn stillBusy src` finds nothing. Commit.

### Task 19: an ended command nobody reaps is ended

**Files:** Modify `cli/src/lib/engineRuns.ts`, `cli/src/lib/engineRuns.spec.ts`.
**Depends on:** 3 (landed). **Effort:** medium. **Brief carries:** the Hard limits, whole.

In a container whose pid 1 reaps nothing, a left command that ended stays in the process table as a zombie, and its engine would stay
busy until the container restarts. Red: on Linux, an entry whose pid's `/proc/<pid>/stat` state is `Z` (or `X`) has ended (the read
injected, so the case runs on every OS); one that cannot be read proves nothing and runs. Then `processRuns` asks it on Linux only,
after `lockOwnerAlive`. `processLiveness.ts` is not changed.

## Verification

Fake engines only, everywhere. No real engine is run: the record, the session, the files and the lines are Harness's own,
and what a real engine alone would show (whether a renewal survives) is the source's reading and the other pull request's
measurement. "Needs the orchestrator's word" if that is wanted: none planned.

1. **Required local checks**, once, on the final head, from a clean tree, before the push:
   - `python3 scripts/local-checks.py --run`, its output pasted into the PR (the files planned here need none by its list; `npm
     run test:core` too if a task touched `src/core/` or `src/services/`, specs included);
   - the cross-read scan, as `ci.yml`'s `cross-read-scan` runs it (docs/validation-and-release.md names no other way; about 20 s;
     this worktree is a full checkout; it reads tracked files, a staged one too). Seen: `Ran 10 tests`, `OK`, none skipped:
     ```sh
     cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -c 'import unittest, test_ci_plan; unittest.main(module="test_ci_plan", argv=["cross-read-scan", "-v", *test_ci_plan.FullCheckoutTests.NAMES])'
     ```
   - `cd cli && npx vitest run src/loginReads.spec.ts` passes: no shipped code names a login file.
2. **PR CI** (automatic, no run started beside it): `cli-typecheck`, `cli-tests`, `cross-read-scan`, `linux-e2e` (Task 15's
   file), `windows-e2e` x64 and arm64 with `lib/windows/engineCommand.windows.real.spec.ts`,
   `devices/claudePlugin.windows.real.spec.ts`, `devices/codexPlugin.spec.ts` and `lib/uninstall/`. That is the Windows
   real-process proof.
3. **The CLI's other end-to-end files that run these commands**, on GitHub by hand, once, on the final head: Actions → CLI end to
   end (`gh workflow run cli-e2e.yml --ref fix/plugin-no-kill`). Expected green: `deviceDialSkill`, `cli`, `deviceHerdr`, the
   connectors' files.
4. **Windows VM, one check** (shared device: needs the orchestrator's go; one VM at a time; signed-out VM, its test account, a
   throwaway root: own `USERPROFILE`, `HARNESS`/`ADAPTER_DATA_DIR`, port, no Task Scheduler entry, restored after). Built CLI from
   the head, a fake `codex.cmd` npm shim over a node script. From a window of the person's session, not SSH: start a command
   that waits; end its starter; restart the daemon; `harness device codex status --json` still names it; let it go; it ended by
   itself. Windows of the three console classes recorded every 40 ms through it: none. Numbers, base and head, 20 starts
   each: a command's start to its first line (median, p95), and the hidden Node's private bytes while the fake waits.
5. **macOS numbers**, this Mac, temporary `HOME` and data folder, a fake engine (a shell script that exits 0): 50 runs of
   `claudeRunner(...)(['--version'])` one after another, base and head: median and p95. No loops beyond those runs.
6. **Linux in Podman** (own small machine): only what CI's Linux job lacks, a daemon that systemd restarts. Ubuntu with
   `systemd --user`, the head's CLI installed in the container, a fake codex, `harness service install`: a left command survives
   `systemctl --user restart` of the unit (`KillMode=process`) and `harness stop`, and is named after. If the container cannot run
   a user systemd, say so and drop it: `engineLeft.e2e.ts` covers the rest. No workflow runs this; none is added.
7. **Needs the user:** nothing.

## Answered (orchestrator)

1. **The uninstall's exit for a command it did not touch:** named on screen before the data folder goes; a line, not a
   problem, on macOS and Linux; exit 1 on Windows, by the line of what may stay.
2. **Stdin:** measured, no difference; nothing is held open (Task 16, dropped).
3. **A one-off command logs nothing:** `harness device ...` and `harness uninstall` say their line. The devices and connectors
   log `left running`, and the devices log its end when they find it. The record is the state to look at.
4. **Task 1 changes a helper `agentClient` uses:** a commit of its own with its red test, named in the pull request.
5. **One command of an engine at a time**, whatever the home; no home is compared, no login file named. One line for every
   caller. The connectors share the engine's turn with the devices; the wait is 15 s.

## Open (the plan is written with (a) of each; they touch Task 11 alone)

1. **The uninstall, with another's command of an engine found before it starts** (a devices' `plugin add`, or only the Connections
   page's `plugin list`, still running after 15 s): (a) every home of that engine is named as left and the uninstall exits 1,
   whatever the home's file says (section 3: "nothing to take out" is not an answer then), also for a person who never had a
   dial; or (b) only a home that a record names or whose file shows something of Harness's, so that person has the line
   alone. (b) loses little: a home is recorded with its skill, before the plugin is added to it.
2. **The uninstall's naming line:** (a) the one line as it is, "Try again in a minute." too, though there is no Harness to try
   again with; or (b) its first sentence alone ("Codex has been working (plugin add) for 3 minutes."), what to do being in
   4685's problem lines.
