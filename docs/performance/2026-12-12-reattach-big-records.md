# A re-attach with big records no longer stalls the daemon core (#5138)

**What changed.** The engine worker (`cli/src/engines/worker/liveStreams.ts`) sends a transcript record over one live page
(1 MiB) to the daemon core **slim**. The record keeps its keys and every field a core reader uses (the uuid chain,
type, ids, `stop_reason`, text blocks); its bodies are emptied (tool results, tool inputs, thinking, image and
document data). The core no longer hashes and parses a 20 MB page on its event loop, which every keystroke shares.

**What still holds:**
- Events, turn state and the runtime profile are built in the worker from the full record, as before.
- A record over a page still ends its page, so one read takes at most a page plus one record off the disk.
- A record that cannot be slimmed (not JSON, or nested too deep), or that is still over a page once slim, goes whole,
  as every record did before.
- No core file changed.

## Rig

The rig ran on the Mac Studio (M2 Ultra) with the daemon set up as people run it:
- under the master `__harnessd`, with hooks in the run's own config;
- the core, the Claude transcript worker and search as its children;
- the core's event loop read by the test-only probe;
- keys sent over the local socket as the Desktop sends them, timed with the daemon's typing trace.

Pane 1 ran real Claude Code 2.1.345 on a live session of 875k lines / 4.9 GB, and on a 15k-line control. Its last turn
held 13 records of 1, 5 and 20 MB (107 MB). Each window runs 9 SessionStart re-attaches, the path an auto-compaction
takes.

- Before: `main` at `cc4b2a8962`.
- After: `706fbd6918`, this branch's code.

Two runs per side; 15k had three before.

## Numbers

Re-attach windows, before → after:

| | 15k | 875k / 4.9 GB |
|---|---|---|
| Core event-loop p99 (ms) | 14.0-18.6 → 12.5-12.6 | 13.8-16.7 → 12.8-13.4 |
| Event-loop utilization | 0.14-0.17 → 0.03-0.04 | 0.14-0.22 → 0.04-0.06 |
| Core CPU per re-attach (ms) | 759-932 → 77-124 | 720-1,118 → within the steady-state noise |
| Core blocks ≥ 20 ms from a live page | 4 per re-attach, 26-29 ms each → 0 | 4 per re-attach, up to 38 ms → 0 |
| Largest page the core received | 20.9 MB → 1.1 MB | 20.9 MB → 1.1 MB |
| Keys within 3 s of a SessionStart, Harness's part p95 / p99 (ms) | 2.1 / 18.2 → 0.6 / 1.0 | 1.4 / 17.1 → 1.1 / 4.2 |

**Unchanged:**
- Steady typing: loop p99 about 12.5 ms, and Harness's part of a key p99 about 1-2 ms.
- The turn's events: 405 per live turn, with the same counts by type.
- Pages per re-attach: 15.

The event-loop p99 of about 12 ms is the probe's 10 ms resolution.

**Not in this change.** The loop's worst single block during a re-attach comes from the SessionStart hook's
synchronous file writes (the stopped-harness store's save and the registry's publish: rename, fsync, chmod). Before and
after alike they run 17-80 ms, longer under disk load.

## Claude Code's own cost

These figures belong to Claude Code, not Harness, and are reported, not worked around.

- **On the same live 4.9 GB session**, Claude Code alone in a raw terminal answers keys at p95 2.5-5 ms and p99
  28-34 ms. Its slowest wheel step was 132 ms. There was no version regression across 2.1.337, 2.1.341 and 2.1.345
  (#5138 issuecomment-7613987809).
- **When a bash-mode command ended** in that session, Claude Code wrote **220,004 records (1.69 GB)** into its
  transcript, at 100-190% CPU for about 8 s. One wheel step then waited **1.54 s**. On the 15k control the same step
  wrote 3,776 records (#5138 issuecomment-7628080357).
