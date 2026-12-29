# Registry lock release by move: Implementation Plan

> **For agentic workers:** run this plan as [docs/joining/phases.md](../joining/phases.md) phase 3 says. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** A core killed at any point while it releases (or takes over) the registry lock leaves one of two things: a
whole lock whose owner is dead, or nothing the next write waits for. A restarted core's first write then no longer
fails "registry lock is busy" and the core does not enter safe mode (#5835).

**Architecture:** In `cli/src/lib/registryPersistence.ts`, the release keeps today's identity and owner checks. Then,
with no yield, it renames `registry.json.lock` to a unique `registry.json.lock.<pid>.<uuid>.tmp`, the one atomic step
that frees the lock, and removes that folder before it returns. If the system refuses the rename, the release tries
again a bounded number of times, then falls back to today's order with one log line. If the folder will not go, the
release tries again a bounded number of times, then names it once in the log. The reader is unchanged.

**Tech Stack:** TypeScript on Node 24, vitest. The ownership fence uses synchronous `node:fs` calls.

**Spec:** [2026-12-21-registry-lock-release-design.md](2026-12-21-registry-lock-release-design.md) (issue #5835).

## Global Constraints

- The reader is unchanged. A live owner's lock is never taken. `LOCK_MS` = 2_000, `OWNERLESS_MS` = 5_000,
  `WAIT_MS` = 20 and the reused-pid check stay as they are.
- Other writers see the same protocol: `registry.json.lock/owner.json` holding `{pid, startMarker, generationMarker,
  token}`, published by renaming a whole temporary folder into place.
- The moved folder's name is `${lock}.${process.pid}.${randomUUID()}.tmp`, the same pattern as the acquire's temporary.
- No `await` comes between the last identity and owner look and the rename. None comes between a refused last
  rename and the in-place removal either.
- A removal is never recursive and uses synchronous calls: `unlinkSync(<folder>/owner.json)`, then
  `rmdirSync(<folder>)`. The crash fixture's seam depends on this, and so do the specs that list folder entries right
  after a release (`registryLock.publish.spec.ts:27,49`, `registryPersistence.spec.ts`'s `lockEntries()`).
- Retry bounds: at most `RENAME_TRIES` (10) tries, `RENAME_WAIT_MS` (100 ms) apart, both imported from
  `cli/src/lib/secureState.ts`, which is this repository's bound for a rename that Windows refuses for a moment. No
  wait ends past the caller's `until`.
- Each log line is fixed text plus `errorKind(error)`, with no path, token or row:
  `[registry] lock move refused; released in place · <kind>` and `[registry] lock folder left behind · <kind>`.
- This branch adds no sweep of stray `.tmp` folders and no startup retry. It changes nothing in safe mode or the
  issue's part 1, and adds no new measures. The registry image write stays as it is: an O_EXCL temporary, fsynced,
  then renamed.
- `registryPersistence.ts` is a core file (`cli/src/architecture.coreFiles.txt`). In `npm run test:core`, its
  uncovered counts stay within `cli/coverage-baseline.core.json`: 49 statements, 54 branches, 7 functions, 21 lines.
  Every new line and branch needs an in-process spec, because the crash fixture's child process adds no coverage.
- macOS, Linux and Windows run the same code. No test uses a fixed sleep.

## Review Focus

1. **Another process frees or replaces the lock** between this release's last look and its rename. This happens when
   two writers take over the same dead lock, or a third writer publishes in that gap.
   - A lock that is already gone is no error: the writer goes on and takes the lock.
   - A replacement is never left without its owner.
   - Covered by Task 1, cases (d) and (e).
2. **Windows refuses the rename** because another process holds a file in the lock (a reader or an antivirus). The
   release tries again, bounded, then uses today's order and logs one line. Covered by Task 1, cases (a) and (b).
3. **The release runs after its write's deadline**, as the cleanup of a write that failed on that deadline. It does
   not wait: one try, then in place. Covered by Task 1, case (c).
4. **The moved folder cannot be removed**, because Windows holds it or an older build put a file in it. The release
   tries again, then logs one line without the path. The lock's name stays free. Covered by Task 1, cases (f) and (g).
5. **A kill at any point** of a release or a takeover. The crash fixture's `releasing` phase checks what is left on
   disk. An in-process look at every removal covers the writer's own release and a dead owner's takeover. Covered by
   Task 1, Steps 1 and 2.

---

## Task 1: The release moves the lock aside

**Effort:** xhigh (lock concurrency). **Depends on:** none.

**Files:**
- Modify: `cli/src/lib/registryPersistence.ts`:
  - the `./secureState.js` import (:9);
  - `removeLockNow` (:310-341) and `removeTemporaryLock` (:343-347), both replaced;
  - their callers: `removeOwned` (:391), the ownerless takeover (:461-465), the dead owner's takeover (:472) and the
    `finally` (:482).
- Modify: `cli/src/lib/__fixtures__/registryCrashWriter.ts`: the new `releasing` seam, before
  `syncBuiltinESMExports()`.
- Test: `cli/src/lib/registry.persistence.spec.ts`: the `it.each` at :286-302, and the `node:fs` import (:5).
- Test: `cli/src/lib/registryPersistence.spec.ts`: the `node:fs` mock (:19-38) gains `rmdirSync`, plus new cases.

**Interfaces** (all module-private; the file's exports do not change):
- `function lockReleasable(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>, expected?: Owner): boolean`.
  Today's checks, :311-331, moved without change.
- `function removeLockInPlace(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>): boolean`. Today's order,
  :332-340, moved without change.
- `async function removeLock(lock: string, identity: Pick<BigIntStats, 'dev' | 'ino'>, until: number, expected?: Owner): Promise<boolean>`.
  It replaces `removeLockNow` and returns true when the lock was released.
- `async function removeLockFolder(folder: string, until: number): Promise<void>`. It replaces `removeTemporaryLock`.
  The repository allows one way to remove a lock-shaped folder: this one serves both the moved lock and the acquire's
  unpublished temporary.
- Consumes `RENAME_TRIES` and `RENAME_WAIT_MS` from `./secureState.js`. `PUBLISH_REFUSED`, `missing`, `errorKind` and
  `performance` are already in the file.

- [ ] **Step 1: Write the red test at the kill.**

  Context: in this spec, `performance.now()` is mocked to 0 for the whole file, so the busy bound never fires here. A
  probe on the base (`bc5ce5460d`) shows that the next write after a mid-release kill:
  - succeeds after 5,031 ms with this spec's clock (the ownerless rule runs on the wall clock);
  - throws "registry lock is busy" after 2,008 ms with a real clock.

  The red therefore checks what the killed writer left.

  In `registryCrashWriter.ts`, add the seam beside the `fsyncSync` one. It is the same seam in the old and the new
  order, because both delete an `owner.json` with `unlinkSync` before removing the folder:

  ```ts
  const unlink = fs.unlinkSync
  // Stopped right after a release deletes its owner file, before its folder goes, wherever that folder then is.
  fs.unlinkSync = path => { unlink(path); if (phase === 'releasing' && basename(String(path)) === 'owner.json') halt(phase) }
  ```

  In `registry.persistence.spec.ts`:
  - change the cases to `it.each(['taking', 'prepared', 'published', 'releasing'])`;
  - right after `holder = undefined`, add:

  ```ts
  // What it left at the lock's name: nothing, or a whole lock its dead owner names; never one the next write waits for.
  const lock = join(directory, 'registry.json.lock')
  expect(existsSync(lock) ? readdirSync(lock) : null).toEqual(['taking', 'releasing'].includes(phase) ? null : ['owner.json'])
  ```

  - The two `title` expectations become `['published', 'releasing'].includes(phase) ? 'peer crash metadata' : null`.
    A `releasing` writer has already published its image.
  - The next-write assertions stay as they are.

- [ ] **Step 2: Write the red test in process.**

  In `registryPersistence.spec.ts`:
  - The `node:fs` mock gains `rmdirSync`, which calls `interleave.remove?.(String(args[0]))` before the real call, as
    `unlinkSync` does.
  - Add:

  ```ts
  it.each([['its own', 0], ["a dead owner's", 2_147_483_647]])('%s lock, released, is never there without its owner', async (_label, dead) => {
    if (dead) { mkdirSync(lock, { mode: 0o700 }); publish('dead-owner', dead) }
    const violations: string[] = []
    interleave.remove = path => { if (existsSync(lock) && !existsSync(owner)) violations.push(basename(path)) }
    expect(await registryFileLock(directory, deadline(), async () => 'held')).toBe('held')
    expect(violations).toEqual([])
    expect(lockEntries()).toEqual([])
  })
  ```

- [ ] **Step 3: Write the specs for the new release's edge cases** in `registryPersistence.spec.ts`.

  Shared setup:
  - Each case runs `registryFileLock(directory, deadline(), async () => 'held')` unless it says otherwise.
  - `const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})`.
  - `refusal(code)` is `Object.assign(new Error('held'), { code })`.
  - `movedAt(path)` is true for a folder in `directory`, or a file in one, whose name starts with
    `registry.json.lock.${process.pid}.` and ends with `.tmp`.
  - Each case fails today, because today's release never renames the lock.

  | Case | Setup | Expect |
  |---|---|---|
  | (a) a release refused a rename for a moment renames the lock on a later try | `interleave.rename` throws `refusal('EBUSY')` while `from === lock && ++moves < 3` | `moves` 3; `warn` not called; `lockEntries()` `[]` |
  | (b) `it.each` over its own lock and an older build's ownerless lock (made with `mkdirSync(lock)`, dated 10 s back with `utimesSync`): every rename refused, so the lock is released in place, said once per release | `interleave.rename` throws `refusal('EPERM')` for every `from === lock` | own lock: `moves` is `RENAME_TRIES`, and `warn.mock.calls` is `[['[registry] lock move refused; released in place · EPERM']]`; ownerless: that line twice (the takeover's, then the release's); `lockEntries()` `[]` |
  | (c) a release past its deadline that is refused a rename releases the lock in place at once | `limit = deadline()`; every rename refused; `apply` runs `vi.spyOn(performance, 'now').mockReturnValue(limit.expires)` | `moves` 1; one fallback line; `lockEntries()` `[]` |
  | (d) an older build's lock that is gone before the release renames it is no error, and the writer takes the lock | ownerless lock dated 10 s back; `interleave.rename` runs `rmSync(lock, { recursive: true })` once, when `from === lock` | result `'taken'`; `warn` not called; `lockEntries()` `[]` |
  | (e) a lock replaced just before the release renames it is not left without its owner | `interleave.rename` calls `replace()` once, when `from === lock` | result `'held'`; `!existsSync(lock) \|\| existsSync(owner)` is true |
  | (f) a renamed lock that Windows holds for a moment is removed on a later try | `interleave.remove` throws `refusal('EBUSY')` while `movedAt(path) && basename(path) === 'owner.json' && ++refusals < 3` | `refusals` 3; `warn` not called; `lockEntries()` `[]` |
  | (g) a renamed lock still held after every try is left behind, named once without its path | the same, but it always throws | `refusals` is `RENAME_TRIES`; `warn.mock.calls` is `[['[registry] lock folder left behind · EBUSY']]`; `existsSync(lock)` false; `lockEntries()` is one name matching `/^registry\.json\.lock\.\d+\..+\.tmp$/` |
  | (h) a rename that fails for another reason is reported, and the lock stays with its owner | `interleave.rename` throws `refusal('EIO')` when `from === lock` | result `'held'`; `warn.mock.calls` is `[['[registry] lock cleanup refused an unsafe owner · EIO']]` (today's catch in `removeOwned`); `lockEntries()` `['registry.json.lock']` |

  Case (d) uses an ownerless lock on purpose. That takeover is not inside a `try`, so an ENOENT that escaped would fail
  the write. The dead-owner path's `catch` would hide it.

- [ ] **Step 4: Run the new tests and check that they fail.**

  In `cli/`, run
  `PATH=~/harnesses/node-v24.22.3-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4 npx vitest run src/lib/registry.persistence.spec.ts src/lib/registryPersistence.spec.ts`.

  Expected:
  - `recovers a real writer killed at releasing` fails with `expected [] to deeply equal null`.
  - Both cases of `released, is never there without its owner` fail. Their violations are `['registry.json.lock']`
    and `['registry.json.lock', 'registry.json.lock']`.
  - Cases (a) to (h) fail.
  - Every other case passes.

- [ ] **Step 5: Commit the red tests.** Commit the three changed files:
  `git commit -m "A killed release must leave no lock the next write waits for: red specs (#5835)"`. End the message
  with the trailers `Harness-Agent: Builder01 (builder, Claude Code, tab openharness-01)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

- [ ] **Step 6: Implement it in `registryPersistence.ts`.**

  Move the existing code into `lockReleasable` and `removeLockInPlace` without changing it. `removeLock` is:

  ```ts
  for (let tries = 1; ; tries++) {
    if (!lockReleasable(lock, identity, expected)) return false
    // No yield from the look to the rename: a kill before it leaves the whole lock (a dead owner, taken at once),
    // a kill after it leaves a folder nobody waits for.
    const moved = `${lock}.${process.pid}.${randomUUID()}.tmp`
    try { renameSync(lock, moved) } catch (error) {
      if (missing(error)) return false // another writer released it first
      if (!PUBLISH_REFUSED.includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      if (tries < RENAME_TRIES && performance.now() + RENAME_WAIT_MS < until) {
        await new Promise(resolve => setTimeout(resolve, RENAME_WAIT_MS)); continue
      }
      console.warn(`[registry] lock move refused; released in place · ${errorKind(error)}`)
      return removeLockInPlace(lock, identity)
    }
    await removeLockFolder(moved, until)
    return true
  }
  ```

  `removeLockFolder(folder, until)` works like this:
  - Each try is synchronous: `unlinkSync(join(folder, 'owner.json'))`, then `rmdirSync(folder)`. An ENOENT from either
    step counts as done: the folder had no owner file, or it is gone.
  - Any other failure tries again `RENAME_WAIT_MS` later, under the same `RENAME_TRIES` and `until` bound.
  - After the last try, it logs `[registry] lock folder left behind · ${errorKind(error)}` once and returns.
  - It never throws.
  - Its comment keeps `removeTemporaryLock`'s reason: a folder left there blocks nobody.

  The callers change as follows:
  - `removeOwned`: `await removeLock(lock, identity, deadline.expires, owner)`.
  - The ownerless takeover (:464) and the dead owner's takeover (:472): `await removeLock(lock, lockIdentity, expires)`
    and `await removeLock(lock, lockIdentity, expires, current)`. `expires` is the busy window, which is inside the
    write's deadline.
  - The `finally` (:482): `await removeLockFolder(temporary, deadline.expires)`.

- [ ] **Step 7: Run the tests and check that they pass.**

  Run the same command as Step 4, plus `src/lib/registryLock.publish.spec.ts`, `src/lib/registry.spec.ts`,
  `src/lib/registryPersistence.heldLoop.spec.ts`, `src/lib/registryPersistence.read.spec.ts`,
  `src/lib/registry.persistenceCost.spec.ts` and `src/lib/registry.diskFailure.spec.ts`.

  Expected: everything passes. This includes the existing busy, reused-pid, half-built-lock and publish cases, with no
  change to any of them.

- [ ] **Step 8: Check coverage.**

  Run
  `npx vitest run src/lib/registryPersistence.spec.ts src/lib/registry.persistence.spec.ts src/lib/registryLock.publish.spec.ts src/lib/registry.spec.ts --coverage --coverage.include=src/lib/registryPersistence.ts --coverage.reporter=text`.

  Expected: no line of `removeLock` or `removeLockFolder` is in "Uncovered Line #s". `removeLockInPlace`'s main path
  and its owner-file ENOENT path are covered (by case (b) with the ownerless lock). `npm run test:core` in Verification
  has the final word.

- [ ] **Step 9: Commit the change.** Commit `registryPersistence.ts`:
  `git commit -m "A core killed while it releases the registry lock no longer sends the next core to safe mode (#5835)"`.
  The body says, in a few lines, that the lock is released by renaming it aside, retried and then released in place on
  a refusal, and that a stray folder is named once in the log. End with the same two trailers.

## Task 2: Windows renames a dead owner's lock on its own file system

**Effort:** medium. **Depends on:** none. This task changes no behavior and has no red test: the case passes on the
base and on the head on macOS. It does two things:
- it runs the rename of a taken-over lock on NTFS;
- it is the change that makes PR CI select `windows-e2e`, because a change to `registryPersistence.ts` alone does not
  (see Found).

**Files:**
- Test: `cli/src/lib/registryLock.publish.spec.ts`: one new case after :50.

**Interfaces:** consumes `registryFileLock` (exported, unchanged).

- [ ] **Step 1: Add the case.**

  ```ts
  it("a dead owner's lock is taken at once, and its release and the writer's own leave the folder as it was", async () => {
    mkdirSync(lock, { mode: 0o700 })
    // No process has this pid on any platform.
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2_147_483_647, startMarker: '', token: 'dead' }), { mode: 0o600 })
    expect(await registryFileLock(directory, deadline(), async () => readdirSync(directory))).toEqual(['registry.json.lock'])
    expect(readdirSync(directory)).toEqual([])
  })
  ```

- [ ] **Step 2: Run the spec.** Run `npx vitest run src/lib/registryLock.publish.spec.ts` in `cli/`, with the
  environment from Task 1 Step 4. Expected: 5 passed.

- [ ] **Step 3: Commit.** Use one commit:
  `"The registry lock's real-file-system spec takes over a dead owner's lock, so Windows runs it (#5835)"`, with the
  two trailers.

## Verification

**V1. Red, then green** (Task 1). The PR body quotes:
- the Step 4 failures at the red commit;
- the same cases passing at the head;
- the probe on base `bc5ce5460d`, made with throwaway files that were then deleted. After a writer was SIGKILLed right
  after deleting `owner.json`, the next write succeeded after 5,031 ms with the spec's clock, and failed "registry lock
  is busy" after 2,008 ms with a real clock (the spec measured 2,012 ms).

**V2. Local gates,** once, from a clean tree at the final head on this Mac. Use
`PATH=~/harnesses/node-v24.22.3-darwin-arm64/bin:$PATH HARNESS_TEST_WORKERS=4` and run
`python3 scripts/local-checks.py --run`. Its output goes into the PR body before the head is pushed or the PR is
marked ready.

`python3 scripts/local-checks.py --list cli/src/lib/registryPersistence.ts cli/src/lib/registryPersistence.spec.ts cli/src/lib/registry.persistence.spec.ts cli/src/lib/registryLock.publish.spec.ts cli/src/lib/__fixtures__/registryCrashWriter.ts`
prints two gates:
- `cli-core`: `npm run test:core` (macOS). `registryPersistence.ts` stays within its baseline counts. A line saying
  "has full coverage now" means deleting its entry from `cli/coverage-baseline.core.json` in one commit. A failure
  counts against this branch only if the same case passes at the base.
- `cli-portability`: `npm run test:portability`.

**V3. PR CI** runs on the draft and then the ready PR, with no extra run. For these paths, `scripts/ci-plan.py`
selects `cli`, `companions`, `cross-read-scan`, `pty` and `windows-e2e`. Then:
- `cli` (Linux) runs the crash fixture's four phases and every Task 1 case.
- `windows-e2e` comes from Task 2's file. Both legs must show `registryLock.publish.spec.ts` passing, with Task 2's
  case run and not skipped.
- No `linux-e2e` is selected: no e2e file or hookWait path changes.

The refusal cases (a) to (h) run on macOS and Linux only, because `registryPersistence.spec.ts` is not in `windows.yml`.

**V4. CLI end to end, once, by hand on the branch.** Go to **Actions → CLI end to end → Run workflow** and keep the
default inputs. That runs the full suite on Linux: real daemons, throwaway homes, private tmux, fake engines and the
in-memory backend, with no account and no production.
- **Why:** every registry write's release changes, and PR CI runs no e2e for these paths.
- **What it covers:** `e2e/eagerHooks.e2e.ts`'s "recovers a post-rc held create/fork" cases (the run that failed) and
  the master's kill-and-restart cases.
- **What a person should see:** every shard green.

`eagerHooks.e2e.ts` is not run in a loop as evidence. On main, 30 runs on Linux never reproduced the failure (see the
issue), so a passing loop cannot tell the base from the head. The deterministic crash-fixture red in V1 is the
evidence.

**V5. Core review.** Builder07 reviews the core lines: the diff of `cli/src/lib/registryPersistence.ts` at the final
head. docs/joining does not describe how that review is asked for, or what "the line hash" covers (see Open question
2).

**What PR CI does not run:**
- The CLI per-file coverage gates: V2.
- The full CLI end to end: V4.
- The guest check, the VS Code extension, Harness Device, Desktop and the browser and OS workflows: none, because this
  branch touches none of their areas.

No check needs the user, an account or production.

**Platforms:**
- macOS: test:core and the crash fixture.
- Linux: the PR CI `cli` suite with the crash fixture, and V4.
- Windows: windows-e2e on NTFS.

## Found (noted, not done)

- `scripts/ci-plan.py`'s `WINDOWS_SPEC_MODULES` takes a spec's module name from the spec's name up to the first dot.
  For `registryLock.publish.spec.ts` that gives `cli/src/lib/registryLock.ts`, which does not exist. So a change to
  `registryPersistence.ts` alone never selects windows-e2e: `windows_e2e('cli/src/lib/registryPersistence.ts')` is
  False.
- `cli/src/lib/registry.ts:524`: `LOCK_DIR` is declared and never read.

## Open questions

1. **Red failure text.** The spec expects the red to fail with "registry lock is busy" after about 2 s. In
   `registry.persistence.spec.ts`, `performance.now()` is held at 0 for the whole file, so busy never fires there. The
   probe passed after 5,031 ms with that clock.

   This plan's red is the on-disk check right after the kill, which fails at once with
   `expected [] to deeply equal null`, plus the next write succeeding. The in-process look at every removal in
   `registryPersistence.spec.ts` backs it up.

   Confirm this, or give that one case a real clock. A real clock lets the machine's speed decide part of the case,
   which the file's clock mock exists to prevent.
2. **Builder07's core line review "with the line hash".** Nothing in docs/joining.md, docs/joining/*.md,
   docs/validation-and-release.md or cli/AGENTS.md describes it. How is it requested, and what is hashed?
