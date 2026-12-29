// The app proxy's two listeners over real sockets: the public one and the mesh one. The subdomain lookup is held open by
// the test, and an app has one stream at a time; the agent's manager is a stub that records what is sent down, on a socket
// held here as in appTunnel.test.ts, or over the bus.
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    PORT_APP_PROXY: '0', MESH_PORT_BASE: '0', NODE_APP_INSTANCE: '0', MESH_ENABLED: 'true',
    APP_DOMAIN_SUFFIX: '.apps.test', APP_PROXY_MAX_STREAMS_PER_SUBDOMAIN: '1',
    APP_PROXY_IDLE_TIMEOUT_MS: '1000',
  })
  return { lookup: vi.fn(), instance: vi.fn(), endpoint: vi.fn(), wake: vi.fn(), down: [] as Array<{ t: string; streamId: string }>,
    /** What each frame sent down waits for. */
    gate: Promise.resolve(),
    /** Whether the manager's socket is held here; if not, what a stream's channel on the bus waits for, and those open. */
    local: true, channelGate: Promise.resolve(), channelsAsked: 0, channels: new Set<string>() }
})
vi.mock('./prisma.js', () => ({ prisma: {
  subdomain: { findUnique: m.lookup },
  machine: { findUnique: async () => ({ machineId: 'machine-1', managerId: 'manager-1' }) },
} }))
vi.mock('./bus.js', () => ({
  getAppInstance: m.instance, getMeshEndpoint: m.endpoint, setMeshEndpoint: vi.fn(async () => {}),
  subscribeAppUp: async (streamId: string) => {
    m.channelsAsked++
    await m.channelGate
    m.channels.add(streamId)
    return () => { m.channels.delete(streamId) }
  },
  publishAppDown: async (_machineId: string, frame: { t: string; streamId: string }) => { m.down.push(frame); await m.gate; return 1 },
}))
vi.mock('./registry.js', () => ({ appSocketFor: () => (m.local ? {
  readyState: 1, send: (payload: string, cb: () => void) => { m.down.push(JSON.parse(payload)); void m.gate.then(cb) },
} : undefined) }))
vi.mock('./machineLifecycle.js', () => ({ ensureMachineReady: m.wake, MachineWakeError: class extends Error {} }))
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { deliverAppUpLocal } from './appTunnel.js'
import { startMeshProxy, startSubdomainProxy } from './subdomainProxy.js'
import { openSocketCount } from './wsServer.js'

const uncaught: unknown[] = []
const onUncaught = (err: unknown) => { uncaught.push(err) }
const servers: Record<string, http.Server> = {}
/** The client ports of the connections still open at the servers. */
const open = new Set<number>()
/** Those of the mesh listener whose client's end was seen. */
const ended = new Set<number>()
const sockets = new Set<net.Socket>()
let lookups: Array<() => void> = []
let sub = ''
let nth = 0

const portOf = (name: string) => (servers[name].address() as net.AddressInfo).port

beforeAll(async () => {
  process.on('uncaughtException', onUncaught)
  servers.public = startSubdomainProxy()
  servers.mesh = startMeshProxy()!
  for (const [name, server] of Object.entries(servers)) {
    server.on('connection', (socket) => {
      const from = socket.remotePort!
      open.add(from)
      sockets.add(socket)
      socket.once('close', () => { open.delete(from); sockets.delete(socket) })
      if (name === 'mesh') for (const end of ['end', 'close']) socket.once(end, () => { ended.add(from) })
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
  Object.assign(m, { local: true, channelGate: Promise.resolve(), channelsAsked: 0 })
  m.channels.clear()
  ended.clear()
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

it('keeps an idle connection of the public listener for 72 s, for a gateway that uses it again', () => {
  expect(servers.public.keepAliveTimeout).toBe(72_000)
})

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

describe('a place is given back when its connection closes', () => {
  const seen = (check: () => void) => vi.waitFor(check, { timeout: 8_000 })
  /** The frames sent down, but for a page's request body. */
  const types = () => m.down.map((f) => f.t).filter((t) => t !== 'app_body')
  const found = async ({ where }: { where: { subdomain: string } }) =>
    ({ subdomain: where.subdomain, machineId: 'machine-1', managerId: 'manager-1' })
  const held = () => { let release = () => {}; const gate = new Promise<void>((resolve) => { release = resolve }); return { gate, release } }
  /** What the app answers, to the stream last opened. */
  const up = (frame: object, streamId = m.down.findLast((f) => f.t === 'app_req' || f.t === 'app_ws_open')!.streamId) => {
    deliverAppUpLocal(streamId, { ...frame, streamId } as never)
  }
  const body = (chunk: Buffer | string) => up({ t: 'app_res_body', chunk: Buffer.from(chunk).toString('base64') })
  const head = (headers = {}) => up({ t: 'app_res', status: 200, headers })

  const upgrade = (extra = '', version = 13) =>
    `GET / HTTP/1.1\r\nHost: ${sub}.apps.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`
    + `Sec-WebSocket-Version: ${version}\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`
  const get = (extra = '', app = sub) => `GET / HTTP/1.1\r\nHost: ${app}.apps.test\r\n${extra}\r\n`
  /** A client that sends [text] as it is. */
  const raw = (name: string, text: string) => {
    const socket = net.connect(portOf(name), '127.0.0.1', () => { socket.write(text) })
    socket.on('error', () => { /* its own end */ })
    return socket
  }
  /** A page's status, its text and whether it was cut; [begun] is called when its text begins. */
  const page = (name: string, agent?: http.Agent, begun = () => {}) => new Promise<{ status?: number; text: string; cut: boolean }>((resolve) => {
    let text = ''
    http.get({ port: portOf(name), host: '127.0.0.1', headers: { host: `${sub}.apps.test` }, agent: agent ?? false }, (res) => {
      res.once('data', begun)
      res.on('data', (chunk) => { text += chunk })
      res.on('error', () => { /* cut */ })
      res.on('close', () => resolve({ status: res.statusCode, text, cut: !res.complete }))
    }).on('error', () => resolve({ text, cut: true }))
  })
  /** A page the app is asked for; [answer] is the app's part. */
  async function asked(name: string, answer: () => void, { agent, begun }: { agent?: http.Agent; begun?: () => void } = {}) {
    const before = types().filter((t) => t === 'app_req').length
    const shown = page(name, agent, begun)
    await seen(() => expect(types().filter((t) => t === 'app_req')).toHaveLength(before + 1))
    answer()
    return shown
  }
  /** Every connection has closed, nothing of its streams is left, and the app's one place serves the next client. */
  async function isBack(name: string): Promise<void> {
    await seen(() => expect(open.size).toBe(0))
    await nextIsServed(name)
  }
  async function nextIsServed(name: string): Promise<void> {
    for (const { streamId } of m.down) expect(deliverAppUpLocal(streamId, { t: 'none', streamId } as never)).toBe(false)
    expect(m.channels.size).toBe(0)
    expect(uncaught).toEqual([])
    Object.assign(m, { local: true, gate: Promise.resolve() })
    await visits(name)
    expect(uncaught).toEqual([])
  }

  beforeEach(() => { m.lookup.mockImplementation(found) })
  afterEach(async () => {
    for (const socket of sockets) socket.destroy()
    await seen(() => expect(open.size).toBe(0))
  })

  describe.each(['public', 'mesh'])('on the %s listener', (name) => {
    describe('a WebSocket', () => {
      it('refused at its handshake, with its status', async () => {
        let text = ''
        const client = raw(name, upgrade('', 7)).on('data', (chunk) => { text += chunk })
        await once(client, 'close')
        expect(text).toMatch(/^HTTP\/1\.1 400 /)
        expect(m.down).toEqual([])
        await isBack(name)
      })

      it.each([['ends', 'destroy'], ['resets', 'resetAndDestroy']] as const)('that %s during its lookup', async (_how, end) => {
        const { gate, release } = held()
        m.lookup.mockImplementation(async (query) => { await gate; return found(query) })
        const client = raw(name, upgrade())
        await seen(() => expect(m.lookup).toHaveBeenCalledTimes(1))
        client[end]()
        await once(client, 'close')
        release()
        await isBack(name)
      })

      it('that ends while its channel opens', async () => {
        const { gate, release } = held()
        Object.assign(m, { local: false, channelGate: gate })
        const ws = dial(name)
        await once(ws, 'open')
        await seen(() => expect(m.channelsAsked).toBe(1))
        ws.terminate()
        await isBack(name)
        m.down.length = 0
        release()
        // A second channel, asked for after it, is open: the first has been dealt with.
        m.local = false
        const next = dial(name)
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        expect(m.channels).toEqual(new Set([m.down[0].streamId]))
        next.close()
        await isBack(name)
      })

      it('that ends while its first frame is sent', async () => {
        const { gate, release } = held()
        m.gate = gate
        const ws = dial(name)
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        ws.terminate()
        await seen(() => expect(types()).toEqual(['app_ws_open', 'app_ws_close']))
        await isBack(name)
        release()
      })

      it.each([[1000, 1000], [4001, 4001], [1005, 1005], [1006, 1006]])('ended by the app with %i', async (code, told) => {
        const ws = dial(name)
        const closed = once(ws, 'close')
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        up({ t: 'app_ws_close', code })
        expect((await closed)[0]).toBe(told)
        expect(types()).toEqual(['app_ws_open'])
        await isBack(name)
      })

      it('aborted by the app', async () => {
        const ws = dial(name)
        const closed = once(ws, 'close')
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        up({ t: 'app_abort' })
        expect((await closed)[0]).toBe(1011)
        await isBack(name)
      })

      it('idle for the idle timeout', async () => {
        const [code] = await once(dial(name), 'close')
        expect(code).toBe(1001)
        expect(types()).toEqual(['app_ws_open', 'app_ws_close'])
        await isBack(name)
      }, 20_000)

      it('ended by the app, closed within the grace time', async () => {
        const client = raw(name, upgrade())
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        client.pause()
        for (let i = 0; i < 16; i++) up({ t: 'app_ws_msg', data: Buffer.alloc(1024 * 1024).toString('base64'), binary: true })
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) // ws's grace time is 30 s
        try {
          up({ t: 'app_ws_close', code: 1000 })
          vi.advanceTimersByTime(30_000)
        } finally { vi.useRealTimers() }
        await isBack(name)
        client.destroy()
      }, 20_000)

      it('at the limit: the next is answered 429 until it ends', async () => {
        const ws = dial(name)
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        const [, res] = await once(dial(name), 'unexpected-response') as [unknown, http.IncomingMessage]
        expect(res.statusCode).toBe(429)
        res.destroy()
        expect((await page(name)).status).toBe(429)
        ws.close()
        await isBack(name)
      })
    })

    describe('a page', () => {
      it('answered whole, on a connection that stays', async () => {
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
        for (let i = 0; i < 2; i++) {
          expect(await asked(name, () => { head(); body('hello'); up({ t: 'app_res_body', end: true }) }, { agent }))
            .toEqual({ status: 200, text: 'hello', cut: false })
        }
        expect(open.size).toBe(1)
        await nextIsServed(name)
        agent.destroy()
      })

      it.each([
        ['answered', () => { head({ 'content-length': '2' }); body('no'); up({ t: 'app_res_body', end: true }) }],
        ['aborted by the app', () => up({ t: 'app_abort' })],
      ])('%s before its upload is read: the rest is read, and the next on its connection is served', async (_how, answer) => {
        const size = 500_000
        const client = raw(name, `POST / HTTP/1.1\r\nHost: ${sub}.apps.test\r\nContent-Length: ${size}\r\n\r\n`)
        await seen(() => expect(types()).toEqual(['app_req']))
        const { gate, release } = held()
        m.gate = gate
        client.write(Buffer.alloc(size))
        await seen(() => expect(m.down.map((f) => f.t)).toContain('app_body'))
        const answered = once(client, 'data')
        answer()
        await answered
        m.gate = Promise.resolve()
        client.write(get())
        await seen(() => expect(types().filter((t) => t === 'app_req')).toHaveLength(2))
        release()
        client.destroy()
        await isBack(name)
      })

      it.each([['ends', 'destroy'], ['resets', 'resetAndDestroy']] as const)('whose client %s during its lookup', async (_how, end) => {
        const { gate, release } = held()
        m.lookup.mockImplementation(async (query) => { await gate; return found(query) })
        const client = raw(name, get())
        await seen(() => expect(m.lookup).toHaveBeenCalledTimes(1))
        client[end]()
        await seen(() => expect(open.size).toBe(0))
        release()
        await seen(() => expect(m.wake).toHaveBeenCalledTimes(1))
        await isBack(name)
      })

      it('whose client ends while its channel opens', async () => {
        const { gate, release } = held()
        Object.assign(m, { local: false, channelGate: gate })
        const client = raw(name, get())
        await seen(() => expect(m.channelsAsked).toBe(1))
        client.destroy()
        await isBack(name)
        m.down.length = 0
        release()
        m.local = false
        const next = dial(name)
        await seen(() => expect(types()).toEqual(['app_ws_open']))
        expect(m.channels).toEqual(new Set([m.down[0].streamId]))
        next.close()
        await isBack(name)
      })

      it('whose client ends while its first frame is sent', async () => {
        const { gate, release } = held()
        m.gate = gate
        const client = raw(name, get())
        await seen(() => expect(types()).toEqual(['app_req']))
        client.destroy()
        await seen(() => expect(types()).toEqual(['app_req', 'app_abort']))
        await isBack(name)
        release()
      })

      it('whose client ends before the app answers, or midway', async () => {
        for (const answered of [false, true]) {
          m.down.length = 0
          const client = raw(name, get())
          await seen(() => expect(types()).toEqual(['app_req']))
          if (answered) { head(); body('hello'); await once(client, 'data') }
          client.destroy()
          await seen(() => expect(types()).toEqual(['app_req', 'app_abort']))
          await isBack(name)
        }
      })

      it('the second on its connection', async () => {
        const first = `${sub}-first`
        const client = raw(name, get('', first) + get())
        await seen(() => expect(types()).toEqual(['app_req', 'app_req']))
        client.destroy()
        await isBack(name)
        sub = first
        await isBack(name)
      })

      it('the second on its connection, answered whole: its place is given back once', async () => {
        const second = sub
        const first = `${sub}-first`
        const client = raw(name, get('', first) + get('', second))
        await seen(() => expect(types()).toEqual(['app_req', 'app_req']))
        head()
        body('hello')
        up({ t: 'app_res_body', end: true })
        await visits(name)
        sub = first
        expect((await page(name)).status).toBe(429) // the first is still open
        sub = second
        const ws = dial(name)
        await once(ws, 'open')
        client.destroy()
        await seen(() => expect(open.size).toBe(1))
        expect((await page(name)).status).toBe(429) // the WebSocket's own place is still taken
        ws.close()
        await isBack(name)
        sub = first
        await isBack(name)
      })

      it('the second on its connection, aborted by the app once begun: the first arrives whole, then the connection ends', async () => {
        const [first, second, third] = [`${sub}-first`, sub, `${sub}-third`]
        let text = ''
        const client = raw(name, get('', first) + get('', second) + get('', third)).on('data', (chunk) => { text += chunk })
        const closed = once(client, 'close')
        await seen(() => expect(types()).toEqual(['app_req', 'app_req', 'app_req']))
        const [one, two] = m.down.filter((f) => f.t === 'app_req').map((f) => f.streamId)
        up({ t: 'app_res', status: 200, headers: {} }, two)
        up({ t: 'app_abort' }, two)
        await visits(name) // the second's place is back
        up({ t: 'app_res', status: 200, headers: { 'content-length': '5' } }, one)
        up({ t: 'app_res_body', chunk: Buffer.from('hello').toString('base64'), end: true }, one)
        await closed
        expect(text).toMatch(/^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\nhello$/)
        for (sub of [first, second, third]) await isBack(name)
      })

      it('aborted by the app: a 502, or cut once begun', async () => {
        expect(await asked(name, () => up({ t: 'app_abort' }))).toEqual({ status: 502, text: 'App error', cut: false })
        await isBack(name)
        expect(await asked(name, () => { head(); body('hello') }, { begun: () => up({ t: 'app_abort' }) }))
          .toEqual({ status: 200, text: 'hello', cut: true })
        await isBack(name)
      })

      it('idle for the idle timeout: a 504, or cut once begun', async () => {
        expect(await asked(name, () => {})).toEqual({ status: 504, text: 'App stream timed out', cut: false })
        await isBack(name)
        expect(await asked(name, () => { head(); body('hello') })).toEqual({ status: 200, text: 'hello', cut: true })
        await isBack(name)
      }, 20_000)

      const CHUNK = Buffer.alloc(1024 * 1024, 'a')
      const CHUNKS = 32 // a long page

      it.each([['has ended', true], ['goes on', false]])('idle on its connection, while the app %s', async (_app, whole) => {
        const client = raw(name, get())
        client.pause()
        await seen(() => expect(types()).toEqual(['app_req']))
        head()
        for (let i = 0; i < CHUNKS; i++) body(CHUNK)
        if (whole) up({ t: 'app_res_body', end: true })
        const goesOn = whole ? undefined : setInterval(() => body('more'), 100)
        try { await seen(() => expect(open.size).toBe(0)) } finally { clearInterval(goesOn) }
        await isBack(name)
        client.destroy()
      }, 30_000)

      it('a long page arrives whole', async () => {
        const client = raw(name, get('Connection: close\r\n'))
        client.pause()
        await seen(() => expect(types()).toEqual(['app_req']))
        head({ 'content-length': String(CHUNKS * CHUNK.length) })
        for (let i = 0; i < CHUNKS; i++) body(CHUNK)
        up({ t: 'app_res_body', end: true })
        const from = Date.now()
        let read = 0
        let turn = 0
        client.on('data', (chunk) => {
          read += chunk.length
          turn += chunk.length
          if (turn >= CHUNK.length) { turn = 0; client.pause() }
        })
        client.pause()
        const pace = setInterval(() => client.resume(), 120) // about a megabyte each time
        try { await once(client, 'close') } finally { clearInterval(pace) }
        expect(read).toBeGreaterThan(CHUNKS * CHUNK.length)
        expect(Date.now() - from).toBeGreaterThan(3_000) // longer than the idle timeout
        await isBack(name)
      }, 30_000)
    })
  })

  describe('forwarded to a peer', () => {
    /** The peer waits for its machine, so has not answered. */
    let answer = () => {}
    beforeEach(() => {
      m.instance.mockResolvedValue('another-instance')
      const { gate, release } = held()
      answer = release
      m.wake.mockResolvedValueOnce(undefined).mockReturnValueOnce(gate)
    })

    it.each([
      ['a WebSocket', 'ends', 'destroy', upgrade], ['a WebSocket', 'resets', 'resetAndDestroy', upgrade],
      ['a page', 'ends', 'destroy', get], ['a page', 'resets', 'resetAndDestroy', get],
      ['a page that expects a 100', 'ends', 'destroy', () => get('Expect: 100-continue\r\n')],
    ] as const)('%s whose client %s before the answer ends there too', async (_what, _how, end, text) => {
      const client = raw('public', text())
      await seen(() => expect(m.wake).toHaveBeenCalledTimes(2))
      expect(ended.size).toBe(0)
      client[end]()
      await seen(() => expect(ended.size).toBe(1))
      answer()
      await isBack('public')
      expect(types()).not.toContain('app_req')
    })

    it.each([['ends', 'destroy'], ['resets', 'resetAndDestroy']] as const)('a WebSocket whose client %s after the answer ends there too', async (_how, end) => {
      answer()
      const client = raw('public', upgrade())
      await seen(() => expect(types()).toEqual(['app_ws_open']))
      client[end]()
      await seen(() => expect(types()).toEqual(['app_ws_open', 'app_ws_close']))
      await isBack('public')
    })

    it('a page the peer cuts is cut for its client', async () => {
      answer()
      expect(await asked('public', () => { head(); body('hello') }, { begun: () => up({ t: 'app_abort' }) }))
        .toEqual({ status: 200, text: 'hello', cut: true })
      await isBack('public')
    })

    it('a page whose peer connection ends midway is cut for its client', async () => {
      answer()
      const peerEnds = () => {
        for (const socket of sockets) if (socket.localPort === portOf('mesh')) socket.resetAndDestroy()
      }
      expect(await asked('public', () => { head(); body('hello') }, { begun: peerEnds }))
        .toEqual({ status: 200, text: 'hello', cut: true })
      await isBack('public')
    })
  })
})
