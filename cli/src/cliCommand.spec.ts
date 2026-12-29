import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it } from 'vitest'
import { listenLocalSocket, localSocketPath } from './lib/localSocket.js'
import { PTY_PROTOCOL } from './lib/ptyHost/protocol.js'
import { fakePlatform } from './testing/fakePlatform.js'
import { alive, SpawnedRuns } from './testing/spawnedRuns.js'

const CLI_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI_SOURCE = join(CLI_ROOT, 'src', 'cli.ts')
const TSX = join(CLI_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const dirs: string[] = []
const children: ChildProcess[] = []
const servers: Server[] = []
/**
 * Every CLI run, each in a process group of its own, ended with everything it started at teardown and
 * at its deadline (testing/spawnedRuns.ts). Twelve `cli.ts start` runs of this file that never exited
 * were found nine hours later, one spinning a core: tsx runs the CLI in a child of its own, a dev-mode
 * start becomes the daemon, and nothing killed either when a test timed out. The daemon a run's pid
 * file names counts as the run's when the run wrote the file and that pid started in the run's time.
 */
const runs = new SpawnedRuns()
// A worker that exits with a run still going (a cancelled run) takes the run's group with it.
process.once('exit', () => runs.killAllSync())

afterEach(async () => {
  const { leftBehind, survivors } = await runs.endAll()
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  // The guard: a run that left a process behind fails the test that ran it, even though teardown has
  // ended it by now. Otherwise the next leak is found the way the last one was, hours later.
  if (survivors.length) throw new Error(`processes this test started would not die:\n${survivors.join('\n')}`)
  if (leftBehind.length) throw new Error(`a CLI run left processes behind:\n${leftBehind.join('\n')}`)
})

/** A throwaway HOME for one CLI run; every path the CLI writes is under it. */
function freshRoot(): string {
  // Keep the private socket below macOS's sockaddr_un path limit.
  const root = mkdtempSync('/tmp/hn-cli-command-')
  dirs.push(root)
  return root
}

function envFor(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  // A dev run narrows its own environment, which takes the test runner's mark that keeps the real `gh` from running
  // (lib/github.ts); the env file puts it back, as the product says such a variable goes
  // (docs/plans/2026-11-17-daemon-minimal-env-design.md).
  const envFile = join(root, 'test.env')
  writeFileSync(envFile, 'VITEST=true\n')
  return {
    ...process.env,
    HOME: root,
    HARNESS_AUTH_DIR: join(root, 'auth'),
    ADAPTER_DATA_DIR: join(root, 'data'),
    ADAPTER_CLI_DIR: join(root, 'cli'),
    ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id'),
    ADAPTER_UPDATE_DISABLE: 'true',
    // HOME does not isolate tmux's /tmp socket. Never discover or attach to the
    // developer's real panes during a CLI startup test.
    TERMINAL_BACKENDS: 'tmux',
    TMUX: '',
    TMUX_TMPDIR: root,
    DISABLE_GRID_INSTALL: 'true',
    DISABLE_HOOK_INSTALL: 'true',
    // Nothing listens on port 1. A `start` asks the daemon on PORT which account it serves and would
    // otherwise ask this machine's REAL daemon — and the backend is where a start that decided to
    // (re)start goes next, which must never be the production one.
    PORT: '1',
    BACKEND_WS_URL: 'http://127.0.0.1:1',
    HARNESS_ENV_FILE: envFile,
    ...extra,
  }
}

/**
 * How long one CLI run may take before it is ended as a hang. Every run here is the CLI itself under tsx:
 * node, then cli.ts and everything it imports, before the command runs. About 2 s on a quiet Mac; past the
 * old 15 s for `harness join` in a full unit run under load (12 busy loops, load 110), where it only prints
 * a refusal. A hang still ends, its group with it; only later.
 */
const CLI_RUN_MS = 45_000
/** A test that makes one such run: room for the run's own deadline and its teardown. */
const ONE_RUN_TEST_MS = CLI_RUN_MS + 15_000

/** `harness [args]` under a throwaway HOME, to the end. Never blocking this process: a test that also
 *  SERVES the CLI something (a manifest on the loopback) has to keep its own event loop free while the
 *  child asks for it. One that has not ended within CLI_RUN_MS is ended, everything it started with it,
 *  and comes back with `timedOut`. */
async function runAsync(root: string, args: string[], extra: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  const { status, stdout, stderr, timedOut } = await runs.complete(root, [TSX, CLI_SOURCE, ...args], {
    cwd: CLI_ROOT, env: envFor(root, extra), label: `harness ${args.join(' ')}`, ms: CLI_RUN_MS,
  })
  return { status, stdout, stderr, timedOut }
}

function run(...args: string[]) {
  return runAsync(freshRoot(), args, {})
}

/** A signed-in computer: `start` refuses without one, before it looks at anything else. */
function seedSession(root: string): void {
  mkdirSync(join(root, 'auth'), { recursive: true })
  writeFileSync(join(root, 'auth', 'session.json'), JSON.stringify({
    version: 1, accessToken: 'tok', refreshToken: 'refresh', expiresAt: Date.now() + 3_600_000,
    autonomousEnv: 'prod', computerId: 'a'.repeat(32), machineId: 'm_seeded', updatedAt: Date.now(),
  }))
}

/** A daemon that is up, as `start` sees one: a pid file naming a live process. A child that idles,
 *  never this process — a `start` that finds the daemon on another account stops it. */
function seedRunningDaemon(root: string): { pid: number; exited: Promise<void> } {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  children.push(child)
  mkdirSync(join(root, 'data'), { recursive: true })
  writeFileSync(join(root, 'data', 'adapter.pid'), `${child.pid}\n`)
  return { pid: child.pid ?? -1, exited: new Promise((resolve) => child.once('exit', () => resolve())) }
}

/** The daemon's status through this user's private socket, plus its occupied TCP control port. */
async function daemonStatusServer(root: string, machineId: string, extra: Record<string, unknown> = {}): Promise<number> {
  return serveDaemon(root, (_req, res) => {
    res.setHeader('content-type', 'application/json')
    // A daemon says its pid (and, under a master, the master's), as every release with the socket has:
    // start-up tells a live daemon from the core of a master that is gone by it (lib/localSocket.ts).
    res.end(JSON.stringify({ machineId, version: '0.0.0-test', sessions: [], pid: process.pid, corePid: process.pid, ...extra }))
  })
}

/** A daemon that answers every request with `{}` and records it, as `<method> <path>`. */
async function recordingDaemon(root: string): Promise<{ port: number; asked: string[] }> {
  const asked: string[] = []
  const port = await serveDaemon(root, (req, res) => {
    asked.push(`${req.method} ${req.url}`)
    res.setHeader('content-type', 'application/json')
    res.end('{}')
  })
  return { port, asked }
}

/** [handler] through this user's private socket, plus its occupied TCP control port. */
async function serveDaemon(root: string, handler: RequestListener): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const dir = join(root, 'data')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const privateServer = await listenLocalSocket(handler, localSocketPath(dir, port)!)
  servers.push(privateServer.server)
  return port
}

describe('CLI login/start command contract', () => {
  it('starts without a saved session, serving this computer only, and never opens SSO', async () => {
    // An account buys the OTHER machines; everything on this computer — discovery, terminals, hooks,
    // the cabled dial — is served by the daemon over the loopback and needs none. Refusing to start
    // without one put a browser sign-in in front of every local thing the product does on day one.
    //
    // Run in its own process group and killed as one: a dev-mode start becomes the daemon itself, and
    // tsx wraps it in a child of its own.
    const root = freshRoot()
    const started = runs.start(root, [TSX, CLI_SOURCE, 'start'], {
      cwd: CLI_ROOT,
      label: 'harness start (signed out)',
      env: envFor(root, {
        // The kernel reserves a free port atomically; a random choice can hit another test.
        PORT: '0',
        DISABLE_HOOK_INSTALL: 'true', CABLE_DISABLE: 'true', DISABLE_GRID_INSTALL: 'true',
        // Startup's sign-in contract does not need a runtime download or the developer's Grid.
        HARNESS_GRID_BIN: join(root, 'grid-unavailable'),
      }),
    })
    const said = () => started.stdout + started.stderr
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline && !/serving this computer only|Sign in to Harness in your browser/.test(said())) {
      await new Promise((r) => setTimeout(r, 100))
    }
    try {
      expect(said()).toContain('not signed in — serving this computer only')
      expect(said()).not.toContain('Sign in to Harness in your browser')
      expect(said()).not.toContain('dialing')   // no backend leg is attempted without a session
    } finally {
      // Running is what this start should be doing; ended here, it is not a leak.
      await runs.end(started)
    }
  }, 40_000)

  it('rejects the removed join command with the two-step migration', async () => {
    const result = await run('join')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('`harness join` has been removed.')
    expect(result.stderr).toContain('`harness login`, then `harness start`')
  }, ONE_RUN_TEST_MS)

  it('no longer has an analytics command (usage metering upload was removed)', async () => {
    const result = await run('analytics')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Unknown command: analytics')
  }, ONE_RUN_TEST_MS)

  it('version --json prints the version and the pty protocol', async () => {
    // What the updater's canary reads (lib/selfUpdate.ts `runCanary`): the host protocol a build needs is the
    // protocol rule's input, learned before the build is staged. `harness version` alone prints what it always did.
    const [json, plain] = await Promise.all([run('version', '--json'), run('version')])
    expect(json.status).toBe(0)
    expect(plain.status).toBe(0)
    expect(plain.stdout.trim()).toMatch(/^\S+$/)
    expect(JSON.parse(json.stdout)).toEqual({ version: plain.stdout.trim(), ptyProtocol: PTY_PROTOCOL })
  }, ONE_RUN_TEST_MS)

  // The daemon's log names this command for the Hermes entries a person adds by hand (kit/nativeHookYaml.ts), so the
  // help lists it.
  it('help lists harness hooks hermes in one line', async () => {
    const result = await run('help')

    expect(result.status).toBe(0)
    expect(result.stdout.split('\n').filter((line) => line.includes('harness hooks')))
      .toEqual(['  harness hooks hermes         the hook entries to add by hand to a Hermes config.yaml that has its own `hooks:`'])
  }, ONE_RUN_TEST_MS)

  it('returns a nonzero status for an unknown command', async () => {
    const result = await run('not-a-command')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Unknown command: not-a-command')
  }, ONE_RUN_TEST_MS)
})

describe('the processes this spec starts', () => {
  // The guard's own test: what teardown above relies on, shown on runs built to leak. Each uses a
  // SpawnedRuns of its own, so the leaks it makes on purpose are not this file's teardown's to report.
  const idle = `['-e', 'setInterval(() => {}, 1000)']`

  it('a run that exits leaving processes behind is caught, and teardown ends every one', async () => {
    const guard = new SpawnedRuns()
    const root = freshRoot()
    mkdirSync(join(root, 'data'), { recursive: true })
    // Two ways a run leaves a process: a child in its group, and a daemon in a session of its own that
    // only the pid file names. A child in a session of its own whose parent has gone is launchd's, and
    // nothing but its pid, parent and group is read of a process outside the run's tree (spawnedRuns.ts).
    const script = `
      const { spawn } = require('node:child_process')
      const kept = spawn(process.execPath, ${idle}, { stdio: 'ignore' })
      const daemon = spawn(process.execPath, ${idle}, { stdio: 'ignore', detached: true })
      require('node:fs').writeFileSync(${JSON.stringify(join(root, 'data', 'adapter.pid'))}, daemon.pid + '\\n')
      console.log(JSON.stringify([kept.pid, daemon.pid]))
      for (const child of [kept, daemon]) child.unref()
    `
    const result = await guard.complete(root, ['-e', script], { label: 'leaky' })
    expect(result.status, result.stderr).toBe(0)
    const pids = JSON.parse(result.stdout) as number[]
    expect(pids.every(alive)).toBe(true)
    expect(guard.belonging(result.run).map((row) => row.pid).sort()).toEqual([...pids].sort())

    const { leftBehind, survivors } = await guard.endAll()
    expect(leftBehind).toHaveLength(2)
    expect(survivors).toEqual([])
    expect(pids.filter(alive)).toEqual([])
  }, 30_000)

  it('a run that does not end is ended at its deadline, with what it started, and is no leak', async () => {
    const guard = new SpawnedRuns()
    const root = freshRoot()
    const script = `
      const child = require('node:child_process').spawn(process.execPath, ${idle}, { stdio: 'ignore' })
      console.log(child.pid)
      setInterval(() => {}, 1000)
    `
    const result = await guard.complete(root, ['-e', script], { ms: 2_000 })
    expect(result.timedOut).toBe(true)
    expect(alive(Number(result.stdout.trim()))).toBe(false)
    expect(alive(result.run.pgid)).toBe(false)
    expect(await guard.endAll()).toEqual({ leftBehind: [], survivors: [] })
  }, 30_000)
})

describe('start --repair beside a running daemon', () => {
  // The managed runtimes live beside the bundle, not in it, and the daemon reads `current-grid` on every
  // resolve — so a grid laid down here is the one its next spawn runs, with no restart. `--repair` is the
  // one place a person WATCHES that provisioning; beside a live daemon it used to exit at "already
  // running" before reaching it, and the only way to follow a new pin was a restart.
  const key = `${process.platform}-${process.arch}`

  /** Serves a grid manifest that pins 9.9.9 to an archive nobody can fetch: the download is refused at
   *  once, which is a best-effort skip inside ensureManagedGrid — and the "installing" line has already
   *  said the step was reached, which is the whole of what this contract is about. */
  async function withManifest<T>(body: (url: string) => Promise<T>): Promise<T> {
    const server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ grid: { [key]: {
        version: '9.9.9', url: 'https://127.0.0.1:1/grid.tar.gz', sha256: '0'.repeat(64), archiveRoot: `grid-9.9.9-${key}`,
      } } }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      return await body(`http://127.0.0.1:${(server.address() as AddressInfo).port}/metadata.json`)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  const noNode = 'http://127.0.0.1:9/metadata.json'   // refused at once: the Node runtime is not what is under test

  it('provisions the managed grid for the daemon that is up, and still leaves the daemon itself alone', async () => {
    const root = freshRoot()
    seedSession(root)
    seedRunningDaemon(root)
    const result = await withManifest((manifest) => runAsync(root, ['start', '--repair'], {
      ADAPTER_RUNTIME_DIR: join(root, 'runtime'), ADAPTER_RUNTIME_METADATA_URL: noNode, ADAPTER_GRID_RUNTIME_METADATA_URL: manifest,
    }))

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`installing the Harness grid runtime (9.9.9, ${key})`)
    expect(result.stdout).toContain('already running')
    expect(result.stdout).not.toContain('updated to v')   // no bundle staging beside a live daemon
  }, ONE_RUN_TEST_MS)

  it('a plain start beside a running daemon touches nothing', async () => {
    const root = freshRoot()
    seedSession(root)
    seedRunningDaemon(root)
    const result = await withManifest((manifest) => runAsync(root, ['start'], {
      ADAPTER_RUNTIME_DIR: join(root, 'runtime'), ADAPTER_RUNTIME_METADATA_URL: noNode, ADAPTER_GRID_RUNTIME_METADATA_URL: manifest,
    }))

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('already running')
    expect(result.stdout).not.toContain('installing the Harness grid runtime')
  }, ONE_RUN_TEST_MS)
})

describe('status shows the daemon Node', () => {
  it.each([
    [{ version: 'v24.22.2', managed: true, migration: null }, /node\s+v24\.22\.2\n/],
    [{ version: 'v22.23.2', managed: true, migration: 'download-failed' }, /node\s+v22\.23\.2 \(stays on 22: the download failed\)/],
  ])('%j', async (node, row) => {
    const root = freshRoot()
    seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_other', { node })

    const result = await runAsync(root, ['status'], { PORT: String(port) })

    expect(result.stdout).toMatch(row)
  }, ONE_RUN_TEST_MS)

  it('shows no row for a daemon too old to report it', async () => {
    const root = freshRoot()
    seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_other')

    expect((await runAsync(root, ['status'], { PORT: String(port) })).stdout).not.toMatch(/^\s+node\s/m)
  }, ONE_RUN_TEST_MS)
})

describe('start --help', () => {
  it.each([['--help'], ['-h'], ['--restart', '--help']])('%s prints the start options and starts, stops and writes nothing', async (...flags) => {
    const root = freshRoot()
    seedSession(root)
    const daemon = seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_other')

    const result = await runAsync(root, ['start', ...flags], { PORT: String(port) })

    expect(result.timedOut).toBe(false)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: harness start')
    expect(result.stdout).toContain('--restart')
    expect(result.stdout).not.toContain('machine running')
    expect(result.stdout).not.toContain('already running')
    expect(alive(daemon.pid)).toBe(true)
    expect(readFileSync(join(root, 'data', 'adapter.pid'), 'utf8').trim()).toBe(String(daemon.pid))
  }, ONE_RUN_TEST_MS)
})

// #5974: `harness stop --help` stopped the real daemon. --help was read only as the first word, and the rest of the
// commands drop a flag they do not know, so each ran as if it had not been typed.
describe('a command asked for help runs nothing', () => {
  it.each([['stop', '--help'], ['stop', '-h']])('%s %s prints the usage and leaves the daemon running', async (...args) => {
    const root = freshRoot()
    const daemon = seedRunningDaemon(root)

    const result = await runAsync(root, args, {})

    expect(result.timedOut).toBe(false)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('stop the background adapter')
    expect(result.stdout).not.toContain('machine stopped')
    expect(alive(daemon.pid)).toBe(true)
    expect(readFileSync(join(root, 'data', 'adapter.pid'), 'utf8').trim()).toBe(String(daemon.pid))
  }, ONE_RUN_TEST_MS)

  it('unpair --all --help asks the daemon nothing', async () => {
    const root = freshRoot()
    const daemon = await recordingDaemon(root)

    const result = await runAsync(root, ['unpair', '--all', '--help'], { PORT: String(daemon.port) })

    expect(result.timedOut).toBe(false)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('unpair every browser')
    expect(result.stdout).not.toContain('Unpaired')
    expect(daemon.asked).toEqual([])
  }, ONE_RUN_TEST_MS)
})

describe('start beside a running daemon it has no sign-in to judge by', () => {
  // A run under another HOME has no session there: its identity is a fresh computer id, which always differs from
  // the daemon's. That used to read as "another account" and stop the daemon.
  it('says it runs and exits, leaving the daemon up', async () => {
    const root = freshRoot()                           // signed out
    const daemon = seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_account')

    const result = await runAsync(root, ['start'], { PORT: String(port) })

    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toContain(`machine already running (pid ${daemon.pid}) as another account`)
    expect(result.stdout + result.stderr).toContain('harness start --restart')
    expect(alive(daemon.pid)).toBe(true)
    expect(existsSync(join(root, 'data', 'adapter.pid'))).toBe(true)
  }, ONE_RUN_TEST_MS)

  it('--restart stops it and starts over, as asked', async () => {
    const root = freshRoot()
    const daemon = seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_account')

    const result = await runAsync(root, ['start', '--restart'], { PORT: String(port) })

    // As the test above it: after the stop the start goes on to boot inline, which refuses to displace this
    // fixture's live private socket, so no daemon comes up.
    expect(result.timedOut).toBe(false)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain(`machine running (pid ${daemon.pid}) — restarting it (--restart)`)
    await daemon.exited
    expect(existsSync(join(root, 'data', 'adapter.pid'))).toBe(false)
  }, ONE_RUN_TEST_MS)
})

describe('start beside a daemon that serves another account', () => {
  // A forced login stops the daemon and waits for the browser, and a start that landed in that window
  // used to bring a daemon up on the OLD session (closed under the spawn lock now — loginForceRace.spec.ts).
  // "Already running" is what kept it there: `auth status` named the new machine, the socket served the
  // old one. However a daemon ends up on the wrong account, this is where it is noticed — `start` asks
  // the live daemon which machine it serves before leaving it alone.

  it('stops it and starts over on the session that is on disk', async () => {
    const root = freshRoot()
    seedSession(root)                                  // machineId m_seeded
    const daemon = seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_other')

    const result = await runAsync(root, ['start'], { PORT: String(port) })

    expect(result.stdout).toContain(`machine running (pid ${daemon.pid}) as another account — restarting it`)
    expect(result.stdout).not.toContain('already running')
    await daemon.exited
    expect(existsSync(join(root, 'data', 'adapter.pid'))).toBe(false)
    // The restart goes on to boot a daemon inline (a repo run) — which refuses to displace this
    // fixture's still-live private socket. Past the point under test; the backend is never
    // consulted (start no longer resolves the machine when the session already names one).
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).not.toContain('resolve-computer')
  }, ONE_RUN_TEST_MS)

  it('starts without the backend: a session that already names its machine never calls it', async () => {
    // Offline is the case this exists for. The backend here is port 1 — refused instantly — and the
    // only thing that stops the boot is this fixture's live private socket, AFTER the point
    // where `start` used to abort on the resolve. No "Failed to start adapter: fetch failed".
    const root = freshRoot()
    seedSession(root)
    const port = await daemonStatusServer(root, 'm_other')

    const result = await runAsync(root, ['start'], { PORT: String(port) })

    expect(result.stderr).not.toContain('fetch failed')
    expect(result.stdout + result.stderr).not.toContain('resolve-computer')
    expect(result.stdout).toContain('dev mode — running in the foreground')
    expect(result.stdout).toMatch(/\[env\] started with \d+ variables; \d+ left out/)
  }, ONE_RUN_TEST_MS)

  it('starts without the backend even when the session has no machine id yet, on the computer id', async () => {
    const root = freshRoot()
    mkdirSync(join(root, 'auth'), { recursive: true })
    writeFileSync(join(root, 'auth', 'session.json'), JSON.stringify({
      version: 1, accessToken: 'tok', refreshToken: 'refresh', expiresAt: Date.now() + 3_600_000,
      autonomousEnv: 'prod', computerId: 'a'.repeat(32), updatedAt: Date.now(),
    }))
    const port = await daemonStatusServer(root, 'm_other')

    const result = await runAsync(root, ['start'], { PORT: String(port) })

    expect(result.stdout).toMatch(/machine id not resolved yet — [A-Za-z_ ]+; starting on the computer id/)
    expect(result.stdout).not.toContain('fetch failed')
    expect(result.stdout).toContain('dev mode — running in the foreground')
  }, ONE_RUN_TEST_MS)

  it('leaves one that serves this session alone', async () => {
    const root = freshRoot()
    seedSession(root)
    const daemon = seedRunningDaemon(root)
    const port = await daemonStatusServer(root, 'm_seeded')

    const result = await runAsync(root, ['start'], { PORT: String(port) })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('already running')
    expect(existsSync(join(root, 'data', 'adapter.pid'))).toBe(true)
    await expect(Promise.race([daemon.exited.then(() => 'exited'), new Promise((r) => setTimeout(() => r('alive'), 300))]))
      .resolves.toBe('alive')
  }, ONE_RUN_TEST_MS)
})

describe('start -f with no master, when its core cannot start', () => {
  // Harness OS's unit runs the core alone in this process: what it prints is the daemon's log, which Export logs sends.
  it('says only the failure\'s kind, never its words or its stack, and exits 1', async () => {
    const root = freshRoot()
    seedSession(root)
    // Another daemon serves this data folder: the core refuses to start beside it.
    const port = await daemonStatusServer(root, 'm_seeded')

    const result = await runAsync(root, ['start', '-f'], { PORT: String(port), HARNESS_NO_MASTER: '1' })

    expect(result.timedOut).toBe(false)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/Failed to start adapter: EADDRINUSE · another Harness daemon serves this data folder$/m)
    expect(result.stdout + result.stderr).not.toContain('already serving')
    expect(result.stdout + result.stderr).not.toMatch(/^\s+at /m)
  }, ONE_RUN_TEST_MS)
})

describe('harness service, through the CLI', () => {
  // The whole command as a person runs it, on a throwaway home with fake launchctl or systemctl ALONE
  // on PATH: nothing can reach this machine's launchd or systemd, or the person's daemon.
  const platform = process.platform === 'darwin' ? 'launchd' : 'systemd'
  const standIns: number[] = []
  afterEach(() => { for (const pid of standIns.splice(0)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } })

  /** A process standing in for the master the platform starts. Not this test's child, so it is reaped
   *  the moment the fake platform stops it. */
  function standIn(): number {
    const spawned = spawnSync(process.execPath, ['-e', `
      const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
      c.unref(); console.log(c.pid)
    `], { encoding: 'utf8' })
    const pid = Number(spawned.stdout.trim())
    standIns.push(pid)
    return pid
  }

  it.skipIf(platform === 'systemd' && process.platform !== 'linux')('installs, reports, stops through the platform and uninstalls', async () => {
    const root = freshRoot()
    const master = standIn()
    const fake = fakePlatform(join(root, 'bin'), { pidFile: join(root, 'data', 'adapter.pid'), nextPid: master, killable: [master] })
    mkdirSync(join(root, 'cli'), { recursive: true })
    writeFileSync(join(root, 'cli', 'cli.js'), '// the installed bundle\n')
    const extra = { PATH: fake.bin, XDG_CONFIG_HOME: join(root, '.config') }
    const file = platform === 'launchd'
      ? join(root, 'Library', 'LaunchAgents', 'ai.autonomous.harness.harnessd.plist')
      : join(root, '.config', 'systemd', 'user', 'harnessd.service')

    const before = await runAsync(root, ['service', 'status', '--json'], extra)
    expect(before.status, before.stderr).toBe(0)
    expect(JSON.parse(before.stdout)).toMatchObject({ supported: true, platform, file, installed: false, registered: false })

    const install = await runAsync(root, ['service', 'install'], extra)
    expect(install.status, install.stderr).toBe(0)
    expect(install.stdout).toContain(`✓ harnessd runs under ${platform} (pid ${master})`)
    expect(readFileSync(file, 'utf8')).toContain(join(root, 'data', 'harness.log'))
    expect(readFileSync(file, 'utf8')).toContain(join(root, 'cli', 'cli.js'))

    const status = await runAsync(root, ['service', 'status'], extra)
    expect(status.stdout).toContain(`● running (pid ${master})`)

    // What the master writes when the platform runs it; `harness status` names its supervisor.
    writeFileSync(join(root, 'data', 'harnessd-status.json'), JSON.stringify({ state: 'running', masterPid: master, platform }))
    const machine = await runAsync(root, ['status'], extra)
    expect(machine.stdout).toMatch(new RegExp(`supervisor +${platform} · starts at login, comes back if it dies`))

    const stop = await runAsync(root, ['stop'], extra)
    expect(stop.stdout).toContain(`machine stopped (pid ${master})`)
    expect(fake.calls().map((call) => call.join(' '))).toContainEqual(platform === 'launchd'
      ? expect.stringMatching(/^launchctl bootout gui\/\d+\/ai\.autonomous\.harness\.harnessd$/)
      : 'systemctl --user kill --kill-who=main --signal=SIGTERM harnessd.service')
    expect(fake.state().pid).toBeNull()

    const uninstall = await runAsync(root, ['service', 'uninstall'], extra)
    expect(uninstall.status, uninstall.stderr).toBe(0)
    expect(uninstall.stdout).toContain(`no longer runs harnessd`)
    expect(uninstall.stdout).not.toContain('starting it the usual way')
    expect(existsSync(file)).toBe(false)
  }, 6 * ONE_RUN_TEST_MS) // six runs, one after another
})

describe('the daemon\'s control calls, through the CLI', () => {
  // On Windows the daemon's control API is reached over its authenticated pipe (lib/daemonEndpoint.ts
  // `localDaemonCall`), never by whoever holds the loopback port; a call made straight to TCP would skip it.
  it('reaches the daemon only through localDaemonCall, never by a fetch of its loopback port', () => {
    const direct = readFileSync(CLI_SOURCE, 'utf8').match(/fetch\(`http:\/\/127\.0\.0\.1:\$\{daemonPort\(\)\}\/api\/[^`]*`/g) ?? []
    expect(direct).toEqual([])
  })

  it('on mac and Linux makes them over the loopback where no socket can exist', async () => {
    const root = freshRoot()
    const got: string[] = []
    const server = createServer((req, res) => {
      got.push(`${req.method} ${req.url} local=${req.headers['x-adapter-local']}`)
      res.setHeader('content-type', 'application/json')
      res.end(req.url === '/api/remote-password/status' ? JSON.stringify({ hasPassword: true, fingerprint: 'fp-1', setAt: 7 }) : '{}')
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const PORT = String((server.address() as AddressInfo).port)

    // A data folder too long to hold a socket and a home too long as well: the one case on the port. With a socket, see
    // lib/daemonEndpoint.spec.ts.
    const ADAPTER_DATA_DIR = join(root, 'd'.repeat(100))
    const HOME = join(root, 'h'.repeat(100))
    mkdirSync(HOME, { recursive: true })
    const status = await runAsync(root, ['remote-password', 'status', '--json'], { PORT, ADAPTER_DATA_DIR, HOME })
    expect(status.status, status.stderr).toBe(0)
    expect(JSON.parse(status.stdout)).toEqual({ hasPassword: true, fingerprint: 'fp-1', setAt: 7 })
    const sync = await runAsync(root, ['group', 'sync'], { PORT, ADAPTER_DATA_DIR, HOME })
    expect(sync.status, sync.stderr).toBe(0)
    expect(sync.stdout).toContain('Comparing with every reachable member now.')
    expect(got).toEqual(['GET /api/remote-password/status local=1', 'POST /api/group/sync local=1'])
  }, 2 * ONE_RUN_TEST_MS)
})
