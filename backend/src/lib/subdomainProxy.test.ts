// The app proxy's two listeners over real sockets: the public one and the mesh one. The subdomain lookup is held open by
// the test, and an app has one stream at a time; the agent's manager socket is a stub that records what is sent down, as in appTunnel.test.ts.
import type http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    PORT_APP_PROXY: '0', MESH_PORT_BASE: '0', NODE_APP_INSTANCE: '0', MESH_ENABLED: 'true',
    APP_DOMAIN_SUFFIX: '.apps.test', APP_PROXY_MAX_STREAMS_PER_SUBDOMAIN: '1',
  })
  return { lookup: vi.fn(), instance: vi.fn(), endpoint: vi.fn(), wake: vi.fn(), down: [] as Array<{ t: string }>,
    /** What each frame sent down waits for. */
    gate: Promise.resolve() }
})
vi.mock('./prisma.js', () => ({ prisma: {
  subdomain: { findUnique: m.lookup },
  machine: { findUnique: async () => ({ machineId: 'machine-1', managerId: 'manager-1' }) },
} }))
vi.mock('./bus.js', () => ({
  getAppInstance: m.instance, getMeshEndpoint: m.endpoint, setMeshEndpoint: vi.fn(async () => {}),
  subscribeAppUp: vi.fn(), publishAppDown: vi.fn(),
}))
vi.mock('./registry.js', () => ({ appSocketFor: () => ({
  readyState: 1, send: (payload: string, cb: () => void) => { m.down.push(JSON.parse(payload)); void m.gate.then(cb) },
}) }))
vi.mock('./machineLifecycle.js', () => ({ ensureMachineReady: m.wake, MachineWakeError: class extends Error {} }))
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { startMeshProxy, startSubdomainProxy } from './subdomainProxy.js'
import { openSocketCount } from './wsServer.js'

const uncaught: unknown[] = []
const onUncaught = (err: unknown) => { uncaught.push(err) }
const servers: Record<string, http.Server> = {}
/** The client ports of the connections still open at the servers. */
const open = new Set<number>()
let lookups: Array<() => void> = []
let sub = ''
let nth = 0

const portOf = (name: string) => (servers[name].address() as net.AddressInfo).port

beforeAll(async () => {
  process.on('uncaughtException', onUncaught)
  servers.public = startSubdomainProxy()
  servers.mesh = startMeshProxy()!
  for (const server of Object.values(servers)) {
    server.on('connection', (socket) => {
      const from = socket.remotePort!
      open.add(from)
      socket.once('close', () => { open.delete(from) })
    })
    if (!server.listening) await once(server, 'listening')
  }
})
afterAll(async () => {
  for (const server of Object.values(servers)) await new Promise((resolve) => { server.close(resolve) })
  process.off('uncaughtException', onUncaught)
})
beforeEach(() => {
  uncaught.length = 0
  lookups = []
  m.down.length = 0
  m.gate = Promise.resolve()
  sub = `app-${++nth}` // the lookup's answer is cached by name
  m.wake.mockReset().mockResolvedValue(undefined)
  m.instance.mockReset().mockResolvedValue(null)
  m.endpoint.mockReset().mockImplementation(async () => `127.0.0.1:${portOf('mesh')}`)
  m.lookup.mockReset().mockImplementation(({ where }: { where: { subdomain: string } }) => new Promise((resolve) => {
    lookups.push(() => resolve({ subdomain: where.subdomain, machineId: 'machine-1', managerId: 'manager-1' }))
  }))
})

/** A client of the app, connected to one listener. */
const dial = (name: string) => {
  const ws = new WebSocket(`ws://127.0.0.1:${portOf(name)}/`, { headers: { host: `${sub}.apps.test` } })
  ws.on('error', () => { /* asserted by the caller */ })
  return ws
}
/** A whole visit: opens, its message reaches the agent, closes. */
async function visits(name: string): Promise<void> {
  m.down.length = 0
  const ws = dial(name)
  await once(ws, 'open')
  await vi.waitFor(() => expect(m.down.map((f) => f.t)).toContain('app_ws_open'))
  ws.send('hello')
  await vi.waitFor(() => expect(m.down.map((f) => f.t)).toContain('app_ws_msg'))
  ws.close()
  await vi.waitFor(() => expect(m.down.map((f) => f.t)).toContain('app_ws_close'))
}

describe.each(['public', 'mesh'])('the %s listener', (name) => {
  it('keeps an error listener on every upgrade socket, and a stream only for a client still there', async () => {
    const socket = net.connect(portOf(name), '127.0.0.1', () => {
      socket.write(`GET / HTTP/1.1\r\nHost: ${sub}.apps.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`
        + 'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')
    })
    socket.on('error', () => { /* its own end */ })
    await vi.waitFor(() => expect(lookups).toHaveLength(1))
    const from = socket.localPort!
    socket.resetAndDestroy()
    await vi.waitFor(() => expect(uncaught.length > 0 || !open.has(from)).toBe(true))
    expect(uncaught).toEqual([])
    lookups[0]()
    await vi.waitFor(() => expect(m.wake).toHaveBeenCalledTimes(1))
    await visits(name)
    expect(uncaught).toEqual([])
  })

  // One ws refuses, and one over the limit.
  it.each([
    ['refuses', Buffer.from([0xf1, 0x80, 0, 0, 0, 0]), 1002],
    ['finds past the limit', Buffer.from([0x82, 0xff, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0]), 1009],
  ])('answers a frame ws %s with its close code, its stream opening or open', async (_what, frame, code) => {
    for (const opening of [true, false]) {
      let openGate = () => {}
      if (opening) m.gate = new Promise((resolve) => { openGate = resolve })
      m.down.length = 0
      const ws = dial(name)
      if (lookups.length === 0) await vi.waitFor(() => expect(lookups).toHaveLength(1))
      lookups[0]()
      const closed = once(ws, 'close')
      await once(ws, 'open')
      if (!opening) { ws.ping(); await once(ws, 'pong') }
      ;(ws as unknown as { _socket: net.Socket })._socket.write(frame)
      expect((await closed)[0]).toBe(code)
      await vi.waitFor(() => expect(openSocketCount()).toBe(0))
      expect(uncaught).toEqual([])
      openGate()
      await vi.waitFor(() => expect(m.down.map((f) => f.t)).toEqual(['app_ws_open', 'app_ws_close']))
      await visits(name)
      expect(uncaught).toEqual([])
    }
  })

  it('refuses with a status when the app cannot start', async () => {
    m.wake.mockRejectedValueOnce(new Error('no'))
    const ws = dial(name)
    const refused = once(ws, 'unexpected-response')
    await vi.waitFor(() => expect(lookups).toHaveLength(1))
    lookups[0]()
    const [, res] = await refused as [unknown, http.IncomingMessage]
    expect(res.statusCode).toBe(503)
    ws.terminate()
  })
})

it('forwards a client to the instance that holds its app', async () => {
  m.instance.mockResolvedValue('another-instance')
  m.lookup.mockImplementation(async ({ where }: { where: { subdomain: string } }) =>
    ({ subdomain: where.subdomain, machineId: 'machine-1', managerId: 'manager-1' }))
  await visits('public')
  expect(m.endpoint).toHaveBeenCalledWith('another-instance')
  expect(uncaught).toEqual([])
})
