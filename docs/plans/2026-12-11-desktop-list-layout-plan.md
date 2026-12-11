# Desktop List layout: implementation plan (#5144)

> **For agentic workers:** implement this plan task by task as [docs/joining.md](../joining.md) phase 3 says. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A seventh Layout palette card, **List**, that draws a tab as a column of its panes on the left and only the
selected pane on the right, synced as layouts are today, with its keys, its counter, its numbers, its docs and its
gallery.

**Architecture:** List is the preset id `list` (spec approach A). `PanePreset.list` is written for every count 2–20 and
removed by any grid card, so "the tab is in List" is one rule, `Swarm.inList` (its presets hold `list`). Pure row, group
and move helpers live in a new `lib/state/pane_list.dart`; `AppNotifier` keeps the one order (`Swarm.panes`) and the
keys. `_SwarmCanvas` draws List in the same `Stack` as the grid, so no terminal is reparented: hidden panes stay
mounted offstage at the size they get when selected, beside a new `PaneListColumn`. Any geometry reader that meets
`list` (`_freezeDeskLayouts`, `activeTileShape`, the solo and zoom paths) gets the count's default grid, which is also
what an older Desktop draws. The CLI's proxy and the backend learn two counter names at usage vocabulary 11.

**Tech Stack:** Flutter ≥ 3.47 / Dart ≥ 3.13 (`desktop/`), TypeScript and Vitest (`cli/`, `backend/`), Flutter test
(`mobile/`, one pin).

**Spec:** [docs/plans/2026-12-11-desktop-list-layout-design.md](2026-12-11-desktop-list-layout-design.md) (approved),
issue #5144. Read both; the spec's Decided, Goals and Design sections are not repeated here.

## Global Constraints

- The card is labelled `List` and is the palette's last card whenever it offers shapes (2 panes or more). At most
  seven cards; digits 1–7. ⇧⌘L opens the palette and steps it; click, Enter and the card's digit apply.
- Stored id `list` in `DeskLayout.presets`. Choosing List writes `list` for every count 2–20 (`deskMaxPanes`) and
  nothing else in `presets`, in one `tab.layout` (19 entries). A grid card writes its shape for the current count and
  removes every `list` entry. No new field, op, key or second stored order.
- One order: `Swarm.panes`, synced by `pane.move`. Entering List reorders the panes once to `panesInReadingOrder`. A
  row drag is remove-and-insert, never a swap. This window's pins never undo it: a pinned pane is re-pinned at its new
  slot. The list never reorders itself.
- Rows: every pane of the tab except a viewer owned by another of its panes (`TerminalPane.viewsAgent`). An unowned
  viewer (companion, devices, a Finder whose owner is in another tab) is a row with its header's name and no state
  line. List shows from 2 rows.
- A row: ⠿ handle, `ActivityMark` (`showIdle: true`), name (the pane header's), ❗ at the end when the agent needs the
  person, and one line `<state> · <how long> · <computer>`. Working: since `agentWorkingSince`. Needs the person:
  since `PendingQuestion.since`. Idle and the rest: since `Agent.lastActivityAt`. Unknown time: the state alone (open
  question 5). Computer: `Machine.displayName`. Ages are `harnessActivityAge` (`now`, `5m`, `2h`, `3d`), moved at
  minute steps by one shared clock while List is on screen, never a timer per row.
- Right side: the selected row's pane exactly as a grid tile draws it, with the viewers it owns to its left in
  today's 70/30 (`PaneArrangement.viewerBesideTerminal`). The selected row is the focused pane's row (focusing an owned
  viewer selects its owner's row), else the first row.
- Hidden panes stay mounted `Offstage` with `TickerMode` off and their sessions attached, each laid out at the size it
  gets when its row is selected: a switch never resizes a pty or reflows a TUI.
- Keys in List: ⌘↑/⌘↓ and ⌘K/⌘J select the previous/next row, wrapping. ⇧⌘↑/⇧⌘↓ move the selected row one place
  and stop at the ends. Linux: Alt+↑/↓, Alt+K/J, Alt+Shift+↑/↓. Windows: Alt+↑/↓, Ctrl+Shift+K/J, Alt+Shift+↑/↓.
  These are the activators `appShortcuts()` binds today; no binding changes. A focused text field (composer, find)
  keeps its own ⌘arrows.
- `visibleAgentIds` names only the selected row's agent in List (zoom keeps its own rule).
- Counter: `ui_desktop_layout_chosen_list` or `ui_desktop_layout_chosen_grid`, one per choice applied in the palette,
  names only, at usage vocabulary 11. The Desktop counts them only once a proxy announces 11.
- While a Desktop older than this release is signed in to the account, List turns back into the default grid on every
  computer within seconds. Accepted for one release window (Leader01, option a), stated in the design doc, pinned by a
  test, no gate on the card.
- Not now: dragging a row out, two terminals side by side (so split is off in List, as it is while zoomed), a list
  across tabs, a list on the phone, a setting or switch besides the card, resizing the column.
- Copy is short; buttons 1–2 words; an empty list shows nothing. Every new element is in
  `desktop/design/desktop-design-system.md` and its gallery in this PR. Red test first, at the layer where the
  behavior lives; no fixed sleeps; a Flutter test clicks through the feature.
- Platforms: Desktop on macOS, Windows and Linux. The web build shares the code (unmaintained, no web work); compact web
  keeps its own one-pane view (`soloFocused`).
- Every commit carries `Harness-Agent: Builder08 (builder, Claude Code, tab openharness-01)`.

## Review Focus

1. **A pane closes or arrives in a List tab** (closing the selected row, a new harness, a web viewer inserted left of
   its owner, 20 harnesses and a viewer): the tab stays List and keeps its order. `Swarm.remove` must not re-sort by
   a stale `N:manual`. A close selects the neighbouring row. Tests in Task 3.
2. **Another computer changes a List tab.** A `pane.move` re-orders the rows. A `tab.layout` without `list` (an older
   Desktop) turns the tab into the grid in the desk's order, with focus and sessions kept. Tests in Tasks 3 and 12.
3. **The window or the terminal font changes size while in List:** hidden panes resize with the shown one, so the next
   switch still resizes nothing. Test in Task 7.
4. **Keys after a switch** go to the shown terminal. Hidden panes take no focus, and a focused composer keeps ⌘↓.
   Tests in Tasks 7 and 8.
5. **Zoom in List and a one-row List tab.** Zoom wins: the zoomed pane fills the area and the column hides. A one-row
   tab draws as today. Both come back to List. Test in Task 7.

## Files

| File | What it owns here |
|---|---|
| `desktop/lib/state/pane_preset.dart` | `PanePreset.list`; `paletteFor` |
| `desktop/lib/state/swarm.dart` | `inList`, `forgetPreset`, reading order in List |
| `desktop/lib/state/pane_list.dart` (new) | pure rows, groups, moves, shown, selected, group tiles |
| `desktop/lib/state/app_state.dart` | `presetFor`, `setPreset`, `movePaneRow`, keys, `visibleAgentIds`, split and resize guards |
| `desktop/lib/widgets/layout_palette.dart` | the seventh card, List's diagram, public `LayoutChoiceCard`, the counter call |
| `desktop/lib/widgets/pane_list.dart` (new) | `PaneListColumn`, its rows, `MinuteClock`, name and status line |
| `desktop/lib/shared/theme/app_icons.dart` | `AppIcons.gripVertical` |
| `desktop/lib/widgets/pane_grid.dart` | List drawn in `_SwarmCanvas` |
| `desktop/lib/measurement/product_measurement.dart` | `LayoutChoice`, `layoutChosen`, vocabulary 11 |
| `cli/src/core/api.ts`, `cli/src/lib/productUsageContract.ts`, `cli/src/lib/appProductUsageReport.ts`, `backend/src/types/productUsage.ts` | the two names at vocabulary 11 |
| `desktop/test/benchmarks/list_layout_benchmark.dart`, `desktop/integration_test/list_layout_native_test.dart` (new) | the numbers |
| `desktop/design/desktop-design-system.md`, `desktop/test/elements_gallery_test.dart`, `desktop/test/goldens/elements/pane-list-{light,dark}.png` | the design doc and gallery |
| `docs/keyboard.md`, `desktop/design/terminal-workspace.md` | the keys and the hidden-terminal rule |

## Tasks

Dependencies: 1, 2, 3 and 12 start at once. 4 needs 2 and 3. 5 and 6 need 3. 7 needs 3 and 6. 8 needs 4, 5 and 7.
9 needs 5 and 7. 10 needs 4 and 6. 11 needs 5 and 7. Longest chain: 3 → 6 → 7 → 8 (also 3 → 6 → 7 → 9 and → 11).

Desktop commands run in `desktop/`, CLI commands in `cli/`, backend commands in `backend/`, mobile commands in
`mobile/`. Each Desktop task ends with `flutter analyze` on the files it touched.

### Task 1: Counter names at usage vocabulary 11 (CLI proxy and backend)

**Files:**
- Modify: `cli/src/lib/productUsageContract.ts`, `backend/src/types/productUsage.ts` (a byte-identical copy),
  `cli/src/lib/appProductUsageReport.ts`, `cli/src/core/api.ts` (`APP_USAGE_VOCABULARY` and the comment above it)
- Test: `cli/src/lib/appProductUsageReport.spec.ts`, `backend/src/lib/productUsage.test.ts`

**Depends on:** none. **Effort:** high.

**Interfaces:**
- Produces: `export const PRODUCT_USAGE_LAYOUT_METRICS = ['ui_desktop_layout_chosen_list', 'ui_desktop_layout_chosen_grid'] as const`
  in both contract files, spread into `PRODUCT_USAGE_METRICS`; `APP_USAGE_VOCABULARY = 11`.

- [ ] **Step 1: Write the failing tests.**
  - CLI: `it('forwards the Layout palette\'s choice from a Desktop in vocabulary 11, and never from an older report')`:
    `expect(APP_USAGE_VOCABULARY).toBe(11)`; `{ ...native, counters: { ui_desktop_layout_chosen_list: 1, ui_desktop_layout_chosen_grid: 1 } }`
    is returned as is; `{ ...old, counters: { ui_desktop_layout_chosen_list: 1 } }` is `undefined`. In the Hachi case,
    change `expect(APP_USAGE_VOCABULARY).toBe(10)` to `toBeGreaterThanOrEqual(10)`, as the older cases do.
  - Backend: `it('names the Layout palette\'s counters before any Desktop sends one')`: both names are in
    `PRODUCT_USAGE_METRICS`, and `PRODUCT_USAGE_METRICS.filter(m => m.startsWith('ui_desktop_layout_')).sort()` equals
    the two.
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/appProductUsageReport.spec.ts` fails (vocabulary 10,
  report refused); `npm test -- src/lib/productUsage.test.ts` fails (names missing). Commit the tests alone.
- [ ] **Step 3: Implement.** The list goes beside `PRODUCT_USAGE_HACHI_METRICS`, with a doc comment: the Layout
  palette's choice (this design, Design section), one count per choice applied, List or a grid shape, names only, never
  a pane count, tab or shape. Copy the file to `backend/src/types/productUsage.ts`. Add the list to `desktopMetrics` in
  `appProductUsageReport.ts`. Set `APP_USAGE_VOCABULARY = 11`, and add "11: the Layout palette's choice
  (`ui_desktop_layout_chosen_*`, #5144)" to its comment.
- [ ] **Step 4: Run to see them pass.** The two commands above, including the backend's "keeps the client and server
  vocabulary identical"; then `npm run typecheck` in `backend/`, and `npm run typecheck` and `npm run test:core` in `cli/`. `api.ts` and
  `productUsageContract.ts` are core files, so this is the `cli-core` local gate.
- [ ] **Step 5: Commit.**

### Task 2: The Desktop's layout-chosen counter

**Files:**
- Modify: `desktop/lib/measurement/product_measurement.dart`
- Test: `desktop/test/product_health_test.dart`

**Depends on:** none. **Effort:** medium.

**Interfaces:**
- Produces:
  ```dart
  /// The Layout palette's choice (#5144): List or a grid shape, by name alone.
  enum LayoutChoice { list('ui_desktop_layout_chosen_list'), grid('ui_desktop_layout_chosen_grid');
    final String wire; static const vocabulary = 11; }
  void layoutChosen(LayoutChoice choice); // on ProductMeasurement
  ```

- [ ] **Step 1: Write the failing test.** Model it on the Hachi case.
  `test('the Layout palette\'s choice counts its name alone, once a CLI forwards it, at 11')`: count both at
  `proxyVocabulary = 10` and flush, and no `ui_desktop_layout_` key is in the totals. At 11 count `list` again and
  flush: `totals()['ui_desktop_layout_chosen_list'] == 2`, `…_grid == 1`, and the `ui_desktop_layout_` keys are
  exactly those two.
- [ ] **Step 2: Run it to see it fail.** `flutter test test/product_health_test.dart --plain-name "Layout palette"`
  fails to compile (no `LayoutChoice`). Commit.
- [ ] **Step 3: Implement.** `layoutChosen` has the same guards as `hachiCounted` (health on, sharing, not disposed).
  `_vocabularyOf` maps both wires to `LayoutChoice.vocabulary`; extend its doc line with "the Layout palette's choice
  11".
- [ ] **Step 4: Run it to see it pass.** Then run the whole of `test/product_health_test.dart`.
- [ ] **Step 5: Commit.**

### Task 3: List state (the id, the one order, the rows)

**Files:**
- Create: `desktop/lib/state/pane_list.dart`
- Modify: `desktop/lib/state/pane_preset.dart`, `desktop/lib/state/swarm.dart`, `desktop/lib/state/app_state.dart`
  (`presetFor` ~4042, `setPreset` ~4047, the preset removals ~19189 and ~19912, the new `movePaneRow` beside
  `reorderPane` ~19493)
- Test: create `desktop/test/pane_list_test.dart` (pure) and `desktop/test/pane_list_state_test.dart` (`AppNotifier`,
  desk through `test/support/desk_api.dart` and `deskStartForTest`)

**Depends on:** none. **Effort:** xhigh (synced data and order).

**Interfaces:**
- Produces, in `pane_preset.dart`: `PanePreset.list`. Its id is `list` and its label `List`.
  `supportsCount(count) => count >= 2`. `tilesFor(count, {columns})` is the count's default grid,
  `defaultFor(count)!.tilesFor(count, columns: columns)`, with one full tile per pane below 2. It is in neither
  `forCount`/`_candidates` nor `matchingChoice`.
- Produces, in `swarm.dart`:
  ```dart
  bool get inList;              // presets hold PanePreset.list
  void forgetPreset(int count); // presets.remove(count), unless inList
  ```
  `panesInReadingOrder` returns `panes.toList()` while `inList`, and `remove` calls `forgetPreset`.
- Produces, in `pane_list.dart`:
  ```dart
  TerminalPane? paneListOwnerOf(List<TerminalPane> panes, TerminalPane viewer);
  List<TerminalPane> paneListRows(List<TerminalPane> panes);
  TerminalPane? paneListRowOf(List<TerminalPane> panes, int? paneId);
  List<TerminalPane> paneListGroup(List<TerminalPane> panes, TerminalPane row); // owned viewers in pane order, then row
  List<TerminalPane> paneListMoved(List<TerminalPane> panes, TerminalPane row, int toRow);
  List<Rect> paneListGroupTiles(int viewers);
  bool paneListShownIn(Swarm tab);            // inList and at least two rows (zoom is the canvas's to weigh)
  TerminalPane? paneListSelectedIn(Swarm tab); // the focused pane's row, else the first row
  ```
- Produces, on `AppNotifier`: `presetFor(paneCount)` returns `list` for every count ≥ 2 while `activeSwarm.inList`;
  `setPreset` gets the List rules below; `void movePaneRow(int paneId, int toRow)`;
  `bool get paneListShown`; `TerminalPane? get paneListSelected`.

- [ ] **Step 1: Write the failing pure tests** (`pane_list_test.dart`).
  - `rows leave out the viewers their owners hold`: panes `[web(owner a1), a1, a2, companion, finder(owner a9, not in the tab)]`
    give rows `[a1, a2, companion, finder]`.
  - `a viewer's row is its owner's`: `paneListRowOf(panes, web.id) == a1`.
  - `a group is its viewers, then its pane`: `paneListGroup(panes, a1) == [web, a1]`, also when the web viewer sits
    after `a1` in pane order.
  - `a move removes and inserts, never swaps, and keeps groups whole`: moving `a1` to row 2 in
    `[web, a1, a2, a3, a4]` gives `[a2, a3, web, a1, a4]`. A row past the end clamps. A move to its own row returns the
    same order.
  - `group tiles`: 0 viewers → `[Rect.fromLTRB(0, 0, 1, 1)]`; 1 → `PaneArrangement.viewerBesideTerminal.tiles`;
    2 → `(0,0,.35,1)`, `(.35,0,.7,1)`, `(.7,0,1,1)` (open question 7).
  - `List shows from two rows`: a List tab with one terminal and its web viewer → false; two terminals → true.
  - `list reads as the default grid wherever geometry is asked`: `PanePreset.list.tilesFor(n)` equals
    `PanePreset.defaultFor(n)!.tilesFor(n)` for n in 2..20; `byId('list') == list`; `supportsCount` false at 1, true
    at 2 and 64; no `forCount(n)` contains it.
- [ ] **Step 2: Write the failing state tests** (`pane_list_state_test.dart`). Build `AppNotifier` as
  `desktop/CLAUDE.md` "Testing conventions" says.
  - `entering List takes the grid's reading order, once`: 4 panes, with a `4:manual` arrangement that reads
    `[p2, p0, p3, p1]`. After `setPreset(4, PanePreset.list)`: `panes` is that order, `presets` is exactly
    `{2..20: list}`, and `activeSwarm.arranged` is null.
  - `a pin follows its pane into List`: `p0` is pinned at slot 0 and lands at slot 1, so `pinnedSlotFor(p0) == 1`.
    Closing another pane afterwards (which runs `_settlePins`) keeps the list's order.
  - `a grid card leaves List in the current order, and is saved`: from List, `setPreset(4, PanePreset.quad)` and, in a
    second case, `setPreset(4, PanePreset.defaultFor(4)!)`. Each ends with `inList` false, `presets == {4: chosen}`,
    the pane order unchanged, and a desk `tab.layout` with no `list`.
  - `closing and opening panes keeps List and its order`: a List tab with a stale `5:manual` that reads in another
    order. Closing the third row leaves `inList` true, `presets` all `list`, and the others in their order; focus moves
    to the pane now at that index. A new harness added with automatic tiling keeps `inList`. A web viewer inserted for
    `a1` leaves the rows as they were and keeps `inList`.
  - `a row move removes and inserts, syncs as pane.move, and re-pins`: `movePaneRow(a0.id, 2)` gives the order, the
    desk batch holds `pane.move` ops and no `tab.layout` change, and a pinned pane is pinned at its new slot.
    `movePaneRow` to its own row sends no batch.
  - `List survives a restart`: `persistLayoutForTest()`, then `restorePaneLayoutForTest()` on a new `AppNotifier`
    with the same store gives `activeSwarm.inList`.
  - `List's desk write keeps N:manual from the default grid`: with the desk on and 4 panes, after `setPreset(4, list)`
    the tab's desk layout `presets` is `{'2'…'20': 'list'}` and `sizes['4:manual']` is
    `PaneArrangement(PanePreset.quad.tilesFor(4)).fillRowEnds().tiles`.
  - `twenty harnesses and a viewer stay List here, and the desk gets 19 entries`: `presetFor(21) == list`, and the
    desk layout's `presets` has length 19.
  - `a desk layout without list turns a List tab into the grid, in the desk's order`: a desk document whose tab has
    `{presets: {'4': 'quad'}}` and another pane order. After it is applied, `inList` is false, the panes are in the
    desk's order and `focusedPaneId` is unchanged.
- [ ] **Step 3: Run them to see them fail.** `flutter test test/pane_list_test.dart test/pane_list_state_test.dart`
  fails to compile (no `pane_list.dart`, no `PanePreset.list`). Commit the tests alone.
- [ ] **Step 4: Implement** the Interfaces. The rules for `setPreset`:
  - **List, from a grid:** read `panesInReadingOrder` before anything changes and put `panes` in that order. Re-pin
    every pinned pane at its new slot (`_setPin`). Clear `presets` and write `list` for 2..`deskMaxPanes`. Drop the
    `'$paneCount:'` sizes, set `arranged` and `arrangedKey` to null, `_paneLayoutRequest++`, notify, `_persistLayout()`.
  - **List, already in List:** today's same-preset path.
  - **A grid card from List:** remove every `list` entry first. Never take the "same preset, nothing resized" early
    return: leaving List is always saved.
  - **`movePaneRow`:** `paneListMoved`, re-pin pinned panes at their new slots, `_persistLayout()`, notify. Nothing
    (no persist) when the order is unchanged.
  - **The two sites ~19189 and ~19912** call `forgetPreset(n)` in place of `presets.remove(n)`.
- [ ] **Step 5: Run to see them pass,** then the neighbours, unchanged:
  `flutter test test/pane_preset_test.dart test/pane_pin_test.dart test/desk_sync_test.dart test/layout_palette_test.dart test/twenty_panes_test.dart`.
- [ ] **Step 6: Commit.**

### Task 4: The List card in the Layout palette

**Files:**
- Modify: `desktop/lib/state/pane_preset.dart` (`paletteFor`), `desktop/lib/widgets/layout_palette.dart`
- Test: `desktop/test/layout_palette_test.dart`, `desktop/test/layout_palette_render_test.dart`

**Depends on:** 2 (`layoutChosen`) and 3 (`PanePreset.list`, `setPreset`). **Effort:** high.

**Interfaces:**
- Consumes: `PanePreset.list`; `AppNotifier.presetFor`/`setPreset` (Task 3); `ProductMeasurement.layoutChosen`,
  `LayoutChoice` (Task 2).
- Produces: `static List<PanePreset> paletteFor(int count) => count < 2 ? const [] : [...forCount(count), PanePreset.list];`
  and `LayoutChoiceCard`, the public name of `_ShapeButton` (same parameters), for the gallery.

- [ ] **Step 1: Write the failing tests** (`layout_palette_test.dart`).
  - `List is the last card, and a click, Enter and 7 apply it`: with 3 panes there are 7 cards and the last is `List`.
    A click on it gives `presetFor(3) == PanePreset.list` and closes the dialog. From a grid, ArrowRight ×6 then Enter
    applies List; digit 7 applies List.
  - `the Layout key walks onto List`: `advanceLayoutPalette()` six times from the first card rests the cursor on List,
    and Enter applies it.
  - `a List tab opens the palette with List marked current` (Semantics label `List, current layout`).
  - `each choice applied counts once`: a recording `ProductMeasurement` subclass, passed as `AppNotifier`'s
    `productMeasurement`, records `[list]` after a click on List and `[list, grid]` after digit 1. Arrows alone record
    nothing, and closing with × records nothing.
  - `two panes offer Columns, Rows and List; one pane offers nothing` (the existing "Add another pane to choose a
    layout." text).
  - In `layout_palette_render_test.dart`, iterate `PanePreset.paletteFor(count)` so List's label is held to the same
    fit and wrap checks.
- [ ] **Step 2: Run them to see them fail.**
  `flutter test test/layout_palette_test.dart test/layout_palette_render_test.dart` fails at "7 cards". Commit.
- [ ] **Step 3: Implement.** `_shapeKeys` gets 7 keys and `_digit` reads `digit7`. Every `PanePreset.forCount` in the
  palette becomes `paletteFor`. `_currentChoice` returns `list` when `presetFor` does. `_ShapePainter` draws `list` as
  a narrow column of rows beside one large tile, in the other diagrams' fill and gaps (the exact metrics are yours).
  Click, Enter and digit call `layoutChosen(preset == PanePreset.list ? LayoutChoice.list : LayoutChoice.grid)` and
  then `setPreset`. `forCount`'s comment says the palette adds List after the six shapes.
- [ ] **Step 4: Run to see them pass,** plus `test/layout_palette_move_test.dart` and `test/pane_preset_test.dart`.
- [ ] **Step 5: Commit.**

### Task 5: Keys, and what the daemon is told, in List

**Files:**
- Modify: `desktop/lib/state/app_state.dart`: `focusPaneVertically` ~19551, `focusPaneHorizontally`,
  `movePaneDirection` ~19641, `visibleAgentIds` ~5155, `preparePaneSplit`, `beginPaneResize`
- Test: create `desktop/test/pane_list_keys_test.dart`; modify `desktop/test/app_focus_visible_agents_test.dart`

**Depends on:** 3. **Effort:** high.

**Interfaces:**
- Consumes: `paneListShown`, `paneListSelected`, `paneListRows`, `paneListGroup`, `movePaneRow` (Task 3).
- Produces (behavior while `paneListShown`, the tab strip entry first as today):
  - `focusPaneVertically(delta)` selects the next row in row order, wrapping, with `focusPane(row.id, reveal: true)`.
    It works while zoomed too, and the zoom follows the focus as it does today.
  - `movePaneDirection(dy: ±1)` is `movePaneRow(selected, at ± 1)` inside the rows and nothing past an end;
    `dx` does nothing.
  - `focusPaneHorizontally` walks the selected row's group as drawn (`[viewers…, row]`). Past an end it seats the rail
    as today; leaving the rail lands on the group's first (→) or last (←) pane and never switches rows (open
    question 2).
  - `visibleAgentIds(machineId)` gives the selected row's `agentId` alone when it is on `machineId` (zoom first, as
    today).
  - `preparePaneSplit` returns null and `beginPaneResize` does nothing (open question 3).

- [ ] **Step 1: Write the failing tests** (`pane_list_keys_test.dart`).
  - `⌘↓ and ⌘↑ walk the rows in order, and wrap`: 4 rows with row 0 focused; `focusPaneVertically(1)` ×4 gives rows
    1, 2, 3, 0, and `(-1)` from row 0 gives row 3.
  - `a step from a viewer starts at its owner's row`: focus `a1`'s web viewer, then `(1)` gives the row after `a1`.
  - `⇧⌘↓ moves the selected row one place, and stops at the end`.
  - `⌘← and ⌘→ stay in the shown pane and its viewers, then the rail` (with `hasNavigationRail` true and a machine in
    the rail).
  - `split and resize are off in List`.
  - `outside List the keys are the grid's` (a quad grid: `focusPaneVertically` is spatial, as today).
  - In `app_focus_visible_agents_test.dart`: `a List tab names only the selected pane`, and `zoom in List names the
    zoomed pane`.
- [ ] **Step 2: Run them to see them fail.**
  `flutter test test/pane_list_keys_test.dart test/app_focus_visible_agents_test.dart` fails (the grid's spatial walk;
  all panes listed). Commit.
- [ ] **Step 3: Implement** the behavior above, each a branch at the top of its method.
- [ ] **Step 4: Run to see them pass,** plus `test/pane_focus_test.dart` and `test/move_pane_palette_test.dart`.
- [ ] **Step 5: Commit.**

### Task 6: The list column

**Files:**
- Create: `desktop/lib/widgets/pane_list.dart`
- Modify: `desktop/lib/shared/theme/app_icons.dart` (`gripVertical = LucideIcons.gripVertical400`, for the ⠿ handle)
- Test: create `desktop/test/pane_list_column_test.dart`

**Depends on:** 3. **Effort:** high.

**Interfaces:**
- Consumes: `paneListRows`, `paneListSelected`, `movePaneRow`, `focusPane`, `harnessActivity`, `agentWorkingSince`,
  `questionFor`, `harnessActivityAge`.
- Produces:
  ```dart
  const double kPaneListWidth; // the column's one width, the value the design doc names
  class MinuteClock extends ChangeNotifier with WidgetsBindingObserver { MinuteClock({DateTime Function()? now}); }
  final paneListClock = MinuteClock();
  String paneListName(AppNotifier app, TerminalPane pane);
  ({HarnessActivity? activity, String? line, bool needsPerson}) paneListStatus(
      AppNotifier app, TerminalPane pane, DateTime now);
  class PaneListColumn extends StatelessWidget { const PaneListColumn({super.key, required AppNotifier app, MinuteClock? clock}); }
  ```
  Keys: `ValueKey('pane-list')` on the column; `pane-list-row:<id>`, `pane-list-handle:<id>` and
  `pane-list-line:<id>` on each row.

- [ ] **Step 1: Write the failing tests.**
  - `a row reads its name, its mark, and state · age · computer`: working for 5 minutes on a machine named `Studio`
    gives `Working · 5m · Studio`. A question 2 minutes old gives `Needs your input · 2m · Studio`, with ❗ in that row.
    Idle since 3 hours gives `Idle · 3h · Studio`. Working with no known start gives `Working · Studio`.
  - `an unowned viewer is a row with its header's name and no line`.
  - `ages move on the minute from one clock, and no clock runs without a list`: with a fake `now`, the line changes at
    the minute boundary and not before; after unmount the clock has no listener and no timer.
  - `a tap selects a row, and the handle drags it`: a tap on row 2's name focuses that pane. A drag of row 0's handle
    below row 2 gives `app.panes` `[a1, a2, a0, a3]`; a drag that starts on a name moves nothing.
  - `the list does not move when an agent starts needing the person`: a question arrives and the row order and the
    selection stay as they were.
- [ ] **Step 2: Run them to see them fail.** `flutter test test/pane_list_column_test.dart` fails to compile.
  Commit.
- [ ] **Step 3: Implement.**
  - `MinuteClock` follows `ActivityClock`: one `Timer` to the next whole minute while it has listeners and the app is
    resumed, and none otherwise.
  - The column is `ReorderableListView.builder` with `buildDefaultDragHandles: false` and
    `onReorderItem: (from, to) => app.movePaneRow(rows[from].id, to)`. Only the handle starts a drag
    (`ReorderableDragStartListener`). A tap elsewhere on a row is `focusPane(row.id, reveal: true)`.
  - The selected row is drawn as the design doc's selected row, with `Semantics(selected: true, button: true)`. Only
    the lines listen to the clock.
  - `paneListName` is the string the pane's header shows: a terminal's `session.agentName` (its agent's
    `displayName` before a session exists, `kUntitledPane` with neither), a web viewer's `viewerPaneName`, and the
    other viewers' header titles.
  - `paneListStatus`: `harnessActivity` for a terminal row, none for a viewer. The time is the working start, the
    question's `since`, or `lastActivityAt`. The line is
    `[label, if known harnessActivityAge(time, now), machine displayName].join(' · ')`. An unowned viewer has no line.
    A row with no activity (a shell, an empty pane) has `[age if known, computer]` and no mark (open question 6).
  - Run `python3 scripts/audit-icons.py` from `desktop/` for the new icon.
- [ ] **Step 4: Run to see them pass.**
- [ ] **Step 5: Commit.**

### Task 7: List drawn in the pane area

**Files:**
- Modify: `desktop/lib/widgets/pane_grid.dart` (`_SwarmCanvasState`, `_SwarmGeometry`, a new private `_ListGeometry`)
- Test: create `desktop/test/pane_list_canvas_test.dart`

**Depends on:** 3 and 6. **Effort:** xhigh (terminal rendering, the hot path).

**Interfaces:**
- Consumes: `paneListShown`, `paneListSelected`, `paneListRows`, `paneListGroup`, `paneListGroupTiles` (Task 3);
  `PaneListColumn`, `kPaneListWidth` (Task 6).
- Produces (behavior in `_SwarmCanvasState.build` when `!soloFocused && _shownZoom == null && app.paneListShown`):
  - `_ListGeometry(panes, viewport, minimum)`: the column is `kPaneListWidth` wide at x = 0 and full height. The right
    side starts at `kPaneListWidth + kPaneGap` and is at least the `_MinTile` floor each way. Every row's group gets
    rectangles from `paneListGroupTiles`, in pixels by `_SwarmGeometry._pixels`'s arithmetic, then `pinFixedColumn`
    per group as the grid applies it. Every pane gets a rectangle; the visible `rectangles` are the selected group's.
  - Hidden panes are positioned at their own List rectangle (not `lastViewSize`), under `_PaneLayer(visible: false)`.
  - `PaneListColumn` is a `Positioned` child of the same `Stack`, keyed `pane-list`.
  - Nothing is written to `arranged`, `arrangedKey`, `arrangedMinimum` or `gridColumns`, and there is no resize
    layer.
  - `_syncInputFocus`, `_revealFocusedPane` and `build` read one helper for the shown pane ids (zoom, solo, List).
  - `_SwarmGeometry` resolves `list` to `defaultFor(count)` (the auto columns measured) on the solo and zoom paths.

- [ ] **Step 1: Write the failing tests.** Mount `PaneGrid(notifier: app, swarmMode: true)`, as the gallery and
  `pane_preset_test.dart` do, with sessions from `terminal()` (`test/swarm_screen_test.dart`).
  - `List draws one terminal and its column; the rest stay mounted offstage`: with 20 panes there are 20 rows,
    exactly one `pane-frame:` frame onstage, and 20 with offstage included.
  - `a hidden pane is laid out at the size it gets when selected`: every pane's frame size equals the shown one's.
  - `a switch resizes no terminal`: record every session's `cols`/`rows` and its sent frames, click row 7, and nothing
    changed and no resize was sent.
  - `a hidden terminal shows its latest output in the frame after its row is selected`: output written to a hidden
    session is in its buffer, and its frame is onstage after one pump.
  - `a window resize in List resizes the hidden panes too` (Review Focus 3).
  - `a row with a viewer draws it on the left at 70/30, and the viewer has no row`.
  - `one row draws its pane full; zoom draws the zoomed pane full; both come back to List` (Review Focus 5).
  - `List writes no grid arrangement and draws no dividers`: `activeSwarm.arranged` is null and no `resize:` key
    exists.
  - `after a switch the keys go to the shown terminal`: the shown session holds the input; hidden layers are not
    focusable (Review Focus 4).
- [ ] **Step 2: Run them to see them fail.** `flutter test test/pane_list_canvas_test.dart` fails: the grid draws all
  20. Commit.
- [ ] **Step 3: Implement** the behavior above.
- [ ] **Step 4: Run to see them pass,** plus, unchanged,
  `flutter test test/pane_preset_test.dart test/twenty_panes_test.dart test/pane_grid_finder_test.dart test/swarm_screen_test.dart`.
- [ ] **Step 5: Commit.**

### Task 8: The click-through

**Files:**
- Create: `desktop/test/pane_list_click_through_test.dart`

**Depends on:** 4, 5 and 7. **Effort:** high.

- [ ] **Step 1: Write the test.** One `testWidgets` with
  `variant: TargetPlatformVariant({TargetPlatform.macOS, TargetPlatform.linux, TargetPlatform.windows})`, mounted with
  `mount` (`test/swarm_screen_test.dart`) on `createApp(connected: true)` (`test/swarm_state_test.dart`) with 4
  harnesses. Every key is the activator `appShortcuts()` binds on that platform for the action, found by action and
  trigger and pressed with its modifiers (Alt+↓ on Linux and Windows, Ctrl+Shift+L for Layout on Windows, and so on).
  In order, it asserts:
  1. The Layout key opens the palette; a tap on `List` shows `pane-list` with 4 rows and one pane frame onstage.
  2. A click on row 3 shows its frame.
  3. ⌘↓ twice selects row 4, then row 1 (wrap).
  4. ⇧⌘↓ makes row 1 the second row, and `app.panes` matches the rows.
  5. A drag of row 4's handle to the top gives that order.
  6. With the composer focused, ⌘↓ leaves the selection where it was.
  7. When a question arrives for row 2's agent, its row shows the needs-input mark and ❗, and no row moves.
  8. The Layout key, then the first grid card: no column, all four frames onstage, and `app.panes` unchanged, so the
     grid reads them in that order.
- [ ] **Step 2: Show it red on the base.** The test uses only what the base has (finders by text and key, public
  `AppNotifier` API). In a scratch worktree at the base, `git worktree add <scratch> 14d53a2001`, copy the file in and
  run it: it fails at the `List` card. Remove that worktree by its path.
- [ ] **Step 3: Run it green on the branch:** `flutter test test/pane_list_click_through_test.dart`.
- [ ] **Step 4: Commit** (one commit; the red run's output goes to the report for the PR).

### Task 9: The numbers

**Files:**
- Create: `desktop/test/benchmarks/list_layout_benchmark.dart`, `desktop/integration_test/list_layout_native_test.dart`

**Depends on:** 5 and 7. **Effort:** high. No red test (a measurement).

- [ ] **Step 1: Write the headless benchmark,** after `swarm_benchmark.dart` (`distribution`) and
  `terminal_hidden_protocol_benchmark.dart`.
  - The tab: 20 harness panes, each with 2,000 lines of scrollback and output bursts to every pane every 50 ms
    (simulated). The mode is `--dart-define=LIST_BENCH_MODE=grid|list`. List is chosen by
    `PanePreset.byId('list')` and rows are found by key strings, so the same file runs on `main` for the grid's
    "before".
  - It measures:
    - terminals mounted, laid out and painted per frame;
    - first-draw frame time;
    - frame time per burst (median, p95, p99);
    - the switch time from a row click, and from ⌘↓, to the frame that paints the selected terminal with its last
      line: the first switch to each pane, and later ones.
  - It prints one `LIST_LAYOUT_BENCH {json}` line, labelled `headless_debug`.
- [ ] **Step 2: Write the native macOS fixture.** The same tab under `IntegrationTestWidgetsFlutterBinding`, refusing
  to run without `FLUTTER_TEST=1` as the other native fixtures do. `binding.watchPerformance` gives frame build and
  raster time for grid and List, and the switch time. It prints `LIST_LAYOUT_NATIVE {json}`.
- [ ] **Step 3: Run.**
  - On the branch: `flutter test test/benchmarks/list_layout_benchmark.dart --reporter expanded --dart-define=LIST_BENCH_MODE=grid`,
    then the same with `list`.
  - Grid on `main`: the file copied into a scratch worktree at `main`.
  - Native: `FLUTTER_TEST=1 flutter test -d macos --no-pub integration_test/list_layout_native_test.dart`.
  - Put the before and after table in the report.
- [ ] **Step 4: Commit.**

### Task 10: The design doc and the gallery

**Files:**
- Modify: `desktop/design/desktop-design-system.md`, `desktop/test/elements_gallery_test.dart`
- Create: `desktop/test/goldens/elements/pane-list-light.png`, `desktop/test/goldens/elements/pane-list-dark.png`

**Depends on:** 4 (`LayoutChoiceCard`) and 6 (`PaneListColumn`). **Effort:** high.

- [ ] **Step 1: Add the gallery section `pane-list`.** A `PaneListColumn` of five rows: a selected working row, needs
  input with ❗, idle, unknown time, and an unowned viewer row. Then the List `LayoutChoiceCard`, current and not.
- [ ] **Step 2: Run to see it fail.** `flutter test test/elements_gallery_test.dart` fails: no `pane-list` images.
  Commit.
- [ ] **Step 3: Write the doc.**
  - Add `pane-list` to the Elements gallery list.
  - Under Surface families, add **Layout palette** (`showLayoutPalette`; gallery `pane-list`): drawn cards, at most
    seven, List last, digits 1–7, ⇧⌘L steps.
  - Add **List layout** (`PaneListColumn`; gallery `pane-list`):
    - the column width (`kPaneListWidth`), the row's anatomy and states, and the selected row;
    - ages at minute steps, and a drag by the handle only;
    - List from 2 rows; zoom wins; split is off;
    - hidden terminals live at their shown size;
    - a keys table for macOS, Linux and Windows;
    - the older-Desktop fallback for one release window.
- [ ] **Step 4: Make the images and see them pass.** `flutter test --update-goldens test/elements_gallery_test.dart`,
  look at both images, then run without `--update-goldens`.
- [ ] **Step 5: Commit.**

### Task 11: keyboard.md and terminal-workspace.md

**Files:**
- Modify: `docs/keyboard.md`, `desktop/design/terminal-workspace.md`

**Depends on:** 5 and 7 (the behavior they describe). **Effort:** medium. Docs only: no red test, one commit.

- [ ] **Step 1:** In `keyboard.md`, the ⇧⌘L row says "Layout palette: grid shapes and List". A List row: ⌘↑ ⌘↓ (⌘K
  ⌘J) select the previous · next row, wrapping; ⇧⌘↑ ⇧⌘↓ move the selected row; Linux Alt+↑/↓, Alt+K/J,
  Alt+Shift+↑/↓; Windows Alt+↑/↓, Ctrl+Shift+K/J, Alt+Shift+↑/↓.
- [ ] **Step 2:** In `terminal-workspace.md`, "Keep the workspace structure": List draws one terminal. The others
  keep their sessions and scrollback and are laid out at their shown size, so a switch never resizes or reflows them.
  The daemon is told only the shown pane is on screen.
- [ ] **Step 3: Commit.**

### Task 12: Pins for the fallback, the backend and the phone

**Files:**
- Create: `desktop/test/desk_unknown_layout_test.dart`
- Modify: `backend/src/routes/desk.test.ts`, `mobile/test/phone_desk_test.dart`

**Depends on:** none. **Effort:** medium. These pin behavior that holds before and after the change (the fallback
Leader01 accepted): one commit, no red.

- [ ] **Step 1: Desktop.** `a desk layout id this Desktop does not know draws the default grid in the desk's order,
  and is written back without it`: a desk tab whose presets are `{'2'…'20': 'zzz-unknown'}` and whose 4 panes are in
  desk order `[a3, a1, a0, a2]`. Expect `presetFor(4) == PanePreset.quad`, the panes in desk order, and a next desk
  batch whose `tab.layout` has no `zzz-unknown`.
- [ ] **Step 2: Backend.** `a List layout is kept whole`: `applyDeskOp` with a `tab.layout` whose presets are `list`
  for 2..20 keeps them as sent, and `deskTabSchema` parses the tab.
- [ ] **Step 3: Mobile.** `a tab in List keeps its panes in the desk's order`.
- [ ] **Step 4: Run.** `flutter test test/desk_unknown_layout_test.dart` in `desktop/`;
  `npm test -- src/routes/desk.test.ts` in `backend/`; `flutter test test/phone_desk_test.dart` in `mobile/`.
- [ ] **Step 5: Commit.**

## Verification

**PR CI** runs:
- `desktop-tests` (the Linux VM suite and `flutter analyze`; it runs the click-through's macOS, Linux and Windows
  variants);
- `mobile-checks` (Task 12's pin);
- `cli-typecheck` and `cli-tests`;
- `backend-desk` and `backend-integration`.

**Local gates.** `python3 scripts/local-checks.py --list` over every path this plan touches names one gate:
`cli-core`, `npm run test:core` in `cli/` on macOS. The list ran in the main checkout over these paths:
- `desktop/lib/{state,widgets,measurement}/…`
- `cli/src/core/api.ts`, `cli/src/lib/productUsageContract.ts`, `cli/src/lib/appProductUsageReport.ts`
- `backend/src/types/productUsage.ts`, `backend/src/routes/desk.test.ts`
- `mobile/test/phone_desk_test.dart`
- the docs and the goldens

Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit, and paste its fence into the PR body
before the push that marks the PR ready.

**What PR CI does not run** ([the table](../validation-and-release.md#what-pr-ci-does-not-run)):
1. **CLI coverage gate `test:core`:** applies, since `api.ts` and `productUsageContract.ts` are in
   `src/architecture.coreFiles.txt`. Run it as above.
2. **Desktop tests on macOS:** `make desktop-test ARGS="test/pane_list_test.dart test/pane_list_state_test.dart test/pane_list_keys_test.dart test/pane_list_column_test.dart test/pane_list_canvas_test.dart test/pane_list_click_through_test.dart test/layout_palette_test.dart test/layout_palette_render_test.dart test/product_health_test.dart test/app_focus_visible_agents_test.dart test/desk_unknown_layout_test.dart test/elements_gallery_test.dart"`
   on a Mac.
3. **The full CLI end-to-end suite:** none. No CLI flow changes; the proxy's name list is covered by its spec.
4. **Every other row:** none. This branch touches none of their areas.

**End-to-end checks** (tester), per [isolated end-to-end testing](../development.md#isolated-end-to-end-testing):

1. **The numbers on this Mac.** Task 9's headless runs (branch grid, branch List, `main` grid) as background commands.
   Then the native fixture, `FLUTTER_TEST=1 flutter test -d macos --no-pub integration_test/list_layout_native_test.dart`,
   which uses in-memory state and fake terminal traffic, with no daemon, account or backend. It needs an unlocked
   screen: if the tester cannot drive one, report it not run (needs the user).
   - Pass: List paints 1 terminal per frame where the grid paints 20.
   - Pass: the switch shows the selected terminal's last line in the frame after the click.
   - Pass: the PR gets the before/after table, headless figures labelled as such.
2. **Windows and Linux, natively.**
   - Run `flutter test test/pane_list_click_through_test.dart test/pane_list_canvas_test.dart test/pane_list_keys_test.dart`
     from a checkout at the final head on the Windows test machine (the Dell over SSH, or the UTM Windows VM) and on
     the Ubuntu UTM VM.
   - Ask ken-leader01 for the machines; one VM at a time.
   - Pass: green on each. There is no GitHub workflow for Desktop tests on Windows (`windows-desktop.yml` only builds
     zips).
   - The real app on Windows and Linux with an account **needs the user**.
3. **Two computers and an older Desktop.** The DeskApi tests (Tasks 3 and 12) cover the sync, the 19-entry write and
   the write-back. A by-hand check has no ready script and is optional: two Desktops (this branch and the current
   release) signed in to one test account against a disposable backend. It **needs the user**, and never runs against
   production.
   - Expected: List chosen on one shows on the other within seconds.
   - Expected: with the current release signed in, the tab turns back into the default grid on both, in the List's
     order.
4. **What a person should see** (gallery images and the native fixture's window, for the PR's screenshots):
   - ⇧⌘L shows a seventh card, List.
   - Choosing it gives a column of rows (handle, mark, name, `Working · 5m · <computer>`) beside one terminal with its
     header.
   - A click or ⌘↓ switches at once with the output current.
   - A row needing the person shows `?` and ❗ and stays where it was.
   - A grid card brings the grid back in the List's order.

**Release order:** the backend first, then the CLI, then the Desktop ("Publish backend vocabulary support before the CLI
and Desktop", [product measurement](../product-measurement.md)). Until a proxy announces 11, the Desktop holds its
counts.

## Open questions

The plan assumes the answer after each "plan:" so work can start; each needs a yes or a correction.

1. **Harness Device.** A List tab's tiles go to the dial and square device through `activeTileShape`. Plan: the
   default grid's rectangles, which is what an older Desktop draws. Should the device show something else for List,
   such as only the selected pane?
2. **⌘← / ⌘→ in List** (the spec is silent). Plan: they walk the shown pane and its viewers, then the rail. Leaving the
   rail lands back on the shown pane and never switches rows.
3. **Split in List.** Plan: ⌘R/⌘D and the header's split edges are off in List, as they are while zoomed, since
   side-by-side is "not now". ⌘N still adds a row.
4. **Zoom in List.** Plan: zoom wins. The zoomed pane fills the area, the column hides, ⌘↑/⌘↓ still walk the rows
   (the zoom follows), and ⌘⏎ again returns to List.
5. **"Unknown time: the state alone".** Plan: read as `<state> · <computer>`, dropping only the time. Or should the
   line be the state with no computer?
6. **A row with no agent activity** (a shell, an empty pane waiting for an agent). Plan: no mark, and the line
   `<age> · <computer>` with the age from `lastActivityAt` when known. Or should it show a state word such as `Idle`?
7. **Two or more viewers owned by one row** (a web viewer and its Browser). Plan: they share the left 70% evenly, and
   the terminal keeps the right 30%.
