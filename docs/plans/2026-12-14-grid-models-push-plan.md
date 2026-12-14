# Remove the `grid_models_changed` push (#5295): implementation plan

> **For agentic workers:** run this plan by [docs/joining/phases.md phase 3](../joining/phases.md): one implementer per
> task, test first, from the queue. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The daemon sends no `grid_models_changed` frame to any window, the Desktop ignores one that still arrives,
and every piece of code that exists only for the push goes.

**Architecture:** First the models service stops telling the core "the windows' lists changed" (the behavior, red
first, Task 1). Then the plumbing that carried that call, now dead, goes end to end: the core API member, the models
port's `lists()`, the socket's push and its per-window state, the out-of-process routing and the stubs (Task 2). The
Desktop drops its handler and every comment that promises the push (Task 3). The change signal inside the grid models
module stays for its other listeners: the agents' frames and the glances to the core.

**Tech stack:** TypeScript daemon (`cli/`, vitest), Flutter/Dart Desktop (`desktop/`, flutter_test).

**Spec:** [2026-12-14-grid-models-push-design.md](2026-12-14-grid-models-push-design.md). Read it with this plan.
Issue: [#5295](https://github.com/autonomous-ai/openharness/issues/5295).

**Main checkout:** `/Users/macstudio5/harnesses/openharness-wt/grid-models-push`, branch `fix/5295-grid-models-push`,
base `origin/main` `e03f8ba34a`.

## Global constraints

- No new frame, timer, poll or setting, and no read added after a start, a stop or a Set up (leader, Q3).
- The 181 s stale-list timer stays: `GridModelsService.observeMachines`, `cancelStaleList` (leader, Q1).
  `changed()`, `onChange` and `onGridModelsChanged` stay.
- `grid_models_list`, its `rowState` field and `gridModelsPayload` stay as they are.
- The TUI (`tui/`) is not touched.
- The core only loses code: no new rule, list or record. `cli/src/architecture.coreFiles.txt` and
  `cli/src/architecture.coreSpecs.txt` do not change.
- No fixed sleeps. A test waits on an event (a listener call, an answer), or moves a fake clock.
- The shared Mac Studio allows at most 4 test workers a run: vitest `--maxWorkers=4`, flutter `--concurrency=4`.
- The CLI's checks run on a Node inside `cli/package.json` `engines.node` (`>=22.15.0 <27`), first on PATH.
- Installed dependencies: clone `cli/node_modules` and `desktop/.dart_tool` from a checkout whose lockfile matches
  ([roles.md](../joining/roles.md)); install only when none does.
- Desktop: format only the files you changed (`dart format <file>`), never `lib/` or `test/` wholesale. No UI element
  changes, so the design doc and its gallery do not change.
- No new path, so no new measure.
- Platforms: daemon and Desktop on macOS, Linux and Windows. No platform code is touched.
- Commits carry `Harness-Agent: Builder11 (builder, Claude Code, tab Leader)`. Never push.

## Decisions this plan makes (the spec's "Left to the planner")

- **The split.** The daemon is two tasks: Task 1 changes the behavior; Task 2 removes the plumbing that is dead
  after it. Task 2 changes no behavior, so it has no red test and is one commit. Task 3, the Desktop, shares no file
  with either and runs at once.
- **The absence assertion in `services/models.spec.ts`** is type-safe across Task 2: `windowsTold(core)`, the names of
  the `core.clients` doors that were called, must equal `[]`. It never names the member Task 2 removes.
- **The push's tests, one by one:**

  | Test | Becomes |
  |---|---|
  | `models.spec.ts` › `tells the core the windows' lists may have changed, whatever the agents` | deleted; Task 1's real-clock test replaces it |
  | `models.spec.ts` › `Set up — … and tells the windows` | absence (Task 1) |
  | `models.spec.ts` › `is built on this machine: …` (`onChanged`) | absence (Task 1) |
  | `models.spec.ts` › the two `not.toHaveBeenCalled()` checks (list read, refused set-up) | `windowsTold(core)` is `[]` (Task 1) |
  | `models.spec.ts` › `builds the lists the windows are pushed …` | deleted with `lists` (Task 2) |
  | `backendSocket.gridReads.spec.ts` › `pushes grid_models_changed when a read it did not wait for changes the list` | absence, for a `rowState` window (Task 1) |
  | `backendSocket.gridReads.spec.ts` › the wake test's last step ("says so to the window without being asked") | the window's next ask carries `wakeOutcome` (Task 1) |
  | `backendSocket.gridReads.spec.ts` › `pushes each window the form it asked for` | deleted; `labels the row as unavailable …` keeps the per-ask forms (Task 1) |
  | `backendSocket.spec.ts` › `pushes each window the list in the form it asked for …` | deleted (Task 2) |
  | `backendSocket.dialWatch.spec.ts` › the `sendLocal(() => attached)` line | deleted with the function form (Task 2) |
  | `core/modelsLink.spec.ts` › `the lists the windows are pushed …` | deleted (Task 2) |
  | `core/modelsLink.spec.ts`, `services/modelsProcess.spec.ts` › `the two pushes to the windows …` | keep `gridNamed` only, renamed (Task 2) |
  | `grid_picture_test.dart` › `a grid_models_changed push replaces it with no request` | absence: a stray frame changes nothing (Task 3) |
  | `grid_picture_test.dart` › `a read that was out when a push landed …` | the same guarantee against a wake's answer (Task 3) |
  | `grid_picture_test.dart` › `a push reaches the manager …`, `a push lands in the open menu …` | another surface's read reaches them, with no read of their own (Task 3) |

- **Also goes, found while reading** (each exists only for the push):
  - `BackendSocket.sendLocal`'s per-window form, `frame: Frame | ((connId: string) => Frame)`. It came with the push
    (`bebe155581`), and `pushGridModels` is its only caller.
  - Comments that say the list is pushed to the windows:
    - `cli/src/lib/gridModels.ts`: comment lines only, no code;
    - `desktop/lib/widgets/grid_model_picker.dart`;
    - `desktop/lib/models/model_manager_controller.dart` line 579.

## Review focus

Five inputs or failure modes the spec implies that no task's main tests exercise. Each line's test is in the task
named.

1. **A wake's progress on this computer's own window, with no push.** The window's next ask carries `wakeOutcome`
   (Task 1, the converted wake test). The Desktop's `_followWake` asks every 5 s (`resting_models_test.dart`,
   unchanged).
2. **An agent's frame when its grid's note moves.** The same listener lost its window call. The frame is still sent
   again (Task 1's real-clock test checks `core.agents.sync`).
3. **Models in its own process.** A change still tells the core the glances. The process's core API asks only
   `gridNamed` (Task 2, `modelsProcess.spec.ts`).
4. **The Model Manager and the pane picker without the push.** They still take another surface's read, with no read
   of their own (Task 3).
5. **A read in flight when a wake's answer lands.** The older answer is not adopted. That guarantee used to be tested
   only against the push (Task 3).

## Tasks at a glance

| Task | What | Depends on | Ordered after (shared file) | Effort |
|---|---|---|---|---|
| 1 | Daemon: the models service tells the windows nothing | — | — | high |
| 2 | Daemon: the push's plumbing goes | 1 | 1 (`services/models.ts`, `services/models.spec.ts`, `backendSocket.gridReads.spec.ts`) | high |
| 3 | Desktop: a stray `grid_models_changed` changes nothing; comments | — | — | high |

**Ready at the start:** 1, 3. **Longest chain:** 1 → 2, two tasks.

---

### Task 1: Daemon: the models service tells the windows nothing

**Files:**
- Modify: `cli/src/services/models.ts`:
  - drop `core.clients.gridModelsChanged()` from the `onGridModelsChanged` listener (line 134);
  - drop it from `LocalModels`' `onChanged`, which becomes `() => forgetGridModels()` (line 254);
  - drop the setup branch's `if (setup && !unready) core.clients.gridModelsChanged()` (line 281);
  - update the comments above the listener (lines 127–131) and above `new LocalModels` (line 248). A window learns of
    a change on its next ask.
- Test: `cli/src/services/models.spec.ts`, `cli/src/backendSocket.gridReads.spec.ts`.

**Interfaces:**
- Produces: nothing in `services/models.ts` calls `core.clients.gridModelsChanged`. That is what makes Task 2's
  removal a change with no behavior.
- `backendSocket.gridReads.spec.ts`'s fixture keeps `clients: { gridModelsChanged: () => { void here.pushGridModels() } }`
  in this task. It copies `core/main.ts`'s wiring, so the socket test is red on the base. Task 2 removes it.

- [ ] **Step 1: Write the failing tests.**
  - `models.spec.ts`: add the helper
    `windowsTold(core: ReturnType<typeof fakeCore>): string[]`, the names of the `core.clients` entries that are mock
    functions with at least one call. Add a fixture `STUDIO_OFFLINE`, the same body as in `backendSocket.gridReads.spec.ts`
    (`studio-id`, `status: 'offline'`).
  - `models.spec.ts` › `the model pictures on agents' frames` › new test `a machine list that labels a computer
    offline, and the stale-list timer 181 s after it, reach the agents' frames and tell the windows nothing`. It uses
    the real grid models service:
    - `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })`;
    - `const real = await vi.importActual<typeof import('../lib/gridModels.js')>('../lib/gridModels.js')`, then
      `real.resetGridModels()`;
    - `vi.mocked(onGridModelsChanged).mockImplementationOnce(real.onGridModelsChanged)`;
    - `vi.mocked(observeMachineList).mockImplementation(real.observeMachineList)`;
    - `setup([onGrid('a1', 'awake')])`;
    - `heard()` counts `core.agents.advertised` calls (only the listener calls it).

    Then:
    - `port.machines(STUDIO_OFFLINE, 'computer-here')`, advance 60 000 ms, and `port.machines(...)` again;
    - advance 250 ms (`CHANGE_COALESCE_MS`): `heard()` is 1 and `core.agents.sync` was called once;
    - advance `MACHINE_LIST_FRESH_MS + 1_000` (import `MACHINE_LIST_FRESH_MS` from `../lib/gridPresence.js`): `heard()`
      is 2;
    - `expect(windowsTold(core)).toEqual([])`.

    In `finally`: `vi.mocked(observeMachineList).mockReset()` and `vi.useRealTimers()`.
  - Delete `tells the core the windows' lists may have changed, whatever the agents`.
  - Rename `Set up — a list read carrying setup — signs grid in with the account's own grid, answers, and tells the
    windows` to `… answers, and tells the windows nothing`. Its last line becomes `expect(windowsTold(core)).toEqual([])`.
  - `is built on this machine: …`: after `local.options.onChanged()`, `forgetGridModels` was called once and
    `windowsTold(core)` is `[]`. The comment becomes "A start or stop finished: every list reads again on its next ask;
    the windows are told nothing."
  - The two `expect(core.clients.gridModelsChanged).not.toHaveBeenCalled()` become `expect(windowsTold(core)).toEqual([])`.
  - `backendSocket.gridReads.spec.ts`: replace `pushes grid_models_changed when a read it did not wait for changes the
    list` with `a read it did not wait for changes the list: a row-state window is told nothing, and its next ask has
    the change`. Every ask carries `{ rowState: true }`. Steps:
    - `const changes = vi.fn(); service.onChange(changes)`;
    - ask; wait (`vi.waitFor`) until `changes` has 1 call (the first read: empty to `Small-Q4`);
    - `clock += 20_000`; the overview gains `big-q8`; `overviewDelayMs = 400`;
    - ask: `reply.models` has 1 row (answered from the picture);
    - wait until `changes` has 2 calls;
    - ask again: `reply.models` equals `[{ id: 'Small-Q4', node: 'mac' }, { id: 'big-q8', node: 'mac' }]`;
    - `frames.filter((f) => f.type === 'grid_models_changed')` equals `[]`;
    - `seen` paths are still two overview reads and one `/nodes/discover` (the third ask read nothing);
    - `expectNoCredential()`.
  - The wake test `answers "waking" at once …`: its last step becomes "It ends, and the window's next ask says how".
    After `await service.settled()`, ask `{ rowState: true }`. `grids[0]` matches `{ name: OWN, wakeOutcome:
    'not_started' }`, and no `grid_models_changed` frame arrived.
  - Delete `pushes each window the form it asked for`.
- [ ] **Step 2: Run them and see them fail.**
  `cd cli && npx vitest run --maxWorkers=4 src/services/models.spec.ts src/backendSocket.gridReads.spec.ts`.
  Expected: FAIL. In `models.spec.ts`, `windowsTold(core)` is `['gridModelsChanged']` in the real-clock, Set up and
  `onChanged` tests. In `gridReads`, the row-state window's frames hold `grid_models_changed`.
- [ ] **Step 3: Commit the tests.**
- [ ] **Step 4: Make them pass.** Make the `services/models.ts` changes listed under Files. Nothing else.
- [ ] **Step 5: Run them and see them pass.** Same command. Expected: PASS. Then run
  `npx vitest run --maxWorkers=4 src/services/modelsProcess.spec.ts src/backendSocket.spec.ts`. Expected: PASS
  (unchanged). Then `npm run typecheck`. Expected: no errors (the new spec code is typed).
- [ ] **Step 6: Commit the code.**

### Task 2: Daemon: the push's plumbing goes

No behavior changes: after Task 1, nothing calls `clients.gridModelsChanged`, and so nothing calls `pushGridModels`,
`ModelsPort.lists` or `sendLocal`'s function form. There is no red test; this is one commit, checked by the
typecheck and the specs.

**Files:**
- Modify: `cli/src/backendSocket.ts`:
  - remove `rowStateWindows` (field and doc, line 335–338), its `delete` in `unregisterLocalClient` (line 835), and
    its `add` with the three comment lines above it (lines 1136–1139);
  - remove `pushGridModels()` and its doc (lines 563–575);
  - narrow `models` to `Pick<ModelsPort, 'annotation' | 'moveTarget' | 'moved' | 'apiTarget'>`, and drop "the lists
    it pushes the windows" from its doc;
  - make the signature `sendLocal(frame: Frame): void` again. Remove the per-window branches, the doc line "One frame
    to every window on this computer — or, given a function, each window its own." (added with the function form), and
    the clause "; a frame made per window is never a state event".
- Modify: `cli/src/core/api.ts`:
  - remove `clients.gridModelsChanged` and its doc;
  - remove `ModelsPort.lists` and its doc;
  - remove `lists: 2 * MINUTE` from `LONG_ANSWERS.models`; its comment bullet becomes "A launch target and the private
    grid's name each run a few `grid` calls of up to 30 s.";
  - remove `lists` from `MODELS_FALLBACKS` (and ", and no push of the lists" from its doc) and from `MODELS_OFF`;
  - remove `gridModelsChanged` from `CoreApiDeps`, `createCoreApi`'s destructuring and `clients`.
- Modify: `cli/src/core/main.ts`: remove the `gridModelsChanged: () => { void backendRef?.pushGridModels() },` line.
- Modify: `cli/src/core/modelsLink.ts`:
  - remove `lists` and the `gridModelsChanged` query branch;
  - in the header, drop "the lists the windows are pushed", and change "the two pushes to the windows" to "the
    account's grid's name once it has one (`gridNamed`)".
- Modify: `cli/src/services/models.ts`: remove the `lists` port member and its comment (lines 171–178). Its imports
  stay: `grid_models_list` uses them.
- Modify: `cli/src/services/modelsProcess.ts`:
  - remove `gridModelsChanged: () => told('gridModelsChanged')` and the `lists` port call;
  - its header's "and the two pushes to the windows told to it" becomes "and the account's grid's name told to it
    (`gridNamed`)".
- Modify, to drop the `gridModelsChanged: () => {}` stub:
  - `cli/src/services/processCoreApi.ts`;
  - `cli/src/services/searchProcess.ts`;
  - `cli/src/services/viewersProcess.ts`;
  - `cli/src/services/workspacesProcess.ts`.
- Modify: `cli/src/testing/fakeCore.ts`: remove `gridModelsChanged: vi.fn()`.
- Modify: `cli/src/lib/gridModelsPayload.ts`: the header becomes "What `grid_models_list` answers (the models service,
  services/models.ts): a pure function of the sections."
- Modify (comment lines only): `cli/src/lib/gridModels.ts`:
  - line 98: "one push" becomes "one change";
  - line 103: "… lands behind the answer and is pushed" becomes "… lands behind the answer, for the next ask";
  - line 503: "What a push is about" becomes "What a change is about";
  - line 565: "tell the windows when it does" becomes "say so when it does".
- Modify: `docs/design/2026-10-03-harnessd.md` lines 689–690: drop ", as does the `grid_models_changed` push, sent to
  each window in the form it asked for", ending the sentence at "(`grid_fleet_capabilities`)."
- Test:
  - `cli/src/backendSocket.spec.ts`:
    - `serveModels` loses its `clients:` line;
    - the `daemon()` stub at line 3626 loses `lists`;
    - delete `pushes each window the list in the form it asked for …`;
    - rename the describe `the models lists pushed to the windows` to `the agents' frames and the grid commands'
      handshake`.
  - `cli/src/backendSocket.gridReads.spec.ts`:
    - the fixture loses `clients: { gridModelsChanged … }`;
    - the `beforeEach` comment becomes "Before the models service, which subscribes to the service it finds, for the
      agents' frames.";
    - `here`'s comment becomes "This test's socket, not the variable's, which the next test replaces.".
  - `cli/src/backendSocket.dialWatch.spec.ts`: delete `socket.sendLocal(() => attached)`. The window's types become
    `['dial_status', 'dial_status', 'dial_scroll']`.
  - `cli/src/core/api.spec.ts`:
    - drop `gridModelsChanged` from the deps (line 131) and its `toBe` (line 302);
    - drop the `MODELS_OFF.lists()` line (614);
    - drop `'lists'` from the allowed `LONG_ANSWERS` keys (626).
  - `cli/src/core/modelsLink.spec.ts`:
    - delete `the lists the windows are pushed, in both forms, or unavailable`;
    - `the two pushes to the windows, …` becomes `the account's grid's name, and nothing for a question it does not
      know`, without its two `gridModelsChanged` lines.
  - `cli/src/services/models.spec.ts`: delete `builds the lists the windows are pushed from the pictures as they
    stand, in both forms`.
  - `cli/src/services/modelsProcess.spec.ts`:
    - the fake port loses `lists`;
    - the request names lose `'lists'`;
    - the `options.requests.lists` assertion goes;
    - `tells the core the two pushes to the windows, a lost one lost quietly` becomes `tells the core the grid's name,
      a lost one lost quietly`, asking only `[['gridNamed', { name: 'mine' }]]`.
  - Delete the one `api.clients.gridModelsChanged()` line in each of:
    - `cli/src/services/processCoreApi.spec.ts`;
    - `cli/src/services/searchProcess.spec.ts`;
    - `cli/src/services/viewersProcess.spec.ts`;
    - `cli/src/services/workspacesProcess.spec.ts`.

**Interfaces:**
- Consumes: Task 1. Nothing in `services/models.ts` calls `core.clients.gridModelsChanged`.
- Produces:
  - `CoreApi['clients']` has no `gridModelsChanged`;
  - `ModelsPort` has no `lists`;
  - `BackendSocket.sendLocal(frame: Frame): void`;
  - `BackendSocket.models: (() => Pick<ModelsPort, 'annotation' | 'moveTarget' | 'moved' | 'apiTarget'>) | null`.

- [ ] **Step 1: Remove everything listed under Files.**
- [ ] **Step 2: Typecheck.** `cd cli && npm run typecheck`. Expected: no errors. The checked set includes specs, e2e
  and scripts.
- [ ] **Step 3: Nothing left behind.** Run from the checkout root:
  - `git grep -n -e gridModelsChanged -e pushGridModels -e rowStateWindows -- cli docs ':!docs/plans'`. Expected: no
    output.
  - `git grep -n grid_models_changed -- cli docs ':!docs/plans'`. Expected: only the absence assertions in
    `backendSocket.gridReads.spec.ts`.
  - `git grep -n -E "\.lists\(|'lists'|lists: (async|later|vi\.fn|\(\) =>|2 \*)|lists\(\): Promise" -- cli/src`.
    Expected: no output. On the base it matches exactly the `lists` members, calls and stubs this task removes.
- [ ] **Step 4: Run the specs.**

  ```bash
  cd cli && npx vitest run --maxWorkers=4 src/backendSocket.spec.ts src/backendSocket.gridReads.spec.ts \
    src/backendSocket.dialWatch.spec.ts src/core/api.spec.ts src/core/modelsLink.spec.ts src/services/models.spec.ts \
    src/services/modelsProcess.spec.ts src/services/processCoreApi.spec.ts src/services/searchProcess.spec.ts \
    src/services/viewersProcess.spec.ts src/services/workspacesProcess.spec.ts src/architecture.spec.ts
  ```

  Expected: PASS.
- [ ] **Step 5: The core's lists are unchanged.** `cd cli && npx tsx scripts/gen-core-specs.ts`, then
  `git diff --exit-code src/architecture.coreFiles.txt src/architecture.coreSpecs.txt`. Expected: no diff.
- [ ] **Step 6: Commit** (one commit).

### Task 3: Desktop: a stray `grid_models_changed` changes nothing; comments

**Files:**
- Modify: `desktop/lib/state/app_state.dart`:
  - remove `case 'grid_models_changed':` and its body (lines 22071–22076). The frame then falls to `default:`, which
    returns without notifying.
  - Doc comments:
    - `_askGridModels` (12001–12004): drop "— and a loopback window that asked this way gets its
      `grid_models_changed` pushes in the same form".
    - `wakeGridModels` (12029–12031): "Its progress reaches a window only by asking again — which [_followWake]
      does, …".
    - `_followWake` (12066–12068): drop "Harmless where pushes do arrive (this computer's own daemon):" and "and a
      push that already ended the wake ends this at its next tick".
    - `refreshGridModels` (12100–12102): "An answer that was already on its way when a wake's answer landed
      ([wakeGridModels]) is returned to its caller but not adopted: the wake's is newer."
    - `readGridPicture` (12130): "newer than the answer when a wake's answer landed meanwhile".
- Modify: `desktop/lib/state/grid_pictures.dart`:
  - the class doc says it is fed by every `grid_models_list` answer ([AppNotifier.refreshGridModels],
    [AppNotifier.wakeGridModels]), with no push;
  - `epochOf`'s doc: "so that an answer which was already on its way when a wake's answer landed cannot overwrite it".
- Modify: `desktop/lib/core/models.dart` line 1741: `GridModels.fromReply`'s doc drops "— and the
  `grid_models_changed` push, which carries the same document —".
- Modify: `desktop/lib/models/model_manager_controller.dart`:
  - line 317: "Another surface's read changed the app's picture …";
  - line 579: "a wake's answer that landed meanwhile is newer".
- Modify: `desktop/lib/widgets/grid_model_picker.dart`:
  - line 149: drop "— or the daemon has pushed it —";
  - line 185: "— another surface read it.";
  - line 296: "a list another surface read lands in an idle window".
- Test: `desktop/test/grid_picture_test.dart`.

**Interfaces:** none shared with Tasks 1–2.

- [ ] **Step 1: Write the failing test and convert the push tests.**
  - `the app-level picture` › replace `a grid_models_changed push replaces it with no request` with `a
    grid_models_changed frame from an older daemon changes nothing and asks nothing`:
    - `await app.refreshGridModels('m')`;
    - keep `before = app.gridPictures['m']` and `epoch = app.gridPictures.epochOf('m')`;
    - count `gridPictures` notifications;
    - `handleEventForTest('m', {'type': 'grid_models_changed', 'payload': _reply(state: 'asleep', node: 'studio')})`;
    - expect: `identical(app.gridPictures['m'], before)`, the epoch unchanged, 0 notifications, `daemon.asked == 1`.
  - Replace `a read that was out when a push landed does not overwrite the push` with `a read that was out when a
    wake's answer landed does not overwrite it`:
    - hold the next read (`daemon.hold`), then `final read = app.refreshGridModels('m')`;
    - `daemon.reply = _reply(state: 'waking')`, then `await app.wakeGridModels('m', 'home')`;
    - complete the hold, `await read`;
    - the picture's section state is `GridSectionState.waking`.

    `_Daemon.hold`'s doc becomes "… so a test can land a wake's answer while a read is still out."
  - `the Model Manager timer` › replace `a push reaches the manager with no read of its own` with `another surface's
    read reaches the manager with no read of its own`:
    - after `start` and a pump, keep `reads = app.gridReads`;
    - `app.inventory = GridModels.fromReply(_reply(ids: ['Read-Model']))`, then `await app.refreshGridModels('m')`;
    - expect `controller.sections.single.models.single.id == 'Read-Model'` and `app.gridReads == reads + 1` (only the
      other surface's read).
  - `the pane picker prefetch` › replace `a push lands in the open menu with no request` with `another surface's read
    lands in the open menu with no request of its own`. This test taps the picker open as a person does:
    - with the menu open, `asked = daemon.asked`;
    - `daemon.reply = _reply(ids: ['Read-Model'])`, then `await app.refreshGridModels('m')`, then `pumpAndSettle`;
    - expect `find.text('Read-Model')` findsOneWidget and `daemon.asked == asked + 1`.
- [ ] **Step 2: Run it and see it fail.** `cd desktop && flutter test --concurrency=4 test/grid_picture_test.dart`.
  Expected: only `a grid_models_changed frame from an older daemon changes nothing and asks nothing` fails: the picture
  was replaced. The converted tests pass on the base.
- [ ] **Step 3: Commit the tests.**
- [ ] **Step 4: Make it pass.** Make the `app_state.dart` case removal and the comment changes listed under Files.
- [ ] **Step 5: Run and see it pass.**
  - `cd desktop && flutter test --concurrency=4 test/grid_picture_test.dart test/resting_models_test.dart
    test/model_search_catalog_test.dart`. Expected: PASS.
  - `flutter analyze` on the six files. Expected: no issues.
  - `dart format` on `test/grid_picture_test.dart` only.
  - `git grep -n grid_models_changed -- desktop`. Expected: only the absence test.
- [ ] **Step 6: Commit the code.**

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list <the branch's paths>` names one gate:
- `cli-core`: `npm run test:core`, run in `cli/` on macOS.
- It covers `backendSocket.ts`, `core/api.ts`, `core/main.ts`, `core/modelsLink.ts` and `services/*`.
- It also runs the core-listed specs:
  - `backendSocket.spec.ts`;
  - `backendSocket.gridReads.spec.ts`;
  - `backendSocket.dialWatch.spec.ts`;
  - `core/modelsLink.spec.ts`;
  - `services/models.spec.ts`.

The local-gates tester runs it at the final head from a clean tree, in its own worktree on this Mac Studio:
`npm run test:core -- --maxWorkers=4` (the 4-worker cap; a receipt may carry ` -- --maxWorkers=N`,
`scripts/local-checks.py` `MAX_WORKERS`). Its receipt goes into the PR body; the leader wants it recorded. Every core file only shrinks, so
`coverage-baseline.core.json` cannot grow. If it reports a file now fully covered, that file's entry is deleted.

**End to end: none before merge, and why.**
- `backendSocket.gridReads.spec.ts` already drives the real socket, the real models service in a service host and
  the real grid models service against a fake relay and a fake `grid`. That is this path end to end inside the
  daemon.
- An isolated daemon ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)) that is signed
  out reads no machine list, so the timer behind the idle frames never runs there.
- A signed-in second daemon, and swapping the everyday daemon, are excluded (leader, Q4).
- No `cli/e2e` file names the frame. PR CI runs the CLI unit suite and the Desktop suite on Linux.

**Not needed, and why:**
- `test:harnessd`, `test:local-models`, `test:remote-viewers`, `test:portability`: none of their files change.
- Desktop tests on macOS: no macOS-specific code; `local-checks.py` names none.
- The full CLI end to end, Harness Device, the VS Code extension, OS images: their areas are untouched.
- Windows by hand: no platform code changes. The Desktop change is the removal of one `case`.

**Platforms.** macOS, Linux and Windows. The daemon and the Desktop change the same on all three. PR CI runs on Linux;
`cli-core` runs on macOS.

**The pull request carries** (the builder's):
- the before count of `grid_models_changed` lines in `~/.harness/logs/app-<day>.log` on this Mac Studio: 564
  (12-12) and 565 (12-13);
- the red-then-green runs of Tasks 1 and 3 (the commit of the tests, then the commit of the code);
- the `cli-core` receipt;
- the platforms;
- the lag the leader accepted (Q3): after a local model start or stop, or grid Set up, the Model Manager's list moves
  on its next read, within 20 s while its panel is open; a pane picker's moves when it opens.

**After the release (the builder, not a tester; leader, Q4).** Once the release that carries this reaches this Mac
Studio, post on #5295 the count of `grid_models_changed` lines in that day's `~/.harness/logs/app-<day>.log`.
Expected: 0 from that daemon on. Lines from an older daemon on another computer are possible.

## Open questions

None.

## Found, not done

None for this item (the leader holds the `scripts/local-checks.py --run` worker-cap finding).
