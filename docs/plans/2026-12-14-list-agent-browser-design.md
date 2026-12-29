# List layout: agent in the middle, its Browser at its screen's width (#5308)

## Intent

In the List layout, an agent with its Browser looks unbalanced. The selected row's viewers take the left 70% and the
agent the right 30% (`paneListGroupTiles`, `desktop/lib/state/pane_list.dart`). The Browser's screen is portrait by
default (1080x1920, `cli/src/services/agentBrowser/settings.ts`), so the 70% tile shows it at about half its width,
with grey bands on both sides, while the agent is squeezed. Ken wants list | agent | Browser: the Browser only as wide
as its screen needs, the agent wide, and a divider he can drag.

In the same screenshot, Chrome's window inside the Browser's screen stayed small (about 390x590) after a "Restore
pages?" start. That is our bug, and this item fixes it in a separate pull request.

## Two pull requests

| PR | Branch | Closes | Parts |
|---|---|---|---|
| **A. Layout** | `feat/5308-list-agent-browser` | `Closes #5308` | CLI agentBrowser service (`screen` in the frame) + Desktop List layout, divider, stored width, Chrome window's 1024 px floor; design doc + gallery |
| **B. Window fit** | `fix/5308-browser-window-fit` | references #5308, does not close it | Desktop panel retry + CLI tool server window timing + CLI sizing of a maximized window |

Both touch `desktop/lib/browser/browser_panel.dart`: A in the size it asks for and how the view draws it, B in what
happens after a failed answer. They can merge in either order; the second rebases onto the first. Each side of each PR has its own red-first test (PM, leader).
Release order: the CLI first, then the Desktop. Either side may ship first: a Desktop that gets no `screen` uses
1080x1920, and B's two sides each fix a part of the bug alone.

## A. Layout

### Decided (Ken, PM, leader)

- **Order.** In List's shown group, the agent is in the middle and its viewers are on its right: list | agent |
  viewers. Several viewers follow one another to the agent's right, Browser then Finder.
- **Default width.** A Browser's tile is as wide as its screen's shape needs at the area's height: the screen's width
  ÷ height, applied to the panel's screen area, so the screen fills it with no side bands. The width is capped at 70% of
  the area. A portrait screen gives a narrow Browser and a wide agent; a landscape one widens the Browser up to the cap.
  The agent takes the rest.
- **Drag to resize.** The divider between the agent and its viewers can be dragged, in List only. Neither side goes
  below the grid's minimum tile. A double-click on the divider returns to the default width. The dragged width is
  remembered on this computer, for that agent, and is not synced.
- **Everything else in List stays:** the column, rows, selection, keys, zoom.
- **The design doc and gallery** change in PR A. The List layout entry's "Split and divider resizing are off in List"
  changes for this divider, and "in the 70/30 group" changes to the new order. The gallery gets a portrait and a
  landscape Browser group, with screenshots in the PR.
- **The screen's shape reaches the Desktop by push (Q1 (a)).** The CLI agentBrowser service adds
  `screen: {width, height}` to the `browser` part it already publishes on the agent frame (`browsers.ts` `BrowserState`,
  published at `agentBrowser.ts` ~297 and ~457). The frame part is declared as the whole `browser` key
  (`harnessd/services.ts`), so this is a service-only change with no core change. A settings save that changes the
  screen already restarts the browser and republishes it. The Desktop parses it in `AgentBrowser.fromJson`
  (`desktop/lib/core/models.dart`). With no `screen` (an older CLI, or a browser that is off), it uses 1080x1920.

- **Chrome's window has a 1024 px floor (leader, Q3).** Chrome's window keeps today's fit: the tile's screen area,
  capped at the screen's pixels. One change: it is **never narrower than 1024 px**, or the screen's width if that is
  less. Its height follows the tile's shape at that width, still capped at the screen's height. When the tile is
  narrower than the window, the view draws the window scaled down to the tile's width. The window has the tile's
  shape, so there are no bands. From 1024 points up, the fit is 1:1, as today. Why: the agent browses at a desktop
  width, so no site switches to its phone layout. The person still sees Chrome fill a narrow tile, and Ken's balanced
  layout stays. 1024 is one named constant, with a comment saying why, and the design doc says it. The floor applies
  wherever the panel is drawn, since a grid tile narrower than 1024 points has the same problem; in a grid tile it only
  ever scales down.

### The leader's approval of the builder's calls

1. **Browser and Finder together:** list | agent | Browser | Finder.
   - With only a Browser, the viewers' block is the Browser's shape width, capped at 70% of the area.
   - With a Browser and a Finder, the block is 70%. The Browser keeps its shape width, but never so wide that the
     Finder drops below the minimum tile, and the Finder takes the rest.
   - A Finder that reports its own width (`TerminalPane.fixedWidth`: files only, or its 44-point rail) keeps it at the
     right edge, and the Browser takes the rest of the block.
   - Dragging the divider changes the block. A Finder without a fixed width gives way first, down to the minimum
     tile, then the Browser.
   - A group with only a Finder keeps today's 70% block.
   - Several Browsers (not expected) share the Browser's part evenly.
2. **The divider** reuses the grid's `PaneResizeHandle` (`desktop/lib/widgets/pane_resize_handle.dart`): drag, arrow
   keys when focused, the grip, the cursor and its semantics. A double-click restores the default; its tooltip reads
   "Double-click to reset", not "Double-click to balance". The keyboard resize command (`beginPaneResize`) stays off
   in List. The minimum on both sides is the grid's minimum tile (`_MinTile.of(context)`).
3. **During a drag** the agent's terminal reflows live, as with the grid's dividers. Chrome's window is fitted again
   once the drag settles (the panel's existing 300 ms settle in `browser_panel.dart`).
4. **The stored width** is one per (machine, agent), whatever viewers are open (leader: a width dragged while only a
   Finder was open also applies once a Browser opens; a double-click returns to the default). It is the viewers' block
   as a fraction of the List's pane area, modelled
   on `FinderRoots` (`desktop/lib/finder/finder_roots.dart`). It is local to this computer, bounded to 200 entries
   (the oldest dropped first), dropped when the agent is removed, moved on Change agent, never synced and never logged
   with the agent's name. It is written once a drag ends, not on every frame. A double-click deletes the entry.

### How it works today (sources at `c0ff028363`)

- `paneListGroup` (`pane_list.dart` ~39) returns the row's viewers in tab order, then the row. It is derived, never
  stored. `paneListGroupTiles` (~88) gives the viewers `[0, .7]` evenly and the pane `[.7, 1]`, from
  `PaneArrangement.viewerBesideTerminal` (`pane_arrangement.dart` ~54).
- `_ListGeometry` (`desktop/lib/widgets/pane_grid.dart` ~1162) turns those into pixels for **every** row, hidden ones
  too, so a row switch never resizes a terminal. It is built in `_SwarmCanvas.build` (~678) and `_revealFocusedPane`
  (~513), which must get the same inputs.
- The grid places a viewer before its terminal (`_insertViewer`, `app_state.dart`) and draws through `_SwarmGeometry`.
  The grid shares only the `.7` constant and `pinFixedColumn` with List, and **the grid stays unchanged**.
- ⌘←/⌘→ walk the List group "as drawn" (`_focusInListGroup`, `app_state.dart`), so their order follows the new order.
- Grid dividers are `_resizeLayer` (`pane_grid.dart` ~896), built only outside List and zoom.

### Requirements

- Each row's group geometry is computed from data the layout already has when it runs: the agent's frame (`screen`)
  and the stored width (loaded before layout restore, as `FinderRoots.load()` is). No request is made at layout time.
- Default Browser width: the width at which the panel's screen area (the tile minus the panel's own header and frame)
  has the screen's aspect at the tile's height, capped at 70% of the area. Then both sides are held at the minimum tile.
- A stored width is used as stored, clamped at draw time so both sides stay at or above the minimum. The stored
  fraction itself is not rewritten by a smaller window.
- When a Browser's `screen` changes (a settings change), the default follows it, unless a stored width exists.
- A row switch still sends no `terminal_resize` (existing tests keep passing): each row's widths are fixed by its own
  frame and its stored entry.
- The divider exists only in List, only in a shown group that has viewers, and never while zoomed or in solo.
- Platforms: macOS, Windows and Linux. On Windows and Linux the Browser is a native webview drawn over Flutter. The
  divider's hit area must stay reachable on the agent's side of the gap (the grid's viewer divider has the same
  exposure today).

### Tests (red first)

- **CLI:** a service spec beside the agentBrowser service tests: the published `browser` part carries
  `screen: {width, height}` from the settings, and a settings change republishes it.
- **Desktop unit:** `paneListGroup` order `[row, ...viewers]`. Group tiles for a portrait screen, a landscape screen
  (capped at 70%), no `screen` (1080x1920), Browser + Finder, a collapsed Finder, and a stored width (clamped).
  `AgentBrowser.fromJson` reads `screen`. The store is bounded to 200, dropped on removal, moved on Change agent, and
  tolerates a null store and bad JSON.
- **Desktop click-through** (`TargetPlatformVariant` macOS, Windows, Linux): a List tab with an agent that owns a
  Browser shows agent then Browser left to right. The Browser tile's width matches its screen's shape. A drag on the
  divider moves it, and the width is kept after switching to another row and back. A double-click restores the
  default.
- **Window floor:** a panel narrower than 1024 points asks `agent_browser_window` for 1024 px wide at the tile's shape
  (capped at the screen), and the view is told to draw that window scaled to the tile. A panel at least 1024 points
  wide asks for its own size and draws it 1:1, as today. The viewer's own scaling (`desktop/tool/browser_viewer/viewer.js`)
  is checked by whatever test covers that page today, or by a Dart test of the message the panel sends, if none does.
- **Existing tests updated to the new truth:** `pane_list_test.dart` (order and the "70/30" tiles),
  `pane_list_state_test.dart` (order), `pane_list_canvas_test.dart` ("a row with a viewer draws it on the left at
  70/30…", "List … draws no dividers"), and `pane_list_keys_test.dart` (⌘←/⌘→ order; "split and resize are off in
  List" still holds for the keyboard command).

### Non-goals

- The grid layouts, the column, rows, selection, keys and zoom.
- Bands inside a landscape Browser capped at 70%. Chrome's window is capped at the screen's pixels, so a big area can
  still show some.
- Syncing the width, or a setting for it.
- The web app (unmaintained).

## B. Window fit

### What was found

Ken's exact picture was not reproduced: a small Chrome window in the corner of the whole screen, drawn with bands
after "Restore pages?". These were checked against the code, and by experiment with the real `harness-browser` image,
Chrome driven by the CLI's own `browser-tools-lib.mjs` and the Restore click sent over VNC:

- **Refuted:**
  - **A cold tool server.** On the Mac Studio's Podman, a cold `agent_browser_window` answered in 0.5–0.9 s,
    right after a crash restart too, and in 2.0 s with an `alert()` open. That is under the 5 s `WINDOW_MS`.
  - **A unit mismatch.** Logical points equal Chrome's pixels at DPR 1, and the viewer's CSS pixels match.
  - **The viewer forgetting its crop on a reconnect.** `_end()` clears `_asked`, and each new stream asks again.
  - **"Restore pages" making a small window.** `--window-size` overrides every new window, restored ones included.
  - Chrome's minimum window width is about 508 px, so "about 390x590" was the tile's size in points, not Chrome's.
- **Real defects that together give the picture: a whole-screen view with a smaller window in its corner.**
  1. **Desktop:** when `_fitWindow` gets no size back, it clears `_asked` and asks again only when the tile changes
     size (`browser_panel.dart` ~442). Any failure leaves the view showing the whole screen until the tile is
     resized: `WINDOW_FAILED`, the 20 s request timeout, or `SERVICE_UNAVAILABLE`.
  2. **CLI:** the machine waits 5 s for a window (`WINDOW_MS`, `toolServers.ts` ~35), but the tool server allows 20 s
     (`TOOL_MS`, `browser-tools.mjs`) and cannot be cancelled. A request answered as failed can still resize Chrome
     later. No slow request was seen here; one is plausible under load after a reboot.
- **Confirmed bug: a maximized Chrome ignores the size.** On a maximized window, `setWindowBounds` with
  `windowState: 'normal'` and a size only un-maximizes it to its old restore size. It drops the size asked for and
  reports success. Measured: a 900x1000 request gave 508x590. The view then crops to the wrong rectangle. The trigger
  is the person maximizing Chrome in the stream: openbox draws the maximize button.
- **Not a defect, by design:** a tile wider than 1080 points shows bands, because the window is capped at the screen's
  1080 px and drawn 1:1. Two panels on one browser, the same tab open on two computers, also resize each other's
  window, and the last one wins.

### Requirements

- **Desktop:** a failed fit is asked again a bounded number of times with growing delays, without waiting for the tile
  to change size. A size change or a success ends the retries. Tests use a fake clock and no fixed sleep. One window
  ask is out at a time: a size that settles meanwhile is asked after its answer, so an older answer never lands last
  (added in review: the longer waits below let an older answer come up to 30 s late).
- **CLI, timing:** a window request gets the tool server's full time, so a failure means Chrome was not resized. The
  CLI's total wait stays under the Desktop's request timeout (20 s, `app_state.dart` ~2415), or that timeout moves
  with it. A failure is still logged as `window_failed`. A window past the tool server's own 20 s sends Chrome nothing
  more (added in review: its work went on, and `connectWithRetry` alone can take 21.75 s), nor does one a newer window
  ask has overtaken: a stream that opens again, or a panel built anew, asks while its old ask is still out.
- **CLI, maximized:** `setWindow` (`cli/assets/browser/browser-tools-lib.mjs`) reads the window's state first. When
  the window is not `normal`, it restores it with `{windowState: 'normal'}` alone, then sets the size, and returns the
  size asked for (capped as today).
- **Evidence:** the measured window times above. Each defect's red-then-green test.

### Tests (red first)

- **Desktop** `desktop/test/browser/browser_panel_test.dart`: the fake machine fails the first `agent_browser_window`
  and answers the second. The panel asks again with no resize, the view receives the window message, and the retries
  stop at the bound.
- **CLI timing** `cli/src/services/agentBrowser/toolServers.spec.ts`, with fake timers: a window reply that arrives
  after 5 s, within the tool server's limit, is answered with its size, not `WINDOW_FAILED`.
- **CLI maximized** `cli/src/services/agentBrowser/browserToolsLib.spec.ts`: a fake CDP `send` that behaves as
  measured (normal plus a size on a maximized window only restores the old size). `setWindow` returns the size asked
  for.

### Non-goals

- `--hide-crash-restore-bubble`, which would hide Chrome's "Restore pages?" bubble: noted for the final report.
- Two panels sizing one browser: the last one wins, as today.
- Bands in a tile wider than the screen: by design.

## What's left to the builder

- The exact chrome height of the panel used in the default width, and the names of new helpers.
- The retry count and delays in B (bounded, at most a few tries within about half a minute).
- Where the stored-width store lives (beside `FinderRoots`, or in `desktop/lib/state/`) and its storage key.
- The gallery's fixture for a portrait and a landscape group.
