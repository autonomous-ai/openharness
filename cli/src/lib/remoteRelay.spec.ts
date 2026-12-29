import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import { env } from '../config/env.js'
import { RemoteRelayPool } from './remoteRelay.js'
import { TerminalP2pInitiator } from './terminalP2p.js'
import { b64e, newIdentity } from './e2ee/core.js'
import { RelayConnectError } from './relayFrames.js'
import { E2eeManager } from './e2ee/manager.js'
import { MachinePeerStore } from './e2ee/machinePeers.js'
import { E2eeStore } from './e2ee/store.js'
import { StateFileUnreadable } from './secureState.js'
import { TerminalBinaryKind } from './terminalBinary.js'
import { HourlyCounts } from './hourlyCounts.js'
import { REPLY_COUNTS, ReplyRoutes } from './replyRoutes.js'

/** Minimal fake of the private `Entry` shape `noteTerminalResponse`/`demoteP2p` operate on — exercised
 *  directly (bypassing the class's `private` marker, the lightest way to unit-test this without a real
 *  WebRTC negotiation or a live relay socket) since the reporting logic under test is pure bookkeeping
 *  derived from `p2pStreams`/`p2pPendingOpens`, not anything that needs a real transport underneath it. */
function fakeEntry(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    ws: { send: vi.fn() },
    crypto: { wrapOutgoing: (frame: unknown) => frame, encryptTerminal: () => new Uint8Array([1, 2, 3]) },
    sink: { sendFrame: vi.fn(() => true), sendBinary: vi.fn(() => true) },
    onClosed: null,
    lingerTimer: null,
    heartbeat: null,
    p2p: null,
    p2pPolicy: null,
    p2pPendingOpens: new Set<string>(),
    p2pStreams: new Set<string>(),
    streams: new Set<string>(),
    p2pMigrating: new Map<string, number>(),
    p2pFloor: new Map<string, number>(),
    p2pJsonFloor: new Map<string, number>(),
    p2pConfirmedAt: new Map<string, number>(),
    lateNoted: new Set<string>(),
    p2pRetryTimestamps: [] as number[],
    p2pRetryTimer: null,
    upgradeAttempts: 0,
    upgradeTimer: null,
    upgradeShadow: null,
    upgradeDraining: new Map<string, number>(),
    upgradeWaitResolve: null as (() => void) | null,
    upgradeOrphan: null,
    upgradeDone: false,
    browserStreams: new Map<string, unknown>(),
    browserOpens: new Map<string, unknown>(),
    replies: new ReplyRoutes(new HourlyCounts('[relay] replies hour', REPLY_COUNTS, Date.now), Date.now),
    ...overrides,
  }
}

describe('RemoteRelayPool reports terminal_link_mode to the local sink', () => {
  // Constructor args are never touched by the private methods under test — only entry-level state is.
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    noteTerminalResponse: (entry: ReturnType<typeof fakeEntry>, frame: Record<string, unknown>, transport: 'p2p' | 'relay') => void
    demoteP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>, reason: string) => void
  }

  it('a terminal_ready confirmed on p2p reports mode:p2p, matching p2pStreams', () => {
    const entry = fakeEntry({ p2pPendingOpens: new Set(['req-1']) })
    pool.noteTerminalResponse(entry, { type: 'terminal_ready', payload: { requestId: 'req-1', streamId: 'stream-1' } }, 'p2p')

    expect(entry.p2pStreams.has('stream-1')).toBe(true)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-1', mode: 'p2p' },
    })
  })

  it.each([
    ['relay', 'turn'],
    ['direct', 'p2p'],
    [null, 'p2p'],
  ])('a p2p terminal_ready whose ICE pair is %s reports mode:%s', (transport, expected) => {
    // The data channel is up either way; what differs is which candidate pair ICE nominated. A relay
    // pair means every byte is going through Cloudflare TURN, which is the state that costs money —
    // and the one the badge could not tell apart before. A null pair keeps the pre-TURN optimism.
    const entry = fakeEntry({ p2pPendingOpens: new Set(['req-turn']), p2p: { transport, watch: vi.fn(), asked: vi.fn() } })
    pool.noteTerminalResponse(entry, { type: 'terminal_ready', payload: { requestId: 'req-turn', streamId: 'stream-turn' } }, 'p2p')

    expect(entry.p2pStreams.has('stream-turn')).toBe(true)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-turn', mode: expected },
    })
  })

  it('a stream with no data channel stays mode:relay however the ICE pair reads', () => {
    // Guards the additive rename: 'relay' must keep meaning "on the backend WebSocket" so an older
    // Desktop build can never read a TURN session as a WS one.
    const entry = fakeEntry({ p2pPendingOpens: new Set(['req-ws']), p2p: { transport: 'relay', watch: vi.fn(), asked: vi.fn() } })
    pool.noteTerminalResponse(entry, { type: 'terminal_ready', payload: { requestId: 'req-ws', streamId: 'stream-ws' } }, 'relay')

    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-ws', mode: 'relay' },
    })
  })

  it('a terminal_ready delivered over relay reports mode:relay', () => {
    const entry = fakeEntry({ p2pPendingOpens: new Set(['req-2']) })
    pool.noteTerminalResponse(entry, { type: 'terminal_ready', payload: { requestId: 'req-2', streamId: 'stream-2' } }, 'relay')

    expect(entry.p2pStreams.has('stream-2')).toBe(false)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-2', mode: 'relay' },
    })
  })

  it('a stale/unmatched requestId never reports p2p, even if the transport param says p2p', () => {
    const entry = fakeEntry() // no pending open for 'req-3' — delete() will return false
    pool.noteTerminalResponse(entry, { type: 'terminal_ready', payload: { requestId: 'req-3', streamId: 'stream-3' } }, 'p2p')

    expect(entry.p2pStreams.has('stream-3')).toBe(false)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-3', mode: 'relay' },
    })
  })

  it('a non-ready frame for a p2p stream that arrives over relay quietly demotes just that stream, and reports it', () => {
    const entry = fakeEntry({ p2pStreams: new Set(['stream-4']) })
    pool.noteTerminalResponse(entry, { type: 'terminal_alive', payload: { streamId: 'stream-4' } }, 'relay')

    expect(entry.p2pStreams.has('stream-4')).toBe(false)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-4', mode: 'relay' },
    })
  })

  it('a frame for a stream not on p2p never spuriously reports anything', () => {
    const entry = fakeEntry()
    pool.noteTerminalResponse(entry, { type: 'terminal_output', payload: { streamId: 'stream-5' } }, 'relay')

    expect(entry.sink.sendFrame).not.toHaveBeenCalled()
  })

  it('demoteP2p reports mode:relay for every stream it drops', () => {
    const entry = fakeEntry({ p2pStreams: new Set(['stream-a', 'stream-b']) })
    pool.demoteP2p('machine-1', entry, 'send_failed')

    expect(entry.p2pStreams.size).toBe(0)
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-a', mode: 'relay' },
    })
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({
      type: 'terminal_link_mode',
      payload: { streamId: 'stream-b', mode: 'relay' },
    })
  })

  it('demoteP2p on a connection with no active p2p streams reports nothing', () => {
    const entry = fakeEntry()
    pool.demoteP2p('machine-1', entry, 'send_failed')

    expect(entry.sink.sendFrame).not.toHaveBeenCalled()
  })
})

describe('RemoteRelayPool p2p retry policy', () => {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    scheduleP2pRetry: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    demoteP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>, reason: string) => void
  }

  // Regression: demoteP2p/scheduleP2pRetry used to produce zero log output — the exact gap that made
  // "did a demoted connection actually try to come back?" unanswerable from harness.log for a real
  // production case (machine-remote-2 staying stuck on relay with no trace of why). Every outcome
  // below must now be a distinct, findable line rather than three different ways to stay silent.
  let logSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => { logSpy = vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { logSpy.mockRestore() })

  it('schedules up to 10 retries within an hour, then refuses an 11th', () => {
    vi.useFakeTimers()
    const HOURLY_CAP = 10 // mirrors the unexported P2P_RETRY_HOURLY_CAP constant in remoteRelay.ts
    try {
      const entry = fakeEntry()
      // The initial attempt itself is NOT scheduled through scheduleP2pRetry (it fires unconditionally
      // at e2e_welcome) — this exercises only the retries that follow each subsequent failure.
      for (let i = 1; i <= HOURLY_CAP; i++) {
        pool.scheduleP2pRetry('machine-1', entry)
        expect(entry.p2pRetryTimer, `retry #${i} should have been scheduled`).not.toBeNull()
        expect(entry.p2pRetryTimestamps).toHaveLength(i)
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('[p2p] retry scheduled'))
        vi.advanceTimersByTime(60_000)
        entry.p2pRetryTimer = null // the real timer callback nulls this before re-dialing; simulate that
      }
      pool.scheduleP2pRetry('machine-1', entry) // one retry past the cap — refused, quota spent for this hour
      expect(entry.p2pRetryTimer).toBeNull()
      expect(entry.p2pRetryTimestamps).toHaveLength(HOURLY_CAP)
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('[p2p] retry budget exhausted'))
    } finally {
      vi.useRealTimers()
    }
  })

  // Seen 2026-10-16: one failed negotiation left a shared machine's terminal on the ws relay — every
  // keystroke through the backend — for a whole minute before the first retry.
  it('retries after 5s first, then backs off through 15s and 30s to every minute', async () => {
    vi.useFakeTimers()
    const start = vi.spyOn(TerminalP2pInitiator.prototype, 'start').mockImplementation(() => {})
    try {
      // A backend that refused the ask for a newer policy (#6191): the retry starts at its timer, as it did before
      // the ask. The ask itself, and its 3 s, are remoteRelayTurnRenew.spec.ts's.
      const entry = fakeEntry({ p2pPolicy: { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1500 }, policyRefused: true })
      ;(pool as unknown as { entries: Map<string, unknown> }).entries.set('machine-1', entry)
      for (const seconds of [5, 15, 30, 60, 60]) {
        pool.scheduleP2pRetry('machine-1', entry)
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining(`[p2p] retry scheduled · machine=machine- in ${seconds}s`))
        await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
        expect(entry.p2p, `not before ${seconds}s`).toBeNull()
        await vi.advanceTimersByTimeAsync(1)
        expect(entry.p2p, `at ${seconds}s`).not.toBeNull()
        entry.p2p = null
      }
    } finally {
      start.mockRestore()
      ;(pool as unknown as { entries: Map<string, unknown> }).entries.delete('machine-1')
      vi.useRealTimers()
    }
  })

  it('does not double-schedule while a retry timer is already pending', () => {
    vi.useFakeTimers()
    try {
      const entry = fakeEntry()
      pool.scheduleP2pRetry('machine-1', entry)
      const firstTimer = entry.p2pRetryTimer
      pool.scheduleP2pRetry('machine-1', entry) // a second failure before the first retry even fires
      expect(entry.p2pRetryTimer).toBe(firstTimer)
      expect(entry.p2pRetryTimestamps).toHaveLength(1)
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('[p2p] retry already pending'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('a retry from over an hour ago ages out of the window, freeing up budget again', () => {
    vi.useFakeTimers()
    try {
      const longAgo = Date.now() - 61 * 60 * 1000 // just past the 1-hour lookback
      // Quota looks fully spent at a glance (10 timestamps), but every one of them is stale.
      const entry = fakeEntry({ p2pRetryTimestamps: Array(10).fill(longAgo) })
      pool.scheduleP2pRetry('machine-1', entry)
      expect(entry.p2pRetryTimer).not.toBeNull()
      expect(entry.p2pRetryTimestamps).toHaveLength(1) // the 10 stale ones were pruned, one fresh one added
    } finally {
      vi.useRealTimers()
    }
  })

  it('the hourly cap stops scheduling while those attempts are still within the window', () => {
    const entry = fakeEntry({ p2pRetryTimestamps: Array(10).fill(Date.now()) })
    pool.scheduleP2pRetry('machine-1', entry)
    expect(entry.p2pRetryTimer).toBeNull()
    expect(entry.p2pRetryTimestamps).toHaveLength(10) // refused — nothing new was recorded
  })

  it('logs when a retry fires but finds its entry already torn down/replaced', () => {
    vi.useFakeTimers()
    try {
      const entry = fakeEntry()
      pool.scheduleP2pRetry('machine-1', entry)
      // Nothing ever registered this entry into pool.entries (this test drives scheduleP2pRetry
      // directly, same shortcut every other test here takes) — so `entries.get('machine-1') !== entry`
      // holds by construction once the timer fires, exactly like a real entry replaced mid-flight.
      vi.advanceTimersByTime(60_000)
      expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining('[p2p] retry orphaned'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('demoteP2p (case B: was direct, then demoted) schedules a retry through the same policy', () => {
    const entry = fakeEntry({ p2pStreams: new Set(['stream-a']) })
    pool.demoteP2p('machine-1', entry, 'send_failed')
    expect(entry.p2pRetryTimer).not.toBeNull()
    expect(entry.p2pRetryTimestamps).toHaveLength(1)
    // sid() truncates to 8 chars — 'machine-1'.slice(0, 8) is 'machine-'
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[p2p] demoted · machine=machine- reason=send_failed streams=1'))
  })
})

describe('RemoteRelayPool live-migration of already-open streams onto p2p', () => {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    promoteOpenStreams: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    commitMigration: (machineId: string, entry: ReturnType<typeof fakeEntry>, streamId: string) => void
    noteTerminalResponse: (entry: ReturnType<typeof fakeEntry>, frame: Record<string, unknown>, transport: 'p2p' | 'relay') => void
  }

  it('phase 1 sends terminal_resync over the CURRENT transport (relay) for every open, not-yet-p2p stream', () => {
    const entry = fakeEntry({ streams: new Set(['s1', 's2']), p2pStreams: new Set(['s2']) })
    pool.promoteOpenStreams('machine-1', entry)

    // s2 is already p2p — skipped. Only s1 (open, on relay) becomes a migration candidate.
    expect(entry.p2pMigrating.has('s1')).toBe(true)
    expect(entry.p2pMigrating.has('s2')).toBe(false)
    expect(entry.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'terminal_resync', payload: { streamId: 's1' } }))
  })

  it('a stream already migrating or already p2p is not re-queued', () => {
    const entry = fakeEntry({ streams: new Set(['s1']), p2pMigrating: new Map([['s1', Date.now()]]) })
    pool.promoteOpenStreams('machine-1', entry)
    expect(entry.ws.send).not.toHaveBeenCalled()
  })

  it('phase 2 (commitMigration) sends a second resync over p2p and flips p2pStreams, but keeps p2pMigrating until confirmed', () => {
    const p2pSend = vi.fn(() => true)
    const entry = fakeEntry({
      streams: new Set(['s1']),
      p2pMigrating: new Map([['s1', Date.now()]]),
      p2p: { isReady: true, send: p2pSend, watch: vi.fn(), asked: vi.fn() },
    })
    pool.commitMigration('machine-1', entry, 's1')

    expect(entry.p2pStreams.has('s1')).toBe(true)
    expect(p2pSend).toHaveBeenCalledWith(JSON.stringify({ type: 'terminal_resync', payload: { streamId: 's1' } }))
    expect(entry.p2pMigrating.has('s1')).toBe(true) // not confirmed yet — see next test
  })

  it('confirmation (a p2p-delivered frame for the stream) clears p2pMigrating and re-arms the demote-safety net', () => {
    const entry = fakeEntry({
      p2pStreams: new Set(['s1']),
      p2pMigrating: new Map([['s1', Date.now()]]),
    })
    pool.noteTerminalResponse(entry, { type: 'terminal_alive', payload: { streamId: 's1' } }, 'p2p')
    expect(entry.p2pMigrating.has('s1')).toBe(false)
  })

  it('commitMigration abandons just this stream if p2p is not ready, without touching other state', () => {
    const entry = fakeEntry({ streams: new Set(['s1']), p2pMigrating: new Map([['s1', Date.now()]]), p2p: null })
    pool.commitMigration('machine-1', entry, 's1')

    expect(entry.p2pStreams.has('s1')).toBe(false)
    expect(entry.p2pMigrating.has('s1')).toBe(false)
  })

  it('a relay frame for a stream mid-migration does NOT trigger the demote-on-mismatch rule', () => {
    const entry = fakeEntry({
      p2pStreams: new Set(['s1']),
      p2pMigrating: new Map([['s1', Date.now()]]),
    })
    pool.noteTerminalResponse(entry, { type: 'terminal_alive', payload: { streamId: 's1' } }, 'relay')

    // Without the p2pMigrating guard this would have deleted s1 from p2pStreams and reported 'relay'.
    expect(entry.p2pStreams.has('s1')).toBe(true)
    expect(entry.sink.sendFrame).not.toHaveBeenCalled()
  })
})

/** Minimal fake of the TerminalP2pInitiator surface promoteShadow()/scheduleUpgradeAttempt() touch —
 *  a real one requires a live WebRTC negotiation, exactly why startP2p() itself has no dedicated test at
 *  this level either; this mirrors that existing limit rather than trying to route around it. */
function fakeP2p(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    sessionId: 'shadow-session',
    isReady: true,
    transport: 'direct',
    send: vi.fn(() => true),
    sendWithBackpressureRetry: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    watch: vi.fn(), asked: vi.fn(), moveTo: vi.fn(() => ({ again: 0, leftOut: 0 })),
    ...overrides,
  }
}

describe('RemoteRelayPool TURN-to-direct upgrade', () => {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    scheduleUpgradeAttempt: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    finishUpgradeAttempt: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    promoteShadow: (machineId: string, entry: ReturnType<typeof fakeEntry>, shadow: ReturnType<typeof fakeP2p>) => Promise<void>
    demoteP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>, reason: string) => void
    // promoteShadow() re-checks `this.entries.get(machineId) === entry` after every await (the same
    // liveness guard scheduleP2pRetry's timer callback uses) — these tests register the fake entry here
    // directly rather than going through a real dial(), the same shortcut fakeEntry() already takes.
    entries: Map<string, ReturnType<typeof fakeEntry>>
  }

  it('schedules up to 3 upgrade attempts, then gives up for good', () => {
    vi.useFakeTimers()
    const UPGRADE_MAX = 3 // mirrors the unexported P2P_UPGRADE_MAX_ATTEMPTS constant
    try {
      const entry = fakeEntry()
      for (let i = 1; i <= UPGRADE_MAX; i++) {
        pool.scheduleUpgradeAttempt('machine-1', entry)
        expect(entry.upgradeTimer, `attempt #${i} should have been scheduled`).not.toBeNull()
        vi.advanceTimersByTime(60_000)
        entry.upgradeTimer = null // the real callback nulls this before calling attemptUpgrade
        // attemptUpgrade() itself needs a real TerminalP2pInitiator to run — simulate what it does on a
        // failed trial (finishUpgradeAttempt is what decides whether to reschedule or give up).
        entry.upgradeAttempts = i
        pool.finishUpgradeAttempt('machine-1', entry)
      }
      expect(entry.upgradeDone).toBe(true)
      pool.scheduleUpgradeAttempt('machine-1', entry) // refused — done for good
      expect(entry.upgradeTimer).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not schedule once upgradeDone, even with attempts left', () => {
    const entry = fakeEntry({ upgradeDone: true, upgradeAttempts: 1 })
    pool.scheduleUpgradeAttempt('machine-1', entry)
    expect(entry.upgradeTimer).toBeNull()
  })

  it('cuts over immediately when there are no open streams to drain', async () => {
    const old = fakeP2p({ sessionId: 'old-session' })
    const shadow = fakeP2p({ sessionId: 'shadow-session' })
    const entry = fakeEntry({ p2p: old, upgradeShadow: shadow })
    pool.entries.set('machine-1', entry)

    const promoted = pool.promoteShadow('machine-1', entry, shadow)
    // No streams means no drain wait — only the promote-ack wait is outstanding.
    expect(entry.upgradeWaitResolve).not.toBeNull()
    expect(entry.p2p).toBe(shadow) // cutover already happened, ack notwithstanding
    entry.upgradeWaitResolve!()
    await promoted

    expect(old.stop).toHaveBeenCalledWith('upgraded', false)
    expect(entry.upgradeDone).toBe(true)
    expect(entry.upgradeOrphan).toBeNull()
  })

  it('drains open streams over the OLD connection before cutting over', async () => {
    const old = fakeP2p({ sessionId: 'old-session' })
    const shadow = fakeP2p({ sessionId: 'shadow-session' })
    const entry = fakeEntry({ p2p: old, upgradeShadow: shadow, p2pStreams: new Set(['s1']) })
    pool.entries.set('machine-1', entry)

    const promoted = pool.promoteShadow('machine-1', entry, shadow)
    // Drain resync went out over the OLD connection — cutover has NOT happened yet.
    expect(old.send).toHaveBeenCalledWith(JSON.stringify({ type: 'terminal_resync', payload: { streamId: 's1' } }))
    expect(entry.p2p).toBe(old)
    expect(entry.upgradeDraining.has('s1')).toBe(true)

    entry.upgradeWaitResolve!() // simulate the drain-confirmation keyframe arriving
    await Promise.resolve() // let promoteShadow's await settle onto phase 2
    await Promise.resolve()

    expect(entry.p2p).toBe(shadow) // NOW cut over
    // Phase 2's resync for 's1' rides sessionFor() again — which now routes through entry.p2p (=shadow),
    // since p2pStreams still names 's1' and was never touched by the cutover.
    expect(shadow.send).toHaveBeenCalledWith(JSON.stringify({ type: 'terminal_resync', payload: { streamId: 's1' } }))
    entry.upgradeWaitResolve!() // simulate the promote ack
    await promoted

    expect(old.stop).toHaveBeenCalledWith('upgraded', false)
  })

  it('a drain timeout leaves the old connection completely untouched', async () => {
    vi.useFakeTimers()
    try {
      const old = fakeP2p({ sessionId: 'old-session' })
      const shadow = fakeP2p({ sessionId: 'shadow-session' })
      const entry = fakeEntry({ p2p: old, upgradeShadow: shadow, p2pStreams: new Set(['s1']) })
      pool.entries.set('machine-1', entry)

      const promoted = pool.promoteShadow('machine-1', entry, shadow)
      await vi.advanceTimersByTimeAsync(5_000)
      await promoted

      expect(entry.p2p).toBe(old) // never cut over
      expect(old.stop).not.toHaveBeenCalled()
      expect(shadow.stop).toHaveBeenCalledWith('upgrade_drain_timeout', true)
      expect(entry.upgradeShadow).toBeNull()
      expect(entry.upgradeDraining.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a promote-ack timeout keeps the old connection alive as an orphan rather than guessing it is safe to close', async () => {
    vi.useFakeTimers()
    try {
      const old = fakeP2p({ sessionId: 'old-session' })
      const shadow = fakeP2p({ sessionId: 'shadow-session' })
      const entry = fakeEntry({ p2p: old, upgradeShadow: shadow })
      pool.entries.set('machine-1', entry)

      const promoted = pool.promoteShadow('machine-1', entry, shadow)
      await vi.advanceTimersByTimeAsync(5_000)
      await promoted

      expect(entry.p2p).toBe(shadow) // already cut over — no reason to roll back a proven-direct pair
      expect(old.stop).not.toHaveBeenCalled() // NOT guessed closed
      expect(entry.upgradeOrphan).toBe(old) // left for entry-teardown cleanup instead
      expect(entry.upgradeDone).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('demoteP2p cancels an in-flight upgrade trial without touching the primary retry policy', () => {
    const shadow = fakeP2p({ sessionId: 'shadow-session' })
    const entry = fakeEntry({ upgradeShadow: shadow, upgradeTimer: setTimeout(() => {}, 60_000) })

    pool.demoteP2p('machine-1', entry, 'send_failed')

    expect(shadow.stop).toHaveBeenCalledWith('primary_demoted', true)
    expect(entry.upgradeShadow).toBeNull()
    expect(entry.upgradeTimer).toBeNull()
  })
})

// Regression: a burst of large frames (a chunked upload's chunks, fired back-to-back) used to cross
// TERMINAL_P2P_MAX_BUFFERED_BYTES well before the real network drained the backlog, and a single
// resulting `send()` failure was misread as the whole p2p connection being dead — tearing it down for
// every stream, not just the one that hit backpressure. sendBinary must go through
// sendWithBackpressureRetry (which gives the channel one bounded chance to drain) rather than calling
// `send` directly, and must only fall back to relay + demote once that retry itself fails.
describe('RemoteRelayPool sendBinary backpressure handling', () => {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    sessionFor: (machineId: string, entry: ReturnType<typeof fakeEntry>) => { sendBinary: (clear: { streamId: string }) => Promise<void> }
    demoteP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>, reason: string) => void
  }

  // demoteP2p's own real behavior (resync-per-stream over ws, scheduleP2pRetry's real setTimeout) is
  // covered by the dedicated describe blocks above/below — stubbed out here to a no-op so these tests
  // observe only sendBinary's own routing decision, not demoteP2p's side effects or timers leaking
  // between tests.
  afterEach(() => { vi.restoreAllMocks() })

  it('sends over p2p via sendWithBackpressureRetry, not send, and never touches ws or demotes on success', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p, p2pStreams: new Set(['stream-1']) })
    vi.spyOn(pool, 'demoteP2p').mockImplementation(() => {})
    await pool.sessionFor('machine-1', entry).sendBinary({ streamId: 'stream-1' })

    expect(p2p.sendWithBackpressureRetry).toHaveBeenCalledTimes(1)
    expect(p2p.send).not.toHaveBeenCalled()
    expect(entry.ws.send).not.toHaveBeenCalled()
    expect(pool.demoteP2p).not.toHaveBeenCalled()
  })

  it('falls back to ws and demotes only once sendWithBackpressureRetry itself fails', async () => {
    const p2p = fakeP2p({ sendWithBackpressureRetry: vi.fn(async () => false) })
    const entry = fakeEntry({ p2p, p2pStreams: new Set(['stream-1']) })
    const demoteP2p = vi.spyOn(pool, 'demoteP2p').mockImplementation(() => {})
    await pool.sessionFor('machine-1', entry).sendBinary({ streamId: 'stream-1' })

    expect(p2p.sendWithBackpressureRetry).toHaveBeenCalledTimes(1)
    expect(entry.ws.send).toHaveBeenCalledTimes(1) // the chunk still gets there, just over ws
    expect(demoteP2p).toHaveBeenCalledWith('machine-1', entry, 'send_failed')
  })

  it('goes straight to ws with no demotion for a stream that was never on p2p', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p, p2pStreams: new Set() }) // this stream never made it onto p2pStreams
    const demoteP2p = vi.spyOn(pool, 'demoteP2p').mockImplementation(() => {})
    await pool.sessionFor('machine-1', entry).sendBinary({ streamId: 'stream-1' })

    expect(p2p.sendWithBackpressureRetry).not.toHaveBeenCalled()
    expect(entry.ws.send).toHaveBeenCalledTimes(1)
    expect(demoteP2p).not.toHaveBeenCalled()
  })
})

// `acquire` on an entry that already exists never dials: it attaches. So the pool is seeded with an
// entry the way a completed dial leaves one, and acquire/detach are driven from there.
function poolWithEntry() {
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  )
  const entry = fakeEntry({ attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } }) as unknown as {
    attached: Set<unknown>
    sink: { sendFrame: (frame: unknown) => boolean; sendBinary: (frame: Uint8Array) => boolean } | null
    onClosed: ((code: number, reason: string) => void) | null
    lingerTimer: ReturnType<typeof setTimeout> | null
    viewers: { reset: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }
    ws: { send: ReturnType<typeof vi.fn> }
    p2p: { isReady: boolean; send: ReturnType<typeof vi.fn>; watch: ReturnType<typeof vi.fn>; asked: ReturnType<typeof vi.fn> } | null
    replies: ReplyRoutes<unknown>
  }
  ;(pool as unknown as { entries: Map<string, unknown> }).entries.set('m1', entry)
  return { pool, entry }
}
const sink = () => ({ sendFrame: vi.fn(() => true), sendBinary: vi.fn(() => true) })

describe('RemoteRelayPool shares one upstream between every local client selected onto a machine', () => {
  it.each(['relay', 'p2p'])('preserves distinct view ownership on terminal opens over %s', async (transport) => {
    const { pool, entry } = poolWithEntry()
    if (transport === 'p2p') entry.p2p = { isReady: true, send: vi.fn(() => true), watch: vi.fn(), asked: vi.fn() }
    const a = await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, sink(), vi.fn())
    const b = await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, sink(), vi.fn())
    const open = { type: 'terminal_open', payload: { requestId: 'one', agentId: 'agent-1', takeover: false, viewId: 'caller-value' } }
    await a.send(open)
    await b.send(open)
    await a.send({ ...open, payload: { ...open.payload, requestId: 'reopen' } })
    const send = entry.p2p?.send ?? entry.ws.send
    const frames = send.mock.calls.map(([raw]) => JSON.parse(raw as string))
    expect(frames[0].payload).toMatchObject({ requestId: 'one', agentId: 'agent-1', takeover: false })
    expect(frames[0].payload.viewId).toMatch(/^[a-f0-9-]{36}$/)
    expect(frames[1].payload.viewId).not.toBe(frames[0].payload.viewId)
    expect(frames[2].payload.viewId).toBe(frames[0].payload.viewId)
    expect(open.payload.viewId).toBe('caller-value')
    await a.send({ type: 'terminal_alive', payload: { streamId: 'stream-a' } })
    expect(JSON.parse(entry.ws.send.mock.calls.at(-1)![0])).toEqual({ type: 'terminal_alive', payload: { streamId: 'stream-a' } })
    a.detach(); b.detach()
    clearTimeout(entry.lingerTimer!)
  })

  it('a second client joins the first, both get every frame, and detaching one leaves the other on', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const cli = sink()
    const desktopClosed = vi.fn()
    const cliClosed = vi.fn()
    const a = await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, desktop, desktopClosed)
    const b = await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, cli, cliClosed)
    expect(desktop.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'm1', e2ee: false } })
    expect(cli.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'm1', e2ee: false } })

    // What the machine sends comes to both.
    entry.sink!.sendFrame({ type: 'agent_created', payload: {} })
    expect(desktop.sendFrame).toHaveBeenLastCalledWith({ type: 'agent_created', payload: {} })
    expect(cli.sendFrame).toHaveBeenLastCalledWith({ type: 'agent_created', payload: {} })

    // The CLI leaves: the desktop is still attached, still hears, and nothing lingers or resets.
    b.detach()
    expect(entry.attached.size).toBe(1)
    expect(entry.lingerTimer).toBeNull()
    expect(entry.viewers.reset).not.toHaveBeenCalled()
    entry.sink!.sendFrame({ type: 'agent_deleted', payload: {} })
    expect(desktop.sendFrame).toHaveBeenLastCalledWith({ type: 'agent_deleted', payload: {} })
    expect(cli.sendFrame).not.toHaveBeenCalledWith({ type: 'agent_deleted', payload: {} })

    // A close from upstream reaches the one still attached.
    entry.onClosed!(1006, 'gone')
    expect(desktopClosed).toHaveBeenCalledWith(1006, 'gone')
    expect(cliClosed).not.toHaveBeenCalled()

    // The last one leaving is what starts the linger.
    a.detach()
    expect(entry.attached.size).toBe(0)
    expect(entry.sink).toBeNull()
    expect(entry.lingerTimer).not.toBeNull()
    expect(entry.viewers.reset).toHaveBeenCalled()
    clearTimeout(entry.lingerTimer!)
  })

  it.each(['device_key_added', 'device_key_removed', 'device_conflict', 'device_keys_changed'])(
    'a %s frame from the remote machine never reaches the local app: those notices are this daemon\'s own', async (type) => {
      const { pool, entry } = poolWithEntry()
      const app = sink()
      await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, app, vi.fn())
      app.sendFrame.mockClear()
      // Delivered as far as the sender knows (the client is not dropped for it), but not forwarded.
      expect(entry.sink!.sendFrame({ type, payload: { pub: 'evil' } })).toBe(true)
      expect(app.sendFrame).not.toHaveBeenCalled()
      expect(entry.attached.size).toBe(1)
      entry.sink!.sendFrame({ type: 'agent_created', payload: {} })
      expect(app.sendFrame).toHaveBeenCalledWith({ type: 'agent_created', payload: {} })
    })

  it('a client whose socket refuses a frame is dropped; the rest keep receiving', async () => {
    const { pool, entry } = poolWithEntry()
    const live = sink()
    const dead = { sendFrame: vi.fn(() => false), sendBinary: vi.fn(() => false) }
    await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, live, vi.fn())
    await pool.acquire('m1', 'env', { type: 'machine_select', payload: {} }, dead, vi.fn())
    expect(entry.sink!.sendFrame({ type: 'x', payload: {} })).toBe(true)
    expect(entry.attached.size).toBe(1)
    expect(entry.sink!.sendBinary(new Uint8Array([1]))).toBe(true)
    expect(live.sendBinary).toHaveBeenCalled()
  })
})

// An idle Desktop got 5,755 agent_messages_result frames on 2026-12-13, each the answer to an ask the messages service
// made on the relay entry the Desktop's window shares (#5299). A reply goes to the client whose request carried its id;
// anything else still goes to every client.
describe('RemoteRelayPool gives each reply only to the client that asked (#5299)', () => {
  const select = { type: 'machine_select', payload: {} }
  const reply = (type: string, requestId: string, more: Record<string, unknown> = {}) => ({ type, payload: { requestId, ...more } })
  const status = (requestId: string) => ({ type: 'agent_messages', payload: { action: 'status', requestId } })

  it('the privacy test: another client on the entry never reads a reply it did not ask for', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = sink()
    await pool.acquire('m1', 'env', select, desktop, vi.fn())
    const line = await pool.acquire('m1', 'env', select, messages, vi.fn())
    await line.send(status('m-1'))
    const answer = reply('agent_messages_result', 'm-1', { statuses: [] })
    entry.sink!.sendFrame(answer)
    expect(messages.sendFrame).toHaveBeenCalledWith(answer)
    expect(desktop.sendFrame).not.toHaveBeenCalledWith(answer)
  })

  it('a frame no one asked for (a push) still reaches every client', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = sink()
    await pool.acquire('m1', 'env', select, desktop, vi.fn())
    const line = await pool.acquire('m1', 'env', select, messages, vi.fn())
    await line.send(status('m-1'))
    for (const push of [{ type: 'agent_created', payload: { agent: { id: 'a1' } } }, { type: 'machines_changed', payload: {} }]) {
      entry.sink!.sendFrame(push)
      expect(desktop.sendFrame).toHaveBeenCalledWith(push)
      expect(messages.sendFrame).toHaveBeenCalledWith(push)
    }
  })

  // The request shapes the relay sees from each client of spec §5.
  it('each client kind still gets its own replies, and no other client does', async () => {
    const { pool, entry } = poolWithEntry()
    const clients = { desktop: sink(), tui: sink(), messages: sink() }
    const desktop = await pool.acquire('m1', 'env', select, clients.desktop, vi.fn())
    const tui = await pool.acquire('m1', 'env', select, clients.tui, vi.fn())
    const messages = await pool.acquire('m1', 'env', select, clients.messages, vi.fn())
    /** `frame` comes from the machine and reaches `asker` alone. */
    const reachesOnly = (asker: keyof typeof clients, frame: Record<string, unknown>) => {
      entry.sink!.sendFrame(frame)
      for (const [name, client] of Object.entries(clients)) {
        if (name === asker) expect(client.sendFrame, name).toHaveBeenCalledWith(frame)
        else expect(client.sendFrame, name).not.toHaveBeenCalledWith(frame)
      }
    }
    // The Desktop's ids: dsk_ and 32 hex for a request; term_ and brw_ for a terminal's and a browser's open.
    const dsk = `dsk_${'0123456789abcdef'.repeat(2)}`
    await desktop.send({ type: 'agents_list', payload: { requestId: dsk } })
    reachesOnly('desktop', reply('agents_list_result', dsk, { agents: [] }))
    await desktop.send({ type: 'terminal_open', payload: { requestId: 'term_1', agentId: 'a1' } })
    reachesOnly('desktop', reply('terminal_ready', 'term_1', { streamId: 's1' }))
    await desktop.send({ type: 'terminal_open', payload: { requestId: 'term_2', agentId: 'a1' } })
    reachesOnly('desktop', reply('terminal_error', 'term_2', { error: 'AGENT_NOT_FOUND' }))
    // A browser's open leaves on a path of its own (sendBrowserFrame), here the relay: entry.p2p is null.
    await desktop.send({ type: 'agent_browser_open', payload: { requestId: 'brw_1', agentId: 'a1' } })
    reachesOnly('desktop', reply('agent_browser_open_result', 'brw_1', { streamId: 'b1' }))
    // The TUI answers a question with the question's own id, and the close that id also carries is every window's.
    await tui.send({ type: 'question_response', payload: { requestId: 'q-1', answer: 'yes' } })
    const close = reply('commander_question_close', 'q-1')
    entry.sink!.sendFrame(close)
    for (const client of Object.values(clients)) expect(client.sendFrame).toHaveBeenCalledWith(close)
    reachesOnly('tui', reply('question_response_result', 'q-1', { ok: true }))
    await messages.send(status('m-1'))
    reachesOnly('messages', reply('agent_messages_result', 'm-1', { statuses: [] }))
  })

  // The messages service's line closes when its own wait ends: the common late reply. Broadcast, it would bring back
  // the very leak this closes.
  it('a late reply to an asker that detached is dropped, never broadcast', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = sink()
    await pool.acquire('m1', 'env', select, desktop, vi.fn())
    const line = await pool.acquire('m1', 'env', select, messages, vi.fn())
    await line.send(status('m-1'))
    line.detach()
    const late = reply('agent_messages_result', 'm-1', { statuses: [] })
    // Nobody is dropped for it: it went where it had to, nowhere.
    expect(entry.sink!.sendFrame(late)).toBe(true)
    expect(desktop.sendFrame).not.toHaveBeenCalledWith(late)
    expect(messages.sendFrame).not.toHaveBeenCalledWith(late)
    expect(entry.attached.size).toBe(1)
  })

  it.each(['frame', 'binary frame'] as const)('a client dropped for refusing a %s loses its replies too', async (kind) => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = { sendFrame: vi.fn(() => false), sendBinary: vi.fn(() => false) }
    await pool.acquire('m1', 'env', select, desktop, vi.fn())
    const line = await pool.acquire('m1', 'env', select, messages, vi.fn())
    await line.send(status('m-1'))
    if (kind === 'frame') entry.sink!.sendFrame({ type: 'agent_created', payload: {} })
    else entry.sink!.sendBinary(new Uint8Array([1]))
    expect(entry.attached.size).toBe(1)
    const late = reply('agent_messages_result', 'm-1', { statuses: [] })
    entry.sink!.sendFrame(late)
    expect(desktop.sendFrame).not.toHaveBeenCalledWith(late)
    expect(messages.sendFrame).not.toHaveBeenCalledWith(late)
  })

  // Review focus 2: a Desktop that reconnects inside the linger. It failed its pending requests as its socket closed
  // (ws_conn.dart `_rejectPending`), so nothing waits on the old reply.
  it('a client that reconnects gets its new replies, not its old one\'s', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const before = sink()
    const after = sink()
    await pool.acquire('m1', 'env', select, desktop, vi.fn())
    const first = await pool.acquire('m1', 'env', select, before, vi.fn())
    await first.send(status('m-1'))
    first.detach()
    const second = await pool.acquire('m1', 'env', select, after, vi.fn())
    await second.send(status('m-2'))
    const old = reply('agent_messages_result', 'm-1', { statuses: [] })
    entry.sink!.sendFrame(old)
    for (const client of [desktop, before, after]) expect(client.sendFrame).not.toHaveBeenCalledWith(old)
    const fresh = reply('agent_messages_result', 'm-2', { statuses: [] })
    entry.sink!.sendFrame(fresh)
    expect(after.sendFrame).toHaveBeenCalledWith(fresh)
    expect(desktop.sendFrame).not.toHaveBeenCalledWith(fresh)
  })

  // Review focus 1: the first frame of the reply type takes the record. No client of spec §5 sends a request answered
  // twice; were one to, the rest go to every client, as before: never lost.
  it('a second frame of the reply type goes to every client', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = sink()
    const window = await pool.acquire('m1', 'env', select, desktop, vi.fn())
    await pool.acquire('m1', 'env', select, messages, vi.fn())
    await window.send({ type: 'agents_list', payload: { requestId: 'dsk_1' } })
    const first = reply('agents_list_result', 'dsk_1', { agents: [{ id: 'a1' }] })
    const second = reply('agents_list_result', 'dsk_1', { agents: [{ id: 'a2' }] })
    entry.sink!.sendFrame(first)
    expect(desktop.sendFrame).toHaveBeenCalledWith(first)
    expect(messages.sendFrame).not.toHaveBeenCalledWith(first)
    entry.sink!.sendFrame(second)
    expect(desktop.sendFrame).toHaveBeenCalledWith(second)
    expect(messages.sendFrame).toHaveBeenCalledWith(second)
  })

  it('an internal terminal_resync records nothing', async () => {
    const { pool, entry } = poolWithEntry()
    const window = await pool.acquire('m1', 'env', select, sink(), vi.fn())
    // A migration's resync is the pool's own (sessionFor with no client): no client waits on it.
    const internal = (pool as unknown as { sessionFor: (machineId: string, entry: unknown) => { send: (frame: Record<string, unknown>) => Promise<void> } })
      .sessionFor('m1', entry)
    await internal.send({ type: 'terminal_resync', payload: { streamId: 's1', requestId: 'resync-1' } })
    expect(entry.replies.size).toBe(0)
    await window.send({ type: 'agents_list', payload: { requestId: 'dsk_1' } })
    expect(entry.replies.size).toBe(1)
  })

  // A forceReconnect select: the pool drops the entry and dials a new one (here, one left as a completed dial leaves
  // it). A reply to the old session cannot arrive on the new one, which knows no request of the old.
  it('an entry that is replaced takes its records with it', async () => {
    const { pool, entry } = poolWithEntry()
    const desktop = sink()
    const messages = sink()
    const window = await pool.acquire('m1', 'env', select, desktop, vi.fn())
    await pool.acquire('m1', 'env', select, messages, vi.fn())
    await window.send({ type: 'agents_list', payload: { requestId: 'dsk_1' } })
    expect(entry.replies.size).toBe(1)
    const next = poolWithEntry().entry
    const connect = vi.spyOn(pool as unknown as { connect: () => Promise<unknown> }, 'connect').mockResolvedValue(next)
    try {
      pool.invalidate('m1')
      await pool.acquire('m1', 'env', select, desktop, vi.fn())
      await pool.acquire('m1', 'env', select, messages, vi.fn())
      expect(next.replies.size).toBe(0)
      const stale = reply('agents_list_result', 'dsk_1', { agents: [] })
      next.sink!.sendFrame(stale)
      expect(messages.sendFrame).toHaveBeenCalledWith(stale)
    } finally {
      connect.mockRestore()
    }
  })
})

describe('RemoteRelayPool keeps background (isolated) clients cheap', () => {
  const ctorArgs = [
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ] as const
  const sink = () => ({ sendFrame: vi.fn(() => true), sendBinary: vi.fn(() => true) })
  const select = { type: 'machine_select', payload: { relayIsolation: true } }

  // Seen 2026-10-16: every negotiation to a shared machine spent 8–10s timing out direct pairs before
  // settling on the TURN pair it always ended on.
  it('a machine only TURN reached is negotiated TURN-first next time, until a direct pair or a failure', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const start = vi.spyOn(TerminalP2pInitiator.prototype, 'start').mockImplementation(() => {})
    try {
      const pool = new RemoteRelayPool(...ctorArgs) as unknown as {
        startP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
      }
      const turn = { urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }
      type Deps = { relayOnly?: boolean; onState: (state: string, setupMs: number, reason?: string) => void }
      const negotiate = (policy: Record<string, unknown>) => {
        const entry = fakeEntry({ p2pPolicy: { enabled: true, protocolVersion: 1, stunUrls: ['stun:s'], openWaitMs: 1500, ...policy } })
        pool.startP2p('m1', entry)
        const p2p = entry.p2p as unknown as { deps: Deps; transport: string }
        return { relayOnly: !!p2p.deps.relayOnly, p2p, entry }
      }
      const reach = (p2p: { deps: Deps }, via: 'relay' | 'host') => {
        Object.defineProperty(p2p, 'transport', { value: via, configurable: true })
        p2p.deps.onState('direct', 9_000)
      }

      const first = negotiate({ turn })
      expect(first.relayOnly).toBe(false)
      reach(first.p2p, 'relay')
      const second = negotiate({ turn })
      expect(second.relayOnly).toBe(true)
      // Without a TURN credential there is nothing to gather TURN-first.
      expect(negotiate({}).relayOnly).toBe(false)
      // A TURN-first attempt that fails forgets it: the path changed.
      second.p2p.deps.onState('failed', 10_000, 'peer_failed')
      expect(negotiate({ turn }).relayOnly).toBe(false)
      // So does a direct pair, and the memory lasts a working day.
      const third = negotiate({ turn })
      reach(third.p2p, 'relay')
      expect(negotiate({ turn }).relayOnly).toBe(true)
      vi.advanceTimersByTime(12 * 60 * 60 * 1000)
      expect(negotiate({ turn }).relayOnly).toBe(false)
      const fourth = negotiate({ turn })
      reach(fourth.p2p, 'relay')
      reach(negotiate({ turn }).p2p, 'host')
      expect(negotiate({ turn }).relayOnly).toBe(false)
    } finally {
      start.mockRestore()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('a pool built with p2p off never starts a negotiation, even with a policy and on retry', () => {
    const pool = new RemoteRelayPool(...ctorArgs, { p2p: false }) as unknown as {
      startP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    }
    const entry = fakeEntry({ p2pPolicy: { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1500 } })
    pool.startP2p('m1', entry)
    expect(entry.p2p).toBeNull()
  })

  it('a detached background session is shelved warm and handed to the next background client', async () => {
    const pool = new RemoteRelayPool(...ctorArgs)
    expect(pool.idleIsolatedCount('m1')).toBe(0)
    // Every background pool's dial is stubbed to leave an entry the way a completed dial does; count
    // how many dials happen across two sequential polls.
    const made: Array<{ ws: { close: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }; lingerTimer: ReturnType<typeof setTimeout> | null }> = []
    const dialSpy = vi.spyOn(RemoteRelayPool.prototype as unknown as { connect: (machineId: string) => Promise<unknown> }, 'connect')
      .mockImplementation(async function (this: unknown, machineId: string) {
        const entry = fakeEntry({ attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } })
        made.push(entry as unknown as typeof made[number])
        ;(this as { entries: Map<string, unknown> }).entries.set(machineId, entry)
        return entry
      })
    try {
      const first = sink()
      const a = await pool.acquireIsolated('m1', 'env', select, first, vi.fn())
      expect(first.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'm1', e2ee: false, relayIsolation: true } })
      a.detach()
      // Detaching lingers the upstream and shelves the pool; nothing is terminated.
      expect(made).toHaveLength(1)
      expect(made[0].ws.terminate).not.toHaveBeenCalled()
      expect(made[0].ws.close).not.toHaveBeenCalled()
      expect(made[0].lingerTimer).not.toBeNull()
      expect(pool.idleIsolatedCount('m1')).toBe(1)

      const second = sink()
      const b = await pool.acquireIsolated('m1', 'env', select, second, vi.fn())
      expect(dialSpy).toHaveBeenCalledTimes(1) // the second poll took the warm session — no dial
      expect(pool.idleIsolatedCount('m1')).toBe(0)
      expect(made[0].lingerTimer).toBeNull()
      expect(second.sendFrame).toHaveBeenCalledWith({ type: 'connected', payload: { machineId: 'm1', e2ee: false, relayIsolation: true } })

      // Two background clients AT ONCE get distinct sessions: isolation between them is kept.
      const third = sink()
      const c = await pool.acquireIsolated('m1', 'env', select, third, vi.fn())
      expect(dialSpy).toHaveBeenCalledTimes(2)
      expect(made).toHaveLength(2)
      b.detach(); c.detach()
      expect(pool.idleIsolatedCount('m1')).toBe(2)
      for (const entry of made) clearTimeout(entry.lingerTimer!)
      // The window's own pool is untouched by any of this.
      expect((pool as unknown as { entries: Map<string, unknown> }).entries.size).toBe(0)
      // A background forceReconnect empties the shelf.
      pool.invalidateIsolated('m1')
      expect(pool.idleIsolatedCount('m1')).toBe(0)
      expect(made.every((entry) => entry.ws.terminate.mock.calls.length === 1)).toBe(true)
    } finally {
      dialSpy.mockRestore()
    }
  })

  it.each(([
    ['taken out', null, 'MACHINE_REMOVED', [4404, 'MACHINE_REMOVED']],
    ['unlinked', null, null, [4404, 'NO_PEER_LINK']],
    ['linked with another key', 'next', null, [1012, 'RELAY_CLOSED']],
    ['marked gone, its pin still there', 'gone', null, [4404, 'NO_PEER_LINK']],
  ] as Array<[string, string | null, string | null, [number, string]]>).flatMap((row) => [[...row, true], [...row, false]] as Array<[...typeof row, boolean]>))('a machine %s: every session with its old key ends, in use too, and the windows on them hear why (%#)', async (_name, pinned, why, said, byKey) => {
    let pub: string | null = 'old'
    let unreadable = false
    const pinnedKey = (machineId: string) => {
      if (unreadable) throw new Error('unreadable')
      return machineId === 'm2' ? 'other' : pub === 'gone' ? 'old' : pub ?? undefined
    }
    const peers = { get: (machineId: string) => { const key = pinnedKey(machineId); return key ? { pub: key } : null }, pinnedKey, gone: () => new Set(pub === 'gone' ? ['m1'] : []) }
    const pool = new RemoteRelayPool(ctorArgs[0], ctorArgs[1], ctorArgs[2], peers as never, { unlinkedWhy: () => why })
    const made: Array<{ machineId: string; ws: { terminate: ReturnType<typeof vi.fn> }; lingerTimer: ReturnType<typeof setTimeout> | null }> = []
    const dialSpy = vi.spyOn(RemoteRelayPool.prototype as unknown as { connect: (machineId: string) => Promise<unknown> }, 'connect')
      .mockImplementation(async function (this: unknown, machineId: string) {
        const entry = fakeEntry({ pub: machineId === 'm2' ? 'other' : pub, attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } })
        made.push(Object.assign(entry, { machineId }) as unknown as typeof made[number])
        ;(this as { entries: Map<string, unknown> }).entries.set(machineId, entry)
        return entry
      })
    const ended = () => made.filter((entry) => entry.ws.terminate.mock.calls.length > 0).map((entry) => entry.machineId)
    try {
      const [shared, second, busy, left, other] = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()]
      await pool.acquire('m1', 'env', select, sink(), shared)
      await pool.acquire('m1', 'env', select, sink(), second)
      const using = await pool.acquireIsolated('m1', 'env', select, sink(), busy)
      ;(await pool.acquireIsolated('m1', 'env', select, sink(), left)).detach()
      await pool.acquireIsolated('m2', 'env', select, sink(), other)
      await pool.acquire('m2', 'env', select, sink(), other)
      pool.cut('m1')
      expect(ended()).toEqual([]) // its key is still the one pinned
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      unreadable = true
      pool.cut('m1')
      expect(ended()).toEqual([]) // which key it has is not known: not the same as none
      unreadable = false

      // A window that fails as it is told does not keep the others from it.
      shared.mockImplementationOnce(() => { throw new Error('gone') })
      pub = pinned
      if (byKey) pool.cutKey('old')
      else pool.cut('m1')
      expect(ended()).toEqual(['m1', 'm1', 'm1'])
      pool.cut('m1')
      for (const told of [shared, second, busy]) expect(told.mock.calls).toEqual([said])
      warn.mockRestore()
      expect(left).not.toHaveBeenCalled()
      expect(other).not.toHaveBeenCalled()
      expect(ended()).toEqual(['m1', 'm1', 'm1'])
      using.detach()
      dialSpy.mockRejectedValueOnce(new Error('refused'))
      await expect(pool.acquireIsolated('m3', 'env', select, sink(), vi.fn())).rejects.toThrow('refused')
      const inUse = () => [...(pool as unknown as { busyIsolated: Map<string, unknown> }).busyIsolated.keys()]
      expect(inUse()).toEqual(['m2'])
      made.filter((entry) => entry.machineId === 'm2').forEach((entry) => (entry as unknown as { onClosed(code: number, reason: string): void }).onClosed(1006, ''))
      expect(inUse()).toEqual([]) // one its machine closed is not kept, though its window never lets go of it
    } finally {
      for (const entry of made) if (entry.lingerTimer) clearTimeout(entry.lingerTimer)
      dialSpy.mockRestore()
    }
  })

  it('a machine that refuses a background session for good ends the window\'s too; a session whose key went is not handed out again', async () => {
    let pub: string | null = 'old'
    const peers = { get: () => (pub ? { pub } : null), pinnedKey: () => pub ?? undefined, gone: () => new Set(), unlink: () => { pub = null; return true }, markGone: () => { pub = null } }
    const pool = new RemoteRelayPool(ctorArgs[0], ctorArgs[1], ctorArgs[2], peers as never)
    const dialSpy = vi.spyOn(RemoteRelayPool.prototype as unknown as { connect: (machineId: string) => Promise<unknown> }, 'connect')
      .mockImplementation(async function (this: unknown, machineId: string) {
        const entry = fakeEntry({ machineId, pub, attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } })
        ;(this as { entries: Map<string, unknown> }).entries.set(machineId, entry)
        return entry
      })
    try {
      const [shared, busy] = [vi.fn(), vi.fn()]
      await pool.acquire('m1', 'env', select, sink(), shared)
      await pool.acquireIsolated('m1', 'env', select, sink(), busy)
      const [background] = [...(pool as unknown as { busyIsolated: Map<string, Set<{ denied(id: string): void }>> }).busyIsolated.get('m1')!]
      background.denied('m1')
      expect(shared.mock.calls).toEqual([[4404, 'E2E_DENIED']])
      expect(busy.mock.calls).toEqual([[4404, 'E2E_DENIED']])

      // Nor does the window's outlive the backend's word that the machine was deleted.
      pub = 'old'
      const open = vi.fn()
      await pool.acquire('m1', 'env', select, sink(), open)
      ;(background as unknown as { backOff(id: string, error: unknown): void }).backOff('m1', new RelayConnectError('NOT_YOUR_MACHINE', undefined, undefined, 'deleted'))
      expect(open.mock.calls).toEqual([[4404, 'NO_PEER_LINK']])

      // Nor a key taken out here whose pin could not be removed; another machine's stays.
      pub = 'old'
      const kept = vi.fn()
      await pool.acquire('m1', 'env', select, sink(), kept)
      pool.cutKey('other')
      expect(kept).not.toHaveBeenCalled()
      pool.cutKey('old')
      expect(kept.mock.calls).toEqual([[4404, 'NO_PEER_LINK']])

      pub = 'next'
      await pool.acquire('m1', 'env', select, sink(), shared)
      pub = 'another'
      const dials = dialSpy.mock.calls.length
      await pool.acquire('m1', 'env', select, sink(), vi.fn())
      expect(dialSpy).toHaveBeenCalledTimes(dials + 1)
      expect(shared).toHaveBeenLastCalledWith(1012, 'RELAY_CLOSED')
    } finally { dialSpy.mockRestore() }
  })

  // WebSocket roadmap Phase 1 item 6. The shelf held 4 per machine, and one more was torn down with no close frame, so
  // the backend logged it as a dropped connection (1006) like any network failure, and nothing counted overflows.
  it('the shelf keeps 8 warm background sessions per machine, and closes one more cleanly saying why', async () => {
    const pool = new RemoteRelayPool(...ctorArgs)
    const made: Array<{ ws: { close: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }; lingerTimer: ReturnType<typeof setTimeout> | null }> = []
    const dialSpy = vi.spyOn(RemoteRelayPool.prototype as unknown as { connect: (machineId: string) => Promise<unknown> }, 'connect')
      .mockImplementation(async function (this: unknown, machineId: string) {
        const entry = fakeEntry({ attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } })
        made.push(entry as unknown as typeof made[number])
        ;(this as { entries: Map<string, unknown> }).entries.set(machineId, entry)
        return entry
      })
    try {
      const sessions = []
      for (let i = 0; i < 9; i++) sessions.push(await pool.acquireIsolated('m1', 'env', select, sink(), vi.fn()))
      for (const session of sessions) session.detach()
      expect(pool.idleIsolatedCount('m1')).toBe(8)
      const shut = made.filter((entry) => entry.ws.close.mock.calls.length > 0)
      expect(shut).toHaveLength(1)
      expect(shut[0].ws.close).toHaveBeenCalledWith(1000, 'shelf full')
      expect(made.some((entry) => entry.ws.terminate.mock.calls.length > 0)).toBe(false)
      for (const entry of made) clearTimeout(entry.lingerTimer!)
    } finally {
      pool.close()
      dialSpy.mockRestore()
    }
  })

  // One hourly line for the gateway's relay, whichever pool counted (#5299).
  it('a background pool counts its replies in the window pool\'s one hourly line', async () => {
    const pool = new RemoteRelayPool(...ctorArgs)
    const dialSpy = vi.spyOn(RemoteRelayPool.prototype as unknown as { connect: (machineId: string) => Promise<unknown> }, 'connect')
      .mockImplementation(async function (this: unknown, machineId: string) {
        const entry = fakeEntry({ attached: new Set(), sink: null, ws: { send: vi.fn(), close: vi.fn(), terminate: vi.fn() }, viewers: { reset: vi.fn(), close: vi.fn() } })
        ;(this as { entries: Map<string, unknown> }).entries.set(machineId, entry)
        return entry
      })
    try {
      const session = await pool.acquireIsolated('m1', 'env', select, sink(), vi.fn())
      session.detach()
      const shelved = (pool as unknown as { idleIsolated: Map<string, unknown[]> }).idleIsolated.get('m1')![0]
      const counts = (owner: unknown) => (owner as { replyCounts?: unknown }).replyCounts
      expect(counts(pool)).toBeInstanceOf(HourlyCounts)
      expect(counts(shelved)).toBe(counts(pool))
    } finally {
      pool.close()
      dialSpy.mockRestore()
    }
  })

  it('a failed background dial is answered from the failure for the cooldown, not re-dialled per poll', async () => {
    vi.useFakeTimers()
    try {
      const pool = new RemoteRelayPool(...ctorArgs, { dialCooldownMs: 30_000 }) as unknown as {
        connect: (machineId: string, env: string, frame: unknown) => Promise<unknown>
        dial: (...args: unknown[]) => Promise<unknown>
      }
      const dial = vi.spyOn(pool, 'dial').mockRejectedValue(new Error('NO_PEER_LINK'))
      await expect(pool.connect('m1', 'env', select)).rejects.toThrow('NO_PEER_LINK')
      expect(dial).toHaveBeenCalledTimes(1)
      // Inside the cooldown: same rejection, no new dial.
      vi.advanceTimersByTime(10_000)
      await expect(pool.connect('m1', 'env', select)).rejects.toThrow('NO_PEER_LINK')
      expect(dial).toHaveBeenCalledTimes(1)
      // Past it: a fresh attempt.
      vi.advanceTimersByTime(25_000)
      await expect(pool.connect('m1', 'env', select)).rejects.toThrow('NO_PEER_LINK')
      expect(dial).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the window pool backs a failed machine off, but an explicit redial always gets a fresh dial', async () => {
    const pool = new RemoteRelayPool(...ctorArgs) as unknown as {
      connect: (machineId: string, env: string, frame: unknown) => Promise<unknown>
      dial: (...args: unknown[]) => Promise<unknown>
    }
    const dial = vi.spyOn(pool, 'dial').mockRejectedValue(new Error('relay connect timed out'))
    await expect(pool.connect('m1', 'env', select)).rejects.toThrow()
    // The app's next select a moment later is answered from the failure (remoteRelayRefusal.spec.ts).
    await expect(pool.connect('m1', 'env', select)).rejects.toThrow()
    expect(dial).toHaveBeenCalledTimes(1)
    // A redial the app asks for explicitly is dialled at once.
    await expect(pool.connect('m1', 'env', { ...select, payload: { ...select.payload, forceReconnect: true } })).rejects.toThrow()
    expect(dial).toHaveBeenCalledTimes(2)
  })
})

// The viewing machine's side of an agent browser's stream (core/browserStreams.ts on the agent's): it keeps the route
// it opened on. A terminal survives a move through its resync and keyframe; VNC has neither, so a moved stream would
// corrupt, and these streams are kept out of every piece of code that moves terminal streams.
describe('RemoteRelayPool carries agent browser streams on the route they opened on', () => {
  const STREAM = '00000000-0000-4000-8000-0000000000e1'
  const pool = new RemoteRelayPool(
    { accessToken: async () => 'unused' } as never,
    'ws://unused',
    { pub: new Uint8Array(), priv: new Uint8Array() } as never,
    { pin: () => {}, get: () => null, pinnedKey: () => undefined, gone: () => new Set() } as never,
  ) as unknown as {
    sessionFor: (machineId: string, entry: ReturnType<typeof fakeEntry>) => { send: (frame: Record<string, unknown>) => Promise<void>; sendBinary: (clear: Record<string, unknown>) => Promise<void> }
    noteBrowserResponse: (entry: ReturnType<typeof fakeEntry>, frame: Record<string, unknown>) => void
    handleP2pData: (entry: ReturnType<typeof fakeEntry>, data: unknown) => void
    demoteP2p: (machineId: string, entry: ReturnType<typeof fakeEntry>, reason: string) => void
    promoteShadow: (machineId: string, entry: ReturnType<typeof fakeEntry>, shadow: ReturnType<typeof fakeP2p>) => Promise<void>
    promoteOpenStreams: (machineId: string, entry: ReturnType<typeof fakeEntry>) => void
    entries: Map<string, ReturnType<typeof fakeEntry>>
  }
  const screen = { kind: TerminalBinaryKind.browser, streamId: STREAM, seq: 1, compressed: false, bytes: new Uint8Array([1]) }
  const sent = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(([raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw))
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks() })

  /** A stream opened through `entry`, its result arrived. */
  async function opened(entry: ReturnType<typeof fakeEntry>, streamId = STREAM, requestId = `r-${streamId}`) {
    await pool.sessionFor('m1', entry).send({ type: 'agent_browser_open', payload: { requestId, agentId: 'a1' } })
    pool.noteBrowserResponse(entry, { type: 'agent_browser_open_result', payload: { requestId, streamId } })
  }

  it('a browser stream opened while p2p is up uses it', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p })
    await opened(entry)
    await pool.sessionFor('m1', entry).sendBinary(screen)
    await pool.sessionFor('m1', entry).send({ type: 'agent_browser_ack', payload: { streamId: STREAM, bytes: 65536 } })
    expect(sent(p2p.send).map(frame => frame.type)).toEqual(['agent_browser_open', 'agent_browser_ack'])
    expect(p2p.sendWithBackpressureRetry).toHaveBeenCalledTimes(1)
    expect(entry.ws.send).not.toHaveBeenCalled()
  })

  it('a browser stream opened while p2p is down uses the relay and stays there when p2p comes up', async () => {
    const entry = fakeEntry()
    await opened(entry)
    const p2p = fakeP2p()
    Object.assign(entry, { p2p })
    pool.promoteOpenStreams('m1', entry)
    await pool.sessionFor('m1', entry).sendBinary(screen)
    await pool.sessionFor('m1', entry).send({ type: 'agent_browser_close', payload: { streamId: STREAM } })
    expect(p2p.send).not.toHaveBeenCalled()
    expect(p2p.sendWithBackpressureRetry).not.toHaveBeenCalled()
    expect(entry.ws.send).toHaveBeenCalledTimes(3)
  })

  it('a browser stream is never sent terminal_resync', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p })
    await opened(entry)
    pool.promoteOpenStreams('m1', entry)
    pool.demoteP2p('m1', entry, 'peer_failed')
    const frames = [...sent(p2p.send), ...sent(entry.ws.send)]
    expect(frames.filter(frame => frame.type === 'terminal_resync')).toEqual([])
    expect(entry.streams.size).toBe(0)
  })

  it('when p2p drops, the app gets agent_browser_close with reason route, and the machine gets a close over the relay', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p })
    await opened(entry)
    Object.assign(entry, { p2p: null })
    await opened(entry, '00000000-0000-4000-8000-0000000000e2')
    Object.assign(entry, { p2p })
    pool.demoteP2p('m1', entry, 'peer_failed')
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({ type: 'agent_browser_close', payload: { streamId: STREAM, reason: 'route' } })
    expect(sent(entry.ws.send).filter(frame => frame.type === 'agent_browser_close')).toEqual([{ type: 'agent_browser_close', payload: { streamId: STREAM } }])
    // Never moved: what the app sends for it goes nowhere near the dead link, and the relayed stream is untouched.
    await pool.sessionFor('m1', entry).sendBinary({ ...screen, streamId: '00000000-0000-4000-8000-0000000000e2' })
    expect(entry.sink.sendFrame).toHaveBeenCalledTimes(1)
  })

  it('a result that comes back after its open\'s link went is closed with reason route at once', async () => {
    const p2p = fakeP2p()
    const entry = fakeEntry({ p2p })
    await pool.sessionFor('m1', entry).send({ type: 'agent_browser_open', payload: { requestId: 'late', agentId: 'a1' } })
    pool.demoteP2p('m1', entry, 'peer_failed')
    pool.noteBrowserResponse(entry, { type: 'agent_browser_open_result', payload: { requestId: 'late', streamId: STREAM } })
    expect(entry.sink.sendFrame).toHaveBeenCalledWith({ type: 'agent_browser_close', payload: { streamId: STREAM, reason: 'route' } })
    expect(entry.browserStreams.size).toBe(0)
  })

  it('a promote to a direct channel closes the old channel\'s browser streams with reason route at the swap, and an abandoned promote closes none', async () => {
    vi.useFakeTimers()
    try {
      const old = fakeP2p({ sessionId: 'old-session' })
      const shadow = fakeP2p({ sessionId: 'shadow-session' })
      // Abandoned: the drain of a terminal stream times out, and the old channel is untouched.
      const abandoned = fakeEntry({ p2p: old, upgradeShadow: shadow, p2pStreams: new Set(['terminal-1']) })
      pool.entries.set('m1', abandoned)
      await opened(abandoned)
      const giveUp = pool.promoteShadow('m1', abandoned, shadow)
      await vi.advanceTimersByTimeAsync(5_000)
      await giveUp
      expect(abandoned.sink.sendFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'agent_browser_close' }))
      expect(abandoned.browserStreams.get(STREAM)).toBe(old)
      // Cut over: the close is at the swap, before the promote goes out.
      const entry = fakeEntry({ p2p: old, upgradeShadow: shadow })
      pool.entries.set('m1', entry)
      await opened(entry)
      const promoted = pool.promoteShadow('m1', entry, shadow)
      expect(entry.sink.sendFrame).toHaveBeenCalledWith({ type: 'agent_browser_close', payload: { streamId: STREAM, reason: 'route' } })
      const relayed = sent(entry.ws.send).map(frame => frame.type)
      expect(relayed.indexOf('agent_browser_close')).toBeLessThan(relayed.indexOf('p2p_promote'))
      entry.upgradeWaitResolve!()
      await promoted
      expect(entry.browserStreams.size).toBe(0)
    } finally {
      pool.entries.delete('m1')
      vi.useRealTimers()
    }
  })

  it('a browser stream\'s bytes from the direct link reach the app', () => {
    const entry = fakeEntry({ crypto: { decryptTerminal: () => screen } })
    pool.handleP2pData(entry, Buffer.from([1, 2, 3]))
    expect(entry.sink.sendBinary).toHaveBeenCalledTimes(1)
  })
})

describe('RemoteRelayPool and agent browser frames from the relay', () => {
  const machineId = 'abcdabcdabcdabcdabcdabcdabcdabcd'
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

  /** A real relay socket and the remote machine's E2EE session behind it, as remoteRelayRestart.spec.ts builds them.
   *  [onClosed] hears the window's close; `server()` is the relay's end of the socket. */
  async function relayed(onClosed: (code: number, reason: string) => void = () => {}) {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>(resolve => wss.once('listening', resolve))
    let socket: WebSocket | null = null
    const manager = new E2eeManager({ machineId, isConnected: () => true, sendTo: (_id: string, frame: unknown) => socket?.send(JSON.stringify(frame)) })
    const self = newIdentity()
    manager.trustPeer({ pub: b64e(self.pub), kind: 'machine', machineId: '12341234123412341234123412341234', label: 'test client' })
    const store = new E2eeStore(); store.init()
    const peers = new MachinePeerStore(); peers.pin(machineId, b64e(store.getIdentity().pub), 'test remote')
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never, `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, self, peers, { p2p: false })
    wss.on('connection', ws => {
      socket = ws
      ws.on('message', raw => {
        const frame = JSON.parse(raw.toString()) as { type: string }
        if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
        else if (frame.type === 'e2e_hello') manager.handleFrame('remote-1', frame)
      })
    })
    cleanups.push(async () => {
      pool.invalidate(machineId)
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    })
    const inbox: Array<{ type: string; payload?: Record<string, unknown> }> = []
    await pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } }, { sendFrame: frame => { inbox.push(frame as never); return true }, sendBinary: () => true }, onClosed)
    return { inbox, server: () => socket!, push: (frame: unknown) => socket!.send(JSON.stringify(frame)), seal: (type: string, payload: Record<string, unknown>) => manager.wrapTarget('remote-1', type, payload), broadcast: (frame: { type: string; [key: string]: unknown }) => manager.wrapUp(frame) }
  }

  // The window's close reason (localWsServer.ts) is read by code on the Desktop: a relay's words never become it (#5366).
  it('a close after the session is up says a known code or RELAY_CLOSED (#5366)', async () => {
    const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)
    for (const [code, reason, expected] of [
      [4000, OUTSIDE.slice(0, 120), 'RELAY_CLOSED'],
      [4403, 'NOT_YOUR_MACHINE', 'NOT_YOUR_MACHINE'],
      [4000, '', 'RELAY_CLOSED'],
    ] as const) {
      const onClosed = vi.fn()
      const r = await relayed(onClosed)
      r.server().close(code, reason)
      await vi.waitFor(() => expect(onClosed).toHaveBeenCalled())
      expect(onClosed.mock.calls).toEqual([[code, expected]])
    }
  })

  it('an unsealed agent_browser stream frame from the relay is refused', async () => {
    const r = await relayed()
    for (const type of ['agent_browser_open_result', 'agent_browser_close', 'agent_browser_open', 'agent_browser_ack']) r.push({ type, payload: { requestId: 'r', streamId: 'forged' } })
    r.push(r.seal('agent_browser_close', { streamId: 'real', reason: 'agent' }))
    await vi.waitFor(() => expect(r.inbox.some(frame => frame.type === 'agent_browser_close')).toBe(true))
    expect(r.inbox.filter(frame => frame.type.startsWith('agent_browser_'))).toEqual([{ type: 'agent_browser_close', payload: { streamId: 'real', reason: 'agent' } }])
  })

  // The app is handed relayed frames opened, so only here can one the relay made up be told from the computer's own (#6057).
  it('a message_outcome in the clear from the relay is refused; a sealed one passes', async () => {
    const r = await relayed()
    const outcome = (state: string) => ({ type: 'message_outcome', agentId: 'a1', dbSessionId: 'a1', payload: { messageId: '0f0e0d0c-0b0a-4908-8706-050403020100', state } })
    r.push(outcome('sent'))
    r.push({ type: 'message_outcome', agentId: 'a1' })
    r.push(r.broadcast(outcome('refused')))
    r.push({ type: 'agent_browser_transport_error', payload: { code: 'RATE' } })
    await vi.waitFor(() => expect(r.inbox.some(frame => frame.type === 'agent_browser_transport_error')).toBe(true))
    expect(r.inbox.filter(frame => frame.type === 'message_outcome')).toEqual([outcome('refused')])
  })

  it('agent_browser_transport_error sent to this viewing machine reaches the app', async () => {
    const r = await relayed()
    r.push({ type: 'agent_browser_transport_error', payload: { code: 'RATE' } })
    await vi.waitFor(() => expect(r.inbox).toContainEqual({ type: 'agent_browser_transport_error', payload: { code: 'RATE' } }))
  })
})

describe('RemoteRelayPool and a machine that is not linked', () => {
  it('says why when the account’s list does, at each select and without a wait', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let why: string | null = 'MACHINE_REMOVED'
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never, 'ws://127.0.0.1:1', newIdentity(),
      new MachinePeerStore(), { p2p: false, unlinkedWhy: () => { if (why === 'unreadable') throw new Error(why); return why } })
    const machineId = 'd'.repeat(32)
    const select = { type: 'machine_select', payload: { machineId } }
    const sink = { sendFrame: () => true, sendBinary: () => true }
    await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ message: 'MACHINE_REMOVED', closeCode: 4404 })
    why = 'MACHINE_SET_UP_AGAIN'
    await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ message: 'MACHINE_SET_UP_AGAIN', closeCode: 4404 })
    await expect(pool.acquireIsolated(machineId, 'prod', select, sink, () => {})).rejects.toMatchObject({ message: 'MACHINE_SET_UP_AGAIN', closeCode: 4404 })
    for (const none of [null, 'unreadable']) {
      why = none
      await expect(pool.acquire(machineId, 'prod', select, sink, () => {})).rejects.toThrow('NO_PEER_LINK')
    }
  })
})

describe('RemoteRelayPool when a machine denies this one', () => {
  const machineId = 'cdefcdefcdefcdefcdefcdefcdefcdef'
  const pins = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers.json')
  const torn = '[{"machineId":"' + machineId
  afterEach(() => { vi.restoreAllMocks(); rmSync(pins, { force: true }) })

  /** One dial through a relay whose machine denies this one; `onHello` runs as the hello reaches it. Settles as
   *  `acquire` does. */
  async function deniedDial(peers: MachinePeerStore, opts: { onHello?: () => void; expectsTrust?: (machineId: string, pub: string) => boolean } = {}): Promise<unknown> {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>(resolve => wss.once('listening', resolve))
    wss.on('connection', ws => ws.on('message', raw => {
      const frame = JSON.parse(raw.toString()) as { type: string }
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
      else if (frame.type === 'e2e_hello') {
        opts.onHello?.()
        ws.send(JSON.stringify({ type: 'e2e_denied' }))
      }
    }))
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, newIdentity(), peers,
      { p2p: false, ...(opts.expectsTrust ? { expectsTrust: opts.expectsTrust } : {}) })
    try {
      return await pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } },
        { sendFrame: () => true, sendBinary: () => true }, () => {})
    } finally {
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    }
  }

  it.each([['MACHINE_SET_UP_AGAIN', [4404, 'MACHINE_SET_UP_AGAIN']], [null, [undefined, 'E2EE_WELCOME_INVALID']]])('a machine that answers with another key than its pin, the log saying %s', async (why, said) => {
    const peers = new MachinePeerStore()
    peers.pin(machineId, b64e(newIdentity().pub), 'box')
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => wss.once('listening', resolve))
    wss.on('connection', (ws) => ws.on('message', (raw) => {
      const { type } = JSON.parse(raw.toString()) as { type: string }
      if (type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
      else if (type === 'e2e_hello') ws.send(JSON.stringify({ type: 'e2e_welcome', payload: {} }))
    }))
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, newIdentity(), peers, { p2p: false, unlinkedWhy: () => why as 'MACHINE_SET_UP_AGAIN' | null })
    try {
      const failed = await pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } },
        { sendFrame: () => true, sendBinary: () => true }, () => {}).catch((e: unknown) => e as RelayConnectError)
      expect([(failed as RelayConnectError).closeCode, (failed as RelayConnectError).message]).toEqual(said)
    } finally {
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })

  it.each([['MACHINE_SET_UP_AGAIN', 0], [null, 0], ['MACHINE_SET_UP_AGAIN', 30_000]])('a machine that answers with another key is not dialled for each select, and at once after a link (the log saying %s, a pool that waits %s ms)', async (why, dialCooldownMs) => {
    const peers = new MachinePeerStore()
    peers.pin(machineId, b64e(newIdentity().pub), 'box')
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => wss.once('listening', resolve))
    let dials = 0
    wss.on('connection', (ws) => { dials++; ws.on('message', (raw) => {
      const { type } = JSON.parse(raw.toString()) as { type: string }
      if (type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
      else if (type === 'e2e_hello') ws.send(JSON.stringify({ type: 'e2e_welcome', payload: {} }))
    }) })
    let now = 1_000
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, newIdentity(), peers, { p2p: false, now: () => now, dialCooldownMs, unlinkedWhy: () => why as 'MACHINE_SET_UP_AGAIN' | null })
    const said = why ?? 'E2EE_WELCOME_INVALID'
    const select = () => expect(pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } },
      { sendFrame: () => true, sendBinary: () => true }, () => {})).rejects.toMatchObject({ message: said })
    try {
      for (let i = 0; i < 5; i++) await select()
      expect(dials).toBe(1)
      now += 1_000
      await select()
      const before = dialCooldownMs ? 1 : 2
      expect(dials).toBe(before)
      peers.pin(machineId, b64e(newIdentity().pub), 'box')
      await select()
      expect(dials).toBe(before + 1)
      // The new key's own first step, not the old one's next.
      now += 1_000
      await select()
      expect(dials).toBe(dialCooldownMs ? before + 1 : 4)
    } finally {
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })

  // The daemon's half of the handshake is the real one, so the session does come up.
  it.each([['unlinked while it is dialled gets no session', false, 'NO_PEER_LINK', 1], ['linked with another key while it is dialled is dialled again by that one', true, 'E2EE_WELCOME_INVALID', 2]])('a machine %s', async (_name, relinked, said, dials) => {
    const manager = new E2eeManager({ machineId, isConnected: () => true, sendTo: (_id: string, frame: unknown) => socket?.send(JSON.stringify(frame)) })
    const selfIdentity = newIdentity()
    manager.trustPeer({ pub: b64e(selfIdentity.pub), kind: 'machine', machineId: '12341234123412341234123412341234', label: 'self' })
    const store = new E2eeStore(); store.init()
    let socket: WebSocket | null = null
    let hellos = 0
    const peers = new MachinePeerStore()
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => wss.once('listening', resolve))
    wss.on('connection', (ws) => { socket = ws; ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as { type: string }
      if (frame.type === 'machine_select') ws.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
      else if (frame.type === 'e2e_hello') {
        hellos++
        if (relinked) peers.pin(machineId, b64e(newIdentity().pub), 'box'); else peers.unlink(machineId)
        manager.handleFrame('c1', frame)
      }
    }) })
    peers.pin(machineId, b64e(store.getIdentity().pub), 'box')
    const pool = new RemoteRelayPool({ accessToken: async () => 'fixture-token' } as never,
      `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, selfIdentity, peers, { p2p: false })
    try {
      await expect(pool.acquire(machineId, 'prod', { type: 'machine_select', payload: { machineId } },
        { sendFrame: () => true, sendBinary: () => true }, () => {})).rejects.toThrow(said)
      expect(hellos).toBe(dials)
      await vi.waitFor(() => expect(wss.clients.size).toBe(0)) // no socket is left behind
    } finally {
      for (const ws of wss.clients) ws.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })

  const pinned = (): MachinePeerStore => {
    const peers = new MachinePeerStore()
    peers.pin(machineId, b64e(newIdentity().pub), 'test remote')
    return peers
  }

  // The denial is handled in the socket's message handler, which nothing above catches: a pin file that became
  // unreadable during the dial (an older build writing it in place) is said, and the dial answers as for any denial.
  it('a pin that cannot be dropped is said, and the relay goes on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(deniedDial(pinned(), { onHello: () => writeFileSync(pins, torn) })).rejects.toThrow('E2E_DENIED')
    expect(warn).toHaveBeenCalledWith('[relay] could not drop the pin of a machine that denied this one: StateFileUnreadable')
    expect(readFileSync(pins, 'utf8')).toBe(torn)
  })

  // A file system error's message names the file's full path, home folder and all.
  it('a pin that cannot be dropped for another reason is said by its code alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const peers = pinned()
    vi.spyOn(peers, 'unlink').mockImplementation(() => { throw Object.assign(new Error(`EACCES: permission denied, open '${pins}'`), { code: 'EACCES' }) })
    await expect(deniedDial(peers)).rejects.toThrow('E2E_DENIED')
    expect(warn).toHaveBeenCalledWith('[relay] could not drop the pin of a machine that denied this one: EACCES')
  })

  // The device key log is read in the same handler: one that cannot be read ended the gateway.
  it('a device log that cannot be read expects no trust: the pin goes as for any denial, and that is said', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const peers = pinned()
    const expectsTrust = (): boolean => { throw new StateFileUnreadable('devlog.json', 'not valid JSON') }
    await expect(deniedDial(peers, { expectsTrust })).rejects.toThrow('E2E_DENIED')
    expect(peers.get(machineId)).toBeNull()
    expect(warn).toHaveBeenCalledWith('[relay] could not tell whether a machine that denied this one will trust it: StateFileUnreadable')
  })
})
