import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import { createForgetSession, type ForgetDeps } from './forget.js'
import { createRelaunchMarks } from '../transcripts/relaunch.js'
import { createShortTurnGuard, type ShortTurnGuard } from '../turns/shortTurnGuard.js'


function setup() {
  const agents = new Map<string, RegisteredSession>([
    ['a1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
    ['s1', { agentId: 'a1', sessionId: 's1', engine: 'claude' } as RegisteredSession],
    ['fresh', { agentId: 'fresh', sessionId: '', engine: 'claude' } as RegisteredSession],
  ])
  // Both sessions held by the short-turn guard: ten back-to-back turns of a second each.
  let at = 0
  const shortTurns = createShortTurnGuard({ now: () => at, log: () => {} })
  for (const session of ['s1', 'other']) for (let i = 0; i < 10; i++) { shortTurns.started(session, session); at += 1_000; shortTurns.ended(session) }
  const deps: ForgetDeps = {
    shortTurns,
    registry: {
      resolve: vi.fn((id: string) => agents.get(id)),
      bySession: vi.fn((id: string) => [...agents.values()].find(row => row.sessionId === id)),
      confirmEngineExit: vi.fn(async id => { for (const [key, row] of agents) if (row.agentId === id) agents.delete(key); return { state: 'confirmed' as const, entry: null } }),
      confirmSessionUnbound: vi.fn(async (id, sessionId) => {
        const row = agents.get(id)!
        agents.delete(sessionId); row.sessionId = ''
        return { state: 'confirmed' as const, entry: structuredClone(row) }
      }),
    },
    stoppedAgents: { save: vi.fn() },
    syncRecapPool: vi.fn(),
    normalizers: { forget: vi.fn() },
    forgetAttach: vi.fn(),
    turnStartedAt: new Map([['s1', 1], ['other', 2]]),
    prompts: new Map([['a1', 'Fix it'], ['other', 'Keep me']]),
    neverFoldedHistory: new Set(['s1', 'other']),
    replayedFirstTurn: new Set(['s1', 'other']),
    clearAgyIdleWatch: vi.fn(),
    cursorDiscovery: { remove: vi.fn() },
    runtimeProfiles: { forget: vi.fn() },
    watcher: { removeSession: vi.fn(async () => {}) },
    stopHeartbeat: vi.fn(),
    input: { forget: vi.fn(), rebound: vi.fn() },
    deviceInput: { forget: vi.fn(), rebound: vi.fn() },
    ended: vi.fn(),
    mirror: { forget: vi.fn() },
    clients: { send: vi.fn(), sendCommander: vi.fn() },
  }
  return { deps, forgetSession: createForgetSession(deps) }
}

/** Every per-session store the session must be gone from. */
function expectLetGo(deps: ForgetDeps, sessionId: string, agentId: string) {
  expect(deps.syncRecapPool).toHaveBeenCalled()
  expect(deps.normalizers.forget).toHaveBeenCalledWith(sessionId)
  expect(deps.forgetAttach).toHaveBeenCalledWith(sessionId)
  expect(deps.turnStartedAt.has(sessionId)).toBe(false)
  expect(deps.neverFoldedHistory.has(sessionId)).toBe(false)
  expect(deps.replayedFirstTurn.has(sessionId)).toBe(false)
  expect(deps.turnStartedAt.has('other')).toBe(true)
  const shortTurns = deps.shortTurns as ShortTurnGuard
  expect(shortTurns.holding(sessionId)).toBe(0)
  expect(shortTurns.holding('other')).toBeGreaterThan(0)
  expect(deps.clearAgyIdleWatch).toHaveBeenCalledWith(sessionId)
  expect(deps.cursorDiscovery.remove).toHaveBeenCalledWith(sessionId)
  expect(deps.runtimeProfiles.forget).toHaveBeenCalledWith(sessionId)
  expect(deps.watcher.removeSession).toHaveBeenCalledWith(sessionId)
  expect(deps.stopHeartbeat).toHaveBeenCalledWith(sessionId)
  expect(deps.input.forget).toHaveBeenCalledWith(agentId)
  expect(deps.deviceInput.forget).toHaveBeenCalledWith(agentId)
  expect(deps.mirror.forget).toHaveBeenCalledWith(sessionId)
}

describe('forgetting a session', () => {
  // A Stop during a restart or a move: forgotten first, what the gate holds would be dropped and its sender told nothing.
  it('gives back what the gate holds for a stopped agent before its input is forgotten, and leaves it where the agent stays', async () => {
    const order: string[] = []
    const stopping = setup()
    stopping.deps.refuseHeld = async (id) => { await Promise.resolve(); order.push(`refused ${id}`) }
    vi.mocked(stopping.deps.input.forget).mockImplementation((id) => { order.push(`forgot ${id}`) })
    await createForgetSession(stopping.deps)('a1')
    expect(order).toEqual(['refused a1', 'forgot a1'])
    const staying = setup()
    staying.deps.refuseHeld = vi.fn(async () => {})
    await createForgetSession(staying.deps)('s1', { keepAgent: true })
    expect(staying.deps.refuseHeld).not.toHaveBeenCalled()
  })

  it.each(['unpublished removal', 'replacement after removal', 'empty unbind', 'replacement after unbind'] as const)(
    'retains readers and notifications when publication cannot prove absence: %s', async phase => {
      const { deps, forgetSession } = setup()
      const keepAgent = phase.includes('unbind')
      if (keepAgent) vi.mocked(deps.registry.confirmSessionUnbound).mockResolvedValue({ state: 'confirmed',
        entry: phase === 'empty unbind' ? null : { ...deps.registry.resolve('a1')!, sessionId: 'replacement' } })
      else vi.mocked(deps.registry.confirmEngineExit).mockResolvedValue(phase === 'unpublished removal'
        ? { state: 'not-published' } : { state: 'confirmed', entry: null })
      await expect(forgetSession('a1', { keepAgent })).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(deps.normalizers.forget).not.toHaveBeenCalled()
      expect(deps.watcher.removeSession).not.toHaveBeenCalled()
      expect(deps.clients.send).not.toHaveBeenCalled()
    })

  it('releases an empty binding without looking up an empty conversation', async () => {
    const { deps, forgetSession } = setup()
    await forgetSession('fresh', { keepAgent: true })
    expect(deps.registry.bySession).not.toHaveBeenCalled()
    expect(deps.ended).not.toHaveBeenCalled()
  })
  it.each([false, true])('keeps a replacement session reader acquired after publication, binding-only=%s', async keepAgent => {
    const { deps, forgetSession } = setup()
    const replacement = { agentId: 'replacement', sessionId: 's1', engine: 'claude' } as RegisteredSession
    const publish = keepAgent ? deps.registry.confirmSessionUnbound : deps.registry.confirmEngineExit
    const original = vi.mocked(publish).getMockImplementation()!
    vi.mocked(publish).mockImplementation(async (...args: any[]) => {
      const publication = await (original as (...values: any[]) => Promise<any>)(...args)
      vi.mocked(deps.registry.bySession).mockReturnValue(replacement)
      return publication
    })
    await forgetSession('s1', { keepAgent, agentId: 'a1' })
    expect(deps.normalizers.forget).not.toHaveBeenCalled()
    expect(deps.forgetAttach).not.toHaveBeenCalled()
    expect(deps.watcher.removeSession).not.toHaveBeenCalled()
    expect(deps.mirror.forget).not.toHaveBeenCalled()
    if (!keepAgent) {
      expect(deps.ended).toHaveBeenCalledWith('a1')
      expect(deps.clients.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: true } })
    }
  })
  it('drops the agent\'s kept prompt when the agent goes, and keeps it when only a session is released', async () => {
    const gone = setup()
    await gone.forgetSession('a1')
    expect(gone.deps.prompts.has('a1')).toBe(false)
    expect(gone.deps.prompts.get('other')).toBe('Keep me')
    const kept = setup()
    await kept.forgetSession('a1', { keepAgent: true })
    expect(kept.deps.prompts.get('a1')).toBe('Fix it')
  })

  afterEach(() => { vi.restoreAllMocks() })

  it.each(['bound', 'unbound', 'process'] as const)('archives the proven capture of an unchanged %s agent', async mode => {
    const { deps, forgetSession } = setup()
    const live = deps.registry.resolve(mode === 'unbound' ? 'fresh' : 'a1')!
    if (mode === 'process') live.processIdentity = { pid: 41, startMarker: 'birth', executable: '<engine>' }
    const captured = { ...live, sessionId: 's1', transcriptPath: '/fixture/parent.jsonl', boundAt: 23, source: 'stop-repair' }
    await forgetSession(live.agentId, { captured })
    expect(deps.stoppedAgents.save).toHaveBeenCalledWith(expect.objectContaining(captured))
    expect(deps.registry.confirmEngineExit).toHaveBeenCalledWith(live.agentId, 'remove', undefined)
  })

  it('archives a captured Hermes home with its own mark, never the live row\'s', async () => {
    const { deps, forgetSession } = setup()
    const live = deps.registry.resolve('a1')!
    Object.assign(live, { engine: 'hermes', hermesHome: '/sandbox/agent/.hermes', hermesHomeDerived: true })
    const { hermesHomeDerived: _mark, ...unmarked } = live
    await forgetSession(live.agentId, { captured: { ...unmarked, hermesHome: '/home/u/.hermes/profiles/work' } })
    const archived = vi.mocked(deps.stoppedAgents.save).mock.calls[0]![0]
    expect(archived.hermesHome).toBe('/home/u/.hermes/profiles/work')
    expect(archived.hermesHomeDerived).toBeUndefined()

    // The same home keeps the live row's mark.
    const same = setup()
    const marked = same.deps.registry.resolve('a1')!
    Object.assign(marked, { engine: 'hermes', hermesHome: '/sandbox/agent/.hermes', hermesHomeDerived: true })
    const { hermesHomeDerived: _kept, ...captured } = marked
    await same.forgetSession(marked.agentId, { captured })
    expect(vi.mocked(same.deps.stoppedAgents.save).mock.calls[0]![0]).toMatchObject({ hermesHome: '/sandbox/agent/.hermes', hermesHomeDerived: true })
  })

  it.each(['agent', 'engine', 'registered', 'conversation', 'process', 'executable', 'missing process'] as const)(
    'refuses a captured conversation after the %s identity changes', async changed => {
      const { deps, forgetSession } = setup()
      const live = deps.registry.resolve('a1')!
      live.processIdentity = { pid: 41, startMarker: 'birth', executable: '<engine>' }
      const captured = { ...live, processIdentity: { ...live.processIdentity }, transcriptPath: '/fixture/parent.jsonl' }
      if (changed === 'agent') captured.agentId = 'other'
      if (changed === 'engine') captured.engine = 'codex'
      if (changed === 'registered') captured.registeredAt = 2
      if (changed === 'conversation') captured.sessionId = 'other'
      if (changed === 'process') captured.processIdentity.pid++
      if (changed === 'executable') live.processIdentity.executable = '<replacement>'
      if (changed === 'missing process') live.processIdentity = null
      await expect(forgetSession('a1', { captured })).rejects.toThrow('changed before')
      expect(deps.stoppedAgents.save).not.toHaveBeenCalled()
      expect(deps.registry.confirmEngineExit).not.toHaveBeenCalled()
      expect(deps.clients.send).not.toHaveBeenCalled()
    })

  it('drops a crash-resume boundary when the conversation is stopped or unbound', async () => {
    const { deps } = setup()
    const marks = createRelaunchMarks()
    marks.note('s1', 20, true)
    marks.read('s1')
    await createForgetSession({ ...deps, relaunchMarks: marks })('a1', { keepAgent: true })
    expect(marks.size).toBe(0)
  })

  it('forgets lifecycle epochs only when the agent is removed', async () => {
    const { deps } = setup()
    const onRemoved = vi.fn()
    const forget = createForgetSession({ ...deps, onRemoved })
    await forget('a1', { keepAgent: true })
    expect(onRemoved).not.toHaveBeenCalled()
    await forget('a1')
    expect(onRemoved).toHaveBeenCalledWith('a1')
  })

  it('releases a session and keeps its agent: everything per-session goes, the agent and its tiles stay', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, forgetSession } = setup()
    await forgetSession('a1', { keepAgent: true })
    expect(deps.registry.confirmSessionUnbound).toHaveBeenCalledWith('a1', 's1', undefined)
    expect(deps.registry.confirmEngineExit).not.toHaveBeenCalled()
    expect(deps.stoppedAgents.save).not.toHaveBeenCalled()
    expect(deps.ended).not.toHaveBeenCalled()
    expectLetGo(deps, 's1', 'a1')
    expect(deps.clients.send).not.toHaveBeenCalled()
    expect(deps.clients.sendCommander).not.toHaveBeenCalled()
    expect(String(log.mock.calls[0][0])).toContain('released session')
  })

  it('removes an agent everywhere, archived as stopped, and tells the app and the dial', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, forgetSession } = setup()
    await forgetSession('s1')
    expect(deps.stoppedAgents.save).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1' }))
    expect(deps.registry.confirmEngineExit).toHaveBeenCalledWith('a1', 'remove', undefined)
    expect(deps.ended).toHaveBeenCalledWith('a1')
    expectLetGo(deps, 's1', 'a1')
    expect(deps.clients.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: true } })
    expect(deps.clients.sendCommander).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1' } })
    expect(String(log.mock.calls[0][0])).toContain('forgotten')
  })

  // Its terminal server ended under it (#5407): the caller says it is saved, and no window closes its views.
  it('removes an agent everywhere, archived as stopped, and keeps its views: no client is told it was deleted', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, forgetSession } = setup()
    await forgetSession('s1', { keepViews: true })
    expect(deps.stoppedAgents.save).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1' }))
    expect(deps.registry.confirmEngineExit).toHaveBeenCalledWith('a1', 'remove', undefined)
    expect(deps.ended).toHaveBeenCalledWith('a1')
    expectLetGo(deps, 's1', 'a1')
    expect(deps.clients.send).not.toHaveBeenCalled()
    expect(deps.clients.sendCommander).not.toHaveBeenCalled()
    expect(String(log.mock.calls[0][0])).toBe('[agent] a1 saved, its views kept')
  })

  // Its last record may hold a conversation another harness took meanwhile (conversationOwners.ts).
  it('settles who owns the conversation its last record holds, once it is no longer running; never on a release', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { deps } = setup()
    const order: string[] = []
    const remove = vi.mocked(deps.registry.confirmEngineExit).getMockImplementation()!
    vi.mocked(deps.registry.confirmEngineExit).mockImplementation(async (...args) => { order.push('removed'); return remove(...args) })
    const owners = { settleSaved: vi.fn(() => { order.push('settled'); return [] }) }
    const forget = createForgetSession({ ...deps, owners })
    await forget('s1')
    expect(owners.settleSaved).toHaveBeenCalledWith('a1')
    expect(order).toEqual(['removed', 'settled'])
    await forget('s1', { keepAgent: true })
    await forget('unknown-session')
    expect(owners.settleSaved).toHaveBeenCalledTimes(1)
    owners.settleSaved.mockImplementationOnce(() => { throw new Error('stopped store unreadable') })
    await createForgetSession({ ...setup().deps, owners })('s1')
    owners.settleSaved.mockImplementationOnce(() => { throw 'plain' })
    await createForgetSession({ ...setup().deps, owners })('s1')
    expect(warn).toHaveBeenCalledWith('[agent] a1 could not settle who owns its conversation: Error')
    expect(warn).toHaveBeenCalledWith('[agent] a1 could not settle who owns its conversation: string')
    expect(deps.clients.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: true } })
  })

  it('removes a session the registry no longer knows, announced by the agent id the caller names', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const named = setup()
    await named.forgetSession('s9', { agentId: 'a9' })
    expect(named.deps.registry.confirmEngineExit).not.toHaveBeenCalled()
    expect(named.deps.stoppedAgents.save).not.toHaveBeenCalled()
    expect(named.deps.ended).toHaveBeenCalledWith('a9')
    expect(named.deps.clients.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 'a9', retained: false } })
    expect(named.deps.input.forget).toHaveBeenCalledWith('a9')
    // With no agent id at all, the session id is all there is to announce.
    const bare = setup()
    await bare.forgetSession('s9')
    expect(bare.deps.clients.sendCommander).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: 's9' } })
  })

  it('keeps the input of an agent that is in another conversation, and only its (#5748)', async () => {
    const { deps, forgetSession } = setup()
    await forgetSession('s1', { force: true, keepAgent: true, keepInput: true, agentId: 'a1' })
    for (const route of [deps.input, deps.deviceInput]) {
      expect(route.rebound).toHaveBeenCalledExactlyOnceWith('a1')
      expect(route.forget).not.toHaveBeenCalled()
    }
    expect(deps.normalizers.forget).toHaveBeenCalledWith('s1')
  })

  it('clears agent-keyed input after binding revalidation has already released the session index', async () => {
    const { deps } = setup()
    vi.mocked(deps.registry.resolve).mockReturnValue(undefined)
    const pending = ['input', 'deviceInput'].map(() => new Map([['a1', 'queued'], ['other', 'keep']]))
    for (const [index, key] of (['input', 'deviceInput'] as const).entries()) {
      deps[key].forget = id => { pending[index]!.delete(id) }
    }
    await createForgetSession(deps)('s1', { force: true, keepAgent: true, agentId: 'a1' })
    for (const queue of pending) expect([...queue]).toEqual([['other', 'keep']])
    expect(deps.stoppedAgents.save).not.toHaveBeenCalled()
    expect(deps.registry.confirmEngineExit).not.toHaveBeenCalled()
    expect(deps.normalizers.forget).toHaveBeenCalledWith('s1')
  })

  it('forgets an agent that has no session yet under the id it was asked by', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { deps, forgetSession } = setup()
    await forgetSession('fresh')
    expect(deps.registry.confirmEngineExit).toHaveBeenCalledWith('fresh', 'remove', undefined)
    expect(deps.normalizers.forget).toHaveBeenCalledWith('fresh')
  })
})
