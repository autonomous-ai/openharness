/**
 * Release build: bundle the whole CLI into ONE self-contained `dist/cli.js`
 * that runs on every OS under the user's Node, plus the standalone hook script and the Windows inbox follower's
 * own `inbox.mjs`.
 * The macOS image probe and /dev watch helper are embedded as pinned bytes in that same JS: a release's from the
 * artifact it names, a Mac's build from source from its own build of them.
 *
 * Version is baked in via esbuild `define(__ADAPTER_VERSION__)`, sourced from `ADAPTER_VERSION`
 * (set by scripts/bundle-cli.sh) else package.json — so the running binary's version EXACTLY
 * equals the published manifest version (the self-updater compares them).
 *
 * ws's optional native helpers resolve to a module that throws, so ws takes its JavaScript path; the banner's
 * `require` loads Node's built-ins only; every build is checked (`scripts/lib/bundleLoads.mjs`).
 */
import * as esbuild from 'esbuild'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, copyFileSync, rmSync, writeFileSync } from 'fs'
import { readDshRegistry } from './scripts/lib/dshRegistry.mjs'
import { readChiefPrompts } from './scripts/lib/chiefPrompts.mjs'
import { readChiefWatchPage } from './scripts/lib/chiefWatchPage.mjs'
import { readClaudePluginBundle } from './scripts/lib/claudePluginBundle.mjs'
import { readOrcaPluginBundle } from './scripts/lib/orcaPluginBundle.mjs'
import { readVscodeExtensionBundle } from './scripts/lib/vscodeExtensionBundle.mjs'
import { readBuiltinBundle, readHarnessMonitorBundle, readMemoriesBundle, readModelManagerBundle } from './scripts/lib/modelManagerBundle.mjs'
import { buildProcessImages, readDevWatchBundle, readProcessImageBundle } from './scripts/lib/processImageBundle.mjs'
import { leanBlock } from './scripts/lib/leanBlock.mjs'
import { asciiOnly } from './scripts/lib/asciiOnly.mjs'
import { copyPtyPayload } from './scripts/lib/ptyPayload.mjs'
import { bundleCheckOptions, bundleRuntime, checkBuild, shippedAsWritten } from './scripts/lib/bundleLoads.mjs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
const modelManagerBundle = JSON.stringify(readModelManagerBundle(fileURLToPath(new URL('../store/agents/autonomous-grid', import.meta.url))))
const devicesBundle = JSON.stringify(readBuiltinBundle(fileURLToPath(new URL('../store/agents/devices', import.meta.url)), ['harness.json', 'AGENTS.md', 'LICENSE', 'template']))
const harnessMonitorBundle = JSON.stringify(readHarnessMonitorBundle(fileURLToPath(new URL('../store/agents/harness-monitor', import.meta.url))))
const memoriesBundle = JSON.stringify(readMemoriesBundle(fileURLToPath(new URL('../store/agents/memories', import.meta.url))))
// What src/dsh/builtins.ts records in the installed index as each bundled harness's revision once it is in place: the
// sha256 of its files' JSON, as it reads them back (src/dsh/bundledFiles.ts). The core checks the index against these
// as it starts, without loading the files, and starts the Store's process only when one is not in place
// (src/core/viewersWake.ts). A harness whose files are missing is never put in place, so it has none.
const builtinRevisions = JSON.stringify(Object.fromEntries(
  [['models', modelManagerBundle], ['devices', devicesBundle], ['monitor', harnessMonitorBundle], ['memories', memoriesBundle]]
    .filter(([, bundle]) => JSON.parse(bundle)['harness.json'])
    .map(([name, bundle]) => [name, createHash('sha256').update(JSON.stringify(JSON.parse(bundle))).digest('hex')]),
))

const version =
  process.env.ADAPTER_VERSION ||
  JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

// The bundled registry (the store/ folders and store/registry at the repo root) — see src/dsh/registry.ts.
const dshRegistry = JSON.stringify(readDshRegistry(new URL('../store', import.meta.url)))

// A release names its helpers' artifact, and is refused without one. A build from source on a Mac makes its own, in a
// new folder each time, so what a stopped build left is never read; one that can't be made ends the build here, before
// the bundle in place is touched.
const required = process.env.HARNESS_REQUIRE_PROCESS_IMAGES === '1'
const named = process.env.HARNESS_PROCESS_IMAGES_ARTIFACT
const built = !named && !required && process.platform === 'darwin' ? mkdtempSync(join(tmpdir(), 'harness-process-images-')) : undefined
const path = built ? join(built, 'process-images.json') : named
let processImages, devWatch
try {
  if (built) buildProcessImages(path)
  processImages = readProcessImageBundle({ path, required })
  devWatch = readDevWatchBundle({ path, required })
} catch (error) {
  if (!built) throw error
  console.error(`error: ${error.message}`)
  process.exitCode = 1
} finally {
  if (built) rmSync(built, { recursive: true, force: true })
}
if (process.exitCode) process.exit()

// `BUNDLE_OUT_DIR`: somewhere other than dist/ (the end-to-end update test builds real releases).
const outDir = process.env.BUNDLE_OUT_DIR || 'dist'
// `--test-home`: a bundle for tests, whose home on Windows follows USERPROFILE as a run from source does, so each run
// keeps the throwaway home it is given (src/lib/accountHome.ts FOLLOWS_ENV_HOME). Never a release's.
const testHome = process.argv.includes('--test-home')

// Start clean so no stale per-file `dist/*.js` / sourcemaps leak into the release artifact.
rmSync(outDir, { recursive: true, force: true })

const options = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  ...bundleRuntime,
  define: {
    __ADAPTER_VERSION__: JSON.stringify(version),
    __DSH_REGISTRY__: JSON.stringify(dshRegistry),
    __MODEL_MANAGER_BUNDLE__: JSON.stringify(modelManagerBundle),
    __DEVICES_BUNDLE__: JSON.stringify(devicesBundle),
    __HARNESS_MONITOR_BUNDLE__: JSON.stringify(harnessMonitorBundle),
    __MEMORIES_BUNDLE__: JSON.stringify(memoriesBundle),
    // The guest helper and its sudoers drop-in (src/lib/guestHelperAssets.ts): the installed CLI is cli.js alone.
    __GUEST_HELPER__: JSON.stringify(readFileSync('assets/guest-helper/guest-helper.sh', 'utf8')),
    __GUEST_SUDOERS__: JSON.stringify(readFileSync('assets/guest-helper/sudoers', 'utf8')),
    // The instructions in the model card Codex is given for a grid model (src/lib/codexGridModel.ts).
    __CODEX_GRID_INSTRUCTIONS__: JSON.stringify(readFileSync('assets/codex/grid-model-instructions.md', 'utf8')),
    // The agent browser's image files (src/services/agentBrowser/assets.ts) and its tool list (src/lib/browserToolsAsset.ts).
    __BROWSER_CONTAINERFILE__: JSON.stringify(readFileSync('assets/browser/Containerfile', 'utf8')),
    __BROWSER_ENTRYPOINT__: JSON.stringify(readFileSync('assets/browser/entrypoint.sh', 'utf8')),
    __BROWSER_POLICY__: JSON.stringify(readFileSync('assets/browser/policy.json', 'utf8')),
    __BROWSER_TOOLS_JSON__: JSON.stringify(readFileSync('assets/browser/browser-tools.json', 'utf8')),
    __BROWSER_TOOLS__: JSON.stringify(readFileSync('assets/browser/browser-tools.mjs', 'utf8')),
    __BROWSER_TOOLS_LIB__: JSON.stringify(readFileSync('assets/browser/browser-tools-lib.mjs', 'utf8')),
    __BROWSER_SOCKS5__: JSON.stringify(readFileSync('assets/browser/socks5.mjs', 'utf8')),
    __BROWSER_HUMAN_INPUT__: JSON.stringify(readFileSync('assets/browser/human-input.mjs', 'utf8')),
    __BROWSER_CHALLENGE__: JSON.stringify(readFileSync('assets/browser/challenge.mjs', 'utf8')),
    __BROWSER_PROXY_RELAY__: JSON.stringify(readFileSync('assets/browser/proxy-relay.mjs', 'utf8')),
    __BROWSER_DEVICE_INJECT__: JSON.stringify(readFileSync('assets/browser/device-inject.mjs', 'utf8')),
    __BROWSER_KEYMAP__: JSON.stringify(readFileSync('assets/browser/keymap.mjs', 'utf8')),
    // Claude Code's status line script (src/engines/kit/statusLine.ts), which a launch writes into the data folder.
    __STATUS_LINE_SCRIPT__: JSON.stringify(readFileSync('hook/statusline.mjs', 'utf8')),
    // Harness's VS Code extension (src/devices/vscodeExtension.ts), at this CLI's version: the two ship together.
    __VSCODE_EXTENSION__: JSON.stringify(await readVscodeExtensionBundle(version)),
    // Harness's Orca plugin, at this CLI's version: `harness device orca` installs it from the data folder.
    __ORCA_PLUGIN__: JSON.stringify(readOrcaPluginBundle(version)),
    // Claude Code's marketplace with Harness's two plugins, each versioned by its own files alone: Claude Code installs
    // them from the data folder, with no git.
    __CLAUDE_PLUGIN__: JSON.stringify(readClaudePluginBundle()),
    // What Chief's two sessions are told (src/chief/brain/prompts/).
    __CHIEF_PROMPTS__: JSON.stringify(readChiefPrompts()),
    // The page of `harness chief watch` (src/chief/watch/page/).
    __CHIEF_WATCH_PAGE__: JSON.stringify(readChiefWatchPage()),
    __BUILTIN_REVISIONS__: JSON.stringify(builtinRevisions),
    __DARWIN_PROCESS_IMAGES__: processImages ? JSON.stringify(processImages) : 'undefined',
    __DARWIN_DEV_WATCH__: devWatch ? JSON.stringify(devWatch) : 'undefined',
    'globalThis.__HARNESS_TEST_HOME__': testHome ? 'true' : 'undefined',
  },
  // The copyright line is MIT's one condition — it has to travel with the copy the user actually
  // receives, and the published bundle IS that copy (upload-cli.sh ships `cli.js`, `notify.mjs` and
  // `inbox.mjs`, nothing else). `legalComments: 'eof'` below appends the dependencies' own notices; this is ours.
  banner: {
    js: `/*! harness v${version} - Copyright (c) 2026 Autonomous, Inc. - MIT (https://github.com/autonomous-ai/openharness) */\n`
      + bundleRuntime.banner.js,
  },
  sourcemap: false,
  minify: true,
  keepNames: true,
  legalComments: 'eof',
  logLevel: 'info',
  ...bundleCheckOptions,
}

// Both lean builds refer to one asset file. Moving Store setup out of the core must not duplicate the
// release-owned harnesses in the services' build and the core's legacy inline-service fallback.
const builtinAssetsName = 'harness-builtin-assets.mjs'
const builtinAssets = await esbuild.build({
  ...options, entryPoints: ['src/dsh/bundledFiles.ts'], write: false, logLevel: 'warning',
})
const sharedBuiltinAssets = {
  name: 'shared-builtin-assets',
  setup(build) {
    build.onResolve({ filter: /^\.\/bundledFiles\.js$/ }, () => ({ path: `./${builtinAssetsName}`, external: true }))
  },
}

// harnessd's master and its services, bundled on their own (src/leanEntry.ts): Node parses all of the
// file a process starts on, and the whole CLI's cost each of them about 45 MiB at idle. Split, so that a
// process parses only the files its own code is in: the master never the services', search never the
// viewers'. Carried inside cli.js, at its end, as a comment Node only skims (scripts/lib/leanBlock.mjs).
const lean = await esbuild.build({
  ...options,
  plugins: [sharedBuiltinAssets],
  entryPoints: { harnessd: 'src/leanEntry.ts' },
  outdir: 'lean',
  splitting: true,
  chunkNames: '[name]-[hash]',
  outExtension: { '.js': '.mjs' },
  write: false,
  logLevel: 'warning',
})
// The core, bundled apart from them (src/leanCoreEntry.ts): built as one more entry of the same build, it
// shared their files, and each file a build splits out holds what any entry that loads it uses, so the
// master and every service loaded what only the core uses. Its files are named `core-*`, so the two never
// meet in the folder they are written to.
const leanCore = await esbuild.build({
  ...options,
  plugins: [sharedBuiltinAssets],
  entryPoints: { 'harnessd-core': 'src/leanCoreEntry.ts' },
  outdir: 'lean',
  splitting: true,
  chunkNames: 'core-[name]-[hash]',
  outExtension: { '.js': '.mjs' },
  write: false,
  logLevel: 'warning',
})
const leanFiles = Object.fromEntries(lean.outputFiles.map((file) => [basename(file.path), asciiOnly(file.text)]))
leanFiles[builtinAssetsName] = asciiOnly(builtinAssets.outputFiles[0].text)
for (const file of leanCore.outputFiles) {
  const name = basename(file.path)
  if (name in leanFiles) throw new Error(`the core's lean file ${name} has the name of one of the master's and the services'`)
  leanFiles[name] = asciiOnly(file.text)
}

// Every file the release ships loads only its own files and Node's built-ins: each build, and the two scripts it ships
// as written (notify.mjs, and the status line script cli.js carries). A failure from the first file written through
// the check removes the folder, so no file the check has not passed is left in it; notify.mjs is copied after it.
try {
  const cli = await esbuild.build({
    ...options,
    // Still one file, which the self-updater downloads, verifies and swaps whole. Its entry decides what a
    // process loads (src/entry.ts), and the master starts itself, the core and the services from the lean
    // bundle.
    entryPoints: ['src/entry.ts'],
    outfile: `${outDir}/cli.js`,
  })
  writeFileSync(`${outDir}/cli.js`, asciiOnly(readFileSync(`${outDir}/cli.js`, 'utf8')))
  appendFileSync(`${outDir}/cli.js`, leanBlock(leanFiles))

  // The Windows follower of a session's inbox, on its own (src/inboxEntry.ts): one runs per Claude Code session, and
  // Node compiles all of the file it starts on, so harness.exe starts it on this one instead of cli.js.
  const inbox = await esbuild.build({ ...options, entryPoints: ['src/inboxEntry.ts'], outfile: `${outDir}/inbox.mjs` })
  writeFileSync(`${outDir}/inbox.mjs`, asciiOnly(readFileSync(`${outDir}/inbox.mjs`, 'utf8')))

  checkBuild(builtinAssets, lean, leanCore, cli, inbox,
    ...await Promise.all(['hook/notify.mjs', 'hook/statusline.mjs'].map((file) => shippedAsWritten(file))))
} catch (error) {
  // On Windows a file just written can be held open a moment (an antivirus scan, the indexer), and its removal fails
  // with EBUSY or EPERM: retried five times, each wait longer than the last. A removal that still fails is logged,
  // and the build's own error is the one thrown, so the reason the build failed is never hidden by it.
  try {
    rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (removal) {
    console.error(`build-bundle: the build failed and ${outDir} could not be removed, so it holds files the check has not passed: ${removal.message}`)
  }
  throw error
}

copyFileSync('hook/notify.mjs', `${outDir}/notify.mjs`)

// Windows: the pty host and its ConPTY payload in dist/pty/, when they were built (scripts/lib/ptyPayload.mjs).
const ptyFiles = copyPtyPayload({ ptyDir: fileURLToPath(new URL('../pty', import.meta.url)), outDir })
if (ptyFiles.length) console.log(`✓ Copied ${ptyFiles.join(', ')} into ${outDir}/pty`)

console.log(`✓ Bundled ${outDir}/cli.js (v${version}) + ${outDir}/notify.mjs + ${outDir}/inbox.mjs`)
