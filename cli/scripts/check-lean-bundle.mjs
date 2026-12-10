/**
 * Before a release is uploaded (scripts/upload-cli.sh, and staging's scripts/publish-cli-staging.sh): the lean bundle
 * cli.js carries for harnessd's master, its services and its core (src/harnessd/leanBundle.ts) must start a master and
 * load every service's module and the core's, and cli.js and every lean file must start with this checkout's guarded
 * require.
 *
 * A master started on cli.js runs only a lean bundle that answers its probe, and a service or a core that
 * cannot start from it is started from cli.js, so a broken one costs memory and two restarts, not the
 * daemon. But the first core of an update is judged as it starts, from the lean bundle: one that cannot
 * load there rolls a good build back. This keeps a broken one from shipping at all: it writes the files
 * out, asks the master's probe (`harnessd.mjs __harnessd-probe`), starts the core's entry as no master
 * would, to see it load and refuse, and imports the module each process starts on, each in a Node of its
 * own, in a throwaway home and data folder.
 *
 * The build checks that no file it writes loads a module by name (scripts/lib/bundleLoads.mjs checkBuild), and that
 * check cannot run again on a finished, minified file. But --no-build uploads dist/ as it is, which an older checkout
 * may have built: it passes every load check here. What tells it apart is the require build-bundle.mjs puts first in
 * every file it builds (bundleRuntime), which loads Node's built-ins only. It is read from bundleLoads.mjs as this runs,
 * so a dist/ built before that require last changed is refused too.
 *
 *   node scripts/check-lean-bundle.mjs dist/cli.js
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleRuntime } from './lib/bundleLoads.mjs'
import { readLeanBlock } from './lib/leanBlock.mjs'

/** Whether [code] starts, after its hashbang and copyright lines where present, with the guarded require. */
const guarded = (code) => code.startsWith(bundleRuntime.banner.js, /^(#!.*\n)?(\/\*!.*\*\/\n)?/.exec(code)[0].length)
const unguarded = "does not start with this checkout's guarded require (scripts/lib/bundleLoads.mjs); bundle it again"

const cli = resolve(process.argv[2] ?? 'dist/cli.js')
const bundle = readFileSync(cli)
const files = readLeanBlock(bundle)
const fail = (why) => { console.error(`error: ${cli}: ${why}`); process.exit(1) }
if (!files) fail('carries no lean bundle, or one that does not match its checksum')
if (!files['harnessd.mjs']) fail('its lean bundle has no harnessd.mjs')
const root = mkdtempSync(join(tmpdir(), 'lean-check-'))
try {
  const dir = join(root, 'lean')
  mkdirSync(dir)
  for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, name), code)
  const env = { PATH: process.env.PATH, HOME: join(root, 'home'), ADAPTER_DATA_DIR: join(root, 'data'), ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id') }
  const run = (args) => execFileSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  let answer
  try { answer = run([join(dir, 'harnessd.mjs'), '__harnessd-probe']) } catch (error) { fail(`its master does not answer its probe: ${String(error.stderr || error.message).trim()}`) }
  if (!answer.includes('harnessd-probe ok')) fail(`its master answered its probe with: ${answer.trim()}`)
  // Each process's own module: the master's, every service's (serviceProcess.ts loads the one it is named),
  // and the core's, built apart from them (src/leanCoreEntry.ts).
  const modules = Object.keys(files).filter((name) => /^(core-)?\w+Process-[A-Z0-9]+\.mjs$/.test(name))
  if (!files['harnessd-core.mjs'] || !['masterProcess-', 'serviceProcess-', 'core-coreProcess-'].every((own) => modules.some((name) => name.startsWith(own)))) {
    fail(`its lean bundle is missing the master's, the services' or the core's module (${modules.join(', ') || 'none'})`)
  }
  // Without the cli.js a master names, the core's entry refuses to run: proof it loads, without a core.
  try {
    run([join(dir, 'harnessd-core.mjs'), '__run'])
    fail('its core\'s entry ran a core no master started')
  } catch (error) {
    if (error.status !== 2 || !String(error.stderr).includes('runs a core only for the cli.js')) fail(`its core's entry does not load: ${String(error.stderr || error.message).trim()}`)
  }
  for (const name of modules) {
    try { run(['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(join(dir, name)).href)})`]) } catch (error) {
      fail(`${name} does not load: ${String(error.stderr || error.message).trim()}`)
    }
  }
  console.log(`>> lean bundle: the master answers its probe, and ${modules.length} modules load`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
if (!guarded(bundle.toString('latin1'))) fail(unguarded)
const lean = Object.keys(files).find((name) => !guarded(files[name]))
if (lean) fail(`its lean file ${lean} ${unguarded}`)
console.log(`>> cli.js and its ${Object.keys(files).length} lean files start with the guarded require`)
