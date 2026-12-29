// server.ts's upgrade handler over real sockets: every WebSocket path, with its sign-in held open by the test, and then
// signed in, with the bus's subscriptions held open or not.
//
// Importing server.ts builds its http server and then starts everything else. Only the first half is wanted here, so
// Fastify is stubbed to hand over the server factory, and start() is stopped at its first call.
import http from 'node:http'
import net from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

const m = vi.hoisted(() => {
  process.env.DEEPGRAM_API_KEY = 'dg-key'
  return { factory: null as null | (() => unknown), auth: vi.fn(), manager: vi.fn(), renewing: vi.fn(),
    /** What a subscription waits for, and the ones held now. */
    gate: Promise.resolve(), asked: 0, held: new Set<object>() }
})
vi.mock('fastify', () => ({ default: (opts: { serverFactory: (handler: unknown) => unknown }) => {
  m.factory = () => opts.serverFactory(() => {})
  return {}
} }))
vi.mock('./lib/turnCredentials.js', async (original) => ({
  ...await original<typeof import('./lib/turnCredentials.js')>(),
  startTurnCredentialRefresh: () => { throw new Error('only the http server is wanted') },
}))
vi.mock('./lib/renewingClient.js', () => ({ startRenewing: m.renewing }))
vi.mock('./lib/ssoAuth.js', async (original) => ({
  ...await original<typeof import('./lib/ssoAuth.js')>(), authenticateAccessToken: m.auth,
}))
vi.mock('./lib/prisma.js', () => {
  const machine = { machineId: 'm1', userId: 'ken', name: 'Mac', billingStatus: 'not_required', deletedAt: null }
  const rows = (model: string) => new Proxy({}, { get: (_t, method) => async () =>
    method === 'findMany' ? [] : model === 'machine' && method === 'findUnique' ? machine : null })
  const prisma = new Proxy({}, { get: (_t, model: string) => model === 'manager' ? { findUnique: m.manager } : rows(model) })
  return { prisma, prismaSecondary: prisma, machineAlive: {} }
})
// The bus answers at once, but a subscription waits for the gate; each one held is counted until it is given back.
vi.mock('./lib/bus.js', async (original) => {
  const subscribe = async () => {
    m.asked++
    await m.gate
    const held = {}
    m.held.add(held)
    return () => { m.held.delete(held) }
  }
  const answers: Record<string, unknown> = {
    claimMachineOwner: true, isDeviceRevoked: false, publishDown: 1, publishUp: 1, bumpCommanderJoinGeneration: 1,
    getAgentClientState: { totals: { ui: 0, commander: 0, commanderActive: 0 } },
  }
  return Object.fromEntries(Object.entries(await original<Record<string, unknown>>()).map(([name, value]) => [name,
    typeof value !== 'function' ? value : name.startsWith('subscribe') ? subscribe
      : async () => name.endsWith('Many') ? new Map() : answers[name] ?? null]))
})
vi.mock('./routes/harnessShares.js', async (original) => ({
  ...await original<typeof import('./routes/harnessShares.js')>(),
  recipientShare: async (id: string) => ({ id, machineId: 'm1', ownerId: 'owner', permission: 'read' }),
}))
vi.mock('./lib/agentMessageShares.js', async (original) => ({
  ...await original<typeof import('./lib/agentMessageShares.js')>(), admits: async () => true,
}))
vi.mock('./lib/deepgramLive.js', () => ({ openDeepgramLive: () => ({ send: () => {}, finalize: () => {}, close: () => {} }) }))
vi.mock('./utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { SsoAuthError } from './lib/ssoAuth.js'
import { voiceQuotaService } from './lib/voiceQuota.js'
import { wsCounterLine } from './lib/wsAttribution.js'
import { openSocketCount } from './lib/wsServer.js'
import { deviceService, machineService } from './services/index.js'

const ID = '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)
const PATHS: Array<[string, string]> = [
  ['observer', `/api/observer-ws?share=${ID}`],
  ['agent messages', `/api/agent-messages-ws?share=${'a'.repeat(24)}&machine=m1`],
  ['web', '/api/web-ws'],
  ['manager', '/api/manager-ws?managerId=m1'],
  ['adapter', `/api/adapter-ws?computer=${ID}`],
  ['device', `/api/device-ws?computer=${ID}`],
  ['voice stream', '/api/voice-stream-ws'],
]
const MAX_PENDING = 500

const uncaught: unknown[] = []
const onUncaught = (err: unknown) => { uncaught.push(err) }
const before = process.listeners('unhandledRejection')
let server: http.Server
let port: number
/** The server's side of each connection still open, by its client's port. */
const open = new Map<number, net.Socket>()
/** Settles every sign-in still waiting, as an expired token. */
let answerSignIns: Array<() => void> = []

beforeAll(async () => {
  process.on('uncaughtException', onUncaught)
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
  await import('./server.js')
  await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1)) // start() stopped
  exit.mockRestore()
  expect(m.renewing, 'this process replaces a database client that hangs').toHaveBeenCalledOnce()
  server = m.factory!() as http.Server
  server.on('connection', (socket) => {
    const from = socket.remotePort!
    open.set(from, socket)
    socket.once('close', () => { open.delete(from) })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  port = (server.address() as net.AddressInfo).port
})
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
  process.off('uncaughtException', onUncaught)
  for (const listener of process.listeners('unhandledRejection')) {
    if (!before.includes(listener)) process.off('unhandledRejection', listener)
  }
})

beforeEach(() => {
  uncaught.length = 0
  answerSignIns = []
  const pending = () => new Promise((_resolve, reject) => {
    answerSignIns.push(() => reject(new SsoAuthError('expired', 'INVALID_TOKEN')))
  })
  m.auth.mockReset().mockImplementation(pending)
  m.manager.mockReset().mockImplementation(pending)
})
afterEach(() => {
  for (const answer of answerSignIns) answer()
  for (const socket of open.values()) socket.destroy()
})

it('keeps an idle connection for 72 s, for a gateway that uses it again', () => {
  expect(server.keepAliveTimeout).toBe(72_000)
})

const signInsAsked = () => m.auth.mock.calls.length + m.manager.mock.calls.length

function upgrade(path: string): net.Socket {
  const socket = net.connect(port, '127.0.0.1', () => {
    socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n`
      + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Protocol: tok\r\nx-api-key: key\r\n\r\n')
  })
  socket.on('error', () => { /* its own end */ })
  return socket
}
/** The status line a refused upgrade is answered. */
const refusal = (path: string) => new Promise<string>((resolve) => {
  let text = ''
  upgrade(path).on('data', (chunk) => { text += chunk }).on('close', () => resolve(text.split('\r\n')[0]))
})
/** Ends [sockets]; done when the server has seen it. */
async function reset(sockets: net.Socket[]): Promise<void> {
  const ports = sockets.map((socket) => socket.localPort!)
  for (const socket of sockets) socket.resetAndDestroy()
  await vi.waitFor(() => expect(uncaught.length > 0 || !ports.some((p) => open.has(p))).toBe(true), { timeout: 10_000 })
}

/** A client signed out at sign-in is still upgraded, to be told so in a close code. */
async function completesAnUpgrade(): Promise<void> {
  m.auth.mockRejectedValueOnce(new SsoAuthError('expired', 'INVALID_TOKEN'))
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/web-ws`, ['tok'])
  let opened = false
  ws.on('open', () => { opened = true })
  const code = await new Promise<number>((resolve, reject) => { ws.on('close', resolve); ws.on('error', reject) })
  expect({ opened, code }).toEqual({ opened: true, code: 4401 })
}

describe('every upgrade socket keeps an error listener', () => {
  it.each(PATHS)('on the %s path, from before its sign-in', async (_name, path) => {
    const client = upgrade(path)
    await vi.waitFor(() => expect(signInsAsked()).toBe(1))
    await reset([client])
    expect(uncaught).toEqual([])
    answerSignIns.splice(0).forEach((answer) => answer())
    await completesAnUpgrade()
    expect(await refusal('/api/voice-stream-ws?autonomousEnv=none')).toBe('HTTP/1.1 400 Bad Request')
    expect(uncaught).toEqual([])
  })

  it('and counts as refused when it ends before its upgrade', async () => {
    wsCounterLine()
    const client = upgrade('/api/web-ws')
    await vi.waitFor(() => expect(signInsAsked()).toBe(1))
    await reset([client])
    expect(uncaught).toEqual([])
    expect(wsCounterLine().web).toMatchObject({ open: 0, connects: 0, refused: 1 })
  })

  it('and gives its pending slot back when it ends; one past the limit gets a 503', async () => {
    const clients: net.Socket[] = []
    while (clients.length < MAX_PENDING) { // a few at a time: the system's queue of new connections is short
      for (let i = 0; i < 50; i++) clients.push(upgrade('/api/web-ws'))
      await vi.waitFor(() => expect(signInsAsked()).toBe(clients.length), { timeout: 10_000, interval: 5 })
    }
    expect(await refusal('/api/web-ws')).toBe('HTTP/1.1 503 Service Unavailable')
    await reset(clients)
    expect(uncaught).toEqual([])
    await completesAnUpgrade()
  }, 30_000)

  it('and gives its pending slot back when it is connected', async () => {
    m.auth.mockReset().mockResolvedValue({ sub: 'ken', email: 'ken@example.com', role: 'user', autonomousEnv: 'prod' })
    const clients: net.Socket[] = []
    let connected = 0
    while (clients.length < MAX_PENDING) {
      for (let i = 0; i < 50; i++) {
        const client = upgrade('/api/web-ws')
        client.once('data', (chunk) => { if (String(chunk).startsWith('HTTP/1.1 101 ')) connected++ })
        clients.push(client)
      }
      await vi.waitFor(() => expect(connected).toBe(clients.length), { timeout: 10_000, interval: 5 })
    }
    await completesAnUpgrade()
    await reset(clients)
    expect(uncaught).toEqual([])
  }, 30_000)
})

describe('every accepted WebSocket keeps an error listener', () => {
  const LEGACY = 'a'.repeat(64)
  const ACCEPTED: Array<[string, string, string, number?]> = [
    ...PATHS.map(([name, path]): [string, string, string] => [name, path, 'tok']),
    ['web, by machine key', '/api/web-ws', LEGACY],
    ['web, signed out', '/api/web-ws', 'expired', 4401],
  ]
  /** One ws refuses, and one over every path's limit. */
  const RESERVED = Buffer.from([0xf1, 0x80, 0, 0, 0, 0])
  const LARGE = Buffer.from([0x82, 0xff, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0])
  let openGate = () => {}

  beforeEach(() => {
    m.asked = 0
    m.held.clear()
    m.gate = Promise.resolve()
    m.manager.mockReset().mockResolvedValue({ managerId: 'm1', apiKey: 'key' })
    m.auth.mockReset().mockImplementation(async (token: string) => {
      if (token === 'expired') throw new SsoAuthError('expired', 'INVALID_TOKEN')
      return { sub: 'ken', email: 'ken@example.com', role: 'user', autonomousEnv: 'prod' }
    })
    const machine = { machineId: 'm1', userId: 'ken', name: 'Mac', billingStatus: 'not_required', sessionKind: 'computer' }
    vi.spyOn(machineService, 'resolveOrCreateForComputer').mockResolvedValue({ machine, created: false } as never)
    vi.spyOn(deviceService, 'resolveOrCreateForComputer').mockResolvedValue({ userId: 'ken', deviceId: 'd1' } as never)
    vi.spyOn(voiceQuotaService, 'snapshotForUser').mockResolvedValue({ remainingSeconds: null } as never)
  })
  afterEach(() => { openGate(); vi.restoreAllMocks() })

  /** Connects, sends [frame] as it is, and gives the code the server closed with. */
  async function closeCode(path: string, token: string, frame: Buffer, settled: boolean): Promise<number> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, [token], { headers: path.includes('manager') ? { 'x-api-key': 'key' } : {} })
    const code = new Promise<number>((resolve, reject) => { ws.on('close', resolve); ws.on('error', reject) })
    const send = () => { (ws as unknown as { _socket: net.Socket })._socket.write(frame) }
    // A pong says the server's own work at connect, all of it answered at once here, is done.
    ws.on('open', () => { if (settled) { ws.on('pong', send); ws.ping() } else send() })
    return code
  }

  describe.each([['a frame ws refuses', RESERVED, 1002], ['a frame past the limit', LARGE, 1009]])('%s', (_frame, frame, code) => {
    it.each(ACCEPTED)('is answered with its close code on the %s path', async (_name, path, token, refused) => {
      expect(await closeCode(path, token, frame, refused === undefined)).toBe(refused ?? code)
      await vi.waitFor(() => expect(openSocketCount()).toBe(0))
      expect(uncaught).toEqual([])
      await vi.waitFor(() => expect(m.held.size).toBe(0))
      await completesAnUpgrade()
    })

    it.each(ACCEPTED)('is answered the same on the %s path while its subscriptions are pending', async (_name, path, token, refused) => {
      m.gate = new Promise((resolve) => { openGate = resolve })
      expect(await closeCode(path, token, frame, false)).toBe(refused ?? code)
      await vi.waitFor(() => expect(openSocketCount()).toBe(0))
      expect(uncaught).toEqual([])
      openGate()
      await completesAnUpgrade()
      // What it subscribed to after it closed is given back too.
      await vi.waitFor(() => expect(m.held.size).toBe(0))
      expect(uncaught).toEqual([])
    })
  })
})
