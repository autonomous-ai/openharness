# A folder's stamp cannot prove no entry was added (#4924) Implementation Plan

> **For agentic workers:** execute with [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Every place that trusts a folder's stat to see a new child sees it on every platform: evidence places list
the folder again and compare names, the two caches keep a listing only when the folder's mtime is at least 2 s older
than the listing.

**Architecture:** Two small shared pieces in `cli/src/engines/kit/identityScan.ts` (already loaded by the core, so no
new core file): `sameListing`/`sameListingSync`, a re-list bounded by the listing it checks, and `RACY_WINDOW_MS` with
`outsideRacyWindow`. Each evidence place keeps its stat checks and adds the re-list at its proof point, throwing its own
existing reason. `lib/engineBin.ts` and `cable/dialCodexPluginSetup.ts` keep a stamp only outside the racy window.
`homeAdoption.ts` is not changed.

**Tech Stack:** TypeScript on Node, vitest; macOS (this Mac), Linux (PR CI), Windows (PR CI `windows-e2e`, the Dell).

**Spec:** [docs/plans/2026-12-09-windows-folder-signature-design.md](2026-12-09-windows-folder-signature-design.md)

## Global Constraints

- One way on every platform: no `process.platform` test in any change.
- Evidence places keep every stat, signature and stamp check (dev/ino identity included) and add the re-list after
  them, at the proof point, before the selected file's last check.
- Names are compared as a set, order ignored; entry types are not compared.
- The re-list reads at most the checked listing's length plus one entry (one more is a mismatch) and draws on no
  lookup budget (`identityScanBudget`, `NativeFiles.entriesLeft`): `sameListing*` take no budget.
- A mismatch throws the place's existing reason, verbatim: `the native directory list changed during lookup`,
  `the native session directories changed during lookup`, `the binding directory pool changed`, `a binding directory
  or ancestor changed during enumeration` (after `ENUMERATION_ATTEMPTS`), `the native store pool changed during
  lookup`, `the exact transcript pool changed during lookup`, `Waiting to confirm current installation ownership.`
  No new error kind, copy or log line.
- Caches: `RACY_WINDOW_MS = 2_000`, against `Date.now()` taken at the start of the read, before its first stat. A
  stamp is kept only when `outsideRacyWindow(mtimeMs, listedAt)`; a mtime ahead of the clock is never kept.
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

---

### Task 1: The re-list and the racy window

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

### Task 2: Session locations (`sessionLocation.ts`)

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

### Task 3: Binding evidence (`nativeFiles.ts`)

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

### Task 4: Hermes store pool (`storePool.ts`)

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

### Task 5: Exact resume pool (`exactTranscript.ts`)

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

### Task 6: Installation history (`nativeInstall.ts`, macOS and Linux)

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

### Task 7: PATH folders (`engineBin.ts`)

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

### Task 8: The dial's Codex plugin folder (`dialCodexPluginSetup.ts`)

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

## Verification

**V1. The branch on macOS.** In `cli/`: `npm run typecheck`; every spec run in Tasks 1-8 together, plus
`src/architecture.spec.ts` and `src/testing/coreSpecs.spec.ts`. Expected: PASS. `git diff origin/main --stat` shows
no change to `cli/src/engines/kit/homeAdoption.ts` (spec place 5: its `names()` already lists by path a second time,
#4927) nor to `cli/src/architecture.coreFiles.txt`.

**V2. The core's gate.** `python3 scripts/local-checks.py --list cli/src/engines/kit/identityScan.ts cli/src/engines/kit/sessionLocation.ts cli/src/engines/kit/nativeFiles.ts cli/src/engines/kit/storePool.ts cli/src/engines/kit/exactTranscript.ts cli/src/engines/kit/nativeInstall.ts cli/src/lib/engineBin.ts cli/src/cable/dialCodexPluginSetup.ts cli/src/engines/transcriptBindings.spec.ts cli/src/architecture.coreSpecs.txt`
prints `cli-core` (`npm run test:core`, cwd `cli`, macOS). Run it once on the final head on macOS and record its
receipt in the PR: seven touched files are in `architecture.coreFiles.txt`, and `architecture.coreSpecs.txt` changes.
Each file stays within its `coverage-baseline.core.json` counts.

**V3. Windows in PR CI.** PR CI selects `windows-e2e` (the branch changes `cli/src/cable/`, `sessionLocation.ts`,
`engineBin.ts` and `transcriptBindings.spec.ts`). Both legs (x64, arm64) run `sessionLocation.spec.ts`,
`transcriptBindings.spec.ts` and `engineBin.pathEntries.spec.ts` on Windows: the three un-skipped tests and Task 7's
tests must pass there. No change to `scripts/ci-plan.py` or `windows.yml` (decision 2): the red tests freeze the
stat, so they prove the logic on any OS, and Linux PR CI (ext4's coarse folder times) runs them all.

**V4. The Dell, in its turn (phase 4).** `ssh DELL@172.168.20.15`, a shared machine: ask for the turn. As in the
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

**What PR CI does not run** ([the list](../validation-and-release.md#what-pr-ci-does-not-run)):
- CLI per-file coverage gates: `npm run test:core` (V2).
- The full CLI end-to-end suite: once on the branch, **Actions → CLI end to end → Run workflow** (real daemon,
  private tmux, fake engines; no account, no production). Discovery and binding are user-facing flows, and the end to
  end suite has found every race fixed in the core so far (`cli/src/core/AGENTS.md`).
- Codex hook trust: once on the branch, **Actions → Codex hook trust → Run workflow** with `cli_ref` empty, because
  `cli/src/cable/dialCodexPluginSetup.ts` changes. Its summary names each Codex version's result.
- The rest: none, no area touched.

**Local gates:** V2's `--list` command; `cli-core` is the only one.

No backend, account or production is involved; no check needs the user.

## Decisions on the draft (leader, 2026-12-09)

1. Fixture folders a test just made sit inside the 2 s racy window: the dial's rig and `engineBin.async.spec.ts`'s
   PATH folders are dated in the past with `utimesSync`, and no assertion changes. Each such spec says why in a
   comment (a fresh folder sits inside the racy window, #4924).
2. No change to `windows.yml` or `scripts/ci-plan.py` in this PR: the specs outside `WINDOWS_SPECS` run on the Dell
   (V4).
