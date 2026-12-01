# `codex queue` and Claude Code's sign-in are not ended while they may be renewing: implementation plan (2b-2)

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness ends the `codex queue` that takes the dial's words, nor a Claude Code sign-in that is under 60 s old or
being taken when another is started; what a person is told does not change, and each that stays is bounded.

**Architecture:** `cli/src/cable/hosts/codexQueue.ts` starts Codex with `startEngine` (`cli/src/lib/engineProcess.ts`, #4689) and holds a
thread until its process has ended. `cli/src/lib/engineSignIn.ts` keeps a replaced sign-in beside the new one until it may be ended.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-12-01-engine-rest-kill-design.md](2026-12-01-engine-rest-kill-design.md), "2b-2", beside this file in `docs/plans/`; this
plan is the branch's first commit. The branch starts from `main` once #4698 (2b-1) is merged. The code was read on a721599579 (#4698's
head). First read `git diff a721599579 origin/main -- cli/src/cable/hosts cli/src/lib/engineSignIn.ts cli/src/lib/engineSignIn.spec.ts
cli/src/lib/engineProcess.ts cli/src/lib/sleepAware.ts cli/src/services/devices.ts cli/src/services/engineProbe.ts
cli/e2e/harness/fakeEngine.mjs cli/vitest.setup.ts docs/windows-rules.md`.

## Global Constraints

- **Hard limits, whole in every brief:**
  - Public text (spec, plan, commits, comments, pull request): plain; no figure of a login being lost, nothing about what either vendor
    does of its own with a renewal it gave up; only the spec's own sentences, with "no real login has been seen lost by any of this".
  - Never run codex or claude, anywhere. Never open `~/.codex`, `~/.claude`, `~/.harness`, a keychain, or anything under Orca's
    `claude-profiles` folders (a skill's files there too). Never read a session log or transcript of any profile.
  - Every write is inside the agent's own scratch folder or worktree (nothing at the scratchpad's top, not even an empty file); every path
    in a command is a variable checked not empty before use (`: "${X:?}"`), or a literal path inside those; look before removing anything,
    in a separate step.
  - A guard that refuses a command for its FORM: plain commands instead, or Read/Edit/Write in the own worktree, and report it. Refused
    for what it would DO: stop and report. A refused command is never put in a script and run, not even a part, not even one that only
    reads its own results.
  - NOTHING that starts an engine, a daemon or a runner runs under the person's real HOME. Before ANY spec that starts an engine runs,
    drafts too: CLAUDE_PATH and CODEX_PATH empty before its imports and a search path of its own folder alone. No string in code or tests
    names a login file or its fields. No fixed sleeps, no CPU-hog or waiting loops, no mutation loops. A test leaves no process. No full
    suites locally, no end-to-end file on the Mac.
- `codexQueue.spec.ts`, `engineSignIn.spec.ts` and every spec this plan adds begin with `vi.hoisted(() => { process.env.HARNESS_ENV_FILE =
  process.env.DOTENV_CONFIG_PATH = process.env.CLAUDE_PATH = process.env.CODEX_PATH = '' })`, and those that start a process stub `PATH`
  with the case's own folder in `beforeEach`, in the red commit too. A fake names its own programs by absolute path (`/bin/cat`).
- A fake ends by itself after 60 s; one still there is ended by the spec by its exact pid, never one that noted its end.
- Product files: `cli/src/cable/hosts/codexQueue.ts`, `cli/src/lib/engineSignIn.ts`. Not changed: `observed.ts`, `appWake.ts`,
  `codexAppSource.ts`, `devices.ts`, `devices.spec.ts`, `engineProbe.ts`, `engineProcess.ts`, `sleepAware.ts`, `tied.ts`, anything in
  `mobile/`, `cli/e2e/`. Core untouched: `src/architecture.coreFiles.txt` has no diff.
- The numbers, exact, constants and no setting. Queue: 10 s to the caller; *left* 60 s after its start; with 4 left every send is `busy`.
  Sign-in: 60 s of age, 5 minutes beside, 1 beside, 15 minutes as today (and 5 more for one being taken). The queue's 10 s and the 15 minutes are plain timers,
  as today; the 60 s and the 5 minutes are awake time (`awakeTimeout`, ticks of 1 s).
- Log lines, exact, each once: `[device] codex queue left running · pid N`, then `[device] codex queue ended · pid N`. No thread, words,
  path or output.
- macOS, Linux and Windows; the pull request names all three. `cd cli && npm ci` once in each worktree. Comments say why, in plain
  sentences. Docs in English.

## Decided here (builder's choices the spec leaves)

**The queue**

- **One more end of a run.** At the deadline `run` answers the process itself, so `send` knows when it is gone; every fake that answers a
  code, `'not-started'` or `'unknown'` (`devices.spec.ts`, the dial evals) stays as it is.
- **Who holds the bound:** `createCodexQueue`, so a daemon has one set: `services/devices.ts` makes it once, in the devices process (on
  Windows in the core's), and the wake of a ChatGPT thread shares it. In memory: a restart forgets it, and a word after it can start a
  second `codex queue` for a thread whose first still runs. Kept as a limit. Before its 60 s a process is not counted, so it is one a
  thread and at most 4 left.
- **`can()` does not change:** it says a Codex is there, also with 4 left. False, `observed.ts` would take the words to a terminal, ahead
  of those still being queued.
- **What `busy` says today, and goes on saying:** `<name> has not taken your last words yet.` (`observed.ts`, `appWake.ts`), counted
  `pending`, nothing typed. With 4 left a thread that has none of them is told so too. `timeout` says `<name> did not answer.`, counted
  `codex-timeout` and `queue timeout`. No path from either says "not sent" (read: `observed.ts`, `appWake.ts`, `cableSession.ts`, which
  sends the sentence on as it is).
- **A notice's card:** neither answer closes one. As its words start a turn, also late, the agent's other card goes and its waiting ones
  stay, as today (`devices.ts`, `notices.prompted`). That late turn reads as the person's own prompt, as today after a timeout.
- **What counts as not started,** the only ends that let the words be typed elsewhere besides an exit code: `startEngine` threw (nothing
  there, a `#!` program that is gone, a batch file Harness does not start, an argument `spawn` refuses), or it has no pid (out of fds, out
  of processes). It throws nothing once something runs. With a pid and no code it is `unknown`: a signal, or on Windows the runner's 213,
  which says both "it could not start" and "it ended so". An engine's own 213 on Windows is `unknown` too.
- **Windows' look.** `binary()` and `appBinary()` give a full path, which `startEngine` takes as it is (`windowsFile`: an `.exe` has no
  other candidates, an npm `.cmd` goes through `windowsProgram` as today). `isProgram` does not ask whether it is a file, so an alias's
  path is started; the Store package's `codex.exe` is a plain file in a folder no one may list, opened by its path (the VM, 2026-11-20).
  `PATH` is the one `parentEnv()` writes, also beside Windows' own `Path` (`given`). The outer command line is the longer of the two, so
  words too long fail before anything runs, as today.
- **Windows' small Node** costs 85 to 122 ms before a word is queued, inside the 10 s, which go on counting from the send: it is about 1 %
  of them. Meanwhile the dial is told nothing, as today: it waits for `voice.transcript` or `voice.error`, which the CLI does not bound. Its firmware
  is not in this repository.
- **execFile's 1 MiB bound goes with the output:** nothing is read, so nothing is too much. Input `'ignore'`: at its end at once, as today.
- **Codex's end is its exit** (`ended`), not its output's close. Left is counted from the 10 s: 50 s more of awake time.

**The sign-in**

- **Two kinds of job:** the one current, and those beside, by their operation id. `read` looks for its id in both, so a phone goes on
  reading, and handing its redirect or code to, the sign-in it started: `look`, `callback` and `code` reach that job, whose own page names
  its own port, and no redirect goes to a port of another. Today a read under a replaced id stops the new sign-in and starts another;
  with that kept, two phones would start one a second beside each other.
- **Its end needs no watch of `checking`:** a sign-in being taken stays so until its process ends. So one beside is ended at its 60 s unless
  it is being taken, and at the latest 5 minutes after it was replaced. One that ends by itself records the first-run screens as today
  (`finishFirstRun` only adds, so twice is once), and its id goes on answering (`done`, and the folder's trust) until its 5 minutes.
- **The page and `browser` files** are in a folder of each login's own; `done()` removes that one, at its process's end, or as it is ended.
- **The 15 minutes** are each job's own. One beside has the 5 minutes instead. A Claude Code being taken at its 15 minutes has 5 more.
- **1 beside,** so two in all. A second replacement drops the one beside when it has ended; else the new sign-in is not started and the phone
  is told `{ error: 'SIGN_IN_BUSY', detail: 'Too many sign-ins. Try again in a minute.' }`, which today's app shows as it is.
- **`codex login` exactly as today,** current or replaced, taken or not; replaced by one, a young Claude Code goes beside all the same.
- **Windows** has no real spec of it: it ends a job through `child.kill` as anywhere, and the start does not change.

**Both**

- **One pull request.** The two share no file, but they share the plan, the docs line, the review and the pull request's CI.
- **No end-to-end change:** the fakes' `codex queue` (`fakeEngine.mjs`, and `codexAppCli.ts`'s, which exits 127) ends by itself at once,
  reads no input and prints at most a line on stderr; no file stands for the kill. Its dial files never run on the Mac.
- **Limits, beside the spec's:** the restart above; a word typed elsewhere when the codex on PATH is gone (an update) while one of its
  processes still queues, as today for 10 s; a second Claude Code sign-in's port was not looked at with a real one: each page names its own.

## Review Focus

1. Words said again at 12 s, as the first are just queued: sent, never twice and never before (Task 1).
2. A Codex that prints more than 1 MiB and then queues: `queued` (Task 1).
3. Windows: an engine that ends with 213 after it queued is not typed elsewhere (Task 1).
4. A sign-in tapped twice in 10 s, and the person finishing the first page: both answer their own phone, `done` (Task 2).
5. A computer asleep 5 s into a replaced sign-in: not ended as it wakes (Task 2).

---

### Task 1: the queue

**Files:** Modify `cli/src/cable/hosts/codexQueue.ts`, `cli/src/cable/hosts/codexQueue.spec.ts`, `cli/src/cable/hosts/observed.spec.ts`;
create `cli/src/cable/hosts/codexQueue.real.spec.ts`.

**Depends on:** none. **Effort:** high. **Brief carries:** the Hard limits, whole, the spec's "What is known" and "2b-2", "Decided here".

**Consumes:** `startEngine(start: EngineStart): EngineProcess` (`../../lib/engineProcess.js`): `{ child, pid, ended }`; `awakeTimeout(fn,
ms, { tickMs })` (`../../lib/sleepAware.js`); `computerSleeps(ms)` (`../../testing/computerSleep.js`). **Produces:**

```ts
/** Past its deadline it still runs, and nothing ends it: what became of the words is not known. `ended` never rejects. */
export interface CodexRunning { pid: number | null; ended: Promise<unknown> }
export type CodexRunEnd = number | 'not-started' | 'unknown' | CodexRunning
export function codexQueueDeps(look?: StorePackageLook, start: typeof startEngine = startEngine): Omit<CodexQueueDeps, 'cwd'>
```

- [ ] **Step 1: the existing spec.** `execFile`'s stand-in goes; the hoisted line and `PATH` come. `a run that outlasts its 10 s … SIGKILL`
  goes whole, Step 2 and 3 take its place. `starts the npm shim's node …` becomes `starts the shim with startEngine, with no shell`:
  `codexQueueDeps(undefined, start)` gives `start` `{ file: shim, args, cwd: dir, env, stdin: 'ignore', stdout: 'ignore', stderr:
  'ignore' }`. `a batch file only cmd.exe could run is not started` keeps the real `startEngine` and its answer. Every other case stays
  word for word but for the absolute programs of its fakes.
- [ ] **Step 2: the failing cases on the clock**, `describe('a run no signal ends')` in `codexQueue.spec.ts`: `vi.useFakeTimers({ toFake:
  ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })`, `console.log` spied, a fake `start` that notes its
  `EngineStart` and gives `{ child: { kill: vi.fn() }, pid, ended }` with `end(code)`. `kill` is never called.
  - `starts codex with startEngine, its output dropped`: the whole `EngineStart`, `toEqual`.
  - `its end` `it.each`: `[0, 0]`, `[3, 3]`, `[213, 213]`, `[null with a pid, 'unknown']`, `[null with no pid, 'not-started']`; a throw
    of `{ code: 'ENOENT' }`, of `WindowsProgramRefused` and of spawn's NUL refusal: `'not-started'`. `vi.getTimerCount()` 0 after each.
  - `at 10 s it answers the run itself`: undefined at 9 999 ms, at 10 000 `{ pid, ended }`; through `send`: `{ outcome: 'timeout' }`.
  - `the thread is busy until its process has ended` `it.each` ended with 0, 1, null: `busy` at 10 001 ms and an hour on, nothing started;
    another thread starts; ended: the next send of the thread starts.
  - `is left 60 s after its start`: no line at 59 999 ms, at 60 000 exactly `[device] codex queue left running · pid N`; its end: the
    `ended` line; an hour on no more. One that ends at 59 999 says nothing, and no timer stays. `a computer asleep`: an hour at 20 s: no
    line at the wake, the line once 60 s were awake (the tick of the sleep counts 1 s).
  - `with 4 left every send is busy`: four threads left; a fifth's send is `busy` with no start, `can(false)` and `can(true)` true, a
    refused text still `refused`; one ends: it starts. With 3 left and a fourth at 59 999 ms, it starts.
  - `no line carries the thread, the words or the home`.
  - In `observed.spec.ts`, `words said again while they may still be queued`: a real `createCodexQueue` behind `actions.codexQueue`, its
    `run` answering a running process, an Orca pane that types: `proj did not answer.`, counted `codex-timeout`; said again: `proj has
    not taken your last words yet.`, counted `pending`; `run` called once, `orcaSend` never; ended: said again: `{ ok: true }`.
- [ ] **Step 3: the failing real-process spec**, `codexQueue.real.spec.ts`, `describe.skipIf(process.platform === 'win32')`, shaped as
  `engineAccount.real.spec.ts` (`soon` on the real clock, the faked clock moved past 10 s). `codex` is a Node script made with
  `writeExecutable` in a `realpathSync.native(mkdtempSync(...))` folder, which is `PATH` whole: it notes `args`, `eof` of its input, its
  `signals`, `exited` and, last, its `pid`; ends 0 once `go` is there. Mode `floods` writes 2 MiB to each of stdout and stderr and ends 0.
  - `goes on past 10 s, with no signal`: `{ outcome: 'timeout' }`, alive, `eof`; a second send `busy`; `go`; `code 0`, `signals` null; a
    send then is `queued`.
  - `what it prints does not end it`: `floods`: `queued`.
  - `goes on when the process that asked is …` `it.each` SIGKILLed, SIGINTed with its group, SIGHUPed with its group: `go`, `code 0`,
    `signals` null. `a process that only sends has its answer and ends`: exit code 0, the outcome in a file.
- [ ] **Step 4:** `npx vitest run src/cable/hosts/codexQueue.spec.ts src/cable/hosts/codexQueue.real.spec.ts
  src/cable/hosts/observed.spec.ts`: the new cases fail as said (nothing started through `start`; the thread free at 10 s; gone at 10 s
  with nothing noted; `timeout` for `floods`), every other passes. No process is left. Commit the red.
- [ ] **Step 5: implement.** `run` as above. `createCodexQueue`: `LEFT_MS = 60_000`, `MAX_LEFT = 4`, `left = new Set<CodexRunning>()`;
  `send` answers `busy` when the thread is in `queueing` or `left.size` is `MAX_LEFT`, after the refusals and before it chooses a codex,
  as today; a run that answers a `CodexRunning` gives `timeout`, and the thread, the count and both lines follow its `ended`. The header
  says why in a few sentences (spec, "Intent" and "Queue", with "no real login has been seen lost by any of this") and that this file
  logs those two lines alone; the comments on the SIGKILL, on `execFile` and on "too much output" go.
- [ ] **Step 6:** Step 4's specs, `src/cable/hosts/appWake.spec.ts`, `src/cable/hosts/codexAppSource.spec.ts`,
  `src/services/devices.spec.ts`, `src/lib/engineProcess.spec.ts`, `src/leanEntry.spec.ts`, `src/loginReads.spec.ts`,
  `src/architecture.spec.ts`, `src/architecture.failureLogs.spec.ts`, `src/lib/windows/noWindow.spec.ts` pass; `npm run typecheck`. Commit.

### Task 2: Claude Code's sign-in

**Files:** Modify `cli/src/lib/engineSignIn.ts`, `cli/src/lib/engineSignIn.spec.ts`; create `cli/src/lib/engineSignIn.real.spec.ts`.

**Depends on:** none. **Effort:** xhigh. **Brief carries:** the Hard limits, whole, the spec's "What is known" and "2b-2", "Decided here".

**Consumes:** `awakeTimeout`, `computerSleeps` as in Task 1. **Produces:** every export of `engineSignIn.ts` as it is.

- [ ] **Step 1: the failing cases on the clock**, `describe('a sign-in replaced by another')` in `engineSignIn.spec.ts` (the existing cases
  stay word for word): `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
  })`; one `fakeLogin` each, with a page and port of its own.
  - `at 10 s: not ended, and the new one starts beside it`: `kill` and `done` not called, `start` called twice; at 59 999 ms of its age
    the same; at 60 000 `kill` `'SIGKILL'` once and `done` once, the new one's never.
  - `at 2 minutes: ended as today`, at once, before the new one starts. `at 59 999 and at 60 000 ms`: beside, and ended.
  - `while being taken` `it.each` by its redirect, by its code, at 2 minutes and at 10 s: not ended at its 60 s nor at 4 min 59 999 ms
    after it was replaced; at 5 minutes `kill` once, `done` once. `taken once it is beside, before its 60 s`: the same.
  - `one beside that ends by itself` `it.each` 0 and 1: `kill` never, `done` once; 0: its first-run screens are recorded, its id answers
    `done` and its folder is trusted, and 5 minutes after it was replaced its redirect answers `SIGN_IN_EXPIRED`; 1: its id answers
    `SIGN_IN_FAILED` with its own last line.
  - `each id reads its own`: with two running, each answers its own page; the redirect of each is replayed to its own port, one on the
    other's port is `NOT_EXPECTED` and not replayed; a code goes into its own input; the replay of one that fails leaves the other
    `page`. A read of either starts nothing.
  - `a computer asleep` an hour, 5 s into one replaced at 4 s: not ended at the wake, ended once 60 s were awake; the same for the 5
    minutes of one being taken.
  - `1 beside`: the second replacement in 60 s answers `{ error: 'SIGN_IN_BUSY', detail: 'Too many sign-ins. Try again in a minute.' }`,
    starts nothing, ends nothing, and the current one goes on answering; one beside ended by itself: the next starts, and that one's id
    is gone; with the one beside past its 60 s: it starts.
  - `the 15 minutes`: the current one's, untaken: `kill` at 15 minutes, `SIGN_IN_EXPIRED`, as today. Being taken: `checking` at 15
    minutes, `kill` and `SIGN_IN_EXPIRED` at 20. One replaced at 14:59 while being taken: `kill` at 19:59 alone.
  - `codex login is ended as today` `it.each` at 10 s, while being taken, at its 15 minutes while being taken: `kill` at once, `done`.
    A young Claude Code replaced by Codex goes beside.
  - `one that ended or could not start is not kept`: replaced after its `close` or its `error`: no timer, its id starts a new one.
    `its timers`: none is left once every process has ended and their 5 minutes are over, and none but the 15 minutes keeps a process
    (`hasRef()`).
- [ ] **Step 2: the failing real-process spec**, `engineSignIn.real.spec.ts`, off Windows, through `startEngineLogin` itself: `HOME` and
  `PATH` are the case's folder alone, with a Node script `claude` that listens on `127.0.0.1:0`, hands `BROWSER` its localhost page,
  prints its code page, notes its `pid`, its `callback` and `exited`, ends 0 once its own `go` is there and by itself after 60 s.
  - `two run, each with its own page, port and folder`: both alive, each callback noted by its own; `go`: `done` for each; both folders
    gone, the second's only after its own end.
  - `the first is ended at 60 s`: gone, its folder gone; the second alive. `its service's end ends both`, the limit kept (`tiedScene`).
- [ ] **Step 3:** `npx vitest run src/lib/engineSignIn.spec.ts src/lib/engineSignIn.real.spec.ts`: the new cases fail as said (SIGKILL as
  the new one starts; a read under the first id starts a third), the Codex rows, "at 2 minutes" and the service's end pass, as do the
  existing. No process is left. Commit the red.
- [ ] **Step 4: implement** as "Decided here" says: `RENEWS_MS = 60_000`, `BESIDE_MS = 5 * 60_000`, `MAX_BESIDE = 1`; `Job` gains its
  60 s timer (null once over, and for Codex) and its 5 minutes'; `private readonly beside = new Map<string, Job>()`; one function ends a
  job (its timers, SIGKILL when it runs, `done()`, off `beside`), for the replacement, the 60 s, the 5 minutes and, but for `beside`, the
  15 minutes' kill as today. The refusal for a third is answered before anything is stopped. The header's "a new id stops the one before"
  becomes what is so now and why, in a few sentences (spec, "Intent" and "Sign-in", with "no real login has been seen lost by any of
  this"), and that it stays tied.
- [ ] **Step 5:** both specs, `src/services/engineProbe.spec.ts`, `src/lib/engineProcess.spec.ts`, `src/leanEntry.spec.ts`,
  `src/loginReads.spec.ts`, `src/architecture.spec.ts` pass; `npm run typecheck`. Commit.

### Task 3: real Windows, docs

**Files:** Create `cli/src/lib/windows/codexQueue.windows.real.spec.ts`; modify `docs/windows-rules.md`.

**Depends on:** 1 (the spec tests what it builds). **Effort:** medium. **Brief carries:** the Hard limits, whole, "Decided here".

- [ ] **Step 1: the Windows spec**, one commit, no red (its failing is shown on the VM), `describe.runIf(win32)`, the helpers of
  `providerMove.windows.real.spec.ts`, the fake behind npm's shim, `PATH` (however spelled), `HOME`, `USERPROFILE`, `LOCALAPPDATA` and
  `APPDATA` the case's own, `codexQueueDeps` given a Store look that answers the case's own folder or none; the clock faked.
  - `goes on past 10 s`: `timeout`, the fake and its runner alive, the thread `busy`; `go`: both gone, `code 0`; the next send `queued`.
  - `the app's codex.exe`: node.exe copied as `<folder>\app\resources\codex.exe`, the case's `NODE_OPTIONS` preloading the fake: the
    words reach it whole (`&`, `%PATH%`, quotes, two lines, 20 000 letters).
  - `its end` `it.each` 0, 3, 213: `queued`, `exit 3`, `timeout`. `a codex.exe that is no program` (text in it): `timeout`, nothing
    typed (the runner's 213). `no codex` and `a batch file only cmd.exe runs`: `no binary`.
  - `goes on when the process that asked is ended` (TerminateProcess; today it outlives nothing: libuv's job): `go`, `code 0`.
  - `npm run typecheck`; it collects and skips here. `windows.yml` names the folder: no workflow changes.
- [ ] **Step 2: docs**, one commit: `docs/windows-rules.md` rule 1, "Still elsewhere": `codex queue` leaves the list, and `sign-in`
  becomes "sign-in (tied; a Claude Code's that is under 60 s old or being taken is not ended by another)". `cli/AGENTS.md`,
  `cli/README.md` and `cli/src/services/AGENTS.md` say nothing of either end (searched).

---

## Verification

Fake engines everywhere. Isolation, every local check: a temporary `HOME` (`USERPROFILE`), data folder and `TMPDIR`, `PATH` the case's
folder alone. Nothing reaches production or a person's daemon. No check needs the user.

1. **Local checks PR CI does not run: none by path.** `python3 scripts/local-checks.py --list` of every file above answers `{}` (asked on
   a721599579): neither services nor core coverage is asked, as `devices.ts`, `devices.spec.ts` and `engineProbe.ts` do not change (they
   would bring `cli-core`). Asked again of the final diff; `--run` from a clean tree, its output into the pull request before it is ready.
2. **PR CI** (automatic; no run is started beside it): `cli-typecheck`; `cli-tests`, with the new specs collected and `devices.spec.ts`,
   `appWake.spec.ts` and the dial evals unchanged and green; `cross-read-scan`; `linux-e2e`, which `cli/src/cable/hosts/` selects (the
   dial's `deviceCodex.e2e.ts` and `deviceCodexAppWake.e2e.ts` are only run there, or by hand); `windows-e2e` with the new spec. By hand,
   only if the automatic one did not run: Actions → Windows, and CI with scope `linux-e2e`.
3. **macOS, locally**, final head: `codexQueue.real.spec.ts` and `engineSignIn.real.spec.ts` (PR CI runs them on Linux). Green; no process
   names a test's folder after. **No end-to-end file on the Mac.**
4. **Linux, end to end:** Actions → CLI end to end → Run workflow, once, on the final head, when the orchestrator gives it. Green; the
   link goes into the pull request. A person sees what they see today.
5. **Windows VM, held** until the orchestrator gives it (Windows 11 arm64, one VM at a time, one session, signed out of Harness, a
   throwaway folder with its own `npm ci` and a temporary Standard user, all removed after):
   - **The spec can fail.** Copied with `cli/scripts/windows-pty-e2e/vm-sync.sh --cli` it passes; with `origin/main`'s `codexQueue.ts`
     `goes on past 10 s` and `goes on when the process that asked is ended` fail.
   - **No window.** In the person's session (`cli/scripts/windows-dial-e2e/console.ps1`): visible windows of `ConsoleWindowClass`,
     `CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` every 40 ms through 10 queued words whose fakes start `ping -n 2
     127.0.0.1`. None; one opened on purpose is seen.
   - The numbers of 6, behind the npm shim and for a `codex.exe` by its path.
6. **Numbers, before and after: a queued word** (`createCodexQueue(...).send` with a fake that exits 0 at once), scripts of the same folder
   for both trees, not committed (before: `git archive` of the branch's base, `cli` alone), bundled with the CLI's own esbuild; 30 asks,
   three passes of each tree in turn, medians and p95: call to answer, processes beside the asker, gone after. And a fake that ends at
   12 s, 5 asks: call to `timeout`, when the thread is free again. Linux arm64 container (Podman, 2 CPU, 4 GiB, a plain Node 24 image, no
   network, no engine in it) and the VM. **Expected:** Linux within 5 ms; Windows 85 to 122 ms more. More than that, or past the passes'
   own spread: stop, and the orchestrator has the table. The medians go into the pull request. **macOS: not measured.** The sign-in's
   start does not change: no number.
7. **Real engines: none.** What real ones do is in the spec (Claude Code 2.1.332, codex 0.172.0, Linux, Podman, dummy login and stub; no
   real login has been seen lost by any of this).
8. **Proposal, not built** (as #4689's, #4694's, #4696's and #4698's): a later change to `codexQueue.ts` alone does not select
   `windows-e2e`. Naming the spec in `WINDOWS_SPECS` would, in its own pull request.

## Open questions

None. Answered on 2026-12-01: one sign-in beside the current one, a third is refused with `Too many sign-ins. Try again in a minute.`; one
being taken at its 15 minutes has 5 more; on Windows a codex that is there and cannot be started reads as unknown; the turn of words queued
after the 10 s stays as it is. The last two are said in the pull request.
