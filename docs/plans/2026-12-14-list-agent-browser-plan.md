# List layout: agent in the middle, its Browser at its screen's width: implementation plan, PR A (#5308)

> **For agentic workers:** implement this plan task by task as [docs/joining/phases.md](../joining/phases.md) phase 3
> says. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In List, the shown group reads list | agent | viewers. A Browser is as wide as its screen's shape needs, at
most 70%. One divider between the agent and its viewers can be dragged, and its width is remembered per agent on this
computer. Chrome's window is never narrower than 1024 px.

**Architecture:** The CLI agentBrowser service adds `screen: {width, height}` to the `browser` part it already publishes
on the agent frame. The Desktop reads it in `AgentBrowser.fromJson`. A pure function in `lib/state/pane_list.dart`,
`paneListGroupLayout`, turns a group, the List's right side, the screen and the stored width into pixel tiles.
`_ListGeometry` (`pane_grid.dart`) calls it for every row, so hidden rows keep their shown size. A new local store,
`PaneListWidths`, is modelled on `FinderRoots`. The List's divider is the grid's `PaneResizeHandle`, with a reset in
place of balance. `BrowserPanel` asks for a window at least 1024 px wide. The grid does not change.

**Tech Stack:** TypeScript and Vitest (`cli/`), Flutter and Dart (`desktop/`).

**Spec:** [2026-12-14-list-agent-browser-design.md](2026-12-14-list-agent-browser-design.md), part A only. Part B
(window fit) is not in this plan. Read the spec's "Decided" and "The leader's approval of the builder's calls" first;
this plan does not repeat them.

## Global Constraints

- Order in List's shown group: the row's pane, then its Browsers, then its other viewers (Finder, web) in tab order.
  `paneListGroup` returns that order, and ⌘←/⌘→ walk it. The tab's stored order (`Swarm.panes`) and the grid do not
  change.
- Fractions use the grid's convention (`_SwarmGeometry._pixels`): a cut at fraction f of a side W wide with gap g sits
  at f·(W+g). The viewers' block at fraction s is s·(W+g) − g wide. Today's block is s = 0.7
  (`PaneArrangement.viewerBesideTerminal`), and that is the cap.
- Default Browser width: the width at which the Browser's screen area has the screen's width ÷ height at the tile's
  height. The screen area is the tile minus the pane's rim, the 38-point workspace pane header and its 1-point rule.
  It is capped at the 70% block, then both sides are held at `_MinTile.of(context)`.
- No `screen` (an older CLI, or a browser that is off): 1080x1920.
- Browser and Finder together: the block is 70%. The Browser keeps its shape width but never squeezes a Finder without
  a fixed width below the minimum tile; that Finder takes the rest. A Finder with `TerminalPane.fixedWidth` keeps that
  width at the right edge, and the Browser takes the rest. Only a Finder: today's 70% block. Several Browsers share
  the Browser's part evenly.
- A drag changes the block. A Finder without a fixed width gives way first, down to the minimum tile, then the Browser.
- Divider: `PaneResizeHandle`, tooltip `Drag to resize panes · Double-click to reset`. A double-click restores the
  default and deletes the stored entry. Arrow keys move it while it has focus. `beginPaneResize` stays off in List.
  It is drawn only in List, only beside a shown group with viewers, never while zoomed or in solo. Its hit area lies
  on the agent's side of the viewers' left edge, never under a native webview.
- During a drag the agent's terminal reflows live. Chrome's window is fitted once the drag settles (the panel's
  existing 300 ms `BrowserPanel.windowSettle`).
- Stored width: one per (machine, agent), whatever viewers are open, as the block fraction s. It is local
  (`LocalKeyValueStore`), at most 200 entries (oldest dropped first), dropped when the agent is removed, moved on
  Change agent, never synced and never logged. It is written once a drag ends (or per arrow-key step), never per frame,
  and deleted on double-click. It is loaded before the layout is restored, and no request is made at layout time.
- A stored width is used as stored and clamped at draw time; a smaller window never rewrites it. Without one, a new
  `screen` moves the default.
- A row switch sends no `terminal_resize`.
- Chrome's window floor: `kBrowserWindowMinWidth = 1024`, one named constant whose comment says why. Today's fit (the
  screen area, at most the screen's pixels), except never narrower than 1024 px, or the screen's width when that is
  less. The height follows the area's shape at that width, at most the screen's height. A narrower area gets the window
  drawn scaled down by the existing page (`viewer.js` `fitWindow`). From 1024 points up the fit is 1:1, as today. It
  applies wherever the panel is drawn.
- CLI: the change is in the service only, and nothing under `cli/src/core/` changes. See open question 1 on
  `cli/src/lib/agentFrame.ts`.
- Copy is short. The design doc and its gallery change in this PR. Red test first, at the layer where the behaviour
  lives. No fixed sleeps. The Desktop feature has a click-through with `TargetPlatformVariant` macOS, Windows and
  Linux.
- Platforms: macOS, Windows and Linux. The Windows Desktop offers no Browser (`browserOffered(windows: …)`, open
  question 2), so there the new order, the divider and the stored width apply to Finder groups.
- Every commit carries `Harness-Agent: Builder07 (builder, Claude Code, tab 8d84c1)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A browser state file that cannot be read when the frame is published.** The CLI reads the screen from the
   settings, which throw `state_unreadable` on a broken file. The frame must still go out without `screen`, and
   nothing may throw out of `changed` or `heard`. Test in Task 1.
2. **A drag that writes what it should not.** Escape mid-drag, a drag that ends where it began, a stored width clamped
   by a smaller window, and a row switch mid-drag must each write nothing. They must also never touch another agent's
   entry. Tests in Task 7.
3. **A right side too narrow for both minimums** (Browser and Finder in a window about 1000 points wide), or a short
   window where the shape width is below the minimum tile. No negative or crossed tiles. Tests in Task 4.
4. **A panel laid out at zero width or height** (parked, or mid-relayout). The window size must not divide by zero.
   Test in Task 8.
5. **A frame `screen` with bad values from a newer or broken CLI** (0, negative, a string, a fraction). The Desktop
   reads 1080x1920 and never divides by zero. Test in Task 2.

## Files

| File | Task | What it owns here |
|---|---|---|
| `cli/src/services/agentBrowser/settings.ts`, `settings.spec.ts` | 1 | `screenSize` |
| `cli/src/services/agentBrowser.ts`, `agentBrowser.spec.ts` | 1 | the frame part with `screen` |
| `cli/src/lib/agentFrame.ts` | 1 | `AgentBrowserFrame.screen` (open question 1) |
| `cli/e2e/agentBrowserPodman.e2e.ts` | 1 | two exact frame expectations |
| `desktop/lib/core/models.dart`, `desktop/test/browser/browser_model_test.dart` | 2 | `AgentBrowser.screen` |
| `desktop/lib/state/pane_list_widths.dart` (new), `desktop/test/pane_list_widths_test.dart` (new) | 3 | the store |
| `desktop/lib/state/app_state.dart`, `desktop/test/agent_change_test.dart` | 3 | load, forget, move |
| `desktop/lib/state/pane_list.dart`, `desktop/test/pane_list_test.dart` | 4, 5 | group order and geometry |
| `desktop/lib/widgets/pane_grid.dart` | 5, 7 | `_ListGeometry`, the List divider |
| `desktop/test/pane_list_canvas_test.dart`, `desktop/test/pane_list_click_through_test.dart` | 5, 7 | canvas and click-through |
| `desktop/test/pane_list_state_test.dart`, `desktop/test/pane_list_keys_test.dart` | 5 | order |
| `desktop/lib/widgets/pane_resize_handle.dart`, `desktop/test/pane_resize_handle_test.dart` (new) | 6 | `onReset` |
| `desktop/lib/browser/browser_panel.dart`, `desktop/test/browser/browser_panel_test.dart` | 8 | the 1024 floor |
| `desktop/design/desktop-design-system.md`, `docs/keyboard.md`, `desktop/test/elements_gallery_test.dart`, `desktop/test/goldens/elements/pane-list-{light,dark}.png` | 9 | docs and gallery |

## Tasks

Dependencies: tasks 1, 2, 3, 4 and 6 start at once. Task 8 needs 2. Task 5 needs 2, 3 and 4. Task 7 needs 3, 5 and 6.
Task 9 needs 5, 7 and 8. The longest chain is 4 → 5 → 7 → 9 (also 2 → 5 → 7 → 9 and 3 → 5 → 7 → 9).

Shared files: tasks 4 and 5 share `pane_list.dart` and `pane_list_test.dart`. Tasks 5 and 7 share `pane_grid.dart`,
`pane_list_canvas_test.dart` and `pane_list_click_through_test.dart`. Their dependencies already order them. No other
two tasks share a file.

Desktop commands run in `desktop/` and CLI commands in `cli/`. Each Desktop task ends with `flutter analyze` on the
files it touched. Each task commits its red test alone, then the code (Task 9 is one commit).

### Task 1: The screen's size in the frame's `browser` (CLI)

Effort **high**. Depends on nothing. Shares no file.

**Files:**
- Modify: `cli/src/services/agentBrowser/settings.ts` (`screenSize`; `clampWindow` uses it)
- Modify: `cli/src/services/agentBrowser.ts` (the publish at ~297 in `changed` and at ~457 in `heard`)
- Modify: `cli/src/lib/agentFrame.ts` (`AgentBrowserFrame` gains `screen?: { width: number; height: number }`; its
  comment "It never carries the browser's settings" becomes: it carries the screen's size, for the Desktop's List, and
  no other setting). Open question 1: drop this file from the task if the answer is no.
- Test: `cli/src/services/agentBrowser/settings.spec.ts`, `cli/src/services/agentBrowser.spec.ts`
- Modify: `cli/e2e/agentBrowserPodman.e2e.ts` (the exact `toEqual({ state: 'ready' })` at ~464 and ~744 gain
  `screen: { width: 1080, height: 1920 }`; that run saves no screen)

**Interfaces:**
- Produces: the frame's `browser` is `{ ...BrowserState, screen: { width, height } }` in every state, whenever a
  `browser` part is published. Task 2 reads it.

- [ ] **Step 1: Write the failing tests**
  - `settings.spec.ts`: `screenSize('1080x1920')` is `{ width: 1080, height: 1920 }`; `screenSize('1366x768')` is
    `{ width: 1366, height: 768 }`.
  - `agentBrowser.spec.ts`, with `const PORTRAIT = { width: 1080, height: 1920 }`:
    - `publishes Browser state, with its screen, through the shared service API`: `publishFrame` called with
      `{ browser: { state: 'starting', screen: PORTRAIT } }`, last with `{ browser: { state: 'ready', screen: PORTRAIT } }`.
    - `a screen saved in the settings is in the frame once the browser is back`: on a ready browser,
      `agent_browser_settings_save` with `screen: '1366x768'`, then eventually
      `published('a1')` equals `{ state: 'ready', screen: { width: 1366, height: 768 } }`.
    - `a state file that cannot be read publishes the browser without its screen` (Review Focus 1). Reach it as the
      `OTHERS` `state_unreadable` case does: ready, write `{ not json` over `agent-browser.json`, exit 1. Then
      `published('a1')` equals `{ state: 'failed', error: 'state_unreadable', platform: 'linux' }`, with no
      unhandled rejection.
    - Rename `settings never returns the password, and the agent frame never carries settings` to `…and the agent frame
      carries no setting but its screen`, and add `expect(port.published('a1')).toEqual({ state: 'ready', screen: PORTRAIT })`.
    - Update every exact frame expectation to the new truth: the `ready()` helper, each `published(…)).toEqual({ state: … })`,
      and each `{ browser: { state: … } }` given to `publishFrame` (about 30). The default screen is `PORTRAIT`;
      after a saved `1366x768` (the window test at ~2545), it is that.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run src/services/agentBrowser/settings.spec.ts src/services/agentBrowser.spec.ts`
  Expected: FAIL. `screenSize` is not exported, and the frames lack `screen`.

- [ ] **Step 3: Implement**
  - `export function screenSize(screen: string): { width: number; height: number }` in `settings.ts`, and
    `clampWindow` reads its maxima through it.
  - In `agentBrowser.ts`, one helper builds the frame part, `{}` or `{ browser: { ...shown, screen } }`, and both
    publish sites use it. The screen is `screenSize(browsers.settings(agentId).screen)`. When `settings` throws, the
    part goes out without `screen` (a comment says why: an unreadable file must not stop the frame, and the Desktop
    draws the default).
  - Keep `screen` out of `BrowserState`: `sameState` compares fields with `===`, and an object field would republish
    on every `set`.

- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck`.

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 2: `AgentBrowser.screen` (Desktop)

Effort **medium**. Depends on nothing. Shares no file.

**Files:**
- Modify: `desktop/lib/core/models.dart` (`AgentBrowser`)
- Test: `desktop/test/browser/browser_model_test.dart`

**Interfaces:**
- Produces: `final ({int width, int height})? screen;` on `AgentBrowser`, read in every state, part of `==` and
  `hashCode`. `static const defaultScreen = (width: 1080, height: 1920);`, used wherever a screen is absent. Tasks
  5 and 8 read `agent.browser?.screen ?? AgentBrowser.defaultScreen`.

- [ ] **Step 1: Write the failing tests**
  - `reads the screen in every state`: `Agent.fromJson` with
    `browser: {state: s, screen: {width: 1920, height: 1080}}` gives `screen == (width: 1920, height: 1080)` for each
    of `setup`, `starting`, `ready` and `failed`. With no `screen`, it is null.
  - `drops a screen it cannot use` (Review Focus 5): `{width: 0, height: 1080}`, `{width: -1, …}`,
    `{width: '1920', …}`, `{width: 1920.5, …}`, `{width: 20000, …}`, `{width: 1920}` and `screen: 'x'` each give
    null.
  - `a screen change is a browser change`: two browsers differing only in `screen` are not `==`.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/browser/browser_model_test.dart`
  Expected: FAIL. `screen` is not defined.

- [ ] **Step 3: Implement.** Both sides must be `int`s from 1 to 16384, the bound a comment names. Anything else is
  null.

- [ ] **Step 4: Run them to see them pass.**

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 3: The stored List width (`PaneListWidths`)

Effort **xhigh** (it stores data). Depends on nothing. Shares no file.

**Files:**
- Create: `desktop/lib/state/pane_list_widths.dart`
- Create: `desktop/test/pane_list_widths_test.dart`
- Modify: `desktop/lib/state/app_state.dart`: `late final paneListWidths = PaneListWidths(() => localStore);` beside
  `finderRoots` (~18924). `await paneListWidths.load()` beside `finderRoots.load()` in `_readPaneLayout` (~20941).
  `paneListWidths.forget(machineId, agentId)` beside `finderRoots.forget` in `_removeAgent` (~13581).
  `paneListWidths.move(machineId, source.id, nextId)` beside `finderRoots.move` in `_changeAgent` (~17733).
- Modify: `desktop/test/agent_change_test.dart`

**Interfaces:**
- Produces, modelled on `FinderRoots`:
  ```dart
  class PaneListWidths {
    PaneListWidths(LocalKeyValueStore? Function() storage);
    static const storageKey = 'paneList.widths';
    static const capacity = 200;
    double? of(String machineId, String agentId);
    Future<void> load();                                         // once; a value set before it lands wins
    void set(String machineId, String agentId, double block);    // newest last; oldest dropped past capacity
    void forget(String machineId, String agentId);
    void move(String machineId, String from, String to);
  }
  ```
  The stored JSON is a list of `{machineId, agentId, block}`. `block` is the block fraction s (Global Constraints).
  Nothing here logs.

- [ ] **Step 1: Write the failing tests** (`pane_list_widths_test.dart`, with a `_MemoryStore` as in
  `finder_roots_test.dart`):
  - `a width set is read back by the next run, and a forgotten one is not`.
  - `a width set again becomes the newest, and the oldest go past capacity`: set 201 entries, and the first is gone
    and the last kept. Re-setting the first before the 201st keeps it.
  - `a moved width is the new agent's`.
  - `with no store, widths are kept for this run and nothing throws` (storage returns null).
  - `a damaged note restores nothing and breaks nothing`: `{not json`, a non-list, entries with non-string ids, and
    blocks of `0`, `1`, `-0.2`, `1.5`, `"0.5"` and `NaN` (as JSON `null`) are all skipped. A store whose `read` throws
    restores nothing.
  - `a width saved by the last run is read before the layout comes back`: a `MemoryStore` holding the key's JSON, then
    `createApp(store: …)` and `await app.restorePaneLayoutForTest()`; `app.paneListWidths.of('m', 'a0')` is the saved
    value.
  - `a removed agent's width is dropped`: adopt `a0`, set its width, then `handleEventForTest('m', {'type':
    'agent_deleted', 'payload': {'agentId': 'a0'}})`; `of('m', 'a0')` is null and the store's JSON has no `a0`.
  - In `agent_change_test.dart`, `a Change agent keeps the agent's List width`: with `fixture(SwitchConnection())`, set
    `('m', 'a0')`, then `changeAgent('m', 'a0', 'claude')`. The width is now `('m', 'local-session')`'s, and `a0` has
    none.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/pane_list_widths_test.dart test/agent_change_test.dart`
  Expected: FAIL. `PaneListWidths` does not exist.

- [ ] **Step 3: Implement** the class and the four lines in `app_state.dart`. `load` keeps only finite blocks strictly
  between 0 and 1. A write failure is swallowed, as `FinderRoots._save` does.

- [ ] **Step 4: Run them to see them pass.**

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 4: The List group's geometry (pure)

Effort **high**. Depends on nothing. Shares `pane_list.dart` and `pane_list_test.dart` with Task 5.

**Files:**
- Modify: `desktop/lib/state/pane_list.dart` (add `paneListGroupLayout`; change nothing else here)
- Test: `desktop/test/pane_list_test.dart`

**Interfaces:**
- Produces:
  ```dart
  /// [group] in [paneListGroup]'s order (Task 5): the row's pane, then its viewers, Browsers first. Tiles in pixels
  /// of [side], the List's right side, in the same order. [resizable]: whether the divider can move here.
  ({List<Rect> tiles, bool resizable}) paneListGroupLayout(
    List<TerminalPane> group,
    Size side, {
    required double gap,
    required Size minimum,        // _MinTile
    required Size screen,         // the row agent's Browser screen, already defaulted to 1080x1920
    required Size browserChrome,  // what a Browser tile draws around its screen area: (horizontal, vertical)
    double? block,                // the stored (or dragged) block fraction s, or null for the default
  })
  ```
  Task 5 calls it for every row. Task 7 calls it to clamp a dragged fraction, then reads the drawn block back as
  `1 − tiles[1].left / (W + gap)`.

The algorithm, which the tests pin (W, H = `side`; g = `gap`; m = `minimum.width`; k viewers):

```
no viewers                    → tiles [0, 0, W, H], resizable false
need(v)  = v.fixedWidth ?? m
blockMin = Σ need(v) + (k − 1)·g;   blockMax = W − g − m;   cap = .7·(W + g) − g
shape    = (H − browserChrome.height) · screen.width / screen.height + browserChrome.width
blockMin > blockMax           → width = cap, the viewers share it evenly, resizable false        (open question 3)
every viewer has a fixedWidth → width = blockMin, resizable false                              (open question 4)
otherwise                     → want = block != null ? block·(W + g) − g
                                     : has Browsers and no other viewer ? min(shape, cap) : cap
                                width = want.clamp(blockMin, blockMax), resizable true
inside the block, left to right (Browsers, then the others in order):
  a viewer with a fixedWidth gets it
  Browsers' part: room = width − Σ need(others) − |others|·g
                  part = no other viewer without a fixedWidth ? room
                         : min(max(shape, nB·m + (nB − 1)·g), room)
                  each Browser (part − (nB − 1)·g) / nB
  the other viewers without a fixedWidth share what is left evenly
agent = [0, 0, W − width − g, H]; every tile full height
```

- [ ] **Step 1: Write the failing tests.** Use side `Size(1200, 800)`, gap 10, minimum `Size(300, 200)` and chrome
  `Size(2, 41)`, so cap = 837 and blockMax = 890. Name each test for its case. Check every tile with
  `moreOrLessEquals`, and check that the Browser's screen area (tile minus chrome) has the screen's ratio:
  - no viewers: one full tile, not resizable;
  - portrait 1080x1920, Browser only: Browser 428.94 wide at the right, agent `[0, 761.06]`;
  - landscape 1920x1080, Browser only: capped, Browser `[363, 1200]`, agent `[0, 353]`;
  - Browser + Finder (portrait): Browser `[363, 791.94]`, Finder `[801.94, 1200]`;
  - Browser + Finder (landscape): the Finder at its minimum, 300, and the Browser 527;
  - Browser + collapsed Finder (`fixedWidth` 44): Finder `[1156, 1200]`, Browser `[363, 1146]`;
  - only a Finder: today's 70% block, mirrored, agent `[0, 353]`; with `fixedWidth` 260: Finder `[940, 1200]`, not
    resizable;
  - two Browsers: they share the Browser's part evenly. Here the block is held at blockMin 610, so each is 300;
  - stored `block: .5`, Browser only: Browser `[605, 1200]`. Stored `.9`: the agent at 300. Stored `.1`: the Browser
    at 300. Stored `.5` with Browser + Finder: both at 300 (block at blockMin 610);
  - a short side, `Size(1200, 300)`, portrait Browser only: the shape is below 300, and the Browser is held at 300;
  - Review Focus 3: side `Size(560, 800)` with Browser + Finder (blockMin 610 > blockMax 250) gives the cap split
    evenly, no tile narrower than 0, the tiles in order without overlap, and not resizable.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/pane_list_test.dart`
  Expected: FAIL. `paneListGroupLayout` is not defined.

- [ ] **Step 3: Implement** as above. The cap reads `PaneArrangement.viewerBesideTerminal.tiles.first.right`.

- [ ] **Step 4: Run them to see them pass.**

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 5: List draws list | agent | viewers at those widths

Effort **high**. Depends on 2, 3 and 4. Shares `pane_list.dart` and `pane_list_test.dart` with Task 4, and
`pane_grid.dart`, `pane_list_canvas_test.dart` and `pane_list_click_through_test.dart` with Task 7.

**Files:**
- Modify: `desktop/lib/state/pane_list.dart`: `paneListGroup` returns `[row, ...its Browsers, ...its other viewers]`,
  each in tab order. Delete `paneListGroupTiles`.
- Modify: `desktop/lib/widgets/pane_grid.dart`:
  - `_ListGeometry` takes `screenOf` and `blockOf` (per row) and `browserChrome`. Each group goes through
    `paneListGroupLayout`, replacing `paneListGroupTiles` and `pinFixedColumn` there.
  - One `_SwarmCanvasState._listGeometry(Size viewport)` builds it for both `build` (~680) and `_revealFocusedPane`
    (~514).
  - `screenOf(row)` is the row agent's `browser?.screen ?? AgentBrowser.defaultScreen`, looked up only for a row
    whose group has a Browser.
  - `blockOf(row)` is `app.paneListWidths.of(row.machineId, row.agentId)`, null with no agent.
  - `browserChrome` is `Size(rim.horizontal, rim.vertical + terminalHeaderHeight(compact: true) + 1)`, with the rim
    as `_MinTile.of` computes it. A comment says why: the Browser tile's header is a workspace pane header, with a
    1-point rule under it (`browser_panel.dart` `_header`).
- Modify tests to the new truth:
  - `desktop/test/pane_list_test.dart`: `a group is its pane, then its viewers, Browsers first`. Remove the
    `group tiles` test.
  - `desktop/test/pane_list_state_test.dart`: ~255 and ~349 become `[p[1], web]` and `[p[0], web]`.
  - `desktop/test/pane_list_keys_test.dart`: in `⌘← and ⌘→ stay in the shown pane and its viewers, then the rail` and
    `…come round the shown group`, the pane comes first and the viewer is on its right.
  - `desktop/test/pane_list_canvas_test.dart`: `a row with a viewer draws it on the left at 70/30…` becomes `a row with
    a viewer draws the agent on the left and the viewer on the right at 70%…`: terminal `[right.left, split − gap]`,
    viewer `[split, right.right]` with `split = right.left + .3·(right.width + gap)`.
- Test (new cases): `desktop/test/pane_list_canvas_test.dart`, `desktop/test/pane_list_click_through_test.dart`

**Interfaces:**
- Consumes: `paneListGroupLayout` (Task 4), `AgentBrowser.screen` and `defaultScreen` (Task 2),
  `app.paneListWidths.of` (Task 3).
- Produces: `_SwarmCanvasState._listGeometry(Size viewport)`, and `_ListGeometry` exposing each row's
  `resizable` and its right side's size. Task 7 adds the live drag to `blockOf` and draws the divider from these.

- [ ] **Step 1: Write the failing tests**
  - Canvas, using a frame helper like `browser_pane_test.dart`'s `_frame` for an `agent_synced` with `browser`:
    - `a Browser is drawn right of its agent at its screen's shape`. Read the screen area as the
      `swarm-browser-panel` rect below its `Divider`. Its width ÷ height is 1080/1920 within 1 point with no `screen`,
      and 1200/1920 with `screen: {width: 1200, height: 1920}`.
    - `a landscape Browser stops at 70%, and the agent keeps its minimum`.
    - `a new screen moves the default, and a stored width stays`: portrait to landscape widens the Browser. With
      `paneListWidths.set('m', 'a0', .5)` first, it does not.
    - `a stored width is drawn clamped and kept as stored`: `.95` draws the agent at the minimum tile. The window
      shrinks, the agent stays at the minimum, and `of('m', 'a0')` is still `.95`.
    - `a row switch with a Browser group sends no terminal_resize`, with `_expectSwitchResizesNothing`.
  - Click-through, `List with a Browser, clicked through`, with the variant macOS, Windows and Linux, skipped on a
    Windows host with `browser_pane_test.dart`'s reason. Start in a grid with `a0` and `a1`. Open `a0`'s Browser from
    its header button (`swarm-browser-button`) and send a frame with `state: 'starting'`. Choose List in the Layout
    palette as the List click-through does. Then:
    - `a0`'s frame is left of the Browser tile, and the column is left of both;
    - the screen area has the 1080x1920 shape within 1 point;
    - a frame with `screen: {width: 1920, height: 1080}` widens the tile to the 70% block;
    - clicking `a1`'s row and back leaves both tiles' rects as they were.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/pane_list_test.dart test/pane_list_state_test.dart test/pane_list_keys_test.dart test/pane_list_canvas_test.dart test/pane_list_click_through_test.dart`
  Expected: FAIL. The order is still viewers first and the widths are 70/30.

- [ ] **Step 3: Implement** as in Files.

- [ ] **Step 4: Run them to see them pass**, the whole List set above. The existing "no `terminal_resize`" tests
  still pass.

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 6: `PaneResizeHandle` resets on double-click when asked

Effort **medium**. Depends on nothing. Shares no file.

**Files:**
- Modify: `desktop/lib/widgets/pane_resize_handle.dart`
- Create: `desktop/test/pane_resize_handle_test.dart`

**Interfaces:**
- Produces: `final VoidCallback? onReset;` (optional). Set: a double-click calls it, not balance. The tooltip reads
  `Drag to resize panes · Double-click to reset`, and the semantics hint reads
  `Arrow keys resize. Double-click resets. Escape returns to the pane.` Null: as today, so the grid does not change.

- [ ] **Step 1: Write the failing tests.** Pump a handle on a two-tile `PaneArrangement` with its one divider.
  - `with onReset, a double-click resets, and the tooltip and hint say so`: the `Tooltip` message and the semantics
    hint are the two strings above. A double-click calls `onReset` once and `onChanged` never.
  - `without onReset, a double-click balances, as the grid's dividers do`: the message is
    `Drag to resize panes · Double-click to balance`, and `onChanged` gets the balanced arrangement with
    `persist: true`.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/pane_resize_handle_test.dart`
  Expected: FAIL. `onReset` is not a parameter.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run them to see them pass**, and `flutter test --no-pub test/swarm_resize_test.dart` (the grid's).

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 7: The List divider

Effort **high**. Depends on 3, 5 and 6. Shares `pane_grid.dart`, `pane_list_canvas_test.dart` and
`pane_list_click_through_test.dart` with Task 5.

**Files:**
- Modify: `desktop/lib/widgets/pane_grid.dart`
- Test: `desktop/test/pane_list_canvas_test.dart`, `desktop/test/pane_list_click_through_test.dart`

**Interfaces:**
- Consumes: `_listGeometry`, `resizable` and the right side's size (Task 5), `PaneResizeHandle.onReset` (Task 6),
  `paneListWidths.set` and `forget` (Task 3), and `paneListGroupLayout` to clamp (Task 4).

What it does:
- **When it is drawn.** In `build`'s List branch, when the shown group is `resizable`, `dividers` is one handle keyed
  `ValueKey('pane-list-divider:${row.id}')`, so a drag keeps it across rebuilds.
- **Its hit area.** The handle is `max(kPaneGap, _kDividerReach)` wide with its right edge on the viewers' left edge,
  so it covers the gap and reaches into the agent's tile, never under the Browser's native webview. It is as tall as
  the shown tiles are drawn.
- **What the handle is given.**
  - A two-tile `PaneArrangement` `[0, a] | [a, 1]`, with `a` the block's left cut, and its one divider.
  - `extent = Size(W + gap, H + gap)`, and `minimum` as `_resizeLayer` computes it.
  - No `focusNode`: it never takes `_resizeFocus`.
  - `onLeave` as the grid's.
  - `onReset` forgets the row's entry and rebuilds.
- **On a change with `persist: false`** (mid-drag): clamp `1 − next.tiles[1].left` through `paneListGroupLayout` and
  keep it as this row's live block (state on `_SwarmCanvasState`, keyed by machine and agent). `blockOf` returns it
  before the store. Set `_sizedByHand` as the grid does, then rebuild.
- **On a change with `persist: true`** (drag end, Escape, an arrow-key step): drop the live block. Write the clamped
  fraction with `paneListWidths.set` only when it differs from the block drawn before the drag (the stored or default
  one, as clamped). A live block whose row is no longer shown is dropped, and nothing is written for it.

- [ ] **Step 1: Write the failing tests**
  - Canvas:
    - `List draws its divider only beside a shown group that can resize`: none for a row with no viewers; one with a
      Browser; none while zoomed; none when mounted `solo: true`; none for a group whose only viewer is a Finder with a
      `fixedWidth` (open question 4). Grid dividers (`resize:`) stay absent in List.
    - `a drag reflows the agent live and writes the width once, at its end`: with a counting `MemoryStore`
      (`createApp(store: …)`), press on the divider and move 10 times by −20. Before the release, the agent's frame
      narrows each step and its session sends a smaller `terminal_resize` (after `_settle`), with no store write.
      After the release there is exactly one write, and `of('m', 'a0')` equals the drawn block fraction.
    - `a drag stops at both minimums`: far left holds the agent at the minimum tile; far right holds each viewer at
      its minimum (Browser + Finder: the Finder gives way first).
    - Review Focus 2, `Escape, a drag back to where it began, and a row switch mid-drag write nothing`: Escape mid-drag
      restores the drawn width with no write. A drag out and back to the start, released, writes nothing. A drag on
      `a0` with `app.focusPane(a1's id)` before the release leaves `a0` with no entry and draws `a1` at its own
      default. With a stored `.95` clamped by a small window, a drag out and back writes nothing, and the entry stays
      `.95`.
  - Click-through, extending Task 5's test, still in all three variants:
    - hovering the divider shows `Drag to resize panes · Double-click to reset`;
    - a drag by −120 widens the Browser by 120 within 1 point;
    - clicking `a1`'s row and back keeps that width;
    - with the divider's focus node given focus (as Tab traversal does; a click alone starts no drag and takes no
      focus), → once moves the cut right by 2% of the extent and writes it;
    - a double-click restores the default (the 1080x1920 shape) and `of('m', 'a0')` is null.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/pane_list_canvas_test.dart test/pane_list_click_through_test.dart`
  Expected: FAIL. There is no `pane-list-divider:`.

- [ ] **Step 3: Implement** as described.

- [ ] **Step 4: Run them to see them pass**, and the rest of the List set:
  `flutter test --no-pub test/pane_list_test.dart test/pane_list_state_test.dart test/pane_list_keys_test.dart test/pane_list_column_test.dart test/swarm_resize_test.dart`
  (`split and resize are off in List` still holds).

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 8: Chrome's window has a 1024 px floor

Effort **high**. Depends on 2. Shares no file.

**Files:**
- Modify: `desktop/lib/browser/browser_panel.dart`
- Test: `desktop/test/browser/browser_panel_test.dart`

**Interfaces:**
- Consumes: `AgentBrowser.screen` and `defaultScreen` (Task 2).
- Produces:
  ```dart
  /// Chrome's window is never narrower than this, or than its screen: the agent browses at a desktop width, so no site
  /// switches to its phone layout (#5308). A narrower tile draws the window scaled down to fit (viewer.js fitWindow).
  const kBrowserWindowMinWidth = 1024;

  /// The window [_fitWindow] asks for a screen area of [area] logical pixels on [screen].
  ({int width, int height}) browserWindowFor((int, int) area, ({int width, int height}) screen);
  ```
  With `floor = min(kBrowserWindowMinWidth, screen.width)`:
  - an area at least `floor` wide is asked for as it is, as today (the CLI caps it at the screen);
  - an area with width or height below 1 is asked for as it is (Review Focus 4);
  - otherwise the request is `(floor, min(screen.height, (area.h · floor / area.w).round()))`.
  `_fitWindow` asks `browserWindowFor(_screen, _browser?.screen ?? AgentBrowser.defaultScreen)`. `_asked` still
  compares areas, and the view is told the size the machine set, as today. `viewer.js` does not change: its test `a
  window larger or smaller than the page is that rectangle scaled to fit` already covers the scaling.

- [ ] **Step 1: Write the failing tests**
  - Unit tests of `browserWindowFor`:
    - `(480, 553)` on the default screen gives `(1024, 1180)`;
    - `(1200, 753)` gives `(1200, 753)`;
    - `(480, 553)` on 1366x768 gives `(1024, 768)`;
    - `(480, 553)` on an 800x600 screen gives `(800, 600)`;
    - `(0, 553)` and `(480, 0)` come back as they are.
  - Widgets. `_App` overrides `agentBrowserWindow` to record each `(width, height)` and to answer it capped at the
    screen.
    - `a panel narrower than 1024 points asks for a 1024-wide window at its shape, and the page is told that window`:
      `showOpen` (480x600). The ask is `(1024, round(h · 1024 / w))` for the measured `browser-screen` size, and the
      view's last post is `{t: 'window', width: 1024, height: …}`.
    - `a panel 1024 points wide or more asks for its own size, as today`: the panel at 1200x800, and the ask equals the
      measured screen area.
    - `a panel resized twice within the settle asks once`: after the open, change the panel's width twice 100 ms apart.
      Nothing more is asked until `BrowserPanel.windowSettle` passes, then exactly one ask.

- [ ] **Step 2: Run them to see them fail**
  Run: `flutter test --no-pub test/browser/browser_panel_test.dart`
  Expected: FAIL. `browserWindowFor` is not defined, and the narrow panel asks 480 wide.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run them to see them pass**, and `flutter test --no-pub test/browser/`.

- [ ] **Step 5: Commit** the red tests first, then the code.

### Task 9: The design doc, the keyboard doc and the gallery

Effort **medium**. Depends on 5, 7 and 8. Shares no file. No red test (docs, plus a gallery section that draws what
Tasks 5 to 8 built). One commit.

**Files:**
- Modify: `desktop/design/desktop-design-system.md`:
  - **List layout** (~591): the selected row's pane, then its viewers on its right (list | agent | Browser | Finder),
    in place of "beside it in the 70/30 group". Then the widths: the Browser at its screen's shape (1080x1920 when the
    computer does not say), at most 70%, and the Finder taking the rest; the 70% block for a Finder alone; the minimum
    tile on both sides. Then the divider: `PaneResizeHandle`, tooltip `Drag to resize panes · Double-click to reset`,
    arrow keys while focused, the double-click restoring the default; the width kept per agent on this computer, not
    synced. "Split and divider resizing are off in List, as while zoomed" becomes: split and the resize command are off
    in List, as while zoomed, and the one divider is the one between the pane and its viewers.
  - **Agent Browser** intro (~310): left of the terminal in a grid; in List, right of it at its screen's width.
  - **Browser tile** (~353): the window is never narrower than 1024 pixels (`kBrowserWindowMinWidth`), or the screen's
    width, so a site never switches to its phone layout. In a narrower tile, that window is drawn scaled down to fit.
    From 1024 points up it is 1:1. Update "Only a window that is not the panel's size … is scaled to fit" to match.
- Modify: `docs/keyboard.md` (~53–56): ⌘←/⌘→ walk the shown pane, then its viewers, then the rail. "Split and divider
  resizing are off in List" becomes: split and the resize command are off in List, and the divider beside the pane's
  viewers is dragged with the pointer or moved with the arrow keys once focused.
- Modify: `desktop/test/elements_gallery_test.dart`: the `pane-list` section adds two List groups, each a
  `PaneGrid(swarmMode: true)` in List at one fixed size (for example 900x420). One has an agent whose Browser frame is
  `starting` with no `screen` (portrait); the other has `screen: {width: 1920, height: 1080}` (landscape). The fixture
  is the builder's choice, next to `_listApp`. The section's description names both groups.
- Regenerate: `desktop/test/goldens/elements/pane-list-{light,dark}.png` with
  `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`. Only the `pane-list` images change.

- [ ] **Step 1:** Edit the three docs and the gallery as above.
- [ ] **Step 2:** Regenerate the goldens. Then `flutter test --no-pub test/elements_gallery_test.dart` passes, and
  `git status` shows only the two `pane-list` images among the goldens.
- [ ] **Step 3:** Commit.

## Verification

**PR CI** runs:
- `desktop-tests`: the Linux VM suite and `flutter analyze`, including the click-through's macOS, Windows and Linux
  variants;
- `cli-typecheck` and `cli-tests`;
- `linux-e2e` on the changed `agentBrowserPodman.e2e.ts`, whose cases skip with no Podman on the runner.

**Local gates.** `python3 scripts/local-checks.py --list` over this plan's paths names one gate: `cli-core`
(`npm run test:core` in `cli/`, macOS). The paths were `cli/src/services/agentBrowser.ts`, `agentBrowser.spec.ts`,
`agentBrowser/settings.ts` and `settings.spec.ts`, and `desktop/lib/{core,state,widgets,browser}/…`,
`desktop/test/…`, `desktop/design/…` and the goldens. Re-run it with `cli/src/lib/agentFrame.ts` and
`cli/e2e/agentBrowserPodman.e2e.ts` added once open question 1 is answered. At the final head, run
`python3 scripts/local-checks.py --run` from a clean tree and paste its fence into the PR body before the push that
marks the PR ready.

**What PR CI does not run** ([the table](../validation-and-release.md#what-pr-ci-does-not-run)):
1. **`test:core`:** applies, because `src/services/agentBrowser.ts` and `agentBrowser/settings.ts` are covered at 100%
   per file, and `lib/agentFrame.ts` is a core file. Run it as above. No spec file is added or moved, so
   `cd cli && npx tsx scripts/gen-core-specs.ts` must leave no diff (check it). `git diff --stat
   origin/main...HEAD -- cli/src/core` prints nothing.
2. **The full CLI end-to-end suite:** one **Actions → CLI end to end → Run workflow** on the final head with
   `agent_browser_podman` (Linux, real Podman, about 50 minutes, one runner). It proves Task 1's two changed
   expectations on a real frame. Never run that file on the Mac Studio, whose Podman machine is the person's.
3. **Desktop tests on macOS:** not required, since no macOS-specific Desktop code changes. The tester still runs
   `make desktop-test ARGS="test/pane_list_test.dart test/pane_list_state_test.dart test/pane_list_keys_test.dart test/pane_list_canvas_test.dart test/pane_list_click_through_test.dart test/pane_list_widths_test.dart test/pane_resize_handle_test.dart test/browser/ test/elements_gallery_test.dart"`
   on the Mac Studio, since it is cheap and the gallery is drawn there.
4. **Every other row:** none. The branch touches none of their areas.

**End-to-end checks** (tester):
1. **The numbers (rendering is a hot path).** Run
   `flutter test test/benchmarks/list_layout_benchmark.dart --reporter expanded --dart-define=LIST_BENCH_MODE=list`
   on `main` (c0ff028363) and on the final head, as background commands on the Mac Studio. Pass: no frame-time figure
   worse by more than the run-to-run spread. The PR gets the before/after table, labelled headless.
2. **Windows and Linux, natively.** Run `flutter test test/pane_list_canvas_test.dart test/pane_list_click_through_test.dart test/pane_list_keys_test.dart test/pane_list_widths_test.dart test/pane_resize_handle_test.dart test/browser/browser_panel_test.dart`
   from a checkout at the final head on the Windows test machine (the Dell over SSH, or the UTM Windows VM) and on the
   Ubuntu UTM VM. Ask ken-leader01 for the machines, one VM at a time. Pass: green. The Browser click-through skips on
   the Windows host by design. No GitHub workflow runs Desktop tests on Windows; this check stays local.
3. **The real app, native webview over the divider** (the one check Flutter tests cannot make):
   - **Setup:** the branch's Desktop against a daemon from the branch, kept apart per
     [isolated end-to-end testing](../development.md#isolated-end-to-end-testing) (its own `ADAPTER_DATA_DIR`,
     `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE` and port), signed in to a test account, with an agent whose Browser
     is on.
   - **macOS:** this needs a real Podman. On the Mac Studio that is the person's, so it **needs the user**: Ken runs
     it, or says yes to the MacBook Pro's `harness` Podman machine.
   - **Linux:** the Ubuntu UTM VM with its own Podman, through ken-leader01. WebKitGTK is drawn over Flutter there.
   - **Windows:** offers no Browser (open question 2). There the check is a List group with a Finder: the order, a
     drag, a double-click, and the width kept after an app restart.
   - **What a person should see:**
     - List reads list | agent | Browser;
     - a portrait Browser is narrow and Chrome fills it with no grey bands, showing its desktop layout scaled (1024
       wide);
     - the divider's grip shows on hover at the Browser's left edge and drags from the agent's side;
     - the agent's terminal reflows during the drag, and Chrome refits about 300 ms after it stops;
     - after a row switch and back, and after an app restart, the width is the dragged one;
     - a double-click returns to the screen's shape;
     - Browser settings → a landscape screen widens the tile to 70% (with no stored width).
   - The PR gets screenshots of each.
4. **What a person should see in the gallery:** the `pane-list` images show a portrait group (narrow Browser, wide
   agent) and a landscape group (Browser at 70%). They are the PR's layout screenshots, beside the real app's.

**PR evidence:** each task's red commit before its code commit, and the numbers above. Also the screenshots, the
platforms (macOS, Windows, Linux; Windows without a Browser), and a Design section for the stored width
([checklist](../feature-design-rules.md)) taken from the spec's stored-width call. **Release order:** the CLI, then the
Desktop; either may ship first, as the spec says.

## Open questions

The plan assumes the answer after each "Plan:", so work can start; each needs a yes or a correction.

1. **`cli/src/lib/agentFrame.ts` is in the core's file list** (`src/architecture.coreFiles.txt`). Its
   `AgentBrowserFrame` says the frame "never carries the browser's settings", as the original Browser spec does. The
   spec calls the CLI change service-only, with no core change. Plan: Task 1 changes that file's type
   (`screen?: {width, height}`) and its comment only, with no runtime change, and runs `test:core`. The alternative
   leaves the file alone, with its comment then wrong.
2. **Windows.** The spec says that on Windows and Linux the Browser is a native webview drawn over Flutter. The code
   offers no Browser on the Windows Desktop (`browserOffered`, `browser_availability.dart`), and
   `browser_pane_test.dart` skips there. Plan: on Windows the order, the divider and the stored width apply to Finder
   (and web viewer) groups. The Browser click-through runs its Windows variant on macOS and Linux hosts and skips on a
   Windows host. The real Windows check uses a Finder group.
3. **A right side too narrow for both minimums.** For example, Browser and Finder in a window about 1000 points wide:
   at today's font the minimum tile is about 330 points. There, "both sides at or above the minimum" cannot hold.
   Plan: the group draws as today, a 70% block shared evenly by its viewers, with no divider. Alternatives: the agent
   keeps its minimum and the viewers share what is left, or the area grows and scrolls sideways.
4. **A group whose viewers all have a fixed width** (only a Finder showing its files, or folded to its rail). Plan:
   the block is that width at the right edge, as today's pin, with no divider, as the grid draws none for a pinned
   tile. A stored width is kept but not used until a viewer without a fixed width is in the group.

Noted, not a question: a stopped Browser's frame has no `browser` part, so no `screen`. A landscape Browser's tile
then goes back to the portrait default on Stop and widens again on Start, resizing the agent's terminal each time. The
spec decides this ("a browser that is off: 1080x1920").
