import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeContext } from '../../engines/facets/runtime.js'
import { blankRuntimeState, encodeRuntimeProfile } from '../../engines/kit/runtime.js'
import { EngineReadError } from '../../engines/worker/protocol.js'
import type { LiveFrame } from '../../engines/worker/liveProtocol.js'
import type { RuntimeAnswer, RuntimeOperation } from '../../engines/worker/runtimeProtocol.js'
import { RuntimeProfileManager } from '../../lib/runtimeProfile.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createRuntimeProfiles, type RuntimeProfiles } from './runtimeProfiles.js'

const active: RuntimeProfiles[] = []
const frame = (runtime: LiveFrame['runtime']): LiveFrame => ({ raw: 'opaque vendor record', runtime, profile: true,
  observe: false, events: [], replay: false, turn: { turnOpen: false, identity: 'turn', continued: false } })
function setup(isolated = true) {
  const session = { agentId: 'agent', sessionId: 'session', engine: 'codex', model: null, cliVersion: '0.144.0',
    cwd: '/tmp', transcriptPath: '/tmp/transcript' } as RegisteredSession
  const target = { sessionId: session.agentId, engine: session.engine, model: 'reported-model', effort: 'high' }
  const id = encodeRuntimeProfile(target)
  const local = new RuntimeProfileManager()
  const read = vi.fn(async (_engine: string, context: RuntimeContext, operation: RuntimeOperation): Promise<RuntimeAnswer> => {
    const state = { ...context.state, model: target.model, effort: target.effort }
    return { state, cliVersion: session.cliVersion, selectedModel: id, modelId: target.model, control: context.control ?? null,
      supportsControl: true, ...(operation.kind === 'models' ? { models: [{ id, displayName: 'Worker choice' }] } : {}),
      ...(operation.kind === 'catalog' ? { catalog: [{ slug: target.model, displayName: 'Worker choice', listed: true, defaultEffort: 'high', efforts: ['high'] }] } : {}),
      ...(operation.kind === 'effort' ? { effortAllowed: operation.effort === 'high' } : {}) }
  })
  const profiles = createRuntimeProfiles({ local, handles: engine => isolated && engine === 'codex',
    resolve: value => [session.agentId, session.sessionId].includes(value) ? session : undefined,
    transport: { read, connected: vi.fn(), disconnected: vi.fn() }, saveProfile: vi.fn() })
  active.push(profiles)
  return { session, target: { ...target, id }, local, read, profiles }
}
/** Its conversation read once: a level is taken from then on. */
const heard = async ({ profiles, session }: ReturnType<typeof setup>) => { expect((await profiles.prepareFrames(session, []))()).toBe(true) }
afterEach(() => { active.splice(0).forEach(p => p.stop()); vi.useRealTimers(); vi.restoreAllMocks() })

describe('runtime profile routing', () => {
  it('uses only worker reports for isolated observations, catalog and eligibility', async () => {
    const t = setup(), { profiles: p, session: s } = t
    const inline = vi.spyOn(t.local, 'ingestPane').mockImplementation(() => { throw new Error('inline reader called') })
    expect(p.selectedModel(s)).toBeNull()
    expect(await p.ingestPane(s, 'vendor UI')).toBe(true)
    expect(p.selectedModel(s)).toBe(t.target.id)
    expect(await p.ingestConfig(s, true)).toBe(false)
    expect(await p.supportsControl(s)).toBe(true)
    expect(await p.effortAllowed(s, t.target.model, 'high', ['high'])).toBe(true)
    expect(await p.effortAllowed(s, t.target.model, 'low', null)).toBe(false)
    expect(await p.codexCatalog(s)).toMatchObject([{ slug: t.target.model }])
    expect(await p.modelsForSessions([s])).toEqual([{ id: t.target.id, displayName: 'Worker choice' }])
    // Only an inline reader knows a workspace: a worker's session has none, and the inline one is not asked.
    const workspace = vi.spyOn(t.local, 'workspace').mockReturnValue('/inline/workspace')
    expect(p.workspace(s)).toBeNull()
    expect(workspace).not.toHaveBeenCalled()
    expect(inline).not.toHaveBeenCalled()
    expect(() => p.ingest(s, '{}')).toThrow('ENGINE_INVALID_REQUEST')
    expect(() => p.hydrate(s, [])).toThrow('ENGINE_INVALID_REQUEST')
    expect(() => p.transcriptFields(s, '{}')).toThrow('ENGINE_INVALID_REQUEST')
    t.read.mockRejectedValueOnce(new Error('ENGINE_UNAVAILABLE'))
    await expect(p.ingestConfig(s)).rejects.toThrow('ENGINE_UNAVAILABLE')
    expect(p.selectedModel(s)).toBe(t.target.id)
  })

  it.each([true, false])('names the model beside its profile only where a worker reads it (worker: %s)', async isolated => {
    const t = setup(isolated)
    expect(t.profiles.shownModel(t.session)).toEqual({ selectedModel: null })
    if (isolated) await t.profiles.ingestPane(t.session, 'vendor UI')
    expect(t.profiles.shownModel(t.session)).toEqual(isolated ? { selectedModel: t.target.id, modelId: t.target.model } : { selectedModel: null })
  })

  it('keeps gateway sessions display-only without asking the worker for picker permissions', async () => {
    const t = setup(); t.session.gateway = {} as RegisteredSession['gateway']
    expect(await t.profiles.modelsForSession(t.session)).toEqual([])
    expect(await t.profiles.supportsControl(t.session)).toBe(false)
    expect(t.read).not.toHaveBeenCalled()
  })

  // #6412: a window kept the blank, or the level before, that it had when the agent started again.
  it('tells the clients once what a restarted agent\'s conversation says it runs', async () => {
    vi.useFakeTimers()
    const { profiles: p, session: s } = setup(), changed = vi.fn()
    p.onChanged = changed
    for (const _ of ['the first read', 'a second that says the same']) {
      const staged = p.beginHydrate(s)
      await staged.ingestFrames!([frame({ model: 'reported-model' })])
      expect(staged.commitWith!(() => true)).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(changed.mock.calls).toEqual([[s.sessionId]])
    // The pane an attach reads "silently" as well: only the inline readers are silent.
    p.forget(s.agentId)
    delete s.shownModel
    await p.capturePane(s, async () => 'vendor pane', 60, true)
    await vi.advanceTimersByTimeAsync(200)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  // #6412: a level no record says comes by the screen, read again each 1.5 s while its notice stands, or by the Stop hook.
  it('asks the engine once for each level its screen says was chosen, and says one it does not know once in the log', async () => {
    const t = setup()
    await heard(t)
    const { profiles: p, session: s, read } = t, warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked = () => read.mock.calls.map(([, , operation]) => operation).filter(o => o.kind === 'level').map(o => [o.effort, o.by])
    for (const level of [undefined, 'high', 'high', undefined, 'high', 'low', null, null]) await p.chosen(s, level)
    expect(asked()).toEqual([['high', 'screen'], ['high', 'screen'], ['low', 'screen']])
    expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('codex says a level was chosen, in words not known')])
    await p.level(s, 'max', 'stop', 7)
    expect(read.mock.calls.at(-1)![2]).toEqual({ kind: 'level', effort: 'max', at: 7, by: 'stop' })
    // A hook's clock that runs ahead would put it over every later choice.
    vi.spyOn(Date, 'now').mockReturnValue(1_000)
    await p.level(s, 'max', 'stop', 9_000)
    expect(read.mock.calls.at(-1)![2]).toMatchObject({ at: 1_000 })
  })

  it('takes a Stop\'s level only once its turn\'s records are read', async () => {
    const t = setup()
    await heard(t)
    const { profiles: p, session: s, read } = t
    await p.stopped(s, 'high', 7, Promise.resolve(false))
    await p.stopped(s, 'high', 7, Promise.reject(new Error('no such file')))
    expect(read).not.toHaveBeenCalled()
    await p.stopped(s, 'high', 7, Promise.resolve(true))
    expect(read.mock.calls.map(([, , operation]) => operation)).toEqual([{ kind: 'level', effort: 'high', at: 7, by: 'stop' }])
  })

  it('asks again for a level its engine did not read, while its notice stands, and for none of an agent that is gone', async () => {
    const t = setup()
    await heard(t)
    const { profiles: p, session: s, read } = t
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    read.mockRejectedValueOnce(new EngineReadError('ENGINE_UNAVAILABLE'))
    for (const _ of ['refused', 'read', 'told already']) await p.chosen(s, 'high')
    expect(read).toHaveBeenCalledTimes(2)
    await p.chosen({ ...s, agentId: 'gone', sessionId: 'gone' }, 'high')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('asks again when a record came in meanwhile, three times at most, and never of an engine read here', async () => {
    const t = setup()
    await heard(t)
    const { profiles: p, session: s, read } = t, warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stale = new EngineReadError('ENGINE_STALE_REPLY')
    read.mockRejectedValueOnce(stale).mockRejectedValueOnce(stale)
    await p.level(s, 'high', 'stop')
    expect([read.mock.calls.length, warn.mock.calls.length]).toEqual([3, 0])
    read.mockRejectedValue(stale)
    await p.level(s, 'high', 'stop')
    expect([read.mock.calls.length, warn.mock.calls.length]).toEqual([6, 1])
    const inline = setup(false)
    await inline.profiles.level(inline.session, 'high', 'stop')
    expect(inline.read).not.toHaveBeenCalled()
  })

  it.each([false, true])('routes a profile capture with its authority intact (worker: %s)', async isolated => {
    const t = setup(isolated), capture = vi.fn(async () => 'vendor pane')
    const inline = vi.spyOn(t.local, 'capturePane').mockResolvedValue('vendor pane')
    expect(await t.profiles.capturePane(t.session, capture)).toBe('vendor pane')
    if (isolated) {
      expect(capture).toHaveBeenCalledWith(t.session.agentId, undefined)
      expect(t.read).toHaveBeenCalledWith('codex', expect.anything(), { kind: 'pane', text: 'vendor pane' })
      expect(inline).not.toHaveBeenCalled()
    } else expect(inline).toHaveBeenCalledWith(t.session, capture, undefined, false)
  })

  it('stages compact evidence atomically and rejects frames from unsupported workers', async () => {
    const t = setup(), { profiles: p, session: s } = t
    const stage = p.beginHydrate(s)
    expect(() => stage.ingest('raw')).toThrow('ENGINE_INVALID_REQUEST')
    expect(() => stage.commit()).toThrow('ENGINE_INVALID_REQUEST')
    await stage.ingestFrames!([frame(null), frame({ model: 'opaque' })])
    await stage.config!()
    expect(p.selectedModel(s)).toBeNull()
    expect(stage.commitWith!(() => false)).toBe(false)
    expect(stage.commitWith!(() => true)).toBe(true)
    expect(p.selectedModel(s)).toBe(t.target.id)
    await expect(p.prepareFrames(s, [frame(undefined)])).rejects.toThrow('ENGINE_INVALID_REPLY')
    const commit = await p.prepareFrames(s, [frame(null), frame({ effort: 'high' })])
    expect(commit()).toBe(true)
    expect(t.read.mock.calls.map(c => c[2].kind)).toEqual(['records', 'config', 'records'])
  })

  it('routes generic control authority, accepted state, notifications and cleanup through core', async () => {
    vi.useFakeTimers()
    const t = setup(), { profiles: p, session: s, target } = t
    const changed = vi.fn(); p.onChanged = changed; expect(p.onChanged).toBe(changed)
    await p.withoutChangeEvents(async () => { await p.ingestPane(s, 'pane') })
    await vi.advanceTimersByTimeAsync(120); expect(changed).not.toHaveBeenCalled()
    expect(p.beginControl(s, target)).toBe(true)
    await expect(p.waitForModel(s.sessionId, 100)).resolves.toBe(true)
    await expect(p.waitForProfile(s.sessionId, 100)).resolves.toBe(true)
    p.confirmEffort(s.sessionId, 'high'); p.confirmControlProfile(target)
    p.finishControl(s); await vi.advanceTimersByTimeAsync(120)
    expect(changed).toHaveBeenCalledWith(s.sessionId)
    p.cancelControl(s.sessionId)
    p.forget(s.sessionId); expect(p.getState(s.sessionId)).toEqual(blankRuntimeState())
    t.local.onChanged?.('local-session'); expect(changed).toHaveBeenLastCalledWith('local-session')
    p.stop(); t.local.onChanged?.('later'); expect(changed).toHaveBeenLastCalledWith('local-session')
  })

  it('preserves explicit inline compatibility and the unchanged other-engine methods', async () => {
    const t = setup(false), { profiles: p, session: s, local } = t
    const pane = vi.spyOn(local, 'ingestPane').mockReturnValue(true)
    const config = vi.spyOn(local, 'ingestConfig').mockResolvedValue(true)
    const raw = vi.spyOn(local, 'ingest').mockReturnValue(false)
    const hydrate = vi.spyOn(local, 'hydrate').mockImplementation(() => {})
    const evidence = vi.spyOn(local, 'evidence').mockReturnValue(true)
    const hydrateEvidence = vi.spyOn(local, 'hydrateEvidence').mockImplementation(() => {})
    const fields = vi.spyOn(local, 'transcriptFields').mockReturnValue(['model'])
    const stage = { ingest: vi.fn(), commit: vi.fn() }
    vi.spyOn(local, 'beginHydrate').mockReturnValue(stage)
    vi.spyOn(local, 'supportsControl').mockResolvedValue(true)
    vi.spyOn(local, 'effortAllowed').mockReturnValue(true)
    vi.spyOn(local, 'codexCatalog').mockResolvedValue([])
    vi.spyOn(local, 'modelsForSession').mockResolvedValue([])
    expect(p.ingestPane(s, 'pane')).toBe(true); expect(pane).toHaveBeenCalledWith(s, 'pane', false)
    expect(await p.ingestConfig(s)).toBe(true); expect(config).toHaveBeenCalledWith(s, false)
    expect(p.ingest(s, '{}')).toBe(false); expect(raw).toHaveBeenCalledWith(s, '{}', false)
    p.hydrate(s, []); expect(hydrate).toHaveBeenCalledWith(s, [])
    expect(p.evidence(s, [{ model: 'from-worker' }])).toBe(true)
    expect(evidence).toHaveBeenCalledWith(s, [{ model: 'from-worker' }])
    p.hydrateEvidence(s, [{ model: 'from-fold' }])
    expect(hydrateEvidence).toHaveBeenCalledWith(s, [{ model: 'from-fold' }])
    expect(p.transcriptFields(s, '{}')).toEqual(['model']); expect(fields).toHaveBeenCalled()
    expect(p.beginHydrate(s)).toBe(stage)
    expect(await p.supportsControl(s)).toBe(true)
    expect(await p.effortAllowed(s, 'model', 'high', null)).toBe(true)
    expect(await p.codexCatalog(s)).toEqual([])
    expect(await p.modelsForSession(s)).toEqual([])
    vi.spyOn(local, 'workspace').mockReturnValue('/openclaw/workspace')
    expect(p.workspace(s)).toBe('/openclaw/workspace')
    expect((await p.prepareFrames(s, [frame(undefined)]))()).toBe(true)
    expect(p.getState('missing')).toEqual(blankRuntimeState())
    expect(p.selectedModel(s)).toBeNull()
    expect(p.cursorTarget('missing', 'id')).toBeNull()
    expect(p.devinTarget('missing', 'id')).toBeNull()
    expect(p.commandcodeTarget('missing', 'id')).toBeNull()
    expect(p.hermesTarget('missing', 'id')).toBeNull()
    expect(t.read).not.toHaveBeenCalled()
  })
})
