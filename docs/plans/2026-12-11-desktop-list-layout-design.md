# Desktop: a List layout, the tab's agents on the left and one terminal on the right (#5144)

## Intent

Ken wants a second way to lay out a Desktop tab, like Orca's list: the tab's agents in a column on the left and one
terminal on the right. It is more traditional than the grid and stays readable on a tab with many harnesses (a tab
holds up to 20 since #4963), where twenty tiles are each too small to read. Drawing one terminal instead of twenty is
also a large cut in rendering work on a full tab (#5138).

## Decided (Ken via Leader01, PM approval on #5144)

1. One more card, **List**, in the Layout palette (⇧⌘L), beside the grid shapes. There is no other toggle. Each tab
   keeps its own layout, synced as layouts are today (`DeskLayout`, `desk_sync`). Tabs and the tab bar are unchanged.
   No all-tabs list.
2. The left column has one row per pane of the tab: its name, a state dot (working, needs the person, idle) and one line
   under it (state, how long, which computer). Dragging a row reorders it. That order is the panes' order, so switching
   back to a grid keeps it: **one order for both layouts, stored once**; switching layouts never writes a second order.
3. The right side draws only the selected row's terminal, with its pane header. A click on a row or ⌘↑/⌘↓ switches.
   The other agents keep running and are not drawn. **A hidden terminal keeps its session and scrollback**; selecting
   its row shows it current at once.
4. An agent that needs the person shows the needs-input mark and ❗ on its row. The list never reorders itself.
5. Not now: dragging a row out to put two terminals side by side; a list across tabs.
6. PM: a Design section (below); ⌘↑/⌘↓'s Windows and Linux keys named in the design doc, and the click-through runs
   the keys on each platform variant; a layout-chosen counter with no content or identifiers; the number before and
   after for drawing a 20-pane tab and the switch time, in the PR; red first; the design doc and gallery in the same PR.

## Goals

1. **The card.** The palette offers List as its last card whenever it offers shapes (2 panes or more). Its diagram is a
   narrow column of rows beside one large tile, drawn like the other cards. Click, Enter, its digit and ⇧⌘L stepping
   reach it as they reach any card. The palette's six-card limit (`_shapeKeys`, digits 1–6) grows to seven.
2. **The layout.** A tab in List draws, inside the pane area: a left column of rows (fixed width, per the design doc),
   and on the right the selected row's pane exactly as a grid tile draws it (header, terminal, composer), with the
   viewers it owns (a Finder or Browser tile, a harness's web viewer) beside it as today's 70/30 group. The selected row
   is the tab's focused pane; focusing an owned viewer selects its owner's row. List shows from 2 rows: a one-row tab
   draws its pane full as today (the palette offers nothing at one pane), and List comes back when a second pane joins.
3. **The rows.** One per pane of the tab that is not a viewer owned by another pane (an owned viewer moves, shows and
   closes with its owner, as today); an unowned viewer (companion, devices) is a row of its own with its header's name
   and no state line. In the tab's pane order. Each row: name (the pane header's name), the activity mark
   (`HarnessActivity`, `ActivityMark`), and one line `<state> · <how long> · <computer>`:
   - working: time since the turn started (`agentWorkingSince`); needs the person: since the question
     (`PendingQuestion.since`), plus ❗ at the row's end; idle and the rest: since the last activity
     (`Agent.lastActivityAt`); unknown time: the state alone.
   - computer: `Machine.displayName`.
   - The ages move at minute steps from one shared clock while List is on screen, never a timer per row.
4. **Switching.** A click on a row, or ⌘↑/⌘↓ (focus previous/next in pane order, wrapping, as the grid's vertical
   focus wraps in a column), selects it. ⇧⌘↑/⇧⌘↓ move the selected row up/down (today's move-pane keys). On Linux the
   keys are Alt+↑/↓ and Alt+Shift+↑/↓, on Windows Alt+↑/↓ and Alt+Shift+↑/↓, as the grid's are today
   (`platformActivator`, `_windowsShortcuts`); ⌘K/⌘J too. A focused text field (composer, find) keeps its own ⌘arrows
   as today.
5. **Reorder.** Dragging a row by its ⠿ handle moves it (remove and insert, not a swap). The new order is
   `Swarm.panes`, synced with today's `pane.move` ops; nothing else stores an order. A drag is never undone by this
   window's pins (`pinnedSlots`, `_settlePins`): a pinned pane keeps its pin at its new place. Entering List puts the
   panes in the order the grid showed them (`panesInReadingOrder`), so the rows read as the grid did; that is the one
   order, synced as any reorder.
6. **Back to a grid.** Choosing a grid card applies that shape to the panes in the current order.
7. **Hidden terminals live.** Hidden panes stay mounted offstage as zoom hides them today (`_PaneLayer`, `Offstage`,
   `TickerMode`), sessions attached, output parsed. Each hidden pane of a List tab is laid out at the size it gets when
   its row is selected (the right side, less its owned viewers), so a switch never resizes a pty or reflows a TUI.
8. **What the daemon is told.** `visibleAgentIds` (`app_focus.visibleAgents`) names only the selected pane in List, so
   the daemon treats the others as not looked at (notifications, flush pacing) exactly as for a background tab.
9. **The measure.** One counter per choice made in the palette: `ui_desktop_layout_chosen_list` or
   `ui_desktop_layout_chosen_grid`. Names only.
10. **Docs.** `desktop/design/desktop-design-system.md` gets the Layout palette and the List layout (row anatomy,
    states, keys per platform); its gallery (`test/elements_gallery_test.dart`, goldens light and dark) gets a List
    section; `desktop/design/terminal-workspace.md` and `docs/keyboard.md` name the keys in List.

## Non-goals

Two terminals side by side from the list; a list across tabs; a list on the phone; any change to the tab bar or to the
grid's shapes; a setting or switch besides the card; resizing the list column (it has one width).

## Anti-goals

- A second stored order, or a List that changes the order by itself (activity, new work).
- A hidden terminal that loses output, scrollback or its session, or redraws stale when shown.
- An older Desktop or the phone that shows an error or a blank tab for a List tab.

## Approaches

**A (chosen): List is a preset id.** `DeskLayout.presets` is pane count → shape id; the backend takes any id of 1–32
characters (`backend/src/lib/desk.ts` `deskLayoutSchema`). List is stored as the id `list`. One component (Desktop)
for the layout; no backend or daemon change, so it works with every backend in service. An older Desktop's `byId`
does not know `list`, drops it and draws its default grid for that count in the desk's pane order, which is the
fallback the PM asks for.

**B: a tab-wide field** (`DeskLayout.view: "list"`). Cleaner on the wire, but `deskLayoutSchema` is `.strict()`: every
backend in service refuses the whole `tab.layout` op until a new backend is deployed, so a List chosen before the
deploy fails to sync, and the change spans the backend, the CLI's tests and the Desktop. Same fallback on an older
Desktop. Rejected for the deploy coupling and the refused writes.

**C: List as this window's own setting** (not synced). Breaks decision 1 (synced as layouts are today). Rejected.

## Design (stores, syncs or exposes data)

- **What is stored.** In a tab's `DeskLayout.presets`, the value `list`. Choosing List writes `list` for every count
  2–20 in one `tab.layout` (19 short entries); choosing a grid card writes that shape for the current count and removes
  every `list` entry. The entries are all `list` or none, so "the tab is in List" is one rule (its presets hold
  `list`), which holds while panes are added and closed, with no rule carrying List from one count to the next.
  Entering List replaces the grid shapes saved for other counts: they go back to their defaults (my call: one rule
  over keeping per-count choices).
- **Geometry kept.** List stores no geometry of its own. Choosing List clears the count's arrangement as choosing any
  card does (`setPreset`), and `_freezeDeskLayouts` freezes `N:manual` from the count's default grid, never from
  `list`, so an older Desktop draws that default grid in the panes' order.
- **Order.** The rows are `Swarm.panes`, synced as today by `pane.move`. No new field, op or key.
- **Sync.** The same `tab.layout` op, the same fingerprint diff. Nothing new is exposed: a preset id was already synced.
  The backend's desk caps (20 panes, 16 arrangements) are unchanged; 19 preset entries fit its schema.
- **An older Desktop.** It drops `list` (`_applyDeskLayout` keeps only ids `byId` knows) and draws its default grid in
  the desk's pane order. It then writes its own reading of the layout back at once (`_deskReconcile` →
  `_persistLayout` → `_deskQueueDiff` sends a `tab.layout` without `list`), so **while a Desktop older than this
  release is signed in to the account, List on that tab turns back into the default grid on every computer within
  seconds**. Approach B has the same write-back (an older `DeskLayout.fromJson` drops unknown keys). Accepted
  (Leader01, 2026-12-11, option a): Desktops self-update, so this lasts one release window; the design doc says so
  and a test pins the fallback. No gate on the card.
- **The phone** reads no layout (mobile `desk_sync.dart`): it shows the tab's panes as today. The terminal client (hn)
  reads only `tmux`.
- **The measure** goes through the Desktop's usage report: `ui_desktop_layout_chosen_{list,grid}` join the names the
  CLI's local proxy forwards (`cli/src/lib/appProductUsageReport.ts`, `productUsageContract.ts`) and the backend's
  (`backend/src/types/productUsage.ts`), at a new vocabulary revision 11 (`cli/src/core/api.ts`
  `APP_USAGE_VOCABULARY`, a file the core loads, so the `cli-core` local gate applies). The Desktop counts them only
  once a proxy announces 11, as every newer name waits today. No content, identifiers, pane counts or tab names.
- **Tests that show it:** a desk layout with an unknown id (`list` read by a reader that lacks it, modelled as an
  unknown id) draws the default grid in desk order; List's write keeps `N:manual`; the backend accepts the 19-entry
  layout; the phone's desk sync keeps a List tab's panes in order.

## Numbers (in the PR)

A benchmark (`test/benchmarks/`, after `swarm_benchmark.dart` and `terminal_hidden_protocol_benchmark.dart`) on a
20-pane tab with scrollback and output flowing to every pane: terminals laid out and painted per frame, and the frame
build and raster time for the first draw and under output, grid before (main) and List after; and the switch time from
a row click (or ⌘↓) to the selected terminal painted with its latest output, first switch and later ones. Headless
timings are labelled as such; a macOS native run of the same tab gives the real-display figure.

## Tests

- **Click-through, red first** (`TargetPlatformVariant` macOS, Linux, Windows): open the palette, choose List; click
  rows; ⌘↑/⌘↓ (Alt on Linux and Windows); drag a row to reorder; ⇧⌘↓ moves a row; choose a grid card and see the same
  order; a needs-the-person agent shows its mark and ❗ and the list does not move.
- Only the selected terminal is painted in List; hidden ones keep receiving output and show it when selected.
- `visibleAgents` names only the selected pane in List.
- The palette's seventh card by click, Enter and digit 7.
- Design gallery goldens light and dark.

## Platforms

Desktop on macOS, Windows and Linux. The web build shares the screen and gets the card with no web work (the web app is
unmaintained); compact web keeps its own one-pane view. The CLI's proxy and the backend change only by the two counter
names.

## Left to the builder

The row's exact metrics, colors and the column width (from the design system); how the palette draws the List
diagram; whether List is a `PanePreset` value or a separate flag over the same stored id (either way one stored id);
how the minute clock is shared; the benchmark's harness.
