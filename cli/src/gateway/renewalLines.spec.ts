/**
 * What the daemon's log says of a sign-in that is not renewed and of a link that is back: each reason once, how long the
 * link was away, and nothing of the account, the server or its words. The real session manager and link against a server
 * of the test's own on loopback, under a made-up name, on the test's own clock.
 */
import dns from 'node:dns'
import { once } from 'node:events'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'

const authDir = mkdtempSync(join(tmpdir(), 'harness-renewal-lines-'))
process.env.HARNESS_AUTH_DIR = authDir
const { env } = await import('../config/env.js')
const { AuthSessionManager } = await import('../lib/authRefresh.js')
const { clearAuthSession, writeAuthSession } = await import('../lib/authSession.js')
const { waitForReady } = await import('../lib/daemonLaunch.js')
const { UpstreamLink } = await import('./upstream.js')

const HOST = 'planted-host.test'
const REFRESH_TOKEN = 'planted-refresh-token'
const ACCESS_TOKEN = 'planted-access-token'
const SERVER_SAYS = 'planted words of the server'
const START = Date.UTC(2026, 0, 1)

/** How the backend is met: its name not found, a refusal of the renewal, or up. */
type Backend = 'no name' | 'unavailable' | 'invalid' | 'sign in again' | 'up'
const REFUSALS = {
  unavailable: [503, 'AUTH_SERVICE_UNAVAILABLE'], invalid: [401, 'REFRESH_TOKEN_INVALID'], 'sign in again': [403, 'SIGN_IN_AGAIN'],
} as const

const originalUrl = env.BACKEND_WS_URL
const systemLookup = dns.lookup
let backend: Backend
/** Whether the backend refuses the link's token, whatever its sign-in says. */
let tokenRefused: boolean
let renewed: number
let server: Server
let sockets: WebSocketServer
let link: InstanceType<typeof UpstreamLink>
let lines: string[]
let up: boolean
let revoked: number
/** Times the link was told down: each failed try, and each loss. */
let downs: number

beforeEach(async () => {
  backend = 'up'
  tokenRefused = false
  up = false
  renewed = revoked = downs = 0
  lines = []
  sockets = new WebSocketServer({ noServer: true })
  server = createServer((request, response) => {
    request.resume()
    response.setHeader('content-type', 'application/json')
    if (backend === 'up') {
      response.end(JSON.stringify({ success: true, data: { token: `${ACCESS_TOKEN}-${++renewed}`, expiresIn: 3600 } }))
      return
    }
    const [status, code] = REFUSALS[backend as keyof typeof REFUSALS]
    response.writeHead(status).end(JSON.stringify({ error: { code, message: SERVER_SAYS } }))
  })
  server.on('upgrade', (request, socket, head) => {
    if (tokenRefused) { socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); return }
    sockets.handleUpgrade(request, socket, head, () => {})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  env.BACKEND_WS_URL = `ws://${HOST}:${port}`
  vi.spyOn(dns, 'lookup').mockImplementation(((host: string, options: { all?: boolean }, done: (...answer: unknown[]) => void) => {
    if (host !== HOST) { (systemLookup as unknown as (...args: unknown[]) => void)(host, options, done); return }
    if (backend === 'no name') { setImmediate(done, Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })); return }
    if (options.all) setImmediate(done, null, [{ address: '127.0.0.1', family: 4 }])
    else setImmediate(done, null, '127.0.0.1', 4)
  }) as unknown as typeof dns.lookup)

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: START })
  // Halfway through each wait's window: 1.5, 2.5, 4.5, 8.5, then 15.5 s.
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...said) => { lines.push(said.map(String).join(' ')) })
  }
  signIn(START - 1)
  link = new UpstreamLink({
    machineId: 'renewal-lines-spec',
    auth: new AuthSessionManager(`http://${HOST}:${port}`),
    events: {
      down: () => {}, binary: () => {}, up: () => {}, gone: () => {}, busy: () => {},
      status: (connected) => { up = connected; if (!connected) downs++ },
      revoked: () => { revoked++ },
      localClients: () => ({ desktop: 0, tui: 0 }),
    },
  })
})

afterEach(async () => {
  const { port } = server.address() as AddressInfo
  await link.stop()
  vi.useRealTimers()
  for (const client of sockets.clients) client.terminate()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  env.BACKEND_WS_URL = originalUrl
  vi.restoreAllMocks()
  clearAuthSession()
  // Whatever a case went through, no line of it names the account, the server or what the server said.
  for (const planted of [HOST, REFRESH_TOKEN, ACCESS_TOKEN, SERVER_SAYS, '127.0.0.1', String(port)]) {
    expect(lines.join('\n')).not.toContain(planted)
  }
})

afterAll(() => {
  delete process.env.HARNESS_AUTH_DIR
  rmSync(authDir, { recursive: true, force: true })
})

function signIn(expiresAt: number): void {
  writeAuthSession({
    version: 1, accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt, autonomousEnv: 'prod', computerId: 'computer-1', updatedAt: START,
  })
}

/** Runs the clock to each redial, and only while one is waited for: a request under way takes none of it. Until [done]. */
async function until(done: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`never came; the log so far:\n${lines.join('\n')}`)
    if ((link as unknown as { redialTimer: unknown }).redialTimer) vi.advanceTimersToNextTimer()
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const tries = async (count: number): Promise<void> => {
  const from = downs
  await until(() => downs >= from + count)
}

async function lose(): Promise<void> {
  for (const client of sockets.clients) client.terminate()
  await until(() => !up)
}

const renewals = (): string[] => lines.filter((line) => /not renewed|refresh failed/.test(line))
const connections = (): string[] => lines.filter((line) => line.startsWith('[backend] connected'))

describe('a sign-in that is not renewed', () => {
  it('says each reason once until it changes, however many tries it takes', async () => {
    backend = 'no name'
    link.connect()
    await tries(40)
    expect(renewals()).toEqual(['[backend] sign-in not renewed (TypeError ENOTFOUND) — next try in 2s'])

    backend = 'unavailable'
    await tries(5)
    expect(renewals().slice(1)).toEqual(['[backend] sign-in not renewed (HTTP_503) — next try in 16s'])

    backend = 'no name'
    await tries(5)
    expect(renewals().slice(2)).toEqual(['[backend] sign-in not renewed (TypeError ENOTFOUND) — next try in 16s'])
  })

  it('says a reason it goes back and forth to once in 10 minutes', async () => {
    link.connect()
    await until(() => up)
    vi.setSystemTime(Date.now() + 2 * 3600_000) // the token's hour is over
    backend = 'no name'
    await lose()
    const since = Date.now()
    while (Date.now() - since < 9 * 60_000) {
      backend = backend === 'no name' ? 'unavailable' : 'no name'
      await tries(1)
    }
    expect(renewals()).toHaveLength(2)
    // And whichever it stays at is said in the end.
    backend = renewals()[1].includes('503') ? 'no name' : 'unavailable'
    await tries(10)
    expect(renewals()).toHaveLength(3)
    expect(renewals()[2]).toContain(backend === 'no name' ? 'ENOTFOUND' : 'HTTP_503')
    // A clock set back an hour does not hold the next one for that hour.
    vi.setSystemTime(Date.now() - 3600_000)
    backend = backend === 'no name' ? 'unavailable' : 'no name'
    await tries(1)
    expect(renewals()).toHaveLength(4)
  })

  it('says a reason not said yet on its own try, also while one it goes back to is held back', async () => {
    const said: string[] = []
    backend = 'no name'
    link.connect()
    for (const next of ['no name', 'unavailable', 'no name', 'unavailable', 'no name', 'sign in again'] as const) {
      backend = next
      const before = renewals().length
      await tries(1)
      said.push(renewals().slice(before).join() || 'nothing')
    }
    expect(said).toEqual([
      '[backend] sign-in not renewed (TypeError ENOTFOUND) — next try in 2s',
      '[backend] sign-in not renewed (HTTP_503) — next try in 3s',
      'nothing', 'nothing', 'nothing',
      '[backend] sign-in not renewed (AuthSessionError SIGN_IN_AGAIN) — next try in 30s',
    ])
  })

  it('says the same reason again once a token was had in between', async () => {
    backend = 'unavailable'
    link.connect()
    await tries(3)
    backend = 'up'
    await until(() => up)
    vi.setSystemTime(Date.now() + 2 * 3600_000) // the token's hour is over
    backend = 'unavailable'
    await lose()
    await tries(3)
    expect(renewals()).toEqual([
      '[backend] sign-in not renewed (HTTP_503) — next try in 2s',
      expect.stringMatching(/^\[backend\] sign-in not renewed \(HTTP_503\) — next try in \d+s$/),
    ])
  })

  it('says it the same way, and once, when the backend refuses the token it has', async () => {
    signIn(START + 24 * 3600_000)
    backend = 'unavailable'
    tokenRefused = true
    link.connect()
    // The refused token is still the one on disk: having it again is no renewal.
    await until(() => lines.filter((line) => line.includes('Unexpected server response: 401')).length >= 5)
    expect(renewals()).toEqual(['[backend] sign-in not renewed (HTTP_503) — next try in 2s'])
    expect(revoked).toBe(0)
  })

  it('says why the link stops when the renewal of a refused token is refused', async () => {
    signIn(START + 24 * 3600_000)
    backend = 'invalid'
    tokenRefused = true
    link.connect()
    await until(() => revoked > 0)
    expect(renewals()).toEqual(['[backend] sign-in not renewed (AuthSessionError INVALID_REFRESH)'])
  })

  it('says nothing for a link stopped while its renewal was under way', async () => {
    signIn(START + 24 * 3600_000)
    backend = 'invalid'
    tokenRefused = true
    link.connect()
    await until(() => lines.some((line) => line.includes('Unexpected server response: 401')))
    await link.stop()
    await until(() => revoked > 0)
    expect(renewals()).toEqual([])
  })

  it('says the lock\'s own refusal when another process holds it', async () => {
    const lock = join(authDir, 'session.lock')
    writeFileSync(lock, '')
    utimesSync(lock, START / 1000 + 30, START / 1000 + 30) // taken just now, all through the wait for it
    try {
      link.connect()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(renewals()).toEqual(['[backend] sign-in not renewed (AuthSessionError UNAVAILABLE) — next try in 2s'])
    } finally { rmSync(lock) }
  })

  it('a computer signed out says so once for each reason', async () => {
    backend = 'invalid'
    link.connect()
    await tries(10) // refused once, then marked signed out on disk
    expect(renewals()).toEqual([
      '[backend] sign-in not renewed (AuthSessionError INVALID_REFRESH) — next try in 30s',
      '[backend] sign-in not renewed (AuthSessionError MISSING) — next try in 2s',
    ])
  })

  it('a computer asked to sign in again says so once', async () => {
    backend = 'sign in again'
    link.connect()
    await tries(10)
    expect(renewals()).toEqual(['[backend] sign-in not renewed (AuthSessionError SIGN_IN_AGAIN) — next try in 30s'])
  })
})

describe('the link\'s connected line', () => {
  it('says nothing more on a first connection with no failure before it', async () => {
    link.connect()
    await until(() => up)
    expect(connections()).toEqual(['[backend] connected · another backend'])
  })

  it('says how long after a first try that failed', async () => {
    backend = 'no name'
    link.connect()
    await tries(1)
    backend = 'up'
    await until(() => up)
    expect(connections()).toEqual(['[backend] connected · another backend · back after 2s'])
  })

  it('says how long the link was away, the hours asleep too, and counts anew each time', async () => {
    link.connect()
    await until(() => up)
    await lose()
    vi.setSystemTime(Date.now() + 9_998_500) // asleep: the clock moves and no timer runs
    await until(() => up)
    await lose() // a link up for no time keeps its backoff: 2.5 s now
    await until(() => up)
    expect(connections()).toEqual([
      '[backend] connected · another backend',
      '[backend] connected · another backend · back after 10000s',
      '[backend] connected · another backend · back after 3s',
    ])
  })

  it('never says a time below zero when the clock was set back', async () => {
    link.connect()
    await until(() => up)
    await lose()
    vi.setSystemTime(START - 3600_000)
    await until(() => up)
    expect(connections().at(-1)).toBe('[backend] connected · another backend · back after 0s')
  })

  it('is still the line `harness start` waits for', async () => {
    backend = 'no name'
    link.connect()
    await tries(1)
    backend = 'up'
    await until(() => up)
    const ready = await waitForReady(0, 1_000, {
      readPid: () => null, isAlive: () => true, readLogSlice: () => lines.join('\n'), now: () => 0, sleep: async () => {}, port: 1,
    })
    expect(ready).toEqual({ state: 'connected' })
  })
})
