# Temporary Codex homes: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The daemon sets nothing up in a Codex home the open scan finds under the system's temporary folders.

**Architecture:** One pure file says which folders are temporary roots and whether a path is under one. The devices'
service works the roots out once and hands them to `dialHomeSetup` as one dep. `dialHomeSetup` skips a temporary home in
a scan, and a recorded one at the start pass. `codexHomes()` then no longer lists such a home, so the plugin's setup
never sees it and does not change.

**Tech stack:** TypeScript (Node 22/24), Vitest, the e2e harness (`IsolatedDaemon`).

**Spec:** [2026-11-16-dial-skill-every-home-design.md](2026-11-16-dial-skill-every-home-design.md), section "Temporary
Codex homes (2026-11-30)" and the bullet under "A Codex home from a rollout path". Nothing else of it.

## Global constraints

- Base: `origin/main` at 42fbbb257e or later (pull request 4685 is in it). The branch starts one commit behind: rebase
  first. Run CLI commands from `cli/`.
- **Hard limits, whole in every brief:** on the Mac run no codex, no claude, and no process named `codex`, the e2e
  suite's HOLDER included. `deviceDialSkill.e2e.ts` runs only on CI or in a Podman container (Verification 2). Never open
  `~/.codex`, `~/.claude`, `~/.harness` or a keychain. Tests use throwaway folders. No CPU-hog loops. No full suite on
  the Mac: the test files a task names, no more.
- Code and tests name no login file. The cross-read scan (Verification 1) runs before each push.
- Not touched: `dialCodexPluginSetup*`, `devices/claudePlugin*`, `devices/codexPlugin*`, `dialPluginSetup*`,
  `deviceClaude/`, `lib/sessionSearch/`, `SETUP_COUNTS`, `src/core/`, `architecture.coreFiles.txt`. Two other branches
  (`plugin-no-kill`, `engine-login-kill`) edit near here: no reformatting and no moved lines.
- `harness device codex enable|disable` does not change: it is the person's own act, temporary homes included.
- The log line, exact, through `sayOnce`, from scans only, once a process, no path:
  `[device] dial setup · codex · skipped · temporary`. No count anywhere.
- No Windows root. Whole segments, case ignored on macOS only. `within()` is not used for the comparison.
- Every new test injects its own roots. Both rigs default to none, so no existing test changes what it does.
- No switch, no env var, no new file in the data folder, no timer, no migration.
- Comments say why, in plain sentences; docs in English; no em dash.

## Review focus

1. `TMPDIR` set to the home folder, to a folder above it, or relative: no home of the person's becomes temporary
   (task 1).
2. An account whose home is under `/tmp` (a container, CI): `/tmp` is no root there, a `TMPDIR` inside the home still is
   (task 1).
3. `CODEX_HOME` under a temporary folder, written through a link or in another case on macOS: the scan's real path is
   still the person's own home (task 2).
4. A home outside the roots that is gone when the scan resolves it: refused `(missing)` as today, never said temporary
   (task 2).
5. A temporary root that does not exist (no `/dev/shm`, a `TMPDIR` removed since): left out, the others hold (task 1).

---

### Task 1: What a temporary folder is

**Effort:** high. **Depends on:** none.

**Files:** Create `cli/src/cable/codexTemporaryHome.ts`, `cli/src/cable/codexTemporaryHome.spec.ts`.

**Produces:**
```ts
/** Real paths, and how this platform compares them. */
export interface TemporaryRoots { readonly roots: readonly string[]; readonly ignoreCase: boolean }
/** Worked out once a process start. [realpath] throws for a path that does not resolve. */
export function temporaryRoots(at: { platform: NodeJS.Platform; tmpdir: string; home: string; realpath(path: string): string }): TemporaryRoots
/** [path] is a root or under one: strings alone, no file is read. */
export function underRoot(path: string, temporary: TemporaryRoots): boolean
/** The same path as this platform compares them. */
export function samePath(a: string, b: string, temporary: TemporaryRoots): boolean
```
- `darwin`: `/private/tmp`, `/private/var/tmp`, `/private/var/folders`, then `tmpdir`. `linux`: `/tmp`, `/var/tmp`,
  `/dev/shm`, then `tmpdir`. Any other platform: `{ roots: [], ignoreCase: false }`, with nothing resolved.
- A `tmpdir` that is not absolute (`posix.isAbsolute`) is ignored. Each root by `realpath`, left out when that throws,
  once each in that order. `ignoreCase` is `darwin` alone.
- Dropped: a root `home` is or is under, `home` by `realpath`, as it is when that throws.
- A path is under a root when it equals it or starts with it and a `/`. Case folded with `toLowerCase()`, both sides.
- Imports `node:path` alone. The header comment says why: a throwaway home is the test's or the tool's, and on
  2026-11-30 an eval's homes were set up.

- [ ] **Step 1: the failing spec.** `realpath` is a table in the test (`links`, with `gone` throwing), so every case
  runs on every platform.
  - `the roots of each platform`:
    - darwin, tmpdir `/var/folders/ab/T` (a link to `/private/var/folders/ab/T`), home `/Users/a`: `{ roots:
      ['/private/tmp', '/private/var/tmp', '/private/var/folders', '/private/var/folders/ab/T'], ignoreCase: true }`;
    - linux, tmpdir `/tmp`, home `/home/a`: `{ roots: ['/tmp', '/var/tmp', '/dev/shm'], ignoreCase: false }`;
    - win32, tmpdir `C:\Users\a\AppData\Local\Temp`, and freebsd: `{ roots: [], ignoreCase: false }`, `realpath` never
      called.
  - `a root that does not resolve is left out` (`/dev/shm` gone; tmpdir gone), `a relative TMPDIR is ignored` (`tmp`,
    `''`, `./t`).
  - `a root that is, or holds, the home is dropped`: tmpdir `/home/a` and `/home` with home `/home/a`; home `/tmp/box/home`
    drops `/tmp` and keeps tmpdir `/tmp/box/t`; home `/home/a` a link to `/var/tmp/a` drops `/var/tmp`; darwin home
    `/Private/TMP/a` drops `/private/tmp`; a home that does not resolve is taken as it is; tmpdir `/home/a/tmp` inside
    the home stays a root; tmpdir `/home/ab` with home `/home/abc` stays one.
  - `under a root`: for each root of each platform, the root, `<root>/x` and `<root>/x/y` true; `<root>x`, its parent and
    `/` false; `/Private/TMP/x` true with `ignoreCase`, `/TMP/x` false on Linux; with no roots always false.
  - `the same path`: equal; `/A/b` and `/a/B` with `ignoreCase` only; `/a` and `/a/b` never.
- [ ] **Step 2:** `npx vitest run src/cable/codexTemporaryHome.spec.ts` fails: no such module. Commit the red test.
- [ ] **Step 3:** implement. **Step 4:** it passes, and `npm run typecheck`. Commit.

### Task 2: A scan sets nothing up in a temporary home

**Effort:** high. **Depends on:** 1.

**Files:** Modify `cli/src/cable/dialHomeSetup.ts`, `cli/src/cable/dialHomeSetup.spec.ts`,
`cli/src/cable/dialSetup.spec.ts`, `cli/src/services/devices.ts`, `cli/src/services/devices.spec.ts`.

**Consumes:** task 1's `TemporaryRoots`, `temporaryRoots`, `underRoot`, `samePath`.

**Produces:**
- `DialHomeSetupDeps.temporary: TemporaryRoots`, required ("The folders a home the scan found is left alone in, worked
  out once a process start"). `DialSetupDeps` has it by `extends`; `dialSetup.ts` does not change.
- In `createDialHomeSetup`, which task 3 uses:
  ```ts
  /** The Codex homes the person or Orca chose: never temporary. As the last start pass read them. */
  let chosen: string[] = [deps.codexHome]
  /** [path] where it really is, when that is under a temporary root; else undefined. Resolved only when it is not plainly
   *  under one, and not at all with no root. */
  const temporaryPlace = (path: string): string | undefined
  ```
  `startPass` sets `chosen = [deps.codexHome, ...adopted.codex]` right after `const adopted = deps.adopted()`.
- In `scanned()`, after the `handled`/`isRefused`/no-place line and before `ownDirectory`: temporary when
  `temporaryPlace(home)` is a path and no chosen home is it (`samePath(realOr(chosenHome), place, deps.temporary)`). The
  chosen homes are resolved only then, once a scan. A temporary home is said once and skipped: not settled, not refused.
- `services/devices.ts`, in the `createDialSetup` call: `temporary: temporaryRoots({ platform: apps.platform, tmpdir:
  tmpdir(), home: homedir(), realpath: realpathSync })`, with its comment: once a process start, and `os.homedir()`
  honours `HOME`.
- The header comment of `dialHomeSetup.ts`: "each Codex home the open scan finds a session in" gains "but a temporary
  one".

- [ ] **Step 1: the failing specs.** Both rigs first: `temporary: { roots: [], ignoreCase: false }` before `...over`;
  `dialSetup.spec.ts`'s `rig` takes `over: Partial<DialSetupDeps> = {}` spread last. In `dialHomeSetup.spec.ts`:
  ```ts
  const SKIPPED = '[device] dial setup · codex · skipped · temporary'
  /** A temporary root of the test's own, and a home in it, by their real paths as lsof names one. */
  function temporaryHome() {
    const root = realpathSync(folder())
    const home = join(root, 'codex')
    mkdirSync(home)
    return { home, temporary: { roots: [root], ignoreCase: false } }
  }
  ```
  A new `describe('a temporary Codex home ...')`; `said` is `r.lines.filter((line) => line === SKIPPED).length`:
  - `gets nothing, and is said once, by a scan`: after `started()` said is 0; after two `scanned([ownerIn(home)])`,
    `readdirSync(home)` is `[]`, `codexHomes()` is `[r.codexHome]`, the record's `homes.codex` is
    `[skillsOf(r.codexHome)]`, `r.counted` is `[['codex', 'set up']]`, said is 1.
  - `is read by nothing`: with `fileCalls()` on after `started()`, a scan of it makes no call whose path starts with the
    root; the same for an owner whose home is missing under the root: said is 1, and no line has `path refused`.
  - `takes none of the 64 places`: `MAX_HOMES + 1` existing homes under the root, then one outside it, in one scan: the
    last has the skill and `codexHomes()` is it and the default.
  - `reached through a link is judged by where it is`: a link outside the root to the home is skipped.
  - `one outside the roots that is gone is refused as before`: `dial skill: path refused (missing)`, said is 0.
  - `the person's own is served`, `it.each` of default (`codexHome`) and adopted or Orca (`adopted().codex`), each given
    as a link outside the root to the home: the owner by the real path has the skill, is in `codexHomes()`, said is 0.
    And the default given as `home.toUpperCase()` with `ignoreCase: true`: the owner by `home` is served, said is 0.
  - `a home adopted since waits for the next start pass`: skipped; after `started()` the next scan serves it.
  - `the scan gives Claude Code no home` (guard, green from the start): plugin on, owners `{ engine: 'claude', record,
    tty }` in another home, `record` once `<home>/projects/-w/s.jsonl` and once a Codex rollout's shape: that home stays
    empty and the record's `homes.claude` holds the default's folder alone.

  In `dialSetup.spec.ts`: `a temporary home recorded at an older version, then scanned, runs no codex`: root and home as
  above, `writeSetup` with `dial: true`, `homes.codex` the home's real skills folder (made, empty), `codexPlugin: { [home]:
  '0.6.58' }`; `state.codex = true`; `started()`, `scanned([ownerIn(home)])`. `r.codexLooked.map(([at]) => at)` does not
  hold `home` and does hold `realpathSync(r.codexHome)`; `r.codexIn(home).calls` is `[]`; `readSetup(dataDir).codexPlugin`
  still has `[home]: '0.6.58'`.

  In `devices.spec.ts`, beside `a scan's owners reach the dial setup`: `a Codex home under the temporary folder is set up
  nothing`: `vi.useFakeTimers()`; homes `<homes>/t/codex` and `<homes>/work/codex` made; `vi.stubEnv('TMPDIR',
  join(homes, 't'))` before `start`; one owner in each, the temporary first, ids of their own. Once the second holds
  `DIAL_SKILL`: no `skills` in the first, and the line is in `logs` once.
- [ ] **Step 2:** `npx vitest run src/cable/dialHomeSetup.spec.ts src/cable/dialSetup.spec.ts` and `npx vitest run
  src/services/devices.spec.ts -t "under the temporary folder"`. Expected: red are `gets nothing`, `is read by nothing`,
  `takes none`, `reached through a link`, `a home adopted since`, the `dialSetup` one and the `devices` one; the others are
  guards and pass. Commit.
- [ ] **Step 3:** implement. **Step 4:** the same commands pass, every earlier test unchanged, and `npm run typecheck`.
  Commit.

### Task 3: A recorded temporary folder is left as it is

**Effort:** high. **Depends on:** 2.

**Files:** Modify `cli/src/cable/dialHomeSetup.ts`, `cli/src/cable/dialHomeSetup.spec.ts`.

**Consumes:** task 2's `chosen`, `temporaryPlace`, `temporaryHome()` and `SKIPPED`.

**Produces:** in `startPass`'s filter of recorded folders, after the `missing` branch and the `state !== 'ok'` line and
before `refreshSkill`: for `codex` alone, kept and not written when `temporaryPlace(dirname(skills))` is a path and no
chosen home's `skillsFolderOf(home, false, deps.uid)` is `skills` (`samePath`). Nothing is logged or counted there.

- [ ] **Step 1: the failing specs**, in task 2's `describe`. `recorded()` is `temporaryHome()` with `OLD_SKILL` in its
  real skills folder and that folder in the record (`dialOnce`):
  - `recorded, is not brought current`: after `started()` and `attached()` the file is still `OLD_SKILL`, the folder is
    still recorded, said is 0.
  - `recorded, disable still removes it`: `writeRemoved(dataDir, 'codex', true)`, `started()`: no skill file, the record's
    `homes.codex` is `[]`.
  - `recorded and gone, leaves the record`: the home removed, `started()`: the folder is not in the record.
  - `a Claude Code folder recorded there is still brought current`: the same folder in `homes.claude`, plugin on.
  - `the default home's skills linked there is still brought current`, `it.each` of default and adopted. The home's own
    write must be waiting out its hour, or it would bring the folder current by itself and prove nothing: home outside the
    root with `skills` linked to `<root>/s/skills`, that folder `chmodSync(0o500)`; `started()` (the write fails, the home
    is refused); `chmodSync(0o700)`, `oldSkillIn` it, the record written again with it in `homes.codex`; `started()`: the
    file is `DIAL_SKILL`. The folder's mode is put back in a `finally`.
  - `a scanned home's skills linked there is brought current at its scan`: an owner outside the root, its `skills` linked
    to the recorded folder under it: after `started()` still `OLD_SKILL`, after `scanned([owner])` `DIAL_SKILL`.
- [ ] **Step 2:** `npx vitest run src/cable/dialHomeSetup.spec.ts`: red are `recorded, is not brought current` and
  `a scanned home's skills linked there`; the rest are guards. Commit.
- [ ] **Step 3:** implement. **Step 4:** it passes, as does `src/cable/dialSetup.spec.ts`; before the commit, the chosen
  exception taken out for one run makes `the default home's skills linked there` fail. Commit.

### Task 4: End to end, and the two doc lines

**Effort:** medium. **Depends on:** 2. One commit: it changes no behavior. Its red run is Verification 2.

**Files:** Modify `cli/e2e/deviceDialSkill.e2e.ts`, `cli/AGENTS.md`, `docs/cli.md`.

- [ ] **Step 1:** in the case `a Codex in another home is set up once the scan sees it, and what the person removes stays
  removed` (no new daemon): `const temporary = join(d.env.TMPDIR!, 'codex-temporary')`, held with the others, so the wait
  is for four rollouts (its name and comment too). After the scan's report: `readdirSync(temporary)` is `['sessions']`,
  and the `[device] dial setup · codex · skipped · temporary` line is in the log once. At the case's end, after `enable`
  and the other home's skill again: both the same. The exact list of `both homes recorded` already holds that it is not in
  the record. The file's header comment gains: a Codex in a home under the daemon's temporary folder gets nothing in the
  same scans. The fake Codex is 0.160.0, so no plugin runs here in any home: that no `codex` runs is `dialSetup.spec.ts`'s.
- [ ] **Step 2:** `cli/AGENTS.md`, devices row: "the dial skill in each Claude Code and Codex home" gains ", but a
  temporary Codex home the scan found (`cable/codexTemporaryHome.ts`),". `docs/cli.md`, the `harness device codex` row:
  "in each Codex home it knows" gains ", but one it only found under the system's temporary folders". Nothing
  else in either line.
- [ ] **Step 3:** `npm run typecheck`. The e2e file is not run on the Mac. Commit.

---

## Verification

Platforms: macOS and Linux change; Windows has no root and only runs the code. CLI only. No field or disk count is added.

1. **Before each push**, on the Mac, from the worktree: the test files of the tasks (above), `npm run typecheck`, and the
   cross-read scan:
   ```bash
   cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -c 'import unittest, test_ci_plan; unittest.main(module="test_ci_plan", argv=["cross-read-scan", "-v", *test_ci_plan.FullCheckoutTests.NAMES])'
   ```
   Passed: `OK`, nothing skipped. Also `git diff origin/main --stat -- cli/src/core cli/src/architecture.coreFiles.txt
   cli/src/deviceClaude cli/src/devices` is empty.
2. **The e2e case, red then green, in Podman** (never on the Mac). Ask the orchestrator first who holds the machine
   `harness`; one heavy run there at a time.
   - Own container, removed after: `podman run -d --name temp-codex-homes --cpus 2 --memory 4g ubuntu:24.04 sleep
     infinity` on the machine `harness`; no mount and no forwarded agent. tmux, zsh, lsof, git, python3 and Node 24.22.2
     in it; the tests run as a normal user, not root. The harness gives each daemon its own home, data folder, tmux,
     ports and fake backend under its own root: no account, no login, no person's home.
   - The source goes in by `podman cp` of a shallow clone made in the scratchpad: `git clone --depth 20 --branch
     fix/temp-codex-homes file://<worktree> src`, then `git -C src fetch --depth 20 file://<worktree>
     refs/remotes/origin/main:refs/remotes/origin/main`. Then `npm ci` in `cli/`. `E2E_REAL_CODEX` unset.
   - Command: `npx vitest run --config vitest.e2e.config.ts e2e/deviceDialSkill.e2e.ts -t "a Codex in another home"`.
     Red: in the container's copy alone, `git checkout <task 1's code commit> -- src/cable/dialHomeSetup.ts
     src/services/devices.ts`: fails on the temporary home holding `skills`. Green: the head restored, it passes, then the
     whole file once. `podman rm -f temp-codex-homes` after.
   - A person should see: the held home under `HOME` gets the skill and the one under `TMPDIR` only its `sessions`, in
     the same scans.
3. **Receipt (`cli-core`)**: `src/services/` changed, so `python3 scripts/local-checks.py --list <the changed files>`
   names `cli-core` alone (`npm run test:core`, 100% per file in `src/core` and `src/services`, which PR CI does not run).
   Once, at the final head, clean tree: `python3 scripts/local-checks.py --run`, in Verification 2's container, because a
   core spec runs a script of its own named `codex`
   (`src/core/agents/nativeCreate.spec.ts`); the check's platform is any, so a Linux receipt counts. No resume,
   harnessd, orchestrator, sharing, serial, PTY or Desktop gate: none of their paths change. Its `harness-local-checks`
   fence goes into the PR body **under "What did you verify?" before the commit is pushed or the PR is marked ready**: CI
   reads the body from that event, and a body edit alone starts no run. A new head needs a new receipt, then draft and
   ready again, not a rerun.
4. **PR CI**, once, when the draft is marked ready (no manual dispatch beside it): by `scripts/ci-plan.py` the diff
   selects `cli`, `companions`, `pty`, `firmware`, `cross-read-scan`, `windows-e2e` (x64) and `linux-e2e`, which runs
   `deviceDialSkill.e2e.ts` and the dial app eval's six files. All green. `cli-e2e.yml` (the whole suite, by hand or
   nightly) is not needed.
5. **No check on a Mac with a real Codex and none against production.** macOS is covered by the pure spec and by the
   specs that run there; the spec's "After the release" reading of `dial-setup.json` and the two field counts is the
   person's own look after the release, not a check of this pull request.

**PR body:** the red and green runs of tasks 1-3, Verification 2's red and green, the receipt, the platforms, that the
core and the commands do not change, and that the scan's cost is one string comparison for a home under a root, the
person's own homes resolved once in a scan that meets one, and one `realpath` more for another home until it is handled.

**Release:** CLI only. Merges after 4685 (already on main) and on the orchestrator's word: the PR carries the `hold`
label until then. `dial_hooked_codex_*` and `dial_notice_codex` may move on the release day and are not compared across
it.

## Decisions (the orchestrator, 2026-11-30)

- `npm run test:core` and its receipt run in the Podman container (Verification 2 and 3), so no process named `codex`
  starts on the Mac. If 2 CPU and 4 GiB cannot hold the gate, stop and report.
- The two doc lines of task 4 stay; a conflict with `plugin-no-kill` is rebased.
