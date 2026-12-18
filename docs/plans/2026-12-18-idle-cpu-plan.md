# The daemon idles under 1% at 128 harnesses (#5674) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repository the tasks run from the phase 3 queue (`docs/joining/phases.md`), each in its own worktree.

**Goal:** The core at rest with 128 harnesses uses under 1% of one core: the discovery pass runs within 5 s of activity and otherwise every 30 s, applies only what changed, keeps each process's facts, and reads the pane titles from its own `list-panes`.

**Architecture:** `TerminalAgentReconciler` keeps one pass at a time, as today. It gains a 30 s backstop timer and an activity timer (`activity()`: a pass within 5 s, armed once per period). Pane input, pane output, Harness's own writes, pty host notices and released routes call `activity()`. A pass remembers each agent's last applied observation. An unchanged one goes to `onUnchanged` (core/agents/discovery.ts), which answers whether the row is settled. A settled row only tells its followers a look, and `agentLife` tells an every-agent follower only a view that changed. Process facts (image identity, engine match, profile homes) are kept per process by `pid + start + executable + args`, and dropped when the engine commands on PATH change. tmux's pane listing carries the title. The pass hands on the titles that changed. The 5 s title timer, `TerminalBackend.titles()` and `listPaneTitles` go.

**Tech Stack:** TypeScript (Node, Vitest) in `cli/`; Vitest e2e (`cli/e2e/`, `perf.e2e.ts`).

**Spec:** `docs/plans/2026-12-18-idle-cpu-design.md` (approach A; the leader approved the 30 s backstop). Issue #5674.

## Global Constraints

- **Two timings, both constants in `lib/terminalAgentReconciler.ts`:**
  - `RECONCILE_BACKSTOP_MS = 30_000`. It is not a setting.
  - The activity period: the value `start()` is given, today's `TERMINAL_RECONCILE_INTERVAL_MS ?? TMUX_REAP_INTERVAL_MS` (default and minimum 5000; Q3).
- **One pass at a time,** through `inFlight`/`pending`. A nudge during a pass collapses into one more pass. `MISS_LIMIT = 2` and `RECONCILE_PASS_DEADLINE_MS` are unchanged.
- **Every memo is bounded:**
  - the applied-observation memo by the agents observed;
  - process facts by the selected pane-tree rows of the last pass;
  - route titles by the roots;
  - `agentLife`'s told views by `TOLD_PRUNE_AT`;
  - continuation stamps by live rows.

  Each one prunes what the pass no longer sees.
- **Never cache by pid alone** (processTable.ts:564). The key is pid, start marker, start ticks, executable, command path and args, under the ownership snapshot's fingerprint.
- **`activity()` is called per output chunk** (terminal I/O hot path). It must cost one field check and allocate nothing when a timer is already armed.
- **Code placement:**
  - No new file the core loads (`cli/src/architecture.coreFiles.txt` gains no line).
  - New code goes in files already listed, or outside the core (services/workspaceFrames.ts, e2e).
  - One new spec beside a core file adds one generated line to `cli/src/architecture.coreSpecs.txt` (`cd cli && npx tsx scripts/gen-core-specs.ts`).
- **Simple:**
  - No switch for the new behavior, no setting.
  - The e2e test seam (Q1) is a `HARNESSD_TEST_*` variable, read in `core/main.ts` as `HARNESSD_TEST_SLOW_PROBE_MS` is (main.ts:2143).
- **A replacement removes the old in the same PR:**
  - the 5 s `setInterval` (reconciler :190);
  - `PANE_TITLE_SYNC_MS` and its timer (main.ts:2836–2841);
  - `TerminalBackend.titles`, `TmuxBackend.titles`, `PtyHostBackend.titles`, `TerminalBackendCoordinator.titles`, `listPaneTitles`;
  - the comments that say "every 5 s" for these:
    - agentLife.ts:17–21 and :139;
    - bind.ts:42;
    - quietTitles.ts:12;
    - sessionTitle.ts:101;
    - reconciler `start()` doc;
    - terminalAgentDiscovery.idle.spec.ts header.
- **Logs carry kinds and counts only,** never ids, paths or titles.
- **Numbers run isolated** on the Mac Studio (`HARNESS_TEST_WORKERS=4`, fake engines, no real account). The MacbookPro runs go through the leader with Ken (Tester01).

## Planning measurements

These are the research runs on the Mac Studio over `perf.e2e.ts`'s 60 s populated-idle window, with two windows and four streams, using the uncommitted knobs (`scratchpad/5674/measurement-knobs.patch`). The CPU figure is the core's, as a percent of one core; the load average (`load1`) is shown before and after each run.

| Run | 20 | 40 | 128 |
|---|---|---|---|
| Base | 1.30 (21→27), 1.40 (33→51) | 1.77 (31→32), 1.58 (60→75) | 3.22 (42→30), 2.84 (25→24), 2.29 (17→17), 3.00 (41→32), 3.07 (18→20) |
| Discovery pass off | 0.39 (6→5), 0.34 (30→23) | – | 0.42 (19→15), 0.38 (18→14) |
| Title sync off | – | – | 2.30 (21→16), 1.92 (12→10) |
| Both off | – | – | 0.35 (24→27), 0.31 (8→6) |

- **Spawns in an idle minute (base, any count):**
  - `tmux list-panes`: 24 (12 discovery, 12 titles);
  - `ps -axo pid=,ppid=,comm=,lstart=,args=`: 12;
  - `ps -axo pid=,lstart=,comm=`: 12;
  - the process-image helper: 12.
- **With discovery off,** only the titles' 12 `list-panes` are left.
- **The 128 profile** (1749 ms busy in 60 s):
  - reconcile apply 217 ms (`persistedRow` + `rowFingerprint` 99 ms);
  - engine match 150 ms;
  - `enrichProcessRows` realpath+stat 139 ms;
  - title sync 64 ms (`codexThreadName` → `launchCodexHome` → `launchEnvironment` 53 ms);
  - `agents_list` inventory 62 ms (the windows' 60 s ask, not in this item);
  - Claude tail read 44 ms;
  - `ps` parse 39 ms;
  - Codex profile home 30 ms.

Expected after: about 0.33 (windows) + 0.12 (two passes a minute at 128) + a small rest, so about 0.5% at 128, and less at 20 and 40. Task 8 measures it.

A note on the spec: it says the per-pass `agentLife` frame went "to the viewers process, which follows every agent". The every-agent follower is the edge process's workspaces (`services/workspaceFrames.ts:84–87`, `services/workspacesProcess.ts:116`, `{ each: true, frames: true }`). Viewers follow only agents with a `dsh` (`core/api.ts:1176`). Task 5 covers both.

## Review Focus

Builder07 reviews the core at the final head.

1. **Evidence newer than the state (core rule 6).** An observation is skipped only when:
   - its key equals the last one applied for that agent;
   - the row, read inside the pass's transaction, still agrees with it;
   - the memo entry came from a pass whose batch storage kept.

   A route held or touched since the probe began is never memoized. Tests: Task 4.
2. **A skipped observation misses no write.** `onUnchanged`'s settled check uses the same predicate functions `onObserved` uses (core/agents/discovery.ts:193–335). A write added to `onObserved` later cannot be forgotten there. Test: Task 4 Step 2's table, one row per write.
3. **Dormant and removed timing.**
   - A first miss is confirmed within the activity period, not at the backstop.
   - `MISS_LIMIT` is unchanged.
   - Hooks (`triggerHint`, SessionEnd `nudge`) still run a pass at once.

   Tests: Task 2.
4. **Hot path.** `activity()` per output chunk is one field check, with no allocation and no timer churn. Numbers: Task 8's active phase, before and after.
5. **Outside text.** A pane title (engine-set) cannot move the parsed cwd or owner of a tmux pane. Test: Task 7.
6. **Process facts.**
   - Never keyed by pid alone.
   - Dropped whole when the ownership snapshot's fingerprint changes (an engine updated on disk), so a darwin process still matches the new install as it does today.

   Tests: Task 6.
7. **Timers.** Both are `unref`'d. `stop()` clears both. No pass starts after `stop()`. Test: Task 2.

---

## Queue

| Id | Task | Depends on | Effort |
|---|---|---|---|
| T1 | Perf knobs and the before numbers | none | medium |
| T2 | The schedule: 30 s backstop, `activity()`, follow-up passes, e2e seam | none | high |
| T3 | Activity sources: input, output, Harness writes, pty host notices | T2 | high |
| T4 | A pass applies only what changed | T2 | xhigh |
| T5 | Followers hear a changed view only; workspaces keep their own git refresh | none | high |
| T6 | Process facts kept per process | none | high |
| T7 | Title sync folded into the pass | T3, T4 | xhigh |
| T8 | End to end, after numbers, PR body | T1–T7 | high |

Start T1, T2, T5 and T6 together. T3 and T4 follow T2, because both build on `activity()`. They can run side by side: T3 is in the stream manager, the coordinator, the pty host backend and main.ts wiring, and T4 is in the reconciler apply, discovery.ts and bind.ts. T7 waits for T3 (`PtyHostBackend` and main.ts) and T4 (the reconciler's apply). T8 runs on the integrated head.

---

### Task 1: Perf knobs and the before numbers

**Files:**
- Modify: `cli/e2e/perf.e2e.ts`, `cli/e2e/harness/corePerf.cjs`

**Interfaces:**
- Produces: `PERF_AGENTS` up to 128; `PERF_IDLE_ONLY=1` skips the active phase; `PERF_WARM_ROUNDS` (0–5, default 5); each window's report carries `spawns`, an object of `"<program> <first plain argument>"` → count, including the probes posted to the exec worker (`lib/offThreadExec.ts`) as `worker:<program> …`.
- Not committed:
  - `PERF_OFF`;
  - `PERF_WINDOW_PROFILE`;
  - `BUNDLE_NO_MINIFY`;
  - the core's `off-*` checks.

  They switch core work off, and the product needs none of them.

- [ ] **Step 1: The knobs.** In `perf.e2e.ts`:
  - `knob('PERF_AGENTS', 25, 4, 128)` (:168);
  - `knob('PERF_WARM_ROUNDS', 5, 0, 5)` in the warm loop;
  - `if (process.env.PERF_IDLE_ONLY !== '1') await phase('active', true)`.

  In `corePerf.cjs`, count `ChildProcess.prototype.spawn` and the exec worker's `postMessage({ file, args })` during a window, and add `spawns` to its report (from `measurement-knobs.patch`, without the profiler).

  Then run `cd cli && npm run typecheck` (`tsconfig.check.json` includes `e2e/`) and expect PASS. Commit: "perf.e2e: up to 128 agents, an idle-only run, and the spawns of each window (#5674)".
- [ ] **Step 2: Before, on the Mac Studio.** Run this at T1's commit (the base plus knobs), from a worktree outside `/tmp`, with nothing else of yours running:
  ```zsh
  R=~/harnesses/perf-5674/before-studio; mkdir -p "$R"; cd cli
  for rep in a b; do for n in 20 40 128; do
    print "n$n-$rep load-before $(sysctl -n vm.loadavg)" >> "$R/loads.txt"
    PERF=1 E2E_BUNDLE=1 HARNESS_TEST_WORKERS=4 PERF_IDLE_ONLY=1 PERF_WARM_ROUNDS=1 PERF_SECONDS=60 PERF_WARMUP_SECONDS=20 \
      PERF_AGENTS=$n PERF_REPORT="$R/n$n-$rep.json" npx vitest run --config vitest.e2e.config.ts e2e/perf.e2e.ts
    print "n$n-$rep exit $? load-after $(sysctl -n vm.loadavg)" >> "$R/loads.txt"
  done; done
  ```
  Read `windows["populated-idle"].cpu.percent` and `.spawns` from each JSON. A run that fails is run again and said in the PR, never dropped quietly.
- [ ] **Step 3: Before, on the MacbookPro.** Ask the leader for Tester01 with Ken. Use the same commands with `R=~/harnesses/perf-5674/before-macbookpro` (`sysctl -n vm.loadavg` works there too). The JSON and `loads.txt` come back to the PR.

### Task 2: The schedule: a 30 s backstop, `activity()`, follow-up passes, and the e2e seam

**Files:**
- Modify: `cli/src/lib/terminalAgentReconciler.ts`, `cli/src/core/main.ts` (:2146–2179, :2760), `cli/e2e/harness/daemon.ts` (:522–523 settings), `cli/README.md` (:304–305)
- Test: `cli/src/lib/terminalAgentReconciler.spec.ts` (replace `describe('start()')` at :767 with `describe('the schedule')`)

**Interfaces:**
- Produces:
  - `export const RECONCILE_BACKSTOP_MS = 30_000`;
  - `start(activityMs: number)`;
  - `activity(): void`;
  - deps `busy?: () => boolean` (true while something steps once a pass) and `backstopMs?: number` (the e2e seam only);
  - the hook to answer `soon`, for Task 4.
- Consumes: nothing new.

- [ ] **Step 1: The red tests** (fake timers; a counting `probe`):
  - `with no activity, the next pass comes at the 30 s backstop, not at 5 s`: after `start(5_000)`, advancing 29 s adds no pass and 30 s adds one. Today it fails at 5 s.
  - `activity brings a pass within the activity period, and more activity in that period no second one`: activity at 0, 1 and 4.9 s gives one pass by 5 s.
  - `each pass re-arms the backstop: the next comes 30 s after the last pass, whatever asked for it`.
  - `a pass that did not look is followed by one within the activity period`. This replaces `keeps scanning when the opening pass fails`, with one case per way a pass can fail to look: it threw, its probe was given up, there was no process table, or storage refused its batch (Q2).
  - `a first miss is confirmed within the activity period`: a pane whose engine is gone at the backstop pass is dormant one activity period later (two passes), not 30 s later. The same holds for a removed pane.
  - `a released route brings a pass within the activity period` (`releaseRoute`, and a timed `holdRoute` expiring).
  - `while busy() answers true, the next pass comes within the activity period`.
  - `stop() clears both timers: no pass after it, activity included`.

  Run `cd cli && npx vitest run src/lib/terminalAgentReconciler.spec.ts` and expect FAIL. Commit the red tests: "Discovery schedule: the tests for a 30 s backstop and activity within 5 s (#5674)".
- [ ] **Step 2: The schedule.** In the reconciler:
  - `start(activityMs)` records `activityMs`, arms `this.backstop = setTimeout(() => this.nudge(), this.deps.backstopMs ?? RECONCILE_BACKSTOP_MS)` (`unref`), then runs the opening pass as today.
  - `drain()` calls `this.backstop?.refresh()` after each pass.
  - `activity()` is `if (this.activityTimer || !this.started) return`, then one `setTimeout` (`unref`) that clears itself and calls `nudge()`.
  - `reconcileOnce` ends with `if (!looked || firstMissCounted || soon || this.deps.busy?.()) this.activity()`.
    - `looked` is the same condition that counts `completedPasses` (:584): the probe answered with the table, and the batch was kept.
    - `firstMissCounted` is set where a runtime or engine miss goes from 0 to 1 (:448–532).
    - `soon` comes from `onObserved` in Task 4.
  - `releaseRoute` calls `activity()` when it removed a hold.
  - `stop()` clears both timers.

  Update the `start()` doc comment.

  Wiring in main.ts:
  - `busy: () => (ptyDrain?.pending.length ?? 0) > 0`. A draining pty host steps once a pass (`lib/ptyHost/drain.ts:147`, `EMPTY_PASSES`), and so does the host mover (`lib/hostMove/mover.ts:75`). Both keep today's pace while a drain lasts.
  - `backstopMs: Number(harnessd.HARNESSD_TEST_RECONCILE_BACKSTOP_MS) || undefined`, with a comment like the slow-probe one at :2140.

  `e2e/harness/daemon.ts` settings gain `HARNESSD_TEST_RECONCILE_BACKSTOP_MS: '5000'`, so the e2e suite's outside kills and `twoMorePasses` (60 s wait, :816) keep today's timing. A test that wants the product's backstop passes `''`. In README, reword the two rows as "the most a discovery pass waits after activity; minimum 5000 ms (with none, a pass every 30 s)".

  Run `npx vitest run src/lib/terminalAgentReconciler.spec.ts src/config/env.spec.ts` and expect PASS. Commit: "Discovery runs within 5 s of activity and every 30 s without it (#5674)".

### Task 3: Activity sources: pane input, pane output, Harness's writes, pty host notices

**Files:**
- Modify: `cli/src/lib/terminalStreamManager.ts` (deps :232, `onOutput` :1296, the backend-closed paths :596 and :1790), `cli/src/lib/terminalBackendCoordinator.ts` (options; write ops :299–396), `cli/src/lib/ptyHostBackend.ts` (`onEvent` :564, beside `onHostReplaced` :196), `cli/src/core/main.ts` (:1277 `onInput`, the coordinator's construction, :2182–2184)
- Test: `cli/src/lib/terminalStreamManager.spec.ts`, `cli/src/lib/terminalBackendCoordinator.spec.ts`, `cli/src/lib/ptyHostBackend.spec.ts`

**Interfaces:**
- Produces:
  - `TerminalStreamManagerDeps.onOutput?: (agentId: string) => void`, called for each output chunk of a live subscription and once when the backend ends a stream;
  - `TerminalBackendCoordinatorOptions.onWrite?: () => void`, called before each write op is dispatched (`submitText`, `typeLiteral`, `sendKey`, `sendLegacyKey` and the `*Lease` forms);
  - `PtyHostBackend.onPaneEvent?: () => void`, called for each `exit` and `title` notice (protocol.ts:251–254; the host sends them for every pane, viewed or not: `pty/src/panes.rs:111–128`).
- Consumes: `agentReconciler.activity()` (T2).

- [ ] **Step 1: The red tests:**
  - `terminalStreamManager.spec.ts`: `tells onOutput once per output chunk of a live subscription, and once when the backend ends the stream`.
  - `terminalBackendCoordinator.spec.ts`: `tells onWrite before each write it dispatches, and not for a read`.
  - `ptyHostBackend.spec.ts`: `tells onPaneEvent for an exit and a title notice of any pane`.

  Run `npx vitest run src/lib/terminalStreamManager.spec.ts src/lib/terminalBackendCoordinator.spec.ts src/lib/ptyHostBackend.spec.ts` and expect FAIL. Commit: "The tests for the activity that brings a discovery pass (#5674)".
- [ ] **Step 2: The sources and their wiring.** Implement the three hooks. In main.ts:
  - `onInput` (:1277) gains `agentReconciler.activity()` first, for typed or not;
  - `onOutput: () => agentReconciler.activity()`;
  - the coordinator gets `onWrite: () => agentReconciler.activity()`, late-bound if the coordinator is built before the reconciler (as `fullReconcile` is at :1146);
  - every pty host backend gets `onPaneEvent = () => agentReconciler.activity()` beside `onHostReplaced` (:2183).

  `onHostReplaced` and the theme (:1311) keep their `nudge()`: a pass at once, as today. Run the step's specs and expect PASS. Commit: "Pane input, pane output, Harness's writes and pty host notices bring a pass within 5 s (#5674)".

### Task 4: A pass applies only what changed

**Files:**
- Modify: `cli/src/lib/terminalAgentReconciler.ts` (apply :411–575), `cli/src/core/agents/discovery.ts` (`onObserved` :193–335, `createDiscoveryHandlers`' returned handlers), `cli/src/core/agents/bind.ts` (`bindObservedAgent` :583, `bindPass` :678, continuation :918–953, eager repair :980, `REPAIR_EAGER_ATTEMPTS` comment :42)
- Test: `cli/src/lib/terminalAgentReconciler.spec.ts`, `cli/src/core/agents/discovery.spec.ts`, `cli/src/core/agents/bind.spec.ts`

**Interfaces:**
- Produces:
  - Reconciler dep `onUnchanged?(observed: DiscoveredTerminalAgent, current: RegisteredSession): boolean | Promise<boolean>`: called instead of `onObserved` when the observation is unchanged; true means handled (settled), and false has `onObserved` run.
  - `onObserved` may resolve `'soon'`.
  - discovery.ts returns `onUnchanged` from `createDiscoveryHandlers`. The `...discovery` spread at main.ts:2159 wires it, with no main.ts line.
  - bind.ts returns `due(row): Promise<boolean>`, and `bindObservedAgent` resolves `'soon' | void`.
- Consumes: `activity()` (T2).

**What "unchanged" means:**
- **The observation key is the same.** It is a stable key of every `DiscoveredTerminalAgent` field (terminalAgentDiscovery.ts:37: engine, cwd, processIdentity, args, resumeSessionId, runtimes sorted by placement key, primaryRuntimeKey, gateway, grid, gridProcess, formerProcesses, codexHome, hermesHome, hermesHomeDerived, sandbox). It must equal the one last applied for that agent id.
- **The reconciler's generic check passes.** The row read at apply time has:
  - the same engine;
  - `sameProcessIdentity`;
  - the same placement set and `primaryRuntimeKey`;
  - `active` true;
  - launch absent or `ready`;
  - a route that is not held or touched since the probe began (`routeHeld`, :250).
- **discovery.ts's settled check passes.** It uses the same predicate functions `onObserved` uses. It is false when any of these holds:
  - `externalResumePending`;
  - a launch is not ready;
  - the row is dormant;
  - it is a terminal holder (`holder`, :208);
  - `bypassPermission !== bypassPermissionActive(engine, args)`;
  - `permissionMode` is missing and `permissionModeFromArgv` gives one;
  - `observed.codexHome && !row.codexHome`, or the same for `hermesHome`;
  - the gateway or grid differs from the row's;
  - there is no `sessionId`, or there is an `identityHold`;
  - `bind.due(row)` is true.
- **`bind.due(row)` is true when any of these holds:**
  - the engine is OpenClaw, Hermes or Copilot (each reads per pass by its own rules: :686–917);
  - a read hold is remembered (`readHolds`);
  - the continuation is due.

  The continuation is due when the transcript's size or mtime moved since the last continuation check (one async `stat`, no read), or that check found a marker still waiting: its next file has no turn yet, or its session is not registered.
- **Why the tail is read today** (bind.ts:918–925): Claude rolls a long conversation over to a new file with no hook, on a pooled worker. A marker can only appear in a transcript that grew, so a stat that has not moved proves no new marker.
- **Fields that move without a process change still update,** because the key or the row check changes:
  - args (a process that renames itself);
  - a start marker that moves after a clock step;
  - cwd;
  - a pane moved or a placement added;
  - `codexHome`/`hermesHome` found later;
  - a session bound by a hook;
  - a hold set by a reader;
  - a launch confirmed;
  - a dormant row woken.

  Titles are Task 7's.
- **The memo** is keyed by agent id. It is written only when the pass's batch was kept (not `refused`), and it is deleted for an agent not observed, held, dormant or removed.

- [ ] **Step 1: Reconciler, red.** New `describe('a pass applies only what changed')`:
  - `a second pass over 128 unchanged agents calls onObserved 0 times (today 128)`. `onUnchanged` answers true, and is called 128 times.
  - `an observation that differs in any field is applied`. Table: pid, start marker, args, cwd, runtimes, primaryRuntimeKey, codexHome, gateway.
  - `onUnchanged answering false has onObserved run`.
  - `a row that no longer agrees is applied though the observation is the same`: another processIdentity, another placement, dormant, launch starting.
  - `a pass whose batch storage refused memoizes nothing: the next pass applies again`.
  - `an agent not observed, held or dormant is forgotten: seen again, it is applied`.
  - `onObserved answering soon brings the next pass within the activity period`.

  Run `npx vitest run src/lib/terminalAgentReconciler.spec.ts` and expect FAIL. Commit the red tests.
- [ ] **Step 2: discovery and bind, red.**
  - `discovery.spec.ts`, new `describe('an unchanged observation')`:
    - `is settled for a bound, active, ready Claude row whose transcript has not moved: the followers are told a look and nothing is written`. Spy on the registry's writers; expect 0 calls and one `attach`.
    - `is not settled when …`: a table with one row per condition above, each answering false.
  - `bind.spec.ts`:
    - `reads the continuation tail only when the transcript moved or a marker waits`: three passes over the same Claude process with no growth read the tail once, a growth reads it again, and a marker whose next file has no turn keeps it due.
    - `answers soon while an unbound row is in its eager repair, and not after it`.
    - `answers soon while an OpenClaw pane waits`: a first task, a typed message awaiting confirmation, or the box held (bind.ts:697–700, `waiting` and the box hold).

  Run `npx vitest run src/core/agents/discovery.spec.ts src/core/agents/bind.spec.ts` and expect FAIL. Commit the red tests.
- [ ] **Step 3: Make them pass.**
  - In the reconciler: the observation key, the memo, the generic row check, `onUnchanged`, and `soon`.
  - In discovery.ts: pull each `onObserved` write's condition into a named predicate, used by both `onObserved` and `onUnchanged`. `onUnchanged` returns false at the first one due; else it calls `attach(row)` (agentLife look; `readLaunch` returns at once for a bound row, questionController.ts:1131) and returns true.
  - In bind.ts:
    - `due(row)` and the continuation stamps (`Map<agentId, { size, mtimeMs, waiting }>`, pruned when the row is gone);
    - `bindPass` answers `'soon'` from the eager repair (attempts below `REPAIR_EAGER_ATTEMPTS`, comment now "≈2 min at the activity period") and from the OpenClaw waits.

  Run the three specs and `npm run test:core` (100% per file: the new branches covered), and expect PASS. Commit: "A discovery pass applies only what changed (#5674)".

### Task 5: Followers hear a changed view only, and workspaces keep their own git refresh

**Files:**
- Modify: `cli/src/core/agentLife.ts`, `cli/src/services/workspaceFrames.ts`
- Test: `cli/src/core/agentLife.spec.ts`, `cli/src/services/workspaces.frames.spec.ts`

**Interfaces:**
- Produces:
  - `agentLife`'s `Follower.told` becomes `Map<agentId, string>`: the view last told, for `each` followers.
  - `running(session)` computes the view key once a call, only if an `each` follower matches.
  - `workspaceFrames` re-inspects every entry older than `REFRESH_MS` on its own timer (`unref`), running only while it has entries.
- Consumes: nothing.

- [ ] **Step 1: The red tests:**
  - `agentLife.spec.ts`, in `a follower in the core's process`:
    - `a follower that follows every agent is told about an unchanged agent once, not on every look`;
    - `it is told again when the agent's view changes (a title, a session bound)`;
    - `an agent ended and running again is told again`;
    - the same for `a service in its own process`.
  - `workspaces.frames.spec.ts`:
    - `refreshes an agent's git facts every REFRESH_MS with no new look from the core` (fake timers);
    - `runs no timer with no entry, and none after stop()`.

  Run `npx vitest run src/core/agentLife.spec.ts src/services/workspaces.frames.spec.ts` and expect FAIL. Commit the red tests.
- [ ] **Step 2: Make them pass.**
  - In agentLife.ts: tell an `each` follower when its told key differs, and rewrite the module doc (:17–21) and `running`'s comment.
  - In workspaceFrames.ts: one `setInterval(REFRESH_MS)` that calls `schedule(entry.source)` for each settled entry. It starts at the first entry, stops at none, and stops with `stop()`.

  The edge process's git refresh stays at today's 15 s. It used to come from the core's 5 s looks, and is now its own. Run the specs and `npm run test:core`, and expect PASS. Commit: "A follower of every agent hears only a view that changed; workspaces refresh git facts on their own clock (#5674)".

### Task 6: Process facts kept per process

**Files:**
- Modify: `cli/src/lib/processTable.ts` (`enrichProcessRows` :621, `darwinProcessImages` :572), `cli/src/lib/terminalAgentDiscovery.ts` (`rootOwner` :159–185, `discoverTerminalAgentsFromSnapshot` :237, `probeTerminalAgents` :305–371), `cli/src/lib/engineBin.ts` (a snapshot fingerprint)
- Create: `cli/src/lib/processTable.facts.spec.ts` (one generated line in `architecture.coreSpecs.txt`)
- Test: `cli/src/lib/terminalAgentDiscovery.idle.spec.ts`

**Interfaces:**
- Produces:
  - `createProcessFacts()` in processTable.ts, an object holding, per process stamp (pid, startMarker, startTicks, executable, commandPath, args), `imagePath`, `imageFileKey`, `entrypointFileKey` and the engine match scores, plus, per `processIdentityKey`, `codexHome`, `hermesHome` and `sandbox` once defined;
  - `facts.generation(fingerprint)`, which drops everything when the fingerprint changes;
  - `facts.prune(selectedPids)`;
  - `enrichProcessRows(rows, selected, facts?)`. Without `facts` it behaves as today: validation's one-pid reads are unchanged.
  - `ownershipFingerprint(snapshot)` in engineBin.ts: `ownershipKey` plus every command identity's file key, memoized per snapshot object.
- Consumes: nothing.

- [ ] **Step 1: The red tests:**
  - `processTable.facts.spec.ts` (mock `./engineBin.js` `executableFileIdentity` and the native image helper, and count calls):
    - `a second pass over the same pid and start time calls stat 0 times`;
    - `asks the process-image helper only for rows it has no facts for`;
    - `reads a process again when its start, args, executable or command path differ` (never by pid alone);
    - `drops every fact when the engine commands' fingerprint changes`;
    - `keeps no fact of a process gone from the table`.
  - `terminalAgentDiscovery.idle.spec.ts` (mock `../engines/discoveries.js` and `../engines/identities.js`):
    - `a second probe over the same Codex process reads its profile home once`;
    - `and over the same Hermes process its home and sandbox once`;
    - `scores a known process against the engines once per ownership fingerprint`.

  Run `npx vitest run src/lib/processTable.facts.spec.ts src/lib/terminalAgentDiscovery.idle.spec.ts` and expect FAIL. Commit the red tests.
- [ ] **Step 2: Make them pass.** In `probeTerminalAgents`, build the ownership snapshot before `enrichProcessRows`, still only when there is a root. Then:
  - set the module's `facts.generation(ownershipFingerprint(ownership))`;
  - enrich with the facts;
  - hand the facts to `rootOwner`, whose `engineProcessMatchScore` and `ambiguousAgentProcess` are pure in the row's stamp fields and the snapshot (processTable.ts:875);
  - reuse `codexHome`/`hermesHome`/`sandbox` once defined.

  The darwin deleted-image memo (:547) keeps its rules. Run `npx tsx scripts/gen-core-specs.ts`, the specs and `npm run test:core`, and expect PASS. Commit: "Discovery keeps each process's facts while it runs (#5674)".

### Task 7: Title sync folded into the pass

**Files:**
- Modify: `cli/src/lib/tmuxAgentDiscovery.ts` (`paneFormat` :49, `parsePanes` :54, `TmuxPaneSnapshot` :17), `cli/src/lib/tmuxBackend.ts` (`inventory` :569; `titles` :537 removed), `cli/src/lib/ptyHostBackend.ts` (`inventory` :646 asks `titles` too; `titles` :671 removed), `cli/src/lib/terminalTypes.ts` (`TerminalRootObservation.title?`), `cli/src/lib/terminalBackend.ts` (:44 removed), `cli/src/lib/terminalBackendCoordinator.ts` (`titles` :165 removed; `titleFor` stays), `cli/src/lib/tmux.ts` (`listPaneTitles` :35 removed; `cleanPaneTitle` stays), `cli/src/lib/terminalAgentReconciler.ts` (dep `onTitles`), `cli/src/lib/engineHomes.ts` (`launchHome`/`launchCodexHome` :309–316), `cli/src/core/main.ts` (:882, :1114–1136, :2768–2789, :2836–2841), `cli/src/core/agents/quietTitles.ts` (comment :12)
- Test: `cli/src/lib/tmuxAgentDiscovery.spec.ts`, `cli/src/lib/tmuxBackend.spec.ts`, `cli/src/lib/ptyHostBackend.spec.ts`, `cli/src/lib/terminalAgentReconciler.spec.ts`, `cli/src/lib/engineHomes.spec.ts`; specs that used the removed calls are moved to the new ones (`tmuxAgentDiscovery.noServer.spec.ts:70–77`, `guestParity.real.spec.ts:133`, `terminalBackendCoordinator.spec.ts:151–153`, `ptyHostBackend.spec.ts:368–374`, `ptyHost/drain.spec.ts:380`, fakes the type check flags)

**Interfaces:**
- Produces:
  - tmux's listing `#{pane_id}|#{pane_pid}:#{pid}|#{session_name}|#{pane_current_path}|#{pane_id}|#{pane_title}|<owner>`. The owner is after the last `|`, as today (the tag never holds one). cwd runs from the third `|` to the first `|<pane id>|`. The title is what lies between that and the owner. A title cannot move the cwd or the owner.
  - `TerminalRootObservation.title?: string`, cleaned with `cleanPaneTitle`.
  - Reconciler dep `onTitles?(titles: ReadonlyMap<routeKey, string>, changed: ReadonlySet<routeKey>)`, called once a pass that looked. `changed` holds the routes whose raw title, or whose owning row (agentId and sessionId), differs from the last pass. It is pruned to the roots.
  - `launchHome(setting, profile, environment?)` reads nothing of the environment with a profile, and without one reads only `setting` (the login shell's value, else the daemon's), with no copy.
- Consumes: T3's `PtyHostBackend` hooks, T4's apply.

- [ ] **Step 1: The red tests:**
  - `tmuxAgentDiscovery.spec.ts`:
    - `parses each pane's title from the one listing`;
    - `a title holding "|", "|%9|" or an owner-like tail moves neither the cwd nor the owner`;
    - `a cwd holding "|" keeps its title`.
  - `tmuxBackend.spec.ts` and `ptyHostBackend.spec.ts`: `inventory carries each root's title`. The pty host asks `titles` in the same call, an IPC op with no spawn.
  - `terminalAgentReconciler.spec.ts`:
    - `a pass where no raw title changed works out no title`: `changed` is empty on the second pass;
    - `a title that changed, or a pane given to another agent or session, is told as changed`.
  - `engineHomes.spec.ts`: `launchCodexHome copies no environment: with a profile it reads none, without one only CODEX_HOME`. Use a `Proxy` environment whose `ownKeys` must never be asked. Today the default parameter spreads `launchEnvironment()` even with a profile.

  Run the five specs and expect FAIL. Commit the red tests.
- [ ] **Step 2: Fold it in.** In main.ts:
  - `syncTerminalTitles` becomes the `onTitles` handler.
  - It calls `ports.workspaces?.nameBranches()` and `machineNames.observe()` once a pass.
  - It works out `engineSessionTitle` for each session on a changed route, and for every Codex row (its thread name, one stat cached by stat, sessionTitle.ts:105) and omp row (its session file), whose titles live in files, not on the pane.
  - Then `registry.updateTitle(…, quietTitles.quiet(…))`, `syncSession` and `announceRename` as today.

  Then:
  - `createQuietTitles({ read })` (:882) reads through a late-bound `agentReconciler.trigger()`, a pass that begins after the edge, as its contract says.
  - `fullReconcile`'s `await syncTerminalTitles()` (:2780) becomes `await agentReconciler.trigger()`.
  - Remove the title timer and every removed function's tests.
  - Make `launchHome` lazy as specified.

  Run the specs, `npm run test:core`, and `npx vitest run --config vitest.e2e.config.ts e2e/paneTitles.e2e.ts` (E2E_BUNDLE=1), and expect PASS. Commit: "Titles come from the discovery pass's own listing, worked out only when they change (#5674)".

### Task 8: End to end, the after numbers, and the PR body

**Files:**
- Modify: `cli/e2e/perf.e2e.ts`
- Create: `cli/e2e/idleDiscovery.e2e.ts`

- [ ] **Step 1: The red end-to-end checks.**
  - `perf.e2e.ts` populated-idle: `an idle window spawns at most ceil(seconds / 30) + 1 tmux list-panes`, and the same bound for each `ps`. On T1's commit this is 24 a minute, so it fails.
  - `idleDiscovery.e2e.ts` (passes `HARNESSD_TEST_RECONCILE_BACKSTOP_MS: ''`, the product's 30 s), with two fake Claude agents and no window:
    - `an engine killed from outside in a pane nobody views is dormant within 40 s, after at most ceil(elapsed / 30) + 2 passes`. It waits with `until` on the row and on `discoveryPasses()`, no fixed sleep, and kills with SIGKILL, so no SessionEnd.
    - `typing into a pane brings a pass within 5 s`.

  Run `cd cli && E2E_BUNDLE=1 HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/idleDiscovery.e2e.ts` on T1's commit and expect FAIL (a pass every 5 s). Commit the red tests.
- [ ] **Step 2: Green on the integrated head.** Run the same command, plus `e2e/core.e2e.ts e2e/races.e2e.ts e2e/tmuxmoves.e2e.ts e2e/content.e2e.ts e2e/twodaemons.e2e.ts e2e/hookclient.e2e.ts e2e/restartQueued.e2e.ts e2e/foldAtMark.e2e.ts e2e/paneTitles.e2e.ts e2e/paneLaunchScreens.e2e.ts e2e/workspacesGitFacts.e2e.ts e2e/viewersProcess.e2e.ts e2e/restartIdentity.e2e.ts e2e/stall.e2e.ts`, and expect PASS.
- [ ] **Step 3: After, on both Macs.**
  - Run Task 1 Step 2's commands at the final head with `R=~/harnesses/perf-5674/after-studio`. The MacbookPro gets the same through the leader, with `after-macbookpro`.
  - On the Mac Studio, also run the active phase at 20 (no `PERF_IDLE_ONLY`) twice, before and after: the output hook must not raise the turning window's CPU.
  - The PR gets one table: count × machine × before/after, each number twice with `load1` before→after, plus the idle minute's spawns.

  The goal is under 1% at 128 on both. If it is missed, the PR says by how much and why (the profile, `PERF_WINDOW_PROFILE` kept local). It never ships under a claim it did not meet.
- [ ] **Step 4: The PR body** carries:
  - each task's red-then-green;
  - the numbers;
  - the platforms (macOS, Linux, Windows);
  - the "Who waits on the pass" table below, verbatim;
  - the Noted list;
  - the leader's answers.

## Who waits on the pass (point 2, for the PR body)

| Reader | Waits on the periodic pass? | Its own trigger, or this plan's |
|---|---|---|
| #5650's launch read (`QuestionWatcher.readLaunch`, questionController.ts:1131; `boundAt`; main.ts:1108) | No | Create, fork, restore and start call `agentHere` themselves (main.ts:2759). Its own clock (`armLaunches`, `LAUNCH_READ_MS`). The same launch (`registeredAt` and primary runtime) is read once. An unbound row is never settled, so each pass still attaches it. |
| Dial rows and notices (`cable/needs.ts:57` `listed`, :365) | Only for listed or dormant state | Pane questions and cards have their own watchers. A normal exit runs SessionEnd → `nudge()` (hooks.ts:247–248). An outside kill in an unviewed pane is first seen at the backstop and confirmed within 5 s (T2). |
| `agents_list` for windows (core/agents/list.ts) | No | It reads the registry. Only the CLI's `engineLiveness` makes its own bounded read. |
| Liveness, dormant, dead | Yes | Hooks run a pass at once (`triggerHint` in `resolveHookAgent`, hooks.ts:165–166; SessionEnd `nudge`). Input and output bring one within 5 s (T3). A first miss is confirmed within 5 s (T2). Writes validate their own runtime (`validateRuntime`, coordinator). |
| Restart and retarget (restart.ts:235/:284, retarget.ts:240) | No | They hold the route (`holdRoute(…, null)`) and rebind through `updateProcessIdentity`. The release brings a pass within 5 s (T2). |
| Suppress and Stop (stopAgentService.ts:167, :235, :259–261) | No | It holds its routes, suppresses, then `releaseRoute` and `nudge()`: a pass at once. |
| `discoveryReady` (main.ts:487, :2174–2176) | Only after a failed opening pass | The opening pass runs in `start()`. A pass that did not look is retried within 5 s (T2, Q2). |
| Pty host drain and host mover (main.ts:2160–2172) | Yes, one step a pass | `busy()` keeps the 5 s pace while a drain host is pending (T2). |
| Theme (main.ts:1311), a replaced pty host (:2183) | No | `nudge()`: a pass at once, as today. |
| Titles (quietTitles, `fullReconcile`) | Yes, now inside the pass | `trigger()` runs a pass at a quiet edge and in the 5-minute reconcile (T7). A viewed pane's title change is output (T3). A pty host title is a notice (T3). An unviewed tmux pane's title is seen at the next hook, write or backstop pass: up to 30 s, which was 5 s. |
| Workspaces' git facts and branch names | Yes, today through every look | Their own 15 s clock in the edge process (T5). `nameBranches` once a pass (T7). |
| DSH viewers' retry on a later look (services/viewers.ts:128–175) | Yes, today | Now only on a view change or a restart (Q4). |

## Answers to the six points

1. **Where the core sees pane input and output.**
   - **Input:**
     - `TerminalStreamManager` `onInput` (main.ts:1277, terminalStreamManager.ts:946), for every client typing in a stream;
     - Harness's own writes through the coordinator (turns, phone, dial, voice: terminalBackendCoordinator.ts:299–396).
   - **Output** reaches the core only for a pane a client views: `%output` → `onData` → `onOutput` (terminalStreamManager.ts:594, :1296, :1789), the same for `PtyHostStream`. An unviewed tmux pane sends the core nothing.
   - **What stands in for an unviewed pane:**
     - hooks (`triggerHint`, SessionEnd `nudge`);
     - Harness's create, restore, new-pane hints, Stop, restart and retarget;
     - the theme and a replaced pty host;
     - on Windows, the host's `exit` and `title` notices for every pane.
   - **What remains:** an engine started or stopped with no hook, no Harness write and no viewer (a SIGKILL from outside, `tmux kill-pane`, typing in a native `tmux attach`) waits for the 30 s backstop, then 5 s to confirm. The leader accepted this.
2. **Who waits on the pass:** the table above.
3. **What "unchanged" means:** Task 4's box, which covers the observation key, the row check, the settled predicates, why the tail is read and what still moves.
4. **Titles.**
   - The title rides in the pass's own `list-panes` (Task 7's format) and in the pty host's inventory call. That makes 12 fewer spawns a minute.
   - A title is worked out only for a changed route, plus Codex and omp rows, whose titles live in files.
   - The Codex environment copy needs no cache. `launchHome` reads one variable and copies nothing (`launchEnvironment()` was a default parameter evaluated even with a profile, engineHomes.ts:309–316).
5. **The core's lists.**
   - No new file the core loads. Every change is in files already in `architecture.coreFiles.txt` (lines 16, 19, 24, 47, 337, 339, 432, 439, 444, 471, 494–497, 504, 506–509) or in main.ts.
   - One new spec, `lib/processTable.facts.spec.ts`, adds a generated line to `architecture.coreSpecs.txt`.
   - Kept outside the core: the git refresh clock (edge process), the perf knobs and the e2e tests.
   - The core grows no rule for one component. `activity()`, `onUnchanged`, `busy` and `onTitles` are generic.
6. **Windows.**
   - The same reconciler runs over `PtyHostBackend`: inventory and titles are IPC ops, and the table comes from the host's `processes` op or `windowsProcessRows` (processTable.ts:425).
   - Enrichment there is the entry-point identity alone, which the facts keep.
   - The schedule applies as is. Input and output come through the same stream manager, and the host also pushes `exit` and `title` for unviewed panes. `busy()` keeps a drain's moves at today's pace.

## Verification

Testers work on the final head, in these groups:

1. **Local gates (the Mac Studio):** `python3 scripts/local-checks.py --run` from a clean tree in a worktree outside `/tmp`. It selects `cli-core` (`npm run test:core`: core files change, 100% per file, `coverage-baseline.core.json` only shrinks) and the core specs list check. Receipts go in the PR body before it is marked ready.
2. **The Mac Studio, end to end:** Task 8 Step 2's e2e list (`E2E_BUNDLE=1 HARNESS_TEST_WORKERS=4`), and Task 8 Step 3's numbers.
3. **Windows (the Dell over SSH, else the leader's Windows VM):**
   - `cd cli && npx vitest run src/lib/terminalAgentReconciler.spec.ts src/lib/ptyHostBackend.spec.ts src/lib/terminalStreamManager.spec.ts src/lib/terminalBackendCoordinator.spec.ts src/lib/processTable.facts.spec.ts src/lib/terminalAgentDiscovery.idle.spec.ts src/lib/engineHomes.spec.ts src/core/agentLife.spec.ts src/core/agents/discovery.spec.ts src/core/agents/bind.spec.ts`;
   - `e2e/windows.e2e.ts`, and `e2e/idleDiscovery.e2e.ts` where the harness runs it on Windows (pty host).

   This shows that discovery, titles and a drain work as on a Mac.
4. **MacbookPro, held for the user (the leader with Ken):** Task 1 Step 3 and Task 8 Step 3, at 20, 40 and 128, before and after, twice each with `load1`.
5. **The core review:** Builder07 at the final head, on the Review Focus above.
6. **GitHub:** `ci/required` (`cli`, `linux-e2e`; `perf.e2e.ts` is skipped without `PERF=1`).

**Platforms:** macOS, Linux (CI e2e) and Windows (the Dell). There are no Desktop or phone changes, so no screenshots.

## Noted, not in this item

- **The edge process's idle cost.** Workspaces re-inspect each agent's git facts every 15 s, now on their own clock as before. It is not measured by `perf.e2e.ts`, which measures the core.
- **Two engine-specific polls stay as they are:** the 15 s pane poll for devin, cursor, grok, agy, opencode and kilo, and the 10 s Command Code config poll (main.ts:2796, :2822). Neither runs for Claude or Codex.

## Questions for the leader (with my picks)

- **Q1. An e2e seam for the backstop.**
  - The question: `HARNESSD_TEST_RECONCILE_BACKSTOP_MS`, set to 5000 by `e2e/harness/daemon.ts`. 64 e2e files kill panes or engines from outside, and `twoMorePasses` waits 60 s for two passes. At a real 30 s backstop they would slow down or time out. `perf.e2e.ts` and `idleDiscovery.e2e.ts` run the real 30 s. The variable is read like `HARNESSD_TEST_SLOW_PROBE_MS`, never by a person.
  - **Pick: yes.**
- **Q2. A pass that did not look retries within 5 s** (the probe failed or was given up, there was no process table, or storage refused). The spec says "at the next nudge or backstop".
  - **Pick: 5 s.** It keeps `discoveryReady` after a failed opening pass, and a failing tmux's recovery, as today. It costs only while passes fail, and at most one pass every 5 s.
- **Q3. `TERMINAL_RECONCILE_INTERVAL_MS` / `TMUX_REAP_INTERVAL_MS` become the activity delay,** with the same default and minimum of 5000, and the README rows reworded.
  - **Pick: keep them this way.** It adds no setting and leaves the e2e harness and scripts that set them alone. The other way is to remove both, with their lines in README, `env.ts`, `env.spec.ts`, the e2e harness and four scripts.
- **Q4. DSH viewers lose their retry on every scan look.** That retry covered a folder not answering, a harness installed later, and a viewer start that failed. The retry now comes on a view change or a restart. The Store is no longer maintained.
  - **Pick: accept and note.** No viewers clock.

## Answers (leader, 2026-12-18, issue #5674): these override the text above where they differ

- **Q1 and Q3: one knob, the existing env, no new name.**
  - `TERMINAL_RECONCILE_INTERVAL_MS` (and `TMUX_REAP_INTERVAL_MS` before it) becomes the **backstop**: the most a pass waits with no activity. Its default is 30000 and its minimum stays 5000.
  - The delay after activity is a constant 5 s in the code, not a setting.
  - `HARNESSD_TEST_RECONCILE_BACKSTOP_MS` is not added.
  - The e2e harness (`e2e/harness/daemon.ts:522-523`) and the two scripts already set both envs to 5000, so the e2e suite keeps today's 5 s timing with no change there.
  - `perf.e2e.ts` and `idleDiscovery.e2e.ts` leave the env unset, so they run the product's 30 s.
  - The README rows and `env.ts`/`env.spec.ts` say so.
- **Q2:** a pass that did not look retries within 5 s.
- **Q4: minimal.** DSH is unmaintained, so change it only as far as this PR would otherwise break it.
  - The viewers' look keeps riding every pass, as today, including a change-only pass and the backstop. There is no new timer and no back-off.
  - Its retry therefore comes every 30 s at idle instead of every 5 s.
  - The PR body says so.
