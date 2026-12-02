# Windows: a saved agent's folder on a computer that does not answer never holds the core. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing tests alone), then the code commit. Task 13 has no test and is one commit. Steps use checkbox (`- [ ]`)
> syntax.

**Goal:** on Windows, a folder whose computer does not answer costs the core's start at most one 2 s bound, never more
than two of libuv's four pool threads, and refuses a request within that bound; the row waits, held, with words a person
understands, and starts by itself once its computer answers. Every folder that answers, on every platform, behaves as
today.

**Architecture:** one module, `cli/src/lib/folderCheck.ts`, answers `folder | missing | not-answering`. On Windows it groups
paths by root (`c:`, `\\host\share`), bounds each caller at 2 s, keeps one call per root and at most two pending calls on
roots not known to answer, and remembers a root that does not answer (1 min, doubling to 15). On macOS and Linux it is
today's stat, awaited. The start asks every saved row's root at once before restore. Restore asks it instead of
`workspaceMissing` and holds a row whose root does not answer through the existing held machinery (service `folder`): in
the boot pass for the rows that pass builds (terminal engines), and in the first held pass after ready for the rest (the
boot holds every other engine's row for `native` before its launch is built, `core/main.ts` 2716). Every request asks it
before any other call on the folder and refuses `not-answering` with `CWD_NOT_FOUND`; its existing synchronous check then
runs as today, on a root that just answered.

**Tech Stack:** TypeScript (Node 24), Vitest with an injected clock (no fake timers, no sleeps).

**Spec:** [2026-12-02-win-dead-share-design.md](2026-12-02-win-dead-share-design.md), approved; its one edit is the
orchestrator's answers below, in its settled list. Line numbers are on `17e2dbdd24`.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. The folder check | none | xhigh |
| 2. The check's limits: slots, known roots, the start's look, asking again, canonical paths | 1 | xhigh |
| 3. Restart and retarget | 1 | high |
| 4. Resume | 1 | high |
| 5. External preflight | 1 | medium |
| 6. Create and fork | 1 | high |
| 7. Terminal open and the worktree guard | 1 | medium |
| 8. Restore holds a row for its folder | 1 | high |
| 9. The cwd repair | 1 | high |
| 10. The Store's list on Windows | 2 | medium |
| 11. Adoption | 1 | high |
| 12. The start: one look at the roots, and its count | 2 | high |
| 13. Windows rules | 1, 2 | medium |
| 14. A person's restart of a row held for its folder | 2 | high |

The longest chain is three (1, 2, 10; 1, 2, 12; 1, 2, 13; 1, 2, 14). Tasks 1 and 2 share `folderCheck.ts` and its spec;
8, 12 and 14 share `core/main.ts` (different lines); 12 and 14 share `heldLaunches.ts` and its spec. No other two tasks
share a file.

## Global Constraints

- Base `17e2dbdd24`, branch `fix/win-dead-share`. Run CLI commands from `cli/` (`node_modules` is there).
- Values, from the spec: bound `FOLDER_BOUND_MS = 2_000` a caller; one call a root; `SLOTS = 2` pending calls on roots not
  known to answer; a root that does not answer is remembered `60_000` ms, doubling each time it is asked again and still
  does not answer, at most `900_000`; network codes `UNKNOWN`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENETUNREACH`, `ECONNREFUSED`,
  `ECONNRESET`. No setting or switch for any of them.
- Roots (Windows): `\\host\share` (also `\\?\UNC\host\share`, `/` read as `\`), lower-cased; a drive `c:` (also
  `\\?\c:\`); anything else (a device path) is its own root, the whole path lower-cased.
- Known to answer from the start: the data folder's drive (`env.ADAPTER_DATA_DIR`, `config/env.ts`) and the system drive,
  taken from `systemRoot()` (`lib/windows/powershell.ts`, asked of the file system), not `%SystemDrive%`:
  docs/windows-rules.md §2 never reads a folder of Windows from a variable whoever starts the process sets.
- The words, exact. Restore's held row: `The network folder this agent works in is unavailable. It starts by itself
  when the folder is back.` A request's refusal: `CWD_NOT_FOUND` with `The network folder this agent works in is
  unavailable. Try again when it is back.`
  Missing stays as today at each place (`The saved project folder is no longer available.`, a bare `CWD_NOT_FOUND`,
  `OPENCLAW_FOLDER_GONE`, `SESSION_FOLDER_GONE`).
- Logs: `[folders] a folder root does not answer` and `[folders] a folder root answers again`, once a root each time it
  changes, with no path, host, id or row count (decision 2); the restore's `held in pane … · waiting for folder` line once
  a row a start; the count of rows held for a folder on the held pass's line (decision 1).
- macOS and Linux: the same stat as today (`isDirectory()`, any error `missing`), awaited; no bound, no root, no memory,
  no slots, no canonical path, and the start's look asks nothing.
- How the callers reach the check: a request imports `folderNotAnswering` from `lib/workspaceCheck.ts`, as it imports
  `workspaceMissing` today, and refuses only `not-answering`; its existing synchronous check stays after it, so `missing`
  and `folder` give exactly today's answer. `folderNotAnswering` asks with `checkFolderAgain` (`folders.again`) by
  default: every person's request makes a fresh bounded call, never answered from memory (decision 6). The external
  preflight and the inspector take a `fresh` flag: an adoption's request and the pass it starts ask fresh, the
  external-resume retry loop's passes ask `checkFolder`, from memory, as do the held passes through restore.
  Restore, the cwd repair and the inspector take `checkFolder` as a dependency
  (restore in place of `workspaceMissing`), the real one by default where a default is named. The worktree guard
  (`blocksFolder`) is reached only after its caller asked (all four do: create, terminal open, external preflight,
  resume's `resumeChecked`), so it asks nothing itself, and with no worktree job it touches nothing.
- The core's process loads one new file, `lib/folderCheck.ts` (a line of `architecture.coreFiles.txt`, task 1: every
  session's saved folder goes through it). Unchanged: clients, `dsh/runtime.ts` (every path to the Store's launch asks
  first: tasks 3, 4, 6, 8), `lib/registry.ts`, the host move (its `'held' in launch` branch already recovers for
  `folder`), a held row's bounds (`heldLaunches.ts`: only the guard's holds fail; a row held for a service waits for ever).
- Data (docs/feature-design-rules.md): a new value `folder` of the existing `launch.service`; the check's memory is in
  the process only, bounded (256 roots, 1024 canonical paths), gone at a restart. A rollback reads a row held for `folder`
  as any held row and launches it at its next pass, through the old check.
- Tests red first, at the layer of the behavior. Time and the stat are injected: a manual clock (`now`, `after`,
  `advance(ms)`) and a stat whose answer each test settles. Never the developer's `~/.harness`, `~/.claude`, `~/.codex`,
  daemon or tmux.
- Gates: `test:core` holds every changed file under `src/core/` (all but `main.ts`) at 100 %; `test:resume` holds
  `lib/resumeAgentService.ts` at 100 %. Each new branch below has its test.

## Review Focus

1. A share that is gone on a computer that answers: the design expects `ENOENT`, so `missing`.
   Were it a network code, such rows would be held for ever instead of failed. Verification 6f measures it on the VM; a
   network code there stops the merge and goes back to the orchestrator.
2. A root known to answer that stops answering (a NAS mapped as `Z:` that answered at start): its first call after that
   takes no slot; from its missed bound it holds one until it settles, and the root needs one again. Stated limit:
   several such roots stopping at once can hold more than two pool threads for their first 2 s. And a mapped drive
   asked after a core restart while Windows still remembers the failure gets a fast network error on a root this core
   never saw miss a bound: `missing`, as today.
3. A row held for days: a held pass every 30 s for ever (the existing backoff's cap), its check answered from memory.
   Task 8 prints the per-row hold line once a start, not every pass; Verification 6g measures the core's idle CPU.
4. A slow root that answers (each stat 1-2 s) is known to answer, so restore's checks on it run one row after another,
   as today but with the event loop free: a long start, no master kill. Not tested; noted in the pull request.
5. A Store harness row on a dead share: after the boot the viewers' watch of its workspace (`agentHere`) is outside the
   spec's list, and the VM's rows are terminal rows. Not tested; noted in the pull request.

## Decisions (the orchestrator, 2026-12-02)

1. The start's measure: a count, `· N for a folder`, on the held pass's existing line (`heldLaunches.ts`), printed again
   only when it changes (task 12).
2. `[folders] a folder root does not answer` carries no row count (Global Constraints, Logs).
3. A person's restart of a row held for its folder makes a fresh call, bounded at 2 s, never answered from the 1-15
   minute memory, still with one pending call per root and the two-slot limit (tasks 2 and 14).
4. The cwd repair: a drifted row whose check is not `folder` is moved to its transcript's folder as today only when its
   check answers `missing`; on `not-answering` its cwd is never rewritten and it is never moved (task 9).
5. Adoption on a folder whose computer does not answer: `CWD_NOT_FOUND` with `The network folder this agent works in is
   unavailable. Try again when it is back.` (task 11).

After review (the orchestrator, 2026-12-02):

6. Every person's request (resume, restart, retarget, fork, create, terminal open, adoption) asks with a fresh bounded
   call; held passes and the external-resume retry loop answer from memory (tasks 2 and 14).
7. Only `ENOENT` changes a cwd in the repair: decision 4 narrowed; any other error, a file or `not-answering` never
   moves a row or its forks (task 9).
8. On Windows, after ready, one background pass checks each row's folder once so the Store's list keeps its real path;
   until then the `WORKSPACE_IN_USE` guard uses the saved path, a stated limit (task 10).

---

### Task 1: the folder check

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Create: `cli/src/lib/folderCheck.ts`, `cli/src/lib/folderCheck.spec.ts`
- Modify: `cli/src/lib/workspaceCheck.ts`, `cli/src/architecture.coreFiles.txt` (`lib/folderCheck.ts`, in order),
  `cli/src/lib/registry.launchCallers.spec.ts` (line 70: its whole mock of `workspaceCheck` gains
  `folderNotAnswering: async () => null`, as the restart and retarget it runs ask it from task 3 on)
- Test: `cli/src/lib/workspaceCheck.spec.ts`

**Produces:**

```ts
// lib/folderCheck.ts
export type FolderAnswer = 'folder' | 'missing' | 'not-answering'
export const FOLDER_BOUND_MS = 2_000, QUIET_FIRST_MS = 60_000, QUIET_MAX_MS = 900_000
export const NETWORK_ERRORS: ReadonlySet<string>
/** Windows' grouping of a path (Global Constraints, Roots). */
export function folderRoot(path: string): string
export interface FolderCheckDeps {
  platform: NodeJS.Platform
  stat(path: string): Promise<{ isDirectory(): boolean }>      // fs.promises.stat
  now(): number                                               // monotonic ms: performance.now()
  after(ms: number): { promise: Promise<void>; cancel(): void } // an unref'd setTimeout
  log(line: string): void                                     // console.log
}
export interface FolderCheck { check(path: string): Promise<FolderAnswer> }
/** Calls none of its deps before the first check. */
export function createFolderCheck(deps: FolderCheckDeps): FolderCheck
/** The core's own: one memory for the whole process. */
export const folders: FolderCheck
export function checkFolder(path: string): Promise<FolderAnswer>   // folders.check

// lib/workspaceCheck.ts; workspaceMissing gives WORKSPACE_GONE, otherwise unchanged
export const WORKSPACE_GONE = 'The saved project folder is no longer available.'
export const FOLDER_NOT_ANSWERING = 'The network folder this agent works in is unavailable. Try again when it is back.'
export const FOLDER_HELD = 'The network folder this agent works in is unavailable. It starts by itself when the folder is back.'
/** A request's refusal when [cwd]'s computer does not answer, asked before any other call on the folder; null for no
 *  folder (nothing asked), `folder` and `missing`, after which the request's own checks run as today. */
export function folderNotAnswering(cwd: string | null | undefined, check?: (path: string) => Promise<FolderAnswer>): Promise<WorkspaceMissing | null>
```

The algorithm on Windows (macOS and Linux: `stat` → `isDirectory()`, any error `missing`, nothing kept):

```
state per root: { call?: { answered: Promise<boolean> }, slow, down, quietUntil, quietMs }
check(path): root, r, deadline = now() + FOLDER_BOUND_MS
  loop:
    now() < r.quietUntil   → 'not-answering' (no call)
    r.call pending         → wait for r.call.answered until deadline:
        still pending → quiet(r); 'not-answering'    false → 'not-answering'    true → loop (then its own stat)
    own call: stat(path), r.call = it until it settles, classified when it settles:
        'folder' | 'missing' (a code not in NETWORK_ERRORS, or isDirectory() false) | 'network'
      not settled by deadline → r.slow = true; quiet(r); 'not-answering'
                                (settling later: 'network' → nothing; else clear(r))
      'network'               → share root or r.slow ? (quiet(r), 'not-answering') : 'missing'
      else                    → clear(r); its answer
    answered (for the checks waiting on it) = the call did not end not-answering
quiet(r): nothing while r is quiet; else quietMs = quietMs ? min(2·quietMs, QUIET_MAX_MS) : QUIET_FIRST_MS,
          quietUntil = now() + quietMs; the first time since it last answered, log "does not answer"
clear(r): quietUntil = 0, quietMs = 0; if it had logged "does not answer", log "answers again"
```

- [ ] **Step 1: the failing tests.** In `folderCheck.spec.ts`, a rig: `createFolderCheck` with the manual clock and a stat
  that records each call and is settled by the test (`resolve(path, 'dir' | 'file')`, `reject(path, code)`, or left
  pending), and the lines logged.
  - `macOS and Linux: the same answer as statSync for every kind of path`: for `darwin` and `linux`, with the real
    `fs.promises.stat`, in a temporary folder: a folder, a file, a missing path, a link to a folder, a dangling link, a
    path under a file. Each equals `(() => { try { return statSync(p).isDirectory() ? 'folder' : 'missing' } catch { return 'missing' } })()`.
  - `macOS and Linux: no bound and no memory`: a pending stat is still unsettled after `advance(600_000)`; `UNKNOWN` and
    `ETIMEDOUT` are `missing`; two checks of one path make two calls.
  - `Windows: a folder, a file and a path that is not there on a drive answer as today`.
  - `Windows: a network error on a local drive is missing, as today`: each of the six codes on `C:\p` is `missing`, and
    the next check makes a call (no memory).
  - `Windows: a share that does not answer is not-answering at the bound`: `\\192.0.2.1\x\proj` pending; unsettled at
    `advance(1_999)`, `not-answering` at 2_000; one call.
  - `Windows: remembered 1 minute, doubling to 15`: after each missed bound, a check before the period ends makes no call
    and one at its end does; the periods are 60_000, 120_000, 240_000, 480_000, 900_000, 900_000.
  - `Windows: a pending call outlives its memory: the next check waits for it and makes none`: the first call never
    settles; at 60_000 a check makes no second call and, past its bound, the next period is 120_000.
  - `Windows: a network error on a share is not-answering however fast`: `UNKNOWN` at once on `\\h\s\p`; no call for
    the next minute.
  - `Windows: a network error on a drive that passed the bound before is not-answering`: `Z:\p` misses the bound, its
    call then rejects `UNKNOWN`; at 60_000 a fast `UNKNOWN` is `not-answering` and the period is 120_000.
  - `Windows: an answer after the bound clears the memory`: `\\h\s\p` settles `ENOENT` at 5_000; a check at 6_000 makes
    a call; a later missed bound starts again at 60_000.
  - `Windows: one call per root`: `\\h\s\a` pending; a check of `\\H\S\b` makes no call; the first settles a folder at
    100 ms, then the second makes its own call and answers by it. A second case: the first never settles, the second is
    `not-answering` at its own bound. A third: the first rejects `UNKNOWN`, the second is `not-answering` with no call.
  - `Windows: the roots of a path`: `\\?\UNC\Host\Share\x`, `\\host\share\y` and `//HOST/share/z` are `\\host\share`;
    `C:\a`, `c:/b` and `\\?\C:\c` are `c:`; `\\.\pipe\x` is itself, lower-cased.
  - `Windows: the log says a root stopped and started answering, once each, with no path or host`: through two doublings
    and a clear, the lines are exactly the two of Global Constraints; none holds `192.0.2` or `proj`.
  In `workspaceCheck.spec.ts`: `folderNotAnswering refuses only a computer that does not answer`: the refusal (`ok:
  false`, `CWD_NOT_FOUND`, `FOLDER_NOT_ANSWERING`) for `not-answering`; null for `folder` and `missing`; null for null,
  undefined and `''` with no check asked.
- [ ] **Step 2: run them, red.** `npx vitest run src/lib/folderCheck.spec.ts src/lib/workspaceCheck.spec.ts`: fails on
  the missing module and export.
- [ ] **Step 3: implement** `folderCheck.ts` as above, `folderNotAnswering` and the three words in `workspaceCheck.ts`
  (it imports `checkFolder`), the `coreFiles` line and the mock's line. Comments say why: the measured 43 s and the pool
  (the spec's table).
- [ ] **Step 4: green.** The same command, `npx vitest run src/architecture.spec.ts src/lib/registry.launchCallers.spec.ts`,
  `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 2: the check's limits: slots, known roots, the start's look, asking again, canonical paths

**Effort:** xhigh. **Depends on:** 1.

**Files:** Modify `cli/src/lib/folderCheck.ts`. Test: `cli/src/lib/folderCheck.spec.ts`.

**Produces:**

```ts
export const SLOTS = 2, ROOTS_KEPT = 256, CANONICAL_KEPT = 1024
// FolderCheckDeps gains:
  known(): readonly string[]           // roots known to answer from the start; real: the data folder's and systemRoot()'s
  realpath(path: string): string       // realpathSync, Windows only, after a 'folder' answer
// FolderCheck gains:
  /** The start's one look: the first path of each distinct root, all at once. Resolves within one bound; never rejects.
   *  A root it got no answer from (past the bound, or no slot) is not-answering, with no call, until endWarm. Windows only. */
  warm(paths: Iterable<string | null | undefined>): Promise<void>
  endWarm(): void
  /** A person's request (decision 6): [path] asked with a call, bounded as any (one call a root, the two slots), never
   *  answered from memory (its quiet period or the start's look). Off Windows, check. */
  again(path: string): Promise<FolderAnswer>
  /** check, with `gone` (a stat that failed with ENOENT) told apart from `missing`: the cwd repair's (task 9). */
  checkGone(path: string): Promise<FolderAnswer | 'gone'>
  /** Windows: the real path taken when [path] last answered 'folder'; undefined when never, and always off Windows. */
  canonical(path: string): string | undefined
```

Rules added to task 1's:
- A root is known to answer when `known()` names it, or once a call on it settled within the bound and did not end
  not-answering; a missed bound makes it not known again (Review Focus 2).
- A call on a root not known to answer first takes one of `SLOTS`, waiting for one until its caller's deadline. With none
  by then it is `not-answering`, with no call, no memory and no log; the checks waiting on that root get `not-answering`
  too, and one of them whose deadline passes while the root only waits for a slot sets no memory either.
- A slot is given back when its stat settles, not at the bound, and goes to the oldest check still waiting for one. A
  call that missed its bound holds a slot until it settles, on any root (one on a known root takes it then).
- A root is judged on the call's own bound, from its stat's start, not its caller's: a call that began late (after a
  slot, or behind another call) and answers within its own 2 s is a root that answers. "Answers again" is logged only
  for an answer within the bound; a later one clears the memory but not the log state.
- On a root `known()` names, the memory is per folder, not per root: a folder there that links to a share whose
  computer does not answer quiets that folder, not the drive.
- From the start's look to `endWarm`, a check that finds no slot answers `not-answering` at once, as the look would.
- `again(path)` is the check itself, made fresh: it skips the quiet period and the start's look and goes on as task 1's
  loop does with no memory. A call already pending on the root is waited for, not doubled (one call per root); a call of
  its own still takes a slot. A missed bound counts as any other (the period doubles); a root that answers clears. It
  leaves no flag: the next plain check is answered from memory.
- After a `folder` answer on Windows, `realpath(path)` is kept (a throw keeps nothing).
- Past `ROOTS_KEPT` the oldest root with no pending call that `known()` does not name leaves; past `CANONICAL_KEPT` the
  oldest canonical path leaves.

- [ ] **Step 1: the failing tests**, in `folderCheck.spec.ts`:
  - `at most two calls on roots not known to answer`: three dead shares asked at once: two calls; the third is
    `not-answering` at 2_000 with no call and no log line; once a call settles, a check of the third makes its call.
  - `a check waits for a slot within its bound`: two calls pending; a third root's check; one settles at 1_000; the third
    makes its call then and answers by it.
  - `the data drive and the system drive need no slot`: with two dead calls pending, `C:\x` and `D:\data\x` (`known()`
    gives `c:`, `d:`) answer `folder` at once.
  - `a root that answered within its bound needs no slot after; one that missed a bound needs one again`.
  - `warm: the start waits one bound, one call a root`: rows on `C:` (two), two dead shares, a live share, a third dead
    share and a null: one call a root, never more than two pending on roots not known to answer, `warm` resolved at
    `advance(2_000)`, not before the last answer it waits for.
  - `warm: a root with no answer is not-answering for the pass, with no call, until endWarm`: the dead ones and the one
    with no slot; after `endWarm`, the one with no slot makes its call.
  - `warm asks nothing on macOS and Linux`.
  - `again: a person's request makes a fresh call within the bound`: `\\h\s\p` misses a bound; at 10_000 `again` makes a
    call, `not-answering` at 12_000, the next period 120_000; a plain check after it makes no call. A second case: the
    fresh call settles `folder` at 500 ms, and the root is cleared ("answers again" logged).
  - `again: one call per root and the slots still hold`: with the root's call pending, `again` makes no second call;
    with two dead calls pending on other roots, `again` makes no call and answers `not-answering` at the bound.
  - `again: a root the start's look got no answer from makes its call before endWarm`.
  - `canonical paths, on Windows only`: `folder` keeps `realpath` once; `missing` keeps nothing and leaves an earlier one;
    on `darwin` `realpath` is never called and `canonical` is undefined.
  - `memory stays bounded`: the 1025th folder drops the first's canonical path; the 257th root drops the oldest idle root.
- [ ] **Step 2: red.** `npx vitest run src/lib/folderCheck.spec.ts`.
- [ ] **Step 3: implement**; the real deps: `known: () => [folderRoot(env.ADAPTER_DATA_DIR), folderRoot(systemRoot())]`,
  read at the first Windows check, `realpath: realpathSync`.
- [ ] **Step 4: green**, with `npx vitest run src/architecture.spec.ts` and `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 3: restart and retarget

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/core/agents/restart.ts` (at 223), `cli/src/core/agents/retarget.ts` (before the native
inspection at 156). Test: `cli/src/core/agents/restart.spec.ts`, `cli/src/core/agents/retarget.spec.ts`.

**Consumes:** `folderNotAnswering`.

At each place: `const refused = await folderNotAnswering(session.cwd)`, then the operation's own "changed" answer if it is
no longer current (restart `changed`, retarget `changed()`), then `refused`. The existing `workspaceMissing` stays where it
is. A held row's restart is answered by `restartHeld` before line 223, as today; there a row held for its folder is
asked afresh (task 14).

- [ ] **Step 1: the failing tests.** Both specs' `vi.mock('../../lib/workspaceCheck.js', …)` gains
  `folderNotAnswering: vi.fn(async () => null)`.
  - restart: `a folder whose computer does not answer is refused before the engine is stopped`: the refusal with the
    words; no hold of the route, no respawn, `workspaceMissing` not asked. `the harness changed while its folder was
    asked`: `AGENT_CHANGED`.
  - retarget: `a folder whose computer does not answer is refused before the engine is inspected or the pane touched`:
    native inspection not asked. `the harness changed while its folder was asked`.
- [ ] **Step 2: red.** `npx vitest run src/core/agents/restart.spec.ts src/core/agents/retarget.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, with `src/lib/registry.launchCallers.spec.ts`, and `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 4: resume

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/lib/resumeAgentService.ts` (at 294), `cli/src/core/agents/lifecycle.ts` (`resumeChecked`, 143).
Test: `cli/src/lib/resumeAgentService.spec.ts`, `cli/src/core/agents/lifecycle.spec.ts`.

- resume service: `await folderNotAnswering(cwd)`; `if (!current()) return resumeChanged`; the refusal; then today's
  `workspaceMissing`.
- `resumeChecked` becomes `async`: guest, then `purgeAgentService.busy(id)`, then
  `await folderNotAnswering(stoppedAgents.get(id)?.cwd)` and its refusal, then `blocksFolder(stoppedAgents.get(id)?.cwd)`,
  then `resume(…)`. Every other case answers as today.

- [ ] **Step 1: the failing tests.**
  - resume service (its spec mocks `./workspaceCheck.js` with the real module but `folderNotAnswering`): `a saved folder
    whose computer does not answer is refused before anything is reserved`: `beginResume` not called. `the harness
    changed while its folder was asked: resumeChanged`.
  - lifecycle (the same mock, `../../lib/workspaceCheck.js`): `a stopped harness whose folder's computer does not answer
    is refused before the worktree guard looks at it`: `blocksFolder` and the resume not called; a busy one is still
    `AGENT_BUSY` without asking the folder.
- [ ] **Step 2: red.** `npx vitest run src/lib/resumeAgentService.spec.ts src/core/agents/lifecycle.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, with `src/lib/registry.launchCallers.spec.ts`, and `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 5: external preflight

**Effort:** medium. **Depends on:** 1.

**Files:** Modify `cli/src/core/agents/externalPreflight.ts` (18). Test: `cli/src/core/agents/externalPreflight.spec.ts`.

First line of the preflight: `await folderNotAnswering(session.cwd)`, its refusal returned; then today's order.

- [ ] **Step 1: the failing test.** The mock gains `folderNotAnswering`. `a conversation whose folder's computer does not
  answer is refused with the words before the worktree guard or the engine is asked`: `blocksFolder`, `native` and
  `workspaceMissing` not called.
- [ ] **Step 2: red.** `npx vitest run src/core/agents/externalPreflight.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 6: create and fork

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/core/agents/create.ts` (130, 137), `cli/src/core/agents/fork.ts` (85-90). Test:
`cli/src/core/agents/create.spec.ts`, `cli/src/core/agents/fork.spec.ts`.

- create, OpenClaw's local folder (130): `await folderNotAnswering(openclawLocal)`, `stale()` if no longer current, the
  refusal, then today's `isFolder` and `OPENCLAW_FOLDER_GONE`.
- create, the folder (before 137): `await folderNotAnswering(cwd)`, `stale()` if no longer current, the refusal; then
  today's `blocksFolder`, `statSync` and `workspaceIdentity`, in today's order.
- fork, after `!source.cwd`: `await folderNotAnswering(source.cwd)`, `changed` if `!owner()`, the refusal, then today's
  `statSync`.

- [ ] **Step 1: the failing tests**, both specs mocking `workspaceCheck` with the real module but `folderNotAnswering`:
  - create: `a folder whose computer does not answer is refused with the words before the worktree guard, the engine, the
    Store and any pane` (`blocksFolder`, `native`, `dshLaunch.materialize`/`launch`, the backend's create not called);
    `an OpenClaw local folder whose computer does not answer is refused the same way`; `the request's authority changed
    while its folder was asked: stale`, for each of the two.
  - fork: `a source folder whose computer does not answer is refused before the fork is planned` (`dshLaunch.launch` and
    the backend not called); `the source changed while its folder was asked`.
- [ ] **Step 2: red.** `npx vitest run src/core/agents/create.spec.ts src/core/agents/fork.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 7: terminal open and the worktree guard

**Effort:** medium. **Depends on:** 1.

**Files:** Modify `cli/src/core/terminals/open.ts` (27), `cli/src/lib/purgeAgentService.ts` (`blocksFolder`, 269). Create
`cli/src/lib/purgeAgentService.folder.spec.ts` (it mocks `node:fs`'s `realpathSync`, which the existing spec must not).
Test: `cli/src/core/terminals/open.spec.ts`.

- open: after the backend checks, `await folderNotAnswering(cwd)` and its refusal, then today's guard. A missing folder
  goes on as today (terminal open has no folder check today).
- `blocksFolder`: `if (!cwd || this.worktreeJobs.size === 0) return false` first; the rest as today.

- [ ] **Step 1: the failing tests.**
  - open: `a folder whose computer does not answer is refused with the words before the worktree guard and any pane`;
    `a missing folder opens as today`.
  - `purgeAgentService.folder.spec.ts`: `with no worktree job the guard answers not blocked and touches no folder`
    (`realpathSync` not called); `with a job it resolves the folder as today`.
- [ ] **Step 2: red.** `npx vitest run src/core/terminals/open.spec.ts src/lib/purgeAgentService.folder.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, with `src/lib/purgeAgentService.spec.ts`, and `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 8: restore holds a row for its folder

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/core/agents/restoreLaunch.ts` (deps and 44), `cli/src/lib/restoreAgents.ts` (`hold`, 726),
`cli/src/core/main.ts` (82 and 2629: `checkFolder` from `lib/folderCheck.ts` in place of `workspaceMissing`). Test:
`cli/src/core/agents/restoreLaunch.spec.ts`, `cli/src/lib/restoreAgents.spec.ts` (its two `createRestoreLaunch` at 850 and
2127 take `checkFolder: async () => 'folder'`).

**Consumes:** `checkFolder`, `FolderAnswer`, `FOLDER_HELD`, `WORKSPACE_GONE`.

- `RestoreLaunchDeps.workspaceMissing` becomes `checkFolder(path: string): Promise<FolderAnswer>` (the spec: "instead of
  `workspaceMissing`").
- After the external-resume branch, for a row with a folder: `const answer = await deps.checkFolder(given.cwd)`;
  `{ cancelled: true }` if no longer current; `not-answering` → `{ held: 'folder', detail: FOLDER_HELD, holdScope:
  'workspace' }` (that row's hold, never its pass's); `missing` → `{ error: 'CWD_NOT_FOUND', detail: WORKSPACE_GONE }`,
  today's answer; `folder` → on as today. A later held pass asks again; the check's memory decides whether a call is made.
- `hold`'s line: a held pass (`deps.only`) logs it only when the row was not already held for that service with those
  words; the boot's pass logs it for every row it holds, as today. A row held for ever would print it every 30 s.

- [ ] **Step 1: the failing tests.**
  - restoreLaunch: `a row whose folder's computer does not answer is held for its folder, with the words, before anything
    else is asked` (`relaunchOverrides` not called); `a row stopped while its folder was asked is cancelled`; `a row with
    no folder asks nothing`; `a missing folder fails with today's code and words`; the guest and external-resume cases
    ask no folder (lines 31 and 252, now of `checkFolder`).
  - restoreAgents, through `createRestoreLaunch`: `a row held for its folder holds no other row of the pass`; `a held pass
    logs nothing for a row held again for the same reason` (a boot pass, then an `only` pass: one `waiting for folder`
    line); `a held pass logs a row whose reason changed`.
- [ ] **Step 2: red.** `npx vitest run src/core/agents/restoreLaunch.spec.ts src/lib/restoreAgents.spec.ts`.
- [ ] **Step 3: implement**, and `main.ts`'s two lines.
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 9: the cwd repair

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/lib/cwdRepair.ts`. Test: `cli/src/lib/cwdRepair.spec.ts`.

- `CwdRepairDeps` gains `checkFolder?: (path: string) => Promise<FolderAnswer | 'gone'>`, `folders.checkGone` by
  default (`main.ts` unchanged). Decision 7: only `ENOENT` (`gone`) changes a cwd; any other error (`UNKNOWN` on a local
  drive, `EACCES`, `EPERM`), a file or `not-answering` never moves a row or its forks.
- Before the transaction, the rows (live and saved) whose transcript applies and whose folder name is not their
  transcript's project folder (`project.directoryOf(row.cwd) !== basename(dirname(row.transcriptPath))`, the test
  `belongs` makes first) have their distinct folders asked, all at once.
- `repairedCwd(row, log, answers)`: a name match asks nothing (as today); a folder not asked, `not-answering` and
  `missing` leave the row as it is, never at its transcript's folder; `gone` goes on as today's failed `realpath` does
  (moved to its transcript's folder), with no call; `folder` asks `belongs` (its `realpathSync`) as today.
- A transcript-less fork (`inherit`) is asked too, in the same up-front batch (a fork of an engine that keeps
  transcripts by folder, with a cwd): it inherits its source's move only when its own folder answers `folder` or
  `gone`.

- [ ] **Step 1: the failing tests.**
  - `a drifted row whose folder's computer does not answer is never rewritten or moved` (live and saved; today it is
    moved): after the repair its `cwd` is exactly as saved, `registry.setCwd` and `stoppedAgents.patch` not called for
    it, no `[repair] … cwd repaired` line, and the summary's counts are 0.
  - `a drifted row whose folder is gone (ENOENT) is moved as today, its folder never resolved` (`realpathSync` not
    called); `UNKNOWN` on a local drive, `EACCES`, `EPERM` and a file move nothing.
  - `a fork whose folder's computer does not answer never inherits its source's move` (its source moved, its folder
    `gone`); `a fork whose folder answers or is gone inherits as today`.
  - `a row named as its transcript's folder asks nothing`.
  - `each folder is asked once, all at once` (two rows on one folder: one ask; every ask made before any answers).
- [ ] **Step 2: red.** `npx vitest run src/lib/cwdRepair.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 10: the Store's list on Windows

**Effort:** medium. **Depends on:** 2.

**Files:** Modify `cli/src/core/wifiAgents.ts` (`canonicalPath`, 20-23; `checkListedFolders`), `cli/src/core/main.ts`
(after `[cli] ready`, wiring only). Test: `cli/src/core/wifiAgents.spec.ts`.

`export function canonicalPath(path: string | null, platform = process.platform, kept = (p: string) => folders.canonical(p)): string | null`:
off Windows `realpathSync` as today; on Windows `kept(path) ?? path`, no call on the folder.

`export function checkListedFolders(paths, platform = process.platform, check = folders): Promise<void>` (decision 8):
on Windows, once after ready, each distinct row folder with no canonical path kept is checked, one at a time, within the
bound and slots, so a pane that outlived the core and a discovered agent get their real path; nothing elsewhere.
`main.ts`: `void checkListedFolders(registry.list().map((row) => row.cwd))` right after `[cli] ready`. Stated limit:
until the pass reaches a row, and for a row whose computer does not answer, `wifiCreate`'s `WORKSPACE_IN_USE` guard
compares the saved path.

- [ ] **Step 1: the failing tests.** `on Windows a row's folder is the one kept when it last answered, else as saved; a
  list touches no folder` (a temporary folder whose real path differs, `/var` → `/private/var`); `on macOS and Linux it
  is resolved as today`; `after ready a row never checked is listed by its real path on Windows` (each folder once, one
  at a time, a kept one and null not asked; nothing asked on macOS and Linux).
- [ ] **Step 2: red.** `npx vitest run src/core/wifiAgents.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 11: adoption

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/core/agents/externalInspect.ts`, `cli/src/core/agents/adopt.ts` (16, 35-37, 71), and
`cli/src/core/agents/externalResume.ts` only if its types ask (its five `adoptionDecision` calls read the inspector's
answers). Test: `cli/src/core/agents/externalInspect.spec.ts`, `cli/src/core/agents/adopt.spec.ts`.

**Produces** (`externalInspect.ts`):

```ts
export type InspectedAnswer = ExternalSessionUnavailable | (ExternalSessionObservation & { folder: FolderAnswer | null })
/** The search's answer with its conversation's folder asked of the folder check; null when there is no conversation. */
export function withFolder(answer: ExternalSessionAnswer, check?: (path: string) => Promise<FolderAnswer>): Promise<InspectedAnswer>
```

- `createExternalInspector` (deps gain `checkFolder?`) returns `withFolder(await race)`: the folder is asked after the
  search's 5 s race, outside it, and is part of each read, so no wait separates the final read from the admission
  (`externalResume.ts` 137-140).
- `adoptionDecision` takes an `InspectedAnswer`; `existsSync` goes: `not-answering` → `{ ok: false, error: 'CWD_NOT_FOUND',
  detail: FOLDER_NOT_ANSWERING }` (decision 5); `missing` → today's `SESSION_FOLDER_GONE`.
  `createAdoption.adoptableSession` (71, which `testing/observerShapes.ts` runs) passes `await withFolder(await
  inspect(…))`; `heldBy` asks no folder.

- [ ] **Step 1: the failing tests.**
  - externalInspect: `the conversation's folder is asked after the search answers; nothing is asked with no conversation
    or no answer`.
  - adopt: `a conversation whose folder's computer does not answer is refused with the words` (a folder that exists, told
    `not-answering`); `a missing folder is SESSION_FOLDER_GONE as today`.
- [ ] **Step 2: red.** `npx vitest run src/core/agents/externalInspect.spec.ts src/core/agents/adopt.spec.ts`.
- [ ] **Step 3: implement.**
- [ ] **Step 4: green**, with `src/core/agents/externalResume.spec.ts` and `src/lib/sessionSearch/externalShapes.golden.spec.ts`
  (its fixtures' answers unchanged), and `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 12: the start: one look at the roots, and its count

**Effort:** high. **Depends on:** 2.

**Files:** Modify `cli/src/core/agents/heldLaunches.ts` (the pass's line, 252-256), `cli/src/core/main.ts` (2591, 2679).
Test: `cli/src/core/agents/heldLaunches.spec.ts`.

- The held pass's line gains ` · N for a folder`, N the rows of its summary still held whose service is `folder`
  (`heldFor`), printed only when N > 0; N is part of the `pass` string, so the line prints again when it changes and not
  at every 30 s pass. Decision 1.
- `main.ts`, wiring only: `const warmed = folders.warm(registry.list().map((row) => row.cwd))` just before the cwd repair
  (2591), so the repair's own asks join its calls, and `await warmed` after the repair; `folders.endWarm()` right after
  `await heldLaunches.boot(…)` (2679), so the ready pass and every later one ask again.

- [ ] **Step 1: the failing tests**, in `heldLaunches.spec.ts`: `the pass says how many rows wait for a folder`
  (`[restore] held · every service · launched 0 of 3 · 3 still waiting · 2 for a folder`, one row held for `models`);
  `the same count is not said again at the next pass; a new one is`; `no folder part when none waits for one` (today's
  line, exact).
- [ ] **Step 2: red.** `npx vitest run src/core/agents/heldLaunches.spec.ts`.
- [ ] **Step 3: implement** both. `main.ts` is the wiring the end-to-end runs (Verification 3, 6).
- [ ] **Step 4: green**, `npm run typecheck`.
- [ ] **Step 5: commit.**

### Task 13: Windows rules

**Effort:** medium. **Depends on:** 1, 2. No test; one commit.

**Files:** Modify `docs/windows-rules.md` (§3 Files, one bullet).

**A folder on a computer that does not answer holds a call for 43 s.** What happened (a saved agent on a dead share held
the core's start past the master's 30 s bound, safe mode after a few starts), what was measured (the spec's table: 43 s
for a synchronous call, 3 ms for the next; an asynchronous one holds a pool thread, and from the fourth dead computer a
stat on `C:` waited 43 s), the rule (a folder an agent works in is asked through `checkFolder`, `lib/folderCheck.ts`,
before any synchronous call on it), and the tests (task 1's and 2's names).

- [ ] **Step 1: write it.** **Step 2: commit.**

### Task 14: a person's restart of a row held for its folder

**Effort:** high. **Depends on:** 2.

**Files:** Modify `cli/src/core/agents/heldLaunches.ts` (`HeldLaunchesDeps`, `restartHeld` at 264),
`cli/src/core/main.ts` (`createHeldLaunches` at 552-558). Test: `cli/src/core/agents/heldLaunches.spec.ts`.

**Consumes:** `folders.again` (task 2).

- `HeldLaunchesDeps` gains `folderAgain?: (path: string) => Promise<FolderAnswer>` (optional:
  `lib/restoreAgents.spec.ts` builds it without, and is task 8's); `main.ts` wires `folderAgain: (path) =>
  folders.again(path)`.
- `restartHeld`, first: a row held for `folder` with a cwd awaits `folderAgain(cwd)`, a fresh call on that root within
  the 2 s bound, with one call a root and the two slots (decisions 3 and 6), then lets a held pass's launch of it already
  running end. Asked again in turn: if it is still held for `folder` and the call said `not-answering`, it is answered
  today's `SERVICE_UNAVAILABLE` with the held words by that call, with no restore; otherwise the restore runs as today,
  answered from the call just made. Every other held row's restart is as today.

- [ ] **Step 1: the failing tests**, in `heldLaunches.spec.ts`:
  - `a person's restart of a row held for its folder asks its folder with a call first`: `folderAgain` called once with
    the row's cwd, before `restore`; told `not-answering`, no restore: `SERVICE_UNAVAILABLE` with `FOLDER_HELD`.
  - `a restart of a row held for another service asks no folder again` (`models`).
- [ ] **Step 2: red.** `npx vitest run src/core/agents/heldLaunches.spec.ts`.
- [ ] **Step 3: implement**, and `main.ts`'s wiring.
- [ ] **Step 4: green**, with `src/lib/restoreAgents.spec.ts`, and `npm run typecheck`.
- [ ] **Step 5: commit.**

---

## Verification

1. **Unit, per task:** its command above and `npm run typecheck`, on the final head. No full suite on this Mac: PR CI runs
   it.
2. **Local gates PR CI does not run:** from a clean tree at the final commit, `python3 scripts/local-checks.py --run`. It
   runs `cli-core` (`npm run test:core`: the changed files under `src/core/` at 100 % each), `cli-resume`
   (`test:resume`: `lib/resumeAgentService.ts`) and `cli-portability` (`test:portability`); `--list` on the diff names nothing else (`src/harnessd/` is untouched, so
   no `test:harnessd`). Its fences go into the pull request before it is marked ready.
3. **End to end, this Mac** (fake engines, each daemon in a throwaway home with its own data folder, port and tmux
   server, signed out; the person's own daemon, tmux, `~/.claude` and `~/.codex` never touched):
   `cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/folders.e2e.ts e2e/machine.e2e.ts e2e/heldLaunchRecovery.e2e.ts e2e/restartIdentity.e2e.ts e2e/resumeRepair.e2e.ts e2e/forks.e2e.ts e2e/modelSwitch.e2e.ts e2e/adopt.e2e.ts e2e/core.e2e.ts`.
   Seen: all pass, as on the base (restore, a folder deleted while the daemon is down, held relaunches, restart, resume,
   fork, retarget, adoption).
4. **A healthy start, this Mac, before and after.** A scratch driver in the session scratchpad on `IsolatedDaemon`
   (`e2e/harness/daemon.ts`) writes 50 terminal rows on a folder of its throwaway home into `registry.json` before the
   start; time from spawn to `[cli] ready`; 5 starts each, base bundle (a worktree of `17e2dbdd24` in the scratchpad,
   removed after by its exact name) and branch bundle alternating. Seen: the branch's median within 5 % or 1 s of the
   base's; the numbers go into the pull request.
5. **On GitHub.** PR CI's `windows-e2e` runs the Windows workflow (`.github/workflows/windows.yml`) by itself: `create.ts`
   and `heldLaunches.ts` select it (`scripts/ci-plan.py` `WINDOWS_SPEC_FOLDER_IMPORTS`), so it is not run by hand. By hand,
   once: **CLI end to end** (`.github/workflows/cli-e2e.yml`, Actions → CLI end to end → Run workflow, on the branch, no
   input) on the final head, only when the orchestrator hands out the turn: the core's restore, resume, restart, fork,
   retarget and adoption paths change, and PR CI's `linux-e2e` runs none of them (no e2e file changes). Report the run
   link. No workflow runs the Windows checks below. **Proposal** (not in this pull request): a
   `cli/src/lib/folderCheck.windows.real.spec.ts` in `WINDOWS_SPECS` (`scripts/ci-plan.py`), a stat of `\\192.0.2.1\x` on
   the runner held to the bound with a `C:` stat under 100 ms beside it, so later pull requests that touch the check run
   it on Windows.
6. **Windows VM** (Windows 11 ARM64), booked through the orchestrator; one VM at a time, one tester at a time. Nothing of
   the VM's own install, firewall, Smart App Control or Defender is touched; no reboot. Base (`17e2dbdd24`) and branch
   head, a sealed, signed-out daemon with saved rows, no account, real engine or person's login; no check needs the user.
   Base and branch alternate, on the same VM boot.
   - **a. Red on the base:** 1 row whose folder's computer does not answer: the master ends the core (`hung` or `did-not-bind`) or it is not ready
     within 60 s; 3 rows on 3 dead computers: the same, then safe mode or a core that keeps restarting.
   - **b. Green on the branch:** 0, 1 and 3 such rows: `[cli] ready`, no core restart in the master's lines, the health
     endpoint 200 at every 1 s poll from spawn to 2 min after ready, the start at most 2.5 s longer than with 0 rows. The
     agent list (local API) shows each row `launch: held`, `service: folder`, with the held words; `harness.log` has one
     `held in pane … · waiting for folder` a row, one `[folders] a folder root does not answer` a computer, the ready
     pass's `[restore] held · every service · launched 0 of N · N still waiting · N for a folder`, and no address or path
     on a `[folders]` line. A restart of one held row through the local API, inside its 1-minute memory: answered within
     2.5 s, `SERVICE_UNAVAILABLE` with the held words, and the health endpoint still 200 meanwhile (decision 3).
   - **c. Healthy rows:** 50 rows on `C:`: start time, median of 5 runs each, base and branch alternating; the
     branch's median within 5 % or 1 s of the base's, whichever is larger.
   - **d. The pool:** while the core asks 1, 4 and 8 dead computers (rows on them, just after ready), the time a terminal
     opened on `C:` takes to answer (its folder check is a pool stat on `C:`): under 100 ms on the branch; on the
     base measured as it is (43 s from the fourth, or no core to ask).
   - **e. A mapped drive:** a row on a mapped drive letter whose computer does not answer, the mapping saved but not
     connected: measured as in b if Windows tries to connect it at the first touch, else noted "read in the code, not
     measured".
   - **f. A share gone on a computer that answers:** from the branch's Node, an asynchronous stat of a share that does
     not exist on a computer that answers: its code and time. Expected `ENOENT` (then `missing`, as today). Any network code stops the merge: report it to the
     orchestrator (Review Focus 1).
   - **g. Held for a while:** with 3 rows held, the core's CPU over 5 minutes (one held pass every 30 s, the 1-minute
     memory's calls on two roots at most), beside 0 rows: ≤ 0.5 % of one core above the 0-row run, on the same VM
     boot, alternating (the orchestrator's decision).
   The numbers of a-g go into the pull request, base and branch side by side.
