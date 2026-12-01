# The sign-in status read is never ended while a login renewal may be saving: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No signal from Harness ends `claude auth status --json` or `codex login status`; Claude Code's answer is taken as
soon as it is complete, and a process that stays is bounded and named.

**Architecture:** `cli/src/lib/engineAccount.ts` starts both on `startEngine` (`cli/src/lib/engineProcess.ts`, #4689) with its
input `'ignore'` and its output a pipe. Claude's answer is the JSON once it is whole, Codex's its exit code. Then the output
is read and dropped, and nothing but a count and one timer watches the process end.

**Tech Stack:** TypeScript (ESM, Node 24), Vitest, no new dependency.

**Spec:** [2026-11-30-engine-status-kill-design.md](2026-11-30-engine-status-kill-design.md). When the work starts, both files
move to `docs/plans/` under these names (Task 4). Code and line numbers are on 4f4827e6f2 (#4689's head). The branch
starts from `origin/main` once #4689 is merged there: first read
`git diff 4f4827e6f2 origin/main -- cli/src/lib/engineAccount.ts cli/src/lib/engineProcess.ts docs/windows-rules.md`.

## Global Constraints

- **Hard limits, whole in every brief:** never run codex or claude. Tests use fake engine programs in temporary folders.
  Never open `~/.codex`, `~/.claude` or `~/.harness`. No fixed sleeps, no CPU-hog loops. A test leaves no process: a fake ends
  by itself after 60 s, and one still there is ended by the spec by its exact pid, never one that noted its end. No string
  names a login file (`src/loginReads.spec.ts`). No full suites locally, only the files a task names. Public text (commits,
  comments, the pull request) stays plain. Guards: a command refused for its FORM may be split, or done with Read/Edit/Write
  on files in the agent's own worktree, and is reported; one refused for what it would DO is never done another way; a
  refused command is never put in a script.
- A case that could find a program by name gives an `env` (in the migrate spec, this process's own) whose only search path is a
  temporary folder of its own, in the red commit too.
- One product file changes in behavior: `cli/src/lib/engineAccount.ts`. `engineProcess.ts`, `codexRateLimits.ts`, the probe
  (`lib/engineProbe.ts`, `services/engineProbe.ts`), `services/sessionMigrate.ts`, `gateway/productUsage.ts` and their specs, and
  `leanEntry.spec.ts` do not change (the migrate case is a file of its own). The core is untouched:
  `src/architecture.coreFiles.txt` does not change.
- The numbers, exact: 5 s to the answer; 64 KiB of output kept; *left* 60 s after the answer; at most 4 unfinished an engine.
  No setting: they are constants, and tests move the clock.
- Log lines, exact, each once: `[account] claude status left running · pid N`, then `[account] claude status ended · pid N`
  (`codex` for Codex). No output, path or account in any.
- Every ask is its own process and its own answer. No signal, no kill, no tie, no input held open.
- The result's shape does not change. macOS, Linux, Windows; the pull request names all three, and
  says plainly the one change a person can see ("Decided here", `Path`).
- Where a measurement of a real engine is cited, only what the spec states, and with it: no real login has been seen lost.
- `cd cli && npm ci` once in each worktree. Comments say why, in plain sentences. Docs in English.

## Decided here (builder's choices the spec leaves)

- **The "left running" words stay local to `engineAccount.ts`.** What the two callers share is one timer and two
  `console.log`s. The rest differs: here the clock starts at the answer and nothing is refused for being left; in
  `codexRateLimits.ts` it starts at the input's close, the words say so, and the left ones are the set its bound of 8 and
  `since` read. A helper would carry both as options and would change the read #4689 has just brought. When the record
  plugin-no-kill adds takes these kinds in, that pull request makes the one way.
- **`EngineStatusRun` stays the specs' seam**, so the existing cases stay word for word. Its answer's `code` becomes
  `number | null`: null while the process still runs. `EngineAccountDeps` gains `start?: typeof startEngine`, as
  `CodexRateLimitsOptions` has.
- **The 5 s timer keeps its process running, the 60 s one does not.** Nothing of an engine `startEngine` starts keeps its
  starter (`engineProcess.ts`, `ended`), so a process that only asks would end before its answer. Once answered, nothing
  of it does.
- **"60 s after the answer, or after 5 s without one"** is read as 60 s after the caller was told, whatever it was told (the
  null at 5 s is at 65 s; confirmed). Left at 5 s would be a line for each Claude Code that only runs to its own 8.5 s.
- **Windows, the program is found where the environment spells `Path`** (the new answers are taken: confirmed, and over the spec's
  "no new behavior a person sees" and "on the same env as today"). Today's look reads `env.PATH` of a copy of the environment, so
  there it finds nothing and the status is unknown; `startEngine` finds it, as on a Mac. The pull request says, in these words or
  plainer: on a Windows computer whose environment spells the search path `Path`, as Windows itself does, Claude Code and Codex now
  read as signed in or signed out where they read as unknown: New's sign-in (and the engine it opens on), the first-launch
  count, and `session_migrate`, which now refuses a target that is signed out and before let it through.
- "Unfinished" is from the start to the process's exit (`ended`), not its output's `close`: something it started may hold that.
  Nothing more than how many is asked, so the spec's one set is a count for each engine.
- Output past 64 KiB takes what was kept with it: Claude's is then unknown at `close` or 5 s, as an output too long is today.
- Specs: the clock and the pipe in `engineAccount.spec.ts`; real processes off Windows in `engineAccount.real.spec.ts`, which does
  not stand in for `node:child_process` as the other does; Windows in `lib/windows/`, which `windows.yml` runs.
- **The end-to-end fake learns the two commands (Task 3).** `e2e/harness/fakeEngine.mjs` takes both for a launch, draws its screen
  and never ends: today's SIGKILL at 5 s is all that ended it, and Codex's native half outlived even that. Without Task 3 each
  such fake, with its hooks, would stay until its daemon's close.
  The same goes for the fakes of five rigs run by hand, where the gateway asks (`cli/scripts/local-stack-peer.ts`, `remote-viewer-peer.ts`,
  `remote-viewers-stack.ts`, `share-harness-e2e.ts`; `tui/tests/viewer-live.mjs`): each ends once asked.
- Besides the New dialog's probe and the gateway, `services/sessionMigrate.ts` asks (the probe of one engine, where "signed
  out" refuses). It needs no change: each ask is its own. Its test is a unit spec that runs `startEngine` as Windows, as
  `createSessionMigrate` is called with no service around it; so it is red on macOS and Linux (CI's too), before Task 1's code. Real Windows has
  the same `Path` in Task 2. A file of its own, as `sessionMigrate.spec.ts` stands in for the probe. Tried on a copy of 4f4827e6f2
  (macOS): all four cases fail there, and pass with a start through `startEngine`.

## Review Focus

1. A process that asks and has nothing else to do: it gets its answer and then ends, while the engine goes on (Task 1, real).
2. Text around Claude's JSON: what follows a whole answer does not matter; a line before it is unknown, as today (Task 1).
3. The command ended and something it started holds its output: Claude's answer is taken, Codex's is unknown at 5 s, its place
   is free at the exit, and no line says it was left (Task 1).
4. Out of file descriptors (EMFILE): unknown, no place used, no timer left (Task 1).
5. A Windows environment copy that spells the search path `Path`: the program is found (Task 2), and
   `session_migrate` refuses the target that is signed out and not the one that is signed in (Task 1).

---

### Task 1: the status read

**Files:** Modify `cli/src/lib/engineAccount.ts`, `cli/src/lib/engineAccount.spec.ts`; create `cli/src/lib/engineAccount.real.spec.ts`,
`cli/src/services/sessionMigrate.signIn.spec.ts`.

**Depends on:** none. **Effort:** xhigh. **Brief carries:** the Hard limits, whole, and the spec's "Decided".

**Consumes:** `startEngine(start: EngineStart): EngineProcess` (`./engineProcess.js`): `{ child, pid, ended }`, throws ENOENT and
`WindowsProgramRefused`, hears every pipe's error, unrefs child and pipes, `ended` null for a signal or a failed start.
**Produces:**

```ts
/** What a status command answered: what it printed, and its exit code, null while it still runs. Null: it could not start, or had
 *  not answered in time. */
type EngineStatus = { code: number | null; stdout: string } | null
export interface EngineAccountDeps { home?: string; env?: NodeJS.ProcessEnv; run?: EngineStatusRun; start?: typeof startEngine; lastUsed?: boolean }
```

- [ ] **Step 1: the failing cases on the clock**, a new `describe('the status command')` in `engineAccount.spec.ts`. Every existing
  case stays as it is. `beforeEach`: a module of its own (`vi.resetModules()`, then `await import('./engineAccount.js')`: the counts
  are the module's), `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`, `console.log` spied; `afterEach` puts them back.
  `fakeStart(pid = 4242)` is cut from `codexRateLimits.spec.ts`'s: a `start` that notes its `EngineStart` in `starts` and returns an
  `EventEmitter` child (`stdin: null`, `stdout` a PassThrough, `kill: vi.fn()`), with `say(text | Buffer)`, `exit(code)`, `close()`
  and `end(code)`. `ask(engine, fake)` is `engineAccount(engine, { home: home(), env: { PATH: <an empty folder> }, lastUsed: false,
  start: fake.start })`; it waits for the start raced against the ask, so a red case fails and does not hang (before the
  change it finds no program and starts nothing). `outcome` and `advance` as there.
  - `starts each with startEngine`: `starts` `toEqual([{ file: 'claude', args: ['auth', 'status', '--json'], env, stdin: 'ignore', stdout:
    'pipe', stderr: 'ignore' }])`, `env` the one given (`toBe`); Codex: `file: 'codex'`, `args: ['login', 'status']`.
  - `takes Claude's answer once its JSON is whole, the process still running` `it.each` true and false: `say('{"loggedIn": ')`,
    `expect(asked.value).toBeUndefined()`; `say('true}')`: answered with no timer moved and no `exit`.
  - `a chunk that ends inside a character`: `Buffer.from('{"loggedIn": true, "email": "é"}')` cut between é's two bytes: undefined,
    then true. `what follows a whole answer does not matter`: `say('{"loggedIn": true}\n')`, then `say('a notice')`: true.
    `a line before the JSON is unknown`: at `end(0)`, null.
  - `is no answer until it has a boolean loggedIn` `it.each` `'{"authMethod":"none"}'`, `'{"loggedIn":"yes"}'`, `'null'`, `'[]'`, `''`: undefined
    until `end(1)`, then null.
  - `an answer written just before the exit, and read after it`: `exit(0)`, undefined, `say('{"loggedIn": true}')`, `close()`: true.
  - `at 5 s what is not whole is unknown` `it.each` `'{"loggedIn": tr'`, `''`: undefined at 4 999 ms, null at 5 000;
    `say('ue}')` after it changes nothing; `kill` never called.
  - `Codex's answer is its exit code, at the close of its output` `it.each` [0, true], [1, false], [2, false], [null, null]: `exit(code)`,
    undefined; `close()`, the answer. `Codex still running at 5 s is unknown`, its `say('{"loggedIn": true}')` no answer; `end(0)` after
    it changes nothing.
  - `64 KiB of output is read`: whole JSON after spaces, 65 536 bytes together in two chunks: true. `more is dropped`: the same at
    65 537: undefined, `stdout.listenerCount('data')` 0, a 1 MiB `say` leaves `readableLength + writableLength` 0, `end(0)`: null.
    `what it writes after its answer is dropped`: the same three after `{"loggedIn": true}`. Codex's exit code counts past 64 KiB.
  - `unknown when it cannot start` `it.each` a `start` that throws `{ code: 'ENOENT' }`, `new WindowsProgramRefused('claude.cmd')`, `{ code:
    'EACCES' }`; and one that gives `{ child: new ChildProcess(), pid: null, ended: Promise.resolve(null) }` (out of fds): null, no
    timer (`vi.getTimerCount()` 0), and after five of them an ask still starts one.
  - `is left 60 s after its answer, and said`: answered at once: nothing at 59 999 ms, at 60 000 exactly one line
    `[account] claude status left running · pid 4242`; `end(0)`: one more, `[account] claude status ended · pid 4242`; nothing more.
    `it.each` the Codex one that never answered: null at 5 s, its line 60 s after that. One that ends 59 999 ms after its answer
    says nothing, and one whose `exit` came while its output is held open says nothing.
  - `at most 4 unfinished an engine`: four Claude asks, two of them answered, all running: the fifth, in another home and env, is
    null and starts nothing, while a Codex ask starts; one `exit(0)` (no `close`): the next starts.
  - `each ask is its own process and its own answer`: two asks at once, two starts; one told true, the other false.
  - `its timers`: while asked one, `hasRef()` true; after the answer one, `hasRef()` false; after the end none.
- [ ] **Step 2: the failing real-process spec**, `engineAccount.real.spec.ts`, `describe.skipIf(process.platform === 'win32')`. The shape of
  `codexRateLimits.spec.ts`' "on real processes": the real `setTimeout` and `performance.now` kept from before the clock is faked,
  `soon` on them (never `vi.waitFor`, which moves a faked clock), a module of its own each case. The fake is a Node script made
  with `writeExecutable` (`#!${process.execPath}`) in a `realpathSync.native(mkdtempSync(...))` folder, named `claude` or
  `codex`, its mode written into it: it notes each SIGTERM, SIGINT and SIGHUP in `signals` and its end in `exited`, ends
  itself after 60 s, does its start with `writeSync(1, …)` and notes its `pid` last. Modes: `answers` (prints
  `{"loggedIn":true}`), `half` (`{"loggedIn":tr`) and `silent` then look for the file `go` every 20 ms, write `done` and exit 0; `floods`
  writes 1 MiB of spaces and exits 0; `dies` notes its end and SIGKILLs itself. `env: { PATH: dir }`, `lastUsed: false`.
  - `answers once the JSON is whole, and the process goes on`: `expect((await ask('claude')).signedIn).toBe(true)`, `done` null, the pid
    alive; write `go`; `done`; `signals` null. Red: today it waits for the exit and ends it at 5 s.
  - `gets no signal at 5 s, and goes on` `it.each` Claude `half`, Claude `silent`, Codex `silent`: wait for `pid`, `advance(5_000)`: null;
    alive; `go`; `done`; `signals` null. Red: SIGKILL at 5 s.
  - `goes on when the process that asked is …` `it.each` `SIGKILLed` (not red off Windows), `SIGINTed with its group`, `SIGHUPed with its
    group`; a starter as in `engineProcess.spec.ts` (`--import tsx`, `detached`, its environment this worker's, which
    `vitest.setup.ts` has isolated) that asks of the `answers` fake and then waits: after the starter's exit write `go`: `done`,
    `signals` null.
  - `a process that only asks gets its answer and ends, and the engine goes on`: the starter writes the answer to a file and has
    nothing else to do: exit code 0, the file `true`, the fake alive with no `done`; then `go`, `done`. Red: `null` after 5 s.
  - `one that stays is left, and says so`: `answers`; `advance(60_000)`: `left running · pid` with the fake's pid, alive, `signals` null;
    the spec ends it by that pid (and forgets it): the `ended` line.
  - `a full pipe does not hold it`: `floods`: null, and `exited` is noted. `one that a signal ends is unknown`: Codex `dies`: null.
- [ ] **Step 3: the failing migrate spec**, `sessionMigrate.signIn.spec.ts`, `describe.skipIf(process.platform === 'win32')('where the environment
  spells it Path, as Windows does')`. Stood in for, and nothing else of the ask: `../lib/engineProcess.js` (the real module, its
  `startEngine` given `platform: 'win32'`), `../lib/engineLaunch.js` (`commandAvailableInInteractiveShell` true: on Windows that look reads
  `process.env`, in any case; `commandOutputInInteractiveShell` null) and `warmLoginShellEnvironment` (`{}`). `beforeEach`: a
  `realpathSync.native(mkdtempSync(...))` folder; `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`, so no slow machine reaches the
  5 s; `vi.stubEnv(name, undefined)` for `PATH`, `OPENAI_API_KEY` and the five names of `CLAUDE_ENV`; `vi.stubEnv('Path', dir)`. The fake is
  `<target>.exe` in it, made with `writeExecutable` (`#!${process.execPath}`): it notes its pid in `asked`, prints `{"loggedIn":true}` or
  `{"loggedIn":false}` when it is Claude, and ends by itself with 0 or 1. `afterEach`: real timers, envs back, the noted pid gone
  (waited for as `soon` does), the folder removed. The ask: `createSessionMigrate({ ...productionMigrateDeps(conversations), home:
  async () => join(dir, 'home'), version: async () => null, newId: () => NEW_ID })({ agentId: 'a1', targetEngine: target }, { owner:
  true })`, so the probe is the product's own; `conversations` and the two short transcripts as in `sessionMigrate.spec.ts`.
  - `does not refuse a %s that is signed in` `it.each` claude, codex: `{ engine: target, sessionId: NEW_ID, cwd }`, and `asked` is there.
    Red: `asked` is not there (the answer was unknown, and let through).
  - `refuses a %s that is signed out` `it.each` claude, codex: `{ error: 'TARGET_UNAVAILABLE' }`, `asked` there, `home` not made. Red: migrated.
- [ ] **Step 4:** `npx vitest run src/lib/engineAccount.spec.ts src/lib/engineAccount.real.spec.ts src/services/sessionMigrate.signIn.spec.ts`:
  the new cases fail as said (no start through `start`, SIGKILL at 5 s, SIGINT noted, not asked, not refused), the existing ones
  pass. No process of it is left. Commit the red.
- [ ] **Step 5: implement `runEngineStatus`**, whose fourth parameter is `start = startEngine`. With 4 unfinished of that engine:
  null. `engineBin(engine)` and `start` inside one `try`: any throw is null. No `stdout`: `ended.then(() => null)`, not counted.
  Else it is counted until `ended`. It settles once, at the first of: for Claude, a chunk after which what was kept parses with a
  boolean `loggedIn` (`{ code: null, stdout }`); `close`, with `await ended` as the code (the runner's 213 on Windows is already null
  there), null when that is null; 5 s, null. Settling clears the 5 s timer, takes the `data` listener off, resumes stdout, and
  starts the unref'd 60 s timer unless `ended` has come. Chunks are kept as Buffers and decoded together. `cliSignedIn` and the
  look at a chunk parse with one function. `execFile`, `resolveBinaryOnPath` and `windowsEngineArgv` go from the imports. The header's
  paragraph on timeouts and the function's comment say what is so now and why (spec, "Intent" and "What is known", two
  sentences, with "no real login has been seen lost by this").
- [ ] **Step 6:** the three specs, `src/services/sessionMigrate.spec.ts`, `src/lib/engineProbe.spec.ts`, `src/gateway/productUsage.spec.ts`,
  `src/loginReads.spec.ts`,
  `src/architecture.spec.ts`, `src/architecture.failureLogs.spec.ts` and `src/lib/windows/noWindow.spec.ts` pass;
  `src/architecture.coreFiles.txt` has no diff from the branch's base; `npm run typecheck`. Commit.

### Task 2: the status read on Windows, on real processes

**Files:** Create `cli/src/lib/windows/engineAccount.windows.real.spec.ts`.

**Depends on:** 1. **Effort:** high. A test of what Task 1 built: one commit, no red. That it can fail is shown on the VM
(Verification 4). **Brief carries:** the Hard limits, whole.

**How it is run:** `windows.yml`'s list names the folder `src/lib/windows/`, and a file under `cli/src` with `windows` in its name
runs on x64 and arm64 (`scripts/ci-plan.py`). No workflow changes. Off Windows it skips (`describe.runIf`).

- [ ] **Step 1: write it**, with the helpers of `codexRateLimits.windows.real.spec.ts` (its own search path, `pid` and `exited` notes, cleanup by
  exact pid, `removeRoot`) and the faked `setTimeout` with a `soon` on the real one, so a slow runner never reaches the 5 s. The fakes
  are npm's shape: `fixtures/npm-codex.cmd` as `codex.cmd`; the same text with its script path replaced by
  `node_modules\@anthropic-ai\claude-code\cli.js` as `claude.cmd`. `env` is a copy with `Path` alone (the fake's folder first, then
  Node's, then System32). `start` is `startEngine`, its runner's pid noted. Cases:
  - `answers through the runner once the JSON is whole, and both go on`: true, runner and fake alive, no `done`; `go`; `done`; both gone.
  - `nothing is ended at 5 s` (Claude `half`): `advance(5_000)`: null; alive; `go`; `done`; both gone.
  - `Codex's exit code comes back through the runner` `it.each` [0, true], [1, false].
  - `one that stays is left, and says so`, with the runner's pid in both lines.
  - `goes on when the process that asked is ended` (`child.kill()`, TerminateProcess): `go`, `done`, both gone. Today libuv's job ends it.
  - `an environment copy that spells it Path finds it`: `expect(Object.keys(env)).not.toContain('PATH')`, true.
  - `no claude is unknown`, `a claude.cmd that is no shim is unknown` (no Node folder on the path in these two): null, nothing started.
- [ ] **Step 2:** `npm run typecheck`; `npx vitest run src/lib/windows/engineAccount.windows.real.spec.ts` collects and skips here. Commit.

### Task 3: the end-to-end fake answers the status commands

**Files:** Modify `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/serviceProcesses.e2e.ts`; create `cli/src/testing/fakeEngineStatus.spec.ts`.

**Depends on:** none. It is in before any end-to-end run on Task 1's code. **Effort:** high. **Brief carries:** the Hard limits, whole.

- [ ] **Step 1: the failing tests.** `fakeEngineStatus.spec.ts`, on `fakeCodexAppServer.spec.ts`'s pattern (the shim in a throwaway root, `detached`,
  the end raced against 10 s, `afterEach` ending the group): `it.each` `claude auth status --json`: exit 0, stdout
  `{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}`; `codex login status`: exit 0, stdout empty, stderr `Logged in
  using ChatGPT`. Each: no `launch-argv`, no hook log. In `serviceProcesses.e2e.ts`, `names the engines here …`: the row is
  `[entry.engine, entry.installed, entry.signedIn]`, both asks `[['claude', true, true], ['codex', true, true]]`.
- [ ] **Step 2:** both fail: the fake still runs at 10 s and wrote `launch-argv`; `signedIn` is null. Commit the red.
- [ ] **Step 3:** in `fakeEngine.mjs`, beside `claude agents --json`: the two commands, whole (`args` equal), print and return. One comment:
  a status is no launch, so it is kept out of the ledger, and nothing of Harness's ends it (`lib/engineAccount.ts`).
- [ ] **Step 4:** `npx vitest run src/testing/fakeEngineStatus.spec.ts src/testing/fakeCodexAppServer.spec.ts
  src/testing/fakeEngineHelpProbe.spec.ts` and `npx vitest run --config vitest.e2e.config.ts e2e/serviceProcesses.e2e.ts -t "names the
  engines here"` pass. Commit.

### Task 4: docs

**Files:** Modify `docs/windows-rules.md`; create `docs/plans/2026-11-30-engine-status-kill-design.md`,
`docs/plans/2026-11-30-engine-status-kill-plan.md`.

**Depends on:** none. **Effort:** medium. One commit, no test (no behavior changes).

- [ ] `docs/windows-rules.md` rule 1, "Still elsewhere": `status` leaves the list, the rest stays. The two plan files as approved, with
  one correction in the spec as it moves: its "Asked by" line ("What is known") names the third asker, `services/sessionMigrate.ts`
  (the edge process, the probe of the one target engine; signed out refuses, unknown does not). No other
  doc describes the read (searched: `docs/`, `cli/AGENTS.md`, `cli/README.md`, `cli/src/services/AGENTS.md`). Commit.

---

## Verification

Fake engines everywhere. Isolation, every local check: a temporary `HOME` (`USERPROFILE`), data folder and `TMPDIR`, a `PATH` with the
fake first or alone; the e2e harness makes its own daemon, tmux server, port and root, with the in-memory backend and no
account. Nothing reaches production or a person's daemon. No check needs the user.

1. **Local checks PR CI does not run: `cli-core`**, once, on the final head: `cd cli && npm run test:core`, for
   `src/services/sessionMigrate.signIn.spec.ts` alone (`python3 scripts/local-checks.py --list` of the files above, asked on 4f4827e6f2).
   From a clean tree, `python3 scripts/local-checks.py --run`; its fence goes into the pull request before it is ready. Every file at 100%, as before: no file it measures changes. Asked again of the final diff.
2. **PR CI** (automatic; no run is started beside it): `cli-typecheck`; `cli-tests`, with `leanEntry.spec.ts`, the probe's and the gateway's
   specs unchanged and green; `linux-e2e` (`serviceProcesses.e2e.ts`, and the canary for `e2e/harness/`); `windows-e2e` on x64 and
   arm64. The new specs are among the collected files. By hand, only if the automatic one did not run: Actions → Windows, and
   CI with scope `linux-e2e`.
3. **macOS e2e**, locally (PR CI runs Linux only), isolated as above: `cd cli && npx vitest run --config vitest.e2e.config.ts
   e2e/serviceProcesses.e2e.ts e2e/productUsage.e2e.ts` (the second starts the first Claude of an installation, where the gateway asks).
   Green; processes that name a test root: the same number before and after (0).
4. **Windows: the CI job for correctness; the VM for what CI cannot show, held** until the orchestrator gives it (Windows 11 arm64, one VM at
   a time, signed out of Harness, a throwaway folder with its own `npm ci` and `USERPROFILE`, all removed after). It can share one
   session with #4689's, which are the same kind:
   - **The spec can fail.** Copied with `cli/scripts/windows-pty-e2e/vm-sync.sh --cli` it passes; with `origin/main`'s `engineAccount.ts` there,
     `answers through the runner …` and `goes on when the process that asked is ended` fail.
   - **No window.** In the person's session (`cli/scripts/windows-dial-e2e/console.ps1`): visible windows of `ConsoleWindowClass`,
     `CASCADIA_HOSTING_WINDOW_CLASS` and `PseudoConsoleWindow` every 40 ms through 10 asks whose fake starts `ping -n 2 127.0.0.1`.
     None; one opened on purpose during the recording is seen.
   - **The cost** of 5.
5. **Numbers, before and after**, one script for both trees, not committed: `statusCost.mts` in the scratchpad imports `engineAccount` from the
   tree it measures (before: `git archive` of the branch's base, `cli` alone), bundled with the CLI's own esbuild as #4689's was.
   In a Linux arm64 container (Podman, 2 CPU, 4 GiB, a plain Node 24 image pulled before, no network, no engine in it), each with an
   `env` of its own (`PATH` the fake's folder alone), a fake's process gone before the next ask:
   - Claude: a `#!/bin/sh` fake that prints `{"loggedIn": true}` and then runs `/bin/sleep 2`; 10 asks, three passes of each tree in turn.
   - Codex: one that exits 0 at once; 30 asks, the same.
   For each: call to answer (median, p95), starts an ask, call to the process gone (median), processes beside the engine meanwhile.
   Expected: Claude's answer goes from about 2 s to milliseconds, its process's life stays about 2 s; Codex's is not slower.
   **macOS: not measured.** **Windows: the same two on the VM**, with the npm shims, for the small Node's cost in ms: held, and reported to
   harness-pm, not judged here. The medians go into the pull request.
6. **Real engines: none.** What real ones do is in the spec (Claude Code 2.1.332 and codex 0.172.0, Linux, Podman, dummy login and
   stub; no real login has been seen lost). macOS' Keychain was not measured there; the one thing new to Claude Code is a
   session of its own (`setsid`), which it already has in every agent's pane under the tmux server.
7. **Proposal, not built** (as #4689's): a later change to `cli/src/lib/engineAccount.ts` alone does not select `windows-e2e`. Naming
   `src/lib/engineAccount.real.spec.ts` (it skips there) in `windows.yml`'s list and `WINDOWS_SPECS` would, in its own pull request.

## Open questions

None. Both were answered on 2026-11-30 ("Decided here": `Path`, and 60 s after the caller was told).
