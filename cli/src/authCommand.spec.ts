import { execFileSync, spawn, spawnSync } from 'child_process'
import { createServer, type Server } from 'http'
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it } from 'vitest'
import { useBundledCli } from './__fixtures__/bundledCli.js'
import { FAKE_COMPUTER_NAME } from './__fixtures__/computerNameFake.js'
import { b64d, b64e, fingerprint, newIdentity } from './lib/e2ee/core.js'
import { listenLocalSocket, localSocketPath } from './lib/localSocket.js'

const CLI_ROOT = fileURLToPath(new URL('..', import.meta.url))
// The computer's name is macOS's to give, which a test cannot set: the bundle names it with a fake.
const cli = useBundledCli({ stubs: { 'lib/computerName.ts': fileURLToPath(new URL('./__fixtures__/computerNameFake.ts', import.meta.url)) } })
const FP = /^[0-9A-F]{4}(·[0-9A-F]{4}){3}$/
/** Another program's words: long, with markup and a stack line. None of it may reach a person (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
const dirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  for (const server of servers.splice(0)) {
    // http.Server#close() only stops NEW connections — it waits forever for any keep-alive socket the
    // CLI's own `fetch` left open (undici pools connections for reuse) unless those are force-closed too.
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-cli-auth-'))
  dirs.push(root)
  return root
}

function seedSession(root: string, opts: { expiresInMs?: number; overrides?: Record<string, unknown> } = {}): void {
  const authDir = join(root, 'auth')
  mkdirSync(authDir, { recursive: true })
  writeFileSync(join(authDir, 'session.json'), JSON.stringify({
    version: 1,
    accessToken: 'tok_seeded',
    refreshToken: 'refresh_seeded',
    expiresAt: Date.now() + (opts.expiresInMs ?? 60 * 60_000), // an hour out — accessToken() must not attempt a refresh
    autonomousEnv: 'prod',
    computerId: 'a'.repeat(32),
    machineId: 'm_seeded',
    updatedAt: Date.now(),
    ...opts.overrides,
  }))
}

/** A session.json that is not valid JSON (a write cut off by a crash): a sign-in or a sign-out by hand sets it aside. */
const TORN_SESSION = '{"version":1,"accessTok'
function seedTornSession(root: string): void {
  mkdirSync(join(root, 'auth'), { recursive: true })
  writeFileSync(join(root, 'auth', 'session.json'), TORN_SESSION)
}

function envFor(root: string, backendUrl?: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: root,
    HARNESS_AUTH_DIR: join(root, 'auth'),
    ADAPTER_DATA_DIR: join(root, 'data'),
    ADAPTER_RUNTIME_DIR: join(root, 'runtime'),
    ADAPTER_CLI_DIR: join(root, 'cli'),
    ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id'),
    ADAPTER_UPDATE_DISABLE: 'true',
    // Sign-in should exercise the fake backend, never a developer's Grid binary or its installer.
    HARNESS_GRID_BIN: join(root, 'grid-unavailable'),
    DISABLE_GRID_INSTALL: 'true',
    ...(backendUrl ? { BACKEND_WS_URL: backendUrl } : {}),
  }
}

/** A `grid` that records every call it gets, at the path [envFor] hands the child — for pinning that
 *  signing in to Harness runs none. Returns where the calls land (absent while there were none). */
function recordingGrid(root: string): string {
  const calls = join(root, 'grid-calls')
  writeFileSync(join(root, 'grid-unavailable'), `#!/bin/sh\necho "$*" >> '${calls}'\nexit 0\n`, { mode: 0o755 })
  return calls
}

function runSync(root: string, args: string[], backendUrl?: string) {
  return spawnSync(process.execPath, [cli(), ...args], {
    cwd: CLI_ROOT,
    encoding: 'utf8',
    env: envFor(root, backendUrl),
  })
}

/** Async spawn — REQUIRED (not spawnSync) whenever the child talks back to a fake backend hosted in
 *  this same test process: spawnSync blocks this process's entire event loop until the child exits,
 *  so a fake server living here could never answer the child's request and the pair would deadlock. */
function runAsync(root: string, args: string[], backendUrl?: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli(), ...args], { cwd: CLI_ROOT, env: envFor(root, backendUrl) })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
    child.once('exit', (status) => resolve({ status, stdout, stderr }))
  })
}

/** A minimal fake backend for the two `/api/auth/*` + resolve-computer calls `harness login`/
 *  `auth status` make — real network shape, canned answers, so the CLI's own code runs unmodified.
 *  `routes` stubs any other path (the QR sign-in's `/api/auth/qr/*`). A handler may answer with a
 *  promise, so a test can hold a step open. `calls` records every request in arrival order. */
/** A route's refusal, answered as the backend's own error envelope with [status]. */
class Refusal { constructor(readonly status: number, readonly code: string, readonly message: string) {} }

function fakeBackend(handlers: {
  authorizeNative?: (body: any) => any
  exchange?: (body: any) => any
  resolveComputer?: (body: any) => any
  routes?: Record<string, (body: any) => unknown | Promise<unknown>>
}): Promise<{ server: Server; base: string; calls: Array<{ url: string; body: unknown }> }> {
  const calls: Array<{ url: string; body: unknown }> = []
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) : {}
        calls.push({ url: req.url ?? '', body })
        const send = (data: unknown): void => {
          if (data instanceof Refusal) {
            res.writeHead(data.status, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ success: false, error: { code: data.code, message: data.message } }))
            return
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ success: true, data }))
        }
        const answer = (h: (body: any) => unknown): void => { void Promise.resolve(h(body)).then(send) }
        if (req.url === '/api/auth/authorize-native' && handlers.authorizeNative) { answer(handlers.authorizeNative); return }
        if (req.url === '/api/auth/exchange' && handlers.exchange) { answer(handlers.exchange); return }
        if (req.url === '/api/machines/resolve-computer' && handlers.resolveComputer) { answer(handlers.resolveComputer); return }
        const route = req.url ? handlers.routes?.[req.url] : undefined
        if (route) { answer(route); return }
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: { message: 'not stubbed' } }))
      })
    })
    servers.push(server)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ server, base: `http://127.0.0.1:${port}`, calls })
    })
  })
}

/** Resolves [value] after [ms] — a backend step that takes a moment, so a test can act inside it. */
function later<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

const identityFile = (root: string): string => join(root, 'data', 'e2e', 'identity.json')

/** This machine's device key, as the daemon would have written it; returns its fingerprint. */
function seedIdentity(root: string): { pub: string; fp: string } {
  const id = newIdentity()
  mkdirSync(join(root, 'data', 'e2e'), { recursive: true })
  writeFileSync(identityFile(root), JSON.stringify({ priv: b64e(id.priv), pub: b64e(id.pub) }))
  return { pub: b64e(id.pub), fp: fingerprint(id.pub) }
}

/** The fingerprint of whatever identity.json holds now. */
function fingerprintOnDisk(root: string): string {
  const raw = JSON.parse(readFileSync(identityFile(root), 'utf8')) as { pub: string }
  return fingerprint(b64d(raw.pub))
}

/** The account's device log as this machine verified it: `active` and `removed` pubs only. */
function seedDevLog(root: string, active: string[], removed: string[]): void {
  mkdirSync(join(root, 'data', 'e2e'), { recursive: true })
  const member = (pub: string) => ({ pub, kind: 'machine', machineId: 'm_seeded', label: 'box', addedAt: Date.now() - 86_400_000, seq: 1 })
  writeFileSync(join(root, 'data', 'e2e', 'devlog.json'), JSON.stringify({
    state: { acct: 'acct', head: { seq: 1, hash: 'h' }, hashes: ['h'], active: Object.fromEntries(active.map((p) => [p, member(p)])), removed },
    recent: [], frozen: null, notifiedUpTo: 1,
  }))
}

describe.skipIf(process.platform === 'win32')('harness status connection settings', () => {
  function statusRoot(): string {
    // macOS limits Unix socket paths to 104 bytes; its usual TMPDIR is already long.
    const root = mkdtempSync('/tmp/hstat-')
    dirs.push(root)
    return root
  }
  it.each([true, false])('reports the running daemon environment when caller signed in is %s', async callerSignedIn => {
    const root = statusRoot()
    if (callerSignedIn) seedSession(root)
    const data = join(root, 'data')
    mkdirSync(data)
    writeFileSync(join(data, 'adapter.pid'), String(process.pid))
    const socket = await listenLocalSocket((_req, res) => res.end(JSON.stringify({
      version: '0.3.40-dev.fixture', connected: true, signedIn: true, sessions: [],
      backendUrl: 'wss://daemon.example', autonomousEnv: 'stag', dataDir: '/daemon/state', authDir: '/daemon/auth',
    })), localSocketPath(data, Number(process.env.PORT ?? 18473))!)
    try {
      const result = await runAsync(root, ['status'], 'wss://caller.example')
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('wss://daemon.example')
      expect(result.stdout).toMatch(/account\s+stag/)
      expect(result.stdout).toContain('running · backend connected')
      expect(result.stdout).toContain('/daemon/state')
      expect(result.stdout).toContain('/daemon/auth')
      expect(result.stdout).not.toContain('caller.example')
    } finally { await socket.close() }
  })

  it('works with an older daemon without guessing its missing account environment', async () => {
    const root = statusRoot()
    seedSession(root)
    const data = join(root, 'data')
    mkdirSync(data)
    writeFileSync(join(data, 'adapter.pid'), String(process.pid))
    const socket = await listenLocalSocket((_req, res) => res.end(JSON.stringify({
      version: '0.3.40', connected: true, sessions: [], backendUrl: 'wss://older.example',
    })), localSocketPath(data, Number(process.env.PORT ?? 18473))!)
    try {
      const result = await runAsync(root, ['status'], 'wss://caller.example')
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('wss://older.example')
      expect(result.stdout).toMatch(/account\s+unknown/)
      expect(result.stdout).not.toContain('caller.example')
    } finally { await socket.close() }
  })
})

// 10-27: a desktop test ran the real `harness logout` with no person anywhere near it, and signed the whole Mac
// out, every agent on it with it. The sign-in goes only when a person asks: at a terminal, or through the
// desktop app's sign-out button, which says so with a flag. Every removal is logged with who asked.
describe('signing out takes a person', () => {
  const sessionFile = (root: string): string => join(root, 'auth', 'session.json')
  const logFile = (root: string): string => join(root, 'data', 'harness.log')

  it.each([['logout'], ['reset']])('%s with no terminal and no flag refuses, and keeps the sign-in', (command) => {
    const root = tempRoot()
    seedSession(root)

    const result = runSync(root, [command])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('--from-sign-out-button')
    expect(existsSync(sessionFile(root))).toBe(true)
  })

  it('reset logs its removal though it empties the data folder that holds harness.log', () => {
    const root = tempRoot()
    seedSession(root)

    const result = runSync(root, ['reset', '--from-sign-out-button'])

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(sessionFile(root))).toBe(false)
    expect(readFileSync(logFile(root), 'utf8')).toMatch(/\[auth\] sign-in removed · reason=reset · asked=sign-out button/)
  })

  it('logout from the sign-out button signs out, and harness.log names what asked and its parent', () => {
    const root = tempRoot()
    seedSession(root)

    const result = runSync(root, ['logout', '--from-sign-out-button'])

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(sessionFile(root))).toBe(false)
    const line = readFileSync(logFile(root), 'utf8').split('\n').find((l) => l.includes('[auth]'))
    expect(line).toContain('sign-in removed')
    expect(line).toContain('reason=logout')
    expect(line).toContain('asked=sign-out button')
    expect(line).toContain(`parent=${process.pid}`)
    // The parent's program: here, the node running this suite.
    expect(line).toContain(process.execPath.split('/').pop()!)
  })

  // Kept aside, a session nobody can read would keep its refresh token past the sign-out.
  it('logout over a session that cannot be read deletes it', () => {
    const root = tempRoot()
    seedTornSession(root)

    const result = runSync(root, ['logout', '--from-sign-out-button'])

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(sessionFile(root))).toBe(false)
    expect(existsSync(`${sessionFile(root)}.unreadable`)).toBe(false)
  })
})

describe('harness auth status --json', () => {
  it('reports loggedIn:false with no saved session, and never touches the network', () => {
    const root = tempRoot()
    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1') // port 1: would fail fast if ever called
    expect(result.status).toBe(0)
    // The computer id travels even signed out: the daemon serves this computer under it until a
    // sign-in hands out a machineId, and the app keys the local machine by whichever it is told.
    const body = JSON.parse(result.stdout.trim()) as { loggedIn: boolean; computerId?: string }
    expect(body.loggedIn).toBe(false)
    expect(body.computerId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('falls back to human text without --json', () => {
    const root = tempRoot()
    const result = runSync(root, ['auth', 'status'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Not signed in')
  })

  it('tells a computer signed in by QR that billing still needs a Google or Apple sign-in, and grid does not', () => {
    // A Harness-issued sign-in now goes to grid like any other (autonomous-grid ADR 0046), so naming
    // grid here would send the person to sign in again for nothing. Billing's Autonomous service
    // still cannot take one.
    const root = tempRoot()
    seedSession(root, { overrides: { accessToken: `hna_${'Q'.repeat(43)}`, method: 'qr' } })
    const result = runSync(root, ['auth', 'status'], 'http://127.0.0.1:1')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('by your phone')
    expect(result.stdout).toContain('Billing needs a Google or Apple sign-in: harness login --force')
    expect(result.stdout).not.toMatch(/grid/i)
  })

  it('reports loggedIn:true from a saved, non-expiring session without a network round trip', () => {
    const root = tempRoot()
    seedSession(root)
    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({
      loggedIn: true,
      computerId: 'a'.repeat(32),
      machineId: 'm_seeded',
      autonomousEnv: 'prod',
      expiresAt: expect.any(Number),
      method: 'sso',
    })
  })

  it('reports loggedIn:true and offline:true when the token needs a refresh the service cannot serve', () => {
    // Near expiry forces a refresh; port 1 refuses it. That is a signed-in computer with no network —
    // not a signed-out one. It used to read as loggedIn:false and send the desktop app to a login
    // screen that could not have succeeded without the network either.
    const root = tempRoot()
    seedSession(root, { expiresInMs: 30_000 })
    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: true, offline: true, machineId: 'm_seeded' })
  })

  // 10-27: nothing automatic deletes the sign-in any more; it is kept, marked signed out (lib/authSession.ts
  // `markSignedOut`), and the app is told which kind so it can say what happens next.
  it('a sign-in whose refresh was refused reports signed out, waiting for a refresh, and keeps it', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { signedOut: { at: 1, reason: 'refresh-refused' } } })
    const backend = await fakeBackend({ routes: { '/api/auth/refresh': () => new Refusal(401, 'REFRESH_TOKEN_INVALID', 'expired') } })

    const result = await runAsync(root, ['auth', 'status', '--json'], backend.base)

    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: false, signedOut: 'pending-refresh' })
    expect(backend.calls.map((c) => c.url)).toEqual(['/api/auth/refresh'])
    expect(existsSync(join(root, 'auth', 'session.json'))).toBe(true)
  })

  it('a refused refresh the service now renews signs the computer back in', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { signedOut: { at: 1, reason: 'refresh-refused' } } })
    const backend = await fakeBackend({ routes: { '/api/auth/refresh': () => ({ token: 'tok_renewed', refreshToken: 'refresh_2', expiresIn: 3600 }) } })

    const result = await runAsync(root, ['auth', 'status', '--json'], backend.base)

    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: true, machineId: 'm_seeded' })
    expect(JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))).not.toHaveProperty('signedOut')
  })

  it('a revoked sign-in reports signed out, waiting for a sign-in, and asks the network nothing', () => {
    const root = tempRoot()
    seedSession(root, { overrides: { signedOut: { at: 1, reason: 'revoked' } } })

    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1')

    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: false, signedOut: 'waiting-for-sign-in' })
  })

  it('carries this machine\'s fingerprint when its key is on disk', () => {
    const root = tempRoot()
    seedSession(root)
    const { fp } = seedIdentity(root)
    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: true, fingerprint: fp })
    expect(fp).toMatch(FP)
  })

  // Each source-CLI startup gets its own test deadline. Combining two launches
  // under one five-second limit repeatedly timed out on the shared CI runner.
  it.each([
    { state: 'signed out', signedIn: false },
    { state: 'signed in', signedIn: true },
  ])('leaves fingerprint out and never creates a key while $state', ({ signedIn }) => {
    const root = tempRoot()
    if (signedIn) seedSession(root)
    const result = runSync(root, ['auth', 'status', '--json'], 'http://127.0.0.1:1')
    expect(result.status).toBe(0)
    const body = JSON.parse(result.stdout.trim())
    expect(body.loggedIn).toBe(signedIn)
    expect(body).not.toHaveProperty('fingerprint')
    expect(existsSync(identityFile(root))).toBe(false)
  })
})

describe('harness status — device row', () => {
  const deviceLine = (stdout: string): string | undefined => stdout.split('\n').find((l) => /^\s+device\s/.test(l))

  it('says the key is in the account when the device log holds it', () => {
    const root = tempRoot()
    seedSession(root)
    const { pub, fp } = seedIdentity(root)
    seedDevLog(root, [pub], [])
    const result = runSync(root, ['status'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('○ stopped')
    // A stopped daemon's block says how to start it, never that it runs in the background (infoBlockFooter.ts).
    expect(result.stdout).toContain('  start with: harness start')
    expect(result.stdout).not.toContain('running in background')
    expect(deviceLine(result.stdout)).toBe(`   device     ${fp}  (in your account)`)
    // After `machine` (when named) and before `version`.
    const lines = result.stdout.split('\n')
    expect(lines.findIndex((l) => l.includes('device     '))).toBeLessThan(lines.findIndex((l) => /^\s+version\s/.test(l)))
  })

  it('says the key was removed when the log took it out', () => {
    const root = tempRoot()
    seedSession(root)
    const { pub, fp } = seedIdentity(root)
    seedDevLog(root, [], [pub])
    expect(deviceLine(runSync(root, ['status']).stdout)).toBe(`   device     ${fp}  (removed — run harness login)`)
  })

  it('says not registered yet with a key and no device log', () => {
    const root = tempRoot()
    seedSession(root)
    const { fp } = seedIdentity(root)
    expect(deviceLine(runSync(root, ['status']).stdout)).toBe(`   device     ${fp}  (not registered yet)`)
  })

  it('says removed with only a retired key on disk, and makes no new one', () => {
    const root = tempRoot()
    seedSession(root)
    mkdirSync(join(root, 'data', 'e2e'), { recursive: true })
    writeFileSync(join(root, 'data', 'e2e', 'identity.json.removed-1'), '{}')
    expect(deviceLine(runSync(root, ['status']).stdout)).toBe('   device     (removed — run harness login)')
    expect(existsSync(identityFile(root))).toBe(false)
  })

  it('prints no device row with no key at all, and makes no new one', () => {
    const root = tempRoot()
    seedSession(root)
    const result = runSync(root, ['status'])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('○ stopped')
    expect(deviceLine(result.stdout)).toBeUndefined()
    expect(existsSync(identityFile(root))).toBe(false)
  })

  it('says removed after being removed from the account, which also signed this machine out', () => {
    // The daemon spends the key (identity.json → .removed-*) and clears the session in one go.
    const root = tempRoot()
    mkdirSync(join(root, 'data', 'e2e'), { recursive: true })
    writeFileSync(join(root, 'data', 'e2e', 'identity.json.removed-1'), '{}')
    const result = runSync(root, ['status'])
    expect(result.status).toBe(0)
    expect(deviceLine(result.stdout)).toBe('   device     (removed — run harness login)')
    expect(existsSync(identityFile(root))).toBe(false)
  })

  it('says nothing about the account once signed out, even if the last account\'s log is still on disk', () => {
    // logout leaves devlog.json behind; reading it as "in your account" would be false.
    const root = tempRoot()
    const { pub } = seedIdentity(root)
    seedDevLog(root, [pub], [])
    const result = runSync(root, ['status'])
    expect(result.status).toBe(0)
    expect(deviceLine(result.stdout)).toBeUndefined()
  })
})

/** A `harness … --json` child driven the way the desktop app drives it: stdin left open (closing it is
 *  the app going away), stdout read one JSON line at a time. */
function jsonChild(root: string, backendUrl: string, args: string[]) {
  const child = spawn(process.execPath, [cli(), ...args], { cwd: CLI_ROOT, env: envFor(root, backendUrl) })
  const lines: Record<string, unknown>[] = []
  const waiters: Array<(line: Record<string, unknown>) => void> = []
  let buffer = ''
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString()
    while (buffer.includes('\n')) {
      const idx = buffer.indexOf('\n')
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const parsed = JSON.parse(line) as Record<string, unknown>
      const waiter = waiters.shift()
      if (waiter) waiter(parsed)
      else lines.push(parsed)
    }
  })
  const exit = new Promise<number | null>((resolve) => child.once('exit', resolve))
  // 'exit' can beat the last of stdout; 'close' is when every line is in.
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  return {
    child,
    exit,
    next: (): Promise<Record<string, unknown>> => {
      const queued = lines.shift()
      return queued ? Promise.resolve(queued) : new Promise((resolve) => waiters.push(resolve))
    },
    /** Every line not yet taken by `next`, once the child's output has ended. */
    rest: async (): Promise<Record<string, unknown>[]> => { await closed; return lines.splice(0) },
  }
}

describe('harness login --json', () => {
  it('a sign-in whose app has gone stops and frees the lock; the one waiting on it says so, then goes on', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({
      authorizeNative: () => ({ authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' }),
    })
    const first = jsonChild(root, base, ['login', '--force', '--json'])
    expect(await first.next()).toMatchObject({ type: 'authorize_url' })
    // A second sign-in while the first waits on its browser: it waits on the spawn lock, and says so
    // where the app reads — not only on stderr, which left a sign-in screen blank (2026-10-01).
    const second = jsonChild(root, base, ['login', '--force', '--json'])
    expect(await second.next()).toEqual({ type: 'waiting', message: expect.stringContaining('Another sign-in') })
    // The first one's app goes away (quit, restart): its end of stdin closes, and the sign-in stops.
    first.child.stdin.end()
    expect(await first.next()).toMatchObject({ type: 'result', status: 'error', code: 'CANCELLED' })
    expect(await first.exit).toBe(1)
    expect(await second.next()).toMatchObject({ type: 'authorize_url' })
    second.child.kill()
    await second.exit
  }, 30_000)

  /** The QR backend for a sign-in that waits on a phone which never answers. */
  const pendingQr = () => ({
    '/api/auth/qr/start': () => ({ code: 'hnq_x', pollToken: 'hnp_poll', expiresIn: 120 }),
    '/api/auth/qr/poll': () => ({ status: 'pending' }),
    '/api/auth/qr/cancel': () => ({ cancelled: true }),
  })

  it('a QR sign-in whose app goes away while it waits on the phone says CANCELLED and takes its code back', async () => {
    // Left running, the code would stay scannable on a screen nobody is watching, and the sign-in
    // would hold the spawn lock for minutes.
    const root = tempRoot()
    const { base, calls } = await fakeBackend({ routes: pendingQr() })
    const login = jsonChild(root, base, ['login', '--force', '--qr', '--json'])
    expect(await login.next()).toMatchObject({ type: 'qr' })
    login.child.stdin.end()
    expect(await login.next()).toMatchObject({ type: 'result', status: 'error', code: 'CANCELLED' })
    expect(await login.exit).toBe(1)
    expect(calls).toContainEqual({ url: '/api/auth/qr/cancel', body: { pollToken: 'hnp_poll' } })
  }, 30_000)

  it('a QR sign-in names the computer as its person named it', async () => {
    const root = tempRoot()
    const { base, calls } = await fakeBackend({ routes: pendingQr() })
    const login = jsonChild(root, base, ['login', '--force', '--qr', '--json'])
    expect(await login.next()).toMatchObject({ type: 'qr' })
    login.child.kill('SIGTERM')
    await login.exit
    expect(calls.find((c) => c.url === '/api/auth/qr/start')?.body).toMatchObject({ label: FAKE_COMPUTER_NAME })
  }, 30_000)

  it('a QR sign-in stopped by SIGTERM while it waits on the phone takes its code back', async () => {
    // The app's Cancel and its quit both send SIGTERM; the code must not outlive either.
    const root = tempRoot()
    const { base, calls } = await fakeBackend({ routes: pendingQr() })
    const login = jsonChild(root, base, ['login', '--force', '--qr', '--json'])
    expect(await login.next()).toMatchObject({ type: 'qr' })
    login.child.kill('SIGTERM')
    expect(await login.exit).toBe(1)
    expect(calls).toContainEqual({ url: '/api/auth/qr/cancel', body: { pollToken: 'hnp_poll' } })
  }, 30_000)

  it.each([['removed', false], ['on the list', true]])('a new sign-in with a key %s already shows no code: another may take its place', async (_name, active) => {
    const root = tempRoot()
    const { pub } = seedIdentity(root)
    seedDevLog(root, active ? [pub] : [], active ? [] : [pub])
    const { base } = await fakeBackend({
      routes: {
        '/api/auth/qr/start': () => ({ code: 'hnq_x', pollToken: 'hnp_poll', expiresIn: 120 }),
        '/api/auth/qr/poll': () => ({ status: 'approved', email: 'dee@example.com' }),
        '/api/auth/qr/claim': () => ({ token: 'tok_qr', refreshToken: 'r', expiresIn: 3600, email: 'dee@example.com' }),
        '/api/auth/me': () => ({ user: { id: 'acct_qr' } }),
      },
      resolveComputer: () => ({ machine: { machineId: 'm_qr' } }),
    })
    const login = jsonChild(root, base, ['login', '--force', '--qr', '--json'])
    expect(await login.next()).toMatchObject({ type: 'qr' })
    expect(await login.next()).toMatchObject({ type: 'confirm' })
    login.child.stdin.write('yes\n')
    expect(await login.next()).toEqual({ type: 'result', status: 'success', email: 'dee@example.com' })
    expect(await login.exit).toBe(0)
  })

  it('a QR sign-in the person said yes to finishes though its app goes away right after', async () => {
    // Once the person has said yes the sign-in is theirs: the session write is quick, and taking the
    // code back then would race its claim and leave them signed out for no reason.
    const root = tempRoot()
    const { base, calls } = await fakeBackend({
      routes: {
        '/api/auth/qr/start': () => ({ code: 'hnq_x', pollToken: 'hnp_poll', expiresIn: 120 }),
        '/api/auth/qr/poll': () => ({ status: 'approved', email: 'dee@example.com' }),
        '/api/auth/qr/claim': () => ({ token: 'tok_qr', refreshToken: 'r', expiresIn: 3600, email: 'dee@example.com' }),
        '/api/auth/qr/cancel': () => ({ cancelled: true }),
        '/api/auth/me': () => ({ user: { id: 'acct_qr' } }),
      },
      // Held open so the app's pipe has closed well before the sign-in is done.
      resolveComputer: () => later(500, { machine: { machineId: 'm_qr' } }),
    })
    const login = jsonChild(root, base, ['login', '--force', '--qr', '--json'])
    expect(await login.next()).toMatchObject({ type: 'qr' })
    expect(await login.next()).toEqual({ type: 'confirm', email: 'dee@example.com' })
    login.child.stdin.end('yes\n')
    expect(await login.next()).toEqual({ type: 'result', status: 'success', email: 'dee@example.com', fingerprint: expect.stringMatching(FP) })
    expect(await login.exit).toBe(0)
    const session = JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8')) as Record<string, unknown>
    // A sign-in by hand: a sign-in epoch of its own, which the device key log keeps its marks by.
    // And the account it was made to, which lets the device key log start over for it at any time.
    expect(session).toMatchObject({ accessToken: 'tok_qr', method: 'qr', signInEpoch: expect.stringMatching(/^[0-9a-f]{32}@\d+$/), signInAcct: 'acct_qr' })
    expect(calls.map((c) => c.url)).not.toContain('/api/auth/qr/cancel')
  }, 30_000)

  it('reports an expired spoken-code claim as EXPIRED after the person says yes', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({
      routes: {
        '/api/auth/qr/start': () => ({ code: 'hnq_x', pollToken: 'hnp_poll', expiresIn: 120, spokenCode: '12345678' }),
        '/api/auth/qr/poll': () => ({ status: 'approved', email: 'dee@example.com' }),
        '/api/auth/qr/claim': () => new Refusal(401, 'QR_INVALID', 'Nothing to claim: scan again.'),
        '/api/auth/qr/cancel': () => ({ cancelled: true }),
      },
    })
    const login = jsonChild(root, base, ['login', '--force', '--code', '--json'])
    expect(await login.next()).toEqual({ type: 'code', code: '12345678', expiresIn: 120 })
    expect(await login.next()).toEqual({ type: 'confirm', email: 'dee@example.com' })
    login.child.stdin.end('yes\n')
    expect(await login.next()).toMatchObject({ type: 'result', status: 'error', code: 'EXPIRED' })
    expect(await login.exit).toBe(1)
    expect(existsSync(join(root, 'auth', 'session.json'))).toBe(false)
  }, 30_000)

  it('already signed in, an app that closes its pipe at once still gets the one success line', async () => {
    // Nothing waits on a person here, so the app going away is no reason to stop: the answer it
    // asked for is already on its way, and a CANCELLED here would read as a failed sign-in.
    const root = tempRoot()
    seedSession(root)
    const { base } = await fakeBackend({
      resolveComputer: () => later(500, { machine: { machineId: 'm_seeded' } }),
    })
    const login = jsonChild(root, base, ['login', '--json'])
    login.child.stdin.end()
    expect(await login.next()).toEqual({ type: 'result', status: 'success', alreadySignedIn: true, fingerprint: expect.stringMatching(FP) })
    expect(await login.exit).toBe(0)
    expect(await login.rest()).toEqual([])
  }, 15_000)

  it('already-signed-in short-circuit emits a single success result line', async () => {
    const root = tempRoot()
    seedSession(root)
    const gridCalls = recordingGrid(root)
    const { base, calls } = await fakeBackend({
      resolveComputer: () => ({ machine: { machineId: 'm_seeded' } }),
      routes: { '/api/auth/me': () => ({ user: { id: 'acct_other' } }) },
    })
    const result = await runAsync(root, ['login', '--json'], base)
    expect(result.status).toBe(0)
    // Not a sign-in by hand: the account it was made to is not asked again, nor written.
    expect(calls.map((c) => c.url)).not.toContain('/api/auth/me')
    expect(JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))).not.toHaveProperty('signInAcct')
    const lines = result.stdout.trim().split('\n').map((l) => JSON.parse(l))
    // Harness only: grid is an add-on, signed in the first time a grid feature is used — so the line
    // says nothing about grid, and not one `grid` command ran, though a `grid` was right there.
    expect(lines).toEqual([{ type: 'result', status: 'success', alreadySignedIn: true, fingerprint: expect.stringMatching(FP) }])
    expect(existsSync(gridCalls)).toBe(false)
  })

  it('emits a BACKEND_ERROR result line (not a stack trace) when authorize-native is unreachable', async () => {
    const root = tempRoot()
    const result = await runAsync(root, ['login', '--json'], 'http://127.0.0.1:1')
    expect(result.status).toBe(1)
    const lines = result.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    expect(lines).toEqual([{ type: 'result', status: 'error', code: 'BACKEND_ERROR', message: 'Could not reach Harness. Check the connection and try again.' }])
  })

  it('every refusal under --json is a fixed line, never the backend\'s or SSO\'s words (#5366)', async () => {
    const signedIn = { token: 'tok_new', refreshToken: 'refresh_new', expiresIn: 3600, autonomousEnv: 'prod' }
    const rows: Array<{ where: string; seeded?: boolean; fake: Parameters<typeof fakeBackend>[0]; landing?: string; result: Record<string, unknown> }> = [
      { where: 'already signed in', seeded: true, fake: { resolveComputer: () => new Refusal(503, 'UNAVAILABLE', OUTSIDE) },
        result: { code: 'BACKEND_ERROR', message: 'Harness answered 503. Try again shortly.' } },
      { where: 'authorize', fake: { authorizeNative: () => new Refusal(502, 'SSO_FAILED', OUTSIDE) },
        result: { code: 'BACKEND_ERROR', message: 'Harness answered 502. Try again shortly.' } },
      { where: 'callback', fake: {}, landing: `?error=${encodeURIComponent(OUTSIDE)}`,
        result: { code: 'CALLBACK_ERROR', message: 'Sign-in failed in the browser. Try again.' } },
      { where: 'exchange', fake: { exchange: () => new Refusal(502, 'SSO_FAILED', OUTSIDE) }, landing: '?code=code_123&state=state_456',
        result: { code: 'EXCHANGE_FAILED', message: 'Harness answered 502. Try again shortly.' } },
      { where: 'machine', fake: { exchange: () => signedIn, resolveComputer: () => new Refusal(503, 'UNAVAILABLE', OUTSIDE) }, landing: '?code=code_123&state=state_456',
        result: { code: 'BACKEND_ERROR', message: 'Harness answered 503. Try again shortly.' } },
    ]
    for (const row of rows) {
      const root = tempRoot()
      if (row.seeded) seedSession(root)
      let redirectUri = ''
      const { base } = await fakeBackend({
        authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
        ...row.fake,
      })
      const login = jsonChild(root, base, ['login', '--json'])
      let stderr = ''
      login.child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
      const lines: Record<string, unknown>[] = []
      if (row.landing) {
        lines.push(await login.next())
        expect(lines[0], row.where).toMatchObject({ type: 'authorize_url' })
        await fetch(`${redirectUri}${row.landing}`)
      }
      const result = await login.next()
      expect(result, row.where).toEqual({ type: 'result', status: 'error', ...row.result })
      expect(await login.exit, row.where).toBe(1)
      lines.push(result, ...await login.rest())
      expect(JSON.stringify(lines), row.where).not.toContain('OUTSIDE-WORDS-5366')
      expect(stderr, row.where).not.toContain('OUTSIDE-WORDS-5366')
    }
  }, 60_000)

  it('names the account the person chose and the surface that asked, and nothing it was not told', async () => {
    // `--google` / `--apple` are what the app's two buttons and the terminal picker send; a client
    // that predates them sends neither and still gets the sign-in page's own chooser. The surface
    // is the auth-service client the sign-in is made as: the terminal's, or the desktop app's.
    for (const [flags, expected] of [
      [['--google'], { provider: 'google', clientId: 'harness-cli' }],
      [['--apple', '--entry-point=desktop'], { provider: 'apple', clientId: 'harness-desktop' }],
      [[], { provider: undefined, clientId: 'harness-cli' }],
    ] as const) {
      let body: Record<string, unknown> = {}
      const { base } = await fakeBackend({
        authorizeNative: (sent) => { body = sent; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      })
      const login = jsonChild(tempRoot(), base, ['login', '--force', ...flags, '--json'])
      const page = await login.next()
      expect(page).toMatchObject({ type: 'authorize_url' })
      // This backend's page does not name the account (one from before `provider`): the page the
      // browser is sent to names it all the same.
      expect(new URL(String(page.url)).searchParams.get('provider')).toBe(expected.provider ?? null)
      expect(body.provider).toBe(expected.provider)
      expect(body.clientId).toBe(expected.clientId)
      login.child.kill()
      await login.exit
    }
  }, 30_000)

  it('keeps the client the backend exchanged as — not the one it asked for — with the session', async () => {
    // A refresh has to name the client the tokens were issued to. A backend from before the
    // clients were split exchanges as its configured one and names none: the session keeps none.
    for (const [answered, kept] of [['harness-cli', 'harness-cli'], [undefined, undefined], ['someone-else', undefined]] as const) {
      const root = tempRoot()
      let redirectUri = ''
      const { base } = await fakeBackend({
        authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
        exchange: () => ({ token: 'tok_new', refreshToken: 'refresh_new', expiresIn: 3600, autonomousEnv: 'prod', ...(answered ? { clientId: answered } : {}) }),
        resolveComputer: () => ({ machine: { machineId: 'm_new' } }),
      })
      const login = jsonChild(root, base, ['login', '--google', '--json'])
      expect(await login.next()).toMatchObject({ type: 'authorize_url' })
      await fetch(`${redirectUri}?code=code_123&state=state_456`)
      expect(await login.next()).toMatchObject({ type: 'result', status: 'success' })
      await login.exit
      const session = JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8')) as Record<string, unknown>
      expect(session.clientId).toBe(kept)
      // `/api/auth/me` is not answered here: the sign-in goes on, with no account recorded.
      expect(session).not.toHaveProperty('signInAcct')
    }
  }, 45_000)

  it('drives the full loopback flow: emits authorize_url, then a success result once the callback lands', async () => {
    const root = tempRoot()
    let capturedRedirectUri = ''
    const { base } = await fakeBackend({
      authorizeNative: (body) => { capturedRedirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      exchange: () => ({ token: 'tok_new', refreshToken: 'refresh_new', expiresIn: 3600, autonomousEnv: 'prod' }),
      resolveComputer: () => ({ machine: { machineId: 'm_new' } }),
      routes: { '/api/auth/me': () => ({ user: { id: 'acct_new' } }) },
    })

    const gridCalls = recordingGrid(root)
    const child = spawn(process.execPath, [cli(), 'login', '--json'], {
      cwd: CLI_ROOT,
      env: envFor(root, base),
    })
    let stdout = ''
    const lines: Record<string, unknown>[] = []
    const gotUrl = new Promise<void>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
        while (stdout.includes('\n')) {
          const idx = stdout.indexOf('\n')
          const line = stdout.slice(0, idx).trim()
          stdout = stdout.slice(idx + 1)
          if (line) { lines.push(JSON.parse(line)); resolve() }
        }
      })
    })

    await gotUrl
    expect(lines[0]).toEqual({ type: 'authorize_url', url: 'https://sso.example.test/authorize?tx=abc' })
    expect(capturedRedirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)

    // Simulate the browser completing SSO: hit this CLI's own loopback callback server.
    await fetch(`${capturedRedirectUri}?code=code_123&state=state_456`)

    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve))
    expect(exitCode).toBe(0)
    // Drain any trailing buffered line after exit.
    if (stdout.trim()) lines.push(JSON.parse(stdout.trim()))
    // Same contract as the already-signed-in line: a fresh Harness sign-in signs in to Harness alone.
    expect(lines[1]).toEqual({ type: 'result', status: 'success', fingerprint: expect.stringMatching(FP) })
    expect(lines[1].fingerprint).toBe(fingerprintOnDisk(root))
    expect(existsSync(gridCalls)).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))).toMatchObject({ machineId: 'm_new', signInAcct: 'acct_new' })
  }, 15_000)

  it('a login over a session that cannot be read signs in', async () => {
    const root = tempRoot()
    seedTornSession(root)
    let redirectUri = ''
    const { base } = await fakeBackend({
      authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      exchange: () => ({ token: 'tok_new', refreshToken: 'refresh_new', expiresIn: 3600, autonomousEnv: 'prod' }),
      resolveComputer: () => ({ machine: { machineId: 'm_new' } }),
    })

    const login = jsonChild(root, base, ['login', '--google', '--json'])
    expect(await login.next()).toMatchObject({ type: 'authorize_url' })
    await fetch(`${redirectUri}?code=code_123&state=state_456`)
    expect(await login.next()).toMatchObject({ type: 'result', status: 'success' })
    expect(await login.exit).toBe(0)

    expect(JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))).toMatchObject({ accessToken: 'tok_new', machineId: 'm_new' })
    expect(existsSync(join(root, 'auth', 'session.json.unreadable'))).toBe(false)
  }, 30_000)

  it('already signed in with no key yet: makes the key and reports its fingerprint', async () => {
    const root = tempRoot()
    seedSession(root)
    const { base } = await fakeBackend({ resolveComputer: () => ({ machine: { machineId: 'm_seeded' } }) })
    expect(existsSync(identityFile(root))).toBe(false)
    const result = await runAsync(root, ['login', '--json'], base)
    expect(result.status).toBe(0)
    const [line] = result.stdout.trim().split('\n').map((l) => JSON.parse(l))
    expect(line.fingerprint).toBe(fingerprintOnDisk(root))
  })

  it('already signed in with a key: reports that key, not a new one', async () => {
    const root = tempRoot()
    seedSession(root)
    const { fp } = seedIdentity(root)
    const { base } = await fakeBackend({ resolveComputer: () => ({ machine: { machineId: 'm_seeded' } }) })
    const result = await runAsync(root, ['login', '--json'], base)
    const [line] = result.stdout.trim().split('\n').map((l) => JSON.parse(l))
    expect(line).toEqual({ type: 'result', status: 'success', alreadySignedIn: true, fingerprint: fp })
    expect(fingerprintOnDisk(root)).toBe(fp)
  })
})

const quote = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`
/** `script(1)` gives the CLI a terminal without node-pty (as devicesCommand.spec.ts does); anything else skips. */
const HAS_SCRIPT = (process.platform === 'darwin' || process.platform === 'linux') && spawnSync('sh', ['-c', 'command -v script && command -v mkfifo'], { stdio: 'ignore' }).status === 0

/**
 * `harness login [args]` with stdin a terminal, as over SSH, and its stdout and stderr each a pipe of their own, so
 * what the CLI writes is read apart from the terminal's echo of what is typed. [paste] is typed at once, as a paste the
 * terminal holds until the CLI reads it. `open` and `xdg-open` are no-ops: no browser opens on the computer running
 * the test.
 */
function loginAtTerminal(root: string, backendUrl: string, args: string[], paste: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'harness-cli-tty-'))
  dirs.push(dir)
  const [keyboard, out, err] = ['keyboard', 'out', 'err'].map((name) => join(dir, name))
  for (const fifo of [keyboard, out, err]) execFileSync('mkfifo', [fifo])
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  for (const opener of ['open', 'xdg-open']) writeFileSync(join(bin, opener), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const cmd = `${[process.execPath, cli(), 'login', ...args].map(quote).join(' ')} >${quote(out)} 2>${quote(err)}`
  const script = process.platform === 'darwin' ? `script -q /dev/null sh -c ${quote(cmd)}` : `script -qec ${quote(cmd)} /dev/null`
  const env = { ...envFor(root, backendUrl), PATH: `${bin}:${process.env.PATH ?? ''}` }
  return new Promise((resolve) => {
    // The keyboard is a FIFO piped in by cat: BSD script refuses a socket or a FIFO as stdin, not a pipe.
    const child = spawn('sh', ['-c', `cat ${quote(keyboard)} | ${script}`], { cwd: CLI_ROOT, env, stdio: ['ignore', 'ignore', 'ignore'] })
    const keys = createWriteStream(keyboard)
    keys.on('error', () => {})
    keys.write(`${paste}\n`)
    let stdout = ''
    let stderr = ''
    // Apple's script writes ^D at once on end-of-input, ahead of a line it still queues, so the keyboard closes only
    // once the CLI is done (#5857).
    createReadStream(out).on('data', (c) => { stdout += c.toString() }).on('end', () => keys.end())
    createReadStream(err).on('data', (c) => { stderr += c.toString() })
    child.once('close', (status) => { keys.destroy(); resolve({ status, stdout, stderr }) })
  })
}

describe('harness login (human)', () => {
  // A pasted URL's `?error=` is anyone's words: it only picks a fixed line (#5366). A terminal takes a line of at
  // most 1024 bytes, so the pasted marker is the outside text's first 300 characters, encoded.
  it.skipIf(!HAS_SCRIPT)('a pasted URL whose ?error= holds outside words says a fixed line, never those words (#5366)', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({ authorizeNative: () => ({ authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' }) })
    const result = await loginAtTerminal(root, base, ['--google'], `http://127.0.0.1:1/callback?error=${encodeURIComponent(OUTSIDE.slice(0, 300))}`)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('✗ Sign-in failed in the browser. Try again.')
    expect(result.stdout + result.stderr).not.toContain('OUTSIDE-WORDS-5366')
  }, 30_000)

  it('without --json, a refusal is one line on stderr, never the backend\'s words (#5366)', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({ authorizeNative: () => new Refusal(502, 'SSO_FAILED', OUTSIDE) })
    const result = await runAsync(root, ['login'], base)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('✗ Harness answered 502. Try again shortly.')
    expect(result.stderr).not.toContain('Failed to start adapter')
    expect(result.stdout + result.stderr).not.toContain('OUTSIDE-WORDS-5366')
  })

  it('already signed in: names this machine and its key code, then the start hint', async () => {
    const root = tempRoot()
    seedSession(root)
    const { fp } = seedIdentity(root)
    const { base } = await fakeBackend({ resolveComputer: () => ({ machine: { machineId: 'm_seeded' } }) })
    const result = await runAsync(root, ['login'], base)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`  ✓ Already signed in — this machine is "${hostname().slice(0, 60)}" · ${fp}\n    Run \`harness start\` to connect this computer.`)
  })
})

describe('harness login --ticket', () => {
  const claimed = () => ({ token: 'tok_box', refreshToken: 'r', expiresIn: 3600, email: 'dee@example.com' })

  it('spends the ticket and signs the box in, with nothing to scan or confirm', async () => {
    const root = tempRoot()
    const { base, calls } = await fakeBackend({
      routes: { '/api/auth/qr/claim': claimed, '/api/auth/me': () => ({ user: { id: 'acct_box' } }) },
      resolveComputer: () => ({ machine: { machineId: 'm_box' } }),
    })
    const result = await runAsync(root, ['login', '--ticket=hnp_ticket', '--json'], base)
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({ type: 'result', status: 'success', email: 'dee@example.com', fingerprint: expect.stringMatching(FP) })
    expect(calls).toContainEqual({ url: '/api/auth/qr/claim', body: { pollToken: 'hnp_ticket' } })
    expect(calls.map((c) => c.url)).not.toContain('/api/auth/qr/start')
    expect(JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))).toMatchObject({ accessToken: 'tok_box', method: 'qr', machineId: 'm_box', signInAcct: 'acct_box' })
  }, 30_000)

  it('resolving the machine names the computer as its person named it', async () => {
    const root = tempRoot()
    const { base, calls } = await fakeBackend({
      routes: { '/api/auth/qr/claim': claimed, '/api/auth/me': () => ({ user: { id: 'acct_box' } }) },
      resolveComputer: () => ({ machine: { machineId: 'm_box' } }),
    })
    const result = await runAsync(root, ['login', '--ticket=hnp_ticket', '--json'], base)
    expect(result.status, result.stderr).toBe(0)
    expect(calls.find((c) => c.url === '/api/machines/resolve-computer')?.body).toMatchObject({ label: FAKE_COMPUTER_NAME })
  }, 30_000)

  it('refuses on a computer that is already signed in, even with --force, and leaves the ticket unspent', async () => {
    const root = tempRoot()
    seedSession(root)
    const { base, calls } = await fakeBackend({ routes: { '/api/auth/qr/claim': claimed } })
    const result = await runAsync(root, ['login', '--force', '--ticket=hnp_ticket', '--json'], base)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ type: 'result', status: 'error', code: 'ALREADY_SIGNED_IN' })
    expect(calls).toEqual([])
  }, 30_000)

  it('a spent ticket stays a sign-in when the machine lookup fails, so the daemon still moves onto the account', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({
      routes: { '/api/auth/qr/claim': claimed },
      resolveComputer: () => new Refusal(503, 'UNAVAILABLE', 'try later'),
    })
    const result = await runAsync(root, ['login', '--ticket=hnp_ticket', '--json'], base)
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ type: 'result', status: 'success', email: 'dee@example.com' })
    // The backend's words are not shown: the machine lookup's refusal is a fixed line (#5366).
    expect(result.stdout + result.stderr).not.toContain('try later')
    const saved = JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8')) as Record<string, unknown>
    expect(saved).toMatchObject({ accessToken: 'tok_box', method: 'qr' })
    expect(saved).not.toHaveProperty('machineId')
  }, 30_000)

  it('a machine lookup refused after the ticket is spent says a fixed line, never the backend\'s words (#5366)', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({
      routes: { '/api/auth/qr/claim': claimed },
      resolveComputer: () => new Refusal(503, 'UNAVAILABLE', OUTSIDE),
    })
    const result = await runAsync(root, ['login', '--ticket=hnp_ticket', '--json'], base)
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({ type: 'result', status: 'success', email: 'dee@example.com', fingerprint: expect.stringMatching(FP) })
    expect(result.stderr).toContain('(machine id not resolved yet — Harness answered 503. Try again shortly.;')
    expect(result.stdout + result.stderr).not.toContain('OUTSIDE-WORDS-5366')
  }, 30_000)

  it('says TICKET_INVALID for a ticket the backend refuses, and writes no session', async () => {
    const root = tempRoot()
    const { base } = await fakeBackend({ routes: { '/api/auth/qr/claim': () => new Refusal(401, 'QR_INVALID', 'Nothing to claim: scan again.') } })
    const result = await runAsync(root, ['login', '--ticket=hnp_spent', '--json'], base)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ type: 'result', status: 'error', code: 'TICKET_INVALID' })
    expect(existsSync(join(root, 'auth', 'session.json'))).toBe(false)
  }, 30_000)
})

// Ken (GO 10-28): people sign in through SSO once; after that this computer holds a Harness session (backend
// lib/ssoSession.ts), so an ordinary request never waits on the account service. Nobody signed in today is signed out.
describe('a Harness session in place of SSO tokens', () => {
  const HNA = `hna_${'a'.repeat(43)}`
  const HNR = `hnr_${'b'.repeat(43)}`
  const sessionOnDisk = (root: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, 'auth', 'session.json'), 'utf8'))
  // The sign-in's own calls: `auth status` may also ask other routes (the models list) on its own.
  const authCalls = (calls: Array<{ url: string; body: unknown }>) => calls.filter((c) => c.url.startsWith('/api/auth/'))
  // The backend's answer to a renewal: a Harness session when asked for one, the SSO tokens as before otherwise.
  const renewal = (body: any) => body.harnessSession
    ? { token: HNA, refreshToken: HNR, expiresIn: 3600, kind: 'computer', autonomousEnv: 'prod', harnessSession: true }
    : { token: 'tok_renewed', refreshToken: 'refresh_2', expiresIn: 3600 }

  // Dee's open-at-once (reviews of #2617): a kept profile is trusted on the machine id being the signed-in account's.
  describe('a machine lookup that outlives its sign-in', () => {
    const swapped = { accessToken: 'tok_next', refreshToken: 'refresh_next', signInEpoch: 'next@2', signInAcct: 'acct-next' }

    it('a sign-out and a new sign-in while it is out: the old answer writes nothing', async () => {
      const root = tempRoot()
      seedSession(root, { overrides: { signInEpoch: 'first@1', signInAcct: 'acct-first', machineId: 'm_first' } })
      const backend = await fakeBackend({
        resolveComputer: () => {
          // What the new account's sign-in leaves on disk, before the old lookup's answer comes back.
          seedSession(root, { overrides: { ...swapped, machineId: undefined } })
          return { machine: { machineId: 'm_of_the_old_account' } }
        },
      })
      const result = await runAsync(root, ['login', '--json'], backend.base)
      expect(result.stdout + result.stderr).not.toContain('SSO session disappeared')
      expect(sessionOnDisk(root)).toMatchObject(swapped)
      expect(sessionOnDisk(root)).not.toHaveProperty('machineId')
    }, 30_000)

    it('the same sign-in, refreshed while it is out: the answer is kept', async () => {
      const root = tempRoot()
      seedSession(root, { overrides: { signInEpoch: 'first@1', machineId: 'm_first' } })
      const backend = await fakeBackend({
        resolveComputer: () => {
          seedSession(root, { overrides: { signInEpoch: 'first@1', accessToken: 'tok_refreshed', refreshToken: 'refresh_refreshed', machineId: 'm_first' } })
          return { machine: { machineId: 'm_new' } }
        },
      })
      const result = await runAsync(root, ['login', '--json'], backend.base)
      expect(result.status, result.stderr).toBe(0)
      expect(sessionOnDisk(root)).toMatchObject({ accessToken: 'tok_refreshed', machineId: 'm_new', signInEpoch: 'first@1' })
    }, 30_000)
  })

  it('a sign-in from before the upgrade stays signed in, and its next renewal moves it to a Harness session', async () => {
    const root = tempRoot()
    // Exactly what today's CLI writes after an SSO sign-in from the desktop app, its access token about to run out.
    seedSession(root, { expiresInMs: 30_000, overrides: { clientId: 'harness-desktop', signInEpoch: 'e1@1' } })
    const backend = await fakeBackend({ routes: { '/api/auth/refresh': renewal } })

    const result = await runAsync(root, ['auth', 'status', '--json'], backend.base)

    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ loggedIn: true, machineId: 'm_seeded' })
    expect(authCalls(backend.calls)).toEqual([{ url: '/api/auth/refresh', body: {
      refreshToken: 'refresh_seeded', autonomousEnv: 'prod', clientId: 'harness-desktop',
      harnessSession: { kind: 'computer', label: FAKE_COMPUTER_NAME },
    } }])
    // The same sign-in, now holding the Harness session's tokens; nothing else about it changed.
    expect(sessionOnDisk(root)).toMatchObject({
      accessToken: HNA, refreshToken: HNR, computerId: 'a'.repeat(32), machineId: 'm_seeded', signInEpoch: 'e1@1',
    })
    expect(sessionOnDisk(root)).not.toHaveProperty('signedOut')
    // No token is printed.
    for (const token of [HNA, HNR, 'refresh_seeded', 'tok_seeded']) expect(result.stdout + result.stderr).not.toContain(token)
  })

  it('a Harness session renews as one, asking for nothing more; a QR sign-in never asks', async () => {
    for (const overrides of [{ refreshToken: HNR }, { method: 'qr', refreshToken: 'refresh_qr' }]) {
      const root = tempRoot()
      seedSession(root, { expiresInMs: 30_000, overrides })
      const backend = await fakeBackend({ routes: { '/api/auth/refresh': renewal } })
      await runAsync(root, ['auth', 'status', '--json'], backend.base)
      expect(authCalls(backend.calls).map((c) => c.body)).toEqual([expect.not.objectContaining({ harnessSession: expect.anything() })])
    }
  }, 30_000)

  it('signing in asks for a Harness session for this computer, and keeps what the backend gave', async () => {
    const root = tempRoot()
    let redirectUri = ''
    let exchanged: any = null
    const { base } = await fakeBackend({
      authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      exchange: (body) => { exchanged = body; return { token: HNA, refreshToken: HNR, expiresIn: 3600, kind: 'computer', autonomousEnv: 'prod', harnessSession: true } },
      resolveComputer: () => ({ machine: { machineId: 'm_new' } }),
    })
    const login = jsonChild(root, base, ['login', '--google', '--json'])
    expect(await login.next()).toMatchObject({ type: 'authorize_url' })
    await fetch(`${redirectUri}?code=code_123&state=state_456`)
    expect(await login.next()).toMatchObject({ type: 'result', status: 'success' })
    await login.exit
    expect(exchanged).toMatchObject({ code: 'code_123', harnessSession: { kind: 'computer', label: FAKE_COMPUTER_NAME } })
    expect(sessionOnDisk(root)).toMatchObject({ accessToken: HNA, refreshToken: HNR, machineId: 'm_new' })
  }, 30_000)

  it('signing out ends the Harness session on the server too', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { accessToken: HNA, refreshToken: HNR } })
    const backend = await fakeBackend({ routes: { '/api/auth/revoke': () => ({ revoked: true }) } })

    const result = await runAsync(root, ['logout', '--from-sign-out-button'], backend.base)

    expect(result.status, result.stderr).toBe(0)
    expect(authCalls(backend.calls)).toEqual([{ url: '/api/auth/revoke', body: { refreshToken: HNR } }])
    expect(existsSync(join(root, 'auth', 'session.json'))).toBe(false)
    expect(result.stdout + result.stderr).not.toContain(HNR)
  })

  it('signing out still signs out when the server cannot be reached, and says the server sign-out is pending', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { accessToken: HNA, refreshToken: HNR } })

    const result = await runAsync(root, ['logout', '--from-sign-out-button'], 'http://127.0.0.1:1')

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(root, 'auth', 'session.json'))).toBe(false)
    expect(result.stdout + result.stderr).toMatch(/could not end this sign-in on the server/i)
    expect(result.stdout + result.stderr).not.toContain(HNR)
  })

  it('a sign-in SSO has not confirmed for 7 days says "sign in again", and is kept, not signed out', async () => {
    const root = tempRoot()
    seedSession(root, { expiresInMs: 30_000, overrides: { accessToken: HNA, refreshToken: HNR } })
    const backend = await fakeBackend({ routes: {
      '/api/auth/refresh': () => new Refusal(403, 'SIGN_IN_AGAIN', 'Sign in again: this sign-in could not be confirmed with your Autonomous account for 7 days'),
    } })

    const json = await runAsync(root, ['auth', 'status', '--json'], backend.base)
    expect(JSON.parse(json.stdout.trim())).toMatchObject({ loggedIn: false, signedOut: 'sign-in-again' })
    // Kept as it was: not marked signed out, so SSO coming back renews it.
    expect(sessionOnDisk(root)).toMatchObject({ accessToken: HNA, refreshToken: HNR })
    expect(sessionOnDisk(root)).not.toHaveProperty('signedOut')

    const text = await runAsync(root, ['auth', 'status'], backend.base)
    expect(text.stdout).toMatch(/sign in again.*harness login/i)
  })

  it('recovers from "sign in again": harness login opens a fresh sign-in that replaces the stuck one', async () => {
    const root = tempRoot()
    // A Harness session SSO has not confirmed for 7 days: every renewal answers "sign in again".
    seedSession(root, { expiresInMs: 30_000, overrides: { accessToken: HNA, refreshToken: HNR } })
    const NEW_HNA = `hna_${'f'.repeat(43)}`
    const NEW_HNR = `hnr_${'g'.repeat(43)}`
    let redirectUri = ''
    const backend = await fakeBackend({
      authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      exchange: () => ({ token: NEW_HNA, refreshToken: NEW_HNR, expiresIn: 3600, kind: 'computer', autonomousEnv: 'prod', harnessSession: true }),
      resolveComputer: () => ({ machine: { machineId: 'm_seeded' } }),
      routes: {
        '/api/auth/refresh': () => new Refusal(403, 'SIGN_IN_AGAIN', 'Sign in again'),
        '/api/auth/revoke': () => ({ revoked: true }),
      },
    })

    // What the message says to run: plain `harness login`, no flag.
    const login = jsonChild(root, backend.base, ['login', '--google', '--json'])
    expect(await login.next()).toMatchObject({ type: 'authorize_url' })
    await fetch(`${redirectUri}?code=code_123&state=state_456`)
    expect(await login.next()).toMatchObject({ type: 'result', status: 'success' })
    await login.exit

    // The stuck session is replaced, and ended on the server; the computer is signed in again.
    expect(sessionOnDisk(root)).toMatchObject({ accessToken: NEW_HNA, refreshToken: NEW_HNR })
    expect(authCalls(backend.calls).filter((c) => c.url === '/api/auth/revoke')).toEqual([{ url: '/api/auth/revoke', body: { refreshToken: HNR } }])
    const status = await runAsync(root, ['auth', 'status', '--json'], backend.base)
    expect(JSON.parse(status.stdout.trim())).toMatchObject({ loggedIn: true })
  }, 30_000)

  it('reset ends the Harness session on the server too', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { accessToken: HNA, refreshToken: HNR } })
    const backend = await fakeBackend({ routes: { '/api/auth/revoke': () => ({ revoked: true }) } })

    const result = await runAsync(root, ['reset', '--from-sign-out-button'], backend.base)

    expect(result.status, result.stderr).toBe(0)
    expect(authCalls(backend.calls)).toEqual([{ url: '/api/auth/revoke', body: { refreshToken: HNR } }])
  })

  it('login --force ends the previous Harness session once the new sign-in is in', async () => {
    const root = tempRoot()
    seedSession(root, { overrides: { accessToken: HNA, refreshToken: HNR } })
    const NEW_HNR = `hnr_${'d'.repeat(43)}`
    let redirectUri = ''
    const backend = await fakeBackend({
      authorizeNative: (body) => { redirectUri = body.redirectUri; return { authorizeUrl: 'https://sso.example.test/authorize?tx=abc', tx: 'tx_abc' } },
      exchange: () => ({ token: `hna_${'e'.repeat(43)}`, refreshToken: NEW_HNR, expiresIn: 3600, kind: 'computer', autonomousEnv: 'prod', harnessSession: true }),
      resolveComputer: () => ({ machine: { machineId: 'm_new' } }),
      routes: { '/api/auth/revoke': () => ({ revoked: true }) },
    })
    const login = jsonChild(root, backend.base, ['login', '--force', '--google', '--json'])
    expect(await login.next()).toMatchObject({ type: 'authorize_url' })
    await fetch(`${redirectUri}?code=code_123&state=state_456`)
    expect(await login.next()).toMatchObject({ type: 'result', status: 'success' })
    await login.exit
    expect(sessionOnDisk(root)).toMatchObject({ refreshToken: NEW_HNR })
    expect(authCalls(backend.calls).filter((c) => c.url === '/api/auth/revoke')).toEqual([{ url: '/api/auth/revoke', body: { refreshToken: HNR } }])
  }, 30_000)

  it('signing out of an SSO sign-in asks the server nothing, as before', async () => {
    const root = tempRoot()
    seedSession(root)
    const backend = await fakeBackend({ routes: { '/api/auth/revoke': () => ({ revoked: true }) } })

    const result = await runAsync(root, ['logout', '--from-sign-out-button'], backend.base)

    expect(result.status, result.stderr).toBe(0)
    expect(authCalls(backend.calls)).toEqual([])
  })
})
