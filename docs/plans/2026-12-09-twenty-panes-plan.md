# A tab holds up to 20 panes (#4963) Implementation Plan

> **For agentic workers:** execute this plan with docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** a tab holds up to 20 panes on every surface that shows the desk, with no other behavior change.

**Architecture:** one cap per side, 9 → 20: the backend's `DESK_MAX_PANES` (writes held at 20, reads lenient up to the
apps' own 64), and one `deskMaxPanes` per app (Desktop, mobile) that every spot assuming 9 follows. No new shapes,
keys or settings.

**Tech Stack:** TypeScript + zod + vitest (backend), Flutter/Dart (Desktop, mobile), Python and Node (benchmark
tooling), Markdown (docs).

**Spec:** [docs/plans/2026-12-09-twenty-panes-design.md](2026-12-09-twenty-panes-design.md). Base `origin/main`
8fc9d6c7ef, branch `feat/4963-twenty-panes`.

## Global Constraints

- Cap: **20 panes a tab** on the desk (`DESK_MAX_PANES`, `deskMaxPanes`). The apps' own ceiling stays **64**
  (`AppNotifier.maxPanes`, Desktop and mobile).
- **Read leniently, write strictly:** every read path keeps a tab of up to 64 panes with every pane and drops only a
  layout over the cap; only `pane.add` is held at 20 (`seed` records up to 64, B2 as landed).
- ⌘1–⌘9 keep selecting tabs; no new keys. Panes are reached by click and the spatial pane keys (⌘H/J/K/L, ⌘ arrows).
- No new layout shapes: at 10–20 panes, `auto` and the lattice, plus the main+grid shapes offered up to 20. Each
  terminal keeps its 40×12 floor; the pane area scrolls as today.
- Copy: every refusal naming 9 names 20, built from the constant. Short, per [Naming System](../naming-system.md).
- `harness watch` and `scripts/watch-builders.sh` unchanged.
- Release order: backend first, then Desktop and mobile.
- Out of scope by the user's word (2026-12-09): the terminal client; `tui/` and the layout fixture it reads
  (`tests/fixtures/shared-pane-layouts.json`) stay untouched. A tab it writes (up to 64 panes) is still read leniently
  by the backend and the apps (B2, D1, M1).
- No check touches production, the person's `~/.harness` or the everyday daemon on port 18473.

## Review Focus

1. **Tiles that are not harnesses at the cap** (a viewer or an empty tile beside 20 harnesses): the viewer opens, the
   21st harness is refused, the desk holds 20. Test in Task D2 (`twenty_panes_paths_test.dart`). (What a layout of 21+ tiles does on the desk: Q2.)
2. **Two windows adding the 20th and 21st at once:** the desk takes one and drops the other, in order under
   `revision`. Test in Task B1 (one batch carrying both adds at 19 panes).
3. **A tab of more panes than the app's cap, from another surface** (an older or other client, a later backend): every
   app keeps every pane and writes no layout for it. Tests in B2, D1, M1.
4. **A narrow or short window with 20 panes:** no tile under 40×12, no render overflow, the area scrolls, the focused
   pane is revealed. Tests in D3 (lattice at 20) and D2 (the walk).
5. **⌘-digit with a 20-pane tab:** ⌘2 selects the second tab, not the second pane. Test in D2.

## Readers of `Desk.tabs` (spec, Data 5; from a search of the code)

| Reader | What it does past 9 today | Change |
| --- | --- | --- |
| `backend/src/routes/desk.ts` `readDesk` → `parseTabs` | drops a tab of 10+ panes whole | B1 (cap), B2 (lenient read) |
| `backend/src/lib/agentMessages.ts` `readAgentMessages`, `setAgentMessages` (via `parseTabs`) | reads panes, no count | none (follows B2) |
| `backend/src/lib/zoo.ts`, `backend/src/routes/control.ts` | not readers (cite the rule; register the routes) | none |
| `cli/src/gateway/accountRoutes.ts` | forwards `GET /api/desk`, `POST /api/desk/ops` unread | none |
| Desktop `desk_sync.dart` `DeskDoc/DeskTab/DeskLayout.fromJson`, `_deskApply`, `_deskReconcile`, `_applyDeskLayout` | no cap (layouts ≤ 64 tiles) | none |
| Desktop `_freezeDeskLayouts`, `deskTabFull`, legacy `PaneLayoutStore` | 9 | D1, D2 |
| Desktop add paths (picker, drag, move, reopen, starters, create, split, fork, reveal, search, groups) | 64 alone outside shared tabs | D2, D4 |
| Mobile `desk_sync.dart`, `phone_desk.dart`, `desk_groups.dart`, `machine_profile.dart` | no cap; layouts not applied | none |
| Mobile legacy `PaneLayoutStore` | 9 | M1 |

## Tasks

**Status:** done on the branch: B1, B2, B3, M1, W1, P1, P2, P3, P4. Running: D1. Not started: D2, D3, D4.

Dependencies: B1 → B2 → B3; D1 → D2 → D4; D1 → D3; P1 → P3; M1, W1, P2 and P4 stand alone. D3 shares no file
with D2 or D4. Longest open chain: D1 → D2 → D4, 3.

### Task B1: the backend desk holds 20 panes a tab (done)

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `backend/src/lib/desk.ts` (`DESK_MAX_PANES`, the presets key rule, comments)
- Test: `backend/src/routes/desk.test.ts`

**Interfaces:**
- Produces: `DESK_MAX_PANES = 20`; `deskLayoutSchema` presets keys are pane counts 2–20 written without a leading
  zero; `sizes` arrays of 2–20 tiles; `deskTabSchema.panes` up to 20 (so `seed` takes tabs of up to 20).

- [x] **Step 1: Write the failing tests** in the `desk ops — the merge rule` and `desk routes` groups:
  - `holds 20 panes a tab: the 21st pane.add changes nothing` — 21 `pane.add` on tab `a` → 20 panes; the last op
    alone → `changed: false`.
  - `two adds at 19 panes: the first lands, the second changes nothing` — a 19-pane tab, one batch of two adds → 20
    panes, the first add's pane last.
  - `takes a layout of 20 tiles and presets keyed 2 to 20` — `deskLayoutSchema.safeParse` true for keys `'2'`, `'9'`,
    `'10'`, `'20'` and a `'20:manual'` of 20 tiles; false for keys `'1'`, `'21'`, `'02'` and for 21 tiles.
  - route `takes a seed of a 20-pane tab and refuses one of 21` — `seed` with 20 panes → 200, the tab stored with 20;
    with 21 → 400, nothing written.
- [x] **Step 2: Run and see them fail:** `cd backend && npm test -- src/routes/desk.test.ts` → the four fail at 9.
- [x] **Step 3: Implement** `DESK_MAX_PANES = 20` and the presets key rule from the constant (no regex that lists the
  numbers by hand). Update the comment beside the constant: the apps' `deskMaxPanes`, not "the window's grid".
- [x] **Step 4: Run** the same command and `npm run typecheck` → pass.
- [x] **Step 5: Commit** (red commit, then this one).

### Task B2: reads keep a stored tab of up to 64 panes; a full desk's size is measured (done)

Landed (04ba3c9cda red, 3c52ffd9e7) as the PM answers 2 and 3 set, beyond the steps below: `seed` takes tabs of up to
64 panes whole, a `tab.layout` entry over the cap is dropped (never the batch), and the full-desk test asserts 1.1 MB.

**Effort:** xhigh (data, rollback). **Depends on:** B1 (same files).

**Files:**
- Modify: `backend/src/lib/desk.ts` (`parseTabs`, a stored-tab schema)
- Test: `backend/src/routes/desk.test.ts`

**Interfaces:**
- Produces: `DESK_READ_MAX_PANES = 64` (the apps' own ceiling); `parseTabs(raw: unknown): DeskTab[]` keeps a tab of up to
  64 panes whole and keeps its `layout` only when it passes `deskLayoutSchema`; writes are unchanged from B1.

- [x] **Step 1: Write the failing tests:**
  - `reads a stored tab of up to 64 panes whole and drops only a layout over the cap` — `parseTabs` of a 64-pane tab
    whose layout has presets `{'21': 'auto'}` and a 21-tile `'21:manual'`, beside a 20-pane tab with a valid layout →
    both tabs, 64 and 20 panes, the first with no `layout` key, the second's layout equal to what was stored.
  - `drops a stored tab of 65 panes, as any shape it cannot read`.
  - `keeps every pane of a stored tab over the cap through writes, and adds none` — a 25-pane tab: `pane.add` →
    `changed: false`; `pane.remove` → 24; `tab.rename` and `pane.move` keep 25.
  - route `serves a stored 25-pane tab and writes it back whole` — `findUnique` returns it with an over-cap layout:
    `GET` answers 25 panes and no layout; a `pane.remove` writes 24 panes through `updateMany`.
  - `a full desk at the caps stays under the named bound` — 24 tabs that each pass `deskTabSchema`: 20 panes with the
    longest ids the schema takes (`machineId` 128, `agentId` 160), presets 2–20 with 32-character ids, 16 arrangements
    of 20 tiles keyed with 80 characters and the longest fraction JSON prints (`0.0000012345678901234567`), a 4096-character
    `tmux`, an 80-character name. Assert `Buffer.byteLength(JSON.stringify({ revision, tabs }))` under the bound Q3
    names (measured: 1,090,708 bytes at 20; 565,348 at 9), and log the number for the PR.
- [x] **Step 2: Run and see them fail** (`npm test -- src/routes/desk.test.ts`): the first four fail (a tab of 10+ is
  dropped whole today); the size test passes at once (it is the measurement).
- [x] **Step 3: Implement** a stored-tab schema (`deskTabSchema` with panes up to `DESK_READ_MAX_PANES` and `layout`
  unknown) used only by `parseTabs`, then the layout parsed alone and kept on success. `seed` keeps `deskTabSchema`.
  Comment why: a rollback, or a lower cap later, never loses a tab or a pane.
- [x] **Step 4: Run** the tests and `npm run typecheck` → pass.
- [x] **Step 5: Commit** (red, then green).

### Task B3: the desk ops route takes a seed of the fullest desk (done)

**Effort:** high. **Depends on:** B2 (a seed keeps tabs of up to 64 panes). Landed: 1cf2058a40 (red), 385bd804bc.

- Files: `backend/src/routes/desk.ts` (`bodyLimit` 2 MiB on `POST /api/desk/ops`), `backend/src/routes/desk.test.ts`.
- Test: `takes a seed of the fullest desk, over the default 1 MiB, and refuses a body over 2 MiB` (24 tabs of 64 panes:
  1,426,520 bytes); `a full desk seeded with tabs of 64 panes stays under 1.5 MB`.

### Task D1: Desktop follows one desk cap of 20

**Effort:** high. **Depends on:** none (the Desktop's fakes mimic the backend's cap).

**Files:**
- Modify: `desktop/lib/state/desk_sync.dart` (add `deskMaxPanes`), `desktop/lib/state/pane_layout_store.dart` (drop
  `maxPanes`; `load`, `save`, `loadPresets` read `deskMaxPanes`; its "Nine, because ⌘1–⌘9" comment moves to
  `deskMaxPanes`, rewritten: the desk's cap, mirroring the backend's `DESK_MAX_PANES`; ⌘-digits select tabs),
  `desktop/lib/state/app_state.dart` (`deskTabFull`, the two refusals at about 19007 and 19748,
  `_freezeDeskLayouts`'s `count > 9`, the comments at about 2002, 2062 and 19001),
  `desktop/lib/agent_messages/shared_tab_dialogs.dart` (`_fullText`, comment at about 697)
- Test: `desktop/test/desk_sync_test.dart`, `desktop/test/shared_tab_panes_test.dart` (the `the desk's 9` group and the
  fill at about 485–506), `desktop/test/shared_tabs_desk_test.dart` (the fake backend's `>= 9` at 96, the test at 695),
  `desktop/test/terminal_pane_test.dart` (430–434), `desktop/test/pane_lattice_test.dart` (the constant test at 47–50
  only, renamed `machine starters can contain more agents than the desk holds`: `deskMaxPanes` 20,
  `AppNotifier.maxPanes` above it)

**Interfaces:**
- Produces: `const int deskMaxPanes = 20;` in `desktop/lib/state/desk_sync.dart`, the one Desktop constant for the
  desk's cap. `PaneLayoutStore.maxPanes` no longer exists. `deskTabFull(Swarm)` keeps its scope (shared tabs) here;
  D2 widens it.

- [ ] **Step 1: Write the failing tests:**
  - `desk_sync_test.dart`: `a desk tab of 20 harnesses has its layout frozen and sent as 20 tiles` — a local tab of 20
    adopted harnesses joins the desk (`_DeskApi`, `deskStartForTest`); the seed (or a `tab.layout`) carries
    `sizes['20:manual']` of 20 tiles.
  - `desk_sync_test.dart`: `a desk tab of more harnesses than the desk holds keeps every pane, and no layout is made
    for it` — `api.doc` has a tab of `deskMaxPanes + 1` panes; after the join the swarm has all 21, its `paneSizes`
    has no `'21:manual'`, and no batch holds a `tab.layout` for it. (Passes before: it is the old-app guard.)
  - `shared_tab_panes_test.dart`: the group renamed `the desk's cap`: the 21st harness refused with
    `This tab holds 20 harnesses. Close one, then try again.`; tiles without a harness do not count (19 harnesses and 3
    empty tiles: the 20th lands); a move into the full tab refused with `That tab holds 20 harnesses. Close one there
    to move this in.`; the dialog's `This tab already shows 20 harnesses. Close one, then try again.`
  - `shared_tabs_desk_test.dart`: the fake holds `deskMaxPanes`; `a member tab takes the desk's 20; the 21st waits,
    unrecorded, and is placed when room frees`.
- [ ] **Step 2: Run and see them fail:** `cd desktop && flutter test --no-pub test/desk_sync_test.dart
  test/shared_tab_panes_test.dart test/shared_tabs_desk_test.dart test/terminal_pane_test.dart
  test/pane_lattice_test.dart` → fail (9, or `deskMaxPanes` undefined).
- [ ] **Step 3: Implement** the constant and point every listed spot at it; no literal 9 left for the desk's cap.
- [ ] **Step 4: Run** the same command → pass.
- [ ] **Step 5: Commit** (red, then green).

### Task D2: every path refuses the 21st harness in a synced tab, clicked through as a person does

**Effort:** xhigh (many paths, data loss today). **Depends on:** D1 (same file: `app_state.dart`; `deskMaxPanes`).

PM answer 1: every path that puts a harness into a full tab refuses it plainly, with existing copy; nothing is lost
silently. Paths, from a search of `desktop/lib` (every caller that adds a harness pane to a tab):

| # | Path (entry point) | At a full synced tab, after D2 | Test |
| --- | --- | --- | --- |
| 1 | Picker add, ⌘O → Enter (`_attachSearchHarness` → `assignAgentToPane`) | banner `This tab holds 20 harnesses. Close one, then try again.` | click-through |
| 2 | Drag a harness from the rail onto the tab (`DragTarget<AgentDragRef>` in `pane_grid.dart` → `assignAgentToPane`) | same banner | click-through |
| 3 | Move to another tab (move palette → `movePaneToSwarm`) | `That tab holds 20 harnesses. Close one there to move this in.`; the source keeps it | paths |
| 4 | Reopen a closed harness, ⌘⇧T or the closed list (`reopenClosed`, `canReopenClosed`) | banner; it stays in the closed list | paths |
| 5 | Reopen a closed tab into the tab still open (`reopenClosedSwarm`, `_canReopenSwarm`) | banner; it stays in the closed list | paths |
| 6 | A harness another harness started (`_openStartedChild`, `startedChildPlacement`) | not placed; banner; it is in ⌘O | paths |
| 7 | A new harness created into the tab (`_creationPlacementError`) | `This tab is full. Open a new tab to start a harness.` before anything is created | paths |
| 8 | Split a pane (`preparePaneSplit`) | no split offered once the synced tab holds 20 (the same fallback as at 64 elsewhere) | paths |
| 9 | Fork (`placeFork`; `_runAgentFork`'s placement) | opens in a tab of its own / `Fork created. Its original tab is full; use New Tab to open it.`, once the synced tab holds 20 (as at 64 elsewhere) | paths |
| 10 | Reveal from a banner or the dial (`revealAgentFromAlert`) | opens in a new tab once the synced tab holds 20 (as at 64 elsewhere) | paths |
| 11 | A shared tab member's add (`planSharedPlacement`) | waits, unrecorded, placed when room frees (unchanged) | D1's `shared_tabs_desk_test.dart` |
| 12 | Search multi-select, a group into this tab, a group of 21+ (`swarm_navigation.dart`) | Task D4 | D4 |

Not adds, unchanged: the desk's own apply and reconcile (`_deskApply`, `_deskReconcile`) and the launch restore
(`_readPaneLayout`) keep every pane of a tab over the cap (lenient read; D1's over-cap test). Viewer, browser, Finder
and machine panes are not harnesses and are not counted.

**Files:**
- Modify: `desktop/lib/state/app_state.dart` (`deskTabFull`, a new `harnessRoom`, and the checks of paths 3–10 above:
  `canReopenClosed`, `_canReopenSwarm`, `reopenClosed`, `reopenClosedSwarm`, `_openStartedChild`,
  `_creationPlacementError`, `preparePaneSplit`, `placeFork`, `_runAgentFork`'s placement, `revealAgentFromAlert`),
  `desktop/lib/state/started_children.dart` (`startedChildPlacement` takes `room` instead of `maxPanes`)
- Create: `desktop/test/support/desk_api.dart` (a fake desk API that applies ops as the backend does, `pane.add` held
  at `deskMaxPanes`), `desktop/test/twenty_panes_test.dart` (click-through), `desktop/test/twenty_panes_paths_test.dart`
  (paths 3–10, the viewer, signed out)
- Test: `desktop/test/started_child_pane_test.dart` (its `startedChildPlacement` calls follow the new parameter)

**Interfaces:**
- Consumes: `deskMaxPanes` (D1).
- Produces, in `AppNotifier`:
  - `bool deskTabFull(Swarm swarm)` true when the tab is shared, or is a desk tab (`_deskTracks`) while the desk is
    joined (`_desk.enabled`), and holds `deskMaxPanes` harness panes. Signed out, a tab is held to 64 as today.
  - `int harnessRoom(Swarm? tab)`: how many more harnesses the tab takes: `maxPanes - panes`, and no more than
    `deskMaxPanes - harnesses` where `deskTabFull` counts; for `null` (a new tab), `deskMaxPanes` while the desk is
    joined, else `maxPanes`. Every check above that counted `maxPanes` alone asks this.
  - `startedChildPlacement({…, required int Function(Swarm) room})` in `started_children.dart`: a tab takes the child
    when `room(tab) > 0`; it returns the starter's tab even when full, so the app can say so (path 6).

- [ ] **Step 1: Write the failing tests:**
  - `twenty_panes_test.dart`, `twenty panes in a tab: each is reached and shown, the 21st is refused` (macOS variant):
    `createApp()` with `support/desk_api.dart`, 22 known agents named `Harness 0`…`Harness 21`, 20 adopted sessions
    (`terminal('a$i', [])`), `deskStartForTest()`, then `mount(tester, app)` (1280×800). A second tab exists.
    - Every one of the 20 panes gets focus by a person's input only: a click on its frame when it is in view, else the
      spatial key toward it (`chord(tester, LogicalKeyboardKey.arrowDown)` / `arrowRight`). After each,
      `app.focusedPaneId` is that pane and `PaneArea(tester, app, id).problems()` (`support/pane_footer_matrix.dart`)
      is empty; the area's vertical offset is above 0 at least once.
    - ⌘2 selects the second tab and ⌘1 returns: 20 panes, the same tab.
    - Path 1: `openHarnessPicker(tester)`, type `Harness 20`, Enter → the banner shows `This tab holds 20 harnesses.
      Close one, then try again.`; 20 pane frames; the desk's tab holds 20; no `pane.add` for `a20` was sent.
    - Path 2: drag `Harness 21`'s rail row onto the pane area (a gesture, `tester.timedDragFrom`) → the same banner;
      20 pane frames; no `pane.add` for `a21`.
  - `twenty_panes_paths_test.dart`, one test per path 3–10, each on an unshared desk tab of 20 harnesses with the desk
    joined, asserting what the table says, the tab still 20 and no `pane.add` sent:
    `moving a harness into a full tab is refused and it stays where it was`,
    `a closed harness does not reopen into a full tab and stays in the list`,
    `a closed tab does not reopen into a full tab and stays in the list`,
    `a harness started from a full tab is not placed, and the person is told`,
    `a new harness is not created into a full tab`, `a full tab offers no split`,
    `a fork from a full tab opens in a tab of its own`, `revealing a harness from a full tab opens a new tab`.
  - same file: `twenty harnesses and a viewer: the viewer opens, a 21st harness does not` (the desk keeps 20);
    `signed out, a tab takes a 21st harness` (held to 64 as today).
- [ ] **Step 2: Run and see them fail:** `cd desktop && flutter test --no-pub test/twenty_panes_test.dart
  test/twenty_panes_paths_test.dart` → today the 21st is taken locally and dropped by the desk without a word.
- [ ] **Step 3: Implement** the wider `deskTabFull`, `harnessRoom`, and each path's check with its copy (all copy
  exists today; the count is built from the constant). `startedChildPlacement`'s other callers follow.
- [ ] **Step 4: Run** the Step 2 command plus `test/started_child_pane_test.dart test/shared_tab_panes_test.dart
  test/shared_tabs_desk_test.dart test/fork_agent_test.dart test/swarm_split_test.dart test/harness_placement_test.dart`
  → pass.
- [ ] **Step 5: Commit** (red, then green).

### Task D4: the picker's many-harness paths refuse what does not fit

**Effort:** high. **Depends on:** D2 (`harnessRoom`, `support/desk_api.dart`).

**Files:**
- Modify: `desktop/lib/state/swarm_navigation.dart` (the multi-select add, the group add-here, `canOpenSwarmGroup`: room
  from `app.harnessRoom`), `desktop/lib/state/swarm_search.dart` (`unavailableMessage`'s group bound only)
- Create: `desktop/test/twenty_panes_search_test.dart`

**Interfaces:**
- Consumes: `AppNotifier.harnessRoom(Swarm?)` (D2).
- Produces: a selection or group that does not fit is refused whole before anything is added (no partial add): into this
  tab with the banner `This tab holds 20 harnesses. Close one, then try again.`; a group of more than
  `harnessRoom(null)` into a new tab shows the picker's `Open up to 20 harnesses at once`.

- [ ] **Step 1: Write the failing tests** (`twenty_panes_search_test.dart`, desk joined through `support/desk_api.dart`):
  - `a multi-select that would take a desk tab past 20 adds none and says why` — 18 harnesses, three selected → the
    banner, still 18, no `pane.add`.
  - `a group added to a desk tab that cannot hold it adds none and says why` — same with a group of three.
  - `a group of 21 opens in no new tab while the desk is joined` — the picker shows `Open up to 20 harnesses at once`;
    no tab made. Signed out, the same group opens (held to 64).
- [ ] **Step 2: Run and see them fail:** `cd desktop && flutter test --no-pub test/twenty_panes_search_test.dart` →
  today the first adds land and the rest are dropped by the desk.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `test/swarm_search_test.dart test/swarm_add_agent_test.dart test/harness_placement_test.dart`
  → pass.
- [ ] **Step 5: Commit** (red, then green).

### Task D3: the main+grid shapes are offered up to 20

**Effort:** high. **Depends on:** D1 (`deskMaxPanes`).

**Files:**
- Modify: `desktop/lib/state/pane_preset.dart` (`_candidates`: `count <= 9` → `count <= deskMaxPanes`, importing
  `desk_sync.dart`)
- Test: `desktop/test/pane_preset_test.dart`, `desktop/test/shared_pane_layout_test.dart` (second test only),
  `desktop/test/pane_lattice_test.dart`

`tests/fixtures/shared-pane-layouts.json` is not regenerated: it is the catalogue the terminal client reads (out of
scope), and its counts 2–9 do not change (main+grid is offered there already).

**Interfaces:**
- Consumes: `deskMaxPanes`.
- Produces: `PanePreset.forCount(n)` includes `mainAndGrid` and `mainOverGrid` for 6 ≤ n ≤ 20 (where distinct), not
  above.

- [ ] **Step 1: Write the failing tests:**
  - `pane_preset_test.dart`: `main + grid shapes are offered up to the desk's 20 and no further` — `forCount(n)` has
    both for n in 10–20, neither at 21. The loops at 171, 210 and 246 run to `deskMaxPanes`; the "laid out as it is
    drawn" counts gain 20.
  - `shared_pane_layout_test.dart`: the second test (`legacy empty row ends fill …`) loops `2..deskMaxPanes`; the
    first (the fixture) stays at 2–9, with a comment why.
  - `pane_lattice_test.dart` (its constant test is D1's): `20 tiles lay out without overflowing` at 880×600 and
    1750×900 for `auto`, `mainAndGrid` and `mainOverGrid`; `a window too short to hold 20 rows scrolls` at 1750×420.
    No tile shorter than the floor: the geometry grows the canvas and scrolls, as at 9.
- [ ] **Step 2: Run and see them fail:** `cd desktop && flutter test --no-pub test/pane_preset_test.dart
  test/shared_pane_layout_test.dart test/pane_lattice_test.dart`.
- [ ] **Step 3: Implement** the bound. The fixture file is unchanged (`git diff --exit-code
  tests/fixtures/shared-pane-layouts.json`).
- [ ] **Step 4: Run** the Step 2 command → pass.
- [ ] **Step 5: Commit** (red, then green).

### Task M1: mobile follows the desk cap of 20 (done)

**Effort:** medium (mechanical). **Depends on:** none.

**Files:**
- Modify: `mobile/lib/state/desk_sync.dart` (add `deskMaxPanes = 20`), `mobile/lib/state/pane_layout_store.dart` (drop
  `maxPanes` and its "Nine" comment; `load` and `save` read `deskMaxPanes`)
- Test: `mobile/test/pane_layout_store_test.dart`, `mobile/test/desk_groups_test.dart`

**Interfaces:**
- Produces: `const int deskMaxPanes = 20;` in `mobile/lib/state/desk_sync.dart`, mobile's one constant for the cap.

- [x] **Step 1: Write the tests:** `restoration drops malformed and duplicate panes, and caps old layouts` seeds 25 and
  expects 20 (fails at 9); `desk_groups_test.dart` `a tab of more harnesses than the desk holds keeps every one` — a
  desk tab of `deskMaxPanes + 1` agents → one group of 21 entries in order (passes before: the old-app guard).
- [x] **Step 2: Run and see the first fail:** `cd mobile && env -u TMUX flutter test --no-pub
  test/pane_layout_store_test.dart test/desk_groups_test.dart`.
- [x] **Step 3: Implement.** The phone's desk writes keep their behavior (no write cap of their own; a dropped
  `pane.add` leaves the pager as today).
- [x] **Step 4: Run** the same command → pass.
- [x] **Step 5: Commit** (red, then green).

### Task P1: the connected benchmark puts N panes in one tab and records frame times (done)

**Effort:** high. **Depends on:** none. Measurement tooling only; it ships no product behavior.

**Files:**
- Modify: `desktop/tool/native_benchmark/connected_main.dart` (panes per tab from `HARNESS_CONNECTED_PER_TAB`, default
  4 as today; `_ResourceBinding` collects `FrameTiming` through `addTimingsCallback`, at most 20,000 frames, and the
  `status` operation with `"frames": true` returns `frames: [[buildMicros, rasterMicros, totalMicros], …]` since the
  last such call, then empties), `desktop/tool/native_benchmark/connected_run.py` (`--per-tab` 1–48, default 4, into
  the app's environment and the result; frames taken before and after each phase; each phase's `frames` summary in the
  result and its printed line), `desktop/tool/native_benchmark/README.md` (one paragraph)
- Create: `desktop/tool/native_benchmark/test_connected_frames.py`

**Interfaces:**
- Produces: `parse_args(argv: list[str]) -> argparse.Namespace` and `frame_summary(frames: list[list[int]]) -> dict`
  (`{count, buildMs, rasterMs, totalMs}`, each `{p50, p95, p99}` in milliseconds) in `connected_run.py`.

- [x] **Step 1: Write the failing tests:** `frame_summary` on a known list (p50/p95/p99 by nearest rank; empty list →
  `count: 0` and no percentiles); `parse_args` refuses `--per-tab 0` and `49`, defaults to 4.
- [x] **Step 2: Run and see them fail:** `cd desktop/tool/native_benchmark && python3 -m unittest test_connected_frames`.
- [x] **Step 3: Implement.** The frame list is bounded; a phase with no frames (hidden) reports `count: 0`.
- [x] **Step 4: Run** it and `python3 -m unittest test_connected_visibility test_connected_stack` → pass.
- [x] **Step 5: Commit** (red, then green).

### Task P2: the connected stack reads its private daemon's status with its local credential (done)

**Effort:** high. **Depends on:** none. Landed: 56c792f6bf (red), 20c7580170. The benchmark was broken on main.

- Files: `desktop/tool/native_benchmark/connected_stack.mjs` (sends the run's own hook credential as
  `X-Harness-Local` on the status poll and the local WebSocket; proves its daemon by `corePid`),
  `desktop/tool/native_benchmark/test_connected_stack.py`.
- Test: `test_eof_after_ready_stops_only_the_private_stack` asserts the proved `machineId` and `corePid`, and shows why
  the helper stopped.

### Task P3: a foreground output phase that draws no frames fails the run (done)

**Effort:** medium. **Depends on:** P1 (the frame summary). Landed: bef3bf05ca (red), 3388c089c1.

- Files: `desktop/tool/native_benchmark/connected_run.py` (the reason in `run.json` and the last line),
  `desktop/tool/native_benchmark/README.md`, `desktop/tool/native_benchmark/test_connected_frames.py`.
- Test: `test_a_foreground_output_phase_that_drew_nothing_fails` (idle and hidden phases may draw nothing).

### Task P4: the benchmark's own entry skips the sign-in page (done)

**Effort:** high. **Depends on:** none. Landed: a9e85559b8 (red), 6969208d62. Leader's option A; the product is unchanged.

- Files: `desktop/tool/native_benchmark/connected_main.dart` (a `ConnectedFixtureApp` subclass overrides
  `signInStepShowing`, so the signed-out fixture's panes draw), `desktop/test/connected_benchmark_signed_out_test.dart`.
- Test: `the connected benchmark opens its signed-out workspace, not the sign-in page`.

### Task W1: docs/joining.md states the two limits (done)

**Effort:** medium (docs, one commit, no red test). **Depends on:** none.

**Files:** Modify `docs/joining.md` (`## Limits`).

- [x] **Step 1:** add, in the list's style:
  - `- **Tab size.** A tab holds 20 panes: a team tab is its PM and at most 19 builders.`
  - `` - **Watching across computers.** At most 4 other computers watch harnesses on one computer at once
    (`HARNESS_WATCHES_MAX`); a fifth looks every 3 seconds instead. ``
- [x] **Step 2: Commit.**

Not changed, on purpose: `docs/keyboard.md` (⌘1–⌘9 stay tabs); the Desktop design doc and gallery (no shown element
changes; the refusal copy is built from the constant and the doc does not quote it); dated specs and plans under
`docs/superpowers/` that record the 9 of their time.

## Release order (spec, Data 6)

Backend first (B1–B3) and live, then Desktop (D1–D3) and mobile (M1).
Before then, an app on the release before this one meets a tab of 10–20 panes as D1's and M1's over-cap guards show:
every pane kept, no layout made, no crash; its own check refuses a 10th in a shared tab. A backend rolled back past
this release drops tabs of 10+ on read (spec: fixed forward).

## Platforms

Backend (Linux); Desktop on macOS, Windows, Linux (Dart only, no platform code); mobile on iOS and Android (Dart
only). The benchmark tooling (P1–P4) runs on macOS only.

## Verification

### Local gates

`python3 scripts/local-checks.py --list` with every path above prints `{}`: no local gate covers them (no
`cli/src/core/`, no macOS-specific Desktop code). The tester still runs `python3 scripts/local-checks.py --run` from
the clean worktree on the final head and pastes its block.

### PR CI

Expected from the paths: `backend-desk` and `backend-integration` (`backend/`); `desktop-tests`, four Linux shards
(`desktop/`); `mobile-checks` (`mobile/`); the cross-read scan. The PR's plan job is the authority.

### What PR CI does not run

- Desktop tests on macOS (`make desktop-test`): none, no macOS-specific code. D2's click-through runs as the macOS variant
  under PR CI's Linux shards.
- The benchmark's Python tests run in no CI: run them locally on the Mac (`cd desktop/tool/native_benchmark && python3
  -m unittest test_connected_frames test_connected_visibility test_connected_stack`; P1–P3).
- None of the CLI coverage gates, CLI e2e, Codex hook trust, guest, VS Code, Harness Device or OS rows apply: no file in
  their areas changes.

### End-to-end checks

All on the Mac unless named; isolated per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing);
never port 18473, never `~/.harness`. At most two isolated daemons at once on the Mac; ask the PM before starting
Podman. Each check's processes are ended by their own pid, each folder removed by its exact path.

**E1. Backend and daemon desk at 20.** Build: this head's `backend/` and `cli/` (`npm ci` or clones). Start the
disposable stack `cd cli && HARNESS_STACK_E2E=1 node --import tsx scripts/local-stack-peer.ts` in the background with
stdin held open (it owns Mongo and Redis containers through the Docker-compatible CLI, a fixture identity and model CLI,
and an isolated daemon); read `localPort` from its ready line. Prove it: the stack daemon's `harness status` shows the
local backend and the fixture account. Create 20 `terminal`-engine harnesses on its daemon (`agent_create`, as
`desktop/tool/native_benchmark/connected_stack.mjs` does). Through the daemon's desk proxy (`/api/desk`,
`/api/desk/ops`): a tab with the 20 → `GET` shows 20 panes; a 21st `pane.add` leaves the revision and panes unchanged;
`tab.layout` with presets `{"20":"mainAndGrid"}` and a 20-tile `20:manual` is taken, one with a 21-tile entry is taken
without that entry; a `seed` carrying a 21-pane tab is taken whole, one of 65 → 400. Then write a 25-pane tab with a 21-tile layout straight into the disposable Mongo `desks` document → `GET` serves
25 panes and no layout; a `pane.remove` on it leaves 24. Expect each answer as stated; paste the JSON.

**Desk size and time (done, PM answer 3).** Measured on a local Mongo and posted on #4963; the Leader accepted them for
the PR: 20-pane worst case 1.06 MB, read 33/56 ms (median/p95), write 192/414 ms; 9-pane worst case 552 KB, read
18/54 ms; production's largest desk 9.3 KB (the Leader's read-only numbers).

**E3. Desktop signed in on E1's stack (best effort).** A debug Desktop of this head built with
`--dart-define=HARNESS_DAEMON_PORT=<localPort>`, run with `HOME` and `CFFIXED_USER_HOME` set to a fresh folder (as
`connected_stack.mjs` does): the daemon's sign-in makes the window join the desk. Expect the 20-pane tab, the walk of
D2 by hand, the 21st refused with `This tab holds 20 harnesses. Close one, then try again.` Screenshots. If the app
stops, restarts or replaces the stack's daemon (its pid changes) or asks for a sign-in, stop: report it not run (D2's
widget test is the gate).

**E4. Desktop with 9 and 20 live panes: frame time and memory, before and after.** The connected benchmark (Task P1):
a Release fixture app, its own private daemon, home, identity and tmux server, real terminals, signed out, sandboxed
(`desktop/tool/native_benchmark/README.md`). Runs after D1–D3 land. "After" is built from the head; "before" from base
8fc9d6c7ef with P1–P4's commits cherry-picked in a detached worktree (the fixture compiles into the app, and the
benchmark does not run on the base without P2 and P4). Four runs, one at a time: each build with
`connected_run.py … --terminals 9 --per-tab 9` and `--terminals 20 --per-tab 20`, `--seconds 30`.
Report per run, for `foreground-idle-visible` and `foreground-active`: frames p50/p95/p99 of build, raster and total
(ms), physical footprint median and peak (MiB), CPU. Hold them to the
[tech limits](../feature-design-rules.md#tech-limits) (16 terminals at rest ≤ 1% of a core, ≤ 500 MB). Say whether the
machine was busy. A screenshot of the 20-pane tab.

**E5. `scripts/watch-builders.sh` with 20 builders on one computer.** Build the CLI bundle (`node build-bundle.mjs`
in `cli/`), then start
`node desktop/tool/native_benchmark/connected_stack.mjs --root=/private/tmp/harness-connected-<slot> --tmux=<tmux>
--terminals=20` in the background, stdin open: an isolated daemon with 20 fake (`terminal`) harnesses, no account. Put
a `harness` on `PATH` that runs this head's `cli/dist/cli.js` with the stack's `environment.json`. Run
`bash scripts/watch-builders.sh <the 20 names>` in the background. Expect 20 `harness watch` children, one per builder
(`ps`), each holding a tool watch (64 allowed). Stop the 20th harness through the stack's daemon → the script prints
`<20th name>\t{"event":"stopped",…}` within seconds and exits, its followers ended. Run it again and stop the 1st → the
same. Paste the lines and timings.

**E6. Desktop on Windows (optional).** On the team's Windows test machine (one VM at a time; ask the PM), signed out,
this head's Desktop with 20 `terminal` harnesses in one tab on that machine's own daemon: the walk of D2 by hand and a
screenshot. Not run when no Windows machine is free; Linux CI covers the Dart.

**Mobile:** no device check. The phone reads the desk uncapped and keeps layouts local; M1's guard covers a tab over
the cap. A device run would need a phone signed in to a local backend it can reach.

**Proposal (not added):** none of these needs a new workflow.

## Open questions

1. **Q1 — which tabs refuse the 21st (Task D2).** Today `deskTabFull` covers shared tabs only. In an unshared tab with
   the desk joined, the 10th harness is taken locally, the desk drops its `pane.add`, and the next desk reply removes
   the tile without a word (probe on the base: local 9, desk 9, no error). The PM's test asks the 21st be "refused with
   the existing copy" in a tab, which needs D2. D2 covers a person's add and move; other paths that place a harness in a
   full tab (opening a group, reopening closed work, starters) still lose it silently, as at 10 today. Confirm D2 as
   planned, widen it to every path, or keep shared tabs only (D2 dropped; the 21st step moves into
   `shared_tab_panes_test.dart`).
2. **Q2 — a batch carrying an over-cap tab.** A `seed` of a signed-out tab of 21+ harnesses, a `tab.layout` with a
   21+-tile arrangement or preset (harnesses plus viewers, after a drag), or a tab of 21+ panes from another client is
   refused with 400 for the whole batch. The Desktop then retries that batch forever (backoff to 60 s) and every later
   desk write waits behind it. Same today at 10+; this PR moves it to 21+. The plan keeps the 400
   (spec: refused). Fix here (e.g. the backend drops a layout's over-cap entries instead of refusing; a seed's over-cap
   tab still needs a decision) or a follow-up issue?
3. **Q3 — the desk's size bound (Task B2).** The spec says a full desk stays well under 1 MB. The largest the schema
   allows at the new caps is 1,090,708 bytes (565,348 at 9); a heavy real desk (24 tabs of 20, UUID ids, 16
   arrangements each) is about 175 KB. Which bound does the test assert: the worst case under 1.1 MB as the named first
   warning, or a lower `DESK_MAX_SIZES` (16 → 8) to keep it under 1 MB?
4. **Q4 — backend/AGENTS.md rule 5.** It asks for read-only production numbers before and after a change to what a
   collection stores (here `desks`: count, data size, largest document). Testers never touch production. Wanted for this
   PR? If so, the PM or the user runs it.

## PM answers (2026-12-09)

1. **Every path refuses a full tab (D2).** Every path that puts a harness into a full tab (add, move, opening a group,
   reopening closed work, starters) refuses it plainly, with the existing copy; nothing is lost silently. Today's silent
   loss in an unshared tab is the same cause and is fixed here, one test per path.
2. **A cap never blocks the write queue (B2).** The backend takes a `tab.layout` with an entry over the cap by dropping
   that entry, never a 400 for the whole batch; `seed` follows the lenient read rule (it records what a computer already
   has, up to 64 panes a tab, and adds nothing); only `pane.add` is held at 20. The general "Desktop retries a 400 batch
   for good" is the PM's own issue.
3. **Desk size (B2).** `DESK_MAX_SIZES` stays 16; a test asserts the worst case under 1.1 MB, and the PR gives the time
   to read and to write the desk at that size on a local backend, beside a 9-pane desk and a heavy real-sized one (~175 KB).
4. **Production numbers:** the PM takes read-only numbers of the `desks` collection (documents, data size, largest
   document) before merge and after release, for the PR. Testers never touch production.

## Leader's go after the change (2026-12-09)

The terminal client is out of scope by the user's word; `tui/` stays untouched, and the shared fixture stays at 2–9.
In a synced tab, create, split, fork and reveal take their existing fallbacks at the desk's 20, not at 64: otherwise the
21st is placed locally and the desk drops it without a word, which is the bug D2 removes. One test per path at 20. A
harness started from a pane in a full tab shows the banner; a selection or group that does not fit is refused whole.
