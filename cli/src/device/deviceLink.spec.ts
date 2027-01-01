/**
 * The fleet's lane (deviceLink.ts) against a fake `/api/device-ws` on 127.0.0.1, with its tokens from the
 * core and its E2EE sessions in the gateway (step 10, R3; gateway/lane.ts holds the real ones, with real
 * keys, in lane.spec.ts). It held this machine's identity and sealed in line before; each test here fails
 * if a rule of the lane's was lost in the move to sealing through the gateway, a round trip away:
 *
 *   - a frame for a linked machine is never sent in the clear: one the gateway cannot seal (it restarted
 *     under the lane) goes nowhere, and the next call starts a session again;
 *   - what goes out goes in the order it was handed, and what comes in is read in the order it came,
 *     however long the gateway takes over each;
 *   - the handshake goes in the clear, tagged with its machine; what does not open is never passed on;
 *   - the lane signs in with the core's token, with one forced refresh after a 401;
 *   - the lane's sessions end at the gateway when the lane does.
 */
import { readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { LaneOpened, LaneSeal, LaneSealed } from '../core/api.js'
import { FAKE_COMPUTER_NAME } from '../__fixtures__/computerNameFake.js'
import { DeviceLink, NOT_CONNECTED, type DeviceFrame } from './deviceLink.js'
import { passes } from '../testing/passingClock.js'
import { VERSION } from '../version.js'

// A computer's name that is not its hostname, so the device-ws label shows which one it sends.
vi.mock('../lib/computerName.js', () => import('../__fixtures__/computerNameFake.js'))

const LINKED = 'linked-machine'
const LINKED_2 = 'second-linked-machine'
const CLOUD = 'cloud-machine'
/** Outside text (a server's, a provider's) as long and odd as it comes: none of it may reach a caller or a log (#5352). */
const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
type Frame = Record<string, unknown>

/** The fake backend's device socket: what the lane sent, and a way to send it frames. */
async function fakeDeviceWs(opts: { refuseToken?: string; late?: (frame: Frame, nth: number) => number; refuse?: (nth: number) => number | null } = {}) {
  const received: Frame[] = []
  const tokens: string[] = []
  const urls: string[] = []
  let socket: WebSocket | null = null
  const wss = new WebSocketServer({
    port: 0, host: '127.0.0.1',
    handleProtocols: (protocols) => [...protocols][0] ?? false,
    verifyClient: (info: { req: IncomingMessage }, done: (ok: boolean, code?: number) => void) => {
      const token = String(info.req.headers['sec-websocket-protocol'] ?? '')
      tokens.push(token)
      urls.push(info.req.url ?? '')
      // The backend refusing the nth upgrade with a status of its own (a 429 at its lane cap).
      const status = opts.refuse?.(urls.length)
      if (status) { done(false, status); return }
      done(token !== opts.refuseToken, 401)
    },
  })
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  const listeners = new Set<(frame: Frame) => void>()
  const sockets: WebSocket[] = []
  const heard: Record<string, number> = {}
  wss.on('connection', (ws) => {
    socket = ws
    sockets.push(ws)
    ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as Frame
      const seen = (heard[String(frame.type)] = (heard[String(frame.type)] ?? 0) + 1)
      const take = () => { received.push(frame); for (const listener of listeners) listener(frame) }
      // A loaded machine hands the server a frame some time after the lane sent it: `late` says how long, per frame.
      const wait = opts.late?.(frame, seen) ?? 0
      if (wait > 0) setTimeout(take, wait); else take()
    })
  })
  const port = (wss.address() as { port: number }).port
  return {
    url: `ws://127.0.0.1:${port}`,
    received,
    tokens,
    /** Each upgrade's path and query, as the lane dialed it. */
    urls,
    /** Frames for machines, as the lane sent them: its own control frames left out. */
    forMachines: () => received.filter((frame) => frame.type !== 'device_hello' && frame.type !== 'machines_watch' && frame.type !== 'ping'),
    send: (frame: Frame) => socket?.send(JSON.stringify(frame)),
    /** Every socket the lane opened, oldest first. */
    sockets,
    /** The backend closes the newest socket, as a restart or a network drop does. */
    closeCurrent: (code = 1012) => socket?.close(code),
    /** The socket to this lane closing under it, as a relay restart or a network change does. */
    drop: () => socket?.terminate(),
    on: (listener: (frame: Frame) => void) => { listeners.add(listener) },
    close: () => new Promise<void>((resolve) => { for (const client of wss.clients) client.terminate(); wss.close(() => resolve()) }),
  }
}

/** The gateway's side of the lane, faked: each seal marks the frame, and a test can make it slow or lost. */
function fakeSeal() {
  // Each sealed frame carries its counter, as a real envelope does (`__e2e.n`): a refusal names it.
  const counters = new Map<string, number>()
  const sealed = vi.fn(async (machineId: string, frame: Frame): Promise<LaneSealed> => {
    const n = counters.get(machineId) ?? 0
    counters.set(machineId, n + 1)
    return { frame: { ...frame, payload: { __e2e: { of: frame.type, n } } } }
  })
  const opened = vi.fn(async (_machineId: string, frame: Frame): Promise<LaneOpened> =>
    ({ frame: { ...frame, payload: { opened: (frame.payload as { __e2e: unknown }).__e2e } } }))
  const seal = {
    hello: vi.fn(async (machineId: string, peerPub: string) => ({ type: 'e2e_hello', payload: { for: machineId, peerPub } })),
    welcome: vi.fn(async () => true),
    rekey: vi.fn(async () => {}),
    seal: sealed,
    open: opened,
    drop: vi.fn(),
  } satisfies LaneSeal
  return seal
}

const links: DeviceLink[] = []
const servers: Array<{ close(): Promise<void> }> = []
/** Where between a redial's least wait and its most: the least, unless a test says otherwise. */
beforeEach(() => { vi.spyOn(Math, 'random').mockReturnValue(0) })
afterEach(async () => {
  for (const link of links.splice(0)) link.stop()
  for (const server of servers.splice(0)) await server.close()
})

async function lane(over: { refuseToken?: string; refuse?: (nth: number) => number | null; late?: (frame: Frame, nth: number) => number; auth?: { accessToken(options?: { force?: boolean; failedToken?: string }): Promise<string> }; welcome?: boolean; now?: () => number; linked?: Set<string>; handshakeMs?: number; renewEveryMs?: number; dials?: () => number } = {}) {
  const server = await fakeDeviceWs({ refuseToken: over.refuseToken, late: over.late, refuse: over.refuse })
  servers.push(server)
  const seal = fakeSeal()
  const lines: string[] = []
  const peerReads: string[] = []
  const auth = over.auth ?? { accessToken: vi.fn(async () => 'token-1') }
  const link = new DeviceLink({
    auth, backendWsBase: server.url, computerId: 'computer-1', autonomousEnv: 'test', seal,
    peer: (machineId) => {
      peerReads.push(machineId)
      return (over.linked ?? new Set([LINKED, LINKED_2])).has(machineId) ? { machineId, pub: 'LINKED-PUB', label: 'linked', linkedAt: 1 } as never : null
    },
    localMachineId: () => 'this-machine',
    log: (line) => { lines.push(line) },
    ...(over.now ? { now: over.now } : {}),
    ...(over.handshakeMs ? { handshakeTimeoutMs: over.handshakeMs } : {}),
    ...(over.renewEveryMs ? { renewEveryMs: over.renewEveryMs } : {}),
    ...(over.dials ? { dials: over.dials } : {}),
  })
  links.push(link)
  // The far machine answers every hello with a welcome, as a linked daemon does.
  server.on((frame) => {
    if (frame.type === 'e2e_hello' && over.welcome !== false) server.send({ type: 'e2e_welcome', machineId: frame.machineId, payload: { ephPub: 'E' } })
  })
  const heard: DeviceFrame[] = []
  link.onFrame((frame) => { heard.push(frame) })
  return { server, seal, link, lines, auth, heard, peerReads }
}

const until = async (what: string, check: () => boolean, ms = 4_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('the fleet\'s lane, sealed by the gateway', () => {
  // The backend's tests read this file as the new CLI's hello (backend/src/lib/deviceHello.test.ts,
  // backend/integration/oldDeviceHello.test.ts): a hello that changes here must change there too.
  const CLI_HELLO = JSON.parse(readFileSync(new URL('../../../tests/fixtures/cli-device-hello.json', import.meta.url), 'utf8')) as Frame

  it('says hello with its version as cliVersion, never as firmware', async () => {
    const { server, link } = await lane({ dials: () => 1 })
    await link.online()
    await until('the hello', () => server.received.some((frame) => frame.type === 'device_hello'))
    const hello = server.received.find((frame) => frame.type === 'device_hello')!
    expect(hello).toEqual({ ...CLI_HELLO, payload: { ...(CLI_HELLO.payload as Frame), cliVersion: VERSION } })
    expect(hello.payload).not.toHaveProperty('firmwareVersion')
  })

  it('says which backend it dials in fixed words, never its URL', async () => {
    const { link, lines } = await lane()
    await link.online()
    expect(lines.filter((line) => line.startsWith('device: connecting'))).toEqual(['device: connecting → another backend'])
    expect(lines.join('\n')).not.toContain('127.0.0.1')
  })

  it('sends a linked machine nothing in the clear: what the gateway cannot seal goes nowhere, and a session starts again', async () => {
    const { server, seal, link, lines } = await lane()
    await link.online()
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { content: 'the owner typed this' } })
    await until('the sealed message', () => server.forMachines().some((frame) => frame.type === 'message'))
    // The handshake went first, in the clear and tagged with its machine; the message sealed after it.
    expect(server.forMachines().map((frame) => frame.type)).toEqual(['e2e_hello', 'message'])
    expect(server.forMachines()[0]).toEqual({ type: 'e2e_hello', machineId: LINKED, payload: { for: LINKED, peerPub: 'LINKED-PUB' } })
    expect(seal.welcome).toHaveBeenCalledWith(LINKED, { ephPub: 'E' })
    // The gateway restarted under the lane: it holds no session, and the frame is dropped, never sent as is.
    seal.seal.mockResolvedValueOnce({ lost: true })
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { content: 'never in the clear' } })
    await until('the drop to be said', () => lines.some((line) => line.includes('its E2EE session is gone')))
    // And the next call starts a session again before it sends.
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { content: 'after the restart' } })
    await until('the second sealed message', () => server.forMachines().filter((frame) => frame.type === 'message').length === 2)
    expect(seal.hello).toHaveBeenCalledTimes(2)
    expect(server.forMachines().map((frame) => frame.type)).toEqual(['e2e_hello', 'message', 'e2e_hello', 'message'])
    expect(JSON.stringify(server.received)).not.toContain('the owner typed this')
    expect(JSON.stringify(server.received)).not.toContain('never in the clear')
    expect(JSON.stringify(server.received)).not.toContain('after the restart')
  })

  it('sends a frame that would be sealed nowhere while the gateway cannot start a session', async () => {
    const { server, seal, link, lines } = await lane()
    await link.online()
    seal.hello.mockRejectedValueOnce(new Error('the gateway could not start an E2EE session: it is not running'))
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { content: 'never in the clear' } })
    expect(lines).toContain('device: dropped message for linked-machine — Error')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(server.forMachines()).toEqual([])
  })

  it('sends in the order it was handed, however long the gateway takes to seal', async () => {
    const { server, seal, link } = await lane()
    await link.online()
    await link.establish(LINKED)
    let release!: () => void
    seal.seal.mockImplementationOnce(async (_m, frame) => {
      await new Promise<void>((resolve) => { release = resolve })
      return { frame: { ...frame, payload: { __e2e: { of: frame.type } } } }
    })
    link.send({ type: 'first', machineId: LINKED, payload: {} })
    // A frame for a machine the backend runs itself is never sealed: it waits its turn all the same.
    link.send({ type: 'second', machineId: CLOUD, payload: {} })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(server.forMachines().map((frame) => frame.type)).toEqual(['e2e_hello'])
    release()
    await until('both frames', () => server.forMachines().length === 3)
    expect(server.forMachines().map((frame) => frame.type)).toEqual(['e2e_hello', 'first', 'second'])
    expect(server.forMachines()[1].payload).toEqual({ __e2e: { of: 'first' } })
    expect(server.forMachines()[2].payload).toEqual({})
  })

  it('reads what comes in in order, opens only what was sealed, and never passes on what does not open', async () => {
    const { server, seal, link, heard, lines } = await lane()
    await link.online()
    await link.establish(LINKED)
    let release!: () => void
    seal.open.mockImplementationOnce(async (_m, frame) => {
      await new Promise<void>((resolve) => { release = resolve })
      return { frame: { ...frame, payload: { opened: 'first' } } }
    })
    server.send({ type: 'card', machineId: LINKED, payload: { __e2e: { n: 1 } } })
    server.send({ type: 'status', machineId: LINKED, payload: { plain: true } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(heard).toEqual([])
    release()
    await until('both frames', () => heard.length === 2)
    expect(heard).toEqual([
      { type: 'card', machineId: LINKED, payload: { opened: 'first' } },
      { type: 'status', machineId: LINKED, payload: { plain: true } },
    ])
    // Only the sealed one went to the gateway.
    expect(seal.open).toHaveBeenCalledTimes(1)
    seal.open.mockResolvedValueOnce({ unreadable: true })
    server.send({ type: 'card', machineId: LINKED, payload: { __e2e: { n: 2 } } })
    await until('the drop to be said', () => lines.some((line) => line === 'device: could not decrypt card — dropped'))
    // The gateway lost the session: the frame is not passed on as it came, but held, a session started
    // again for it, and read under that one.
    seal.open.mockResolvedValueOnce({ lost: true })
    server.send({ type: 'card', machineId: LINKED, payload: { __e2e: { n: 3 } } })
    await until('the loss to be said', () => lines.some((line) => line.includes('the E2EE session with linked-machine is gone')))
    await until('the card, under the new session', () => heard.length === 3)
    expect(heard[2]).toEqual({ type: 'card', machineId: LINKED, payload: { opened: { n: 3 } } })
    await link.establish(LINKED)
    expect(seal.hello).toHaveBeenCalledTimes(2)
  })

  it('asks a linked machine through the gateway both ways: the request sealed, the reply opened before it is read', async () => {
    const { server, seal, link } = await lane()
    await link.online()
    const answer = link.rpc('agents_list', { scope: 'all' }, LINKED)
    await until('the request', () => server.forMachines().some((frame) => frame.type === 'agents_list'))
    expect(server.forMachines().find((frame) => frame.type === 'agents_list')!.payload).toEqual({ __e2e: { of: 'agents_list', n: 0 } })
    // What the gateway sealed carried the request id; the reply that comes back sealed is opened to it.
    const asked = seal.seal.mock.calls.find(([, frame]) => frame.type === 'agents_list')![1] as { payload: { requestId: string } }
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: asked.payload.requestId, agents: ['on B'] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 1 } } })
    expect(await answer).toEqual({ requestId: asked.payload.requestId, agents: ['on B'] })
  })

  it('a device\'s error is logged by its code or length', async () => {
    const { server, seal, link, lines } = await lane()
    await link.online()
    const words = 'peer said /Users/sentinel/x'
    for (const [nth, error] of [[0, words], [1, 'NOT_FOUND']] as const) {
      const answer = link.rpc('agents_list', { scope: 'all' }, LINKED)
      await until('the request', () => seal.seal.mock.calls.filter(([, frame]) => frame.type === 'agents_list').length > nth)
      seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: askedId(seal, LINKED, 'agents_list', nth), error } } })
      server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: nth + 1 } } })
      // The caller still reads the device's own words; only the log line drops them.
      await expect(answer).rejects.toThrow(error)
    }
    const logged = lines.join('\n')
    expect(logged).not.toContain('sentinel')
    expect(logged).toContain(`device: agents_list_result error=text(${words.length})`)
    expect(logged).toContain('device: agents_list_result error=NOT_FOUND')
  })

  // The hub answers a *_result with an exception's text (backend deviceWs.ts errMsg): in the clear, only a code reaches
  // the caller (#5352). A sealed peer's words above keep their path.
  it('a refusal in the clear reaches the caller as a code, never its words (#5352)', async () => {
    const { server, link, lines } = await lane()
    await link.online()
    // A code is what the log keeps as one (lib/log.ts codeOrLength): one rule for both.
    const cases: Array<[string, string]> = [
      [OUTSIDE, 'REFUSED'], ['AGENT_BUSY', 'AGENT_BUSY'], ['E2EE_REQUIRED', 'E2EE_REQUIRED'],
      ['A'.repeat(41), 'REFUSED'], ['A'.repeat(65), 'REFUSED'], ['not_found', 'REFUSED'],
    ]
    for (const [nth, [error, expected]] of cases.entries()) {
      const answer = link.rpc('agent_fork', { agentId: 'c1' }, CLOUD)
      await until('the request', () => server.received.filter((frame) => frame.type === 'agent_fork').length > nth)
      const { requestId } = server.received.filter((frame) => frame.type === 'agent_fork')[nth]!.payload as { requestId: string }
      server.send({ type: 'agent_fork_result', machineId: CLOUD, payload: { requestId, error } })
      await expect(answer).rejects.toMatchObject({ message: expected })
    }
    expect(lines).toContain('device: agent_fork_result error=text(2000)')
    expect(lines.join('\n')).not.toContain('PROVIDER-WORDS-5352')
  })

  it('a machine that refuses this one\'s key fails its session, and it ends at the gateway', async () => {
    const { server, seal, link } = await lane({ handshakeMs: 300 })
    await link.online()
    await link.establish(LINKED)
    server.send({ type: 'e2e_rekey', machineId: LINKED, payload: { epoch: 'next' } })
    await until('the rekey', () => seal.rekey.mock.calls.length === 1)
    expect(seal.rekey).toHaveBeenCalledWith(LINKED, { epoch: 'next' })
    // A rekey for a machine with no session is not the gateway's business.
    server.send({ type: 'e2e_rekey', machineId: 'nobody', payload: {} })
    server.send({ type: 'e2e_denied', machineId: LINKED, payload: {} })
    await until('the session to end at the gateway', () => seal.drop.mock.calls.length === 1)
    expect(seal.drop).toHaveBeenCalledWith(LINKED)
    expect(seal.rekey).toHaveBeenCalledTimes(1)
    // A welcome the gateway turns down is ignored, and the hello it answered times out with nothing in its place.
    seal.welcome.mockResolvedValueOnce(false)
    await expect(link.establish(LINKED)).rejects.toThrow('did not answer the E2EE hello')
    // A reset says so to the gateway too, and the lane stopping ends every session it has there.
    await link.establish(LINKED)
    expect(link.resetSession(LINKED)).toBe(true)
    expect(seal.drop).toHaveBeenLastCalledWith(LINKED)
    await link.establish(LINKED)
    const drops = seal.drop.mock.calls.length
    link.stop()
    expect(seal.drop.mock.calls.length).toBe(drops + 1)
  })

  it('signs in with the core\'s token, refreshed once after a 401, and holds none of its own', async () => {
    const auth = { accessToken: vi.fn(async (options?: { force?: boolean; failedToken?: string }) => (options?.force ? 'token-2' : 'token-1')) }
    const { server, link } = await lane({ refuseToken: 'token-1', auth })
    await link.online()
    expect(auth.accessToken).toHaveBeenNthCalledWith(1)
    expect(auth.accessToken).toHaveBeenNthCalledWith(2, { force: true, failedToken: 'token-1' })
    expect(server.tokens).toEqual(['token-1', 'token-2'])
  })

  // The backend names a new device binding with this label once and never renames it.
  it('labels its socket with the computer\'s name, not its hostname', async () => {
    const { server, link } = await lane()
    await link.online()
    expect(new URL(server.urls[0]!, 'ws://backend').searchParams.get('label')).toBe(FAKE_COMPUTER_NAME)
  })
})

/** What each hello the lane said carried, in order. */
const hellos = (server: { received: Frame[] }) => server.received.filter((frame) => frame.type === 'device_hello').map((frame) => frame.payload as Frame)
/** The lane an upgrade asked for: `send`, or null for the full one. */
const laneOf = (url: string) => new URL(url, 'ws://backend').searchParams.get('lane')
/** Wait for what the sockets do without moving the faked timers (`until` waits on one). */
const settles = async (what: string, check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 4_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

// #5597: the hello says how many dials are greeted on this computer, so the account's other computers know it has one.
// A computer with none holds a send-only socket (`lane=send`) to post its notices to the dials elsewhere, sealed only.
describe('the lane for the account\'s dials', () => {
  it('says hello again when its dials change, on a full socket only', async () => {
    let dials = 0
    const full = await lane({ dials: () => dials })
    // No socket: nothing, not even a frame dropped.
    full.link.dialsChanged()
    await full.link.online()
    dials = 1
    full.link.dialsChanged()
    await until('the second hello', () => hellos(full.server).length === 2)
    expect(hellos(full.server).map((hello) => hello.dials)).toEqual([0, 1])
    // A send-only socket says no dial whatever is greeted here, so it has nothing new to say.
    const sendOnly = await lane({ dials: () => dials })
    await sendOnly.link.holdForSend(true)
    sendOnly.link.dialsChanged()
    sendOnly.link.send({ type: 'ping' })
    await until('the ping sent after it', () => sendOnly.server.received.some((frame) => frame.type === 'ping'))
    expect(hellos(sendOnly.server).map((hello) => hello.dials)).toEqual([0])
    expect([...full.lines, ...sendOnly.lines].filter((line) => line.includes('dropped device_hello'))).toEqual([])
  })

  // A dial host's lost machines are back once its own socket is (devices.ts): told at each open, a reconnect's too.
  // Of each the log had "Error" alone, and nobody could say which it was (2026-12-31).
  it('fails with a code of its own where no answer comes in time, no hello is answered, or the socket goes', async () => {
    const { server, link } = await lane({ handshakeMs: 200 })
    await link.online()
    await link.establish(LINKED)
    const asks = (timeoutMs: number) => link.rpc('notice_post', {}, LINKED, { sealedOnly: true, timeoutMs }).catch((error: Error) => error)
    expect(await asks(20)).toMatchObject({ message: 'notice_post timed out', code: 'REQUEST_TIMEOUT' })
    const cut = asks(5_000)
    await until('the request', () => server.received.filter((frame) => frame.machineId === LINKED).length >= 2)
    server.closeCurrent(1012)
    expect(await cut).toMatchObject({ message: 'socket closed (1012)', code: 'LANE_CLOSED' })
    const quiet = await lane({ handshakeMs: 20, welcome: false })
    await quiet.link.online()
    expect(await quiet.link.establish(LINKED).catch((error: Error) => error)).toMatchObject({ code: 'HELLO_TIMEOUT' })
  })

  it('says each time its socket opens, after a drop too', async () => {
    const { server, link } = await lane()
    let opened = 0
    link.onOpen(() => { opened += 1 })
    await link.online()
    expect(opened).toBe(1)
    server.closeCurrent(1012)
    await until('the reconnect', () => opened === 2, 4_000)
    expect(server.sockets).toHaveLength(2)
  })

  it('holds a send-only socket that says so, and says no dial', async () => {
    const { server, link } = await lane({ dials: () => 1 })
    await link.holdForSend(true)
    await until('its hello', () => hellos(server).length === 1)
    expect(laneOf(server.urls[0]!)).toBe('send')
    expect(hellos(server)[0]!.dials).toBe(0)
    // Dropped, it comes back as the lane does: send-only again.
    server.closeCurrent(1012)
    await until('the reconnect', () => hellos(server).length === 2, 4_000)
    expect(server.urls.map((url) => laneOf(url))).toEqual(['send', 'send'])
    expect(hellos(server).map((hello) => hello.dials)).toEqual([0, 0])
  })

  it('makes a send-only socket full for a dial, and send-only again when it goes', async () => {
    let dials = 0
    const { server, link } = await lane({ dials: () => dials })
    await link.holdForSend(true)
    // A dial is plugged in here: a full socket, which says its dial, replaces the send-only one.
    dials = 1
    await link.online()
    await until('the full socket\'s hello', () => hellos(server).length === 2)
    await until('the send-only socket to close', () => server.sockets[0]!.readyState === 3)
    // Held for sending as well, the full socket carries it: nothing new is dialled.
    await link.holdForSend(true)
    // The dial goes while the send hold remains: send-only again.
    dials = 0
    link.release()
    await until('the send-only socket again', () => hellos(server).length === 3)
    await until('the full socket to close', () => server.sockets[1]!.readyState === 3)
    expect(server.urls.map((url) => laneOf(url))).toEqual(['send', null, 'send'])
    expect(hellos(server).map((hello) => hello.dials)).toEqual([0, 1, 0])
  })

  // A dial plugged in as the daemon started ends the send hold while that socket is still opening: the dial's own opening
  // failed with it, and nothing tried again until the next restart (2026-12-31).
  it.each(['before', 'after'] as const)('opens for a dial while the socket held for sending is still opening, the hold let go %s it asks', async (order) => {
    const { server, link } = await lane({ dials: () => 1 })
    const held = link.holdForSend(true).catch(() => {}), socket = () => (link as unknown as { ws: { readyState: number } | null }).ws
    while (!socket()) await new Promise((next) => setImmediate(next))
    expect(socket()!.readyState).toBe(0)
    let online: Promise<void>
    if (order === 'before') {
      await link.holdForSend(false)
      online = link.online()
    } else {
      online = link.online()
      await link.holdForSend(false)
    }
    await online
    await held
    await until('the full socket', () => hellos(server).some((hello) => hello.dials === 1))
    expect(laneOf(server.urls.at(-1)!)).toBeNull()
    expect(link.status()).toBe('ready')
  })

  it('leaves a dial that failed by itself to its one next try, whoever joined it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const { server, link } = await lane({ refuse: (nth) => (nth === 1 ? 429 : null) })
      const both = await Promise.allSettled([link.holdForSend(true), link.online()])
      expect(both.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
      expect([server.urls.length, vi.getTimerCount()]).toEqual([1, 1])
      await vi.advanceTimersByTimeAsync(1_000)
      await settles('the next try', () => hellos(server).length === 1)
      expect(server.urls).toHaveLength(2)
    } finally { vi.useRealTimers() }
  })

  it('lets go of a send-only socket no longer held', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const { server, link } = await lane()
      await link.holdForSend(true)
      // Dropped: the lane's reconnect waits out its backoff.
      server.closeCurrent(1012)
      await settles('the drop', () => link.status() === 'idle' && server.sockets[0]!.readyState === 3)
      await link.holdForSend(false)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(server.sockets).toHaveLength(1)
      // Held again and let go while its socket is up: no socket remains, and no timer.
      await link.holdForSend(true)
      expect(server.sockets).toHaveLength(2)
      await link.holdForSend(false)
      await settles('the socket and its timers to go', () => server.sockets[1]!.readyState === 3 && vi.getTimerCount() === 0)
      expect(link.status()).toBe('idle')
    } finally { vi.useRealTimers() }
  })

  // The backend sends every socket its owner's machine list as it opens (backend deviceWs.ts watchMachines), a send-only
  // one too, which may not ask for it: it refuses a lane's `machines_watch` (SEND_ONLY_LANE).
  it('hears the machine list on a send-only socket without asking for it', async () => {
    const { server, link, heard } = await lane()
    await link.holdForSend(true)
    server.send({ type: 'machines_status', payload: { full: true, statuses: [{ machineId: LINKED, online: true, dial: true }] } })
    await until('the list', () => heard.some((frame) => frame.type === 'machines_status'))
    expect(heard.find((frame) => frame.type === 'machines_status')!.payload).toEqual({ full: true, statuses: [{ machineId: LINKED, online: true, dial: true }] })
    expect(server.received.map((frame) => frame.type)).toEqual(['device_hello'])
  })

  // The backend's cap on a user's live lanes answers the upgrade 429: busy, not signed out. Waited out on the lane's own
  // backoff, never with a token refresh, and never given up.
  it('waits and dials again on its backoff when the backend has too many lanes, never as signed out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const { server, link, auth } = await lane({ refuse: (nth) => (nth <= 3 ? 429 : null) })
      await expect(link.holdForSend(true)).rejects.toThrow('429')
      for (const [nth, wait] of [[1, 1_000], [2, 2_000], [3, 4_000]] as const) {
        await settles(`refusal ${nth} to set the next try`, () => link.status() === 'idle' && vi.getTimerCount() === 1)
        // Its next try dials at once when its timer fires (status 'connecting'): not a moment before the backoff.
        await vi.advanceTimersByTimeAsync(wait - 1)
        expect(link.status()).toBe('idle')
        await vi.advanceTimersByTimeAsync(1)
        expect(link.status()).toBe('connecting')
        await settles(`try ${nth + 1}`, () => server.urls.length === nth + 1)
      }
      await settles('the lane', () => hellos(server).length === 1)
      expect(link.status()).toBe('ready')
      expect(server.urls.map((url) => laneOf(url))).toEqual(['send', 'send', 'send', 'send'])
      expect(auth.accessToken).toHaveBeenCalledTimes(4)
      expect(auth.accessToken).not.toHaveBeenCalledWith(expect.objectContaining({ force: true }))
    } finally { vi.useRealTimers() }
  })

  // A lane closed as soon as it opened (a refusal right after open, a subscribe that failed) is no working lane: its
  // backoff goes on. One that stayed up starts it again.
  it('backs off a socket that closes as it opens, and starts again after one that stayed up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      let now = 1_000_000
      const { server, link } = await lane({ now: () => now })
      await link.holdForSend(true)
      const dropped = async (what: string): Promise<void> => {
        server.closeCurrent(1012)
        await settles(what, () => link.status() === 'idle' && vi.getTimerCount() === 1)
      }
      await dropped('the first drop')
      await vi.advanceTimersByTimeAsync(1_000)
      await settles('the second socket', () => hellos(server).length === 2)
      await dropped('the second socket closing as it opened')
      // Its next try dials at once when its timer fires (status 'connecting'): not a moment before the backoff.
      await vi.advanceTimersByTimeAsync(1_999)
      expect(link.status()).toBe('idle')
      await vi.advanceTimersByTimeAsync(1)
      expect(link.status()).toBe('connecting')
      await settles('the third socket', () => hellos(server).length === 3)
      now += 10_000
      await dropped('the third socket after ten seconds up')
      await vi.advanceTimersByTimeAsync(999)
      expect(link.status()).toBe('idle')
      await vi.advanceTimersByTimeAsync(1)
      expect(link.status()).toBe('connecting')
      await settles('the fourth socket', () => hellos(server).length === 4)
    } finally { vi.useRealTimers() }
  })

  it('takes no answer in the clear as a sealed-only request\'s', async () => {
    const { server, seal, link, lines } = await lane()
    await link.online()
    await link.establish(LINKED_2)
    let outcome = ''
    const asked = link.rpc('notice_post', { kind: 'card' }, LINKED, { sealedOnly: true })
    void asked.then(() => { outcome = 'answered' }, (error: Error) => { outcome = error.message })
    await until('the request', () => seal.seal.mock.calls.some(([, frame]) => frame.type === 'notice_post'))
    const requestId = askedId(seal, LINKED, 'notice_post')
    // In the clear, as the relay can write it: a take, and a refusal as the hub words one.
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { requestId, taken: ['0123abcd'] } })
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { requestId, error: 'E2EE_REQUIRED' } })
    // Under the machine's group key, which every commander of it holds.
    seal.open.mockResolvedValueOnce({ frame: { type: 'notice_post_result', machineId: LINKED, payload: { requestId, taken: ['0123abcd'] } } })
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { __e2e: { k: 'g', n: 1, epoch: 'e' } } })
    // Sealed by another machine of the account, under its own session with this daemon.
    seal.open.mockResolvedValueOnce({ frame: { type: 'notice_post_result', machineId: LINKED_2, payload: { requestId, taken: ['0123abcd'] } } })
    server.send({ type: 'notice_post_result', machineId: LINKED_2, payload: { __e2e: { n: 1 } } })
    // A reply nobody waits for, read after all of them: once it is, each of them was.
    server.send({ type: 'after_result', payload: { requestId: 'nobody' } })
    await until('every answer read', () => lines.includes('device: unmatched after_result'))
    expect(outcome).toBe('')
    expect(lines.filter((line) => line === 'device: ignored a notice_post_result not sealed by the machine asked')).toHaveLength(4)
    // Its machine's own answer, under the session it shares with this daemon alone.
    seal.open.mockResolvedValueOnce({ frame: { type: 'notice_post_result', machineId: LINKED, payload: { requestId, taken: ['0123abcd'] } } })
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { __e2e: { n: 2 } } })
    expect(await asked).toEqual({ requestId, taken: ['0123abcd'] })
  })

  it('sends a sealed-only request to no unpinned machine', async () => {
    const { server, seal, link } = await lane()
    await link.online()
    const asked = [CLOUD, ''].map((machineId) => link.rpc('notice_post', { kind: 'card' }, machineId, { sealedOnly: true }).catch((error: Error) => error))
    // Sent after them: once it is there, whatever they sent would be too.
    link.send({ type: 'ping' })
    await until('the ping sent after them', () => server.received.some((frame) => frame.type === 'ping'))
    expect(server.forMachines()).toEqual([])
    expect(seal.hello).not.toHaveBeenCalled()
    expect(await Promise.all(asked)).toEqual([new Error('NOT_LINKED'), new Error('NOT_LINKED')])
    // Unpaired in another process between the request's check and its handshake: still nothing in the clear.
    const unpaired = await lane({ linked: new (class extends Set<string> {
      override has(machineId: string): boolean { const had = super.has(machineId); this.delete(machineId); return had }
    })([LINKED]) })
    await unpaired.link.online()
    const late = unpaired.link.rpc('notice_post', { kind: 'card' }, LINKED, { sealedOnly: true }).catch((error: Error) => error)
    unpaired.link.send({ type: 'ping' })
    await until('the ping sent after it', () => unpaired.server.received.some((frame) => frame.type === 'ping'))
    expect(unpaired.server.forMachines()).toEqual([])
    expect(await late).toEqual(new Error('E2EE_SESSION_GONE'))
  })

  it('waits a sealed-only request\'s own time', async () => {
    // A clock that moves a millisecond each time it is read, as real time does under load (#5848): with the socket
    // already open, two reads around no wait at all cut the request's time to 24 999 ms.
    let clock = 0
    const { link, lines } = await lane({ now: () => ++clock })
    await link.online()
    await link.establish(LINKED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const asked = link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true, timeoutMs: 25_000 }).catch((error: Error) => error)
      await passes(15_000)
      expect(lines.some((line) => line.includes('notice_post timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(lines.some((line) => line.includes('notice_post timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await asked).toMatchObject({ message: 'notice_post timed out', code: 'REQUEST_TIMEOUT' })
      expect(lines).toContain('device: notice_post timed out after 25000 ms')
    } finally { vi.useRealTimers() }
  })

  // A dial's attach syncs the other computers as its lane opens (cable/noticeSyncs.ts): failed at once, the sync waited a
  // minute for its next try.
  it('a request asked while the lane opens waits for it, and is answered', async () => {
    const { server, seal, link } = await lane()
    const opening = link.online()
    const asked = link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true })
    let failed: Error | undefined
    asked.catch((error: Error) => { failed = error })
    await opening
    await until('the request or its failure', () => failed !== undefined || seal.seal.mock.calls.some(([, frame]) => frame.type === 'notice_post'))
    expect(failed).toBeUndefined()
    const requestId = askedId(seal, LINKED, 'notice_post')
    seal.open.mockResolvedValueOnce({ frame: { type: 'notice_post_result', machineId: LINKED, payload: { requestId, ok: true } } })
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { __e2e: { n: 1 } } })
    expect(await asked).toEqual({ requestId, ok: true })
    expect(hellos(server)).toHaveLength(1)
  })

  it('a request whose lane does not open within its own time fails by name, having sent nothing', async () => {
    // The token never comes, so the lane's dial never ends.
    const { server, link, seal } = await lane({ auth: { accessToken: () => new Promise<string>(() => {}) } })
    void link.online()
    const started = Date.now()
    const asked = await link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true, timeoutMs: 200 }).catch((error: Error) => error)
    expect(asked).toEqual(new Error(NOT_CONNECTED))
    expect(Date.now() - started).toBeGreaterThanOrEqual(190)
    expect(seal.hello).not.toHaveBeenCalled()
    expect(server.received).toEqual([])
  })

  // A send-only lane is held and its sessions started at once, as the account's dial hosts are read (services/devices.ts
  // followHosts): the hello went before the socket was open, and was lost.
  it('a session started while the lane opens says its hello once the socket is, and comes up', async () => {
    const { server, link } = await lane({ handshakeMs: 1_000 })
    const opening = link.holdForSend(true)
    const established = link.establish(LINKED).then(() => 'up', (error: Error) => error.message)
    await opening
    expect(await established).toBe('up')
    expect(server.received.map((frame) => frame.type)).toEqual(['device_hello', 'e2e_hello'])
  })

  it('a session whose lane does not open within the hello\'s time fails by name, having said nothing', async () => {
    const { link, seal } = await lane({ handshakeMs: 200, auth: { accessToken: () => new Promise<string>(() => {}) } })
    void link.holdForSend(true)
    expect(await link.establish(LINKED).catch((error: Error) => error)).toEqual(new Error(NOT_CONNECTED))
    expect(seal.hello).not.toHaveBeenCalled()
  })

  // A dial's attach syncs the account's other computers before the cable host asks for the lane (cableHost.ts
  // onDialAttached: `watching`, then openLane): no dial is under way yet as the sync is asked.
  it('a request asked just before the lane is opened waits for it too, and is answered', async () => {
    const { server, seal, link } = await lane()
    const asked = link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true })
    let failed: Error | undefined
    asked.catch((error: Error) => { failed = error })
    await link.online()
    await until('the request or its failure', () => failed !== undefined || seal.seal.mock.calls.some(([, frame]) => frame.type === 'notice_post'))
    expect(failed).toBeUndefined()
    const requestId = askedId(seal, LINKED, 'notice_post')
    seal.open.mockResolvedValueOnce({ frame: { type: 'notice_post_result', machineId: LINKED, payload: { requestId, ok: true } } })
    server.send({ type: 'notice_post_result', machineId: LINKED, payload: { __e2e: { n: 1 } } })
    expect(await asked).toEqual({ requestId, ok: true })
  })

  it('a request with no lane opened within its own time fails by name, having sent nothing', async () => {
    const { server, link, seal } = await lane()
    const started = Date.now()
    expect(await link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true, timeoutMs: 200 }).catch((error: Error) => error))
      .toEqual(new Error(NOT_CONNECTED))
    expect(Date.now() - started).toBeGreaterThanOrEqual(190)
    expect(seal.hello).not.toHaveBeenCalled()
    expect(server.sockets).toEqual([])
  })

  // A request's own time counts the wait for its socket, never its E2EE handshake, which has a time of its own.
  it('leaves a request its whole time after a slow handshake', async () => {
    let now = 0
    const { server, link, lines } = await lane({ welcome: false, now: () => now })
    await link.online()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const asked = link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true, timeoutMs: 25_000 }).catch((error: Error) => error)
      await settles('the hello', () => server.received.some((frame) => frame.type === 'e2e_hello'))
      now += 10_000
      await passes(10_000)
      server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
      await settles('the request', () => server.received.some((frame) => frame.type === 'notice_post'))
      await passes(24_999)
      expect(lines.some((line) => line.includes('notice_post timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await asked).toMatchObject({ message: 'notice_post timed out', code: 'REQUEST_TIMEOUT' })
      expect(lines).toContain('device: notice_post timed out after 25000 ms')
    } finally { vi.useRealTimers() }
  })

  it('fails a request by name, having sent nothing, when the wait for its socket took its whole time', async () => {
    let now = 0
    const { server, seal, link } = await lane({ now: () => now })
    const asked = link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true, timeoutMs: 5_000 }).catch((error: Error) => error)
    now += 5_000
    await link.online()
    expect(await asked).toEqual(new Error(NOT_CONNECTED))
    expect(seal.hello).not.toHaveBeenCalled()
    expect(server.forMachines()).toEqual([])
  })

  // The daemon stopping ends the lane for good: nothing waiting for it to open waits out its time.
  it('fails a request and a session waiting for the lane at once when it stops, and leaves no timer', async () => {
    const { link, seal } = await lane()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      const outcomes: unknown[] = []
      void link.rpc('notice_post', { kind: 'sync' }, LINKED, { sealedOnly: true }).catch((error: Error) => { outcomes.push(error) })
      void link.establish(LINKED).catch((error: Error) => { outcomes.push(error) })
      expect(vi.getTimerCount()).toBe(2)
      link.stop()
      await vi.advanceTimersByTimeAsync(0)
      expect(outcomes).toEqual([new Error(NOT_CONNECTED), new Error(NOT_CONNECTED)])
      expect(vi.getTimerCount()).toBe(0)
      expect(seal.hello).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})

/** The request id the gateway was handed to seal for a machine's `type`, the nth such. */
function askedId(seal: ReturnType<typeof fakeSeal>, machineId: string, type: string, nth = 0): string {
  const asked = seal.seal.mock.calls.filter(([m, frame]) => m === machineId && frame.type === type)[nth]![1] as { payload: { requestId: string } }
  return asked.payload.requestId
}

/** The counter the gateway sealed a machine's `type` under, the nth such: what a refusal names. */
async function sealedCounter(seal: ReturnType<typeof fakeSeal>, machineId: string, type: string, nth = 0): Promise<number> {
  const at = seal.seal.mock.calls.findIndex(([m, frame], i) => m === machineId && frame.type === type
    && seal.seal.mock.calls.slice(0, i).filter(([m2, f2]) => m2 === machineId && f2.type === type).length === nth)
  const result = await seal.seal.mock.results[at]!.value as { frame: { payload: { __e2e: { n: number } } } }
  return result.frame.payload.__e2e.n
}

// Diego, 10-30: every CLI release restarts the far daemon. This Mac kept using the session the old process had
// agreed to, so a dial turn, a stop or an answer for its agents vanished, its open questions with them, and the
// log filled with "could not decrypt" until two agents_list timeouts happened to reset it.
describe('a linked machine\'s daemon restarts', () => {
  it('its "session unknown" drops that session at once: only its requests fail, and the next call says hello again', async () => {
    const { server, seal, link, lines } = await lane()
    await link.online()
    await link.establish(LINKED)
    await link.establish(LINKED_2)
    expect(seal.hello).toHaveBeenCalledTimes(2)
    const toLinked = link.rpc('agents_list', {}, LINKED)
    const toOther = link.rpc('agents_list', {}, LINKED_2)
    await until('both requests', () => server.forMachines().filter((frame) => frame.type === 'agents_list').length === 2)
    const n = await sealedCounter(seal, LINKED, 'agents_list')
    const asked = Date.now()
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'agents_list', n } } })
    // At once, not after the request's own 15-second timeout.
    await expect(toLinked).rejects.toThrow('E2EE_SESSION_GONE')
    expect(Date.now() - asked).toBeLessThan(2_000)
    expect(seal.drop).toHaveBeenCalledWith(LINKED)
    expect(seal.drop).not.toHaveBeenCalledWith(LINKED_2)
    expect(lines.some((line) => line.includes(`${LINKED} restarted (it no longer knows this session)`))).toBe(true)
    // The other machine's request is still waiting, and is answered.
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED_2, payload: { requestId: askedId(seal, LINKED_2, 'agents_list'), agents: ['still here'] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED_2, payload: { __e2e: { n: 1 } } })
    expect(await toOther).toMatchObject({ agents: ['still here'] })
    // The next sealed frame for the restarted machine starts a new session first.
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', content: 'after the restart' } })
    await until('the message', () => server.forMachines().some((frame) => frame.type === 'message'))
    expect(seal.hello).toHaveBeenCalledTimes(3)
    expect(server.forMachines().filter((frame) => frame.machineId === LINKED).map((frame) => frame.type)).toEqual(['e2e_hello', 'agents_list', 'e2e_hello', 'message'])
  })

  it('a turn, a stop or an answer it refused is reported not delivered, never re-sent; one it took before is not', async () => {
    let now = 1_000_000
    const { server, seal, link } = await lane({ now: () => now })
    const undelivered: Array<Record<string, unknown>> = []
    link.onUndelivered((what) => { undelivered.push({ ...what }) })
    await link.online()
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a0', content: 'before the restart' } })
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', content: 'run the tests' } })
    await link.sendSealed({ type: 'cancel', machineId: LINKED, payload: { agentId: 'a2' } })
    await link.sendSealed({ type: 'question_response', machineId: LINKED, payload: { agentId: 'a3', requestId: 'q1', answers: { k: 'v' } } })
    await until('all four', () => server.forMachines().filter((frame) => frame.type !== 'e2e_hello').length === 4)
    // The far side restarted after the first: it refuses the second, the first it never saw refused.
    const n = await sealedCounter(seal, LINKED, 'message', 1)
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n } } })
    await until('the three reports', () => undelivered.length === 3)
    expect(undelivered).toEqual([
      { machineId: LINKED, type: 'message', agentId: 'a1' },
      { machineId: LINKED, type: 'cancel', agentId: 'a2' },
      { machineId: LINKED, type: 'question_response', agentId: 'a3', requestId: 'q1' },
    ])
    // Nothing went out again: the refusal is a clear frame the relay could have written, and re-sending on its
    // word would let it replay a turn into a fresh session.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(server.forMachines().filter((frame) => frame.type !== 'e2e_hello')).toHaveLength(4)
    expect(seal.hello).toHaveBeenCalledTimes(1)
    // The next turn starts a new session. A refusal of it moments later is still reported (only the drop
    // waits for the limit), and one with no counter names what that session sealed in the last minute.
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a4', content: 'again' } })
    await until('the fifth', () => server.forMachines().filter((frame) => frame.type !== 'e2e_hello').length === 5)
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message' } } })
    await until('the fourth report', () => undelivered.length === 4)
    expect(undelivered[3]).toEqual({ machineId: LINKED, type: 'message', agentId: 'a4' })
    expect(seal.drop).toHaveBeenCalledTimes(1)
    // Nothing is reported twice.
    now += 30_001
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message' } } })
    await until('the second drop', () => seal.drop.mock.calls.length === 2)
    expect(undelivered).toHaveLength(4)
  })

  // The backend lets a lane's machine go past its sixteen (#5597), and the far machine then knows no session for what
  // comes next. A request it refused is never answered: it fails at once by name, the limit holding back only the drop.
  it('a request it refused within the renewal limit fails at once by name, not at its timeout', async () => {
    const now = 1_000_000
    const { server, seal, link } = await lane({ now: () => now })
    await link.online()
    await link.establish(LINKED)
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'notice_post' } } })
    await until('the first drop', () => seal.drop.mock.calls.length === 1)
    let outcome = ''
    void link.rpc('notice_post', { kind: 'post' }, LINKED, { sealedOnly: true }).then(() => { outcome = 'answered' }, (error: Error) => { outcome = error.message })
    await until('the request', () => server.forMachines().some((frame) => frame.type === 'notice_post'))
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'notice_post', n: await sealedCounter(seal, LINKED, 'notice_post') } } })
    await until('the refusal', () => outcome !== '', 2_000)
    expect(outcome).toBe('E2EE_SESSION_GONE')
    expect(seal.drop).toHaveBeenCalledOnce()
  })

  it('a turn that could not be sealed at all is reported not delivered too', async () => {
    const { seal, link } = await lane()
    const undelivered: Array<Record<string, unknown>> = []
    link.onUndelivered((what) => { undelivered.push({ ...what }) })
    await link.online()
    seal.hello.mockRejectedValueOnce(new Error('the gateway could not start an E2EE session: it is not running'))
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', content: 'x' } })
    expect(undelivered).toEqual([{ machineId: LINKED, type: 'message', agentId: 'a1' }])
    // The gateway lost the session as it sealed.
    await link.establish(LINKED)
    seal.seal.mockResolvedValueOnce({ lost: true })
    await link.sendSealed({ type: 'cancel', machineId: LINKED, payload: { agentId: 'a2' } })
    await until('the second report', () => undelivered.length === 2)
    expect(undelivered[1]).toEqual({ machineId: LINKED, type: 'cancel', agentId: 'a2' })
  })

  it('a refusal that lands while the new hello is out is about the old session, and kills nothing', async () => {
    let now = 1_000_000
    const { server, seal, link } = await lane({ welcome: false, now: () => now })
    await link.online()
    const first = link.establish(LINKED)
    await until('the hello', () => server.forMachines().some((frame) => frame.type === 'e2e_hello'))
    // Refusals of what the old session sealed come back before the welcome to the new hello.
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: 7 } } })
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await first
    expect(seal.drop).not.toHaveBeenCalled()
    // Once the session is up, a refusal is believed and drops it.
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: 0 } } })
    await until('the drop', () => seal.drop.mock.calls.length === 1)
    // But another right after a forced drop waits for the limit: a relay repeating it cannot make re-handshakes cheap.
    const again = link.establish(LINKED)
    await until('the second hello', () => server.forMachines().filter((frame) => frame.type === 'e2e_hello').length === 2)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await again
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: 0 } } })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(seal.drop).toHaveBeenCalledTimes(1)
    // Half a minute on, it is believed again.
    now += 30_001
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: 0 } } })
    await until('the second drop', () => seal.drop.mock.calls.length === 2)
  })

  it('a machine the backend says went offline loses its session at once; when it is back the next request says hello', async () => {
    const { server, seal, link, heard } = await lane()
    await link.online()
    await link.establish(LINKED)
    await link.establish(LINKED_2)
    const pending = link.rpc('agents_list', {}, LINKED)
    await until('the request', () => server.forMachines().some((frame) => frame.type === 'agents_list'))
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    await expect(pending).rejects.toThrow('E2EE_SESSION_GONE')
    expect(seal.drop).toHaveBeenCalledWith(LINKED)
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: true } })
    // The fleet still hears both: they are the wheel's dots.
    await until('both statuses', () => heard.filter((frame) => frame.type === 'node_status').length === 2)
    const listed = link.rpc('agents_list', {}, LINKED)
    await until('the new hello', () => seal.hello.mock.calls.length === 3)
    await until('the request, sealed', () => seal.seal.mock.calls.filter(([m, frame]) => m === LINKED && frame.type === 'agents_list').length === 2)
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: askedId(seal, LINKED, 'agents_list', 1), agents: [] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 0 } } })
    expect(await listed).toMatchObject({ agents: [] })
    // The live machine list says the same for the other machine; a row still online changes nothing.
    server.send({ type: 'machines_status', payload: { statuses: [{ machineId: LINKED, online: true }, { machineId: LINKED_2, online: false }] } })
    await until('the second drop', () => seal.drop.mock.calls.length === 2)
    expect(seal.drop).toHaveBeenLastCalledWith(LINKED_2)
  })

  it('the restarted daemon\'s replay is held, a new session made by itself, and the replay read after its welcome, in order', async () => {
    const { server, seal, link, heard, lines } = await lane()
    await link.online()
    await link.establish(LINKED)
    // The first frame of the replay is sealed under the new process's epoch.
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 1, k: 'g' } } })
    await until('both, after the new welcome', () => heard.length === 2)
    expect(seal.hello).toHaveBeenCalledTimes(2)
    expect(seal.drop).toHaveBeenCalledWith(LINKED)
    expect(heard.map((frame) => frame.type)).toEqual(['commander_question', 'commander_event'])
    expect(heard[0].payload).toEqual({ opened: { n: 0, k: 'g' } })
    expect(lines.some((line) => line.includes(`${LINKED} restarted`))).toBe(true)
    expect(lines.some((line) => line.includes('could not decrypt'))).toBe(false)
    // A frame after them is read as before.
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 2, k: 'g' } } })
    await until('the third', () => heard.length === 3)
  })

  it('a sealed frame from a linked machine with no session is held and a session started for it', async () => {
    const { server, seal, link, heard } = await lane()
    await link.online()
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the question, opened', () => heard.length === 1)
    expect(seal.hello).toHaveBeenCalledTimes(1)
    expect(heard[0]).toEqual({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { opened: { n: 0, k: 'g' } } })
    // A machine with no pinned key is not one this daemon makes sessions with: its frame passes as before.
    server.send({ type: 'commander_event', machineId: CLOUD, agentId: 'c1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the cloud frame', () => heard.length === 2)
    expect(seal.hello).toHaveBeenCalledTimes(1)
  })

  it('a relay forging new epochs gets one new session per machine per half minute, and nothing it forged is read', async () => {
    let now = 1_000_000
    const { server, seal, link, heard, lines } = await lane({ now: () => now })
    await link.online()
    await link.establish(LINKED)
    seal.open.mockResolvedValue({ unknownEpoch: true })
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g', epoch: 'forged-1' } } })
    await until('the one renewal', () => seal.hello.mock.calls.length === 2)
    // Under the new session it still does not open: thrown away, not held again, no third hello.
    await until('the forged frame dropped', () => lines.some((line) => line.includes('not from the session it renewed — dropped')))
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 1, k: 'g', epoch: 'forged-2' } } })
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 2, k: 'g', epoch: 'forged-3' } } })
    await until('the limit said', () => lines.filter((line) => line.includes('renewed its session moments ago — held')).length === 2)
    expect(seal.hello).toHaveBeenCalledTimes(2)
    expect(heard).toEqual([])
    now += 30_001
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 3, k: 'g', epoch: 'forged-4' } } })
    await until('one more renewal', () => seal.hello.mock.calls.length === 3)
  })

  it('never asks a linked machine in the clear: a request with no session up fails as session gone', async () => {
    // A machine linked between the handshake and the send (`harness link connect` runs as its own process):
    // establish() saw no pin and made no session, and the request must not go out unsealed.
    const linked = new Set<string>()
    const { server, seal, link } = await lane({ linked })
    await link.online()
    const peerAppears = vi.spyOn(link, 'establish').mockImplementationOnce(async () => { linked.add(LINKED) })
    await expect(link.rpc('agents_list', { scope: 'all' }, LINKED)).rejects.toThrow('E2EE_SESSION_GONE')
    peerAppears.mockRestore()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(server.forMachines()).toEqual([])
    expect(seal.seal).not.toHaveBeenCalled()
  })

  it('access revoked mid-renewal: nothing held is read afterwards, and every waiting request fails at once', async () => {
    const { server, seal, link, heard } = await lane({ welcome: false })
    await link.online()
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the renewal', () => seal.hello.mock.calls.length === 1)
    const pending = link.rpc('agents_list', {}, LINKED_2)
    pending.catch(() => {})
    await until('the other machine\'s hello', () => seal.hello.mock.calls.length === 2)
    server.send({ type: 'device_revoked', payload: {} })
    await expect(pending).rejects.toThrow()
    // A welcome that lands after the revocation opens nothing that was held before it.
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(heard).toEqual([])
    expect(seal.open).not.toHaveBeenCalled()
  })

  it('a welcome no hello is waiting for is ignored: forged or replayed ones cannot drop a healthy session', async () => {
    // Security review 1 on #2356: three forged welcomes in 30 s cost three drops and four hellos.
    const { server, seal, link, lines } = await lane()
    await link.online()
    await link.establish(LINKED)
    seal.welcome.mockResolvedValue(false)
    for (let i = 0; i < 3; i++) server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'replayed' } })
    await until('the three said', () => lines.filter((line) => line.includes('no hello of this daemon is waiting')).length === 3)
    expect(seal.welcome).toHaveBeenCalledTimes(1)
    expect(seal.drop).not.toHaveBeenCalled()
    expect(seal.hello).toHaveBeenCalledTimes(1)
    // The session is still the one in use.
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', content: 'still sealed' } })
    await until('the message', () => server.forMachines().some((frame) => frame.type === 'message'))
    expect(seal.hello).toHaveBeenCalledTimes(1)
  })

  it('while a hello waits, a welcome that does not verify is ignored, and the real one still brings the held replay', async () => {
    const { server, seal, link, heard, lines } = await lane({ welcome: false })
    await link.online()
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the hello', () => seal.hello.mock.calls.length === 1)
    seal.welcome.mockResolvedValueOnce(false)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'forged' } })
    await until('the forged one said', () => lines.some((line) => line.includes('does not verify')))
    expect(seal.drop).not.toHaveBeenCalled()
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the replay, read', () => heard.length === 1)
    expect(heard[0]).toMatchObject({ type: 'commander_question', payload: { opened: { n: 0, k: 'g' } } })
    expect(seal.hello).toHaveBeenCalledTimes(1)
  })

  it('an offline notice drops a machine\'s session at most once per half minute', async () => {
    let now = 1_000_000
    const { server, seal, link, lines } = await lane({ now: () => now })
    await link.online()
    await link.establish(LINKED)
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    await until('the drop', () => seal.drop.mock.calls.length === 1)
    await link.establish(LINKED)
    // Repeated at once (by the relay, or a flapping machine): the new session is kept.
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    server.send({ type: 'machines_status', payload: { statuses: [{ machineId: LINKED, online: false }] } })
    await until('the two said', () => lines.filter((line) => line.includes('reported offline again')).length === 2)
    expect(seal.drop).toHaveBeenCalledTimes(1)
    now += 30_001
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    await until('the second drop', () => seal.drop.mock.calls.length === 2)
  })

  it('counts the size cap in bytes as they came, not characters', async () => {
    const { server, link, lines } = await lane({ welcome: false })
    await link.online()
    // 300 Ki characters of a three-byte character: 900 KiB a frame, so two fit under 2 MiB.
    const wide = '€'.repeat(300 * 1024)
    for (let n = 0; n < 4; n++) server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n, k: 'g', ct: wide } } })
    await until('the excess said', () => lines.filter((line) => line.includes('held too much')).length === 2)
  })

  it('holds frames up to a size as well as a count', async () => {
    const { server, seal, link, heard, lines } = await lane({ welcome: false })
    await link.online()
    const big = 'x'.repeat(300 * 1024)
    for (let n = 0; n < 10; n++) server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n, k: 'g', ct: big } } })
    await until('the excess said', () => lines.filter((line) => line.includes('held too much')).length === 4)
    expect(seal.hello).toHaveBeenCalledTimes(1)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the six held', () => heard.length === 6)
  })

  // Security review 2 on #2356.
  it('a refusal within the limit is still reported, and the session renewed once the limit allows', async () => {
    // The limit is read from this clock, so a slow machine running the suite cannot push the second refusal
    // outside it; the deferred renewal's timer still runs on real time (300 ms).
    let now = 1_000_000
    const { server, seal, link } = await lane({ renewEveryMs: 300, now: () => now })
    const undelivered: Array<Record<string, unknown>> = []
    link.onUndelivered((what) => { undelivered.push({ ...what }) })
    await link.online()
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a1', content: 'one' } })
    await until('the first', () => server.forMachines().filter((frame) => frame.type === 'message').length === 1)
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: await sealedCounter(seal, LINKED, 'message') } } })
    await until('the first report', () => undelivered.length === 1)
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a2', content: 'two' } })
    await until('the second', () => server.forMachines().filter((frame) => frame.type === 'message').length === 2)
    // Restarted again moments later: what it refused is reported at once, the drop waits for the limit.
    server.send({ type: 'e2e_session_unknown', machineId: LINKED, payload: { refused: { type: 'message', n: await sealedCounter(seal, LINKED, 'message', 1) } } })
    await until('the second report', () => undelivered.length === 2)
    expect(undelivered[1]).toEqual({ machineId: LINKED, type: 'message', agentId: 'a2' })
    expect(seal.drop).toHaveBeenCalledTimes(1)
    now += 300
    await until('the deferred drop', () => seal.drop.mock.calls.length === 2)
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { agentId: 'a3', content: 'three' } })
    await until('the third hello', () => seal.hello.mock.calls.length === 3)
  })

  it('a new epoch within the limit is held, not dropped, and read after the deferred renewal', async () => {
    // The limit is read from this clock (see the test above); the deferred renewal's timer runs on real time.
    let now = 1_000_000
    const { server, seal, link, heard } = await lane({ renewEveryMs: 300, now: () => now })
    await link.online()
    await link.establish(LINKED)
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the first replay', () => heard.length === 1)
    expect(seal.hello).toHaveBeenCalledTimes(2)
    // A second restart inside the limit: its replay waits for the next renewal instead of being lost.
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a2', payload: { __e2e: { n: 0, k: 'g' } } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(seal.hello).toHaveBeenCalledTimes(2)
    now += 300
    await until('the second replay', () => heard.length === 2)
    expect(seal.hello).toHaveBeenCalledTimes(3)
    expect(heard[1]).toMatchObject({ type: 'commander_question', agentId: 'a2' })
  })

  it('evicts held frames past their time when holding more, and drops them when the hello times out or is denied', async () => {
    let now = 1_000_000
    const { server, seal, link, lines } = await lane({ welcome: false, handshakeMs: 300, now: () => now })
    await link.online()
    for (let n = 0; n < 64; n++) server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n, k: 'g' } } })
    await until('the hello', () => seal.hello.mock.calls.length === 1)
    // Past the hold time: the renewal limit, the hello's timeout and some slack (41 s here).
    now += 41_000
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 64, k: 'g' } } })
    await until('the eviction said', () => lines.some((line) => line.includes('64 held frame(s) from linked-machine waited too long')))
    expect(lines.some((line) => line.includes('held too many'))).toBe(false)
    // The hello is never answered: what was held goes with it.
    await until('the timeout drop', () => lines.some((line) => line.includes('dropped 1 held frame(s) from linked-machine')))
    // Denied: held frames go too.
    now += 41_000
    server.send({ type: 'commander_event', machineId: LINKED_2, agentId: 'b1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the second hello', () => seal.hello.mock.calls.length === 2)
    server.send({ type: 'e2e_denied', machineId: LINKED_2, payload: {} })
    await until('the denied drop', () => lines.some((line) => line.includes('dropped 1 held frame(s) from second-linked-machine')))
  })

  it('an offline notice during a renewal leaves the hello and what was held alone', async () => {
    const { server, seal, link, heard } = await lane({ welcome: false })
    await link.online()
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the hello', () => seal.hello.mock.calls.length === 1)
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    await until('the notice passed on', () => heard.some((frame) => frame.type === 'node_status'))
    // The machine answers the hello when it is back: the replay is read.
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the held question', () => heard.some((frame) => frame.type === 'commander_question'))
    expect(heard.find((frame) => frame.type === 'commander_question')).toMatchObject({ agentId: 'a1' })
    expect(seal.drop).not.toHaveBeenCalled()
    expect(seal.hello).toHaveBeenCalledTimes(1)
  })

  it('reads the pinned keys once in a while for sealed frames from a machine it has no session with, not per frame', async () => {
    const { server, link, heard, peerReads } = await lane()
    await link.online()
    for (let n = 0; n < 20; n++) server.send({ type: 'commander_event', machineId: CLOUD, agentId: 'c1', payload: { __e2e: { n, k: 'g' } } })
    await until('the twenty', () => heard.length === 20)
    expect(peerReads.filter((machineId) => machineId === CLOUD).length).toBe(1)
  })

  it('holds a bounded number of frames, and none survive the lane stopping', async () => {
    const { server, seal, link, heard, lines } = await lane({ welcome: false })
    await link.online()
    for (let n = 0; n < 70; n++) server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n, k: 'g' } } })
    await until('the overflow said', () => lines.filter((line) => line.includes('held too many')).length === 6)
    expect(seal.hello).toHaveBeenCalledTimes(1)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the 64 held', () => heard.length === 64)
    expect((heard[0].payload as { opened: { n: number } }).opened.n).toBe(0)
    // Held again, then the lane stops: nothing is read afterwards.
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_event', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 100, k: 'g' } } })
    await until('the renewal', () => seal.hello.mock.calls.length === 2)
    link.stop()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(heard).toHaveLength(64)
  })
})

// Security review 2 on #2356, its two follow-ups.
describe('the lane\'s own bounds', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps its linked-or-not cache bounded however many made-up machine ids a relay names', async () => {
    let now = 1_000_000
    const { server, link, heard, peerReads } = await lane({ now: () => now })
    await link.online()
    const cache = (link as unknown as { linkedCache: Map<string, unknown> }).linkedCache
    for (let n = 0; n < 1_000; n++) server.send({ type: 'commander_event', machineId: `made-up-${n}`, agentId: 'x', payload: { __e2e: { n, k: 'g' } } })
    await until('the thousand passed on', () => heard.length === 1_000, 10_000)
    expect(cache.size).toBeLessThanOrEqual(256)
    // Entries past their time go first: a few seconds on, the cache holds only what was read since.
    now += 6_000
    server.send({ type: 'commander_event', machineId: 'made-up-late', agentId: 'x', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the late one', () => heard.length === 1_001)
    expect(cache.size).toBe(1)
    // A machine read again is read fresh, never answered from an evicted entry.
    expect(peerReads.filter((machineId) => machineId === 'made-up-0')).toHaveLength(1)
    server.send({ type: 'commander_event', machineId: 'made-up-0', agentId: 'x', payload: { __e2e: { n: 1, k: 'g' } } })
    await until('made-up-0 again', () => heard.length === 1_002)
    expect(peerReads.filter((machineId) => machineId === 'made-up-0')).toHaveLength(2)
    // And the lane stopping (a revoked dial, a sign-out) forgets every machine it was told about.
    link.stop()
    expect(cache.size).toBe(0)
  })

  it('acts on a refused key only for a machine it is linked to or has a session with: made-up ids grow nothing', async () => {
    // Security review 1 on #2357: every e2e_denied recorded a quiet time for whatever id it named, never removed.
    const { server, link, lines, seal } = await lane()
    await link.online()
    const startedAt = (link as unknown as { startedAt: Map<string, unknown> }).startedAt
    for (let n = 0; n < 1_000; n++) server.send({ type: 'e2e_denied', machineId: `made-up-${n}`, payload: {} })
    // A frame the lane does act on, sent after them, marks when they have all been read.
    await link.establish(LINKED)
    server.send({ type: 'e2e_denied', machineId: LINKED, payload: {} })
    await until('the linked machine\'s denial', () => lines.some((line) => line.includes(`e2e denied ${LINKED}`)))
    expect(startedAt.size).toBe(1)
    expect(startedAt.has(LINKED)).toBe(true)
    expect(lines.filter((line) => line.includes('e2e denied made-up-'))).toHaveLength(0)
    expect(seal.drop).toHaveBeenCalledTimes(1)
  })

  it('a linked machine with no session or hello in flight that refuses this one\'s key is believed: its next frame starts no hello', async () => {
    // Security review on #2357: with only the session and hello parts of that check, every test still passed.
    const { server, link, lines, seal, heard } = await lane()
    await link.online()
    const startedAt = (link as unknown as { startedAt: Map<string, unknown> }).startedAt
    server.send({ type: 'e2e_denied', machineId: LINKED, payload: {} })
    await until('the linked machine\'s denial', () => lines.some((line) => line.includes(`e2e denied ${LINKED}`)))
    expect(lines.filter((line) => line.includes(`e2e denied ${LINKED}`))).toHaveLength(1)
    expect([...startedAt.keys()]).toEqual([LINKED])
    // Its next sealed frame is held and starts no hello; another linked machine's, sent after it, still does.
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    server.send({ type: 'commander_question', machineId: LINKED_2, agentId: 'b1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the other machine\'s question, opened', () => heard.some((frame) => frame.machineId === LINKED_2))
    expect(seal.hello.mock.calls.map(([machineId]) => machineId)).toEqual([LINKED_2])
    expect(heard.some((frame) => frame.machineId === LINKED)).toBe(false)
  })

  it('keeps a frame held just after a renewal until the delayed renewal reads it, however slow its welcome', async () => {
    // Held at the start of the per-machine limit (30 s), renewed when it ends, welcomed just inside the hello's
    // 15 s: read 45 s after it was held. A hold time of 30 s threw it away before the renewal could read it.
    let now = 1_000_000
    const { server, seal, link, heard, lines } = await lane({ welcome: false, now: () => now })
    await link.online()
    const first = link.establish(LINKED)
    await until('the hello', () => seal.hello.mock.calls.length === 1)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await first
    // A restart: renewed at once.
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a1', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the renewal hello', () => seal.hello.mock.calls.length === 2)
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the first replay', () => heard.some((frame) => frame.agentId === 'a1'))
    // Another restart moments later: held, and the renewal waits for the limit.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    now += 100
    seal.open.mockResolvedValueOnce({ unknownEpoch: true })
    server.send({ type: 'commander_question', machineId: LINKED, agentId: 'a2', payload: { __e2e: { n: 0, k: 'g' } } })
    await until('the limit said', () => lines.some((line) => line.includes('held until it may renew again')))
    now += 30_000
    vi.advanceTimersByTime(30_000)
    await until('the delayed renewal hello', () => seal.hello.mock.calls.length === 3)
    // Its welcome comes just inside the hello's own timeout.
    now += 14_900
    server.send({ type: 'e2e_welcome', machineId: LINKED, payload: { ephPub: 'E' } })
    await until('the second replay', () => heard.some((frame) => frame.agentId === 'a2') || lines.some((line) => line.includes('waited too long')))
    expect(lines.some((line) => line.includes('waited too long'))).toBe(false)
    expect(heard.find((frame) => frame.agentId === 'a2')).toMatchObject({ type: 'commander_question' })
  })
})

// Diego, 10-30: a slow but working Mac was treated as dead. Its late replies had no waiter and were only logged, and two
// timeouts in a row threw away a session that had just answered: 20 unmatched agents_list_result, 42 session drops.
describe('a late reply from a slow machine', () => {
  /** A lane with LINKED's session up, and what its proof-of-life hook heard. */
  async function upWithAlive() {
    const lane$ = await lane()
    await lane$.link.online()
    await lane$.link.establish(LINKED)
    const alive: string[] = []
    lane$.link.onAlive((machineId) => { alive.push(machineId) })
    return { ...lane$, alive }
  }

  it('is proof of life when it opens under the machine\'s own session, matched or not, once each', async () => {
    const { server, seal, link, lines, alive } = await upWithAlive()
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'timed-out-long-ago', agents: [] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 7 } } })
    await until('the late reply', () => lines.some((line) => line.includes('unmatched agents_list_result')))
    expect(alive).toEqual([LINKED])
    // An answer that came in time is proof too.
    const answer = link.rpc('models_list', {}, LINKED)
    await until('the request', () => seal.seal.mock.calls.some(([, frame]) => frame.type === 'models_list'))
    seal.open.mockResolvedValueOnce({ frame: { type: 'models_list_result', machineId: LINKED, payload: { requestId: askedId(seal, LINKED, 'models_list'), models: [] } } })
    server.send({ type: 'models_list_result', machineId: LINKED, payload: { __e2e: { n: 8 } } })
    await answer
    expect(alive).toEqual([LINKED, LINKED])
  })

  // A Stop is sent as a turn is, with no request waiting here: its answer goes to who listens (deviceFleet.ts `stopTurn`).
  it('hands on how a Stop ended only when its machine sealed it for this daemon', async () => {
    const { server, seal, heard, lines } = await upWithAlive()
    const result = (machineId: string, ok: boolean) => ({ type: 'cancel_result', machineId, payload: { requestId: 's1', ok } })
    server.send(result(LINKED, false))
    seal.open.mockResolvedValueOnce({ frame: result(LINKED, false) })
    server.send({ type: 'cancel_result', machineId: LINKED, payload: { __e2e: { k: 'g', n: 1, epoch: 'e' } } })
    server.send({ type: 'after_result', payload: { requestId: 'nobody' } })
    await until('every answer read', () => lines.includes('device: unmatched after_result'))
    expect(heard.filter((frame) => frame.type === 'cancel_result')).toEqual([])
    seal.open.mockResolvedValueOnce({ frame: result(LINKED, true) })
    server.send({ type: 'cancel_result', machineId: LINKED, payload: { __e2e: { n: 2 } } })
    await until('its own answer', () => heard.some((frame) => frame.type === 'cancel_result'))
    expect(heard.filter((frame) => frame.type === 'cancel_result')).toEqual([result(LINKED, true)])
  })

  it('is no proof when the relay could have made it: in the clear, under the group key, unreadable, or for another session', async () => {
    const { server, seal, link, lines, alive, heard } = await upWithAlive()
    // In the clear: the relay can write any of these.
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'forged', agents: [] } })
    // Under the group key, which every commander of the machine holds.
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'group', agents: [] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { k: 'g', n: 1, epoch: 'e' } } })
    // Sealed, but not under this session's keys.
    seal.open.mockResolvedValueOnce({ unreadable: true })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 9 } } })
    // From a machine with no session at all.
    server.send({ type: 'agents_list_result', machineId: CLOUD, payload: { requestId: 'cloud', agents: [] } })
    await until('every frame read', () => lines.filter((line) => line.includes('unmatched agents_list_result')).length === 3
      && lines.some((line) => line.includes('could not decrypt agents_list_result')))
    // Opened under a session that was thrown away while the gateway read it.
    let release!: (opened: { frame: Frame }) => void
    seal.open.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 10 } } })
    await until('the slow open', () => seal.open.mock.calls.length === 3)
    expect(link.resetSession(LINKED)).toBe(true)
    release({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'stale', agents: [] } } })
    await until('the stale reply', () => lines.filter((line) => line.includes('unmatched agents_list_result')).length === 4)
    expect(alive).toEqual([])
    expect(heard.filter((frame) => frame.type === 'agents_list_result')).toEqual([])
  })

  it('is proof once a frame held for a renewed session opens under it', async () => {
    const { server, seal, link, alive } = await upWithAlive()
    expect(link.resetSession(LINKED)).toBe(true)
    seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'held', agents: [] } } })
    server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { n: 0 } } })
    await until('the held reply, under the new session', () => alive.length === 1)
    expect(alive).toEqual([LINKED])
    expect(seal.hello).toHaveBeenCalledTimes(2)
  })

  /** Wait for a frame over the real socket without moving the faked timers (vi.waitFor moves them). */
  const heardOver = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 2_000 && !check(); i++) await new Promise((resolve) => setImmediate(resolve))
    expect(check()).toBe(true)
  }

  /** A lane on a clock of the test's own, with LINKED's session up (its welcome heard at 1 000). */
  async function upOnClock() {
    let clock = 1_000
    const lane$ = await lane({ now: () => clock })
    await lane$.link.online()
    await lane$.link.establish(LINKED)
    return { ...lane$, tick: (ms: number) => { clock += ms } }
  }

  it('has longer to answer an agent list, a background read, than anything a person waits on, while its machine answers meanwhile', async () => {
    const { server, seal, link, lines, tick } = await upOnClock()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const list = link.rpc('agents_list', {}, LINKED).catch((error: Error) => error)
      const models = link.rpc('models_list', {}, LINKED).catch((error: Error) => error)
      await passes(15_000)
      tick(15_000)
      expect(await models).toMatchObject({ message: 'models_list timed out', code: 'REQUEST_TIMEOUT' })
      // Its late answer to something else: the machine is slow, not gone, and the list waits on.
      seal.open.mockResolvedValueOnce({ frame: { type: 'models_list_result', machineId: LINKED, payload: { requestId: 'late', models: [] } } })
      server.send({ type: 'models_list_result', machineId: LINKED, payload: { __e2e: { n: 3 } } })
      await heardOver(() => lines.includes('device: unmatched models_list_result'))
      await passes(29_999)
      expect(lines.some((line) => line.includes('agents_list timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await list).toMatchObject({ message: 'agents_list timed out', code: 'REQUEST_TIMEOUT' })
      expect(lines).toContain('device: agents_list timed out after 45000 ms')
    } finally { vi.useRealTimers() }
  })

  // #2387's review: B's daemon killed and nothing telling this lane, a list to it waited 45 s, and a turn sent meanwhile
  // was lost instead of refused. Heard from: a reply that proves the machine (as onAlive), or its welcome to our hello.
  it('fails a list to a machine nothing has been heard from for 30 s then, and the next after 15 s', async () => {
    const { link, lines, tick } = await upOnClock()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      tick(5_000)
      const list = link.rpc('agents_list', {}, LINKED).catch((error: Error) => error)
      await passes(24_999)
      expect(lines.some((line) => line.includes('agents_list timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      tick(25_000)
      expect(lines).toContain('device: agents_list timed out after 25000 ms')
      expect(await list).toMatchObject({ message: 'agents_list timed out', code: 'REQUEST_TIMEOUT' })
      // Still nothing: the next list has the 15 s anything else has.
      const next = link.rpc('agents_list', {}, LINKED).catch((error: Error) => error)
      await passes(15_000)
      expect(lines).toContain('device: agents_list timed out after 15000 ms')
      expect(await next).toMatchObject({ message: 'agents_list timed out', code: 'REQUEST_TIMEOUT' })
    } finally { vi.useRealTimers() }
  })

  it('a reply in the clear or under the group key is not hearing from it: the list still fails when it went quiet', async () => {
    const { server, seal, link, lines, tick } = await upOnClock()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const list = link.rpc('agents_list', {}, LINKED).catch((error: Error) => error)
      // 10 s on, so a reply counted as heard would be news: the list would wait on to 45 s (#2395's security review 2).
      await passes(10_000)
      tick(10_000)
      server.send({ type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'forged', agents: [] } })
      seal.open.mockResolvedValueOnce({ frame: { type: 'agents_list_result', machineId: LINKED, payload: { requestId: 'group', agents: [] } } })
      server.send({ type: 'agents_list_result', machineId: LINKED, payload: { __e2e: { k: 'g', n: 1, epoch: 'e' } } })
      await heardOver(() => lines.filter((line) => line.includes('unmatched agents_list_result')).length === 2)
      await passes(20_000)
      expect(lines).toContain('device: agents_list timed out after 30000 ms')
      expect(await list).toMatchObject({ message: 'agents_list timed out', code: 'REQUEST_TIMEOUT' })
    } finally { vi.useRealTimers() }
  })

  // Both security reviews of #2395: a machine with no sealed session is never heard from, so its list failed at 15 s.
  it('gives a list to a machine with no sealed session (a cloud machine) its full 45 s: it can prove nothing either way', async () => {
    const { link, lines } = await upOnClock()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const list = link.rpc('agents_list', {}, CLOUD).catch((error: Error) => error)
      await passes(44_999)
      expect(lines.some((line) => line.includes('agents_list timed out'))).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(lines).toContain('device: agents_list timed out after 45000 ms')
      expect(await list).toMatchObject({ message: 'agents_list timed out', code: 'REQUEST_TIMEOUT' })
    } finally { vi.useRealTimers() }
  })

  it('says a machine went away when the backend says it went offline, once per half minute, and when the lane closes under its session', async () => {
    const { server, link } = await upOnClock()
    await link.establish(LINKED_2)
    const gone: string[] = []
    link.onGone((machineId) => { gone.push(machineId) })
    server.send({ type: 'node_status', machineId: LINKED, payload: { online: false } })
    await vi.waitFor(() => expect(gone).toEqual([LINKED]))
    // Again at once: the relay's word, within the limit, changes nothing. A machine this lane never spoke to is no news.
    server.send({ type: 'machines_status', payload: { statuses: [{ machineId: LINKED, online: false }, { machineId: CLOUD, online: false }] } })
    server.send({ type: 'node_status', machineId: LINKED_2, payload: { online: true } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(gone).toEqual([LINKED])
    // The lane's socket closing takes every session it carried: LINKED_2's.
    server.drop()
    await vi.waitFor(() => expect(gone).toEqual([LINKED, LINKED_2]))
  })
})

/**
 * Overlapping machine selects. The backend answers only the newest select on a socket: an older one still being read
 * when a newer arrives gets no answer at all (deviceWs.ts bindMachine, selectGen). Diego's Mac, 10-30: every plug-in
 * announced its machine twice, and one of the two failed 15 s later as "Can't reach" although the backend had selected
 * it, 13 times in a day.
 */
describe('overlapping machine selects', () => {
  const CLOUD_2 = 'second-cloud-machine'

  /** A lane whose fake backend answers each select after a moment, unless a newer one came meanwhile (as the real one). */
  async function selecting(answerMs = 50) {
    const up = await lane()
    let gen = 0
    const selects = () => up.server.received.filter((frame) => frame.type === 'machine_select')
    up.server.on((frame) => {
      if (frame.type !== 'machine_select') return
      const mine = ++gen
      const machineId = (frame.payload as { machineId: string }).machineId
      setTimeout(() => { if (mine === gen) up.server.send({ type: 'machine_selected', payload: { machineId } }) }, answerMs)
    })
    await up.link.online()
    return { ...up, selects }
  }
  const settled = (promise: Promise<void>) => promise.then(() => 'ok', (error: Error) => error.message)
  /** Wait on the lane without a timer, which some of these tests fake: it reads each frame through promises alone. */
  const soon = async (what: string, check: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 50_000; turn++) {
      if (check()) return
      await new Promise((resolve) => setImmediate(resolve))
    }
    throw new Error(`never: ${what}`)
  }

  it('settles two overlapping attaches to one machine with its one answer, and sends one select', async () => {
    const { link, selects, lines } = await selecting()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = settled(link.attach(CLOUD))
      const second = settled(link.attach(CLOUD))
      await soon('the select to reach the backend', () => selects().length >= 1)
      await vi.advanceTimersByTimeAsync(100)   // the backend answers
      await soon('its answer', () => lines.includes(`device: machine_selected ${CLOUD}`))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await first).toBe('ok')
      expect(await second).toBe('ok')
      expect(selects()).toHaveLength(1)
      expect(lines).toContain(`device: machine_selected ${CLOUD}`)
    } finally { vi.useRealTimers() }
  })

  it('lets a select of another machine replace the older one at once, and an old timer clear nothing of the new one', async () => {
    // The newer select's answer lands after the older one's 15 s are up: that timer used to clear the newer waiter.
    const { link, server, selects, lines } = await selecting(60_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const older = settled(link.attach(CLOUD))
      await soon('the first select', () => selects().length === 1)
      await vi.advanceTimersByTimeAsync(5_000)
      const newer = settled(link.attach(CLOUD_2))
      await soon('the second select', () => selects().length === 2)
      await vi.advanceTimersByTimeAsync(12_000)   // past the older select's 15 s
      server.send({ type: 'machine_selected', payload: { machineId: CLOUD_2 } })
      await soon('its answer', () => lines.includes(`device: machine_selected ${CLOUD_2}`))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await older).toBe('SELECT_SUPERSEDED')
      expect(await newer).toBe('ok')
    } finally { vi.useRealTimers() }
  })

  it('counts an answer only for the machine it names, and one that names none for the select in flight', async () => {
    const { link, server, selects, lines } = await selecting(60_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const older = settled(link.attach(CLOUD))
      await soon('the first select', () => selects().length === 1)
      let newerSettled = ''
      const newer = link.attach(CLOUD_2)
      void settled(newer).then((how) => { newerSettled = how })
      await soon('the second select', () => selects().length === 2)
      // The older select's answers, sent before the backend read the newer one: neither settles the newer.
      server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })
      server.send({ type: 'machine_select_error', payload: { machineId: CLOUD, error: 'NOT_YOUR_MACHINE' } })
      await soon('both read', () => lines.includes('device: machine_select_error NOT_YOUR_MACHINE'))
      for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve))
      expect(newerSettled).toBe('')
      // An older backend names no machine: its answer is the select in flight's.
      server.send({ type: 'machine_select_error', payload: { error: 'MACHINE_START_FAILED' } })
      await soon('the unnamed answer', () => lines.includes('device: machine_select_error MACHINE_START_FAILED'))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await settled(newer)).toBe('MACHINE_START_FAILED')
      expect(await older).toBe('SELECT_SUPERSEDED')
      // And nothing is left waiting: the next select is sent and settled by its own answer.
      const again = settled(link.attach(CLOUD_2))
      await soon('the third select', () => selects().length === 3)
      server.send({ type: 'machine_selected', payload: {} })
      await soon('its answer', () => lines.filter((line) => line === `device: machine_selected ${CLOUD_2}`).length === 1)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await again).toBe('ok')
    } finally { vi.useRealTimers() }
  })

  it('logs a select refused in words by its length, never the words (#5352)', async () => {
    const { link, server, selects, lines } = await selecting(60_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const answer = settled(link.attach(CLOUD))
      await soon('the select', () => selects().length >= 1)
      server.send({ type: 'machine_select_error', payload: { machineId: CLOUD, error: OUTSIDE } })
      await soon('its answer', () => lines.includes('device: machine_select_error text(2000)'))
      await vi.advanceTimersByTimeAsync(15_000)
      await answer
      expect(lines.join('\n')).not.toContain('PROVIDER-WORDS-5352')
    } finally { vi.useRealTimers() }
  })

  it('fails both callers of one select with its error', async () => {
    const { link, server, selects, lines } = await selecting(60_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const first = settled(link.attach(CLOUD))
      const second = settled(link.attach(CLOUD))
      await soon('the select', () => selects().length >= 1)
      server.send({ type: 'machine_select_error', payload: { machineId: CLOUD, error: 'MACHINE_PAYMENT_PENDING' } })
      await soon('its answer', () => lines.includes('device: machine_select_error MACHINE_PAYMENT_PENDING'))
      await vi.advanceTimersByTimeAsync(15_000)
      expect([await first, await second]).toEqual(['MACHINE_PAYMENT_PENDING', 'MACHINE_PAYMENT_PENDING'])
      expect(selects()).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('sends a select back to the attached machine while one to another is in flight, instead of skipping it', async () => {
    const { link, selects } = await selecting()
    await link.attach(CLOUD)
    const away = settled(link.attach(CLOUD_2))
    await soon('the select away', () => selects().length === 2)
    const back = settled(link.attach(CLOUD))
    expect(await away).toBe('SELECT_SUPERSEDED')
    expect(await back).toBe('ok')
    expect(selects().map((frame) => (frame.payload as { machineId: string }).machineId)).toEqual([CLOUD, CLOUD_2, CLOUD])
  })

  it('sends nothing for an attach overtaken by a newer one while it waited for the socket', async () => {
    const { link, selects } = await selecting()
    await link.attach(CLOUD)
    // Both asked in one go: the select away has not gone out when the dial comes back.
    const away = settled(link.attach(CLOUD_2))
    const back = settled(link.attach(CLOUD))
    expect(await away).toBe('SELECT_SUPERSEDED')
    expect(await back).toBe('ok')
    expect(selects().map((frame) => (frame.payload as { machineId: string }).machineId)).toEqual([CLOUD])
    // And the backend was left where the dial is: the next select of the other machine is sent.
    expect(await settled(link.attach(CLOUD_2))).toBe('ok')
    expect(selects()).toHaveLength(2)
  })

  /**
   * Diego, 11-02: a select is answered, then the machine's handshake may take its whole 15 s. A newer pick in those
   * seconds found nothing to replace (the select had settled), so the older attach still resolved and the dial was told it
   * had landed on a machine the person had already left.
   */
  describe('a newer pick during the handshake', () => {
    /** A lane whose machines answer no hello until told to: every select is answered at once. */
    async function slowHello() {
      const up = await lane({ welcome: false })
      up.server.on((frame) => {
        if (frame.type === 'machine_select') up.server.send({ type: 'machine_selected', payload: { machineId: (frame.payload as { machineId: string }).machineId } })
      })
      await up.link.online()
      const hello = () => up.server.received.filter((frame) => frame.type === 'e2e_hello').length
      const welcome = (machineId: string) => up.server.send({ type: 'e2e_welcome', machineId, payload: { ephPub: 'E' } })
      return { ...up, hello, welcome }
    }

    it('fails the older attach once its handshake ends, and leaves the lane on the newer machine', async () => {
      const { link, hello, welcome, lines } = await slowHello()
      const older = settled(link.attach(LINKED))
      await soon('the hello', () => hello() === 1)
      expect(await settled(link.attach(CLOUD))).toBe('ok')
      welcome(LINKED)
      expect(await older).toBe('SELECT_SUPERSEDED')
      expect(link.selectedMachine).toBe(CLOUD)
      await soon('the session', () => lines.includes(`device: e2e session ready ${LINKED}`))
    })

    it('fails the older attach the same way when its handshake fails instead', async () => {
      const { link, server, hello } = await slowHello()
      const older = settled(link.attach(LINKED))
      await soon('the hello', () => hello() === 1)
      expect(await settled(link.attach(CLOUD))).toBe('ok')
      server.send({ type: 'e2e_denied', machineId: LINKED, payload: {} })
      // Its own failure is what it reports: the caller that made a newer pick decides what it means (cableHost.ts).
      expect(await older).toBe('E2EE_DENIED')
      expect(link.selectedMachine).toBe(CLOUD)
    })

    it('still resolves both attaches of one machine through one handshake', async () => {
      const { link, server, hello, welcome } = await slowHello()
      const first = settled(link.attach(LINKED))
      await soon('the hello', () => hello() === 1)
      const second = settled(link.attach(LINKED))
      welcome(LINKED)
      expect([await first, await second]).toEqual(['ok', 'ok'])
      expect(hello()).toBe(1)
      expect(server.received.filter((frame) => frame.type === 'machine_select')).toHaveLength(1)
    })

    it('fails the attach when the lane is revoked during its handshake', async () => {
      const { link, server, hello } = await slowHello()
      const pending = settled(link.attach(LINKED))
      await soon('the hello', () => hello() === 1)
      server.send({ type: 'device_revoked' })
      expect(await pending).toBe('revoked')
      expect(link.selectedMachine).toBe('')
    })
  })

  it('fails a select in flight when the lane is revoked, and starts the next one fresh', async () => {
    const { link, server, selects } = await selecting(60_000)
    const pending = settled(link.attach(CLOUD))
    await soon('the select', () => selects().length === 1)
    server.send({ type: 'device_revoked' })
    expect(await pending).toBe('revoked')
    const next = settled(link.attach(CLOUD))
    await soon('a select on a new socket', () => selects().length === 2)
    server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })
    expect(await next).toBe('ok')
  })
})

/**
 * The lane's own lifecycle around a select, found while fixing overlapping selects (#2400) and in its two security
 * reviews: a socket closed on purpose is not the lane's any more, a select answer is the backend's own, the attached
 * machine is the one an answer settled, and a reconnect goes where the dial is now.
 */
describe('the lane around a select', () => {
  const CLOUD_2 = 'second-cloud-machine'
  const settled = (promise: Promise<void>) => promise.then(() => 'ok', (error: Error) => error.message)
  const selectsOf = (server: { received: Frame[] }) => server.received.filter((frame) => frame.type === 'machine_select')
    .map((frame) => (frame.payload as { machineId: string }).machineId)
  /** A lane whose fake backend answers every select after a moment, unless told to stay quiet. */
  async function answering(opts: { quiet?: boolean } = {}) {
    const up = await lane()
    up.server.on((frame) => {
      if (frame.type !== 'machine_select' || opts.quiet) return
      const machineId = (frame.payload as { machineId: string }).machineId
      setTimeout(() => up.server.send({ type: 'machine_selected', payload: { machineId } }), 20)
    })
    await up.link.online()
    return up
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

  it('keeps the new socket of a fast replug: the old one closing later is not the lane any more', async () => {
    const { link, server, lines } = await answering()
    link.release()
    expect(await link.online().then(() => 'ok', (error: Error) => error.message)).toBe('ok')
    await settle()   // the first socket's close lands now
    expect(server.sockets).toHaveLength(2)
    expect(server.sockets[1]!.readyState).toBe(1)   // OPEN
    expect(lines.filter((line) => line.startsWith('device: closed'))).toEqual([])
    expect(await settled(link.attach(CLOUD))).toBe('ok')
  })

  it('reselects at once after a revoke, without waiting for the revoked socket to close', async () => {
    const { link, server } = await answering()
    await link.attach(CLOUD)
    server.send({ type: 'device_revoked' })
    // The dial asks again the moment the revoke is read, before the revoked socket has finished closing.
    for (let turn = 0; turn < 50_000 && link.status() !== 'idle'; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(await settled(link.attach(CLOUD))).toBe('ok')
    await settle()
    expect(await settled(link.attach(CLOUD))).toBe('ok')
    // Still attached: the old socket's close tore nothing down, so the second attach had nothing to send.
    expect(selectsOf(server)).toEqual([CLOUD, CLOUD])
    expect(server.sockets.at(-1)!.readyState).toBe(1)
  })

  it('still comes back after the backend closes the current socket, and after a revoke while plugged in', async () => {
    const { link, server, lines } = await answering()
    server.closeCurrent(1012)
    await until('the reconnect', () => server.sockets.length === 2 && link.status() === 'ready', 4_000)
    expect(lines).toContain('device: closed (1012)')
    // A revoke, with the dial still plugged in, comes back as before: the held socket is opened again.
    server.send({ type: 'device_revoked' })
    await until('the reconnect after the revoke', () => server.sockets.length === 3 && link.status() === 'ready', 4_000)
  })

  it('settles nothing with a select answer relayed from a machine, or one opened from a sealed frame', async () => {
    const { link, server, seal, lines, heard } = await answering({ quiet: true })
    await link.establish(LINKED)
    let how = ''
    void settled(link.attach(CLOUD)).then((result) => { how = result })
    await until('the select', () => selectsOf(server).length === 1)
    // Tagged with a machine: what another machine on the account (or the relay on its behalf) can put on this lane.
    server.send({ type: 'machine_selected', machineId: CLOUD_2, payload: {} })
    server.send({ type: 'machine_select_error', machineId: CLOUD_2, payload: { error: 'NOT_YOUR_MACHINE' } })
    // Sealed by a linked machine, which opens to a select answer.
    seal.open.mockResolvedValueOnce({ frame: { type: 'machine_selected', machineId: LINKED, payload: {} } })
    server.send({ type: 'machine_selected', machineId: LINKED, payload: { __e2e: { n: 0 } } })
    await settle()
    expect(how).toBe('')
    expect(lines.filter((line) => line.includes('not from the backend'))).toHaveLength(3)
    expect(heard.filter((frame) => String(frame.type).startsWith('machine_select'))).toEqual([])
    // The backend's own answer settles it.
    server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })
    await until('the answer', () => how !== '')
    expect(how).toBe('ok')
  })

  it('marks attached only the machine whose select an answer settled, so a later select of a replaced one is sent', async () => {
    const { link, server } = await answering({ quiet: true })
    const older = settled(link.attach(CLOUD))
    await until('the first select', () => selectsOf(server).length === 1)
    const newer = settled(link.attach(CLOUD_2))
    await until('the second select', () => selectsOf(server).length === 2)
    expect(await older).toBe('SELECT_SUPERSEDED')
    server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })                                     // late, for the replaced one
    server.send({ type: 'machine_select_error', payload: { machineId: CLOUD_2, error: 'MACHINE_START_FAILED' } })
    expect(await newer).toBe('MACHINE_START_FAILED')
    let how = ''
    void settled(link.attach(CLOUD)).then((result) => { how = result })
    await settle()
    expect(selectsOf(server)).toEqual([CLOUD, CLOUD_2, CLOUD])
    expect(how).toBe('')   // waits for its own answer, not skipped
    server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })
    await until('its answer', () => how !== '')
    expect(how).toBe('ok')
  })

  it('tears down a socket still closing before it opens the next, so the next starts clean and the old cleanup runs once', async () => {
    const { link, server, seal, lines } = await answering()
    await link.establish(LINKED)
    expect(seal.hello).toHaveBeenCalledTimes(1)
    let asked = ''
    void link.rpc('models_list', {}, LINKED).then(() => { asked = 'answered' }, (error: Error) => { asked = error.message })
    await until('the request', () => server.forMachines().some((frame) => frame.type === 'models_list'))
    // The socket starts closing (a close handshake under way, its close event not yet fired) when the next call needs one.
    const old = (link as unknown as { ws: { close(): void; readyState: number } }).ws
    old.close()
    expect(old.readyState).toBe(2)   // CLOSING
    await link.online()
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The old socket's lane went with it: its request failed, its session ended at the gateway, once.
    expect(asked).toMatch(/socket closed/)
    expect(seal.drop).toHaveBeenCalledWith(LINKED)
    await until('the old close to land', () => lines.some((line) => line.startsWith('device: an earlier socket closed')))
    expect(seal.drop.mock.calls.filter(([machineId]) => machineId === LINKED)).toHaveLength(1)
    // And the new socket holds no session of the old one: the next call to the machine says hello again.
    await link.sendSealed({ type: 'message', machineId: LINKED, payload: { content: 'on the new socket' } })
    await until('a new hello', () => seal.hello.mock.calls.length === 2)
    expect(server.sockets).toHaveLength(2)
    expect(server.sockets[1]!.readyState).toBe(1)
  })

  it('reconnects to the machine chosen during the wait, not the one before the drop', async () => {
    const { link, server } = await answering()
    await link.attach(CLOUD)
    server.closeCurrent(1012)
    await until('the drop', () => link.status() === 'idle')
    // The person picks another machine before the reconnect timer fires.
    expect(await settled(link.attach(CLOUD_2))).toBe('ok')
    await new Promise((resolve) => setTimeout(resolve, 1_500))   // past the reconnect timer
    expect(selectsOf(server)).toEqual([CLOUD, CLOUD_2])
    expect(await settled(link.attach(CLOUD_2))).toBe('ok')
    expect(selectsOf(server)).toEqual([CLOUD, CLOUD_2])   // still there: nothing to send
  })
})

describe('a sign-in refresh that fails while the lane dials', () => {
  /** A token read that throws `fails` times (a refresh lost to a network blip, as UNAVAILABLE), then reads. */
  const flaky = (fails: number) => {
    let left = fails
    return { accessToken: vi.fn(async () => {
      if (left > 0) { left -= 1; throw new Error('UNAVAILABLE: the sign-in could not be refreshed') }
      return 'token-1'
    }) }
  }
  /** A token read held open until the test lets it go. */
  const held = () => {
    const waiting: Array<(token: string) => void> = []
    return { waiting, auth: { accessToken: vi.fn(() => new Promise<string>((resolve) => { waiting.push(resolve) })) } }
  }

  it('goes back to idle, not connecting forever, when the first token read throws', async () => {
    const { link, server } = await lane({ auth: flaky(1) })
    expect(await link.online().then(() => 'ok', (error: Error) => error.message)).toMatch(/UNAVAILABLE/)
    expect(link.status()).toBe('idle')
    expect(server.sockets).toHaveLength(0)
  })

  it('tries again after a reconnect whose token read fails once: a second socket within the backoff', async () => {
    const auth = { accessToken: vi.fn(async () => 'token-1') }
    // The second watch frame reaches the server 400 ms after the lane is ready, as one does on a loaded machine.
    const { link, server, lines } = await lane({ auth, late: (frame, nth) => frame.type === 'machines_watch' && nth === 2 ? 400 : 0 })
    await link.online()
    // The network blips: the backend drops the socket, and the refresh the reconnect needs fails once.
    auth.accessToken.mockRejectedValueOnce(new Error('UNAVAILABLE: the sign-in could not be refreshed'))
    server.closeCurrent(1012)
    await until('the failed reconnect', () => lines.some((line) => line.startsWith('device: reconnect failed')), 3_000)
    expect(link.status()).toBe('idle')
    // 1 s for the first try, 2 s for the next: well inside 5 s.
    await until('the second socket', () => server.sockets.length === 2 && link.status() === 'ready', 5_000)
    // Ready does not mean the server has the frame yet: count once it holds the second one.
    const watches = () => server.received.filter((frame) => frame.type === 'machines_watch')
    await until('the second watch frame', () => watches().length >= 2)
    expect(watches()).toHaveLength(2)
  }, 12_000)

  it('stops trying once the dial is unplugged during the wait', async () => {
    const auth = { accessToken: vi.fn(async () => 'token-1') }
    const { link, server, lines } = await lane({ auth })
    await link.online()
    auth.accessToken.mockRejectedValue(new Error('UNAVAILABLE'))
    server.closeCurrent(1012)
    await until('the failed reconnect', () => lines.some((line) => line.startsWith('device: reconnect failed')), 3_000)
    link.release()
    const reads = auth.accessToken.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 2_500))   // past the next try's backoff
    expect(auth.accessToken.mock.calls.length).toBe(reads)
    expect(server.sockets).toHaveLength(1)
    expect(link.status()).toBe('idle')
  }, 12_000)

  it('opens no socket when the dial is unplugged while the token is still being read', async () => {
    const { waiting, auth } = held()
    const { link, server } = await lane({ auth })
    const opened = link.online().then(() => 'ok', (error: Error) => error.message)
    await until('the token read', () => waiting.length === 1)
    link.release()
    waiting[0]!('token-1')
    expect(await opened).not.toBe('ok')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(server.sockets).toHaveLength(0)
    expect(link.status()).toBe('idle')
  })

  it('reads one token and opens one socket for two callers that dial at once', async () => {
    const { waiting, auth } = held()
    const { link, server } = await lane({ auth })
    const first = link.online()
    const second = link.online()
    await until('the token read', () => waiting.length >= 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(waiting).toHaveLength(1)
    waiting[0]!('token-1')
    await Promise.all([first, second])
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(server.sockets).toHaveLength(1)
    expect(link.status()).toBe('ready')
  })

  it('stops, as not authorized, when the token read says the session is over rather than unavailable', async () => {
    const over = (code: string) => Object.assign(new Error('sign in again'), { code })
    const auth = { accessToken: vi.fn(async () => 'token-1') }
    const { link, server, lines } = await lane({ auth })
    await link.online()
    auth.accessToken.mockRejectedValue(over('INVALID_REFRESH'))
    server.closeCurrent(1012)
    await until('the failed reconnect', () => lines.some((line) => line.startsWith('device: reconnect failed')), 3_000)
    expect(link.status()).toBe('error')
    const reads = auth.accessToken.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 2_500))   // past the next try's backoff
    expect(auth.accessToken.mock.calls.length).toBe(reads)
    expect(server.sockets).toHaveLength(1)
    // Signed out on a first dial reads the same: not authorized, not connecting.
    const fresh = await lane({ auth: { accessToken: vi.fn(async () => { throw over('MISSING') }) } })
    expect(await fresh.link.online().then(() => 'ok', (error: Error) => error.message)).toBe('sign in again')
    expect(fresh.link.status()).toBe('error')
  }, 12_000)

  it('says why a dial failed, so the plug-in retries only what nothing else will', async () => {
    const codeOf = (promise: Promise<void>) => promise.then(() => 'ok', (error: Error & { code?: unknown }) => error.code)
    // A token that could not be read just now: no socket, so only the caller can try again.
    const blip = await lane({ auth: flaky(1) })
    expect(await codeOf(blip.link.online())).toBe('TOKEN_UNAVAILABLE')
    // A session that is over: trying again cannot fix it.
    const over = await lane({ auth: { accessToken: vi.fn(async () => { throw Object.assign(new Error('sign in again'), { code: 'SIGN_IN_AGAIN' }) }) } })
    const failed = await over.link.online().then(() => null, (error: Error & { code?: unknown }) => error)
    expect(failed?.code).toBe('SESSION_OVER')
    expect(failed?.message).toBe('sign in again')
    // A backend that is not there: the socket failed, and the lane's own reconnect has that one.
    const down = await lane()
    await down.server.close()
    const refused = await codeOf(down.link.online())
    expect(['TOKEN_UNAVAILABLE', 'SESSION_OVER']).not.toContain(refused)
    await until('the lane\'s own reconnect', () => (down.link as unknown as { reconnectTimer: unknown }).reconnectTimer !== null, 2_000)
  })

  it('does not keep dialling after the backend says not authorized during a reconnect', async () => {
    const { link, server } = await lane()
    // The backend reads selects and says nothing back, so the reconnect's attach is still waiting when the 4401 lands.
    await link.online()
    const selects = () => server.received.filter((frame) => frame.type === 'machine_select').length
    const attached = link.attach(CLOUD).catch(() => {})
    await until('the select', () => selects() === 1)
    server.send({ type: 'machine_selected', payload: { machineId: CLOUD } })
    await attached
    server.closeCurrent(1012)
    await until('the reconnect select', () => selects() === 2, 4_000)
    server.closeCurrent(4401)
    await until('not authorized', () => link.status() === 'error', 2_000)
    await new Promise((resolve) => setTimeout(resolve, 2_500))   // past any backoff
    expect(server.sockets).toHaveLength(2)
    expect(link.status()).toBe('error')
  }, 12_000)
})
