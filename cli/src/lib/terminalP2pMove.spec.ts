import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { FakeTurn } from '../testing/fakeTurn.js'
import { ReplayWindow } from './e2ee/replayWindow.js'
import { RemoteRelayPool } from './remoteRelay.js'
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

  /** Each side's frames as its seal lets them through: a number is opened once (ReplayWindow), whichever link it came on. */
  function opened() {
    const window = new ReplayWindow()
    const numbers: number[] = []
    return { numbers, take: (data: string | Buffer) => {
      const number = Number(data.toString())
      if (!window.allows(number)) return
      window.commit(number)
      numbers.push(number)
    } }
  }

  async function twoLinks() {
    const viewer = opened()
    const machine = opened()
    const links: TerminalP2pInitiator[] = []
    const responder = new TerminalP2pResponderPool({
      sendSignal: (_connId, type, payload) => {
        if (type === 'p2p_promote_ack') entry.upgradeWaitResolve?.()
        else for (const link of links) void link.handleSignal(type, payload)
      },
      onData: (_connId, data) => machine.take(data),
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
      p2pStreams: new Set<string>(), browserStreams: new Map(), browserOpens: new Map(), upgradeDraining: new Map(),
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
    return { responder, viewer, machine, old, next, move: () => pool.promoteShadow('machine-1', entry, next.link) }
  }
  const soon = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 20 })

  it('what the machine printed on the old link as it closed is on the new one, in order and once', async () => {
    const { responder, viewer, old, move } = await twoLinks()
    for (const number of [104, 105]) expect(responder.send('viewer', String(number))).toBe(true)
    await soon(() => expect(viewer.numbers).toEqual([104, 105]))
    turn.hold(old.credential.username)
    expect(responder.send('viewer', '106')).toBe(true)
    await move()
    expect(responder.send('viewer', '107')).toBe(true)
    await soon(() => expect(viewer.numbers).toContain(107))
    expect(viewer.numbers).toEqual([104, 105, 106, 107])
  }, 30_000)

  it('what was typed on the old link as it closed is on the new one, in order and once', async () => {
    const { machine, old, next, move } = await twoLinks()
    for (const number of [1, 2]) expect(old.link.send(String(number))).toBe(true)
    await soon(() => expect(machine.numbers).toEqual([1, 2]))
    turn.hold(old.credential.username)
    expect(old.link.send('3')).toBe(true)
    await move()
    expect(next.link.send('4')).toBe(true)
    await soon(() => expect(machine.numbers).toContain(4))
    expect(machine.numbers).toEqual([1, 2, 3, 4])
  }, 30_000)

  it('a link that carries everything: sent as it moves, each frame arrives in order and once', async () => {
    const { responder, viewer, machine, old, next, move } = await twoLinks()
    for (let number = 0; number < 40; number++) { responder.send('viewer', String(number)); old.link.send(String(number)) }
    const moved = move()
    for (let number = 40; number < 80; number++) { responder.send('viewer', String(number)); next.link.send(String(number)) }
    await moved
    responder.send('viewer', '80')
    next.link.send('80')
    const all = Array.from({ length: 81 }, (_, number) => number)
    await soon(() => { expect(viewer.numbers).toContain(80); expect(machine.numbers).toContain(80) })
    expect(viewer.numbers).toEqual(all)
    expect(machine.numbers).toEqual(all)
  }, 30_000)
})
