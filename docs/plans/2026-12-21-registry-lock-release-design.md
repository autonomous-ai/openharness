# A core killed while releasing the registry lock no longer sends the next core to safe mode

Issue: #5835.

## Intent

A core killed mid-write (a crash, an OOM kill, the e2e test's SIGKILL) must come back ready, not in safe mode, and keep
what it had written whole. Today a core killed at one point of releasing the registry lock leaves a lock the next core
cannot take for 5 s while it gives up after 2 s, so the restarted core fails its first registry write and stays in safe
mode for 15 minutes ("Nothing else on this machine works until then").

## What happened (proven)

`cli/src/lib/registryPersistence.ts` keeps `registry.json.lock/` as a folder holding `owner.json`
(`{pid, startMarker, generationMarker, token}`). A lock is published whole: built aside as
`registry.json.lock.<pid>.<uuid>.tmp/owner.json`, fsynced, renamed into place (:398-420). A lock whose owner is gone is
taken at once (`alive()` checks the pid and, on Linux and macOS, its start marker against pid reuse; :246-251, :466-473).

The release (`removeLockNow`, :332-334) deletes `owner.json` first and the folder second. A kill between the two leaves
an empty `registry.json.lock/`. A reader removes an ownerless lock only once it is older than `OWNERLESS_MS` = 5 s
(:21, :460-465), the guard for a half-built lock of an older build. But a writer gives up after `LOCK_MS` = 2 s of a busy
lock (:440, :363). So the next writer, within 5 s of the kill, throws `RegistryPersistenceUnavailable: registry lock is
busy`; at startup that is `runForeground(...).catch(enterSafeMode)` (`core/main.ts:3628`).

Evidence from run 50591253118: the master logged the safe-mode reason's length as `text(55)`, and the only fixed
message of 55 characters is "Registry persistence unavailable: registry lock is busy". The killed core had been reaped
(the master logs "core exited" from the child's `exit`), so a live or reused owner pid is ruled out. The busy turn
started about 0.7 s after the kill and failed exactly 2 s later (03.320). Reproduced deterministically on main:
a writer stopped right after deleting `owner.json` and SIGKILLed makes the next writer throw "registry lock is busy"
after 2,012 ms (twice); a writer killed while holding a complete lock is taken over in 12 ms.

The registry itself is never torn: it is written to an O_EXCL `.tmp`, fsynced and renamed (:198-229).

## Goals

- A writer killed at any point of releasing (or taking over) the lock leaves either a complete lock with a dead owner,
  which the next writer takes at once, or nothing the next writer waits on.
- The registry stays whole across a kill at any point (it already does; covered by the existing phases).

## Non-goals

- No startup retry around safe mode (a second mechanism for the same thing).
- No change to the reader: a live owner's lock is never taken; `LOCK_MS`, `OWNERLESS_MS` and the reused-pid check stay.
- Sweeping stray `*.tmp` lock folders or registry temp files left by kills (nothing reads them; noted, not done here).
- The issue's part 1 (the safe-mode line names its reason; e2e keeps the safe-mode marker): not needed for this cause,
  which the red spec and `text(55)` already name.

## Approaches

- **A (chosen): release by rename.** In `removeLockNow`, after the same identity and owner checks, rename the lock
  folder to a unique `registry.json.lock.<pid>.<uuid>.tmp` (with no wait in between), then remove that folder best-effort
  (as `removeTemporaryLock` already does for half-built locks). The rename is the one atomic step that frees the lock;
  a kill before it leaves the complete lock (dead owner, taken at once), a kill after it leaves a stray `.tmp` folder
  no reader waits on. The same function serves a reader's takeover of a dead owner's lock, so that path is covered too.
- B: make `OWNERLESS_MS` shorter than `LOCK_MS`. Rejected: it weakens the guard for an older build's half-built lock
  and only moves the race.
- C: retry the first write at startup instead of entering safe mode. Rejected: a second mechanism, and it hides the
  cause.

## Platforms and computers

macOS, Linux and Windows run the same code. Decisions (the leader, 2026-12-21):
- A rename the system refuses (Windows: an antivirus or the indexer holding the folder) is retried a bounded number of
  times on the publish path's refusal codes (`PUBLISH_REFUSED`), within the write's deadline; still refused, the release
  falls back to today's order (`owner.json`, then the folder) with one named log line: today's behaviour, only on a
  refusal, never a live owner's lock left behind.
- The best-effort removal of the renamed `.tmp` folder is retried a bounded number of times; a stray still left gets
  one named log line (no path), so strays can be seen. No sweep in this item. Each computer's daemon has its own registry; nothing here crosses computers
(AGENTS.md 14: no cross-computer state involved).

## Tests

- Red first, at the fault's layer: `cli/src/lib/__fixtures__/registryCrashWriter.ts` gains a `releasing` phase (the
  writer stops right after deleting `owner.json`, as today's release does, and is SIGKILLed there); it joins the
  `it.each` at `cli/src/lib/registry.persistence.spec.ts:286`, expecting the next write to succeed. Fails today with
  "registry lock is busy" after ~2 s.
- The existing busy, reused-pid and half-built-lock specs keep passing unchanged.
- `registryPersistence.ts` is loaded by the core: `npm run test:core` (macOS) and Windows CI; Builder07 reviews the core
  lines.

## Left to the builder

Whether the fixture's new phase needs a seam in the release order once the fix lands (the phase must still be reachable
to prove the fix); the exact `.tmp` name.
