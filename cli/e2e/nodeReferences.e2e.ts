/**
 * The `harness` launcher follows the Node the daemon runs on, on the real daemon (lib/nodeReferences.ts): an update can
 * move the managed Node, and the launcher was written with one in it. An installed copy's master points it at the
 * Node its core came up on (masterProcess.ts `coreUp`). The core did that itself until the audit of 2026-11-12, and
 * loaded the platform's launchd, systemd and Task Scheduler code to do it.
 *
 * An installed copy here: a bundle built from this checkout in the CLI's folder, run on a copy of this Node under the
 * runtime folder, with a launcher in the bin folder that names a Node from before. A core with no master leaves the
 * launcher as it is: nothing moves its Node, since it gets no updates (core/updateHandoff.ts).
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { LAUNCHER_UNSET_LINE } from '../src/lib/launchers.js'
import { refuseRosettaNode } from '../src/testing/placeNode.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'

/**
 * Whether a copy of this Node runs by itself. The official builds are one file, as the managed Node is; a Node built
 * against a shared libnode (Homebrew's, some distributions') is not, and its copy dies at start for want of it.
 */
const copies = ((): boolean => {
  if (process.platform === 'win32') return false
  // Outside the try: under Rosetta this copy takes about 15 s to start against its 20 s, and each of the master's links
  // of the managed copy as long again (testing/placeNode.ts). A skip or a timeout would not name the Node.
  refuseRosettaNode()
  const dir = mkdtempSync(join(tmpdir(), 'harnessd-node-copy-'))
  try {
    copyFileSync(process.execPath, join(dir, 'node'), constants.COPYFILE_FICLONE)
    chmodSync(join(dir, 'node'), 0o755)
    execFileSync(join(dir, 'node'), ['-e', ''], { stdio: 'ignore', timeout: 20_000 })
    return true
  } catch { return false } finally { rmSync(dir, { recursive: true, force: true }) }
})()

// Not on Windows, which has no launcher file to repoint (lib/nodeReferences.ts), nor on a Node whose copy cannot run.
describe.skipIf(!copies)('the launcher follows the Node the daemon runs on', { timeout: 240_000 }, () => {
  let scratch = ''
  let daemon: IsolatedDaemon | undefined
  const cli = () => join(scratch, 'cli')
  const launcher = () => join(scratch, 'bin', 'harness')
  /** A managed Node: this Node, copied under the runtime folder as an install of it is laid out. */
  const node = () => join(scratch, 'runtime', `node-v${process.versions.node}-e2e`, 'bin', 'node')
  const before = () => `#!/bin/sh\nexec '${join(scratch, 'runtime', 'node-v20.0.0-gone', 'bin', 'node')}' '${join(cli(), 'cli.js')}' "$@"\n`
  const environment = () => ({ ADAPTER_CLI_DIR: cli(), ADAPTER_RUNTIME_DIR: join(scratch, 'runtime'), HARNESS_BIN_DIR: join(scratch, 'bin'), ADAPTER_UPDATE_DISABLE: 'true' })

  beforeAll(() => {
    // Its real path: a daemon's Node is named by its real path, and macOS's temporary folder is behind a link.
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'harnessd-node-references-')))
    for (const dir of [cli(), join(scratch, 'bin'), join(node(), '..')]) mkdirSync(dir, { recursive: true })
    // The run's bundle (`E2E_BUNDLE`, see harness/bundle.ts), or one built here.
    const built = process.env.E2E_BUNDLE_PATH ?? (() => {
      const out = join(scratch, 'build')
      execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, BUNDLE_OUT_DIR: out }, stdio: 'pipe' })
      return join(out, 'cli.js')
    })()
    copyFileSync(built, join(cli(), 'cli.js'))
    copyFileSync(join(dirname(built), 'notify.mjs'), join(cli(), 'notify.mjs'))
    writeFileSync(join(cli(), 'package.json'), '{"type":"module"}\n')
    copyFileSync(process.execPath, node(), constants.COPYFILE_FICLONE)
    chmodSync(node(), 0o755)
  }, 180_000)
  afterEach(async () => { await daemon?.close(); daemon = undefined })
  afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

  const start = async (noMaster: boolean) => {
    writeFileSync(launcher(), before(), { mode: 0o755 })
    const d = await IsolatedDaemon.create({ scriptPath: join(cli(), 'cli.js'), node: node(), noMaster,
      env: { ...environment(), ...(noMaster ? { HARNESS_NO_MASTER: '1' } : {}) } })
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
    await d.start()
    return d
  }

  it('an installed copy\'s master points the launcher at the Node its core came up on', async () => {
    const d = await start(false)
    await until('the launcher to name the Node the daemon runs on', () => readFileSync(launcher(), 'utf8').includes(`exec '${node()}' `) || null, 60_000, 200)
    // An earlier release's launcher gets the unset line with its Node (lib/launchers.ts).
    expect(readFileSync(launcher(), 'utf8')).toBe(before().replace(/^exec .*$/m, () => `${LAUNCHER_UNSET_LINE}\nexec '${node()}' '${join(cli(), 'cli.js')}' "$@"`))
    // Said by the master, which did it, after the file is in place: its line comes over a pipe, so it is waited for.
    await until('the master to say so', () => d.log().includes('[node-runtime] ✓ repointed bin/harness at the new Node') || null, 30_000, 100)
  })

  // A launcher no master repoints (a Node of its own, or no master) gets the line from the installed CLI's next command.
  it('an installed CLI command gives an earlier launcher the line, its Node as it was', () => {
    writeFileSync(launcher(), before(), { mode: 0o755 })
    const home = join(scratch, 'home')
    mkdirSync(home, { recursive: true })
    execFileSync(node(), [join(cli(), 'cli.js'), 'version'], { env: { PATH: process.env.PATH, HOME: home, ...environment() }, stdio: 'pipe' })
    expect(readFileSync(launcher(), 'utf8')).toBe(before().replace(/^exec /m, () => `${LAUNCHER_UNSET_LINE}\nexec `))
  })

  it('a core with no master leaves the launcher as it is', async () => {
    await start(true)
    expect(readFileSync(launcher(), 'utf8')).toBe(before())
  })
})
