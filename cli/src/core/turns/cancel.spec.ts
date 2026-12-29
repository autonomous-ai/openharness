import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import type { StopOver } from '../../lib/sessionInput.js'
import { createCancel, createCancelRequest, type CancelDeps } from './cancel.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** A Stop that came to [over] on a turn open since 1. The funnel closes the turn at an end told, as the real one does. */
function setup(stop: StopOver | 'unsure' = { read: true }, over: Partial<CancelDeps> = {}) {
  const calls: string[] = []
  const service = { turnEnded: vi.fn() }, mirror = { cancel: vi.fn() }
  const turnStartedAt = new Map([['s1', 1]])
  const press = async (_id: string, ended?: (stop: StopOver) => Promise<boolean | void>) => { if (stop === 'unsure') return false; await ended?.(stop); return true }
  const own = {
    resolve: (id: string) => id === 'a1' ? ({ agentId: 'a1', sessionId: 's1' } as RegisteredSession) : undefined,
    normalizers: { closeTurns: vi.fn((sessionId: string) => { calls.push(`close ${sessionId}`) }) },
    input: { cancel: vi.fn(press), cancelConfirmed: vi.fn(press) },
    drain: vi.fn(async (_sessionId: string) => {}),
    // The funnel closes the turn, tells the device its end, and has the mirror clear the dial's tile (core/turns/funnel.ts).
    emit: vi.fn((sessionId: string) => { calls.push('told'); turnStartedAt.delete(sessionId); service.turnEnded(sessionId, true); mirror.cancel(sessionId) }),
    device: () => service,
    stopHeartbeat: vi.fn(),
    questionWatcher: { stop: vi.fn(), linger: vi.fn() },
    mirror,
    turnActivity: { observe: vi.fn(() => { calls.push('observe') }) },
    turnStartedAt,
    tell: vi.fn(() => { calls.push('tell') }),
  } satisfies CancelDeps
  const deps = { ...own, ...over } as typeof own
  const cancelAgent = createCancel(deps)
  /** The Stop, given [ms] on the clock: the Wi-Fi dial's where [confirmed], else the app's. */
  const run = async (id = 'a1', confirmed = false, ms = 1_000) => { const done = cancelAgent(id, confirmed ? 'device' : 'app', confirmed); await vi.advanceTimersByTimeAsync(ms); return done }
  return { deps, service, calls, cancelAgent, run }
}
/** What a Stop's [over] answered: whether the engine's record told the end. */
const answered = async (t: ReturnType<typeof setup>): Promise<boolean | void> => {
  let own: boolean | void = undefined
  t.deps.input.cancel.mockImplementationOnce(async (_id, over) => { own = await over?.({ read: false }); return true })
  await t.run()
  return own
}
const aborted = ['s1', [{ type: 'turn_ended', payload: { aborted: true } }]]

describe('cancelling a turn', () => {
  it('closes the turn everywhere and tells the device, the heartbeat, questions and the dial', async () => {
    const { deps, service, run } = setup()
    expect(await run()).toBe(true)
    expect(deps.input.cancel).toHaveBeenCalledWith('a1', expect.any(Function), 'app')
    expect(deps.input.cancelConfirmed).not.toHaveBeenCalled()
    expect(deps.normalizers.closeTurns).toHaveBeenCalledExactlyOnceWith('s1')
    expect(deps.stopHeartbeat).toHaveBeenCalledWith('s1')
    expect(deps.questionWatcher.stop).toHaveBeenCalledWith('s1')
    expect(deps.turnStartedAt.has('s1')).toBe(false)
    expect(deps.turnActivity.observe).toHaveBeenCalledWith('s1', 'turn_ended')
    expect(deps.tell).toHaveBeenCalledExactlyOnceWith('s1')
  })

  // The engine that writes no line of its end left the row working for its 30 s lease (#6216).
  it('tells the end itself, once, half a second after the Stop, when the engine tells none', async () => {
    const { deps, calls, cancelAgent } = setup()
    const done = cancelAgent('a1')
    await vi.advanceTimersByTimeAsync(400)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(300)
    expect(await done).toBe(true)
    // Its record is read first and last, not all the while.
    expect(deps.drain).toHaveBeenCalledTimes(2)
    expect(deps.emit.mock.calls).toEqual([aborted])
    // Closed first: a line of the engine's that comes later tells no second end.
    expect(calls).toEqual(['close s1', 'told', 'observe', 'tell'])
  })

  it('answers input whether the engine\'s own record told the end', async () => {
    expect(await answered(setup())).toBe(false)
    const told = setup()
    told.deps.drain.mockImplementationOnce(async () => { told.deps.emit('s1') })
    expect(await answered(told)).toBe(true)
    const unseen = setup()
    unseen.deps.turnStartedAt.clear()
    expect(await answered(unseen)).toBe(false)
  })

  // Closed before its own line was read, the turn's end was told by nobody.
  // A second one is a second turn.error on the Wi-Fi device, and a second "done" on the dial.
  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['the engine tells it', (t) => { t.deps.drain.mockImplementationOnce(async () => { t.deps.emit('s1') }) }],
    ['the engine tells it while the Stop still reads the screen', (t) => {
      t.deps.input.cancel.mockImplementationOnce(async (_id, over) => { t.deps.emit('s1'); await over?.({ read: true }); return true })
    }],
    ['the Stop tells it', () => {}],
    ['no turn was open to tell of', (t) => { t.deps.turnStartedAt.clear() }],
    ['the agent, gone since, is told of no more', (t) => { t.deps.emit.mockImplementation(() => {}) }],
  ])('gives the device and the dial one end, when %s', async (_when, arrange) => {
    const t = setup()
    arrange(t)
    await t.run()
    expect([t.service.turnEnded.mock.calls.length, t.deps.mirror.cancel.mock.calls.length, t.deps.stopHeartbeat.mock.calls.length]).toEqual([1, 1, 1])
    expect(t.deps.turnStartedAt.has('s1')).toBe(false)
  })

  it('tells one end for the Stops of two windows at once', async () => {
    const { deps, run } = setup()
    expect(await Promise.all([run(), run()])).toEqual([true, true])
    expect(deps.emit.mock.calls).toEqual([aborted])
  })

  it('leaves the end to the engine\'s own line, read once more before the turn is closed', async () => {
    const t = setup()
    t.deps.drain.mockImplementation(async () => { t.calls.push('own end'); t.deps.turnStartedAt.delete('s1') })
    expect(await t.run()).toBe(true)
    expect(t.deps.emit).not.toHaveBeenCalled()
    expect(t.calls).toEqual(['own end', 'close s1', 'observe', 'tell'])
  })

  it('waits a little for that line, and not on a record that never answers', async () => {
    const late = setup()
    setTimeout(() => late.deps.turnStartedAt.delete('s1'), 220)
    await late.run()
    expect(late.deps.emit).not.toHaveBeenCalled()
    const stuck = setup({ read: true }, { drain: () => new Promise(() => {}) })
    await stuck.run()
    expect(stuck.deps.emit.mock.calls).toEqual([aborted])
    const broken = setup({ read: true }, { drain: async () => { throw new Error('unreadable') } })
    await broken.run()
    expect(broken.deps.emit.mock.calls).toEqual([aborted])
  })

  it('touches nothing of the queued message\'s turn, whether the Stop saw it begin or its line came after', async () => {
    const seen = setup({ read: true, next: true })
    expect(await seen.run()).toBe(true)
    const after = setup()
    after.deps.drain.mockImplementation(async () => { after.deps.turnStartedAt.set('s1', 2) })
    expect(await after.run()).toBe(true)
    for (const t of [seen, after]) {
      expect(t.calls).toEqual([])
      expect([t.deps.emit, t.deps.stopHeartbeat, t.deps.questionWatcher.stop, t.service.turnEnded].map(f => f.mock.calls.length)).toEqual([0, 0, 0, 0])
      expect(t.deps.turnStartedAt.has('s1')).toBe(true)
    }
  })

  it('tells no end where no turn was open, and still has every window read it idle', async () => {
    const { deps, run, calls } = setup()
    deps.turnStartedAt.clear()
    await run()
    expect(deps.emit).not.toHaveBeenCalled()
    expect(calls).toEqual(['close s1', 'observe', 'tell'])
  })

  // Its key read nothing of the screen, so it isn't known to have closed a question asked (#6141).
  it('leaves a question asked to the turn\'s end read, where the Stop read no screen', async () => {
    const { deps, run } = setup({ read: false })
    await run()
    expect(deps.questionWatcher.linger).toHaveBeenCalledExactlyOnceWith('s1', 'turn')
    expect(deps.questionWatcher.stop).not.toHaveBeenCalled()
  })

  // The turn is over only once the Stop says so (#6069).
  it('closes nothing, and every window still reads the agent working, when the Stop did not stop it', async () => {
    const t = setup('unsure')
    expect(await t.run()).toBe(false)
    expect(t.calls).toEqual([])
    expect(t.deps.turnStartedAt.has('s1')).toBe(true)
    expect(t.service.turnEnded).not.toHaveBeenCalled()
  })

  it('answers a stop that depends on it false only where it failed', async () => {
    const t = setup()
    expect(await t.run('a1', true)).toBe(true)
    expect(t.deps.input.cancel).not.toHaveBeenCalled()
    expect(t.deps.normalizers.closeTurns).toHaveBeenCalledOnce()
    t.deps.input.cancelConfirmed.mockRejectedValueOnce(new Error('no key stops this turn as its screen stands'))
    expect(await t.run('a1', true)).toBe(false)
    expect(t.deps.normalizers.closeTurns).toHaveBeenCalledOnce()
  })

  // Whose Stop it was says whether the person's next message may take the place of words it put back (#6252).
  it('tells input whose Stop it is: the app\'s, a dial\'s that waits for no answer, or a program\'s', async () => {
    const { deps, cancelAgent } = setup()
    void cancelAgent('a1', 'program')
    void cancelAgent('a1', 'device')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(deps.input.cancel).toHaveBeenCalledTimes(2)
    expect(deps.input.cancel).toHaveBeenNthCalledWith(1, 'a1', expect.any(Function), 'program')
    expect(deps.input.cancel).toHaveBeenNthCalledWith(2, 'a1', expect.any(Function), 'device')
    expect(deps.input.cancelConfirmed).not.toHaveBeenCalled()
  })

  it('tells the end alone of a turn its Stop ended before its start was recorded', async () => {
    const { deps, cancelAgent } = setup()
    const done = cancelAgent('a1', 'app', false, true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await done).toBe(true)
    expect(deps.input.cancel).not.toHaveBeenCalled()
    expect(deps.emit.mock.calls).toEqual([aborted])
    expect(deps.turnStartedAt.has('s1')).toBe(false)
  })

  // A new conversation is bound as its first turn's start is recorded, which may be while the Stop reads (#6216).
  it('tells the end of the turn of a conversation bound since the Stop came', async () => {
    const agent = { agentId: 'a1', sessionId: '' } as RegisteredSession
    const { deps, run } = setup({ read: true }, { resolve: (id) => id === 'a1' ? { ...agent } : undefined })
    deps.input.cancel.mockImplementationOnce(async (_id, over) => { agent.sessionId = 's1'; await over?.({ read: true }); return true })
    expect(await run()).toBe(true)
    expect(deps.emit.mock.calls).toEqual([aborted])
    expect(deps.turnStartedAt.has('s1')).toBe(false)
  })

  it.each([
    ['is still not known', { agentId: 'a1', sessionId: '' } as RegisteredSession],
    ['went with its agent', undefined],
  ])('tells no end of a turn whose conversation %s once the Stop is over', async (_what, after) => {
    let now: RegisteredSession | undefined = { agentId: 'a1', sessionId: '' } as RegisteredSession
    const { deps, run } = setup({ read: true }, { resolve: () => now })
    deps.input.cancel.mockImplementationOnce(async (_id, over) => { now = after; await over?.({ read: true }); return true })
    expect(await run()).toBe(true)
    expect(deps.emit).not.toHaveBeenCalled()
    expect(deps.turnStartedAt.has('s1')).toBe(true)
  })

  it('cancels by the id it was given when no agent has it, with or without a device', async () => {
    const { deps, service, run } = setup()
    await run('s9')
    expect(deps.normalizers.closeTurns).toHaveBeenCalledWith('s9')
    expect(deps.input.cancel).toHaveBeenCalledWith('s9', expect.any(Function), 'app')
    expect(service.turnEnded).toHaveBeenCalledWith('s9', true)
    expect(await setup({ read: true }, { device: () => undefined }).run()).toBe(true)
  })
})

describe('a cancel frame', () => {
  it('interrupts the agent it names by agent id, or by session id, and takes a frame naming neither as nothing', () => {
    const cancel = vi.fn(async () => true), answer = vi.fn()
    const request = createCancelRequest(cancel), app = { tool: false }
    request({ agentId: 'a1', sessionId: 's1' }, app, answer)
    request({ sessionId: 's2' }, app, answer)
    request({ agentId: '' }, app, answer)
    request({}, app, answer)
    expect(cancel.mock.calls).toEqual([['a1', 'app'], ['s2', 'app']])
  })

  // Whose press it was (#6252): an app's, a phone's or a Desktop's, whichever of them; a dial's on another computer, which its
  // routed frame says; a program's on this computer, whatever its frame says.
  it('says whose Stop it is: an app\'s, a routed dial\'s, or a program\'s here', () => {
    const cancel = vi.fn(async (_id: string, _source: string) => true), answer = vi.fn()
    const request = createCancelRequest(cancel)
    request({ agentId: 'a1' }, { tool: false }, answer)
    request({ agentId: 'a1', source: 'device' }, { tool: false }, answer)
    request({ agentId: 'a1', source: 'program' }, { tool: false }, answer)
    request({ agentId: 'a1', source: 'whatever' }, { tool: false }, answer)
    request({ agentId: 'a1' }, { tool: true }, answer)
    request({ agentId: 'a1', source: 'device' }, { tool: true }, answer)
    request({ agentId: 'a1', source: 'app' }, { tool: true }, answer)
    expect(cancel.mock.calls.map(([, source]) => source)).toEqual(['app', 'device', 'program', 'app', 'program', 'program', 'program'])
  })

  // The dial's Stop from another computer names its request (device/deviceFleet.ts); an app's, and an older computer's, names none.
  it('answers how it ended where the frame names its request, and nothing where it does not', async () => {
    const answer = vi.fn(), cancel = vi.fn(async (id: string) => { if (id === 'broke') throw new Error('x'); return id === 'a1' })
    const request = createCancelRequest(cancel)
    for (const agentId of ['a1', 'a2', 'broke', '']) request({ agentId, requestId: 'r1' }, { tool: false }, answer)
    request({ agentId: 'a1' }, { tool: false }, answer)
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(4))
    expect(cancel).toHaveBeenCalledTimes(4)
    expect(answer.mock.calls.map(([said]) => said.ok).sort()).toEqual([false, false, false, true])
  })
})
