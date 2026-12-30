import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { createRestoreLaunch } from '../core/agents/restoreLaunch.js'
import { WindowsBatchLaunchRefused } from './windows/launch.js'
import { registry as realRegistry, RegistryOwnershipChanged, type AgentLaunch, type ProcessIdentity, type RegisteredSession } from './registry.js'
import { PANE_CHANGED, type PaneStart, type TerminalRuntimeRef, type TmuxRuntimeRef } from './terminalTypes.js'
import { STARTING_AGAIN } from './engineLaunch.js'
import { DID_NOT_START, GRID_CREDENTIAL_REQUIRED, guardHold, heldLaunch, restoreAgents, restoredFolders, terminalSurvey, type RestoreAgentsDeps, type RestoreLaunch, type RestoreLaunchResult } from './restoreAgents.js'
import type { GridLaunchOverride } from './gridLaunch.js'
import type { FolderAnswer } from './folderCheck.js'
import { FOLDER_HELD } from './workspaceCheck.js'
import { createStopAgentService, type StopAgentServiceDeps } from './stopAgentService.js'
import { AgentRestartCoordinator } from './restartAgent.js'
import { createHeldLaunches } from '../core/agents/heldLaunches.js'
import { createPaneSwap } from '../core/agents/swap.js'
import { createPaneOperations } from '../core/agents/paneOperations.js'
import { createAgentRestarter, type RestartDeps } from '../core/agents/restart.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

// A registry write the disk stalls past its deadline fails by design (the product's 5 s bound); no case here means it
// to. A loaded runner expired one (#5240): the deadline, and the clock a write checks it on, are held off the host's.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
beforeEach(() => { deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

vi.mock('./captureResumeIdentity.js', () => ({ captureResumeIdentity: async (entry: RegisteredSession) => entry }))

const GRID: GridLaunchOverride = {
  networkId: 'grid-abc',
  networkName: 'Team grid',
  baseUrl: 'https://grid.example/grid-abc/relay/v1',
  apiKey: 'gridkey-abc123',
}

const identity = (pid: number): ProcessIdentity => ({ pid, executable: 'claude', startMarker: `start ${pid}` })

function row(overrides: Partial<RegisteredSession> = {}): RegisteredSession {
  return {
    schemaVersion: 2,
    active: false,
    launch: { state: 'ready' },
    agentId: 'agent-a',
    sessionId: 'session-a',
    boundAt: 1,
    engine: 'claude',
    transcriptPath: null,
    projectDir: 'demo',
    cwd: '/tmp/demo',
    runtimes: [{ backend: 'tmux', paneId: '%3' }],
    primaryRuntimeKey: 'tmux\u0000%3',
    tmuxPane: '%3',
    source: null,
    title: null,
    model: null,
    cliVersion: null,
    processIdentity: null,
    registeredAt: 1,
    touchedAt: 1,
    lastHookAt: 1,
    lastTranscriptAt: 1,
    ...overrides,
  }
}

interface Harness {
  deps: RestoreAgentsDeps
  calls: string[]
  rows: Map<string, RegisteredSession>
  launches: Array<{ agentId: string; resumeSessionId?: string }>
  /** What createPane / respawn were handed, per agent — the env is where a grid's key travels. */
  launched: Array<{ agentId: string; launch: RestoreLaunch }>
  /** Per-pane scripted answers for probeProcess; shifted on each call. */
  probes: Map<string, Array<ProcessIdentity | null>>
  states: Map<string, Array<{ dead: boolean; engineExit?: number | null } | 'gone' | 'unknown'>>
  nextPane: string[]
  paneCreates: number
  respawns: number
  transactionDepth: number
  released: string[]
}

// A starting one whose held shell is alive at boot carries the guard's proof: "the guard's hold", below.
it.each(['held alive', 'held gone', 'starting gone'] as const)('preserves the original native first launch through recovery: %s', async phase => {
  const entry = row({ sessionId: '', launch: phase.startsWith('held')
    ? { state: 'held', service: 'native', nativeToken: 'original', detail: 'Original launch held' }
    : { state: 'starting', nativeToken: 'original' } })
  const h = harness([entry], { alivePanes: phase.endsWith('alive') ? ['%3'] : [] })
  h.deps.waitingPane = async () => true
  h.deps.keepAbandoned = vi.fn()
  const held = createHeldLaunches({ registry: h.deps.registry, restore: only => restoreAgents({ ...h.deps, only }), announce: () => {}, log: () => {} })
  await held.boot(() => restoreAgents(h.deps))
  expect(entry.launch).toMatchObject({ state: 'held', nativeToken: 'original' })
  expect(await held.restartHeld(entry.agentId)).toMatchObject({ ok: false, error: 'SERVICE_UNAVAILABLE' })
  await held.restoreHeld()
  held.close()
  expect(h.launches).toEqual([])
  expect(h.paneCreates).toBe(0)
  expect(h.respawns).toBe(0)
  expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
})

it('revokes an active held restore when shutdown begins during launch preparation', async () => {
  const entry = row({ launch: heldLaunch('native') }), before = structuredClone(entry)
  const h = harness([entry], { alivePanes: ['%3'] })
  let finish!: (launch: RestoreLaunch) => void, preparationCurrent!: () => boolean
  h.deps.buildLaunch = vi.fn(async (_entry, control) => {
    preparationCurrent = control.current!
    expect(preparationCurrent()).toBe(true)
    return new Promise<RestoreLaunch>(done => { finish = done })
  })
  h.deps.keepAbandoned = vi.fn()
  const held = createHeldLaunches({ registry: h.deps.registry, announce: () => {}, log: () => {},
    restore: (only, current) => restoreAgents({ ...h.deps, only, cancelled: () => !current() }) })
  await held.boot(async () => {})
  const pending = held.restoreHeld()
  await vi.waitFor(() => expect(h.deps.buildLaunch).toHaveBeenCalledOnce())
  held.close()
  expect(preparationCurrent()).toBe(false)
  finish({ argv: ['must-not-run-after-shutdown'] })
  await pending
  expect(entry).toEqual(before)
  expect(h.paneCreates).toBe(0)
  expect(h.respawns).toBe(0)
  expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
})

it.each([false, 'unknown'] as const)('keeps an unrecognized inert launch held after crash and watcher expiry: %s', async waiting => {
  const entry = row({ sessionId: '', launch: { state: 'starting', nativeToken: 'original' } })
  const h = harness([entry], { alivePanes: ['%3'], budgetMs: 0 })
  h.deps.waitingPane = vi.fn(async () => waiting)
  h.deps.keepAbandoned = vi.fn()
  await restoreAgents(h.deps)
  await settled(h, 1)
  expect(entry.launch).toMatchObject({ state: 'held', service: 'native', nativeToken: 'original' })
  const restart = createAgentRestarter({
    registry: { ...h.deps.registry, resolve: (id: string) => h.rows.get(id) },
    restartJobs: new AgentRestartCoordinator(), purgeBusy: () => false,
    stopJobs: new Map(), pinnedControls: new Set(), terminals: { backendFor: () => undefined }, restartHeld: () => null,
  } as unknown as RestartDeps)
  expect(await restart(entry.agentId)).toMatchObject({ ok: false, error: 'NATIVE_LAUNCH_HELD' })
  expect(h.launches).toEqual([])
  expect(h.paneCreates).toBe(0)
  expect(h.respawns).toBe(0)
  expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
})

it.each([false, true])('does not abandon a resume when its fresh fallback proof expires waiting for the pane: terminal %s', async terminalHost => {
  const h = harness([row({ terminalHost })])
  h.deps.keepAbandoned = vi.fn()
  h.states.set('%0', [{ dead: true }])
  let valid = true, fallback = false
  const build = h.deps.buildLaunch
  h.deps.buildLaunch = async (entry, options) => {
    if (options.resumeSessionId) return build(entry, options)
    fallback = true
    return { argv: ['fixture-fresh'], current: () => valid, nativeToken: 'replacement' }
  }
  h.deps.paneOperation = async (_id, work) => { if (fallback) valid = false; return work() }
  await restoreAgents(h.deps)
  await vi.waitFor(() => expect(fallback).toBe(true))
  await vi.waitFor(() => expect(h.released).toHaveLength(1))
  expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
  expect(h.calls).not.toContain('unbind:session-a')
  expect(h.respawns).toBe(1) // The original resume only; no fresh fallback.
})

it('takes no engine a look finds in the pane of its number that is not this agent\'s', async () => {
  const h = harness([row()])
  h.states.set('%0', [{ dead: true }, { dead: true }])
  // The pane runs an engine that is not this agent's.
  h.deps.probeProcess = async (_runtime, _engine, agentId) => agentId === 'agent-a' ? null : identity(900)
  await restoreAgents(h.deps)
  await vi.waitFor(() => expect(h.rows.get('agent-a')!.launch!.state).not.toBe('starting'))
  expect(h.rows.get('agent-a')).toMatchObject({ processIdentity: null, launch: { state: 'failed', error: 'ENGINE_DID_NOT_START' } })
  await settled(h, 1)
})

it('publishes the fresh fallback token before dispatch and recognizes its own guard hold', async () => {
  const h = harness([row()])
  h.states.set('%0', [{ dead: true }, { dead: false }])
  const build = h.deps.buildLaunch
  h.deps.buildLaunch = async (entry, options) => options.resumeSessionId ? build(entry, options)
    : { argv: ['fixture-fresh'], current: () => true, nativeToken: 'fresh-fallback' }
  const respawn = h.deps.respawn
  h.deps.respawn = async (runtime, launch, control, agentId) => {
    if (!launch.nativeToken) return respawn(runtime, launch, control, agentId)
    await control!.onDispatch!()
    expect(h.rows.get('agent-a')!.launch).toEqual({ state: 'starting', nativeToken: 'fresh-fallback' })
    expect(control!.current!()).toBe(true)
    return respawn(runtime, launch, { ...control!, onDispatch: undefined }, agentId)
  }
  h.deps.waitingPane = vi.fn(async (_runtime, token) => token === 'fresh-fallback')
  await restoreAgents(h.deps)
  // The fallback is a launch with no conversation and no receipt to rebuild it from: the guard's hold fails it.
  await vi.waitFor(() => expect(h.rows.get('agent-a')!.launch).toEqual({ state: 'failed', ...DID_NOT_START }))
  expect(h.deps.waitingPane).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%0' }, 'fresh-fallback')
  expect(h.respawns).toBe(2) // Resume, then the one proven fresh fallback.
})

function harness(rows: RegisteredSession[], opts: { livePanes?: string[]; alivePanes?: string[]; failCreate?: boolean; refuseLaunch?: boolean; budgetMs?: number; settleMs?: number } = {}): Harness {
  const h: Harness = {
    calls: [],
    rows: new Map(rows.map((r) => [r.agentId, r])),
    launches: [],
    launched: [],
    probes: new Map(),
    states: new Map(),
    nextPane: ['%0', '%1', '%2'],
    paneCreates: 0,
    respawns: 0,
    transactionDepth: 0,
    released: [],
    deps: undefined as unknown as RestoreAgentsDeps,
  }
  const live = new Set(opts.livePanes ?? [])
  const note = (name: string) => { h.calls.push(`${name}${h.transactionDepth ? '@tx' : ''}`) }
  h.deps = {
    registry: {
      confirmLaunch: async (id, input) => {
        const row = h.rows.get(id)
        if (!row) return { state: 'not-published' }
        if (input.processIdentity) note(`updateIdentity:${id}:${input.processIdentity.pid}`)
        Object.assign(row, input, { launch: { state: 'ready' }, active: true })
        return { state: 'confirmed', entry: structuredClone(row) }
      },
      beginNativeDispatch: async (id, nativeToken) => {
        const row = h.rows.get(id)
        if (!row) return null
        row.launch = { state: 'starting', nativeToken }; row.active = true
        return structuredClone(row)
      },
      confirmEngineExit: async (id) => {
        note(`releaseEngine:${id}`)
        const row = h.rows.get(id)
        if (!row) return { state: 'not-published' }
        row.engine = 'terminal'; row.sessionId = ''; row.processIdentity = null; row.launch = { state: 'ready' }; row.active = true
        return { state: 'confirmed', entry: structuredClone(row) }
      },
      list: () => [...h.rows.values()],
      byAgent: (id) => h.rows.get(id),
      transaction: async (apply) => {
        h.transactionDepth++
        try { return await apply() } finally { h.transactionDepth-- }
      },
      clearProcessIdentity: (id) => { note(`clearIdentity:${id}`); const r = h.rows.get(id); if (r) r.processIdentity = null; return !!r },
      setActive: (id, active) => { const r = h.rows.get(id); if (r) r.active = active; return !!r },
      updateRuntimes: (id, runtimes: readonly TerminalRuntimeRef[], key) => {
        note(`updateRuntimes:${id}:${(runtimes[0] as TmuxRuntimeRef).paneId}`)
        const r = h.rows.get(id); if (!r) return false
        r.runtimes = [...runtimes]; r.primaryRuntimeKey = key ?? ''; r.active = true
        return true
      },
      setLaunch: (id, launch: AgentLaunch) => {
        note(`setLaunch:${id}:${launch.state}${launch.state === 'failed' ? `:${launch.error}` : ''}`)
        const r = h.rows.get(id); if (!r) return null
        r.launch = launch; return r
      },
      updateProcessIdentity: (id, pi, _gateway, grid) => {
        note(`updateIdentity:${id}:${pi.pid}`)
        const r = h.rows.get(id)
        if (r) { r.processIdentity = pi; if (grid !== undefined) r.grid = grid }
        return !!r
      },
      confirmSessionUnbound: async (id, sid) => { note(`unbind:${sid}`); const row = h.rows.get(id); if (!row) return { state: 'not-published' }; row.sessionId = ''; return { state: 'confirmed', entry: structuredClone(row) } },
      inheritName: (from, to) => { note(`inheritName:${from}->${to}`) },
    },
    livePane: async (runtime) => (opts.alivePanes ?? []).includes(runtime.paneId),
    liveProcess: async (_entry, runtime) => live.has(runtime.paneId) ? identity(1000 + Number(runtime.paneId.slice(1))) : null,
    buildLaunch: async (entry, o) => {
      h.launches.push({ agentId: entry.agentId, ...(o.resumeSessionId ? { resumeSessionId: o.resumeSessionId } : {}) })
      if (opts.refuseLaunch) return { error: 'GRID_ENGINE_UNSUPPORTED', detail: 'no way to point it at a grid' }
      // The shape cli.ts builds: a grid's env and argv when the row kept its launch, a profile's
      // CODEX_HOME otherwise. Only the presence matters here; gridLaunch.ts specs the contents.
      const grid = entry.gridLaunch
      const launch: RestoreLaunch = {
        argv: [entry.engine, ...(o.resumeSessionId ? ['--resume', o.resumeSessionId] : []), ...(grid ? ['--grid', grid.networkId] : [])],
        ...(grid ? { env: { GRID_API_KEY: grid.apiKey } } : entry.codexHome ? { env: { CODEX_HOME: entry.codexHome } } : {}),
      }
      return launch
    },
    createPane: async (entry, launch, control) => {
      note(`createPane:${entry.agentId}`)
      h.launched.push({ agentId: entry.agentId, launch })
      h.paneCreates++
      if (opts.failCreate) return { ok: false, reason: 'tmux said no' }
      await control?.onDispatch?.()
      return { ok: true, runtime: { backend: 'tmux', paneId: h.nextPane.shift() ?? '%99' } }
    },
    respawn: async (runtime, launch, control) => {
      note(`respawn:${runtime.paneId}:${launch.argv.join(' ')}`)
      h.launched.push({ agentId: 'respawn', launch })
      h.respawns++
      await control?.onDispatch?.()
      return { ok: true }
    },
    probeProcess: async (runtime) => {
      const queue = h.probes.get(runtime.paneId) ?? []
      return queue.length ? queue.shift()! : null
    },
    paneState: async (runtime) => {
      const queue = h.states.get(runtime.paneId) ?? []
      return queue.length ? queue.shift()! : { dead: false }
    },
    clearRemainOnExit: async (runtime) => { note(`clearRemainOnExit:${runtime.paneId}`) },
    holdRoute: (key) => { note(`hold:${key}`) },
    releaseRoute: (key) => { note(`release:${key}`); h.released.push(key) },
    triggerHint: async (runtime) => { note(`triggerHint:${runtime.paneId}`) },
    log: () => {},
    budgetMs: opts.budgetMs ?? 60_000,
    settleMs: opts.settleMs ?? 0,
    sleep: async () => {},
  }
  return h
}

/** A watch always ends in `finally { releaseRoute }`; the success path releases once more before the
 *  hint, so "settled" means at least `watches` releases and the LAST one came from a finally. */
const settled = (h: Harness, watches: number, successes = 0) =>
  vi.waitFor(() => { expect(h.released.length).toBe(watches + successes) })

describe('restore ownership across asynchronous work', () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void
    return { promise: new Promise<T>(done => { resolve = done }), resolve }
  }
  const held = () => row({ launch: heldLaunch('store'), dsh: 'test/package' })

  it('Stop beginning during Store preparation cancels restore before Stop removes the row', async () => {
    const h = harness([held()], { alivePanes: ['%3'] })
    const prepared = deferred<RestoreLaunchResult>()
    const saving = deferred<void>()
    const build = vi.fn(() => prepared.promise)
    h.deps.buildLaunch = build
    h.deps.only = new Set(['agent-a'])
    const stopJobs = new Map<string, Promise<void>>()
    h.deps.cancelled = id => stopJobs.has(id)
    const stop = createStopAgentService({
      registry: { resolve: (id: string) => h.rows.get(id) }, stopJobs,
      restartJobs: new AgentRestartCoordinator(), stoppedAgents: { save: vi.fn() }, serverOf: async () => '1:1',
    } as unknown as StopAgentServiceDeps)
    const restoring = restoreAgents(h.deps)
    await vi.waitFor(() => expect(build).toHaveBeenCalledOnce())
    const checkpoint = vi.fn(async () => { await saving.promise; throw new Error('test checkpoint cancelled') })
    const stopping = stop('agent-a', { checkpoint })
    const ended = expect(stopping).rejects.toThrow('test checkpoint cancelled')
    await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledOnce())
    expect(h.rows.get('agent-a')?.launch?.state).toBe('held')
    prepared.resolve({ argv: ['must-not-launch'] })
    expect((await restoring).restored).toEqual([])
    expect(h.respawns).toBe(0)
    saving.resolve()
    await ended
  })

  it('a boot watch keeps the same epoch after pane-swap wiring is installed', async () => {
    const h = harness([row()])
    const restartJobs = new AgentRestartCoordinator()
    const probe = deferred<ProcessIdentity | null>()
    h.deps.revision = id => restartJobs.revision(id)
    h.deps.probeProcess = () => probe.promise
    await restoreAgents(h.deps)
    const swap = createPaneSwap({ restartJobs, byAgent: h.deps.registry.byAgent,
      prepareSessionResume: async () => {}, keepAbandonedConversation: () => {}, serverOf: async () => '41:9', stopNative: async () => {}, askRunning: async () => null,
      typedAgo: () => Infinity, door: () => {}, ending: () => {} })
    expect(swap.restartJobs).toBe(restartJobs)
    probe.resolve(identity(8))
    await settled(h, 1, 1)
    expect(h.rows.get('agent-a')?.processIdentity).toEqual(identity(8))
  })

  it('a completed retarget invalidates the old watch even after its pin is released', async () => {
    const h = harness([row()], { settleMs: 10_000 })
    const jobs = new AgentRestartCoordinator()
    const sleeping = deferred<void>()
    const sleep = vi.fn(() => sleeping.promise)
    let pinned = false
    h.deps.revision = id => jobs.revision(id)
    h.deps.cancelled = () => pinned
    h.deps.sleep = sleep
    h.probes.set('%0', [identity(8)])
    h.states.set('%0', ['gone'])
    await restoreAgents(h.deps)
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledOnce())
    pinned = true
    jobs.cancel('agent-a')
    pinned = false
    sleeping.resolve()
    await settled(h, 1)
    expect(h.respawns).toBe(1)
    expect(h.calls.some(call => call.startsWith('unbind:'))).toBe(false)
  })

  it('the held retry still runs inside its own restart coordinator job', async () => {
    const h = harness([held()], { alivePanes: ['%3'] })
    const jobs = new AgentRestartCoordinator()
    h.deps.revision = id => jobs.revision(id)
    h.deps.cancelled = () => false
    h.probes.set('%3', [identity(7)])
    const retry = createHeldLaunches({ registry: h.deps.registry, announce: () => {}, log: vi.fn(),
      restore: only => restoreAgents({ ...h.deps, only }) })
    await retry.boot(async () => {})
    expect(await jobs.run('agent-a', async () => {
      expect(jobs.busy('agent-a')).toBe(true)
      return retry.restartHeld('agent-a')!
    })).toMatchObject({ ok: true, resumed: true })
    await settled(h, 1, 1)
  })

  it.each(['allocation', 'respawn'] as const)('Stop joins only the dispatched %s and captures its committed pane', async phase => {
    const h = harness([held()], { alivePanes: phase === 'respawn' ? ['%3'] : [] })
    const operations = createPaneOperations()
    const stopJobs = new Map<string, Promise<void>>()
    h.deps.paneOperation = operations.run
    h.deps.paneAllocations = operations.runMany
    h.deps.paneBusy = operations.busy
    h.deps.cancelled = id => stopJobs.has(id)
    h.deps.only = new Set(['agent-a'])
    h.deps.waitingLaunch = () => ({ argv: ['wait'] })
    const reply = deferred<void>()
    const dispatched = vi.fn()
    const mark = vi.fn()
    h.deps.engineStarted = mark
    if (phase === 'allocation') h.deps.createPane = async (_entry, launch, control) => {
      expect(launch.argv).toEqual(['wait'])
      expect(control?.current?.()).toBe(true)
      dispatched()
      await reply.promise
      return { ok: true, runtime: { backend: 'tmux', paneId: '%10' } }
    }
    else h.deps.respawn = async (_runtime, _launch, control) => {
      expect(operations.busy('agent-a')).toBe(true)
      expect(control?.current?.()).toBe(true)
      await control?.onDispatch?.()
      expect(mark).toHaveBeenCalledWith('session-a')
      expect(h.calls).toContain('hold:tmux\u0000%3')
      dispatched()
      await reply.promise
      return { ok: true }
    }
    const stop = createStopAgentService({
      registry: { resolve: (id: string) => h.rows.get(id) }, stopJobs, settlePane: operations.settle,
      restartJobs: new AgentRestartCoordinator(), stoppedAgents: { save: vi.fn() }, serverOf: async () => '1:1',
    } as unknown as StopAgentServiceDeps)
    const restoring = restoreAgents(h.deps)
    await vi.waitFor(() => expect(dispatched).toHaveBeenCalledOnce())
    const checkpoint = vi.fn(async (entry: RegisteredSession) => {
      expect(entry.runtimes).toEqual([{ backend: 'tmux', paneId: phase === 'allocation' ? '%10' : '%3' }])
      throw new Error('test checkpoint cancelled')
    })
    const ended = expect(stop('agent-a', { checkpoint })).rejects.toThrow('test checkpoint cancelled')
    await Promise.resolve()
    expect(checkpoint).not.toHaveBeenCalled()
    reply.resolve()
    await restoring
    await ended
    if (phase === 'allocation') {
      expect(h.respawns).toBe(0)
      expect(mark).not.toHaveBeenCalled()
    }
  })

  it('an old watcher cannot release a newer route hold or undo a competing lifecycle generation', async () => {
    const h = harness([row()])
    const jobs = new AgentRestartCoordinator()
    h.deps.revision = id => jobs.revision(id)
    const probe = deferred<ProcessIdentity | null>()
    const probing = vi.fn(() => probe.promise)
    h.deps.probeProcess = probing
    let generation = 0
    let held = false
    const releases: number[] = []
    h.deps.holdRoute = () => {
      const own = ++generation
      held = true
      return () => { releases.push(own); if (own === generation) held = false }
    }
    await restoreAgents(h.deps)
    await vi.waitFor(() => expect(probing).toHaveBeenCalledOnce())
    h.deps.holdRoute('tmux\u0000%0', 1000)
    await jobs.run('agent-a', async () => ({ ok: false, error: 'new restart' }))
    probe.resolve(identity(7))
    await vi.waitFor(() => expect(releases).toEqual([1]))
    expect(held).toBe(true)
    expect(h.calls.some(call => call.startsWith('updateIdentity'))).toBe(false)
    expect(h.respawns).toBe(1)
  })

  it.each(['create', 'respawn', 'reason'] as const)('a replacement during awaited pane %s is never overwritten', async operation => {
    const h = harness([held()], { alivePanes: operation === 'create' ? [] : ['%3'] })
    h.deps.only = new Set(['agent-a'])
    const pending = deferred<void>()
    const waiting = vi.fn(async () => { await pending.promise })
    h.deps.engineStarted = vi.fn()
    if (operation === 'create') h.deps.createPane = async () => { await waiting(); return { ok: true, runtime: { backend: 'tmux', paneId: '%new' } } }
    else h.deps.respawn = async () => { await waiting(); return { ok: true } }
    if (operation === 'reason') {
      h.deps.waitingLaunch = (_entry, launch) => ({ argv: ['wait', launch.detail] })
      h.deps.buildLaunch = async () => ({ held: 'store', detail: 'Review unconfirmed initialization', holdScope: 'workspace' })
    }
    const result = restoreAgents(h.deps)
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce())
    const replacement = row({ sessionId: 'replacement', launch: { state: 'ready' } })
    h.rows.set('agent-a', replacement)
    pending.resolve()
    expect(await result).toMatchObject({ restored: [], held: [], failed: [] })
    expect(h.rows.get('agent-a')).toEqual(replacement)
    expect(h.deps.engineStarted).not.toHaveBeenCalled()
    expect(h.calls.some(call => /updateRuntimes|setLaunch/.test(call))).toBe(false)
  })

  it.each([false, true])('fresh fallback preserves the conversation and exact held reason: terminal %s', async terminalHost => {
    const h = harness([row({ terminalHost })])
    h.deps.keepAbandoned = vi.fn()
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = (entry, opts) => opts.resumeSessionId ? build(entry, opts)
      : Promise.resolve({ held: 'store', detail: 'Workspace preparation is unconfirmed; review required.', holdScope: 'workspace' })
    h.deps.waitingLaunch = (_entry, launch) => ({ argv: ['wait', launch.detail] })
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.rows.get('agent-a')).toMatchObject({ sessionId: 'session-a', engine: 'claude',
      launch: { state: 'held', detail: 'Workspace preparation is unconfirmed; review required.' } })
    expect(h.calls).toContain('respawn:%0:wait Workspace preparation is unconfirmed; review required.')
    expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
    expect(h.calls.some(call => /unbind|releaseEngine|inheritName/.test(call))).toBe(false)
  })

  it.each([false, true])('fresh fallback cannot respawn or archive after replacement during preparation: terminal %s', async terminalHost => {
    const h = harness([row({ terminalHost })])
    h.deps.keepAbandoned = vi.fn()
    const pending = deferred<RestoreLaunchResult>()
    const build = h.deps.buildLaunch
    const fresh = vi.fn(() => pending.promise)
    h.deps.buildLaunch = (entry, opts) => opts.resumeSessionId ? build(entry, opts) : fresh()
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await vi.waitFor(() => expect(fresh).toHaveBeenCalledOnce())
    const replacement = row({ sessionId: 'replacement' })
    h.rows.set('agent-a', replacement)
    pending.resolve({ argv: ['stale'] })
    await settled(h, 1)
    expect(h.rows.get('agent-a')).toEqual(replacement)
    expect(h.respawns).toBe(1)
    expect(h.deps.keepAbandoned).not.toHaveBeenCalled()
  })
})

describe('restoreAgents — a survey that could not tell', () => {
  it('asks a probe that could not answer again, and judges the row by the answer it then gives', async () => {
    const h = harness([row()])
    const asked: string[] = []
    const panes: Array<boolean | 'unknown'> = ['unknown', 'unknown', true]
    const engines: Array<ProcessIdentity | null | 'unknown'> = ['unknown', identity(7)]
    h.deps.livePane = async () => { asked.push('pane'); return panes.shift()! }
    h.deps.liveProcess = async () => { asked.push('engine'); return engines.shift()! }
    const summary = await restoreAgents(h.deps)
    // Its engine is still running: left alone, re-identified, and no second pane opened beside it.
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(asked).toEqual(['pane', 'pane', 'pane', 'engine', 'engine'])
    expect(h.paneCreates).toBe(0)
    expect(h.calls).toContain('updateIdentity:agent-a:7')
  })

  it('leaves a row alone when tmux or ps cannot say, however often it is asked', async () => {
    // Still unknown after every wait: neither archived as exited nor given a second pane resuming the
    // conversation its first may still be in. The caller keeps discovery from retiring it this boot.
    const alive = row({ agentId: 'alive' })
    const gone = row({ agentId: 'gone', tmuxPane: '%4', runtimes: [{ backend: 'tmux', paneId: '%4' }], primaryRuntimeKey: 'tmux\u0000%4' })
    const h = harness([alive, gone])
    h.deps.livePane = async (runtime) => runtime.paneId === '%3' ? true : false
    let asked = 0
    h.deps.liveProcess = async () => { asked++; return 'unknown' }
    h.deps.surveyRetryMs = [1, 1]
    const summary = await restoreAgents(h.deps)
    expect(summary.unsurveyed).toEqual(['alive', 'gone'])
    // The waits are spent once: the second row, after them, is asked once and left alone.
    expect(asked).toBe(3 + 1)
    expect(summary.failed).toEqual([])
    expect(h.paneCreates).toBe(0)
    expect(h.calls.filter((call) => /releaseEngine|createPane/.test(call))).toEqual([])
  })

  it('a survey that failed outright fails its row with a code of its own beside the reason', async () => {
    const h = harness([row()])
    h.deps.liveProcess = async () => { throw new Error('ps said /Users/sentinel/x') }
    const summary = await restoreAgents(h.deps)
    expect(summary.failed).toEqual([{ agentId: 'agent-a', code: 'SURVEY_FAILED', reason: 'ps said /Users/sentinel/x' }])
  })

  it('each held restore reads a fresh tmux inventory, preserving its pane until it actually disappears', async () => {
    const h = harness([row({ launch: heldLaunch('store') })])
    let panes: TerminalRuntimeRef[] = []
    const list = vi.fn(async () => ({ ok: true as const, panes }))
    h.deps.survey = () => terminalSurvey(list, async () => ({ ok: false, unknown: false }))
    h.deps.only = new Set(['agent-a'])
    h.deps.buildLaunch = async () => ({ held: 'store' })
    await restoreAgents(h.deps)
    panes = [{ backend: 'tmux', paneId: '%0' }]
    await restoreAgents(h.deps)
    expect(h.paneCreates).toBe(1)
    panes = []
    await restoreAgents(h.deps)
    expect(h.paneCreates).toBe(2)
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('the survey reads one pane listing per backend, again only after a read that failed', async () => {
    const tmux = (paneId: string): TerminalRuntimeRef => ({ backend: 'tmux', paneId })
    const pty = (paneId: string): TerminalRuntimeRef => ({ backend: 'ptyhost', instance: 'p1', paneId })
    const listings = new Map<string, Array<{ ok: true; panes: TerminalRuntimeRef[] } | { ok: false }>>([
      ['tmux', [{ ok: false }, { ok: true, panes: [tmux('%3')] }]],
      ['ptyhost', [{ ok: true, panes: [pty('%5')] }]],
    ])
    const reads: string[] = []
    const survey = terminalSurvey(async (runtime) => { reads.push(runtime.backend); return listings.get(runtime.backend)!.shift()! }, async (runtime) =>
      runtime.paneId === '%1' ? { ok: true, identity: identity(1) } : { ok: false, unknown: runtime.paneId === '%2' })
    expect(await survey.livePane!(tmux('%3'))).toBe('unknown')
    expect(await survey.livePane!(tmux('%3'))).toBe(true)
    expect(await survey.livePane!(tmux('%5'))).toBe(false)
    // The same pane id on another backend is another pane: listed by its own backend, once.
    expect(await survey.livePane!(pty('%3'))).toBe(false)
    expect(await survey.livePane!(pty('%5'))).toBe(true)
    expect(reads).toEqual(['tmux', 'tmux', 'ptyhost'])
    expect(await survey.liveProcess(row(), tmux('%1'))).toEqual(identity(1))
    expect(await survey.liveProcess(row(), tmux('%2'))).toBe('unknown')
    expect(await survey.liveProcess(row(), pty('%3'))).toBeNull()
  })
})

describe('restoreAgents — which agents get a pane back', () => {
  it('recreates a missing pane with a resume launch and hands the row over to discovery', async () => {
    const h = harness([row()])
    h.probes.set('%0', [null, identity(500)])

    const summary = await restoreAgents(h.deps)

    expect(summary).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    // Waiting shell allocation is outside the atomic route commit; engine dispatch follows it.
    expect(h.calls.slice(0, 7)).toEqual([
      'createPane:agent-a', 'updateRuntimes:agent-a:%0@tx', 'setLaunch:agent-a:held@tx',
      'clearIdentity:agent-a', 'hold:tmux\u0000%0', 'respawn:%0:claude --resume session-a', 'setLaunch:agent-a:starting',
    ])
    await settled(h, 1, 1)
    // The route is released BEFORE the hint so the pass it triggers sees the pane again.
    expect(h.calls.slice(7)).toEqual([
      'updateIdentity:agent-a:500',
      'clearRemainOnExit:%0',
      'release:tmux\u0000%0',
      'triggerHint:%0',
      'release:tmux\u0000%0', // the finally, idempotent by contract
    ])
    expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'ready' })
  })

  // Discovery keeps an agent whose engine still ran as its terminal server ended for a second look, in memory alone
  // (#5708, core/agents/discovery.ts): the row stays dormant on its old pane id, with the process it had. A daemon that
  // restarts before that look has forgotten it, and finds what any start finds after a server ended with the daemon
  // down: the pane gone and its engine with it. The agent comes back under its own id, resuming its conversation.
  it('brings back an agent kept for a second look when the daemon restarts before that look, never retiring it', async () => {
    const h = harness([row({ active: false, processIdentity: identity(42) })])
    h.probes.set('%0', [null, identity(500)])

    const summary = await restoreAgents(h.deps)

    expect(summary).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    await settled(h, 1, 1)
    expect(h.rows.get('agent-a')).toMatchObject({ active: true, launch: { state: 'ready' }, processIdentity: identity(500),
      runtimes: [{ backend: 'tmux', paneId: '%0' }] })
  })

  it('launches fresh when the row has no session to resume', async () => {
    const h = harness([row({ sessionId: '', boundAt: null })])
    h.probes.set('%0', [identity(1)])
    const engineStarted = vi.fn()
    await restoreAgents({ ...h.deps, engineStarted })
    expect(h.launches).toEqual([{ agentId: 'agent-a' }])
    // No conversation to carry over, so none whose open turn a new engine ends.
    expect(engineStarted).not.toHaveBeenCalled()
    await settled(h, 1, 1)
  })

  it('marks a new engine at dispatch, before it can attach, and never for a refused creation', async () => {
    const h = harness([row(), row({ agentId: 'agent-b', sessionId: 'session-b', tmuxPane: '%1' })])
    h.probes.set('%0', [null, identity(500)])
    h.probes.set('%1', [null, identity(501)])
    const engineStarted = vi.fn()
    let panes = 0
    const createPane = h.deps.createPane
    // The second pane cannot be opened: its conversation keeps whatever engine it had.
    const summary = await restoreAgents({ ...h.deps, engineStarted, createPane: async (entry, launch, control) => (++panes === 2 ? { ok: false, reason: 'no room' } : createPane(entry, launch, control)) })
    expect(summary.restored).toEqual(['agent-a'])
    expect(engineStarted.mock.calls).toEqual([['session-a']])
    await settled(h, 1, 1)
  })

  it('leaves a pane that still runs its engine alone, re-identifying a row that lost its pid', async () => {
    const h = harness([row()], { livePanes: ['%3'] })
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.paneCreates).toBe(0)
    // No identity on the row (a misread reboot, a tmux server that outlived the daemon): the live
    // pid is written back so discovery adopts by process rather than by route.
    expect(h.calls).toEqual(['updateIdentity:agent-a:1003'])
  })

  it('re-identifies a live row whose engine\'s hook dropped its ready launch during the survey', async () => {
    const h = harness([row()], { livePanes: ['%3'], alivePanes: ['%3'] })
    const live = h.deps.liveProcess
    // What a hook's registration does to the row (registry.ts `register`): no `launch`.
    h.deps.liveProcess = async (entry, runtime) => { delete h.rows.get('agent-a')!.launch; return live(entry, runtime) }
    await restoreAgents(h.deps)
    expect(h.calls).toContain('updateIdentity:agent-a:1003')
  })

  it('does not touch a live row that still knows its process', async () => {
    const h = harness([row({ processIdentity: identity(1003) })], { livePanes: ['%3'] })
    await restoreAgents(h.deps)
    expect(h.calls).toEqual([])
  })

  it('rebuilds a ptyhost row in a pane of its own backend, and binds it there', async () => {
    const pty = (paneId: string): TerminalRuntimeRef => ({ backend: 'ptyhost', instance: 'p1', paneId })
    const h = harness([row({ runtimes: [pty('%3')], primaryRuntimeKey: 'ptyhost\u0000p1\u0000%3' })])
    h.deps.restorable = (runtime) => runtime.backend === 'ptyhost'
    const created: TerminalRuntimeRef[] = []
    h.deps.createPane = async (entry, launch, control) => {
      h.paneCreates++; h.launched.push({ agentId: entry.agentId, launch }); await control?.onDispatch?.()
      const runtime = pty(`%${10 + h.paneCreates}`); created.push(runtime)
      return { ok: true, runtime }
    }
    const respawned: TerminalRuntimeRef[] = []
    const respawn = h.deps.respawn
    h.deps.respawn = async (runtime, launch, control, agentId) => { respawned.push(runtime); return respawn(runtime, launch, control, agentId) }
    h.probes.set('%11', [identity(11)])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(created).toEqual([pty('%11')])
    expect(h.rows.get('agent-a')!.runtimes).toEqual([pty('%11')])
    expect(respawned).toEqual([pty('%11')])
    await settled(h, 1, 1)
    expect(h.calls).toContain('triggerHint:%11')
  })

  it('launches a held ptyhost row into its inert shell through respawn with the token, asking its own pane', async () => {
    const pty: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p1', paneId: '%3' }
    const entry = row({ runtimes: [pty], launch: { state: 'held', service: 'native', nativeToken: 'held-token', detail: 'Held' } })
    const h = harness([entry], { alivePanes: ['%3'] })
    h.deps.restorable = (runtime) => runtime.backend === 'ptyhost'
    h.deps.waitingPane = vi.fn(async () => true as const)
    const controls: Array<{ runtime: TerminalRuntimeRef; token?: string }> = []
    const respawn = h.deps.respawn
    h.deps.respawn = async (runtime, launch, control, agentId) => { controls.push({ runtime, token: control.expects?.token }); return respawn(runtime, launch, control, agentId) }
    h.probes.set('%3', [identity(3)])
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual(['agent-a'])
    expect(h.deps.waitingPane).toHaveBeenCalledWith(pty, 'held-token')
    expect(controls).toEqual([{ runtime: pty, token: 'held-token' }])
    expect(h.paneCreates).toBe(0)
  })

  it('a row with no runtime on a restorable backend is skipped, its tmux pane preferred when it has one', async () => {
    const pty: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p1', paneId: '%1' }
    const h = harness([row({ agentId: 'both', runtimes: [pty, { backend: 'tmux', paneId: '%3' }] }), row({ agentId: 'pty-only', runtimes: [pty] })])
    h.deps.restorable = () => true
    h.probes.set('%0', [identity(5)])
    const restoredOn: TerminalRuntimeRef[] = []
    const livePane = h.deps.livePane!
    h.deps.livePane = async (runtime) => { restoredOn.push(runtime); return livePane(runtime) }
    await restoreAgents({ ...h.deps, only: new Set(['both']) })
    expect(restoredOn[0]).toEqual({ backend: 'tmux', paneId: '%3' })
    const none = harness([row({ agentId: 'pty-only', runtimes: [pty] })])
    expect((await restoreAgents(none.deps)).skipped).toEqual([{ agentId: 'pty-only', reason: 'no tmux pane' }])
  })

  it('skips rows with no tmux pane and failed launches, saying why', async () => {
    const h = harness([
      row({ agentId: 'paneless', runtimes: [{ backend: 'ptyhost', instance: 'p1', paneId: '%1' }] }),
      row({ agentId: 'broken', launch: { state: 'failed', error: 'START_TIMEOUT' } }),
    ])
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual([])
    expect(summary.skipped.map((s) => s.agentId)).toEqual(['paneless', 'broken'])
    expect(h.paneCreates).toBe(0)
  })

  it('leaves a guest\'s harness stopped: rebuilt here it would run as the owner, with the owner\'s keys', async () => {
    const h = harness([row({ agentId: 'guests', guest: 'kim@acme.io' })])
    const summary = await restoreAgents(h.deps)
    expect(summary.skipped).toEqual([{ agentId: 'guests', reason: 'a guest\'s harness' }])
    expect(h.paneCreates).toBe(0); expect(h.respawns).toBe(0)
  })

  it('puts a grid agent back on its grid, key and all, when the row kept its launch', async () => {
    const h = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID })])
    h.probes.set('%0', [identity(7)])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['gridded'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.launched).toEqual([{ agentId: 'gridded', launch: { argv: [] } }, { agentId: 'respawn', launch: { argv: ['claude', '--resume', 'session-a', '--grid', 'grid-abc'], env: { GRID_API_KEY: 'gridkey-abc123' } } }])
    await settled(h, 1, 1)
  })

  it('says it restored onto a grid, never which: a person chose its name, and a short one is guessed from a hash', async () => {
    const h = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: { ...GRID, networkName: 'sentinel grid' } })])
    h.probes.set('%0', [identity(7)])
    const log = vi.fn()
    h.deps.log = log
    expect((await restoreAgents(h.deps)).restored).toEqual(['gridded'])
    await settled(h, 1, 1)
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toMatch(/· pane %0 → %\d+ · resuming session- · on a grid$/m)
  })

  it('the fresh fallback of a grid agent is a grid launch too', async () => {
    const h = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID })])
    h.states.set('%0', [{ dead: true }])
    h.probes.set('%0', [null, identity(8)])
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(h.launched.slice(1).map((l) => l.launch.env)).toEqual([{ GRID_API_KEY: 'gridkey-abc123' }, { GRID_API_KEY: 'gridkey-abc123' }])
    expect(h.launched[2].launch.argv).toEqual(['claude', '--grid', 'grid-abc'])
  })

  it('writes on the row the grid each launch puts the engine on, with its process, the fresh fallback\'s included', async () => {
    const now = { baseUrl: 'https://saved.example/now/v1', model: 'm' }
    const h = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID })])
    h.probes.set('%0', [identity(7)])
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = async (entry, options) => ({ ...await build(entry, options) as RestoreLaunch, grid: now })
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(h.rows.get('gridded')!.grid).toEqual(now)

    // Its resume dies, and the fresh launch that follows is on the engine's own login.
    const fresh = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID })])
    fresh.states.set('%0', [{ dead: true }])
    fresh.probes.set('%0', [null, identity(8)])
    const resumed = fresh.deps.buildLaunch
    fresh.deps.buildLaunch = async (entry, options) => ({ ...await resumed(entry, options) as RestoreLaunch, grid: options.resumeSessionId ? now : null })
    await restoreAgents(fresh.deps)
    await settled(fresh, 1, 1)
    expect(fresh.calls).toContain('updateIdentity:gridded:8')
    expect(fresh.rows.get('gridded')!.grid).toBeNull()
  })

  it('writes on the row the home each launch puts the engine in, with its process, the fresh fallback\'s included (#6416)', async () => {
    const at = (transcriptPath: string | null) => ({ home: null, transcriptPath, resumeOnly: false })
    const h = harness([row({ codexHome: '/homes/mine' })]), fresh = harness([row({ codexHome: '/homes/mine' })])
    h.probes.set('%0', [identity(7)])
    fresh.states.set('%0', [{ dead: true }])
    fresh.probes.set('%0', [null, identity(8)])
    for (const each of [h, fresh]) {
      const build = each.deps.buildLaunch
      each.deps.buildLaunch = async (entry, options) =>
        ({ ...await build(entry, options) as RestoreLaunch, home: at(options.resumeSessionId ? '/homes/default/conversation.jsonl' : null) })
      await restoreAgents(each.deps)
      await settled(each, 1, 1)
    }
    expect(h.rows.get('agent-a')).toMatchObject({ processIdentity: identity(7), home: at('/homes/default/conversation.jsonl') })
    expect(fresh.rows.get('agent-a')).toMatchObject({ processIdentity: identity(8), home: at(null) })
  })

  it('writes the grid an earlier daemon\'s launch left on the row once it finds that launch\'s engine', async () => {
    // That launch wrote its record on the row before it dispatched (`refreshGridWebSearch`); its engine was never seen.
    const entry = row({ agentId: 'gridded', grid: { baseUrl: 'https://grid.example/old/relay', model: null }, gridLaunch: { ...GRID, model: 'm' },
      launch: { state: 'starting', nativeToken: 'original' } })
    const h = harness([entry], { alivePanes: ['%3'] })
    h.deps.waitingPane = vi.fn(async () => false)
    h.probes.set('%3', [identity(9)])
    await restoreAgents(h.deps)
    await vi.waitFor(() => expect(h.calls).toContain('updateIdentity:gridded:9'))
    expect(entry.grid).toEqual({ baseUrl: GRID.baseUrl, model: 'm' })
    expect(h.launches).toEqual([])
  })

  it('does not relaunch a grid agent whose credential was never persisted, and marks it so', async () => {
    // A row written before `gridLaunch` existed: it knows WHERE it pointed and nothing else. On the
    // engine's own login it would spend the wrong account while looking identical.
    const h = harness([row({ agentId: 'legacy', grid: { baseUrl: 'https://grid.example/relay', model: null } })])
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual([])
    expect(summary.skipped).toEqual([{ agentId: 'legacy', reason: expect.stringMatching(/credential not persisted/) }])
    expect(h.paneCreates).toBe(0)
    expect(h.calls).toEqual([`setLaunch:legacy:failed:${GRID_CREDENTIAL_REQUIRED}`])
  })

  it('a launch the machine cannot build fails the row instead of opening a pane on the wrong login', async () => {
    const h = harness([row({ agentId: 'gridded', grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID })], { refuseLaunch: true })
    const summary = await restoreAgents(h.deps)
    expect(summary.failed).toEqual([{ agentId: 'gridded', code: 'GRID_ENGINE_UNSUPPORTED', reason: 'no way to point it at a grid' }])
    expect(h.paneCreates).toBe(1)
    expect(h.respawns).toBe(0)
    expect(h.launched[0].launch.argv).toEqual([])
    expect(h.calls.at(-1)).toBe('setLaunch:gridded:failed:GRID_ENGINE_UNSUPPORTED')
  })

  it('a launch Windows refuses fails that row alone: the rest of the pass is restored', async () => {
    const h = harness([row(), row({ agentId: 'agent-b', sessionId: 'session-b', tmuxPane: '%1' })])
    h.probes.set('%0', [identity(500)])
    h.probes.set('%1', [identity(501)])
    // The core's restore launch (core/agents/restoreLaunch.ts) over a launch that throws for agent-a, as
    // buildEngineLaunchArgv does for a batch-file engine cmd.exe would misread. Thrown, it skipped the whole pass.
    h.deps.buildLaunch = createRestoreLaunch({
      checkFolder: async () => 'folder',
      relaunchOverrides: async () => ({ ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => ({ bypassPermission: false }),
      prepareSessionResume: async () => {}, refreshGridWebSearch: () => {}, askRunning: async () => null,
      receipts: { firstLaunchTask: () => null },
      launch: (entry) => {
        if (entry.agentId === 'agent-a') throw new WindowsBatchLaunchRefused('claude', 'C:\\tools\\claude.cmd')
        return { argv: [entry.engine, '--resume', entry.sessionId] }
      },
    })
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual(['agent-b'])
    expect(summary.failed).toEqual([{ agentId: 'agent-a', code: 'ENGINE_LAUNCH_REFUSED', reason: expect.stringContaining('claude.cmd is a batch file') }])
    expect(h.calls).toContain('setLaunch:agent-a:failed:ENGINE_LAUNCH_REFUSED')
    await settled(h, 1, 1)
  })

  describe('a row whose folder\'s computer does not answer', () => {
    const SHARE = '\\\\192.0.2.1\\x\\proj'
    // The core's restore launch over a check that answers for the share only.
    const restoreLaunch = () => createRestoreLaunch({
      checkFolder: async (path): Promise<FolderAnswer> => path === SHARE ? 'not-answering' : 'folder',
      relaunchOverrides: async () => ({ ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => ({ bypassPermission: false }),
      prepareSessionResume: async () => {}, refreshGridWebSearch: () => {}, askRunning: async () => null,
      receipts: { firstLaunchTask: () => null },
      launch: (entry) => ({ argv: [entry.engine, '--resume', entry.sessionId] }),
    })
    const folderLines = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(call => String(call[0])).filter(line => line.includes('waiting for folder'))

    it('is held for its folder and holds no other row of the pass', async () => {
      const h = harness([row({ cwd: SHARE }), row({ agentId: 'agent-b', sessionId: 'session-b', tmuxPane: '%1' })])
      h.probes.set('%1', [identity(501)])
      h.deps.buildLaunch = restoreLaunch()
      const summary = await restoreAgents(h.deps)
      expect(summary.held).toEqual(['agent-a'])
      expect(summary.restored).toEqual(['agent-b'])
      expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'held', service: 'folder', detail: FOLDER_HELD })
      await settled(h, 1, 1)
    })

    it('a held pass logs nothing for a row held again for the same reason', async () => {
      const h = harness([row({ cwd: SHARE })], { alivePanes: ['%0'] })
      h.deps.buildLaunch = restoreLaunch()
      const log = h.deps.log = vi.fn()
      expect((await restoreAgents(h.deps)).held).toEqual(['agent-a'])
      expect((await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).held).toEqual(['agent-a'])
      expect(folderLines(log)).toEqual(['[restore] claude · agent agent-a · held in pane %0 · waiting for folder'])
    })

    // A share down for hours: a pass every 30 s rewrote registry.json with the same row each time.
    it('a held pass writes nothing for a row held again for the same reason', async () => {
      const h = harness([row({ cwd: SHARE })], { alivePanes: ['%0'] })
      h.deps.buildLaunch = restoreLaunch()
      await restoreAgents(h.deps)
      const written = h.calls.length
      expect((await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).held).toEqual(['agent-a'])
      expect(h.calls.slice(written).filter(call => call.startsWith('setLaunch'))).toEqual([])
      expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'held', service: 'folder', detail: FOLDER_HELD })
    })

    it.each([
      ['another service', heldLaunch('store')],
      ['other words', { state: 'held', service: 'folder', detail: 'Waiting for folder.' } as const],
    ])('a held pass logs a row whose reason changed: %s', async (_label, launch) => {
      const h = harness([row({ cwd: SHARE, launch })], { alivePanes: ['%3'] })
      h.deps.buildLaunch = restoreLaunch()
      const log = h.deps.log = vi.fn()
      expect((await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).held).toEqual(['agent-a'])
      expect(folderLines(log)).toEqual(['[restore] claude · agent agent-a · held in pane %3 · waiting for folder'])
      expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'held', service: 'folder', detail: FOLDER_HELD })
    })
  })

  it('a Codex profile agent comes back under its own CODEX_HOME', async () => {
    const h = harness([row({ agentId: 'profiled', engine: 'codex', codexHome: '/home/u/.codex-work' })])
    h.probes.set('%0', [identity(9)])
    await restoreAgents(h.deps)
    expect(h.launched[1].launch.env).toEqual({ CODEX_HOME: '/home/u/.codex-work' })
    await settled(h, 1, 1)
  })

  it('records a pane that could not be opened and leaves the row untouched', async () => {
    const h = harness([row()], { failCreate: true })
    const summary = await restoreAgents(h.deps)
    expect(summary.failed).toEqual([{ agentId: 'agent-a', code: 'WAITING_PANE_FAILED', reason: 'tmux said no' }])
    expect(h.calls).not.toContainEqual(expect.stringMatching(/^updateRuntimes/))
    expect(h.calls).not.toContainEqual(expect.stringMatching(/^hold/))
    expect(h.rows.get('agent-a')?.tmuxPane).toBe('%3')
  })

  it.each([
    ['says why', async () => ({ ok: false as const, reason: 'tmux said no in /Users/sentinel/x' }), 'tmux said no in /Users/sentinel/x', 'text(33)'],
    ['throws', async () => { throw new Error('tmux said no in /Users/sentinel/x') }, 'Error: tmux said no in /Users/sentinel/x', 'text(40)'],
  ])('logs a pane that %s by the length of its reason, never its words', async (_label, respawn, reason, logged) => {
    const h = harness([row()])
    const log = vi.fn()
    h.deps.log = log
    // A terminal host's refusal can quote the folder it was asked to open the pane in.
    h.deps.respawn = respawn
    const summary = await restoreAgents(h.deps)
    expect(summary.failed).toEqual([{ agentId: 'agent-a', code: 'PANE_FAILED', reason }])
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain(`[restore] claude · agent agent-a · could not open a pane · ${logged}`)
  })

  it('restores several agents inside one transaction so reused pane ids cannot evict each other', async () => {
    const h = harness([row({ agentId: 'a', runtimes: [{ backend: 'tmux', paneId: '%1' }] }), row({ agentId: 'b', runtimes: [{ backend: 'tmux', paneId: '%0' }] })])
    h.probes.set('%0', [identity(1)])
    h.probes.set('%1', [identity(2)])
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual(['a', 'b'])
    expect(h.calls.filter((c) => c.startsWith('updateRuntimes'))).toEqual(['updateRuntimes:a:%0@tx', 'updateRuntimes:b:%1@tx'])
    await settled(h, 2, 2)
  })
})

describe('restoreAgents — held until the service a launch asks is ready', () => {
  /** A grid agent's launch asks models; `answers` is what each ask of it gets, in turn (a launch, by default). */
  const withModels = (h: Harness, answers: Array<'held' | 'refused'> = []) => {
    const build = h.deps.buildLaunch
    h.deps.needs = (entry) => entry.gridLaunch ? 'models' : null
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['wait', held.detail] })
    h.deps.killPane = async (runtime) => { h.calls.push(`kill:${runtime.paneId}`) }
    h.deps.buildLaunch = async (entry, o): Promise<RestoreLaunchResult> => {
      const answer = entry.gridLaunch ? answers.shift() : undefined
      if (answer === 'held') { h.launches.push({ agentId: entry.agentId }); return { held: 'models' } }
      if (answer === 'refused') { h.launches.push({ agentId: entry.agentId }); return { error: 'GRID_ENGINE_UNSUPPORTED', detail: 'no way there' } }
      return build(entry, o)
    }
  }
  const HELD = heldLaunch('models')
  const gridRow = (agentId: string, over: Partial<RegisteredSession> = {}) => row({
    agentId, sessionId: `session-${agentId}`, grid: { baseUrl: GRID.baseUrl, model: null }, gridLaunch: GRID,
    runtimes: [{ backend: 'tmux', paneId: `%${agentId.length + 40}` }], primaryRuntimeKey: '', tmuxPane: '', ...over,
  })

  it('says what a held agent waits for, in the words its pane shows', () => {
    expect(HELD).toEqual({ state: 'held', service: 'models', detail: 'Waiting for the models service. This harness starts by itself once the models service is running.' })
    expect(heldLaunch('store')).toMatchObject({ detail: expect.stringContaining('Waiting for the Store.') })
    expect(heldLaunch('search')).toMatchObject({ detail: expect.stringContaining('Waiting for search.') })
  })

  it('at boot asks no service: an agent whose launch needs one waits in a pane of its own, held, and the rest come back as ever', async () => {
    const h = harness([row(), gridRow('gridded')])
    withModels(h)
    h.deps.defer = true
    h.probes.set('%0', [identity(5)])
    const summary = await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(summary).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: ['gridded'], unsurveyed: [] })
    // Only the agent on its own login was built; the grid agent's pane runs the reason, nothing else.
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    expect(h.launched.find((l) => l.agentId === 'gridded')?.launch).toEqual({ argv: ['wait', HELD.state === 'held' ? HELD.detail : ''] })
    expect(h.rows.get('gridded')).toMatchObject({ launch: HELD, runtimes: [{ backend: 'tmux', paneId: '%1' }] })
    // In the boot's one transaction with every other pane, so no pane id it reuses is left on a stale row.
    expect(h.calls).toContain('updateRuntimes:gridded:%1@tx')
    expect(h.calls).toContain('setLaunch:gridded:held@tx')
  })

  it('launches a held agent into the pane it waits in, outside any transaction, once the service can be asked', async () => {
    const h = harness([gridRow('gridded', { launch: HELD })], { alivePanes: ['%47'] })
    withModels(h)
    h.deps.only = new Set(['gridded'])
    h.probes.set('%47', [identity(8)])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['gridded'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.paneCreates).toBe(0)
    expect(h.calls.filter((call) => call.endsWith('@tx'))).toEqual([])
    expect(h.calls).toContain('respawn:%47:claude --resume session-gridded --grid grid-abc')
    expect(h.calls).toContain('setLaunch:gridded:starting')
    await settled(h, 1, 1)
  })

  it('asks a service that cannot be asked once a pass: every agent after it that needs it is held unasked', async () => {
    const h = harness([gridRow('first', { launch: HELD }), gridRow('second', { launch: HELD }), row({ agentId: 'own', sessionId: 'session-own' })], { alivePanes: ['%45'] })
    withModels(h, ['held', 'held'])
    h.probes.set('%1', [identity(6)])
    const summary = await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(summary.held).toEqual(['first', 'second'])
    expect(summary.restored).toEqual(['own'])
    // One ask of models, for the first; the second waits without one, in a new pane since its own went.
    expect(h.launches.filter((l) => l.agentId !== 'own')).toEqual([{ agentId: 'first' }])
    expect(h.launched.find((l) => l.agentId === 'second')?.launch.argv[0]).toBe('wait')
    expect(h.rows.get('first')?.launch).toEqual(HELD)
    expect(h.rows.get('second')?.launch).toEqual(HELD)
  })

  it('asks a failed Store only once when each harness also needs models', async () => {
    const h = harness([gridRow('first', { launch: HELD, dsh: 'test/draw' }), gridRow('second', { launch: HELD, dsh: 'test/draw' })])
    withModels(h)
    h.deps.needs = () => ['models', 'store']
    const asks: string[] = []
    h.deps.buildLaunch = async entry => { asks.push(entry.agentId); return { held: 'store' } }
    const summary = await restoreAgents(h.deps)
    expect(asks).toEqual(['first'])
    expect(summary.held).toEqual(['first', 'second'])
    expect(summary.failed).toEqual([])
    expect(h.rows.get('first')?.launch).toEqual(heldLaunch('store'))
    expect(h.rows.get('second')?.launch).toEqual(heldLaunch('store'))
  })

  it.each(['removed', 'stopped', 'moved', 'rebound'] as const)('a held restore cannot undo a session %s while preparation was in flight', async change => {
    const entry = gridRow('gridded', { launch: HELD })
    const h = harness([entry], { alivePanes: ['%47'] })
    withModels(h)
    h.deps.only = new Set(['gridded'])
    h.deps.buildLaunch = async () => {
      if (change === 'removed') h.rows.delete('gridded')
      else {
        const row = h.rows.get('gridded')!
        h.rows.set('gridded', { ...row, ...(change === 'stopped' ? { launch: undefined } : change === 'rebound'
          ? { sessionId: 'new-session' } : { runtimes: [{ backend: 'tmux', paneId: '%99' }], primaryRuntimeKey: 'tmux\u0000%99' }) })
      }
      return { argv: ['must-not-run'] }
    }
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual([])
    expect(h.calls.filter(call => call.startsWith('respawn:'))).toEqual([])
    expect(h.paneCreates).toBe(0)
  })

  it('keeps an unconfirmed workspace held with its exact reason while other workspaces can launch', async () => {
    const h = harness([gridRow('first', { launch: HELD }), gridRow('second', { launch: HELD })], { alivePanes: ['%45', '%46'] })
    withModels(h)
    h.deps.only = new Set(['first', 'second'])
    const original = h.deps.buildLaunch
    h.deps.buildLaunch = async (entry, opts) => entry.agentId === 'first'
      ? { held: 'store', holdScope: 'workspace', detail: 'Workspace preparation is unconfirmed; review required.' }
      : original(entry, opts)
    h.probes.set('%46', [identity(8)])
    const summary = await restoreAgents(h.deps)
    expect(summary.held).toEqual(['first'])
    expect(summary.restored).toEqual(['second'])
    expect(h.rows.get('first')?.launch).toMatchObject({ state: 'held', service: 'store', detail: 'Workspace preparation is unconfirmed; review required.' })
    expect(h.calls).toContain('respawn:%45:wait Workspace preparation is unconfirmed; review required.')
    await settled(h, 1, 1)
  })

  it('never fails or skips a held agent: the next restore holds it again, its pane gone with a reboot', async () => {
    const h = harness([gridRow('gridded', { launch: HELD, resumeOnly: true })])
    withModels(h)
    h.deps.defer = true
    h.deps.retainStopped = vi.fn(async () => ({ state: 'confirmed' as const, entry: null }))
    const summary = await restoreAgents(h.deps)
    expect(summary.held).toEqual(['gridded'])
    expect(summary.skipped).toEqual([])
    // A confirmed conversation it held: not sent back to the archive like an unconfirmed one.
    expect(h.deps.retainStopped).not.toHaveBeenCalled()
    expect(h.rows.get('gridded')?.launch).toEqual(HELD)
  })

  it('closes the pane of a held agent whose launch then fails, or whose conversation is gone', async () => {
    const h = harness([gridRow('refused', { launch: HELD }), gridRow('lost', { launch: HELD, resumeOnly: true, sessionId: '' })], { alivePanes: ['%47', '%44'] })
    withModels(h, ['refused'])
    const summary = await restoreAgents(h.deps)
    expect(summary.failed.map(({ agentId, code }) => [agentId, code])).toEqual([['refused', 'GRID_ENGINE_UNSUPPORTED'], ['lost', 'RESUME_UNAVAILABLE']])
    expect(h.calls).toContain('kill:%47')
    expect(h.calls).toContain('kill:%44')
    expect(h.rows.get('refused')?.launch).toMatchObject({ state: 'failed', error: 'GRID_ENGINE_UNSUPPORTED' })
  })

  it('reports a held agent no pane could be opened for, and opens none without a waiting launch to give it', async () => {
    const h = harness([gridRow('gridded')], { failCreate: true })
    withModels(h)
    h.deps.defer = true
    expect((await restoreAgents(h.deps)).failed).toEqual([{ agentId: 'gridded', code: 'WAITING_PANE_FAILED', reason: 'tmux said no' }])
    const bare = harness([gridRow('gridded')])
    bare.deps.needs = () => 'models'
    bare.deps.defer = true
    expect((await restoreAgents(bare.deps)).held).toEqual(['gridded'])
    expect(bare.launched).toEqual([{ agentId: 'gridded', launch: { argv: [] } }])
  })

  it('leaves every agent a pass was not asked about as it is', async () => {
    const h = harness([row(), gridRow('gridded', { launch: HELD })], { alivePanes: ['%47'] })
    withModels(h, ['held'])
    h.deps.only = new Set(['gridded'])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: ['gridded'], unsurveyed: [] })
    expect(h.launches).toEqual([{ agentId: 'gridded' }])
  })

  it.each([false, true])('holds an agent whose service and waiting pane are unavailable (throwing reply %s)', async throws => {
    const h = harness([gridRow('gridded')])
    withModels(h, [undefined as never, 'held'])
    h.probes.set('%0', [null, null])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.calls).toContain(`respawn:%0:wait ${HELD.state === 'held' ? HELD.detail : ''}`)
    expect(h.rows.get('gridded')?.launch).toEqual(HELD)
    // A waiting pane that cannot be had preserves the conversation and both reasons.
    const stuck = harness([gridRow('gridded')])
    withModels(stuck, [undefined as never, 'held'])
    const respawn = stuck.deps.respawn
    let dispatched = false
    stuck.deps.respawn = async (...args) => { if (dispatched) { if (throws) throw new Error('test uncertain reply'); return { ok: false } }; dispatched = true; return respawn(...args) }
    stuck.probes.set('%0', [null, null])
    stuck.states.set('%0', [{ dead: true }])
    await restoreAgents(stuck.deps)
    await settled(stuck, 1)
    expect(stuck.rows.get('gridded')).toMatchObject({ sessionId: 'session-gridded', launch: { state: 'held', service: 'models', detail: expect.stringContaining(throws ? 'test uncertain reply' : 'unknown reason') } })
    expect(stuck.calls.some(call => /unbind:|inheritName:/.test(call))).toBe(false)
    // Even a missing waiting shell is recoverable once preparation can be asked again.
    stuck.deps.only = new Set(['gridded'])
    stuck.deps.respawn = respawn
    stuck.probes.set('%1', [identity(12)])
    expect((await restoreAgents(stuck.deps)).restored).toEqual(['gridded'])
    await settled(stuck, 2, 1)
    expect(stuck.rows.get('gridded')?.sessionId).toBe('session-gridded')
  })

  it('a waiting pane that could not be shown is logged by the service it waits for, never the pane\'s refusal', async () => {
    const h = harness([row({ terminalHost: true, engine: 'claude', gridLaunch: GRID })])
    h.deps.needs = () => null
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['wait', held.detail] })
    const build = h.deps.buildLaunch
    let asks = 0
    h.deps.buildLaunch = async (entry, o) => (++asks === 2 ? { held: 'models' } : build(entry, o))
    const respawn = h.deps.respawn
    // A terminal host's refusal can quote the folder of the pane it was asked to show.
    h.deps.respawn = async (runtime, launch, control, agentId) => launch.argv[0] === 'wait'
      ? { ok: false, reason: 'the pane at /Users/sentinel/x is gone' } : respawn(runtime, launch, control, agentId)
    const log = vi.fn()
    h.deps.log = log
    h.probes.set('%0', [null, null])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    // The person still reads why, on the row.
    await vi.waitFor(() => expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'held', detail: expect.stringContaining('/Users/sentinel/x') }))
    const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(lines).not.toContain('sentinel')
    expect(lines).toContain('[restore] claude · agent agent-a · held · waiting for models · its waiting pane could not be shown')
  })

  it('holds a terminal whose adopted engine needs a service to come back, too', async () => {
    const h = harness([row({ terminalHost: true, engine: 'claude', gridLaunch: GRID })])
    h.deps.needs = () => null
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['wait', held.detail] })
    const build = h.deps.buildLaunch
    let asks = 0
    h.deps.buildLaunch = async (entry, o) => (++asks === 2 ? { held: 'models' } : build(entry, o))
    h.probes.set('%0', [null, null])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.rows.get('agent-a')?.launch).toEqual(HELD)
  })
})

describe('restoreAgents — waiting for the engine', () => {
  it('keeps an explicit resume failure instead of silently starting fresh after a daemon restart', async () => {
    const h = harness([row({ resumeOnly: true })])
    h.probes.set('%0', [null, null])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.respawns).toBe(1)
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'RESUME_FAILED' })
    expect(h.calls).not.toContain('unbind:session-a')
  })

  it('does not create a fresh conversation if a resume-only binding is missing', async () => {
    const h = harness([row({ resumeOnly: true, sessionId: '' })])
    await restoreAgents(h.deps)
    expect(h.launches).toEqual([])
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'RESUME_UNAVAILABLE' })
  })

  it('falls back to a fresh launch once when the resumed engine dies, and unbinds the stale session', async () => {
    const h = harness([row()])
    h.probes.set('%0', [null, null, identity(9)])
    h.states.set('%0', [{ dead: true }, { dead: false }])

    await restoreAgents(h.deps)
    await settled(h, 1, 1)

    expect(h.respawns).toBe(2)
    expect(h.launches).toEqual([
      { agentId: 'agent-a', resumeSessionId: 'session-a' },
      { agentId: 'agent-a' },
    ])
    const tail = h.calls.slice(7)
    expect(tail.slice(0, 4)).toEqual(['inheritName:session-a->agent-a', 'unbind:session-a', 'hold:tmux\u0000%0', 'respawn:%0:claude'])
    expect(tail).toContain('updateIdentity:agent-a:9')
    expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'ready' })
  })

  it('keeps the conversation the fresh launch leaves, before it is unbound', async () => {
    const h = harness([row()])
    const kept: Array<{ agentId: string; sessionId: string; unbound: boolean }> = []
    h.deps.keepAbandoned = (left) => { kept.push({ agentId: left.agentId, sessionId: left.sessionId, unbound: h.calls.includes('unbind:session-a') }) }
    h.probes.set('%0', [null, null, identity(9)])
    h.states.set('%0', [{ dead: true }, { dead: false }])

    await restoreAgents(h.deps)
    await settled(h, 1, 1)

    expect(kept).toEqual([{ agentId: 'agent-a', sessionId: 'session-a', unbound: false }])
  })

  it('treats an engine that appears and then exits inside the settling window as a rejected resume', async () => {
    const h = harness([row()], { settleMs: 50 })
    // First probe: the resumed claude is up. Settling poll: the pane is dead. After the fresh
    // respawn: up again, and this time it stays.
    h.probes.set('%0', [identity(7), identity(8)])
    h.states.set('%0', [{ dead: true }])

    await restoreAgents(h.deps)
    await settled(h, 1, 1)

    expect(h.respawns).toBe(2)
    expect(h.launches.map((l) => l.resumeSessionId ?? 'fresh')).toEqual(['session-a', 'fresh'])
    const tail = h.calls.slice(7)
    expect(tail.slice(0, 7)).toEqual(['updateIdentity:agent-a:7', 'clearIdentity:agent-a', 'setLaunch:agent-a:starting',
      'inheritName:session-a->agent-a', 'unbind:session-a', 'hold:tmux\u0000%0', 'respawn:%0:claude'])
    expect(tail).toContain('updateIdentity:agent-a:8')
    expect(tail).toContain('clearRemainOnExit:%0')
    // remain-on-exit was NOT cleared before the first engine died — that is what kept the pane.
    expect(tail.indexOf('clearRemainOnExit:%0')).toBeGreaterThan(tail.indexOf('respawn:%0:claude'))
    expect(h.rows.get('agent-a')?.launch).toEqual({ state: 'ready' })
  })

  it('fails a fresh engine that exits inside the settling window', async () => {
    const h = harness([row({ sessionId: '', boundAt: null })], { settleMs: 50 })
    h.probes.set('%0', [identity(7)])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.respawns).toBe(1)
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'ENGINE_DID_NOT_START' })
  })

  it('gives up after the fresh launch dies too', async () => {
    const h = harness([row()])
    h.states.set('%0', [{ dead: true }, { dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.respawns).toBe(2)
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'ENGINE_DID_NOT_START' })
  })

  it('does not retry fresh when there was no resume to blame', async () => {
    const h = harness([row({ sessionId: '', boundAt: null })])
    h.states.set('%0', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.respawns).toBe(1)
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'ENGINE_DID_NOT_START' })
  })

  it('fails the launch when the pane vanishes entirely', async () => {
    const h = harness([row()])
    h.states.set('%0', ['gone'])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'ENGINE_DID_NOT_START' })
  })

  it('asks again when tmux could not say how the pane is, and binds the engine once it shows', async () => {
    // A read that timed out while the daemon's event loop was held: it failed the restore on the spot.
    const h = harness([row()])
    h.probes.set('%0', [null, null, identity(500)])
    h.states.set('%0', ['unknown', 'unknown'])
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(h.calls).toContain('updateIdentity:agent-a:500')
    expect(h.calls.some((call) => call.startsWith('setLaunch:agent-a:failed'))).toBe(false)
  })

  it('a pane tmux could not read while the resumed engine settles is no reason to start it over', async () => {
    // The relaunch this used to set off unbound the conversation and respawned the pane over an engine
    // that was working.
    const h = harness([row()], { settleMs: 50 })
    h.probes.set('%0', [identity(500)])
    h.states.set('%0', ['unknown', 'unknown', 'unknown'])
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(h.respawns).toBe(1)
    expect(h.calls.some((call) => call.startsWith('unbind:'))).toBe(false)
    expect(h.calls).toContain('triggerHint:%0')
  })

  it('times out with the launch marked, never leaving the route held', async () => {
    const h = harness([row()], { budgetMs: 0 })
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'START_TIMEOUT' })
    expect(h.released).toEqual(['tmux\u0000%0'])
  })

  it('stops quietly when the agent was deleted while its engine was starting', async () => {
    const h = harness([row()])
    h.probes.set('%0', [null])
    const deps = { ...h.deps }
    let polls = 0
    deps.probeProcess = async () => { if (++polls === 2) h.rows.delete('agent-a'); return null }
    await restoreAgents(deps)
    await settled(h, 1)
    expect(h.calls.filter((c) => c.startsWith('setLaunch:agent-a:failed'))).toEqual([])
  })

  const started = { ...identity(7), executable: 'node' }
  /** Records each write, and runs its refresh before it publishes, as `confirmLaunch` does. */
  const refreshing = (h: Harness) => {
    const publish = h.deps.registry.confirmLaunch
    const writes: Array<[string | undefined, number | undefined]> = []
    h.deps.registry.confirmLaunch = async (id, input, authority) => {
      writes.push([input.processIdentity?.executable, authority?.expires])
      await authority?.refresh?.()
      return publish(id, input, authority)
    }
    return writes
  }

  it('publishes an engine that named itself between the look and the refresh, then settles and hands the pane over', async () => {
    const h = harness([row()])
    h.probes.set('%0', [started, identity(7), identity(7)])   // the look, the refused refresh, the re-write's refresh
    const writes = refreshing(h), log = vi.fn()
    h.deps.log = log
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(writes.map(([executable]) => executable)).toEqual(['node', 'claude'])
    expect(writes[0]![1]).toEqual(expect.any(Number))
    expect(writes[1]![1]).toBe(writes[0]![1])   // restore's own expires, for both
    expect(h.rows.get('agent-a')).toMatchObject({ processIdentity: identity(7), launch: { state: 'ready' } })
    expect(h.calls).toContain('clearRemainOnExit:%0')
    const lines = log.mock.calls.map(call => call.join(' '))
    expect(lines).toContain('[restore] publication · engine renamed · agent-a')
    expect(lines.some(line => line.includes('engine up'))).toBe(true)
    expect(lines.some(line => line.includes('watch failed'))).toBe(false)
  })

  it('re-writes once when its own retry after a first hook is the look that sees the new name', async () => {
    const h = harness([row({ sessionId: '' })])
    h.probes.set('%0', [started, identity(7), identity(7)])   // the look, the retry's own refresh, the re-write's refresh
    const publish = h.deps.registry.confirmLaunch
    const writes: Array<string | undefined> = []
    h.deps.registry.confirmLaunch = async (id, input, authority) => {
      writes.push(input.processIdentity?.executable)
      if (writes.length === 1) {
        // The engine's first hook bound this process while the write was prepared.
        Object.assign(h.rows.get(id)!, { sessionId: 'hooked', processIdentity: started })
        throw new RegistryOwnershipChanged('the registry owner changed while its write was being prepared')
      }
      await authority?.refresh?.()
      return publish(id, input, authority)
    }
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(writes).toEqual(['node', 'claude'])
    expect(h.rows.get('agent-a')).toMatchObject({ sessionId: 'hooked', processIdentity: identity(7), launch: { state: 'ready' } })
    expect(h.calls).toContain('clearRemainOnExit:%0')
  })

  it.each([
    ['pid', identity(8)],
    ['start', { ...identity(7), startMarker: 'start again' }],
  ])('ends the watch, as before, when a Node runtime\'s %s changed before the refresh', async (_part, changed) => {
    const h = harness([row()])
    h.probes.set('%0', [started, changed])
    const writes = refreshing(h), log = vi.fn()
    h.deps.log = log
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(writes).toHaveLength(1)
    expect(h.rows.get('agent-a')?.launch).not.toEqual({ state: 'ready' })
    expect(h.calls).not.toContain('clearRemainOnExit:%0')
    const lines = log.mock.calls.map(call => call.join(' '))
    expect(lines.some(line => line.includes('watch failed'))).toBe(true)
    expect(lines.some(line => line.includes('engine renamed'))).toBe(false)
  })

  // Restore's deadline is what is left of its watch, not `publishEngine`'s default 5 s: a publication, and its
  // re-write, never outlive the watch that made them.
  it('publishes an engine that named itself within what is left of the watch\'s budget, the re-write too', async () => {
    const h = harness([row()], { budgetMs: 1_000 })
    h.probes.set('%0', [started, identity(7), identity(7)])
    const writes = refreshing(h)
    const before = performance.now()
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(writes.map(([executable]) => executable)).toEqual(['node', 'claude'])
    expect(writes[1]![1]).toBe(writes[0]![1])
    expect(writes[0]![1]).toBeGreaterThanOrEqual(before)
    expect(writes[0]![1]).toBeLessThanOrEqual(performance.now() + 1_000)
  })
})

describe('restoreAgents — terminals', () => {
  const terminal = (overrides: Partial<RegisteredSession> = {}) =>
    row({ agentId: 'term-1', engine: 'terminal', terminalHost: true, sessionId: '', boundAt: null, ...overrides })

  it('leaves a terminal whose pane is still there alone — a shell has no engine process to look for', async () => {
    const h = harness([terminal()], { alivePanes: ['%3'] })
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.paneCreates).toBe(0)
    expect(h.calls).toEqual([])
  })

  it('recreates a terminal whose pane is gone as a ready shell: no hold, no engine watch', async () => {
    const h = harness([terminal()])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['term-1'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.launches).toEqual([{ agentId: 'term-1' }])
    expect(h.calls).toEqual([
      'createPane:term-1', 'updateRuntimes:term-1:%0@tx', 'setLaunch:term-1:held@tx',
      'clearIdentity:term-1', 'respawn:%0:terminal', 'clearRemainOnExit:%0',
    ])
    expect(h.rows.get('term-1')?.launch).toEqual({ state: 'ready' })
  })

  it('puts a terminal whose adopted engine exited while the daemon was down back to a shell, pane kept', async () => {
    const h = harness([terminal({ engine: 'claude', sessionId: 'session-t', boundAt: 1, processIdentity: identity(7) })], { alivePanes: ['%3'] })
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.calls).toEqual(['releaseEngine:term-1'])
    expect(h.rows.get('term-1')).toMatchObject({ engine: 'terminal', sessionId: '' })
  })

  it('keeps a terminal whose adopted engine is still running exactly as an agent', async () => {
    const h = harness([terminal({ engine: 'claude', sessionId: 'session-t', boundAt: 1 })], { alivePanes: ['%3'], livePanes: ['%3'] })
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.calls).toEqual(['updateIdentity:term-1:1003'])
    expect(h.rows.get('term-1')?.engine).toBe('claude')
  })

  it('an ordinary agent whose engine exited while the daemon was down, pane alive, becomes a terminal — no second pane', async () => {
    const h = harness([row({ agentId: 'agent-a', terminalHost: true })], { alivePanes: ['%3'] })
    // `terminalHost` is what releaseEngine's stub keys on; the real registry sets it for any row.
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.paneCreates).toBe(0)
    expect(h.calls).toEqual(['releaseEngine:agent-a'])
    expect(h.rows.get('agent-a')).toMatchObject({ engine: 'terminal', sessionId: '' })
  })

  it('an engine that exits during a restore (its pane fell back to a shell) is relaunched fresh, like a dead pane', async () => {
    const h = harness([row()], { settleMs: 20 })
    h.probes.set('%0', [identity(500), identity(501)])
    h.states.set('%0', [{ dead: false, engineExit: 1 }, { dead: false }, { dead: false }, { dead: false }])
    await restoreAgents(h.deps)
    await settled(h, 1, 1)
    expect(h.respawns).toBe(2)
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }, { agentId: 'agent-a' }])
  })

  it('brings a terminal whose adopted engine left no conversation id back as a shell', async () => {
    const h = harness([terminal({ engine: 'claude', sessionId: '', boundAt: 1 })])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['term-1'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.calls[0]).toBe('releaseEngine:term-1')
    expect(h.launches).toEqual([{ agentId: 'term-1' }])
    expect(h.launched[1].launch.argv[0]).toBe('terminal')
    expect(h.rows.get('term-1')).toMatchObject({ engine: 'terminal', launch: { state: 'ready' } })
  })

  it.each(['opencode', 'claude'] as const)('brings a terminal back resuming the %s conversation typed into it', async (engine) => {
    // Harness OS's welcome types OpenCode into a terminal; after a reboot it came back a bare prompt.
    const h = harness([terminal({ engine, sessionId: 'ses_kept', boundAt: 1 })])
    h.probes.set('%0', [identity(9)])
    const summary = await restoreAgents(h.deps)
    expect(summary).toEqual({ restored: ['term-1'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.calls).not.toContain('releaseEngine:term-1')
    expect(h.launches).toEqual([{ agentId: 'term-1', resumeSessionId: 'ses_kept' }])
    expect(h.launched[1].launch.argv).toEqual([engine, '--resume', 'ses_kept'])
    await settled(h, 1, 1)
    expect(h.rows.get('term-1')).toMatchObject({ engine, terminalHost: true, sessionId: 'ses_kept' })
    expect(h.respawns).toBe(1)
  })

  it('reopens the terminal, never a fresh engine, when the conversation it was resuming is refused', async () => {
    const h = harness([terminal({ engine: 'opencode', sessionId: 'ses_gone', boundAt: 1 })])
    const kept: string[] = []
    h.deps.keepAbandoned = (left) => { kept.push(left.sessionId) }
    h.states.set('%0', [{ dead: true }])
    const summary = await restoreAgents(h.deps)
    expect(summary.restored).toEqual(['term-1'])
    await settled(h, 1)
    expect(kept).toEqual(['ses_gone'])
    expect(h.calls).toContain('releaseEngine:term-1')
    expect(h.launches).toEqual([{ agentId: 'term-1', resumeSessionId: 'ses_gone' }, { agentId: 'term-1' }])
    expect(h.calls).toContain('respawn:%0:terminal')
    expect(h.calls).not.toContain('unbind:ses_gone')
    expect(h.rows.get('term-1')).toMatchObject({ engine: 'terminal', launch: { state: 'ready' } })
  })
})


it('retains a missing strict-resume pane whose resume was never confirmed for explicit Open', async () => {
  const entry = row({ resumeOnly: true, launch: { state: 'starting' } })
  const h = harness([entry])
  h.deps.retainStopped = vi.fn(async (saved, _paneAlive) => { h.rows.delete(saved.agentId); return { state: 'confirmed' as const, entry: null } })
  const summary = await restoreAgents(h.deps)
  expect(h.deps.retainStopped).toHaveBeenCalledWith(entry, false, expect.objectContaining({ current: expect.any(Function) }))
  expect(summary.restored).toEqual([])
  expect(h.paneCreates).toBe(0)
  expect(h.respawns).toBe(0)
})

it('restores a confirmed strict-resume pane by exact resume, and never falls back to fresh', async () => {
  const entry = row({ resumeOnly: true, launch: { state: 'ready' } })
  const h = harness([entry])
  h.deps.retainStopped = vi.fn(async () => ({ state: 'confirmed' as const, entry: null }))
  h.probes.set('%0', [null, null])
  h.states.set('%0', [{ dead: true }])
  const summary = await restoreAgents(h.deps)
  expect(h.deps.retainStopped).not.toHaveBeenCalled()
  expect(summary.restored).toEqual(['agent-a'])
  expect(h.paneCreates).toBe(1)
  expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
  await settled(h, 1)
  expect(h.respawns).toBe(1)
  expect(h.rows.get('agent-a')?.launch).toMatchObject({ state: 'failed', error: 'RESUME_FAILED' })
  expect(h.calls).not.toContain('unbind:session-a')
})

it('archives an engine that exited while the daemon was down without overwriting its shell', async () => {
  const entry = row()
  const h = harness([entry], { alivePanes: ['%3'] })
  h.deps.retainStopped = vi.fn(async () => ({ state: 'confirmed' as const, entry: null }))
  await restoreAgents(h.deps)
  expect(h.deps.retainStopped).toHaveBeenCalledWith(entry, true, expect.objectContaining({ current: expect.any(Function) }))
  expect(h.paneCreates).toBe(0)
  expect(h.respawns).toBe(0)
})

it('awaits an exited engine publication before completing restore', async () => {
  const h = harness([row()], { alivePanes: ['%3'] })
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const called = new Promise<void>(resolve => { entered = resolve })
  h.deps.retainStopped = vi.fn(async () => { entered(); await held; return { state: 'confirmed' as const, entry: null } })
  let settled = false
  const pending = restoreAgents(h.deps).finally(() => { settled = true })
  await called
  try { await Promise.resolve(); await Promise.resolve(); expect(settled).toBe(false) }
  finally { release(); await pending }
})


describe('missing held panes against the durable registry', () => {
  it.each([['cycle', false], ['chain failure', false], ['cycle', true], ['chain failure', true], ['outside selection', true]] as const)('preserves every row through a recycled route %s (held pass %s)', async (mode, only) => {
    const old = mode === 'cycle' ? ['%1', '%0'] : mode === 'chain failure' ? ['%2', '%0', '%1'] : ['%3', '%0']
    const entries = await Promise.all(old.map(async paneId => (await realRegistry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId }], cwd: '/tmp' }))!))
    try {
      for (const entry of entries) realRegistry.setLaunch(entry.agentId, heldLaunch('store'))
      const h = harness(entries)
      h.deps.registry = realRegistry
      if (only) h.deps.only = new Set((mode === 'outside selection' ? entries.slice(0, 1) : entries).map(entry => entry.agentId))
      h.deps.buildLaunch = async () => ({ held: 'store' })
      h.deps.log = vi.fn()
      if (mode === 'chain failure') {
        const create = h.deps.createPane
        h.deps.createPane = async (entry, launch, control) => entry.agentId === entries[2].agentId
          ? { ok: false, reason: 'test allocation failed' } : create(entry, launch, control)
      }
      const result = await restoreAgents(h.deps)
      expect(realRegistry.list().map(entry => entry.agentId).sort()).toEqual(entries.map(entry => entry.agentId).sort())
      expect(entries.map(entry => realRegistry.byAgent(entry.agentId)?.tmuxPane)).toEqual(mode === 'cycle' ? ['%0', '%1'] : old)
      expect(entries.every(entry => realRegistry.byAgent(entry.agentId)?.launch?.state === 'held')).toBe(true)
      expect(entries.every(entry => realRegistry.byAgent(entry.agentId)?.active === false)).toBe(true)
      expect(h.respawns).toBe(0)
      if (mode !== 'cycle') expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('left intact for review'))
      if (mode === 'chain failure') expect(result.failed).toEqual([expect.objectContaining({ code: 'WAITING_PANE_FAILED' })])
      // The synchronous batch has released durable writes before its returned Promise settles.
      const committing = realRegistry.transaction(() => realRegistry.setLaunch(entries[0].agentId, heldLaunch('store')))
      await expect((async () => (await realRegistry.setClosePlan(entries[0].agentId, null)))()).resolves.not.toBeInstanceOf(Error)
      await committing
    } finally { for (const entry of entries) (await removeRegistryAgent(realRegistry, entry.agentId)) }
  })

  it('an allocated waiting row stays inactive while a service answer is outstanding', async () => {
    const entry = (await realRegistry.openPendingAgent({ engine: 'claude', runtimes: [{ backend: 'tmux', paneId: '%44' }] }))!
    let finish!: (value: RestoreLaunchResult) => void
    try {
      realRegistry.setLaunch(entry.agentId, heldLaunch('store'))
      const h = harness([entry])
      h.deps.registry = realRegistry
      h.deps.only = new Set([entry.agentId])
      h.deps.buildLaunch = vi.fn(() => new Promise<RestoreLaunchResult>(done => { finish = done }))
      const restoring = restoreAgents(h.deps)
      await vi.waitFor(() => expect(h.deps.buildLaunch).toHaveBeenCalledOnce())
      expect(realRegistry.byAgent(entry.agentId)).toMatchObject({ active: false, launch: { state: 'held' }, tmuxPane: '%0' })
      finish({ held: 'store' })
      await restoring
      expect(realRegistry.byAgent(entry.agentId)?.active).toBe(false)
    } finally { (await removeRegistryAgent(realRegistry, entry.agentId)) }
  })

  it('an unrelated live pane pin cannot block missing held recovery', async () => {
    const h = harness([row({ launch: heldLaunch('store') }), row({ agentId: 'pinned', runtimes: [{ backend: 'tmux', paneId: '%91' }] })], { alivePanes: ['%91'] })
    h.deps.only = new Set(['agent-a'])
    h.deps.cancelled = id => id === 'pinned'
    h.probes.set('%0', [identity(8)])
    expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
    await settled(h, 1, 1)
  })

  it('an overlapping core pane operation retries after the sole prepared notice', async () => {
    const h = harness([row({ launch: heldLaunch('store') })])
    const operations = createPaneOperations()
    h.deps.paneAllocations = operations.runMany
    h.deps.paneBusy = operations.busy
    let finish!: () => void
    const previous = operations.run('agent-a', () => new Promise<void>(done => { finish = done }))
    h.probes.set('%0', [identity(8)])
    const held = createHeldLaunches({ registry: h.deps.registry, restore: only => restoreAgents({ ...h.deps, only }), announce: () => {}, log: () => {} })
    await held.boot(async () => {})
    expect(await held.restoreHeld('store')).toMatchObject({ retry: true })
    expect(h.paneCreates).toBe(0)
    finish()
    await previous
    await vi.waitFor(() => expect(h.rows.get('agent-a')?.processIdentity).toEqual(identity(8)), { timeout: 2_000 })
    expect(h.paneCreates).toBe(1)
  })

  it('Stop cancels undispatched allocation work and joins only the bounded in-flight group', async () => {
    const entries = Array.from({ length: 8 }, (_, i) => row({ agentId: `a${i}`, launch: heldLaunch('store'), runtimes: [{ backend: 'tmux', paneId: `%${i + 40}` }] }))
    const h = harness(entries)
    const operations = createPaneOperations()
    h.deps.paneAllocations = operations.runMany
    h.deps.paneBusy = operations.busy
    h.deps.only = new Set(entries.map(entry => entry.agentId))
    let stopped = false
    h.deps.cancelled = () => stopped
    const replies: Array<() => void> = []
    h.deps.createPane = async entry => {
      await new Promise<void>(done => { replies.push(done) })
      return { ok: true, runtime: { backend: 'tmux', paneId: `%${entry.agentId.slice(1)}` } }
    }
    const restoring = restoreAgents(h.deps)
    await vi.waitFor(() => expect(replies).toHaveLength(4))
    expect(entries.every(entry => operations.busy(entry.agentId))).toBe(true)
    stopped = true
    const joined = operations.settle('a0')
    for (const reply of replies) reply()
    await restoring
    await joined
    expect(replies).toHaveLength(4)
    expect(h.rows.get('a0')?.runtimes).toEqual([{ backend: 'tmux', paneId: '%0' }])
    expect(h.respawns).toBe(0)
  })
})

describe('external adoption crash boundaries', () => {
  const imported = (phase: 'waiting' | 'admitted' | 'cancelled', starting = false) => row({
    sessionId: phase === 'admitted' ? 'imported-session' : '', resumeOnly: phase === 'admitted' ? true : undefined,
    externalResume: { token: '12345678-1234-1234-1234-123456789012', request: { engine: 'claude', sessionId: 'imported-session' },
      takeOver: null, phase, ...(phase === 'admitted' ? { session: { sessionId: 'imported-session', engine: 'claude', cwd: '/fixture',
        origin: 'terminal', title: '', mtime: 1, transcriptPath: '/fixture/record' }, ...(starting ? { dispatched: true } : {}) } : {}) },
    launch: starting ? { state: 'starting' } : heldLaunch('search'),
  })
  function dispatch(h: Harness) {
    h.deps.registry.beginExternalDispatch = async id => {
      const row = h.rows.get(id)!
      expect(row.launch?.state).toBe('held')
      h.calls.push('journal:dispatch')
      row.launch = { state: 'starting' }; row.externalResume = { ...row.externalResume!, dispatched: true }
      return row
    }
  }

  it('never recreates a durably cancelled waiting pane, even when tmux is gone', async () => {
    const h = harness([imported('cancelled')])
    expect((await restoreAgents(h.deps)).skipped).toContainEqual({ agentId: 'agent-a', reason: 'external adoption cancelled' })
    expect(h.paneCreates).toBe(0); expect(h.respawns).toBe(0)
  })

  it('journals before dispatch, and recovers a crash before tmux by recognizing its exact waiting shell', async () => {
    for (const starting of [false, true]) {
      const h = harness([imported('admitted', starting)], { alivePanes: ['%3'] })
      dispatch(h)
      h.deps.waitingPane = vi.fn(async () => true)
      h.deps.respawn = vi.fn(async (_pane, launch, control) => {
        expect(control.expects).toEqual({ is: 'waiting', token: h.rows.get('agent-a')?.externalResume?.token })
        await control?.onDispatch?.()
        expect(h.rows.get('agent-a')).toMatchObject({ launch: { state: 'starting' }, externalResume: { dispatched: true } })
        expect(control?.current?.()).toBe(true)
        expect(launch.argv).toContain('imported-session')
        return { ok: true }
      })
      h.probes.set('%3', [identity(9)])
      expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
      await settled(h, 1, 1)
      expect(h.deps.respawn).toHaveBeenCalledOnce()
    }
  })

  it('an external resume that continues commits its first task with the dispatch', async () => {
    for (const firstTask of ['continue', undefined]) {
      const h = harness([imported('admitted')], { alivePanes: ['%3'] })
      dispatch(h)
      const begin = vi.spyOn(h.deps.registry, 'beginExternalDispatch')
      const build = h.deps.buildLaunch
      h.deps.buildLaunch = async (entry, options) => {
        const launch = await build(entry, options) as RestoreLaunch
        return firstTask ? { ...launch, firstTask } : launch
      }
      h.deps.waitingPane = async () => true
      h.probes.set('%3', [identity(12)])
      expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
      await settled(h, 1, 1)
      expect(begin).toHaveBeenCalledWith('agent-a', firstTask, { current: expect.any(Function) })
    }
  })

  it('observes a dispatch that may have run before the crash instead of replaying over it', async () => {
    for (const known of [false, 'unknown'] as const) {
      const h = harness([imported('admitted', true)], { alivePanes: ['%3'] })
      h.deps.waitingPane = async () => known
      h.probes.set('%3', [identity(10)])
      const summary = await restoreAgents(h.deps)
      expect(summary.restored).toEqual([])
      await settled(h, 1, 1)
      expect(h.paneCreates).toBe(0); expect(h.respawns).toBe(0)
      expect(h.rows.get('agent-a')?.processIdentity?.pid).toBe(10)
    }
  })

  it('retries a failed strict journal without dispatch, and retries an uncertain dispatch only with inert-pane proof', async () => {
    for (const failure of ['journal', 'before-tmux', 'after-tmux'] as const) {
      const h = harness([imported('admitted')], { alivePanes: ['%3'] })
      dispatch(h)
      if (failure === 'journal') h.deps.registry.beginExternalDispatch = () => { throw new Error('disk full') }
      h.deps.waitingPane = async () => failure === 'before-tmux'
      const executed = vi.fn()
      h.deps.respawn = async (_pane, _launch, control) => {
        await control?.onDispatch?.(); executed(); return { ok: false, reason: 'lost tmux reply' }
      }
      h.probes.set('%3', [identity(11)])
      const summary = await restoreAgents(h.deps)
      if (failure === 'after-tmux') {
        await settled(h, 1, 1)
        expect(summary.retry).toBeUndefined()
        expect(h.rows.get('agent-a')?.processIdentity?.pid).toBe(11)
      } else {
        expect(summary.retry).toBe(true)
        expect(h.rows.get('agent-a')?.launch?.state).toBe('held')
        if (failure === 'journal') expect(executed).not.toHaveBeenCalled()
      }
    }
  })

  it('resumes a committed external conversation after tmux loss, retaining strict identity without search or a fresh fallback', async () => {
    const h = harness([imported('admitted', true)])
    dispatch(h)
    h.deps.retainStopped = vi.fn(async () => ({ state: 'confirmed' as const, entry: null }))
    h.deps.waitingLaunch = () => ({ argv: ['waiting-shell'] })
    h.states.set('%0', [{ dead: true }])
    expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
    await settled(h, 1)
    expect(h.deps.retainStopped).not.toHaveBeenCalled()
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'imported-session' }])
    expect(h.rows.get('agent-a')).toMatchObject({ sessionId: 'imported-session', launch: { state: 'failed', error: 'RESUME_FAILED' } })
  })
})

describe('restoreAgents — a pane that holds only the recorded process (#4259)', () => {
  it('keeps the agent whose recorded process still runs in its pane under another name, and archives the one whose process is gone', async () => {
    const bound = identity(11)
    const kept = row({ agentId: 'kept', processIdentity: bound })
    const gone = row({ agentId: 'gone', sessionId: 'session-b', tmuxPane: '%4', runtimes: [{ backend: 'tmux', paneId: '%4' }],
      primaryRuntimeKey: 'tmux\u0000%4', processIdentity: identity(21) })
    const h = harness([kept, gone])
    const retainStopped = h.deps.retainStopped = vi.fn<NonNullable<RestoreAgentsDeps['retainStopped']>>(async () => ({ state: 'confirmed' as const, entry: null }))
    const panes: TerminalRuntimeRef[] = [{ backend: 'tmux', paneId: '%3' }, { backend: 'tmux', paneId: '%4' }]
    h.deps.survey = () => terminalSurvey(async () => ({ ok: true, panes }), async (runtime) => ({
      ok: false, unknown: false,
      paneProcesses: runtime.paneId === '%3'
        ? [identity(10), { ...bound, executable: 'unshare' }]
        // The same pid started later is another process.
        : [identity(20), { ...identity(21), startMarker: 'start later' }],
    }))
    const summary = await restoreAgents(h.deps)
    expect(retainStopped.mock.calls.map(([entry, paneAlive]) => [entry.agentId, paneAlive])).toEqual([['gone', true]])
    expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.paneCreates).toBe(0)
    expect(h.rows.get('kept')!.processIdentity).toEqual(bound)
  })
})

describe('the guard\'s hold: a launch it held starts again, first launch or conversation (2026-11-25)', () => {
  const CREATION = 'create-0123456789abcdef'
  const startsAgain = (nativeToken: string): AgentLaunch => ({ state: 'held', service: 'native', nativeToken, startsAgain: true, detail: STARTING_AGAIN })
  const didNotStart: AgentLaunch = { state: 'failed', ...DID_NOT_START }
  const fork = (sessionId?: string) => ({ agentId: 'source', name: 'Source', ...(sessionId ? { sessionId } : {}) })
  /** A create's first launch: no conversation yet, the receipt that made it named. */
  const first = (overrides: Partial<RegisteredSession> = {}) => row({ engine: 'codex', sessionId: '', creationId: CREATION, ...overrides })

  it.each<[string, RegisteredSession, AgentLaunch]>([
    ['a create with a creation id', first(), startsAgain('token')],
    ['a Codex fork of the session it forked', first({ forkedFrom: fork('source-session') }), startsAgain('token')],
    ['a Claude Code fork of the session it forked', first({ engine: 'claude', forkedFrom: fork('source-session') }), startsAgain('token')],
    ['a conversation with no creation id', row(), startsAgain('token')],
    ['a conversation of a handoff fork', row({ engine: 'opencode', forkedFrom: fork() }), startsAgain('token')],
    ['a first launch with no creation id', first({ creationId: undefined }), didNotStart],
    ['an OpenCode (handoff) fork', first({ engine: 'opencode', forkedFrom: fork('source-session') }), didNotStart],
    ['a native fork that names no session', first({ forkedFrom: fork() }), didNotStart],
  ])('guardHold: %s', (_name, entry, launch) => {
    expect(guardHold(entry, 'token')).toEqual(launch)
  })

  /** A first launch the core was watching when it stopped: its pane alive with no engine yet, its held shell seen by
   *  the restore's watch, not at boot. */
  function watched(entry: RegisteredSession) {
    const h = harness([entry], { alivePanes: ['%3'] })
    const startAgain = h.deps.startAgain = vi.fn()
    let reads = 0
    h.deps.waitingPane = vi.fn(async () => reads++ > 0)
    return { h, startAgain }
  }

  it('a restored first launch the guard holds starts again, and asks the held passes for it', async () => {
    const entry = first({ launch: { state: 'starting', nativeToken: 'original' } })
    const { h, startAgain } = watched(entry)
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(entry.launch).toEqual(startsAgain('original'))
    expect(startAgain.mock.calls).toEqual([['agent-a']])
    expect(h.launches).toEqual([])
    expect(h.paneCreates + h.respawns).toBe(0)
  })

  it('a restored first launch the guard holds with nothing to rebuild from fails, asking nothing', async () => {
    const entry = first({ creationId: undefined, launch: { state: 'starting', nativeToken: 'original' } })
    const { h, startAgain } = watched(entry)
    const log = h.deps.log = vi.fn()
    const killPane = h.deps.killPane = vi.fn()
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(entry.launch).toEqual(didNotStart)
    expect(startAgain).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('[restore] codex · agent agent-a · failed · ENGINE_DID_NOT_START')
    expect(killPane).not.toHaveBeenCalled()
    expect(h.paneCreates + h.respawns).toBe(0)
  })

  it('a restored conversation the guard holds starts again too: startsAgain, "Starting again.", and the held passes are asked for it', async () => {
    const entry = row()
    const h = harness([entry])
    const startAgain = h.deps.startAgain = vi.fn()
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = async (e, o) => ({ ...await build(e, o) as RestoreLaunch, nativeToken: 'relaunch' })
    h.deps.waitingPane = vi.fn(async (_runtime, token) => token === 'relaunch')
    expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
    await settled(h, 1)
    // "The original launch is held for recovery." is gone: the row says what the pane says.
    expect(entry.launch).toEqual(startsAgain('relaunch'))
    expect(startAgain.mock.calls).toEqual([['agent-a']])
  })

  it('boot: a first launch left starting in its held shell becomes a held first launch', async () => {
    for (const creationId of [CREATION, undefined]) {
      const entry = first({ creationId, launch: { state: 'starting', nativeToken: 'original' } })
      const h = harness([entry], { alivePanes: ['%3'] })
      const startAgain = h.deps.startAgain = vi.fn()
      const killPane = h.deps.killPane = vi.fn()
      const log = h.deps.log = vi.fn()
      h.deps.waitingPane = vi.fn(async () => true)
      // A real boot holds every native launch for a later pass (main.ts `needs`).
      const summary = await restoreAgents({ ...h.deps, defer: true, needs: () => 'native' })
      if (creationId) {
        expect(entry.launch).toEqual(startsAgain('original'))
        expect(startAgain.mock.calls).toEqual([['agent-a']])
        expect(summary).toEqual({ restored: [], skipped: [], failed: [], held: ['agent-a'], unsurveyed: [] })
      } else {
        expect(entry.launch).toEqual(didNotStart)
        expect(startAgain).not.toHaveBeenCalled()
        expect(summary).toEqual({ restored: [], skipped: [], failed: [{ agentId: 'agent-a', code: 'ENGINE_DID_NOT_START', reason: DID_NOT_START.detail }], held: [], unsurveyed: [] })
        expect(log).toHaveBeenCalledWith('[restore] codex · agent agent-a · failed · ENGINE_DID_NOT_START')
      }
      // Never a fresh launch over the original's held shell, which stays where it is.
      expect(h.launches).toEqual([])
      expect(h.paneCreates + h.respawns).toBe(0)
      expect(killPane).not.toHaveBeenCalled()
    }
  })

  it('boot: a conversation left starting in its held shell starts again, and is relaunched in this pass as today', async () => {
    const entry = row({ launch: { state: 'starting', nativeToken: 'original' } })
    const h = harness([entry], { alivePanes: ['%3'] })
    const startAgain = h.deps.startAgain = vi.fn()
    h.deps.waitingPane = vi.fn(async () => true)
    const built: Array<AgentLaunch | undefined> = []
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = async (e, o) => { built.push(structuredClone(e.launch)); return build(e, o) }
    const tokens: Array<string | undefined> = []
    const respawn = h.deps.respawn
    h.deps.respawn = async (runtime, launch, control, agentId) => { tokens.push(control.expects?.token); return respawn(runtime, launch, control, agentId) }
    h.probes.set('%3', [identity(3)])
    expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
    // "Waiting to confirm the engine executable and native hooks." is gone.
    expect(built).toEqual([startsAgain('original')])
    expect(startAgain.mock.calls).toEqual([['agent-a']])
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    expect(tokens).toEqual(['original'])
    expect(h.paneCreates).toBe(0)
    await settled(h, 1, 1)
  })

  it('a first launch whose pane went with a reboot, or whose watch ran out, is held as today, without startsAgain', async () => {
    const startAgain = vi.fn()
    const gone = first({ launch: { state: 'starting', nativeToken: 'original' } })
    const reboot = harness([gone])
    reboot.deps.startAgain = startAgain
    reboot.deps.waitingPane = vi.fn(async () => true)
    expect((await restoreAgents(reboot.deps)).skipped).toEqual([{ agentId: 'agent-a', reason: 'original native launch awaits recovery' }])
    expect(gone.launch).toEqual({ state: 'held', service: 'native', nativeToken: 'original',
      detail: 'The first launch was interrupted before its conversation was confirmed. The original request is held for recovery.' })

    const expired = first({ launch: { state: 'starting', nativeToken: 'original' } })
    const watch = harness([expired], { alivePanes: ['%3'], budgetMs: 0 })
    watch.deps.startAgain = startAgain
    watch.deps.waitingPane = vi.fn(async () => false)
    await restoreAgents(watch.deps)
    await settled(watch, 1)
    expect(expired.launch).toEqual({ state: 'held', service: 'native', nativeToken: 'original',
      detail: 'Waiting to confirm the native engine process. The original launch and terminal are preserved.' })
    expect(startAgain).not.toHaveBeenCalled()
  })

  /** A launch the guard held in its own pane, the held shell under its token ('original'), relaunched with a new one
   *  ('relaunch'). Each dispatch is recorded with what the row said once it was journaled. */
  function inItsPane(entry: RegisteredSession) {
    const h = harness([entry], { alivePanes: ['%3'] })
    const startAgain = h.deps.startAgain = vi.fn()
    h.deps.waitingPane = vi.fn(async (_runtime, token) => token === 'original')
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = async (e, o) => ({ ...await build(e, o) as RestoreLaunch, nativeToken: 'relaunch' })
    const dispatched: Array<{ paneId: string; argv: string[]; expects?: PaneStart; journaled?: AgentLaunch }> = []
    h.deps.respawn = async (runtime, launch, control) => {
      await control?.onDispatch?.()
      dispatched.push({ paneId: runtime.paneId, argv: launch.argv, expects: control.expects, journaled: structuredClone(h.rows.get(entry.agentId)!.launch) })
      return { ok: true }
    }
    // The relaunched engine shows, so the watch publishes it and ends.
    h.probes.set('%3', [identity(3)])
    return { h, startAgain, dispatched }
  }
  const intoItsPane = { paneId: '%3', argv: ['codex'], expects: { is: 'waiting', token: 'original' }, journaled: { state: 'starting', nativeToken: 'relaunch' } }

  it('relaunches a held first launch into its held pane only: respawn with the row\'s token, the new token journaled first', async () => {
    const entry = first({ launch: startsAgain('original') })
    const { h, dispatched } = inItsPane(entry)
    expect(await restoreAgents(h.deps)).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: [], unsurveyed: [] })
    expect(h.launches).toEqual([{ agentId: 'agent-a' }])
    expect(dispatched).toEqual([intoItsPane])
    expect(h.paneCreates).toBe(0)
    // Watched on that pane until its engine is up.
    await settled(h, 1, 1)
    expect(h.calls).toContain('updateIdentity:agent-a:3')
    expect(entry.launch).toEqual({ state: 'ready' })
  })

  it('at boot, too: held for native by the defer, then relaunched by the held pass', async () => {
    const entry = first({ launch: { state: 'starting', nativeToken: 'original' } })
    const { h, startAgain, dispatched } = inItsPane(entry)
    h.deps.needs = () => 'native'
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail] })
    const log = h.deps.log = vi.fn()
    expect(await restoreAgents({ ...h.deps, defer: true })).toEqual({ restored: [], skipped: [], failed: [], held: ['agent-a'], unsurveyed: [] })
    expect(entry.launch).toEqual(startsAgain('original'))
    expect(startAgain.mock.calls).toEqual([['agent-a']])
    expect(log).not.toHaveBeenCalled()
    expect(h.launches.length + dispatched.length + h.paneCreates).toBe(0)

    expect((await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).restored).toEqual(['agent-a'])
    expect(dispatched).toEqual([intoItsPane])
    await settled(h, 1, 1)
    expect(entry.launch).toEqual({ state: 'ready' })
  })

  it('fails a held first launch at once when its pane is gone or surely not its held shell, and never gives it a pane', async () => {
    for (const alivePanes of [[], ['%3']]) {
      const entry = first({ launch: startsAgain('original') })
      const h = harness([entry], { alivePanes })
      h.deps.waitingPane = vi.fn(async () => false)
      h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail] })
      const killPane = h.deps.killPane = vi.fn()
      const log = h.deps.log = vi.fn()
      expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], held: [], unsurveyed: [],
        failed: [{ agentId: 'agent-a', code: 'ENGINE_DID_NOT_START', reason: DID_NOT_START.detail }] })
      expect(entry.launch).toEqual(didNotStart)
      expect(log).toHaveBeenCalledWith('[restore] codex · agent agent-a · failed · ENGINE_DID_NOT_START')
      expect(h.launches).toEqual([])
      expect(h.paneCreates + h.respawns).toBe(0)
      expect(killPane).not.toHaveBeenCalled()
    }
  })

  it('waits for the next attempt when its pane could not be read', async () => {
    for (const unread of ['livePane', 'waitingPane'] as const) {
      const entry = first({ launch: startsAgain('original') }), before = structuredClone(entry)
      const h = harness([entry], { alivePanes: ['%3'] })
      h.deps.waitingPane = vi.fn(async () => unread === 'waitingPane' ? 'unknown' as const : true)
      if (unread === 'livePane') h.deps.livePane = async () => 'unknown'
      expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: ['agent-a'] })
      expect(entry).toEqual(before)
      expect(h.launches.length + h.paneCreates + h.respawns).toBe(0)
    }
  })

  it('resumes a guard-held conversation whose pane went into a new waiting pane, as today', async () => {
    const entry = row({ launch: startsAgain('original') })
    const h = harness([entry])
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail, held.nativeToken!] })
    const built: Array<AgentLaunch | undefined> = []
    const build = h.deps.buildLaunch
    h.deps.buildLaunch = async (e, o) => { built.push(structuredClone(h.rows.get(e.agentId)!.launch)); return build(e, o) }
    const tokens: Array<string | undefined> = []
    const respawn = h.deps.respawn
    h.deps.respawn = async (runtime, launch, control, agentId) => { tokens.push(control.expects?.token); return respawn(runtime, launch, control, agentId) }
    h.probes.set('%0', [identity(10)])
    expect((await restoreAgents(h.deps)).restored).toEqual(['agent-a'])
    // Its new pane is the held shell under its token, and the resume goes into that pane only.
    expect(h.launched[0]).toEqual({ agentId: 'agent-a', launch: { argv: ['held', STARTING_AGAIN, 'original'] } })
    expect(built).toEqual([startsAgain('original')])
    expect(h.launches).toEqual([{ agentId: 'agent-a', resumeSessionId: 'session-a' }])
    expect(tokens).toEqual(['original'])
    expect(h.calls.filter(call => call.startsWith('respawn:'))).toEqual(['respawn:%0:claude --resume session-a'])
    await settled(h, 1, 1)

    // One whose pane is alive and not its held shell waits for the next attempt.
    const other = row({ launch: startsAgain('original') }), before = structuredClone(other)
    const alive = harness([other], { alivePanes: ['%3'] })
    alive.deps.waitingPane = vi.fn(async () => false)
    expect(await restoreAgents(alive.deps)).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: ['agent-a'] })
    expect(other).toEqual(before)
  })

  it.each(['native', 'models', 'store'])('a guard-held %s launch, first or conversation, held again keeps startsAgain, worded as any hold for that service but native\'s "Starting again.", with no pane respawn and no hold line', async service => {
    for (const saved of [first({ launch: startsAgain('original') }), row({ launch: startsAgain('original') })]) {
      // Held by its launch's build, or by the boot's defer.
      for (const defer of [false, true]) {
        const entry = structuredClone(saved)
        const h = harness([entry], { alivePanes: ['%3'] })
        h.deps.waitingPane = vi.fn(async () => true)
        h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail] })
        const log = h.deps.log = vi.fn()
        if (defer) Object.assign(h.deps, { defer, needs: () => service })
        else h.deps.buildLaunch = async () => ({ held: service, detail: `Waiting for ${service}.` })
        expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], failed: [], held: ['agent-a'], unsurveyed: [] })
        // Its wait is that service's, not the guard's: the frame shows it held for that service.
        const detail = service === 'native' ? STARTING_AGAIN : defer ? (heldLaunch(service) as { detail: string }).detail : `Waiting for ${service}.`
        expect(entry.launch).toEqual({ ...startsAgain('original'), service, detail })
        expect(h.paneCreates + h.respawns).toBe(0)
        expect(log).not.toHaveBeenCalled()
      }
    }
  })

  it('a guard-held conversation no waiting pane could be opened for keeps "Starting again."', async () => {
    const entry = row({ launch: startsAgain('original') })
    const h = harness([entry], { failCreate: true })
    const summary = await restoreAgents(h.deps)
    expect(summary.held).toEqual(['agent-a'])
    expect(entry.launch).toEqual(startsAgain('original'))
  })

  it('an agent whose waiting pane is another\'s by its dispatch goes back to its hold, and into a new pane at the next pass', async () => {
    const HELD: AgentLaunch = { state: 'held', service: 'models', detail: 'Waiting for models.' }
    const entry = row({ launch: HELD }), alivePanes = ['%3'], h = harness([entry], { alivePanes, budgetMs: 0 })
    h.deps.registry.beginNativeDispatch = async (id, nativeToken) => h.deps.registry.setLaunch(id, { state: 'starting', nativeToken })
    h.deps.buildLaunch = async () => ({ argv: ['codex'], nativeToken: 'relaunch' })
    const asked = vi.fn()
    h.deps.respawn = async (_runtime, _launch, control, agentId) => {
      asked(control.expects, agentId)
      await control.onDispatch!()
      return { ok: false, reason: PANE_CHANGED }
    }
    expect(await restoreAgents(h.deps)).toMatchObject({ restored: [], held: ['agent-a'] })
    expect(asked.mock.calls).toEqual([[{ is: 'waiting', token: undefined }, 'agent-a']])
    expect(entry).toMatchObject({ launch: HELD, runtimes: [{ paneId: '%3' }] })
    // The next look says that it is no waiting shell.
    const looked = vi.fn(async (_runtime: TerminalRuntimeRef, waiting?: string) => !waiting)
    h.deps.livePane = looked
    h.deps.respawn = async () => ({ ok: true })
    expect(await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).toMatchObject({ restored: ['agent-a'] })
    expect(entry.runtimes).not.toEqual([{ backend: 'tmux', paneId: '%3' }])
  })

  it('watches and says any other refused start of an agent that waited without a token', async () => {
    const entry = row({ launch: { state: 'held', service: 'models', detail: 'Waiting for models.' } }), h = harness([entry], { alivePanes: ['%3'], budgetMs: 0 })
    h.deps.registry.beginNativeDispatch = async (id, nativeToken) => h.deps.registry.setLaunch(id, { state: 'starting', nativeToken })
    h.deps.buildLaunch = async () => ({ argv: ['codex'], nativeToken: 'relaunch' })
    const reason = 'tmux could not respawn the pane: command too long', log = h.deps.log = vi.fn((_line: string) => {})
    h.deps.respawn = async (_runtime, _launch, control) => { await control.onDispatch!(); return { ok: false, reason } }
    expect(await restoreAgents(h.deps)).toMatchObject({ restored: [], held: [], failed: [{ agentId: 'agent-a', code: 'PANE_FAILED', reason }] })
    expect(log.mock.calls.flat().filter((line) => line.includes('could not open a pane'))).toHaveLength(1)
    // Its watch ended with no engine seen: never back in the hold it had.
    await vi.waitFor(() => expect(entry.launch).toMatchObject({ state: 'held', service: 'native', nativeToken: 'relaunch' }))
  })

  it('fails a held first launch whose request cannot be read, and keeps its pane', async () => {
    for (const entry of [first({ launch: startsAgain('original') }), row({ launch: startsAgain('original') })]) {
      const h = harness([entry], { alivePanes: ['%3'] })
      h.deps.waitingPane = vi.fn(async () => true)
      h.deps.buildLaunch = async () => ({ error: DID_NOT_START.error, detail: DID_NOT_START.detail })
      const killPane = h.deps.killPane = vi.fn(async () => {})
      expect((await restoreAgents(h.deps)).failed).toEqual([{ agentId: 'agent-a', code: 'ENGINE_DID_NOT_START', reason: DID_NOT_START.detail }])
      expect(entry.launch).toEqual(didNotStart)
      // A held conversation's failure still closes its pane, as today.
      expect(killPane.mock.calls).toEqual(entry.sessionId ? [[{ backend: 'tmux', paneId: '%3' }, 'agent-a', expect.any(Function), 'original']] : [])
    }
  })

  it.each([
    ['tmux turned away', PANE_CHANGED, false],
    ['found its evidence changed after the journal', 'The harness changed before pane dispatch', true],
  ] as const)('watches a journaled recovery whose respawn %s with its pane no longer the held shell, as boot watches one', async (_name, reason, evidenceChanged) => {
    for (const entry of [row({ launch: startsAgain('original') }), first({ launch: startsAgain('original') })]) {
      const { h } = inItsPane(entry)
      let evidence = true, heldShell = true
      h.deps.waitingPane = vi.fn(async (_runtime, token) => heldShell && token === 'original')
      const build = h.deps.buildLaunch
      h.deps.buildLaunch = async (e, o) => ({ ...await build(e, o) as RestoreLaunch, current: () => evidence })
      h.deps.respawn = async (_runtime, _launch, control) => {
        await control!.onDispatch!()
        if (evidenceChanged) evidence = false
        // tmux ran the launch before its reply failed.
        heldShell = false
        return { ok: false, reason }
      }
      const summary = await restoreAgents(h.deps)
      expect(summary.restored).toEqual([])
      expect(summary.failed).toEqual([{ agentId: 'agent-a', code: 'PANE_FAILED', reason }])
      // Starting under its new token, it is watched on its pane: an engine tmux started there after all is published.
      await settled(h, 1, 1)
      expect(h.calls).toContain('updateIdentity:agent-a:3')
      expect(entry.launch).toEqual({ state: 'ready' })
    }
  })

  it('a journaled recovery the terminal turned away with its pane still the held shell goes back to that hold, never a watch of its new token', async () => {
    const waiting = { state: 'held', service: 'native', nativeToken: 'original', detail: 'Waiting to confirm the native engine process.' } as const
    for (const entry of [row({ launch: startsAgain('original') }), first({ launch: startsAgain('original') }), row({ launch: { ...waiting } })]) {
      const before = structuredClone(entry.launch)
      const { h } = inItsPane(entry)
      let evidence = true
      const build = h.deps.buildLaunch
      h.deps.buildLaunch = async (e, o) => ({ ...await build(e, o) as RestoreLaunch, current: () => evidence })
      h.deps.respawn = async (_runtime, _launch, control) => {
        await control!.onDispatch!()
        // Its evidence changed between the journal and the respawn: the pane was never respawned.
        evidence = false
        return { ok: false, reason: 'The harness changed before pane dispatch' }
      }
      expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], failed: [], held: ['agent-a'], unsurveyed: [] })
      expect(entry.launch).toEqual(before)
      // Nothing watches the pane, and its route is let go.
      expect(h.probes.get('%3')).toEqual([identity(3)])
      await settled(h, 1)
    }
  })

  it('a guard-held terminal whose resume is refused goes back to its shell, as any terminal does', async () => {
    const entry = row({ terminalHost: true, launch: startsAgain('original') })
    const h = harness([entry], { alivePanes: ['%3'] })
    h.deps.waitingPane = vi.fn(async (_runtime, token) => token === 'original')
    // The core's restore launch, whose first-launch rule reads the row it is handed (core/agents/restoreLaunch.ts).
    h.deps.buildLaunch = createRestoreLaunch({
      checkFolder: async () => 'folder',
      relaunchOverrides: async () => ({ ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => ({ bypassPermission: false }),
      prepareSessionResume: async () => {}, refreshGridWebSearch: () => {}, askRunning: async () => null,
      receipts: { firstLaunchTask: () => null },
      launch: (e, o) => ({ argv: [e.engine, ...(o.resumeSessionId ? ['--resume', o.resumeSessionId] : [])] }),
    })
    // The engine exits at once: its resume refused.
    h.states.set('%3', [{ dead: true }])
    await restoreAgents(h.deps)
    await settled(h, 1)
    expect(h.rows.get('agent-a')).toMatchObject({ engine: 'terminal', sessionId: '', launch: { state: 'ready' } })
    expect(h.calls).toContain('respawn:%3:terminal')
  })

  it('the held rows without startsAgain stay as today', async () => {
    const waiting = { state: 'held', service: 'native', nativeToken: 'original', detail: 'Waiting for native.' } as const
    const firstLaunch = first({ launch: { ...waiting } }), before = structuredClone(firstLaunch)
    const conversation = row({ agentId: 'agent-b', tmuxPane: '%4', runtimes: [{ backend: 'tmux', paneId: '%4' }], primaryRuntimeKey: 'tmux\u0000%4', launch: { ...waiting } })
    const h = harness([firstLaunch, conversation], { alivePanes: ['%3', '%4'] })
    h.deps.waitingPane = vi.fn(async () => true)
    h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail] })
    h.deps.buildLaunch = async () => ({ held: 'models', detail: 'Waiting for models.' })
    const log = h.deps.log = vi.fn()
    const summary = await restoreAgents(h.deps)
    expect(summary.skipped).toEqual([{ agentId: 'agent-a', reason: 'original native launch awaits recovery' }])
    expect(firstLaunch).toEqual(before)
    expect(summary.held).toEqual(['agent-b'])
    expect(conversation.launch).toEqual({ state: 'held', service: 'models', nativeToken: 'original', detail: 'Waiting for models.' })
    expect(h.calls).toContain('respawn:%4:held Waiting for models.')
    expect(log).toHaveBeenCalledWith('[restore] claude · agent agent-b · held in pane %4 · waiting for models')
  })

  describe('a held row 0.6.86 or older saved: a first launch the guard held, before startsAgain marked one', () => {
    // Spelled out, not read from the code under test: these rows are on people's disks, and match only word for word.
    const OLD_DETAILS = [
      'Waiting to confirm the engine executable and native hooks.',
      'The engine did not start because its executable or native hooks changed. The original launch is held for recovery.',
    ]
    const saved = (detail: string, overrides: Partial<RegisteredSession> = {}) =>
      first({ launch: { state: 'held', service: 'native', nativeToken: 'original', detail }, ...overrides })

    it.each(OLD_DETAILS)('a held row 0.6.86 saved, its waiting pane alive and its own, starts again: %s', async detail => {
      const entry = saved(detail)
      const { h, startAgain, dispatched } = inItsPane(entry)
      const built: Array<AgentLaunch | undefined> = []
      const build = h.deps.buildLaunch
      h.deps.buildLaunch = async (e, o) => { built.push(structuredClone(h.rows.get(e.agentId)!.launch)); return build(e, o) }
      expect(await restoreAgents(h.deps)).toEqual({ restored: ['agent-a'], skipped: [], failed: [], held: [], unsurveyed: [] })
      // The guard's hold as #4604 marks one, so its attempts are bounded from here (core/agents/heldLaunches.ts).
      expect(built).toEqual([startsAgain('original')])
      expect(startAgain.mock.calls).toEqual([['agent-a']])
      expect(dispatched).toEqual([intoItsPane])
      expect(h.paneCreates).toBe(0)
      await settled(h, 1, 1)
      expect(entry.launch).toEqual({ state: 'ready' })
    })

    it.each(OLD_DETAILS)('at boot, held for native by the defer with the guard\'s mark, then relaunched by the held pass: %s', async detail => {
      const entry = saved(detail)
      const { h, startAgain, dispatched } = inItsPane(entry)
      h.deps.waitingLaunch = (_entry, held) => ({ argv: ['held', held.detail] })
      expect(await restoreAgents({ ...h.deps, defer: true, needs: () => 'native' })).toEqual({ restored: [], skipped: [], failed: [], held: ['agent-a'], unsurveyed: [] })
      expect(entry.launch).toEqual(startsAgain('original'))
      expect(startAgain.mock.calls).toEqual([['agent-a']])
      expect(h.launches.length + dispatched.length + h.paneCreates).toBe(0)

      expect((await restoreAgents({ ...h.deps, only: new Set(['agent-a']) })).restored).toEqual(['agent-a'])
      expect(dispatched).toEqual([intoItsPane])
      await settled(h, 1, 1)
      expect(entry.launch).toEqual({ state: 'ready' })
    })

    /** Its pane alive and read as [waiting], gone, or not read ([unread] answers 'unknown'): the row fails with
     *  DID_NOT_START, nothing launched or closed. */
    async function failsAsDidNotStart(entry: RegisteredSession, alivePanes: string[], waiting: boolean, unread?: 'livePane' | 'waitingPane') {
      const h = harness([entry], { alivePanes })
      const startAgain = h.deps.startAgain = vi.fn()
      h.deps.waitingPane = vi.fn(async (_runtime, token) => unread === 'waitingPane' ? 'unknown' as const : waiting && token === 'original')
      if (unread === 'livePane') h.deps.livePane = async () => 'unknown'
      const killPane = h.deps.killPane = vi.fn()
      const log = h.deps.log = vi.fn()
      expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], held: [], unsurveyed: [],
        failed: [{ agentId: 'agent-a', code: 'ENGINE_DID_NOT_START', reason: DID_NOT_START.detail }] })
      expect(entry.launch).toEqual(didNotStart)
      expect(log).toHaveBeenCalledWith('[restore] codex · agent agent-a · failed · ENGINE_DID_NOT_START')
      expect(startAgain).not.toHaveBeenCalled()
      expect(h.launches).toEqual([])
      expect(h.paneCreates + h.respawns).toBe(0)
      expect(killPane).not.toHaveBeenCalled()
    }

    it('one with no creationId fails: DID_NOT_START, its pane read or not', async () => {
      for (const detail of OLD_DETAILS) for (const unread of [undefined, 'livePane', 'waitingPane'] as const) {
        await failsAsDidNotStart(saved(detail, { creationId: undefined }), ['%3'], true, unread)
      }
    })

    it('one whose pane is gone, or not its held shell, fails: DID_NOT_START', async () => {
      for (const detail of OLD_DETAILS) {
        await failsAsDidNotStart(saved(detail), [], true)
        await failsAsDidNotStart(saved(detail), ['%3'], false)
      }
    })

    it('one whose pane cannot be read gets the guard\'s hold and waits for its next attempt', async () => {
      for (const detail of OLD_DETAILS) for (const unread of ['livePane', 'waitingPane'] as const) {
        const entry = saved(detail), before = structuredClone(entry)
        const h = harness([entry], { alivePanes: ['%3'] })
        const startAgain = h.deps.startAgain = vi.fn()
        h.deps.waitingPane = vi.fn(async () => unread === 'waitingPane' ? 'unknown' as const : true)
        if (unread === 'livePane') h.deps.livePane = async () => 'unknown'
        expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [], failed: [], held: [], unsurveyed: ['agent-a'] })
        expect(entry).toEqual({ ...before, launch: startsAgain('original') })
        expect(startAgain.mock.calls).toEqual([['agent-a']])
        expect(h.launches.length + h.paneCreates + h.respawns).toBe(0)
      }
    })

    it('one whose pane stays unreadable fails DID_NOT_START 15 minutes after its mark', async () => {
      vi.useFakeTimers()
      const entry = saved(OLD_DETAILS[0])
      const h = harness([entry], { alivePanes: ['%3'] })
      h.deps.waitingPane = vi.fn(async () => 'unknown' as const)
      const announce = vi.fn(), log = vi.fn(), start = performance.now(), passes: number[] = []
      const held = createHeldLaunches({ registry: h.deps.registry, announce, log,
        restore: only => { passes.push(performance.now() - start); return restoreAgents({ ...h.deps, only }) } })
      try {
        h.deps.startAgain = held.startAgain
        await held.boot(() => restoreAgents(h.deps))
        await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
        expect(entry.launch).toEqual(startsAgain('original'))
        expect(announce).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(entry.launch).toEqual(didNotStart)
        expect(announce.mock.calls).toEqual([[entry]])
        expect(log).toHaveBeenCalledWith('[restore] codex · agent agent-a · first launch held 15 minutes · NATIVE_EVIDENCE_UNSETTLED')
        // The guard's schedule from the mark (heldRetryMs): 2 s, backing off to 30 s, the last at 15 minutes.
        expect(passes).toEqual([2_000, 6_000, 14_000, 30_000, ...Array.from({ length: 29 }, (_, i) => 60_000 + i * 30_000)])
        // Never relaunched into a pane it could not read, and nothing left to try it again.
        expect(h.launches.length + h.paneCreates + h.respawns).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        held.close()
        vi.useRealTimers()
      }
    })

    // Not the shape alone: current code still holds a first launch with a native token on purpose (newPane.ts, and this
    // file when a reboot took its pane), and restart.ts refuses to start it fresh.
    it.each([
      'Waiting to confirm the native engine process. The original launch and terminal are preserved.',
      'The first launch was interrupted before its conversation was confirmed. The original request is held for recovery.',
    ])('a held row current code saves is skipped as today: %s', async detail => {
      const entry = saved(detail), before = structuredClone(entry)
      const h = harness([entry], { alivePanes: ['%3'] })
      const startAgain = h.deps.startAgain = vi.fn()
      h.deps.waitingPane = vi.fn(async () => true)
      expect(await restoreAgents(h.deps)).toEqual({ restored: [], skipped: [{ agentId: 'agent-a', reason: 'original native launch awaits recovery' }],
        failed: [], held: [], unsurveyed: [] })
      expect(entry).toEqual(before)
      expect(startAgain).not.toHaveBeenCalled()
      expect(h.launches.length + h.paneCreates + h.respawns).toBe(0)
    })
  })
})

describe('restoredFolders: the start\'s look asks only the folders the restore checks', () => {
  it('leaves the rows the restore leaves or holds without checking: a guest\'s, a failed one, a pending adoption', () => {
    const adoption = (phase: 'waiting' | 'admitted' | 'cancelled') => ({ token: '12345678-1234-1234-1234-123456789012', phase,
      request: { engine: 'claude' as const, sessionId: 'imported-session' } }) as unknown as RegisteredSession['externalResume']
    expect(restoredFolders([
      row({ cwd: '/kept' }),
      row({ cwd: '/guest', guest: 'guest@example.com' }),
      row({ cwd: '/failed', launch: { state: 'failed', error: 'X', detail: 'x' } }),
      row({ cwd: '/waiting', externalResume: adoption('waiting') }),
      row({ cwd: '/cancelled', externalResume: adoption('cancelled') }),
      row({ cwd: '/admitted', externalResume: adoption('admitted') }),
    ])).toEqual(['/kept', '/admitted'])
  })
})
