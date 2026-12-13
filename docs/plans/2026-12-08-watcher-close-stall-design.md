# Transcript watches never watch a folder (#4890)

## Why

On macOS, libuv watches a folder with FSEvents, and closing that watch blocks the event loop until the FSEvents
thread lets it go: 550-910 ms per folder at load 9-15, measured. A file is watched with kqueue and closes in under
1 ms.

The daemon's transcript watches (`src/watcher/watcher.ts` `Watcher`, used by the core at `core/main.ts:1343` and by the
engine-others worker; `src/core/engines/liveWatcher.ts`) are chokidar 4 watches. chokidar watches a **folder** in two
cases:

- a transcript that is not there yet when its session attaches (commandcode, grok, agy, copilot: paths the core works
  out itself): chokidar watches the nearest folder that exists;
- a transcript that was deleted (a rotate): chokidar watches its folder to see it come back.

`unwatch(file)` never closes those folder watches (chokidar keys them by the folder), so they pile up for the life of
the watcher. `Watcher.stop()` then closes them all at once on the loop. Measured with the daemon's own `Watcher` and 10
sessions whose transcripts appeared after attach: attach and detach under 2 ms, `stop()` 794 ms and 6.45 s on two runs.
`stop()` runs when the core stops, and in the engine-others worker each time the core disconnects (`clear()`), with every
other engine's stream waiting behind it.

## Goal

No transcript watch is ever a folder watch, so no close of one blocks a loop, and none piles up. On every platform:
one way.

Non-goals: the DSH viewer's workspace watch (`src/dsh/viewer.ts`, `src/dsh/verdict.ts`) must watch real folders; the
PM files it as its own issue. The devices' `cable/hosts/folderWatch.ts` is in the devices process and is not a
transcript watch.

## Approaches

- **A (chosen by the PM): wait for a missing transcript by polling, watch only files.** chokidar is never handed a
  folder. A transcript that is not there (at attach or after a delete) is waited for by one shared timer that stats it;
  once it is a regular file it is watched as a file. Cost: a small poll while some session waits; a transcript shows up
  at most one poll interval late.
- B: chokidar in a worker thread per process, so a close blocks that thread only. Keeps push, but adds a message layer
  and still needs the pile-up fixed.
- C: one recursive watch per engine home for the daemon's life. A flood of events (Claude's projects folder), and stop
  still stalls once.

## Design

AGENTS.md asks push, not poll, on hot paths. The poll is used here because the alternative, a folder watch, blocks the
loop 0.5-6 s when it closes. It is bounded so an idle daemon does nothing:

1. **Only files are watched.** `guardTranscripts` (`lib/pathToWatch.ts`), the one place chokidar starts a watch for
   these two watchers, hands chokidar only regular files. A folder (the nearest one of a missing transcript, or the
   folder of a deleted one) is refused: chokidar then sees no change there, and the waiter below takes over.
2. **The waiter** (a new small module beside `pathToWatch.ts`): `wait(path, onPresent)` and `cancel(path)`.
   - One timer for all waiting paths. It runs only while at least one path waits and is cleared when the last one
     leaves (found, cancelled, or the watcher stops). An idle daemon arms nothing.
   - Each path backs off on its own: first check 250 ms after it starts waiting, then doubling to at most 2 s.
   - The check is an async stat (never on the loop's thread). A regular file ends the wait and calls `onPresent`;
     anything else (missing, a folder) waits on.
   - Bounded: at most 256 paths wait at once. A path past the bound is not waited for and is still read by the
     reconciliation's `pollAll`, as a path that cannot be watched is today; one line says so, never the path.
3. **Watcher** (`watcher/watcher.ts`): `addSession` of a transcript that is not a regular file yet waits for it instead
   of relying on chokidar's folder watch; on `onPresent` it re-arms chokidar on the file (the existing `rewatch`) and
   schedules a read. An `unlink` event (keeping the registration, as today) starts the wait. `removeSession` and `stop`
   cancel the wait.
4. **liveWatcher** (`core/engines/liveWatcher.ts`): the same for its followed paths: an `unlink` starts the wait,
   `unwatch` and `stop` cancel it, and `onPresent` re-arms the file and tells `live.changed`.

Lines are read exactly as today: the waiter only decides when chokidar watches the file; every read stays offset-based.

## Tests (red first)

- A watcher whose transcript is not there at attach hands no folder to `fs.watch`, and still delivers the lines written
  once the file appears. Red today: chokidar watches the folder.
- A transcript deleted and written again hands no folder to `fs.watch` and its new lines are delivered.
- The same two for liveWatcher's followed paths.
- A Claude Code session whose transcript is there when it attaches never enters the waiter: the main engines' path is
  unchanged (PM, 2026-12-08).
- The waiter: no timer while nothing waits, and none after the last path leaves; back-off 250 ms to 2 s; the bound of
  256; a folder at the path waits on. With fake timers, no fixed sleeps.

## Measures

The script that measured the stall (attach, appear, detach, stop of 10 sessions with the daemon's `Watcher`, event-loop
delay and the longest step) runs before and after, and its numbers go in the PR with the reason for the poll. `npm run
test:core` runs as the local gate.

## Platforms

Windows runs the same code (said in the PR). How many sessions on people's machines fall into the waiter is a
measure after release, not a gate on the PR (PM, 2026-12-08).


macOS (the stall), Linux (inotify) and Windows (the long-name rule of `pathToWatch.ts` still applies to every path
given to chokidar): the same code on all three, with the specs running on each in CI.
