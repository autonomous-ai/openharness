import { describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import { createCancel, createCancelRequest, type CancelDeps } from './cancel.js'

function setup(over: Partial<CancelDeps> = {}) {
  const calls: string[] = []
  const service = { turnEnded: vi.fn() }
  const deps: CancelDeps = {
    resolve: (id) => id === 'a1' ? ({ agentId: 'a1', sessionId: 's1' } as RegisteredSession) : undefined,
    normalizers: { closeTurns: vi.fn((sessionId: string) => { calls.push(`close ${sessionId}`) }) },
    input: { cancel: vi.fn(async () => true), cancelConfirmed: vi.fn(async () => true), stopReadsScreen: vi.fn(() => false) },
    device: () => service,
    stopHeartbeat: vi.fn(),
    questionWatcher: { stop: vi.fn(), linger: vi.fn() },
    mirror: { cancel: vi.fn() },
    turnActivity: { observe: vi.fn(() => { calls.push('observe') }) },
    turnStartedAt: new Map([['s1', 1]]),
    tell: vi.fn(() => { calls.push('tell') }),
    ...over,
  }
  return { deps, service, calls, cancelAgent: createCancel(deps) }
}

describe('cancelling a turn', () => {
  it('closes the turn everywhere and tells input, the device, the heartbeat, questions and the dial', async () => {
    const { deps, service, cancelAgent } = setup()
    expect(await cancelAgent('a1')).toBe(true)
    expect(deps.normalizers.closeTurns).toHaveBeenCalledWith('s1')
    expect(deps.input.cancel).toHaveBeenCalledWith('a1')
    expect(deps.input.cancelConfirmed).not.toHaveBeenCalled()
    expect(service.turnEnded).toHaveBeenCalledWith('a1', true)
    expect(deps.stopHeartbeat).toHaveBeenCalledWith('s1')
    expect(deps.mirror.cancel).toHaveBeenCalledWith('s1')
  })

  // Its key read nothing of the screen, so it isn't known to have closed a question asked (#6141): Claude Code's stays open
  // at Ctrl-C, and a screen unread is Ctrl-C. The question is read as a turn's end reads it, and goes once it is gone.
  it('leaves a question asked to the turn\'s end read, which closes it only once its dialog is gone', async () => {
    const { deps, cancelAgent } = setup()
    await cancelAgent('a1')
    expect(deps.questionWatcher.linger).toHaveBeenCalledExactlyOnceWith('s1', 'turn')
    expect(deps.questionWatcher.stop).not.toHaveBeenCalled()
  })

  it('tells every window the agent is idle now, without a turn_ended that would recap a killed turn', async () => {
    const { deps, calls, cancelAgent } = setup()
    await cancelAgent('a1')
    expect(deps.turnStartedAt.has('s1')).toBe(false)
    expect(deps.turnActivity.observe).toHaveBeenCalledWith('s1', 'turn_ended')
    expect(deps.tell).toHaveBeenCalledExactlyOnceWith('s1')
    expect(calls.slice(-2)).toEqual(['observe', 'tell'])
  })

  it('waits for input to confirm a cancel a stop depends on, and answers with what it said', async () => {
    const { deps, cancelAgent } = setup()
    vi.mocked(deps.input.cancelConfirmed).mockResolvedValueOnce(false)
    expect(await cancelAgent('a1', true)).toBe(false)
    expect(deps.input.cancelConfirmed).toHaveBeenCalledWith('a1')
    expect(deps.input.cancel).not.toHaveBeenCalled()
    await cancelAgent('s9', true)
    expect(deps.input.cancelConfirmed).toHaveBeenLastCalledWith('s9')
  })

  it('cancels by the id it was given when no agent has it, with or without a device', async () => {
    const { deps, service, cancelAgent } = setup()
    await cancelAgent('s9')
    expect(deps.normalizers.closeTurns).toHaveBeenCalledWith('s9')
    expect(deps.input.cancel).toHaveBeenCalledWith('s9')
    expect(service.turnEnded).toHaveBeenCalledWith('s9', true)
    const none = setup({ device: () => undefined })
    expect(await none.cancelAgent('a1')).toBe(true)
  })
})

// Codex's Stop reads its screen before and after its key (#6069): the turn is over only once it says so.
describe('cancelling a turn whose Stop reads its screen', () => {
  const closed = (deps: CancelDeps, service: { turnEnded: unknown }) => ({
    turns: vi.mocked(deps.normalizers.closeTurns).mock.calls.length, device: vi.mocked(service.turnEnded as () => void).mock.calls.length,
    heartbeat: vi.mocked(deps.stopHeartbeat).mock.calls.length, questions: vi.mocked(deps.questionWatcher.stop).mock.calls.length,
    recap: vi.mocked(deps.mirror.cancel).mock.calls.length, idle: vi.mocked(deps.turnActivity.observe).mock.calls.length,
    told: vi.mocked(deps.tell).mock.calls.length, running: deps.turnStartedAt.has('s1'),
  })
  const none = { turns: 0, device: 0, heartbeat: 0, questions: 0, recap: 0, idle: 0, told: 0, running: true }
  const all = { turns: 1, device: 1, heartbeat: 1, questions: 1, recap: 1, idle: 1, told: 1, running: false }
  const reading = () => {
    let stop!: (stopped: boolean) => void
    const t = setup()
    vi.mocked(t.deps.input.stopReadsScreen).mockReturnValue(true)
    vi.mocked(t.deps.input.cancel).mockImplementation(() => new Promise<boolean>((resolve) => { stop = resolve }))
    return { ...t, stop: (stopped: boolean) => stop(stopped) }
  }

  it('closes the turn and tells every window idle only once the Stop says it stopped', async () => {
    const t = reading()
    const cancelled = t.cancelAgent('a1')
    await Promise.resolve()
    expect(closed(t.deps, t.service)).toEqual(none)
    t.stop(true)
    expect(await cancelled).toBe(true)
    expect(closed(t.deps, t.service)).toEqual(all)
    expect(t.calls.slice(-2)).toEqual(['observe', 'tell'])
  })

  it('closes nothing, and every window still reads the agent working, when the Stop did not stop it', async () => {
    const t = reading()
    const cancelled = t.cancelAgent('a1')
    t.stop(false)
    expect(await cancelled).toBe(false)
    expect(closed(t.deps, t.service)).toEqual(none)
  })

  it('answers a stop that depends on it with the key pressed, and closes nothing when it threw', async () => {
    const t = reading()
    vi.mocked(t.deps.input.cancelConfirmed).mockResolvedValueOnce(false)
    expect(await t.cancelAgent('a1', true)).toBe(false)
    expect(closed(t.deps, t.service)).toEqual(all)
    const u = reading()
    vi.mocked(u.deps.input.cancelConfirmed).mockRejectedValueOnce(new Error('no key stops this turn as its screen stands'))
    expect(await u.cancelAgent('a1', true)).toBe(false)
    expect(closed(u.deps, u.service)).toEqual(none)
  })
})

describe('a cancel frame', () => {
  it('interrupts the agent it names by agent id, or by session id, and takes a frame naming neither as nothing', () => {
    const cancel = vi.fn()
    const request = createCancelRequest(cancel)
    request({ agentId: 'a1', sessionId: 's1' })
    request({ sessionId: 's2' })
    request({ agentId: '' })
    request({})
    expect(cancel.mock.calls).toEqual([['a1'], ['s2']])
  })
})
