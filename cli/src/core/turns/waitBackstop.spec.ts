import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OtherStream } from '../engines/otherStreams.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { WaitWatch } from '../../engines/otherEngines.js'
import { createWaitBackstop, type WaitBackstopDeps } from './waitBackstop.js'

const IDLE = 'idle', RUNS = 'runs', NEITHER = 'neither'
// An engine's declared watch, as agy's (engines/agy/contract.ts AGY_WAIT_WATCH), on readings of its own.
const WATCH: WaitWatch = {
  idle: (capture) => capture === IDLE, runs: (capture) => capture === RUNS, lines: 60,
  everyMs: 15_000, slowAfterMs: 600_000, slowEveryMs: 60_000, limitMs: 600_000,
}
const MIN = 60_000

function setup(over: Partial<WaitBackstopDeps> = {}) {
  // The engine's stream, as the core holds it: its close is its worker's, which says what the normalizer emits closing.
  const normalizer = { turnOpen: true } as { turnOpen: boolean }
  // The sessions whose pane asks the person something (core/questions.ts openQuestions).
  const asked = new Set<string>()
  const close = vi.fn(async () => { normalizer.turnOpen = false; return [{ type: 'turn_ended' as const, payload: {} }] })
  const deps: WaitBackstopDeps = {
    streams: { get: (sessionId) => sessionId === 's1' ? normalizer as unknown as OtherStream : undefined, close },
    bySession: (sessionId) => sessionId === 's1' ? ({ agentId: 'a1', sessionId: 's1', engine: 'agy' } as RegisteredSession) : undefined,
    captureTerminal: vi.fn(async () => IDLE),
    drain: vi.fn(async () => {}),
    emit: vi.fn(),
    asks: (sessionId) => asked.has(sessionId),
    ...over,
  }
  return { deps, normalizer, close, asked, backstop: createWaitBackstop(deps) }
}

describe('the wait backstop: a turn whose engine said it still waits', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('stays open while the pane shows something running, however long: a 30-minute timer is one turn', async () => {
    const { deps, backstop } = setup({ captureTerminal: vi.fn(async () => RUNS) })
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(deps.emit).not.toHaveBeenCalled()
    // Every 15 s for ten minutes, then once a minute.
    expect(deps.captureTerminal).toHaveBeenCalledTimes(40 + 20)
    expect(deps.captureTerminal).toHaveBeenCalledWith('a1', 60)
    // Its final Stop ends it, once, and the watch with it.
    backstop.clearWaitWatch('s1')
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(60)
    expect(deps.emit).not.toHaveBeenCalled()
  })

  it('closes a turn whose pane reads idle with nothing running: the final Stop that never came', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, close, backstop } = setup()
    vi.mocked(deps.captureTerminal).mockResolvedValueOnce(RUNS).mockResolvedValue(IDLE)
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.emit).not.toHaveBeenCalled()
    // One idle reading may be the moment between the tray row going and the wake drawing its work: not yet.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.drain).toHaveBeenCalledWith('s1')
    expect(close).toHaveBeenCalledWith('s1', {})
    expect(deps.emit).toHaveBeenCalledExactlyOnceWith('s1', [{ type: 'turn_ended', payload: {} }])
    expect(log.mock.calls.map((call) => String(call[0]))).toEqual(['[turn] s1 closed by its wait watch · agy · no final Stop arrived'])
  })

  it('closes only at a second idle reading in a row, 15 s after the first in the slow phase too', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, backstop } = setup()
    // Ten minutes running, then idle, running (the wake drawing its work), idle, idle.
    const readings = [...Array(40).fill(RUNS), IDLE, RUNS, IDLE]
    vi.mocked(deps.captureTerminal).mockImplementation(async () => readings.shift() ?? IDLE)
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(40)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(41)
    // The second reading comes 15 s after an idle one, not a minute: the idle reading broken by one running.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(42)
    expect(deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(43)
    expect(deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(44)
    expect(deps.emit).toHaveBeenCalledOnce()
  })

  it('a wait is no work while the pane asks the person: a permission, or a question', async () => {
    const { asked, backstop } = setup({ captureTerminal: vi.fn(async () => RUNS) })
    backstop.armWaitWatch('s1', WATCH)
    expect(backstop.waits('s1')).toBe(true)
    // A wake asks for a permission: the person is waited on, and is told so.
    asked.add('s1')
    expect(backstop.waits('s1')).toBe(false)
    // Answered: the work goes on, still waiting on its timer.
    asked.delete('s1')
    expect(backstop.waits('s1')).toBe(true)
    // A wake asks a question: the same.
    asked.add('s1')
    expect(backstop.waits('s1')).toBe(false)
    await vi.advanceTimersByTimeAsync(5 * MIN)
    asked.delete('s1')
    expect(backstop.waits('s1')).toBe(true)
  })

  it('closes at its limit a pane that reads neither, counted from the first such reading', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, backstop } = setup()
    // Five minutes running, then unreadable and unknown readings: the limit counts from the first of these.
    let reads = 0
    vi.mocked(deps.captureTerminal).mockImplementation(async () => (++reads <= 20 ? RUNS : reads % 2 ? null : NEITHER))
    backstop.armWaitWatch('s1', WATCH)
    // The first such reading at 315 s; from 600 s the pane is read once a minute, so the first past 915 s is at 960 s.
    await vi.advanceTimersByTimeAsync(959_000)
    expect(deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(deps.emit).toHaveBeenCalledOnce()
    expect(log.mock.calls.map((call) => String(call[0]))).toEqual(['[turn] s1 closed by its wait watch · agy · at the wait limit'])
  })

  it('starts the limit over when the pane shows something running again', async () => {
    const { deps, backstop } = setup()
    let reads = 0
    // Nine minutes of neither, one reading running, then neither again.
    vi.mocked(deps.captureTerminal).mockImplementation(async () => (++reads === 37 ? RUNS : NEITHER))
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(9 * MIN + 15_000 + 9 * MIN)
    expect(deps.emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(deps.emit).toHaveBeenCalledOnce()
  })

  it('starts over at each Stop that says it still waits: a run of wakes is one turn', async () => {
    const { deps, backstop } = setup({ captureTerminal: vi.fn(async () => NEITHER) })
    for (let wake = 0; wake < 7; wake++) {
      backstop.armWaitWatch('s1', WATCH)
      await vi.advanceTimersByTimeAsync(9 * MIN)
    }
    expect(deps.emit).not.toHaveBeenCalled()
    // Seven arms at 15 s for nine minutes each: the slow pace is counted from each arm too.
    expect(deps.captureTerminal).toHaveBeenCalledTimes(7 * 36)
  })

  it('says the work goes on from the waiting Stop until a real Stop, or its own close', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, backstop } = setup({ captureTerminal: vi.fn(async () => RUNS) })
    expect(backstop.waits('s1')).toBe(false)
    backstop.armWaitWatch('s1', WATCH)
    expect(backstop.waits('s1')).toBe(true)
    await vi.advanceTimersByTimeAsync(5 * MIN)
    expect(backstop.waits('s1')).toBe(true)
    backstop.clearWaitWatch('s1')
    expect(backstop.waits('s1')).toBe(false)
    vi.mocked(deps.captureTerminal).mockResolvedValue(IDLE)
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(deps.emit).toHaveBeenCalledOnce()
    expect(backstop.waits('s1')).toBe(false)
  })

  it('leaves alone a turn that closed, a session that is gone, and a turn the drain closed', async () => {
    const closed = setup()
    closed.normalizer.turnOpen = false
    closed.backstop.armWaitWatch('s1', WATCH)
    const gone = setup({ bySession: () => undefined })
    gone.backstop.armWaitWatch('s1', WATCH)
    const none = setup()
    none.backstop.armWaitWatch('no-normalizer', WATCH)
    const drained = setup()
    vi.mocked(drained.deps.drain).mockImplementation(async () => { drained.normalizer.turnOpen = false })
    drained.backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(drained.deps.drain).toHaveBeenCalledOnce()
    expect(closed.deps.captureTerminal).not.toHaveBeenCalled()
    expect(gone.deps.captureTerminal).not.toHaveBeenCalled()
    expect(none.deps.captureTerminal).not.toHaveBeenCalled()
    expect(drained.deps.emit).not.toHaveBeenCalled()
    // The drain ended the turn (an Esc step): no wait is left, so no work goes on.
    expect(drained.backstop.waits('s1')).toBe(false)
  })

  it('a close whose drain meets a newer arm leaves the turn, and the newer watch, as they are', async () => {
    let drained: () => void = () => {}
    const { deps, backstop } = setup()
    vi.mocked(deps.drain).mockImplementationOnce(() => new Promise<void>((resolve) => { drained = resolve }))
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(deps.drain).toHaveBeenCalledOnce()
    backstop.armWaitWatch('s1', WATCH)
    drained()
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.emit).not.toHaveBeenCalled()
    expect(backstop.waits('s1')).toBe(true)
  })

  it('says no work goes on once the turn ended between two checks, as Esc ends it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { normalizer, backstop } = setup({ captureTerminal: vi.fn(async () => RUNS) })
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(backstop.waits('s1')).toBe(true)
    normalizer.turnOpen = false
    expect(backstop.waits('s1')).toBe(false)
  })

  it('is cleared by a real Stop, and a new arm replaces the one waiting', async () => {
    const { deps, backstop } = setup()
    backstop.armWaitWatch('s1', WATCH)
    backstop.clearWaitWatch('s1')
    backstop.clearWaitWatch('s1')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.captureTerminal).not.toHaveBeenCalled()
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(10_000)
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deps.captureTerminal).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(deps.captureTerminal).toHaveBeenCalledTimes(1)
  })

  it('a check that ends after a newer arm or a clear does nothing more', async () => {
    let answer: (capture: string) => void = () => {}
    const { deps, backstop } = setup({ captureTerminal: vi.fn(() => new Promise<string>((resolve) => { answer = resolve })) })
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15_000)
    backstop.clearWaitWatch('s1')
    answer(IDLE)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(deps.emit).not.toHaveBeenCalled()
    expect(deps.captureTerminal).toHaveBeenCalledOnce()
  })

  it('a check that fails after a newer arm leaves the newer watch going', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail: (err: Error) => void = () => {}
    const { deps, backstop } = setup()
    vi.mocked(deps.captureTerminal).mockImplementationOnce(() => new Promise<string>((_, reject) => { fail = reject }))
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15_000)
    backstop.armWaitWatch('s1', WATCH)
    fail(new Error('pane gone'))
    await vi.advanceTimersByTimeAsync(0)
    expect(error.mock.calls).toEqual([['[turn] wait watch failed:', 'Error']])
    expect(backstop.waits('s1')).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(deps.emit).toHaveBeenCalledOnce()
  })

  it('reports a check that fails, and stops', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps, backstop } = setup()
    vi.mocked(deps.captureTerminal).mockRejectedValueOnce(new Error('pane gone')).mockRejectedValueOnce('tmux down')
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15_000)
    backstop.armWaitWatch('s1', WATCH)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(error.mock.calls).toEqual([['[turn] wait watch failed:', 'Error'], ['[turn] wait watch failed:', 'string']])
    expect(deps.captureTerminal).toHaveBeenCalledTimes(2)
  })
})
