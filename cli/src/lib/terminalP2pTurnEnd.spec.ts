import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { FakeTurn } from '../testing/fakeTurn.js'
import { LINK_PROBE_ASK_MS, LINK_PROBE_WAIT_MS } from './linkProbe.js'
import { TerminalP2pInitiator, TerminalP2pResponderPool } from './terminalP2p.js'

// #6191, with real peers and a TURN server of our own whose credentials end as the real service's do.
describe('a peer link through TURN, at its credential\'s end', () => {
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

  async function link(lifeMs: number) {
    const credential = turn.mint(lifeMs)
    const seen = { responder: [] as string[], initiator: [] as string[], quiet: [] as number[], unavailable: [] as string[], probes: 0 }
    let initiator!: TerminalP2pInitiator
    const responder = new TerminalP2pResponderPool({
      sendSignal: (_connId, type, payload) => { void initiator.handleSignal(type, payload) },
      onData: (_connId, data) => { seen.responder.push(data.toString()) },
    })
    initiator = new TerminalP2pInitiator({
      policy: { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1_500, turn: { urls: [turn.url], ...credential } },
      sendSignal: (type, payload) => { void responder.handleSignal('viewer', type, payload) },
      onData: (data) => { seen.initiator.push(data.toString()) },
      onProbe: () => { seen.probes++ },
      onQuiet: () => { seen.quiet.push(Date.now()) },
      onUnavailable: (reason) => { seen.unavailable.push(reason) },
    })
    closers.push(async () => { await initiator.stop('test_complete', false); await responder.stop() })
    initiator.start()
    expect(await initiator.waitUntilReady(15_000)).toBe(true)
    return { initiator, responder, seen, credential }
  }

  it('goes through the server, both ends on an allocation, and carries data both ways', async () => {
    const { initiator, responder, seen } = await link(60_000)
    expect(initiator.transport).toBe('relay')
    expect(responder.transport('viewer')).toBe('relay')
    expect(turn.liveAllocations).toBe(2)
    const carried = turn.relayedBytes
    expect(initiator.send('typed')).toBe(true)
    expect(responder.send('viewer', 'printed')).toBe(true)
    await vi.waitFor(() => expect([seen.responder, seen.initiator]).toEqual([['typed'], ['printed']]), { timeout: 5_000, interval: 20 })
    expect(turn.relayedBytes).toBeGreaterThan(carried)
  }, 30_000)

  it('is known quiet 8 s after a key that got nothing back, where ICE alone has not noticed yet', async () => {
    const { initiator, seen, credential } = await link(60_000)
    initiator.watch(true)
    // Alive: a key the far terminal shows nothing for is asked after, and the link answers.
    initiator.asked()
    await vi.waitFor(() => expect(seen.probes).toBe(1), { timeout: LINK_PROBE_ASK_MS + 1_000, interval: 50 })
    await new Promise(resolve => setTimeout(resolve, 500))
    turn.end(credential.username)
    expect(turn.liveAllocations).toBe(0)
    const typed = Date.now()
    initiator.asked()
    await vi.waitFor(() => expect(seen.quiet).toHaveLength(1), { timeout: LINK_PROBE_ASK_MS + LINK_PROBE_WAIT_MS + 1_000, interval: 50 })
    expect(seen.quiet[0]! - typed).toBeLessThanOrEqual(LINK_PROBE_ASK_MS + LINK_PROBE_WAIT_MS + 200)
    // The link's own failure had not been said: until #6191 this was all that told, about 30 s later.
    expect(seen.unavailable).toEqual([])
  }, 40_000)
})
