# Typing and scrolling lag with 9 panes and a long Claude Code session (#5138)

## Intent

Dee, on an M-chip MacBook, sees typing and scrolling lag in a local Desktop terminal when a tab has 9 panes. It is
worst when typing fast, and when scrolling a Claude Code pane that holds a long session. The goal is typing and
scrolling as smooth as in a plain terminal (iTerm or Terminal) with a full tab.

The rule is to measure first, so Harness's share of the lag is separated from Claude Code's. Then fix Harness's share,
with numbers before and after on the same rig. Claude Code's own cost is reported with its numbers and not worked
around.

**Goals**
- Keystroke to echo on screen, while typing fast, in a 9-pane tab, is within one frame of a plain terminal's.
- Scrolling a long Claude Code session in that tab holds the display's frame rate, with no dropped frames.

**Non-goals**
- Claude Code's own redraw cost.
- Remote (relay or P2P) terminals.
- Tabs of more than 9 panes. They are measured once for the record and not tuned.

**Anti-goals**
- A setting or switch for the user.
- A fix that slows Windows or Linux.
- A change to the core's process without the leader's word. The terminal stream path is core: `backendSocket.ts`,
  `localWsServer.ts`, `lib/terminalStreamManager.ts` and `lib/tmuxStream.ts` are all lines of
  `cli/src/architecture.coreFiles.txt`.

## What the code does today (read for this spec)

**Desktop side**
- **Typing.** A key goes through xterm's input handler, then `TerminalSession._onTerminalOutput`. The first key after a
  pause leaves at once; later ones within 4 ms ride one binary `input` frame (`desktop/lib/terminal/terminal_session.dart:1500-1600`).
- **Output.** Output frames are decoded from UTF-8 and parsed by xterm on the UI isolate, one frame after another per
  pane (`handleBinary`, :935).
- **Repaint.** Every write calls `markNeedsLayout` on the pane's render object (`third_party/xterm/lib/src/ui/render.dart:269`).
  Unfocused panes in a tab of 3 or more redraw at most every 80 ms (`lib/widgets/pane_grid.dart:2153`). Hidden panes
  do not render at all.
- **Scrolling.** In the normal buffer, a wheel scroll moves xterm's local scrollback of up to 10,000 lines. Nothing is
  sent to the machine. In the alternate buffer, a wheel becomes a mouse report or arrow keys for the agent
  (`terminal_panel.dart:1829`).
  - Claude Code 2.1.341 draws in the alternate buffer and tracks every mouse move (Task 7, #5138
    issuecomment-7591894282). So scrolling its long session is a wheel report that Claude Code answers with a redraw,
    as it does in Terminal.app.

**Daemon side** (macOS uses tmux)
- **Input.** A key frame reaches `TerminalStreamManager.input`, which runs `send-keys -H` on the pane's `tmux -C`
  control client. There is no process spawn and no disk I/O.
- **Output.** Output comes back as octal-escaped `%output` lines and is decoded in JS. It is coalesced with a 2 ms
  window for the focused loopback pane and 8 ms for every other pane, and cut at 32 KiB.
- **Shared connection.** All panes share one WebSocket.
  - A local window's keystrokes go straight to their stream (`handleLocalBinary`), and other frames run one lane per
    stream (`backendSocket.ts` `inStreamLane`). So another pane's keyframe no longer holds a keystroke; a paste still
    holds the keys typed after it.
  - A keyframe holds its own pane's echo for 8-40 ms plus a 500-line history capture. Keyframes fire on every resize,
    even one to the same size.
- **Hidden panes.** Panes nobody looks at still stream at full rate on the 8 ms window.

**Existing tools**
- `desktop/tool/native_benchmark/`, connected mode: a Release app, its own daemon, home and tmux socket, deterministic
  terminal workers, `--per-tab 1-48`, native key events posted to the app window, and Flutter `FrameTiming`.
- `cli/e2e/typingLatency.e2e.ts`: keystroke to echo at each hop below the UI.
- `cli/scripts/benchmark-terminal-latency.mts`.
- The daemon's `TYPING_TRACE` flag.

## Approaches

1. **Measure first in the connected rig, then fix what the numbers name (chosen).** The existing connected benchmark
   gets an interaction scenario. One deterministic run splits each keystroke and each scroll frame into stages, so the
   time is placed, not guessed. The plain-terminal comparison runs the same Claude Code session in iTerm and Terminal.
2. **Fix the likely suspects now** (throttle hidden panes' streams, split the connection queue, move parsing off the UI
   isolate). Each is plausible from the code, but none is proven to be the cost. This risks changing the core path for
   nothing, and it is not what the item asks.
3. **Profile Dee's machine by hand** (DevTools timeline). This is not reproducible, and it cannot give a before and after
   on the same rig.

## The measuring plan

### Rig

- **Machine.** The Mac Studio (M-chip). Builder34's MacBook Pro, which is like Dee's, confirms the final numbers through
  the leader. That one has a 120 Hz display, so the frame budget there is 8.3 ms, not 16.7 ms.
- **Isolation.** Connected native benchmark: a Release Desktop, its own daemon, home, socket and tmux server. The outbound
  network is loopback only, inside the launcher's sandbox. Nothing touches the installed app, `~/.harness`, `~/.claude`
  or the real tmux server.
- **The tab.** One visible tab with 9 panes.
  - **Pane 1: real Claude Code with a long session.** This is the installed `claude` binary, run read-only, with its
    version recorded. It has its own config directory inside the run and a dummy API key, so no account is used and no
    request leaves the sandbox. It resumes a synthetic, seeded session of about 15,000 transcript lines.
    - Typing into its input box calls no model.
    - Enter is never pressed.
  - **Panes 2-9: deterministic workers.**
    - Four sit idle with a prompt.
    - Four print like an agent mid-turn: a spinner and status line at 10 Hz, plus a burst of 200 lines every 5 s.
- **A control run.** The same tab where pane 1 is a deterministic "Claude-like" replay. On each key it redraws its input
  box and footer with the byte shape recorded from pane 1. This keeps a run that does not depend on Claude Code's
  version, for the before and after.

### Typing (keystroke to echo)

Keys are native key events posted to the app window: 300 keys at 27 per second (fast typing and key repeat), after 20
warmups. Not 30: that is exactly 2 frames at 60 Hz, so every key lands at one point of the frame and a run measures
that phase alone (the baseline's `desk-rate27-1b`). Each key is time-stamped at these stages:

| Stage | What is timed |
|---|---|
| a | native post → Flutter key handled |
| b | key → input frame sent |
| c | frame sent → matching output frame received |
| d | output received → written to xterm |
| e | written → the first frame rasterized after it (`FrameTiming` raster end) |

- Stage c is split further with the daemon's `TYPING_TRACE`: time to tmux, and tmux to first output.
- **Claude Code's own share.** The same session in a raw PTY with no terminal on top: key in to first redraw byte out,
  and to the end of the redraw. This is the same in every terminal.
- **Plain terminal.** The same session, with the same key stream, in iTerm and in Terminal.
  - On screen, a small Swift probe posts the key and watches the cursor cell's pixels through ScreenCaptureKit.
  - The same probe measures Harness, so all three are compared on one yardstick.

### Scrolling (frame times)

- Native scroll-wheel events in trackpad phases, posted over pane 1: a 2-second fling up through the session, then
  down, 10 times. A mouse-wheel run uses line steps.
- Recorded per frame: `FrameTiming` build, raster, and total times.
  - Results: p50, p95, p99, and frames over budget, against 16.7 ms on the Mac Studio and 8.3 ms on the MacBook.
  - The output also shows which pane did layout or paint in each slow frame.
- Plain terminal: the same scroll in iTerm and Terminal, checked with the same probe, counting frames.

### Splits that place the cost

Each is one run of the rig with one thing changed. This is a diagnosis, not a fix:

1. 1 pane against 9 panes.
2. Workers idle against printing.
3. Pane 1 focused and the rest throttled, against all unthrottled.
4. Short session against long session, for scrolling.
5. Real Claude Code against the replay agent.

### Rules for the numbers

- Every run is kept, slow ones included.
- 3 repetitions, in alternating order.
- The machine is otherwise idle. Load is recorded but not waited for.
- The result files carry no terminal content.

## What gets fixed

Only what the numbers place in Harness's part. Candidates already visible in the code, to be confirmed or dropped by the
measurements, not built ahead of them:

- **Desktop rendering of panes not being looked at.** Each output still runs a parse and a layout on the UI isolate. 8
  printing panes may crowd the focused pane's frame.
- **Scrolling a Claude Code pane.** This is the cost of each wheel report's round trip, and of parsing and painting
  Claude Code's full-screen redraw. For an agent in the normal buffer, it is layout and paint over the 10,000-line
  scrollback.
- **Keyframes in the daemon.** A keyframe holds its pane's echo. There are also redundant keyframes on same-size
  resizes.
- **Hidden panes streaming at full rate**, which adds event-loop and UI-isolate work.

Each fix gets the following:
- a test that fails first, at its layer: a Flutter test for the Desktop, a vitest spec for the daemon;
- the rig's before and after on the Mac Studio, and the final numbers on the MacBook;
- Windows and Linux: unchanged code paths, or measured where the change reaches them (the Windows PTY host shares the
  stream manager).

## Passing, and calls made here (leader's go, issuecomment-7591013148, and the PM's conditions)

- **Passing for typing.** Keystroke-to-echo p95 in the 9-pane tab is no more than one frame above the same session in
  Terminal.app.
- **Passing for scrolling.** p99 frame time is within the 8.3 ms budget, with frames over budget under 1% of a fling.
- **The rig.** Builder34's MacBook Pro (M chip, 120 Hz, Dee's kind) takes every number, baseline and after. Builder34
  runs it as the tester, in its own worktree, from this branch and the README's exact steps, and posts the numbers on
  #5138.
  - Its screen tool already holds the screen permissions.
  - With its screen locked, the run uses the screen-free drive (posted native events and Flutter `FrameTiming`), with
    Terminal.app as the yardstick.
  - The Mac Studio is for placing the cost and writing the fixes; it builds no app.
- **Harness's share** is everything between the key event and the pixel, apart from Claude Code's own PTY time. That
  includes tmux, because Harness chose it.
- **One cause, one PR** (PM).
  - **The first PR** is the measure, the rig and the baseline note.
  - **Each fix is its own PR**, branched from `main` after the one before it lands. It carries its before and after
    from the rig, and names each core file it changes, with a `cli-core` receipt.
  - A fix in the terminal host stays in Rust. A change in `third_party/xterm` says why our pane code could not do it.
  - A cost that needs a rework too large for one cause gets reported with its numbers, and the leader decides. Examples
    are parsing off the UI isolate, or rewriting the renderer's layout.
- **The measure the Desktop emits** (PM, AGENTS.md 8). This is a `terminal` category in the app log, built like
  `lib/measurement/speed_marks.dart`: a fixed vocabulary of numbers only, with no content, name or id.
  - **Typing.** Each key echoed on screen is timed in stages: key to input sent, sent to output received, received to
    written, and written to the first raster after it.
  - **Scrolling.** Each scroll gesture gives its frame times and its frames over budget.
  - **Output.** Summary lines are emitted once per window, not per key, with p50, p95 and max per stage and the count.
  - **The rig reads these lines**, so the product and the benchmark measure one thing.
  - **Their own cost** is measured: the rig with the measure on against without it, on `main`.

## Deliverables

- PR 1: the Desktop's `terminal` measure with its tests, and the rig's interaction scenario in
  `desktop/tool/native_benchmark/` with its tests and its README section. The rig stays test-only; product code imports
  none of it.
- A measurement note, `docs/performance/2026-12-10-terminal-lag-9-panes.md` with its JSON, giving the stage tables before
  and after, plus Claude Code's own numbers.
- The fixes, one PR per cause, each with its red-first test. They are planned once the baseline places the cost.

## Leader's answers (issuecomment-7591013148)

0. Core files may change where the numbers place the cost. The PM's conditions hold: one cause per PR, each core file
   named, a `cli-core` receipt, the smallest change, and nothing new for other components.
1, 3, 4. Every number comes from Builder34's MacBook Pro, with Builder34 as the tester. There is no install on the Mac
   Studio, no iTerm, and Terminal.app is the yardstick.
2. Real Claude Code in the rig: yes, as described (the installed binary, an isolated config, a dummy key, loopback
   only, a synthetic session, no account).
