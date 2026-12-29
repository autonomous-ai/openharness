import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAL_FLAG_METRICS, type DialUsageSink } from '../lib/dialUsageContract.js'
import { QUOTA_CASES } from './__fixtures__/quotaStops.js'
import { QUOTA_TEXT_MAX } from './quotaStop.js'
import { RING_CLEAR_MS, RING_SETTLE_MS, RINGS_KEPT, createRingCounts, failedKindOf, ringRemote } from './ringCounts.js'

const FLAGS = new Set<string>(DIAL_FLAG_METRICS)
const F = { dial_ring_installation_days: 1 }
const CAPACITY = QUOTA_CASES.find((c) => c.row === 'Codex selected model at capacity')!.text

// A sink that tallies each name, holding a flag at 1 as the devices' file does.
function rig() {
  const counts: Record<string, number> = {}
  const sink: Pick<DialUsageSink, 'add'> = {
    add: (metric, n = 1) => {
      counts[metric] = FLAGS.has(metric) ? 1 : (counts[metric] ?? 0) + n
      return true
    },
  }
  const rings = createRingCounts({
    sink,
    now: () => Date.now(),
    after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
  })
  return { rings, counts }
}

describe('ring counts', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('keeps 64 records of each kind, a wait 5 s and a failed turn 30 s at most', () => {
    expect([RING_CLEAR_MS, RING_SETTLE_MS, RINGS_KEPT]).toEqual([5_000, 30_000, 64])
  })

  it('counts a wait closed at 2 s as cleared, decided at the end of the close\'s task', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(2_000)
    rings.waitClosed('q1')
    expect(counts).toEqual({})
    vi.advanceTimersByTime(0)
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, ...F })
  })

  it('counts a wait whose agent has another id since as acted on under that one', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'n1', 'remote', false)
    rings.waitRang('q2', 'b', 'remote', false)
    rings.moved('n1', 'a')
    rings.acted('a')
    for (const key of ['q1', 'q2']) rings.waitClosed(key)
    vi.advanceTimersByTime(0)
    expect(counts).toEqual({ dial_ring_wait_remote: 2, dial_ring_wait_remote_cleared_5s: 1, ...F })
  })

  it('counts a wait still open at 5 s as not cleared, and nothing more at its close', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(4_999)
    expect(counts).toEqual({})
    vi.advanceTimersByTime(1)
    expect(counts).toEqual({ dial_ring_wait_hook: 1, ...F })
    vi.advanceTimersByTime(1_000)
    rings.waitClosed('q1')
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, ...F })
  })

  it.each([
    ['acted on 1 s before the close', (r: ReturnType<typeof rig>['rings']) => {
      vi.advanceTimersByTime(1_000); r.acted('a'); vi.advanceTimersByTime(1_000); r.waitClosed('q1')
    }],
    ['acted on in the close\'s task', (r: ReturnType<typeof rig>['rings']) => {
      vi.advanceTimersByTime(2_000); r.waitClosed('q1'); r.acted('a')
    }],
    ['prompted by the person in the close\'s task', (r: ReturnType<typeof rig>['rings']) => {
      vi.advanceTimersByTime(2_000); r.waitClosed('q1'); r.turnStarted('a', true)
    }],
  ])('counts a wait %s as not cleared', (_name, run) => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    run(rings)
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, ...F })
  })

  it('counts a wait rung while the person was with the agent as not cleared', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', true)
    vi.advanceTimersByTime(2_000)
    rings.waitClosed('q1')
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, ...F })
  })

  it('counts a wait rung twice for one key once', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(1_000)
    rings.waitRang('q1', 'a', 'hook', true)
    vi.advanceTimersByTime(1_000)
    rings.waitClosed('q1')
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, ...F })
  })

  // Its source closed it and asked a new one before the close's task ended: two waits, each its own ring.
  it('counts a wait asked again for its key after its close, before that close was decided, as a second ring', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(1_000)
    rings.waitClosed('q1')
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(0)
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, ...F })
    vi.advanceTimersByTime(RING_CLEAR_MS)
    expect(counts).toEqual({ dial_ring_wait_hook: 2, dial_ring_wait_hook_cleared_5s: 1, ...F })
  })

  it('counts a failed turn whose agent\'s next turn starts at 3 s as cleared, at once', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'harness', 'other', false)
    vi.advanceTimersByTime(3_000)
    rings.turnStarted('a', false)
    expect(counts).toEqual({
      dial_ring_failed_harness: 1, dial_ring_failed_harness_cleared_5s: 1, dial_ring_failed_kind_other: 1, ...F,
    })
  })

  it('counts a failed turn whose next turn starts at 6 s as not cleared', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'harness', 'other', false)
    vi.advanceTimersByTime(6_000)
    rings.turnStarted('a', false)
    expect(counts).toEqual({ dial_ring_failed_harness: 1, dial_ring_failed_kind_other: 1, ...F })
  })

  it('counts a failed turn whose next turn the person started as not cleared', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'harness', 'other', false)
    vi.advanceTimersByTime(3_000)
    rings.turnStarted('a', true)
    expect(counts).toEqual({ dial_ring_failed_harness: 1, dial_ring_failed_kind_other: 1, ...F })
  })

  it('keeps a failed turn whose state left error until 30 s, so a later quota report names its kind', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'listing', 'other', false)
    vi.advanceTimersByTime(2_000)
    rings.errorLeft('a')
    vi.advanceTimersByTime(8_000)
    rings.failedKind('a', 'quota')
    vi.advanceTimersByTime(19_999)
    expect(counts).toEqual({})
    vi.advanceTimersByTime(1)
    expect(counts).toEqual({
      dial_ring_failed_listing: 1, dial_ring_failed_listing_cleared_5s: 1, dial_ring_failed_kind_quota: 1, ...F,
    })
  })

  it('counts a failed turn told twice as one ring of the stronger kind and the first source', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'hook', 'other', false)
    rings.failedRang('a', 'harness', 'quota', false)
    rings.failedRang('a', 'harness', 'capacity', false)
    vi.advanceTimersByTime(RING_SETTLE_MS)
    expect(counts).toEqual({ dial_ring_failed_hook: 1, dial_ring_failed_kind_quota: 1, ...F })
  })

  it('raises an open failed turn\'s kind, and opens none for an agent with no record', () => {
    const { rings, counts } = rig()
    rings.failedKind('a', 'quota')
    vi.runAllTimers()
    expect(counts).toEqual({})
    rings.failedRang('b', 'hook', 'other', false)
    rings.failedKind('b', 'capacity')
    rings.failedKind('b', 'other')
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_failed_hook: 1, dial_ring_failed_kind_capacity: 1, ...F })
  })

  it('counts a failed turn rung while the person was with the agent as not cleared', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'hook', 'other', false)
    rings.failedRang('a', 'hook', 'quota', true)
    vi.advanceTimersByTime(1_000)
    rings.turnStarted('a', false)
    expect(counts).toEqual({ dial_ring_failed_hook: 1, dial_ring_failed_kind_quota: 1, ...F })
  })

  it('settles an agent\'s records at once when it leaves, none cleared', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    rings.failedRang('a', 'hook', 'other', false)
    vi.advanceTimersByTime(1_000)
    rings.waitClosed('q1')
    rings.left('a')
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_failed_hook: 1, dial_ring_failed_kind_other: 1, ...F })
    vi.runAllTimers()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_failed_hook: 1, dial_ring_failed_kind_other: 1, ...F })
  })

  it('keeps a clear decided before the agent left', () => {
    const { rings, counts } = rig()
    rings.failedRang('a', 'listing', 'other', false)
    vi.advanceTimersByTime(2_000)
    rings.errorLeft('a')
    vi.advanceTimersByTime(8_000)
    rings.left('a')
    expect(counts).toEqual({
      dial_ring_failed_listing: 1, dial_ring_failed_listing_cleared_5s: 1, dial_ring_failed_kind_other: 1, ...F,
    })
  })

  it('settles the oldest failed turn first past 64', () => {
    const { rings, counts } = rig()
    for (let i = 0; i <= RINGS_KEPT; i++) rings.failedRang(`a${i}`, 'listing', 'other', false)
    expect(counts).toEqual({ dial_ring_failed_listing: 1, dial_ring_failed_kind_other: 1, ...F })
    rings.turnStarted('a0', false)
    expect(counts.dial_ring_failed_listing).toBe(1)
    rings.stop()
    expect(counts).toEqual({ dial_ring_failed_listing: 65, dial_ring_failed_kind_other: 65, ...F })
  })

  it('settles the oldest wait first past 64', () => {
    const { rings, counts } = rig()
    for (let i = 0; i <= RINGS_KEPT; i++) rings.waitRang(`q${i}`, `a${i}`, 'remote', false)
    expect(counts).toEqual({ dial_ring_wait_remote: 1, ...F })
    rings.waitClosed('q0')
    vi.advanceTimersByTime(0)
    expect(counts).toEqual({ dial_ring_wait_remote: 1, ...F })
    vi.advanceTimersByTime(RING_CLEAR_MS)
    expect(counts).toEqual({ dial_ring_wait_remote: 65, ...F })
  })

  it('holds no timer with no record open', () => {
    const { rings } = rig()
    expect(vi.getTimerCount()).toBe(0)
    rings.waitRang('q1', 'a', 'hook', false)
    rings.failedRang('a', 'hook', 'other', false)
    expect(vi.getTimerCount()).toBe(2)
    rings.waitClosed('q1')
    rings.turnStarted('a', false)
    vi.advanceTimersByTime(0)
    expect(vi.getTimerCount()).toBe(0)
    rings.failedRang('b', 'hook', 'other', false)
    rings.errorLeft('b')
    rings.left('b')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts each open record once at stop, and nothing after', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'harness', false)
    rings.failedRang('b', 'herdr_core', 'capacity', false)
    rings.stop()
    const stopped = { dial_ring_wait_harness: 1, dial_ring_failed_herdr_core: 1, dial_ring_failed_kind_capacity: 1, ...F }
    expect(counts).toEqual(stopped)
    expect(vi.getTimerCount()).toBe(0)
    rings.waitClosed('q1')
    rings.turnStarted('b', false)
    rings.waitRang('q2', 'c', 'hook', false)
    rings.failedRang('c', 'hook', 'other', false)
    rings.stop()
    vi.runAllTimers()
    expect(counts).toEqual(stopped)
  })

  it('counts a wait closed in the task of the stop as it stands: cleared', () => {
    const { rings, counts } = rig()
    rings.waitRang('q1', 'a', 'hook', false)
    vi.advanceTimersByTime(1_000)
    rings.waitClosed('q1')
    rings.stop()
    expect(counts).toEqual({ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, ...F })
  })
})

describe('failedKindOf', () => {
  it.each(QUOTA_CASES.filter((c) => c.stop !== null))('reads $row as quota', ({ text, now }) => {
    expect(failedKindOf(text, now)).toBe('quota')
  })

  it('reads Codex\'s capacity text as capacity', () => {
    expect(failedKindOf(CAPACITY, 0)).toBe('capacity')
  })

  it.each([
    ['no text', ''],
    ['an answer quoting the capacity sentence', 'The log says "Selected model is at capacity."'],
    ['the capacity text past the length a stop can have', `${CAPACITY} ${'x'.repeat(QUOTA_TEXT_MAX)}`],
  ])('reads %s as other', (_name, text) => {
    expect(failedKindOf(text, 0)).toBe('other')
  })
})

describe('ringRemote', () => {
  it('is another computer\'s card or a cloud agent', () => {
    expect(ringRemote('far', 'mac-mini')).toBe(true)
    expect(ringRemote('cloud_x')).toBe(true)
    expect(ringRemote('h1')).toBe(false)
  })
})
