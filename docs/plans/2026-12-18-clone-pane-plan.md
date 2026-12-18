# A large repository clones in its own pane: implementation plan (#5664)

> **For agentic workers:** run this plan by docs/joining/phases.md phase 3. Each task: its red test committed alone and
> shown failing, then the code that makes it pass. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Start from a GitHub repository closes New Harness at once; the new pane shows the clone (numbers, Cancel), the
app stays usable, and the agent starts in that pane when the clone ends.

**Architecture:** The clone stays inside `agent_create`, in the workspaces component (`cli/src/lib/gitProjectFolder.ts`,
a new registry `cli/src/lib/projectClones.ts`, served by `cli/src/services/workspaces.ts`). The apps follow it with two
owner-only requests, `project_clone_watch` (held up to 20 s) and `project_clone_cancel`. The Desktop places a clone tile
before the agent exists, follows the watch, and fills the same tile with the agent. The Desktop's own clone is deleted.

**Tech stack:** TypeScript (CLI daemon, backend contract copy), Flutter (Desktop, phone list entry).

**Spec:** `docs/plans/2026-12-18-clone-pane-design.md` (d770758ed2). Red test: `desktop/test/clone_pane_test.dart`
(a6b7e5b9a6).

**Decisions (leader's go on the 4 defaults):**
1. `PREPARE_FOLDER_MS` goes to 4 h, a backstop only. A core constant: Builder07 reviews every core file in this plan
   (Task C3, and the core files of C2), and the leader runs the `cli-core` receipt.
2. The tile's × is Cancel, with no confirmation.
3. The phone's progress screen is not built: noted under Found. Its E2EE list entry lands (Task D10).
4. 3 clones run and 16 wait per machine.

## Corrections to the spec found while planning

- **E2EE (CLI side):** `cli/src/lib/e2ee/core.ts` is pinned by hash (`core.test.ts`, "interop keystone"). The two
  requests go in `MACHINE_REQUESTS` of `cli/src/lib/e2ee/applicationFrames.ts`, whose `_result`s are sealed with them.
  The Desktop's and the phone's `encrypted_down_types_test.dart` read that list, in both directions: the CLI entry and
  the two app entries must land back to back (C4, then D10 at once).
- **Counts from workspaces** need two more core lines: `core/workspacesLink.ts` answers `count`, and
  `lib/serviceMetrics.ts` lets the clone names through. Both are core files (C2, C3).
- **The backend's copy** of the contract is `backend/src/types/productUsage.ts`, held byte-identical by
  `backend/src/lib/productUsage.test.ts`.
- **Waits:** a service request gets 30 s by default, so the 20 s hold needs no `LONG_ANSWERS` entry. `WsConn.request`
  defaults to 20 s: the Desktop asks the watch with a 30 s timeout.
- **The marker** can name git's pid only after spawn: it is written right after spawn, before the first await.
- **PR CI** runs the CLI specs and the Desktop tests on Linux only. Windows and macOS runs are by hand (Verification).

## Global constraints

- No feature in the core. The core changes are: `PREPARE_FOLDER_MS = 4 * 60 * 60_000`, `WORKSPACES_REQUESTS`, its entry
  in `main.ts` `requestsOf` and the inline `serviceHost.start`, `count` in `workspacesLink.answer`, and the contract and
  `SERVICE_METRICS` names.
- Bounds: ways probed ≤ 5, 15 s each, probe stdout ≤ 64 KB; 3 running / 16 waiting, then `CLONE_BUSY`; stall 120 s
  (`CLONE_STALL_MS`, unchanged); watch held ≤ 20 s, ≤ 1 answer/s per clone, ≤ 16 held per connection, answer < 512 B;
  ended clone kept 60 s; Cancel waits `close` ≤ 10 s; rename retried 5 times, 200 ms apart, on `EPERM`/`EBUSY`.
- No timer runs while there is no clone. A running clone keeps today's pack look every 5 s.
- No URL, alias, path, `owner/name` or git text in a log line or a count. The watch carries `owner/name` and numbers only.
- Copy is exactly the spec's (tables below in D1). Buttons: `Cancel`, `Retry`, `Choose folder`.
- Every UI element follows `desktop/design/desktop-design-system.md`; the doc and gallery change in this PR (D8).
- Platforms: macOS, Linux, Windows.

## The wire contract (both tracks build to this)

### `agent_create` (exists; what changes)

The Desktop sends a repository start to every machine, this computer included, as
`{engine, projectSource: 'remote', repositoryUrl, creationId, …choices}`. Answers are unchanged:
`{creationId, state: 'pending'}` after 5 s, or `created` / `failed {error, detail, access?}`. New `error` values a
clone can fail with: `CLONE_CANCELLED`, `CLONE_UNREACHABLE`, `CLONE_BUSY`, `CLONE_DISK_FULL`, beside today's
`CLONE_FAILED` (with `access: 'denied'` for a refusal), `CLONE_TIMEOUT`, `GIT_UNAVAILABLE`, `PROJECT_EXISTS`,
`INVALID_REPOSITORY`, `SERVICE_UNAVAILABLE`.

`agent_create_status {creationId}` (exists): `{state: 'created', agentId, clonedVia?}` | `{state: 'failed', error,
detail, access?}` | `{state: 'pending', held?}` | `{state: 'unconfirmed'}` | `{state: 'missing'}`.

### `project_clone_watch`

Request: `{repositoryUrl: string, after?: integer ≥ 0}`. `repositoryUrl` is any address `parseGitHubRepository`
takes (`https://github.com/o/n(.git)`, `git@<host>:o/n(.git)`, `o/n`), ≤ 2048 chars. The destination is
`<projectsRoot>/<name>`, as the create's.

Answer: `{revision: integer ≥ 0, clone: Clone | null}`.

```ts
type ClonePhase = 'waiting' | 'connecting' | 'receiving' | 'resolving' | 'checking_out' | 'done' | 'failed' | 'cancelled'
interface Clone {
  repository: string            // 'owner/name', never the URL
  phase: ClonePhase
  ahead?: number                // waiting only: clones queued before it (0 = next)
  percent?: number              // integer 0-100; receiving and resolving
  bytes?: number                // integer bytes received so far; receiving, resolving, checking_out
  secondsLeft?: number          // receiving, once percent ≥ 5; > 120 rounded to a whole minute
  failure?: { code: string; detail: string }   // failed only; the create's own code and words (detail ≤ 200 chars)
}
```

- `revision` is the registry's counter, stamped on a clone each time it changes; `0` when `clone` is null. It never
  goes back within one workspaces process.
- Answered at once when `after` is absent or differs from the current revision. Otherwise held until the revision
  changes, else answered after 20 s with the same revision. A clone's revision changes at most once a second; a move to
  `done`, `failed` or `cancelled` changes it at once.
- `clone` is null when no clone into that destination is running, waiting, or ended in the last 60 s.
- Errors: `{error: 'OWNER_REQUIRED'}` (asker not owner), `{error: 'INVALID_REPOSITORY'}`, `{error: 'TOO_MANY_WATCHES'}`
  (a 17th held watch on one connection; the asker waits 10 s, then asks again), `{error: 'UNSUPPORTED'}` (an older
  CLI), `{error: 'SERVICE_UNAVAILABLE'}` / `{error: 'SERVICE_FAILED'}` (workspaces down or failing).
- A held watch is answered and dropped when its connection closes (the request's `closed` signal).
- The Desktop asks with `timeout: Duration(seconds: 30)`.

### `project_clone_cancel`

Request: `{repositoryUrl}`. Answer: `{cancelled: true}` when a running or waiting clone into that destination was
stopped, `{cancelled: false}` when there was none. Errors: `OWNER_REQUIRED`, `INVALID_REPOSITORY`, `UNSUPPORTED`,
`SERVICE_UNAVAILABLE`. Every create waiting on that clone then answers `failed` with `CLONE_CANCELLED`.

### The Desktop's follow (one per clone tile)

1. Send `agent_create`, and `agent_create_status` beside it until the machine holds the start: only then does the tile
   go on the desk. `created` or `failed`: done (step 4). `pending`, or no answer within its timeout: go on.
2. Watch with `after` = the last revision. On each answer, repaint. On `done`, `failed`, `cancelled` or `clone: null`,
   ask `agent_create_status` once (step 3). On `UNSUPPORTED` (an older CLI) or `OWNER_REQUIRED` (a guest's start),
   show no numbers and no Cancel, and ask `agent_create_status` every 10 s. On `TOO_MANY_WATCHES`, `SERVICE_UNAVAILABLE`, `SERVICE_FAILED`, a timeout or an
   answer without an integer `revision`, keep the last numbers and watch again after 10 s.
3. `agent_create_status`: `created` fills the tile; `failed` shows the failure line; `pending` goes back
   to step 2; `missing` shows `This start is no longer on <machine>.` with Retry, unless it was asked while the create was
   out; `unconfirmed` goes back to step 2 while the clone runs, then shows `Lost track of this start on <machine>. It may
   be running there.` with Retry.
4. Every timer and request of the follow ends when its tile closes or the app is disposed.

## Review focus

1. **A clone asked for while startup cleanup runs.** Cleanup removes every staging; a prepareFolder that arrives
   meanwhile must wait for it, or its new staging is deleted under git. Test in C11.
2. **Cancel racing the end.** Cancel arriving while the rename runs, or after `done`: the folder is either in place and
   the create `created`, or gone and `CLONE_CANCELLED`, never a half-moved folder. Test in C9.
3. **A reused pid after a crash.** Cleanup must not kill a process that reuses git's old pid (another image or another
   start marker). Test in C6.
4. **A watch storm.** A client that gets an instant answer every time (malformed, `clone: null` with `after: 0`,
   `TOO_MANY_WATCHES`) must not loop at network speed. Tests in C9 (`clone: null` with `after: 0` is held) and D2
   (the 10 s back-off).
5. **A credential in an address.** `https://x-access-token:…@github.com/o/n` pasted: no log line, count, watch answer or
   marker holds it. Test in C11 (and C1 for `logAttempt`).

---

# Track CLI

Commands for every CLI task run in `cli/` of the task's worktree. `npm run typecheck` before each commit.

### Task C1: `logAttempt` names no repository or alias

- **Effort:** medium. **Depends on:** none.
- **Files:** `cli/src/lib/gitProjectFolder.ts` (`logAttempt`), `cli/src/lib/gitProjectFolder.spec.ts`.
- [ ] **Red:** `gitProjectFolder.spec.ts` › "a failed way in is logged by transport only": a clone of
  `git@gh-work:acme/secret-repo.git` refused, then cloned over `https`, through `prepareGitFolder` with a fake `clone`.
  Every `console.info` line matches `/^\[project\] clone over (https|ssh|ssh alias): \S+$/`, and none contains `acme`,
  `secret-repo` or `gh-work`.
- [ ] Run `npx vitest run src/lib/gitProjectFolder.spec.ts -t "logged by transport"`: FAIL (the line names
  `acme/secret-repo` and the alias).
- [ ] **Code:** `logAttempt(url: string, outcome: string): void` logs `[project] clone over <https|ssh|ssh alias>:
  <outcome>`.
- [ ] **Done:** the spec file passes.
- [ ] Commit (red, then green).

### Task C2: The clone's measures in the contract

- **Effort:** medium. **Depends on:** none. **Core files:** `productUsageContract.ts`, `serviceMetrics.ts` (Builder07).
- **Files:** `cli/src/lib/productUsageContract.ts`, `backend/src/types/productUsage.ts` (byte-identical copy),
  `cli/src/lib/serviceMetrics.ts`, `cli/src/lib/productUsageSignals.spec.ts`, `cli/src/lib/serviceMetrics.spec.ts`
  (create if absent), `backend/src/lib/productUsage.test.ts`.
- **Produces:** `PRODUCT_USAGE_CLONE_METRICS` (exported, `as const`), spread into `PRODUCT_USAGE_METRICS`:
  `clone_started`, `clone_ok`, `clone_failed`, `clone_cancelled`, `clone_ok_under_1m`, `clone_ok_1m_to_5m`,
  `clone_ok_5m_to_15m`, `clone_ok_over_15m`, `clone_failed_{access,host_key,unreachable,stalled,git_missing,exists,
  disk_full,busy,other}`, `clone_via_https`, `clone_via_ssh`, `clone_via_alias`, `clone_waited`, `clone_joined`.
  `LAUNCH_ERROR_CODES` gains `clone_cancelled`, `clone_unreachable`, `clone_busy`, `clone_disk_full`.
  `SERVICE_METRICS` includes every `PRODUCT_USAGE_CLONE_METRICS` name.
- [ ] **Red:** `productUsageSignals.spec.ts` › "names the clone's own refusals": `launchErrorCode('CLONE_BUSY')` is
  `'clone_busy'`, and the same for the other three. `serviceMetrics.spec.ts` › "a workspaces process may count its
  clones": `SERVICE_METRICS.has('clone_ok_5m_to_15m')` and `.has('clone_failed_host_key')`.
  `backend/src/lib/productUsage.test.ts` › "names the clone's measures": `PRODUCT_USAGE_METRICS` contains all 25 names.
- [ ] Run `npx vitest run src/lib/productUsageSignals.spec.ts src/lib/serviceMetrics.spec.ts` and
  `cd ../backend && npx vitest run src/lib/productUsage.test.ts`: FAIL.
- [ ] **Code:** the lists above; copy the contract file to the backend's path byte for byte.
- [ ] **Done:** both runs pass, including "keeps the client and server vocabulary identical".
- [ ] Commit.

### Task C3: Core seams (Builder07 reviews; the leader runs the `cli-core` receipt)

- **Effort:** high. **Depends on:** none.
- **Files:** `cli/src/core/workspacesLink.ts`, `cli/src/core/workspacesLink.spec.ts`, `cli/src/core/api.ts`,
  `cli/src/core/api.spec.ts`, `cli/src/core/main.ts`.
- **Produces:** `export const WORKSPACES_REQUESTS = ['project_clone_watch', 'project_clone_cancel'] as const` in
  `core/api.ts` (beside the other `*_REQUESTS`, with a one-line doc comment). `main.ts`: `workspaces:
  WORKSPACES_REQUESTS` in `requestsOf`; the inline `serviceHost.start('workspaces', …)` passes `WORKSPACES_REQUESTS`.
  `PREPARE_FOLDER_MS = 4 * 60 * 60_000`, its comment saying a queued clone's wait counts and the stall watchdog is the
  real stop. `createWorkspacesLink(core: Pick<CoreApi, 'agents' | 'count'>, …)`; `answer('count', payload)` returns
  `answerCount(core, payload)`.
- [ ] **Red:** `workspacesLink.spec.ts` › "a create waits up to four hours for its folder": `prepareFolder` calls `call`
  with `waitMs === 14_400_000`. › "hands on a counter a service may count": `answer('count', {metric:
  'agent_browser_enabled'})` is `{ok: true}` and `core.count` got it; `{metric: 'made_up'}` is
  `{error: 'INVALID_REQUEST'}`. `api.spec.ts` › "workspaces answer the apps two requests, no other service's":
  `WORKSPACES_REQUESTS` equals the two names, and neither is in any other `*_REQUESTS` list.
- [ ] Run `npx vitest run src/core/workspacesLink.spec.ts src/core/api.spec.ts`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** both specs pass; `npm run test:core` passes on macOS (the leader's receipt).
- [ ] Commit.

### Task C4: The two requests are sealed over the relay (CLI side)

- **Effort:** medium. **Depends on:** none. **Lands with:** D10, back to back.
- **Files:** `cli/src/lib/e2ee/applicationFrames.ts` (`MACHINE_REQUESTS`, with a one-line comment: what a person typed
  and which repository they clone), `cli/src/lib/e2ee/applicationFrames.spec.ts`.
- [ ] **Red:** › "seals a clone's watch and cancel both ways": `encryptDownFrame('project_clone_watch')`,
  `encryptDownFrame('project_clone_cancel')`, `encryptRpcResult('project_clone_watch_result')` and
  `encryptRpcResult('project_clone_cancel_result')` are true.
- [ ] Run `npx vitest run src/lib/e2ee/applicationFrames.spec.ts`: FAIL.
- [ ] **Code:** the two names in `MACHINE_REQUESTS`.
- [ ] **Done:** the spec and `src/lib/e2ee/core.test.ts` (pinned hash unchanged) pass.
- [ ] Commit.

### Task C5: Git's progress read into numbers

- **Effort:** high. **Depends on:** none.
- **Files:** create `cli/src/lib/cloneProgress.ts`, `cli/src/lib/cloneProgress.spec.ts`.
- **Produces:**
  - `export type ClonePhase` (the eight phases of the contract).
  - `export interface CloneNumbers { phase: 'receiving' | 'resolving'; percent: number; bytes?: number; bytesPerSecond?: number }`.
  - `export function readProgressLine(line: string): CloneNumbers | null`: `Receiving objects: 48% (…), 1.30 GiB |
    5.00 MiB/s` gives receiving, 48, bytes and rate (KiB/MiB/GiB are binary); `Resolving deltas: 92% (…)` gives
    resolving, 92; anything else null.
  - `export function progressLines(): (chunk: string) => CloneNumbers[]`, which splits on `\r` and `\n` and keeps a
    partial line for the next chunk.
  - `export function secondsLeft(bytes: number, percent: number, bytesPerSecond: number): number | undefined`:
    undefined below 5 %, or when the rate is 0; else `(bytes / (percent / 100) - bytes) / rate`, rounded to a whole
    minute above 120 s.
- [ ] **Red:** › "reads git's receiving and resolving lines": the two lines above, a `\r`-joined redraw of three
  percents in one chunk (three results), a line split across two chunks (one result), `remote: Counting objects` and a
  `fatal:` line (none). › "time left": `secondsLeft(1.3e9, 4, 5e6)` undefined; `secondsLeft(1e9, 50, 5e6)` is `180`;
  `secondsLeft(1e8, 50, 1e6)` is `100`.
- [ ] Run `npx vitest run src/lib/cloneProgress.spec.ts`: FAIL (no module).
- [ ] **Code** as above.
- [ ] **Done:** the spec passes.
- [ ] Commit.

### Task C6: The staging's marker, and cleanup after a crash

- **Effort:** xhigh (kills processes; pid reuse). **Depends on:** none.
- **Files:** create `cli/src/lib/cloneStaging.ts`, `cli/src/lib/cloneStaging.spec.ts`,
  `cli/src/lib/cloneStaging.real.spec.ts`.
- **Produces:**
  - `export const STAGING_PREFIX = '.harness-clone-'`.
  - `export async function writeCloneMarker(staging: string, pid: number, rows?: () => Promise<ProcessRow[] | null>): Promise<void>`:
    writes `<staging>/owner.json` `{pid, executable, startMarker}` from `readProcessRows()` (`lib/processTable.ts`).
    No URL. A pid with no row writes `{pid}`.
  - `export async function cleanCloneStagings(root: string, deps?: { rows?: …; stopTree?: typeof stopTree; now?: () => number }): Promise<{ killed: number; removed: number }>`:
    for each `<root>/.harness-clone-*`: a marker whose pid's row has the same `executable` and `startMarker` gets
    `stopTree(pid)`; then every staging with a marker is removed; one without a marker is removed when its mtime is
    over 1 h old. Unreadable or malformed markers count as no marker.
- [ ] **Red** (`cloneStaging.spec.ts`, fake rows and `stopTree`): › "kills a live marked group, then removes every
  staging"; › "never kills a reused pid": the row's `startMarker` or `executable` differs: `stopTree` not called, the
  staging still removed; › "keeps an unmarked staging under an hour old, removes an older one"; › "a marker holds no
  address": `owner.json` keys are a subset of `pid, executable, startMarker`.
  `cloneStaging.real.spec.ts` › "a crashed clone's group is stopped": spawn a `node` script in its own group that
  spawns a child and both sleep; write its marker; `cleanCloneStagings` ends both pids (polled with `processExists`,
  bounded 5 s) and removes the staging. Runs on macOS, Linux and Windows.
- [ ] Run `npx vitest run src/lib/cloneStaging.spec.ts src/lib/cloneStaging.real.spec.ts`: FAIL (no module).
- [ ] **Code** as above.
- [ ] **Done:** both pass.
- [ ] Commit.

### Task C7: The way-in probe

- **Effort:** high. **Depends on:** none (shares `gitProjectFolder.ts` with C1 and C8: the queue runs them in turn).
- **Files:** `cli/src/lib/gitProjectFolder.ts`, `cli/src/lib/gitProjectFolder.spec.ts`.
- **Produces:**
  - `export const PROBE_MS = 15_000`.
  - `export async function probeWayIn(url: string, options?: { git?: string; env?: NodeJS.ProcessEnv; deadlineMs?: number }): Promise<void>`:
    `git ls-remote --heads -- <url> HEAD`, the clone's environment (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=Never`,
    `ssh -oBatchMode=yes -oConnectTimeout=10`), `ownProcessGroup()`, stdout discarded after 64 KB, `stopTree` at the
    deadline. Throws `cloneFailure(stderr)` (access, host key, other), `CLONE_UNREACHABLE` ("Could not reach GitHub.
    Check the connection, then retry.") on the deadline or a failure that is neither, `GIT_UNAVAILABLE` when git cannot
    start.
  - `prepareGitFolder`'s loop probes each way in `cloneAttempts` order (aliases read after the first refusal, as
    today), moves on after an access or host-key refusal, stops at `CLONE_UNREACHABLE`, and runs **one** clone by the
    first way that answers. `options.probe` replaces `probeWayIn` in tests.
- [ ] **Red:** › "a refusal moves to the next way; one clone by the first that answers": fake probe refuses https,
  answers ssh: the fake `clone` is called once, with the ssh URL. › "a hung probe ends the start": `probeWayIn` with a
  fake `git` script that sleeps and `deadlineMs: 200` rejects `CLONE_UNREACHABLE` within 2 s, and its group is gone.
  › "at most five ways": every probe refuses, three aliases plus two more offered: probes ≤ 5, clone never called, the
  error is the refusal. › "a network failure ends here": the first probe fails `Could not resolve host`: no second
  probe, `CLONE_UNREACHABLE`.
- [ ] Run `npx vitest run src/lib/gitProjectFolder.spec.ts`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** the spec passes (today's clone cases updated to the probe-first order).
- [ ] Commit.

### Task C8: One clone: progress, marker, long paths, the move into place

- **Effort:** high. **Depends on:** C5, C6.
- **Files:** `cli/src/lib/gitProjectFolder.ts`, `cli/src/lib/gitProjectFolder.spec.ts`.
- **Produces:**
  - `export interface RunningGit { pid: number | undefined; closed: Promise<void> }`.
  - `cloneRepository(url, destination, gitEnv?, options: { git?; stallMs?; lookMs?; onProgress?: (n: CloneNumbers | { phase: 'checking_out'; bytes: number }) => void; onSpawn?: (git: RunningGit) => void })`
    — the same partial, single-branch clone. `onSpawn` is called right after spawn (before any await), with the pid
    and a promise of git's `close`; the caller writes the marker there (`writeCloneMarker(staging, pid)`) and keeps the
    handle for Cancel (C10). After `Resolving deltas: 100%`, each pack look's growth reports
    `{phase: 'checking_out', bytes}`. Windows adds `-c core.longpaths=true`.
  - `cloneFailure` maps `No space left on device` to `CLONE_DISK_FULL` ("<the machine>'s disk is full" is the
    Desktop's line; the CLI's detail: "The disk is full. Free some space, then retry.").
  - `export async function moveIntoPlace(checkout: string, destination: string, options?: { rename?: typeof rename; tries?: number; gapMs?: number }): Promise<void>`:
    one rename; on Windows `EPERM`/`EBUSY` retried 5 times, 200 ms apart, then `CLONE_FAILED`.
- [ ] **Red:** › "progress lines reach onProgress": a fake `git` script prints three `Receiving objects` redraws and a
  `Resolving deltas` line: `onProgress` gets 10, 50, 100 receiving then resolving. › "the marker is written before git
  ends": `owner.json` exists while the fake git sleeps. › "a scanner holding a file is waited out": fake `rename`
  throws `EBUSY` twice then succeeds (platform forced `win32`): the folder is in place; five `EPERM`s: `CLONE_FAILED`.
  › "a full disk says so": `cloneFailure('fatal: … No space left on device')` code `CLONE_DISK_FULL`. › "long paths on
  Windows": the fake git's argv has `-c core.longpaths=true` when the platform is `win32` only.
- [ ] Run `npx vitest run src/lib/gitProjectFolder.spec.ts`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** the spec passes; the stall case (`stallMs` small) still passes.
- [ ] Commit.

### Task C9: The clone registry: admission, joining, watch, Cancel, measures

- **Effort:** xhigh (concurrency). **Depends on:** C2, C5.
- **Files:** create `cli/src/lib/projectClones.ts`, `cli/src/lib/projectClones.spec.ts`.
- **Interfaces:**
  - Consumes: `ClonePhase`, `CloneNumbers`, `secondsLeft` (C5); `RepositoryAccessError`, `RepositoryHostKeyError`,
    `ProjectFolderError` (exist); `PRODUCT_USAGE_CLONE_METRICS` names (C2).
  - Produces:
    ```ts
    export const CLONES_RUNNING = 3, CLONES_WAITING = 16, WATCH_HOLD_MS = 20_000, WATCHES_PER_CONNECTION = 16,
      ENDED_KEPT_MS = 60_000, CANCEL_CLOSE_MS = 10_000
    export interface CloneJob { destination: string; repository: string /* owner/name */; url: string }
    export interface CloneRun {           // what the runner gives back for one clone
      done: Promise<{ cwd: string; via: 'https' | 'ssh' | 'alias'; alias?: string }>
      stop(): Promise<void>               // stopTree, then `closed` waited ≤ CANCEL_CLOSE_MS, then the staging removed
    }
    export interface CloneProgressUpdate { phase: ClonePhase; numbers?: CloneNumbers; bytes?: number }
    export function createProjectClones(deps: {
      run: (job: CloneJob, progress: (update: CloneProgressUpdate) => void) => CloneRun
      count?: (metric: ProductUsageMetric) => void
      log?: (line: string) => void
      now?: () => number
      ready?: Promise<void>             // startup cleanup; nothing is admitted before it settles
    }): {
      prepare(job: CloneJob, sameRepository: (url: string) => Promise<boolean>): Promise<{ cwd: string; alias?: string }>   // throws ProjectFolderError
      watch(destination: string, after: number | undefined, asker: { connection?: string }, closed?: AbortSignal):
        Promise<{ revision: number; clone: WatchedClone | null } | { error: 'TOO_MANY_WATCHES' }>
      cancel(destination: string): Promise<{ cancelled: boolean }>
      stop(): Promise<void>             // the service stopping: every clone cancelled
    }
    ```
    `WatchedClone` is the contract's `Clone`.
- **Rules** (each a test): a start for a destination being cloned from the same repository joins it (`clone_joined`);
  from another, `PROJECT_EXISTS`. 3 run, 16 wait in order with `ahead`, the 20th is `CLONE_BUSY` ("19 repositories
  are cloning on this computer. Retry when one ends.": the refusal comes only at 3 + 16); the next waiting one starts when one ends. Revision rules and
  hold as the contract. `clone: null` with `after: 0` is held, not answered at once. Cancel of a waiting clone leaves
  the queue with no `run`; of a running one calls `stop()`; every waiter of it rejects `CLONE_CANCELLED`; a second
  Cancel answers `{cancelled: false}`. Cancel after `done` answers false and leaves the folder. An ended clone is kept
  60 s, then dropped (`clone: null`). No timer is pending when the registry is empty. Counts: `clone_started`,
  `clone_waited`, `clone_joined`, `clone_ok` with its bucket, `clone_via_*`, `clone_failed` with its kind (access from
  `RepositoryAccessError`, host_key from `RepositoryHostKeyError`, unreachable, stalled = `CLONE_TIMEOUT`, git_missing,
  exists, disk_full, busy, other), `clone_cancelled`. One log line per end: `[project] clone ok over ssh in 3m` /
  `[project] clone failed: ProjectFolderError CLONE_TIMEOUT`.
- [ ] **Red** (`projectClones.spec.ts`, fake `run`, fake clock): › "the fourth clone waits and the twentieth is
  refused"; › "two starts of one repository share one clone" (`run` called once, both resolve the same cwd); › "another
  repository into the same folder is refused"; › "a watch answers at once, then on change, else after 20 s"; › "no more
  than one answer a second per clone" (50 progress updates in 1 s: one revision step); › "an answer is under 512 bytes"
  (`JSON.stringify` of the largest clone with a 200-char detail); › "a 17th watch on one connection is refused, a 17th
  on another is held"; › "a closed connection's watch is answered and dropped"; › "Cancel stops a running clone and
  fails every waiter CLONE_CANCELLED"; › "Cancel of a waiting clone runs nothing"; › "Cancel racing the move: the folder
  is in place and created, or not there and cancelled" (Review focus 2); › "an ended clone is watched for 60 s, then
  null"; › "nothing is admitted before startup cleanup" (`ready` pending: `run` not called); › "an idle registry holds
  no timer" (`vi.getTimerCount() === 0`); › "counts and logs name no repository" (every count is in
  `PRODUCT_USAGE_CLONE_METRICS`; no log line contains the `owner/name` or URL).
- [ ] Run `npx vitest run src/lib/projectClones.spec.ts`: FAIL (no module).
- [ ] **Code** as above.
- [ ] **Done:** the spec passes.
- [ ] Commit.

### Task C10: Cancel kills git's whole tree (real processes)

- **Effort:** high. **Depends on:** C8, C9.
- **Files:** create `cli/src/lib/projectClones.real.spec.ts`; `cli/src/lib/gitProjectFolder.ts` (`cloneRun`, the
  runner C11 hands the registry).
- **Produces:** `export function cloneRun(job: CloneJob, progress: (u: CloneProgressUpdate) => void, options?: { root?: string; git?: string; cloneFallback?: boolean; probe?: typeof probeWayIn }): CloneRun`
  — probe (C7), staging + marker (C6), clone (C8), `moveIntoPlace`; `stop()` = `stopTree(pid)`, `closed` waited ≤ 10 s,
  staging removed.
- [ ] **Red:** › "Cancel ends a fake git and the child it started, and leaves no staging": a fake `git` script (node,
  started through `cloneRun` with `options.git`) answers the probe, then on `clone` spawns a child, writes both pids to
  a file, prints progress and sleeps. `cancel()` resolves `{cancelled: true}` within 11 s; both pids are gone
  (`processExists`, polled, bounded 5 s); no `.harness-clone-*` under the root; the create rejects `CLONE_CANCELLED`.
  Runs on macOS, Linux and Windows.
- [ ] Run `npx vitest run src/lib/projectClones.real.spec.ts`: FAIL.
- [ ] **Code:** `cloneRun` as above.
- [ ] **Done:** passes on this Mac; the Windows run is in Verification.
- [ ] Commit.

### Task C11: Workspaces serve the clone (in-process and in its own process)

- **Effort:** xhigh (security: owner only, outside input; 100 % coverage gate). **Depends on:** C3, C6, C9, C10.
- **Files:** `cli/src/services/workspaces.ts`, `cli/src/services/workspaces.spec.ts`,
  `cli/src/services/workspacesProcess.ts`, `cli/src/services/workspacesProcess.spec.ts`,
  `cli/src/lib/gitProjectFolder.ts` (`gitFolderAnswer` takes the registry for `source: 'remote'`).
- **Produces:**
  - `startWorkspaces(core, ports): ServiceRequests` returns `{project_clone_watch, project_clone_cancel}`. Each:
    `asker.owner` else `{error: 'OWNER_REQUIRED'}`; `repositoryUrl` a string ≤ 2048 that `parseGitHubRepository`
    reads, else `{error: 'INVALID_REPOSITORY'}`; `after` an integer ≥ 0 or absent, else `INVALID_REPOSITORY`. The
    destination is `join(projectsRoot(), name)`.
  - At start: `cleanCloneStagings(projectsRoot())`, its promise the registry's `ready`. `stop()` stops the registry.
  - `prepareFolder` for `source: 'remote'` goes through `registry.prepare`, with `cloneFallback` as today (a guest's
    start: one way, no alias).
  - Counts through `core.count`. In its own process, `workspacesCoreApi` gets `count` as `agentBrowserProcess.ts:99`
    (`ask('count', {metric})`, losses ignored); `runWorkspacesService`'s `requests` add the two app requests; its
    `onConnectionClosed` is not needed (the `closed` signal ends a held watch).
- [ ] **Red:** `workspaces.spec.ts` › "a guest is refused the watch and the cancel" (`{owner: false}` →
  `OWNER_REQUIRED`); › "a malformed address or revision is refused" (`42`, `''`, 3000 chars, `after: -1`,
  `after: 1.5`); › "a clone asked for during startup cleanup waits for it" (Review focus 1: cleanup pending, a
  prepareFolder's `run` not called; cleanup done, it runs; its staging survives); › "an address with a credential
  reaches no log, count or answer" (Review focus 5: `https://x-access-token:ghp_abc@github.com/o/n`; captured
  `console.*`, counts and watch answers hold neither `ghp_abc` nor `x-access-token`). `workspacesProcess.spec.ts` ›
  "answers the apps' clone requests and counts through the core": `Object.keys(options.requests)` includes both;
  a `count` reaches `core.query('count', …)`.
- [ ] Run `npx vitest run src/services/workspaces.spec.ts src/services/workspacesProcess.spec.ts`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** both pass; `npm run test:core` passes (100 % on `src/services/`).
- [ ] Commit.

### Task C12: End to end: a slow fake git, Cancel, a stall, the edge host killed

- **Effort:** high. **Depends on:** C3, C11. The track's acceptance test: one commit, no red of its own (it is red on
  any head without C11). A failure it finds goes back to the task that owns the code, with a red test there.
- **Files:** create `cli/e2e/cloneProgress.e2e.ts`.
- **Setup:** `IsolatedDaemon` and `LocalClient` as `e2e/workspacesFolders.e2e.ts`; a local bare repository reached as
  `https://github.com/e2e/<name>.git` through the home's `insteadOf`. A `git` shim on the daemon's PATH: `ls-remote`
  answers; `clone` of `slow-repo` prints `Receiving objects` from 0 to 100 % over ~6 s and `Resolving deltas`, starts
  one child `sleep 600` (pid to a file) and then runs the real clone; `clone` of `stalled-repo` prints one line, starts
  the child and sleeps. No fixed sleeps in the test: every wait is `until(…)`.
- [ ] **Test:**
  › "a repository start is watched to its end": `agent_create` → `pending`; `project_clone_watch` answers with rising
  `percent` and `repository: 'e2e/slow-repo'`, then `done`; `agent_create_status` → `created`; the folder exists; no
  `.harness-clone-*`.
  › "Cancel stops git and its child": watch to `receiving`, `project_clone_cancel` → `{cancelled: true}`; status
  `failed` `CLONE_CANCELLED`; the shim's pids gone; no staging.
  › "a stalled clone stops at the watchdog": `stalled-repo` → status `failed` `CLONE_TIMEOUT` after the 120 s window
  (test timeout 240 s); pids gone; no staging.
  › "the edge host killed mid-clone": kill the edge pid (from the log, as `workspacesFolders.e2e.ts`); the create
  fails `SERVICE_UNAVAILABLE`; after the master restarts the edge host, the shim's pids are gone and no staging remains.
  › "the log names no repository": no `[project]` line contains `e2e/`, `slow-repo` or `github.com`.
- [ ] Run `npm run test:e2e -- e2e/cloneProgress.e2e.ts`: PASS.
- [ ] **Done:** passes on this Mac; PR CI's `linux-e2e` runs it on Linux.
- [ ] Commit.

---

# Track Desktop

Commands for every Desktop task run in `desktop/` of the task's worktree: `flutter test <files>` for its tests and
`flutter analyze` before each commit.

### Task D1: The clone tile's model, words and view

- **Effort:** high. **Depends on:** none.
- **Files:** create `desktop/lib/state/clone_pane.dart`, `desktop/lib/widgets/clone_pane_view.dart`,
  `desktop/test/clone_pane_model_test.dart`.
- **Produces:**
  - `enum ClonePhase { waiting, connecting, receiving, resolving, checkingOut, done, failed, cancelled }` (wire names
    as the contract's, `checking_out` for `checkingOut`).
  - `class ClonePane { final String machineId; final String creationId; final String repository /* owner/name */; final String repositoryUrl; final Map<String, dynamic> choices; final PaneSplitRequest? split; final HarnessPlacement? placement; int attempt; }`
    (`choices` are `createAgent`'s, for Retry; `split`/`placement` for Choose folder).
  - `class CloneProgress { final ClonePhase phase; final int? ahead, percent, bytes, secondsLeft; final int revision; static CloneProgress? fromWatch(Map<String, dynamic> answer); }`
    — null for an answer without an integer `revision`; unknown phases read as `connecting`.
  - `String cloneHeadline(CloneProgress? p, String repository, String engineLabel)`; `String? cloneDetail(CloneProgress p)`;
    `String cloneFailureLine({required String code, String? detail, bool accessDenied = false, required String machine, required String repository})`.
  - `class ClonePaneView extends StatelessWidget` (`repository`, `machine`, `progress`, `failure`, `supportsCancel`,
    `onCancel`, `onRetry`, `onChooseFolder`). Body 13 for the line, metadata 12 with tabular figures under it, a
    determinate bar for receiving and resolving, an indeterminate bar for connecting and checking_out, a spinner for
    done, nothing that animates while waiting. Keys: `clone-pane-cancel`, `clone-pane-retry`, `clone-pane-choose-folder`.
- **Copy (exact):**

  | Phase | Line | Under it | Buttons |
  | --- | --- | --- | --- |
  | waiting | `Waiting to clone owner/big-repo` | `2 ahead` (0: `Next`) | Cancel |
  | connecting | `Cloning owner/big-repo` | indeterminate bar | Cancel |
  | receiving | `Cloning owner/big-repo` | bar, `48% · 1.3 GB · 2m left` (parts absent are left out) | Cancel |
  | resolving | `Cloning owner/big-repo` | bar, `Resolving · 92%` | Cancel |
  | checking_out | `Cloning owner/big-repo` | indeterminate bar, `Checking out · 1.4 GB` | Cancel |
  | done | `Starting Claude Code` (the engine's label) | spinner | none |
  | failed | the failure line | none | Retry (blue), Choose folder |

  Bytes in decimal units as `formatHarnessMemory` (`1.3 GB`, `480 MB`). Time left: `Nm left`, `N` = seconds / 60
  rounded, at least 1; from 60 minutes `1h 5m left`. `supportsCancel` false (an older CLI): no numbers, no Cancel.

  | Failure | Line |
  | --- | --- |
  | `CLONE_FAILED` with `access: 'denied'` | `No access to owner/big-repo on Mac Studio.` |
  | host key (`CLONE_FAILED`, detail names the SSH host key) | `Mac Studio doesn't trust GitHub's SSH key. Run ssh -T git@github.com there, then retry.` |
  | `CLONE_UNREACHABLE` | `Could not reach GitHub from Mac Studio. Check the connection, then retry.` |
  | `CLONE_TIMEOUT` | `Cloning stopped making progress. Check the connection, then retry.` |
  | `GIT_UNAVAILABLE` | `Git isn't installed on Mac Studio. Install it, then retry.` |
  | `PROJECT_EXISTS` | `big-repo already exists in your projects. Choose it as a folder.` |
  | `CLONE_DISK_FULL` | `Mac Studio's disk is full. Free some space, then retry.` |
  | `CLONE_BUSY` | `Mac Studio is cloning 19 repositories. Retry when one ends.` (19 = 3 running + 16 waiting, fixed) |
  | `SERVICE_UNAVAILABLE` | `Harness restarted while cloning. Retry.` |
  | `missing` (status) | `This start is no longer on Mac Studio.` |
  | other | the CLI's detail, as today |

- [ ] **Red** (`clone_pane_model_test.dart`): › "reads a watch answer" (each phase; a malformed answer is null; a
  `percent` of `"48"` is dropped); › "every phase's words" (the table, with and without each number); › "every failure's
  line" (the table); › "the view offers what its phase allows" (pump `ClonePaneView` per phase: Cancel present while
  cloning and absent when `supportsCancel` is false; Retry and Choose folder only when failed).
- [ ] Run `flutter test test/clone_pane_model_test.dart`: FAIL (no library).
- [ ] **Code** as above.
- [ ] **Done:** passes; `flutter analyze` clean.
- [ ] Commit.

### Task D2: The tile comes at once and follows the clone (the red test goes green)

- **Effort:** xhigh (pane state, a follow with timers). **Depends on:** D1.
- **Files:** `desktop/lib/state/terminal_pane.dart` (`ClonePane? clone`), create
  `desktop/lib/state/clone_pane_follow.dart`, `desktop/lib/state/app_state.dart`, `desktop/lib/widgets/pane_grid.dart`,
  `desktop/lib/widgets/pane_name.dart`, `desktop/lib/widgets/pane_list.dart`, `desktop/lib/widgets/workspace_welcome.dart`,
  `desktop/lib/state/new_harness.dart` (remove `_sayWhenCloning`), `desktop/lib/widgets/new_agent_dialog.dart` (remove
  `Cloning and starting…`), `desktop/test/clone_pane_test.dart`, `desktop/test/clone_pane_follow_test.dart` (create),
  `desktop/test/new_harness_project_paste_test.dart` (its `Cloning org/repo…` status cases go: the box closes at once).
- **Produces:**
  - `class ClonePaneFollow extends ChangeNotifier` (`clone_pane_follow.dart`): `ClonePaneFollow({required ClonePane clone, required Future<Map<String, dynamic>> Function(String type, Map<String, dynamic> payload, Duration timeout) request, required void Function(Map<String, dynamic> created) onCreated, Duration retryAfter = const Duration(seconds: 10)})`;
    `CloneProgress? progress`; `({String code, String? detail, bool accessDenied})? failure`; `bool supportsCancel`;
    `void start()`; `void dispose()`. It runs the contract's "Desktop's follow".
  - `AppNotifier`: for a repository source that is not `creation.background`, `_create` places a tile with `clone` set
    where the create's pane would go (`_creationPlacementError`, `split`, `placement`, new-tab rules of
    `app_state.dart:16087-16109`), starts its `ClonePaneFollow`, and returns null, so New Harness and the box close as on
    any success. This computer gets `projectSource: 'remote'` like any machine (no local preparation for a repository).
    On `created`, the agent goes into the same tile (`assignAgentToPane(pane.id, …)`) with what today's success does
    (`_upsertAgent`, project history, `harnessStats`, `Cloned via <alias>`). `Map<int, ClonePaneFollow> _cloneFollows`,
    disposed with the tile and the app.
  - A tile with `clone` set is never read as "about the machine" in `pane_grid`, `pane_list`, `pane_name`,
    `workspace_welcome`: its header shows `big-repo` and the machine.
  - `_creationFailureMessage` and `refusedBeforeLaunch` know `CLONE_CANCELLED`, `CLONE_UNREACHABLE`, `CLONE_BUSY`,
    `CLONE_DISK_FULL` (the background path).
- [ ] **Red:** the committed `clone_pane_test.dart` test (fails today at "Start closes New Harness"). Add to it: ›
  "this computer's repository start goes to its daemon, which clones" (a local `isLocalMachine` fixture: the request is
  `agent_create` with `projectSource: 'remote'` and no `cwd`; nothing is cloned by the app); › "the agent fills the
  same tile" (complete the create `created`: the tile id is unchanged and its `agentId` is set). Add
  `clone_pane_follow_test.dart`: › "watches with the last revision and repaints on each answer"; › "an older CLI: no
  numbers, no Cancel, status every 10 s" (`UNSUPPORTED`); › "a malformed answer or TOO_MANY_WATCHES waits 10 s before the
  next watch" (fake async: exactly one request in 9 s); › "the end asks agent_create_status once" (`done`, `failed`,
  `cancelled`, `clone: null`); › "pending goes back to watching"; › "dispose ends every timer".
- [ ] Run `flutter test test/clone_pane_test.dart test/clone_pane_follow_test.dart`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** both pass, with `test/new_harness_project_paste_test.dart`, `test/harness_placement_test.dart`,
  `test/new_agent_project_folder_test.dart` and `test/project_exists_test.dart`.
- [ ] Commit.

### Task D3: Cancel, and × as Cancel

- **Effort:** high. **Depends on:** D2.
- **Files:** `desktop/lib/state/clone_pane_follow.dart`, `desktop/lib/state/app_state.dart` (`requestClosePane` for a
  clone tile), `desktop/test/clone_pane_test.dart`.
- **Produces:** `Future<void> ClonePaneFollow.cancel()`: sends `project_clone_cancel {repositoryUrl}`, then waits for the
  create's end (`agent_create_status` `failed`/`missing`, or the watch's `cancelled`); the tile then closes. × on a clone
  tile does the same, with no confirmation. A tile whose CLI answered `UNSUPPORTED` has no Cancel; its × closes the
  tile and ends its follow (Open question 2). A create that ends `CLONE_CANCELLED` closes the tile wherever the Cancel
  came from (Open question 3).
- [ ] **Red** (`clone_pane_test.dart`): › "Cancel stops the clone and closes the tile" (tap `clone-pane-cancel`: one
  `project_clone_cancel` with the repository; the create answers `failed CLONE_CANCELLED`; the tile is gone, the other
  pane keeps focus); › "× cancels the same way" (click the tile's close: the same request, no dialog); › "a double
  Cancel sends one request".
- [ ] Run `flutter test test/clone_pane_test.dart`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** passes.
- [ ] Commit.

### Task D4: Retry and Choose folder

- **Effort:** high. **Depends on:** D2.
- **Files:** `desktop/lib/state/clone_pane_follow.dart`, `desktop/lib/state/app_state.dart`,
  `desktop/lib/widgets/pane_grid.dart` (the view's callbacks), `desktop/test/clone_pane_test.dart`.
- **Produces:** `void ClonePaneFollow.retry()`: a new `creationId`, the same `choices`, the same tile, `attempt + 1`.
  Choose folder: closes the tile, then `showNewAgentDialog(context, notifier, machineId, source: 'clone_pane',
  initialDraft: <engine and task from choices>, initialProjectFolder: null with the folder source chosen, split:
  clone.split, placement: clone.placement)`.
- [ ] **Red:** › "a refusal shows its line; Retry fills the same tile" (the create fails `CLONE_FAILED` with
  `access: 'denied'`: `No access to owner/big-repo on Test host.`; tap `clone-pane-retry`: a second `agent_create` with
  a new `creationId` and the same engine and URL; it answers `created`: the agent is in the same tile id); › "Choose
  folder opens New Harness on the folder choice" (the tile closes; New Harness shows the same machine and engine with
  the folder source chosen).
- [ ] Run `flutter test test/clone_pane_test.dart`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** passes.
- [ ] Commit.

### Task D5: A Desktop restart restores the tile

- **Effort:** high (local data). **Depends on:** D2.
- **Files:** `desktop/lib/state/pane_layout_store.dart`, `desktop/lib/state/app_state.dart`,
  `desktop/test/clone_pane_test.dart`, `desktop/test/pane_layout_store_test.dart` (create if absent).
- **Produces:** `PaneLayoutStore.loadClonePanes(): Future<List<ClonePaneRecord>>` and
  `saveClonePanes(List<ClonePaneRecord>)`, key `clone_panes_v1`, a JSON list of
  `{machineId, swarmId, index, creationId, repository, engine}` (no URL, no task), at most `deskMaxPanes` per tab;
  malformed entries dropped. Written when a tile is placed, retried or ends; never in the desk sync
  (`desk_sync.dart` unchanged). On launch each record's tile is restored at its index and asks `agent_create_status`
  (contract, step 3). A record goes with its tile, and when its machine leaves the account or its tab closes. Retry
  after a restart sends `engine` and `repositoryUrl: repository` only (Open question 1).
- [ ] **Red:** `pane_layout_store_test.dart` › "clone tiles round-trip under their own key, and an older layout is
  untouched". `clone_pane_test.dart` › "a restart restores the tile and follows it" (a store with one record; the app
  starts; the tile shows `Cloning owner/big-repo`; status `created` fills it; status `missing` shows
  `This start is no longer on Test host.` with Retry).
- [ ] Run `flutter test test/pane_layout_store_test.dart test/clone_pane_test.dart`: FAIL.
- [ ] **Code** as above.
- [ ] **Done:** both pass, with `test/shared_pane_layout_test.dart` and `test/pane_layout_choices_test.dart`.
- [ ] Commit.

### Task D6: `RepositoryCloneException` becomes `ProjectFolderException`

- **Effort:** medium (mechanical, no behavior change: one commit, no red test). **Depends on:** none.
- **Files:** `desktop/lib/core/project_folder.dart` (the class moves here, `ProjectExistsException` extends it),
  `desktop/lib/core/repository_clone.dart` (drops the class), `desktop/lib/core/git_worktree.dart`,
  `desktop/lib/state/app_state.dart`, `desktop/lib/state/new_harness.dart`, `desktop/lib/widgets/new_agent_dialog.dart`,
  `desktop/lib/widgets/new_agent_project_picker.dart`, `desktop/lib/widgets/clone_repository_dialog.dart`, and the tests
  that name it: `test/git_worktree_test.dart`, `test/git_worktree_failures_test.dart`, `test/new_harness_box_test.dart`,
  `test/new_agent_project_picker_test.dart`, `test/desktop_new_harness_edge_test.dart`,
  `test/new_harness_controller_edges_test.dart`, `test/project_folder_test.dart`, `test/clone_repository_dialog_test.dart`.
  Where the `github_repository.dart` re-export served, import it directly.
- [ ] **Done:** `flutter analyze` clean; `flutter test` on the files above passes.
- [ ] Commit.

### Task D7: The Desktop's own clone is removed

- **Effort:** high (many files; no behavior change after D2: one commit, no red test). **Depends on:** D2, D6.
- **Files:** delete `desktop/lib/core/repository_clone.dart`, `desktop/test/repository_clone_test.dart`,
  `desktop/lib/widgets/clone_repository_dialog.dart`, `desktop/test/clone_repository_dialog_test.dart`; edit
  `desktop/lib/widgets/swarm_dialogs.dart` (the Clone button and `clone()`), `desktop/lib/core/project_folder.dart`
  (`prepareLocal`'s repository branch, `createClone`, `onClonedVia`), `desktop/lib/state/app_state.dart`
  (`rememberClonedVia`, `_clonedViaFolders`, the local clone in `_createAgentWithReceipt`), `desktop/test/project_folder_test.dart`,
  `desktop/test/new_harness_project_paste_test.dart` (its `rememberClonedVia` cases: `Cloned via` now comes from the
  machine's answer), `desktop/test/windows_words_test.dart` (its file list), `desktop/design/new-harness-entry-rules.md`
  (the regression list's `repository_clone_test.dart`).
- [ ] **Done:** `rg -n "RepositoryClone\b|repository_clone|CloneRepositoryDialog|rememberClonedVia" desktop` finds
  nothing; `flutter analyze` clean; `flutter test test/project_folder_test.dart test/new_harness_project_paste_test.dart
  test/windows_words_test.dart test/swarm_saved_project_test.dart test/clone_pane_test.dart` passes.
- [ ] Commit.

### Task D8: The design doc and the gallery

- **Effort:** medium. **Depends on:** D1.
- **Files:** `desktop/design/desktop-design-system.md` (a `## Clone pane` section: the phases, the words, the buttons,
  the bounds a person sees; `clone-pane` added to the Elements gallery's section list), `desktop/design/new-harness-entry-rules.md`
  (the "While it clones the line reads…" paragraph: Start closes New Harness and the pane shows the clone; the alias
  fallback now names the probe), `desktop/test/elements_gallery_test.dart` (a `clone-pane` section: receiving, waiting
  and failed), `desktop/test/goldens/elements/clone-pane-light.png`, `desktop/test/goldens/elements/clone-pane-dark.png`.
- [ ] **Red:** the gallery's `clone-pane` section added: `flutter test test/elements_gallery_test.dart` FAILS (no
  images).
- [ ] **Code:** `flutter test --no-pub --update-goldens test/elements_gallery_test.dart` on macOS; look at both images;
  write the doc sections.
- [ ] **Done:** `flutter test test/elements_gallery_test.dart` passes; "the images are exactly the sections' images"
  passes.
- [ ] Commit.

### Task D9: The click-through, as a person does it

- **Effort:** high (a test; it changes no code unless it finds a bug, which goes back to its task). **Depends on:** D3,
  D4, D5.
- **Files:** `desktop/test/clone_pane_test.dart`.
- [ ] **Test:** one `testWidgets` per machine kind (a remote machine and this computer), with a slow fake repository:
  the fake machine answers `project_clone_watch` from a script (waiting `1 ahead`, connecting, receiving 10 → 48 → 90 %
  with bytes and time left, resolving, done) one step per held watch. Start from New Harness by keys and clicks; while
  it clones, open another tab by its keyboard shortcut, type in its pane, come back; the numbers moved; Cancel → tile gone. Start again;
  the fake fails it `CLONE_UNREACHABLE`; the line shows; Retry; it is created; the agent is in the same tile id.
- [ ] Run `flutter test test/clone_pane_test.dart`: PASS.
- [ ] Commit.

### Task D10: The two requests are sealed from the Desktop and the phone

- **Effort:** medium. **Depends on:** C4 (lands right after it).
- **Files:** `desktop/lib/e2ee/envelope.dart`, `mobile/lib/e2ee/envelope.dart` (`project_clone_watch`,
  `project_clone_cancel` in `encryptedDownTypes`).
- [ ] **Red:** with C4 on the branch, `cd desktop && flutter test test/e2ee/encrypted_down_types_test.dart` and
  `cd mobile && flutter test test/encrypted_down_types_test.dart` FAIL (the CLI requires them sealed).
- [ ] **Code:** the two names in each list.
- [ ] **Done:** both pass.
- [ ] Commit.

---

## Order and dependencies

| Task | Depends on | Effort |
| --- | --- | --- |
| C1 logAttempt | none | medium |
| C2 measures contract | none | medium |
| C3 core seams | none | high |
| C4 E2EE (CLI) | none | medium |
| C5 progress parser | none | high |
| C6 marker and cleanup | none | xhigh |
| C7 way-in probe | none | high |
| C8 one clone | C5, C6 | high |
| C9 registry | C2, C5 | xhigh |
| C10 Cancel kills the tree | C8, C9 | high |
| C11 workspaces serve it | C3, C6, C9, C10 | xhigh |
| C12 e2e | C3, C11 | high |
| D1 model, words, view | none | high |
| D2 tile at once (red test green) | D1 | xhigh |
| D3 Cancel and × | D2 | high |
| D4 Retry, Choose folder | D2 | high |
| D5 restart restore | D2 | high |
| D6 exception rename | none | medium |
| D7 own clone removed | D2, D6 | high |
| D8 design doc, gallery | D1 | medium |
| D9 click-through | D3, D4, D5 | high |
| D10 E2EE (apps) | C4 | medium |

22 tasks. Longest chain: C5 → C8 → C10 → C11 → C12 (5); on the Desktop, D1 → D2 → D3 → D9 (4). C1, C7 and C8 share
`gitProjectFolder.ts`, and D2-D7 share `app_state.dart`: the queue runs those in turn.

## Verification

**Local gates.** `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` on the final head.
For this plan's paths it names `cli-core` (`npm run test:core`, macOS: `cli/src/core/*`, `cli/src/services/*` and the
core-list files `productUsageContract.ts`, `serviceMetrics.ts`). `test:sharing` is not mapped (nothing under
`cli/src/sharing/`). The leader runs the `cli-core` receipt (decision 1), with `python3 scripts/local-checks.py --run`
from a clean worktree outside `/tmp`.

**Full gates before the PR**, on the final head, on this Mac:
- `cd cli && npm run typecheck && npm test` (the CLI suite, `.real` specs included).
- `cd cli && npm run test:core`.
- `cd cli && npm run test:e2e -- e2e/cloneProgress.e2e.ts e2e/workspacesFolders.e2e.ts`.
- `cd backend && npx vitest run src/lib/productUsage.test.ts`.
- `make desktop-test` (the whole Desktop suite) and `cd desktop && flutter analyze`.
- `cd mobile && flutter test test/encrypted_down_types_test.dart`.

**On GitHub (one tester group, after the draft PR is pushed):** **Actions → CLI end to end → Run workflow** on the
branch, once: the create path through workspaces changed, and PR CI's `linux-e2e` runs only the PR's own e2e files.

**macOS window check (Tester01, MacbookPro, when Ken frees it).** Isolated per docs/development.md: the branch's CLI as
a dev daemon with its own `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE` and port, signed in to a
disposable local backend with a test account (`harness status` shows both before the first check); a second isolated
daemon on the same account stands for a remote machine; the branch's Desktop on that backend. A large public
repository (`microsoft/vscode`), never a private one:
1. Start from New Harness on this computer: the dialog closes at once; the tile shows `Cloning microsoft/vscode`, the
   bar and `percent · size · time left`; another tab takes clicks and keys meanwhile.
2. Cancel: the tile closes; no `git` process of that daemon is left (`ps -g`); no `.harness-clone-*` in its projects
   folder.
3. Four starts of four repositories on the remote stand-in: the fourth shows `Waiting to clone … · 1 ahead`.
4. `owner/does-not-exist`: `No access to owner/does-not-exist on <machine>.`; Retry; Choose folder opens New Harness on
   the folder choice.
5. Quit the Desktop mid-clone and open it: the tile is back and follows; the agent starts in it.
6. Screenshots of each state, light and dark, in the PR.

**Windows (the Dell, or the UTM Windows VM on MacbookPro; access through the leader).** From the branch:
`cd cli && npx vitest run src/lib/cloneStaging.real.spec.ts src/lib/projectClones.real.spec.ts src/lib/gitProjectFolder.spec.ts src/lib/projectClones.spec.ts src/lib/cloneStaging.spec.ts`
(the tree kill with `taskkill /T`, the rename retry, `core.longpaths`); `cd desktop && flutter test
test/clone_pane_test.dart test/clone_pane_follow_test.dart test/clone_pane_model_test.dart`; and a real clone of
`microsoft/vscode` through the Windows Desktop against an isolated daemon and test account: Cancel leaves no `git.exe`
(`tasklist`) and no staging, and a finished clone moves into place with Defender on.

**Linux.** PR CI: `cli-tests` (the specs, `.real` included), `linux-e2e` (`e2e/cloneProgress.e2e.ts`), `desktop-tests`
(the Flutter tests and the gallery), `mobile-checks`. By hand on the UTM Ubuntu VM (through the leader):
`cd cli && npx vitest run src/lib/cloneStaging.real.spec.ts src/lib/projectClones.real.spec.ts`.

**Scale (spec, Design 4):** three clones at once on the Mac Studio against one alone, each one's time and the edge
host's RSS. With a large public repository on an isolated daemon. The spec's lampOS run needs Ken's GitHub access on
that machine: a check only Ken can allow; the leader asks.

## Found (noted, not built)

- The phone's New page showing clone progress (decision 3): the requests and E2EE entries land here, so it needs no CLI
  change.
- PR CI runs the CLI specs and the Desktop tests on Linux only: Windows and macOS runs of `.real` specs and the Flutter
  click-through stay by hand. A hand-run workflow for them would serve later PRs.
- Other slow starts still hold the dialog: a worktree from a large repository, an engine install.
- The Store's package clone (`cli/src/dsh/install.ts`) is a separate clone path.

## Open questions (the plan uses each default until the leader says otherwise)

1. **Retry and Choose folder after a Desktop restart.** The restored record keeps `engine` and `repository` only (spec:
   no URL, no task), so the start's other choices (permission mode, profile, task) are gone. *Decided:* Retry
   opens New Harness on the repository and the agent (the spec's Retry), and Choose folder opens with the engine only.
2. **× on a tile whose machine's CLI is older** (`UNSUPPORTED`: no Cancel). *Default:* × closes the tile and ends its
   follow; the agent, when it starts, is in the machine's list like any agent with no pane.
3. **A clone cancelled from elsewhere** (another window, the phone): this tile's create ends `CLONE_CANCELLED`.
   *Default:* the tile closes, as after its own Cancel.
