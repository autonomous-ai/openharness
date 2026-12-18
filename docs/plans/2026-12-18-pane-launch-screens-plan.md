# In a Harness pane, a launch screen rings Needs you before the bind (#5650) Implementation Plan

> **For agentic workers:** run this plan as [phases.md phase 3](../joining/phases.md): each task's failing test is
> committed alone first, then the code that makes it pass. Steps use checkbox (`- [ ]`) syntax.

**Goal:** from its launch until its conversation binds, a Harness pane is read on the question watcher's own path, and a
screen the engine's reader names as a dialog rings Needs you once, closing when it goes.

**Architecture:** approach A of the spec. `QuestionWatcher.readLaunch` (in `lib/questionController.ts`, which the core
already loads) gives an unbound row the attach's window, then #5644's back-off on one unref'd timer, capped at 60 min.
At the bind the watcher's held state moves to the session's key (`rekey`), and `core/questions.ts` moves its own maps
(`onRekey`), so one wait keeps one request id. `core/main.ts` `agentHere` makes the one call.

**Tech Stack:** TypeScript (Node 24), vitest 4 (`vi.useFakeTimers`), the e2e harness (`e2e/harness/`).

**Spec:** [2026-12-18-pane-launch-screens-design.md](2026-12-18-pane-launch-screens-design.md), the authority. Every
path is under `cli/` unless it says otherwise.

## Decisions (the leader's go; not reopened)

- Approach A. `beforeConversation` is not read.
- Land on its own: Codex's daemon mismatch and sandbox screens ring once #5649 merges (its readers name them).
- Windows is checked later by a tester job.

## Global constraints

- **Commands** run from `cli/` with `PATH=/Users/macken/harnesses/node-v24.22.3-darwin-arm64/bin:$PATH`.
- **Values:** `BACK_OFF_MIN = [1, 2, 4, 8, 16, 30]` minutes (moved, one definition), `LAUNCH_READ_MS = 60 min`,
  `LAUNCHES_MAX = 256`, the window `AFTER_TURN_READS` (7) as an attach's, a due read a one-read window.
- **Log line, exact:** `[question] <sid> launch read ended · bound|cap|gone|replaced|evicted · reads=<n>`. No screen
  text, no kind.
- **Core:** no kind name, engine rule, per-engine list or new file; `src/architecture.coreFiles.txt` unchanged. A new
  spec that guards a core file is listed by `npx tsx scripts/gen-core-specs.ts`.
- **Timers:** one `setTimeout` (unref'd) for every launch; no `setInterval` of its own; the shared 1.5 s clock runs only
  for a window and a due read.

## Tasks

### Task 1: `BACK_OFF_MIN` moves into the watcher (one commit, no behaviour)

- Files: `src/lib/questionController.ts` (exports it), `src/cable/hosts/dialogLook.ts` (imports it). Since review
  n2 there is no re-export: `dialogLook.spec.ts` imports it from `lib/questionController.js`.
- Test: `npx vitest run src/cable/hosts/dialogLook.spec.ts` green before and after.
- Depends on: none. Effort: medium.

### Task 2: an unbound row is read from its launch, and its dialog rings

- Files: `src/lib/questionController.ts` (`readLaunch`, the launch record), new
  `src/lib/questionController.launch.spec.ts`, `src/architecture.coreSpecs.txt` (regenerated).
- Red: with no turn and no attach, `readLaunch` on an unbound Claude Code row at its trust screen
  (`CLAUDE_TRUST_PROMPT`) and on an unbound Codex row at its update screen (`CODEX_UPDATE_PROMPT`), read by the engines'
  own readers (`screenFor`), calls `onDialog` once with that kind, on a 60-line capture. A row that is bound, stopped or
  of an engine not in `pollsQuestions` is never read. Fails on main: `readLaunch` is not a function.
- Depends on: none. Effort: high.

### Task 3: the back-off, the cap and the one timer

- Files: `src/lib/questionController.ts` (the schedule, `LAUNCH_READ_MS`, `LAUNCHES_MAX`), the launch spec.
- Red (fake timers): with no dialog, 7 reads in the window, then one each at +1, +3, +7, +15 and +31 min: 12 in all,
  none by 3 h; between reads no timer but the launch's one timeout is pending (`vi.getTimerCount()` is 1), and the cap
  logs `launch read ended · cap · reads=12`. A scan's repeat look starts nothing, after the cap too; a new launch
  (another `registeredAt` or `primaryRuntimeKey`) starts one. A dialog that closes restarts the back-off at step 0.
- Depends on: Tasks 1, 2. Effort: xhigh (timers).

### Task 4: the bind ends the read and hands its dialog over

- Files: `src/lib/questionController.ts` (`rekey`, `watch`, `tick`, `onRekey` dep), the launch spec.
- Red: a dialog drawn before the bind and still drawn after it is one `onDialog` and, once it goes, one
  `onQuestionGone` under the same request id and `onRekey(agentId, sessionId)` once; a read that misses once after the
  bind keeps the id. A bind with no dialog reads nothing more under the launch. A resume (its key the session id) ends
  its launch at the bind with no `onRekey`. A due read that finds its row bound hands over and reads nothing. Each logs
  `launch read ended · bound · reads=<n>`.
- Depends on: Task 3. Effort: xhigh (state across keys).

### Task 5: a gone row, the record bound, no client

- Files: `src/lib/questionController.ts`, the launch spec.
- Red: a row gone at a read, or at a due read, drops its record and logs `gone`; past `LAUNCHES_MAX` the oldest record
  goes; with no client a due read spends no read and arms no clock, and the client that comes gets one window.
  `stopAll` clears the timer and the records.
- Depends on: Task 4. Effort: high.

### Task 6: `core/questions.ts` moves its maps at the hand-over

- Files: `src/core/questions.ts` (`onRekey`), `src/core/questions.spec.ts`.
- Red: after `onRekey('a1', 's1')`, `monitorActivity('s1')` is `needsInput`, `pendingQuestion` and `openQuestionFrames`
  find the question under the session, and the close goes out once under the request id it opened with.
- Depends on: Task 4. Effort: high.

### Task 7: `agentHere` calls `readLaunch`, end to end

- Files: `src/core/main.ts` (`agentHere`), new `e2e/paneLaunchScreens.e2e.ts`.
- Red: fake Claude Code with `trustPrompt` in a Harness pane: before any SessionStart the window gets
  `commander_question` with `dialog: 'trust'` and no screen words; answered in the pane, it binds, the dialog closes
  under the same request id, no second `commander_question` comes, and the log says `launch read ended · bound`. Fake
  Codex with `updateAvailable` and `lazySessionStart`: the update rings before the bind; skipped, it closes and the
  launch read goes on unbound. Fails on main: no `commander_question` within the window.
- Depends on: Tasks 4, 6. Effort: high.

### Task 8: the spec follows what was built

- Files: `docs/plans/2026-12-18-pane-launch-screens-design.md`, in the commit of the change it records.
- Depends on: the task that changes it. Effort: medium.

### Task 9: the review's findings (`f5650-review.md`), red first for each behaviour

- Files: `src/lib/questionController.ts`, the launch spec, `src/core/questions.ts` and its spec, `src/core/main.ts`
  (`agentEnded`), `src/cable/hosts/dialogLook.ts` and its spec, `e2e/paneLaunchScreens.e2e.ts`, the spec.
- **I2** (tests only): a test for each part of the hand-over. Each is shown to fail with that part removed alone, in
  place, then put back.
- **I1:** the cap is checked in `tick`, where every read begins. Red: a client that comes past the cap (from the first
  window or a due read with no client), a device's `reset` or a window's `clientCame` while a dialog is held, and a
  late dialog's slow reads. A capped read still hands over at the bind.
- **m1, n4's record:** a Stop of a pane whose row stays leaves its read to go on; the record stays `bound` after the
  bind; `agentGone` from `agentEnded` drops it. Red: a Stop then a scan, a bind then an unbind, and `agentGone` after
  a cap and after a bind.
- **m2:** `onRekey` tells the recaps `answered` under the agent id and `asked` under the session. Red in
  `core/questions.spec.ts`.
- **m3:** `heldRequestId` keeps a moved approval's id while its whole body is the one rung under the launch key. Ids
  stay keyed by the watcher's key (not the agent id): see the spec, Hand-over. Red: an approval, the bind, a device
  joins: one id.
- **n4:** a replaced or evicted launch read logs its end. Red: the two lines.
- **n2, n3:** one import path for `BACK_OFF_MIN`, and comments that match (one commit, no behaviour).
- **m4:** the e2e waits up to 90 s for the ring (the back-off's first read and 20 s more). Test only.
- **m5:** the idle cost measured again with blank panes and panes at a launch screen, each with a window and with no
  client (`idle-5650.txt`).
- **n5:** no counter added: there is no question or read measure in the core's product vocabulary (the spec, Measures).

Longest chain: 1 → 3 → 4 → 6 → 7 (2 beside 1), then 9.

## Verification

- **Unit and core gates (Mac Studio):** `npx vitest run src/lib/questionController* src/core src/architecture.spec.ts
  src/testing/coreSpecs.spec.ts`, `npm run typecheck`, `HARNESS_TEST_WORKERS=4 npm run test:core` (the local gate
  `python3 scripts/local-checks.py --list` names for these paths: `cli-core`).
- **E2E (Mac Studio, isolated daemon, fake engines, throwaway home):** `npx vitest run --config vitest.e2e.config.ts
  e2e/paneLaunchScreens.e2e.ts`, three runs in a row, and once with the fakes started 15 s late (local only, not
  committed). Then the full `npm run test:e2e` on the final head (the PM's
  condition).
- **Idle cost:** 10 unbound fake Codex panes (`lazySessionStart`) with a window attached, core and `engine-codex`
  CPU-ms and event-loop p99 through `e2e/harness/corePerf.cjs` over the first 15 s and to 3 min, then 10 bound idle
  panes over 5 min; reads from the log line at the bind. Base and head, same machine. Since the review: also 10 panes
  held at Codex's update screen, and both kinds with no client (a tool connection only), over the first 15 s and to
  3 min.
- **Real engines (tester, later):** Claude Code 2.1.351 at its trust screen and Codex 0.178.0's update screen in a
  Harness pane, throwaway homes, local backend. Windows: the tester job the leader named.
