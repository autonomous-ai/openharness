# Terminal lag (#5138): baseline, typing and scrolling on the reporter's desk

**Not reproduced.** On the reporter's desk shape, with every pane local, typing and scrolling meet the bar on this
machine, so the lag the reporter feels was not reproduced here. Three things differ from the reporter's real desk:

1. **Remote panes.** 4 of the 12 visible panes are remote, and the user scoped remote panes out of this item.
2. **Chip size.** The rig is an M2 Max; the reporter's M chip may be smaller.
3. **Real agents mid-turn** print more than the rig's workers.

The data is [2026-12-11-terminal-lag.json](2026-12-11-terminal-lag.json): `interactionResultsPool` is
`interaction_results.pool` over every scenario run, `runs` lists each run with its rig commit (failed and refused runs
too), and `claudeCodeRawPty` holds the raw-PTY measures. The runs are on #5138 (Builder34, 2026-12-11), and the
reading is issuecomment-7608101433.

## Rig

| | |
|---|---|
| Machine | Builder34's MacBook Pro, M2 Max, macOS 26.6.2, on AC power, Low Power Mode off, load average 2.2-3.2 (5.0 in `desk-short-1`) |
| Tools | Flutter 3.47.2, Xcode 27.2, node 24.22.2, tmux 3.8, Claude Code 2.1.345 |
| ON build (measure on) | from `0ea41903a6`: `main` plus the Desktop's `terminal` measure and nothing else |
| OFF build (measure off) | from `main` `dd70dade23` |
| Drive | `--drive native`: 20 warmup keys, 300 keys at 30/s (27/s in `desk-rate27-1b`), 10 trackpad flings, 10 wheel runs of 40 notches, all over pane 1 |
| Desk shape | `--tabs 12,3,2,2,1,3,1 --layout mainAndGrid`: 7 tabs, 24 panes; the visible tab holds 12 in Main left, the last 4 printing like an agent mid-turn; pane 1 is real Claude Code on a 15,000-line session, 75×43, alternate screen, any-event mouse |
| Display | the DELL P2415Q 4K as main display, 1920×1080 points at 60 Hz (frame 16.7 ms); the built-in Color LCD second at 120 Hz. Only `base-1` ran with the built-in as main at 120 Hz (frame 8.3 ms), 9 panes in one tab, pane 1 48×12 |

## Typing

Key to raster, per run, in ms, p50 / p95 / max. Stages a and key to raster are the rig's; b-e are the Desktop's measure
lines (the OFF build writes none).

| Run | a native | b send | c echo | d write | e raster | total b-e | key to raster |
|---|---|---|---|---|---|---|---|
| base-1 (9 panes, 120 Hz) | 0.5 / 1.2 / 3.0 | 1.5 / 3.4 / 4.0 | 2.4 / 5.4 / 7.5 | 0.0 / 0.0 / 0.1 | 6.4 / 8.8 / 15.8 | 10.1 / 15.1 / 24.8 | **11.3 / 16.9** / 26.8 |
| desk-1b | 1.0 / 6.4 / 10.7 | 1.8 / 3.2 / 4.1 | 2.6 / 5.3 / 7.7 | 0.0 / 0.0 / 0.3 | 15.7 / 20.7 / 40.1 | 20.8 / 25.7 / 43.8 | **24.4 / 28.8** / 44.5 |
| desk-2 | 0.4 / 1.1 / 7.2 | 1.6 / 3.3 / 4.0 | 2.3 / 5.0 / 11.2 | 0.0 / 0.0 / 0.3 | 14.8 / 18.9 / 21.8 | 18.5 / 22.9 / 25.1 | **19.6 / 24.1** / 26.1 |
| desk-3 | 0.5 / 1.3 / 3.9 | 1.8 / 3.5 / 4.6 | 2.5 / 5.0 / 10.8 | 0.0 / 0.0 / 0.2 | 15.3 / 20.2 / 26.3 | 19.6 / 24.6 / 41.3 | **20.9 / 26.1** / 50.8 |
| desk-rate27-1b | 0.7 / 2.2 / 10.1 | 1.9 / 3.5 / 4.7 | 2.6 / 6.2 / 9.2 | 0.0 / 0.1 / 0.2 | 11.4 / 19.2 / 23.3 | 17.1 / 26.1 / 32.1 | **18.1 / 28.4** / 33.9 |
| desk-replay-1 | 1.5 / 4.0 / 5.8 | 1.6 / 3.5 / 4.1 | 1.4 / 4.1 / 12.5 | 0.0 / 0.1 / 0.3 | 16.9 / 20.7 / 26.1 | 19.9 / 24.3 / 28.8 | **22.5 / 26.8** / 31.6 |
| desk-idle-1 | 0.9 / 2.2 / 16.7 | 1.8 / 3.3 / 4.2 | 2.6 / 5.4 / 9.5 | 0.0 / 0.0 / 0.2 | 17.1 / 21.2 / 23.7 | 21.8 / 25.2 / 27.0 | **23.3 / 26.9** / 37.6 |
| desk-short-1 | 1.0 / 14.3 / 15.3 | 1.9 / 3.6 / 4.3 | 2.6 / 5.2 / 7.1 | 0.0 / 0.0 / 0.3 | 13.2 / 18.9 / 23.6 | 18.1 / 24.1 / 26.5 | **20.2 / 38.4** / 40.3 |
| desk-one-pane-1c | 0.7 / 14.2 / 14.9 | 1.5 / 3.5 / 4.3 | 2.2 / 5.0 / 16.5 | 0.0 / 0.0 / 0.2 | 13.4 / 18.2 / 22.2 | 16.6 / 23.2 / 29.7 | **17.7 / 37.1** / 40.0 |
| desk-off-1 (OFF) | 5.1 / 6.9 / 8.7 | - | - | - | - | - | **26.0 / 31.1** / 33.6 |
| desk-off-2c (OFF) | 3.0 / 4.6 / 6.2 | - | - | - | - | - | **24.3 / 28.4** / 29.9 |

Pooled key to raster (every key of a variant's successful runs), in ms, p50 / p95 / p99 / max:

| Variant | Runs | Keys | Key to raster |
|---|---|---|---|
| desk, 30/s (`desk-1b`, `-2`, `-3`) | 3 | 900 | 21.4 / 27.3 / 29.4 / 50.8 |
| desk, 27/s (`desk-rate27-1b`) | 1 | 300 | 18.1 / 28.4 / 31.2 / 33.9 |
| desk, OFF build (`desk-off-1`, `-2c`) | 2 | 600 | 25.2 / 30.3 / 31.7 / 33.6 |

Every run matched all 300 keys (0 unmatched).

**The keys lock to the frame at 30/s.** 30 keys a second is exactly 2 frames at 60 Hz, so in a 30/s run every key lands
at the same point of the frame, and the run's key to raster depends on where that point fell. A 27/s run spreads the
keys over the whole frame. Keys per 5 ms bucket of key to raster (Builder34's histograms, recomputed from the JSON):

```
desk-1b          30/s  0-5:3  5-10:45  10-15:8  20-25:125  25-30:112  30-35:4  40-45:3
desk-2           30/s  10-15:3  15-20:169  20-25:115  25-30:13
desk-3           30/s  10-15:1  15-20:119  20-25:153  25-30:26  50-55:1
desk-rate27-1b   27/s  0-5:3  5-10:31  10-15:66  15-20:74  20-25:79  25-30:42  30-35:5
desk-short-1     30/s  10-15:30  15-20:117  20-25:28  30-35:80  35-40:44  40-45:1
desk-one-pane-1c 30/s  10-15:27  15-20:172  20-25:12  30-35:47  35-40:41  40-45:1
```

So `desk-rate27-1b` is the honest typing number: **18.1 ms p50, 28.4 ms p95**. The 30/s runs (19.6-24.4 ms p50) each
sit at one phase.

**Two runs have a second mode one frame later.** In `desk-short-1` and `desk-one-pane-1c`, 125 and 88 keys waited about
13.5 ms (median) in stage a, from the posted AppKit event to Flutter's key-down, and they are the 30-40 ms mode (all
but one key); every other key's stage a was about 0.5 ms. That is what sets those two runs' p95 (38.4 and 37.1 ms), not the
session length or the pane count: their stage e p95 (18.9 and 18.2 ms) is like the other runs'. At 27/s one key in 300
did it. Something on the main thread at a fixed point of the frame holds a key that arrives then; at 30/s a run either
hits that point every time or never. Seen, not placed.

## Claude Code's own share and the yardstick

`claude_pty.py measure`: the same seeded session in a raw PTY, 300 keys at 30/s, Claude Code 2.1.345, no window.

| Run | Size | Answered | First byte p50 / p95 / p99 / max | Redraw end p50 / p95 / p99 / max |
|---|---|---|---|---|
| raw-1 | 48×12 | 300/300 | 2.3 / 4.2 / 5.0 / 6.5 | 2.3 / 4.2 / 5.1 / 18.5 |
| raw-2 | 48×12 | 299/300 | 2.2 / 4.2 / 6.2 / 6.6 | 2.2 / 4.2 / 6.6 / 17.8 |
| raw-3 | 48×12 | 300/300 | 2.4 / 3.4 / 4.7 / 5.5 | 2.4 / 3.4 / 5.1 / 18.1 |
| desk-raw-1 | 75×43 | 300/300 | 2.4 / 4.2 / 5.8 / 7.0 | 2.4 / 4.2 / 6.2 / 19.3 |
| desk-raw-2 | 75×43 | 300/300 | 2.6 / 4.4 / 6.0 / 7.3 | 2.6 / 4.6 / 6.3 / 19.1 |
| desk-raw-3 | 75×43 | 300/300 | 2.5 / 4.5 / 5.3 / 7.5 | 2.5 / 4.5 / 6.3 / 8.1 |

- **Stage c against the raw PTY.** On the desk, Harness's echo (c: daemon, tmux and Claude Code) is 2.3-2.6 ms p50
  against Claude Code's own 2.4-2.6 ms. So the daemon and tmux add almost nothing at p50.
- **`TYPING_TRACE`** splits stage c inside the daemon. `firstOutputMs` (written to tmux, then first output out) is
  2 ms p50 and 4-5 ms p95 in every run, which is Claude Code's answer plus tmux. `laneWaitMs` is empty in every run, as
  expected: only a remote client's keys go through the stream lane (`backendSocket.ts` `inStreamLane`), and a window on
  this computer writes straight to the stream.
- **The replay control** answers each key with Claude Code's recorded redraw at once: its echo is 1.4 ms p50, and its
  key to raster is the same as real Claude Code's.
- **The yardstick** is a plain terminal: Claude Code's raw first byte plus one frame of the display. Terminal.app was
  not measured. On the desk's 60 Hz display that is 2.4-2.6 + 16.7 = **19.1-19.3 ms p50** and 4.2-4.5 + 16.7 =
  **20.9-21.2 ms p95**. (On `base-1`'s 120 Hz display the frame is 8.3 ms: 3.4-4.2 + 8.3 = 11.8-12.5 ms
  p95.)

**The pass line** (the spec: key to echo p95 no more than one frame above the plain terminal) is 20.9-21.2 + 16.7 =
**37.5-37.8 ms p95** on the desk, and 11.8-12.5 + 8.3 = 20.1-20.9 ms for `base-1`.

| Run | p95 | Against the line |
|---|---|---|
| desk-rate27-1b | 28.4 | passes by 9.1-9.4 |
| desk-1b, desk-2, desk-3 | 28.8, 24.1, 26.1 | pass |
| desk-replay-1, desk-idle-1 | 26.8, 26.9 | pass |
| desk-one-pane-1c | 37.1 | passes by 0.5-0.8 |
| **desk-short-1** | **38.4** | **misses by 0.5-0.8** |
| base-1 (120 Hz) | 16.9 | passes |

Where the data differs from the reading: it says the desk passes, which holds for the pooled 30/s runs, the 27/s run
and every other desk run, but `desk-short-1`'s p95 is just over the line, and `desk-one-pane-1c`'s just under it. Both
come from the stage-a mode above, at one phase of the 30/s drive.

**Where the 18.1 ms of the 27/s run goes** (p50 of each stage; p50s do not add up exactly):

| Part | ms | Whose |
|---|---|---|
| a: posted event to Flutter key-down | 0.7 | AppKit and Flutter's embedder |
| b: key to input frame sent | 1.9 | Desktop |
| c: echo through the daemon, tmux and Claude Code | 2.6, of which Claude Code about 2.5 | mostly Claude Code |
| d: output written to the terminal | 0.0 | Desktop |
| e: written to raster end | 11.4 | about 8.3 waiting for the next 60 Hz frame (half a frame on average), about 3 drawing |

Harness's own share above an ideal terminal is about 6 ms p50 (a, b, the drawing part of e and about 0.1 of c), mostly
Flutter's frame pipeline. The wait for the frame is the display's, and a plain terminal waits for it too.

## Scrolling

The rig's frames during each scroll drive (its posts plus 250 ms), in ms. "Over" counts frames whose build or raster
alone went over the budget; the frame time is vsync to raster end.

| Run | Frames | p50 / p95 / p99 / max | Over 8.3 ms | Over 16.7 ms | Slow-frame panes | Redraw per wheel notch p50 |
|---|---|---|---|---|---|---|
| base-1 (9 panes, 120 Hz) | 5,054 | 3.7 / 6.6 / 8.9 / 19.0 | 2 | 0 | 1, 6, 7, 8, 9 | 977 B |
| desk-1b | 3,275 | 4.4 / 8.1 / 10.0 / 14.7 | 1 | 0 | 9, 10, 11, 12 | 7,781 B |
| desk-2 | 3,592 | 4.8 / 8.9 / 10.4 / 12.2 | 0 | 0 | - | 7,865 B |
| desk-3 | 3,311 | 4.7 / 8.5 / 10.5 / 13.7 | 1 | 0 | 1 | 7,870 B |
| desk-rate27-1b | 3,573 | 4.5 / 8.0 / 9.6 / 16.3 | 0 | 0 | - | 7,907 B |
| desk-replay-1 | 2,475 | 4.9 / 9.2 / 11.3 / **80.3** | 4 | 0 | 12 | 0 B |
| desk-idle-1 | 2,663 | 4.5 / 8.2 / 9.5 / 28.4 | 4 | 1 | 1 | 7,892 B |
| desk-short-1 | 3,326 | 4.7 / 8.2 / 9.9 / 20.0 | 3 | 0 | 9, 11, 12 | 7,802 B |
| desk-one-pane-1c | 2,603 | 4.4 / 7.5 / 8.7 / 13.2 | 2 | 0 | 1 | 8,802 B |
| desk-off-1 (OFF) | 3,555 | 4.7 / 8.6 / 10.1 / 15.7 | 1 | 0 | - | 7,954 B |
| desk-off-2c (OFF) | 3,240 | 4.4 / 7.8 / 9.5 / 15.2 | 2 | 0 | 1 | 7,839 B |

- **On the 60 Hz desk every run holds the budget:** p99 8.7-11.3 ms against 16.7 ms, frames over 8.3 ms at most
  4 in a run (0.16%), and one frame over 16.7 ms in all the desk runs (`desk-idle-1`, pane 1).
- **Against the spec's line read literally** (p99 within 8.3 ms, written for a 120 Hz display): the desk's p99 of
  8.7-11.3 ms is over it, but the desk's display is 60 Hz. `base-1`, the one 120 Hz run, has p99 8.9 ms, 0.6 ms over;
  its build and raster each stayed under 8.3 ms in all but 2 of 5,054 frames, well under the spec's 1%.
- **Seen once, not chased:** `desk-replay-1`'s 80.3 ms frame, in the run where the pane scrolls xterm's own
  scrollback. Its build and raster each stayed under 16.7 ms, so the time went between them. The daemon's event loop
  stalled about 74 ms in the same scroll drive (its 84.1 ms delay max includes the 10 ms sampling interval), its only
  delay over 34 ms in any run. It looked like one machine-wide hiccup, not the renderer.
- Claude Code redraws about 7.8-8.8 kB per wheel notch at 75×43 (977 B at 48×12); the replay pane scrolls locally and
  prints nothing.

## Each split

| Split | Runs | Key to raster p50 / p95 | Scroll p99 | Reading |
|---|---|---|---|---|
| Real Claude Code against the replay | desk-1b..3 / desk-replay-1 | 19.6-24.4 / 24.1-28.8 against 22.5 / 26.8 | 10.0-10.5 against 11.3 | the same; the replay's echo is about 1 ms shorter |
| 4 printing against 0 | desk-1b..3 / desk-idle-1 | 19.6-24.4 against 23.3 / 26.9 | 9.5 | no better with the workers quiet |
| 15,000 lines against 500 | desk-1b..3 / desk-short-1 | 20.2 / 38.4 | 9.9 | the same at p50; the p95 is the stage-a mode, not the session |
| 24 panes against 1 | desk-1b..3 / desk-one-pane-1c | 17.7 / 37.1 | 8.7 | the same at p50; the p95 is the stage-a mode |
| 60 Hz desk against 120 Hz, 9 panes | desk runs / base-1 | 11.3 / 16.9 at 120 Hz | 8.9 | stage e halves with the frame: 6.4 ms p50 at 120 Hz against 11.4-17.1 at 60 Hz |

The pane count, the workers' output and the session length do not move the cost. The display's frame does.

## The daemon core

From the core's test-only probe (`corePerf`) and the run's tmux server (`forwardedBytes`), over each drive:

| | Typing | Scrolling |
|---|---|---|
| Core CPU, % of one core | 3.6-5.0 | 4.2-5.5 (2.4 in the replay) |
| Event loop busy | 3.1-4.6% | 3.6-4.6% (2.4% in the replay) |
| Loop delay p50 | 10.5-11.1 ms | 10.5-11.2 ms |
| Loop delay p99 | 11.5-12.8 ms | 11.6-12.6 ms |
| Loop delay max | 12.0-16.7 ms | 15.1-33.5 ms, and 84.1 ms once (the replay, above) |
| PTY output tmux read, visible tab | 13.4-17.4 kB/s with 4 printing; 2.0-2.6 idle or one pane; 12.0 replay | 98-112 kB/s; 11.0 replay |
| PTY output tmux read, hidden tabs | 0 | 0 |

- **The loop delay is sampled every 10 ms**, so about 10 ms is an idle loop: a p99 of 11.5-12.8 ms with 3-5% busy is
  mostly the probe's resolution, not a wait.
- **Hidden tabs printed nothing** because the rig's hidden panes sit at a prompt; the 4 printing panes are in the
  visible tab.
- `base-1` predates the probe and has no core numbers.

The core's one Node thread keeps up with ample room. Its numbers are the same with the measure off.

## The measure's own cost

The OFF build is `main` without the measure; the ON build is `main` plus the measure only.

| | ON, desk 30/s (desk-1b..3) | OFF (desk-off-1, desk-off-2c) |
|---|---|---|
| Key to raster p50 / p95, per run | 19.6-24.4 / 24.1-28.8 | 26.0 / 31.1 and 24.3 / 28.4 |
| Scroll p99, per run | 10.0-10.5 | 10.1 and 9.5 |
| App CPU typing / scroll | 36.4-40.1 / 29.8-32.7% | 40.4, 40.1 / 32.2, 29.4% |
| Core CPU typing / scroll | 4.0-4.5 / 5.1-5.5% | 4.9, 4.3 / 4.9, 5.2% |

No visible cost. The OFF runs are not faster: their stage a was 3.0-5.1 ms p50 against 0.4-1.0 in the ON runs, and the
measure starts timing only once the key reaches the terminal, so that is run-to-run variance. With the 30/s phase lock, this comparison cannot see a
cost under about 5 ms p50; CPU agrees within about 3 points.

## What each drive excludes

- **`--drive native`** (every run here) posts AppKit key and scroll events to the fixture's own queue. It includes
  AppKit's queue, Flutter's macOS embedder, the framework, the daemon, tmux and Claude Code, up to raster end. It
  excludes the keyboard's scan and the OS's key routing before the app's queue, and the display's presentation and
  scan-out after raster.
- **Remote panes** were not measured: every pane in the rig is local. Of the reporter's 12 visible panes, 8, 3 and 1
  sit on 3 machines, probably 8 local and 4 remote. The user scoped remote panes out (issuecomment-7607463945), so the
  rig's all-local 12 is this item's target, not a lower bound on it. Only for those 4 remote panes is it a lower bound on
  what the reporter sees, since no relay or P2P transport was in the path.
- `--drive flutter` was not used.

## Failed, refused and interrupted runs

| Run | Result | Rig | Why |
|---|---|---|---|
| desk-1 | interrupted | `fd1d5e9984` | stopped by the tester in its first seconds; clean-up clean; no file |
| desk-one-pane-1 | failed | `fd1d5e9984` | rig bug: a bare `tmux -S` for a one-pane tab; fixed in `d1506e24d7`, rerun as `desk-one-pane-1c` |
| desk-off-2 | failed | `fd1d5e9984` | the screen locked mid-run (screen saver after 1,200 s; posted events are not user activity), so the fixture window lost focus: `PlatformException(inactive)` |
| desk-rate27-1 | refused | `fd1d5e9984` | preflight: screen locked; rerun as `desk-rate27-1b` |
| desk-one-pane-1b | refused | `d1506e24d7` | preflight: screen locked |
| desk-off-2b | failed | `d1506e24d7` | rig race: `app-ready.json` read before it was whole; fixed in `77d39be264`, rerun as `desk-off-2c` |

Every other run passed: `base-1` on rig `ac3283d03f`; `desk-1b`, `-2`, `-3`, `desk-replay-1`, `desk-idle-1`,
`desk-short-1`, `desk-off-1` on `fd1d5e9984`; `desk-rate27-1b`, `desk-one-pane-1c` on `d1506e24d7`; `desk-off-2c` on
`77d39be264`. The reruns after a lock ran under a `caffeinate -u` assertion.

## Where the numbers place the cost

On this machine, Harness's local path is not where the lag is. Of the 18 ms from key to raster, about 8 ms is the wait
for the next 60 Hz frame, which any terminal on that display pays, and 2.5 ms is Claude Code's own answer. Harness's
share is about 6 ms, mostly Flutter's frame pipeline: drawing about 3 ms, the input path 2-3 ms. The daemon core and
tmux add almost nothing, and pane count, output and session length do not move it. One cost is named, not placed: at
one phase of the frame, a key can wait about 13.5 ms on the main thread before Flutter sees it, which costs one extra
frame.

## Reading the numbers on your own Mac

From the release that carries the measure, the Desktop writes one `typing` and one `scroll` summary line per window
(about 30 s of use, or 1,000 keys, or 100 gestures) at DEBUG level under the `terminal` category. The lines hold numbers only: no
terminal text, name, id or path.

- **macOS:** `~/.harness/logs/app-YYYYMMDD.log`.
- **Windows:** `%USERPROFILE%\.harness\logs\app-YYYYMMDD.log`.
- **Linux:** `~/.harness/logs` while Harness still lives in `~/.harness`; after the move to the XDG folders,
  `$XDG_STATE_HOME/harness/logs` (by default `~/.local/state/harness/logs`).

A line looks like `[2026-12-11 09:30:00] DEBUG terminal typing keys=300 unmatched=0 send_p50_us=…`. The last 20, right
after a laggy moment (the Desktop writes DEBUG lines in batches, so give it a few seconds):

```sh
grep -hE ' DEBUG terminal (typing|scroll) ' ~/.harness/logs/app-*.log | tail -20
```

On Windows, in PowerShell:

```powershell
Select-String -Path "$env:USERPROFILE\.harness\logs\app-*.log" -Pattern ' DEBUG terminal (typing|scroll) ' | Select-Object -Last 20 | ForEach-Object Line
```

`typing` fields (times in µs, each as `_p50_us`, `_p95_us`, `_max_us`):
- `keys`: keys echoed on screen in the window.
- `unmatched`: keys whose echo or frame never came (given up after 1 s).
- `send`: key accepted to the input frame carrying it sent.
- `echo`: input sent to the first output received on that terminal (the daemon, tmux and the agent).
- `write`: output received to written into the terminal.
- `raster`: written to the end of the first frame drawn after it (frame wait plus drawing).
- `total`: send + echo + write + raster, per key.

`scroll` fields:
- `gestures`: wheel or trackpad gestures over a pane in the window.
- `frames`: frames drawn during them.
- `over_8ms`, `over_16ms`: frames whose build or raster alone took longer than one 120 Hz or 60 Hz frame.
- `frame_p50_us` … `frame_max_us`: frame time, vsync to raster end.
- `build_p95_us`, `raster_p95_us`: the UI thread's build and the raster thread's draw, p95.

A slow `echo` points at the agent, tmux or the daemon (and the network for a remote pane); a slow `raster` or many
`over_` frames point at the Desktop's drawing; a slow `send` points at the Desktop's input path.
