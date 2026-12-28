import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { FakeTurn } from '../testing/fakeTurn.js'
import { deriveTerminalBinaryKey, openTerminalBinary, sealTerminalBinary } from './e2ee/terminalSeal.js'
import { ReplayWindow } from './e2ee/replayWindow.js'
import { RemoteRelayPool } from './remoteRelay.js'
import { SENT_FRAMES_MAX, SentFrames, unconfirmedMessages } from './sentFrames.js'
import { TerminalBinaryKind } from './terminalBinary.js'
import { TerminalP2pInitiator, TerminalP2pResponderPool } from './terminalP2p.js'

// #6191: a terminal's frame 106 went out on the old link as it closed and was on neither link after. Real peers, a
// TURN server of our own that stops carrying the old link at a chosen moment, and the pool's own move.
describe('a live link moved onto a second one', () => {
  let turn: FakeTurn
  let forced: boolean
  const closers: Array<() => Promise<void>> = []
  beforeEach(async () => {
    turn = await FakeTurn.start()
    // Nothing but a TURN allocation may be nominated: on one computer every other pair would win.
    forced = env.TERMINAL_P2P_FORCE_RELAY
    env.TERMINAL_P2P_FORCE_RELAY = true
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(async () => {
    for (const close of closers.splice(0)) await close()
    await turn.stop()
    env.TERMINAL_P2P_FORCE_RELAY = forced
    vi.restoreAllMocks()
  })

  // Sealed and opened as the app does it, with one key and one count for the session: neither knows of the links.
  const KEY = deriveTerminalBinaryKey(new Uint8Array(32).fill(7))
  const STREAM = '5f0c3c1e-0000-4000-8000-000000000001'
  const sealed = (number: number, key = KEY) => Buffer.from(sealTerminalBinary(key, number,
    { kind: TerminalBinaryKind.input, streamId: STREAM, seq: number, compressed: false, bytes: Buffer.from(String(number)) })!)
  /** A receiver of the session: a number is opened once (ReplayWindow), whichever link it came on. */
  function opened() {
    const window = new ReplayWindow()
    const numbers: number[] = []
    const seen = { came: 0 }
    return { numbers, seen, take: (data: string | Buffer) => {
      seen.came++
      const got = openTerminalBinary(KEY, data as Buffer)
      if (!got || !window.allows(got.counter)) return
      window.commit(got.counter)
      numbers.push(Number(Buffer.from(got.frame.bytes)))
    } }
  }

  /** [onDrained]: what a person does as the old link answers the drain, right before the move. An open terminal then. */
  async function twoLinks(onDrained?: (old: TerminalP2pInitiator) => void) {
    const viewer = opened()
    const machine = opened()
    const links: TerminalP2pInitiator[] = []
    const responder = new TerminalP2pResponderPool({
      sendSignal: (_connId, type, payload) => {
        if (type === 'p2p_promote_ack') entry.upgradeWaitResolve?.()
        else for (const link of links) void link.handleSignal(type, payload)
      },
      onData: (_connId, data) => {
        if (typeof data !== 'string') { machine.take(data); return }
        if (entry.upgradeDraining.size === 0) return
        entry.upgradeDraining.clear()
        onDrained?.(old.link)
        entry.upgradeWaitResolve?.()
      },
    })
    const signal = (type: string, payload: unknown) => { void responder.handleSignal('viewer', type, payload) }
    const connect = async (upgrade: boolean) => {
      const credential = turn.mint(60_000)
      const link = new TerminalP2pInitiator({
        policy: { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1_500, turn: { urls: [turn.url], ...credential } },
        sendSignal: signal, onData: (data) => viewer.take(data), upgrade,
      })
      links.push(link)
      link.start()
      expect(await link.waitUntilReady(15_000)).toBe(true)
      return { link, credential }
    }
    const entry = {
      ws: { send: (raw: string) => { const frame = JSON.parse(raw); signal(frame.type, frame.payload) } },
      crypto: { wrapOutgoing: (frame: unknown) => frame },
      p2p: null as TerminalP2pInitiator | null, upgradeShadow: null as TerminalP2pInitiator | null,
      p2pStreams: new Set<string>(onDrained ? [STREAM] : []), browserStreams: new Map(), browserOpens: new Map(), upgradeDraining: new Map(),
      upgradeWaitResolve: null as (() => void) | null, upgradeOrphan: null, upgradeAttempts: 0, upgradeDone: true,
    }
    closers.push(async () => { for (const link of links) await link.stop('test_complete', false); await responder.stop() })
    const old = await connect(false)
    const next = await connect(true)
    entry.p2p = old.link
    entry.upgradeShadow = next.link
    const pool = new RemoteRelayPool(
      { accessToken: async () => 'unused' } as never, 'ws://unused',
      { pub: new Uint8Array(), priv: new Uint8Array() } as never, { pin: () => {}, get: () => null } as never,
    ) as unknown as { entries: Map<string, unknown>; promoteShadow: (id: string, entry: unknown, shadow: unknown) => Promise<void> }
    pool.entries.set('machine-1', entry)
    return { responder, viewer, machine, old, next, entry, move: () => pool.promoteShadow('machine-1', entry, next.link) }
  }
  const soon = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 20 })

  it('what the machine printed on the old link as it closed is on the new one, in order and once', async () => {
    const { responder, viewer, old, move } = await twoLinks()
    for (const number of [104, 105]) expect(responder.send('viewer', sealed(number))).toBe(true)
    await soon(() => expect(viewer.numbers).toEqual([104, 105]))
    turn.hold(old.credential.username)
    expect(responder.send('viewer', sealed(106))).toBe(true)
    // Read from the link library's own queue: this fails if an update of it moves the queue.
    const machineSide = responder as unknown as { entries: Map<string, { pc: unknown; channel: { id: number } }> }
    const { pc, channel } = machineSide.entries.get('viewer')!
    expect(unconfirmedMessages(pc, channel.id)).toBe(1)
    await move()
    expect(responder.send('viewer', sealed(107))).toBe(true)
    await soon(() => expect(viewer.numbers).toContain(107))
    expect(viewer.numbers).toEqual([104, 105, 106, 107])
  }, 30_000)

  it('what was typed on the old link as it closed is on the new one, in order and once', async () => {
    const { machine, old, next, move } = await twoLinks()
    for (const number of [1, 2]) expect(old.link.send(sealed(number))).toBe(true)
    await soon(() => expect(machine.numbers).toEqual([1, 2]))
    turn.hold(old.credential.username)
    expect(old.link.send(sealed(3))).toBe(true)
    await move()
    expect(next.link.send(sealed(4))).toBe(true)
    await soon(() => expect(machine.numbers).toContain(4))
    expect(machine.numbers).toEqual([1, 2, 3, 4])
  }, 30_000)

  it('a link that carries everything: sent as it moves, each frame arrives in order and once', async () => {
    const { responder, viewer, machine, old, next, move } = await twoLinks()
    for (let number = 0; number < 40; number++) { responder.send('viewer', sealed(number)); old.link.send(sealed(number)) }
    const moved = move()
    for (let number = 40; number < 80; number++) { responder.send('viewer', sealed(number)); next.link.send(sealed(number)) }
    await moved
    responder.send('viewer', sealed(80))
    next.link.send(sealed(80))
    const all = Array.from({ length: 81 }, (_, number) => number)
    await soon(() => { expect(viewer.numbers).toContain(80); expect(machine.numbers).toContain(80) })
    expect(viewer.numbers).toEqual(all)
    expect(machine.numbers).toEqual(all)
  }, 30_000)

  it('what had arrived but was not confirmed is not typed twice, and what waited behind it is not lost', async () => {
    const { responder, machine, old, next, move } = await twoLinks()
    // The machine gets everything and its confirmations never come back.
    const machineSide = responder as unknown as { entries: Map<string, { pc: { sctpTransport: { sctp: { sendSack: () => Promise<void> } } } }> }
    machineSide.entries.get('viewer')!.pc.sctpTransport.sctp.sendSack = async () => {}
    for (let number = 0; number < 600; number++) old.link.send(sealed(number))
    await soon(() => expect(machine.numbers.length).toBeGreaterThan(0))
    const arrived = machine.seen.came
    await move()
    next.link.send(sealed(600))
    await soon(() => expect(machine.numbers).toContain(600))
    expect(machine.seen.came).toBeGreaterThan(601) // some came twice
    expect(arrived).toBeLessThan(600) // and some had not come yet
    expect(machine.numbers).toEqual(Array.from({ length: 601 }, (_, number) => number))
  }, 30_000)

  it('typed on, still in the hand of the old link when it is moved: goes on the new one', async () => {
    const { machine, old, move } = await twoLinks()
    await move()
    expect(await old.link.sendWithBackpressureRetry(sealed(1))).toBe(true)
    await soon(() => expect(machine.numbers).toEqual([1]))
  }, 30_000)

  /** The old link takes no more, as one does with 2 MiB waiting on it. */
  const fill = (link: TerminalP2pInitiator) => { (link as unknown as { channel: { bufferedAmount: number } }).channel.bufferedAmount = 3 * 1024 * 1024 }

  it('waiting for room on the old link as it is moved: goes on the new one at once, before what is typed after', async () => {
    const { machine, old, next, move } = await twoLinks()
    fill(old.link)
    const waiting = old.link.sendWithBackpressureRetry(sealed(1))
    const moved = move()
    await Promise.resolve()
    next.link.send(sealed(2))
    const from = Date.now()
    expect(await waiting).toBe(true)
    expect(Date.now() - from).toBeLessThan(1_000)
    await moved
    await soon(() => expect(machine.numbers).toEqual([1, 2]))
  }, 30_000)

  it('an agent browser\'s bytes waiting there go nowhere: its stream ended with the old link', async () => {
    const { machine, old, next, move } = await twoLinks()
    fill(old.link)
    const waiting = old.link.sendWithBackpressureRetry(sealed(1), false)
    await move()
    expect(await waiting).toBe(false)
    next.link.send(sealed(2))
    await soon(() => expect(machine.numbers).toEqual([2]))
  }, 30_000)

  it('the machine\'s new link has room left after a move from a full one', async () => {
    const { responder, viewer, old, move } = await twoLinks()
    turn.hold(old.credential.username)
    const screen = Buffer.alloc(16_384, 1) // opened by nobody here: only its room counts
    while (responder.send('viewer', screen)) { /* until the old link is full */ }
    await move()
    for (let n = 0; n < 20; n++) expect(responder.send('viewer', screen), `screen ${n} after the move`).toBe(true)
    responder.send('viewer', sealed(1))
    await soon(() => expect(viewer.numbers).toEqual([1]))
  }, 30_000)

  it('an upload that filled the old link is sent again whole', async () => {
    const { machine, old, move } = await twoLinks()
    turn.hold(old.credential.username)
    const chunk = (number: number) => Buffer.from(sealTerminalBinary(KEY, number,
      { kind: TerminalBinaryKind.input, streamId: STREAM, seq: number, compressed: false, bytes: Buffer.from(String(number).padStart(256 * 1024 - 64, '0')) })!)
    let count = 0
    while (old.link.send(chunk(count))) count++
    expect(count).toBeGreaterThanOrEqual(8)
    await move()
    await vi.waitFor(() => expect(machine.numbers).toHaveLength(count), { timeout: 10_000, interval: 50 })
    expect(machine.numbers).toEqual(Array.from({ length: count }, (_, number) => number))
  }, 30_000)

  it('an upload that fills the old link, with an open terminal: all of it arrives and the new link stays', async () => {
    const chunks = 45 // of 60 KB: a full link and some waiting for room on it
    const chunk = (number: number) => Buffer.from(sealTerminalBinary(KEY, number,
      { kind: TerminalBinaryKind.input, streamId: STREAM, seq: number, compressed: false, bytes: Buffer.from(String(number).padStart(60_000, '0')) })!)
    let waiting: Array<Promise<boolean>> = []
    const { machine, next, entry, move } = await twoLinks((link) => {
      turn.hold('user-1') // the old link's credential
      waiting = Array.from({ length: chunks }, (_, number) => link.sendWithBackpressureRetry(chunk(number)))
    })
    await move()
    expect(await Promise.all(waiting)).toEqual(Array(chunks).fill(true))
    expect(entry.p2p).toBe(next.link)
    expect(next.link.isReady).toBe(true)
    await vi.waitFor(() => expect(machine.numbers).toHaveLength(chunks), { timeout: 10_000, interval: 50 })
    expect(machine.numbers).toEqual(Array.from({ length: chunks }, (_, number) => number))
  }, 30_000)

  it('an agent browser\'s bytes are not sent again: its stream ended with the old link', async () => {
    const { responder, viewer, machine, old, next, move } = await twoLinks()
    turn.hold(old.credential.username)
    responder.send('viewer', sealed(1), false)
    old.link.send(sealed(1), false)
    await move()
    responder.send('viewer', sealed(2))
    next.link.send(sealed(2))
    await soon(() => expect([viewer.numbers, machine.numbers]).toEqual([[2], [2]]))
  }, 30_000)

  it('a session that ended takes its frames with it: a new one\'s keys open none of them', async () => {
    const { responder, viewer, old, move } = await twoLinks()
    turn.hold(old.credential.username)
    responder.send('viewer', sealed(1))
    responder.forgetSent('viewer')
    await move()
    responder.send('viewer', sealed(2))
    await soon(() => expect(viewer.numbers).toEqual([2]))
    expect(viewer.seen.came).toBe(1)
  }, 30_000)

  it('past the replay window\'s edge: never typed twice, whatever arrives late', () => {
    const count = 5_000 // more than the window (4,096) and than a link holds
    const sent = new SentFrames('words')
    for (let number = 1; number <= count; number++) sent.add(sealed(number), true, number)
    const { frames, leftOut } = sent.take(count)
    expect([frames.length, leftOut]).toEqual([SENT_FRAMES_MAX, count - SENT_FRAMES_MAX])
    const all = opened()
    for (let number = 1; number <= count; number++) all.take(sealed(number))
    for (const frame of frames) all.take(frame)
    expect(all.numbers).toEqual(Array.from({ length: count }, (_, at) => at + 1))
    // The old link's own copies come after the new link's: those it had not held come once or never, none twice.
    const late = opened()
    for (const frame of frames) late.take(frame)
    for (let number = 1; number <= count; number++) late.take(sealed(number))
    expect(new Set(late.numbers).size).toBe(late.numbers.length)
    expect(late.numbers).not.toContain(1)
  })
})
