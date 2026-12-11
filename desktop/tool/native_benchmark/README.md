# Native Release interaction benchmark

Start with the [September 22 wrap-up and resume notes](../../../docs/performance/2026-09-22-wrap-up.md)
for the ready PRs, measured improvements, rejected experiments and remaining priorities.

## Connected local workspace resources

The older fixtures below deliberately suppress real connections and several
background services. Their component timings cannot establish total app energy
savings. The connected fixture runs the Release desktop, its full local daemon,
and real tmux terminals with a private home, identity, control port and socket.
The daemon's environment is the CLI's stack helper's
(`cli/src/testing/stackDaemonEnv.ts`): its engine homes are inside the run, a
pane's login shell keeps the stack's PATH rather than the one macOS's
path_helper gives, and stubs keep it off `gh`, `sudo`, the Keychain and the Orca
app, and its open-file scan off files held outside the run. `FLUTTER_TEST` is
absent: local background services and daemon supervision remain active.
Environment installation, sign-in and update acquisition are substituted; the
workspace is signed out. The product never shows a signed-out workspace: its
required sign-in page comes first (`lib/app_shell.dart`). The fixture skips that
page, so the measured screen exists only in the fixture. The injected discovery
uses the externally owned test daemon and disables ownership-triggered restarts.
It does not use real conversations, model accounts or the installed daemon.

On macOS, build the CLI with `node build-bundle.mjs` in `cli/`, then:

```sh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  python3 tool/native_benchmark/prepare.py --flutter /path/to/pinned/flutter \
  --connected-resource
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  python3 tool/native_benchmark/test_process_forest_usage.py
HARNESS_BENCH_NODE=/absolute/path/to/pinned/node \
  HARNESS_BENCH_TMUX=/absolute/path/to/tmux \
  python3 tool/native_benchmark/test_connected_stack.py
python3 tool/native_benchmark/test_connected_frames.py
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
  xcrun swiftc tool/native_benchmark/process_forest_usage.swift \
  -o /private/tmp/harness-process-forest-usage
python3 tool/native_benchmark/connected_run.py \
  --app '/private/tmp/harness-native-benchmark-PRINTED/desktop/build/macos/Build/Products/Release/Harness Benchmark.app' \
  --root /private/tmp/harness-connected-UNUSED_NAME \
  --node /absolute/path/to/pinned/node --tmux /absolute/path/to/tmux \
  --sampler /private/tmp/harness-process-forest-usage \
  --label current --terminals 10 --seconds 30
```

The launcher refuses an existing root or a normal installed app. Its additional
macOS sandbox allows writes only inside that run and terminal devices, and
outbound networking only over loopback or its private Unix sockets. macOS's
setuid `/bin/ps` has a narrow execution exception for read-only discovery.
Keep the desktop unlocked for native runs. Before creating any fixture process,
the launcher checks console lock metadata. A known locked session produces a
sibling `RUN_NAME.preflight.json` rejection receipt without creating the run
directory. This registry field is not a public API contract: unavailable metadata
is recorded as unknown, and never substitutes for the framework/native visibility
checks below. Console account names and identifiers are not retained.
Closing the owning launcher's stdin stops its daemon and its explicitly named
tmux server; `cleanup.json` verifies the private socket has stopped listening.
The app also refuses startup without the matching private-home environment.

Every retained terminal runs a deterministic Node worker with 1,000 seeded
lines. `--per-tab` (1-48, default 4) puts that many panes in each tab; the first
tab is the visible one and the rest live in other tabs. The five
phases are foreground idle with a visible cursor, foreground idle with a hidden
cursor, foreground output, hidden-app idle, and hidden-app output. Active
workers redraw eight rows at 20 Hz. Output must reach every retained terminal,
connections must remain controlling, and actual output counts and skipped ticks
are retained. A focus, visibility or geometry change during a phase rejects it.
Native visibility alone is insufficient: foreground phases require Flutter
`resumed` with frames enabled, and hidden phases require Flutter `hidden` with
frames disabled and no new drawn frames after settling. The fixture records
framework lifecycle transitions/frame counts and native occlusion independently.
Rebuild older fixture apps that lack those observations. A missing or contradictory
lifecycle rejects the run and retains the rejected state and cleanup outcome.
Run `python3 tool/native_benchmark/test_connected_visibility.py` for that guard's
regression checks. An [October 3 diagnostic](../../../docs/performance/2026-10-02-daemon-process-discovery.md#lifecycle-diagnostic-and-stricter-acceptance)
reproduced a null framework lifecycle with continued hidden rendering; older
native-only background checks do not establish normal product background behavior.
This controls terminal traffic, not model behavior, inference or cloud latency.
Each phase also records Flutter's frame timings (`FrameTiming`, at most 20,000
held between reads): the frames drawn during the phase, summarized as p50, p95
and p99 of build, raster and total milliseconds in `run.json` and the phase's
printed line. Flutter reports timings in batches, so a phase's timing window can
shift by up to 1 s. A hidden phase draws none and reports `count: 0`; a foreground
output phase whose framework drawn-frame count stays flat fails the run, whatever
timings arrived, its reason in `run.json` and the last line. For a tab of 9
or 20 live panes, run `--terminals 9 --per-tab 9` or `--terminals 20 --per-tab 20`,
one run at a time.
Use `--background-only` for the two hidden-app phases when foreground focus
cannot be held. Compare it only with the same mode: it starts idle directly,
without the foreground phases' preceding allocation and output history.

`process_forest_usage.swift` samples the app, daemon and tmux process trees at
1 Hz. CPU and wakeup accounting includes kernel-recorded exited children, so
short-lived `ps` and Git helpers count. The process inventory includes zombies:
their CPU remains attributed to them until their parent reaps them and receives
the child counters. The regression calibration deliberately delays reaping;
the earlier `proc_listallpids` inventory dropped that interval and was rejected.
See Apple's [child-accounting implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_exit.c).
Root overlap, root replacement, unstable
membership and regressing counters reject a measurement. Calibration compares
live and reaped child CPU against independent `getrusage` counters. Processes
that escape/reparent out of these trees are outside its boundary. Summed
physical footprints can include shared mappings. Neither this sampler nor the
single-process sampler measures GPU joules, battery discharge, or macOS's
“Using Significant Energy” classification.

On supported macOS kernels the sampler also records per-process instructions,
cycles, performance-core time and kernel-accounted CPU energy through
`RUSAGE_INFO_V6`. These are raw diagnostic counters, not additions to the forest
summary: unlike CPU time, they have no exited-child rollup in this API. Compare
matching PID/birth identities that persist throughout the measured interval.
Older kernels fall back to V4 and omit the V6 fields; zero hardware counters can
also mean unsupported hardware. CPU energy excludes GPU, shared system services
and battery discharge. See Apple's [counter mapping](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/task.c).

Use `prepare.py --source /path/to/baseline/desktop` and `connected_run.py
--bundle /path/to/baseline/cli/dist/cli.js` to compare a second source variant
with the same tooling. The copied build records its source revision, production
patch digest and fixture hashes; the stack records the exact CLI bundle hash.
Finish all builds before recording measurements. Run at least three paired
trials, alternate their order, keep failed runs, and record host contention.
Treat five-second runs as calibration only. Raw phase samples, output counters,
native state, source identities, failures and cleanup results remain in the run
directory. Never extrapolate one workload's CPU improvement to whole-device
energy or unrelated signed-in workloads.

The [October 2 connected comparison](../../../docs/performance/2026-10-02-connected-workspace-resources.md)
records three pairs, the rejected initial accounting experiment, and both the
hidden-cursor idle improvement and higher foreground active-output CPU. It does
not establish overall energy savings.

The [macOS discovery experiment](../../../docs/performance/2026-10-02-daemon-process-discovery.md)
records a cheaper executable-image probe, lower idle daemon CPU in three matched
pairs, inconsistent connected CPU results, and a diagnostic that keeps the same
app and worker processes alive. The daemon result does not establish whole-app
energy savings; native comparisons still require a valid framework lifecycle.

## Typing and scrolling on the reporter's desk

`connected_run.py --scenario interaction` (`connected_interaction.py`) runs the connected fixture and
drives keys and scrolls into pane 1, for #5138. It is macOS only, test-only and needs the same builds as
the resource scenario above.

- **The tabs.** `--tabs` lists each tab's panes, the visible tab first (1-48 a tab, 48 in all); the
  default is one tab of 9. The reporter's desk is `--tabs 12,3,2,2,1,3,1` (7 tabs, 24 panes).
  `--layout` gives the visible tab a layout by its `PanePreset` id, as the layout picker does
  (`AppNotifier.setPreset`); the desk's is `mainAndGrid` (Main left: pane 1 full height on the left, the
  others in a grid on the right). Without it the tab keeps the shape the app picks. The fixture reports
  its tabs and the visible tab's layout once started, and the run fails by name when they differ.

- **Pane 1** is the installed Claude Code (`--pane1 claude`, the default), resuming a synthetic, seeded
  session of `--session-lines` rendered lines (15,000) from `claude_session.py`. It runs with
  `claude_pty.py`'s whole environment: HOME, CLAUDE_CONFIG_DIR and TMPDIR inside the run, a fake API key,
  and nothing else of the person's. The stack's sandbox, which every pane runs under, allows loopback only
  but not the installed daemon's port 18473, and refuses the person's own `~/.harness`, `~/.claude` and
  `~/.claude.json` and the Keychain tool. Enter is never typed.
  Claude Code 2.1.341 draws in the alternate screen and tracks every mouse move, so xterm's scrollback stays
  empty for pane 1, and a scroll over it is a wheel report that Claude Code answers with a redraw.
  `--pane1 replay` is the control: `claude_replay_worker.mjs` holds the session in the normal scrollback
  and answers each key with the redraw bytes recorded from Claude Code, whatever its version.
- **The other panes** are `connected_worker.mjs`. The visible tab's last `--printing` (4) print like an
  agent mid-turn (spinner and status at 10 Hz, 200 lines every 5 s); the rest of the visible tab and every
  pane in a hidden tab sit at a prompt.
- **The run.** 20 warmup keys, then the app is hidden and shown (so the measure writes the warmups' window
  alone), pane 1 must fall silent and then stay silent for 2 s, 300 keys at 27 a second (`--rate`; 30 is
  exactly 2 frames at 60 Hz, which puts every key at one point of the frame), lowercase letters and spaces,
  the same seeded stream as `claude_pty.py`, then 10 trackpad flings of 2 s (up, then down) and 10
  mouse-wheel runs of 40 notches (up, then down) over pane 1's centre. After the warmups and each drive the
  rig waits for pane 1's answer to the last input and the timing of the frame that drew it: release builds
  report frame timings up to 1 s late, and the measure counts a key only once its frame's timing came.
  The app is hidden again, and the rig reads the measure's lines from the app log
  (`home/.harness/logs/app-*.log`) and the daemon's `TYPING_TRACE` lines from `daemon.log`.

What each number is:

| Field in run.json | From | What is timed |
|---|---|---|
| `nativeUs` (stage a) | rig | the host queued the key (`NSApp.postEvent`) → Flutter's `HardwareKeyboard` key-down, joined by order |
| `terminalLines.typing` send (b) | measure | key accepted by `TerminalSession` → the input frame carrying it sent |
| … echo (c) | measure | frame sent → the first output frame received on that session after it |
| … write (d) | measure | output received → written to xterm |
| … raster (e) | measure | written → raster end of the first frame built after the write (`FrameTiming`) |
| … total | measure | b + c + d + e, per key |
| `typingTrace` | daemon | stage c inside the daemon: `laneWaitMs` (queued in the stream's lane before tmux) and `firstOutputMs` (written to tmux → first output out) |
| `keyToRaster` | rig | the key's post → raster end of the frame after pane 1's first change after the key (a to e, the rig's own join); with no timing for that frame the key is unmatched |
| `terminalLines.scroll` | measure | per gesture window: frames, over 8.3 / 16.7 ms (build or raster over budget), p50/p95/p99/max frame time |
| `scrollFrames` | rig | every frame that finished during a scroll (its posts plus 250 ms): the same counts, and per pane the frames over 8.3 ms that drew a change of it (`slowFramePanes`, pane 1 = `"1"`) |
| `scrollRedrawBytes` | rig | bytes pane 1 printed per fling and per wheel run (from the scroll's start to the next one's), counted by its tmux server (`pipe-pane`); `perWheelStep` divides a run by its 40 notches |
| `typingUsage`, `scrollUsage` | rig | `process_forest_usage` over the app, daemon and tmux trees during each drive, and `appCpuPercent`, the app process alone |
| `corePerf.typing`, `corePerf.scroll` | daemon core | from the drive's first input to its last: the core process's own CPU (`cpuPercent`, 100% = one core), its event loop's delay (`loopP50Ms`…`loopMaxMs`, sampled every 10 ms, so ~10 ms is an idle loop) and utilization (`loopUtilization`, the share of the time the one Node thread was busy), and `rssMaxBytes` |
| `forwardedBytes.typing`, `forwardedBytes.scroll` | tmux | over the same drive, every pane's PTY output as tmux read it (visible and hidden tabs), counted by the run's tmux server (`pipe-pane`): `bytes`, `bytesPerSecond`, and the visible tab's share against the hidden tabs' |
| `pane1` | tmux | pane 1's columns and rows (for `claude_pty.py measure`), `alternateOn`, `mouseAny` |
| `displays` | `system_profiler` | each display's resolution and rate, whether it is built in and whether it is the main one; never its name, which a Sidecar or AirPlay display takes from its device |

The two drives:

- `--drive native` (the default): keys are AppKit key events posted to the fixture's own application queue,
  scrolls are AppKit scroll events (trackpad phases with momentum, or line steps) handed to its window.
  It includes AppKit's queue, Flutter's macOS embedder, the framework, the daemon, tmux and the agent, up
  to raster end. It excludes the keyboard and trackpad hardware, the window server's routing, the GPU's
  presentation and the display's scan-out. A locked console is refused before anything starts, with a
  `NAME.preflight.json` receipt.
- `--drive flutter` (screen-free): keys through the framework's text-input update, scrolls through
  `GestureBinding.handlePointerEvent` (a fling's finger part only: the macOS embedder drops momentum steps
  and the framework flings on its own). It excludes AppKit and the embedder, so it has no stage a, and it
  still needs drawn frames. A locked console is recorded, not refused; its drives fail by name when
  nothing drew. Its numbers are not comparable with a native run's.

Does the daemon's one Node thread keep up with the desk's panes? `corePerf` comes from the E2E suites'
test-only preload (`cli/e2e/harness/corePerf.cjs`), which the stack loads into the core alone
(`connected_stack.mjs --core-perf=1`, always on in this scenario): `NODE_OPTIONS`, a probe folder in the run
and a random token reach only the process started with `__run`, never the app or a pane, and the probe
answers on loopback inside the stack's sandbox. A probe that does not start or answer fails the run by
name. `forwardedBytes` is the PTY output the daemon reads from tmux, raw: the daemon forwards it to the
Desktop uncompressed on this computer, and its framing adds 36 bytes per output frame (the 12-byte loopback
header, the 16-byte stream id and the 8-byte sequence: `desktop/lib/terminal/terminal_binary.dart`) plus the
WebSocket's own 2-10. The pipes' files are
deleted as soon as they are counted, and their `cat` processes are in the tmux tree `scrollUsage` and
`typingUsage` sample. The pooled tables put each run's daemon row beside the Desktop's UI thread: stage e for
typing, frame times for scrolling.

How a key is matched to its echo, and the limits that follow: a key is the bytes of one terminal input
call (a paste or a mouse report is no key); keys ride the input frame that carries them, and every frame
sent on a session is answered by the first output frame received on that session after it.
- Output on pane 1 right after a send that is not the echo makes stage c too short. Pane 1 is the only
  typed pane, and the run fails when it prints in the 2 s before typing.
- Stage c is the first answer, not the end of Claude Code's redraw.
- Keys coalesced into one frame share stages c-e.
- A `sync` frame answers nothing, and a keyframe drops the keys in flight as unmatched.
- A key unanswered after 1 s, or still waiting for its raster when the window closes, is unmatched.

The run fails by name, its reason in `run.json` and the last printed line, when:
- a pane is not ready in 90 s;
- pane 1 prints before typing;
- a drive drew no frames, or pane 1's answer to its last input or the frame that drew it did not come in 5 s;
- fewer than 95% of the typed keys reached a raster;
- a scroll moved neither pane 1's scrollback nor got a redraw from Claude Code;
- the fixture dropped watch entries or frame timings;
- the measure wrote no typing or no scroll line, or none in 5 s (or wrote lines in a
  `--baseline-without-measure` run);
- the daemon core probe did not start or answer, or a pane's pipe did not finish;
- a pane disconnected.

`run.json` holds numbers and metadata only: no pane text, the run root as `RUN`, the home folder as `~`.
The files of the panes' output are deleted when the run ends.

### Run it on the MacBook Pro (about 45 minutes, screen unlocked)

Before the window, outside it, build everything. From this branch's worktree (`$WT`), with the pinned
Flutter (`$FLUTTER`) and node (`$NODE`), Xcode, and `tmux` on PATH:

```sh
export WT=/absolute/path/to/this/worktree FLUTTER=/absolute/path/to/pinned/flutter
export NODE=/absolute/path/to/pinned/node TMUX_BIN="$(command -v tmux)" CLAUDE="$(command -v claude)"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer OUT=/private/tmp/harness-5138-results
mkdir "$OUT"
(cd "$WT/cli" && npm ci && "$NODE" build-bundle.mjs)
cd "$WT/desktop"
xcrun swiftc tool/native_benchmark/process_forest_usage.swift -o /private/tmp/harness-process-forest-usage
# The measure on: this branch.
python3 tool/native_benchmark/prepare.py --flutter "$FLUTTER" --connected-resource | tee "$OUT/build-on.txt"
# The measure off: main's desktop source, with this branch's tooling (prepare.py copies it over).
git -C "$WT" fetch origin main
git -C "$WT" worktree add --detach /private/tmp/harness-5138-main origin/main
python3 tool/native_benchmark/prepare.py --flutter "$FLUTTER" --connected-resource \
  --source /private/tmp/harness-5138-main/desktop | tee "$OUT/build-off.txt"
export ON_APP="$(sed -n 's/^BENCHMARK_APP=//p' "$OUT/build-on.txt")"
export OFF_APP="$(sed -n 's/^BENCHMARK_APP=//p' "$OUT/build-off.txt")"
"$CLAUDE" --version > "$OUT/claude-version.txt"
```

The fixture builds on `main` because `connected_main.dart` uses nothing this branch adds to `lib/`.

Then, in the window:
- Keep the external 4K as the main display (the one with the menu bar), as the reporter works: the
  fixture's window opens on the main display, and `displays` in `run.json` records it.
- Use the power adapter, keep Low Power Mode off, and quit other apps.
- Do not touch the keyboard, mouse or trackpad during a run.
- Each run prints its `run.json` path last, and `displays` in it records which display was the main one.
- Every root must be new. A run repeated after a failure takes a new name (`base-1b`), and the failed
  one is kept.

```sh
cd "$WT/desktop"
rig() {  # NAME APP [options]: one run in a new root, its result copied to $OUT
  local name=$1 app=$2 root=/private/tmp/harness-connected-$1; shift 2
  python3 tool/native_benchmark/connected_run.py --scenario interaction \
    --app "$app" --root "$root" --node "$NODE" --tmux "$TMUX_BIN" \
    --sampler /private/tmp/harness-process-forest-usage --claude "$CLAUDE" --label "$name" "$@"
  cp "$root/run.json" "$OUT/$name.json" 2>/dev/null || cp "$root.preflight.json" "$OUT/$name.preflight.json"
}
DESK=(--tabs 12,3,2,2,1,3,1 --layout mainAndGrid)
# 1. Baseline: the desk, real Claude Code in pane 1, 4 printing, 15,000 lines. Typing and scrolling, x3
#    (about 3 min each).
rig base-1 "$ON_APP" "${DESK[@]}"
rig base-2 "$ON_APP" "${DESK[@]}"
rig base-3 "$ON_APP" "${DESK[@]}"
# 2. The control: the Claude-like replay in pane 1, x1.
rig replay-1 "$ON_APP" "${DESK[@]}" --pane1 replay
# 3. Splits, x1 each: 1 pane against the desk; workers idle against printing; a short session against a
#    long one.
rig one-pane-1 "$ON_APP" --tabs 1 --printing 0
rig idle-1 "$ON_APP" "${DESK[@]}" --printing 0
rig short-1 "$ON_APP" "${DESK[@]}" --session-lines 500
# 4. Claude Code's own share: the same session in a raw PTY at pane 1's size, x3 (about 40 s each).
read COLS ROWS < <(python3 -c "import json; p = json.load(open('$OUT/base-1.json'))['pane1']; print(p['cols'], p['rows'])")
for n in 1 2 3; do
  python3 tool/native_benchmark/claude_pty.py measure --claude "$CLAUDE" \
    --root "/private/tmp/harness-claude-pty-raw-$n" --out "$OUT/raw-$n.json" \
    --cols "$COLS" --rows "$ROWS" --session-lines 15000
done
# 5. The measure's own cost: the baseline on main's build, x2. Compare with base-1..3.
rig off-1 "$OFF_APP" "${DESK[@]}" --baseline-without-measure
rig off-2 "$OFF_APP" "${DESK[@]}" --baseline-without-measure
```

Post `$OUT` on #5138: every `*.json` (failed runs included, their `NAME.preflight.json` too),
`claude-version.txt`, the machine (MacBook Pro M2 Max), the Flutter and Xcode versions, and which display
was in use. Nothing in these files is terminal text. Then remove the main worktree with
`git -C "$WT" worktree remove /private/tmp/harness-5138-main`.

The pooled tables come from `interaction_results.pool` and `markdown` over the scenario runs. A variant
names its key rate, and `pool` refuses a variant whose runs' main displays differ in rate. The
measure's cost is the off runs' `keyToRaster`, `scrollFrames` and `typingUsage`/`scrollUsage`
`appCpuPercent` against the baseline's. The Terminal.app yardstick is the raw PTY's `firstByteUs` plus one
frame of the main display.

## Core experiences and process resources

```sh
python3 tool/native_benchmark/prepare.py --flutter /path/to/flutter \
  --core-workflows --terminals 16 --samples 120 --hold
```

Open the printed isolated app through normal application controls. Use three
samples for calibration first, then 120 for reporting. `run-config.json` in the
printed temporary root selects `terminals`, `samples`, `hold`, and a fresh JSON
`output` filename. After quitting the fixture, edit that file and reopen the same
bundle to repeat without changing its compiled production code. Existing results
are never overwritten. `active-run.json` identifies the latest invocation. The core mode
supports 1, 16, or 48 retained terminals, with up to four visible and 1,000
seeded lines each. Set `seedLines: 10000` to exercise full scrollback buffers;
wrapping and the production buffer limit affect retained physical rows, whose
counts are recorded in the result. It visits every retained tab before measuring,
then repeats at idle and while every terminal receives an eight-row ANSI redraw
at 20 Hz. Actual bytes, duration, and skipped output bursts are retained.

It validates eleven common actions: text commit with a synthetic terminal echo;
Cmd+N; Cmd+O; picker query; picker selection followed by immediate input; Cmd+T;
tab change followed by input; pane focus followed by input; zoom; Find through a
completed index scan; and a page-sized scroll. Inapplicable navigation actions
are skipped with one terminal. Five warmups precede each series. Every input
commit must arrive exactly once in the focused terminal. Picker queries and Find
must produce the expected real results before their frame is accepted.

These are **framework dispatch to completed Flutter raster** measurements.
Text uses the attached `TextInputClient`; shortcuts use the normal framework
keyboard/focus dispatcher. Text echo passes through the production terminal
binary decoder and parser with zero simulated network delay. Navigation-plus-
input measurements include the navigation frame and the following verified echo
frame; they are not interchangeable with a shortcut's first-frame time. Scrolling
uses the terminal's scroll position controller and excludes native wheel-event
delivery. AppKit keyboard delivery, actual networking, model inference, GPU
presentation, and native titlebar paint completion remain outside this boundary.

The native host records loss of foreground focus; those runs fail rather than
mixing foreground and background timings. `.progress` identifies the current
invocation and last completed operation. Preserve failed runs for diagnosis and
use the result's fresh timestamps rather than accepting an old result file.
`--hold` leaves the idle fixture open after the workload for resource sampling:

```sh
xcrun swiftc tool/native_benchmark/process_usage.swift -o /private/tmp/harness-process-usage
/private/tmp/harness-process-usage PID 30 foreground-idle /private/tmp/usage-foreground.json
```

Use the PID in the completed result's metadata. Hide the fixture through the app's
normal controls and repeat with a new label/file for background idle. This sampler
reads `proc_pid_rusage` once per second: CPU deltas (100% means one core), physical
memory footprint, resident memory, interrupt/package-idle wakeups, and disk I/O.
CPU counters are [Mach absolute ticks](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/task.c#L6391),
converted with `mach_timebase_info`.
Schema 2 records the raw ticks, timebase and process birth stamp; a replaced
process fails the sample. Earlier schema 1 CPU percentages and seconds omitted
that conversion and are invalid on machines whose timebase is not 1:1. Do not
reuse them without the original machine's clock metadata. Memory, wakeup and
disk counters use separate units and are unaffected.

Calibrate the sampler before interpreting CPU results:

```sh
python3 tool/native_benchmark/test_process_usage.py
```

This compiles the sampler and compares a private busy worker against Python's
independent `getrusage` CPU accounting. It also checks idle CPU and preservation
of existing output, including a file created during sampling. It does not start
or control any app or agent. The [October 1 calibration](../../../docs/performance/2026-10-01-resource-sampler-calibration.json)
records the original failure and corrected measurements.

It does not control windows. Its totals cover that process, excluding daemon,
agent processes, and GPU energy. The fixture has no real network connections, so
its background cost cannot establish that the connected product has zero timers
or zero wakeups. Record other app activity and host contention; these are real
workstation measurements, not results from an otherwise isolated machine.

To sample sustained redraw cost separately, set `holdOutput: true` with `hold`
in `run-config.json`. After the timing sweep the same 20 Hz workload continues;
`.resource-load` records achieved bytes and skipped bursts every ten seconds.
That diagnostic timer exists only for this active-output resource mode. Use a
fresh process with `holdOutput: false` for idle measurements.

For actual loopback/direct/TURN/relay terminal round trips, use the separate
[real terminal probe](../../../cli/scripts/benchmark-terminal-latency.md). Never
add independently measured p95 values and label the sum end-to-end latency.

Pool a published data directory with `python3 tool/native_benchmark/summarize_results.py
/path/to/data`. It computes nearest-rank percentiles from individual measured
observations and lists contributing files, excluding warmups. Failed runs must
be reviewed separately; it does not silently discard them.

## Framework-dispatch comparison and manual feature checks

The fixture supports three separate modes:

```sh
python3 tool/native_benchmark/prepare.py --flutter /path/to/flutter --flutter-dispatch
python3 tool/native_benchmark/prepare.py --flutter /path/to/flutter --primary-workflows
python3 tool/native_benchmark/prepare.py --flutter /path/to/flutter --interactive
```

Open the printed `BENCHMARK_APP` through normal application controls. These
copies embed only their own temporary fixture environment in the copied host.
The dispatch mode runs and exits automatically, writing `interactive.json` in
`BENCHMARK_ROOT`; the interactive mode remains open for manual checks. They
cannot be combined. Neither mode opens a real transport or uses saved sessions.

`--flutter-dispatch` measures Cmd+N/O/T/P/comma/slash/F, tab changes, pane focus,
and zoom in the macOS Release renderer. It calls the framework's keyboard-state
and focus dispatch stages, validates the resulting widget/state, and joins the
exact first frame and fully opened route frame to `FrameTiming`. Each operation
has five warmups and 40 measured observations. All observations are retained.
The fixture has 16 sessions, four visible panes and 1,000 scrollback rows per
session. It measures idle-terminal interactions only. Run baseline and edited
production sources with identical fixture tooling, sequentially, with builds
and other tests finished. Preserve every completed run.

This mode **excludes AppKit input delivery, physical keyboard latency, GPU
presentation, network latency and native titlebar paint completion**. A fully
opened frame includes any route fade; the first frame is reported separately.
The reported display maximum is metadata, not an asserted refresh rate.
The driver also records the preceding frame, dispatch offset from its vsync,
waiting time until the requested frame starts building, and build-start-to-raster
time. A preceding busy frame can change the input's position within a refresh
interval; inspect these components before attributing elapsed-time differences
to CPU work. Wall-clock phase timestamps are correlated using the engine's
paired monotonic and wall-clock raster-finish timestamps.

`--primary-workflows` runs only Cmd+N/O/T and tab switching, with five warmups
and 120 measured samples per action. It inserts a repeatable sequence of 0–20 ms
delays **before** the measured dispatch to spread input across refresh phases.
The requested delay is retained on every sample. This supplements the original
post-frame cadence; preserve and report both if they give different results.
The recorded preceding frame is the frame awaited before that optional delay.
Use manual mode for visual/interaction QA, not timing claims. See the
[September 22 results](../../../docs/performance/2026-09-22-desktop-latency.md).

For primary-workflow debug CPU comparisons at 16/48 retained terminals:

```sh
flutter test --no-pub test/benchmarks/primary_workflows_benchmark.dart --concurrency=1 --reporter expanded
```

The fixture exercises Cmd+N/O/T and workspace switching with synthetic metadata
replies and 1,000 scrollback rows per terminal. It checks the destination and
terminal input isolation for every action. Five warmups and a separate rebuild
instrumentation pass precede 40 timed samples per action. Optional
`HARNESS_PRIMARY_CPU_PROFILE=/private/tmp/primary` with `--enable-vmservice`
records profiles; `HARNESS_PRIMARY_OPERATION=cmd_t` restricts the action.
See the [primary-workflow results](../../../docs/performance/2026-09-22-primary-workflows.md)
for the isolated Cmd+O comparison, unchanged controls and rejected new-tab experiment.
The [pane-caching experiment](../../../docs/performance/2026-09-22-pane-workflows.md)
reports both input cadences and frame-phase diagnostics; less build work did not
translate into faster tab switching, so that production change was rejected.

## Original AppKit event-queue runner

The original path below has no accepted calibration in this performance pass.
Its Cmd+1…4 pane-focus workload also predates the current default keymap; it
must be updated and recalibrated before reporting native-event latency.

**Status, September 14, 2026:** the builder supports the current Harness name,
validates the copied product identity and verifies the resulting bundle. It
accepts both the current `ai.autonomous.harness` and legacy `.v2` source IDs.
Since the preview and installed app now share their ID, the runner also checks
bundle location: only the release identity in `/Applications` or the current
user's `Applications` folder is exempt. Development copies, legacy previews
and other benchmark processes still stop preflight. Initial native focus uses
the same Flutter controller as the production titlebar. Nine Python isolation
checks include the actual production config and this renamed-build regression. The [current accepted measurements](../../../docs/performance/2026-09-23-core-experiences.md)
use a separate framework-dispatch boundary.
Foreground/key-window guards remain intact; no p50/p95/p99 result has been accepted.

This macOS fixture measures AppKit-queued input through the production Swarm
screen, terminal session parser and Flutter renderer. It runs as **Harness
Benchmark**, in an isolated copy with its own bundle ID, synthetic transports,
blocked HTTP and temporary state. It never reads the user's saved Swarms or sends
input to an agent. The benchmark bridge is appended only to the copied native
host; it is absent from the production Runner and Harness bundle.

From `desktop/`, build with a compatible Flutter SDK and Xcode:

```sh
python3 tool/native_benchmark/prepare.py --flutter /path/to/flutter
```

Use the `BENCHMARK_APP` path printed by the build. Unlock the Mac, normally close
the workspace preview and finish other builds/tests first. A locked desktop
cannot supply the active/key window required for valid samples. Keep this fixture in the foreground during a run; it
exits on focus loss instead of reclaiming focus between observations. The runner
refuses to start alongside another preview or benchmark process and never quits
them. Its error names the exact bundle path. A development copy outside the
standard installation folders is not exempt just because it shares the installed
Harness app's name and bundle identifier.
The installed app may remain open; record other app activity and host load when
reporting timings. That is not a guarantee of an otherwise idle workstation.

Run preflight checks without launching an app:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tool/native_benchmark -p 'test_*.py' -v
```

```sh
python3 tool/native_benchmark/run.py \
  --app '/private/tmp/harness-native-benchmark-EXAMPLE/desktop/build/macos/Build/Products/Release/Harness Benchmark.app' \
  --terminals 16 --samples 120 \
  --output /private/tmp/harness-native-16.json
```

Repeat with `--terminals 48` and a fresh output path. Use `--samples 3` only for
calibration, not percentile claims. The fixture closes itself normally when it
finishes; reopen the workspace preview afterward. Launch through `run.py`, which uses Launch Services
and supplies the required environment. Opening the fixture without that
environment fails immediately.

## Workload and timing boundary

- A 1280 × 800 content area, four visible terminals, 16 or 48 retained sessions,
  and 1,000 initial scrollback rows each. Every Swarm is visited before warming.
- Typing posts `x` through AppKit and echoes it through the production binary
  output handler with zero simulated network RTT. The exact destination session
  and input count are checked. Focus uses Cmd+1…4; tabs use Cmd+Shift+].
- One cold interaction per operation, then 20 warmups and the requested measured
  observations for each operation, both idle and with output to every terminal
  at 20 Hz. Each burst repaints eight rows with ANSI cursor save/restore. Reported
  byte counts, phase duration and skipped bursts expose the achieved output load.
- Input is posted only to this fixture's own `NSApplication` queue and window.
  Both aggregate and device-side modifier flags, with press/release events, match
  AppKit's keyboard representation. Initial content focus is established once;
  subsequent navigation must perform its own focus handoff.
- The first post-frame callback after the expected state/output change captures
  the engine's frame number. It joins that exact ID to `FrameTiming`, including
  its wall-clock raster-finish timestamp. Results retain every sample, including
  warmup and cold observations, and summarize p50/p95/p99/max in milliseconds.
- The fixture uses the real layout file store in a fresh temporary directory.
  Normal discovery, networking, telemetry and background services are disabled.

**These are native event-queue-to-Flutter-raster timings**, not physical
keyboard-to-photon measurements. They exclude device scanning, real transport
and agent response time, GPU/display presentation, and the completion of separate
AppKit titlebar drawing. The configured display maximum is recorded; it does not
establish a fixed refresh rate. This does not measure app startup, IME, paste,
scrolling, reconnect, or every output pattern. Preserve slower runs and report
the machine, build revision, host load and sampling limits with results.
