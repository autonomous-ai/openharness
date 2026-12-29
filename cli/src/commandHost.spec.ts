// On Windows a command runs no terminal host but the one this account installed: never one its own environment names,
// by HARNESS_PTY_BIN or by the runtime folder of ADAPTER_RUNTIME_DIR, HOME or USERPROFILE. And `harness send` runs no
// program it finds by name. Each command's way runs here as on Windows, on any OS: its modules load as Windows', a start
// of a host this spec made is recorded and answered as a host would, never run, and a start by name is recorded and fails.
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { harnessPath } from './config/harnessHome.js'
import type { DeviceDeps } from './deviceClaude/command.js'
import { writeDaemonRecord } from './lib/daemonRecord.js'
import { listenLocalSocket, pipeProofOf } from './lib/localSocket.js'
import { ensureDaemonToken, newPipePath, PIPE_PROOF_HEADER } from './lib/windows/pipeAuth.js'

/** What the installed host reads for `--file` and `--text-file`. */
const NOTE = vi.hoisted(() => 'the note')

const hosts = vi.hoisted(() => ({
  /** The hosts this spec made: a start of one is recorded and answered, never run. */
  made: new Set<string>(),
  /** Each start of one of them, in order: the host and what it was asked. */
  started: [] as Array<{ host: string; asked: string }>,
  /** Each program started by its name alone, which Windows would look for on PATH and in the working folder. */
  byName: [] as string[],
  /** The account's home as the user database gives it, where its installed host is. */
  accountHome: '',
}))

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const made = (file: unknown): file is string => typeof file === 'string' && hosts.made.has(file)
  const named = (file: unknown): boolean => typeof file === 'string' && !/[\\/]/.test(file)
  const notFound = (file: string): Error => Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' })
  const record = (file: string, args: unknown): void => {
    hosts.started.push({ host: file, asked: Array.isArray(args) ? String(args[0]) : '' })
  }
  // This process, started an hour ago: the daemon's record names it, and the table proves it runs.
  const table = (): string => JSON.stringify({ rows: [{ pid: process.pid, parentPid: 0, executable: 'node.exe',
    startMarker: `w:${(BigInt(Date.now() - 3_600_000) + 11_644_473_600_000n) * 10_000n}`, args: '' }] })
  const execFile = (file: string, ...rest: unknown[]): unknown => {
    const done = rest.find((arg) => typeof arg === 'function') as (error: Error | null, stdout: string, stderr: string) => void
    if (named(file)) {
      hosts.byName.push(file)
      setImmediate(() => done(notFound(file), '', ''))
      return { kill: () => true }
    }
    if (!made(file)) return (real.execFile as (...args: unknown[]) => unknown)(file, ...rest)
    record(file, rest[0])
    setImmediate(() => done(null, table(), ''))
    return { kill: () => true }
  }
  const spawnSync = (file: string, args: readonly string[] = [], options?: object): unknown => {
    if (named(file)) {
      hosts.byName.push(file)
      return { status: null, stdout: Buffer.alloc(0), error: notFound(file) }
    }
    if (!made(file)) return real.spawnSync(file, args, options as never)
    record(file, args)
    // `read-file`: the note, as the host answers a read (the path it is given is Windows', whatever this OS).
    return { status: 0, stdout: Buffer.from(`{"size":${NOTE.length}}\n${NOTE}`) }
  }
  // Every other way to start a program: a host or a program by name is recorded and fails, as none of these commands
  // starts one so; a shell line always finds its shell by name.
  const refused = <F extends (...args: never[]) => unknown>(original: F, shell = false): F => ((file: unknown, ...rest: unknown[]) => {
    if (shell || named(file)) {
      hosts.byName.push(String(file).split(' ')[0]!)
      throw notFound(String(file))
    }
    if (!made(file)) return (original as unknown as (...args: unknown[]) => unknown)(file, ...rest)
    record(file, rest[0])
    throw new Error('started a terminal host')
  }) as unknown as F
  const mocked = { ...real, execFile, spawnSync, execFileSync: refused(real.execFileSync), spawn: refused(real.spawn),
    exec: refused(real.exec, true), execSync: refused(real.execSync, true) }
  return { ...mocked, default: mocked }
})

vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>()
  const userInfo = ((options?: never) => {
    const info = real.userInfo(options)
    return hosts.accountHome ? { ...info, homedir: hosts.accountHome } : info
  }) as typeof real.userInfo
  return { ...real, userInfo, default: { ...real, userInfo } }
})

/** The host's file name in a version folder, as launch.ts names it on Windows. */
const BINARY = 'harness-pty.exe'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
  vi.unstubAllEnvs()
  hosts.made.clear()
  hosts.started.length = 0
  hosts.byName.length = 0
  hosts.accountHome = ''
})

function folder(prefix: string, base = tmpdir()): string {
  const dir = mkdtempSync(join(base, prefix))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A host made in [file]: one this spec answers for. */
function host(file: string): string {
  writeFileSync(file, 'not run', { mode: 0o755 })
  hosts.made.add(file)
  return file
}

/** A host installed in [runtime] as the installer leaves it: version 0.0.1, which `current-pty` names. */
function installIn(runtime: string): string {
  mkdirSync(join(runtime, 'pty', '0.0.1'), { recursive: true })
  writeFileSync(join(runtime, 'pty', 'current-pty'), '0.0.1\n')
  return host(join(runtime, 'pty', '0.0.1', BINARY))
}

type Named = 'HARNESS_PTY_BIN' | 'runtime folders'

/**
 * This account's installed host, and the hosts a command's environment names, by [how]: `HARNESS_PTY_BIN`, or, with
 * none, the runtime folders of ADAPTER_RUNTIME_DIR and of HOME and USERPROFILE.
 */
function plant(how: Named): { installed: string; named: string[]; daemons: string } {
  const root = folder('command-host-')
  hosts.accountHome = join(root, 'account')
  const installed = installIn(harnessPath('runtime', hosts.accountHome))
  const home = join(root, 'home')
  const named = [installIn(join(root, 'runtime')), installIn(harnessPath('runtime', home))]
  vi.stubEnv('ADAPTER_RUNTIME_DIR', join(root, 'runtime'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  if (how === 'HARNESS_PTY_BIN') {
    mkdirSync(join(root, 'bin'))
    named.push(host(join(root, 'bin', BINARY)))
    vi.stubEnv('HARNESS_PTY_BIN', named.at(-1)!)
  }
  // The one the daemon's own lookup takes (ptyHost/launch.ts `ptyHostBinary`).
  return { installed, named, daemons: how === 'HARNESS_PTY_BIN' ? named.at(-1)! : named[0]! }
}

/** [call], with this process taken for Windows while it runs. */
async function asWindows<T>(call: () => Promise<T>): Promise<T> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    return await call()
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
}

/**
 * [load], with this process taken for Windows while the modules load afresh: what each sets up as it loads is Windows'
 * (rpc.ts's lines to the daemon, command.ts's read and pane, launch.ts's host name) and config/env.ts reads the
 * environment stubbed. launch.ts loads first, as a module that loads it only when asked would load it after. The calls
 * then run on this OS's own paths.
 */
function loadAsWindows<T>(load: () => Promise<T>): Promise<T> {
  vi.resetModules()
  return asWindows(async () => {
    await import('./lib/ptyHost/launch.js')
    return load()
  })
}

type Answer = (ws: WebSocket, frame: { type: string; payload: Record<string, unknown> }) => void

/** A pipe name nothing has taken: a real named pipe on Windows, a short Unix socket elsewhere. */
const pipeName = (): string =>
  process.platform === 'win32' ? newPipePath() : join(folder('hn-', '/tmp'), `harness-${randomBytes(16).toString('hex')}`)

/**
 * A daemon as the Windows core leaves its data folder, the one the command's environment names: a token, a record
 * naming its pipe and this process, and the pipe served, its WebSocket answering each frame by [answer].
 */
async function windowsDaemon(answer: Answer = () => {}): Promise<{ dataDir: string; port: number }> {
  const dataDir = folder('command-host-data-')
  const port = 47_000 + Math.floor(Math.random() * 1000)
  const token = ensureDaemonToken(dataDir)
  const pipe = pipeName()
  const server = await listenLocalSocket((_req, res) => res.end('{}'), pipe, { token })
  const wss = new WebSocketServer({ noServer: true })
  wss.on('headers', (headers, req) => { const proof = pipeProofOf(req); if (proof) headers.push(`${PIPE_PROOF_HEADER}: ${proof}`) })
  server.server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('message', (raw) => answer(ws, JSON.parse(raw.toString())))
  }))
  cleanup.push(async () => {
    for (const client of wss.clients) client.terminate()
    await new Promise((done) => wss.close(done))
    await server.close()
  })
  writeDaemonRecord(dataDir, port, port, { pipe, pid: process.pid })
  vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
  vi.stubEnv('PORT', String(port))
  return { dataDir, port }
}

/** The panes each `send` named, as the daemon heard them. */
const sentFrom: unknown[] = []

/** The Agent Messages service's side of a send: a line, a file's transfer and its chunks, and the message. */
const messagesAnswer: Answer = (ws, frame) => {
  if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: {} }))
  if (frame.type !== 'agent_messages') return
  const { requestId, action, pane } = frame.payload
  if (action === 'send') sentFrom.push(pane)
  const reply = action === 'file_begin' ? { transfer: 't1' } : action === 'send' ? { id: 'm1', recipients: [{ name: 'bob', state: 'delivered' }] } : {}
  ws.send(JSON.stringify({ type: 'agent_messages_result', payload: { requestId, ...reply } }))
}

/** The accounts service's side of `harness accounts` and `harness switch`, for an agent in the pane p2:%1. */
const accountsAnswer: Answer = (ws, { type, payload }) => {
  if (type === 'machine_select') return ws.send(JSON.stringify({ type: 'connected', payload: {} }))
  const resetsAt = Date.now() + 3_600_000
  const replies: Record<string, object> = {
    agents_list: { agents: [{ id: 'agent-1', name: 'lead', engine: 'claude', status: 'active', tmuxPane: '%1', terminal: { runtimes: [{ backend: 'ptyhost', instance: 'p2', paneId: '%1' }] } }] },
    accounts_list: payload.agents ? { labels: true, cursor: 0, agents: [], events: [] }
      : { labels: true, engines: [{ engine: 'claude', accounts: [{ label: 'Personal', state: 'ready', fiveHour: { usedPercent: 10, resetsAt }, agents: ['lead'], yours: true }] }] },
    accounts_switch: { error: 'NO_ROOM', account: 'Work 2', resetsAt },
  }
  if (replies[type]) ws.send(JSON.stringify({ type: `${type}_result`, payload: { requestId: payload.requestId, ...replies[type] } }))
}

/** Every host started was the installed one, and at least one was. */
function onlyInstalled({ installed, named }: { installed: string; named: string[] }): void {
  expect(hosts.started.filter(({ host }) => named.includes(host))).toEqual([])
  expect(hosts.started.length).toBeGreaterThan(0)
  expect(hosts.started.every(({ host }) => host === installed)).toBe(true)
}

beforeEach(() => {
  // The pane `harness send` runs in, as a Windows pane names itself; TMUX_PANE is set where a test says.
  vi.stubEnv('TMUX_PANE', '')
  vi.stubEnv('HARNESS_PANE', 'p2:%1')
  sentFrom.length = 0
})

describe.each(['HARNESS_PTY_BIN', 'runtime folders'] as const)('with a host the environment names by %s', (how) => {
  it.each([
    ['a message', (_file: string) => ['bob', 'hello']],
    ['a file', (file: string) => ['bob', 'here it is', '--file', file]],
    ['a message from a file', (file: string) => ['bob', '--text-file', file]],
  ])('harness send of %s runs only the installed host, every time it starts one', async (_what, argv) => {
    const planted = plant(how)
    await windowsDaemon(messagesAnswer)
    const file = join(folder('command-host-send-'), 'note.txt')
    writeFileSync(file, NOTE)
    const { sendCommand } = await loadAsWindows(() => import('./messages/command.js'))
    const out: string[] = [], err: string[] = []
    expect(await sendCommand(argv(file), { out: (line) => out.push(line), err: (line) => err.push(line) })).toBe(0)
    expect(err).toEqual([])
    expect(out.join('\n')).toContain('m1 → bob: delivered')
    onlyInstalled(planted)
  })

  it.each([
    ['accounts', [], 0, /\n {4}Personal {3}5h 10% used, resets \S.*\n {6}you$/],
    ['switch', ['lead', '--account', 'Work 2'], 5, /^Work 2 is at its limit until \S/],
  ] as const)('harness %s runs only the installed host, every time it starts one, and no program it finds by name', async (verb, argv, code, said) => {
    const planted = plant(how)
    await windowsDaemon(accountsAnswer)
    vi.stubEnv('ADAPTER_COMPUTER_ID', 'c1')
    vi.stubEnv('HARNESS_AUTH_DIR', folder('command-host-auth-'))
    const { command, connectSocket, openDaemon } = await loadAsWindows(async () => {
      const [accounts, moves, daemon] = [await import('./agentClient/accounts.js'), await import('./agentClient/switch.js'), await import('./agentClient/daemon.js')]
      return { command: verb === 'accounts' ? accounts.accountsCommand : moves.switchCommand, ...daemon }
    })
    const lines: string[] = [], say = (line: string): void => { lines.push(line) }
    const open = (where: Parameters<typeof openDaemon>[0], machineId?: string) => openDaemon(where, machineId, (at) => connectSocket(at, { platform: 'win32' }))
    expect(await command([...argv], { pane: 'p2:%1', open, machines: async () => [], out: say, err: say })).toBe(code)
    expect(lines.join('\n')).toMatch(said)
    expect(hosts.byName).toEqual([])
    onlyInstalled(planted)
  })

  // The agent verbs (show, new, wait, tell, ps, …) and every other client of the daemon's pipe.
  it.each([
    ['the agent verbs\' line', async ({ dataDir, port }: { dataDir: string; port: number }) => {
      const { connectSocket } = await loadAsWindows(() => import('./agentClient/daemon.js'))
      const socket = await connectSocket({ port, dataDir, machineId: 'm1' }, { platform: 'win32' })
      await new Promise<void>((opened, failed) => { socket.on('open', opened); socket.on('error', failed) })
      socket.close()
    }],
    ['harness status\'s ask', async ({ dataDir, port }: { dataDir: string; port: number }) => {
      const { localDaemonStatus } = await loadAsWindows(() => import('./lib/daemonEndpoint.js'))
      await localDaemonStatus(dataDir, port, { platform: 'win32' })
    }],
    ['a call to the daemon', async ({ dataDir, port }: { dataDir: string; port: number }) => {
      const { localDaemonCall } = await loadAsWindows(() => import('./lib/daemonEndpoint.js'))
      await localDaemonCall(dataDir, port, 'GET', '/api/status', null, { platform: 'win32', tcpPort: port }).catch(() => null)
    }],
    ['a fetch from the daemon', async ({ dataDir, port }: { dataDir: string; port: number }) => {
      const { daemonFetch } = await loadAsWindows(() => import('./lib/localTransport.js'))
      await daemonFetch(dataDir, port, fetch, 'win32')(`http://127.0.0.1:${port}/api/status`).catch(() => null)
    }],
    ['harness stop\'s ask', async () => {
      const { defaultWindowsStopDeps } = await loadAsWindows(() => import('./lib/daemonStop.js'))
      await defaultWindowsStopDeps().ask()
    }],
    ['harness device vscode link', async ({ dataDir, port }: { dataDir: string; port: number }) => {
      const { runDeviceCommand } = await loadAsWindows(() => import('./deviceClaude/command.js'))
      const deps = { platform: 'win32', dataDir, port, out: () => {}, err: () => {} } as unknown as DeviceDeps
      expect(await runDeviceCommand(['vscode', 'link'], deps)).toBe(0)
    }],
  ])('%s proves the daemon behind its pipe by the installed host', async (_what, call) => {
    const planted = plant(how)
    await call(await windowsDaemon())
    onlyInstalled(planted)
  })

  it('harness device notify and the devices\' other clients prove the devices behind their pipe by the installed host', async () => {
    const planted = plant(how)
    const { dataDir } = await windowsDaemon()
    const { devicesPipe, DEVICES_TOKEN_FILE, writeDevicesRecord } = await loadAsWindows(() => import('./devices/listenerPipe.js'))
    ensureDaemonToken(dataDir, DEVICES_TOKEN_FILE)
    writeDevicesRecord(dataDir, { pipe: pipeName(), pid: process.pid })
    expect(await devicesPipe(dataDir)).not.toBeNull()
    onlyInstalled(planted)
  })

  // What `harness start`, `stop` and `status` judge a pid by, and what a stop ends a process by.
  it.each([
    ['harness start\'s check of a running daemon', async () => {
      const { processIfDownDeps } = await loadAsWindows(() => import('./lib/startIfDown.js'))
      await processIfDownDeps('win32').masterRuns(process.pid)
    }],
    ['the check of the master a pid file names', async () => {
      const { processSettleDeps } = await loadAsWindows(() => import('./lib/pidFileSettle.js'))
      writeFileSync(join(process.env.ADAPTER_DATA_DIR!, 'harnessd-status.json'), '{}')
      await processSettleDeps('win32').masterRuns(process.pid)
    }],
    ['harness stop\'s process table', async () => {
      const { defaultWindowsStopDeps } = await loadAsWindows(() => import('./lib/daemonStop.js'))
      await defaultWindowsStopDeps().rows()
    }],
    ['the end of a process harnessd started', async () => {
      const { terminateVerified } = await loadAsWindows(() => import('./lib/windows/terminate.js'))
      // A pid the table does not list: gone, and nothing ended.
      expect(await terminateVerified(2_147_483_000, 'w:1')).toBe('gone')
    }],
  ])('%s reads the installed host\'s process table', async (_what, call) => {
    const planted = plant(how)
    await windowsDaemon()
    await call()
    onlyInstalled(planted)
  })

  // A command reads the process table that modules shared with the daemon read (processTable.ts `processRows`): the
  // engine runs' record (`harness device claude status`) and `harness uninstall`'s.
  it.each([
    ['harness uninstall', async () => (await import('./lib/uninstall/ptyHosts.js')).ptyHostsDeps().rows()],
    ['harness device claude status', async () => (await import('./lib/processTable.js')).processRows()],
  ])('%s reads the installed host\'s process table, while harnessd\'s own processes keep their host\'s', async (command, read) => {
    const planted = plant(how)
    const { commandProcessTable } = await loadAsWindows(() => import('./lib/windows/commandProcessTable.js'))
    commandProcessTable(command.split(' ')[1]!, 'win32')
    await read()
    onlyInstalled(planted)
    hosts.started.length = 0
    const daemon = await loadAsWindows(() => import('./lib/windows/commandProcessTable.js'))
    daemon.commandProcessTable('__run', 'win32')
    // As on Windows while it reads: with no table set, processRows reads the one this OS has.
    await asWindows(read)
    expect(hosts.started.map(({ host }) => host)).toEqual([planted.daemons])
  })
})

it('harness send in a Windows pane runs no program it finds by name, whatever TMUX_PANE says', async () => {
  const planted = plant('HARNESS_PTY_BIN')
  await windowsDaemon(messagesAnswer)
  vi.stubEnv('TMUX_PANE', '%5')
  const { sendCommand } = await loadAsWindows(() => import('./messages/command.js'))
  const err: string[] = []
  expect(await sendCommand(['bob', 'hello'], { out: () => {}, err: (line) => err.push(line) })).toBe(0)
  expect(err).toEqual([])
  expect(hosts.byName).toEqual([])
  // The Windows pane, the one the pty host named.
  expect(sentFrom).toEqual(['p2:%1'])
  onlyInstalled(planted)
})

it('the agent verbs in a Windows pane find their daemon by no program found by name, whatever TMUX_PANE says', async () => {
  const dataDir = folder('verbs-')
  vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
  vi.stubEnv('ADAPTER_COMPUTER_ID', 'c1')
  vi.stubEnv('TMUX_PANE', '%5')
  // whoami, ps, show, new, close, tell, wait and mcp's tools find their daemon so (agentClient/commands.ts `setup`).
  const { sendPane, whereFor } = await loadAsWindows(async () => ({
    ...await import('./messages/command.js'), ...await import('./agentClient/daemon.js') }))
  const where = whereFor(sendPane(process.env))
  expect(hosts.byName).toEqual([])
  expect(where).toMatchObject({ dataDir, harnessPane: true })
})
