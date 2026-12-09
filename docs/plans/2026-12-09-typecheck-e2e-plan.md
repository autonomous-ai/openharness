# The CLI typecheck covers e2e, evals and scripts. Implementation plan

> **For agentic workers:** docs/joining.md phase 3 implements this plan, one implementer per task, each in its own
> worktree. Tasks that change behavior commit a red step first; type-only tasks are one commit each, with the typecheck
> errors they remove as their red evidence. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `npm run typecheck` in `cli/` fails on a type error in `src`, `e2e`, `evals`, `scripts` or a root `.ts` config,
PR CI runs it, and every error it finds today is fixed with real types.

**Architecture:** a new `cli/tsconfig.check.json` extends the build's `tsconfig.json` (which does not change), widens the
program to every CLI TypeScript folder and emits nothing; `npm run typecheck` runs it, then the existing
`tsconfig.viewer-tests.json` (the three remote-viewer scripts that need lib DOM). The fix tasks then clear the errors,
folder by folder, without sharing a file.

**Tech Stack:** TypeScript 5.9 (`tsc`), NodeNext modules, Vitest, tsx, esbuild.

**Spec:** [2026-12-09-typecheck-e2e-design.md](2026-12-09-typecheck-e2e-design.md), never edited. Issue #4944. Error
lists measured on `6dc2edd636` with the draft config below: 162 errors in the check config, 2 in the viewer config.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. The check config, the script, CI and the root configs | none | medium |
| 2. The e2e harness | 1 | high |
| 3. e2e files: frames and payloads | 2 | medium |
| 4. e2e files: shapes, env and modules | 2 | medium |
| 5. e2e files: rows, fs and control flow | 2 | medium |
| 6. Scripts and the viewer config | 1 | high |
| 7. `resume-native-e2e.ts`, a broken native e2e (real bug) | 1 | high |
| 8. `orchestrator-e2e-peer.ts` and `smoke-dsh-updates.ts` (real bugs; open questions 1-2) | 1, the PM's answers | high |
| 9. Evals (last; after #4925 merges) | 1, #4925 merged, Builder05 told | high |

The longest chain is three (1, 2, then 3, 4 or 5). No two tasks share a file. `npm run typecheck` stays red from task 1
until tasks 2-9 land.

## Global Constraints

- No `any`, no `@ts-ignore` / `@ts-expect-error` added, no `as never` / `as unknown as` casts to silence an error, no
  non-null `!` added where a value can really be missing, no strictness loosened, no file excluded to make the count go
  down. Each error is fixed at its cause: a missing guard, a stale signature, a wrong import extension, a missing
  declaration.
- `cli/tsconfig.json` (the build's config) does not change. No product behavior changes: product files change in
  types only (`src/cable/cableHost.ts`, `src/devices/vscodeExtensionBundle.spec.ts`).
- `allowImportingTsExtensions` stays off: a `.ts` import in `src` must keep failing, because the per-file esbuild build
  keeps import paths as written. A `.ts`/`.mts` import in an e2e or script file becomes `.js`/`.mjs`; tsx, Vitest and
  esbuild resolve those to the TypeScript file.
- A task touches only its own files. An error whose cause is in a file the task does not own: stop and report it.
- An error that shows a real bug (code that fails at run time, or a test that cannot catch what it claims) is flagged in
  the task report and fixed as that bug, with a red run first where the task says so.
- Each task checks only its own errors (the whole check stays red until every task lands). From `cli/`, in the task's
  worktree:

  ```bash
  npx tsc -p tsconfig.check.json --pretty false > "$TMPDIR/check.out"; grep -E '<the task pattern>' "$TMPDIR/check.out"
  ```

  Red: the lines the task lists. Green: no line. Then confirm the task added none elsewhere:
  `grep -c 'error TS' "$TMPDIR/check.out"` is the count before the task minus the task's count (main moves: compare
  against the same base, and report any error outside the task's pattern that appears or disappears).
- Copy in comments follows [the Naming System](../naming-system.md); comments say why.

## Review Focus

1. **A rewritten import that no longer resolves at run time.** `e2e/harness/pluginDial.ts` and `vscodeWindow.ts` run in
   their own `node --import tsx` process; `scripts/windows-pty-e2e/e2e.mts` is bundled by esbuild (`build.sh`). Each
   must still start after `.ts` becomes `.js`: task 2's smoke run and task 6's `build.sh` run pin it.
2. **`payloadOf` throwing where a frame may lawfully have no payload.** It is for a frame already awaited and known to
   carry one; inside `next()` / `waitFor()` predicates, `frame.payload?.…` stays (task 3 says where).
3. **A `.d.mts` that drifts from its `.mjs`.** Each declaration lists every export of its module with the parameter and
   return types the code uses; task 2 and task 4 check each against the module's own callers.
4. **The check config loosening `src`.** `strict` is inherited, `allowImportingTsExtensions` is off, and `src` is in the
   program: task 1 shows a stale call in `src` and a `.ts` import in `src` both still fail.
5. **`tsconfig.viewer-tests.json` emitting.** It extends the build config and sets no `noEmit`: the script passes
   `--noEmit`, or `dist/` gets the three viewer scripts (task 1 checks `git status` after the run).

---

### Task 1: The check config, the script, CI and the root configs

**Files:**
- Create: `cli/tsconfig.check.json`
- Modify: `cli/package.json` (`scripts.typecheck`; `devDependencies["@types/node"]`, open question 3)
- Modify: `cli/package-lock.json`, `cli/pnpm-lock.yaml` (the `@types/node` bump only)
- Modify: `.github/workflows/ci.yml` (job `cli-typecheck`, its last step, line 326)
- Modify: `Makefile` (`cli-test`, line 26)
- Modify: `cli/vitest.setup.ts:114-115`
- Modify: `cli/AGENTS.md` (the `npm run typecheck` line under Commands)

**Interfaces:**
- Produces: `cli/tsconfig.check.json` and `npm run typecheck`, which every later task runs.

The config (the plan decides these values; the comment is part of it):

```jsonc
{
  // What `npm run typecheck` checks: every TypeScript folder of the CLI, emitting nothing. The build keeps tsconfig.json.
  // rootDir is the repository: the e2e harness runs the Orca and VS Code plugins' own sources (plugins/…).
  // The three remote-viewer scripts need lib DOM: tsconfig.viewer-tests.json checks them, in the same script.
  "extends": "./tsconfig.json",
  "compilerOptions": { "rootDir": "..", "noEmit": true, "tsBuildInfoFile": "check.tsbuildinfo" },
  "include": ["src/**/*", "e2e/**/*", "evals/**/*", "scripts/**/*", "*.ts"],
  "exclude": ["node_modules", "dist", "src/public",
    "scripts/remote-viewer-peer.ts", "scripts/remote-viewer-live.ts", "scripts/remote-viewers-stack.ts"]
}
```

`rootDir: ".."` departs from the spec's `"."`: with `"."`, the harness's imports of `plugins/harness-device-orca/src/`
and `plugins/harness-device-vscode/src/` add 8 TS6059 errors that no code change can fix. `check.tsbuildinfo` keeps the
incremental state apart from the build's `.tsbuildinfo` (`cli/.gitignore` already ignores `*.tsbuildinfo`).

- [ ] **Step 1: Red, the gap.** On the base, put a stale call in an e2e file: in `cli/e2e/deviceStartLine.e2e.ts:126`
  change `startOutput('claude')` to `startOutput()`. Run `npm run typecheck`. Expected: exit 0 (the gap #4934 fell
  through). Revert the line.
- [ ] **Step 2:** Create `cli/tsconfig.check.json` as above. Set `"typecheck": "tsc -p tsconfig.check.json && tsc -p
  tsconfig.viewer-tests.json --noEmit"`.
- [ ] **Step 3:** In `ci.yml`'s `cli-typecheck` job, replace `- run: npx tsc --noEmit` with `- run: npm run typecheck`
  (PR CI calls `tsc` directly today, not the script). In the `Makefile`'s `cli-test`, replace `npx tsc --noEmit` with
  `npm run typecheck`. Leave `release.yml`'s `publish` step as it is: it gates the shipped code (`src`) before a publish.
- [ ] **Step 4:** `@types/node` `^20.14.10` → `^22.15.0`, the `engines` floor (open question 3; skip this step and tell
  tasks 4 and 6 if the PM says no): `npm install -D @types/node@^22.15.0`, then `pnpm install --lockfile-only`. Diff of
  both lockfiles: `@types/node` and `undici-types` only.
- [ ] **Step 5:** `cli/vitest.setup.ts:114-115` mocks `agentTmpLaunch`, which `src/lib/agentTmp.ts` no longer exports
  (removed with the Swarm, #4303): the mock is dead. Remove that entry; keep `agentTmpRoot`'s.
- [ ] **Step 6:** `cli/AGENTS.md`: `npm run typecheck        # tsc: src, e2e, evals, scripts and the root configs`.
- [ ] **Step 7: Green.** Run `npm run typecheck`; save the output. Expected: exit 2, about 160 errors, none under `src/`
  or a root config, none TS6059 or TS2664 but `../plugins/harness-device-orca/src/protocol.ts(8,16)` (task 2). Redo
  step 1's edit: the check now fails with `e2e/deviceStartLine.e2e.ts(126,…): error TS2554`. Revert. Put
  `import './agentTmp.ts'` at the top of `src/lib/agentTmpRoot…`'s neighbour, any `src` file: TS5097. Revert.
  `git status` shows no `dist/` change.
- [ ] **Step 8: Commit** (one commit: config, no behavior): `chore(cli): npm run typecheck covers e2e, evals, scripts and
  the root configs (#4944)`.

Errors this task removes: `vitest.setup.ts` 114 TS2339 ×2, 115 TS2339 ×2; with step 4,
`e2e/hermesTerminalRecord.e2e.ts` 199 TS2307 (`node:sqlite`) and `scripts/benchmark-store-pages.ts` 11 TS2305
(`zstdCompressSync`); step 4 adds `scripts/benchmark-store-pages.ts(96)` TS2345 (task 6). Measured with
`@types/node` 22.20.7: no new error in `src`.

---

### Task 2: The e2e harness

**Files:**
- Create: `cli/e2e/harness/orcaModule.d.ts`, `cli/e2e/harness/fakeOpenclaw.d.mts`, `cli/e2e/harness/fakeHermes.d.mts`,
  `cli/scripts/lib/processImageBundle.d.mts`
- Modify: `cli/e2e/harness/pluginDial.ts:11-12`, `cli/e2e/harness/vscodeWindow.ts:13-15`,
  `cli/e2e/harness/realBackend.ts:187`, `cli/e2e/harness/client.ts`, `cli/e2e/harness/daemon.ts:336`
- Test: no new spec; the red is the typecheck lines below, the run check is step 5.

**Interfaces:**
- Produces, for tasks 3-5:
  - `export function payloadOf(frame: Frame): NonNullable<Frame['payload']>` in `e2e/harness/client.ts`: the payload,
    or throws `Error(\`a ${frame.type} frame without a payload\`)`.
  - `fakeEngineShim<C extends EngineConfig>(name: 'claude' | 'codex', config: C): string` in `e2e/harness/daemon.ts`
    (was `EngineConfig & Record<string, unknown>`, which no `EngineConfig` value satisfies).
  - Declarations of `fakeOpenclaw.mjs` (`fakeOpenclawScript`, `run`), `fakeHermes.mjs` (`fakeHermesScript`, `run`) and
    `scripts/lib/processImageBundle.mjs` (`readProcessImageBundle`, `readDevWatchBundle`): every export, typed from the
    module's code and its callers.
  - `orcaModule.d.ts`: `declare module 'orca' { interface PluginRequests {} interface PluginPanelEvents {} }`, with a
    comment: Orca generates the real module into the plugin's `.orca/` (ignored); this gives the CLI's check the two
    interfaces `plugins/harness-device-orca/src/protocol.ts` augments. Tested: it clears TS2664 and adds no error.

Task pattern: `^(e2e/harness/|\.\./plugins/|e2e/(engineLiveness|openclawShow|hermesTerminalRecord|readerClose|heldLaunchRecovery)\.e2e\.ts\((7|8|12|18|35|47),)`

- [ ] **Step 1: Red.** Run the task's check. Expected:
  - `e2e/harness/pluginDial.ts` 11 TS5097, 12 TS5097; `e2e/harness/vscodeWindow.ts` 13, 14, 15 TS5097
  - `e2e/harness/processImages.ts` 17 TS7016; `e2e/harness/realBackend.ts` 187 TS2571
  - `../plugins/harness-device-orca/src/protocol.ts` 8 TS2664
  - in test files, caused here: `engineLiveness.e2e.ts` 7, `openclawShow.e2e.ts` 18, `hermesTerminalRecord.e2e.ts` 12,
    `readerClose.e2e.ts` 8 (TS7016, the fakes' missing declarations); `heldLaunchRecovery.e2e.ts` 35, 47 (TS2345,
    `fakeEngineShim`'s parameter)
- [ ] **Step 2:** Rewrite the five plugin imports to `.js`; create the four declaration files; type `realBackend.ts:187`'s
  `/api/status` body as `{ connected?: boolean }`; make `fakeEngineShim` generic; add `payloadOf`.
- [ ] **Step 3: Green.** The task's check prints no line; the total fell by 14 and no other line changed.
- [ ] **Step 4:** The helpers' other callers still type: `grep -rn "fakeEngineShim(" e2e` (8 callers, `{ ...d.engineConfig,
  extra }` included) are clean in the full output.
- [ ] **Step 5: Run check (Review Focus 1).** From `cli/`: `printf 'null\n' | env -i HOME="$(mktemp -d)" PATH=/usr/bin:/bin
  "$(command -v node)" --import tsx e2e/harness/pluginDial.ts; echo "exit $?"`. Expected: a JSON state line
  (`noHarness`) and `exit 0` (stdin's end stops the loop). The same for `e2e/harness/vscodeWindow.ts` with the input its
  header names; expected: it starts and ends with code 0, no `ERR_MODULE_NOT_FOUND`. PR CI's Orca and app-eval files run
  both for real.
- [ ] **Step 6: Commit** (one commit, types only): `test(cli/e2e): the harness types under the CLI typecheck (#4944)`.

---

### Task 3: e2e files, frames and payloads

**Files (modify):** `cli/e2e/agentClient.e2e.ts`, `cloudAgents.e2e.ts`, `eagerHooks.e2e.ts`, `fleet.e2e.ts`,
`heldLaunchRecovery.e2e.ts`, `heldNewcomer.e2e.ts`, `questions.e2e.ts`, `viewersProcess.e2e.ts`,
`workspacesGitFacts.e2e.ts`, `workspacesProcess.e2e.ts`, `hookclient.e2e.ts`, `paneCapture.e2e.ts` (all in `cli/e2e/`).

**Interfaces:** Consumes `payloadOf` (task 2).

Task pattern: `^e2e/(agentClient|cloudAgents|eagerHooks|fleet|heldLaunchRecovery|heldNewcomer|questions|viewersProcess|workspacesGitFacts|workspacesProcess|hookclient|paneCapture)\.e2e\.ts\(`

- [ ] **Step 1: Red.** Expected (26 lines):
  - `agentClient` 166 TS18048; `eagerHooks` 235 TS18048; `fleet` 132 TS18048; `heldNewcomer` 108 TS18048;
    `heldLaunchRecovery` 62 TS18048; `workspacesGitFacts` 178 TS18048; `workspacesProcess` 71 TS18048
  - `cloudAgents` 135, 137, 138, 154, 158, 220, 221 TS18048; 141, 156, 160 TS2532; 153 TS2341 (`FakeDevin.messages` is
    private: give the fake a method the test calls, in the same file)
  - `questions` 74, 112, 115, 135, 155 TS18048
  - `viewersProcess` 116, 118, 214, 251 TS18048; 117 TS2532
  - `hookclient` 200 TS18046; `paneCapture` 48 TS18046 (type the response body at its `json()`)
- [ ] **Step 2:** A payload read from a frame already awaited goes through `payloadOf`; a predicate passed to `next()` /
  `waitFor()` keeps `frame.payload?.…`. Nothing else changes in a line.
- [ ] **Step 3: Green.** The task's check prints no line; total fell by 26.
- [ ] **Step 4: Commit:** `test(cli/e2e): frames and payloads under the CLI typecheck (#4944)`.

No local e2e run: PR CI's `linux-e2e` runs every modified file. A file whose cases all skip on Linux is listed in its
summary; the tester runs it on macOS (Verification).

---

### Task 4: e2e files, shapes, env and modules

**Files:**
- Modify (in `cli/e2e/`): `transcriptOpen.e2e.ts`, `sharedTabs.e2e.ts`, `shell.e2e.ts`, `reexec.e2e.ts`,
  `socketMeter.e2e.ts`, `productUsagePerf.e2e.ts`, `deviceOrca.e2e.ts`, `deviceWithoutApp.e2e.ts`,
  `dialHerdrTerminal.e2e.ts`, `dialTerminalFollow.e2e.ts`, `dialTmuxTerminal.e2e.ts`, `realBackendPort.e2e.ts`;
  `hermesTerminalRecord.e2e.ts` only if the PM says no to open question 3
- Create: `cli/scripts/lib/vscodeExtensionBundle.d.mts` (`extensionVersion(version: string): string`,
  `readVscodeExtensionBundle(version: string): Promise<string>`)
- Modify: `cli/src/devices/vscodeExtensionBundle.spec.ts:12-16`: its `@ts-expect-error` and cast become unused once the
  declaration exists (TS2578); import it typed instead.

Task pattern: `^(e2e/(transcriptOpen|sharedTabs|shell|reexec|socketMeter|productUsagePerf|deviceOrca|deviceWithoutApp|dialHerdrTerminal|dialTerminalFollow|dialTmuxTerminal|realBackendPort)\.e2e\.ts|src/devices/vscodeExtensionBundle\.spec\.ts)\(`

- [ ] **Step 1: Red.** Expected (22 lines):
  - `transcriptOpen` 142 TS2571; `sharedTabs` 622 TS2571, 630 TS2339; `shell` 113 TS2339; `reexec` 46, 282 TS2322
  - `socketMeter` 213, 215, 218, 221, 227 TS2741: the records lack `via`, which `SocketRecord` requires; the main entry's
    is `null`
  - `productUsagePerf` 89 TS2698; `deviceOrca` 28 TS7016; `deviceWithoutApp` 99 TS2322
  - `dialHerdrTerminal` 72, 74, 75; `dialTerminalFollow` 64, 66, 67; `dialTmuxTerminal` 78, 80, 81 TS2339 (the env object
    built from `d.env` loses its type: annotate it `NodeJS.ProcessEnv`)
  - `realBackendPort` 32 TS2339 (`net.default`)
- [ ] **Step 2:** Fix each at its cause. The `.d.mts` is checked against both callers (`deviceOrca.e2e.ts`,
  `vscodeExtensionBundle.spec.ts`) and the module's exports.
- [ ] **Step 3: Green.** The task's check prints no line; total fell by 22. `npx vitest run
  src/devices/vscodeExtensionBundle.spec.ts` passes.
- [ ] **Step 4: Commit:** `test(cli/e2e): shapes, env and modules under the CLI typecheck (#4944)`.

---

### Task 5: e2e files, rows, fs and control flow

**Files (modify, in `cli/e2e/`):** `adopt.e2e.ts`, `core.e2e.ts`, `enginehomes.e2e.ts`, `engineReaders.e2e.ts`,
`history.e2e.ts`, `lifecycle.e2e.ts`, `openclawShow.e2e.ts`, `opencodeLaunchCost.e2e.ts`, `otherEngines.e2e.ts`,
`paused.e2e.ts`, `serviceProcesses.e2e.ts`, `terminal.e2e.ts`, `tmuxmoves.e2e.ts`.

Task pattern: `^e2e/(adopt|core|enginehomes|engineReaders|history|lifecycle|openclawShow|opencodeLaunchCost|otherEngines|paused|serviceProcesses|terminal|tmuxmoves)\.e2e\.ts\(`

- [ ] **Step 1: Red.** Expected (31 lines):
  - `adopt` 92 TS7034, 102, 123, 132, 136, 139 TS7005; `otherEngines` 297 TS7034, 309, 318 TS7005; `terminal` 318
    TS7034, 336 TS7005 (type the arrays)
  - `core` 266 TS2322, 268 TS2345, 270 TS2339; `history` 49 TS2344, 49 TS2635 (type the entries `Dirent[]`)
  - `enginehomes` 319, `lifecycle` 62, `serviceProcesses` 490 ×2 TS18048 (a row that may be missing)
  - `engineReaders` 71 TS2339; `opencodeLaunchCost` 51 TS2341 (`d.output` is private: the test reads `d.log()`)
  - `openclawShow` 375, 412, 413 TS2339 (`heldWait`, set in a callback, narrows to `never`)
  - `paused` 79, 81 TS2345 (`.catch(() => [])` makes the list `never[]`)
  - `tmuxmoves` 54, 59, 71 TS7024 (return types)
- [ ] **Step 2:** Fix each at its cause; `history.e2e.ts:49`'s `as never` goes with it.
- [ ] **Step 3: Green.** The task's check prints no line; total fell by 31.
- [ ] **Step 4: Commit:** `test(cli/e2e): rows, fs and control flow under the CLI typecheck (#4944)`.

---

### Task 6: Scripts and the viewer config

**Files:**
- Modify: `cli/scripts/agent-eval/run.mts`, `agent-eval/score.test.mts`, `benchmark-route.ts`,
  `benchmark-store-pages.ts`, `benchmark-terminal-latency.mts`, `handoff-2026-10-08/home-adoption-cost.ts`,
  `local-stack-peer.ts`, `remote-command-e2e.mts`, `route-eval/eval.mts`, `terminal-engine-e2e.mts`,
  `windows-pty-e2e/driver.mts`, `windows-pty-e2e/driver.test.mts`, `windows-pty-e2e/e2e.mts`,
  `windows-pty-e2e/scenarios.mts`, `remote-viewer-live.ts` (all under `cli/scripts/`)
- Modify: `cli/src/cable/cableHost.ts:1915` (`multipart` returns `Buffer<ArrayBuffer>`, what `Buffer.concat` gives;
  type only)
- Delete: `cli/scripts/codex-shared-close-e2e.ts`: it imports `src/lib/codexSessionLifecycle.js`, gone since #1043, and
  nothing runs or names it. Dead code, not an exclude.

Task pattern: `^(scripts/|src/cable/cableHost\.ts)` on both outputs (exclude task 7's and 8's files:
`| grep -v -E '^scripts/(resume-native-e2e|orchestrator-e2e-peer|smoke-dsh-updates)\.ts'`); the viewer config's output
from `npx tsc -p tsconfig.viewer-tests.json --noEmit --pretty false`.

- [ ] **Step 1: Red.** Expected (check config, 27 lines; viewer config, 2):
  - `.mts`/`.ts` imports, TS5097: `agent-eval/run.mts` 7; `agent-eval/score.test.mts` 5;
    `benchmark-terminal-latency.mts` 12; `remote-command-e2e.mts` 16, 17; `route-eval/eval.mts` 4, 5;
    `terminal-engine-e2e.mts` 20; `windows-pty-e2e/driver.mts` 10, 12; `driver.test.mts` 9, 10, 11; `e2e.mts` 4, 5;
    `scenarios.mts` 2
  - `remote-command-e2e.mts` 92 TS2769, `terminal-engine-e2e.mts` 83 TS2769 (`fail()` does not return `never`);
    `remote-command-e2e.mts` 129, 130 TS18048; `local-stack-peer.ts` 229 TS2345
  - `handoff-2026-10-08/home-adoption-cost.ts` 26, 27 TS7022
  - `benchmark-route.ts` 8 TS2305 and, viewer config, `remote-viewer-live.ts` 28 TS2339: `AuthSessionManager` moved to
    `src/lib/authRefresh.ts` (#4271). **Real bug:** `remote-viewer-live.ts` calls `new AuthSessionManager(…)` on
    `undefined` and fails at run time. Red run: `node --import tsx -e "const m = await
    import('./src/lib/authSession.ts'); console.log(typeof m.AuthSessionManager)"` prints `undefined`.
  - `benchmark-store-pages.ts` 96 TS2345 (with task 1's step 4; without it, 11 TS2305 instead)
  - viewer config: `src/cable/cableHost.ts` 1820 TS2769 (under lib DOM a `Buffer<ArrayBufferLike>` is no `BodyInit`)
  - `codex-shared-close-e2e.ts` 15 TS2307 (deleted)
- [ ] **Step 2:** Fix each at its cause; `remote-viewer-live.ts` and `benchmark-route.ts` import `AuthSessionManager` from
  `authRefresh.js` and use its current constructor.
- [ ] **Step 3: Green.** Both checks print no line; totals fell by 27 and 2. The red run now prints `function` against
  `authRefresh.ts`.
- [ ] **Step 4: Run checks (Review Focus 1).** From `cli/`: `bash scripts/windows-pty-e2e/build.sh "$(mktemp -d)"` prints
  the bundle's path; `npx tsx --test scripts/windows-pty-e2e/driver.test.mts scripts/agent-eval/score.test.mts` passes;
  `npx tsx --test scripts/benchmark-route.test.ts` passes (or is run as its header says).
- [ ] **Step 5: Commit** (red evidence in the message, no behavior but the remote-viewer fix): `fix(cli/scripts): the
  scripts under the CLI typecheck; remote-viewer-live reaches AuthSessionManager again (#4944)`.

---

### Task 7: `resume-native-e2e.ts`, a broken native e2e (real bug)

**Files:** Modify `cli/scripts/resume-native-e2e.ts:172, 201, 411`.

`npm run test:resume-native` (which `desktop/integration_test/native_resume_e2e_test.dart` runs) starts with
`tsc -p tsconfig.resume-native.json`, which fails today: `agentReconciler` lost `trigger`, `AgentFrameContext` lost
`dsh`. The native resume e2e has not run since.

Task pattern: `^scripts/resume-native-e2e\.ts\(`

- [ ] **Step 1: Red.** `npm run test:resume-native` fails at its `tsc` step with 172, 201, 411 TS2353. The task's check
  shows the same three.
- [ ] **Step 2:** Drop the two stale fields to match today's `agentReconciler` and `AgentFrameContext` (read their
  current definitions; if either moved a behavior the script relied on elsewhere, port the call, do not drop it).
- [ ] **Step 3: Green.** The task's check prints no line. `npm run test:resume-native` passes its `tsc` step; then runs
  the live part with the real `claude` and `codex` on PATH, disposable homes, a loopback provider (no paid API). Run it
  to the end when both are installed; report the result, or that they are missing.
- [ ] **Step 4: Commit:** `fix(cli/scripts): the native resume e2e typechecks and runs again (#4944)`.

---

### Task 8: `orchestrator-e2e-peer.ts` and `smoke-dsh-updates.ts` (real bugs; open questions 1-2)

**Files (default, port):** Modify `cli/scripts/orchestrator-e2e-peer.ts`, `cli/scripts/smoke-dsh-updates.ts`.
**Files (if the PM says delete):** Delete those two, `cli/scripts/orchestrator-live-project.ts` (spawns the peer),
`desktop/test/orchestrator_local_e2e_test.dart`, `desktop/test/store_update_e2e_test.dart`; Modify
`docs/development.md:78`.

Both use `BackendSocket` hooks removed two months ago, so they fail at run time and the opt-in Desktop tests that run
them (`HARNESS_ORCHESTRATOR_CLI_ROOT`, `DSH_UPDATE_CLI_ROOT`) cannot pass:
- `orchestrator-e2e-peer.ts` 60, 61, 109, 112 TS2339 (`orchestratorCommand`, `dshFrameProvider`,
  `orchestratorDelivery`: removed when the orchestrator became its own process, #924, 2026-10-06); 61 TS7006; 97 TS2322
- `smoke-dsh-updates.ts` 81, 82 TS2339 (`onDshInstall`, `onDshUpdate`: removed when the store became a service, #758,
  2026-10-04); 81 ×2, 82 ×2 TS7006

Task pattern: `^scripts/(orchestrator-e2e-peer|smoke-dsh-updates)\.ts\(`

- [ ] **Step 1: Red.** The task's check shows the 12 lines. Run each script as its Dart test does (`node --import tsx
  scripts/…` from `cli/`): each fails at the removed hook.
- [ ] **Step 2 (port):** wire the peer to the orchestrator process and the smoke to the store service as the product
  does today. **(delete):** remove the files listed above.
- [ ] **Step 3: Green.** The task's check prints no line. Port: the Dart test runs and passes with its variable set
  (`flutter test desktop/test/<file>` on macOS). Delete: `rg -n 'orchestrator-e2e-peer|smoke-dsh-updates|orchestrator-live-project'`
  finds nothing outside `docs/plans/`.
- [ ] **Step 4: Commit** (one per script).

Effort `high` for delete; a port may be `xhigh` (the orchestrator's process boundary): the builder sizes it after the
PM's answer.

---

### Task 9: Evals (last)

**Before it starts:** the main session tells Builder05 (#4925, `feat/dial-eval-climb`) the files below and that, once
this branch lands, `npm run typecheck` checks `cli/evals/`. `lib/grade.ts`, `probe.spec.ts` and `run-eval.spec.ts` are
also changed by #4925: this task starts after #4925 merges and the feature branch is rebased onto that `main`.

**Files (modify, in `cli/evals/dial-skill/`):** `agents.spec.ts`, `codexRollout.spec.ts`, `lib/grade.ts`,
`probe.spec.ts`, `run-eval.spec.ts`, `scenarios.lock-handover-maps-key.spec.ts`,
`scenarios.lock-league-season-archive.spec.ts`, `stage.spec.ts`; and every evals file #4925 adds that the check then
reports (listed in the report; #4925 adds about 40 `.ts` files: `climb*`, `audit*`, `lib/climb*`).

Task pattern: `^evals/`

- [ ] **Step 1: Red.** On the rebased head. Measured on `6dc2edd636` (18 lines; #4925 moves some):
  - `agents.spec.ts` 50 TS2741 (`Staged` needs `stale`), 547, 548 TS2345 (listener types)
  - `codexRollout.spec.ts` 263, 267, 494 TS2345 (`string | null`)
  - `lib/grade.ts` 325, 361, 371, 403 TS2322 (optional counts in a `Record<string, number>`)
  - `probe.spec.ts` 123 TS2345; `run-eval.spec.ts` 438 TS18046 ×2, 1653, 1654 TS2345
  - `scenarios.lock-handover-maps-key.spec.ts` 108 TS2345; `scenarios.lock-league-season-archive.spec.ts` 47 TS18047;
    `stage.spec.ts` 1422 TS2345
- [ ] **Step 2:** Fix each at its cause. `lib/grade.ts` is product code of the eval: if a count can really be
  `undefined` where a report reads a number, that is a bug: a red spec first.
- [ ] **Step 3: Green.** The task's check prints no line. `npx vitest run --config evals/dial-skill/vitest.config.ts
  <each changed spec>` passes (PR CI runs no evals spec).
- [ ] **Step 4: Commit:** `test(cli/evals): the dial-skill eval under the CLI typecheck (#4944)`.

---

## Verification

On the final head, after the final review.

1. **The whole check.** `npm run typecheck` in `cli/` exits 0 (both configs). `git status` clean after it (no `dist/`).
2. **Run time, before and after** (spec), same Mac, clean worktrees, `uptime` noted with each:
   - before, on `6dc2edd636`: `rm -f .tsbuildinfo && time npm run typecheck` (cold), then again (warm)
   - after, on the head: `rm -f check.tsbuildinfo && time npm run typecheck` (cold), then again (warm)
   - Measured while planning (load 10-12): before 39 s cold; the draft check 49-61 s plus 6 s for the viewer config. The
     PR states the real numbers and that `cli-typecheck`'s 10-minute bound holds.
3. **The stale-call demo** (spec, #4830/#4934). In `e2e/deviceStartLine.e2e.ts:126`, `startOutput('claude')` →
   `startOutput()`: on `6dc2edd636`, `npm run typecheck` exits 0; on the head it fails with TS2554 at that line. Also a
   `.ts` import in a `src` file fails on the head (TS5097). Revert both. Output in the PR.
4. **Local gates**, once, on the final head, macOS (cli-pty, cli-serial and cli-shell need it): `python3
   scripts/local-checks.py --run` from a clean tree. `cli/package.json`, the lockfiles, `cli/vitest.setup.ts` and
   `cli/tsconfig*.json` are `CLI_SHARED`, so all eleven `cli-*` gates run: cli-core, cli-harnessd, cli-local-models,
   cli-orchestrator, cli-portability, cli-pty, cli-remote-viewers, cli-resume, cli-serial, cli-sharing, cli-shell
   (`--list cli/package.json` confirms). Cost: one sequential run of about 15-25 min on this Mac. cli-core is the bulk
   (266 spec files under v8 coverage, several minutes); cli-pty first builds `pty/` with cargo (minutes cold, under one
   warm) then the terminal contract; the other nine are under 2 min each (from `ci-test-durations.json` and the gates'
   spec counts). The tester records the real time. The fence goes into the PR body before the head is pushed or marked
   ready.
5. **PR CI** (none extra, none rerun but a recorded flake): `cli-typecheck` now runs `npm run typecheck` and must be
   green; `cli-tests`, `companions` and `pty-checks` (a `cli/` change); `linux-e2e` runs each modified e2e file (about
   37: below the 40 that switch to the full 8-shard suite), plus, for the harness change, the canary, the six Orca files
   and the six dial app eval files (3½-7 min each); `windows-e2e` x64 (about 16 min: `cli/vitest.setup.ts`,
   `cli/src/cable/`, `cli/src/devices/`); `desktop-tests` only if task 8 deletes the Dart tests. If the count of
   modified e2e files passes 40 (main moving), the full suite runs: say so in the PR.
6. **What PR CI does not run**, for this branch:
   - e2e files whose cases all skip on Linux (the `linux-e2e` summary lists them): run each on macOS with `npx vitest
     run --config vitest.e2e.config.ts e2e/<file>`, isolated daemons per
     [isolated end-to-end testing](../development.md#isolated-end-to-end-testing).
   - The script checks of task 6 step 4, task 7's `npm run test:resume-native`, task 8's Dart test (port) and task 9's
     evals specs, rerun once on the head.
   - The VS Code extension gate (`npm run test:vscode`): not needed; `vscodeExtensionBundle.mjs` and the extension do not
     change (a declaration file is added beside the module).
   - Heavy workflows: none. The full CLI end to end is what PR CI's `linux-e2e` covers here per file.
7. **Platforms** for the PR: macOS (local gates, script runs), Linux (PR CI: typecheck, e2e), Windows (PR CI's
   `windows-e2e`; `windows-pty-e2e` bundles with esbuild, task 6).

## Open questions

1. `scripts/orchestrator-e2e-peer.ts` has been broken since #924 (2026-10-06): port it to the orchestrator process, or
   delete it with `scripts/orchestrator-live-project.ts` and the opt-in `desktop/test/orchestrator_local_e2e_test.dart`?
   Planner's pick: delete (the orchestrator is an experiment; two months broken unnoticed; a port is `xhigh`).
2. `scripts/smoke-dsh-updates.ts` has been broken since #758 (2026-10-04): port it to the store service, or delete it
   with the opt-in `desktop/test/store_update_e2e_test.dart` and its line in `docs/development.md`? Planner's pick:
   delete, for the same reason.
3. Bump `@types/node` from `^20.14.10` to `^22.15.0` (the `engines` floor) in task 1? It types `node:sqlite` and
   `zstdCompressSync`, which the e2e and a benchmark use on Node 22.15+; no new `src` error (measured with 22.20.7).
   Without it, tasks 4 and 6 hand-type those two Node APIs locally. Planner's pick: bump.
