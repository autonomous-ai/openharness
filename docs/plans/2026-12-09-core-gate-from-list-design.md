# The core's local gate follows the core list (#4903)

## Intent

The daemon's core is defined by one list: `cli/src/architecture.coreFiles.txt`, the files the core process may load.
`src/architecture.spec.ts` checks that list both ways against the import walk from `core/main.ts`. The local gate
that guards the core does not read the list:

- `scripts/local-checks.py` asks for `cli-core` (`npm run test:core`) only when a change touches `cli/src/core/*` or
  `cli/src/services/*`.
- `cli/vitest.core.config.ts` runs and measures coverage only for `src/core/**` and `src/services/**`.

So a change to a listed file elsewhere (for example `cli/src/engines/kit/nativeHookYaml.ts`, #4896) needs no local
gate, and `test:core` neither runs that file's specs nor measures its coverage. The core is the most trusted process
(AGENTS.md, "The daemon core"); its gate should guard everything the core loads.

## Measured (2026-12-08, busy Mac, load 5 to 16)

- **The list:** 546 paths, relative to `cli/src`, one per line, with `#` comments and no globs. By folder: lib 250,
  core 147, engines 124, dsh 8, config 6, harnessd 4, src root 4, scm 2, watcher 1. It lists no `services/` file.
- **Specs:** today's core and services specs, plus every spec beside a listed file (540) or importing one directly
  (1,000): 1,054 spec files and 29,609 tests. The tests took 682 s, against about 200 s for today's `test:core`.
- **Coverage:** every core and services file stays at 100%. 223 of the 545 measured listed files (`core/main.ts` is
  excluded, as today) are under 100%, missing 1,289 lines and 3,117 branches in total. The 15 worst files hold about
  69% of the missing lines; 164 files miss at most 5 lines and 10 branches. 43 listed files have no spec at all.
- **Coverage includes:** 546 literal paths in `coverage.include` made coverage matching take about 6,100 s; one
  brace glob made it as fast as today (68 s to 14 s on the same 40 specs).
- **Flaky test:** `src/lib/e2ee/manager.test.ts` (the lock-out after wrong passwords, and the second round of wrong
  passwords) timed out at 30 s under load in both runs. It joins the gate through its imports.
- **CI:** `required_checks()` runs in the plan job (`scripts/ci-plan.py`) and again in `process-checks`, both from a
  sparse checkout of `.github` and `scripts` (`ci.yml` ~109 and ~153–164). The second checkout must match
  `SOURCE_INPUTS["process"]` (`scripts/record-ci-validation.py:35`, enforced by `scripts/ci-source-inputs.py`). No CI
  job runs `test:core`.

## Goals

1. A change to any file in `architecture.coreFiles.txt`, or to the list itself, requires `cli-core`. Its receipt is
   checked as today.
2. `test:core` runs the specs that guard every listed file (spec set (a), below) and measures coverage for every
   listed file plus `src/core/**` and `src/services/**`. `core/main.ts` stays excluded, as today.
3. Core and services stay at 100% per file. The 223 listed files now under 100% are held at their measured
   uncovered counts by one committed per-file baseline, which can only shrink.
4. `e2ee/manager.test.ts` (and `e2ee/relayLink.spec.ts`, same cause) is fixed at its cause first, so the wider gate
   starts green.
5. Every list is read from one source. Adding a file to the core list extends both the gate's paths and its
   coverage, with no second list to edit.

## Non-goals

- **Closing the coverage gaps** (step 2): a separate issue, filed when this PR merges.
- **Running `test:core` in PR CI:** it stays a local gate with a receipt.
- **Changing what the core list contains** or how `architecture.spec.ts` checks it.

## Anti-goals

- **No switch, flag or environment variable** to skip the baseline or narrow the gate.
- **The baseline never grows:** no new key, and no count raised.
- **No literal list of hundreds of paths in `coverage.include`:** that cost about 6,100 s.

## Decisions (PM, 2026-12-09)

- **Spec set (a):** the specs beside each listed file plus every spec that imports a listed file directly (static
  import, `import()` or `vi.mock`; type-only imports do not count). The gate must measure what it guards. About 11
  minutes once per PR is acceptable; the PR states the time before and after.
- **Baseline:**
  - one file, one entry per listed file now under 100%, holding its measured **uncovered counts** of statements,
    branches, functions and lines (counts, not percentages: PM, 2026-12-09);
  - it can only shrink, and the entry of a file that reaches 0 uncovered must be removed;
  - the gate's own spec checks that, with no switch or skip flag.
- **`e2ee/manager.test.ts`:** fixed first at its cause, with no timeout raised, as its own task with a red test.
  The cause is CPU, not a clock (real scrypts inside each case), so (PM, 2026-12-09): each password is stretched once
  per file in `beforeAll` hooks, real scrypt kept, with a guard that no case runs its own scrypt (the guard failing on
  today's code is the red). `e2ee/relayLink.spec.ts` has the same cause and is fixed in the same task, red first.
- **CI:** add the list to both sparse checkouts and to `SOURCE_INPUTS["process"]`, and update
  `scripts/tests/test_local_checks.py`.
- **Step 2** (closing gaps, worst file first): a new issue once this PR merges, not part of this item.
- **Platform (PM, after the builder check):**
  - `cli-core`'s receipt is pinned to macOS (`platform="macos"` in `scripts/local-checks.py`), and the baseline is
    measured on macOS.
  - 87 listed files branch on `process.platform`, and Windows' `.real` specs skip on a Mac, so per-file numbers
    differ by OS.
  - `docs/validation-and-release.md` says, in its gate table, that `cli-core` runs on macOS, and that Windows and
    Linux are guarded by PR CI and each platform's `.real` specs.
- **Rename (PM):** the baseline is compared by key. A file under 100% that is renamed, moved or newly added to the
  list must reach 100% first; there is no rename detection.
- **Spec changes trigger the gate (builder's call, PM agreed):** the spec set (a) is a generated file, checked by a
  spec, and `local-checks.py` reads it. A change to any spec in it requires `cli-core`, so a file's tests cannot be
  deleted without a receipt.
- **Lowering entries (builder's call, PM agreed):** lowering an entry's counts as coverage improves is allowed, not
  required. The baseline is a ceiling, and requiring lowering would fail on run-to-run wobble.
- **Counts, checked by a reporter (PM, 2026-12-09):** a percentage lets a file take in more uncovered code while its
  percentage holds or rises; a count does not. The counts are enforced by a reporter in `test:core`, not by vitest's
  percentage thresholds.
- **Base missing (PM, at approval):** wherever the never-grows rule compares against the base branch (`local-checks.py`,
  a spec), it must work when `origin/main` is absent (a fresh worktree, offline) by failing clearly with a sentence
  saying to fetch it. It never skips the check silently.
- **Time (builder's call, PM agreed):** the full run with the brace glob is measured first. The 682 s was the tests'
  span only. If it is well above about 11 minutes, the PM is asked before going on.

## Approach

- **One reader of the list, per language.**
  - `scripts/local-checks.py` reads `cli/src/architecture.coreFiles.txt` with the same filter as `architecture.spec.ts`
    (non-empty lines not starting with `#`). It adds `cli/src/<path>` for each entry, plus the list file itself, to
    `cli-core`'s paths. The checks are built when the script runs; the list sits beside it in every checkout that
    runs it.
  - `cli/vitest.core.config.ts` reads the list at load time with the same filter, and builds:
    - the coverage include: one brace glob over the listed paths, plus `src/core/**` and `src/services/**`;
    - the spec include: the spec set (a).

    The spec set is a generated file that a spec checks, and `local-checks.py` reads it too (see Decisions). It must
    stay correct when a spec or a listed file is added.
- **Baseline file** (for example `cli/coverage-baseline.core.json`, keyed by listed path), with these rules:
  - **File counts:** a file in the baseline must have at most its entry's uncovered count, metric by metric. A listed
    file not in the baseline must be at 100%, as core and services are.
  - **Shrinking:** a baseline entry whose file now measures 0 uncovered fails the gate until the entry is removed.
    Lowering an entry's counts as coverage improves is allowed. Adding a key, or raising a count, is refused.
  - **Enforcement:** vitest's per-file thresholds hold at 100% only the files not in the baseline (core, services,
    and the other listed files). A reporter in `test:core` checks each baselined file's measured uncovered counts
    against its entry, and fails when an entry's file reaches 0 uncovered. The never-grows rule compares counts
    against the base branch's baseline file (no new key, no count higher than the base's) in
    `local-checks.py --run`.
- **CI:** both sparse checkouts and `SOURCE_INPUTS["process"]` gain `cli/src/architecture.coreFiles.txt`.
  `scripts/tests/test_local_checks.py` covers:
  - a listed file outside core and services requiring `cli-core`;
  - the list itself requiring it;
  - an unlisted file not requiring it;
  - the fixture repositories having a list.
- **Docs:** `cli/AGENTS.md` (rule 4 and the command list), `cli/src/core/AGENTS.md`, `cli/src/services/AGENTS.md` and
  `docs/joining.md` say `test:core` covers the core list, not only `core/` and `services/`.

## Verification

- **Red, then green, per task:**
  - the e2ee tests: the guard that no case runs its own scrypt;
  - `local-checks.py`'s mapping, in `test_local_checks.py`;
  - the gate config covering a listed file outside core: a spec reads the built config, or a fixture;
  - each baseline rule, including a file whose uncovered count rises above its entry while its percentage holds or
    rises.
- **Local gate on the final head:** `python3 scripts/local-checks.py --run`. It must now ask for `cli-core` for this
  branch, since it changes the list's readers, and the receipt goes in the PR. Record the time against today's
  `test:core` (about 200 s).
- **CI:** `plan` and `process-checks` pass with the new sparse checkout.

## Left to the builder

- The baseline file's name and format.
- How the spec set (a) is computed and kept current.
- The task split: e2ee first; then `local-checks.py` with CI; then the vitest config with the baseline; then the docs.
  The planner sets the dependencies.
