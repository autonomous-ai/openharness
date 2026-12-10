# Terminal lag with 9 panes, PR 1: the measure, the rig's interaction scenario, the baseline (#5138) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Desktop a `terminal` measure (typing stages and scroll frames, numbers only, in the app log) and give the
connected native benchmark a 9-pane interaction scenario that reads it, so Builder34's MacBook Pro baseline places the
lag between Harness and Claude Code.

**Architecture:** One collector in `desktop/lib/measurement/terminal_measure.dart`, fed by four hooks in
`TerminalSession` (key, input frame sent, output received, output written), one pointer `Listener` in `TerminalPanel`
and Flutter's `FrameTiming`. It writes a `typing` and a `scroll` summary line per window. The rig (macOS only, test-only)
drives native key and scroll events into a Release fixture, runs real Claude Code in pane 1 on a synthetic session,
reads those lines plus the daemon's `TYPING_TRACE`, and adds the stages only it can see (native post to Flutter key,
Claude Code's own PTY time).

**Tech Stack:** Dart/Flutter (product measure, fixture entry), Swift/AppKit (native input in the copied host), Python 3
stdlib (runner, results, Claude Code PTY driver), Node (deterministic workers, private stack).

**Spec:** `docs/plans/2026-12-10-terminal-lag-design.md`

## Global Constraints

- PR 1 is "the measure, the rig and the baseline note". No fix is built. One cause, one PR later (PM).
- Never touch `cli/src/core/` or any file listed in `cli/src/architecture.coreFiles.txt`. The stack only sets the existing `TYPING_TRACE` env flag.
- Never touch the installed Harness.app, port 18473, `~/.harness`, `~/.claude`, `~/.codex` or the real tmux server. Every run lives in a new `/private/tmp/harness-connected-NAME` (or `/private/tmp/harness-claude-pty-NAME`) root.
- No setting or switch for the user. The splits are rig options.
- Measure lines: category `terminal`, a fixed vocabulary, integers only, never content, names, ids or paths; nothing in the measure can throw into the code it observes; built like `desktop/lib/measurement/speed_marks.dart`.
- Summary lines once per window, never per key. Every list the measure or the rig holds is bounded.
- The rig stays test-only: product code imports nothing from `desktop/tool/`. `tool/native_benchmark/connected_main.dart` uses no API this PR adds to `desktop/lib/`, so the same fixture builds on `main` for the measure's cost run.
- Result files carry no terminal content (no pane tails, no Claude Code screen text).
- Rig values from the spec: 9 panes in one visible tab (`--per-tab 9`); pane 1 real Claude Code on ~15,000 transcript lines, Enter never pressed; panes 2-5 idle with a prompt; panes 6-9 a spinner and status at 10 Hz plus 200 lines every 5 s; 20 warmup keys then 300 keys at 30 per second; trackpad fling 2 s up then down, x10; a mouse-wheel run in line steps; frame budgets 8.3 ms (120 Hz) and 16.7 ms; 3 repetitions in alternating order, every run kept, load recorded not waited for.
- Who runs what: the Mac Studio has Command Line Tools `swiftc`, Python 3, tmux at `~/.local/bin/tmux`, `claude` 2.1.341 and a pinned node at `/Users/macken/harnesses/node-v24.22.2-darwin-arm64/bin/node` (pass it as `HARNESS_BENCH_NODE`; never use the one under `~/.harness`). It has no Flutter or Xcode. Every `flutter test` and every app build runs on Builder34's MacBook Pro or in PR CI (`desktop-tests`).
- Platforms: the measure is cross-platform Dart. Windows and Linux get the same `terminal` lines in their app logs (Flutter reports `FrameTiming` on every desktop embedder) and the same tests in `desktop-tests` and `windows-desktop.yml`. The rig and the numbers are macOS only.

## Review Focus

1. **Pane 1 is not quiet** (a Claude Code notice, update banner or blinking redraw): "first output after the send" then matches unrelated output and stage c shrinks. The rig checks 2 s of silence on pane 1 before driving and fails by name. Test: Task 9 `test_a_pane_that_prints_before_typing_fails_the_run`.
2. **A locked or sleeping console draws no frames:** stage e and the scroll frames come back empty while b-d look fine. The rig fails by name when the framework drew no frames during a drive or fewer than 95% of matched keys reached a raster. Test: Task 4 `test_typing_with_too_few_rasters_is_rejected`, Task 9 `test_a_drive_that_drew_no_frames_fails_the_run`.
3. **A keyframe arrives while keys are in flight** (open, resize, resync): those keys must count as unmatched, not as echoed by a 40 ms keyframe. Test: Task 2 `a keyframe drops keys in flight as unmatched`.
4. **A paste or a mouse report through `_onTerminalOutput`** counted as typed keys. Test: Task 2 `a paste and a mouse report are not keys`.
5. **Personal content in a committed fixture or a result file** (the run root path, the user name, the Claude Code session id). Tests: Task 7 `test_recorded_fixture_has_no_paths_names_or_ids`, Task 9 `test_the_result_holds_no_terminal_text`.

---

## Decisions this plan makes (the spec delegated them)

- **Matching a key to its echo.** A key is the bytes of one `_onTerminalOutput` call (not a paste, not a mouse report). Keys ride the input frame that carries their bytes. Every input frame already sent on a session is answered by the **first `output` frame received on that session after its send**. Limits, stated in the README and the note: unrelated output on the typed pane right after a send makes stage c too short (hence the quiet check, and pane 1 is the only typed pane); stage c is the first answer, not the end of the agent's redraw; keys coalesced into one frame share stages c-e; a `sync` frame answers nothing; a `keyframe` drops keys in flight as unmatched; a key unanswered after 1 s, or still awaiting its raster when the window closes, is unmatched.
- **Stage boundaries** (product): key = `_onTerminalOutput` accepted the bytes; sent = the call to `sendBinary` for the frame carrying them (`sendStartedAt`); received = `handleBinary` reached the output branch for the answering frame; written = `_writeBytes` returned; raster = `FrameTiming.rasterFinishWallTime` of the first frame built after the write, joined by frame number (`PlatformDispatcher.instance.frameData.frameNumber` in a post-frame callback, as `tool/native_benchmark/flutter_driver.dart` does). total = (written - key) + raster, per key.
- **Stage a** (rig only) = the Swift host's post wall time to the fixture's `HardwareKeyboard` key-down wall time, joined by order.
- **A scroll gesture** opens on a wheel signal or trackpad pan-zoom over a terminal pane, stays open while such input or a scroll-offset change of that pane comes within 250 ms, and owns every frame whose raster finished from its start until 250 ms after its last activity. A frame is over budget when its build or its raster exceeds the budget (DevTools' rule); frame time is `FrameTiming.totalSpan`.
- **Window.** A window closes at the first sample 30 s after it opened, at 1,000 keys or 100 gestures, when the app is hidden (`AppLifecycleListener.onHide`), or on `flush()`. No timer: an idle app does no measure work. The rig hides the app after its drives to collect the lines.
- **Line format** (category `terminal`, DEBUG, through the log's batched path, microseconds):
  - `typing keys=N unmatched=U send_p50_us= send_p95_us= send_max_us= echo_… write_… raster_… total_…` (stage fields only when N > 0)
  - `scroll gestures=G frames=F over_8ms= over_16ms= frame_p50_us= frame_p95_us= frame_p99_us= frame_max_us= build_p95_us= raster_p95_us=`
  - Percentiles are nearest-rank, as `tool/native_benchmark/summarize_results.py`.
- **Native input lives in the connected host.** `NativeBenchmark.swift`'s `key` method only exists in the `FLUTTER_TEST=1` fixtures, which connected mode refuses. The printable-key and scroll methods go into `ConnectedResourceHost.swift`, with the event building in a new AppKit-only `ConnectedInput.swift` that `swiftc` can check alone. `NativeBenchmark.swift` is unchanged.
- **Screen-free drive** (`--drive flutter`): keys through `TextInput.updateEditingValue` (the `core_driver.dart` `_insert` boundary), scrolls through `GestureBinding.instance.handlePointerEvent`. It excludes AppKit delivery, so it has no stage a.
- **Claude Code's share** comes from a raw PTY (no terminal): key in to first byte out, and to the redraw's end = the last byte before 25 ms of quiet or before the next key (a key cut short by the next one is counted as `truncated`). The Terminal.app yardstick is that first-byte time plus one 8.3 ms frame.
- **Key stream:** lowercase letters and spaces, first a letter, seeded; no `/ ? ! # @` that Claude Code treats as commands at an empty prompt.

## The planner's questions, settled by the builder

1. **Locked screen.** The rig runs only with the MacBook unlocked, in the window the user gives (#5138,
   issuecomment-7591255664). A locked run fails by name and nothing from it is used.
2. **Split 3** (throttled against all unthrottled) is dropped. It would need a switch in product code. Splits 1 (1 pane
   against 9) and 2 (workers idle against printing) already show what the unfocused panes cost.
3. **The on-screen ScreenCaptureKit probe** stays out of PR 1, as the leader answered. The yardstick is Terminal.app,
   with Claude Code's raw-PTY time plus one frame.
4. **"About 15,000 transcript lines"** means rendered lines.
   - Claude Code 2.1.341 draws them in the alternate screen (Task 7), so xterm's scrollback stays empty for pane 1.
   - Scrolling pane 1 sends wheel reports that Claude Code answers with a redraw. The scroll scenario also records
     those redraw bytes.
5. **The replay fixture** is recorded on the Mac Studio. Its `claude` 2.1.341 is the same version as on Builder34's
   MacBook.
6. **Flutter tests (Tasks 1-3 and 8)** cannot run on the Mac Studio, which has no Flutter and gets none. Each task's red
   run and green run are done by Builder34 from the task's commit, with `flutter test <files>` and `flutter analyze`, and
   posted back before the task lands. PR CI is the final check.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `desktop/lib/measurement/terminal_measure.dart` | create | Collector, `TypingProbe`, `TypingBatch`, windows, lines, the app's `terminalMeasure` |
| `desktop/lib/terminal/terminal_session.dart` | modify | `measure` parameter and getter; four typing hooks; reset on keyframe/dispose/transport loss |
| `desktop/lib/widgets/terminal_panel.dart` | modify | Pointer `Listener` around the terminal view; `scrollMoved` in `_onScrollChanged` |
| `desktop/test/terminal_measure_test.dart` | create | Collector unit tests and the golden lines |
| `desktop/test/terminal_session_measure_test.dart` | create | Hook tests through a real `TerminalSession` |
| `desktop/test/terminal_panel_measure_test.dart` | create | A person types and scrolls a pane; lines come out |
| `desktop/tool/native_benchmark/fixtures/terminal_measure_lines.txt` | create | The two golden lines both languages read |
| `desktop/tool/native_benchmark/interaction_results.py` + `test_interaction_results.py` | create | Parse `terminal` lines and `TYPING_TRACE`; joins for stage a, key-to-raster and scroll frames; pooling and the note's tables |
| `desktop/tool/native_benchmark/ConnectedInput.swift` + `connected_input_check.swift` + `test_connected_input.py` | create | Key and scroll event building, checked with CLT `swiftc` |
| `desktop/tool/native_benchmark/ConnectedResourceHost.swift`, `prepare.py` | modify | `key` and `scroll` methods; append `ConnectedInput.swift` in connected mode |
| `desktop/tool/native_benchmark/connected_worker.mjs`, `claude_replay_worker.mjs`, `test_connected_workers.py` | modify/create | `prompt` and `agent` modes; the Claude-like replay pane |
| `desktop/tool/native_benchmark/claude_session.py`, `claude_pty.py`, `test_claude_pty.py` | create | Synthetic session and config preset; raw-PTY measure and record |
| `desktop/tool/native_benchmark/fixtures/claude_keystroke_redraw.json` | create | Recorded per-key redraw bytes, no personal content |
| `desktop/tool/native_benchmark/connected_main.dart` | modify | Interaction operations: watch, type, scroll, take, geometry; richer frame records |
| `desktop/tool/native_benchmark/connected_stack.mjs`, `connected_run.py`, `connected_interaction.py`, `test_connected_interaction.py` | modify/create | `--typing-trace`; shared owned-fixture start/cleanup; the scenario |
| `desktop/tool/native_benchmark/README.md` | modify | "Typing and scrolling in a 9-pane tab" section with exact tester steps |
| `docs/performance/2026-12-10-terminal-lag-9-panes.md` + `.json` | create | The baseline note |

---

### Task 1: The typing collector and its lines (effort: high)

**Runs on:** tests are Flutter: Builder34's MacBook or PR CI.

**Files:**
- Create: `desktop/lib/measurement/terminal_measure.dart`
- Create: `desktop/tool/native_benchmark/fixtures/terminal_measure_lines.txt` (line 1 typing, line 2 scroll; Task 3 adds line 2)
- Test: `desktop/test/terminal_measure_test.dart`

**Interfaces:**
- Produces:
  - `class TerminalMeasure({void Function(String line)? sink, AppLog Function()? log, int Function()? monotonicMicros, int Function()? wallMicros, void Function(void Function(int frameNumber) built)? afterNextFrame, void Function(TerminalMeasure measure)? attach})`
    - defaults: `appLog`, a `Stopwatch`, `DateTime.now().microsecondsSinceEpoch`, `SchedulerBinding.instance.addPostFrameCallback` reading `PlatformDispatcher.instance.frameData.frameNumber` (never `scheduleFrame`), and an `attach` that registers `SchedulerBinding.instance.addTimingsCallback(frameTimings)` and `AppLifecycleListener(onHide: flush)` once, on the first sample.
    - `static const window = Duration(seconds: 30)`, `windowMostKeys = 1000`, `windowMostGestures = 100`, `echoGiveUp = Duration(seconds: 1)`, `pendingMost = 256`.
    - `TypingProbe typing()`, `void frameTimings(List<FrameTiming> timings)`, `void flush()`.
  - `class TypingProbe { void key(); TypingBatch? framed(); void received(); void written(); void reset(); }`
  - `class TypingBatch { void sent(); }`
  - `final TerminalMeasure terminalMeasure = TerminalMeasure();`

- [ ] **Step 1: Write the failing tests** in `desktop/test/terminal_measure_test.dart`, with injected clocks (`wall = mono + 1000000000`), `afterNextFrame: (built) => built(7)` and fake `FrameTiming(..., frameNumber: 7, rasterFinishWallTime: …)`:
  - `two echoed keys and one unanswered give the golden typing line`: key A key@0, framed+sent@1000, received@5000, written@5500, frame 7 raster wall 1000012000; key B key@20000, sent@20200, received@30200, written@30400, frame 8 raster wall 1000040000; key C key@50000 sent@50100 never answered; `flush()` at 1100000. Expect exactly
    `typing keys=2 unmatched=1 send_p50_us=200 send_p95_us=1000 send_max_us=1000 echo_p50_us=4000 echo_p95_us=10000 echo_max_us=10000 write_p50_us=200 write_p95_us=500 write_max_us=500 raster_p50_us=6500 raster_p95_us=9600 raster_max_us=9600 total_p50_us=12000 total_p95_us=20000 total_max_us=20000`
    and that it equals line 1 of `tool/native_benchmark/fixtures/terminal_measure_lines.txt`.
  - `an output frame answers every frame sent before it, not one sent after`.
  - `keys coalesced in one frame share echo, write and raster`.
  - `a key unanswered after one second is unmatched at the next call`.
  - `the window closes at thirty seconds, at a thousand keys, and on flush; an empty window writes nothing`.
  - `a line carries only the fixed vocabulary` (regex `^typing( [a-z0-9_]+=\d+)+$`).
  - `a sink that throws, a frame number of -1 and a raster before the write never reach the caller` (the last two give unmatched, no negative sample).
  - `pending keys and frame joins stay within pendingMost`.
  - `attach runs once, on the first key`.

- [ ] **Step 2: Run them to see them fail**
  Run: `cd desktop && flutter test --no-pub --concurrency=2 --timeout=60s test/terminal_measure_test.dart`
  Expected: FAIL, `terminal_measure.dart` not found.

- [ ] **Step 3: Implement `terminal_measure.dart`** (typing part) to the interfaces above, with `_write` copied from `SpeedMarks._write` minus the held lines (a `NoopAppLog` drops the line). One pending post-frame request at a time for all keys written since the last one.

- [ ] **Step 4: Write line 1 of the golden file** and run the tests. Expected: PASS.

- [ ] **Step 5: Commit** `feat(desktop): terminal measure, typing stages (#5138)`.

---

### Task 2: Typing hooks in `TerminalSession` (effort: high)

**Runs on:** Flutter tests: MacBook or PR CI.

**Files:**
- Modify: `desktop/lib/terminal/terminal_session.dart` (constructor near :282; `handleBinary` :935-1030; `_onTerminalOutput` :1500; `_flushInput` :1540-1590; dispose and `transportLost`)
- Test: `desktop/test/terminal_session_measure_test.dart`

**Interfaces:**
- Consumes: Task 1's `TerminalMeasure`, `TypingProbe`, `TypingBatch`.
- Produces: `TerminalSession({…, TerminalMeasure? measure})` and getter `TerminalMeasure get measure` (Task 3 reads it).

- [ ] **Step 1: Write the failing tests**, building the session as `test/terminal_session_test.dart` does, with `measure: TerminalMeasure(sink: lines.add, attach: (_) {}, afterNextFrame: (built) => built(1), …)`, an opened stream (keyframe), and `session.terminal.textInput('a')`:
  - `a typed key, its sent frame and its output give one typing sample` (feed `FrameTiming(frameNumber: 1)`, `flush`, expect `typing keys=1 unmatched=0 …`).
  - `a keyframe drops keys in flight as unmatched` → `typing keys=0 unmatched=1`.
  - `a sync frame answers nothing`.
  - `a paste and a mouse report are not keys` (`'\x1b[200~x\x1b[201~'`, `'\x1b[<0;1;1M'`, `'\x1b[M !!'`) → no typing line.
  - `a key typed while the frame before it is still being sent rides the next frame` (hold `sendBinary` on a `Completer`).
  - `disposing the session with keys in flight counts them unmatched and does not throw`.

- [ ] **Step 2: Run to fail**: `flutter test --no-pub --concurrency=2 --timeout=60s test/terminal_session_measure_test.dart`. Expected: FAIL, no `measure` parameter.

- [ ] **Step 3: Wire the hooks**: `_typing = _measure.typing()`; `_typing.key()` after the `acceptsInput` guard in `_onTerminalOutput` unless the data starts with or contains `\x1b[200~`, or starts with `\x1b[<` or `\x1b[M`; `final batch = _typing.framed()` where `_flushInput` snapshots `_inputBytes`, `batch?.sent()` at `sendStartedAt`; `_typing.received()` before `_writeBytes` in the output branch and `_typing.written()` after it succeeds; `_typing.reset()` in the keyframe branch, `transportLost`, and `dispose`.

- [ ] **Step 4: Run** the new test and `test/terminal_session_test.dart`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(desktop): time each echoed key in the terminal session (#5138)`.

---

### Task 3: Scroll gestures, the panel hook and the person test (effort: high)

**Runs on:** Flutter tests: MacBook or PR CI.

**Files:**
- Modify: `desktop/lib/measurement/terminal_measure.dart` (scroll part)
- Modify: `desktop/lib/widgets/terminal_panel.dart` (`Listener` around the terminal view; `_onScrollChanged` :2345)
- Modify: `desktop/tool/native_benchmark/fixtures/terminal_measure_lines.txt` (line 2)
- Test: `desktop/test/terminal_measure_test.dart`, `desktop/test/terminal_panel_measure_test.dart`

**Interfaces:**
- Produces: `TerminalMeasure.scrollInput()`, `TerminalMeasure.scrollMoved()`, `static const gestureQuiet = Duration(milliseconds: 250)`.

- [ ] **Step 1: Write the failing tests.**
  - In `terminal_measure_test.dart`, `one gesture over three frames gives the golden scroll line`: `scrollInput` at wall 2000000000; frames finishing at +10000 (build 4000, raster 3000, total 9000), +20000 (build 9000, raster 2000, total 12000), +30000 (build 3000, raster 18000, total 22000); a frame at last activity + 300 ms closes it uncounted; `flush`. Expect exactly
    `scroll gestures=1 frames=3 over_8ms=2 over_16ms=1 frame_p50_us=12000 frame_p95_us=22000 frame_p99_us=22000 frame_max_us=22000 build_p95_us=9000 raster_p95_us=18000`
    and equality with line 2 of the golden file.
  - `scroll moves within 250 ms keep the gesture open; a move with no gesture opens none` (follow-tail output must not count as scrolling).
  - `hiding the app flushes both windows` (call the `onHide` the injected `attach` captured).
  - In `terminal_panel_measure_test.dart`, as a person: pump a `TerminalPanel` over a session with 200 lines of output (as `terminal_panel_focus_test.dart` builds one), tap the pane, type `a` through the test text input, deliver an output frame, then `tester.timedDragFrom(center, const Offset(0, 300), const Duration(milliseconds: 300), kind: PointerDeviceKind.trackpad)` and a `PointerScrollEvent`; feed timings, `flush`; expect one `typing keys=1` line and one `scroll gestures=2` line.

- [ ] **Step 2: Run to fail**: `flutter test --no-pub --concurrency=2 --timeout=60s test/terminal_measure_test.dart test/terminal_panel_measure_test.dart`. Expected: FAIL.

- [ ] **Step 3: Implement** the gesture rule from "Decisions"; in `terminal_panel.dart` wrap the terminal view in `Listener(onPointerSignal: (e) { if (e is PointerScrollEvent) widget.session.measure.scrollInput(); }, onPointerPanZoomStart: …, onPointerPanZoomUpdate: …)` (default hit-test behavior, so nothing else changes), and call `widget.session.measure.scrollMoved()` in `_onScrollChanged`.

- [ ] **Step 4: Run** the two tests plus `test/terminal_panel_focus_test.dart` and `test/terminal_panel_links_test.dart`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(desktop): scroll frames per gesture in the terminal measure (#5138)`.

---

### Task 4: The rig's results module (effort: medium)

**Runs on:** Mac Studio (`python3`).

**Files:**
- Create: `desktop/tool/native_benchmark/interaction_results.py`
- Test: `desktop/tool/native_benchmark/test_interaction_results.py`

**Interfaces:**
- Consumes: the golden file from Tasks 1 and 3; `summarize_results.nearest_rank`.
- Produces:
  - `parse_terminal_lines(lines: Iterable[str]) -> dict` → `{'typing': [dict[str, int]], 'scroll': [dict[str, int]]}` from app-log lines matching `DEBUG terminal (typing|scroll) `.
  - `parse_typing_trace(lines) -> dict` → `{'laneWaitMs': [int], 'firstOutputMs': [int]}` from daemon.log `[typing] lane … waited Nms` and `[typing] stream=… seq=N first output out +Nms after it was written`.
  - `distribution(values: list[int]) -> dict` → `{'count', 'p50', 'p95', 'p99', 'max'}` (nearest rank).
  - `native_stage(posted_wall_us: list[int], handled_wall_us: list[int]) -> list[int]` (stage a, by order; raises on unequal counts).
  - `key_to_raster(key_wall_us, pane_changes: list[tuple[int, int]], frames: list[list[int]]) -> dict` → `{'values': [int], 'unmatched': int}`; a key's raster is the first frame numbered after the first pane-1 change after it.
  - `scroll_frames(frames, windows: list[tuple[int, int]], pane_changes_by_pane: dict[int, list[tuple[int, int]]]) -> dict` → totals p50/p95/p99, `over8`, `over16`, `slowFramePanes: {pane: count}`.
  - `check_typing(summary: dict, typed: int) -> None` raising `RuntimeError('too few keys reached a raster')` below 95%.
  - `pool(runs: list[dict]) -> dict` and `markdown(pooled: dict) -> str` (the note's tables).
  - Frame record columns: `[buildUs, rasterUs, totalUs, frameNumber, rasterFinishWallUs]`.

- [ ] **Step 1: Write the failing tests**: `test_golden_lines_parse_to_their_numbers` (reads the fixture, prefixes `[2026-12-10 10:00:00.000] DEBUG terminal `), `test_other_terminal_lines_are_ignored` (an existing `WARN  terminal input answered late …` line), `test_typing_trace_lines_give_lane_and_first_output`, `test_native_stage_joins_by_order`, `test_key_to_raster_uses_the_first_change_then_the_next_frame`, `test_typing_with_too_few_rasters_is_rejected`, `test_slow_frames_name_the_panes_that_changed_before_them`, `test_pool_keeps_every_run_and_orders_by_label`.

- [ ] **Step 2: Run to fail**: `cd desktop && PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tool/native_benchmark -p 'test_interaction_results.py' -v`. Expected: FAIL, no module.

- [ ] **Step 3: Implement** `interaction_results.py`.

- [ ] **Step 4: Run**. Expected: PASS. Also run `test_connected_frames.py`: still PASS.

- [ ] **Step 5: Commit** `test(desktop): rig results for typing and scrolling (#5138)`.

---

### Task 5: Native key and scroll events in the connected host (effort: high)

**Runs on:** Mac Studio for the `swiftc` check (Command Line Tools); the host methods only on the MacBook build.

**Files:**
- Create: `desktop/tool/native_benchmark/ConnectedInput.swift` (imports only AppKit)
- Create: `desktop/tool/native_benchmark/connected_input_check.swift` (`@main`)
- Create: `desktop/tool/native_benchmark/test_connected_input.py`
- Modify: `desktop/tool/native_benchmark/ConnectedResourceHost.swift`, `desktop/tool/native_benchmark/isolation.py` (new `native_host_code`), `desktop/tool/native_benchmark/prepare.py` (uses it; appends `ConnectedInput.swift` after `ConnectedResourceHost.swift` in `--connected-resource` mode)
- Test: `desktop/tool/native_benchmark/test_isolation.py` (one case)

**Interfaces:**
- Produces (Swift):
  - `enum ConnectedInput { static func keyCode(for: Character) -> UInt16?` (a-z and space only); `static func keyEvents(for: Character, windowNumber: Int, timestamp: TimeInterval) -> [NSEvent]?` (keyDown, keyUp); `struct ScrollStep { phase: CGScrollPhase?; momentum: CGMomentumScrollPhase; delta: Int32; atMs: Int }`; `static func trackpadFling(up: Bool) -> [ScrollStep]` (250 ms of finger pan at 120 Hz: began, changed, ended; then momentum begin, continue, end decaying to 2,000 ms); `static func wheelSteps(up: Bool) -> [ScrollStep]` (40 notches of 3 lines at 20 per second, no phases); `static func scrollEvent(_: ScrollStep, lines: Bool, at screenPoint: CGPoint, windowNumber: Int) -> CGEvent?` (sets both window-under-pointer fields) `}`.
  - Channel `harness/connected_resource_fixture` new methods: `key {character}` → `{queuedWallMicros}` (refuses when the window is not key, as `NativeBenchmark.swift` does); `scroll {kind: "trackpad"|"wheel", up: Bool, x, y}` (logical window point from the top-left; the host flips with the content height and converts to screen) posts the steps on their `atMs` from a main-queue timer through `NSApp.postEvent`, and replies `{postedWallMicros: [first, last]}` after the last.

- [ ] **Step 1: Write the failing check**: `connected_input_check.swift` asserts `keyCode('a') == 0`, `'x' == 7`, `'q' == 12`, `' ' == 49`, `'/' == nil`; two key events of types keyDown, keyUp with the character; the fling's first step `began`, its pan `ended` before the first momentum `begin`, its last momentum `end` at 2,000 ms ± 10, all deltas of one sign; 40 wheel steps without phases. `test_connected_input.py` compiles `ConnectedInput.swift` + the check with `xcrun swiftc` into a temp dir and runs it (skipped off macOS).

- [ ] **Step 2: Run to fail**: `cd desktop && python3 -m unittest discover -s tool/native_benchmark -p 'test_connected_input.py' -v`. Expected: FAIL, compile error.

- [ ] **Step 3: Write the failing host-code test** in `test_isolation.py`: `test_connected_host_appends_the_resource_host_and_its_input_once`, calling a new `isolation.native_host_code(window_code: str, connected: bool, tool: Path) -> str` on a sample `MainFlutterWindow.swift` and expecting both files' text exactly once and the install line before `super.awakeFromNib()`. (`prepare.py` parses arguments at import, so the transform moves into `isolation.py`, which the tests already import; `prepare.py` calls it.)

- [ ] **Step 4: Implement** `ConnectedInput.swift`, the two host methods and `native_host_code`, with `prepare.py` using it for both modes.

- [ ] **Step 5: Run** `test_connected_input.py` and `test_isolation.py`. Expected: PASS.

- [ ] **Step 5b: The benchmark copy registers no URL scheme** (Builder34's finding). This is a failing case in
  `test_isolation.py`: the copied `Info.plist` holds no `CFBundleURLTypes`. `prepare.py` then removes them from the
  copy, so `harness://` links keep opening the installed app.

- [ ] **Step 6: Commit** `test(desktop): native key and scroll events for the connected rig (#5138)`.

---

### Task 6: Worker modes and the Claude-like replay pane (effort: medium)

**Runs on:** Mac Studio (`HARNESS_BENCH_NODE` pinned node, Python `pty`).

**Files:**
- Modify: `desktop/tool/native_benchmark/connected_worker.mjs`
- Create: `desktop/tool/native_benchmark/claude_replay_worker.mjs`
- Test: `desktop/tool/native_benchmark/test_connected_workers.py`

**Interfaces:**
- Produces:
  - `connected_worker.mjs` modes add `prompt` (writes `\r\n$ ` once on entry, echoes input) and `agent` (a spinner and status line redrawn at 10 Hz with cursor save/restore on the bottom two rows, plus 200 numbered lines every 5 s); state adds `bursts`. Existing modes and their bytes are unchanged.
  - `claude_replay_worker.mjs INDEX FIXTURE SESSION_LINES`: same root, HOME and TTY assertions and the same control socket as `connected_worker.mjs`; writes `SESSION_LINES` seeded transcript lines, then key 0's chunks, then `RESOURCE INDEX READY`; on each stdin chunk writes the chunks of recorded key `i mod K` at once; state `{pid, index, keys, bytes}`.
  - Fixture format (Task 7 writes it): `{"schema": 1, "claudeVersion": str, "cols": int, "rows": int, "keys": [{"chunks": [base64]}]}`.

- [ ] **Step 1: Write the failing tests** (each spawns the worker in `pty.openpty()` under a fresh `/private/tmp/harness-connected-workers-UUID` root with `HOME=root/home`, reads with deadlines, no fixed sleeps): `test_prompt_mode_shows_a_prompt_and_echoes`, `test_agent_mode_redraws_at_ten_hertz_and_bursts_two_hundred_lines` (≥ 45 spinner ticks and exactly 1 burst of 200 lines in 5.5 s), `test_existing_modes_write_the_same_bytes`, `test_replay_writes_the_recorded_redraw_for_each_key` (a two-key test fixture in the test).

- [ ] **Step 2: Run to fail**: `cd desktop && HARNESS_BENCH_NODE=/Users/macken/harnesses/node-v24.22.2-darwin-arm64/bin/node python3 -m unittest discover -s tool/native_benchmark -p 'test_connected_workers.py' -v`. Expected: FAIL.

- [ ] **Step 3: Implement** both workers.

- [ ] **Step 4: Run**. Expected: PASS.

- [ ] **Step 5: Commit** `test(desktop): agent-like and Claude-like panes for the rig (#5138)`.

---

### Task 7: Real Claude Code on a synthetic session, in a raw PTY, and the recorded redraw (effort: high)

**Runs on:** Mac Studio (installed `claude` on PATH; nothing outside the new root is written).

**Files:**
- Create: `desktop/tool/native_benchmark/claude_session.py`, `desktop/tool/native_benchmark/claude_pty.py`
- Create: `desktop/tool/native_benchmark/fixtures/claude_keystroke_redraw.json` (by running `claude_pty.py record`)
- Test: `desktop/tool/native_benchmark/test_claude_pty.py`

**Interfaces:**
- Produces:
  - `claude_session.py`: `DUMMY_API_KEY: str` (an obviously fake `sk-ant-…` value); `session_slug(cwd: Path) -> str` (every non-alphanumeric character to `-`); `write_session(config_dir: Path, cwd: Path, *, lines: int, seed: int, version: str) -> str` (writes `projects/<slug>/<uuid>.jsonl`, a `parentUuid` chain of user and assistant text messages from a fixed word list whose rendered text totals `lines` lines, the last assistant text ending `SEED END <seed>`; returns the session id derived from the seed); `preset_config(config_dir: Path, cwd: Path, api_key: str) -> None` (writes `.claude.json` with onboarding done, the cwd's trust accepted and the key's last 20 characters approved); `claude_env(root: Path) -> dict[str, str]` (`HOME`, `CLAUDE_CONFIG_DIR=root/home/.claude`, `TMPDIR=root/t`, `ANTHROPIC_API_KEY`, `DISABLE_AUTOUPDATER=1`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `TERM=xterm-256color`); `key_stream(count: int, seed: int) -> str`.
  - `claude_pty.py`: `isolation_policy(root: Path) -> str` (the same rules `connected_stack.mjs` writes to `isolation.sb`); `class ClaudePty` with `start(claude: Path, root: Path, *, cols: int, rows: int, session_lines: int, seed: int) -> ClaudePty`, `wait_ready(timeout: float = 30) -> None` (raises `RuntimeError` naming an onboarding, trust or API-key screen when its text appears; ready = `SEED END` seen, then 1 s quiet), `type_keys(text: str, rate: float = 30) -> list[dict]` (per key `firstByteUs`, `redrawEndUs`, `truncated`, and with `record=True` the chunks), `close()`; CLI `measure --claude --root --cols --rows --session-lines --out` (JSON: version, distributions, truncated count) and `record --claude --root --out` (keys 21-60 after 20 warmups; every occurrence of the root path, the session id and the user's home replaced by fixed placeholders before writing).
  - The new root must be `/private/tmp/harness-claude-pty-NAME` and new; claude runs under `sandbox-exec` with `isolation_policy`.

- [ ] **Step 1: Write the failing tests**: `test_a_seeded_session_is_deterministic_and_about_the_asked_length`, `test_every_session_line_is_json_with_a_parent_chain`, `test_the_preset_trusts_only_the_run_folder`, `test_the_policy_refuses_writes_outside_the_root_and_non_loopback_network` (runs `sandbox-exec -f policy /usr/bin/touch /private/tmp/outside-UUID` and a `curl` to `1.1.1.1:80`, both refused), `test_key_stream_is_letters_and_spaces_starting_with_a_letter`, and darwin-only with `claude` on PATH: `test_claude_resumes_the_session_without_a_prompt_and_echoes_keys` (300-line session, 5 keys, each with a first byte), `test_recorded_fixture_has_no_paths_names_or_ids` (the committed fixture contains none of `/Users/`, `/private/tmp/`, `/home/`, the local user name, `@`, a UUID pattern, and is at most 256 KiB).

- [ ] **Step 2: Run to fail**: `cd desktop && python3 -m unittest discover -s tool/native_benchmark -p 'test_claude_pty.py' -v`. Expected: FAIL.

- [ ] **Step 3: Implement** both modules. If the installed version still shows a screen the preset should have skipped, the ready test names it; fix the preset and say in the commit which keys this version needed.

- [ ] **Step 4: Record the fixture**: `python3 tool/native_benchmark/claude_pty.py record --claude "$(command -v claude)" --root /private/tmp/harness-claude-pty-record-1 --out tool/native_benchmark/fixtures/claude_keystroke_redraw.json`. Read the whole file before committing it.

- [ ] **Step 5: Run** all `test_claude_pty.py` and `test_connected_workers.py` (the replay worker now loads the real fixture). Expected: PASS.

- [ ] **Step 6: Commit** `test(desktop): Claude Code on a synthetic session, raw PTY and recorded redraw (#5138)`.

---

### Task 8: Fixture operations for typing and scrolling (effort: high)

**Runs on:** `flutter analyze` and `test/connected_benchmark_signed_out_test.dart` on the MacBook or in PR CI; the operations themselves in Task 10's runs.

**Files:**
- Modify: `desktop/tool/native_benchmark/connected_main.dart`
- Modify: `desktop/tool/native_benchmark/core_driver.dart` (expose `benchmarkInsert(String text)` beside `_insert`, as `flutter_driver.dart` exposes `benchmarkKey`)

**Interfaces:**
- Consumes: Task 5's host methods; `benchmarkFind`, `benchmarkInsert`.
- Produces (app-control socket, JSON lines; every list capped at 4,096 entries):
  - frame records become `[buildUs, rasterUs, totalUs, frameNumber, rasterFinishWallUs]` (the first three unchanged).
  - `{operation: "geometry", agentId}` → `{left, top, width, height}` of that pane's terminal view, logical window points.
  - `{operation: "watch", agentIds: [...]}` → starts recording, per pane index, `[wallUs, frameNumberBefore]` on each terminal change (re-hooked when the session replaces its terminal on a keyframe) and the wall time of each `HardwareKeyboard` key-down with a character.
  - `{operation: "type", drive: "native"|"flutter", text, rate}` → paces keys at absolute deadlines (no drift), through the host's `key` or `benchmarkInsert`; replies after the last key with `{postedWallUs: [...]}`.
  - `{operation: "scroll", drive, kind, up, agentId}` → the host's `scroll` at the pane's centre, or in `flutter` the same step timings as `PointerPanZoomStart/Update/End` or `PointerScrollEvent` through `GestureBinding.instance.handlePointerEvent`; replies `{windowWallUs: [start, end], offsetMoved: bool}` (from the view's `scrollController`).
  - `{operation: "take"}` → `{keysHandledWallUs, paneChanges: {index: [[wallUs, frame]]}}` and clears.
  - No reference to `terminalMeasure` or anything else this PR adds to `lib/`.

- [ ] **Step 1: Write the failing test**: extend `desktop/test/connected_benchmark_signed_out_test.dart` with `the fixture's frame records carry the frame number and raster wall time`, calling a new top-level `List<int> frameRecord(FrameTiming timing)` in `connected_main.dart` (which `_ResourceBinding._recordTimings` uses) on a `FrameTiming(…, frameNumber: 42, rasterFinishWallTime: 1000)` and expecting `[build, raster, total, 42, 1000]`.

- [ ] **Step 2: Run to fail**: `cd desktop && flutter test --no-pub --timeout=60s test/connected_benchmark_signed_out_test.dart`. Expected: FAIL.

- [ ] **Step 3: Implement** the operations; give `rpc` in `connected_run.py` a `timeout` parameter (default 5) for the drives.

- [ ] **Step 4: Run** the test and `flutter analyze tool/native_benchmark`. Expected: PASS, no issues.

- [ ] **Step 5: Commit** `test(desktop): connected fixture drives keys and scrolls (#5138)`.

---

### Task 9: The interaction scenario (effort: high)

**Runs on:** unit tests on the Mac Studio; `test_connected_stack.py` on the Mac Studio with the pinned node, `~/.local/bin/tmux` (private socket only) and a built `cli/dist/cli.js`; full runs on the MacBook.

**Files:**
- Modify: `desktop/tool/native_benchmark/connected_stack.mjs` (`--typing-trace=1` sets `TYPING_TRACE=true` in the daemon's env)
- Modify: `desktop/tool/native_benchmark/connected_run.py` (extract `owned_fixture(args, result, tooling)` context manager: stack, app launch, identity checks, cleanup and `run.json`; `--scenario resources|interaction`, default `resources`, dispatching to the new module; the resources path unchanged)
- Create: `desktop/tool/native_benchmark/connected_interaction.py`
- Test: `desktop/tool/native_benchmark/test_connected_interaction.py`, `desktop/tool/native_benchmark/test_connected_stack.py` (one case)

**Interfaces:**
- Consumes: Tasks 4-8.
- Produces: `connected_interaction.run_interaction(args) -> None`; `parse_interaction_args(argv) -> Namespace` adding `--pane1 claude|replay` (default `claude`), `--printing 0-8` (default 4), `--session-lines` (default 15000), `--drive native|flutter` (default `native`), `--keys 300`, `--warmups 20`, `--rate 30`, `--flings 10`, `--wheel-runs 10`, `--baseline-without-measure`; validation functions `check_quiet(changes) -> None`, `check_drew(before, after, what) -> None`, `check_measure_lines(parsed, baseline_without_measure) -> None`, `content_free(result: dict) -> dict`.
- Run order: preflight (a locked console refuses `--drive native` with the existing receipt); stack with typing trace; app; panes 2-9 as `prompt` or `agent` workers (`--printing` of them agents); pane 1 as the replay worker, or `exec env … <absolute claude> --resume <id>` with `claude_env`, the session and preset written first; wait for pane 1 ready (`SEED END` in its tail, scrollback ≥ `min(session-lines, 10000)` rows); `watch`; 2 s quiet check; typing drive with process-forest sampling; 1 s settle; flings then wheel runs, each checked `offsetMoved`; `hide` (the measure flushes); read the app log under `root/home/.harness/logs/` until the lines appear (5 s deadline) and `daemon.log`'s typing trace; `take`; status frames; `os.getloadavg()` before and after; claude version from `claude --version`; `run.json` through `content_free`.

- [ ] **Step 1: Write the failing tests**: `test_defaults_are_the_spec_tab` (9 per tab, 4 printing, 15000 lines, 300 keys at 30, 20 warmups), `test_a_pane_that_prints_before_typing_fails_the_run`, `test_a_drive_that_drew_no_frames_fails_the_run`, `test_missing_measure_lines_fail_unless_baseline_without_measure`, `test_native_drive_refuses_a_locked_console_and_flutter_drive_records_it`, `test_the_result_holds_no_terminal_text` (no `tail` keys, no string containing the run root or `SEED`), `test_pane1_command_quotes_the_claude_path_and_env`; in `test_connected_stack.py`: `test_typing_trace_reaches_the_daemon_env_only_when_asked`; the existing `ConnectedRunnerPreflightTests` keep passing.

- [ ] **Step 2: Run to fail**: `cd desktop && python3 -m unittest discover -s tool/native_benchmark -p 'test_connected_interaction.py' -v`. Expected: FAIL.

- [ ] **Step 3: Implement** the extraction, the scenario and the stack flag.

- [ ] **Step 4: Run** `test_connected_interaction.py`, `test_connected_frames.py`, `test_connected_visibility.py`, and `HARNESS_BENCH_NODE=… HARNESS_BENCH_TMUX=$HOME/.local/bin/tmux python3 tool/native_benchmark/test_connected_stack.py`. Expected: PASS.

- [ ] **Step 5: Write the README section** "Typing and scrolling in a 9-pane tab": what each stage and each drive measures and excludes (native: AppKit queue to raster; flutter: framework text-input and pointer dispatch, no stage a, needs drawn frames), the matching rule and its limits, the run matrix below, and the exact commands. Matrix, each 3 repetitions in alternating order: `claude` vs `replay` (9 panes, 4 printing); splits `--per-tab 1 --terminals 1`, `--printing 0`, `--session-lines 500`; `claude_pty.py measure` x3 at pane 1's cols and rows from `run.json`; the measure's cost: `prepare.py --source <main checkout>` with `--baseline-without-measure` against this branch, comparing the rig's key-to-raster, scroll frames and app CPU; one `--per-tab 20 --terminals 20` run for the record.

- [ ] **Step 6: Commit** `test(desktop): the rig's 9-pane typing and scrolling scenario (#5138)`.

---

### Task 10: The baseline note (effort: medium)

**Runs on:** Builder34's MacBook Pro runs the README matrix from this branch in its own worktree and posts the run folders' `run.json` files and the `claude_pty.py` JSON on #5138; the implementer writes the note from them.

**Files:**
- Create: `docs/performance/2026-12-10-terminal-lag-9-panes.md`, `docs/performance/2026-12-10-terminal-lag-9-panes.json`

- [ ] **Step 1: Check the posted runs** with `interaction_results.pool`: every run present, slow and failed ones included; machine, display rate, Flutter, Xcode, claude version, load and drive mode recorded.
- [ ] **Step 2: Write the JSON** (`pool` output) and the note: stage table a-e and total (p50, p95, max) per variant; `TYPING_TRACE` split of stage c; Claude Code's raw-PTY first byte and redraw end; the Terminal.app yardstick (raw first byte + 8.3 ms) and the gap to the typing pass line; the scroll table (p50, p95, p99, frames over 8.3 and 16.7 ms, slow-frame panes); each split; the measure's own cost; what each drive excludes; where the numbers place the cost (no fix proposed beyond naming the cause).
- [ ] **Step 3: Commit** `docs(performance): #5138 baseline, typing and scrolling with 9 panes`.

---

## Self-review notes

- Spec coverage: measure typing (Tasks 1-2), scrolling (3), rig scenario and drives (5, 8, 9), workers and replay (6, 7), Claude's own share and yardstick (7, 10), TYPING_TRACE split (4, 9), splits 1, 2, 4, 5 (9), the measure's cost (9 README, 10), the note (10). Split 3 (throttled vs all unthrottled) has no task: see open question 2. The ScreenCaptureKit on-screen probe has no task: optional per the brief (open question 3).
- PR evidence for review: the red-then-green Flutter tests come from the MacBook or CI, the Python and Swift ones from the Mac Studio; platforms: macOS for the rig, macOS, Windows and Linux for the measure.
