# A read-only command never fails on the own-modes marker; macOS-only e2e specs run in CI (#5514): Implementation Plan

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3 says. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** `harness status` in Codex's sandbox prints its block instead of exiting 1 silently, a failed own-modes marker
write never blocks the registry, and every macOS-only or Windows-only e2e file runs in an OS job or names why not.

**Architecture:** PR A wraps the own-modes marker write in `Registry.load()` in one private helper that never throws.
PR B adds `cli/vitest.e2e.macos.config.ts`, a unit guard over `cli/e2e/*.e2e.ts` that reads the platform gates, and a
step in the nightly macOS job of `cli-e2e.yml` that runs the config and fails when a listed file passes no test.

**Tech Stack:** TypeScript, vitest, the TypeScript compiler API (for the guard), GitHub Actions.

**Spec:** `docs/plans/2026-12-15-sandbox-status-read-design.md`

## Global Constraints

- Builder identity: every commit ends with `Harness-Agent: Builder03 (builder, Claude Code, tab 8d84c1)`.
- Two PRs. **PR A** on `fix/5514-sandbox-status-read`, in the main checkout
  `/Users/nqhieu84/go/src/github.com/autonomous-ai/openharness-wt/5514-sandbox-status-read`. **PR B** on
  `chore/5514-macos-e2e-job`, from `origin/main`, in the worktree
  `/Users/nqhieu84/go/src/github.com/autonomous-ai/openharness-wt/5514-macos-e2e-job`. Task B1 runs in a detached
  worktree at `origin/main`, `/Users/nqhieu84/go/src/github.com/autonomous-ai/openharness-wt/5514-qualify`. Each new
  worktree clones `cli/node_modules` from the main checkout (`cp -c -R`) when `cli/package-lock.json` matches.
- The Mac is shared (another builder's Codex eval climb runs on it): every test with `HARNESS_TEST_WORKERS=4`, every
  daemon in a throwaway home as the e2e harness makes it (`e2e/harness/daemon.ts`); never the person's daemon (port
  18473), app, `~/.harness`, `~/.claude` or `~/.codex`. At most 2 isolated daemons at once while measuring: B1's timed
  run does not overlap another e2e or `test:core` run of this item; a number taken on a busy machine says so.
- If an e2e run stops before any test on a TMPDIR too long for a Unix socket (`e2e/harness/socketRoom.ts`), rerun it with
  `TMPDIR=/tmp`.
- Log line shape (spec, Goal 2): `[registry] own-modes marker not written · <errorKind>`, logged once per process,
  never a path or the error's words.
- Nothing else in `load()` changes; `status()` in `cli/src/cli.ts` is unchanged. If `status` still exits non-zero in
  the sandbox after A1, that is a finding for the leader, not a guess.
- `scripts/ci-plan.py` is not touched. No herdr binary is downloaded in the workflow.
- The guard's truth is `cli/vitest.e2e.macos.config.ts`, `cli/vitest.e2e.windows.config.ts` and the guard's own
  `REASONS`. A reasons entry for a candidate red on main reads `red on main: <cause>`.

## Review Focus

1. **A `registry.json` present, the marker absent, the marker write refused** (a sandbox or a full disk at a daemon's
   start): the rows stay, no "unreadable" line, and the next save goes through. A1, test 2.
2. **A refused marker write on every load in one process** (the daemon reloads; `status` runs `load()` once but a test
   or a long process more): one log line, not one per load. A1, test 3.
3. **A registry.json whose read itself is refused** must still block writes and say "unreadable": the helper must not
   swallow the outer `catch`. A1, test 4 (passes before and after; it pins the boundary).
4. **A gate the guard must read through**: a constant (`skipIf(!MAC)`, `skipIf(!ON)` with an env part), a chained
   `.each`, a gate that runs on Linux (`skipIf(process.platform === 'win32')`) which must not be flagged. B2's fixture
   tests.
5. **A listed file whose every test skips on the runner** (no `sandbox-exec`, a tool missing): the job fails, it does
   not read as a pass. B3, step 2.

---

## PR A: `fix/5514-sandbox-status-read`

### Task A1: The own-modes marker write never fails `load()` (PR A)

**Effort:** high (core-loaded file). **Depends on:** none.

**Files:**
- Modify: `cli/src/lib/registry.ts` (the two marker writes in `load()`, ~1652 and ~1660; a module-level flag beside
  `OWN_MODES_FILE`, ~516)
- Test: `cli/src/lib/registry.diskFailure.spec.ts`

**Interfaces:**
- Produces: `private markOwnModes(): void` on `Registry`; module-level `let ownModesMarkerFailureLogged = false`.

- [ ] **Step 1: Write the failing tests** in `registry.diskFailure.spec.ts`

Extend the hoisted `refuse` with `ownModes: undefined as string | undefined` and `read: undefined as string | undefined`
(reset both in `afterEach`). Extend the existing `vi.mock('./secureState.js', …)` to also return:
- `atomicWriteJson`: throws `Object.assign(new Error(\`${refuse.ownModes}: fixture, open '${file}'\`), { code: refuse.ownModes })`
  when `refuse.ownModes` is set and `basename(String(file)) === 'registry-own-modes'`; otherwise the actual.
- `readPrivateStateFile`: throws the same shape with `refuse.read` when it is set and the base name is `registry.json`;
  otherwise the actual.

A local helper `freshRegistry()`: `vi.resetModules()`, then `(await import('./registry.js')).registry`. Each test first
`await registry.flush()` (the `beforeEach` instance), spies `console.error`, and flushes its fresh instance before it
ends. `lines` = every `console.error` call joined as the existing tests do. `marker` = `join(directory, 'registry-own-modes')`.

```ts
it('a refused own-modes marker write with no registry.json leaves load quiet and the registry writable', async () => {
  // rm registry.json and the marker; refuse.ownModes = 'EPERM'; fresh = await freshRegistry()
  expect(() => fresh.load()).not.toThrow()
  expect(await fresh.openProcessAgent(input)).not.toBeNull()
  await fresh.flush()
  expect(existsSync(join(directory, 'registry.json'))).toBe(true)
  expect(existsSync(marker)).toBe(false)
  expect(lines).toContain('[registry] own-modes marker not written · EPERM')
  expect(lines.join('\n')).not.toContain(directory)
})

it('a refused own-modes marker write keeps the saved rows and never reads as an unreadable registry', async () => {
  // rm the marker only; refuse.ownModes = 'EPERM'; fresh.load()
  expect(fresh.byAgent(input.agentId)).toBeDefined()
  expect(lines.join('\n')).not.toContain('registry is unreadable')
  // Not write-blocked: a second agent is admitted (agentId 'second-agent', tmuxPane '%2', pid 102, startMarker 'fixture-102').
  expect(await fresh.openProcessAgent(second)).not.toBeNull()
})

it('a refused own-modes marker write is logged once over two loads', async () => {
  // rm the marker; refuse.ownModes = 'EPERM'; fresh.load(); fresh.load()
  expect(lines.filter(line => line.includes('own-modes marker not written'))).toHaveLength(1)
})

it('a registry.json whose read is refused still blocks writes and says it is unreadable', async () => {
  // refuse.read = 'EACCES'; fresh.load()
  expect(lines).toContain('[registry] registry is unreadable; refusing to overwrite it: EACCES')
  expect(await fresh.openProcessAgent(second)).toBeNull()
})
```

- [ ] **Step 2: Run them to verify the first three fail and the fourth passes**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/registry.diskFailure.spec.ts`
Expected: test 1 FAIL (load throws EPERM), test 2 FAIL (`openProcessAgent` returns null, "unreadable" logged), test 3
FAIL (0 lines), test 4 PASS. The e2e red is already recorded (spec, `sandbox.e2e.ts:80`); run it once here to confirm:
`cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/sandbox.e2e.ts` → FAIL at line 80,
`expected '' to contain 'out of reach'`.

- [ ] **Step 3: Commit the red tests** (`git add cli/src/lib/registry.diskFailure.spec.ts`; message names #5514 and
  that the tests fail).

- [ ] **Step 4: Implement `markOwnModes()`** in `registry.ts`: `try { atomicWriteJson(OWN_MODES_FILE, Date.now(), 'trust') }`,
  on `catch` log the Global Constraints line with `errorKind(error)` via `console.error` unless
  `ownModesMarkerFailureLogged`, then set it; never rethrow. Replace both call sites (`if (ownModes) this.markOwnModes()`
  inside the `try`; `this.markOwnModes()` in the no-file branch of the `catch`). A one-line comment says why: a marker
  that cannot be written only means the next load sweeps the forced modes again; it is no reason to refuse the registry.

- [ ] **Step 5: Run the unit spec and the sandbox e2e to verify they pass**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/registry.diskFailure.spec.ts src/lib/registry.spec.ts`
Expected: PASS (registry.spec's own-modes cases still pass).
Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/sandbox.e2e.ts --reporter=default --reporter=json --outputFile.json=<scratchpad>/sandbox.json`
Expected: PASS; record the file's time from the JSON (B3 needs it).

- [ ] **Step 6: Commit** `cli/src/lib/registry.ts`.

### Task A2: The spec and the plan (PR A)

**Effort:** medium. **Depends on:** none. **Test:** none (docs only, one commit).

**Files:**
- Add: `docs/plans/2026-12-15-sandbox-status-read-design.md`, `docs/plans/2026-12-15-sandbox-status-read-plan.md`

- [ ] **Step 1: Commit both files** as they stand on the branch.

---

## PR B: `chore/5514-macos-e2e-job`

### Task B1: Qualify the macOS-only candidates on this Mac (PR B)

**Effort:** high. **Depends on:** none (runs at `origin/main`). **Test:** none; it commits nothing. Its output is the
qualification table B3 applies and PR B's body carries.

**Files:** none changed. Worktree: the detached `5514-qualify` (Global Constraints); output in the scratchpad.

Candidates (spec inventory, re-checked at `93b8513226`): `deviceCmux`, `dialTerminalFollow`, `dialTerminalVoice`,
`dialTmuxTerminal`, `dialVscodeFollow`, `identityHoldVisible` (whole file macOS-only); `deviceCodex`, `dialAppFilter`,
`enginehomes` (one darwin test each). Not run here: `sandbox` (A1 qualifies it, red on main for this item's cause),
`dialHerdrTerminal` (no herdr on the runner), the two dial evals, `diskfull`/`updateHostile` (the full-disk step).

- [ ] **Step 1: Read each candidate** and confirm it drives fakes only: no real app, no `osascript`/`open` reaching a
  real app, nothing of the person's homes. A candidate that would touch a real app or home is not run; report it.

- [ ] **Step 2: Run the candidates in one run, one file at a time**

Run: `cd cli && HARNESS_TEST_WORKERS=4 E2E_BUNDLE=1 E2E_ARTIFACTS_DIR=<scratchpad>/qualify-logs npx vitest run --config vitest.e2e.config.ts e2e/deviceCmux.e2e.ts e2e/dialTerminalFollow.e2e.ts e2e/dialTerminalVoice.e2e.ts e2e/dialTmuxTerminal.e2e.ts e2e/dialVscodeFollow.e2e.ts e2e/identityHoldVisible.e2e.ts e2e/deviceCodex.e2e.ts e2e/dialAppFilter.e2e.ts e2e/enginehomes.e2e.ts --reporter=default --reporter=json --outputFile.json=<scratchpad>/qualify.json`

Record `uptime`'s load before and after.

- [ ] **Step 3: Write the table** from the JSON: per file, `endTime - startTime`, passed / failed / skipped counts, and
  for each red its first failing assertion and cause (read the daemon logs under `qualify-logs`). A file that passes no
  test here (all skipped) is a finding with its reason. A red's verdict: **small clear fix** (named: file, line,
  cause, red test) or **reasons entry** (`red on main: <cause>`). A partly-darwin file (`deviceCodex`, `dialAppFilter`,
  `enginehomes`) whose whole run exceeds 3 minutes is marked `-t` with its darwin test's exact name.

- [ ] **Step 4: Report the table** to the caller. A small clear fix becomes its own task (planner update: its files,
  its red test from the red seen here), committed on `chore/5514-macos-e2e-job` red then green and named in PR B's body.

### Task B2: The macOS config and the guard (PR B)

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `cli/vitest.e2e.macos.config.ts`
- Create: `cli/src/testing/e2eOsCoverage.spec.ts`

**Interfaces:**
- Produces: `cli/vitest.e2e.macos.config.ts` exports `MACOS_E2E_FILES: string[]` (paths as `e2e/<name>.e2e.ts`) and a
  default config, `defineConfig({ ...config, test: { ...config.test, include: MACOS_E2E_FILES } })` over
  `vitest.e2e.config.js`, spread rather than `mergeConfig` (as `vitest.e2e.dialHosts.config.ts`, whose comment says why).
  Its doc comment says what it holds and that `e2eOsCoverage.spec.ts` guards it.
- Produces: in the spec, `const REASONS: Record<string, string>` (file → why no OS job runs it), which B3 edits.

Initial `MACOS_E2E_FILES`: `sandbox`, `deviceCmux`, `dialTerminalFollow`, `dialTerminalVoice`, `dialTmuxTerminal`,
`dialVscodeFollow`, `identityHoldVisible`, `deviceCodex`, `dialAppFilter`, `enginehomes`. Initial `REASONS`:
- `dialHerdrTerminal`: needs a herdr binary; the macOS runner has none and the workflow downloads none.
- `dialAppEvalIterm`, `dialAppEvalChatgpt`: a dial eval measured against a baseline the eval climb rewrites; run by its
  tester by hand.
- `diskfull`, `updateHostile`: their darwin tests need `DISKFULL=1` and a disk image; run by `e2e (macOS)`'s full-disk
  step.

The guard (in the spec, not exported):
- `type Platform = 'darwin' | 'win32'`
- `function offLinuxPlatforms(source: string): Set<Platform>`: parse with `ts.createSourceFile` (import `typescript` as
  `src/architecture.fileIds.spec.ts` does). For every call `X.skipIf(cond)` / `X.runIf(cond)` (`X` a `describe`, `it`
  or `test` chain), evaluate `cond` three-valued (`true | false | unknown`) for a platform P: `process.platform === 'Y'`
  / `!== 'Y'` is known; `!`, `&&`, `||` and parentheses follow Kleene logic; an identifier bound by a top-level
  `const NAME = <expr>` in the same file evaluates its initializer; anything else is unknown. The gate keeps its tests
  off Linux when `skipIf` gives `true` or `runIf` gives `false` for `'linux'`; it then adds each P in `darwin`, `win32`
  where `skipIf` does not give `true` (or `runIf` does not give `false`).
- `function uncovered(files: ReadonlyMap<string, string>, lists: { macos: readonly string[]; windows: readonly string[]; reasons: Readonly<Record<string, string>> }): string[]`:
  `"<file>: <platform>"` for each off-Linux platform of a file that is in neither that platform's config nor `reasons`.
- The real configs are read as `src/testing/testNode.spec.ts` reads `vitest.e2e.config.js` (a dynamic import cast
  through `as string`, so the build's `rootDir` stays `src`), taking `.test.include`.

- [ ] **Step 1: Write the fixture tests** (each source a short string, file name `e2e/a.e2e.ts`):

```ts
it('a describe kept to macOS is reported until a list names it', () => {
  const src = "describe.skipIf(process.platform !== 'darwin')('x', () => {})"
  expect(uncovered(new Map([['e2e/a.e2e.ts', src]]), { macos: [], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: darwin'])
  expect(uncovered(new Map([['e2e/a.e2e.ts', src]]), { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual([])
})
it('reads a gate through a constant', () => {
  expect(offLinuxPlatforms("const MAC = process.platform === 'darwin'\ndescribe.skipIf(!MAC)('x', () => {})")).toEqual(new Set(['darwin']))
  expect(offLinuxPlatforms("const ON = process.env.DISKFULL === '1' && process.platform === 'darwin'\ndescribe.skipIf(!ON)('x', () => {})")).toEqual(new Set(['darwin']))
})
it('reads a gate with another condition and a chained each', () => {
  expect(offLinuxPlatforms("it.skipIf(process.platform !== 'darwin' || !existsSync(X)).each([1])('x', () => {})")).toEqual(new Set(['darwin']))
})
it('a Windows-only test is covered by the Windows config, not the macOS one', () => {
  const src = "it.runIf(process.platform === 'win32')('x', () => {})"
  const files = new Map([['e2e/a.e2e.ts', src]])
  expect(uncovered(files, { macos: ['e2e/a.e2e.ts'], windows: [], reasons: {} })).toEqual(['e2e/a.e2e.ts: win32'])
  expect(uncovered(files, { macos: [], windows: ['e2e/a.e2e.ts'], reasons: {} })).toEqual([])
})
it('a gate that runs on Linux is not flagged', () => {
  for (const src of ["it.skipIf(process.platform === 'win32')('x', () => {})",
    "it.runIf(['darwin', 'linux'].includes(process.platform))('x', () => {})",
    "describe.runIf(process.env.PERF === '1')('x', () => {})",
    "it.runIf(process.platform !== 'win32')('x', () => {})"]) expect(offLinuxPlatforms(src), src).toEqual(new Set())
})
```

Real-tree tests:

```ts
it('every e2e file kept off Linux runs in its OS job or names why', () => {
  // files: every cli/e2e/*.e2e.ts (non-recursive), keyed 'e2e/<name>'
  expect(uncovered(files, { macos, windows, reasons: REASONS })).toEqual([])
})
it('each listed file exists and is kept off Linux on its platform', () => {
  // each macos entry: in files, offLinuxPlatforms has 'darwin'; each windows entry: in files, has 'win32';
  // each REASONS key: in files, offLinuxPlatforms not empty
})
```

- [ ] **Step 2: Run to verify they fail** — `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/testing/e2eOsCoverage.spec.ts`;
  expected FAIL: the functions are not written (write the tests against stub signatures that throw, so the failure is
  the assertion, not a missing import). Commit the red spec.

- [ ] **Step 3: Implement** `offLinuxPlatforms`, `uncovered`, `REASONS` and `cli/vitest.e2e.macos.config.ts`.

- [ ] **Step 4: Run to verify they pass** — the same command, PASS; then
  `cd cli && npx vitest list --config vitest.e2e.macos.config.ts --filesOnly` lists exactly the ten files, and
  `cd cli && npm run typecheck` passes.

- [ ] **Step 5: Commit** the config and the spec.

### Task B3: The macOS job runs the config, and B1's outcomes applied (PR B)

**Effort:** high (a workflow: PR B needs two security reviews). **Depends on:** B1 (the table), B2 (the config, the
spec).

**Files:**
- Modify: `.github/workflows/cli-e2e.yml` (the header comment; job `e2e-macos-disk`)
- Modify: `cli/vitest.e2e.macos.config.ts`, `cli/src/testing/e2eOsCoverage.spec.ts` (`REASONS`) per B1
- Modify: `docs/validation-and-release.md` (the paragraph on **CLI end to end**, ~350: the macOS runner also runs the
  files only macOS runs, `cli/vitest.e2e.macos.config.ts`, and the guard names why any other is not run)

- [ ] **Step 1: Apply B1's table.** A candidate red on main with no small fix leaves `MACOS_E2E_FILES` for a `REASONS`
  entry `red on main: <cause>`. A partly-darwin file marked `-t` leaves `MACOS_E2E_FILES` for a `REASONS` entry
  `its darwin test runs in e2e (macOS)'s own step, filtered with -t`, and gets that step in step 3. Run the guard spec:
  PASS.

- [ ] **Step 2: Show the "ran no test" check fail first.** The check (used in step 3), as a node one-liner on the
  vitest JSON named by `RESULT`: exit 1 when `testResults` is empty, `numFailedTests > 0`, or any entry of `testResults`
  has no assertion with status `passed` (printing those files' names); else exit 0. Run it on a scratchpad copy of B1's
  `qualify.json` in which one passing file's assertions are all set to `skipped`: exit 1, that file named. Then on A1's
  `sandbox.json`: exit 0. Record both in PR B's body.

- [ ] **Step 3: Change the job.** Key `e2e-macos-disk` → `e2e-macos`, name `e2e (macOS)`; runner, `if`, checkout,
  setup-node, tmux, `npm ci` and the full-disk step unchanged. After the full-disk step, with `if: ${{ !cancelled() }}`:
  - "The files only macOS runs": env `E2E_BUNDLE: '1'`, `E2E_ARTIFACTS_DIR` as the full-disk step;
    `npx vitest run --config vitest.e2e.macos.config.ts --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/e2e-macos.json"`.
  - "Every listed file passes a test, none only skipped": env `RESULT: ${{ runner.temp }}/e2e-macos.json`, the step 2
    check. A comment says why: a skipped file reads as a pass (as `agent-browser-podman`'s step).
  - Per `-t` file from B1: one step `npx vitest run --config vitest.e2e.config.ts e2e/<file> -t '<darwin test name>'`
    with its own JSON and the same check.
  - The JSON results uploaded (`cli-e2e-macos`, `if: ${{ !cancelled() }}`, 7 days); the failing tests' daemon logs
    step kept, its artifact renamed `cli-e2e-daemon-logs-macos`.
  - `timeout-minutes`: `ceil(2 × (4.5 + B1's measured minutes of the files in the job, plus A1's sandbox time)) + 10`,
    at least 30; the arithmetic in PR B's body.
  - The header comment's "the macOS full-disk job" and the job's own comment say what it now runs. No new action,
    secret, permission or download.

- [ ] **Step 4: Lint** — `actionlint .github/workflows/cli-e2e.yml` if installed, else
  `python3 -c "import yaml,sys; yaml.safe_load(open(sys.argv[1]))" .github/workflows/cli-e2e.yml`; and the guard spec
  once more: PASS.

- [ ] **Step 5: Commit** the workflow, the config, the spec and the doc.

---

## Windows (confirmed at `93b8513226`, no task)

`windows.yml` runs `npx vitest run --config vitest.e2e.windows.config.ts` (its step "The dial, end to end, on a stand-in
dial"), on demand and from `ci.yml`'s `windows-e2e` for a PR whose paths `scripts/ci-plan.py` selects (that config and
the files it names among them). Every Windows-gated e2e file (`dialWindows`, `dialWindowsAppSessions`, the one win32 test
of `dialWindowsTools`) is in that config; B2's real-tree test holds it so.

## Verification

**PR A** (macOS is the platform the fix is for; Linux runs the unit spec on PR CI; Windows runs the same `load()`):
1. **The sandbox, end to end, on this Mac:** `cli/e2e/sandbox.e2e.ts` red on `main` (`93b8513226`, line 80) and green on
   PR A's head (A1 steps 2 and 5): a real daemon in a throwaway home, no backend (the daemon is signed out), Codex's
   seatbelt profile through `/usr/bin/sandbox-exec`. What a person sees: `harness status` in the sandbox prints
   "◌ out of reach …" instead of nothing. No workflow runs it on GitHub until PR B; it runs locally.
2. **Local gates** (`python3 scripts/local-checks.py --list cli/src/lib/registry.ts cli/src/lib/registry.diskFailure.spec.ts`):
   `cli-core` (`npm run test:core`, in `cli/`, macOS) and `cli-portability` (`npm run test:portability`, in `cli/`),
   both with `HARNESS_TEST_WORKERS=4`, on the final head; receipts from `python3 scripts/local-checks.py --run` pasted
   into the PR body before ready.
3. **What PR CI does not run:** the per-file coverage gates above. The full e2e suite by hand: not run; the change only
   alters what happens when the marker write fails, which no Linux runner provokes, and the one flow it changes is the
   macOS sandbox spec of check 1 (open question 1).

**PR B** (macOS and the guard on Linux; Windows only read):
1. **The guard spec** on PR CI's unit suite (Linux), and locally (B2, B3).
2. **One run of CLI end to end by hand** on `chore/5514-macos-e2e-job` (Actions → CLI end to end → Run workflow, no
   inputs; `gh workflow run cli-e2e.yml --ref chore/5514-macos-e2e-job`), only after PR A is on `main` and PR B is
   rebased onto it, never beside another heavy workflow. To see: `e2e (macOS)` green, its "files only macOS runs" step
   lists every file of `MACOS_E2E_FILES` passed, the check step green. Its time against before (3:34 to 4:31, nightly
   runs 2026-12-11 to 2026-12-15) goes in PR B's body. A runner-only failure is fixed, or the file moves to `REASONS`,
   and the workflow runs once more on the new head.
3. **Local gates:** `python3 scripts/local-checks.py --list cli/vitest.e2e.macos.config.ts cli/src/testing/e2eOsCoverage.spec.ts .github/workflows/cli-e2e.yml docs/validation-and-release.md`
   names none (`{}` at `93b8513226`).
4. **Merge:** two independent security reviews in PR B's body and a hand merge (AGENTS.md, workflow changes).

**Found, not done (final report):** PR CI's `linux-e2e` runs a PR's own e2e files on Linux only, so a PR changing a
macOS-only spec is not run on a Mac before merge (spec, Non-goals). Each B1 reasons entry `red on main: <cause>`.

## Planner's questions, settled by the builder

1. **No full e2e suite by hand for PR A.** The change acts only when the marker write fails, which no Linux runner
   does; PR CI's `linux-e2e` already runs `hookWait.e2e.ts` for any change to `cli/src/lib/registry.ts`
   (`LINUX_E2E_HOOK_WAIT_PATHS`), and the sandbox spec runs on this Mac. PR B's run by hand, after PR A is on `main`,
   runs the whole suite on a head that holds PR A. (Builder's call; the leader may overrule.)
2. **PR B's run by hand is `cli-e2e.yml` as it is, once:** no new macOS-only input (a switch the run needs once is
   not worth keeping). It holds about 12 runners for about 45 minutes, the one heavy workflow at that time. (Builder's
   call.)

## The leader's go on the plan (Leader01, 2026-12-15, message m5eu02qt)

Both calls above stand. `cli/src/lib/registry.ts` is a core file (`cli/src/architecture.coreFiles.txt`): PR A runs
`npm run test:core` locally with its receipt in the body, and its final review is a core review (cli/AGENTS.md,
"Protect the core"). The fix stays a removal of a throw, not a new rule in the core: a `try`/`catch` around the marker
write and its one log line, nothing more. Task A2's commit is the builder's own (phases.md: the spec and plan are the
branch's first commit on the go).
