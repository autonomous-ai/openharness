import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalBinaryKind } from './terminalBinary.js'
import { RemoteRelayPool } from './remoteRelay.js'
import { TerminalP2pInitiator, type TerminalP2pPolicy } from './terminalP2p.js'
import { HourlyCounts } from './hourlyCounts.js'
import { REPLY_COUNTS, ReplyRoutes } from './replyRoutes.js'

// #6191: another computer's terminal said Restoring for 30 s each time its TURN credential ended. The viewing
// computer read the policy once, in the answer to its select, and gathered with that credential at every retry and
// upgrade for as long as the socket lived; a link through TURN simply died at the credential's end.

const START = Date.parse('2026-12-25T03:00:00Z')
const HOUR = 60 * 60_000
const turn = (credential: string) => ({ urls: ['turn:turn.example:3478?transport=udp'], username: 'the-user-name', credential })
/** The backend's policy as it arrives: `expiresInMs` is how long from now. */
const wire = (credential: string, expiresInMs?: number) => ({
  enabled: true, protocolVersion: 1, stunUrls: ['stun:stun.example:3478'], openWaitMs: 1_500,
  turn: { ...turn(credential), ...(expiresInMs === undefined ? {} : { expiresInMs }) },
})

function fakeP2p(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    sessionId: 'live-session', isReady: true, transport: 'relay',
    send: vi.fn(() => true), sendWithBackpressureRetry: vi.fn(async () => true), stop: vi.fn(async () => {}),
    watch: vi.fn(), asked: vi.fn(), moveTo: vi.fn(() => ({ again: 0, leftOut: 0 })), waitUntilReady: vi.fn(async () => true),
    ...overrides,
  }
}

function fakeEntry(overrides: Partial<Record<string, unknown>> = {}) {
  const sent: Array<Record<string, unknown>> = []
  return {
    sent,
    ws: { send: vi.fn((raw: string) => { sent.push(JSON.parse(raw)) }), ping: vi.fn() },
    crypto: { wrapOutgoing: (frame: unknown) => frame, encryptTerminal: () => new Uint8Array([1, 2, 3]) },
    sink: { sendFrame: vi.fn(() => true), sendBinary: vi.fn(() => true) },
    onClosed: null, lingerTimer: null, heartbeat: null,
    p2p: null as ReturnType<typeof fakeP2p> | null,
    p2pPolicy: null as TerminalP2pPolicy | null,
    policyAsk: null, policyRefused: false, renewTimer: null, relayHeardAt: 0, browserInputAt: 0,
    p2pPendingOpens: new Set<string>(), p2pStreams: new Set<string>(), streams: new Set<string>(),
    p2pMigrating: new Map<string, number>(), p2pFloor: new Map<string, number>(), p2pJsonFloor: new Map<string, number>(),
    p2pConfirmedAt: new Map<string, number>(), lateNoted: new Set<string>(),
    p2pRetryTimestamps: [] as number[], p2pRetryTimer: null,
    upgradeAttempts: 0, upgradeTimer: null, upgradeShadow: null as ReturnType<typeof fakeP2p> | null,
    upgradeDraining: new Map<string, number>(), upgradeWaitResolve: null as (() => void) | null, upgradeOrphan: null, upgradeDone: false,
    browserStreams: new Map<string, unknown>(), browserOpens: new Map<string, unknown>(),
    replies: new ReplyRoutes(new HourlyCounts('[relay] replies hour', REPLY_COUNTS, Date.now), Date.now),
    ...overrides,
  }
}
type Entry = ReturnType<typeof fakeEntry>

interface Pool {
  entries: Map<string, Entry>
  takePolicy: (entry: Entry, raw: unknown) => void
  policyAnswered: (machineId: string, entry: Entry, frame: { type: string; payload?: unknown }) => boolean
  scheduleP2pRetry: (machineId: string, entry: Entry) => void
  startP2p: (machineId: string, entry: Entry) => void
  scheduleRenewal: (machineId: string, entry: Entry) => void
  quietLink: (machineId: string, entry: Entry, p2p: unknown, probedAt: number) => void
  watchLink: (entry: Entry) => void
  sessionFor: (machineId: string, entry: Entry) => { send: (frame: unknown) => Promise<void>; sendBinary: (frame: unknown) => Promise<void> }
  promoteShadow: (machineId: string, entry: Entry, shadow: unknown, reason: 'direct' | 'renew') => Promise<void>
}

describe('RemoteRelayPool keeps a good TURN credential (#6191)', () => {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never, 'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never, { pin: () => {}, get: () => null } as never,
  ) as unknown as Pool
  const M = 'machine-1'
  let log: ReturnType<typeof vi.spyOn>
  let built: Array<{ policy: TerminalP2pPolicy; upgrade?: boolean; relayOnly?: boolean; onUnavailable: (reason: string) => void }>
  let start: ReturnType<typeof vi.spyOn>
  const asks = (entry: Entry): number => entry.sent.filter((frame) => frame.type === 'p2p_policy').length
  const answer = (entry: Entry, p2p: unknown): boolean => pool.policyAnswered(M, entry, { type: 'p2p_policy', payload: { machineId: M, p2p } })

  beforeEach(() => {
    vi.useFakeTimers({ now: START })
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    built = []
    // What each negotiation was given to gather with, without a real peer connection.
    start = vi.spyOn(TerminalP2pInitiator.prototype, 'start').mockImplementation(function (this: TerminalP2pInitiator) {
      built.push((this as unknown as { deps: (typeof built)[number] }).deps)
    })
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })
  afterEach(() => { pool.entries.clear(); vi.restoreAllMocks(); vi.useRealTimers() })

  function entryWith(policy: unknown, overrides: Partial<Record<string, unknown>> = {}): Entry {
    const entry = fakeEntry(overrides)
    pool.takePolicy(entry, policy)
    pool.entries.set(M, entry)
    return entry
  }

  describe('at a retry', () => {
    it('asks for the policy first and gathers with the answer, one ask a retry', async () => {
      const entry = entryWith(wire('first', 30 * 60_000))
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(entry.sent).toEqual([{ type: 'p2p_policy' }])
      expect(built).toEqual([]) // not before the answer
      expect(answer(entry, wire('second', 2 * HOUR))).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(built.map((deps) => deps.policy.turn?.credential)).toEqual(['second'])
      // The offer carries the credential to the other computer as before: nothing but its three fields.
      expect(built[0]!.policy.turn).toEqual(turn('second'))
      expect(asks(entry)).toBe(1)
    })

    it('goes on with what it has when no answer comes in 3 s', async () => {
      const entry = entryWith(wire('first', 30 * 60_000))
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(5_000 + 2_999)
      expect(built).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(built.map((deps) => deps.policy.turn?.credential)).toEqual(['first'])
    })

    it('an older server refuses the ask at once: as before, and it is not asked again on that socket', async () => {
      const entry = entryWith(wire('first')) // an older server says no life either
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pool.policyAnswered(M, entry, { type: 'p2p_transport_error', payload: { code: 'P2P_TYPE_REJECTED' } })).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(built.map((deps) => deps.policy.turn?.credential)).toEqual(['first'])
      entry.p2p = null
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(built).toHaveLength(2)
      expect(asks(entry)).toBe(1)
    })

    it('a refusal nobody asked for is not this pool\'s to take', () => {
      const entry = entryWith(wire('first', HOUR))
      expect(pool.policyAnswered(M, entry, { type: 'p2p_transport_error', payload: { code: 'P2P_TYPE_REJECTED' } })).toBe(false)
      expect(entry.policyRefused).toBe(false)
    })

    it('never gathers with a credential it knows has ended: direct only, not a refused allocation', async () => {
      const entry = entryWith(wire('first', 10 * 60_000))
      vi.setSystemTime(START + 10 * 60_000)
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(5_000 + 3_000) // no answer
      expect(built).toHaveLength(1)
      expect(built[0]!.policy.turn).toBeUndefined()
      expect(built[0]!.policy.stunUrls).toEqual(['stun:stun.example:3478'])
      expect(built[0]!.relayOnly).toBe(false)
    })

    it('a credential whose life the server did not say is used as before', async () => {
      const entry = entryWith(wire('first'))
      vi.setSystemTime(START + 5 * HOUR)
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(5_000 + 3_000)
      expect(built.map((deps) => deps.policy.turn?.credential)).toEqual(['first'])
    })

    it('an answer for another machine, or one that is no policy, changes nothing', () => {
      const entry = entryWith(wire('first', HOUR))
      expect(pool.policyAnswered(M, entry, { type: 'p2p_policy', payload: { machineId: 'machine-2', p2p: wire('other', HOUR) } })).toBe(true)
      expect(entry.p2pPolicy!.turn!.credential).toBe('first')
    })
  })

  describe('before a credential ends', () => {
    /** A live link through TURN, negotiated with a credential handed out now with `expiresInMs` left. */
    const live = (expiresInMs: number, link: Partial<Record<string, unknown>> = {}): Entry => {
      const entry = entryWith(wire('first', expiresInMs))
      entry.p2p = fakeP2p({ turnLife: entry.p2pPolicy!.turnLife, ...link })
      pool.scheduleRenewal(M, entry)
      return entry
    }

    it('asks once, a margin before the end, and moves the live link onto the new credential', async () => {
      const entry = live(2 * HOUR)
      // The margin is a fifth of the life it was handed with, at most 10 minutes.
      await vi.advanceTimersByTimeAsync(110 * 60_000 - 1)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(asks(entry)).toBe(1)
      answer(entry, wire('second', 2 * HOUR))
      await vi.advanceTimersByTimeAsync(0)
      // A second link beside the live one, as the TURN-to-direct trial builds it, with the new credential.
      expect(built).toHaveLength(1)
      expect(built[0]).toMatchObject({ upgrade: true, policy: { turn: turn('second') } })
      expect(entry.upgradeShadow).not.toBeNull()
      expect(entry.p2p!.stop).not.toHaveBeenCalled()
    })

    it.each([
      ['2 hours', 2 * HOUR, 10 * 60_000],
      ['30 minutes', 30 * 60_000, 6 * 60_000],
      ['4 minutes', 4 * 60_000, 60_000],
    ])('a life of %s is renewed %d ms before its end at the earliest', async (_name, life, margin) => {
      const entry = live(life)
      await vi.advanceTimersByTimeAsync(life - margin - 1)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(asks(entry)).toBe(1)
    })

    it('computers that share the one credential spread their asks over half the margin', async () => {
      vi.mocked(Math.random).mockReturnValue(0.999)
      const entry = live(2 * HOUR)
      await vi.advanceTimersByTimeAsync(110 * 60_000 + 4 * 60_000)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asks(entry)).toBe(1)
    })

    it('the same credential still: no move, asked again a minute later, until the end', async () => {
      const entry = live(30 * 60_000)
      await vi.advanceTimersByTimeAsync(24 * 60_000)
      answer(entry, wire('first', 6 * 60_000))
      await vi.advanceTimersByTimeAsync(0)
      expect(built).toEqual([])
      await vi.advanceTimersByTimeAsync(59_999)
      expect(asks(entry)).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(asks(entry)).toBe(2)
      answer(entry, wire('second', 2 * HOUR))
      await vi.advanceTimersByTimeAsync(0)
      expect(built.map((deps) => deps.policy.turn?.credential)).toEqual(['second'])
      // Past the end nothing more is asked for this link: the quiet-link check and the retry take over.
      await vi.advanceTimersByTimeAsync(3 * HOUR)
      expect(asks(entry)).toBeLessThanOrEqual(3)
    })

    it.each(['P2P_TYPE_REJECTED', 'P2P_SIGNAL_REJECTED'])('a server that answers the ask %s leaves the live link as it is', async (code) => {
      const entry = live(2 * HOUR)
      entry.p2pStreams.add('stream-1')
      const p2p = entry.p2p!
      await vi.advanceTimersByTimeAsync(110 * 60_000)
      expect(asks(entry)).toBe(1)
      expect(pool.policyAnswered(M, entry, { type: 'p2p_transport_error', payload: { code } })).toBe(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(entry.p2p).toBe(p2p)
      expect(p2p.stop).not.toHaveBeenCalled()
      expect(entry.p2pStreams.has('stream-1')).toBe(true)
      expect(entry.upgradeShadow).toBeNull()
    })

    it('a link that is direct needs no credential: nothing is asked', async () => {
      const entry = live(30 * 60_000, { transport: 'direct' })
      await vi.advanceTimersByTimeAsync(2 * HOUR)
      expect(asks(entry)).toBe(0)
    })

    it('waits, inside its margin, while a hand is on an agent browser on that link', async () => {
      const entry = live(30 * 60_000)
      entry.browserStreams.set('browser-1', entry.p2p)
      await vi.advanceTimersByTimeAsync(24 * 60_000 - 10_000)
      entry.browserInputAt = Date.now() // a key, 10 s before the renewal is due
      await vi.advanceTimersByTimeAsync(10_000)
      expect(asks(entry)).toBe(0)
      // 30 s after the last key it goes.
      await vi.advanceTimersByTimeAsync(19_999)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(5_001)
      expect(asks(entry)).toBe(1)
    })

    it('a hand that never leaves does not keep it past the last moment a move still fits', async () => {
      const entry = live(30 * 60_000)
      entry.browserStreams.set('browser-1', entry.p2p)
      const typing = setInterval(() => { entry.browserInputAt = Date.now() }, 1_000)
      await vi.advanceTimersByTimeAsync(30 * 60_000 - 45_000 - 5_001)
      expect(asks(entry)).toBe(0)
      await vi.advanceTimersByTimeAsync(5_001)
      clearInterval(typing)
      expect(asks(entry)).toBe(1)
    })

    it('a credential that ended while the computer slept is known as ended', async () => {
      const entry = live(30 * 60_000)
      vi.setSystemTime(START + 3 * HOUR) // the lid was closed; Node's clocks kept counting
      entry.p2p = null
      pool.scheduleP2pRetry(M, entry)
      await vi.advanceTimersByTimeAsync(5_000 + 3_000)
      expect(built.at(-1)!.policy.turn).toBeUndefined()
    })

    it('a renewal that comes due after the end (the computer slept) tries nothing: the link is gone by then', async () => {
      const entry = live(30 * 60_000)
      vi.setSystemTime(START + 3 * HOUR)
      await vi.advanceTimersByTimeAsync(24 * 60_000)
      expect(asks(entry)).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    })

    describe('the cutover', () => {
      const life = (from: number, ms: number) => ({ handedAt: from, endsAt: from + ms })
      async function cutOver(shadowLink: Partial<Record<string, unknown>>, ack = true) {
        const entry = live(30 * 60_000)
        const old = entry.p2p!
        entry.p2pStreams.add('stream-1')
        entry.browserStreams.set('browser-1', old)
        await vi.advanceTimersByTimeAsync(24 * 60_000)
        const shadow = fakeP2p({ sessionId: 'new-session', turnLife: life(Date.now(), 2 * HOUR), ...shadowLink })
        entry.upgradeShadow = shadow
        const done = pool.promoteShadow(M, entry, shadow, 'renew')
        // The drain over the old link: the keyframe back is the proof (the relay's binary handler resolves this).
        expect(entry.sent.filter((frame) => frame.type === 'terminal_resync')).toEqual([])
        expect(old.send).toHaveBeenCalledTimes(1)
        expect(entry.p2p).toBe(old)
        entry.upgradeWaitResolve!()
        await vi.advanceTimersByTimeAsync(0)
        expect(entry.p2p).toBe(shadow)
        if (ack) entry.upgradeWaitResolve!()
        else await vi.advanceTimersByTimeAsync(5_000)
        await done
        return { entry, old, shadow }
      }

      it('takes a second link through TURN, drains the terminals first, and arms the next renewal', async () => {
        const { entry, old, shadow } = await cutOver({})
        expect(old.stop).toHaveBeenCalledWith('renewed', false)
        expect(entry.sent).toContainEqual({ type: 'p2p_promote', payload: { sessionId: 'new-session', protocolVersion: 1 } })
        // The terminal stays on the peer link through it; the old link is no longer asked, the new one is.
        expect(entry.p2pStreams.has('stream-1')).toBe(true)
        expect(old.watch).toHaveBeenLastCalledWith(false)
        expect(shadow.watch).toHaveBeenLastCalledWith(true)
        // An agent browser's stream cannot be drained: it ends at the swap and its view opens it again.
        expect(entry.sink.sendFrame).toHaveBeenCalledWith({ type: 'agent_browser_close', payload: { streamId: 'browser-1', reason: 'route' } })
        // Still through TURN: the trials for a direct pair keep their count, and this credential is renewed in its turn.
        expect(entry.upgradeDone).toBe(false)
        expect(entry.renewTimer).not.toBeNull()
        const before = asks(entry)
        await vi.advanceTimersByTimeAsync(2 * HOUR - 10 * 60_000 - 1)
        expect(asks(entry)).toBe(before)
        await vi.advanceTimersByTimeAsync(1)
        expect(asks(entry)).toBe(before + 1)
        expect(log).toHaveBeenCalledWith(expect.stringContaining('[p2p-renew] moved · machine=machine- via=turn'))
      })

      it('landing on a direct pair ends both the renewals and the trials', async () => {
        const { entry } = await cutOver({ transport: 'direct' })
        expect(entry.upgradeDone).toBe(true)
        expect(entry.renewTimer).toBeNull()
        expect(log).toHaveBeenCalledWith(expect.stringContaining('[p2p-renew] moved · machine=machine- via=direct'))
      })

      it('with no ack the old link is kept, one at a time: the one kept before it goes', async () => {
        const earlier = fakeP2p({ sessionId: 'earlier' })
        const entry0 = { upgradeOrphan: earlier }
        const entry = live(30 * 60_000)
        Object.assign(entry, entry0)
        const old = entry.p2p!
        const shadow = fakeP2p({ sessionId: 'new-session', turnLife: life(Date.now(), 2 * HOUR) })
        entry.upgradeShadow = shadow
        const done = pool.promoteShadow(M, entry, shadow, 'renew')
        await vi.advanceTimersByTimeAsync(5_000)
        await done
        expect(entry.p2p).toBe(shadow)
        expect(old.stop).not.toHaveBeenCalled()
        expect(entry.upgradeOrphan).toBe(old)
        expect(earlier.stop).toHaveBeenCalledWith('orphan_replaced', false)
      })

      it('the old link kept without an ack fails at its credential\'s end: the live one stays', async () => {
        const entry = entryWith(wire('first', HOUR))
        pool.startP2p(M, entry)
        // Moved since: the link startP2p made is the orphan, another one is live.
        const shadow = fakeP2p({ sessionId: 'new-session' })
        Object.assign(entry, { upgradeOrphan: entry.p2p, p2p: shadow })
        entry.p2pStreams.add('stream-1')
        built[0]!.onUnavailable('peer_failed')
        expect(entry.p2p).toBe(shadow)
        expect(shadow.stop).not.toHaveBeenCalled()
        expect(entry.p2pStreams.has('stream-1')).toBe(true)
        expect(entry.p2pRetryTimer).toBeNull()
      })

      it('the live link failing is a fall to the relay, as before', () => {
        const entry = entryWith(wire('first', HOUR))
        pool.startP2p(M, entry)
        entry.p2pStreams.add('stream-1')
        built[0]!.onUnavailable('peer_failed')
        expect(entry.p2p).toBeNull()
        expect(entry.p2pStreams.size).toBe(0)
        expect(entry.p2pRetryTimer).not.toBeNull()
      })

      it('a drain that does not come back leaves the live link as it was, and is tried again a minute later', async () => {
        const entry = live(30 * 60_000)
        const old = entry.p2p!
        entry.p2pStreams.add('stream-1')
        await vi.advanceTimersByTimeAsync(24 * 60_000)
        answer(entry, wire('second', 2 * HOUR))
        const shadow = fakeP2p({ sessionId: 'new-session' })
        entry.upgradeShadow = shadow
        const done = pool.promoteShadow(M, entry, shadow, 'renew')
        await vi.advanceTimersByTimeAsync(5_000)
        await done
        expect(entry.p2p).toBe(old)
        expect(shadow.stop).toHaveBeenCalledWith('upgrade_drain_timeout', true)
        const before = built.length
        await vi.advanceTimersByTimeAsync(60_000)
        // The newer credential is in hand already: a second link is built with it, with no second ask.
        expect(built.length).toBe(before + 1)
        expect(built.at(-1)).toMatchObject({ upgrade: true, policy: { turn: turn('second') } })
        expect(asks(entry)).toBe(1)
      })
    })

    it('logs no credential and no user name', async () => {
      const entry = live(30 * 60_000)
      await vi.advanceTimersByTimeAsync(24 * 60_000)
      answer(entry, wire('second-secret', 2 * HOUR))
      await vi.advanceTimersByTimeAsync(0)
      const said = JSON.stringify(log.mock.calls)
      expect(said).toContain('[p2p-renew]')
      expect(said).not.toContain('second-secret')
      expect(said).not.toContain('first')
      expect(said).not.toContain('the-user-name')
    })
  })

  describe('a quiet link', () => {
    it('is back on the relay at once when the relay itself was heard since the probe', () => {
      const p2p = fakeP2p()
      const entry = entryWith(wire('first', HOUR), { p2p, p2pStreams: new Set(['stream-1']), streams: new Set(['stream-1']) })
      entry.relayHeardAt = START + 100
      pool.quietLink(M, entry, p2p, START)
      expect(entry.p2p).toBeNull()
      expect(entry.sink.sendFrame).toHaveBeenCalledWith({ type: 'terminal_link_mode', payload: { streamId: 'stream-1', mode: 'relay' } })
      expect(entry.sent).toContainEqual({ type: 'terminal_resync', payload: { streamId: 'stream-1' } })
      expect(p2p.stop).toHaveBeenCalledWith('quiet_link')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=quiet_link'))
      expect(entry.p2pRetryTimer).not.toBeNull()
    })

    it('moves nothing when the relay was not heard either: that is the network', () => {
      const p2p = fakeP2p()
      const entry = entryWith(wire('first', HOUR), { p2p, p2pStreams: new Set(['stream-1']) })
      entry.relayHeardAt = START - 1
      pool.quietLink(M, entry, p2p, START)
      expect(entry.p2p).toBe(p2p)
      expect(p2p.stop).not.toHaveBeenCalled()
      expect(entry.p2pStreams.has('stream-1')).toBe(true)
    })

    it('a verdict on a link that is no longer the live one is dropped', () => {
      const entry = entryWith(wire('first', HOUR), { p2p: fakeP2p() })
      entry.relayHeardAt = START + 100
      pool.quietLink(M, entry, fakeP2p(), START)
      expect(entry.p2p).not.toBeNull()
    })

    it('is told of what is typed or asked on it, not of the window\'s own heartbeat', async () => {
      const p2p = fakeP2p()
      const entry = entryWith(wire('first', HOUR), { p2p, p2pStreams: new Set(['stream-1']) })
      const session = pool.sessionFor(M, entry)
      await session.send({ type: 'terminal_alive', payload: { streamId: 'stream-1' } })
      await session.send({ type: 'terminal_ack', payload: { streamId: 'stream-1', lastSeq: 4 } })
      expect(p2p.send).toHaveBeenCalledTimes(2)
      expect(p2p.asked).not.toHaveBeenCalled()
      await session.sendBinary({ kind: TerminalBinaryKind.input, streamId: 'stream-1', seq: 0, compressed: false, bytes: new Uint8Array([97]) })
      expect(p2p.asked).toHaveBeenCalledTimes(1)
      await session.send({ type: 'terminal_resync', payload: { streamId: 'stream-1' } })
      expect(p2p.asked).toHaveBeenCalledTimes(2)
      // A terminal on the relay says nothing of the peer link.
      await session.sendBinary({ kind: TerminalBinaryKind.input, streamId: 'stream-2', seq: 0, compressed: false, bytes: new Uint8Array([97]) })
      expect(p2p.asked).toHaveBeenCalledTimes(2)
    })

    it('is asked only while a terminal is open on it', () => {
      const p2p = fakeP2p()
      const entry = entryWith(wire('first', HOUR), { p2p })
      pool.watchLink(entry)
      expect(p2p.watch).toHaveBeenLastCalledWith(false)
      entry.p2pStreams.add('stream-1')
      pool.watchLink(entry)
      expect(p2p.watch).toHaveBeenLastCalledWith(true)
    })
  })
})
