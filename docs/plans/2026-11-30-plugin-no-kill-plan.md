# An engine's plugin command is never killed while it may be saving a login: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness and no exit of a Harness process ends a `claude plugin|mcp` or `codex plugin` command; a
hung one is named, bounded and blocks nothing for good.

**Architecture:** Three new files in `cli/src/lib/`. `engineRuns.ts` is the record in the data folder: one command a home,
where starting stops, what still runs. `engineCommand.ts` runs one command on `startEngine`, its output in two private
files, its turn taken from the record. `engineLines.ts` holds the words. Every caller goes through `engineCommand.ts`;
4685's `devices/runToEnd.ts` is deleted.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-11-30-plugin-no-kill-design.md](2026-11-30-plugin-no-kill-design.md). Section numbers below are its.

## Bases

- **B1**: PR 4685 in this branch (`origin/fix/win-uninstall-truth`; its runner and wiring are at `f21d363c30` on local
  branch `worktree-agent-a5310525f134c14f1`, unreviewed, read it with `git show`). Tasks 6-11 need it for their files.
- **B2**: `cli/src/lib/engineProcess.ts` (`startEngine`) in this branch. Tasks 5, 12, 13 need it.
- Tasks 1-4 need neither and start now. Tasks 6-11 are built on fake runs and start at B1: only Task 13 puts the real
  runner under them. A signature that changed as a base landed is taken as it is there.

## Gates

- **G1, before the final review:** the stdin shape waits for a measurement the orchestrator brings: whether `claude plugin
  ...` and `claude mcp list` drop a login's renewal when their stdin ends early, as `claude -p` does (measured, 2.1.332:
  it exits about 2 s after). `lib/engineStdin.ts` is the one place it is in; Task 16 changes that file alone. Nothing else
  waits for it. Measured too: `claude` renews in up to 2 tries of 30 s, longer than the 15 s and 60 s waits. No code
  counts on a wait being longer: past it a command is left, never ended.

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
- `TURN_WAIT_MS = 15_000`, `LEFT_MAX = 4` (per engine and kind), `OUTPUT_MAX_BYTES = 16 * 1024 * 1024`, answers read up to
  1 MiB (devices) and 4 MiB (connectors). A command's own time starts once it runs.
- Copy, exact: "Codex is still working (plugin add). Try again in a minute." · "Codex has been working (plugin add) for 3
  hours. If it does not end, restart this computer." (over 10 minutes) · "Codex is still working. Try again in a minute." ·
  "Codex has been busy for 3 hours. If it does not end, restart this computer." · "Harness could not write its data folder
  (ENOSPC), so it did not run Codex." Claude Code's the same with its name. Reasons counted: `still running`, `busy`,
  `record ENOSPC`.
- Nothing recorded, logged or counted holds a path, an argument, output or an account.
- Comments say why; no emoji; every temporary name the code makes is removed by it.

## Decided here (builder's choices the spec leaves)

- Tally words are the spec's, literally: these three reasons are counted alone (`failed · busy`), with no step before them.
- With 4 left and the caller's own home free, `busy` names the engine's oldest left command.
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
4. A home under two spellings (a link, another case on Windows, one not there yet): one home (Task 3).
5. Two processes find a dead process's lock at the same moment: one takes it over, never both (Task 1).

## File structure

| File | Holds |
|---|---|
| `cli/src/lib/fileLock.ts` | one lock file told stale by its process; moved out of `agentClient/program.ts` |
| `cli/src/lib/engineLines.ts` | a command's fixed words, durations, the five lines |
| `cli/src/lib/engineRuns.ts` | the record: turns, what runs, what is left, its output files |
| `cli/src/lib/engineStdin.ts` | what every command's stdin is |
| `cli/src/lib/engineCommand.ts` | run: one command, its answer; the minute look |
| `cli/src/testing/engineRunRecord.ts`, `fakeEngineProgram.ts` | a record entry of this test's; a fake engine that notes its signals and its end |

---

### Task 1: one file lock, reaped by one contender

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

- [ ] **Step 1: red.** `fileLock.spec.ts`, two lock bodies in two real Node processes (tsx loader, as
  `runToEnd.spec.ts` starts one) and in one:
  - `runs one body at a time, in one process and across two`: a log of `in`/`out` lines alternates over 20 bodies each.
  - `a lock whose process is gone is taken over, by one contender only`: a lock naming a dead pid; a first contender paused
    (by a hook on its re-read) between reading it and removing it, a second that finds it: the log still alternates.
  - `a live owner's lock is waited for, then FileLockBusy`; `an owner line cut short counts as no one once 1 s old`.
  - `a live pid that reused() says is another process is taken over; one it says is not is not`.
  - `a body that throws releases the lock`; `a release never removes another owner's lock`.
- [ ] **Step 2:** `npx vitest run src/lib/fileLock.spec.ts` fails: no such module.
- [ ] **Step 3:** Move `tryLock`, `takeOver`, `lockOwner` out of `program.ts`. The owner line gains `since` and a token;
  release compares it before removing. Reaping is guarded: a contender first creates `<lock>.reap` (`wx`, its own owner
  line), re-reads the lock under it, removes the lock only if unchanged, then removes the guard; a guard whose process is
  gone is removed. `program.ts` keeps its API and maps `FileLockBusy` to its two `BUSY` errors, words unchanged.
- [ ] **Step 4:** `npx vitest run src/lib/fileLock.spec.ts src/agentClient/program.spec.ts` passes. Commit.

### Task 2: the words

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

- [ ] **Step 1: red.** Each copy line of Global Constraints word for word, for both engines, at 10 minutes (the short line)
  and at 10 minutes and 1 ms (the long one). `commandWords`: `['plugin','add','harness-device@openharness','--json']` is
  `plugin add`; `['plugin','marketplace','add','/Users/x']` is `plugin marketplace add`; `['plugin','marketplace','remove',
  'openharness']` is `plugin marketplace remove`; `['mcp','list']`, `['--version']` are themselves; anything else is
  `command`. `howLong`: `1 minute` up to `59 minutes`, then `1 hour` up to `47 hours`, then `2 days` (rounded down, at least 1
  minute).
- [ ] **Step 2:** fails: no such module. **Step 3:** implement; words come from a fixed list of verbs, never from an
  argument. **Step 4:** passes. Commit.

### Task 3: the record

**Files:** Create `cli/src/lib/engineRuns.ts`, `cli/src/lib/engineRuns.spec.ts`, `cli/src/testing/engineRunRecord.ts`.
Modify `cli/src/lib/stateWrites.guard.spec.ts` (one line).
**Depends on:** 1, 2. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Consumes:** `withFileLock`; `atomicWriteFileAsync`, `requireState`, `StateFileUnreadable` (`secureState.ts`);
`lockOwnerAlive`, `processStartMarker`, `processExists` (`processLiveness.ts`); `processRows`, `startedNoLaterThan`.

**Produces:**
```ts
/** A 'command' holds its home. A reader is counted under its own kind, holds no home, and blocks no command. */
export type EngineRunKind = 'command' | 'read'
export interface RunningCommand { engine: EngineName; home: string | null; words: string; pid: number | null; began: number; left: boolean }
export type EngineHold = { busy: RunningCommand } | { unrecorded: string }
export interface EngineRunAsk { kind: EngineRunKind; engine: EngineName; home: string | null; words: string; timeMs: number; waitMs: number }
export interface EngineRuns {
  /** [start] runs under the lock, after the entry is written; what it throws is thrown, the entry gone. */
  start<T extends { pid: number | null }>(ask: EngineRunAsk, start: (id: string) => T): Promise<{ id: string; began: number; run: T } | EngineHold>
  /** The command ended: its entry and output files go; whether its output had been emptied. Makes nothing in a folder that is gone. */
  ended(id: string): Promise<{ emptied: boolean }>
  /** Waits for a turn in [home] as start does, and starts nothing. null: free. */
  hold(engine: EngineName, home: string, waitMs: number): Promise<EngineHold | null>
  /** What runs, of 'command' kind, oldest first; none when the record cannot be read. Writes nothing. */
  running(engine?: EngineName): Promise<RunningCommand[]>
  /** Takes out what ended, empties what a left command wrote past OUTPUT_MAX_BYTES; how many are left. */
  look(): Promise<number>
}
export function engineRuns(dataDir: string, log?: (line: string) => void, deps?: Partial<EngineRunsDeps>): EngineRuns
/** A hash of [home]'s real path and of the real path of each file in SHARED that is there. Two homes are one when any key is
 *  in both lists. No file is opened. */
export function homeKeys(home: string): string[]
export function outputFolder(id: string): string
// testing/engineRunRecord.ts: an entry that reads as running, its pid this test's own process
export function recordRunning(dataDir: string, of: { engine: EngineName; home: string; words: string; minutes?: number; inTime?: boolean; kind?: EngineRunKind }): () => void
```
`EngineRunsDeps`: `now`, `sleep`, and `runs(pid, start, by)`: off Windows `lockOwnerAlive`; on Windows a pid that exists and
whose row in the process table started no later than `by` + 2 s (a table that cannot be read proves nothing: it runs). An
entry: `{ id, kind, engine, keys, words, pid, start, by, byStart, began, until, emptied? }` in `engine-runs.json`, lock
`engine-runs.lock`, both in the data folder; entries of a kind this version does not know are kept as they are and neither
block nor count.

`start` does what `look` does, once. Its order, per look: read; ask `runs()` for entries **before** the lock; under the lock read again, take out the
entries found dead (a pid with no process, or an entry with no pid whose starter is gone), decide (4 left of this engine and
kind: busy; a `command` in this home past its time, or whose wait is used up: busy; in time: release, `sleep(250)`, look
again), write the entry, call `start(id)`, write its pid, start and `began`, release. A start with `pid: null` leaves no
entry. A second write that fails leaves the entry with no pid: it counts while its starter lives.

- [ ] **Step 1: red.** With a fake clock and fake `runs()` unless said:
  - `two processes, one home, never two at once` (two real Node processes, a fake program of 50 ms, 5 each: its log alternates);
  - `two homes run at once`; `two homes that share auth.json, .credentials.json, plugins, settings.json or config.toml
    by a link are one home (each file its own case), for claude and codex`; `a home under a link, another case (win32) or not there yet is one home`;
  - `waits up to 15 s for one in time, then busy with its words` and `starts as soon as it has ended`;
  - `one past its time answers busy at once`, also after 3 days; `one whose starter is gone and whose time is not up is waited for`;
  - `4 left for codex: none of codex starts, in a home that is free too; claude's start`, then the same from a new
    `engineRuns` on the same folder (a restarted daemon): still in `running()`, still busy, oldest named;
  - `readers: 4 left of kind read block no command, a command blocks no reader, a reader holds no home, an unknown kind stays`;
  - `an entry whose process is gone leaves at the next call with its output folder`; `a reused pid leaves` (off Windows by its
    start; as win32 by its row; a table that cannot be read keeps it);
  - `the lock's holder killed under it (a real process): the next start goes on`;
  - `unrecorded, start not called`: a data folder with no write permission (skipped as root), a record that cannot be read
    (EACCES), a lock held 5 s (`EBUSY`), a write that fails ENOSPC (faked);
  - `a start that throws leaves no entry and throws on`; `pid null leaves no entry`;
  - `look: 16 MiB and 1 byte by a left command is emptied, logged once, emptied saved before the file is cut; in time: kept; a link at its path is not followed`;
  - `ended after the data folder is gone makes no file and no folder`;
  - `a left command found ended is logged once: [engine] codex plugin add ended after 12 minutes · pid 123`;
  - `the file is 0600 and holds no path, argument or output` (asserted on its whole text).
- [ ] **Step 2:** fails: no such module. **Step 3:** implement, and list `lib/engineRuns.ts` in the guard's `STATE_MODULES`.
- [ ] **Step 4:** `npx vitest run src/lib/engineRuns.spec.ts src/lib/stateWrites.guard.spec.ts` passes. Commit.

### Task 4: run

**Files:** Create `cli/src/lib/engineCommand.ts`, `cli/src/lib/engineCommand.spec.ts`, `cli/src/lib/engineStdin.ts`,
`cli/src/lib/engineStdin.spec.ts`, `cli/src/testing/fakeEngineProgram.ts`.
**Depends on:** 2, 3. **Effort:** xhigh. **Brief carries:** the Hard limits, whole.

**Produces:**
```ts
export interface EngineAnswer { code: number | null; stdout: string; stderr: string; refused?: true; timedOut?: true
  busy?: true; running?: RunningCommand; unrecorded?: string }
export interface EngineRun {
  (args: string[], timeMs: number, waitMs?: number): Promise<EngineAnswer>
  /** Waits for this home's turn, starts nothing (EngineRuns.hold). None: a test's run that records nothing. */
  readonly hold?: (waitMs?: number) => Promise<EngineHold | null>
}
export type StartEngine = (o: { file: string; args: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  stdin: 'ignore' | 'pipe' | number; stdout: number; stderr: number }) => { child: ChildProcess; pid: number | null; ended: Promise<number | null> }
export interface EngineRunnerOptions { engine: EngineName; bin: string; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  maxBytes: number; dataDir?: string; log?: (line: string) => void }   // dataDir: env.ADAPTER_DATA_DIR; log: none
export function engineRunner(options: EngineRunnerOptions, deps: { start: StartEngine; runs?: EngineRuns }): EngineRun
export function engineHome(engine: EngineName, env: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string
/** Why a call is not over or was not recorded, and its whole line; null for any other answer. */
export function notOver(engine: EngineName, answer: EngineAnswer): { reason: string; line: string } | null
export function heldAs(hold: EngineHold): Pick<EngineAnswer, 'code' | 'stdout' | 'stderr' | 'busy' | 'running' | 'unrecorded'>
/** One look at the record now; while a command is left, one each minute (unref'd), in this process. */
export function watchLeftCommands(dataDir: string, log: (line: string) => void): Promise<void>
// engineStdin.ts: every command's stdin, here alone (gate G1): run starts each command through it
export function startWithStdin(start: StartEngine, options: Omit<Parameters<StartEngine>[0], 'stdin'>): ReturnType<StartEngine>
// testing/fakeEngineProgram.ts (the fake of 4685's runToEnd.spec.ts, its modes `wait`, `flood`, answer; only a mode `stdin` reads stdin)
export function fakeEngineProgram(dir: string): { bin: string; go(): void; pid(): Promise<number>; signals(): string | null; ended(): Promise<string>; cleanup(): Promise<void> }
```
`engineHome`: `CLAUDE_CONFIG_DIR` or `~/.claude`, `CODEX_HOME` or `~/.codex`, read from the child's own environment (any
case on win32), so no caller can name another home than the command's. Output: folder 0700, two files 0600 opened `ax+`, made
inside `start(id)`; the caller's fds are closed once it has its answer. The child is unref'd; the timer holds the process.
At its time: answer `{ timedOut, running }`, one log line `[engine] codex plugin add left running after 60 s · pid 123`, a
look, the minute look; its end is still heard while this process lives (`runs.ended`). Nothing in the file sends a signal.
`startWithStdin` is `start({ ...options, stdin: 'ignore' })` for now.

- [ ] **Step 1: red.** `start` is a stand-in in the spec (a plain `spawn` in a session of its own); fake programs only:
  - `one that ends in time answers code, stdout and stderr; its entry and files are gone`;
  - `engineStdin.spec.ts`: `its stdin is at its end from the start`;
  - `output past maxBytes is no code, its end is its own`; `env and cwd reach it`;
  - `past its time: timedOut and running, home busy at once to the next call, it gets no signal, ends by itself, its entry and files then go`;
  - `the process that left it exits while it runs` (a real Node process, `process.exitCode` only);
  - `busy and unrecorded start nothing` (start not called) and carry words, pid and began, or the code; `waitMs 0 never sleeps`;
  - `the time starts once it runs, not while it waits`;
  - `refused` for `WindowsProgramRefused`; `ENOENT thrown, and ended = null, are no answer`: no entry, no file left;
  - `woken from sleep (Review Focus 1): emptied by another EngineRuns before the timer, it ends 0: no code`;
  - `a left command past 16 MiB is emptied at the leaving, and at the minute look (fake timers), not once none is left`;
  - `the log line word for word; no log given, nothing is written to stdout or stderr`;
  - `notOver` for each of the three and for `{ code: null, timedOut: true }` alone (null).
- [ ] **Step 2:** fails: no such module. **Step 3:** implement. **Step 4:** `npx vitest run src/lib/engineCommand.spec.ts
  src/lib/engineStdin.spec.ts` passes, and leaves no process and no `harness-engine-*` folder. Commit.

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
  - `a restarted daemon`: a starter in a child of a parent that is ended by SIGKILL, then a new process: listed, busy;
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
    `claudeDisable`, `claudeHomeEnable`, `claudeHomeDisable`, `claudeMarketplaceRemove`: the failure's line and reason, and
    **no call after it** (the fake's calls end there). Named cases: `--version` so (a failure at step `launcher`, not "2.1.287 or
    later is needed"); the marketplace list so (no add); an install left (no marketplace update, no second install).
  - `failureWords`: `busy`, `still running`, `record ENOSPC`; a plain timeout is still `list · timeout`.
  - Status: with a command in its own home (`seen.running` holds a key of it) nothing is run, `installed`/`enabled` from
    the settings (`on`; turned off is installed, not enabled), `claudeVersion: null`; with one elsewhere it is asked, each call
    with `waitMs` 0; a call left or busy there ends it with `running` and no further call. `running` is left out when empty,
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
  - A held home: `codexSetUp`, `codexUpdate`, `codexRemove` (with the plugin absent from its file, and present) and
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
    Orca homes of the same pass are still tried; a busy Orca home waits its own hour and the next one is tried.
  - An install left, then `disable`: nothing at the passes of its hour; after it, still running: `failed · busy`, owed still;
    ended: uninstalled, owed no more.
  - An install left, then ended and found set up at the next pass while wanted: nothing is owed, so a later `disable` and a
    plugin the person then installs by hand stays.
- [ ] **Step 2:** fails. **Step 3:** `undoOwed` set on `left`, cleared on a done setup. **Step 4:** `npx vitest run
  src/cable/dialPluginSetup.spec.ts` passes. Commit.

### Task 9: Codex's setup, and the devices' look (B1)

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts`, `cli/src/cable/dialCodexPluginSetup.spec.ts`,
`cli/src/cable/dialSetup.ts`, `cli/src/cable/dialSetup.spec.ts`, `cli/AGENTS.md` (the devices row: each call is waited for up
to 60 s and never ended, one a home at a time, the two reasons and `record <code>`, the minute look).
**Depends on:** 7. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `DialCodexPluginSetupDeps.held(home: string): Promise<boolean>` (`engineRuns(dataDir).hold('codex', home, 0)` in
`dialSetup.ts`). `dialSetup`'s `started()` calls `watchLeftCommands(deps.dataDir, deps.log)`, never awaited, its failure its
own.

- [ ] **Step 1: red.**
  - A left `plugin add` is owed; after its hour, wanted again **and still held**: still owed (a later `disable` takes it out
    once it ended); wanted and not held: owed no more.
  - The re-check of a held home whose stat changed writes no trust record and says nothing; the next pass after it ends does.
  - `busy`, `still running`, `record ENOSPC` are counted alone; the next home is tried.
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
    stderr, the line alone (no reason in parentheses), exit 1; `disable` saved its mark first; the skill is written or removed
    as now; an Orca home keeps its own line, and the default home's line from an Orca terminal too.
  - `codex disable` in a held home whose file has nothing of Harness's: the line, exit 1, the next home still done.
  - `claude status --json` and `codex status --json`: `running` with words, pid and minutes; left out when none; the other
    engine's not in it; Claude Code is not asked with one in its own home; the status returns with a home held in time (no wait).
- [ ] **Step 2:** fails. **Step 3:** `deps.err(failure.whole ? failure.error : ...)`; the status reads
  `engineRuns(deps.dataDir).running(engine)` first; `codexPluginOff` asks `hold` before a home's file. `cli.ts` does not change.
- [ ] **Step 4:** `npx vitest run src/deviceClaude/command.spec.ts` passes. Commit.

### Task 11: the uninstall (B1)

4685's `WRITTEN`, `writtenIn`, `runningIn` and `Step.running` (78a40a8412) become the record's answer: `homeKeys` is the one
place that list is in, with `.credentials.json` added. What they guard (no later command, no file edited, the skill kept in a
busy home) stays, and so do its tests.

**Files:** Modify `cli/src/lib/uninstall/dialPlugin.ts`, `cli/src/lib/uninstall/dialPlugin.spec.ts`,
`cli/src/lib/uninstall/command.ts`, `cli/src/lib/uninstall/command.spec.ts`, `cli/src/lib/uninstall/deps.ts`,
`cli/src/lib/uninstall/deps.spec.ts`.
**Depends on:** 6, 7. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `DialPluginDeps.hold(engine, home, waitMs): Promise<EngineHold | null>`; `UninstallDeps.runningCommands():
Promise<RunningCommand[]>` (both `engineRuns(env.ADAPTER_DATA_DIR)` in `deps.ts`).

- [ ] **Step 1: red.**
  - 4685's `a command still running past its time` cases, on `{ timedOut, running }` in place of `stillRunning`.
  - A home held by someone else's command: named by its fixed words (`` `codex plugin add` is still running ``), before its file
    is read: nothing run, edited, read back or forgotten there, whatever its file says; a home with nothing of Harness's too.
  - Review Focus 2: held in time and then ended within 15 s: the plugin is removed, nothing is said of it; not asked to wait
    once the step's 120 s are up.
  - `unrecorded`: `(record ENOSPC)` in the problem, and `--keep-data` no different.
  - `command.ts`: each recorded command on stdout, ``· `codex plugin add` is still running (process 123, for 12 minutes)``, before
    the first file is removed (call order asserted), with `--keep-data` too; on Windows a command in the record alone makes
    the line of what may stay; on macOS and Linux it alone does not fail the uninstall (open question 1).
- [ ] **Step 2:** fails. **Step 3:** implement; `Step.running` is filled from `answer.running` and `hold`; the headers'
  `devices/runToEnd.ts` becomes `lib/engineCommand.ts`. **Step 4:** `npx vitest run src/lib/uninstall` passes. Commit.

### Task 12: Gmail, Calendar, Drive, Microsoft 365 (B2)

**Files:** Modify `cli/src/lib/connectors/elsewhere.ts`, `cli/src/lib/connectors/elsewhere.spec.ts`, `cli/src/lib/tied.ts`
(comment: what is tied, and that an engine's own commands are not: `engineCommand.ts`). Delete
`cli/src/lib/connectors/elsewhere.tied.spec.ts`. Create `cli/src/lib/connectors/elsewhere.left.spec.ts`.
**Depends on:** 5. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `Run = (command, args, timeoutMs, waitMs?) => Promise<string>`. The default is `engineRunner` (4 MiB, `cwd` the
home folder, the same environment, `log: console.warn`); an answer that `notOver` names rejects with
`ConnectorError(stillBusy | notRecorded)`, any other with no code 0 rejects as today.

- [ ] **Step 1: red.**
  - `elsewhere.left.spec.ts` (replaces the tied one): the read goes on when the process that started it is killed, gets no
    signal, ends by itself; past 4 MiB it rejects and runs to its end; not on Windows.
  - `connectVia`/`disconnectVia` on busy, left and unrecorded: each line word for word, never "could not install its plugin";
    asked with `waitMs` 0; of Microsoft 365's three, none after the one that was left.
  - The list: held or left reads as not connected and is logged by kind as now; the read waits its turn; two pages still share one.
  - A page read after an add that is busy opens ChatGPT's list.
- [ ] **Step 2:** fails. **Step 3:** implement. **Step 4:** `npx vitest run src/lib/connectors/elsewhere.spec.ts
  src/lib/connectors/elsewhere.left.spec.ts src/lib/connectors/connectors.spec.ts src/services/connectors.spec.ts
  src/lib/tied.spec.ts src/leanEntry.spec.ts src/architecture.spec.ts` passes. Commit.

### Task 13: the swap: one runner, 4685's own gone (B1, B2)

**Files:** Modify `cli/src/devices/claudePlugin.ts`, `cli/src/devices/claudePlugin.spec.ts`, `cli/src/devices/codexPlugin.ts`,
`cli/src/devices/codexPlugin.spec.ts`, `cli/src/devices/claudePlugin.windows.real.spec.ts`, `cli/src/lib/uninstall/deps.ts`,
`cli/src/lib/windows/noWindow.spec.ts` (its `devices/runToEnd.ts` line goes), `cli/src/lib/logBundleFacts.ts` (its comment
names no `claudeRunner` kill). Delete `cli/src/devices/runToEnd.ts`, `cli/src/lib/uninstall/runToEnd.spec.ts` (its cases that
fit are in Tasks 4 and 5).
**Depends on:** 5, 7, 11. **Effort:** high. **Brief carries:** the Hard limits, whole.

**Produces:** `claudeRunner(bin, env?, platform?, cwd?, engine: EngineName = 'claude', log?): ClaudeRun` =
`engineRunner({ engine, bin, env, platform, cwd, maxBytes: MAX_OUTPUT_BYTES, log })`. `codexRunner` passes `'codex'` and keeps
`bin` beside `hold`. `claudeFound` and `codexFound` (the devices') log by `console.log`; `claudeRun`, `claudeRunIn`,
`codexRunIn` and `claudePointed`/`codexPointed` as the uninstall calls them log nothing. `toEnd` and `stillRunning` go.

- [ ] **Step 1: red.** In `claudePlugin.spec.ts` the four kill cases of `describe('claudeRun')` are replaced: `a call past its
  time is left: named, no signal, its own end`, `a second call in that home is busy at once`, `another home's runs`, `a claude
  that ignores TERM is never sent one`. `codexRunIn` the same for `CODEX_HOME`. The Windows shim case goes (startEngine's
  own); a refused batch file is `refused` and leaves no entry. `claudePlugin.windows.real.spec.ts` asserts each run's
  answer and an empty record, not `execFile`'s calls.
- [ ] **Step 2:** fails (a signal is noted). **Step 3:** implement; no import of `node:child_process` is left in either file.
- [ ] **Step 4:** `npx vitest run src/devices/claudePlugin.spec.ts src/devices/codexPlugin.spec.ts src/lib/uninstall
  src/lib/windows/noWindow.spec.ts src/cable/dialSetup.spec.ts src/architecture.spec.ts src/leanEntry.spec.ts` and
  `npm run typecheck` pass; `grep -rn "runToEnd\|stillRunning\|toEnd" src` finds nothing. Commit.

### Task 14: the import rule

**Files:** Create `cli/src/architecture.engineCommands.spec.ts`.
**Depends on:** 12, 13. **Effort:** medium. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: red.** For `devices/claudePlugin.ts`, `devices/codexPlugin.ts`, every source file of `deviceClaude/`,
  `lib/uninstall/dialPlugin.ts`, `lib/connectors/elsewhere.ts`: no static, dynamic, type or `require` import of
  `child_process`, `node:child_process` or `lib/tied` (by resolved path). `lib/engineCommand.ts` and `lib/engineRuns.ts` hold no
  `.kill(` and no `process.kill(` but with signal 0. One list, with a line saying another pull request adds its files. A case
  each on sample text that must be caught.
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
  command in that home):
  - `codex status --json` lists it; `codex enable` prints the one line, exit 1; `codex disable` too, its mark saved;
  - the daemon, with a dial attached, logs `failed · busy` for that home; stopped and started again: still listed, still busy;
  - the fake has noted no signal through all of it; let go, it ends by itself, and the next `status` has no `running`;
  - a copy of the same: `harness uninstall --yes` (the machine of `cli.e2e.ts`' uninstall case) names it on stdout and stderr, exit
    1, takes the rest, and the fake lives on until let go.
- [ ] **Step 2:** `E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/engineLeft.e2e.ts` fails there.
- [ ] **Step 3:** passes on the head. Commit (a test of what the other tasks built: one commit).

### Task 16: the stdin shape (gate G1)

**Files:** Modify `cli/src/lib/engineStdin.ts`, `cli/src/lib/engineStdin.spec.ts`.
**Depends on:** 5, G1. **Effort:** high. **Brief carries:** the Hard limits, whole, and the measurement's answer.

- [ ] **If an early end of stdin loses nothing:** the file's comment says what was measured (one commit, no behavior
  changes). Stop here.
- [ ] **Else, step 1: red.** A fake that notes when its stdin ends: `its stdin does not end while it runs`, also **after its
  starter was SIGKILLed**, and as win32. A pipe the starter holds ends with the starter, so it is not that shape: the end
  has to be held by the command's own side (open question 2).
- [ ] **Step 2:** fails. **Step 3:** that shape in `startWithStdin` alone. **Step 4:** `npx vitest run
  src/lib/engineStdin.spec.ts src/lib/engineCommand.real.spec.ts` passes. Commit.

---

### Task 17: the agent ledger's lock is the shared one

**Files:** Modify `cli/src/agentClient/ledger.ts`, `cli/src/agentClient/ledger.spec.ts`.
**Depends on:** 1. **Effort:** high. **Brief carries:** the Hard limits, whole.

The ledger's own copy of the takeover has the race Task 1 fixed. Red: two writers that find one dead process's lock run one after
the other. Then `takeOver`, `lockText` and `ownerlessStale` go and the write runs in `withFileLockSync`. The wait, the step, the
`LedgerBusyError` and its words, the lock's path, the order of lines and the rotation stay. If anything beyond the lock would
change for agentClient, stop and report (orchestrator's word).

## Verification

Fake engines only, everywhere. No real engine is run: the record, the session, the files and the lines are Harness's own,
and what a real engine alone would show (whether a renewal survives) is the source's reading and gate G1's measurement.
"Needs the orchestrator's word" if that is wanted: none planned.

1. **Required local checks**, once, on the final head, from a clean tree: `python3 scripts/local-checks.py --run`, output pasted
   into the PR before the push (the files planned here need none by its list; `npm run test:core` too if a task touched
   `src/core/` or `src/services/`, specs included).
2. **PR CI** (automatic, no run started beside it): `cli-typecheck`, `cli-tests`, `linux-e2e` (Task 15's file), `windows-e2e` x64
   and arm64 with `lib/windows/engineCommand.windows.real.spec.ts`, `devices/claudePlugin.windows.real.spec.ts`,
   `devices/codexPlugin.spec.ts` and `lib/uninstall/`. That is the Windows real-process proof.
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

## Answered (orchestrator, with the go)

1. **The uninstall's exit for a command it did not touch:** named on screen before the data folder goes; a line, not a
   problem, on macOS and Linux; exit 1 on Windows, by the line of what may stay.
2. **If G1 says stdin must stay open:** decided then. A FIFO the command's own side holds (the hidden Node on Windows), never a
   pipe the starter holds. Not built until the measurement asks for it.
3. **A one-off command logs nothing:** `harness device ...` and `harness uninstall` say their line. The devices and connectors
   log `left running`, and the devices log its end when they find it. The record is the state to look at.
4. **Task 1 changes a helper `agentClient` uses:** a commit of its own with its red test, named in the pull request.
