/**
 * How soon a link whose network dropped is seen gone and dialled again (#6501): the main link (gateway/upstream.ts) and
 * the lane to the account's other computers (device/deviceLink.ts), against a stand-in server that goes silent with its
 * socket open, that never answers a dial, or that answers late.
 */
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { setTimeout as really } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { env } from '../config/env.js'
import type { LaneSeal } from '../core/api.js'
import { DeviceLink } from '../device/deviceLink.js'
import { UpstreamLink } from '../gateway/upstream.js'

/** How long each dial was given for its handshake, oldest first. */
const dialLimits = vi.hoisted((): Array<number | undefined> => [])
// Each dial keeps its real limit, a thousandth as long: `ws` counts it on a clock of node's own.
vi.mock('ws', async (original) => {
  const ws = await original<typeof import('ws')>()
  class Dialled extends ws.WebSocket {
    constructor(url: string, protocols: string[], options: { handshakeTimeout?: number } = {}) {
      dialLimits.push(options.handshakeTimeout)
      super(url, protocols, { ...options, ...(options.handshakeTimeout ? { handshakeTimeout: options.handshakeTimeout / 1_000 } : {}) })
    }
  }
  return { ...ws, default: Dialled, WebSocket: Dialled }
})

/** The server: `silent()` leaves every socket open and reads nothing more, as a network that drops what is sent does. */
async function standIn() {
  let hanging = false
  let answerAfter = 0
  let opening = 0
  let mostOpening = 0
  const held: Socket[] = []
  const links: WebSocket[] = []
  const pings: number[] = []
  const wss = new WebSocketServer({ noServer: true, autoPong: false, handleProtocols: (protocols) => [...protocols][0] ?? false })
  const http = createServer()
  http.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {})
    mostOpening = Math.max(mostOpening, ++opening)
    if (hanging) {
      held.push(socket as Socket)
      // The link lets go of the dial: its end of the socket ends.
      socket.resume().once('end', () => { opening-- })
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      links.push(ws)
      opening--
      ws.on('ping', (data) => {
        pings.push(performance.now())
        if (answerAfter) setTimeout(() => ws.pong(data), answerAfter)
        else ws.pong(data)
      })
    })
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  return {
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}`,
    links,
    pings,
    silent: () => { for (const ws of links) ws.pause() },
    heard: () => { for (const ws of links) ws.resume() },
    /** Each dial from now on gets no answer, or an answer again. */
    hang: (on: boolean) => { hanging = on },
    /** Each ping from now on is answered this much later. */
    slow: (ms: number) => { answerAfter = ms },
    /** The most dials that were under way at one time. */
    mostOpening: () => mostOpening,
    /** The dials left without an answer get one now, whoever still listens. */
    answerHeld: () => { for (const socket of held) socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n') },
    close: async () => {
      for (const ws of links) ws.terminate()
      for (const socket of held) socket.destroy()
      await new Promise((resolve) => http.close(resolve))
    },
  }
}
type StandIn = Awaited<ReturnType<typeof standIn>>

/** Lets `ms` pass on the links' clock, with time for what crosses the sockets between. Stops at `until`. */
async function pass(ms: number, until: () => boolean = () => false): Promise<number> {
  const from = performance.now()
  while (performance.now() - from < ms && !until()) {
    await vi.advanceTimersByTimeAsync(250)
    await really(1)
  }
  return performance.now() - from
}

const LINKED = 'linked-machine'
const seal: LaneSeal = {
  hello: async () => ({ type: 'e2e_hello', payload: {} }), welcome: async () => true, rekey: async () => {},
  seal: async (_machineId, frame) => ({ frame }), open: async (_machineId, frame) => ({ frame }), drop: () => {},
}

let server: StandIn
const stops: Array<() => unknown> = []
const originalUrl = env.BACKEND_WS_URL
beforeEach(async () => {
  dialLimits.length = 0
  laneLines.length = 0
  server = await standIn()
  env.BACKEND_WS_URL = server.url
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  env.BACKEND_WS_URL = originalUrl
  await server.close()
  vi.restoreAllMocks()
})

interface Link { isUp(): boolean }

async function mainLink(): Promise<Link> {
  const link = new UpstreamLink({
    machineId: 'link-back-spec',
    auth: { accessToken: async () => 'token' },
    events: { down: () => {}, binary: () => {}, up: () => {}, gone: () => {}, status: () => {}, revoked: () => {}, busy: () => {}, localClients: () => ({ desktop: 0, tui: 0 }) },
  })
  stops.push(() => link.stop())
  link.connect()
  await pass(5_000, () => link.isConnected())
  return { isUp: () => link.isConnected() }
}

/** What the lane logged. */
const laneLines: string[] = []

async function laneLink(): Promise<Link & { lane: DeviceLink }> {
  const lane = new DeviceLink({
    auth: { accessToken: async () => 'token' }, backendWsBase: server.url, computerId: 'computer-1', autonomousEnv: 'test', seal,
    peer: (machineId) => (machineId === LINKED ? { machineId, pub: 'PUB', label: 'linked', linkedAt: 1 } as never : null), localMachineId: () => 'this-machine', log: (line) => { laneLines.push(line) },
  })
  stops.push(() => lane.stop())
  void lane.holdForSend(true)
  await pass(5_000, () => lane.status() === 'ready')
  return { lane, isUp: () => lane.status() === 'ready' }
}

/** The server's own ping every 15 s, as the backend's sweep sends a device socket. */
function serverPings(): void {
  const timer = setInterval(() => { for (const ws of server.links) if (ws.readyState === ws.OPEN && !ws.isPaused) ws.ping() }, 15_000)
  stops.push(() => clearInterval(timer))
}

const both = [['the main link', mainLink], ['the lane', laneLink]] as const

describe('a link gone silent', () => {
  it('the main link is given up 18 to 24 s after a ping nobody answered', async () => {
    const link = await mainLink()
    await pass(40_500)
    server.silent()
    const gone = await pass(90_000, () => !link.isUp())
    expect(gone).toBeGreaterThan(19_500 + 18_000 - 1_000)
    expect(gone).toBeLessThanOrEqual(19_500 + 24_000 + 1_000)
  })

  it('the main link waits out a server that only stalls for 15 s', async () => {
    const link = await mainLink()
    await pass(39_500)
    server.silent()
    await pass(15_500)
    server.heard()
    await pass(60_000)
    expect(link.isUp()).toBe(true)
    expect(server.links).toHaveLength(1)
  })

  it('the lane is given up 9 to 15 s after a request nobody answered', async () => {
    const link = await laneLink()
    serverPings()
    await pass(31_000)
    server.silent()
    const asked = link.lane.rpc('ask', {}, 'cloud-machine').catch((error: Error) => error.message)
    expect(await pass(90_000, () => !link.isUp())).toBeLessThanOrEqual(16_000)
    expect(await asked).toContain('socket closed')
  })

  it('the lane is given up with nothing asked, once the server\'s own pings stop', async () => {
    const link = await laneLink()
    serverPings()
    await pass(31_000)
    server.silent()
    expect(await pass(90_000, () => !link.isUp())).toBeLessThanOrEqual(51_000)
  })

  it.each(both)('%s whose answer comes late stays up, for one ping more', async (_which, open) => {
    const link = await open()
    serverPings()
    await pass(16_000)
    if ('lane' in link) void (link as Awaited<ReturnType<typeof laneLink>>).lane.rpc('ask', {}, 'cloud-machine').catch(() => {})
    server.silent()
    const before = server.pings.length
    await pass(_which === 'the lane' ? 5_000 : 9_000)
    server.heard()
    await pass(3_000)
    expect(server.pings.length - before).toBe(_which === 'the lane' ? 1 : 2)
    expect(link.isUp()).toBe(true)
    expect(server.links).toHaveLength(1)
  })
})

describe('a link that is slow, or not listened to, is never dropped', () => {
  it.each(both)('%s on a network whose answers take 5 s, then 9 s', async (_which, open) => {
    const link = await open()
    for (const ms of [5_000, 9_000]) {
      server.slow(ms)
      await pass(120_000)
    }
    expect(link.isUp()).toBe(true)
    expect(server.links).toHaveLength(1)
  })

  it.each(both)('%s as the computer wakes, its network back 8 s later', async (_which, open) => {
    const link = await open()
    serverPings()
    // To where the next ping is about to go out, its answer never to come before the sleep.
    await pass(_which === 'the lane' ? 29_000 : 39_500)
    server.silent()
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 30_000)
    vi.setSystemTime(Date.now() + 30_000)
    await pass(8_000)
    server.heard()
    await pass(60_000)
    expect(link.isUp()).toBe(true)
    expect(server.links).toHaveLength(1)
  })
})

it.each(['', ', also one whose session went meanwhile'])('a lane given up names each turn sent since it was last heard%s, and sends none again', async (gone) => {
  const link = await laneLink()
  serverPings()
  server.links[0]!.on('message', (raw) => {
    if ((JSON.parse(String(raw)) as { type: string }).type === 'e2e_hello') server.links[0]!.send(JSON.stringify({ type: 'e2e_welcome', machineId: LINKED, payload: {} }))
  })
  const lost: unknown[] = []
  link.lane.onUndelivered((what) => { lost.push(what) })
  const turn = (requestId: string) => link.lane.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', requestId } })
  void turn('arrived')
  await pass(31_000)
  server.silent()
  void turn('lost')
  await pass(1_000)
  if (gone) expect(link.lane.resetSession(LINKED)).toBe(true)
  await pass(60_000, () => !link.isUp())
  expect(lost).toEqual([{ machineId: LINKED, type: 'message', agentId: 'a1', requestId: 'lost' }])
  const again: string[] = []
  await pass(10_000, () => server.links.length === 2)
  server.links[1]!.on('message', (raw) => { again.push((JSON.parse(String(raw)) as { type: string }).type) })
  await pass(20_000)
  expect(again).not.toContain('message')
})

it('a turn the lane closed on is named once, though the lane is then given up', async () => {
  const { lane } = await laneLink()
  server.links[0]!.on('message', (raw) => {
    if ((JSON.parse(String(raw)) as { type: string }).type === 'e2e_hello') server.links[0]!.send(JSON.stringify({ type: 'e2e_welcome', machineId: LINKED, payload: {} }))
  })
  const lost: unknown[] = []
  lane.onUndelivered(({ requestId }) => { lost.push(requestId) })
  const turn = (requestId: string) => lane.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', requestId } })
  void turn('arrived')
  await pass(5_000)
  server.silent()
  void turn('sent')
  await pass(1_000)
  let sealed = () => {}
  const sealing = vi.spyOn(seal, 'seal').mockImplementationOnce(async (_machineId, frame) => { await new Promise<void>((resolve) => { sealed = resolve }); return { frame } })
  void turn('not sent')
  await pass(500)
  expect(sealing).toHaveBeenCalledTimes(1)
  server.links[0]!.close()
  await pass(500)
  sealed()
  await pass(20_000)
  expect(lost).toEqual(['not sent', 'sent'])
})

it('a lane that was stopped says nothing more of an answer that never comes', async () => {
  const { lane } = await laneLink()
  await pass(5_000)
  server.silent()
  void lane.rpc('ask', {}, 'cloud-machine').catch(() => {})
  await pass(1_000)
  lane.stop()
  laneLines.length = 0
  await pass(30_000)
  expect(laneLines.filter((line) => line.includes('no answer'))).toEqual([])
})

it('a main link that was stopped says nothing more of an answer that never comes', async () => {
  await mainLink()
  await pass(21_000)
  server.silent()
  await pass(20_000)
  stops.splice(0).forEach((stop) => stop())
  vi.mocked(console.log).mockClear()
  await pass(30_000)
  expect(console.log).not.toHaveBeenCalled()
})

describe('a link that is well', () => {
  it('the main link sends its ping every 20 s and no other', async () => {
    const link = await mainLink()
    await pass(301_000)
    expect(server.pings).toHaveLength(15)
    expect(link.isUp()).toBe(true)
  })

  it('the lane sends none, as the server\'s pings are heard', async () => {
    const link = await laneLink()
    server.links[0]!.ping()
    // Out of step with the lane's own ping, which nothing answers.
    await pass(7_000)
    serverPings()
    await pass(301_000)
    expect(server.pings).toHaveLength(0)
    expect(link.isUp()).toBe(true)
  })
})

it.each(both)('%s dials again at a moment of its own', async (_which, open) => {
  await open()
  await pass(31_000)
  for (const [random, wait] of [[0, 1_000], [0.999, 2_000]] as const) {
    vi.spyOn(Math, 'random').mockReturnValue(random)
    const dials = dialLimits.length
    server.links.at(-1)!.terminate()
    await pass(500)
    const waited = 500 + await pass(10_000, () => dialLimits.length > dials)
    expect(Math.abs(waited - wait)).toBeLessThanOrEqual(500)
    await pass(31_000)
  }
})

describe('a dial nobody answers', () => {
  it.each(both)('%s gives the first after a steady link 5 s, and every other 15', async (_which, open) => {
    const link = await open()
    await pass(31_000)
    server.hang(true)
    for (const ws of server.links) ws.terminate()
    await pass(120_000, () => dialLimits.length === 5)
    expect(dialLimits).toEqual([15_000, 5_000, 15_000, 15_000, 15_000])
    server.hang(false)
    await pass(120_000, () => link.isUp())
    expect(link.isUp()).toBe(true)
    // One dial at a time, and one that was given up and is answered late changes nothing.
    server.answerHeld()
    await pass(30_000)
    expect(server.mostOpening()).toBe(1)
    expect(server.links).toHaveLength(2)
    expect(link.isUp()).toBe(true)
  })

  it.each(both)('%s keeps to 15 s while it drops as soon as it opens', async (_which, open) => {
    await open()
    for (let drop = 1; drop <= 3; drop++) {
      server.links.at(-1)!.terminate()
      await pass(60_000, () => server.links.length === drop + 1)
    }
    expect(dialLimits).toEqual([15_000, 15_000, 15_000, 15_000])
  })
})
