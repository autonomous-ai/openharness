import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { agentFrame } from './agentFrame.js'
import { registry, RegistryOwnershipChanged, type RegisteredSession } from './registry.js'
import { createSessionSync, reconcilePass, type SessionSyncDeps } from './sessionSync.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'
import { TerminalAgentReconciler, type TerminalAgentReconcilerDeps } from './terminalAgentReconciler.js'

// A registry write the disk stalls past its deadline fails by design (the product's 5 s bound); no case here means it
// to. A loaded runner expired one (#5240): the deadline, and the clock a write checks it on, are held off the host's.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
beforeEach(() => { deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

function row(overrides: Partial<RegisteredSession> = {}): RegisteredSession {
  return {
    schemaVersion: 2, active: true, agentId: 'agent-a', sessionId: 'session-a', boundAt: 1,
    engine: 'codex', transcriptPath: null, projectDir: 'demo', cwd: null,
    runtimes: [{ backend: 'tmux', paneId: '%16' }], primaryRuntimeKey: 'tmux\u0000%16', tmuxPane: '%16',
    source: null, title: null, model: null, cliVersion: null, processIdentity: null,
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
    ...overrides,
  }
}

function harness(overrides: Partial<SessionSyncDeps> = {}) {
  const deps = {
    terminalAvailable: () => true,
    project: vi.fn((session: RegisteredSession) => agentFrame(session, { selectedModel: null, terminalAvailable: true })),
    send: vi.fn(),
    sendCommander: vi.fn(),
    onUnavailable: vi.fn(),
    onFailed: vi.fn(),
    warn: vi.fn(),
    ...overrides,
  }
  return { ...deps, sync: createSessionSync(deps) }
}

describe('session sync', () => {
  it('keeps an existing pane through registry reload, early metadata sync, and terminal rediscovery', async () => {
    registry.load()
    const opened = (await registry.openProcessAgent({
      agentId: 'restart-agent', engine: 'codex', tmuxPane: '%16',
      processIdentity: { pid: 42, executable: 'codex', startMarker: 'test-process' },
    }))!.entry
    const h = harness({ terminalAvailable: (agentId) => registry.terminalAvailable(agentId) })
    await h.sync(opened)
    expect(h.send).toHaveBeenCalledTimes(1)

    // A daemon restart forgets verification, not the pane or the process. Title/profile updates
    // can arrive before discovery verifies that saved terminal locator again.
    registry.load()
    const restored = registry.byAgent(opened.agentId)!
    expect(restored).toBeDefined()
    expect(registry.terminalAvailable(restored.agentId)).toBe(false)
    await h.sync(restored)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.sendCommander).toHaveBeenLastCalledWith({
      type: 'agent_deleted', payload: { agentId: opened.agentId },
    })

    registry.setTerminalAvailable(restored.agentId, true)
    await h.sync(restored)
    expect(h.send).toHaveBeenCalledTimes(2)
    for (const [frame] of vi.mocked(h.send).mock.calls) {
      expect(frame).toMatchObject({ type: 'agent_synced', payload: { agent: { id: opened.agentId, terminal: { available: true } } } })
    }
    expect(h.warn).not.toHaveBeenCalled()
  })

  it.each([undefined, false])('does not close app panes for an unverified terminal (device=%s)', async (device) => {
    const h = harness({ terminalAvailable: () => false })
    await h.sync(row(), { device })
    expect(h.send).not.toHaveBeenCalled()
    expect(h.project).not.toHaveBeenCalled()
    expect(h.onUnavailable).toHaveBeenCalledWith('agent-a')
    expect(h.sendCommander).toHaveBeenCalledTimes(device === false ? 0 : 1)
  })

  it.each([true, false])('keeps plain terminals out of the dial (available=%s)', async (available) => {
    const h = harness({ terminalAvailable: () => available })
    await h.sync(row({ engine: 'terminal' }))
    expect(h.send).toHaveBeenCalledTimes(available ? 1 : 0)
    expect(h.sendCommander).not.toHaveBeenCalled()
  })

  it('honors app-only updates for a verified agent', async () => {
    const h = harness()
    await h.sync(row(), { device: false })
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent_synced' }))
    expect(h.sendCommander).not.toHaveBeenCalled()
  })

  it('preserves launch-failure reporting and contains projection errors', async () => {
    const h = harness({ project: vi.fn().mockRejectedValue(new TypeError('projection failed')) })
    await h.sync(row({ launch: { state: 'failed', error: 'ENGINE_DID_NOT_START', detail: 'See terminal.' } }))
    expect(h.onFailed).toHaveBeenCalledWith('agent-a', 'See terminal.')
    expect(h.warn).toHaveBeenCalledWith('TypeError')
    expect(h.send).not.toHaveBeenCalled()
    expect(h.sendCommander).not.toHaveBeenCalled()
  })
})

// The 5-min safety pass sent every agent's frame, changed or not: 5,893 `agent_synced` a quiet day at one Desktop
// (#5300). It sends what its own reads changed; a (re)connect still gets every agent.
describe('the safety pass', () => {
  afterEach(() => vi.useRealTimers())

  function pass() {
    const a = row({ agentId: 'agent-a', sessionId: 'session-a', title: 'Fix the build' })
    const b = row({ agentId: 'agent-b', sessionId: 'session-b', title: 'Review the plan' })
    const live = { sessions: [a, b] }
    const sync = vi.fn(), announce = vi.fn()
    const run = (read: () => void = () => {}, all = false) => reconcilePass({
      sessions: () => live.sessions,
      project: (s) => agentFrame(s, { selectedModel: null, terminalAvailable: true }),
      read: async () => { read() },
      look: () => {},
      announceAll: () => all,
      announce,
      sync,
    })
    const told = (spy: typeof sync) => spy.mock.calls.map(([s]) => (s as RegisteredSession).agentId)
    return { a, b, live, run, sync, announce, told }
  }

  it('sends nothing when its reads change nothing, minutes apart', async () => {
    vi.useFakeTimers()
    const { run, sync, announce } = pass()
    await run(() => { vi.advanceTimersByTime(5 * 60_000) })
    expect(sync).not.toHaveBeenCalled()
    expect(announce).not.toHaveBeenCalled()
  })

  it('sends the agent whose frame its reads changed, and one that arrived while it read', async () => {
    const { b, live, run, told, sync } = pass()
    await run(() => { live.sessions = [live.sessions[0], { ...b, title: 'Merge the plan' }] })
    expect(told(sync)).toEqual(['agent-b'])
    sync.mockClear()
    await run(() => { live.sessions = [...live.sessions, row({ agentId: 'agent-c', sessionId: 'session-c' })] })
    expect(told(sync)).toEqual(['agent-c'])
  })

  it('sends an agent whose frame it cannot project, so its sync says why', async () => {
    const { a, live, sync } = pass()
    let fail = false
    await reconcilePass({
      sessions: () => live.sessions,
      project: async (s) => { if (fail && s.agentId === a.agentId) throw new TypeError('x'); return agentFrame(s, { selectedModel: null, terminalAvailable: true }) },
      read: async () => { fail = true },
      look: () => {},
      announceAll: () => false,
      announce: vi.fn(),
      sync,
    })
    expect(sync.mock.calls.map(([s]) => (s as RegisteredSession).agentId)).toEqual(['agent-a'])
  })

  it('announces every agent when a client (re)connects while the pass projects', async () => {
    const { live, sync, announce } = pass()
    let round = 0, connected = false
    await reconcilePass({
      sessions: () => live.sessions,
      project: async (s) => {
        // The second round's first projection: the backend reconnects, and fullReconcile(true) finds this pass running.
        if (round === 2 && s.agentId === 'agent-a') connected = true
        return agentFrame(s, { selectedModel: null, terminalAvailable: true })
      },
      read: async () => { round = 2 },
      look: () => {},
      announceAll: () => connected,
      announce,
      sync,
    })
    expect(announce.mock.calls.map(([s]) => (s as RegisteredSession).agentId)).toEqual(['agent-a', 'agent-b'])
  })

  it('still reads and syncs when a projection throws before it returns a promise', async () => {
    const { a, live, sync } = pass()
    const read = vi.fn(async () => {})
    await reconcilePass({
      sessions: () => live.sessions,
      project: (s) => { if (s.agentId === a.agentId) throw new URIError('x'); return agentFrame(s, { selectedModel: null, terminalAvailable: true }) },
      read,
      look: () => {},
      announceAll: () => false,
      announce: vi.fn(),
      sync,
    })
    expect(read).toHaveBeenCalledOnce()
    expect(sync.mock.calls.map(([s]) => (s as RegisteredSession).agentId)).toEqual(['agent-a'])
  })

  it('announces every agent to a client that (re)connected', async () => {
    const { run, sync, announce, told } = pass()
    await run(() => {}, true)
    expect(told(announce)).toEqual(['agent-a', 'agent-b'])
    expect(sync).not.toHaveBeenCalled()
  })

  // It once waited for that pass, so one that failed, or a tmux that hung, left a client that reconnected with no agent
  // until the next reconnect or safety pass (#5674).
  it.each<[string, () => Promise<never>]>([
    ['fails', async () => { throw new RegistryOwnershipChanged('the owner changed') }],
    ['never ends', () => new Promise<never>(() => {})],
  ])('announces every agent though the discovery pass it asks for %s', async (_what, probe) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked = vi.fn(probe)
    const reconciler = new TerminalAgentReconciler({ current: () => [], backends: [], backendOrder: [], onDiscovered: () => undefined,
      onObserved: () => undefined, onDormant: () => {}, onRemoved: () => {}, probe: asked } satisfies TerminalAgentReconcilerDeps)
    const { live, sync, announce, told } = pass()
    await reconcilePass({
      sessions: () => live.sessions,
      project: (s) => agentFrame(s, { selectedModel: null, terminalAvailable: true }),
      read: async () => {},
      look: () => reconciler.nudge(),
      announceAll: () => true,
      announce,
      sync,
    })
    expect(asked).toHaveBeenCalledOnce()
    expect(told(announce)).toEqual(['agent-a', 'agent-b'])
    reconciler.stop()
    warn.mockRestore()
  })
})
