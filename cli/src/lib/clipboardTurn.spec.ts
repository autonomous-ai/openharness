/** The turns at a computer's one clipboard. The clock is faked, and `performance.now()` moves with it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clipboardTurn, TURN_MAX_MS } from './clipboardTurn.js'

const inAMinute = () => ({ until: performance.now() + 60_000 })

/** A turn's work, which the test ends itself. */
function work() {
  let end!: (answer: string) => void, fail!: (error: Error) => void, turn!: { mine(): boolean; hold(ms: number): void }
  const ended = new Promise<string>((resolve, reject) => { end = resolve; fail = reject })
  const run = vi.fn((given: typeof turn) => { turn = given; return ended })
  return { run, end, fail, mine: () => turn.mine(), hold: (ms: number) => turn.hold(ms) }
}

describe('clipboardTurn', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(async () => {
    // Every test leaves the line free: the next one stands in the same.
    const free = vi.fn(async () => true)
    void clipboardTurn(free, inAMinute())
    expect(free).toHaveBeenCalledOnce()
    await vi.runAllTimersAsync()
    vi.useRealTimers()
  })

  it('goes in the order they came', async () => {
    const a = work(), b = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute())
    expect(a.run).toHaveBeenCalledOnce() // within the call, as nobody holds it
    const second = clipboardTurn(b.run, inAMinute()), third = clipboardTurn(c.run, inAMinute())
    expect(a.mine()).toBe(true)
    a.end('a')
    expect(await first).toBe('a')
    expect(a.mine()).toBe(false)
    expect(b.run).toHaveBeenCalledOnce()
    expect(c.run).not.toHaveBeenCalled()
    const last = clipboardTurn(async () => 'd', inAMinute())
    b.end('b')
    expect(await second).toBe('b')
    c.end('c')
    expect(await Promise.all([third, last])).toEqual(['c', 'd'])
    expect(c.run.mock.invocationCallOrder[0]).toBeGreaterThan(b.run.mock.invocationCallOrder[0]!)
  })

  it('a turn that throws lets the next go', async () => {
    const a = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute())
    const second = clipboardTurn(() => { throw new Error('b, before it waited for anything') }, inAMinute())
    const third = clipboardTurn(c.run, inAMinute())
    const told = Promise.all([expect(first).rejects.toThrow('a'), expect(second).rejects.toThrow('b, before')])
    a.fail(new Error('a'))
    await told
    c.end('c')
    expect(await third).toBe('c')
  })

  it('a turn that hangs lets the next go after 15 s, and mine() is false from then on', async () => {
    const a = work(), b = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute())
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS - 1)
    expect(b.run).not.toHaveBeenCalled()
    expect(a.mine()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(TURN_MAX_MS).toBe(15_000)
    expect(b.run).toHaveBeenCalledOnce()
    expect(a.mine()).toBe(false)
    a.end('a')
    b.end('b')
    expect(await Promise.all([first, second])).toEqual(['a', 'b'])
  })

  it('a turn that hung and ends late takes the turn from nobody', async () => {
    const a = work(), b = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute()), third = clipboardTurn(c.run, inAMinute())
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS)
    a.end('a, late')
    expect(await first).toBe('a, late')
    expect(b.mine()).toBe(true)
    expect(c.run).not.toHaveBeenCalled()
    b.end('b')
    c.end('c')
    expect(await Promise.all([second, third])).toEqual(['b', 'c'])
  })

  it('one that waits past its until is never started and answers null', async () => {
    const a = work(), b = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute())
    const second = clipboardTurn(b.run, { until: performance.now() + 1_000 }), third = clipboardTurn(c.run, inAMinute())
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await second).toBeNull()
    a.end('a')
    c.end('c')
    expect(await Promise.all([first, third])).toEqual(['a', 'c'])
    expect(b.run).not.toHaveBeenCalled()
  })

  it('one whose until is past as it asks is never started, though nobody holds the clipboard', async () => {
    const a = work()
    expect(await clipboardTurn(a.run, { until: performance.now() })).toBeNull()
    expect(a.run).not.toHaveBeenCalled()
  })

  // Both ends fall on one moment, and the turn before it is heard first: a busy event loop does the same with a late timer.
  it('one whose turn comes only as its until passes is never started, and the next goes', async () => {
    const a = work(), b = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute())
    const second = clipboardTurn(b.run, { until: performance.now() + TURN_MAX_MS }), third = clipboardTurn(c.run, inAMinute())
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS)
    expect(await second).toBeNull()
    expect(b.run).not.toHaveBeenCalled()
    expect(c.run).toHaveBeenCalledOnce()
    a.end('a')
    c.end('c')
    expect(await Promise.all([first, third])).toEqual(['a', 'c'])
  })

  it('one whose signal ends its wait is never started, and the next keeps its place', async () => {
    const a = work(), b = work(), c = work(), d = work(), stop = new AbortController()
    const first = clipboardTurn(a.run, inAMinute())
    const second = clipboardTurn(b.run, { ...inAMinute(), signal: stop.signal })
    const third = clipboardTurn(c.run, inAMinute()), fourth = clipboardTurn(d.run, inAMinute())
    stop.abort()
    expect(await second).toBeNull()
    expect(c.run).not.toHaveBeenCalled()
    a.end('a')
    expect(await first).toBe('a')
    expect(c.run).toHaveBeenCalledOnce()
    expect(d.run).not.toHaveBeenCalled()
    c.end('c')
    d.end('d')
    expect(await Promise.all([third, fourth])).toEqual(['c', 'd'])
    expect(b.run).not.toHaveBeenCalled()
  })

  it('a signal that ended before is never started; one that ends during a turn leaves the turn going', async () => {
    const a = work(), b = work(), stop = new AbortController()
    const first = clipboardTurn(a.run, { ...inAMinute(), signal: stop.signal })
    stop.abort()
    expect(a.mine()).toBe(true)
    a.end('a')
    expect(await first).toBe('a')
    expect(await clipboardTurn(b.run, { ...inAMinute(), signal: stop.signal })).toBeNull()
    expect(b.run).not.toHaveBeenCalled()
  })

  it('hold: the caller hears at once, the next goes only after it', async () => {
    const a = work(), b = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute())
    a.hold(1_000)
    a.end('a')
    expect(await first).toBe('a')
    await vi.advanceTimersByTimeAsync(999)
    expect(b.run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(b.run).toHaveBeenCalledOnce()
    b.end('b')
    expect(await second).toBe('b')
  })

  it('hold: one that throws after it asked is held as long', async () => {
    const a = work(), b = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute())
    a.hold(1_000)
    a.fail(new Error('a'))
    await expect(first).rejects.toThrow('a')
    await vi.advanceTimersByTimeAsync(999)
    expect(b.run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(b.run).toHaveBeenCalledOnce()
    b.end('b')
    expect(await second).toBe('b')
  })

  it('hold: one that hangs is held to its 15 s and that much more, however late it ends', async () => {
    const a = work(), b = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute())
    a.hold(1_000)
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS + 500)
    a.end('a')
    expect(await first).toBe('a')
    await vi.advanceTimersByTimeAsync(499)
    expect(b.run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(b.run).toHaveBeenCalledOnce()
    b.end('b')
    expect(await second).toBe('b')
  })

  it('hold: asked once the turn has passed, it keeps nobody', async () => {
    const a = work(), b = work(), c = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(b.run, inAMinute()), third = clipboardTurn(c.run, inAMinute())
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS)
    a.hold(1_000)
    a.end('a')
    expect(await first).toBe('a')
    expect(b.mine()).toBe(true)
    b.end('b')
    expect(await second).toBe('b')
    expect(c.run).toHaveBeenCalledOnce()
    c.end('c')
    expect(await third).toBe('c')
  })

  it('its timers keep no process alive', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const a = work()
    const first = clipboardTurn(a.run, inAMinute()), second = clipboardTurn(async () => 'b', inAMinute())
    a.hold(1_000)
    a.end('a')
    await first
    expect(timers.mock.results.map(({ value }) => (value as NodeJS.Timeout).hasRef())).toEqual([false, false, false]) // the turn's, the wait's, the hold's
    timers.mockRestore()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await second).toBe('b')
  })
})
