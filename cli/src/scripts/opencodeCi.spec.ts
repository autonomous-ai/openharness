import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { writeDaemonRecord } from '../lib/daemonRecord.js'
import { LOCAL_CREDENTIAL_REQUIRED } from '../lib/localCredential.js'
import { listenLocalSocket, localSocketName, pipeProofOf, type LocalSocketServer } from '../lib/localSocket.js'
import { NOT_RUNNING } from '../lib/unreachable.js'
import { newPipePath, PIPE_PROOF_HEADER } from '../lib/windows/pipeAuth.js'
import { windowsRunnerSpecs } from '../testing/windowsRunnerSpecs.js'

const CLI = join(import.meta.dirname, '..', '..')
const helper = join('scripts', 'windows-ci', 'opencode.mts')
const windowsYml = readFileSync(join(CLI, '..', '.github', 'workflows', 'windows.yml'), 'utf8')
const windows = process.platform === 'win32'
/** A valid-looking TCP local credential in the data folder: the run must never send it, as nothing may read it. */
const credential = 'a'.repeat(43)
const sentence = 'OpenCode does not run on Windows on Arm yet: its Arm build stops before its screen opens. Use another engine on this computer.'
type Frame = { type: string; payload: Record<string, unknown> }
/**
 * Loaded before the helper: its clock, Date.now and every timer, runs [times] faster than the host's, so its 3 minute
 * bind window passes in seconds while each of its bounds keeps its share of the window.
 */
const fasterClock = (times: number) => `data:text/javascript,${encodeURIComponent(`
const real = Date.now, start = real(), timeout = globalThis.setTimeout
Date.now = () => start + (real() - start) * ${times}
globalThis.setTimeout = (callback, ms = 0, ...args) => timeout(callback, ms / ${times}, ...args)
`)}`

/**
 * The daemon's TCP port as it answers a client without its local credential since audit H1: 401
 * LOCAL_CREDENTIAL_REQUIRED, to a request and to an upgrade. It counts each connection, and whether one carried the
 * credential: the run must reach it never.
 */
async function tcpTrap(): Promise<{ server: Server; port: number; heard: { connections: number; credential: boolean } }> {
  const heard = { connections: 0, credential: false }
  const refusal = JSON.stringify({ error: LOCAL_CREDENTIAL_REQUIRED })
  const server = createServer((req, res) => {
    heard.credential ||= req.headers['x-harness-local'] !== undefined
    res.writeHead(401, { 'content-type': 'application/json', connection: 'close' }).end(refusal)
  })
  server.on('connection', () => { heard.connections++ })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    heard.credential ||= req.headers['x-harness-local'] !== undefined
    socket.end(`HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${refusal.length}\r\n\r\n${refusal}`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, port: (server.address() as AddressInfo).port, heard }
}

/**
 * The installed daemon where `openLocalDaemonWs` looks for it, on the CLI's own listener: its Unix socket in the data
 * folder on macOS and Linux; on Windows a pipe that takes only a request proving the token in the data folder, named
 * with this process as the running daemon in the record of [port], as the core writes them.
 */
async function listenAsDaemon(data: string, port: number): Promise<LocalSocketServer> {
  const answer = (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(404).end() }
  if (!windows) return listenLocalSocket(answer, join(data, localSocketName(port)))
  const token = randomBytes(32), pipe = newPipePath()
  writeFileSync(join(data, 'daemon-token'), `${token.toString('hex')}\n`)
  const served = await listenLocalSocket(answer, pipe, { token })
  writeDaemonRecord(data, port, port, { pipe, pid: process.pid })
  return served
}

/** The real helper, an isolated installed profile, the daemon on its socket or pipe, and its TCP port as a trap. */
async function run(options: {
  /** The daemon answers the upgrade 401. */
  rejectUpgrade?: boolean
  /** A squatter on the pipe: the upgrade is answered without the daemon's proof. */
  unproven?: boolean
  /** No socket, and on Windows no record. */
  noDaemon?: boolean
  refusal?: string
  leftover?: boolean
  mode?: 'refused' | 'bind'
  /** Requests the daemon never answers. */
  unanswered?: string[]
  /** How many times faster than the host's the helper's clock runs. */
  faster?: number
} = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'oc-'))
  const root = join(profile, '.harness')
  const data = join(root, 'cli', 'data')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'computer-id'), 'fixture-computer\n')
  writeFileSync(join(data, 'hook-credential'), `${credential}\n`, { mode: 0o600 })
  const requests: Frame[] = []
  let upgrades = 0
  let sentCredential = false
  const sockets = new WebSocketServer({ noServer: true })
  // The daemon's local WebSocket proves the token back in its 101 over the pipe (localWsServer.ts); a squatter cannot.
  sockets.on('headers', (headers, req) => {
    const proof = pipeProofOf(req)
    if (proof && !options.unproven) headers.push(`${PIPE_PROOF_HEADER}: ${proof}`)
  })
  sockets.on('connection', ws => {
    ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as Frame
      requests.push(frame)
      if (frame.type === 'machine_select') {
        ws.send(JSON.stringify({ type: 'connected', payload: { machineId: 'fixture-computer' } }))
        return
      }
      if (options.unanswered?.includes(frame.type)) return
      let reply: Record<string, unknown> = {}
      if (frame.type === 'agent_create') reply = options.mode === 'bind'
        ? { agent: { id: 'fixture-agent', launch: { state: 'ready' } } }
        : { error: options.refusal ?? 'ENGINE_LAUNCH_REFUSED', detail: sentence }
      if (frame.type === 'agents_list') reply = { agents: options.mode === 'bind'
        ? [{ id: 'fixture-agent', engine: 'opencode', sessionId: 'fixture-session', status: 'running' }]
        : options.leftover ? [{ id: 'leftover', engine: 'opencode' }] : [] }
      ws.send(JSON.stringify({ type: `${frame.type}_result`, payload: { requestId: frame.payload.requestId, ...reply } }))
    })
  })
  let trap: Awaited<ReturnType<typeof tcpTrap>> | undefined
  let served: LocalSocketServer | null = null
  let child: ChildProcess | undefined
  try {
    trap = await tcpTrap()
    if (!options.noDaemon) {
      served = await listenAsDaemon(data, trap.port)
      served.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        upgrades++
        sentCredential ||= req.headers['x-harness-local'] !== undefined
        if (options.rejectUpgrade) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          return
        }
        sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws, req))
      })
    }
    const environment = { ...process.env }
    for (const name of Object.keys(environment)) {
      if (['home', 'userprofile', 'port', 'adapter_data_dir'].includes(name.toLowerCase())) delete environment[name]
    }
    // From cli/, through its tsx, as the install job runs it: `--import` resolves tsx from the working folder.
    child = spawn(process.execPath, ['--import', 'tsx', ...options.faster ? ['--import', fasterClock(options.faster)] : [],
      helper, options.mode ?? 'refused', join(profile, 'project')], {
      cwd: CLI,
      env: { ...environment, HOME: profile, USERPROFILE: profile, PORT: String(trap.port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout!.on('data', chunk => { stdout += chunk })
    child.stderr!.on('data', chunk => { stderr += chunk })
    // A bound only, for tsx's start on the slowest runner (windows-11-arm): a passing run ends on its own.
    const timer = setTimeout(() => child?.kill(), 60_000)
    let code: number | null
    try {
      code = await new Promise<number | null>((resolve, reject) => {
        child!.once('error', reject)
        child!.once('close', resolve)
      })
    } finally { clearTimeout(timer) }
    sentCredential ||= trap.heard.credential
    return { code, stdout, stderr, requests, upgrades, tcpHeard: trap.heard.connections, sentCredential, data, port: trap.port }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    for (const client of sockets.clients) client.terminate()
    await new Promise<void>(resolve => sockets.close(() => resolve()))
    await served?.close()
    const server = trap?.server
    if (server) await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
    rmSync(profile, { recursive: true, force: true })
  }
}

/** What every run must hold: nothing reached the TCP port, and the credential was never sent nor printed. */
function expectNoTcpNoCredential(out: Awaited<ReturnType<typeof run>>) {
  expect(out.tcpHeard, 'connections to the TCP port').toBe(0)
  expect(out.sentCredential, 'an x-harness-local header sent').toBe(false)
  expect(out.stdout + out.stderr).not.toContain(credential)
}

describe('the OpenCode installed-daemon CI helper', { timeout: 90_000 }, () => {
  it('reaches the daemon over its socket or pipe, never the TCP port, and checks the refusal before any pane is left', async () => {
    const out = await run()
    expect(out.code, out.stderr).toBe(0)
    expect(out.stdout).toContain('ok   refused before a pane opened')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list'])
    expect(out.requests[0].payload).toEqual({ machineId: 'fixture-computer', localProtocolVersion: 1 })
    expect(out.requests[1].payload).toMatchObject({ engine: 'opencode', bypassPermission: false })
    expect(out.requests[1].payload).not.toHaveProperty('prompt')
    expectNoTcpNoCredential(out)
  })

  it('reports a real 401 from the daemon', async () => {
    const out = await run({ rejectUpgrade: true })
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('401')
    expect(out.upgrades).toBe(1)
    expect(out.requests).toEqual([])
    expectNoTcpNoCredential(out)
  })

  it.each([{ refusal: 'OTHER_ERROR' }, { leftover: true }])('still rejects an incorrect refusal or a leftover OpenCode pane (%j)', async options => {
    const out = await run(options)
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('FAIL')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list'])
    expectNoTcpNoCredential(out)
  })

  it('preserves bind mode prompt, session binding and deletion', async () => {
    const out = await run({ mode: 'bind' })
    expect(out.code, out.stderr).toBe(0)
    expect(out.stdout).toContain('bound: fixture-agent has session fixture-session')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list', 'agent_delete'])
    expect(out.requests[1].payload).toMatchObject({ engine: 'opencode', prompt: 'Reply with the single word ok.' })
    expect(out.requests[3].payload).toMatchObject({ agentId: 'fixture-agent' })
    expectNoTcpNoCredential(out)
  })

  // Run 46889845591 (windows-e2e, x64): a starved runner's daemon answered no agents_list, and the helper died on that
  // poll's timeout before it said why or deleted the harness, which left OpenCode running.
  it('ends an unanswered poll as not bound, says why and still deletes the harness', async () => {
    // Its 180 s window in 1.8 s; the delete's 60 s bound is then 0.6 s for an answer sent at once.
    const out = await run({ mode: 'bind', unanswered: ['agents_list'], faster: 100 })
    expect(out.code, out.stderr).toBe(1)
    expect(out.stdout).toMatch(/not bound: the daemon did not answer agents_list within \d+ s/)
    expect(out.stdout).toContain('--- memory: ')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list', 'agent_delete'])
    expect(out.requests[3].payload).toMatchObject({ agentId: 'fixture-agent' })
    expectNoTcpNoCredential(out)
  })

  // A daemon that is down must not be waited out on the 15 s open timer, nor looked for on the TCP port.
  it('with no daemon there, ends at once with the reason', async () => {
    const out = await run({ noDaemon: true })
    expect(out.code).toBe(1)
    expect(out.stderr).not.toContain('did not open within')
    if (windows) expect(out.stderr).toContain(NOT_RUNNING)
    else {
      expect(out.stderr).toContain('ENOENT')
      expect(out.stderr).toContain(join(out.data, localSocketName(out.port)))
    }
    expectNoTcpNoCredential(out)
  })

  // Whatever took the pipe's name after the daemon died can accept the upgrade; it cannot prove the token back.
  it.runIf(windows)('sends nothing to a pipe that answers without the daemon\'s proof', async () => {
    const out = await run({ unproven: true })
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('closed before the connection was established')
    expect(out.requests).toEqual([])
    expectNoTcpNoCredential(out)
  })

  it('the install job runs it through tsx from cli/', () => {
    // Each step to the next line indented less than its keys; `\r?` for a CRLF checkout. Through bounded.ps1
    // (windowsCiChecks.spec.ts says why).
    const steps = windowsYml.match(/^ {6}- name: OpenCode[^\n]*\n(?: {8}[^\n]*\n)+/gm) ?? []
    expect(steps.map(step => /-FilePath \(Get-Command node\)\.Source -ArgumentList '--import', 'tsx', 'scripts\/windows-ci\/opencode\.mts', '(\w+)', "\$env:RUNNER_TEMP\\oc-proj"(?: -AlsoEnd [^\n]*)?\r?$/m.exec(step)?.[1]))
      .toEqual(['bind', 'refused'])
    for (const step of steps) expect(step).toMatch(/^ {8}working-directory: cli\r?$/m)
    expect(windowsYml).not.toContain('opencode.mjs')
  })

  // The helper runs on the Windows runners, so this spec is its evidence there too.
  it('runs on the Windows runners', () => {
    expect(windowsRunnerSpecs()).toContain('src/scripts/opencodeCi.spec.ts')
  })
})
