import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'

const helper = join(process.cwd(), 'scripts', 'windows-ci', 'opencode.mjs')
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

/** Stop only the ChildProcess this fixture started; an exit event, not kill's return value, confirms teardown. */
async function stopFixture(child: ReturnType<typeof spawn> | undefined): Promise<boolean> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return true
  child.on('error', () => {}) // A failed kill remains unconfirmed until the exit wait settles.
  const exited = new Promise<boolean>(resolve => {
    const done = () => { clearTimeout(timer); child.removeListener('exit', done); resolve(true) }
    const timer = setTimeout(() => { child.removeListener('exit', done); resolve(false) }, 5_000)
    child.once('exit', done)
  })
  try { child.kill('SIGKILL') } catch { /* The exit wait, not a successful kill request, is the proof. */ }
  return exited
}

/** The real helper, an isolated installed profile, and a credential-protected disposable daemon protocol. */
async function run(options: {
  credential?: string | null
  rejectUpgrade?: boolean
  stallUpgrade?: boolean
  missingSocket?: boolean
  deleteError?: boolean
  noSession?: boolean
  logs?: boolean
  failDiagnostics?: boolean
  refusal?: string
  leftover?: boolean
  mode?: 'refused' | 'bind' | 'logs'
  denseLogs?: boolean
  tinyLogs?: boolean
  stallDiagnostics?: boolean
  linkedLogs?: boolean
  malformedList?: boolean
  listResult?: Record<string, unknown>
  /** Requests the daemon never answers. */
  unanswered?: string[]
  /** How many times faster than the host's the helper's clock runs. */
  faster?: number
} = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'opencode-ci-'))
  const root = join(profile, '.harness')
  const data = join(root, 'cli', 'data')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'computer-id'), 'fixture-computer\n')
  const file = join(data, 'hook-credential')
  const given = options.credential === undefined ? `${credential}\n` : options.credential
  if (given !== null) writeFileSync(file, given, { mode: 0o600 })
  const logs = join(profile, '.local', 'share', 'opencode', 'log')
  mkdirSync(logs, { recursive: true })
  if (options.logs) {
    // A sparse tail fixture exceeds the read budget, and a link must not expose another file's content.
    writeFileSync(join(logs, 'large.log'), options.tinyLogs ? 'warn' : 'private prompt '.repeat(100_000) + '\nerror token=' + credential)
    const outside = join(profile, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'outside.log'), 'PRIVATE_SENTINEL')
    // Junctions do not require symlink privilege on the hosted Windows runners.
    symlinkSync(outside, join(logs, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    if (options.denseLogs) for (let i = 0; i < 300; i++) writeFileSync(join(logs, `entry-${i}.txt`), 'private')
    else for (let i = 0; i < 12; i++) writeFileSync(join(logs, `extra-${i}.log`), options.tinyLogs ? 'warn' : 'warn '.repeat(10_000))
  }
  if (options.linkedLogs) {
    const outside = join(profile, 'linked-outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.log'), 'error PRIVATE_SENTINEL')
    rmSync(logs, { recursive: true })
    symlinkSync(outside, logs, process.platform === 'win32' ? 'junction' : 'dir')
  }
  const requests: Frame[] = []
  let upgrades = 0
  const server = createServer()
  const connections = new Set<import('node:net').Socket>()
  server.on('connection', socket => { connections.add(socket); socket.on('close', () => connections.delete(socket)) })
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    upgrades++
    if (options.stallUpgrade) return
    if (options.rejectUpgrade || req.headers['x-harness-local'] !== credential) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws, req))
  })
  sockets.on('connection', ws => {
    ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as Frame
      requests.push(frame)
      if (options.unanswered?.includes(frame.type)) return
      if (frame.type === 'machine_select') {
        ws.send(JSON.stringify({ type: 'connected', payload: { machineId: 'fixture-computer' } }))
        return
      }
      let reply: Record<string, unknown> = {}
      if (frame.type === 'agent_create') reply = options.mode === 'bind'
        ? { agent: { id: 'fixture-agent', launch: { state: 'ready' } } }
        : { error: options.refusal ?? 'ENGINE_LAUNCH_REFUSED', detail: sentence }
      if (frame.type === 'agents_list') reply = { agents: options.mode === 'bind'
        ? [{ id: 'fixture-agent', engine: 'opencode', sessionId: options.noSession ? null : 'fixture-session', status: 'running' }]
        : options.leftover ? [{ id: 'leftover', engine: 'opencode' }] : [] }
      if (frame.type === 'agents_list' && options.listResult) reply = options.listResult
      if (frame.type === 'agents_list' && options.malformedList) reply = { agents: 42 }
      if (frame.type === 'agent_delete') {
        // This file cannot contribute to a diagnostic read made before the delete.
        writeFileSync(join(logs, 'deleted.log'), 'error: deletion reached\n')
        if (options.failDiagnostics) { rmSync(logs, { recursive: true }); writeFileSync(logs, 'not a directory') }
        if (options.deleteError) reply = { error: 'FIXTURE_DELETE_FAILURE', detail: credential }
      }
      ws.send(JSON.stringify({ type: `${frame.type}_result`, payload: { requestId: frame.payload.requestId, ...reply } }))
    })
  })
  let child: ReturnType<typeof spawn> | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('fixture has no TCP address')
    if (options.missingSocket) await new Promise<void>(resolve => server.close(() => resolve()))
    const environment = { ...process.env }
    for (const name of Object.keys(environment)) {
      if (['home', 'userprofile', 'port', 'adapter_data_dir'].includes(name.toLowerCase())) delete environment[name]
    }
    const stall = `data:text/javascript,${encodeURIComponent(
      "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; fs.promises.opendir = () => new Promise(() => {}); syncBuiltinESMExports()"
    )}`
    // Install the fail-safe before the accelerated test clock; it is independent of the code being tested.
    const failsafe = `data:text/javascript,${encodeURIComponent("setTimeout(() => process.exit(97), 10000).unref()")}`
    child = spawn(process.execPath, ['--import', failsafe, ...options.faster ? ['--import', fasterClock(options.faster)] : [],
      ...options.stallDiagnostics ? ['--import', stall] : [],
      helper, options.mode ?? 'refused', join(profile, 'project')], {
      env: { ...environment, HOME: profile, USERPROFILE: profile, PORT: String(address.port) },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    let stdout = '', stderr = ''
    child.stdout!.on('data', chunk => { stdout = (stdout + chunk).slice(0, 128 * 1024) })
    child.stderr!.on('data', chunk => { stderr = (stderr + chunk).slice(0, 128 * 1024) })
    const code = await new Promise<number | null>((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer)
        child!.removeListener('error', failed)
        child!.removeListener('close', closed)
      }
      const failed = (error: Error) => { clear(); reject(error) }
      const closed = (code: number | null) => { clear(); resolve(code) }
      const timer = setTimeout(() => { clear(); reject(new Error('fixture helper completion timed out')) }, 8_000)
      child!.once('error', failed)
      child!.once('close', closed)
    })
    const summaryPath = join(profile, 'project', 'opencode-diagnostics.txt')
    const summary = existsSync(summaryPath) ? readFileSync(summaryPath, 'utf8') : ''
    return { code, stdout, stderr, requests, upgrades, summary, credentialAfter: existsSync(file) ? readFileSync(file, 'utf8') : null }
  } finally {
    const childExited = await stopFixture(child)
    for (const client of sockets.clients) client.terminate()
    for (const socket of connections) socket.destroy()
    server.closeAllConnections()
    let timer: ReturnType<typeof setTimeout> | undefined
    const closed = await Promise.race([
      Promise.all([
        new Promise<void>(resolve => sockets.close(() => resolve())),
        new Promise<void>(resolve => server.close(() => resolve())),
      ]).then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2_000) }),
    ])
    clearTimeout(timer)
    if (!childExited || !closed) throw new Error(`fixture teardown unconfirmed; profile preserved at ${profile}`)
    rmSync(profile, { recursive: true, force: true })
  }
}

describe('the OpenCode installed-daemon CI helper', { timeout: 20_000 }, () => {
  it('authenticates with the installed credential and validates refusal before any pane is left', async () => {
    const out = await run()
    expect(out.code, out.stderr).toBe(0)
    expect(out.stdout).toContain('ok   refused before a pane opened')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list'])
    expect(out.requests[0].payload).toEqual({ machineId: 'fixture-computer', localProtocolVersion: 1 })
    expect(out.requests[1].payload).toMatchObject({ engine: 'opencode', bypassPermission: false })
    expect(out.requests[1].payload).not.toHaveProperty('prompt')
    expect(out.credentialAfter).toBe(`${credential}\n`)
    expect(out.stdout + out.stderr).not.toContain(credential)
  })

  it.each([null, 'not-a-valid-credential\n'])('refuses a missing or malformed credential without creating one (%s)', async given => {
    const out = await run({ credential: given })
    expect(out.code).toBe(1)
    expect(out.stderr).toMatch(/valid local credential/i)
    expect(out.upgrades).toBe(0)
    expect(out.requests).toEqual([])
    expect(out.credentialAfter).toBe(given)
  })

  it('reports a real HTTP 401 response rather than calling the live server absent', async () => {
    const out = await run({ rejectUpgrade: true })
    expect(out.code).toBe(1)
    expect(out.stderr).toContain('401')
    expect(out.stderr).not.toContain('no daemon on')
    expect(out.upgrades).toBe(1)
    expect(out.requests).toEqual([])
    expect(out.stdout + out.stderr).not.toContain(credential)
  })

  it.each([{ refusal: 'OTHER_ERROR' }, { leftover: true }])('still rejects incorrect refusal or a leftover OpenCode pane (%j)', async options => {
    const out = await run(options)
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('FAIL')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list'])
  })

  it('preserves bind mode prompt, session binding and deletion', async () => {
    const out = await run({ mode: 'bind' })
    expect(out.code, out.stderr).toBe(0)
    expect(out.stdout).toContain('bound: fixture-agent has session fixture-session')
    expect(out.requests.map(frame => frame.type)).toEqual(['machine_select', 'agent_create', 'agents_list', 'agent_delete'])
    expect(out.requests[1].payload).toMatchObject({ engine: 'opencode', prompt: 'Reply with the single word ok.' })
    expect(out.requests[3].payload).toMatchObject({ agentId: 'fixture-agent' })
    expect(out.stdout + out.stderr).not.toContain(credential)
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
  })
})


describe('bounded probe failures and cleanup', { timeout: 20_000 }, () => {
  it.each([
    { missingSocket: true }, { stallUpgrade: true }, { unanswered: ['machine_select'] },
    { unanswered: ['agent_create'] },
  ])('bounds a missing/unanswered socket or request, without guessing an owned id (%j)', async options => {
    const out = await run({ mode: 'bind', faster: 100, ...options })
    expect(out.code, out.stderr).toBe(1)
    expect(out.requests.some(frame => frame.type === 'agent_delete')).toBe(false)
    expect(out.stdout + out.stderr).not.toContain(credential)
  })

  it('deletes before reading diagnostics; no raw prompts or credentials are printed', async () => {
    const out = await run({ mode: 'bind', unanswered: ['agents_list'], faster: 100 })
    expect(out.code).toBe(1)
    expect(out.stdout.indexOf('deleted fixture-agent')).toBeLessThan(out.stdout.indexOf('--- memory:'))
    expect(out.stdout).toContain('error=1')
    expect(out.stdout + out.stderr).not.toContain('deletion reached')
  })

  it.each([false, true])('makes delete failure nonzero and preserves any bind failure (%s)', async noSession => {
    const out = await run({ mode: 'bind', deleteError: true, noSession, faster: 100 })
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('not deleted fixture-agent')
    if (noSession) expect(out.stdout).toContain('not bound')
    expect(out.stdout + out.stderr).not.toContain(credential)
    expect(out.requests.filter(frame => frame.type === 'agent_delete')).toHaveLength(1)
  })

  it('bounds an unanswered delete and leaves the primary failure visible', async () => {
    const out = await run({ mode: 'bind', unanswered: ['agents_list', 'agent_delete'], faster: 100 })
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('not bound')
    expect(out.stdout).toContain('not deleted fixture-agent')
  })

  it('limits directory entries and log bytes without following links or printing content', async () => {
    const out = await run({ mode: 'bind', unanswered: ['agents_list'], logs: true, denseLogs: true, faster: 100 })
    expect(out.code).toBe(1)
    expect(out.requests.at(-1)?.type).toBe('agent_delete')
    expect(out.stdout.length).toBeLessThan(10_000)
    expect(out.stdout).toMatch(/diagnostics: entries=\d+ files=\d+ bytes=\d+/)
    const [, entries, files, bytes] = out.stdout.match(/diagnostics: entries=(\d+) files=(\d+) bytes=(\d+)/)!
    expect(Number(entries)).toBeGreaterThan(0)
    expect(Number(entries)).toBeLessThanOrEqual(256)
    expect(Number(files)).toBeLessThanOrEqual(8)
    expect(Number(bytes)).toBeLessThanOrEqual(65536)
    for (const secret of [credential, 'PRIVATE_SENTINEL', 'private prompt']) expect(out.stdout + out.stderr).not.toContain(secret)
  })

  it('keeps cleanup and the primary failure when diagnostics cannot read their directory', async () => {
    const out = await run({ mode: 'bind', unanswered: ['agents_list'], failDiagnostics: true, faster: 100 })
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('deleted fixture-agent')
    expect(out.stdout).toContain('not bound')
  })

  it.each([false, true])('uses the same bounded collector for workflow artifacts, with no daemon or raw content (%s)', async tinyLogs => {
    const out = await run({ mode: 'logs', logs: true, tinyLogs })
    expect(out.code, out.stderr).toBe(0)
    expect(out.requests).toEqual([])
    expect(out.upgrades).toBe(0)
    if (tinyLogs) expect(out.summary).toContain('files=8')
    else {
      expect(out.summary).toContain('bytes=65536')
      expect(out.summary).toContain('tail=16384')
    }
    expect(out.summary.length).toBeLessThan(10_000)
    for (const secret of [credential, 'PRIVATE_SENTINEL', 'private prompt', 'outside.log', 'large.log']) {
      expect(out.summary + out.stdout + out.stderr).not.toContain(secret)
    }
  })

  it('returns within the diagnostic time budget when directory I/O never answers, after deleting', async () => {
    const out = await run({ mode: 'bind', unanswered: ['agents_list'], stallDiagnostics: true, faster: 100 })
    expect(out.code).toBe(1)
    expect(out.stdout).toContain('deleted fixture-agent')
    expect(out.stdout).toContain('diagnostics: entries=0 files=0 bytes=0')
    expect(out.requests.filter(frame => frame.type === 'agent_delete')).toHaveLength(1)
  })


  it('rejects a junction or symlink at the log root without reading outside it', async () => {
    const out = await run({ mode: 'logs', linkedLogs: true })
    expect(out.code).toBe(0)
    expect(out.summary).toContain('files=0 bytes=0')
    expect(out.summary).not.toContain('PRIVATE_SENTINEL')
  })

  it('still deletes the returned id when an unexpected list result throws', async () => {
    const out = await run({ mode: 'bind', malformedList: true })
    expect(out.code).toBe(1)
    expect(out.requests.at(-1)?.type).toBe('agent_delete')
    expect(out.stdout).toContain('deleted fixture-agent')
  })

})


describe('the required ARM refusal list check', () => {
  it.each([{ error: 'FIXTURE_LIST_FAILURE', detail: credential }, {}, { agents: null }, { agents: 42 }])(
    'fails closed on an error, missing or non-array list (%j)', async listResult => {
      const out = await run({ mode: 'refused', listResult })
      expect(out.code).toBe(1)
      expect(out.stdout).toContain('FAIL could not verify the OpenCode harness list')
      expect(out.stdout).not.toContain('ok   refused')
      expect(out.stdout + out.stderr).not.toContain(credential)
    })

  it.each([
    { agents: [], code: 0 },
    { agents: [{ id: 'leftover', engine: 'opencode' }], code: 1 },
  ])('accepts an empty list but fails for a leftover ($code)', async ({ agents, code }) => {
    const out = await run({ mode: 'refused', listResult: { agents } })
    expect(out.code).toBe(code)
    expect(out.stdout).toContain(code ? 'FAIL the refusal left' : 'ok   refused')
  })
})
