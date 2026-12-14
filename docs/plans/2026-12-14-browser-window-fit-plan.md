# Browser window fit (#5308, PR B) Implementation Plan

> **For agentic workers:** implement this plan task by task through docs/joining/phases.md phase 3. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Chrome's window cannot be fitted to the Browser panel on the first try, it still gets fitted. A
maximized Chrome takes the size asked for.

**Architecture:** There are three fixes, each on its own layer. The Desktop panel asks again after a failed fit,
a bounded number of times with growing delays. The CLI waits the tool server's full window time, and the Desktop's
window request waits longer than the CLI. The tool server's `setWindow` restores a window that is not `normal` with a
call of its own before it sets the size.

**Tech Stack:** Flutter (Desktop panel, flutter_test fake clock), TypeScript (CLI agentBrowser service, vitest fake
timers), plain ESM in the browser image (`cli/assets/browser/`, run by Node inside the container).

**Spec:** `docs/plans/2026-12-14-list-agent-browser-design.md`, section "## B. Window fit", and the "Two pull
requests" table.

## Global Constraints

- Branch `fix/5308-browser-window-fit` from `main` (`c0ff028363`). The PR references #5308 and does not close it.
- Every commit ends with `Harness-Agent: Builder07 (builder, Claude Code, tab 8d84c1)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Red first at each fix's own layer. No fixed sleeps: Desktop tests advance flutter_test's fake clock with
  `tester.pump(duration)`, and CLI specs use `vi.useFakeTimers()`.
- The daemon core (`cli/src/core/`) is not touched. The agentBrowser service is its own process.
- No UI, copy, setting or measure changes, so the design doc and gallery stay as they are. The only new words are one
  Desktop log line.
- Timing numbers, pinned (each constant's comment says why):

  | Who | Waits | Value | Why |
  |---|---|---|---|
  | Tool server `window` (`browser-tools.mjs` `TOOL_MS`) | its CDP work | **20 s, unchanged** | The images already built keep it, so an older image running while the new one builds stays consistent with the CLI |
  | CLI `WINDOW_MS` (`toolServers.ts`) | the tool server's answer | **25 s** = `TOOL_MS` + 5 s | The tool server's own answer arrives first: its size, or its `window timed out` error at 20 s. 5 s is the same lag the tool server gives Playwright (`browser-tools.mjs` ~161). The CLI's own timer then fires only for a tool server that says nothing |
  | Core → service (`serviceLinks.ts` default `timeoutMs`) | the service | 30 s, unchanged | Above 25 s already. `agent_browser_window` has no `LONG_ANSWERS` entry |
  | Desktop `agentBrowserWindow` request | the machine | **30 s** (was `_agentBrowserRequest`'s 20 s default) | 25 s plus 5 s for the hop through the core and the relay, so the machine's `WINDOW_FAILED` arrives before the Desktop gives up |
  | Desktop retries (`BrowserPanel.windowRetries`) | between tries | **2 s, 4 s, 8 s** | 4 tries in all. With fast failures they end within about 15 s, inside the spec's "a few tries within about half a minute" |

- Shipping: the CLI first, then the Desktop. Either side helps alone. Changing `browser-tools-lib.mjs` changes the
  image's asset hash (`assets.ts`), so every machine builds a new image after the CLI update. Until it is built, the
  browser runs the older image, and fix 3 applies only from the first start on the new image.
- Files PR A (`feat/5308-list-agent-browser`) also changes: `desktop/lib/browser/browser_panel.dart` (`_fitWindow`,
  where A changes the size it asks for) and `desktop/test/browser/browser_panel_test.dart` (A will likely add its own
  `agentBrowserWindow` override to `_App`), and probably `cli/src/services/agentBrowser.ts` and its spec. Whichever PR
  merges second rebases and merges the two `_App` overrides into one.

## Review Focus

1. **A failure that arrives after the tile changed size.** No retry for the old size; the new size is asked once
   it settles. (Task 1, test 4.)
2. **The stream ends while a retry waits** (the tile goes out of sight, Stop, reconnect). Nothing more is asked, and
   the next stream starts a fresh count. (Task 1, test 5.)
3. **An older CLI that answers `UNSUPPORTED`, or any refusal that stays.** It reaches the panel as the same null, so
   it is asked 4 times in all, then not again until the next size. (Task 1, test 2.)
4. **The tool server's own `window timed out` error at 20 s.** It is `WINDOW_FAILED` at once, not at 25 s, and the
   service logs `window_failed`. (Task 2, test 1.)
5. **A minimized or full-screen window, and a window whose state is missing.** The first two take the same
   restore-first path as a maximized one. A missing `windowState` counts as `normal`, which is CDP's default, and a
   normal window still gets a single set call. (Task 4, tests 1–2.)

Unit tests cannot cover real Chrome under openbox, whose un-maximize may be asynchronous. The real-image check in
Verification covers it.

---

### Task 1: Desktop panel asks again after a failed fit

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `desktop/lib/browser/browser_panel.dart`: `_BrowserPanelState` fields (~293), `_end` (~408),
  `_screenSized` (~418), `_fitWindow` (~427), and a new static on `BrowserPanel` beside `windowSettle` (~264).
- Test: `desktop/test/browser/browser_panel_test.dart`.

**Interfaces:**
- Produces: `static const List<Duration> windowRetries = [Duration(seconds: 2), Duration(seconds: 4), Duration(seconds: 8)]`
  on `BrowserPanel`. Only this task's tests read it.

- [ ] **Step 1: Give the test app a scripted window answer, and `show` a size**

  In `_App`, add `final windows = <(int, int)>[];` (each ask) and `final windowSets = <bool>[];` (each next ask's
  outcome: `true` sets the size asked; with none left, the ask fails with null). Also add `Completer<void>? windowHeld`,
  which holds every ask until it completes, like `startHeld`. Override
  `agentBrowserWindow(machineId, agentId, width, height)` to record, await the hold, and answer. An empty
  `windowSets` answers null, as this test app's base class does today with no connection, so existing tests keep
  today's answers. Add `Size size = const Size(480, 600)` to `show()` and use it for the `SizedBox`. Calling `show`
  again with another size keeps the panel's state, as the out-of-sight test already relies on.

- [ ] **Step 2: Write the failing tests** (in a `group('window fit', …)`; log capture as in
  "a refused request is logged by its code")

  1. `'a fit that failed is asked again with no resize, and the view gets the window'`. Set `windowSets = [false, true]`
     and call `showOpen`, then expect one ask (`asked`) and no `{'t': 'window'}` posted. Pump
     `windowRetries.first - 1 ms` and expect still one ask. Pump 1 ms, then pump once more and expect
     `app.windows == [asked, asked]` and `views.single.posted.last == {'t': 'window', 'width': asked.$1, 'height': asked.$2}`.
     Then pump 1 minute and expect still 2 asks, because the success ends the retries.
  2. `'a fit that keeps failing is asked four times, then waits for the next size, and says so once'`. Expect
     `BrowserPanel.windowRetries` to equal `[2 s, 4 s, 8 s]`. After `showOpen`, pump each delay in turn (plus one pump)
     and expect `app.windows` to have length 4, all the same size. Pump 5 minutes and expect still 4. Expect exactly
     one `browser` warning `'window not set after 4 tries'`.
  3. `'a new size ends the old size\'s retries and is asked once it settles'`. After `showOpen` (ask `first` fails,
     its retry due at 2 s), call `show(tester, ready, size: const Size(640, 600))`, then pump
     `BrowserPanel.windowSettle` and pump once. Expect ask `second`, a different size. Pump
     `windowRetries.first - 1 ms` (now past 2 s) and expect `app.windows == [first, second]`: the old retry was
     cancelled. Pump 1 ms and pump once, and expect `[first, second, second]`, the new size's own first retry.
  4. `'a failure that arrives after a resize starts no retry for the old size'`. Set `windowHeld = Completer()` and call
     `showOpen` (ask 1, held). Resize to 640x600, pump `windowSettle` and pump once (ask 2, held). Complete the hold
     and pump. Pump `windowRetries.first` and pump once. Expect `app.windows` as `[old, new, new]`: the old size is
     never asked again, and the new size retries on its own.
  5. `'a stream that ends while a retry waits asks nothing more, and the next stream starts afresh'`. After `showOpen`
     (ask fails), call `show(tester, ready, visible: false)` and pump 1 minute. Expect 1 ask. Call `show(tester, ready)`,
     `app.answer()` and pump twice, and expect 2 asks. Pump each `windowRetries` delay and expect 5 asks.

- [ ] **Step 3: Run them and see them fail**

  Run: `cd desktop && flutter test test/browser/browser_panel_test.dart --plain-name "window fit"`
  Expected: the file does not compile, because `windowRetries` is undefined. Add the constant alone and run again.
  All five tests then fail on their ask counts, because today the panel never asks again without a resize.

- [ ] **Step 4: Implement in `browser_panel.dart`**

  - Add the state `int _windowFailures = 0;` and `Timer? _windowRetry;` beside `_settle`.
  - `_end()`: cancel `_windowRetry` and reset `_windowFailures`.
  - `_screenSized`: on a new size (before the `!_open` return), cancel `_windowRetry` and reset `_windowFailures`. A
    new size ends the retries, and its own settle asks.
  - `_fitWindow` on success: reset `_windowFailures`, then `bridge.window(...)` as today.
  - `_fitWindow` on null, after the existing `mounted`/bridge check: when `_asked != screen` or `_screen != screen`, a
    newer size asks for itself, so clear `_asked` as today only if it is `screen`, and return. Otherwise set
    `_asked = null`. When `_windowFailures == windowRetries.length`, log
    `appLog.warn('browser', 'window not set after ${_windowFailures + 1} tries')`, reset the count and return.
    Otherwise set `_windowRetry = Timer(windowRetries[_windowFailures++], () => unawaited(_fitWindow()))`.
  - Update `_fitWindow`'s doc comment: a failed fit is asked again after `windowRetries`, and after that at the next
    settled size. Keep `agentBrowserWindow`'s doc in `app_state.dart` as it is, since Task 3 owns that file.

- [ ] **Step 5: Run the file and see it pass**

  Run: `cd desktop && flutter test test/browser/browser_panel_test.dart && flutter analyze lib/browser test/browser`
  Expected: all pass. The existing tests pass unchanged, and no "Timer is still pending" error appears, because
  `_end()` cancels the retry.

- [ ] **Step 6: Commit** `Desktop: a Browser window fit that failed is asked again, at 2, 4 and 8 s (#5308)` with
  both trailers.

### Task 2: CLI waits the tool server's full window time

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/services/agentBrowser/toolServers.ts` (`WINDOW_MS` ~35 and its comment; move `TOOL_MS` above it).
- Modify: `cli/src/services/agentBrowser.ts` (the comment at ~852, "asks again at its next resize", becomes "asks
  again a few times, then at its next resize"; no code change).
- Test: `cli/src/services/agentBrowser/toolServers.spec.ts`, `cli/src/services/agentBrowser.spec.ts` (~2553).

**Interfaces:**
- Produces: `export const WINDOW_MS = TOOL_MS + 5_000` (25 000). `ToolServers.window()` is unchanged in signature.

- [ ] **Step 1: Write the failing tests**

  1. In `toolServers.spec.ts`, add `'a window answered after 5 s, within the tool server\'s 20 s, is its size; its own
     timeout error is WINDOW_FAILED at once'`. Call `servers.window('a1', 1100, 700)`, `settle()`, and advance
     `20_000 - 1`. Expect the result still unsettled (`track`). `reply(child, id, { result: { width: 1100, height: 700 } })`
     should resolve to `{ width: 1100, height: 700 }`. Then call a second window, advance 20 000 and reply
     `{ error: { code: -32000, message: 'window timed out' } }`. Expect `{ error: 'WINDOW_FAILED' }` with no more time
     advanced.
  2. Update the existing `'… WINDOW_FAILED after 5 s or on an error …'` test: its title says 25 s, and
     `expect(WINDOW_MS).toBe(25_000)`. Its `WINDOW_MS - 1` / `+1` steps stay.
  3. In `agentBrowser.spec.ts`, change `'a tool server that does not answer in 5 s …'` to 25 s. Import `WINDOW_MS`.
     Advance `WINDOW_MS - 1` and expect the request still pending (tracked as `toolServers.spec.ts`'s `track` does),
     then advance 1 and expect `WINDOW_FAILED` and the `window_failed` log line, as today.

- [ ] **Step 2: Run them and see them fail**

  Run: `cd cli && npx vitest run src/services/agentBrowser/toolServers.spec.ts src/services/agentBrowser.spec.ts -t "window"`
  Expected: new test 1 fails (`WINDOW_FAILED` at 5 s instead of the size), and the updated `WINDOW_MS` assertion fails
  (5000 ≠ 25000).

- [ ] **Step 3: Implement**

  Set `WINDOW_MS = TOOL_MS + 5_000`. Its comment carries the table's reason and names the Desktop's 30 s
  (`app_state.dart`) as the limit it must stay under. Update the "tries again at its next resize" wording in both
  comments.

- [ ] **Step 4: Run and see them pass**

  Run: the Step 2 command without `-t`, then `cd cli && npm run typecheck`.
  Expected: all pass.

- [ ] **Step 5: Commit** `CLI: a Browser window waits the tool server's 20 s, not 5 s (#5308)` with both trailers.

### Task 3: Desktop's window request waits 30 s

**Effort:** medium. **Depends on:** none (the numbers are pinned above).

**Files:**
- Modify: `desktop/lib/state/app_state.dart`, in `agentBrowserWindow` (~2481): pass
  `timeout: _agentBrowserWindowTimeout` to `_agentBrowserRequest`. Add the private top-level
  `const _agentBrowserWindowTimeout = Duration(seconds: 30);` with its reason from the table, naming the CLI's
  `WINDOW_MS`.
- Test: `desktop/test/browser/browser_requests_test.dart`.

- [ ] **Step 1: Write the failing test.** Add `Duration timeout` to `_Daemon.requests`' record. In the existing
  `'the window sends the size …'` test, expect `daemon.requests.first.timeout == const Duration(seconds: 30)`. In
  `'settings read the saved settings …'`, expect its request still has `const Duration(seconds: 20)`, so only the
  window changes.
- [ ] **Step 2: Run it and see it fail.** Run `cd desktop && flutter test test/browser/browser_requests_test.dart`.
  Expected: FAIL, 20 s instead of 30 s.
- [ ] **Step 3: Implement** as in Files.
- [ ] **Step 4: Run it and see it pass.** Run the same command and `flutter analyze lib/state test/browser`.
- [ ] **Step 5: Commit** `Desktop: a Browser window request waits 30 s, past the machine's 25 s (#5308)` with both
  trailers.

### Task 4: `setWindow` restores a maximized window before it sizes it

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/assets/browser/browser-tools-lib.mjs`, `setWindow` (~97) and its doc comment.
- Test: `cli/src/services/agentBrowser/browserToolsLib.spec.ts`. It exists, and it imports the `.mjs` directly with
  `// @ts-expect-error`.

**Interfaces:**
- `setWindow(send, { width, height }) → Promise<{ width, height }>` keeps its signature. It still returns the size
  Chrome reports after (`Browser.getWindowBounds`), which is today's capping: Chrome keeps the window inside the
  screen and above its minimum width.

- [ ] **Step 1: Write the failing tests**

  Add `measuredChrome(windowState, restore = { width: 508, height: 590 })`, a fake `send` that records `sent` and
  behaves as measured on the image. `getWindowForTarget` answers `{ windowId: 7, bounds }`. On a window that is not
  `normal`, any `setWindowBounds` with `windowState: 'normal'` (with or without a size) only restores `restore` and
  drops the size. On a `normal` window, a size is taken, capped at 1080x1920. `getWindowBounds` answers the current
  bounds.

  1. `'a maximized, minimized or full-screen window is restored alone first, then sized: the answer is the size asked
     for'`. For each state, `setWindow(chrome.send, { width: 900, height: 1000 })` resolves to `{ width: 900, height: 1000 }`,
     and `sent` equals `[getWindowForTarget, setWindowBounds {windowId: 7, bounds: {windowState: 'normal'}},
     setWindowBounds {windowId: 7, bounds: {left: 0, top: 0, width: 900, height: 1000, windowState: 'normal'}},
     getWindowBounds {windowId: 7}]`.
  2. `'a normal window, or one whose state is missing, is sized in one call'`. With `measuredChrome('normal')`, and
     with a `getWindowForTarget` whose bounds have no `windowState`, there is exactly one `setWindowBounds`, and it
     carries the size.
  3. Fix the existing `'asks for the window, sets it at 0,0 …'` fixture. Its `getWindowForTarget` says `'maximized'`
     but the test expects one set call, so it becomes `'normal'`. The test still checks that Chrome's reported
     1920x1040 is the answer for 2400x1400.

- [ ] **Step 2: Run them and see them fail.** Run `cd cli && npx vitest run src/services/agentBrowser/browserToolsLib.spec.ts`.
  Expected: test 1 fails with `{ width: 508, height: 590 }`, as measured.
- [ ] **Step 3: Implement.** Read `bounds.windowState` from the `getWindowForTarget` answer, with no extra call, and
  default it to `'normal'`. When it is not `'normal'`, first send
  `setWindowBounds { windowId, bounds: { windowState: 'normal' } }`. Then send today's call and read back, as today.
  The doc comment says why: Chrome given `normal` and a size together on a maximized window only restores its old
  size and reports success (measured, #5308). openbox draws a maximize button, so a person can do this from the
  stream.
- [ ] **Step 4: Run and see them pass.** Run the Step 2 command and `npx vitest run src/services/agentBrowser/assets.spec.ts`.
  The asset hash test recomputes, so it needs no edit.
- [ ] **Step 5: Run the real-image check** (Verification 3) before the commit. If it fails, stop and report (Question 1).
- [ ] **Step 6: Commit** `Browser image: a maximized Chrome is restored, then sized (#5308)` with both trailers.

---

## Verification

1. **Local gates.**
   `python3 scripts/local-checks.py --list desktop/lib/browser/browser_panel.dart desktop/test/browser/browser_panel_test.dart desktop/lib/state/app_state.dart desktop/test/browser/browser_requests_test.dart cli/src/services/agentBrowser/toolServers.ts cli/src/services/agentBrowser/toolServers.spec.ts cli/src/services/agentBrowser.ts cli/src/services/agentBrowser.spec.ts cli/assets/browser/browser-tools-lib.mjs cli/src/services/agentBrowser/browserToolsLib.spec.ts`
   gives only **`cli-core`** (`npm run test:core` in `cli/`, macOS), because `cli/src/services/*` changed.
   `agentBrowser.spec.ts` is in `architecture.coreSpecs.txt`. Run `python3 scripts/local-checks.py --run` from a
   clean tree at the final commit, on a Node within `cli/package.json`'s `engines.node` (24), and paste its fence
   into the PR body before the push. The other CLI gates (`test:harnessd`, `test:resume`, …) do not apply.
2. **Affected suites, once at the final commit:** run `cd cli && npx vitest run src/services/agentBrowser/
   src/services/agentBrowser.spec.ts && npm run typecheck`, then `cd desktop && flutter analyze && flutter test
   test/browser/`. PR CI runs the Linux unit checks of both components. Desktop tests on macOS (`make desktop-test`):
   **none**, because nothing changed is macOS-only code.
3. **Real-image check of Task 4.** Run it by hand on the Mac Studio's own Podman (`podman-machine-default`, which
   runs), against throwaway containers only, never a person's browser:
   - Build two images by exact name: `podman build -t localhost/hb-5308b:main <main's cli/assets/browser>` and
     `… -t localhost/hb-5308b:branch cli/assets/browser`.
   - Run each as a container named `hb-5308b-main` or `hb-5308b-branch`, with the daemon's flags from `containers.ts`
     (~118–136): `--cap-drop ALL --security-opt no-new-privileges --read-only`, the four `--tmpfs`, `--shm-size 1g`,
     `-v hb-5308b-<x>:/var/lib/harness-browser-profile` and `-e SCREEN=1080x1920`.
   - Pipe a script from the scratchpad (`podman exec -i -w /opt/harness-browser <name> node --input-type=module -`).
     It connects with playwright-core over CDP and opens a CDP session. It maximizes the window
     (`setWindowBounds {windowState:'maximized'}`) and polls `getWindowBounds` until the state is `maximized`, for at
     most 5 s. It then runs `setWindow` from `./browser-tools-lib.mjs` with 900x1000 and prints its answer. Finally it
     polls `getWindowBounds` every 250 ms until two reads agree, for at most 5 s, and prints that.
   - **Expect:** on main, the answer and the settled bounds are not 900x1000 (the measured 508x590). On the branch,
     both are 900x1000 `normal`. Paste both outputs in the PR. Then remove both containers, volumes and images by
     their exact names.
4. **The agent browser on real Podman** (`cli/e2e/agentBrowserPodman.e2e.ts`). It runs by hand, once, because the
   image changed. Its step "a window request changes window.innerWidth …" covers the normal path end to end through
   the service and tool server. On this Mac it runs only in reuse mode (`HARNESS_E2E_PODMAN_REUSE_MACHINE=harness`),
   which needs a running Podman machine named `harness`. The Mac Studio has only `podman-machine-default`, so reuse
   mode skips here, and isolated mode skips too because a machine runs. Run it instead on GitHub, on the branch:
   **Actions → CLI end to end → Run workflow** with `agent_browser_podman` ticked (Linux, rootless Podman). Put the
   run link in the PR (Question 3).
5. **Full CLI e2e suite:** none. No CLI flow beyond the agent browser changes, and item 4 covers that.
6. **Platforms.** Desktop: the panel runs on macOS and Linux. A Windows Desktop does not offer the Browser
   (`browserOffered`, `windows: true`), so Windows has nothing to look like. CLI: the agent browser runs on macOS
   (Podman machine) and Linux (rootless Podman), with Podman only, never Docker (`podman.ts`). On Windows the service
   answers `NOT_ON_WINDOWS` for `agent_browser_window`, which this PR does not change. Tested: unit and widget tests on
   macOS, PR CI on Linux, the real-image check on the Mac Studio's Podman (Linux container), and the e2e run on Linux.
7. **PR evidence:** each task's red-then-green output; the measured window times from the spec (cold
   `agent_browser_window` 0.5–0.9 s, 2.0 s with an `alert()` open; the maximized 900x1000 → 508x590); the timing
   table above; the real-image check output; the `cli-core` receipt; the e2e run link; platforms. The body says
   `Refs #5308`, not `Closes`.

## Open questions

1. **Real Chrome and openbox.** Was the two-step restore (`normal` alone, then the bounds) measured on the image, or
   only the failing single call? If the real-image check shows openbox's un-maximize landing after the bounds, so the
   window ends at the restore size, what should `setWindow` do? Read back and set the bounds once more, bounded? Or
   stop for a new decision? The plan stops and reports, and adds no wait or poll on its own.
2. **An e2e step for a maximized window.** Should `agentBrowserPodman.e2e.ts` gain a step that maximizes Chrome
   inside the container and checks that `agent_browser_window` still gives the size asked for? Then the GitHub run
   proves fix 3 on real Chrome, not only the manual check. The plan does not add it, because the brief names the
   unit test only.
3. **Where the Podman e2e runs.** This Mac Studio has no `harness` Podman machine, so the e2e skips here in both
   modes. Is one GitHub `agent_browser_podman` run (Linux) enough, or should it also run in reuse mode on a Mac that
   has a running `harness` machine (the MacbookPro?), through ken-leader01?
4. **The tool server's own timeout does not cancel its work.** `window()` in `browser-tools.mjs` is bounded by
   `withTimeout(…, TOOL_MS)`, which rejects but does not stop the work, and `connectWithRetry` alone can take 21.75 s
   (5 + 7 + 9 s, plus 0.75 s of pauses). So a window that the tool server itself answers as `window timed out` can
   still resize Chrome a little later. With Task 2, a CLI failure means "not resized" except in that case. The
   Desktop's retry asks again for the same size, so the late resize lands on the size asked. Should B also make
   `window()` skip `setWindowBounds` once its own time has run out, or is that only noted? The plan only notes it.
   **Fixed in review:** `windowWithin` (browser-tools-lib.mjs) refuses the session's sends once its time ran out.

## Noted, not in this PR

- **An older answer posted after a newer size (existing behavior).** `_fitWindow` posts whatever answer comes back
  while the same stream is open, even one for an older size. Two requests in flight at once can leave the view
  cropping to a size Chrome no longer has. B's retries never overlap a newer size, so B does not make this worse.
  **Fixed in review:** B's longer waits let an older answer come up to 30 s late, so the panel now has one ask out at
  a time.
- **`--hide-crash-restore-bubble`:** a spec non-goal, kept for the final report.
