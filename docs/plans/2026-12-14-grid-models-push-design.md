# Remove the `grid_models_changed` push (#5295)

## Intent

The daemon sends `grid_models_changed` to the Desktop about every 2.5 minutes while nothing changes: 565 frames on
2026-12-13 in this Mac Studio's Desktop log (`~/.harness/logs/app-20261213.log`), 564 on 12-12 (census on #5293). The
push serves the grid model feature, which AGENTS.md lists as unmaintained: it is changed only to remove it. This item
removes the push, its one listener (the Desktop), and the code only they use. Idle daemon work and idle frames are a
hot path (AGENTS.md, code standard 4).

## Goals

- The daemon sends no `grid_models_changed` frame to any window, for any cause: a machine-list read, a background grid
  read, a wake, a local model started or stopped, grid set up.
- The Desktop no longer handles the frame; one that still arrives (an older daemon) changes nothing.
- Every piece of code that exists only to build, route or send the push goes, in the same pull request.

## Non-goals (the PM's note: the grid models stay otherwise untouched)

- **The 181 s stale-list timer stays** (`GridModelService.observeMachines`, `cancelStaleList`; leader's answer Q1 (b)).
  It drops stale "seems offline" labels from the agents' notes when machine lists stop arriving. With the push gone it
  sends no frame to a window: its only listener left is the glances to the core, which say a change once.
- `GridModelService.changed()` / `onChange` / `onGridModelsChanged` stay: the models service still tells the core the
  grids' glances through them (`services/modelsProcess.ts` `tellGlances`), and re-pushes the frames of agents whose
  grid annotation moved (`services/models.ts`).
- `grid_models_list` stays as it is, `rowState` included: its answer's form is chosen per ask. `gridModelsPayload`
  stays (it builds that answer).
- The Desktop's wake follow-up (`_followWake`) stays: it already re-reads every window while a section is waking, so
  wake progress still reaches the local window.
- The TUI (`tui/`, unmaintained) keeps its handler: it simply never receives the frame, and its build does not depend
  on the daemon.

## Anti-goals

- No change to what an agent's frame or note says about its grid.
- No new frame, timer, poll or setting to replace the push, and no read added after an act (leader, Q3). A window
  learns of a change on its next read, as a remote window always has: after a local model start or stop, or grid Set
  up, the Model Manager's list moves on its next read, within 20 s while its panel is open; a pane picker's when it
  opens. The pull request says so.

## Approaches

1. **Remove the push end to end (chosen).** Sender, routing and listener go; the change signal inside the models service
   stays for its other listeners. Ends every idle frame, and deletes code of an unmaintained feature.
2. **Stop only the timer's unconditional `changed()`** (fire only when a verdict actually flips). One file, but the push
   and its listener stay alive for an unmaintained feature, and the issue asks for their removal. Rejected.
3. **Remove only the Desktop listener.** The daemon keeps building and sending frames nobody reads. Rejected.

## What goes

**Daemon (TypeScript, `cli/`)**
- `backendSocket.ts`: `pushGridModels()`; the `rowStateWindows` set, its `add` on a `grid_models_list` ask and its
  `delete` on close, and their comments.
- `core/main.ts`: the `gridModelsChanged` client wiring.
- `core/api.ts`: `clients.gridModelsChanged` (type, deps field, both destructurings); the models port's `lists()` (type,
  its timeout entry, its unavailable and default entries).
- `core/modelsLink.ts`: `lists()`, the `gridModelsChanged` query answer, and the header comment's mention of the pushed
  lists.
- `services/models.ts`: the `lists` port implementation; the three `core.clients.gridModelsChanged()` calls (the
  `onGridModelsChanged` listener keeps its agent-frame work; `LocalModels.onChanged` keeps `forgetGridModels()`; the
  setup branch drops its call).
- `services/modelsProcess.ts`: `gridModelsChanged: () => told('gridModelsChanged')` and the `lists` answer.
- Stubs that exist only to satisfy the removed members: `services/processCoreApi.ts`, `services/searchProcess.ts`,
  `services/viewersProcess.ts`, `services/workspacesProcess.ts`, `testing/fakeCore.ts`.
- `lib/gridModelsPayload.ts`: its comment stops naming the push.
- Specs that test the push or stub the removed members (`backendSocket.spec.ts`, `backendSocket.gridReads.spec.ts`,
  `core/api.spec.ts`, `core/modelsLink.spec.ts`, `services/models.spec.ts`, `services/modelsProcess.spec.ts`,
  `services/processCoreApi.spec.ts`, `services/searchProcess.spec.ts`, `services/viewersProcess.spec.ts`,
  `services/workspacesProcess.spec.ts`): tests of the push are deleted or turned into its absence; the rest lose the
  stub.
- `docs/design/2026-10-03-harnessd.md`: the line describing the push.

**Desktop (Flutter, `desktop/`)**
- `lib/state/app_state.dart`: `case 'grid_models_changed'`; doc comments that promise the push (`_askGridModels`,
  `wakeGridModels`, `_followWake`, `refreshGridModels`).
- Doc comments in `lib/state/grid_pictures.dart`, `lib/core/models.dart`, `lib/models/model_manager_controller.dart`.
- `test/grid_picture_test.dart`: the tests that drive the push go; what they also cover that still exists (an in-flight
  answer older than a wake's is not adopted) stays covered through the remaining path.

`cli/src/architecture.coreFiles.txt` does not change: no file leaves or joins the core; three core files shrink.

## Tests (red first, leader's answer Q2)

- **Daemon, models service** (`services/models.spec.ts`, the real service, fake clock, no sleeps): a machine-list read
  (`observeMachineList`), the 181 s stale-list timer firing after it, a local model started or stopped and a grid set
  up tell the core nothing for the windows. Red on `main`, where each calls `core.clients.gridModelsChanged()`. The core
  wires that client to the socket inline in `core/main.ts`, which no spec runs, so this is the layer where the push
  starts (builder's call).
- **Daemon, socket** (`backendSocket.gridReads.spec.ts`): a local window that asked `grid_models_list` with `rowState`
  receives no `grid_models_changed` while the models service's pictures change. The spec's fixture today copies
  `main.ts`'s wiring (`gridModelsChanged: () => pushGridModels()`); it goes with the member.
- **Desktop:** a `grid_models_changed` frame arriving (from an older daemon) leaves `gridPictures` unchanged and asks
  nothing (`grid_picture_test.dart`). Red on `main`, where it adopts the payload.

## Numbers

The count of `grid_models_changed` lines in `~/.harness/logs/app-<day>.log` on this Mac Studio: before, 564 (12-12) and
565 (12-13). After: posted on #5295 once the release that carries this change reaches this Mac Studio (leader, Q4); the
everyday daemon is not swapped to measure it. The pull request carries the before count and the red-then-green tests.

## Platforms

Daemon and Desktop on macOS, Linux and Windows; no platform code is touched. PR CI runs the CLI and Desktop suites on
Linux; the local gates run on this Mac: `cli-core` (`npm run test:core`, a core file changes) and the Desktop tests
on macOS that `scripts/local-checks.py` names.

## Left to the planner

- The task split and order (the daemon and Desktop halves share no file and can run at once).
- Which existing spec tests of the push become absence tests and which are deleted.
