// server.ts's upgrade handler over real sockets: every WebSocket path, with its sign-in held open by the test.
//
// Importing server.ts builds its http server and then starts everything else. Only the first half is wanted here, so
// Fastify is stubbed to hand over the server factory, and start() is stopped at its first call.
import http from 'node:http'
import net from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

const m = vi.hoisted(() => {
  process.env.DEEPGRAM_API_KEY = 'dg-key'
  return { factory: null as null | (() => unknown), auth: vi.fn(), manager: vi.fn() }
})
vi.mock('fastify', () => ({ default: (opts: { serverFactory: (handler: unknown) => unknown }) => {
  m.factory = () => opts.serverFactory(() => {})
  return {}
} }))
vi.mock('./lib/turnCredentials.js', async (original) => ({
  ...await original<typeof import('./lib/turnCredentials.js')>(),
  startTurnCredentialRefresh: () => { throw new Error('only the http server is wanted') },
}))
vi.mock('./lib/ssoAuth.js', async (original) => ({
  ...await original<typeof import('./lib/ssoAuth.js')>(), authenticateAccessToken: m.auth,
}))
vi.mock('./lib/prisma.js', () => {
  const prisma = { manager: { findUnique: m.manager } }
  return { prisma, prismaSecondary: prisma, machineAlive: {} }
})
vi.mock('./utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { SsoAuthError } from './lib/ssoAuth.js'
import { wsCounterLine } from './lib/wsAttribution.js'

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
})
