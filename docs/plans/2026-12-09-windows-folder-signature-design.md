# A folder's stamp cannot prove no entry was added (#4924)

## Intent

Several places use a folder's stat (size, mtime, ctime, built into a "signature", "stamp" or "version") as proof
that no entry was added to the folder while the code listed or used it. On Windows a folder's size is always 0 and
its times move once per clock tick (about 15.6 ms), so an entry added within that tick leaves the stamp unchanged
and goes unseen. The probe in #4919 missed 494 of 500 additions made less than a tick apart. Linux ext4 has the
same hole on a smaller scale, because its folder times come from a coarse kernel clock and its folder size does
not change per entry.

The fix makes each place see the new entry on every platform, the same way (no `win32` branch). Red tests
reproduce the miss without load. The three Windows skips that #4919 added for this issue come out.

## Goals

- Every place in production code that trusts a folder's stamp to see a new child sees it, on every platform.
- Red tests that fail before the fix on any OS, with no load or timing: they freeze the folder's stat, as one
  Windows tick does, while a child appears.
- The three skips naming #4924 removed:
  - `cli/src/engines/kit/sessionLocation.spec.ts`: "does not use a shared directory listing after its root
    changes" and "holds a new process session directory appearing while old claims are rechecked";
  - `cli/src/engines/transcriptBindings.spec.ts`: "repairs a child overwrite only after proving the whole parent
    pool".
- Numbers before and after on the request paths, on macOS and on Windows (the Dell, in its turn).

## Non-goals

- No change to file stamps (a regular file's size/mtime), which can see appended bytes. That gap is a separate
  cause.
- No change to dev/ino identity checks, alias (symlink) stamps, or folder mtimes used as an age.
- No new error kinds or copy. A hold reuses each place's existing "changed during lookup" reason.

## Anti-goals

- A fix that holds lookups that pass today when nothing changed (a false hold on a busy but unchanged folder).
- A noticeable cost on a hot path. Leader's condition: a re-list that costs more than a few percent on a hot path
  goes to the leader before it lands.

## Approaches

1. **Chosen (leader, 2026-12-09):** fix all eight places, on every platform, one way.
   - Evidence places list the folder again and compare the names. The stamp checks stay, so every change they
     catch today is still caught, plus the missed entry.
   - Caches use git's "racily clean" rule: a listing is reused only when the folder's mtime is older than the
     listing by more than the racy window; otherwise the folder is listed again on the next pass.
2. Windows only: keep the stamps and re-list only when `process.platform === 'win32'`. Rejected: a second way to do
   the same thing, and the Linux coarse clock keeps the hole.
3. Replace stamps with a listing everywhere, dropping size/mtime/ctime. Rejected: a folder replaced by another with
   the same names would no longer be caught where only the stamp caught it. That would be a new hole.
4. **Refinement after the macOS cost run (leader, 2026-12-09):** approach 1 listed every proven folder again on
   every lookup, which cost +40% on a binding. Evidence places now list again only when the stamp cannot tell: the
   folder's mtime is inside the racy window of the stamp's own time. That is the caches' rule, so one rule and one
   helper serve both.

## Design

### One rule: the stamp proves nothing was added only outside the racy window

A folder's stamp (its stat signature) proves no entry was added since it was taken only when the folder's mtime was
already more than `RACY_WINDOW_MS` (2,000 ms) older than the stamp's own time, which is `Date.now()` taken just
before the stat that made the stamp. For a cached stamp, that is when the cache recorded it, not when the current
lookup starts. Otherwise the folder is listed again (leader, 2026-12-09, after the macOS cost run).

Why it holds: an entry added after the stamp sets the folder's mtime to the time of the addition, which is later
than the stamp's time and so more than 2 s after an mtime outside the window. The stamp then changes, on Windows
too. The clock assumption: the filesystem's clock does not lag this machine's by more than 2 s. A network drive
whose clock lags more could still miss an entry, as the caches already assume. An mtime ahead of the clock counts as
inside the window.

The window covers a Windows tick (15.6 ms), Linux's coarse clock and FAT's 2 s mtime resolution. The rule lives in
one helper in `engines/kit/identityScan.ts`, used by every proof point and both caches. It is not copied per call
site.

### Evidence places

A folder whose listing is evidence is proven unchanged when two things hold:
- its stat signature is unchanged (as today);
- the rule above holds for the stamp taken before the listing. If it does not, a listing taken at the proof point
  must name the same entries as the listing the code used. The names are compared sorted; the type of each entry
  is not compared, because the per-entry checks already cover it.

So a folder that last changed more than 2 s before the lookup costs nothing extra, the steady state. Only a folder
that changed within the window is listed again.

A different listing throws the place's existing error (same reason text), so callers see exactly what they see
today when the stamp changes. The re-list uses the same bounded iterator but does not draw on the lookup's entry
budget (`identityScanBudget`, `NativeFiles.entriesLeft`). Instead it is bounded by the listing it checks: it stops
after that listing's length plus one entry, and one more entry is a mismatch. So no lookup that passes today fails
on the entry limit, and the extra work per folder is at most the size of the listing already made (builder's call,
after the builder check; leader agreed, 2026-12-09).

The re-list is synchronous where the place's final check must be synchronous (`nativeFiles`, `storePool`,
`exactTranscript`, `nativeInstall`), and asynchronous in `sessionLocation`.

### Caches

A cache keyed on a folder's stamp stores an entry only when the rule above holds for the stamp, its time taken just
before the listing's first stat. Otherwise the result is used for this pass but not cached, so the next pass lists
the folder again.

### Per place: the change and what a reader sees differently

Every "list again" below runs only when the rule above says the stamp cannot tell.

Here "a reader" means whoever reads the path's result: the daemon's discovery and binding logic, and through it the
person.

1. **`engines/kit/sessionLocation.ts`**
   - `transcriptGroups`: after the listing, list the root again and compare names. The proof kept in `groupProofs`
     carries the names too.
   - `locateTranscript`: its final root check lists the root again and compares with the proof's names.
   - `locateProcessSession` (newest-lock): its final root check lists the root again and compares names.
   - Seen differently: a transcript group or session folder added during a lookup now holds that lookup ("changed
     during lookup"), and the next poll or request finds it. It used to be missed until something else touched the
     folder. Nothing else changes.
2. **`engines/kit/nativeFiles.ts`**
   - `entries`: an attempt counts only when a second listing after it names the same entries (together with the
     existing ancestor-route check). The existing retry loop (`ENUMERATION_ATTEMPTS`) covers a mismatch.
   - `verify`: for each listed folder, also list again and compare with the names `entries` returned.
   - This covers `transcriptBindings` (parent-pool repair), `core/agents/create.ts` (the empty-folder check) and
     `nativeInstall`'s authority check.
   - Seen differently: a binding repair, agent creation or installation check during which an entry appeared is held
     with the existing reason and retried, instead of passing on an incomplete pool. Nothing else changes.
3. **`engines/kit/storePool.ts`** (`readStorePool`, Hermes)
   - The `profiles` folder's evidence also carries the sorted profile names. `verify` lists it again synchronously
     and compares.
   - Seen differently: a Hermes profile added during a lookup holds that lookup ("native store pool changed"), and
     the next poll includes it.
4. **`engines/kit/exactTranscript.ts`** (`walk`, Codex and Pi resume repair)
   - Each walked folder's proof carries its listing's names. The final synchronous check lists each one again and
     compares.
   - Seen differently: a transcript added during a resume repair holds the repair ("exact transcript pool changed"),
     instead of picking one of two candidates.
5. **`engines/kit/homeAdoption.ts`** (`names`)
   - No change. After the stamp it already lists the folder a second time by its path and compares (#4927), so the
     stamp is not its only proof.
   - The spec records this so that review can check it.
6. **`engines/kit/nativeInstall.ts`** (`examine`, macOS and Linux)
   - `historyCurrent` also lists the history folder again and compares with the names the examination used.
   - Seen differently: an installation record added during an examination gives "Waiting to confirm current
     installation ownership" (as a changed stamp does today), and the next attempt reads it.
7. **`lib/engineBin.ts`** (`candidateNames`, PATH folders, every 5 s, up to 128 folders)
   - Racy rule before `candidateDirectories.set`.
   - Seen differently: an engine installed into a PATH folder in the same tick as a listing is found on the next
     pass (5 s), instead of staying unseen until that folder changes again. A folder changed in the last 2 s is
     listed one extra time.
8. **`cable/dialCodexPluginSetup.ts`** (`look`)
   - Racy rule on the plugin folder's part of the stamp: a stamp taken while the folder's mtime is inside the racy
     window is not kept, so the next pass looks again.
   - Seen differently: a plugin folder change in the same tick as a look is seen on the next pass, instead of after
     the hourly retry. Nothing else changes.

### Tests

- One red test per place 1-4, 6, 7 and 8, at the layer where the behavior lives (the place's own spec file). Each
  freezes the folder's stat with its mtime inside the racy window (a mocked `stat`/`lstat`/`statSync` returns the
  first stats for that folder, as one Windows tick does) and adds a child mid-lookup through the existing spec
  hooks. The test expects the existing hold, or for a cache, that the next pass sees the new name.
- One more test per place 1-4 and 6: a folder whose mtime is outside the racy window is not listed again (the
  steady state). The caches (7, 8) already have theirs.
- The three skipped specs run unskipped on every OS. Windows CI runs both spec files (`WINDOWS_SPECS` in
  `scripts/ci-plan.py` lists `sessionLocation.spec.ts` and `transcriptBindings.spec.ts`).
- The existing specs of each place stay green: no false holds when nothing changed. Fixture folders a test just made
  sit inside the racy window, so the cache specs date them in the past with `utimesSync`, with a comment saying why,
  and no assertion changes (leader, 2026-12-09). No Windows CI list change: the specs outside `WINDOWS_SPECS` run on
  the Dell (leader, 2026-12-09).

### Cost

The first approach listed every proven folder again on every lookup. On macOS that cost +40% on a binding and +13%
to +41% on a discovery sweep. With the rule above, the steady state lists nothing extra: one `Date.now()` per
stamp. Only a folder that changed in the last 2 s is listed again. Measured before and after:
- `locateTranscript` / `transcriptGroups` (discovery sweep);
- `NativeFiles.entries` + `verify` (a binding);
- `readStorePool`;
- `exactTranscript`;
- `engineBin` `candidateNames` over a PATH of real folders.

Measured on macOS here and on Windows on the Dell. The numbers go in the PR. The threshold is a few percent of the
whole request (a discovery sweep, a binding, a resume repair, one `engineBin` pass), with the per-function numbers
beside them. Above that on any one: tell the leader before landing it (leader, 2026-12-09). The PR opens with the
macOS numbers; `ready-to-merge` waits for the Dell's numbers, its turn asked in phase 4 (leader, 2026-12-09).

## Left to the builder

- Whether the evidence places share one small "same names" helper in `engines/kit/` (sync and async), and where
  `RACY_WINDOW_MS` lives (somewhere both `lib/` and `cable/` may import).
- The exact mock used to freeze a folder's stat in each spec.
- The measuring harness (a throwaway script, not committed).
