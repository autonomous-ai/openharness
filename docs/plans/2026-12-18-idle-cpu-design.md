# The daemon idles under 1% at 128 harnesses (#5674)

## Why

The tech limit for idle daemon work is 1% of one core (`docs/feature-design-rules.md#tech-limits`). The daemon is over that limit at 20 harnesses and well over it at 128, the count #5642 allows in one tab and #5673 lets one agent reach.

## What costs the CPU

I measured with `cli/e2e/perf.e2e.ts` on an isolated core with fake engines, over its 60 s populated-idle window, with two windows and four streams open. I added local knobs that are not committed (`scratchpad/5674/`). Every number below was taken at least twice.

| Harnesses | Before (Mac Studio, loaded) | Discovery pass off | Title sync off | Both off |
|---|---|---|---|---|
| 20 | 1.30, 1.40 | 0.39, 0.34 | – | – |
| 40 | 1.77, 1.58 | – | – | – |
| 128 | 2.29–3.22 (5 runs) | 0.42, 0.38 | 2.30, 1.92 | 0.35, 0.31 |

The quiet MacbookPro "before", measured by Tester01 in #5612, is 2.45% at 128.

- **The discovery pass is about 86% of the idle cost** (`lib/terminalAgentReconciler.ts:190`, `setInterval` every 5 s).
  - **Fixed part:** about 0.70 points. It runs `tmux list-panes`, `ps` twice and the process-image helper, and parses the machine's whole process table, about 1,300 rows.
  - **Per-harness part:** about 0.014 points per harness, roughly 123 ms of CPU a pass at 128. For every harness it re-applies:
    - `onObserved`: identity, runtimes and the registry row rewrite;
    - an `agentLife` frame to the viewers process, which follows every agent;
    - a `realpath` and `stat` of each pane executable;
    - the Claude transcript tail read;
    - the Codex profile-home lookup.
- **Title sync** (`core/main.ts`, every 5 s) is about 0.07 points: its own `list-panes`, then a title for each harness. Codex titles copy the whole environment.
- **No idle cost:** with discovery and titles both off, what remains is 0.31–0.35%, the windows' own traffic, about what an empty desk costs. `QuestionWatcher`, including #5660's launch read, made no reads at idle. Heartbeats, transcript watchers, tool watches, usage and the devices process cost nothing at idle either.

## Approaches

**A. Change-only pass plus an activity-driven schedule (my pick).**
- **The pass applies only what changed.**
  - An agent whose pid, start time, panes and arguments match the last pass is not re-applied: no row write, no follower frame, no transcript tail.
  - A process's facts (executable identity, engine match, Codex profile home) are kept by pid and start time, so a replaced pid is still seen.
  - This removes the per-harness part.
- **The timer follows activity.**
  - The pass runs within 5 s of anything that can change what a pane runs: a pane's input or output, a hook's SessionEnd, a launch hint, a host replacement, or a theme change. Most of these already call `nudge()`. Pane input and output are new, debounced to one pass per 5 s, wherever the core already receives them. The plan checks where that is for a pane no window is viewing.
  - With none of these, the pass runs every 30 s as a backstop.
  - This removes most of the fixed part at idle.
- **Title sync is folded into the pass's own `list-panes`.** A title is worked out only for a pane whose raw title changed.
- **Expected idle at 128:** about 0.33 (windows) + 0.12 (backstop) + a small remainder, which is about 0.5%. The same goes at 20 and 40.
- **Cost:**
  - An engine that starts or stops with no input or output in its pane is seen up to 30 s later instead of 5 s. A person typing `claude` is input, and an engine's exit prints the shell prompt, which is output.
  - It touches the core: discovery and title sync live there. So it gets a core review.

**B. Keep 5 s, make each pass cheap (A's first half only).** This removes the per-harness part only: about 2.9 → 1.1% at 128, still over the limit. The fixed spawns every 5 s remain.

**C. tmux control-mode subscriptions** (`#{pane_pid}`, `#{pane_current_command}`, `#{pane_dead}`) on one client per server, with a 60 s backstop.
- Pushed, and the lowest idle cost.
- It needs tmux 3.2 or later on every machine, a new long-lived client per server, and a new failure mode.
- It does nothing on Windows, where the terminal host is not tmux.

A reaches the limit with the smallest change. C can come later if the 30 s backstop proves too slow anywhere.

## On the person's other computers (AGENTS.md 14)

Each computer's daemon runs its own pass, so every computer on this CLI idles the same way. A pane is watched the same way whichever computer it lives on and whichever computer it is watched from.
- A window, the phone or another computer viewing or typing in a pane reaches that pane's own daemon. Its output and input are activity there, so a pass comes within 5 s, as for a local window.
- Windows works the same way: its pty host's exit and title notices count as activity.
- **What can differ:** a computer still on an older CLI keeps today's 5 s pass, and its cost, until it updates. Nothing here crosses computers, so no computer waits on another.

## Bounds and failures

- **One pass at a time,** as today (`inFlight`). Nudges inside a pass collapse into one more pass.
- **The backstop is fixed at 30 s.** It is not a setting.
- **A failed pass** is logged as today and retried at the next nudge or backstop.
- **Facts kept per process** are cleared when the process leaves the table. They are bounded by the pane count.

## Tests (each red first)

- `lib/terminalAgentReconciler.spec.ts`:
  - a second pass over 128 unchanged agents calls `onObserved` 0 times (today 128);
  - with no nudge, the next pass comes after 30 s, not 5 s;
  - a pane input or output nudge brings a pass within 5 s.
- `core/agentLife.spec.ts`: a follower that follows every agent is told about an unchanged agent once, not on every pass.
- Process facts: a second pass over the same pid and start time calls `stat` 0 times.
- Title sync: a pass where no raw title changed works out no title.
- End-to-end, `perf.e2e.ts`: idle CPU at 20, 40 and 128, before and after, on the Mac Studio, plus the MacbookPro at 128. The spawns in an idle minute no longer depend on the pass's 5 s period.

## Questions for the leader

1. Is the 30 s backstop acceptable? It applies to an engine that starts or stops in a pane with no input or output at all, such as one killed from outside while its pane prints nothing.
2. This touches the core (discovery and title sync): who does the core review?
