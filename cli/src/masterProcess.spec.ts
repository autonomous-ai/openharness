import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from './config/env.js'
import { PROBE_ANSWER } from './harnessd/reexec.js'
import { LEAN_ENTRY, leanFingerprint, type LeanBundle } from './harnessd/leanBundle.js'
import { DAEMON_LOG_FILE, PID_FILE } from './lib/daemonState.js'
import { NODE_MIGRATION_FILE, failedNode, nodeMigration } from './lib/nodeMigration.js'
import { launchDetached } from './lib/windows/launcher.js'
import { PTY_PROTOCOL } from './lib/ptyHost/protocol.js'
import type { WindowsMasterDeps } from './masterProcess.js'
import { writeExecutable } from './testing/executableFixture.js'

const io = vi.hoisted(() => ({ failWrite: undefined as string | undefined }))
vi.mock('node:fs', async (real) => {
  const actual = await real<typeof import('node:fs')>()
  return { ...actual,
    // Only a write to a descriptor: the atomic writer's temporary file.
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (io.failWrite && typeof args[0] === 'number') throw Object.assign(new Error(`${io.failWrite}: fixture`), { code: io.failWrite })
      return actual.writeFileSync(...args)
    },
  }
})
const runMaster = vi.hoisted(() => vi.fn((_config: Record<string, unknown>) => 'supervisor'))
vi.mock('./harnessd/master.js', async (real) => ({ ...await real<object>(), runMaster }))
const leanBundle = vi.hoisted(() => ({ read: vi.fn((_bundle: Buffer): LeanBundle | null => null) }))
vi.mock('./harnessd/leanBundle.js', async (real) => ({ ...await real<object>(), readLeanBundle: (bundle: Buffer) => leanBundle.read(bundle) }))
const nodeReferences = vi.hoisted(() => ({ refresh: vi.fn((_log: (line: string) => void, _reference?: unknown, _node?: string) => ({ launcher: false, service: false })) }))
vi.mock('./lib/nodeReferences.js', async (real) => ({ ...await real<object>(), refreshNodeReferences: (log: (line: string) => void, reference?: unknown, node?: string) => nodeReferences.refresh(log, reference, node) }))
const spawnLock = vi.hoisted(() => ({
  acquire: vi.fn(async (..._args: unknown[]): Promise<() => void> => () => {}),
  sync: vi.fn((..._args: unknown[]): (() => void) | null => () => {}),
}))
const socket = vi.hoisted(() => ({ none: false }))
vi.mock('./lib/localSocket.js', async (real) => {
  const actual = await real<typeof import('./lib/localSocket.js')>()
  return { ...actual, unixSocketPath: (...args: Parameters<typeof actual.unixSocketPath>) => socket.none ? null : actual.unixSocketPath(...args) }
})
// No test hands the worker's process a handler that exits it: the handler is lib/log.ts's, tested there.
const exitOnFatal = vi.hoisted(() => vi.fn((_tag: string, _fd: number) => {}))
vi.mock('./lib/log.js', async (real) => ({ ...await real<object>(), exitOnFatal }))
// No test moves the worker's folder.
const enterHome = vi.hoisted(() => vi.fn((): string | null => null))
vi.mock('./lib/workingFolder.js', () => ({ enterHome }))
const accountFolders = vi.hoisted(() => ({ line: null as string | null }))
vi.mock('./config/loadEnv.js', async (real) => ({ ...await real<object>(), get accountFoldersLine() { return accountFolders.line } }))
vi.mock('./lib/daemonSpawnLock.js', async (real) => ({
  ...await real<object>(),
  acquireSpawnLock: (...args: unknown[]) => spawnLock.acquire(...args),
  tryAcquireSpawnLockSync: (...args: unknown[]) => spawnLock.sync(...args),
}))

const {
  BUNDLE_ENV, BUNDLE_SHA256_ENV, HANDOVER_LAUNCH_TIMEOUT_MS, HANDOVER_LOCK_WAIT_MS, LEAN_DIR, LEAN_FINGERPRINT_ENV, LEAN_OFF_FILE, handoverAlive, masterEnv, probeLean,
  probeThisMaster, processBundleDeps, processWindowsMasterDeps, readHandoverPid, startMaster, startMasterFromBundle, startMasterInForeground, windowsMaster,
} = await import('./masterProcess.js')
type Deps = Parameters<typeof startMasterFromBundle>[1] & object

const LEAN: LeanBundle = { files: new Map([[LEAN_ENTRY, Buffer.from('lean')]]), sha256: 'a'.repeat(64), bundleSha256: 'b'.repeat(64) }
const PRINT = leanFingerprint(LEAN)

function deps(over: Partial<Deps> = {}) {
  const calls = { starts: [] as unknown[], execs: [] as Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }>, logs: [] as string[], probes: [] as Array<{ node: string; path: string; env: NodeJS.ProcessEnv }> }
  const given: Deps = {
    env: { HOME: '/home/someone' },
    leanOff: () => false,
    exists: () => true,
    read: () => Buffer.from('cli.js'),
    write: () => '/data/lean/harnessd-aaaa.mjs',
    probe: (node, path, env) => { calls.probes.push({ node, path, env }); return { ok: true, ended: 'exit 0' } },
    execve: (file, args, env) => { calls.execs.push({ file, args, env }) },
    start: (start) => { calls.starts.push(start) },
    log: (line) => { calls.logs.push(line) },
    ...over,
  }
  return { given, calls }
}

describe('a master started on cli.js', () => {
  beforeEach(() => { leanBundle.read.mockReset().mockReturnValue(LEAN) })

  it('re-executes, same pid, on the lean bundle cli.js carries, once that bundle answers its probe', () => {
    const { given, calls } = deps()
    startMasterFromBundle('/cli/cli.js', given)
    const handed = { HOME: '/home/someone', [BUNDLE_ENV]: '/cli/cli.js', [BUNDLE_SHA256_ENV]: 'b'.repeat(64), [LEAN_FINGERPRINT_ENV]: PRINT }
    expect(calls.probes).toEqual([{ node: process.execPath, path: '/data/lean/harnessd-aaaa.mjs', env: handed }])
    expect(calls.execs).toEqual([{ file: process.execPath, args: [process.execPath, ...process.execArgv, '/data/lean/harnessd-aaaa.mjs', '__harnessd'], env: handed }])
    expect(calls.starts).toEqual([])
    expect(calls.logs).toEqual([])
  })

  it('re-executes through the node it is given — the managed one, named harnessd — and checks it is there first', () => {
    const named = '/rt/node-v1/libexec/harnessd/harnessd'
    const { given, calls } = deps({ node: () => named })
    startMasterFromBundle('/cli/cli.js', given)
    expect(calls.execs.map(({ file, args }) => [file, args[0]])).toEqual([[named, named]])
    const gone = deps({ node: () => named, exists: (path) => path !== named })
    startMasterFromBundle('/cli/cli.js', gone.given)
    expect(gone.calls.execs).toEqual([])
    expect(gone.calls.logs).toEqual(['[harnessd] the Node is not there to re-execute on: the master, the core and the services run from cli.js'])
  })

  it('probes and execs on the managed Node 24 while this process runs on an older one, and stays on its own otherwise', () => {
    // The suite's own runtime folder (vitest.setup.ts). A name link is all the exec needs of the binary: an empty file.
    const runtime = env.ADAPTER_RUNTIME_DIR
    const v22 = join(runtime, 'node-v22.23.2-test', 'bin', 'node')
    const v24 = join(runtime, 'node-v24.22.2-test', 'bin', 'node')
    try {
      for (const node of [v22, v24]) { mkdirSync(dirname(node), { recursive: true }); writeFileSync(node, '', { mode: 0o755 }) }
      writeFileSync(join(runtime, 'current-node'), `${v24}\n`)
      const link = join(runtime, 'node-v24.22.2-test', 'libexec', 'harnessd', 'harnessd')
      const moving = deps({ node: processBundleDeps().node })
      startMasterFromBundle('/cli/cli.js', moving.given)
      expect(moving.calls.probes.map(({ node }) => node)).toEqual([link])
      expect(moving.calls.execs.map(({ file, args }) => [file, args[0]])).toEqual([[link, link]])
      // A Node that cannot re-execute runs the master itself: the probe is of the Node it runs on.
      const kept = deps({ node: processBundleDeps().node, execve: null })
      startMasterFromBundle('/cli/cli.js', kept.given)
      expect(kept.calls.probes.map(({ node }) => node)).toEqual([process.execPath])
      // The managed Node below the minimum (a rollback put it back, or there is no Node 24 for this computer): this one.
      writeFileSync(join(runtime, 'current-node'), `${v22}\n`)
      const staying = deps({ node: processBundleDeps().node })
      startMasterFromBundle('/cli/cli.js', staying.given)
      expect(staying.calls.probes.map(({ node }) => node)).toEqual([process.execPath])
      expect(staying.calls.execs.map(({ file }) => file)).toEqual([process.execPath])
    } finally {
      for (const path of [join(runtime, 'current-node'), dirname(dirname(v22)), dirname(dirname(v24))]) rmSync(path, { recursive: true, force: true })
    }
  })

  it('goes back to the Node it runs on when the lean bundle does not answer on Node 24, and execs there', () => {
    const next = '/rt/node-v24.22.2-test/libexec/harnessd/harnessd'
    const own = '/rt/node-v22.23.2-test/libexec/harnessd/harnessd'
    const back: boolean[] = []
    const probed: string[] = []
    const { given, calls } = deps({
      node: () => next,
      nodeBack: (failed) => { back.push(failed); return own },
      probe: (node) => { probed.push(node); return node === next ? { ok: false, ended: 'exit 1' } : { ok: true, ended: 'exit 0' } },
    })
    startMasterFromBundle('/cli/cli.js', given)
    expect(probed).toEqual([next, own])
    expect(back).toEqual([true])
    expect(calls.execs.map(({ file }) => file)).toEqual([own])
    expect(calls.logs).toEqual(['[harnessd] the lean bundle did not answer its probe on the new Node (exit 1): the master stays on the Node it runs on'])
  })

  it('puts current-node back whenever the master stays on the Node it runs on: the next start must not go to 24 unjudged', () => {
    for (const over of [{ leanOff: () => true }, { env: { HARNESSD_LEAN: 'off' } }, { execve: null }, { exists: (path: string) => path !== '/data/lean/harnessd-aaaa.mjs' }] as Array<Partial<Deps>>) {
      const back: boolean[] = []
      const { given } = deps({ node: () => '/rt/node-v24.22.2-test/libexec/harnessd/harnessd', nodeBack: (failed) => { back.push(failed); return null }, ...over })
      startMasterFromBundle('/cli/cli.js', given)
      expect(back).toEqual([false])
    }
    // Windows: harness-launch.exe started this master on what current-node names.
    const back: boolean[] = []
    startMasterFromBundle('/cli/cli.js', deps({ platform: 'win32', nodeBack: (failed) => { back.push(failed); return null } }).given)
    expect(back).toEqual([])
  })

  it('puts current-node back on the Node this process runs on, and records why: the Node failed, or this master cannot switch', () => {
    // The suite's own runtime folder (vitest.setup.ts); the master runs on a name link of its managed Node 22.
    const runtime = env.ADAPTER_RUNTIME_DIR
    const v22 = join(runtime, 'node-v22.23.2-test', 'bin', 'node')
    const v24 = join(runtime, 'node-v24.22.2-test', 'bin', 'node')
    const execPath = process.execPath
    try {
      for (const node of [v22, v24]) { mkdirSync(dirname(node), { recursive: true }); writeFileSync(node, '', { mode: 0o755 }) }
      mkdirSync(env.ADAPTER_CLI_DIR, { recursive: true })
      process.execPath = join(runtime, 'node-v22.23.2-test', 'libexec', 'harnessd', 'harnessd')
      const link = process.execPath
      writeFileSync(join(runtime, 'current-node'), `${v24}\n`)
      expect(processBundleDeps().nodeBack!(true)).toBe(link)
      expect(readFileSync(join(runtime, 'current-node'), 'utf8')).toBe(`${v22}\n`)
      expect({ reason: nodeMigration(env.ADAPTER_CLI_DIR), failed: failedNode(env.ADAPTER_CLI_DIR) }).toEqual({ reason: 'does-not-run', failed: v24 })
      // Already on this one: nothing to put back.
      expect(processBundleDeps().nodeBack!(true)).toBeNull()
      // A master that cannot switch (lean off, no exec) blames no Node: the updater may move to it again.
      rmSync(join(env.ADAPTER_CLI_DIR, NODE_MIGRATION_FILE), { force: true })
      writeFileSync(join(runtime, 'current-node'), `${v24}\n`)
      expect(processBundleDeps().nodeBack!(false)).toBe(link)
      expect(readFileSync(join(runtime, 'current-node'), 'utf8')).toBe(`${v22}\n`)
      expect({ reason: nodeMigration(env.ADAPTER_CLI_DIR), failed: failedNode(env.ADAPTER_CLI_DIR) }).toEqual({ reason: 'cannot-switch', failed: null })
    } finally {
      process.execPath = execPath
      for (const path of [join(runtime, 'current-node'), join(env.ADAPTER_CLI_DIR, NODE_MIGRATION_FILE), dirname(dirname(v22)), dirname(dirname(v24))]) rmSync(path, { recursive: true, force: true })
    }
  })

  it('runs from cli.js, with the services still from the lean bundle, where this Node cannot re-execute', () => {
    const { given, calls } = deps({ execve: null })
    startMasterFromBundle('/cli/cli.js', given)
    expect(calls.starts).toEqual([{ scriptPath: '/cli/cli.js', serviceScriptPath: '/data/lean/harnessd-aaaa.mjs', leanFingerprint: PRINT }])
    expect(calls.logs).toEqual(['[harnessd] this Node cannot re-execute the master: it runs from cli.js, the core and the services from the lean bundle'])
    const failing = deps({ execve: () => { throw new Error('E2BIG') } })
    startMasterFromBundle('/cli/cli.js', failing.given)
    expect(failing.calls.starts).toEqual([{ scriptPath: '/cli/cli.js', serviceScriptPath: '/data/lean/harnessd-aaaa.mjs', leanFingerprint: PRINT }])
    expect(failing.calls.logs).toEqual(['[harnessd] the master could not re-execute on the lean bundle (Error): it runs from cli.js, the core and the services from the lean bundle'])
    const thrown = deps({ execve: () => { throw 'refused' } })
    startMasterFromBundle('/cli/cli.js', thrown.given)
    expect(thrown.calls.logs[0]).toContain('(string)')
  })

  it('never execs onto a node binary or a lean bundle that is not there: that exec could not be caught', () => {
    // On Node 22.23 an exec of a missing node binary aborts the master (exit 134) and one onto a missing
    // script ends it in the new image (MODULE_NOT_FOUND): neither reaches the catch.
    for (const [gone, said] of [[process.execPath, 'the Node'], ['/data/lean/harnessd-aaaa.mjs', 'the lean bundle']]) {
      const { given, calls } = deps({ exists: (path) => path !== gone })
      startMasterFromBundle('/cli/cli.js', given)
      expect(calls.execs).toEqual([])
      expect(calls.starts).toEqual([{ scriptPath: '/cli/cli.js' }])
      expect(calls.logs).toEqual([`[harnessd] ${said} is not there to re-execute on: the master, the core and the services run from cli.js`])
    }
  })

  it('runs everything from cli.js while the lean-off file is in the data folder: a switch a launchd or systemd master sees', () => {
    const { given, calls } = deps({ leanOff: () => true })
    startMasterFromBundle('/cli/cli.js', given)
    expect(calls.starts).toEqual([{ scriptPath: '/cli/cli.js' }])
    expect(calls.probes).toEqual([])
    expect(calls.logs).toEqual(['[harnessd] lean-off is there: the master, the core and the services run from cli.js'])
  })

  it('runs everything from cli.js when the lean bundle is not there to use, and says why', () => {
    const cases: Array<[Partial<Deps>, string]> = [
      [{ probe: () => ({ ok: false, ended: 'exit 1 · stderr 230 B' }) },
        '[harnessd] the lean bundle did not answer its probe (exit 1 · stderr 230 B): the master, the core and the services run from cli.js'],
      [{ write: () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }) } },
        '[harnessd] the lean bundle could not be written out (ENOSPC): the master, the core and the services run from cli.js'],
      [{ read: () => { throw 'EACCES' } }, 'could not be written out (string)'],
    ]
    for (const [over, said] of cases) {
      const { given, calls } = deps(over)
      startMasterFromBundle('/cli/cli.js', given)
      expect(calls.starts).toEqual([{ scriptPath: '/cli/cli.js' }])
      expect(calls.execs).toEqual([])
      expect(calls.logs[0]).toContain(said)
    }
    leanBundle.read.mockReturnValue(null)
    const none = deps()
    startMasterFromBundle('/cli/cli.js', none.given)
    expect(none.calls.starts).toEqual([{ scriptPath: '/cli/cli.js' }])
    expect(none.calls.logs).toEqual(['[harnessd] no lean bundle in cli.js: the master, the core and the services run from it'])
  })

  it('never names a path on its lines, whichever way it starts', () => {
    // Each path names the folders it was installed in, under the person's home, and Export logs sends the log off the machine.
    const lean = '/sentinel/data/lean/harnessd-aaaa.mjs'
    const ways: Array<Partial<Deps>> = [
      { leanOff: () => true },
      { probe: () => ({ ok: false, ended: 'exit 1' }) },
      { execve: null },
      { exists: () => false },
      { exists: (path) => path !== lean },
      { execve: () => { throw new Error('/sentinel/node: E2BIG') } },
    ]
    const lines: string[] = []
    for (const way of ways) {
      const { given, calls } = deps({ write: () => lean, node: () => '/sentinel/node', nodeBack: () => '/sentinel/own', ...way })
      startMasterFromBundle('/sentinel/cli/cli.js', given)
      lines.push(...calls.logs)
    }
    leanBundle.read.mockReturnValue(null)
    const none = deps()
    startMasterFromBundle('/sentinel/cli/cli.js', none.given)
    lines.push(...none.calls.logs)
    // One line each, and two where the bundle did not answer on the new Node and then on its own.
    expect(lines).toHaveLength(8)
    expect(lines.join('\n')).not.toContain('sentinel')
  })

  it('runs everything from cli.js, quietly, with HARNESSD_LEAN=off', () => {
    const { given, calls } = deps({ env: { HARNESSD_LEAN: 'off' } })
    startMasterFromBundle('/cli/cli.js', given)
    expect(calls.starts).toEqual([{ scriptPath: '/cli/cli.js' }])
    expect(calls.logs).toEqual([])
    expect(calls.probes).toEqual([])
  })

  it('acts on this process by default', () => {
    const real = processBundleDeps()
    expect(real.env).toBe(process.env)
    expect(real.leanOff()).toBe(false)
    expect(real.exists(process.execPath)).toBe(true)
    expect(real.start).toBe(startMaster)
    expect(real.platform).toBe(process.platform)
    expect(real.read(__filename).length).toBeGreaterThan(0)
    // The data folder is a test's own (vitest.setup.ts).
    const written = real.write(LEAN)
    expect(written.startsWith(LEAN_DIR)).toBe(true)
    expect(real.probe(process.execPath, written, process.env).ok).toBe(false)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    real.log('[harnessd] a line')
    expect(log.mock.calls[0][0]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[harnessd\] a line$/)
    log.mockRestore()
  })
})

describe('the master on Windows', () => {
  beforeEach(() => { leanBundle.read.mockReset().mockReturnValue(LEAN) })

  it('runs from cli.js alone: the lean bundle relies on hard links, which Windows does not give it', () => {
    const { given, calls } = deps({ platform: 'win32' })
    startMasterFromBundle('C:\\h\\cli\\0.5.0\\cli.js', given)
    expect(calls.starts).toEqual([{ scriptPath: 'C:\\h\\cli\\0.5.0\\cli.js' }])
    expect(calls.probes).toEqual([])
    expect(calls.execs).toEqual([])
  })

  const windowsDeps = (over: Partial<WindowsMasterDeps> = {}) => {
    const seen = { launches: [] as unknown[][], redirected: [] as number[], fatal: [] as number[] }
    // Posix paths: the test runs on macOS, and the path module there splits on `/` (the Windows comparison
    // itself, `isInstalledCopy`, reads either separator).
    const given: WindowsMasterDeps = {
      cliDir: '/h/cli',
      currentCli: () => ({ cliJs: '/h/cli/0.5.1/cli.js' }),
      exists: () => true,
      openLog: () => 42,
      redirect: (fd) => { seen.redirected.push(fd) },
      isTTY: false,
      launch: async (...args) => { seen.launches.push(args); return { ok: false, detail: 'exit 3' } },
      lock: async () => () => {},
      readPid: () => null, alive: () => false,
      fatal: (fd) => { seen.fatal.push(fd) },
      ...over,
    }
    return { given, seen }
  }

  it('stops by message, starts its children from cli\\current, writes the daemon log itself and hands over through the launcher', async () => {
    const { given, seen } = windowsDeps()
    const config = windowsMaster('/h/cli/0.5.0/cli.js', given)
    expect(config.stopByMessage).toBe(true)
    expect(config.output).toBe(42)
    expect(seen.redirected).toEqual([42])
    // An error that ends the master is written there too: harness-launch.exe gave it no stderr to print it on.
    expect(seen.fatal).toEqual([42])
    expect(config.currentScript!()).toBe('/h/cli/0.5.1/cli.js')
    await expect(config.handOver!.launch({ A: '1' })).resolves.toBe('exit 3')
    // Bounded well inside the 45 s a `harness stop` waits on the spawn lock: a stop during a handover waits on it.
    expect(seen.launches).toEqual([[join('/h', 'bin', 'harness-launch.exe'), '/h', ['__harnessd'], { A: '1' }, undefined, HANDOVER_LAUNCH_TIMEOUT_MS]])
    expect(seen.launches[0]).toHaveLength(6)
    expect(HANDOVER_LAUNCH_TIMEOUT_MS).toBe(10_000)
    const ok = windowsDeps({ launch: async () => ({ ok: true }) })
    await expect(windowsMaster('/h/cli/0.5.0/cli.js', ok.given).handOver!.launch({})).resolves.toBeNull()
    expect(config.handOver!.token()).toMatch(/^[0-9a-f]{32}$/)
    // Fresh for every handover.
    expect(config.handOver!.token()).not.toBe(config.handOver!.token())
  })

  it('hands the handover its lock, its pid file reader, its liveness and its pause as given', async () => {
    const release = () => {}
    const { given } = windowsDeps({ lock: async () => release, readPid: () => 7, alive: (pid) => pid === 7 })
    const handOver = windowsMaster('/h/cli/0.5.0/cli.js', given).handOver!
    await expect(handOver.lock()).resolves.toBe(release)
    expect(handOver.readPid()).toBe(7)
    expect([handOver.alive(7), handOver.alive(8)]).toEqual([true, false])
    vi.useFakeTimers()
    try {
      let done = false
      void handOver.sleep(250).then(() => { done = true })
      await vi.advanceTimersByTimeAsync(249)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(done).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('keeps a checkout\'s build, has no launcher to hand over through, and writes nothing for a terminal', () => {
    const dev = windowsMaster('/work/oh/cli/dist/cli.js', windowsDeps().given)
    expect(dev.currentScript).toBeUndefined()
    expect(dev.handOver).toBeUndefined()
    expect(windowsMaster('/h/cli/0.5.0/cli.js', windowsDeps({ exists: () => false }).given).handOver).toBeUndefined()
    const terminal = windowsDeps({ isTTY: true })
    expect(windowsMaster('/h/cli/0.5.0/cli.js', terminal.given).output).toBeUndefined()
    expect(terminal.seen.redirected).toEqual([])
    expect(terminal.seen.fatal).toEqual([])
    expect(windowsMaster('/h/cli/0.5.0/cli.js', windowsDeps({ currentCli: () => null }).given).currentScript!()).toBeNull()
  })

  it('runs without a log when the log cannot be opened, rather than end with no trace', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const lost = windowsDeps({ openLog: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) } })
      const config = windowsMaster('/h/cli/0.5.0/cli.js', lost.given)
      expect(config.output).toBeUndefined()
      expect(config).not.toHaveProperty('output')
      expect(config.stopByMessage).toBe(true)
      expect(lost.seen.redirected).toEqual([])
      expect(lost.seen.fatal).toEqual([])
      expect(error).toHaveBeenCalledWith(expect.stringContaining('could not open the daemon log (EACCES)'))
    } finally { error.mockRestore() }
  })

  it('is what startMaster runs on Windows, and nothing of it elsewhere', () => {
    runMaster.mockClear()
    startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => ({ stopByMessage: true }))
    expect(runMaster.mock.calls[0]![0]).toMatchObject({ stopByMessage: true, scriptPath: '/cli/cli.js' })
    startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'darwin', () => { throw new Error('never on macOS') })
    expect(runMaster.mock.calls[1]![0]).not.toHaveProperty('stopByMessage')
    // mac and Linux: the config is the one it always was, with none of the Windows fields.
    for (const platform of ['darwin', 'linux'] as const) {
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, platform, () => { throw new Error('never here') })
      const keys = Object.keys(runMaster.mock.calls[0]![0])
      for (const windowsOnly of ['currentScript', 'handOver', 'stopByMessage', 'output']) expect(keys).not.toContain(windowsOnly)
    }
  })

  it('redirects the console before the master says anything: its first line, too, reaches the daemon log', () => {
    const order: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation(() => { order.push('log') })
    // No Unix socket, as on Windows every time: masterEnv says the services run in the core's process.
    socket.none = true
    try {
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => { order.push('redirect'); return {} })
      expect(order).toEqual(['redirect', 'log'])
      // In the words for Windows: startMaster hands masterEnv its platform.
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/\[harnessd\] on Windows the services run in the core's process$/))
    } finally { log.mockRestore(); socket.none = false }
  })

  it('enters the home first, and says a failed entry once the Windows log is in place', () => {
    const order: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { if (line.includes('[start]')) order.push('said') })
    enterHome.mockImplementationOnce(() => { order.push('enterHome'); return '[start] sentinel line' })
    try {
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => { order.push('redirect'); return {} })
      expect(order).toEqual(['enterHome', 'redirect', 'said'])
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/ \[start\] sentinel line$/))
    } finally { log.mockRestore() }
  })

  // Elsewhere config/loadEnv.ts said it as this process started, on an output that is the log (#6416).
  it('says in the log that a start left out an added account\'s folder', () => {
    const order: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { if (line.includes('[env]')) order.push(line.slice(line.indexOf('[env]'))) })
    accountFolders.line = '[env] sentinel line'
    try {
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => { order.push('redirect'); return {} })
      expect(order).toEqual(['redirect', '[env] sentinel line'])
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'linux')
      expect(order).toHaveLength(2)
    } finally { log.mockRestore(); accountFolders.line = null }
  })

  describe('as this process runs it', () => {
    let dir: string
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'windows-master-')) })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    it('writes every console line to the log it opened, and a failed write never throws', () => {
      const real = processWindowsMasterDeps()
      expect(real.cliDir).toBe(env.ADAPTER_CLI_DIR)
      expect(real.isTTY).toBe(!!process.stdout.isTTY)
      expect(real.launch).toBe(launchDetached)
      expect(real.exists(process.execPath)).toBe(true)
      expect(real.currentCli(dir)).toBeNull()
      const opened = real.openLog()
      closeSync(opened)
      expect(existsSync(DAEMON_LOG_FILE)).toBe(true)
      const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error }
      try {
        const file = join(dir, 'harness.log')
        const fd = openSync(file, 'a')
        real.redirect(fd)
        console.log('one %s', 'line')
        console.info('two')
        console.warn('three', 3)
        console.error(new Error('four').message)
        closeSync(fd)
        expect(readFileSync(file, 'utf8')).toBe('one line\ntwo\nthree 3\nfour\n')
        // The fd is closed now: the line is lost, the master goes on.
        expect(() => console.log('lost')).not.toThrow()
        expect(() => console.error('lost')).not.toThrow()
      } finally { Object.assign(console, saved) }
    })

    it('opens the daemon log on a first start, before anything has made the data folder', () => {
      // A fresh install started with `harness start -f`: nothing made the data folder before the master opens its log.
      rmSync(env.ADAPTER_DATA_DIR, { recursive: true, force: true })
      try {
        const opened = processWindowsMasterDeps().openLog()
        writeSync(opened, 'first line\n')
        closeSync(opened)
        expect(readFileSync(DAEMON_LOG_FILE, 'utf8')).toBe('first line\n')
      } finally { mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true }) }
    })

    it('writes an error that ends the master to the log it opened, in the line every process of the daemon writes', () => {
      exitOnFatal.mockClear()
      processWindowsMasterDeps().fatal(42)
      // To the log: harness-launch.exe gave the master no stderr.
      expect(exitOnFatal.mock.calls).toEqual([['[harnessd] the master', 42]])
    })

    it('takes the spawn lock as a handoff, waiting 5 s at most, and reads busy for any failure', async () => {
      const real = processWindowsMasterDeps()
      const release = () => {}
      spawnLock.acquire.mockReset().mockResolvedValueOnce(release).mockRejectedValueOnce(new Error('busy'))
      await expect(real.lock()).resolves.toBe(release)
      expect(spawnLock.acquire).toHaveBeenCalledWith('handoff', { waitMs: HANDOVER_LOCK_WAIT_MS })
      expect(HANDOVER_LOCK_WAIT_MS).toBe(5_000)
      await expect(real.lock()).resolves.toBeNull()
      // The pid file and liveness as a handover reads them (below), on this process's files.
      mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true })
      writeFileSync(PID_FILE, `${process.pid}\n`)
      try { expect(real.readPid()).toBe(process.pid) } finally { rmSync(PID_FILE, { force: true }) }
      expect(real.readPid()).toBeNull()
      expect(real.alive(process.pid)).toBe(true)
    })

    it('reads the pid file for a handover: null when it names no pid, a throw when it cannot be read', () => {
      const file = join(dir, 'adapter.pid')
      expect(readHandoverPid(file)).toBeNull()
      writeFileSync(file, '1234\n')
      expect(readHandoverPid(file)).toBe(1234)
      for (const text of ['', 'pid', '0', '-5', '12x']) {
        writeFileSync(file, text)
        expect(readHandoverPid(file)).toBeNull()
      }
      // A folder where the file should be: not readable, which a handover must not take for "no master".
      rmSync(file)
      mkdirSync(file)
      expect(() => readHandoverPid(file)).toThrow()
      const fail = Object.assign(new Error('busy'), { code: 'EBUSY' })
      expect(() => readHandoverPid(file, () => { throw fail })).toThrow(fail)
    })

    it('reads a process as alive or ended only when it knows: anything else is a throw, never an end', () => {
      expect(handoverAlive(process.pid)).toBe(true)
      const fail = (code: string) => () => { throw Object.assign(new Error(code), { code }) }
      expect(handoverAlive(1234, fail('ESRCH'))).toBe(false)
      // Another account's: it runs.
      expect(handoverAlive(1234, fail('EPERM'))).toBe(true)
      expect(() => handoverAlive(1234, fail('EIO'))).toThrow('EIO')
      for (const pid of [0, -1, 1.5]) expect(handoverAlive(pid)).toBe(false)
    })
  })
})

describe('the probe of a lean bundle', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'lean-probe-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const script = (body: string): string => {
    const path = join(dir, `${Math.random().toString(36).slice(2)}.mjs`)
    writeFileSync(path, body)
    return path
  }

  it('passes when it answers as a master would, and says how it ended otherwise', () => {
    expect(probeLean(process.execPath, script(`if (process.argv[2] === '__harnessd-probe' && process.env.HANDED === 'yes') console.log(${JSON.stringify(PROBE_ANSWER)})`), { ...process.env, HANDED: 'yes' }))
      .toEqual({ ok: true, ended: 'exit 0' })
    expect(probeLean(process.execPath, script(`console.log('something else')`), process.env)).toEqual({ ok: false, ended: 'exit 0' })
    expect(probeLean(process.execPath, script(''), process.env)).toEqual({ ok: false, ended: 'exit 0' })
    expect(probeLean(process.execPath, script(`process.kill(process.pid, 'SIGKILL')`), process.env)).toEqual({ ok: false, ended: 'signal SIGKILL' })
    // No answer in time: the spawn's own error, by its code.
    expect(probeLean(process.execPath, script('setInterval(() => {}, 1000)'), process.env, 200)).toEqual({ ok: false, ended: 'ETIMEDOUT' })
  })

  it('a probe says how it ended, never what it printed', () => {
    // A bundle's stderr can quote the person's files: its size alone, 15 bytes for 'boom /sentinel\n'.
    expect(probeLean(process.execPath, script(`console.error('boom /sentinel'); process.exit(3)`), process.env)).toEqual({ ok: false, ended: 'exit 3 · stderr 15 B' })
    // A Node that cannot be started: the spawn error's code, not its message, which names the Node's path.
    expect(probeLean(join(dir, 'sentinel-node'), script(''), process.env)).toEqual({ ok: false, ended: 'ENOENT' })
  })
})

describe('starting the master', () => {
  it('runs it on the paths it is given, with the daemon\'s files and update backups', () => {
    runMaster.mockClear()
    expect(startMaster({ scriptPath: '/cli/cli.js', serviceScriptPath: '/lean.mjs', bundleFingerprint: 'f' })).toBe('supervisor')
    const config = runMaster.mock.calls[0][0] as Record<string, unknown> & { restoreUpdate(): void; confirmUpdate(): void }
    expect(config).toMatchObject({ scriptPath: '/cli/cli.js', serviceScriptPath: '/lean.mjs', bundleFingerprint: 'f', nodePath: process.execPath })
    expect(String(config.reexecMarkerFile)).toMatch(/harnessd-reexec\.json$/)
    // Not the installed copy: no updater. The installed one runs it.
    expect(config.updater).toBe(false)
    // And follows no Node: a checkout's master never changes the real installation's launcher or service.
    expect(config.coreUp).toBeUndefined()
    runMaster.mockClear()
    startMaster({ scriptPath: join(env.ADAPTER_CLI_DIR, 'cli.js') })
    expect((runMaster.mock.calls[0][0] as { updater: boolean }).updater).toBe(true)
    // The installed copy's master points the launcher and the service definition at the Node its core came up on
    // (lib/nodeReferences.ts), each time one does: the core did, and loaded the platform's code for it.
    // At the Node the master names, which is the one that core runs on: after a rollback it is not the master's own.
    nodeReferences.refresh.mockClear()
    ;(runMaster.mock.calls[0][0] as { coreUp(node: string): void }).coreUp('/runtime/node-v24/bin/node')
    ;(runMaster.mock.calls[0][0] as { coreUp(node: string): void }).coreUp('/runtime/node-v22/bin/node')
    expect(nodeReferences.refresh.mock.calls.map(([, reference, node]) => [reference, node])).toEqual([[undefined, '/runtime/node-v24/bin/node'], [undefined, '/runtime/node-v22/bin/node']])
    const said = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      ;(nodeReferences.refresh.mock.calls[0]![0] as (line: string) => void)('  ✓ repointed /bin/harness at /runtime/node')
      expect(said.mock.calls[0]![0]).toMatch(/ \[node-runtime\] ✓ repointed \/bin\/harness at \/runtime\/node$/)
    } finally { said.mockRestore() }
    expect(LEAN_DIR).toMatch(/[\\/]lean$/)
    expect(LEAN_OFF_FILE).toMatch(/[\\/]lean-off$/)
  })

  it('the master on macOS and Linux stops on a fatal error with one line', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const order: string[] = []
      enterHome.mockImplementationOnce(() => { order.push('enterHome'); return null })
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, platform, () => ({}), () => { order.push('fatal') })
      // First, before anything that can throw: Node's own report of it is its message and stack, into the daemon's log.
      expect(order).toEqual(['fatal', 'enterHome'])
    }
    // Windows writes its own, once the log the master writes itself is open (windowsMaster).
    const fatal = vi.fn()
    startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => ({}), fatal)
    expect(fatal).not.toHaveBeenCalled()
    // By default to stderr, which launchd, systemd and `harness start` make the daemon's log.
    exitOnFatal.mockClear()
    startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'linux')
    expect(exitOnFatal.mock.calls).toEqual([['[harnessd] the master', 2]])
  })

  it('the pid file is written whole', () => {
    runMaster.mockClear()
    startMaster({ scriptPath: '/cli/cli.js' })
    const config = runMaster.mock.calls[0][0] as { pidFile: string; writePidFile(pid: number): void; readPidFile(): number | null }
    expect(config.pidFile).toBe(PID_FILE)
    mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true })
    try {
      expect(config.readPidFile()).toBeNull()
      config.writePidFile(4242)
      expect(readFileSync(PID_FILE, 'utf8')).toBe('4242\n')
      expect(config.readPidFile()).toBe(4242)
      // A write that fails leaves the earlier pid, never an empty or half-written file.
      io.failWrite = 'ENOSPC'
      expect(() => config.writePidFile(5151)).toThrow('ENOSPC')
      expect(readFileSync(PID_FILE, 'utf8')).toBe('4242\n')
      io.failWrite = undefined
      // A file that cannot be read names no pid: the master neither rewrites nor removes it on that.
      writeFileSync(PID_FILE, '42x')
      expect(config.readPidFile()).toBeNull()
    } finally {
      io.failWrite = undefined
      rmSync(PID_FILE, { force: true })
    }
  })

  it('on Windows, a failed update names the Node before in current-node, which the handover\'s launcher starts the next master on', () => {
    const runtime = env.ADAPTER_RUNTIME_DIR
    const cli = env.ADAPTER_CLI_DIR
    const v22 = join(runtime, 'node-v22.23.2-test', 'node.exe')
    const v24 = join(runtime, 'node-v24.22.2-test', 'node.exe')
    try {
      for (const node of [v22, v24]) { mkdirSync(dirname(node), { recursive: true }); writeFileSync(node, '', { mode: 0o755 }) }
      // What the updater left: Node 24 in current-node, and the update's note naming the Node the daemon ran on.
      writeFileSync(join(runtime, 'current-node'), `${v24}\r\n`)
      mkdirSync(cli, { recursive: true })
      writeFileSync(join(cli, 'update-pending.json'), JSON.stringify({ version: '9.9.9', sha256: 'a'.repeat(64), previousNode: v22 }))
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => ({}))
      const config = runMaster.mock.calls[0][0] as { restoreUpdate(): string | null }
      expect(config.restoreUpdate()).toBe(v22)
      expect(readFileSync(join(runtime, 'current-node'), 'utf8').trim()).toBe(v22)
      expect(existsSync(join(cli, 'update-pending.json'))).toBe(false)
    } finally {
      for (const path of [join(runtime, 'current-node'), join(cli, 'update-pending.json'), join(cli, 'update-rejected.json'), join(cli, 'node-migration.json'), dirname(v22), dirname(v24)]) {
        rmSync(path, { recursive: true, force: true })
      }
    }
  })

  it('on Windows, judges a terminal host on probation with the build: unjudged at start, rolled back, kept', () => {
    // The suite's own home (config/testIsolation.ts): the install root the CLI folder sits in.
    const root = dirname(env.ADAPTER_CLI_DIR)
    const ptyRoot = join(root, 'runtime', 'pty')
    try {
      mkdirSync(join(ptyRoot, '0.10.0'), { recursive: true })
      writeFileSync(join(ptyRoot, '0.10.0', 'harness-pty.exe'), 'old')
      writeFileSync(join(ptyRoot, 'current-pty'), '0.11.0')
      writeFileSync(join(ptyRoot, 'pty-pending.json'), JSON.stringify({ version: '0.11.0', previous: '0.10.0' }))
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => ({}))
      const config = runMaster.mock.calls[0][0] as { restoreUpdate(): void; confirmUpdate(): void; unjudgedUpdate(bundle: string | null): string | null }
      expect(config.unjudgedUpdate(null)).toBe('terminal host 0.11.0')
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      try { config.restoreUpdate() } finally { log.mockRestore() }
      expect(readFileSync(join(ptyRoot, 'current-pty'), 'utf8').trim()).toBe('0.10.0')
      expect(existsSync(join(ptyRoot, 'pty-pending.json'))).toBe(false)
      expect(JSON.parse(readFileSync(join(ptyRoot, 'pty-rejected.json'), 'utf8'))).toEqual(['0.11.0'])
      expect(config.unjudgedUpdate(null)).toBeNull()
      writeFileSync(join(ptyRoot, 'pty-pending.json'), JSON.stringify({ version: '0.12.0', previous: '0.10.0' }))
      config.confirmUpdate()
      expect(existsSync(join(ptyRoot, 'pty-pending.json'))).toBe(false)
      // A corrupt marker, which the poller waits on as on any: judged at the start, and the rollback clears it.
      writeFileSync(join(ptyRoot, 'pty-pending.json'), '{ not json')
      expect(config.unjudgedUpdate(null)).toBe('terminal host (unreadable marker)')
      const quiet = vi.spyOn(console, 'log').mockImplementation(() => {})
      try { config.restoreUpdate() } finally { quiet.mockRestore() }
      expect(existsSync(join(ptyRoot, 'pty-pending.json'))).toBe(false)
      expect(readFileSync(join(ptyRoot, 'current-pty'), 'utf8').trim()).toBe('0.10.0')
    } finally { rmSync(join(root, 'runtime', 'pty'), { recursive: true, force: true }) }
  })

  // The stand-in host is a shell script: what `harness-pty.exe version` prints, off Windows.
  it.skipIf(process.platform === 'win32')('on Windows, judges and keeps the terminal host under the spawn lock, and takes back at start a host it cannot speak', () => {
    const root = dirname(env.ADAPTER_CLI_DIR)
    const ptyRoot = join(root, 'runtime', 'pty')
    const events: string[] = []
    spawnLock.sync.mockImplementation((purpose: unknown) => { events.push(`lock ${String(purpose)}`); return () => { events.push('release') } })
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { events.push(String(line)) })
    try {
      mkdirSync(join(ptyRoot, '0.10.0'), { recursive: true })
      writeFileSync(join(ptyRoot, '0.10.0', 'harness-pty.exe'), 'old')
      // A paired host whose CLI build never went in: it says it speaks a protocol above this build's.
      mkdirSync(join(ptyRoot, '0.11.0'), { recursive: true })
      const host = join(ptyRoot, '0.11.0', 'harness-pty.exe')
      writeExecutable(host, `#!/bin/sh\necho '{"version":"0.11.0","protocol":${PTY_PROTOCOL + 1},"features":["seed"]}'\n`)
      writeFileSync(join(ptyRoot, 'current-pty'), '0.11.0')
      writeFileSync(join(ptyRoot, 'pty-pending.json'), JSON.stringify({ version: '0.11.0', previous: '0.10.0' }))
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, () => {}, 'win32', () => ({}))
      const config = runMaster.mock.calls[0][0] as { restoreUpdate(): void; confirmUpdate(): void; unjudgedUpdate(bundle: string | null): string | null }
      expect(config.unjudgedUpdate(null)).toBeNull()
      expect(readFileSync(join(ptyRoot, 'current-pty'), 'utf8').trim()).toBe('0.10.0')
      expect(existsSync(join(ptyRoot, 'pty-pending.json'))).toBe(false)
      expect(events.filter((e) => e.startsWith('lock') || e === 'release')).toEqual(['lock update', 'release'])
      expect(events.some((e) => e.includes(`speaks protocol ${PTY_PROTOCOL + 1}, which this build does not — taking it back out rather than judging it`))).toBe(true)
      // A rollback and a keep: each under the lock.
      events.length = 0
      writeFileSync(join(ptyRoot, 'pty-pending.json'), JSON.stringify({ version: '0.12.0', previous: '0.10.0' }))
      config.restoreUpdate()
      writeFileSync(join(ptyRoot, 'pty-pending.json'), JSON.stringify({ version: '0.12.0', previous: '0.10.0' }))
      config.confirmUpdate()
      expect(events.filter((e) => e.startsWith('lock') || e === 'release')).toEqual(['lock update', 'release', 'lock update', 'release'])
    } finally {
      log.mockRestore()
      spawnLock.sync.mockReset()
      spawnLock.sync.mockImplementation(() => () => {})
      rmSync(join(root, 'runtime', 'pty'), { recursive: true, force: true })
    }
  })

  it('keeps the services in the core when the core will have no local socket for them to reach it by', () => {
    const given = { HOME: '/home/someone' }
    const logs: string[] = []
    // A socket: the master runs on its environment as it is, the services in their own processes.
    expect(masterEnv(given, '/data/daemon-18473.sock', (line) => logs.push(line))).toBe(given)
    // None (a data folder too deep for one): every service in the core's process, and the log says why.
    for (const platform of ['darwin', 'linux'] as const) {
      logs.length = 0
      expect(masterEnv(given, null, (line) => logs.push(line), platform)).toEqual({ HOME: '/home/someone', HARNESSD_SERVICES: 'none' })
      expect(given).toEqual({ HOME: '/home/someone' })
      expect(logs).toEqual([expect.stringMatching(/\[harnessd\] this data folder is too deep for the daemon's local socket — the services run in the core's process$/)])
    }
    // Windows has no socket for them at all: the same, said as it is there, with no word of a socket or a depth.
    logs.length = 0
    expect(masterEnv(given, null, (line) => logs.push(line), 'win32')).toEqual({ HOME: '/home/someone', HARNESSD_SERVICES: 'none' })
    expect(logs).toEqual([expect.stringMatching(/ \[harnessd\] on Windows the services run in the core's process$/)])
    expect(logs[0]).not.toMatch(/socket|deep/)
    // Already none: nothing to change or say.
    const none = { HARNESSD_SERVICES: 'none' }
    expect(masterEnv(none, null, (line) => logs.push(line))).toBe(none)
    expect(logs).toHaveLength(1)
    // Its own log line goes to the master's console, which is the daemon's log.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      masterEnv({}, null)
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/the services run in the core's process$/))
    } finally { log.mockRestore() }
    // startMaster hands runMaster an environment: this one's, or this one's with the services kept in.
    runMaster.mockClear()
    startMaster({ scriptPath: '/cli/cli.js' })
    expect((runMaster.mock.calls[0][0] as { env: NodeJS.ProcessEnv }).env).toMatchObject({ PATH: process.env.PATH })
  })

  it('gives up its claim on the lean bundle as it exits cleanly', () => {
    const folder = mkdtempSync(join(tmpdir(), 'lean-claim-'))
    try {
      const claim = join(folder, `.claim-${process.pid}`)
      writeFileSync(claim, '')
      const exits: number[] = []
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js', serviceScriptPath: join(folder, LEAN_ENTRY) }, (code) => exits.push(code))
      const config = runMaster.mock.calls[0][0] as { exit(code: number): void }
      config.exit(0)
      expect(exits).toEqual([0])
      expect(existsSync(claim)).toBe(false)
      // Without a lean bundle there is no claim to give up.
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' }, (code) => exits.push(code))
      ;(runMaster.mock.calls[0][0] as { exit(code: number): void }).exit(3)
      expect(exits).toEqual([0, 3])
      const processExit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
      runMaster.mockClear()
      startMaster({ scriptPath: '/cli/cli.js' })
      ;(runMaster.mock.calls[0][0] as { exit(code: number): void }).exit(4)
      expect(processExit).toHaveBeenCalledWith(4)
      processExit.mockRestore()
    } finally { rmSync(folder, { recursive: true, force: true }) }
  })

  it('runs in the foreground as launchd runs it: a bundle as one, the sources as cli.ts runs them', () => {
    const calls: unknown[] = []
    const start = { fromBundle: (bundle: string) => { calls.push(['bundle', bundle]) }, fromSources: (given: unknown) => { calls.push(['sources', given]) } }
    startMasterInForeground('/cli/cli.js', start)
    startMasterInForeground('/checkout/cli/src/cli.ts', start)
    expect(calls).toEqual([['bundle', '/cli/cli.js'], ['sources', { scriptPath: '/checkout/cli/src/cli.ts' }]])
    // By default, the two ways a master starts: from the bundle (entry.ts's `__harnessd`), or as cli.ts runs it.
    runMaster.mockClear()
    startMasterInForeground('/checkout/cli/src/cli.ts')
    expect(runMaster.mock.calls[0][0]).toMatchObject({ scriptPath: '/checkout/cli/src/cli.ts' })
  })

  it('answers the probe a re-executing master asks', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(probeThisMaster()).toBe(0)
    expect(String(log.mock.calls[0][0])).toContain(PROBE_ANSWER)
    log.mockRestore()
  })
})
