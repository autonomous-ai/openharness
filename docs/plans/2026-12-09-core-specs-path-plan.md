# Core specs never read the machine's PATH (#4983) Implementation Plan

> **For agentic workers:** REQUIRED: run this plan as docs/joining.md phase 3 says (a queue of tasks, each to one
> implementer in its own worktree, landed by the main session). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every spec that reaches `processPathEntries()` (`cli/src/lib/engineBin.ts:155`) runs with a PATH it chooses,
so `test:core`'s coverage and results no longer depend on the machine.

**Architecture:** test-only. One pattern in each spec: `vi.stubEnv('PATH', <value>)` in `beforeEach`,
`vi.unstubAllEnvs()` in `afterEach`, as `cli/src/lib/terminalAgentDiscovery.idle.spec.ts:34-44` does. Two
`test:core` measures by the main session (before any change, after the last) decide two conditional tasks.

**Tech Stack:** TypeScript, Vitest 4 (`vi.stubEnv`), the core gate (`cli/vitest.core.config.ts`,
`cli/src/testing/coreGateReporter.ts`, `cli/coverage-baseline.core.json`).

**Spec:** `docs/plans/2026-12-09-core-specs-path-design.md`

Main checkout: `/Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness-wt/4983-core-specs-path`
(branch `chore/4983-core-specs-path`). Every command below runs in a task's own worktree unless it says main checkout.

## Global Constraints

- No file under `cli/src` changes except the `*.spec.ts` files a task names (and `cli/src/testing/` helpers only if a
  task proves it needs one: none is planned). `cli/coverage-baseline.core.json` changes only in T9.
- The pattern, with a comment that says why (wording of `terminalAgentDiscovery.idle.spec.ts:35`):
  ```ts
  beforeEach(() => {
    // The engine lookup reads PATH: never the worker's, whose folders decide what engineBin.ts covers (#4983).
    vi.stubEnv('PATH', '')            // or SYSTEM_FOLDERS.join(delimiter), per the task
  })
  afterEach(() => { vi.unstubAllEnvs() })
  ```
  Where the file already has a `beforeEach`/`afterEach` at that level, the lines go into it (the stub first). A
  `SYSTEM_FOLDERS` value imports `{ SYSTEM_FOLDERS }` from `cli/src/testing/testPath.ts` and `{ delimiter }` from
  `node:path`. No new helper.
- Values: `''` where nothing is started by name or it is mocked; `SYSTEM_FOLDERS.join(delimiter)` where a real `ps`,
  `lsof` or `sqlite3` runs; `[fakeTmuxDir, ...SYSTEM_FOLDERS].join(delimiter)` for `tmux.spec.ts`'s fake tmux.
- Never raise a baseline entry. Never lower one: CI's `cli-tests` job runs `vitest.ci.config.ts`, which has no
  coverage (`.github/workflows/ci.yml:334-396`; docs/validation-and-release.md: coverage gates run "nowhere
  automatically"), so there is no Linux count. Only a file at 0 in all four metrics loses its entry (T9; the gate
  fails otherwise).
- `cli/src/architecture.coreSpecs.txt` and `coreFiles.txt` stay unchanged unless T8 needs a new spec file (then
  `npx tsx scripts/gen-core-specs.ts` in `cli/`, and the file goes in the same commit).
- Real `lsof` on made-up pids stays as it is (#4985).
- Node for every run (leader's correction, 2026-12-09): the arm64 Node 22.23.5 under `arch -arm64`
  (`arch -arm64 env PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH ...`), with `node_modules` installed by that
  Node (the arm64 rolldown binding), as #4899, #4897 and #4913 make their receipts. v22.21.1 is x86_64: under Rosetta
  `cli/src/testing/placeNode.ts` refuses it (`RosettaNodeError`) and counts may differ. Implementers and probes use
  the same.
- Before each commit: `grep -n "beforeAll" <changed files>` shows no `vi.stubEnv` in a `beforeAll` of a file that
  now unstubs in `afterEach` (only `tmuxAgentDiscovery.real.spec.ts` has one today; T6 handles it).
- Commits carry `Harness-Agent: Builder02 (builder, Claude Code, tab Leader)`.

## Review Focus

1. A file that stubs env in `beforeAll` and gets an `afterEach(vi.unstubAllEnvs)`: its stubs vanish after the first
   test (`tmuxAgentDiscovery.real.spec.ts:69-80`). Checked by the last Global Constraint before each commit.
2. A PATH read at import time, which no `beforeEach` reaches (`tmuxAgentDiscovery.real.spec.ts:26`): the probe (V2)
   records it as `(import)`; T6 owns it.
3. An empty PATH turning a real spawn by name (`ps`, `lsof`, `sqlite3`, `cat`, `sleep`) into ENOENT, so a test passes
   down another code path. Measured: under `PATH=''` only the sqlite3-CLI describes of devin/hermes/opencode and the
   fake-tmux tests fail; T1, T3 (Q2) and T5 give those a value with the system's folders.
4. A stub in the wrong describe of the 12,043-line `observed.spec.ts`, leaving a reading test outside it: T4's probe
   run must list nothing.
5. `terminalAgentDiscovery.gateway.spec.ts:119` calls `vi.unstubAllEnvs()` inside its third test's `finally`, which
   also drops the PATH stub mid-test. Nothing after it reads PATH today (only `rmSync`); T1's probe run confirms it.

## How the red was decided (measured on this Mac, base 31378bb44a)

- **Over-long PATH** (1,025 distinct non-existent folders ahead of the real PATH): the async snapshot throws
  `ENGINE_LOOKUP_PATH_LIMIT` (`engineBin.ts:454`) and the five flake-risk specs fail, 23 tests: wrapperExec 5,
  gateway 3, grid 4, hermesHome 10, nativeConversation 1 (`nativeConversation.spec.ts:210`'s case). That is an honest
  red for T1: the same failure a very long PATH gives a developer.
- Every other spec in scope passes under the over-long PATH (the sync snapshot has no folder limit) and under a folder
  of fake executables named `claude`, `codex`, `opencode`, `cursor-agent`, `hermes`, `grid`, `agent`, `grok`,
  `copilot`, `devin` (their rows carry no file key, so the fakes change nothing). They have **no red test**: each of
  T2–T6 is one commit, and its evidence is the PATH probe (V2) listing tests before and none after.
- The flake specs too are one commit (the change is the spec itself); the red is shown by running the unchanged spec
  under the over-long PATH and recorded in the report.

## Tasks

The queue: T0 (main session), then T1 first, then T2–T6 in any order (they share no file), then T7 (main session),
then T8/T9 only if T7 calls for them. Q1–Q3 are decided (leader, 2026-12-09): every task can start.

### T0: Base and baseline measure (main session, not dispatched)

- [ ] **Step 1: Fast-forward the branch onto main, which already holds #4984** (merged 2026-12-09, 199aea8486):
  `git -C <main checkout> fetch origin && git -C <main checkout> merge --ff-only origin/main`. The branch has no
  commit yet, so this is the decision's one rebase, done before anything is measured; the spec and plan commit goes
  on top. No later rebase is planned. (Seen done at 15:42: the branch is at c46771361d, which holds #4984; no file
  this plan names changed since 31378bb44a, so its line numbers hold.)
- [ ] **Step 2: Install the main checkout's dependencies with the node that runs the suite:**
  `cd <main checkout>/cli && arch -arm64 env PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH npm ci --no-audit --no-fund`.
  Check: `ls node_modules/@rolldown/` shows `binding-darwin-arm64`. Implementers clone this `node_modules` (same
  lockfile), so it carries the same binding.
- [ ] **Step 3: Write the two read scripts** (`cli/coverage/` is gitignored and `test:core` cleans only
  `coverage/core`). `cli/coverage/gaps.py`, the uncovered counts of each file, in the baseline's metric order:
  ```python
  import json, os, sys
  summary, src = json.load(open(sys.argv[1])), os.path.join(os.getcwd(), 'src') + os.sep
  for path in sorted(p for p in summary if p != 'total'):
      gap = [summary[path][m]['total'] - summary[path][m]['covered'] for m in ('statements', 'branches', 'functions', 'lines')]
      if any(gap): print(path.removeprefix(src), *gap, sep='\t')
  ```
  `cli/coverage/misses.py <coverage-final.json> <lib/file.ts>`, each uncovered statement, branch arm and function of
  one file by line (prints `statement <line>`, `branch <line> <arm>`, `function <name> <line>`, from istanbul's
  `s`/`statementMap`, `b`/`branchMap`, `f`/`fnMap` where the count is 0).
- [ ] **Step 4: Ping the leader, then measure the base** (Builder05 shares the Mac):
  `cd <main checkout>/cli && arch -arm64 env PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH npm run test:core -- --coverage.reporter=text --coverage.reporter=json-summary --coverage.reporter=json > coverage/before.log 2>&1`
  Expected: exit 0, the gate silent. Then `mkdir coverage/before && cp coverage/core/coverage-summary.json coverage/core/coverage-final.json coverage/before/`
  and `python3 coverage/gaps.py coverage/before/coverage-summary.json > coverage/before.tsv`. A red base is not this
  branch's: stop and give the leader the failing lines.
- [ ] **Step 5: Record** in the item comment the base SHA and the `before.tsv` rows of `lib/engineBin.ts`,
  `lib/processTable.ts`, `lib/terminalAgentDiscovery.ts`, `lib/paneEngineProcess.ts`, `lib/nativeConversation.ts`,
  `lib/processEvidence.ts`, `lib/openclawStore.ts`, `lib/processHeldFiles.ts`.

### T1: The five flake-risk specs

**Files:** `cli/src/lib/terminalAgentDiscovery.wrapperExec.spec.ts`, `cli/src/lib/terminalAgentDiscovery.gateway.spec.ts`,
`cli/src/lib/terminalAgentDiscovery.grid.spec.ts`, `cli/src/lib/terminalAgentDiscovery.hermesHome.spec.ts`,
`cli/src/lib/nativeConversation.spec.ts`
**Effort:** medium · **Depends on:** T0 · **Red:** the unchanged specs under the over-long PATH (no red commit; one commit)

**Interfaces:** Consumes `SYSTEM_FOLDERS: readonly string[]` (`cli/src/testing/testPath.ts`), `delimiter` (`node:path`).

- [ ] **Step 1: Show the red.** In `cli/`:
  `LONG=$(python3 -c "print(':'.join(f'/nonexistent-4983/{i}' for i in range(1025)))")` then
  `arch -arm64 env PATH="$LONG:$HOME/.nvm/versions/node/v22.23.5/bin:$PATH" npx vitest run src/lib/terminalAgentDiscovery.wrapperExec.spec.ts src/lib/terminalAgentDiscovery.gateway.spec.ts src/lib/terminalAgentDiscovery.grid.spec.ts src/lib/terminalAgentDiscovery.hermesHome.spec.ts src/lib/nativeConversation.spec.ts`
  Expected: `Tests  23 failed | 56 passed (79)`.
- [ ] **Step 2: Stub PATH.** `SYSTEM_FOLDERS.join(delimiter)` in wrapperExec (no hooks today: add both, file level),
  gateway (`beforeEach` at :44; add `afterEach`; keep the inline `vi.unstubAllEnvs()` at :119), grid (`beforeEach` at
  :48; add `afterEach`): their real `heldHome` / `enrichProcessRows` run `lsof` and `ps`. `''` in hermesHome
  (`beforeEach` at :36; add `afterEach`) and nativeConversation (`beforeEach` at :29, `afterEach` at :42; the whole
  file).
- [ ] **Step 3: Green.** The Step 1 command: `Tests  79 passed (79)`. The same five without the long PATH: 79 passed.
- [ ] **Step 4: Probe** (V2) on the five: no line.
- [ ] **Step 5: Commit** the five files: `test(cli): the five flake-risk discovery specs choose their PATH (#4983)`.

### T2: Discovery and process-table specs

**Files:** `cli/src/lib/terminalAgentDiscovery.spec.ts`, `cli/src/lib/terminalAgentDiscovery.cycle.spec.ts`,
`cli/src/lib/terminalAgentDiscovery.engines.spec.ts`, `cli/src/lib/windows/engineProcessMatch.spec.ts`,
`cli/src/lib/processTable.hermesGateway.spec.ts`, `cli/src/lib/processEvidence.spec.ts`, `cli/src/lib/openclawStore.spec.ts`
**Effort:** medium · **Depends on:** T0 · **Red:** none (one commit)

- [ ] **Step 1: Probe before** (V2) on the seven. Expected tests listed: discovery 6, cycle 3, engines 56,
  windows/engineProcessMatch 9, hermesGateway 9, processEvidence 2, openclawStore 1.
- [ ] **Step 2: Stub `''`, file level, in all seven.** Existing hooks: processEvidence `beforeEach` :23 / `afterEach`
  :47; openclawStore top `afterEach` :12 (add a `beforeEach`; the nested `afterEach` at :102 stays). engines'
  `CODEX_PATH` save/restore at :206-217 assigns `process.env` directly and stays as it is. hermesGateway's
  `vi.mock` of `engineBin.js` calls the real snapshot per call, so the stub reaches it.
- [ ] **Step 3: Run** the seven: all pass. **Probe after:** no line.
- [ ] **Step 4: Commit:** `test(cli): discovery and process-table specs read no machine PATH (#4983)`.

### T3: sessionSearch externals

**Files (settled, `''` file level):** `cli/src/lib/sessionSearch/externals/cursor.spec.ts`, `copilot.spec.ts`,
`grok.spec.ts`, `index.spec.ts`, `ownershipEvidence.spec.ts` (copilot, grok and ownershipEvidence are outside
`coreSpecs.txt`; included by decision 2)
**Files (`SYSTEM_FOLDERS` file level, decision Q2 A):** `devin.spec.ts`, `hermes.spec.ts`, `opencode.spec.ts`
**Files (`''` file level, decision Q3 yes):** `claude.spec.ts`, `codex.spec.ts`, `homes.spec.ts`
**Not touched:** `support.spec.ts` and every other spec there (no engine-lookup read; `support.spec.ts` needs a real tmux)
**Effort:** medium · **Depends on:** T0 · **Red:** none (one commit)

- [ ] **Step 1: Probe before** (V2). Expected tests listed: cursor 8, copilot 7, grok 10, index 1, ownershipEvidence 2,
  devin 4, hermes 6, opencode 3, claude 3, codex 1, homes 1.
- [ ] **Step 2: Stub.** `''` at file level in cursor, copilot, grok, index, ownershipEvidence (it has no describe:
  top-level hooks; add `beforeEach, afterEach, vi` to its import). devin/hermes/opencode: decision Q2 A:
  `SYSTEM_FOLDERS.join(delimiter)` at file level, import from `../../../testing/testPath.js`. Not `''` at file level: it fails their `describe.each(READERS)` sqlite3-CLI
  rows (28 tests), which run `sqlite3` by name. claude/codex/homes: `''` at file level (decision Q3).
- [ ] **Step 3: Run** the changed files: all pass. **Probe after:** no line.
- [ ] **Step 4: Commit:** `test(cli): the external session readers' specs read no machine PATH (#4983)`.

### T4: cable/hosts/observed.spec.ts

**Files:** `cli/src/cable/hosts/observed.spec.ts` · **Effort:** medium · **Depends on:** T0 · **Red:** none (one commit)

- [ ] **Step 1: Probe before** (V2): 10 tests, in three describes: `'ObservedSource on Windows after a restart'` (:4795,
  1 test), `'ObservedSource and a Codex on Windows after a restart'` (:4853, 8; reaches `codexServed`),
  `'ObservedSource and a Codex session its own server runs'` (:8392, 1; reaches `codexServed`). The spec names the
  two `codexServed` describes; the first also reads the lookup, so it is in (the spec's done-when: no listed spec
  reads the real PATH).
- [ ] **Step 2: Stub `''` in those three describes only:** into the existing `beforeEach`/`afterEach` at :4799-4800
  and :4857-4858; new hooks at the top of the :8392 describe.
- [ ] **Step 3: Run** the file: all pass. **Probe after:** no line.
- [ ] **Step 4: Commit:** `test(cli): observed's Windows and served-Codex describes read no machine PATH (#4983)`.

### T5: tmux specs

**Files:** `cli/src/lib/tmux.spec.ts`, `cli/src/lib/tmux.paneLookup.spec.ts`, `cli/src/lib/tmux.paneState.spec.ts`
**Effort:** high · **Depends on:** T0 · **Red:** none (one commit)

- [ ] **Step 1: Probe before** (V2): tmux.spec 19 tests, all engine-recognition tests of `'tmux process primitives'`
  (e.g. "recognises stable installed binary forms"); its fake-tmux tests do not reach the lookup. paneLookup and
  paneState: none (their PATH reads are `harnessdEnv`/`psEnv` for mocked children). They are stubbed because the spec
  lists them; the stub is harmless.
- [ ] **Step 2: tmux.spec.** File-level `''`. At each of the seven fake-tmux sites (:556, :598, :694, :726, :767,
  :794, :840) replace the PATH part of the save/assign/restore with
  `vi.stubEnv('PATH', [dir, ...SYSTEM_FOLDERS].join(delimiter))` (its script needs `cat` and `sleep`; the
  `afterEach` unstub restores it): drop `path` from each `previous` object and the PATH lines of each `finally`
  (:794's `previous` is PATH alone: drop it). The other `TMUX_*` variables keep their save/restore.
- [ ] **Step 3: paneLookup, paneState.** File-level `''`; their `afterEach` at :22 / :24 is inside a describe, so add a
  file-level pair.
- [ ] **Step 4: Run** the three: all pass (measured: tmux.spec passes with `''` but for the fake sites, and with the
  system folders everywhere). **Probe after:** no line.
- [ ] **Step 5: Commit:** `test(cli): tmux specs run their fake tmux on the system folders, and read no machine PATH (#4983)`.

### T6: tmuxAgentDiscovery.real.spec.ts (decision Q1: option B)

**Files:** `cli/src/lib/tmuxAgentDiscovery.real.spec.ts` · **Depends on:** T0 · **Red:** none (one commit)

Today, line 26 takes `agentCommandOwnershipSnapshot()` at import, on the worker's PATH, also under `test:core`
where the whole file is `describe.skip` (probe: `(import)`). The matrix at :103-105 makes `it`/`it.skip` from that
snapshot at collection, before any hook; `beforeAll` (:69-75) stubs `TMUX_TMPDIR`, `TMUX`, `TMUX_PANE`, and `afterAll`
(:79) unstubs all, so the beforeEach/afterEach pattern would drop those after the first test.
- **Q1 option A (not taken):** PATH = the isolated server's `testPath(root)` (`server.env.PATH`), stubbed in `beforeAll`
  before the snapshot; the snapshot and the matrix move inside the suite (one `it.each(ENGINES)` that skips at run
  time). Effort high. Under `RUN_REAL_TMUX_DISCOVERY=1` no engine is then on PATH: every matrix row and alias row
  skips, and discovery in the test process cannot match the engines it is meant to find.
- **Q1 option B (decided; do this):** take the snapshot only when `RUN_REAL_TMUX_DISCOVERY === '1'` (otherwise `engines` and
  `installedAgentAliases` are empty), with a comment that the real suite reads the real machine by design. No PATH
  stub. Effort medium. The real run is unchanged; `test:core` takes no snapshot.
- [ ] **Steps:** option B, effort medium; `npx vitest run src/lib/tmuxAgentDiscovery.real.spec.ts` skips as today;
  probe (V2): no `(import)` line. Commit `test(cli): the real tmux discovery suite reads PATH only when it runs (#4983)`.

### T7: Final measure (main session, not dispatched)

**Depends on:** T1–T6 landed, before the final review and the PR. Clean tree. A later fix that moves the head
reruns Step 1 there for the receipt (phase 4's local gates).

- [ ] **Step 1: Ping the leader, then** in the main checkout:
  `arch -arm64 env PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH python3 scripts/local-checks.py --run > <scratchpad>/cli-core.fence 2> cli/coverage/after.log`
  (it runs `npm run test:core` in `cli/`, streams the suite to stderr and prints the `cli-core` receipt fence).
- [ ] **Step 2: Compare:** `cd cli && python3 coverage/gaps.py coverage/core/coverage-summary.json > coverage/after.tsv && diff coverage/before.tsv coverage/after.tsv`.
  Report the eight files of T0 Step 5 and every other row the diff shows.
- [ ] **Step 3: Decide.** Gate green and no count rose, no file at 0: the fence is the PR body's receipt. A count fell
  (not to 0): no task; the PR body says the entry was not lowered because CI's `cli-tests` reports no coverage, with
  this Mac's count. A file at 0 in all four (`ERROR: <key> has full coverage now`): T9. A count rose
  (`ERROR: <key> has N uncovered <metric>, its entry allows M`): ping the leader, rerun test:core with the T0 Step 4
  reporters, then `diff <(python3 coverage/misses.py coverage/before/coverage-final.json <key> | sort) <(python3 coverage/misses.py coverage/core/coverage-final.json <key> | sort)`
  names each newly missed line and arm: T8, one per owner spec.
- [ ] **Step 4:** after T8/T9 land, Step 1 once more on the new head: green; its fence goes in the body.

### T8 (conditional): Cover a branch the machine's engines covered

**Files:** the `engineBin*.spec.ts` or `processTable*.spec.ts` that owns `<branch from T7 Step 3: file:line, arm>`
(placeholder, decided from the measurement). **Effort:** high · **Depends on:** T7 · **Red:** the gate fails on
`test:core` (T7's `ERROR:` line), then green; no red commit is possible for coverage, so one commit.

- [ ] **Step 1:** a test in that spec puts an executable fixture (`writeExecutable` from
  `cli/src/testing/executableFixture.ts`, in a temp folder) on a stubbed PATH (`vi.stubEnv('PATH', <folder>)`) and
  drives the branch, asserting the result that branch gives.
- [ ] **Step 2:** `npx vitest run <owner spec> --coverage.enabled --coverage.include=<src/lib/file.ts> --coverage.reporter=json --coverage.reportsDirectory=coverage/t8`,
  then `python3 coverage/misses.py coverage/t8/coverage-final.json <lib/file.ts>` no longer lists the line/arm.
- [ ] **Step 3: Commit:** `test(cli): <file> covers <branch> from a fixture engine, not the machine's (#4983)`. The
  main session's T7 Step 4 is the green.

### T9 (conditional): Delete an entry at full coverage

**Files:** `cli/coverage-baseline.core.json` · **Effort:** medium · **Depends on:** T7 · **Red:** T7's
`has full coverage now` line, then green (one commit)

- [ ] **Step 1:** delete exactly the entries T7 named; nothing else changes.
- [ ] **Step 2: Commit:** `test(cli): <file> leaves the core baseline at full coverage (#4983)`. Green: T7 Step 4.

## Verification

- **V1 Local gate:** `python3 scripts/local-checks.py --list` for the branch's paths gives `cli-core`
  (`npm run test:core`, cwd `cli`, platform `macos`) and nothing else. The main session runs it as T7 (leader:
  measures are the main session's, pinged first); its fence goes in the PR body. No separate tester runs it.
- **V2 PATH probe** (discriminating: lists each test whose engine lookup read a folder of the worker's PATH, i.e. any
  folder but `SYSTEM_FOLDERS`). In the worktree, create `cli/coverage/pathProbe/` (gitignored) with
  `vitest.config.ts`:
  ```ts
  import { defineConfig } from 'vitest/config'
  import base from '../../vitest.config.js'
  export default defineConfig({
    test: { ...base.test, setupFiles: [...(base.test!.setupFiles as string[]), './coverage/pathProbe/pathProbe.ts'] },
  })
  ```
  and `pathProbe.ts`:
  ```ts
  import { expect } from 'vitest'
  import { appendFileSync } from 'node:fs'
  import { delimiter } from 'node:path'
  const system = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
  const worker = new Set((process.env.PATH ?? '').split(delimiter).filter((folder) => folder && !system.has(folder)))
  const seen = new Set<string>(), target = process.env
  process.env = new Proxy(target, {
    get(t, key) {
      const value = Reflect.get(t, key)
      if (key === 'PATH' && typeof value === 'string' && (new Error().stack ?? '').includes('processPathEntries')
        && value.split(delimiter).some((folder) => worker.has(folder))) {
        let line = '?\t(import)'
        try { const s = expect.getState(); line = `${s.testPath}\t${s.currentTestName ?? '(import)'}` } catch {}
        if (!seen.has(line)) { seen.add(line); appendFileSync(process.env.PATH_PROBE_OUT!, `${line}\n`) }
      }
      return value
    },
    set(t, key, value) { (t as Record<string | symbol, unknown>)[key] = value; return true },
    deleteProperty(t, key) { delete (t as Record<string | symbol, unknown>)[key]; return true },
  }) as NodeJS.ProcessEnv
  ```
  Run: `cd cli && PATH_PROBE_OUT=<scratchpad>/probe.tsv npx vitest run --config coverage/pathProbe/vitest.config.ts <specs>`,
  then `cut -f1 <scratchpad>/probe.tsv | sort | uniq -c`. Passed: no line. Checked on base: it lists the counts in
  each task's Step 1 and nothing for `terminalAgentDiscovery.idle.spec.ts`, which already stubs. Remove the folder after.
- **V3 Polluted PATH** (tester, final head): prefix a temp folder of fake executables (`claude`, `codex`, `opencode`,
  `cursor-agent`, `hermes`, `grid`, each `#!/bin/sh\nexit 0`) and the 1,025 folders of T1 Step 1 to the PATH, and
  run every changed spec: all pass. Only the long PATH discriminates (T1's five fail without the change); the fake
  engines alone change no result today.
- **V4 Every listed spec stubs PATH:** `grep -L "vi.stubEnv('PATH'" <every file of T1–T5>` prints nothing
  (T6: per Q1; under option B it has no stub by design).
- **V2–V4 as one tester group** on this Mac, at the final head. **CI:** `cli-tests` runs every changed spec on Linux
  (no coverage output). **End-to-end checks:** none: no product file changes. **What PR CI does not run:**
  `test:core` (V1). `test:tmux-real` only under Q1 option A, and never on this Mac (it launches the real installed
  `claude` in tmux panes); under option B its run is unchanged and not needed.

## Decisions (leader, 2026-12-09, https://github.com/autonomous-ai/openharness/issues/4983#issuecomment-7545445162)

1. **T6:** option B. The real suite reads the real machine by design; `test:core` then takes no snapshot.
2. **T3 devin/hermes/opencode:** option A, `SYSTEM_FOLDERS` at file level (the value T1 gives real `ps`/`lsof`); CI on
   the PR confirms `/usr/bin/sqlite3` on Linux.
3. **T3 claude/codex/homes:** included, `''`.
4. **Node:** arm64 22.23.5 under `arch -arm64` for every run and probe (see Global constraints).
