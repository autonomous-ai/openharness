# The CLI bundle loads no module by name (#5073): Implementation Plan

> **For agentic workers:** REQUIRED: docs/joining.md phase 3 runs this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Every file the release ships (`cli.js` and its lean files, `inbox.mjs`, `notify.mjs`, the status line
script) loads only its own files and Node's built-ins. A check inside `cli/build-bundle.mjs` fails the build
otherwise, on every OS. It fails first on today's bundle, then passes.

**Architecture:**
- **One module, `cli/scripts/lib/bundleLoads.mjs`,** holds both halves:
  - What a build of the CLI takes (`bundleRuntime`): ws's two optional helpers aliased to one stub,
    `absentModule.cjs`, which throws on every require; and a banner whose `require` loads built-ins only.
  - The check: `byNameLoads`, `checkBuild`, `shippedAsWritten` and the options they need (`bundleCheckOptions`).
- **The release build.** `build-bundle.mjs` collects every build's result, adds one esbuild pass per hook script, and
  checks them all before it copies `notify.mjs`. A failure lists every file and module in one error and removes the
  output folder.
- **The rest.** The five test builds take `bundleRuntime`. `cursor/subagent.ts` loads `node:sqlite` through
  `builtinSqlite()`. A guard spec holds every `require(` in `cli/src` code strings to a quoted built-in.

**Tech Stack:** Node (engines `>=22.15.0`, build `target: 'node20'`), esbuild 0.27.2 (installed; no new dependency),
vitest, TypeScript.

**Spec:** `docs/plans/2026-12-10-bundle-no-load-by-name-design.md` (goals 1-6, non-goals, the source guard), with the
PM's and the leader's decisions listed at the end.

## Global Constraints

- **Neutral.** Use plain words in every comment, file, test name, commit message and the PR: "loads no module by
  name", "loads only its own files and Node's built-ins". Never describe the change as a weakness or an attack.
- **No change to what ws does.** No native helper is bundled. No environment variable is set (`WS_NO_BUFFER_UTIL` and
  the like stay unset).
- **Exact copy:**
  - The stub throws `new Error('not bundled')`.
  - The banner's `require` throws `new Error('harness loads no module by name: ' + name)`.
  - `checkBuild`'s error starts `the bundle loads modules by name (cli/scripts/lib/bundleLoads.mjs):`. One line
    follows per load, two-space indented:
    - `<output>: <module>` for a by-name load;
    - `<file>:<line>: <esbuild's message text>` for a `require`/`import()` the bundler cannot read.

    Identical lines appear once.
- **The banner, exact:**

  ```
  import{createRequire as ___cr,isBuiltin as ___ib}from"module";const ___rq=___cr(import.meta.url);const require=(name)=>{if(!___ib(name))throw new Error("harness loads no module by name: "+name);return ___rq(name)};
  ```

  The release build puts its copyright line, then `\n`, before it. A build that adds lines appends them after it.
- **The raised messages:** `logOverride: { 'unsupported-require-call': 'warning', 'unsupported-dynamic-import':
  'warning' }`, with `metafile: true`. esbuild returns them in `result.warnings` at every `logLevel`, `silent`
  included (measured 2026-12-10).
- **No allow list now.** An external import by an absolute path fails like a name. A later native addon adds its exact
  path in an allow list beside `byNameLoads`.
- **No new workflow, no change to `scripts/ci-plan.py`.** Changing it needs two security reviews, and nothing here
  needs it. `build-bundle.mjs` and `windows-dial-e2e/bundle.mjs` already select `windows-e2e`.
- **Where the unit spec lives.** It is `cli/src/scripts/bundleLoads.spec.ts`, not the spec's
  `cli/scripts/lib/bundleLoads.spec.ts`. Vitest takes only `src/**` (`vitest.config.ts`), and `src/scripts/` holds
  the specs of `scripts/` (`runtimeManifest.spec.ts`, `checkInboxBundle.spec.ts`). The module gets a declaration
  file, `bundleLoads.d.mts`, as `vscodeExtensionBundle.mjs` has.
- **Inventories.** No change to `architecture.coreSpecs.txt` or `ci-test-durations.json`:
  - No new spec sits beside a core file or imports one, so `npx tsx scripts/gen-core-specs.ts` leaves the list as
    it is.
  - New specs take the default duration.
- **Platforms:** macOS, Linux, Windows. The bundle is the same file on each.
- **Commits.** Each commit carries the `Harness-Agent` trailer the brief gives. Never push.

## Review Focus

1. **A helper required a second time.** esbuild keeps a module whose first run threw, and a later require gets its
   empty exports (measured 2026-12-10). A plain `throw` stub would therefore throw once only. ws's `bufferutil.mask`
   would then be called on `{}` for every frame of 48 bytes or more.
   - Expected: every require of either helper throws, so ws always takes its JavaScript path.
   - Test: Task 3, `throws on every require of either helper`.
2. **A build that reports silently or has no metafile.** Test builds use `logLevel: 'silent'`. The check must still
   see a `require(name)` there. A result without a metafile must fail, not pass.
   - Tests: Task 1, `fails require() and import() with a name the bundler cannot read, at log level silent` and
     `refuses a build without a metafile`.
3. **ws through the stub and the banner.** Frames above ws's 48-byte (mask) and 32-byte (unmask) thresholds must
   round-trip.
   - Test: Task 3, `keeps ws working: 64 KiB each way over a local socket`.
4. **A hook script shipped as written.** It must not import a package or call `require`/`import()` with a computed
   name. Either fails the build, naming the script.
   - Test: Task 1, `fails a script that imports a package by name, naming the script`.
5. **The source guard's edge cases.** It must accept a built-in in escaped quotes inside a quoted TS string
   (`'x=require(\'node:fs\')'`), spaces before the paren, and a comment. It must flag a variable, a template and
   `module.require`.
   - Test: Task 6, `finds a require( that names a package or a computed name, and none in a comment`.

Also held, outside the five:
- **A failed check leaves no output folder** (Task 2): `upload-cli.sh --no-build` would otherwise ship an unchecked
  `cli.js`.
- **The red run** records it (Task 2, Step 4). A lasting test would need a switch to force a failure, and the rules
  forbid that switch.

---

### Task 1: The check: `byNameLoads`, `checkBuild`, `shippedAsWritten`

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Create: `cli/scripts/lib/bundleLoads.mjs`
- Create: `cli/scripts/lib/bundleLoads.d.mts`
- Create (test): `cli/src/scripts/bundleLoads.spec.ts`

**Interfaces:**
- Produces (`bundleLoads.mjs`, typed in `bundleLoads.d.mts` with esbuild's `Metafile`/`BuildResult` types):
  - `bundleCheckOptions`: `{ metafile: true, logOverride: { 'unsupported-require-call': 'warning',
    'unsupported-dynamic-import': 'warning' } }`.
  - `byNameLoads(metafile: Metafile): { output: string, module: string }[]`. It returns every import of every
    output, of any `kind`, that is `external` and neither relative (`./`, `../`) nor `isBuiltin` (from
    `node:module`). Order: outputs as listed, imports as listed. Internal chunk imports are not external, so they
    never appear.
  - `checkBuild(...results: Pick<BuildResult, 'metafile' | 'warnings'>[]): void`. It throws one `Error` (copy above)
    listing `byNameLoads` of every result. It also lists every warning whose `id` is `unsupported-require-call` or
    `unsupported-dynamic-import`, as `location.file:location.line: text`. A result with no metafile throws
    `checkBuild needs each build's metafile (metafile: true)`. It returns nothing when all are clean.
  - `shippedAsWritten(file: string): Promise<BuildResult>`. This is one esbuild pass over a script the release ships
    as written: `entryPoints: [file]`, `bundle: true`, `platform: 'node'`, `format: 'esm'`,
    `packages: 'external'`, `write: false`, `outfile: file`, `allowOverwrite: true`, `logLevel: 'silent'`, and
    `...bundleCheckOptions`. With `outfile: file`, the metafile names the output by the script's own path (measured
    on `hook/notify.mjs`).

- [ ] **Step 1: Write the failing spec**

Helper in the spec: `bundle(files: Record<string, string>, options?: BuildOptions): Promise<{ result: BuildResult,
dir: string }>`.
- It writes `files` into a fresh `mkdtemp` folder; `afterEach` removes it.
- It builds `entry.mjs` there with `bundle: true`, `platform: 'node'`, `format: 'esm'`, `target: 'node20'`,
  `outdir: join(dir, 'out')`, `outExtension: { '.js': '.mjs' }`, `nodePaths: [join(CLI_ROOT, 'node_modules')]`,
  `logLevel: 'silent'`, `...bundleCheckOptions`, then `options`.

Cases (`describe('checkBuild')` and `describe('shippedAsWritten')`):
- `names each output and module a build leaves to load by name`:
  - Entry: `try { require('bufferutil') } catch {}` plus `import 'node:fs'`, with `external: ['bufferutil']`. Name it
    explicitly so a `bufferutil` installed up the tree is never bundled instead.
  - Expect `byNameLoads(result.metafile!)` to equal `[{ output: expect.stringMatching(/out\/entry\.mjs$/), module:
    'bufferutil' }]`.
  - Expect `checkBuild(result)` to throw `/out\/entry\.mjs: bufferutil/`.
- `passes Node built-ins by either name, a relative file and a chunk of the same build`:
  - Entry: `import 'node:fs'`, `import { join } from 'path'`, `require('fs')`, `import './beside.mjs'` with
    `external: ['./beside.mjs']`, and `await import('./later.mjs')` with `later.mjs` written and `splitting: true`.
  - Expect `byNameLoads(...)` to be `[]` and `checkBuild(result)` not to throw.
- `fails require() and import() with a name the bundler cannot read, at log level silent`:
  - Entry, line 1: `const name = process.argv[2]`; line 2: `try { require(name) } catch {}`; line 3:
    `await import(name)`.
  - Expect a throw matching `/entry\.mjs:2: /` and `/entry\.mjs:3: /`.
- `fails an import by an absolute path: none is allowed yet`: entry `import '/opt/harness/addon.mjs'` with that path
  external. Expect a throw matching `/: \/opt\/harness\/addon\.mjs/`.
- `lists every failing build in one error`: two failing builds (`left-pad` and `right-pad`, each external). One
  `checkBuild(a, b)` throws once, naming both.
- `refuses a build without a metafile`: `checkBuild({ warnings: [] } as never)` throws `'metafile: true'`.
- `fails a script that imports a package by name, naming the script`:
  - A temp `hook.mjs`: `import pad from 'left-pad'` and `import { readFileSync } from 'node:fs'`.
  - `checkBuild(await shippedAsWritten(path))` throws a message matching `/hook\.mjs: left-pad/` and not
    `/node:fs/`.
- `passes the two hook scripts as they ship`: `checkBuild(...await Promise.all(['hook/notify.mjs',
  'hook/statusline.mjs'].map(f => shippedAsWritten(join(CLI_ROOT, f)))))` does not throw.

- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/scripts/bundleLoads.spec.ts`. Expected: FAIL,
  because `../../scripts/lib/bundleLoads.mjs` does not exist.
- [ ] **Step 3: Commit the red.** `git add cli/src/scripts/bundleLoads.spec.ts && git commit -m "test(cli): a check
  that a build loads only its own files and Node's built-ins (#5073)"`
- [ ] **Step 4: Implement** `bundleLoads.mjs` and `bundleLoads.d.mts` to the interfaces above. The file's header
  comment says why: a module loaded by name is looked up in folders that are not part of the install.
- [ ] **Step 5: Run it and see it pass.** Run the same command, then `npm run typecheck`. Expected: PASS; tsc exits 0.
- [ ] **Step 6: Commit.** `git add cli/scripts/lib/bundleLoads.mjs cli/scripts/lib/bundleLoads.d.mts && git commit
  -m "cli: bundleLoads.mjs checks a build loads only its own files and Node's built-ins (#5073)"`

---

### Task 2: `build-bundle.mjs` checks every build and both hook scripts (the bundle's red)

**Effort:** xhigh. **Depends on:** Task 1 (its exports).

This task's one commit leaves the release build failing on purpose: that failure is the red the spec asks for.
**Do not make it pass here.** Tasks 3 and 4 do.

**Files:**
- Modify: `cli/build-bundle.mjs`

**Interfaces:**
- Consumes: `bundleCheckOptions`, `checkBuild(...results)` and `shippedAsWritten(file)` from Task 1.

- [ ] **Step 1: Wire the check:**
  - Spread `...bundleCheckOptions` into the shared `options`.
  - Keep each build's result: `builtinAssets`, `lean`, `leanCore`, and the `cli.js` and `inbox.mjs` builds (today
    their results are dropped).
  - Run `shippedAsWritten('hook/notify.mjs')` and `shippedAsWritten('hook/statusline.mjs')`.
  - After the last build (`inbox.mjs`), before `notify.mjs` and the pty payload are copied, call `checkBuild` once on
    all seven results.
  - The `cli.js` and `inbox.mjs` builds, both hook-script passes and the check run in one `try`. If anything in it
    throws, `rmSync(outDir, { recursive: true, force: true })` (the same call as the build's start), then rethrow. The
    comment says why: no file the check has not passed is left in the folder.
  - Leave `external` and the banner as they are.
- [ ] **Step 2: Record today's loads.** On this Mac, with a scratch folder `$S` from the session's scratchpad, run:
  `cd cli && BUNDLE_OUT_DIR="$S/red" node build-bundle.mjs > "$S/red.log" 2>&1; echo "exit $?"; test -e "$S/red" &&
  echo left || echo removed`. Expected:
  - `exit 1` and `removed`.
  - `red.log` holds the error, naming `bufferutil` and `utf-8-validate` in four outputs (chunk hashes vary):
    - `lean/<chunk>.mjs` (the master and services' build);
    - `lean/core-<chunk>.mjs` (the core's build);
    - `<out>/cli.js`;
    - `<out>/inbox.mjs`.
  - It also holds one line `src/engines/cursor/subagent.ts:68: ...`.
  - No line names `hook/`, `harness-builtin-assets` or a built-in.

  Keep `red.log` for the PR's evidence. Report its error lines, with the scratch paths shortened to `<out>`.
- [ ] **Step 3: Confirm the unit suite sees it.** `npx vitest run src/inboxEntry.spec.ts`. Expected: FAIL in
  `beforeAll`, with the same error. `leanEntry.spec.ts` runs the same build and fails the same way; it need not be
  run.
- [ ] **Step 4: Commit the red.** `git add cli/build-bundle.mjs && git commit -m "cli: build-bundle.mjs checks every
  build and both hook scripts load only their own files and Node's built-ins (#5073)"`. The commit body says the build
  fails here until ws's helpers are resolved (Task 3) and `subagent.ts` loads `node:sqlite` through
  `builtinSqlite()` (Task 4).

---

### Task 3: ws's helpers resolve to a stub that always throws; the banner's `require` loads built-ins only

**Effort:** xhigh. **Depends on:** Task 1 (the same module and spec), Task 2 (the same `build-bundle.mjs`; it must
land after the red).

**Files:**
- Create: `cli/scripts/lib/absentModule.cjs`
- Modify: `cli/scripts/lib/bundleLoads.mjs`, `cli/scripts/lib/bundleLoads.d.mts`
- Modify: `cli/build-bundle.mjs`
- Modify (test): `cli/src/scripts/bundleLoads.spec.ts`

**Interfaces:**
- Produces:
  - `bundleRuntime: { alias: Record<string, string>, banner: { js: string } }`. `alias` maps `bufferutil` and
    `utf-8-validate` to the absolute path of `absentModule.cjs`, from `fileURLToPath(new URL('./absentModule.cjs',
    import.meta.url))`, so a build with any `absWorkingDir` finds it. `banner.js` is the exact banner above.
  - `cli/scripts/lib/absentModule.cjs`. Its one line of code is
    `Object.defineProperty(module, 'exports', { get() { throw new Error('not bundled') } })`. A plain `throw` throws
    on the first require only: esbuild's `__commonJS` keeps the module and hands later requires `{}`. The getter
    throws on every require, under esbuild and under plain Node (both measured 2026-12-10). Its comment says this.

- [ ] **Step 1: Write the failing cases**, in `describe('bundleRuntime')`:
  - `throws on every require of either helper`:
    - Entry: try `require('bufferutil')`, `require('bufferutil')` again, then `require('utf-8-validate')`, each in
      its own `try`. Print a JSON array of each outcome: the error's message, or `'loaded'`.
    - Build with `...bundleRuntime`, `minify: true` and `keepNames: true`, as the release does.
    - Expect: `checkBuild(result)` does not throw; the output text contains neither `bufferutil` nor
      `utf-8-validate`; `node out/entry.mjs` prints `["not bundled","not bundled","not bundled"]`.
  - `gives a require that loads Node's built-ins and throws naming any other name`:
    - Entry: `const name = process.argv[2]; try { console.log(typeof require(name)) } catch (error) {
      console.log(error.message) }`.
    - Run it with `node:fs` and with `fs`: each prints `object`.
    - Run it with `left-pad`: prints `harness loads no module by name: left-pad`.
  - `keeps ws working: 64 KiB each way over a local socket`:
    - Entry: imports `WebSocketServer` and `WebSocket` from `ws` (found through `nodePaths`). It starts a server on
      `127.0.0.1` port 0 that echoes each message.
    - It sends `randomBytes(65536)` from a client and prints `JSON.stringify({ same: Buffer.compare(sent, echoed) ===
      0 })`, then closes both.
    - Run with `execFileSync(process.execPath, [out], { timeout: 15_000 })`. Expect `{"same":true}`.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run src/scripts/bundleLoads.spec.ts -t bundleRuntime`.
  Expected: FAIL, because `bundleRuntime` is not exported.
- [ ] **Step 3: Commit the red.** `git commit -m "test(cli): ws's helpers throw on every require; the banner's
  require loads built-ins only (#5073)"`
- [ ] **Step 4: Implement** `absentModule.cjs` and `bundleRuntime` (with its `.d.mts` line). Then change
  `build-bundle.mjs`:
  - Remove `external`.
  - Spread `...bundleRuntime` into `options`.
  - Set `banner.js` to the copyright line, `'\n'`, then `bundleRuntime.banner.js`.
  - Rewrite the header comment's last paragraph so it no longer names the two helpers (Task 5's spec holds that).
    New wording: ws's optional native helpers resolve to a module that throws, so ws takes its JavaScript path; the
    banner's `require` loads Node's built-ins only; every build is checked (`scripts/lib/bundleLoads.mjs`).
- [ ] **Step 5: Run it and see it pass.**
  - `npx vitest run src/scripts/bundleLoads.spec.ts`. Expected: PASS.
  - `npm run typecheck`. Expected: exit 0.
  - `BUNDLE_OUT_DIR="$S/after3" node build-bundle.mjs; echo "exit $?"`. Expected:
    - No line names `bufferutil` or `utf-8-validate`.
    - While Task 4 is not on the branch: exit 1, and the only line left is `src/engines/cursor/subagent.ts:68`.
    - With Task 4 on the branch: exit 0 and `✓ Bundled`. Then also run
      `npx vitest run src/inboxEntry.spec.ts src/leanEntry.spec.ts`; expected PASS.
- [ ] **Step 6: Commit.** `git add cli/scripts/lib/absentModule.cjs cli/scripts/lib/bundleLoads.mjs
  cli/scripts/lib/bundleLoads.d.mts cli/build-bundle.mjs && git commit -m "cli: the bundle resolves ws's optional
  helpers to a module that throws; its require loads built-ins only (#5073)"`

---

### Task 4: `cursor/subagent.ts` loads `node:sqlite` through `builtinSqlite()`

**Effort:** high. **Depends on:** Task 2. The red run must still show this file's `import(moduleName)`, so this
task's commits land after Task 2's. No file is shared.

**Files:**
- Modify: `cli/src/engines/cursor/subagent.ts`
- Modify (test): `cli/src/engines/cursor/subagent.spec.ts`

**Interfaces:**
- Consumes, from `cli/src/lib/sqliteBuiltin.ts` (unchanged):
  - `builtinSqlite(): DatabaseConstructor | null`;
  - `overrideBuiltinSqlite(value: DatabaseConstructor | null | undefined): void`;
  - the types `DatabaseConstructor` and `DatabaseLike`. `prepare(sql).all(...)` returns rows; there is no `get`.

- [ ] **Step 1: Write the failing case** `reads Cursor's store through builtinSqlite, the one way the CLI loads
  node:sqlite`:
  - Use `it.skipIf(!builtinSqlite())`.
  - Set up as in the first case: `chat(parent)`, `chat(child)`, and the child transcript.
  - Then `overrideBuiltinSqlite` with a subclass of `builtinSqlite()!` that pushes `String(path)` into `opened` in
    its constructor.
  - In `try`, call `loadCursorReplayTaskLinks(root, parent)`. Expect
    `toMatchObject([{ agentId: child, toolUseId: 'task-1' }])`, and
    `opened.some(p => p.endsWith(join(child, 'store.db')))` to be `true`.
  - In `finally`, call `overrideBuiltinSqlite(undefined)`.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run src/engines/cursor/subagent.spec.ts`. Expected: the new case
  FAILS: `opened` is empty, because today the store opens through `import('node:sqlite')`.
- [ ] **Step 3: Commit the red.** `git commit -m "test(cursor): the subagent reader opens Cursor's store through
  builtinSqlite (#5073)"`
- [ ] **Step 4: Implement.** In `subagent.ts`:
  - Remove `databaseConstructor()` and the local `Database`/`DatabaseConstructor` types.
  - `readChildMeta` takes `builtinSqlite()` (null → return null, as now).
  - It reads the row with `db.prepare("SELECT value FROM meta WHERE key = '0' LIMIT 1").all()[0]`.
  - The rest is unchanged.
- [ ] **Step 5: Run it and see it pass.** The same command, then `npm run typecheck`. Expected: PASS; exit 0.
- [ ] **Step 6: Commit.** `git commit -m "cursor: the subagent reader loads node:sqlite through builtinSqlite (#5073)"`

---

### Task 5: The five test builds take `bundleRuntime`

**Effort:** high. **Depends on:** Task 3 (`bundleRuntime`, the same spec file), Task 4 (Step 5 runs the release
build, which passes only with it).

**Files:**
- Modify: `cli/src/__fixtures__/bundledCli.ts`
- Modify (test): `cli/src/coreIsolation.spec.ts`
- Modify (test): `cli/src/lib/terminalP2pLoading.spec.ts`
- Modify: `cli/scripts/test-process-images-bundled.mjs`
- Modify: `cli/scripts/windows-dial-e2e/bundle.mjs`
- Modify (test): `cli/src/scripts/bundleLoads.spec.ts`

**Interfaces:**
- Consumes: `bundleRuntime` (Task 3). TS files import it from the `.mjs` with its `.d.mts`. Test builds call no
  `checkBuild`: only the release build must hold.

- [ ] **Step 1: Write the failing case** `names ws's helpers in no build of the CLI but bundleLoads.mjs`:
  - Scan `cli/build-bundle.mjs`, `cli/build.mjs`, and every file `sourceFiles` (`src/testing/sourceFiles.ts`) lists
    under `cli/src`, `cli/scripts` and `cli/e2e` whose name ends in `.[cm]?[jt]s`.
  - Exclude `scripts/lib/bundleLoads.mjs`, `scripts/lib/bundleLoads.d.mts` and this spec.
  - Expect the list of files whose text matches `/\b(?:bufferutil|utf-8-validate)\b/` to equal `[]`.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run src/scripts/bundleLoads.spec.ts`. Expected: FAIL, listing
  exactly the five files above.
- [ ] **Step 3: Commit the red.** `git commit -m "test(cli): only bundleLoads.mjs names ws's optional helpers
  (#5073)"`
- [ ] **Step 4: Change the five builds:**
  - In each, replace `external: [...]` and any `require` banner with `...bundleRuntime`.
  - `windows-dial-e2e/bundle.mjs` keeps its two extra statements, appended:
    `banner: { js: bundleRuntime.banner.js + 'import{fileURLToPath as ___fp}from"node:url";' +
    'process.env.E2E_BUNDLE_PATH=...' }`. Rewrite its comment so it no longer names the helpers.
  - `coreIsolation.spec.ts` keeps both of its assertions, which stay meaningful:
    - the ordinary CLI build has no companion, pair or memory input (the alias adds only `absentModule.cjs`);
    - `build.mjs` and `build-bundle.mjs` embed no memory or plate worker source.
- [ ] **Step 5: Run it and see it pass.**
  - `npx vitest run src/scripts/bundleLoads.spec.ts src/coreIsolation.spec.ts src/lib/terminalP2pLoading.spec.ts
    src/authCommand.spec.ts`. `authCommand.spec.ts` builds through `useBundledCli`. Expected: PASS.
  - `node scripts/windows-dial-e2e/bundle.mjs "$S/desk"`. Expected: `✓ the desk in ...`. The first line of
    `desk.mjs` holds the banner, then `import{fileURLToPath as ___fp}`.
  - `npm run typecheck`. Expected: exit 0.
- [ ] **Step 6: Commit.** `git commit -m "cli: the test builds take bundleRuntime from bundleLoads.mjs (#5073)"`

---

### Task 6: Every `require(` in the CLI's code strings names a Node built-in

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Create (test): `cli/src/requireBuiltins.guard.spec.ts`
- Modify: `cli/src/testing/sourceFiles.ts`. `withoutComments` moves here from `harnessHome.guard.spec.ts`,
  unchanged, so the repository keeps one way to read source without its comments.
- Modify (test): `cli/src/config/harnessHome.guard.spec.ts`. It imports `withoutComments` and drops its copy.

**Interfaces:**
- Produces: `withoutComments(lines: string[], shell: boolean): string[]`, exported from
  `cli/src/testing/sourceFiles.ts`.
- In the spec (local): `requireHits(file: string, source: string): string[]`.
  - It runs `withoutComments(source.split('\n'), false)`.
  - It finds each `\brequire\s*\(` on a line. A match is accepted only as the start of
    `/\brequire\s*\(\s*\\?(['"])([^'"\\\s]+)\\?\1\s*\)/` with `isBuiltin` of the name.
  - It returns `${file}:${line}: ${code.trim()}` for each other match.
- The files it scans: `sourceFiles(SRC)` whose names end in `.[cm]?[jt]s`.
  - Excluded: names containing `.spec.` or `.test.`, and paths with a `testing/` or `__fixtures__/` segment. Those
    hold test code only; no product file imports them (checked 2026-12-10).
  - Today every such `require(` names a built-in (`folderWatches.ts`, `sqliteThread.ts`, `offThreadExec.ts`,
    `launchStartup.ts`, `nativeInstall.ts`, `engineLaunch.ts`, `nativePaneHold.ts`, `windowsInstall.ts`,
    `engineProcess.ts`, `nativeLaunchGuard.ts`, `fakePodman.ts`).

The header comment says why the guard exists. Code the CLI runs from a string (`new Worker(source, { eval: true })`,
`node -e`) gets no banner, and its `require` looks names up from the working folder.

- [ ] **Step 1: Write the failing spec**, with `requireHits` returning `[]`:
  - `finds a require( that names a package or a computed name, and none in a comment` runs on this source, one item
    per line, as raw text:
    1. `` const a = `require('node:fs')` ``
    2. `const b = 'x=require(\'node:child_process\')'`
    3. `const c = 'require("left-pad")'`
    4. `// require('left-pad') in a comment`
    5. `` const d = `require(${name})` ``
    6. `const e = 'module.require ( "ws" )'`
  - Expected hits: lines 3, 5 and 6, each as `a.ts:<line>: <the line, trimmed>`.
  - `every require( in the code the CLI runs from a string names a Node built-in`: the scan above. Expect `[]`.
- [ ] **Step 2: Run it and see it fail.** `npx vitest run src/requireBuiltins.guard.spec.ts`. Expected: the first case
  FAILS (no hits); the second passes.
- [ ] **Step 3: Commit the red.** `git commit -m "test(cli): every require( in the CLI's code strings names a Node
  built-in (#5073)"`
- [ ] **Step 4: Implement.** Write `requireHits`, then move `withoutComments` and its doc comment into
  `sourceFiles.ts`.
- [ ] **Step 5: Run it and see it pass.**
  - `npx vitest run src/requireBuiltins.guard.spec.ts src/config/harnessHome.guard.spec.ts
    src/testing/coreSpecs.spec.ts`. Expected: PASS. `coreSpecs.spec.ts` passing shows
    `architecture.coreSpecs.txt` needs no change.
  - `npm run typecheck`. Expected: exit 0.
- [ ] **Step 6: Commit.** `git commit -m "test(cli): every require( in the CLI's code strings names a Node built-in;
  one withoutComments (#5073)"`

---

## Dependencies and effort

| Task | Depends on | Effort |
|---|---|---|
| 1 The check (`bundleLoads.mjs`) | none | xhigh |
| 2 `build-bundle.mjs` checks every build (the red) | 1 | xhigh |
| 3 The stub and the banner | 1, 2 | xhigh |
| 4 `subagent.ts` through `builtinSqlite()` | 2 | high |
| 5 The test builds take `bundleRuntime` | 3, 4 | high |
| 6 The source guard | none | xhigh |

Tasks 3 and 4 can run at once (no shared file). Task 6 can run alongside any of them.

**Longest chain:** 4 tasks: 1 → 2 → 3 → 5, and 1 → 2 → 4 → 5.

**Commit order on the branch:** Task 1's two commits; Task 2's red; Tasks 3 and 4 in either order; Task 5. Task 6 can
land anywhere. The red run (Task 2, Step 2) is on the head that holds Tasks 1 and 2 only.

## Verification

### Local, on the final head (this Mac, macOS arm64, Node v24.22.2)

| Check | Command (in `cli/`, `$S` a scratch folder) | Pass |
|---|---|---|
| The release build | `BUNDLE_OUT_DIR="$S/final" node build-bundle.mjs` | exit 0, `✓ Bundled`, no line names `bufferutil`, `utf-8-validate` or `unsupported` |
| No helper name in the text | `grep -c 'bufferutil\|utf-8-validate' "$S/final/cli.js" "$S/final/inbox.mjs"` | 0 for each. The lean files are brotli-packed inside `cli.js`; the metafile check covers them. |
| Numbers for the PR | `/usr/bin/time` of the release build, and `cli.js`'s bytes, on `main` and on the head, same machine, back to back | recorded. Baseline measured on `main` 2026-12-10: 18.9 s wall, 13,617,934 bytes at version 0.0.1. |
| The packaged daemon's WebSocket | `npm run bundle && node scripts/check-connection-environment.mjs` (temporary state, a fixture tmux, a loopback backend; [isolated end-to-end testing](../development.md#isolated-end-to-end-testing)) | passes |
| The specs this branch touches or relies on | `npx vitest run src/scripts/bundleLoads.spec.ts src/requireBuiltins.guard.spec.ts src/config/harnessHome.guard.spec.ts src/engines/cursor/subagent.spec.ts src/coreIsolation.spec.ts src/lib/terminalP2pLoading.spec.ts src/authCommand.spec.ts src/inboxEntry.spec.ts src/leanEntry.spec.ts src/testing/coreSpecs.spec.ts` | pass |
| The desk bundle | `node scripts/windows-dial-e2e/bundle.mjs "$S/desk2"` | `✓ the desk in ...` |
| macOS process images in the bundle | `python3 scripts/build-process-images.py --output "$S/process-images.json"`, then `HARNESS_PROCESS_IMAGES_ARTIFACT="$S/process-images.json" node scripts/test-process-images-bundled.mjs` | passes |
| Types | `npm run typecheck` | exit 0 |

**Local evidence for the maintainers (not in the PR body).** A module of the helpers' names, placed where Node would
look, is never loaded:
- Write `$S/final/node_modules/bufferutil/index.js` and `$S/final/node_modules/utf-8-validate/index.js`. Each appends
  its own name and `process.argv` to `$MARKER`, then exports `{ mask() {}, unmask() {} }`.
- Run `MARKER="$S/marker" HOME="$S/home" ADAPTER_DATA_DIR="$S/home/data" ADAPTER_COMPUTER_ID_FILE="$S/home/cid" node
  "$S/final/cli.js" version`.
- Expected: it prints the version and `$S/marker` does not exist.
- On today's `main` the same run writes `bufferutil .../cli.js version` to the marker (measured 2026-12-10). Report
  both runs to the leader.

**Local gates:** `python3 scripts/local-checks.py --list <every path above>` prints `cli-core` only:
- `src/engines/cursor/subagent.spec.ts` and `src/config/harnessHome.guard.spec.ts` are in
  `architecture.coreSpecs.txt`.
- Run `npm run test:core` on macOS and record it in the PR.
- The tester runs `python3 scripts/local-checks.py --run`.

### PR CI (selected by `scripts/ci-plan.py` for these paths)

- **What runs:**
  - `cli` (`cli-typecheck`, `cli-tests`), `companions`, `pty`, `cross-read-scan`;
  - `windows-e2e`, for `build-bundle.mjs` and `windows-dial-e2e/bundle.mjs`;
  - `linux-e2e`, `desktop` and `mobile`, for `src/engines/cursor/`.
- **Where the check runs, each OS:**
  - **Linux:**
    - `cli-tests` runs `inboxEntry.spec.ts` and `leanEntry.spec.ts`, which run `build-bundle.mjs`;
    - `linux-e2e` builds the bundle with `E2E_BUNDLE`.
  - **Windows (x64):** in `windows-e2e`:
    - the install job's `npm run bundle`;
    - its `E2E_BUNDLE` run;
    - the desk bundle.

    Windows arm64 is not selected for these paths. Its bundle is the same file, so no extra run.
  - **macOS:** the local runs above, then the CLI end-to-end workflow below.

### What PR CI does not run, for this branch

- **`test:core`:** required (above).
- **macOS process images:** required, because `test-process-images-bundled.mjs` changes (the row above).
- **The full CLI end-to-end suite:** every daemon in a release starts from the bundle this branch changes. Run it
  once on the branch: **Actions → CLI end to end → Run workflow**. It builds with `E2E_BUNDLE` on Linux and on macOS
  (`macos-15`), which is the macOS CI run of the check. Record its link in the PR. It also runs nightly after merge.
- **Codex hook trust, VS Code, Desktop on macOS, Harness Device, TUI, browser and OS workflows:** none applies. Their
  areas are not touched.
- **The release:** `upload-cli.sh` runs `npm run bundle`, so the next release runs the check. Nothing is built for
  release or uploaded here.

**A proposal is not needed. Noted, low impact:** a later change to `scripts/lib/bundleLoads.mjs` alone does not
select `windows-e2e`. The same holds for `build-bundle.mjs`'s other `scripts/lib` imports. Its behaviour is covered on
Linux by `cli-tests`.

## Decisions (PM and leader, 2026-12-10)

**PM:**
- A CI check on the built bundle fails on any run-time require or import by name other than Node built-ins.
- It fails first on today's bundle, then passes, on every OS.
- A native addon, if ever needed, loads by an absolute path inside the install. The check then allows only those exact
  paths. None exists today, and none is added now.
- The check runs on the bundle the release builds (`build-bundle.mjs`, run by `upload-cli.sh`).
- The PR stays neutral.

**Leader:**
- The two ws helpers are aliased to one throwing stub defined in one place.
- The banner's `require` loads built-ins only.
- The metafile check covers every build of `build-bundle.mjs`, including the two hook scripts shipped as written.
- Red first; full size, xhigh; two security reviews in the PR.
- Goal 5 and goal 6 are approved.

**Planner, within the spec:**
- **The stub.** It throws from an `exports` getter, so it throws on every require; a plain throw does not (Review
  Focus 1).
- **One error.** `checkBuild` takes every build's result and throws once, so the red run names all four outputs, not
  only the first build's.
- **The output folder.** A failed check removes it.
- **The spec's location.** It is `cli/src/scripts/bundleLoads.spec.ts`.
- **Test builds.** They take `bundleRuntime` and do not call `checkBuild`.
- **Goal 4's guard.** Task 5 adds a spec: only `bundleLoads.mjs` names the helpers.
- **What counts as a test file** for the source guard: `.spec.`/`.test.` files, and the `testing/` and `__fixtures__/`
  folders.

## Open questions

None.
