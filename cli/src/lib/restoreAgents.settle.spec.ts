import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { env } from '../config/env.js'
import { adoptEngineHomes, resetEngineHomes } from './engineHomes.js'
import { registry, type RegisteredSession } from './registry.js'
import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { restoreAgents, type RestoreAgentsDeps } from './restoreAgents.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

// A registry write the disk stalls past its deadline fails by design (the product's 5 s bound); no case here means it
// to. A loaded runner expired one (#5240): the deadline, and the clock a write checks it on, are held off the host's.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
beforeEach(() => { deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

const runtime = { backend: 'tmux' as const, paneId: '%70' }
const before = { pid: 7001, startMarker: 'before', executable: '/fixture/codex' }
const engine = { pid: 7002, startMarker: 'restored', executable: '/fixture/codex' }
const fresh = { pid: 7003, startMarker: 'fresh', executable: '/fixture/codex' }
const token = '11111111-1111-1111-1111-111111111111', relaunch = '22222222-2222-2222-2222-222222222222'
const id = '33333333-3333-4333-8333-333333333333'
let directory = '', home = '', transcript = ''

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  directory = mkdtempSync(join(tmpdir(), 'restore-settle-'))
  home = join(directory, 'codex'); transcript = join(home, 'sessions', `rollout-${id}.jsonl`)
  mkdirSync(join(home, 'sessions'), { recursive: true })
  writeFileSync(transcript, JSON.stringify({ type: 'session_meta', payload: { id, cwd: directory, source: 'cli' } }) + '\n')
})
afterEach(async () => {
  vi.useRealTimers()
  for (const entry of registry.list()) await removeRegistryAgent(registry, entry.agentId)
  await registry.flush()
  rmSync(directory, { recursive: true, force: true })
})

const gate = () => { let open!: () => void; const reached = new Promise<void>(resolve => { open = resolve }); return { reached, open } }
/** The engine's own hook, as the hook server commits it. */
const hook = (process = engine) => registry.register({ engine: 'codex', sessionId: id, transcriptPath: transcript, codexHome: home,
  cwd: directory, runtimes: [runtime], processIdentity: process }, { verifiedNativeSource: true })

/** A pane whose launch an earlier daemon dispatched: restore watches it for its engine. */
async function starting(bound: boolean): Promise<RegisteredSession> {
  const row = (await registry.openPendingAgent({ engine: 'codex', runtimes: [runtime], cwd: directory, codexHome: home, nativeToken: token }))!
  if (bound) {
    registry.updateProcessIdentity(row.agentId, before)
    expect(await hook(before)).not.toBeNull()
    registry.clearProcessIdentity(row.agentId)
    registry.setLaunch(row.agentId, { state: 'starting', nativeToken: token })
  }
  await registry.flush()
  return registry.byAgent(row.agentId)!
}

/** Only the settle window's own sleep moves the clock, and only once the test opens it. */
function watch(over: Partial<RestoreAgentsDeps> = {}) {
  const settling = gate(), settle = gate(), finished = gate()
  const deps = {
    registry, livePane: async () => true, liveProcess: async () => null, waitingPane: async () => false,
    buildLaunch: async () => ({ argv: ['fixture-engine'] }), createPane: async () => ({ ok: true, runtime }),
    respawn: async () => ({ ok: true }), probeProcess: async () => engine, paneState: async () => ({ dead: false, engineExit: null }),
    clearRemainOnExit: vi.fn(async () => {}), holdRoute: () => finished.open, releaseRoute: finished.open, triggerHint: async () => {},
    log: vi.fn(), settleMs: 10_000,
    sleep: async (ms: number) => { settling.open(); await settle.reached; vi.setSystemTime(Date.now() + ms) },
    ...over,
  } as RestoreAgentsDeps
  return { deps, settling: settling.reached, settle: settle.open, finished: finished.reached }
}

it('records the probed engine before the settle window, and keeps the terminal held through it', async () => {
  const row = await starting(true)
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: engine, launch: { state: 'ready' } })
  expect(w.deps.clearRemainOnExit).not.toHaveBeenCalled()
  let released = false
  void w.finished.then(() => { released = true })
  await Promise.resolve()
  expect(released).toBe(false)
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(w.deps.log).toHaveBeenCalledWith(expect.stringContaining('engine up')))
})

it('the restored engine registering its own conversation in the settle window does not end the watch', async () => {
  const row = await starting(true)
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(await hook()).not.toBeNull()
  expect(registry.byAgent(row.agentId)?.launch).toBeUndefined()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
})

it('a row read back from disk keeps its watch when its hook registers in the settle window', async () => {
  await starting(true)
  registry.load()
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(await hook()).not.toBeNull()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
})

it('a reopened conversation, bound but never stamped, keeps its watch when its hook stamps it in the settle window', async () => {
  const bound = await starting(true)
  const saved = structuredClone(bound)
  await removeRegistryAgent(registry, bound.agentId)
  expect(await registry.resumePendingAgent(saved, [runtime], token)).toMatchObject({ sessionId: id, boundAt: null })
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(await hook()).not.toBeNull()
  expect(registry.byAgent(bound.agentId)?.boundAt).not.toBeNull()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
})

// Its own engine binding another conversation in the window (a `/clear`, Codex's first prompt naming a new thread)
// is the same restore: ended there, the watch left the pane held, to outlive the engine as a dead pane.
it('a resumed conversation its own engine moves off in the settle window keeps its watch', async () => {
  const bound = await starting(true)
  const saved = structuredClone(bound)
  await removeRegistryAgent(registry, bound.agentId)
  expect(await registry.resumePendingAgent(saved, [runtime], token)).toMatchObject({ sessionId: id })
  const next = '44444444-4444-4444-8444-444444444444', rollout = join(home, 'sessions', `rollout-${next}.jsonl`)
  writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: next, cwd: directory, source: 'cli' } }) + '\n')
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(await registry.register({ engine: 'codex', sessionId: next, transcriptPath: rollout, codexHome: home,
    cwd: directory, runtimes: [runtime], processIdentity: engine }, { verifiedNativeSource: true })).not.toBeNull()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
  expect(registry.byAgent(bound.agentId)).toMatchObject({ sessionId: next, earlierSessionIds: [id], processIdentity: engine })
})

it('a fresh engine whose first hook binds in the settle window is accepted', async () => {
  const row = await starting(false)
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  expect(await hook()).not.toBeNull()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
  expect(registry.byAgent(row.agentId)).toMatchObject({ sessionId: id, processIdentity: engine })
})

it('a fresh engine that named itself before the refresh, whose first hook binds it in the settle window, is accepted', async () => {
  const row = await starting(false)
  let looks = 0
  const w = watch({ probeProcess: async () => looks++ ? engine : { ...engine, executable: 'node' } })
  await restoreAgents(w.deps)
  await Promise.race([w.settling, w.finished])   // a watch that ended at the refresh never settles
  expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: engine, launch: { state: 'ready' } })
  expect(await hook()).not.toBeNull()
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
  expect(registry.byAgent(row.agentId)).toMatchObject({ sessionId: id, processIdentity: engine })
  expect(w.deps.log).toHaveBeenCalledWith(`[restore] publication · engine renamed · ${row.agentId.slice(0, 8)}`)
})

it('an engine that dies in the settle window is forgotten, and the fresh launch is recorded in its place', async () => {
  const row = await starting(true)
  let died = false, respawned = false
  const w = watch({
    probeProcess: async () => respawned ? fresh : died ? null : engine,
    paneState: async () => { if (respawned) return { dead: false, engineExit: null }; died = true; return { dead: true, engineExit: 1 } },
    respawn: async (_runtime, _launch, control) => { await control?.onDispatch?.(); respawned = true; return { ok: true } },
  })
  await restoreAgents(w.deps)
  await w.settling
  expect(registry.byAgent(row.agentId)?.processIdentity).toEqual(engine)
  w.settle(); await w.finished
  expect(registry.byAgent(row.agentId)).toMatchObject({ sessionId: '', processIdentity: fresh, launch: { state: 'ready' } })
  expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
})

it('an engine that dies in the settle window leaves its row starting again while the fresh launch starts', async () => {
  const row = await starting(true)
  let died = false, respawned = false
  const seen: unknown[] = []
  const w = watch({
    probeProcess: async () => respawned ? fresh : died ? null : engine,
    paneState: async () => { if (respawned) return { dead: false, engineExit: null }; died = true; return { dead: true, engineExit: 1 } },
    respawn: async (_runtime, _launch, control) => {
      seen.push(structuredClone(registry.byAgent(row.agentId)?.launch))
      await control?.onDispatch?.(); respawned = true; return { ok: true }
    },
  })
  await restoreAgents(w.deps)
  await w.settling
  w.settle(); await w.finished
  // Not the dead engine's `ready`: the desk read a fresh launch with no engine and no conversation as up.
  expect(seen).toEqual([{ state: 'starting' }])
})

it('another conversation taking the row in the settle window ends the watch with the terminal still held', async () => {
  const row = await starting(true)
  const w = watch()
  await restoreAgents(w.deps)
  await w.settling
  registry.byAgent(row.agentId)!.sessionId = 'replacement-conversation'
  w.settle(); await w.finished
  expect(w.deps.clearRemainOnExit).not.toHaveBeenCalled()
  expect(registry.byAgent(row.agentId)?.sessionId).toBe('replacement-conversation')
})

// A restart into another home whose core stopped in between, read back from disk: the row keeps the home it is leaving
// and names the one it is on its way to, whatever the pane holds by then.
describe.each(['claude', 'codex'] as const)('a home still pending: %s', name => {
  let next = '', data = ''
  const claudeProjects = env.CLAUDE_PROJECTS_DIR
  const field = name === 'codex' ? 'codexHome' : 'claudeHome'
  const own = () => name === 'codex' ? home : null
  const at = (where: string, conversation = id) => name === 'codex' ? join(where, 'sessions', `rollout-${conversation}.jsonl`)
    : join(where, 'projects', 'fixture', `${conversation}.jsonl`)
  const write = (path: string, conversation = id) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id: conversation, cwd: directory, source: 'cli' } }) + '\n')
  }
  beforeEach(() => {
    next = join(directory, 'next'); data = env.ADAPTER_DATA_DIR
    env.ADAPTER_DATA_DIR = join(directory, 'data'); env.CLAUDE_PROJECTS_DIR = join(home, 'projects')
    mkdirSync(env.ADAPTER_DATA_DIR, { mode: 0o700 })
    for (const where of [home, next]) write(at(where))
    adoptEngineHomes({ CLAUDE_CONFIG_DIR: next }, { claudeHome: home, codexHome: home })
  })
  afterEach(() => { env.ADAPTER_DATA_DIR = data; env.CLAUDE_PROJECTS_DIR = claudeProjects; resetEngineHomes() })

  const said = (process: typeof engine, path: string, conversation = id) => registry.register({ engine: name, sessionId: conversation, transcriptPath: path,
    cwd: directory, runtimes: [runtime], processIdentity: process }, { verifiedNativeSource: true })
  const inHome = (where: string | null, path: string) => ({ [field]: where, transcriptPath: path })
  /** The row as the next core reads it back. */
  async function underway(): Promise<string> {
    const { agentId } = (await registry.openPendingAgent({ engine: name, runtimes: [runtime], cwd: directory, ...(name === 'codex' ? { codexHome: home } : {}) }))!
    registry.updateProcessIdentity(agentId, before)
    expect(await said(before, at(home))).not.toBeNull()
    expect(await registry.beginHomeRestart(agentId, token, { home: next, transcriptPath: at(next) })).not.toBeNull()
    await registry.flush()
    registry.load()
    expect(registry.byAgent(agentId)).toMatchObject({ ...inHome(own(), at(home)), processIdentity: null, launch: { state: 'starting', nativeToken: token, home: { home: next } } })
    return agentId
  }
  const launches = () => ({ buildLaunch: vi.fn(async () => ({ argv: ['fixture-engine'], nativeToken: relaunch })),
    createPane: vi.fn(async () => ({ ok: true as const, runtime })), respawn: vi.fn(async () => ({ ok: true })) })

  it.each([['the old engine, never stopped', before, () => home, own], ['the new one, not published', engine, () => next, () => next]] as const)(
    'the engine alive in the pane keeps its agent, and its first hook says the home: %s', async (_which, process, where, settled) => {
      const agentId = await underway(), never = launches()
      await restoreAgents(watch({ ...never, liveProcess: async () => process }).deps)
      expect(registry.list().map(row => [row.agentId, row.processIdentity])).toEqual([[agentId, process]])
      for (const launched of Object.values(never)) expect(launched).not.toHaveBeenCalled()
      expect(await said(process, at(where()))).not.toBeNull()
      expect(registry.byAgent(agentId)).toMatchObject({ ...inHome(settled(), at(where())), launch: { state: 'ready' } })
      expect(registry.byAgent(agentId)!.launch).not.toHaveProperty('home')
    })

  it('a pane with no engine leaves it stopped in its own home, and starts nothing', async () => {
    await underway()
    const never = launches(), ended = gate()
    const retainStopped = vi.fn(async (_row: RegisteredSession) => { ended.open(); return { state: 'confirmed' as const, entry: null } })
    const w = watch({ ...never, retainStopped, probeProcess: async () => null, paneState: async () => ({ dead: false, engineExit: 1 }) })
    await restoreAgents(w.deps)
    await Promise.race([ended.reached, w.finished])
    // With no process on it, a row left failed could be neither restarted nor resumed.
    expect(retainStopped).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...inHome(own(), at(home)), sessionId: id,
      launch: expect.objectContaining({ state: 'failed', error: 'RESUME_FAILED' }) }), true, expect.anything())
    for (const launched of Object.values(never)) expect(launched).not.toHaveBeenCalled()
  })

  it.each([
    ['still there', { dead: false }, true], ['not readable', 'unknown', true], ['dead', { dead: true }, false], ['gone', 'gone', false],
  ] as const)('it ends as stopped whatever its pane is by then, and only while no engine is in it: %s', async (_which, pane, alive) => {
    await underway()
    const ended = gate()
    type Retain = NonNullable<Parameters<typeof restoreAgents>[0]['retainStopped']>
    const retainStopped = vi.fn<Retain>(async () => { ended.open(); return { state: 'confirmed', entry: null } })
    const paneState = vi.fn().mockResolvedValueOnce({ dead: false, engineExit: 1 }).mockResolvedValue(pane)
    const probeProcess = vi.fn(async (): Promise<typeof engine | null> => null)
    const w = watch({ ...launches(), retainStopped, probeProcess, paneState })
    await restoreAgents(w.deps)
    await Promise.race([ended.reached, w.finished])
    expect(retainStopped).toHaveBeenCalledOnce()
    const [, kept, authority] = retainStopped.mock.calls[0]!
    expect(kept).toBe(alive)
    expect(new Set(paneState.mock.calls.map(([, agentId]) => agentId))).toEqual(new Set([retainStopped.mock.calls[0]![0].agentId]))
    await expect(authority!.refresh!()).resolves.toBeUndefined()
    probeProcess.mockResolvedValue(engine)
    await expect(authority!.refresh!()).rejects.toThrow('the previous engine is not confirmed stopped')
  })

  it('a pane that is gone leaves it saved in its own home, and starts nothing', async () => {
    await underway()
    const never = launches(), retainStopped = vi.fn(async (_row: RegisteredSession) => ({ state: 'confirmed' as const, entry: null }))
    await restoreAgents(watch({ ...never, livePane: async () => false, retainStopped }).deps)
    expect(retainStopped).toHaveBeenCalledOnce()
    expect(retainStopped.mock.calls[0]![0]).toMatchObject({ ...inHome(own(), at(home)), sessionId: id })
    for (const launched of Object.values(never)) expect(launched).not.toHaveBeenCalled()
  })

  it('the guard\'s shell starts again in its own home, the pending one gone', async () => {
    const agentId = await underway(), again = launches()
    let started = false
    again.respawn.mockImplementation(async () => { started = true; return { ok: true } })
    const w = watch({ ...again, waitingPane: async (_runtime, held) => held === token, probeProcess: async () => started ? engine : null })
    await restoreAgents(w.deps)
    await w.settling
    expect(again.buildLaunch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(inHome(own(), at(home))), expect.objectContaining({ resumeSessionId: id }))
    expect(registry.byAgent(agentId)).toMatchObject({ ...inHome(own(), at(home)), processIdentity: engine, launch: { state: 'ready' } })
    expect(registry.byAgent(agentId)!.launch).not.toHaveProperty('home')
    w.settle(); await w.finished
  })

  it.each([['its own conversation', id], ['another', '44444444-4444-4444-8444-444444444444']])(
    'the hook that settles it in the settle window does not end the watch: %s', async (_which, conversation) => {
      const agentId = await underway(), w = watch()
      write(at(next, conversation), conversation)
      await restoreAgents(w.deps)
      await w.settling
      expect(registry.byAgent(agentId)).toMatchObject({ processIdentity: engine, launch: { state: 'ready', home: { home: next } } })
      expect(await said(engine, at(next, conversation), conversation)).not.toBeNull()
      w.settle(); await w.finished
      expect(w.deps.clearRemainOnExit).toHaveBeenCalledOnce()
      expect(registry.byAgent(agentId)).toMatchObject({ ...inHome(next, at(next, conversation)), sessionId: conversation, processIdentity: engine })
    })
})
