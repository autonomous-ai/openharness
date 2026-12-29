import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import type { AddressInfo } from 'node:net'
import { RemoteRelayPool } from './remoteRelay.js'
import { E2eeManager } from './e2ee/manager.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { b64e, newIdentity } from './e2ee/core.js'
import { E2eeStore } from './e2ee/store.js'
import { decodeTerminalLocal, TerminalBinaryKind, type TerminalBinaryClear } from './terminalBinary.js'
import { TERMINAL_P2P_PROTOCOL_VERSION, type TerminalP2pData } from './terminalP2p.js'
import type { LocalClientSink } from '../backendSocket.js'

/**
 * #6187. A terminal of another computer, moving onto the direct channel between the two: what the machine had already put
 * on the relay before it moved the stream lands after the channel's first frame, the relay being the slower wire. Two
 * real ends of the session's crypto (the pool here, the machine's E2eeManager there); the channel is a stand-in that
 * carries what each side gives it at once, and the relay holds the machine's frames until a test lets them go.
 */
const links = vi.hoisted(() => ({ made: [] as Array<{
  open(): void; deliver(data: TerminalP2pData): void; fail(reason: string): void; toMachine: ((data: TerminalP2pData) => void) | null
  transport: 'direct' | 'relay'; readonly sessionId: string
}> }))
vi.mock('./terminalP2p.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./terminalP2p.js')>()
  type Deps = { onData(data: TerminalP2pData): void; onState?(state: string, setupMs: number, reason?: string): void; onUnavailable?(reason: string): void }
  class Channel {
    ready = false
    finished = false
    readonly sessionId = `channel-${links.made.length + 1}`
    transport: 'direct' | 'relay' = 'direct'
    private readonly waiters: Array<(ready: boolean) => void> = []
    readonly negotiationFacts = ''
    toMachine: ((data: TerminalP2pData) => void) | null = null
    constructor(private readonly deps: Deps) { links.made.push(this) }
    get isReady() { return this.ready && !this.finished }
    start() {}
    watch() {}
    asked() {}
    moveTo() { return { again: 0, leftOut: 0 } }
    open() { this.ready = true; this.deps.onState?.('direct', 1); for (const waiter of this.waiters.splice(0)) waiter(true) }
    send(data: TerminalP2pData) { if (!this.isReady) return false; this.toMachine?.(data); return true }
    async sendWithBackpressureRetry(data: TerminalP2pData) { return this.send(data) }
    /** An upgrade trial waits for its channel (remoteRelay.ts runUpgradeAttempt); an open does not wait here. */
    waitUntilReady() { return this.isReady || !this.upgrade ? Promise.resolve(this.isReady) : new Promise<boolean>(resolve => { this.waiters.push(resolve) }) }
    private get upgrade() { return (this.deps as { upgrade?: boolean }).upgrade === true }
    async handleSignal() { return true }
    async stop() { this.finished = true; this.ready = false }
    deliver(data: TerminalP2pData) { this.deps.onData(data) }
    fail(reason: string) { this.ready = false; this.deps.onUnavailable?.(reason) }
  }
  return { ...real, TerminalP2pInitiator: Channel }
})

const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
type Frame = { type: string; payload?: Record<string, unknown> }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); links.made.length = 0; vi.useRealTimers(); vi.restoreAllMocks() })

const streamOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** The pool, a Desktop window on it, and the machine at the far end of the relay and of the channel. */
async function twoEnds() {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let socket: WebSocket | null = null
  const connId = 'remote-1'
  const manager = new E2eeManager({ machineId, isConnected: () => true, sendTo: (_id, frame) => socket?.send(JSON.stringify(frame)) })
  const self = newIdentity()
  manager.trustPeer({ pub: b64e(self.pub), kind: 'machine', machineId: '12341234123412341234123412341234', label: 'test client' })
  const store = new E2eeStore(); store.init()
  const peers = new MachinePeerStore(); peers.pin(machineId, b64e(store.getIdentity().pub), 'test remote')
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(resolve => wss.once('listening', resolve))
  const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
    `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, self, peers)

  /** The machine's side: each stream's numbers and wire, as the gateway routes them. */
  const streams = new Map<string, { seq: number; wire: 'relay' | 'p2p' }>()
  const resyncs: Array<{ streamId: string; over: 'relay' | 'p2p' }> = []
  const held: Array<Uint8Array | string> = []
  /** Every frame the window's side sent the machine, by type and wire. */
  const downs: Array<{ type: string; streamId?: unknown; over: 'relay' | 'p2p' }> = []
  const down = (frame: Frame, over: 'relay' | 'p2p') => {
    const clear = manager.unwrapDown(connId, frame)
    if (!clear) return
    const payload = (clear.payload ?? {}) as Record<string, unknown>
    downs.push({ type: String(clear.type), streamId: payload.streamId, over })
    if (clear.type === 'p2p_promote') {
      socket?.send(JSON.stringify(manager.wrapTarget(connId, 'p2p_promote_ack', { sessionId: payload.sessionId, protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION })))
    } else if (clear.type === 'terminal_open') {
      const streamId = streamOf(streams.size + 1)
      streams.set(streamId, { seq: 0, wire: 'relay' })
      socket?.send(JSON.stringify(manager.wrapTarget(connId, 'terminal_ready', { requestId: payload.requestId, streamId, protocolVersion: 3 })))
    } else if (clear.type === 'terminal_resync' && typeof payload.streamId === 'string') {
      resyncs.push({ streamId: payload.streamId, over })
    }
  }
  wss.on('connection', (ws) => {
    socket = ws
    ws.on('close', () => { manager.dropSession(connId) })
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return
      const frame = JSON.parse(raw.toString()) as Frame
      const p2p = { enabled: true, protocolVersion: TERMINAL_P2P_PROTOCOL_VERSION, stunUrls: [] }
      if (frame.type === 'machine_select') {
        ws.send(JSON.stringify({ type: 'connected', payload: { machineId, p2p } }))
      } else if (frame.type === 'p2p_policy') {
        // The pool asks for the policy again before a retry (#6191).
        ws.send(JSON.stringify({ type: 'p2p_policy', payload: { machineId, p2p } }))
      } else if (frame.type === 'e2e_hello') manager.handleFrame(connId, frame)
      else down(frame, 'relay')
    })
  })

  /** What the Desktop window is handed: each terminal frame by stream, kind and number, and its wire badges. */
  const app: Array<{ streamId: string; kind: TerminalBinaryKind; seq: number; text: string }> = []
  const badges: Array<{ streamId: string; mode: string }> = []
  const told: string[] = []
  const sink: LocalClientSink = {
    sendFrame: (frame) => {
      const f = frame as Frame
      told.push(f.type)
      if (f.type === 'terminal_link_mode') badges.push(f.payload as { streamId: string; mode: string })
      return true
    },
    sendBinary: (raw) => {
      const clear = decodeTerminalLocal(raw as Uint8Array)
      if (clear) app.push({ streamId: clear.streamId, kind: clear.kind, seq: clear.seq, text: Buffer.from(clear.bytes).toString() })
      return true
    },
  }
  const session = await pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } }, sink, () => {})
  cleanups.push(async () => {
    session.detach(); pool.invalidate(machineId)
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
  })
  await vi.waitFor(() => expect(links.made).toHaveLength(1))

  const machine = {
    streams, resyncs,
    /** One frame of [streamId], numbered next, on the wire the machine routes it by; a relay frame held when [hold]. */
    send(streamId: string, kind: TerminalBinaryKind, text: string, { hold = false, wire, via }: { hold?: boolean; wire?: 'relay' | 'p2p'; via?: number } = {}) {
      const stream = streams.get(streamId)!
      const clear: TerminalBinaryClear = { kind, streamId, seq: stream.seq++, compressed: false, bytes: Buffer.from(text),
        ...(kind === TerminalBinaryKind.keyframe ? { cols: 80, rows: 24 } : {}) }
      const sealed = manager.wrapTerminalBinary(connId, clear)!
      if ((wire ?? stream.wire) === 'p2p') links.made.at(via ?? -1)!.deliver(Buffer.from(sealed))
      else if (hold) held.push(sealed)
      else socket!.send(sealed, { binary: true })
      return clear.seq
    },
    /** The machine's answer on the channel that is no terminal byte: a JSON frame for the stream. */
    sayOnChannel(streamId: string) {
      links.made.at(-1)!.deliver(JSON.stringify(manager.wrapTarget(connId, 'terminal_capabilities_result', { streamId })))
    },
    /** The relay lets go of what it held, in order, behind everything the channel already brought. */
    release() { for (const sealed of held.splice(0)) socket!.send(sealed, typeof sealed === 'string' ? {} : { binary: true }) },
    /** A JSON answer for [streamId], sealed next, on the stream's wire; a relay one held when [hold]. Its seal number. */
    json(streamId: string, type: string, { hold = false }: { hold?: boolean } = {}) {
      const sealed = manager.wrapTarget(connId, type, { streamId })!
      const text = JSON.stringify(sealed)
      if (streams.get(streamId)!.wire === 'p2p') links.made.at(-1)!.deliver(text)
      else if (hold) held.push(text)
      else socket!.send(text)
      return (sealed.payload as { __e2e: { n: number } }).__e2e.n
    },
    downs,
  }

  const toMachine = (data: TerminalP2pData) => { if (typeof data === 'string') down(JSON.parse(data) as Frame, 'p2p') }
  /** Opens [count] terminals on the relay, brings the channel up, and moves each stream onto it as the pool does:
   *  its relay resync answered by a keyframe there, then its channel resync, at which the machine routes it there. */
  const openAndMove = async (count: number) => {
    for (let n = 0; n < count; n++) await session.send({ type: 'terminal_open', payload: { requestId: `open-${n}`, agentId: 'a1', cols: 80, rows: 24 } })
    await vi.waitFor(() => expect(badges.filter(b => b.mode === 'relay')).toHaveLength(count))
    const ids = [...streams.keys()]
    for (const streamId of ids) machine.send(streamId, TerminalBinaryKind.keyframe, '$ ')
    await vi.waitFor(() => expect(app).toHaveLength(count))
    const link = links.made.at(-1)!
    link.toMachine = toMachine
    link.open()
    await vi.waitFor(() => expect(resyncs.filter(r => r.over === 'relay')).toHaveLength(count))
    for (const streamId of ids) machine.send(streamId, TerminalBinaryKind.keyframe, '$ ')
    await vi.waitFor(() => expect(resyncs.filter(r => r.over === 'p2p')).toHaveLength(count))
    return ids
  }
  const demoted = () => log.mock.calls.map(call => String(call[0])).filter(line => line.startsWith('[p2p] demoted'))
  const lines = (prefix: string) => log.mock.calls.map(call => String(call[0])).filter(line => line.startsWith(prefix))
  return { pool, session, machine, app, badges, told, links: links.made, openAndMove, demoted, lines }
}

describe('a relay frame that was on its way when the stream moved onto the direct channel (#6187)', () => {
  it.each([1, 9])('is dropped, by its number, and the channel stays, with %i terminals on it', async (count) => {
    const { machine, app, openAndMove, demoted, lines, badges } = await twoEnds()
    const ids = await openAndMove(count)
    // Each stream: output already on the relay, the machine moves the stream, and its first frame on the channel is
    // plain output; the relay's frame lands after it.
    const late = new Map<string, number>()
    for (const streamId of ids) {
      late.set(streamId, machine.send(streamId, TerminalBinaryKind.output, 'a', { hold: true }))
      machine.streams.get(streamId)!.wire = 'p2p'
      machine.send(streamId, TerminalBinaryKind.output, 'b')
    }
    const before = app.length
    machine.release()
    // One more frame of the last stream on the channel, and the relay is known to have delivered all it held: it is
    // one socket, in order, and the channel's frames are taken as they come.
    await vi.waitFor(() => expect(lines('[p2p] late relay frame').length + demoted().length).toBeGreaterThanOrEqual(count))
    expect(demoted()).toEqual([])
    expect(badges.filter(b => b.mode === 'relay')).toHaveLength(count) // each stream's badge at its open, none since
    // Not handed to the window: it is numbered below what the window has already been given.
    expect(app.slice(before)).toEqual([])
    for (const streamId of ids) expect(app.filter(f => f.streamId === streamId && f.seq === late.get(streamId))).toEqual([])
    // Said once per stream, with its numbers and no content.
    expect(lines('[p2p] late relay frame')).toEqual(ids.map(streamId =>
      `[p2p] late relay frame · machine=abcdabcd stream=${streamId.slice(0, 8)} seq=${late.get(streamId)} < ${late.get(streamId)! + 1} · kept on p2p`))
  })

  it('the window, handed the channel\'s first frame with one missing below it, sees a gap and asks again: nothing lost', async () => {
    // The window's own rule (desktop/lib/terminal/terminal_session.dart, its gap test): a frame numbered past the one it
    // expects is a gap, and it asks for a resync on the stream's wire, here the channel, whose keyframe is the whole
    // screen. What the pool hands it shows the gap, and never the late frame after it.
    const { session, machine, app, openAndMove, demoted, lines } = await twoEnds()
    const [streamId] = await openAndMove(1)
    const late = machine.send(streamId!, TerminalBinaryKind.output, 'a', { hold: true })
    machine.streams.get(streamId!)!.wire = 'p2p'
    machine.send(streamId!, TerminalBinaryKind.output, 'b')
    machine.release()
    await vi.waitFor(() => expect(lines('[p2p] late relay frame')).toHaveLength(1))
    const given = app.filter(f => f.streamId === streamId).map(f => f.seq)
    expect(given).toEqual([0, 1, late + 1])
    // The window asks again; the channel carries it, and the machine answers there with the whole screen.
    const before = machine.resyncs.length
    await session.send({ type: 'terminal_resync', payload: { streamId } })
    await vi.waitFor(() => expect(machine.resyncs.slice(before)).toEqual([{ streamId, over: 'p2p' }]))
    machine.send(streamId!, TerminalBinaryKind.keyframe, '$ ab')
    expect(app.filter(f => f.streamId === streamId).map(f => [f.seq, f.text])).toEqual([[0, '$ '], [1, '$ '], [late + 1, 'b'], [late + 2, '$ ab']])
    expect(demoted()).toEqual([])
  })

  it('a relay frame at or above the channel\'s first number gives the channel up, in the same turn as before', async () => {
    const { machine, app, openAndMove, demoted, badges } = await twoEnds()
    const [streamId] = await openAndMove(1)
    machine.streams.get(streamId!)!.wire = 'p2p'
    const first = machine.send(streamId!, TerminalBinaryKind.output, 'b')
    // The machine is back on the relay for this stream: its next frame there is numbered past the channel's.
    machine.streams.get(streamId!)!.wire = 'relay'
    const next = machine.send(streamId!, TerminalBinaryKind.output, 'c')
    await vi.waitFor(() => expect(demoted()).toEqual(['[p2p] demoted · machine=abcdabcd reason=relay_binary_received streams=1']))
    expect(next).toBeGreaterThan(first)
    // Handed on, after the channel's, and the badge is the relay's again.
    expect(app.at(-1)).toMatchObject({ seq: next, text: 'c' })
    expect(badges.at(-1)).toEqual({ streamId, mode: 'relay' })
  })

  it('a relay frame while the move is still unconfirmed is handed on as before, and the line is the channel\'s first frame', async () => {
    const { machine, app, openAndMove, demoted, lines } = await twoEnds()
    const [streamId] = await openAndMove(1)
    // Before the channel's first frame for it: the stream is still moving, the relay frame is the window's next.
    const early = machine.send(streamId!, TerminalBinaryKind.output, 'a')
    await vi.waitFor(() => expect(app.at(-1)).toMatchObject({ seq: early }))
    machine.streams.get(streamId!)!.wire = 'p2p'
    machine.send(streamId!, TerminalBinaryKind.output, 'b')
    expect(app.filter(f => f.streamId === streamId).map(f => f.seq)).toEqual([0, 1, early, early + 1])
    expect(demoted()).toEqual([])
    expect(lines('[p2p] late relay frame')).toEqual([])
  })

  it('confirmed by a frame with no number, a relay frame is late for two seconds after, and a fall after that', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { machine, openAndMove, demoted, lines } = await twoEnds()
    const [streamId] = await openAndMove(1)
    const late = machine.send(streamId!, TerminalBinaryKind.output, 'a', { hold: true })
    machine.streams.get(streamId!)!.wire = 'p2p'
    machine.sayOnChannel(streamId!)
    vi.setSystemTime(Date.now() + 1_900)
    machine.release()
    await vi.waitFor(() => expect(lines('[p2p] late relay frame')).toEqual([
      `[p2p] late relay frame · machine=abcdabcd stream=${streamId!.slice(0, 8)} seq=${late} · kept on p2p`]))
    vi.setSystemTime(Date.now() + 200)
    machine.send(streamId!, TerminalBinaryKind.output, 'c', { wire: 'relay' })
    await vi.waitFor(() => expect(demoted()).toEqual(['[p2p] demoted · machine=abcdabcd reason=relay_binary_received streams=1']))
  })

  it('forgets the line when the channel changes: the next channel is judged by its own first frame', async () => {
    const { machine, links: made, openAndMove, demoted, lines } = await twoEnds()
    const [streamId] = await openAndMove(1)
    const stream = machine.streams.get(streamId!)!
    stream.wire = 'p2p'
    machine.send(streamId!, TerminalBinaryKind.output, 'b')
    const asked = machine.resyncs.length
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    made.at(-1)!.fail('peer_failed')
    stream.wire = 'relay'
    // The fall's own resync, on the relay.
    await vi.waitFor(() => expect(machine.resyncs.slice(asked)).toEqual([{ streamId, over: 'relay' }]))
    // The pool dials again after its first retry delay, and moves the stream onto the new channel.
    vi.advanceTimersByTime(5_000)
    vi.useRealTimers()
    // Once the backend has answered its ask for the policy.
    await vi.waitFor(() => expect(made).toHaveLength(2))
    const second = made.at(-1)!
    const before = machine.resyncs.length
    second.toMachine = made[0]!.toMachine
    second.open()
    await vi.waitFor(() => expect(machine.resyncs.slice(before)).toEqual([{ streamId, over: 'relay' }]))
    machine.send(streamId!, TerminalBinaryKind.keyframe, '$ b')
    await vi.waitFor(() => expect(machine.resyncs.slice(before + 1)).toEqual([{ streamId, over: 'p2p' }]))
    // Output on the relay, then the move, then a frame of the new channel: the late one is judged by the new line,
    // not by the first channel's, which was lower and would have taken it for a fall.
    const late = machine.send(streamId!, TerminalBinaryKind.output, 'c', { hold: true })
    stream.wire = 'p2p'
    machine.send(streamId!, TerminalBinaryKind.output, 'd')
    machine.release()
    await vi.waitFor(() => expect(lines('[p2p] late relay frame').at(-1)).toBe(
      `[p2p] late relay frame · machine=abcdabcd stream=${streamId!.slice(0, 8)} seq=${late} < ${late + 1} · kept on p2p`))
    expect(demoted()).toEqual(['[p2p] demoted · machine=abcdabcd reason=peer_failed streams=1'])
  })

  it('an agent browser\'s bytes on the relay beside a terminal on the channel are handed on and give nothing up', async () => {
    const { machine, app, openAndMove, demoted } = await twoEnds()
    const [streamId] = await openAndMove(1)
    machine.streams.get(streamId!)!.wire = 'p2p'
    machine.send(streamId!, TerminalBinaryKind.output, 'b')
    const browser = streamOf(99)
    machine.streams.set(browser, { seq: 0, wire: 'relay' })
    machine.send(browser, TerminalBinaryKind.browser, 'vnc')
    await vi.waitFor(() => expect(app.at(-1)).toMatchObject({ streamId: browser, kind: TerminalBinaryKind.browser }))
    expect(demoted()).toEqual([])
  })

  describe('a JSON answer for the stream, on the relay from before the move', () => {
    /** The window's next frame for [streamId]: on the wire the pool now routes the stream by. */
    const nextAckRides = async (f: Awaited<ReturnType<typeof twoEnds>>, streamId: string) => {
      const before = f.machine.downs.length
      await f.session.send({ type: 'terminal_ack', payload: { streamId, lastSeq: 9 } })
      await vi.waitFor(() => expect(f.machine.downs.slice(before)).toHaveLength(1))
      return f.machine.downs.at(-1)!.over
    }

    it('is late by its seal number, below the channel\'s first JSON frame for it: handed on, and the stream stays', async () => {
      const f = await twoEnds()
      const [streamId] = await f.openAndMove(1)
      const late = f.machine.json(streamId!, 'terminal_capabilities_result', { hold: true })
      f.machine.streams.get(streamId!)!.wire = 'p2p'
      f.machine.send(streamId!, TerminalBinaryKind.output, 'b')
      const line = f.machine.json(streamId!, 'terminal_capabilities_result')
      const told = f.told.length
      f.machine.release()
      await vi.waitFor(() => expect(f.told.slice(told)).toEqual(['terminal_capabilities_result']))
      expect(f.badges.filter(b => b.mode === 'relay')).toHaveLength(1) // at its open only
      expect(await nextAckRides(f, streamId!)).toBe('p2p')
      expect(f.lines('[p2p] late relay frame')).toEqual([
        `[p2p] late relay frame · machine=abcdabcd stream=${streamId!.slice(0, 8)} "terminal_capabilities_result" n=${late} < ${line} · kept on p2p`])
      expect(f.demoted()).toEqual([])
    })

    it('with no JSON frame on the channel yet, is late for the phone\'s two seconds after the move, and moves it back after', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const f = await twoEnds()
      const [streamId] = await f.openAndMove(1)
      const late = f.machine.json(streamId!, 'terminal_capabilities_result', { hold: true })
      f.machine.streams.get(streamId!)!.wire = 'p2p'
      f.machine.send(streamId!, TerminalBinaryKind.output, 'b')
      vi.setSystemTime(Date.now() + 1_900)
      f.machine.release()
      await vi.waitFor(() => expect(f.lines('[p2p] late relay frame')).toEqual([
        `[p2p] late relay frame · machine=abcdabcd stream=${streamId!.slice(0, 8)} "terminal_capabilities_result" n=${late} · kept on p2p`]))
      expect(await nextAckRides(f, streamId!)).toBe('p2p')
      // Past the grace a relay answer is the machine's word that the stream is on the relay again: as before.
      vi.setSystemTime(Date.now() + 200)
      f.machine.streams.get(streamId!)!.wire = 'relay'
      const badged = f.badges.length
      f.machine.json(streamId!, 'terminal_capabilities_result')
      await vi.waitFor(() => expect(f.badges.slice(badged)).toEqual([{ streamId, mode: 'relay' }]))
      expect(await nextAckRides(f, streamId!)).toBe('relay')
    })

    it('sealed after the channel\'s first JSON frame for it, moves that one stream back as before', async () => {
      const f = await twoEnds()
      const [streamId] = await f.openAndMove(1)
      f.machine.streams.get(streamId!)!.wire = 'p2p'
      f.machine.json(streamId!, 'terminal_capabilities_result')
      f.machine.streams.get(streamId!)!.wire = 'relay'
      const badged = f.badges.length
      f.machine.json(streamId!, 'terminal_capabilities_result')
      await vi.waitFor(() => expect(f.badges.slice(badged)).toEqual([{ streamId, mode: 'relay' }]))
      expect(await nextAckRides(f, streamId!)).toBe('relay')
      expect(f.lines('[p2p] late relay frame')).toEqual([])
    })
  })

  it('keeps the line through the TURN-to-direct upgrade: the numbers go on, a relay frame from before is still late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const f = await twoEnds()
    f.links[0]!.transport = 'relay' // the first channel came up over TURN: the pool tries for a direct one
    const [streamId] = await f.openAndMove(1)
    const stream = f.machine.streams.get(streamId!)!
    const late = f.machine.send(streamId!, TerminalBinaryKind.output, 'a', { hold: true })
    stream.wire = 'p2p'
    const floor = f.machine.send(streamId!, TerminalBinaryKind.output, 'b')
    // A minute on, the trial: a second channel, direct.
    vi.advanceTimersByTime(60_000)
    expect(f.links).toHaveLength(2)
    const [old, direct] = [f.links[0]!, f.links[1]!]
    direct.toMachine = old.toMachine
    const asked = f.machine.resyncs.length
    direct.open()
    // The drain on the old channel, answered there; then the cutover's resync on the new one, and the promote.
    await vi.waitFor(() => expect(f.machine.resyncs.slice(asked)).toEqual([{ streamId, over: 'p2p' }]))
    // The keyframe that answers the drain, on the old channel: still the one the machine routes by.
    f.machine.send(streamId!, TerminalBinaryKind.keyframe, '$ ab', { via: 0 })
    await vi.waitFor(() => expect(f.machine.downs.some(d => d.type === 'p2p_promote')).toBe(true))
    await vi.waitFor(() => expect(f.lines('[p2p-upgrade] promoted')).toHaveLength(1))
    // On the direct channel now, numbered on from the old one's.
    const next = f.machine.send(streamId!, TerminalBinaryKind.output, 'c')
    expect(next).toBeGreaterThan(floor)
    f.machine.release()
    await vi.waitFor(() => expect(f.lines('[p2p] late relay frame')).toEqual([
      `[p2p] late relay frame · machine=abcdabcd stream=${streamId!.slice(0, 8)} seq=${late} < ${floor} · kept on p2p`]))
    expect(f.demoted()).toEqual([])
    // And a relay frame numbered past the line is a fall, on the new channel as on the old.
    stream.wire = 'relay'
    f.machine.send(streamId!, TerminalBinaryKind.output, 'd')
    await vi.waitFor(() => expect(f.demoted()).toEqual(['[p2p] demoted · machine=abcdabcd reason=relay_binary_received streams=1']))
  })
})
