# A folder's stamp cannot prove no entry was added (#4924) Implementation Plan

> **For agentic workers:** execute with [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Every place that trusts a folder's stat to see a new child sees it on every platform. One rule decides:
a folder's stamp proves no entry was added only when the folder's mtime was already `RACY_WINDOW_MS` (2 s) older than
the stamp's own time. Otherwise evidence places list the folder again and compare names, and the two caches keep no
stamp.

**Architecture:** Shared pieces in `cli/src/engines/kit/identityScan.ts` (already loaded by the core, so no new core
file): `RACY_WINDOW_MS` with `outsideRacyWindow` (the rule), and `listingHeld`/`listingHeldSync` (Change 1), which
answer true without listing when the rule holds, else re-list bounded by the listing they check
(`sameListing`/`sameListingSync`, private after Change 1). Each evidence place keeps its stat checks and adds that
check at its proof point, throwing its own existing reason. `lib/engineBin.ts` and `cable/dialCodexPluginSetup.ts`
keep a stamp only when `outsideRacyWindow` holds. `homeAdoption.ts` is not changed.

**History:** Tasks 1-8 landed (approach 1: every proof point listed again on every lookup). The macOS cost run
showed +40% on a binding, and the spec changed (`40a68cf4e`, approach 4): evidence places list again only inside the
racy window. Change 1 (Tasks 9-15) applies that on top; no landed commit is rewritten or reverted.

**Tech Stack:** TypeScript on Node, vitest; macOS (this Mac), Linux (PR CI), Windows (PR CI `windows-e2e`, the Dell).

**Spec:** [docs/plans/2026-12-09-windows-folder-signature-design.md](2026-12-09-windows-folder-signature-design.md)

## Global Constraints

- One way on every platform: no `process.platform` test in any change.
- Evidence places keep every stat, signature and stamp check (dev/ino identity included) and add the re-list after
  them, at the proof point, before the selected file's last check.
- Names are compared as a set, order ignored; entry types are not compared.
- The re-list reads at most the checked listing's length plus one entry (one more is a mismatch) and draws on no
  lookup budget (`identityScanBudget`, `NativeFiles.entriesLeft`): `sameListing*` and `listingHeld*` take no budget.
- A mismatch throws the place's existing reason, verbatim: `the native directory list changed during lookup`,
  `the native session directories changed during lookup`, `the binding directory pool changed`, `a binding directory
  or ancestor changed during enumeration` (after `ENUMERATION_ATTEMPTS`), `the native store pool changed during
  lookup`, `the exact transcript pool changed during lookup`, `Waiting to confirm current installation ownership.`
  No new error kind, copy or log line.
- The one rule (spec "One rule", Change 1): `RACY_WINDOW_MS = 2_000`. A stamp's own time is `Date.now()` taken just
  before the stat that made the stamp; a stamp kept from an earlier listing (a shared group listing, a binding's
  directories, a cache entry) keeps the time it was recorded at, never the current lookup's. The stamp proves no
  entry was added only when `outsideRacyWindow(mtimeMs, stampedAt)`; an mtime ahead of the clock is inside the
  window. Evidence places ask `listingHeld`/`listingHeldSync`; caches ask `outsideRacyWindow`. No call site computes
  the window itself.
- A folder the stamp saw missing (`mtimeMs: null`) counts as inside the window: it is listed again, an ENOENT open
  that lists as empty, as at Change 1's base.
- `cli/src/engines/kit/homeAdoption.ts` is not touched.
- No file joins the core's process: every touched core file is already in `cli/src/architecture.coreFiles.txt`
  (`engines/kit/identityScan.ts`, `sessionLocation.ts`, `nativeFiles.ts`, `storePool.ts`, `exactTranscript.ts`,
  `nativeInstall.ts`, `lib/engineBin.ts`). `cable/dialCodexPluginSetup.ts` is not a core file; `cable/` and `lib/`
  already import from `engines/kit/` (`devices/codexPlugin.ts`, `lib/agentFrame.ts`).
- Each touched core file stays within its counts in `cli/coverage-baseline.core.json`; new code is fully covered. No
  task edits the baseline.
- Specs: red tests freeze the folder's stat through the spec's own fs mocks (the first answer for that path is
  returned to every later call, as one Windows tick does) and add a child mid-lookup. No sleep, no retry. Existing
  assertions do not change; where a fixture's fresh folder now falls inside the racy window, the fixture's folder time
  is set in the past with `utimesSync`, with a comment saying why (decision 1).
- Comments say why, naming #4924 (a Windows folder's size is 0 and its times move per ~15.6 ms tick; #4919's probe
  missed 494 of 500 additions).
- Commits: red test alone, then the change; each carries
  `Harness-Agent: Builder07 (builder, Claude Code, tab 8d84c1)`.
- Platforms: macOS, Linux and Windows, all affected.
- Node 24.22.2, from `/Users/macken/harnesses/node-v24.22.2-darwin-arm64/bin` first on `PATH`, for every command on
  this Mac.

## Review Focus

1. An engine never installed or never run (its root or `profiles` folder missing) is not held: a missing folder
   re-lists as empty; a re-list that cannot read gives the place's own reason. Test: Task 1 (d); existing
   `sessionLocation.spec.ts` "keeps verified missing stores…" and `storePool.spec.ts` "proves empty homes…" stay green.
2. A large unchanged folder (thousands of sessions or projects) is proven without reaching its entry limit, because
   the re-list draws on no budget. Test: Task 2 (d), Task 3 (c).
3. A folder that keeps filling while it is re-listed costs at most its listing's length plus one entry. Test: Task 1 (c).
4. Steady state: a PATH or plugin folder older than 2 s is read once while it does not change; one changed in the last
   2 s is read once more, then kept, and the dial runs no `codex` step for it but `--version`. Test: Task 7 (c),
   Task 8 (b).
5. Clock skew: a folder whose mtime is ahead of the clock is never cached and is listed at each pass. Test: Task 1 (e),
   Task 7 (b).

Change 1 adds:

6. Steady state of the evidence places: a folder that last changed more than 2 s ago is opened once per lookup, for
   its listing, and never again at its proof point, a shared listing's and a binding's `verify` included. Test:
   Tasks 10-14, one each.
7. A folder changed in the last 2 s (a session or rollout just written) is still listed again and a same-tick addition
   still holds: every landed red test, unchanged. Its fixture folder last changes milliseconds before the stamp. If
   one ever flakes under load because its folder aged past 2 s before the stamp, the fix is to date that frozen
   folder ahead of the clock (always inside the window), never a sleep or a retry.
8. A stamp kept for later (a shared group listing, a binding's directories) is judged by the time it was taken, not
   the later lookup's: a later lookup would see the folder older and skip a listing it needs. Test: Task 10 (e) and
   Task 11 (d) count across the later proof point; Task 9 (g) pins a time just inside the window.
9. A missing root or profiles folder (an engine never run) is listed again, an ENOENT open, as at Change 1's base:
   no new hold. Test: the existing `sessionLocation.spec.ts` "proves a root of 4,000 groups…" (a missing root whose
   mocked open lists) and `storePool.spec.ts` "proves empty homes…" stay green; Task 9 (g) `null`.

---

### Task 1: The re-list and the racy window (landed: `f1af34738` red, `9d5d0ca6c` green)

> Landed with `c15baba87` (review fix: `dialCodexPluginSetup.spec.ts` listed in `architecture.coreSpecs.txt`).
> Change 1 makes `sameListing*` private behind `listingHeld*` (Tasks 9, 15).

**Files:**
- Modify: `cli/src/engines/kit/identityScan.ts`
- Create: `cli/src/engines/kit/identityScan.spec.ts`
- Modify: `cli/src/architecture.coreSpecs.txt` (regenerated: the new spec sits beside a core file)

**Interfaces:**
- Produces:
  - `sameListing(path: string, names: readonly string[]): Promise<boolean>`
  - `sameListingSync(path: string, names: readonly string[]): boolean`
  - `RACY_WINDOW_MS = 2_000`
  - `outsideRacyWindow(mtimeMs: number, listedAt: number): boolean`: `listedAt - mtimeMs >= RACY_WINDOW_MS`.

True only when `path` now lists exactly `names`. `opendir`/`opendirSync(path, { bufferSize: 32 })`, as
`identityEntries` opens; stop and answer false at the `names.length + 1`-th entry; close the folder on every exit. A
missing folder (ENOENT at open) lists as empty. Any other error, a failed close included, answers false: the caller
then throws its own reason. The async one may be built on `identityEntries` with a budget of its own
(`{ remaining: names.length + 2 }`), catching its errors.

**Depends on:** none. **Effort:** high.

- [ ] **Step 1: Write the failing tests** in `identityScan.spec.ts`, with `node:fs` `opendirSync` and
  `node:fs/promises` `opendir` mocked as `vi.fn` passthroughs. `describe.each` over `sameListing` and
  `sameListingSync` (wrapped to a promise), real folders under `mkdtempSync(tmpdir())`:
  - (a) `it('is true for the same names in another order')`: folder holds `a`, `b`, `c`; `['c', 'a', 'b']` → true.
  - (b) `it('is false for one more, one fewer or a renamed entry')`: `['a', 'b']`, `['a', 'b', 'c', 'd']`,
    `['a', 'b', 'x']` → false.
  - (c) `it('reads at most one entry past the listing it checks, and closes the folder')`: the opener answers once
    with a folder that yields names without end (as `transcriptBindings.spec.ts` "holds pool overflow" does);
    `['0', '1', '2']` → false; 4 entries read; closed once.
  - (d) `it('takes a missing folder as empty and an unreadable one as changed')`: missing path with `[]` → true, with
    `['a']` → false; the opener rejects/throws `EACCES` once → false, and nothing is thrown.
  - (e) `it('keeps only a folder time at least RACY_WINDOW_MS before its listing, never one ahead of the clock')`:
    `RACY_WINDOW_MS` is `2000`; `outsideRacyWindow(1000, 3000)` true; `(1001, 3000)` false; `(5000, 3000)` false.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/identityScan.spec.ts`. Expected: FAIL, `sameListing is not
  a function` (the exports do not exist).
- [ ] **Step 3:** Implement the four exports in `identityScan.ts`; one comment line naming #4924 on why a folder's
  stat is not enough.
- [ ] **Step 4:** `cd cli && npx tsx scripts/gen-core-specs.ts`, then
  `npx vitest run src/engines/kit/identityScan.spec.ts src/testing/coreSpecs.spec.ts src/architecture.spec.ts`.
  Expected: PASS; `architecture.coreSpecs.txt` gains `engines/kit/identityScan.spec.ts`, `architecture.coreFiles.txt`
  unchanged.
- [ ] **Step 5:** Commit red, then green.

### Task 2: Session locations (`sessionLocation.ts`) (landed: `89393378e` red, `e0c2dea9c` green)

**Files:**
- Modify: `cli/src/engines/kit/sessionLocation.ts` (`groupProofs` :42, `transcriptGroups` :45-59,
  `locateTranscript` final root check :128, `locateProcessSession` newest-lock :147-175)
- Test: `cli/src/engines/kit/sessionLocation.spec.ts`

**Interfaces:**
- Consumes: `sameListing` (Task 1).
- Produces: nothing new outside the file; `groupProofs` values become `{ root, signature, names }`.

`transcriptGroups` and the newest-lock branch collect every entry's name (all of them, before any filter); after their
existing root signature check, `await sameListing(root, names)` or throw the same reason as that check. The proof keeps
`names`. `locateTranscript` re-lists the root against `proof.names` right after its root signature check (:128). In
newest-lock the re-list sits after the root check (:170) and before the `best` claim's check, which stays last.

**Depends on:** Task 1. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests.** A spec helper freezes the mocked `fs.stat` for one path (every later call
  gets the first answer), wrapping whatever implementation the test set before it, with an optional hook on each call.
  - (a) `it('holds a transcript group added in the same tick as its listing')`: `cursor('first')`; freeze
    `join(root, CURSOR_TRANSCRIPT.root)`, its 2nd stat (the check after the listing) running `cursor('new')`;
    `transcriptGroups(root, CURSOR_TRANSCRIPT)` rejects `'directory list changed'`.
  - (b) `it('holds a shared listing whose root gained a group in the same tick')`: `cursor('first')`; freeze the root;
    `groups = await transcriptGroups(…)`; `cursor('new')`; `locateTranscript(CURSOR_TRANSCRIPT, root, A, { groups })`
    rejects `'directory list changed'`.
  - (c) `it('holds a process session directory added in the same tick')`: the setup and `other` stat hook of "holds a
    new process session directory appearing while old claims are rechecked", plus a freeze of
    `join(root, COPILOT_PROCESS_SESSION.root)`; `copilot()` rejects `'session directories changed'`.
  - (d) `it('proves a root of 4,000 groups within the lookup entry limit')`: `fs.opendir` of the Cursor root answers
    every call with 4,000 directory entries (`{ name, isDirectory: () => true, isSymbolicLink: () => false }`);
    `transcriptGroups` resolves 4,000 groups. Passes before; fails if the re-list draws on `identityScanBudget`.
  - Remove `.skipIf(process.platform === 'win32')` and the two comment lines naming #4924 from "does not use a shared
    directory listing after its root changes" and "holds a new process session directory appearing while old claims
    are rechecked". They already run and pass on macOS and Linux; on Windows they need this task's change.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/sessionLocation.spec.ts`. Expected: FAIL, (a), (b), (c):
  "promise resolved … instead of rejecting".
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/sessionLocation.spec.ts src/engines/kit/transcriptDiscovery.spec.ts src/engines/nativeLocation.golden.spec.ts src/core/transcripts/attach.spec.ts src/engines/transcriptBindings.spec.ts`.
  Expected: PASS.
- [ ] **Step 5:** Commit red (new tests and the two un-skips), then green.

### Task 3: Binding evidence (`nativeFiles.ts`) (landed: `d8f6d9940` red, `79ab19d05` green)

**Files:**
- Modify: `cli/src/engines/kit/nativeFiles.ts` (`directories` :19, `entries` :108-151, `verify` :154-175)
- Test: `cli/src/engines/kit/nativeFiles.spec.ts`, `cli/src/engines/transcriptBindings.spec.ts` (un-skip only)

**Interfaces:**
- Consumes: `sameListingSync` (Task 1).
- Produces: unchanged signatures; `directories` becomes `Map<string, { stamp: string; names: readonly string[] }>`.

In `entries`, an attempt counts only when its route held **and then** `sameListingSync(location.path, names)` is true;
otherwise it is a moved attempt (the existing loop, `entriesLeft` reset, the existing reason after
`ENUMERATION_ATTEMPTS`). The re-list runs only after the route check holds: `create.spec.ts` "redirected during
enumeration" and `nativeInstall.spec.ts` `keepChanging` count `opendirSync` calls per attempt, and a failed attempt
must open the folder once, as today. `verify`, per directory, after its stamp check: `sameListingSync(path, names)` or
`nativeUnavailable('the binding directory pool changed')`. This covers `transcriptBindings`, `core/agents/create.ts`
and `nativeInstall`'s authority checks with no change to them.

**Depends on:** Task 1. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests** in `nativeFiles.spec.ts`, adding a `node:fs` mock whose `lstatSync` and
  `opendirSync` are `vi.fn` passthroughs (the `inChild` cases are unaffected), and a freeze of `lstatSync` for one path
  keyed by its `bigint` option. Each new test writes `file` first (`afterEach` chmods it).
  - (a) `it('lists again an entry added in the same tick as a listing')`: freeze `dir`; the first `opendirSync(dir)`
    answers a real handle whose `readSync`, at its first `null`, writes `join(dir, 'late')` first;
    `new NativeFiles().entries(dir).sort()` equals `['late', 't.jsonl']`.
  - (b) `it('holds a pool that gained an entry in the same tick after its listing')`: freeze `dir`;
    `files.entries(dir)`; write `join(dir, 'late')`; `files.verify()` throws `'directory pool changed'`.
  - (c) `it('lists 4,000 entries again without reaching the entry limit')`: every `opendirSync(dir)` answers a handle
    whose `readSync` yields 4,000 generated names, then `null`; `entries(dir)` has length 4,000. Passes before; fails if
    the re-list draws on `entriesLeft`.
  - In `transcriptBindings.spec.ts`, remove `.skipIf(process.platform === 'win32')` and the two comment lines naming
    #4924 from "repairs a child overwrite only after proving the whole parent pool" (passes on macOS and Linux today;
    on Windows it needs this task's `verify`).
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/nativeFiles.spec.ts`. Expected: FAIL, (a) `['t.jsonl']`
  is not `['late', 't.jsonl']`, (b) the function did not throw.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/nativeFiles.spec.ts src/engines/transcriptBindings.spec.ts src/core/agents/create.spec.ts src/engines/kit/nativeInstall.spec.ts src/core/handoffPublication.spec.ts src/core/handoffPublication.native.spec.ts src/lib/agentHandoff.spec.ts src/engines/kit/controlIdentity.spec.ts src/lib/registry.homes.spec.ts src/lib/controlTranscript.spec.ts`.
  Expected: PASS.
- [ ] **Step 5:** Commit red (new tests and the un-skip), then green.

### Task 4: Hermes store pool (`storePool.ts`) (landed: `0350bef47` red, `0a7fa9720` green)

**Files:**
- Modify: `cli/src/engines/kit/storePool.ts` (`Evidence` :10, `verify` :23-33, the `profiles` listing :77-87)
- Test: `cli/src/engines/kit/storePool.spec.ts`

**Interfaces:**
- Consumes: `sameListingSync` (Task 1).
- Produces: `Evidence` gains `names?: readonly string[]`, set on the `profiles` folder's evidence to every listed
  entry's name.

`verify` re-lists an item that carries `names` after its stamp check, with the same
`unavailable('the native store pool changed during lookup')`. Only the `profiles` item carries names, so the per-query
`verify(store.files)` calls cost nothing more.

**Depends on:** Task 1. **Effort:** high.

- [ ] **Step 1: Write the failing test.** Extend the spec's `control` with a set of frozen paths: the async `stat` mock
  keeps the first answer for such a path and returns it after, and the `statSync` guard returns that same answer.
  `it('holds a profile added in the same tick as the profiles listing')`: `store(home)`;
  `mkdirSync(join(home, 'profiles', 'unwritten'), { recursive: true })`; freeze `join(home, 'profiles')`;
  `control.afterQuery` (once) runs `store(join(home, 'profiles', 'new'))`; `read()` rejects
  `'native store pool changed'`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/storePool.spec.ts`. Expected: FAIL, the promise resolved
  with the default home's row.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/storePool.spec.ts src/hookServer.hermes.spec.ts src/engines/hermesIdentity.golden.spec.ts`.
  Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 5: Exact resume pool (`exactTranscript.ts`) (landed: `47dfcf139` red, `f09025478` green)

**Files:**
- Modify: `cli/src/engines/kit/exactTranscript.ts` (`walk` :110-132, the final check :135-157)
- Test: `cli/src/engines/kit/exactTranscript.spec.ts`

**Interfaces:**
- Consumes: `sameListingSync` (Task 1).

`walk` records each folder it lists (`{ path, names }`, every entry's name; a folder skipped through `visited` is not
listed and records nothing). The final synchronous check re-lists each one after the alias loop and before the proofs
loop, so the selected file stays last; a mismatch throws
`IdentityReadUnavailable('the exact transcript pool changed during lookup')`, and `deadline()` runs before each.

**Depends on:** Task 1. **Effort:** high.

- [ ] **Step 1: Write the failing test.** Add a `node:fs` mock with `statSync` as a `vi.fn` passthrough, and a freeze
  for one path: the mocked `lstat` keeps its first answer and returns it after, and `statSync` of that path returns the
  same answer (the proof was taken by `lstat`).
  `it('holds a transcript added in an already listed folder in the same tick')`: `mkdirSync(path('first'))`;
  `file(path('second', \`${ID}.jsonl\`))`; freeze `path('first')`;
  `lookup([path('first'), path('second')], walk, { accepts: async () => { file(path('first', \`${ID}.jsonl\`)); return true } })`
  rejects `'pool changed'`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/exactTranscript.spec.ts`. Expected: FAIL, resolved with
  `second`'s file.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/exactTranscript.spec.ts src/engines/exactResume.golden.spec.ts src/lib/sessionRepair.spec.ts src/lib/sessionRepair.bounds.spec.ts src/lib/sessionRepair.eager.spec.ts`.
  Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 6: Installation history (`nativeInstall.ts`, macOS and Linux) (landed: `f09747221` red, `ef18ecb70` green)

**Files:**
- Modify: `cli/src/engines/kit/nativeInstall.ts` (`historyCurrent` :289)
- Test: `cli/src/engines/kit/nativeInstall.spec.ts`

**Interfaces:**
- Consumes: `sameListingSync` (Task 1); `entries` (:206), the full listing the examination used.

`historyCurrent = () => historyOwner() && directoryStamp(directory) === stamp && sameListingSync(directory, entries)`.
`historyOwner` (used where this examination itself publishes into the folder) is not changed. Windows never reaches
this file (`core/main.ts` takes `createWindowsInstallations` on win32).

**Depends on:** Task 1. **Effort:** xhigh.

- [ ] **Step 1: Write the failing test.** Extend `fixture` with frozen paths: the mocked `lstatSync` keeps the first
  answer per path and `bigint` option and returns it after.
  `it('holds an installation record added in the same tick as the history listing')`:
  `await controller().ensure('opencode', recipe, environment, 'request', () => true)`; `complete()`; freeze
  `directory`; `fixture.onLstat`, at the first lstat of `join(directory, '00000000.json')` (the loop's read, after the
  listing), writes `join(directory, '00000001.json')` once; `await controller().status('opencode', 'request', () => true)`
  equals `{ complete: false, detail: 'Waiting to confirm current installation ownership.' }`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/nativeInstall.spec.ts`. Expected: FAIL, received
  `{ complete: true }`.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/nativeInstall.spec.ts src/engines/kit/nativeInstallProcess.spec.ts src/engines/nativeLaunchCompatibility.golden.spec.ts`.
  Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 7: PATH folders (`engineBin.ts`) (landed: `3382dd365` red, `1591491f0` green)

**Files:**
- Modify: `cli/src/lib/engineBin.ts` (`candidateNames` :358-395)
- Test: `cli/src/lib/engineBin.pathEntries.spec.ts` (in `WINDOWS_SPECS`, so it also runs on Windows CI);
  `cli/src/lib/engineBin.async.spec.ts` (fixture time only)

**Interfaces:**
- Consumes: `outsideRacyWindow` (Task 1).

`const listedAt = Date.now()` before the first `stat`; `candidateDirectories.set` only when `stamp` is set and
`outsideRacyWindow(Number(before.mtimeMs), listedAt)`. The result is used for this pass either way.

**Depends on:** Task 1. **Effort:** high.

- [ ] **Step 1: Write the failing tests.** In the spec's `node:fs/promises` mock, a hoisted set of frozen folders whose
  `stat` returns its first answer after, and a count of `opendir` calls per folder.
  - (a) `it('finds an engine added to a folder in the same tick as its listing at the next pass')`:
    `const dir = folder('fresh')`; `onPath(dir)`; freeze `dir`; `await found()` equals `[]`; write
    `join(dir, 'codex')` (`mode: 0o700`); `await found()` equals `[join(dir, 'codex')]`.
  - (b) `it('lists a folder whose time is ahead of the clock at every pass')`: `utimesSync(dir, future, future)` with
    `future` 60 s from now; two passes; `opendir` of `dir` called twice.
  - (c) `it('lists a folder older than the racy window once while it does not change')`: times 60 s in the past; two
    passes; `opendir` of `dir` called once. Passes before; holds the steady state.
  - In `engineBin.async.spec.ts` "does not repeat missing-command filesystem probes while PATH directories are
    unchanged", set the 48 folders' times 60 s in the past after `mkdirSync`, so it still tests the cache; no
    assertion changes.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/engineBin.pathEntries.spec.ts`. Expected: FAIL, (a) the second
  pass gives `[]`, (b) `opendir` was called once.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/lib/engineBin.pathEntries.spec.ts src/lib/engineBin.async.spec.ts src/lib/engineBin.spec.ts src/lib/engineBin.nearby.spec.ts src/lib/engineBin.key.spec.ts src/lib/engineBin.shell.spec.ts src/lib/engineBinOpencode.spec.ts`.
  Expected: PASS. An existing case failing only because its folders are fresh gets its folder times set in the past,
  never a changed assertion.
- [ ] **Step 5:** Commit red, then green.

### Task 8: The dial's Codex plugin folder (`dialCodexPluginSetup.ts`) (landed: `1a23f0e62` red, `d52ef5dcc` green)

> Landed with `e41e5e70d` (review fix: test (b) dates the folder at a whole second, kept exactly by NTFS).

**Files:**
- Modify: `cli/src/cable/dialCodexPluginSetup.ts` (`look` :465-526, `swap` :429-461, `statOf` :632-639)
- Test: `cli/src/cable/dialCodexPluginSetup.spec.ts`

**Interfaces:**
- Consumes: `outsideRacyWindow` (Task 1).

`look` takes `Date.now()` before the folder's stat and reads that stat once for both the stamp's folder part and its
mtime. A stamp whose folder mtime is not `outsideRacyWindow` is never matched by a later pass: wherever `look` or the
`swap` it calls would keep it (`stamps.set`, the wait included), it is not kept, so the next pass looks again. A missing
or unreadable folder (`'none'`, `'unread'`) has no mtime and is kept as today. `Date.now()`, not `deps.now()`: the
folder's mtime is wall-clock time, and the rig's `deps.now` is a clock of its own that starts at 0. The `said` state
already keeps a wait from being logged again.

**Depends on:** Task 1. **Effort:** high.

- [ ] **Step 1: Write the failing tests.** The rig's installs are old, as every real install is by the next pass:
  `fakeCodex`'s `plugin add` and `installCarried` call `touch(home)` after making the folder, as does any case that
  makes or remakes an installed folder itself. Add a `node:fs` mock whose `statSync` is a passthrough with a hoisted
  set of frozen paths (first answer returned after).
  - (a) `it('looks again at a plugin folder changed in the same tick as a look')`: `rig()`, one home, `pass()`;
    `utimesSync(installedRoot(home), now, now)`; freeze `installedRoot(home)`; `pass()`; `r.trust.mockClear()`;
    write a file directly in `installedRoot(home)`; `pass()`; `r.trust` was called with `home` (once, or twice if the
    changed copy is swapped and looked at again in that pass).
  - (b) `it('a folder inside the racy window is looked at once more, then kept, with no codex step but its version')`:
    `const at = clocks(r)`; one home, `pass()`; `utimesSync(installedRoot(home), new Date(), new Date())`; `pass()` and
    `pass()` each call `r.trust` once; `at(RACY_WINDOW_MS)`; `pass()` calls it once; `pass()` calls it not at all; the
    home's `codex` calls over those passes are only `'--version'`.
- [ ] **Step 2:** `cd cli && npx vitest run src/cable/dialCodexPluginSetup.spec.ts -t "racy window|same tick"`.
  Expected: FAIL, `r.trust` called 0 times on the pass after the stamp was taken.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `cd cli && npx vitest run src/cable/dialCodexPluginSetup.spec.ts src/cable/dialSetup.spec.ts`.
  Expected: PASS, every existing case with its assertions unchanged.
- [ ] **Step 5:** Commit red (the rig's old installs and the two tests), then green.

---

## Change 1: list again only when the stamp cannot tell (spec `40a68cf4e`, approach 4)

Base: branch head `40a68cf4e`. Tasks 9-15 build on the landed Tasks 1-8 in new commits; no landed task needs a
revert task. The re-list each evidence place calls stays, behind the rule. The caches need no code change: both
already take `Date.now()` just before the stat that makes their stamp (`engineBin.ts` `listedAt` before
`stat(directory)`, `dialCodexPluginSetup.ts` `lookedAt` before `statOf(root)`) and decide when they record it, so a
kept stamp is judged by its own time. They keep calling `outsideRacyWindow`, the predicate `listingHeld*` use.

**The landed red tests under the rule.** Each freezes a folder that the test made or touched within the same test
step, milliseconds before the stamp, so its frozen mtime is inside the window and the re-list still runs and still
catches the addition. None changes:

| Landed red test | Under the rule |
|---|---|
| Task 1 (a)-(d), `identityScan.spec.ts` `describe.each` | Unchanged in Task 9; Task 15 calls them through `listingHeld*` with a stamp inside the window, assertions unchanged |
| Task 1 (e) `outsideRacyWindow` | Unchanged |
| Task 2 (a)-(c), the two un-skipped `sessionLocation.spec.ts` tests | Unchanged: `cursor`/`lock` make the root just before |
| Task 2 (d) 4,000 groups | Unchanged: its root is missing (`mtimeMs: null`), so it is still listed again and still proves the re-list draws no budget |
| Task 3 (a)-(c), the un-skipped `transcriptBindings.spec.ts` test | Unchanged: `dir` and `file` are made in `beforeEach` |
| Task 4 | Unchanged: `profiles/unwritten` is made just before `read()` |
| Task 5 | Unchanged: `path('first')` is made just before the lookup |
| Task 6 | Unchanged: `ensure` and `complete()` write the history just before `status` |
| Tasks 7 (a)-(c), 8 (a)-(b), the dated fixtures in `engineBin.async.spec.ts` and the dial's rig | Unchanged: the caches' code does not change |

### Task 9: One helper for the rule (`identityScan.ts`)

**Files:**
- Modify: `cli/src/engines/kit/identityScan.ts` (`RACY_WINDOW_MS` and `outsideRacyWindow` docs, new `listingHeld*`)
- Test: `cli/src/engines/kit/identityScan.spec.ts`

**Interfaces:**
- Produces:
  - `outsideRacyWindow(mtimeMs: number, stampedAt: number): boolean`: body unchanged
    (`stampedAt - mtimeMs >= RACY_WINDOW_MS`), its parameter renamed from `listedAt`. Its doc states the one rule
    (spec "One rule"): the stamp's own time, a kept stamp's recorded time, an mtime ahead of the clock inside, the 2 s
    clock-lag assumption, #4924.
  - `listingHeld(path: string, names: readonly string[], mtimeMs: number | null, stampedAt: number): Promise<boolean>`
  - `listingHeldSync(path: string, names: readonly string[], mtimeMs: number | null, stampedAt: number): boolean`

  `mtimeMs` is the stamp's folder mtime, `null` when the stamp saw no folder. True without opening the folder when
  `mtimeMs !== null && outsideRacyWindow(mtimeMs, stampedAt)`; otherwise `sameListing(path, names)` /
  `sameListingSync(path, names)`. `sameListing*` stay exported until Task 15.

**Depends on:** none. **Effort:** high.

- [ ] **Step 1: Write the failing tests** in `identityScan.spec.ts`: a `describe.each` over `listingHeld` and
  `listingHeldSync` (wrapped to a promise), each with its opener (`fsp.opendir` / `fs.opendirSync`, already `vi.fn`
  passthroughs); `const now = Date.now()`; `root` holds `a`, `b`, `c` (the existing `beforeEach`).
  - (f) `it('holds a listing without opening a folder whose time is outside the racy window')`:
    `held(root, ['x'], now - RACY_WINDOW_MS, now)` is true (wrong names, so no listing was read); the opener was not
    called with `root`.
  - (g) `it('lists again a folder whose time is inside the window, ahead of the clock or unknown')`: for each of
    `now - RACY_WINDOW_MS + 1`, `now + 60_000` and `null`: `held(root, ['x'], mtime, now)` is false and
    `held(root, ['a', 'b', 'c'], mtime, now)` is true; the opener was called 6 times with `root`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/identityScan.spec.ts`. Expected: FAIL, `listingHeld is not
  a function`.
- [ ] **Step 3:** Implement the two exports and the docs.
- [ ] **Step 4:** `cd cli && npx vitest run src/engines/kit/identityScan.spec.ts src/lib/engineBin.pathEntries.spec.ts src/cable/dialCodexPluginSetup.spec.ts && npm run typecheck`.
  Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 10: Session locations under the rule (`sessionLocation.ts`)

**Files:**
- Modify: `cli/src/engines/kit/sessionLocation.ts` (`groupProofs`, `transcriptGroups`, `locateTranscript`'s root check,
  `locateProcessSession` newest-lock)
- Test: `cli/src/engines/kit/sessionLocation.spec.ts`

**Interfaces:**
- Consumes: `listingHeld` (Task 9).
- Produces: `groupProofs` values become `{ root, signature, names, mtimeMs: number | null, stampedAt: number }`.

`transcriptGroups` and newest-lock take `const stampedAt = Date.now()` just before `inspect(root)` and keep that
stat; their root checks call `listingHeld(root, names, first?.mtimeMs ?? null, stampedAt)` in place of
`sameListing(root, names)`. `transcriptGroups` stores both in the proof; `locateTranscript` passes the proof's, so a
shared listing is judged by the time it was taken. The three comments say the root is listed again only when its
stamp cannot tell (#4924).

**Depends on:** Task 9. **Effort:** high.

- [ ] **Step 1: Write the failing tests.** `const past = new Date(Date.now() - 60_000)`; count
  `vi.mocked(fs.opendir).mock.calls` whose first argument is the root.
  - (e) `it('proves a root older than the racy window with its one listing')`: `const path = cursor('first')`;
    `utimesSync(join(root, CURSOR_TRANSCRIPT.root), past, past)`; `vi.mocked(fs.opendir).mockClear()`;
    `groups = await transcriptGroups(root, CURSOR_TRANSCRIPT)`;
    `locateTranscript(CURSOR_TRANSCRIPT, root, A, { groups })` resolves to `path`; the root was opened once.
  - (f) `it('proves a session root older than the racy window with its one listing')`: `lock(A, 3000)`;
    `utimesSync(join(root, COPILOT_PROCESS_SESSION.root), past, past)`; `mockClear()`; `copilot()` resolves to `A`;
    the root was opened once.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/sessionLocation.spec.ts`. Expected: FAIL, (e) opened 3
  times, (f) 2 times.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Task 2's Step 4 command. Expected: PASS, every landed test unchanged.
- [ ] **Step 5:** Commit red, then green.

### Task 11: Binding evidence under the rule (`nativeFiles.ts`)

**Files:**
- Modify: `cli/src/engines/kit/nativeFiles.ts` (`directories`, `entries`' attempt loop, `verify`)
- Test: `cli/src/engines/kit/nativeFiles.spec.ts`

**Interfaces:**
- Consumes: `listingHeldSync` (Task 9).
- Produces: unchanged signatures; `directories` values become
  `{ stamp: string; names: readonly string[]; mtimeMs: number; stampedAt: number }`.

Each attempt takes `const stampedAt = Date.now()` just before `before = lstatSync(location.path, { bigint: true })`;
the attempt counts when its route held and `listingHeldSync(location.path, names, Number(before.mtimeMs), stampedAt)`
(the order stays: no second open for an attempt that moved). `verify`, after its stamp check, asks
`listingHeldSync(path, names, mtimeMs, stampedAt)` with the values `entries` recorded. `transcriptBindings`,
`core/agents/create.ts` and `nativeInstall` follow with no change.

**Depends on:** Task 9. **Effort:** high.

- [ ] **Step 1: Write the failing test** in the `describe('a folder whose stamp cannot move')` (its `beforeEach` writes
  `file`): (d) `it('lists a folder older than the racy window once, for its entries and its verify')`:
  `const past = new Date(Date.now() - 60_000)`; `utimesSync(dir, past, past)`; `const files = new NativeFiles()`;
  `files.entries(dir)` equals `['t.jsonl']`; `files.verify()` does not throw; `vi.mocked(fs.opendirSync)` was called
  with `dir` once.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/nativeFiles.spec.ts`. Expected: FAIL, called 3 times.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Task 3's Step 4 command. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 12: Hermes store pool under the rule (`storePool.ts`)

**Files:**
- Modify: `cli/src/engines/kit/storePool.ts` (`Evidence`, `verify`, the `profiles` listing)
- Test: `cli/src/engines/kit/storePool.spec.ts`

**Interfaces:**
- Consumes: `listingHeldSync` (Task 9).
- Produces: `Evidence.names?` becomes
  `listing?: { names: readonly string[]; mtimeMs: number | null; stampedAt: number }`, set on the `profiles` item only.

`const stampedAt = Date.now()` just before `inspect(profiles, 'directory')`, whose stat gives `mtimeMs`
(`?? null` when missing). `verify` asks `listingHeldSync(item.path, …listing)` for an item with a `listing`, with the
same reason.

**Depends on:** Task 9. **Effort:** medium.

- [ ] **Step 1: Write the failing test.** The spec's `node:fs` mock gains `opendirSync: vi.fn(fs.opendirSync)`.
  `it('proves a profiles folder older than the racy window without listing it again')`: `store(home)`;
  `store(join(home, 'profiles', 'one'), [other])`; `utimesSync(join(home, 'profiles'), past, past)` with `past` 60 s ago;
  `read()` resolves; `opendirSync` was not called with `join(home, 'profiles')`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/storePool.spec.ts`. Expected: FAIL, called 2 times (the
  pool's check and `verifyResult`).
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Task 4's Step 4 command. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 13: Exact resume pool under the rule (`exactTranscript.ts`)

**Files:**
- Modify: `cli/src/engines/kit/exactTranscript.ts` (`listings`, `walk`, the final check's listing loop)
- Test: `cli/src/engines/kit/exactTranscript.spec.ts`

**Interfaces:**
- Consumes: `listingHeldSync` (Task 9).

`walk` takes `const stampedAt = Date.now()` before `inspect(path)` (earlier than the stat, so never later than the
stamp's own time) and records `{ path, names, mtimeMs: info.mtimeMs, stampedAt }`; the final loop asks
`listingHeldSync` with them, same reason, `deadline()` before each.

**Depends on:** Task 9. **Effort:** medium.

- [ ] **Step 1: Write the failing test.** The spec's `node:fs` mock gains `opendirSync: vi.fn(actual.opendirSync)`,
  reset to the real one in `beforeEach`. `it('proves a folder older than the racy window without listing it again')`:
  `const found = file(path('first', \`${ID}.jsonl\`))`; `utimesSync(path('first'), past, past)` with `past` 60 s ago;
  `lookup([path('first')], walk)` resolves to `found`; `opendirSync` was not called with `path('first')`.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/exactTranscript.spec.ts`. Expected: FAIL, called once.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Task 5's Step 4 command. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 14: Installation history under the rule (`nativeInstall.ts`)

**Files:**
- Modify: `cli/src/engines/kit/nativeInstall.ts` (the examination's `stamp` and `historyCurrent`)
- Test: `cli/src/engines/kit/nativeInstall.spec.ts`

**Interfaces:**
- Consumes: `listingHeldSync` (Task 9); `NativeFiles.entries` under the rule (Task 11).

`const stampedAt = Date.now(), history = lstatSync(directory, { bigint: true }), stamp = version(history)` in place of
`directoryStamp(directory)`; `historyCurrent` asks
`listingHeldSync(directory, entries, Number(history.mtimeMs), stampedAt)`.

**Depends on:** Tasks 9 and 11 (the test counts the examination's own listing, made through `NativeFiles.entries`,
which lists once only after Task 11). **Effort:** high.

- [ ] **Step 1: Write the failing test.** The `opendirSync` mock passes the path: `fixture.onDirectoryOpen?.(String(args[0]))`
  (type `(path: string) => void`; `keepChanging` ignores it).
  `it('proves a history older than the racy window with its one listing')`:
  `await controller().ensure('opencode', recipe, environment, 'request', () => true)`; `complete()`;
  `utimesSync(directory, past, past)` with `past` 60 s ago; `fixture.onDirectoryOpen` collects paths;
  `await controller().status('opencode', 'request', () => true)` equals `{ complete: true }`; `directory` was opened
  once.
- [ ] **Step 2:** `cd cli && npx vitest run src/engines/kit/nativeInstall.spec.ts`. Expected: FAIL, opened more than once (the
  examination's listing, its re-list in `NativeFiles.entries`, and `historyCurrent`'s re-lists).
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Task 6's Step 4 command. Expected: PASS.
- [ ] **Step 5:** Commit red, then green.

### Task 15: One way to list again (`identityScan.ts`)

**Files:**
- Modify: `cli/src/engines/kit/identityScan.ts` (`sameListing`, `sameListingSync` lose `export`)
- Test: `cli/src/engines/kit/identityScan.spec.ts` (the landed `describe.each` reaches them through `listingHeld*`)

No behavior changes, so no red test; one commit. The landed `describe.each`'s `same` wrappers become
`listingHeld(path, names, Date.now(), Date.now())` and the sync one (a folder changed just now, so it is listed);
every case and assertion stays. Then no module but `identityScan.ts` can list again without the rule.

**Depends on:** Tasks 10-14 (no caller of `sameListing*` may remain). **Effort:** medium.

- [ ] **Step 1:** `grep -rn "sameListing" cli/src --include=*.ts` names only `identityScan.ts` and its spec; make the
  change.
- [ ] **Step 2:** `cd cli && npm run typecheck && npx vitest run src/engines/kit/identityScan.spec.ts`. Expected:
  PASS, every case as before.
- [ ] **Step 3:** Commit.

---

## Verification

**V1. The branch on macOS.** In `cli/`: `npm run typecheck`; every spec run in Tasks 1-15 together, plus
`src/architecture.spec.ts` and `src/testing/coreSpecs.spec.ts`. Expected: PASS. `grep -rn sameListing cli/src` names
only `identityScan.ts` and its spec (Task 15). `git diff origin/main --stat` shows
no change to `cli/src/engines/kit/homeAdoption.ts` (spec place 5: its `names()` already lists by path a second time,
#4927) nor to `cli/src/architecture.coreFiles.txt`.

**V2. The core's gate.** `python3 scripts/local-checks.py --list cli/src/engines/kit/identityScan.ts cli/src/engines/kit/sessionLocation.ts cli/src/engines/kit/nativeFiles.ts cli/src/engines/kit/storePool.ts cli/src/engines/kit/exactTranscript.ts cli/src/engines/kit/nativeInstall.ts cli/src/lib/engineBin.ts cli/src/cable/dialCodexPluginSetup.ts cli/src/engines/transcriptBindings.spec.ts cli/src/architecture.coreSpecs.txt`
prints `cli-core` (`npm run test:core`, cwd `cli`, macOS). Run it once on the final head on macOS and record its
receipt in the PR: seven touched files are in `architecture.coreFiles.txt`, and `architecture.coreSpecs.txt` changes.
Each file stays within its `coverage-baseline.core.json` counts. Change 1 adds no file and no spec to either list.
The gate waits on #4982 on `main` (`sqliteBuiltin` coverage on Node 24.22.2): rebase the branch on `main` once #4982
has landed, rerun Change 1's spec commands, then run the gate on that head.

**V3. Windows in PR CI.** PR CI selects `windows-e2e` (the branch changes `cli/src/cable/`, `sessionLocation.ts`,
`engineBin.ts` and `transcriptBindings.spec.ts`). Both legs (x64, arm64) run `sessionLocation.spec.ts`,
`transcriptBindings.spec.ts` and `engineBin.pathEntries.spec.ts` on Windows: the three un-skipped tests, Task 7's
tests and Task 10's (e), (f) must pass there (a folder dated 60 s back is far from NTFS's rounding at the edge). No change to `scripts/ci-plan.py` or `windows.yml` (decision 2): the red tests freeze the
stat, so they prove the logic on any OS, and Linux PR CI (ext4's coarse folder times) runs them all.

**V4. The Dell, in its turn (phase 4).** Change 1: a head-only rerun by Builder04 on the final head, compared with
the base logs and numbers the first Dell run recorded; the base is not run again. `ssh DELL@172.168.20.15`, a shared
machine: ask for the turn. As in the
2026-12-09 trusted-state plan's V1: copy the tree (`git archive`, no `.git`) at the base `4337f971d` and at the final
head into a new folder `<T>` in DELL's temp folder, with a throwaway profile beside it (`USERPROFILE`, `HOME`,
`APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP` under `<T>\home`, `GIT_CEILING_DIRECTORIES=<T>`); `npm ci` in `cli`.
- Specs not in Windows CI, at the head: `npx vitest run src/engines/kit/identityScan.spec.ts src/engines/kit/nativeFiles.spec.ts src/engines/kit/storePool.spec.ts src/engines/kit/exactTranscript.spec.ts src/lib/engineBin.async.spec.ts src/cable/dialCodexPluginSetup.spec.ts --maxWorkers=1`.
  A failure is this branch's only if the same case passes at the base; record both logs.
- Then V5's numbers on Windows. Remove `<T>` by its exact name after.

**V5. Cost, before and after (hot paths), on macOS and on the Dell.** A throwaway `tsx` script in the scratchpad (on
the Dell in `<T>`), not committed, importing from `cli/src`, run on an idle machine against the base tree and the
head tree with the same Node (record `node -v`). It builds its fixtures in a temp folder, sets every fixture folder's
times 60 s in the past (so the caches apply), and times 20 warm-up then 200 runs of each, reporting median and p95
(`performance.now()`), before, after and the change in percent:

| Request (whole) | Per function beside it | Fixture sizes |
|---|---|---|
| A discovery sweep: `transcriptGroups` once, then `locateTranscript` for 1 and for 10 pending ids sharing the groups (as `TranscriptDiscovery.sweep`) | `transcriptGroups`; one `locateTranscript`; `locateProcessSession` newest-lock | Cursor layout, 50 / 500 / 4,000 project groups; Copilot `session-state`, 50 / 500 sessions |
| A binding: `savedTranscriptEvidence('codex', id, childPath)` then its `verify()` (the parent-pool repair) | `NativeFiles.entries`; `NativeFiles.verify` | Codex `sessions/YYYY/MM/DD`: 30 days × 10 rollouts, 365 days × 20 |
| A resume repair: `findResumedTranscript('codex', id)` and `('claude', id)`; `findLiveSession('hermes', cwd, since)` | `exactTranscript`; `readStorePool` | Codex 100 / 1,000 / 4,000 rollouts; Claude 100 / 1,000 projects; Hermes 1 / 16 / 64 profiles each with a `state.db` |
| One `engineBin` pass: `agentCommandOwnershipSnapshotAsync()`, cold (fresh module) and warm (second pass) | `opendir` calls per warm pass (must be 0 more for unchanged old folders) | the machine's own PATH; a PATH of 128 folders × 50 files |

Threshold (leader): the whole request may grow by a few percent at most. Above that on any one, tell the leader
before landing. The PR opens with the macOS numbers; `ready-to-merge` waits for the Dell's.

Change 1: rerun on macOS, the new head against the base `4337f971d`, with the throwaway script
`/private/tmp/claude-502/-Users-macken-harnesses-openharness/9da61c78-0a3b-4c10-976d-48a53c4baed7/scratchpad/v5-timing.ts`
(one tree each, `--tree`, `--work`, `--out`, then `--compare base.json head.json`). Its fixtures are dated 60 s in the
past, outside the window: they measure the steady state, where the evidence places now list nothing extra, so each
whole request should be within the threshold. The report says so, and that a folder changed in the last 2 s still
costs one listing more, as the first run measured (+40% on a binding). The Dell's numbers: V4's head-only rerun.

**What PR CI does not run** ([the list](../validation-and-release.md#what-pr-ci-does-not-run)):
- CLI per-file coverage gates: `npm run test:core` (V2).
- The full CLI end-to-end suite: once on the branch, **Actions → CLI end to end → Run workflow** (real daemon,
  private tmux, fake engines; no account, no production). Discovery and binding are user-facing flows, and the end to
  end suite has found every race fixed in the core so far (`cli/src/core/AGENTS.md`).
- Codex hook trust: once on the branch, **Actions → Codex hook trust → Run workflow** with `cli_ref` empty, because
  `cli/src/cable/dialCodexPluginSetup.ts` changes. Its summary names each Codex version's result.
- Both by hand on the final head (after Change 1), even if they ran on an earlier head.
- The rest: none, no area touched.

**Local gates:** V2's `--list` command; `cli-core` is the only one.

No backend, account or production is involved; no check needs the user.

## Decisions on the draft (leader, 2026-12-09)

1. Fixture folders a test just made sit inside the 2 s racy window: the dial's rig and `engineBin.async.spec.ts`'s
   PATH folders are dated in the past with `utimesSync`, and no assertion changes. Each such spec says why in a
   comment (a fresh folder sits inside the racy window, #4924).
2. No change to `windows.yml` or `scripts/ci-plan.py` in this PR: the specs outside `WINDOWS_SPECS` run on the Dell
   (V4).

## Decisions for Change 1 (leader, 2026-12-09)

3. Option 1: list again only when the stamp's folder mtime is inside the racy window of the stamp's own time
   (`Date.now()` just before the stat that made it; a kept stamp's recorded time). An mtime ahead of the clock is
   inside.
4. One rule in one helper in `identityScan.ts`, used by every proof point and both caches; no copy per call site.
5. Every landed red test stays, its frozen mtime inside the window; one new test per evidence place that a folder
   outside the window is not listed again, red against `40a68cf4e`.
6. Existing specs stay green; no new error kind or copy; the re-list stays bounded by length+1 with no budget draw;
   `homeAdoption.ts` untouched; no Windows CI list change.

Builder's call (Change 1): the boundary stays `>=` (an mtime exactly 2,000 ms older than the stamp's time is outside
the window), as Task 1 landed it. An entry added at or after the stamp's time `t` gets an mtime above `t - 2000` even
at FAT's 2 s resolution, so it differs from an mtime at or below `t - 2000`. No landed test changes.
