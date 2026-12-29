# Transcript watches never watch a folder (#4890) Implementation Plan

> **For agentic workers:** execute with docs/joining.md phase 3. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The two transcript watchers (`Watcher`, `createLiveWatcher`) never hand `fs.watch` a folder; a transcript
that is missing at attach, or deleted later, is waited for by one shared, bounded poll and watched as a file once it is
one.

**Architecture:** A new `lib/transcriptWaits.ts` holds one process-wide waiter (one timer, armed only while a path
waits, per-path back-off 250 ms → 2 s, at most 256 paths, async stat). `Watcher` and `createLiveWatcher` start a wait
where they used to rely on chokidar's folder watch (missing at attach, `unlink`) and cancel it on remove/stop; on
present they re-arm chokidar on the file. Last, `guardTranscripts` refuses every path that is not a regular file, so
chokidar's own folder fallback becomes nothing.

**Tech Stack:** TypeScript, Node, chokidar 4.0.3 (no `fsevents`), vitest (fake timers, `inChild`).

**Spec:** `docs/plans/2026-12-08-watcher-close-stall-design.md`

## Global Constraints

- Only regular files reach `fs.watch` through `guardTranscripts`; a folder or a missing path is refused (spec Design 1).
- Waiter: one timer for all waiting paths; armed only while ≥1 path waits, cleared when none waits; first check 250 ms
  after a path starts waiting, then doubling to at most 2 000 ms; at most 256 paths; the check is an async stat; a
  regular file ends the wait, anything else (missing, a folder, not a regular file) waits on.
- Past 256: the path is not waited for (the reconciliation's `pollAll` still reads it); one log line, never the path.
- Lines are read exactly as today: the waiter only decides when chokidar watches the file; every read stays
  offset-based.
- A transcript that exists at attach never enters the waiter (Claude Code's path unchanged, PM 2026-12-08).
- Out of scope: `src/dsh/viewer.ts`, `src/dsh/verdict.ts`, `cable/hosts/folderWatch.ts`.
- Same code on macOS, Linux, Windows; `pathToWatch` (Windows long names) still applies to every path given to chokidar.
- Tests red first, no fixed sleeps (`until`/`vi.waitFor` loops on a condition, or fake timers).
- `src/core/**` is held to 100 % per-file coverage by `npm run test:core`: every new branch in `liveWatcher.ts` is hit
  by `liveWatcher.spec.ts`.
- The core's process gains one file (`lib/transcriptWaits.ts`): it is a line of `src/architecture.coreFiles.txt`, in
  alphabetical place, and the PR says why every session needs it (every transcript watch may wait).

## Shared decisions (all tasks)

- **One process-wide instance keyed by path.** In one process a transcript path is followed by one watcher only: in the
  core, `createLiveWatcher.addSession` sends an engine either to the live tails or to the local `Watcher`, never both,
  and paths are per engine. `Watcher` keys its waits by `transcriptPath`; the live watcher by the path it was given
  (`followed(...)`). Callers use the object (`transcriptWaits.wait(...)`), never a destructured function, so specs can
  `vi.spyOn(transcriptWaits, 'wait')`.
- **Log line** (exact copy): `[watch] transcript waits full · not waited` — said when a wait is refused at the bound,
  once until the number of waiting paths falls below 256 again.

## Review Focus

1. A path cancelled (session removed, watcher stopped) while its stat is in flight: `onPresent` must not run, and no
   timer is left armed. Owned by Task 1 (test "a cancel during a check").
2. A late `unlink` chokidar reports for a path no longer followed (after `unwatch`/`removeSession`) must not start a
   wait. Owned by Tasks 2 and 3 (tests "an unlink of a path no longer followed starts no wait").
3. A transcript created between chokidar's own look (missing) and the watcher's stat (present) in the live watcher: the
   file must still be watched. Owned by Task 3 (a regular file found by the check is `add`ed again; chokidar ignores an
   `add` of a file it already watches).
4. `stop()` then `start()` of the live watcher: its followed paths that are still missing are waited for again. Owned
   by Task 3 (test "start waits again for what is still missing").
5. Delete then recreate faster than the first check (250 ms): the wait ends at its first check, the file is re-armed,
   and the rewritten content is read once, as history, by the existing shrink logic. Owned by Task 4's Watcher test.

---

### Task 1: The waiter

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `cli/src/lib/transcriptWaits.ts`
- Create: `cli/src/lib/transcriptWaits.spec.ts`
- Modify: `cli/src/architecture.coreFiles.txt` (add `lib/transcriptWaits.ts` in alphabetical place, after
  `lib/transcriptTail.ts`)

**Interfaces:**
- Produces:
  ```ts
  export interface TranscriptWaits {
    /** Waits for `path` to be a regular file, then calls `onPresent` once. False when 256 paths already wait (not
     *  waited, one line says so). A path already waiting keeps its schedule; its `onPresent` is the last one given. */
    wait(path: string, onPresent: () => void): boolean
    cancel(path: string): void
    /** How many paths wait now. */
    readonly waiting: number
  }
  export interface TranscriptWaitsDeps { isFile(path: string): Promise<boolean>; log(line: string): void }
  export function createTranscriptWaits(deps?: TranscriptWaitsDeps): TranscriptWaits
  /** The process's one waiter. */
  export const transcriptWaits: TranscriptWaits
  /** Whether `path` is a regular file now, as a transcript read sees it: `transcriptStat` (engines/kit/transcriptOpen.ts)
   *  resolves. Any error, a refusal included, is false. */
  export function isTranscriptFile(path: string): Promise<boolean>
  export const WAIT_FIRST_MS = 250, WAIT_MAX_MS = 2_000, WAITS_MAX = 256
  ```
  Default deps: `{ isFile: isTranscriptFile, log: line => console.log(line) }`.

- [ ] **Step 1: Write the failing tests** (`transcriptWaits.spec.ts`, `vi.useFakeTimers()` in `beforeEach`,
  `useRealTimers` in `afterEach`; `isFile` is a `vi.fn` answering from a `Set<string>` of present paths; a test that
  needs a check in flight uses a deferred promise)
  - `no timer while nothing waits, one while a path waits, none after it leaves`: `vi.getTimerCount()` is 0 after
    create; 1 after `wait('/a', f)`; 0 after `cancel('/a')`; after a new wait and `/a` made present and
    `advanceTimersByTimeAsync(250)`: `f` called once, `waiting` 0, `vi.getTimerCount()` 0.
  - `checks at 250 ms, then backs off doubling to 2 s`: record `Date.now()` at each `isFile` call while `/a` stays
    missing for 6 000 ms → offsets `[250, 750, 1750, 3750, 5750]`.
  - `each path backs off on its own, with one timer`: `/a` waits at 0, `/b` at 600 → checks of `/a` at 250, 750, 1750;
    of `/b` at 850, 1350; `vi.getTimerCount()` never above 1.
  - `a folder, a missing path and a refused path wait on` (real fs, real timers, no waiter): `isTranscriptFile` is
    false for a temp folder and a missing path, true for a regular file and an empty one; `it.skipIf(win)` false for a
    `notAFile(...)` FIFO.
  - `a cancel during a check`: `isFile` deferred; advance 250; `cancel('/a')`; resolve true → `f` not called, `waiting`
    0, `vi.getTimerCount()` 0.
  - `waits for 256 paths at most, and says so once, never the path`: 256 waits return true; the 257th and 258th return
    false; `log` calls equal `[['[watch] transcript waits full · not waited']]` and none contains a path; after one
    cancel, a new wait returns true; filled again and refused again → a second identical line.
  - `waiting again for a waiting path keeps its schedule and calls the last onPresent`: wait `/a` with `f` at 0, with
    `g` at 100; present; advance 250 → `g` once, `f` never, `waiting` 0.
  - `the process's waiter is one`: `transcriptWaits` is the same object on two imports (sanity for the shared timer).

- [ ] **Step 2: Run to verify they fail**
  Run: `cd cli && npx vitest run src/lib/transcriptWaits.spec.ts`
  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `createTranscriptWaits`**
  A `Map<path, { onPresent, delay, due, checking }>`. One `setTimeout` (`unref()`ed, so a wait never keeps a process
  alive) set for the earliest `due` among entries not `checking`; re-set after every change (wait, cancel, check
  settled); cleared when the map is empty. On fire: each due entry is marked `checking` and `deps.isFile(path)` runs;
  when it settles, if the map still holds that same entry: true → delete, then `onPresent()`; false → `delay =
  min(delay * 2, WAIT_MAX_MS)`, `due = Date.now() + delay`, `checking = false`. A rejection counts as false.
  Add the core-files line.

- [ ] **Step 4: Run to verify they pass**
  Run: `cd cli && npx vitest run src/lib/transcriptWaits.spec.ts src/architecture.spec.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** (red commit of the spec, then the code commit, per joining.md phase 3)

---

### Task 2: `Watcher` waits for a missing or deleted transcript

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/watcher/watcher.ts` (`start` unlink handler, `addSession`, `removeSession`, `stop`; a private
  `waitFor(state: FileState): void`)
- Test: `cli/src/watcher/watcher.spec.ts` (new `describe('Watcher, waiting for its transcript', ...)`)

**Interfaces:**
- Consumes: `transcriptWaits.wait/cancel` (Task 1).
- Produces: nothing new for other tasks.

- [ ] **Step 1: Write the failing tests** (real fs, real waiter, `vi.spyOn(transcriptWaits, 'wait' | 'cancel')`
  restored in `afterEach`; wait on conditions with the file's `until`)
  - `a transcript not there at attach is waited for, and its lines are delivered once it is`: `start()`, `addSession`
    of `join(dir, 'later.jsonl')` (engine `commandcode`) → `wait` called once with that path; `writeFile` it with
    `{"n":1}\n` → `until` lines `['{"n":1}']`; append `{"n":2}\n` → `until` both, in order, each once.
  - `a transcript deleted is waited for, and lines written to it again are delivered`: existing file, `addSession`,
    `start()`, append, `until` read; `rm` → `until` `wait` called with the path; `writeFile` anew with one line →
    `until` that line arrives (as history or line, the shrink rule decides; assert it is delivered once).
  - `a transcript there at attach never waits` (Claude Code's path, PM 2026-12-08): `it.each(['claude', 'codex'])`
    existing file, `addSession`, `start()`, append, `until` read → `wait` never called.
  - `removing the session or stopping the watcher ends its wait`: missing path, `addSession` → `removeSession` →
    `cancel` called with the path and `transcriptWaits.waiting` back to what it was; same for `stop()`.
  - `an unlink of a path no longer followed starts no wait`: emit `unlink` through the private chokidar (as the
    existing `internals(watcher).watcher!.emit(...)` test does) for a path not tailed → `wait` not called.

- [ ] **Step 2: Run to verify they fail**
  Run: `cd cli && npx vitest run src/watcher/watcher.spec.ts -t "waiting for its transcript"`
  Expected: FAIL on `wait` / `cancel` never called (delivery itself may already pass via chokidar's folder watch).

- [ ] **Step 3: Implement**
  - `addSession`: note whether `transcriptStat` resolved (`present`). A new tail with `watchedAs !== undefined`:
    present → `this.watcher?.add(watchedAs)` as today; not present → `this.waitFor(state)` and chokidar is not given
    it. `watched` still maps it (events name it once re-armed). The `existing` branch is unchanged.
  - `waitFor(state)`: nothing when `state.watchedAs === undefined`; else `transcriptWaits.wait(state.transcriptPath,
    () => { if (this.files.get(path) !== state) return; this.rewatch(state); this.schedule(path) })`.
  - `unlink` handler: keeps `state.pending = true` and then `this.waitFor(state)`, only for a tailed state.
  - `removeSession`: `transcriptWaits.cancel(filePath)`. `stop`: cancel each `files` key before clearing.
  - `start()` is unchanged: a missing path it re-adds is refused by the guard (Task 4); its wait already runs.

- [ ] **Step 4: Run to verify they pass**
  Run: `cd cli && npx vitest run src/watcher/watcher.spec.ts`
  Expected: PASS, all existing cases included.

- [ ] **Step 5: Commit** (red, then code)

---

### Task 3: The live watcher waits for a missing or deleted transcript

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/core/engines/liveWatcher.ts`
- Test: `cli/src/core/engines/liveWatcher.spec.ts` (mocked suite: add `vi.mock('../../lib/transcriptWaits.js', ...)`
  with `transcriptWaits: { wait: vi.fn(() => true), cancel: vi.fn() }` and `isTranscriptFile: vi.fn(async path =>
  files.has(path))`, `files` a hoisted `Set` reset in `afterEach`)

**Interfaces:**
- Consumes: `transcriptWaits`, `isTranscriptFile` (Task 1).

- [ ] **Step 1: Write the failing tests** (mocked suite; flush with `await vi.waitFor(...)` on the asserted mock)
  - `a followed transcript there now is watched and never waits` (Claude Code, PM 2026-12-08): `files` holds
    `/there`; `start()`; `deps.watch('/there')` → `signals.add` called with `/there` (sync, then once more after the
    check), `wait` never called.
  - `a followed transcript not there yet is waited for, and once it is, watched as a file and read`: `deps.watch('/later')`
    → `wait` called with `/later`; call its `onPresent` → `signals.unwatch('/later')`, `signals.add('/later')`,
    `remote.changed('/later')`.
  - `a deleted transcript is waited for`: `events.get('unlink')!('/after')` for a followed path → `remote.changed`
    then `wait('/after', ...)`.
  - `an unlink of a path no longer followed starts no wait`: `unwatch('/x')`, then `unlink` event `/x` → no `wait`.
  - `unwatch and stop end the waits`: `unwatch('/later')` → `cancel('/later')`; two followed, `stop()` → `cancel` for
    each.
  - `a check that settles after its unwatch does nothing`: `deps.watch('/later')`, `deps.unwatch('/later')` before the
    check settles → no `wait`, no second `add`.
  - `start waits again for what is still missing`: follow `/later` (missing), `stop()`, `start()` → `wait('/later')`
    called again.
  - `onPresent for a path no longer followed does nothing`: capture `onPresent`, `unwatch`, call it → no `add`, no
    `changed`.
  - Windows case: `/unreadable` (no long name) gets no check and no wait; `/HXDIAL~1/later` waits by the given path and
    is re-armed as `/hxdialtest/later`.

- [ ] **Step 2: Run to verify they fail**
  Run: `cd cli && npx vitest run src/core/engines/liveWatcher.spec.ts`
  Expected: FAIL on `wait`/`cancel` never called.

- [ ] **Step 3: Implement**
  - `check(watchedAs, path)`: `void isTranscriptFile(path).then(file => { if (paths.get(watchedAs) !== path) return;
    if (file) signals?.add(watchedAs); else transcriptWaits.wait(path, () => present(path)) })`. The `add` of a file
    found here closes Review Focus 3; chokidar ignores it when it already watches the file.
  - `present(path)`: for each `[watchedAs, given]` of `paths` with `given === path`: `void signals?.unwatch(watchedAs);
    signals?.add(watchedAs)`; then `live.changed(path)` if any matched.
  - `watch(path)`: as today, then `check(watchedAs, path)`.
  - `unwatch(path)`: as today, then `transcriptWaits.cancel(path)`.
  - `start()`: as today (`chokidar.watch([...paths.keys()], ...)`), then `check` each followed path. `unlink` handler:
    `live.changed(followed(p))`, and when `paths.has(p)`, `transcriptWaits.wait(followed(p), () => present(followed(p)))`.
  - `stop()`: `transcriptWaits.cancel` each `paths` value.
  - Adjust the two existing mocked cases only where a new call shows (e.g. the extra `add` after a check); keep what
    they pin.

- [ ] **Step 4: Run to verify they pass, coverage included**
  Run: `cd cli && npx vitest run --config vitest.core.config.ts src/core/engines/liveWatcher`
  Expected: PASS, `liveWatcher.ts` at 100 % statements/branches/functions/lines.

- [ ] **Step 5: Commit** (red, then code)

---

### Task 4: Only regular files reach `fs.watch`

**Effort:** high. **Depends on:** Task 2, Task 3 (before them, a missing transcript would get no event at all).

**Files:**
- Modify: `cli/src/lib/pathToWatch.ts` (`guardTranscripts`, `watchable`, the file and function comments that say
  chokidar watches the folder of a missing file)
- Test: `cli/src/lib/pathToWatch.spec.ts`
- Test: `cli/src/watcher/watcher.spec.ts` (the hoisted chokidar mock also records folders reaching fs.watch; two
  tests; the Windows test's comments)
- Test: `cli/src/core/engines/liveWatcher.spec.ts` (one `inChild` script with real chokidar; the Windows case's
  comment)

**Interfaces:**
- Consumes: Tasks 2 and 3 behavior. `guardTranscripts(watcher: FSWatcher): FSWatcher` signature unchanged.

- [ ] **Step 1: Write the failing tests**
  - `pathToWatch.spec.ts`: replace `a transcript, an empty one, one not there yet and a folder are watched as before,
    through a link too` with `a transcript, an empty one and a link to one are watched` (unchanged assertions for those)
    and `a folder and a path not there are not watched`: `_watchWithNodeFs(dir)` and `_watchWithNodeFs(join(dir,
    'missing.jsonl'))` return `undefined` and the inner function is never called. Keep `the private member of chokidar
    it guards is there`, `both transcript watchers are guarded` and the `REPLACED` child cases as they are.
  - `watcher.spec.ts`: in the hoisted chokidar mock, wrap `watcher._nodeFsHandler._watchWithNodeFs` right after
    `actual.watch(...)` (below the guard, which wraps it later) and push to a hoisted `folders: string[]` each path
    whose `statSync` is a directory; clear it in `afterEach`. Tests: `a transcript not there at attach hands no folder
    to fs.watch, and its lines are delivered` and `a transcript deleted and written again hands no folder to fs.watch,
    and its new lines are delivered` (same flows as Task 2's first two, plus `expect(folders).toEqual([])`; for the
    second, recreate within 250 ms of the delete, Review Focus 5).
  - `liveWatcher.spec.ts`: a `MISSING` `inChild` script in the style of `REPLACED`: override `chokidar.watch` to wrap
    `_nodeFsHandler._watchWithNodeFs` below the guard and count folders; a fake transport counting pulls (`good`); start,
    attach and `addSession` a session whose file is not there; write it → `until(good > before)`; `rm` it, write it
    again → `until(good > before)`; `say({ folders, heardAfterAppear, heardAfterRewrite })`. Test: `a followed
    transcript not there yet, then deleted and written again, hands no folder to fs.watch and is read each time` →
    `{ ended: true, said: { folders: 0, heardAfterAppear: true, heardAfterRewrite: true } }`, bound 25 000 ms. Runs on
    every platform (no FIFO).

- [ ] **Step 2: Run to verify they fail**
  Run: `cd cli && npx vitest run src/lib/pathToWatch.spec.ts src/watcher/watcher.spec.ts src/core/engines/liveWatcher.spec.ts`
  Expected: FAIL: folders handed to fs.watch (the parent folder of the missing file, and of the deleted one).

- [ ] **Step 3: Implement**
  `watchable(path)` is `statSync(path).isFile()`, false on any error. Update the comments: chokidar is handed only
  regular files; a missing or deleted transcript is waited for by `lib/transcriptWaits.ts`, because closing a folder
  watch (FSEvents on macOS) blocks the loop 0.5-6 s. Update the Windows tests' comments in both specs (the file appears
  through the waiter, not a folder watch); their assertions stay.

- [ ] **Step 4: Run to verify they pass**
  Run: `cd cli && npx vitest run src/lib src/watcher src/core/engines/liveWatcher && npm run typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit** (red, then code)

---

## Verification

1. **Specs on every platform:** PR CI runs the CLI specs on macOS, Linux and Windows; the touched specs are
   `src/lib/transcriptWaits.spec.ts`, `src/lib/pathToWatch.spec.ts`, `src/watcher/watcher.spec.ts`,
   `src/core/engines/liveWatcher.spec.ts`, `src/core/engines/liveWatcher.fs.spec.ts`, `src/architecture.spec.ts`.
2. **Local gate PR CI does not run:** `python3 scripts/local-checks.py --list cli/src/lib/pathToWatch.ts
   cli/src/lib/transcriptWaits.ts cli/src/watcher/watcher.ts cli/src/core/engines/liveWatcher.ts` lists only
   `cli-core`: run `cd cli && npm run test:core` on the final head and record it in the PR (`liveWatcher.ts` at 100 %).
3. **Before/after measurement (local, this Mac, no daemon, no backend):** the script that measured the stall,
   `/private/tmp/claude-502/s/299527630230/scratchpad/4890/real.mts` (10 sessions with the daemon's own `Watcher`:
   attach, appear, detach, stop; worst step, event-loop delay p99/max, `stop()` time). Run it with the folder-watch
   counter preloaded:
   `cd cli && node --require /private/tmp/claude-502/s/299527630230/scratchpad/4890/spy.cjs --import tsx /private/tmp/claude-502/s/299527630230/scratchpad/4890/real.mts 10 2> /private/tmp/claude-502/s/299527630230/scratchpad/4890/watches.txt`
   and count `fs.watch DIR` lines in that file. "Before" runs on the base (`origin/main`, a copy of the script
   pointed at a clean checkout's `watcher.ts`, since the script imports this worktree's path); "after" on the final
   head. Two runs each; say the machine's load average with the numbers. Expected after: 0 folder watches, `stop()`
   under a few ms; "appear" lines arrive within one poll (≤ 250 ms for the first check). The PR carries: why poll here
   (closing an FSEvents folder watch blocks the loop 0.5-6 s), both sets of numbers, that Windows runs the same code,
   and that how many sessions fall into the waiter on users' machines is a measure after release, not a gate.
4. **CLI end to end (what PR CI does not run):** transcript tails feed every engine's live lines, a user-facing flow
   beyond any e2e file this branch changes: one run of **Actions → CLI end to end → Run workflow** on the final head
   (it uses its own disposable stack, no person's account). Record the run link.
5. No other check of the "what PR CI does not run" table applies: no serial/PTY/shell, Desktop, Device app, Codex hook
   or guest-sharing code changes.

## Open questions

None.
