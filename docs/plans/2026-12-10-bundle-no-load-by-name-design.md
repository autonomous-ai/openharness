# The CLI bundle loads no module by name (#5073)

## Intent

The installed CLI runs its own files and Node's built-ins, nothing else. A module loaded by name at run time is
looked up through folders that are not part of the install, so whatever is found there would run inside every
`harness` command. The bundle must carry everything it needs, and a CI check must keep it that way on every OS: it
fails on any run-time `require` or `import` by name other than a Node built-in, first on today's bundle, then passes.

## What ships, and what it loads today

`cli/build-bundle.mjs` is the one release build (`scripts/upload-cli.sh` runs it, then checks its output). It
writes `cli.js`, the lean files it carries at its end (the master's, the services', the core's and the shared
built-in assets file), `inbox.mjs`, and copies `hook/notify.mjs` as written. It also embeds the status line script
(`hook/statusline.mjs`), which a launch writes into the data folder for Claude Code to run under Node.

Every build shares one options object: `format: 'esm'`, a banner that defines `require` with
`createRequire(import.meta.url)` (the bundled CommonJS dependencies call it for Node's built-ins), and
`external: ['bufferutil', 'utf-8-validate']`. Those two are `ws`'s optional native helpers; `ws` requires them inside a
`try` at load and falls back to its own JavaScript when they are missing. Left external, the bundle requires them by
name.

A build of today's `main` with a metafile lists, as by-name loads that are not built-ins, exactly those two, in four
outputs: `cli.js`, `inbox.mjs`, and the lean chunk that carries `ws` in each lean build (master and services; core).
With esbuild's `unsupported-dynamic-import` and `unsupported-require-call` raised to warnings it reports one more:
`src/engines/cursor/subagent.ts` calls `import(moduleName)` with a constant `'node:sqlite'`, in `cli.js` and both lean
builds; no `require` with a name the bundler cannot read. The two hook scripts import `node:` built-ins only.

Five test builds copy the same `external` list and banner: `src/__fixtures__/bundledCli.ts`,
`src/coreIsolation.spec.ts`, `src/lib/terminalP2pLoading.spec.ts`, `scripts/test-process-images-bundled.mjs` and
`scripts/windows-dial-e2e/bundle.mjs`.

## Goals

1. The bundle requires neither helper: both resolve at build time to one module that throws, so `ws` takes its
   JavaScript path, as it does today on a machine without them.
2. The banner's `require` loads Node's built-ins only and throws on any other name, naming it. It covers a
   `require` whose name the bundler cannot read, which no build list shows.
3. A check on every build of `build-bundle.mjs` fails the build, naming each file and module, when an output loads a
   module by name that is not a Node built-in, or calls `require` or `import()` with a name the bundler cannot read.
   It covers `cli.js`, every lean file, `inbox.mjs`, and the two hook scripts shipped as written.
4. The test builds take the stub, the banner and nothing else from the same place as the release build: one way.
5. `src/engines/cursor/subagent.ts` loads `node:sqlite` through `builtinSqlite()` (`src/lib/sqliteBuiltin.ts`), the
   one way the CLI already loads it, so no `import()` with a name the bundler cannot read is left.
6. The code the CLI runs from a string inside its own processes (`new Worker(source, { eval: true })` in
   `folderWatches.ts`, `sqliteThread.ts`, `offThreadExec.ts`; `node -e` probes and helpers such as
   `launchStartup.ts`, `nativeInstall.ts`, `engineLaunch.ts`, `nativePaneHold.ts`, `windowsInstall.ts`,
   `engineProcess.ts`) gets no banner and is text to the bundler, and its `require` looks names up from the working
   folder. Every such call names a built-in today. A guard spec keeps it so: every `require(` in a non-test source
   file under `cli/src` (outside comments) names a Node built-in as a string literal, else it fails naming the file
   and line. A `.ts` file uses `import` for itself, so each `require(` in one is in such a string; an `import(` the
   bundler reads is goal 3's.

## Non-goals

- No change to what `ws` does: no native helpers are bundled, and no environment variable is set.
- `sqliteBuiltin.ts`'s `new Function(...)` reader loads nothing: it is handed `fs`, `url` and the database class.
- No check on the other files the bundle embeds as text for other programs (the VS Code extension, the browser's
  container files, the Store harnesses): they run elsewhere, under their own loaders.
- No new workflow: the check runs inside the build every workflow and the release already run.

## Design

**One module, `cli/scripts/lib/bundleLoads.mjs`,** exports:
- `bundleRuntime`: the esbuild options every build of the CLI takes for this: `alias` of both helpers to
  `cli/scripts/lib/absentModule.cjs` (one line that throws "not bundled"), and the banner line that defines
  `require`. `build-bundle.mjs` spreads it into its options; the five test builds spread it into theirs (a build
  that adds its own banner lines appends them).
- The banner: `import{createRequire as ___cr,isBuiltin as ___ib}from"module";` then a `require` that throws
  `Error('harness loads no module by name: <name>')` unless `___ib(name)`, else calls the real one. `isBuiltin` is in
  every Node the CLI supports (`target: 'node20'`).
- `byNameLoads(metafile)`: from an esbuild metafile, each output's imports (every kind: `import-statement`,
  `require-call`, `dynamic-import`) that are external and neither relative (`./`, `../`, a chunk of the same build) nor
  `isBuiltin`. Returns `{ output, module }` pairs.
- `checkBuild(result)`: throws one error listing `byNameLoads` and every message with id `unsupported-require-call`
  or `unsupported-dynamic-import`. The build raises those two to warnings with `logOverride`, so they reach
  `result.warnings` (esbuild reports them at debug level by default).

**`build-bundle.mjs`** sets `metafile: true` and the `logOverride` on its shared options and calls `checkBuild` on
every build's result: the built-in assets, the lean master and services, the lean core, `cli.js` and `inbox.mjs`.
The two hook scripts are not built today; each is checked by one more esbuild pass (`bundle: true`,
`packages: 'external'`, `write: false`), so any import by name in them shows as external.

**Allowed by path.** No file the CLI ships loads anything from disk by path today but its own lean files and chunks
(relative). A native addon added later loads by an absolute path inside the install; the check then names that exact
path in an allow list beside it. None is added now.

## Tests (red first)

- The source guard (goal 6), red first with a fixture string that requires a package name.
- `cli/scripts/lib/bundleLoads.spec.ts` (unit, cli-tests on Linux): small builds with `bundleRuntime`:
  a `try`-wrapped `require('bufferutil')` without the alias fails `checkBuild` naming it; with it, passes and the
  output holds no `bufferutil`; a bare `require('fs')`, `import 'node:fs'` and a relative chunk pass;
  `require(variable)` and `import(variable)` fail; the banner's `require` throws on a package name and returns a
  built-in.
- Red on today's bundle: the check alone, before the alias and the `subagent.ts` change, fails `build-bundle.mjs`
  naming `bufferutil` and `utf-8-validate` in the four outputs above and the `import(moduleName)`. Recorded in the PR.
- Every OS: the check runs in each build of the bundle CI already makes: the Windows bundle job (x64, arm64), the
  Linux and macOS end-to-end jobs (`E2E_BUNDLE`), and the release upload.
- A run on the built `cli.js`: a WebSocket round trip still works, and a module of the helpers' names placed where
  Node would look for it is never loaded (local evidence for the maintainers, not in the PR body).

## Platforms

macOS, Linux, Windows: the bundle is the same file on each; the check runs in each OS's CI build.

## Left to the builder

- The exact files the plan splits the work into.
- Whether a test build keeps `metafile`/`checkBuild` (they are test-only; the release build is what must hold).
