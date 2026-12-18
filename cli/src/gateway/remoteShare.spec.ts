/**
 * One of the account's phones watches, and types into, a harness another account shared with it through this computer's
 * Share relay (#5592), with real keys end to end: the phone's session with the gateway (`pairedClient`), the real Share
 * relay over a fake share list and a fake socket to the backend, and the owner's end of the observer handshake
 * (sharing/crypto.ts). Each case fails if the core could hear such a connection, if anyone but the account's own app could
 * open one, if a read share could type, if an open could hold up other frames, if a window could outlive its
 * connection, its session or the link, or if the link going could let its connection reach the core or leave its app
 * believing its window still open.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendSocket } from '../backendSocket.js'
import { b64e, newIdentity } from '../lib/e2ee/core.js'
import { decodeTerminalHop, encodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from '../lib/terminalBinary.js'
import { ownerHandshake } from '../sharing/crypto.js'
import { HarnessShareRelay, type SharedMachineReference } from '../sharing/relay.js'
import { dispatchDown, gatewayOf, pairedClient, relaySocket, upstreamOf } from '../testing/relaySocket.js'
import { shareWindows } from './share.js'

/** The sockets the Share relay dialled to the backend's observer route, each the owner's end in this spec. */
const dialled = vi.hoisted(() => [] as Array<import('node:events').EventEmitter & { args: unknown[]; send: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }>)
vi.mock('ws', async (original) => {
  const { EventEmitter } = await import('node:events')
  class FakeWebSocket extends EventEmitter {
    static OPEN = 1
    readyState = 1
    send = vi.fn()
    terminate = vi.fn(() => { this.readyState = 3; this.emit('close', 1006, Buffer.alloc(0)) })
    args: unknown[]
    constructor(...args: unknown[]) { super(); this.args = args; dialled.push(this as never) }
  }
  return { ...await original<object>(), WebSocket: FakeWebSocket }
})

type Frame = Record<string, unknown>
type Phone = Awaited<ReturnType<typeof pairedClient>>

/** This computer: every hello and welcome is signed over it. */
const MACHINE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
/** Connections as the backend names them: the relay's hop header carries one as a UUID. */
const PHONE = '00000000-0000-4000-8000-00000000aaaa'
const OTHER = '00000000-0000-4000-8000-00000000bbbb'
/** The other account's computer, its key, and the harness it shared with this account. */
const OWNER_MACHINE = '00000000-0000-4000-8000-0000000000e1'
const OWNER_KEY = newIdentity()
const SHARE = '00000000-0000-4000-8000-0000000000f1'
const STREAM = '00000000-0000-4000-8000-000000000051'
const open = (requestId = 'r') => ['shared_window_open', { requestId, machineId: OWNER_MACHINE, shareId: SHARE }] as const
const take = { requestId: 't', agentId: 'x', takeover: true, cols: 80, rows: 24, protocolVersion: 3 }
const keys = (text: string): TerminalBinaryClear =>
  ({ kind: TerminalBinaryKind.input, streamId: STREAM, seq: 1, bytes: Buffer.from(text), compressed: false })

let permission: 'read' | 'write'
let discover: ReturnType<typeof vi.fn<() => Promise<SharedMachineReference[]>>>

beforeEach(() => {
  vi.useFakeTimers()
  dialled.length = 0
  permission = 'write'
  discover = vi.fn(async () => [{ machineId: OWNER_MACHINE, name: null, ownerName: 'Kim', status: 'online', shares: [{
    id: SHARE, agentId: 'x', name: 'PM', engine: null, ownerPublicKey: b64e(OWNER_KEY.pub),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(), permission,
  }] }])
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

/** Microtasks until `done` holds: an open runs apart from its connection's line, so its steps settle on their own. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await Promise.resolve()
  expect(done()).toBe(true)
}

/** The relay as the daemon runs it: the gateway, with Share windows served from a real Share relay, unless `served` is
 *  false; the core's side spied; what goes up the link caught. */
function daemon({ served = true } = {}) {
  const socket = relaySocket(MACHINE)
  const gateway = gatewayOf(socket)
  if (served) {
    const relay = new HarnessShareRelay({ accessToken: async () => 'account-token' } as never, 'ws://backend.test/', 'prod',
      () => discover(), () => 'account')
    gateway.serveShareWindows(shareWindows(relay))
  }
  const link = (gateway as unknown as {
    link: { sendBestEffort(msg: unknown): boolean; sendBinary(packet: Uint8Array): boolean; events: { up(): void } }
  }).link
  const up = vi.spyOn(link, 'sendBestEffort').mockReturnValue(true)
  const upBinary = vi.spyOn(link, 'sendBinary').mockReturnValue(true)
  const core = {
    frame: vi.spyOn(socket.fromGateway, 'frame'),
    binary: vi.spyOn(socket.fromGateway, 'binary').mockImplementation(() => {}),
    disconnected: vi.spyOn(socket.fromGateway, 'disconnected'),
    device: vi.spyOn(socket.fromGateway, 'device').mockImplementation(() => {}),
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const into = gateway as unknown as {
    enqueueDown(frame: Frame, connId: string, transport: 'relay' | 'p2p'): void
    enqueueTerminalBinary(connId: string, raw: Uint8Array): void
    linkGone(): void
  }
  return {
    socket, gateway, core, into,
    /** The link to the backend is up again, as the socket's `open` says it. */
    linkUp: () => link.events.up(),
    /** What `connId` was told up the link, opened as its app opens it: sealed for it alone, for a web app, never a device. */
    told: (phone: Phone, connId: string) => up.mock.calls.map(([msg]) => msg as { targetConnId?: string; webEligible?: boolean; commanderEligible?: boolean; frame: Frame })
      .filter((msg) => msg.targetConnId === connId).map((msg) => {
        expect(msg).toMatchObject({ webEligible: true, commanderEligible: false })
        return { type: msg.frame.type, payload: phone.open(msg.frame) }
      }),
    /** The terminal bytes `connId` was sent up the link, opened as its app opens them. */
    shown: (phone: Phone, connId: string) => upBinary.mock.calls.map(([packet]) => decodeTerminalHop(packet)!)
      .filter((hop) => hop.connId === connId).map((hop) => {
        const clear = phone.openBinary(hop.clientFrame)!
        return { kind: clear.kind, streamId: clear.streamId, text: Buffer.from(clear.bytes).toString() }
      }),
    /** The `[sharing]` lines the gateway logged. */
    logged: () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[sharing]')),
  }
}

/** The owner's end of the observer socket the relay dialled last: it welcomes the relay as owner.ts does, with `said`
 *  added; `heard` is what the relay sent it since, opened, and `says` seals a frame to the relay. */
async function ownerWelcomes(said: Record<string, unknown> = { input: true }) {
  await until(() => dialled.length > 0)
  const ws = dialled.at(-1)!
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'observer_connected', payload: {} })))
  const hello = JSON.parse(ws.send.mock.calls[0][0] as string) as { payload: { ephemeral: string } }
  const owner = ownerHandshake(OWNER_KEY, OWNER_MACHINE, SHARE, hello.payload.ephemeral)
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'observer_welcome', payload: { ...owner.welcome, ...said } })))
  return {
    ws,
    heard: () => ws.send.mock.calls.slice(1).map(([raw]) => {
      const packet = JSON.parse(raw as string) as { type: string; payload: never }
      return [packet.type, (owner.cipher.open(packet.payload) as Frame).type]
    }),
    says: (frame: Frame) => ws.emit('message', Buffer.from(JSON.stringify({ type: 'observer_frame', payload: owner.cipher.seal(frame) }))),
  }
}

/** A daemon serving Share windows, with the phone's window open on the share. */
async function windowOpen(said?: Record<string, unknown>) {
  const at = daemon()
  const phone = await pairedClient(at.socket, PHONE)
  await dispatchDown(at.socket, phone.seal(...open()), PHONE)
  const owner = await ownerWelcomes(said)
  await until(() => at.told(phone, PHONE).length > 0)
  return { ...at, phone, owner }
}

it("the account's phone watches and types through this daemon's Share relay; the core hears none of it", async () => {
  const { socket, into, core, told, shown, phone, owner } = await windowOpen()
  expect(told(phone, PHONE)).toEqual([{ type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: false, chat: false } }])
  // It watches as this account, with the account's own sign-in, on the share the phone named.
  expect(owner.ws.args[0]).toContain(`/api/observer-ws?share=${SHARE}&`)
  expect(owner.ws.args[1]).toEqual(['account-token'])
  await dispatchDown(socket, phone.seal('terminal_open', take), PHONE)
  into.enqueueTerminalBinary(PHONE, phone.sealBinary(keys('ok')))
  // The relay paces what it sends the owner (relay.ts RELAY_MESSAGES_PER_SECOND).
  await vi.advanceTimersByTimeAsync(100)
  expect(owner.heard()).toEqual([['observer_input', 'terminal_open'], ['observer_input', 'binary']])
  // The owner's answer and its terminal's output come back to the phone, sealed for it.
  owner.says({ type: 'terminal_ready', payload: { requestId: 't', streamId: STREAM } })
  const output = encodeTerminalLocal({ kind: TerminalBinaryKind.output, streamId: STREAM, seq: 1, bytes: Buffer.from('hello'), compressed: false })!
  owner.says({ type: 'observer_binary', payload: { bytes: Buffer.from(output).toString('base64') } })
  expect(told(phone, PHONE).at(-1)).toEqual({ type: 'terminal_ready', payload: { requestId: 't', streamId: STREAM } })
  expect(shown(phone, PHONE)).toEqual([{ kind: TerminalBinaryKind.output, streamId: STREAM, text: 'hello' }])
  expect(core.frame).not.toHaveBeenCalled()
  expect(core.binary).not.toHaveBeenCalled()
  await socket.stop()
})

it("the owner's frames go up this computer's link only as a terminal's: none it names otherwise, and no browser bytes", async () => {
  const { socket, told, shown, phone, owner } = await windowOpen()
  // The backend acts on these by name on this computer's own link (adapterWs.ts), and on a browser's bytes by kind.
  for (const type of ['turn_started', 'devlog_append', 'agent_browser_close', 'p2p_answer', 'e2e_denied', 'node_status']) {
    owner.says({ type, payload: { requestId: 'd', online: false } })
  }
  const browser = encodeTerminalLocal({ kind: TerminalBinaryKind.browser, streamId: STREAM, seq: 1, bytes: Buffer.from('vnc'), compressed: false })!
  owner.says({ type: 'observer_binary', payload: { bytes: Buffer.from(browser).toString('base64') } })
  owner.says({ type: 'terminal_closed', payload: { streamId: STREAM } })
  expect(shown(phone, PHONE)).toEqual([])
  expect(told(phone, PHONE)).toEqual([
    { type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: false, chat: false } },
    { type: 'terminal_closed', payload: { streamId: STREAM } },
  ])
  await socket.stop()
})

it("a read share: the phone's keystroke and take reach no owner; it is told VIEW_ONLY", async () => {
  permission = 'read'
  const { socket, into, core, told, phone, owner } = await windowOpen()
  expect(told(phone, PHONE)).toEqual([{ type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: true, chat: false } }])
  await dispatchDown(socket, phone.seal('terminal_open', take), PHONE)
  into.enqueueTerminalBinary(PHONE, phone.sealBinary(keys('rm -rf ~\r')))
  await dispatchDown(socket, phone.seal('terminal_open', { ...take, requestId: 'w', takeover: false }), PHONE)
  await vi.advanceTimersByTimeAsync(100)
  // Only the open that watches reaches the owner.
  expect(owner.heard()).toEqual([['observer_frame', 'terminal_open']])
  expect(told(phone, PHONE).slice(1)).toEqual([{ type: 'terminal_error', payload: { requestId: 't', code: 'VIEW_ONLY' } }])
  expect(core.frame).not.toHaveBeenCalled()
  expect(core.binary).not.toHaveBeenCalled()
  await socket.stop()
})

it("the phone's sealed Chat read and send reach its window's owner; a connection with no window reaches no one with them", async () => {
  const { socket, core, told, phone, owner } = await windowOpen({ input: true, chat: true })
  // Its open says the owner serves Chat: the phone asks only then.
  expect(told(phone, PHONE)).toEqual([{ type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: false, chat: true } }])
  const read ={ requestId: 'c', agentId: 'x' }, send = { requestId: 's', agentId: 'x', content: 'hi' }
  await dispatchDown(socket, phone.seal('observer_chat_read', read), PHONE)
  await dispatchDown(socket, phone.seal('observer_chat_send', send), PHONE)
  // In the clear, from the phone that holds the window: the relay is not trusted, so it is not even read.
  await dispatchDown(socket, { type: 'observer_chat_send', payload: { ...send, requestId: 'plain' } }, PHONE)
  await vi.advanceTimersByTimeAsync(100)
  expect(owner.heard()).toEqual([['observer_frame', 'observer_chat_read'], ['observer_input', 'observer_chat_send']])
  const reached = owner.ws.send.mock.calls.length
  // The owner's answers come back to the phone alone, sealed for it.
  owner.says({ type: 'observer_chat_send_result', payload: { requestId: 's', ok: true } })
  expect(told(phone, PHONE).at(-1)).toEqual({ type: 'observer_chat_send_result', payload: { requestId: 's', ok: true } })
  // An app that asked for no window: its Chat frames, sealed or not, reach neither an owner nor the core, and are not
  // answered.
  const other = await pairedClient(socket, OTHER)
  await dispatchDown(socket, other.seal('observer_chat_read', read), OTHER)
  await dispatchDown(socket, other.seal('observer_chat_send', send), OTHER)
  await dispatchDown(socket, { type: 'observer_chat_read', payload: read }, OTHER)
  await vi.advanceTimersByTimeAsync(100)
  expect(owner.ws.send).toHaveBeenCalledTimes(reached)
  expect(told(other, OTHER)).toEqual([])
  expect(queued(socket, OTHER).filter((frame) => String(frame.type).startsWith('observer_'))).toEqual([])
  expect(core.frame).not.toHaveBeenCalled()
  await socket.stop()
})

it("a guest of this machine, a device and a shared machine's app are refused NOT_ALLOWED; nothing is dialled", async () => {
  const { socket, into, core, told, logged } = daemon()
  const askers: Array<[string, Phone]> = [
    ['00000000-0000-4000-8000-0000000000c1', await pairedClient(socket, '00000000-0000-4000-8000-0000000000c1', { shared: true })],
    ['00000000-0000-4000-8000-0000000000c2', await pairedClient(socket, '00000000-0000-4000-8000-0000000000c2', { role: 'device', label: 'Desk dial' })],
    ['00000000-0000-4000-8000-0000000000c3', await pairedClient(socket, '00000000-0000-4000-8000-0000000000c3', { machineId: 'machine-3', label: 'Kim’s Mac', shared: true })],
  ]
  for (const [connId, asker] of askers) await dispatchDown(socket, asker.seal(...open()), connId)
  // The account's own phone, but on its P2P channel, which the gateway reads no asker from.
  const phone = await pairedClient(socket, PHONE)
  await dispatchDown(socket, phone.seal(...open()), PHONE, 'p2p')
  // In the clear, from anyone: the relay is not trusted, so it is not even read.
  await dispatchDown(socket, { type: 'shared_window_open', payload: open()[1] }, OTHER)
  await until(() => logged().length === 4)
  for (const [connId, asker] of [...askers, [PHONE, phone] as [string, Phone]]) {
    expect(told(asker, connId)).toEqual([{ type: 'shared_window_open_result', payload: { requestId: 'r', error: 'NOT_ALLOWED' } }])
    // From its first open, refused or not, what it sends reaches its window or nothing: never the core.
    await dispatchDown(socket, asker.seal('terminal_open', take), connId)
    into.enqueueTerminalBinary(connId, asker.sealBinary(keys('ok')))
  }
  expect(discover).not.toHaveBeenCalled()
  expect(dialled).toEqual([])
  expect(core.frame).not.toHaveBeenCalled()
  expect(core.binary).not.toHaveBeenCalled()
  // Fixed words alone: no share, machine or connection.
  expect(logged()).toEqual(Array(4).fill('[sharing] remote_window_refused NOT_ALLOWED'))
  await socket.stop()
})

it.each([
  ['the phone leaving', (at: Awaited<ReturnType<typeof windowOpen>>) => dispatchDown(at.socket, { type: '__client_disconnected', payload: {} }, PHONE)],
  ['its session dropped', (at: Awaited<ReturnType<typeof windowOpen>>) => pairedClient(at.socket, PHONE)],
  ['the link down', (at: Awaited<ReturnType<typeof windowOpen>>) => at.into.linkGone()],
])('%s closes the owner socket', async (_, end) => {
  const at = await windowOpen()
  const told = at.told(at.phone, PHONE).length
  await end(at)
  expect(at.owner.ws.terminate).toHaveBeenCalled()
  // What the owner still says goes to no one.
  at.owner.says({ type: 'terminal_ready', payload: { requestId: 't', streamId: STREAM } })
  expect(at.told(at.phone, PHONE)).toHaveLength(told)
  await at.socket.stop()
})

it("the link going ends the phone's window, never its hold: the core hears it no more, and it is told once the link is back", async () => {
  const { socket, into, core, told, logged, linkUp, phone, owner } = await windowOpen()
  into.linkGone()
  expect(owner.ws.terminate).toHaveBeenCalled()
  // The phone's E2EE session and its backend id outlive the link: back, what it still sends reaches no one.
  linkUp()
  await dispatchDown(socket, phone.seal('terminal_open', take), PHONE)
  into.enqueueTerminalBinary(PHONE, phone.sealBinary(keys('ok')))
  await vi.advanceTimersByTimeAsync(100)
  expect(core.frame).not.toHaveBeenCalled()
  expect(core.binary).not.toHaveBeenCalled()
  expect(owner.heard()).toEqual([])
  // Its window ended, sealed for it: the phone asks this computer again.
  expect(told(phone, PHONE)).toEqual([
    { type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: false, chat: false } },
    { type: 'shared_window_closed', payload: { code: 'SHARE_UNAVAILABLE' } },
  ])
  expect(logged()).toEqual(['[sharing] remote_window_opened', '[sharing] remote_window_closed SHARE_UNAVAILABLE'])
  await dispatchDown(socket, phone.seal(...open('r2')), PHONE)
  await until(() => dialled.length === 2)
  await ownerWelcomes()
  await until(() => told(phone, PHONE).length === 3)
  expect(told(phone, PHONE)[2]).toEqual({ type: 'shared_window_open_result', payload: { requestId: 'r2', readOnly: false, chat: false } })
  expect(core.frame).not.toHaveBeenCalled()
  await socket.stop()
})

it('a phone whose session goes after the link went is forgotten: it is told nothing, and its next session reaches the core', async () => {
  const { socket, into, core, told, linkUp, phone } = await windowOpen()
  into.linkGone()
  const again = await pairedClient(socket, PHONE)
  linkUp()
  expect(told(phone, PHONE)).toEqual([{ type: 'shared_window_open_result', payload: { requestId: 'r', readOnly: false, chat: false } }])
  await dispatchDown(socket, again.seal('terminal_open', take), PHONE)
  expect(core.frame).toHaveBeenCalledWith(PHONE, { type: 'terminal_open', payload: take }, 'relay', 'web')
  await socket.stop()
})

it('a connection that asked for a window reaches no device service: its device requests go nowhere', async () => {
  const { socket, core, phone } = await windowOpen()
  const request = { requestId: 'd', op: 'hello' }
  await dispatchDown(socket, phone.seal('autonomous_device_request', request), PHONE)
  await dispatchDown(socket, { type: 'autonomous_device_request', payload: request }, PHONE)
  // A device that asked once, refused: held all the same, its requests sealed under its own session.
  const device = await pairedClient(socket, OTHER, { role: 'device', label: 'Desk dial' })
  await dispatchDown(socket, device.seal(...open()), OTHER)
  await dispatchDown(socket, device.seal('autonomous_device_request', request), OTHER)
  expect(core.device).not.toHaveBeenCalled()
  expect(core.frame).not.toHaveBeenCalled()
  await socket.stop()
})

it("an open waits for the owner apart from its connection's line: other apps reach the core, and its leaving is heard at once", async () => {
  const { socket, into, core, told } = daemon()
  const phone = await pairedClient(socket, PHONE)
  const other = await pairedClient(socket, OTHER)
  into.enqueueDown(phone.seal(...open()), PHONE, 'relay')
  await until(() => dialled.length === 1)
  into.enqueueDown(other.seal('terminal_open', take), OTHER, 'relay')
  into.enqueueTerminalBinary(OTHER, other.sealBinary(keys('ok')))
  into.enqueueDown({ type: '__client_disconnected', payload: {} }, PHONE, 'relay')
  await until(() => core.frame.mock.calls.length === 1 && core.disconnected.mock.calls.length === 1)
  expect(core.frame).toHaveBeenCalledWith(OTHER, { type: 'terminal_open', payload: take }, 'relay', 'web')
  expect(core.binary).toHaveBeenCalledWith(OTHER, expect.objectContaining({ streamId: STREAM, seq: 1 }))
  expect(core.disconnected).toHaveBeenCalledWith(PHONE)
  // The owner's welcome, after the phone left: the window is let go at once, and the phone told nothing.
  const owner = await ownerWelcomes()
  await until(() => owner.ws.terminate.mock.calls.length === 1)
  expect(told(phone, PHONE)).toEqual([])
  await socket.stop()
})

it('an app that opens no share window still reaches the core as before', async () => {
  const at = await windowOpen()
  const other = await pairedClient(at.socket, OTHER)
  await dispatchDown(at.socket, other.seal('terminal_open', take), OTHER)
  at.into.enqueueTerminalBinary(OTHER, other.sealBinary(keys('ok')))
  expect(at.core.frame.mock.calls).toEqual([[OTHER, { type: 'terminal_open', payload: take }, 'relay', 'web']])
  expect(at.core.binary.mock.calls).toEqual([[OTHER, expect.objectContaining({ streamId: STREAM, seq: 1 })]])
  await at.socket.stop()
})

it('without Share windows served, an open reaches the core, which answers UNSUPPORTED', async () => {
  const { socket, core } = daemon({ served: false })
  const phone = await pairedClient(socket, PHONE)
  await dispatchDown(socket, phone.seal(...open()), PHONE)
  expect(core.frame).toHaveBeenCalledWith(PHONE, { type: 'shared_window_open', payload: open()[1] }, 'relay', 'web')
  const answer = queued(socket, PHONE).findLast((frame) => frame.type === 'shared_window_open_result')!
  expect(phone.open(answer)).toEqual({ requestId: 'r', error: 'UNSUPPORTED' })
  expect(dialled).toEqual([])
  await socket.stop()
})

/** What the gateway queued for the relay, addressed to one connection (a reply the core gave). */
function queued(socket: BackendSocket, connId: string): Frame[] {
  return upstreamOf(socket).queue.map((item) => item.msg as { targetConnId?: string; frame?: Frame })
    .filter((msg) => msg.targetConnId === connId).map((msg) => msg.frame!)
}
