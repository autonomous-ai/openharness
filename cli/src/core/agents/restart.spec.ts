import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { engineBin, enginePathOverride } from '../../lib/engineBin.js'
import { engineInstallRecipe } from '../../lib/engineInstall.js'
import { buildEngineLaunchArgv, commandAvailableInInteractiveShell } from '../../lib/engineLaunch.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { AgentRestartCoordinator, bypassPermissionFor, restartAgent } from '../../lib/restartAgent.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { processLaunchArgs } from '../../lib/processTable.js'
import { folderNotAnswering, workspaceMissing } from '../../lib/workspaceCheck.js'
import { commitRelaunchedEngine, createAgentRestarter, type RestartDeps } from './restart.js'
import { resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import type { RestartTarget } from '../../lib/terminalBackend.js'
import { GUEST_HARNESS_REFUSAL } from '../guestPolicy.js'
import { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { hostMoveDeps, type HostMoveWiring } from './hostMove.js'
import { MoveGate } from '../../lib/hostMove/gate.js'
import { createHomeRestart, type HomeAsk, type HomeRestartDeps } from './restartHome.js'
import { LINKED_FILE } from '../../lib/claudeHomes.js'
import { linkClaudeProfile } from '../../lib/claudeProfiles.js'
import { paneServers } from '../../lib/paneServers.js'
import { execFileSync } from 'node:child_process'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { inspectHookFile, runHookPreparation, type HookPreparationProof } from '../../engines/kit/nativeHookFiles.js'
import { nativeLaunchGuard } from '../../engines/kit/nativeLaunchGuard.js'
import { executableSnapshot, nativeVersionProbe } from '../../engines/kit/nativeVersion.js'

// The tmux server each tmux pane is on, as the daemon has it on record.
beforeEach(() => { vi.spyOn(paneServers, 'of').mockImplementation((_agentId, runtime) => runtime.backend === 'tmux' ? '41:9' : undefined) })

/** The login shell's environment, as a launch reads it. */
const shell = vi.hoisted(() => ({ environment: {} as Record<string, string> }))
vi.mock('../../engines/kit/launchExecutable.js', async (real) => ({ ...await real<object>(), launchEnvironment: async () => ({ ...shell.environment }) }))
vi.mock('../../lib/engineBin.js', async (real) => ({ ...await real<object>(), enginePathOverride: vi.fn(() => undefined) }))
vi.mock('../../lib/engineLaunch.js', async (real) => ({
  ...await real<object>(),
  buildEngineLaunchArgv: vi.fn(() => ['zsh', '-l']),
  commandAvailableInInteractiveShell: vi.fn(async () => true),
}))
vi.mock('../../lib/restartAgent.js', async (real) => ({
  ...await real<object>(),
  bypassPermissionFor: vi.fn(async (_s: unknown, live: () => Promise<boolean>) => live()),
  restartAgent: vi.fn(async () => ({ ok: true, resumed: true, processIdentity: { pid: 2, startMarker: 'new', executable: '/bin/claude' } })),
}))
vi.mock('../../lib/processTable.js', async (real) => ({
  ...await real<object>(),
  processLaunchArgs: vi.fn(async () => '/bin/claude --model opus -c model_provider=grid'),
}))
vi.mock('../../lib/workspaceCheck.js', () => ({ workspaceMissing: vi.fn(() => null), folderNotAnswering: vi.fn(async () => null) }))
vi.mock('../../lib/paneEngineProcess.js', async (real) => ({ ...await real<object>(), resolvePaneEngineProcess: vi.fn() }))

const runtime = { backend: 'tmux' as const, paneId: '%4' }
/** The pane's backend handing the pane back to its default disposal (`TerminalBackend.releaseHold`). */
const releaseHold = vi.fn(async (..._args: unknown[]) => {})
const routeKey = terminalRouteKey(runtime as never)
const newProcess = { pid: 2, startMarker: 'new', executable: '/bin/claude' }
const agent = (over: Partial<RegisteredSession> = {}): RegisteredSession => ({
  agentId: 'a1', sessionId: 's1', engine: 'claude', cwd: '/work', tmuxPane: '%4', runtimes: [runtime], processIdentity: { pid: 1, startMarker: 'old' }, ...over,
}) as unknown as RegisteredSession
const terminal = (over: Partial<RegisteredSession> = {}) => agent({ engine: 'terminal', processIdentity: undefined, ...over } as Partial<RegisteredSession>)

/** `row` is what the registry resolves and reads back; `refreshed` is what it reads after the swap
 *  (null: the row vanished mid-restart). `live` goes false to make the operation stale. */
function setup(row: RegisteredSession | null = agent(), over: Partial<RestartDeps> = {}, refreshed: RegisteredSession | null = row) {
  const state = { live: true }
  // Its pane says the engine a failed relaunch started ended, as a failure is told only then (#6186).
  const tmuxBackend = { name: 'tmux', holdOpen: vi.fn(), respawn: vi.fn(async () => ({ state: 'succeeded' })), releaseHold,
    paneState: vi.fn(async () => ({ dead: false, exitStatus: null, command: 'zsh', engineExit: 1 })) }
  const deps: RestartDeps = {
    restartJobs: { run: vi.fn((_id: string, job: (current: () => boolean) => unknown) => job(() => state.live)) } as never,
    registry: {
      resolve: vi.fn(() => row ?? undefined),
      byAgent: vi.fn(() => refreshed ?? undefined),
      confirmLaunch: vi.fn<RestartDeps['registry']['confirmLaunch']>(async (_id, input, authority) => {
        if (!refreshed || authority?.current?.() === false) return { state: 'not-published' }
        const { gridLaunchRecord, ...fields } = input
        Object.assign(refreshed, Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), { active: true, launch: { state: 'ready' } },
          gridLaunchRecord === undefined ? {} : { gridLaunch: gridLaunchRecord?.override ?? null, gridWebSearch: gridLaunchRecord?.webSearch ?? null })
        return { state: 'confirmed', entry: structuredClone(refreshed) }
      }),
      setLaunch: vi.fn<RestartDeps['registry']['setLaunch']>((_id, launch) => refreshed && Object.assign(refreshed, { launch })),
      clearProcessIdentity: vi.fn(() => { if (refreshed) refreshed.processIdentity = null; return !!refreshed }),
      updateProcessIdentity: vi.fn((_id: string, processIdentity: RegisteredSession['processIdentity']) => { if (refreshed) refreshed.processIdentity = processIdentity; return !!refreshed }),
      putBackPaneLaunch: vi.fn(() => !!refreshed),
    } as unknown as RestartDeps['registry'],
    purgeBusy: vi.fn(() => false),
    stopJobs: new Map(),
    pinnedControls: new Set(),
    terminals: { backendFor: vi.fn((runtime: { backend: string }) => runtime.backend === 'tmux' ? tmuxBackend : undefined), serverOf: async () => '41:9' } as unknown as RestartDeps['terminals'],
    sameRestartTarget: vi.fn(() => true),
    agentReconciler: { holdRoute: vi.fn((key: string) => () => deps.agentReconciler.releaseRoute(key)), releaseRoute: vi.fn() },
    terminalHintMachineName: () => 'studio',
    announceSession: vi.fn(),
    attach: vi.fn(),
    attachSession: vi.fn(async () => true),
    refreshGridAssignment: vi.fn(),
    relaunchOverrides: vi.fn(async () => ({ ok: true, overrides: { env: { GRID_KEY: 'k' } } })) as never,
    downgradedPermission: vi.fn(async (_s, bypass: boolean) => ({ bypassPermission: bypass, permissionMode: 'auto' })) as never,
    liveBypassPermission: vi.fn(async () => true),
    paneSwapDeps: vi.fn(() => ({ swap: true })) as never,
    restartHeld: vi.fn(() => null),
    homeRestart: { run: vi.fn(async () => { throw new Error('no home was asked for') }) },
    ...over,
  }
  return { deps, state, tmuxBackend, restart: createAgentRestarter(deps) }
}

const changed = { ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' }

describe('durable restart publication', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it.each(['cancelled', 'missing', 'empty receipt', 'replaced receipt'] as const)('keeps the hold without readiness when %s', async phase => {
    const run = setup()
    const place = { runtime, backend: run.tmuxBackend } as unknown as RestartTarget
    if (phase === 'missing') vi.mocked(run.deps.registry.byAgent).mockReturnValue(undefined)
    if (phase === 'empty receipt') vi.mocked(run.deps.registry.confirmLaunch).mockResolvedValue({ state: 'confirmed', entry: null })
    if (phase === 'replaced receipt') vi.mocked(run.deps.registry.confirmLaunch).mockResolvedValue({ state: 'confirmed', entry: agent({ sessionId: 'another' }) })
    expect(await commitRelaunchedEngine(run.deps, 'a1', newProcess, null, place, () => phase !== 'cancelled'))
      .toBe(phase === 'cancelled' ? 'changed' : phase === 'missing' ? 'vanished' : 'changed after commit')
    expect(releaseHold).not.toHaveBeenCalled()
    expect(run.deps.announceSession).not.toHaveBeenCalled()
    expect(run.deps.refreshGridAssignment).not.toHaveBeenCalled()
  })

  // The relaunched engine's own hook binds its new conversation as soon as it is up, which can be before the restart has
  // answered: cli-e2e on main refused a restart that had worked (#5716). Another owner's change is refused still.
  it.each([
    ['its own hook names a new conversation', { sessionId: 's2', transcriptPath: '/t/s2', evidenceRevision: 9, earlierSessionIds: ['s1'] }, true],
    ['another process holds the row', { sessionId: 's2', earlierSessionIds: ['s1'], processIdentity: { pid: 3, startMarker: 'another' } }, false],
    ['a conversation it never left for this one', { sessionId: 's2' }, false],
    ['another launch began', { sessionId: 's2', earlierSessionIds: ['s1'], launch: { state: 'starting', nativeToken: 'another' } }, false],
    ['it was stopped', { sessionId: 's2', earlierSessionIds: ['s1'], active: false }, false],
    ['another agent took its place', { sessionId: 's2', earlierSessionIds: ['s1'], registeredAt: 77 }, false],
  ])('once published, while the pane is handed back: %s', async (_what, change, answered) => {
    const row = agent(), run = setup(row)
    const place = { runtime, backend: run.tmuxBackend } as unknown as RestartTarget
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(newProcess)
    releaseHold.mockImplementationOnce(async (_runtime, current) => {
      Object.assign(row, change)
      expect((current as () => boolean)()).toBe(answered)
    })
    const result = await commitRelaunchedEngine(run.deps, 'a1', newProcess, null, place, () => true)
    if (!answered) {
      expect(result).toBe('changed after commit')
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      return
    }
    // The row as it is now, never the conversation it left.
    expect(result).toMatchObject({ sessionId: 's2', processIdentity: newProcess })
    expect(run.deps.announceSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 's2' }))
    expect(run.deps.refreshGridAssignment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 's2' }))
  })

  it.each(['same', 'gone', 'replaced', 'executable'] as const)('rechecks native readiness before publication: %s', async proof => {
    const run = setup()
    const publish = vi.mocked(run.deps.registry.confirmLaunch).getMockImplementation()!
    vi.mocked(run.deps.registry.confirmLaunch).mockImplementation(async (id, input, authority) => {
      await authority?.refresh?.()
      return publish(id, input, authority)
    })
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(proof === 'gone' ? null : proof === 'replaced' ? { ...newProcess, startMarker: 'replacement' }
      : proof === 'executable' ? { ...newProcess, executable: 'other' } : newProcess)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = commitRelaunchedEngine(run.deps, 'a1', newProcess, null, { runtime, backend: run.tmuxBackend } as unknown as RestartTarget, () => true)
    if (proof === 'same') {
      expect(await result).toMatchObject({ processIdentity: newProcess })
      expect(warn).not.toHaveBeenCalled()
    } else {
      await expect(result).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      // Which check held it, in fixed words: the nightly's line named only the error's kind (run 45237523183).
      expect(warn.mock.calls).toEqual([[`[restart] publication held · ${proof === 'gone' ? 'refresh found no engine' : 'refresh found another process'}`]])
    }
  })

  it.each([
    ['the registry observation batch is incomplete', 'registry batch incomplete'],
    ['the saved binding changed while its evidence was being read', 'saved binding changed'],
    ['the registry owner changed while its write was being prepared', 'other'],
  ])('names the registry check that held a publication: %s', async (reason, label) => {
    const run = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const held = new IdentityReadUnavailable(reason)
    vi.mocked(run.deps.registry.confirmLaunch).mockRejectedValue(held)
    await expect(commitRelaunchedEngine(run.deps, 'a1', newProcess, null, { runtime, backend: run.tmuxBackend } as unknown as RestartTarget, () => true))
      .rejects.toBe(held)
    expect(warn.mock.calls).toEqual([[`[restart] publication held · ${label}`]])
    expect(String(warn.mock.calls[0])).not.toContain('a1')
  })

  it('logs no hold for a publication that failed another way', async () => {
    const run = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failed = new Error('disk full')
    vi.mocked(run.deps.registry.confirmLaunch).mockRejectedValue(failed)
    await expect(commitRelaunchedEngine(run.deps, 'a1', newProcess, null, { runtime, backend: run.tmuxBackend } as unknown as RestartTarget, () => true))
      .rejects.toBe(failed)
    expect(warn).not.toHaveBeenCalled()
  })

  it.each(['alive', 'gone', 'unknown', 'dead', 'another server'] as const)('rechecks a replacement shell: %s', async proof => {
    const run = setup(terminal())
    const paneState = vi.fn(async (_runtime: unknown, server?: string) => proof === 'another server' && server === '41:9' ? 'gone' : proof === 'gone' || proof === 'unknown' ? proof : { dead: proof === 'dead', engineExit: null })
    const publish = vi.mocked(run.deps.registry.confirmLaunch).getMockImplementation()!
    vi.mocked(run.deps.registry.confirmLaunch).mockImplementation(async (id, input, authority) => {
      await authority?.refresh?.()
      return publish(id, input, authority)
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = commitRelaunchedEngine(run.deps, 'a1', null, null, { runtime, backend: { ...run.tmuxBackend, paneState } } as unknown as RestartTarget, () => true)
    if (proof === 'alive') expect(await result).toMatchObject({ engine: 'terminal' })
    else {
      await expect(result).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      expect(warn.mock.calls).toEqual([['[restart] publication held · refresh found no shell']])
    }
  })

  const started = { ...newProcess, executable: 'node' }
  /** The registry runs the refresh before it publishes, as `confirmLaunch` does. */
  const refreshing = (run: ReturnType<typeof setup>) => {
    const publish = vi.mocked(run.deps.registry.confirmLaunch).getMockImplementation()!
    vi.mocked(run.deps.registry.confirmLaunch).mockImplementation(async (id, input, authority) => { await authority?.refresh?.(); return publish(id, input, authority) })
  }

  it('publishes an engine that named itself between the look and the refresh, under its new name', async () => {
    const run = setup()
    refreshing(run)
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(newProcess)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = await commitRelaunchedEngine(run.deps, 'a1', started, null, { runtime, backend: run.tmuxBackend } as unknown as RestartTarget, () => true)
    expect(result).toMatchObject({ processIdentity: newProcess, launch: { state: 'ready' } })
    const calls = vi.mocked(run.deps.registry.confirmLaunch).mock.calls
    expect(calls.map(call => call[1].processIdentity)).toEqual([started, newProcess])
    expect(calls[0]![2]!.expires).toEqual(expect.any(Number))
    expect(calls[1]![2]!.expires).toBe(calls[0]![2]!.expires)
    expect(resolvePaneEngineProcess).toHaveBeenCalledWith(run.tmuxBackend, runtime, 'claude', '41:9')
    expect(releaseHold).toHaveBeenCalledWith(runtime, expect.any(Function), '41:9')
    expect(run.deps.announceSession).toHaveBeenCalledWith(expect.objectContaining({ processIdentity: newProcess }))
    expect(log.mock.calls).toEqual([['[restart] publication · engine renamed · a1']])
    expect(warn).not.toHaveBeenCalled()
  })

  it('a move\'s fallback to its old pane publishes the renamed engine the same way (hostMove.ts relaunchOld)', async () => {
    const row = agent({ registeredAt: 1 } as Partial<RegisteredSession>)
    const run = setup(row)
    refreshing(run)
    vi.mocked(restartAgent).mockResolvedValueOnce({ ok: true, resumed: true, processIdentity: started })
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(newProcess)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const w = { registry: run.deps.registry, terminals: run.deps.terminals, paneSwapDeps: run.deps.paneSwapDeps, gate: new MoveGate(),
      buildLaunch: async () => ({ argv: ['claude'], grid: null, deferred: { prepare: vi.fn(), overrides: {}, permission: { bypassPermission: false } } }),
      announce: run.deps.announceSession, log: vi.fn() } as unknown as HostMoveWiring
    const move = hostMoveDeps(row, () => true, w)
    await move.buildLaunch(row, { resumeSessionId: 's1', current: () => true, prepare: false })
    expect(await move.relaunchOld(row)).toBe(true)
    expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls.map(call => call[1].processIdentity)).toEqual([started, newProcess])
    expect(run.deps.announceSession).toHaveBeenCalledWith(expect.objectContaining({ processIdentity: newProcess }))
    expect(log.mock.calls).toEqual([['[restart] publication · engine renamed · a1']])
  })

  it.each([['pid', { pid: 3 }], ['start', { startMarker: 'replacement' }]] as const)('still holds a Node runtime whose %s changed, whatever it is named now', async (_what, change) => {
    const run = setup()
    refreshing(run)
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue({ ...newProcess, ...change })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await expect(commitRelaunchedEngine(run.deps, 'a1', started, null, { runtime, backend: run.tmuxBackend } as unknown as RestartTarget, () => true))
      .rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
    expect(run.deps.registry.confirmLaunch).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls).toEqual([['[restart] publication held · refresh found another process']])
    expect(log).not.toHaveBeenCalled()
    expect(releaseHold).not.toHaveBeenCalled()
    expect(run.deps.announceSession).not.toHaveBeenCalled()
  })

  it('a terminal\'s shell is published as it was: no engine looked for, no deadline of its own', async () => {
    const run = setup(terminal())
    refreshing(run)
    const paneState = vi.fn(async () => ({ dead: false, engineExit: null }))
    expect(await commitRelaunchedEngine(run.deps, 'a1', null, null, { runtime, backend: { ...run.tmuxBackend, paneState } } as unknown as RestartTarget, () => true))
      .toMatchObject({ engine: 'terminal' })
    expect(resolvePaneEngineProcess).not.toHaveBeenCalled()
    expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls[0]![2]).not.toHaveProperty('expires')
  })
})

describe('restarting an agent', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it.each(['terminal', 'claude'] as const)('keeps a slow %s restart hidden from discovery until publication', async engine => {
    vi.useFakeTimers()
    const onDiscovered = vi.fn()
    const reconciler = new TerminalAgentReconciler({ current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => ({ processTableAvailable: true, ambiguousPlacements: new Set(),
        targets: [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime, rootPid: 1, cwd: '/work' }] } }],
        agents: [{ engine: 'claude', cwd: '/work', processIdentity: newProcess,
          args: 'claude', resumeSessionId: null, runtimes: [runtime], primaryRuntimeKey: routeKey }],
      }),
    })
    let finish!: () => void
    const run = setup(engine === 'terminal' ? terminal() : agent(), { agentReconciler: reconciler })
    if (engine === 'terminal') run.tmuxBackend.respawn.mockImplementationOnce(() => new Promise(done => {
      finish = () => done({ state: 'succeeded' })
    }))
    else vi.mocked(restartAgent).mockImplementationOnce(() => new Promise(done => {
      finish = () => done({ ok: true, resumed: true, processIdentity: newProcess })
    }))
    const pending = run.restart('a1')
    try {
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      await vi.advanceTimersByTimeAsync(30_001)
      await reconciler.trigger()
      expect(onDiscovered).not.toHaveBeenCalled()
      finish()
      expect(await pending).toMatchObject({ ok: true })
      expect(run.deps.announceSession).toHaveBeenCalled()
      await reconciler.trigger()
      expect(onDiscovered).toHaveBeenCalledOnce()
    } finally { finish?.(); await pending; vi.useRealTimers() }
  })

  it.each(['terminal', 'claude'] as const)('a cancelled %s restart cannot release a newer Stop hold', async engine => {
    const onDiscovered = vi.fn()
    const reconciler = new TerminalAgentReconciler({ current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => ({ processTableAvailable: true, ambiguousPlacements: new Set(),
        targets: [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime, rootPid: 1, cwd: '/work' }] } }],
        agents: [{ engine: 'claude', cwd: '/work', processIdentity: newProcess,
          args: 'claude', resumeSessionId: null, runtimes: [runtime], primaryRuntimeKey: routeKey }],
      }),
    })
    const run = setup(engine === 'terminal' ? terminal() : agent(), { agentReconciler: reconciler })
    let releaseStop!: () => void
    const stop = () => { run.state.live = false; releaseStop = reconciler.holdRoute(routeKey) }
    if (engine === 'terminal') run.tmuxBackend.respawn.mockImplementationOnce(async () => { stop(); return { state: 'succeeded' } })
    else vi.mocked(restartAgent).mockImplementationOnce(async () => { stop(); return { ok: false, detail: 'cancelled' } })
    try {
      expect(await run.restart('a1')).toMatchObject({ error: 'AGENT_CHANGED' })
      await reconciler.trigger()
      expect(onDiscovered).not.toHaveBeenCalled()
      releaseStop()
      await reconciler.trigger()
      expect(onDiscovered).toHaveBeenCalledOnce()
    } finally { releaseStop?.() }
  })

  describe('a native first launch', () => {
    const guardHeldLaunch = { state: 'held' as const, service: 'native', nativeToken: 'original', detail: 'Starting again.', startsAgain: true as const }

    it('a held first launch restarts through restartHeld, and its answer is the restart\'s', async () => {
      const row = agent({ sessionId: '', processIdentity: undefined, launch: guardHeldLaunch })
      // Held again by changing evidence: still a held first launch, shown starting, and the restart succeeded.
      const heldAgain = { ok: true as const, session: row, resumed: false }
      const run = setup(row, { restartHeld: vi.fn(() => Promise.resolve(heldAgain)) })
      expect(await run.restart('a1')).toBe(heldAgain)
      expect(run.deps.restartHeld).toHaveBeenCalledWith('a1')
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()

      const failed = { ok: false as const, error: 'ENGINE_DID_NOT_START', detail: 'This harness did not start. Close it and open a new one.' }
      expect(await setup(row, { restartHeld: vi.fn(() => Promise.resolve(failed)) }).restart('a1')).toBe(failed)
    })

    it('a first launch that failed for good answers a restart with the words on its row (#6146)', async () => {
      const failed = { error: 'ENGINE_DID_NOT_START', detail: 'This harness did not start. Close it and open a new one.' }
      const run = setup(agent({ sessionId: '', processIdentity: undefined, launch: { state: 'failed', ...failed } }))
      expect(await run.restart('a1')).toEqual({ ok: false, ...failed })
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('a first launch still starting is refused: "This harness is still starting."', async () => {
      const run = setup(agent({ sessionId: '', launch: { state: 'starting', nativeToken: 'original' } }))
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD', detail: 'This harness is still starting.' })
      expect(run.deps.restartHeld).not.toHaveBeenCalled()
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('a held first launch without startsAgain is refused with the words of today', async () => {
      const run = setup(agent({ sessionId: '', launch: { state: 'held', nativeToken: 'original', service: 'native', detail: 'Original request held' } }))
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'NATIVE_LAUNCH_HELD',
        detail: 'The original launch is held for recovery. Its first prompt or fork cannot be replaced by a fresh launch.' })
      expect(run.deps.restartHeld).not.toHaveBeenCalled()
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    // Spelled out, not read from the code under test: these rows are on people's disks, and match only word for word.
    it.each([
      'Waiting to confirm the engine executable and native hooks.',
      'The engine did not start because its executable or native hooks changed. The original launch is held for recovery.',
    ])('a held first launch 0.6.86 saved goes to restartHeld, whose restore starts it again or fails it: %s', async detail => {
      const row = agent({ sessionId: '', processIdentity: undefined, launch: { state: 'held', service: 'native', nativeToken: 'original', detail } })
      const restarted = { ok: true as const, session: row, resumed: false }
      const run = setup(row, { restartHeld: vi.fn(() => Promise.resolve(restarted)) })
      expect(await run.restart('a1')).toBe(restarted)
      expect(run.deps.restartHeld).toHaveBeenCalledWith('a1')
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('a guard-held conversation goes to restartHeld, as every held conversation does', async () => {
      const row = agent({ processIdentity: undefined, launch: guardHeldLaunch })
      const resumed = { ok: true as const, session: row, resumed: true }
      const run = setup(row, { restartHeld: vi.fn(() => Promise.resolve(resumed)) })
      expect(await run.restart('a1')).toBe(resumed)
      expect(run.deps.restartHeld).toHaveBeenCalledWith('a1')
      expect(restartAgent).not.toHaveBeenCalled()
    })
  })

  it.each(['inspection', 'permission', 'snapshot'] as const)('preserves the live process when restart loses %s evidence', async stage => {
    let nativeCurrent = true
    const launch = { current: () => nativeCurrent } as never
    const run = setup(agent(), {
      native: async () => { if (stage === 'inspection') run.state.live = false; return { ok: true, launch } },
      relaunchOverrides: async () => ({ ok: true, overrides: { native: launch, env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => {
        if (stage === 'snapshot') nativeCurrent = false
        return { bypassPermission: false, ...(stage === 'permission' ? { nativeHold: 'Waiting for native flags.' } : {}) }
      },
    })
    expect(await run.restart('a1')).toMatchObject({ ok: false, error: stage === 'inspection' ? 'AGENT_CHANGED' : 'NATIVE_LAUNCH_HELD' })
    expect(restartAgent).not.toHaveBeenCalled()
    expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
  })

  it('holds native installation before killing the live process, without an independent shell probe', async () => {
    const native = vi.fn(async () => ({ ok: false as const, error: 'NATIVE_LAUNCH_HELD' as const, unavailable: 'native' as const, detail: 'Waiting for installation' }))
    const run = setup(agent(), { native })
    expect(await run.restart('a1')).toMatchObject({ unavailable: 'native' })
    expect(commandAvailableInInteractiveShell).not.toHaveBeenCalled()
    expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(restartAgent).not.toHaveBeenCalled()
  })

  it('passes its one native snapshot through restart preparation and permission checks', async () => {
    const launch = { current: () => true } as never
    const run = setup(agent(), { native: async () => ({ ok: true, launch }),
      relaunchOverrides: vi.fn(async () => ({ ok: true as const, overrides: { native: launch, env: {}, extraArgs: [], clearEnv: [] } })),
    })
    expect(await run.restart('a1')).toMatchObject({ ok: true })
    expect(commandAvailableInInteractiveShell).not.toHaveBeenCalled()
    expect(run.deps.relaunchOverrides).toHaveBeenCalledWith(expect.any(Object), expect.any(Object), expect.any(Function), launch, 'a1', { learnsMode: true })
    expect(run.deps.downgradedPermission).toHaveBeenCalledWith(expect.any(Object), true, 'restart', launch)
  })

  it('answers a relaunch refused on Windows by its own code, having stopped nothing', async () => {
    vi.mocked(restartAgent).mockResolvedValueOnce({ ok: false, error: 'ENGINE_LAUNCH_REFUSED', detail: 'Harness cannot start claude on Windows. Nothing was stopped.' })
    expect(await setup(agent()).restart('a1')).toEqual({ ok: false, error: 'ENGINE_LAUNCH_REFUSED', detail: 'Harness cannot start claude on Windows. Nothing was stopped.' })
  })

  it('never starts a fresh conversation when an admitted external resume fails', async () => {
    const actual = await vi.importActual<typeof import('../../lib/restartAgent.js')>('../../lib/restartAgent.js')
    vi.mocked(restartAgent).mockImplementationOnce(actual.restartAgent)
    const respawn = vi.fn(async () => ({ ok: true }))
    const keepAbandoned = vi.fn(), buildArgv = vi.fn(options => ['fixture-engine', options.resumeSessionId ?? 'fresh'])
    const run = setup(agent({ resumeOnly: true }), { paneSwapDeps: () => ({
      holdOpen: async () => ({ ok: true }), terminate: async () => 'gone', respawn,
      waitForProcess: async () => null, engineEnded: async () => true, buildArgv, keepAbandoned, log: () => {},
    }) })
    expect(await run.restart('a1')).toMatchObject({ ok: false, error: 'RESTART_FAILED' })
    expect(respawn).toHaveBeenCalledExactlyOnceWith(['fixture-engine', 's1'])
    expect(keepAbandoned).not.toHaveBeenCalled()
    expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
  })

  describe('a swap the guard held', () => {
    /** The real swap order (`restartAgent`) over a pane whose relaunch the guard held: no engine came up, and the pane is
     *  the held shell under the inspected launch's token. [staleAfterRespawn]: the inspected executable is replaced as
     *  the new shell starts, what the guard held it on. */
    const guardHeldSwap = async (row: RegisteredSession, heldShell = async () => true, staleAfterRespawn = false) => {
      let fresh = true
      const native = { token: 'tok-1', current: () => fresh }
      const actual = await vi.importActual<typeof import('../../lib/restartAgent.js')>('../../lib/restartAgent.js')
      vi.mocked(restartAgent).mockImplementationOnce(actual.restartAgent)
      const respawn = vi.fn(async () => { fresh = !staleAfterRespawn; return { ok: true } })
      const run = setup(row, {
        native: (async () => ({ ok: true, launch: native })) as never,
        relaunchOverrides: (async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } })) as never,
        paneSwapDeps: () => ({ holdOpen: async () => ({ ok: true }), terminate: async () => 'gone', respawn,
          waitForProcess: async () => null, engineEnded: async () => true, heldShell, buildArgv: () => ['codex'], keepAbandoned: vi.fn(), log: () => {} }),
        startAgain: vi.fn(),
      } as Partial<RestartDeps>)
      return { ...run, respawn }
    }

    /** The real swap order over a pane whose engine comes up. [fresh]: whether the evidence still holds, asked at each stage. */
    const engineUp = async (fresh: (stage: 'respawn' | 'publication') => boolean) => {
      let evidence = true
      const native = { token: 'tok-1', current: () => evidence }
      const actual = await vi.importActual<typeof import('../../lib/restartAgent.js')>('../../lib/restartAgent.js')
      vi.mocked(restartAgent).mockImplementationOnce(actual.restartAgent)
      const run = setup(agent(), {
        native: (async () => ({ ok: true, launch: native })) as never,
        relaunchOverrides: (async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } })) as never,
        paneSwapDeps: () => ({ holdOpen: async () => ({ ok: true }), terminate: async () => 'gone', respawn: async () => { evidence = fresh('respawn'); return { ok: true } },
          waitForProcess: async () => newProcess, engineEnded: async () => false, buildArgv: () => ['claude'], log: () => {} }),
      } as Partial<RestartDeps>)
      const publish = vi.mocked(run.deps.registry.confirmLaunch).getMockImplementation()!
      vi.mocked(run.deps.registry.confirmLaunch).mockImplementation(async (...args) => { evidence &&= fresh('publication'); return publish(...args) })
      return run
    }

    it('a restart of a conversation the guard held starts it again: the row held to start again, the held passes asked, success shown starting', async () => {
      const run = await guardHeldSwap(agent())
      const startsAgain = { state: 'held', service: 'native', nativeToken: 'tok-1', startsAgain: true, detail: 'Starting again.' }
      const reply = await run.restart('a1')
      expect(reply).toEqual({ ok: true, session: expect.objectContaining({ agentId: 'a1', sessionId: 's1', launch: startsAgain }), resumed: true })
      expect(run.deps.registry.setLaunch).toHaveBeenCalledExactlyOnceWith('a1', startsAgain)
      expect(run.deps.announceSession).toHaveBeenCalledExactlyOnceWith(reply.ok && reply.session)
      expect(run.deps.startAgain).toHaveBeenCalledExactlyOnceWith('a1')
      expect(console.log).toHaveBeenCalledWith('[restart] a1 claude · held by the native guard · starting again')
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.respawn).toHaveBeenCalledOnce()
    })

    // The executable replaced as the swap's shell started is why the guard held it: the inspection it was built with is
    // stale from then on, and the restart is still the row's (e2e/heldLaunchRecovery.e2e.ts, 2026-11-25).
    it('a conversation the guard held on evidence gone stale after the respawn starts again, answered as a success', async () => {
      const run = await guardHeldSwap(agent(), undefined, true)
      const startsAgain = { state: 'held', service: 'native', nativeToken: 'tok-1', startsAgain: true, detail: 'Starting again.' }
      const reply = await run.restart('a1')
      expect(reply).toEqual({ ok: true, session: expect.objectContaining({ agentId: 'a1', sessionId: 's1', launch: startsAgain }), resumed: true })
      expect(run.deps.registry.setLaunch).toHaveBeenCalledExactlyOnceWith('a1', startsAgain)
      expect(run.deps.startAgain).toHaveBeenCalledExactlyOnceWith('a1')
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.respawn).toHaveBeenCalledOnce()
    })

    // From the respawn on the restart asks only whose agent it is: what holds an engine on changed files is the guard,
    // run here as the new shell runs it. Changed once it let the engine start, they are the engine's own to read.
    it.each([
      ['hooks.json', 'before', 'held'], ['config.toml', 'before', 'held'], ['the executable', 'before', 'held'],
      ['hooks.json', 'after', 'engine'], ['config.toml', 'after', 'engine'], ['the executable', 'after', 'engine'],
    ] as const)('%s changed %s the guard\'s look: %s', async (what, when, ran) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'restart-guard-')))
      try {
        const files = { 'hooks.json': join(root, 'hooks.json'), 'config.toml': join(root, 'config.toml'), 'the executable': join(root, 'codex') }
        writeFileSync(files['the executable'], '#!/bin/sh\n', { mode: 0o700 })
        const executable = executableSnapshot(nativeVersionProbe({ args: [], output: /^$/, timeoutMs: 100 }, () => files['the executable']))!
        const proofs: HookPreparationProof[] = [], settings = [files['hooks.json'], files['config.toml']]
        await runHookPreparation(settings, async (attempt) => { for (const file of settings) await inspectHookFile(file).replace('prepared', attempt) }, { confirmed: (proof) => proofs.push(proof) })
        expect(proofs).not.toHaveLength(0)
        const native = { token: 'tok-1', executable, proofs, ready: () => true, current: () => executable.current() && proofs.every((proof) => proof.current()) } as unknown as NativeLaunch
        const actual = await vi.importActual<typeof import('../../lib/restartAgent.js')>('../../lib/restartAgent.js')
        vi.mocked(restartAgent).mockImplementationOnce(actual.restartAgent)
        let pane = ''
        const change = () => writeFileSync(files[what], '#!/bin/sh\n# changed\n')
        const run = setup(agent({ engine: 'codex' }), {
          native: async () => ({ ok: true, launch: native }), startAgain: vi.fn(),
          relaunchOverrides: async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } }),
          paneSwapDeps: () => ({ holdOpen: async () => ({ ok: true }), terminate: async () => 'gone', engineEnded: async () => true, buildArgv: () => ['codex'], log: () => {},
            respawn: async () => {
              if (when === 'before') change()
              pane = execFileSync('/bin/sh', ['-c', nativeLaunchGuard(native, process.execPath, 'printf held; exit 0') + 'printf engine'], { encoding: 'utf8' })
              if (when === 'after') change()
              return { ok: true }
            },
            waitForProcess: async () => pane === 'engine' ? newProcess : null, heldShell: async () => pane === 'held' }),
        })
        const reply = await run.restart('a1')
        expect(pane).toBe(ran)
        expect(reply).toMatchObject({ ok: true, session: ran === 'engine' ? { agentId: 'a1', processIdentity: newProcess, launch: { state: 'ready' } }
          : { agentId: 'a1', launch: { state: 'held', nativeToken: 'tok-1', startsAgain: true } } })
        expect(run.deps.startAgain).toHaveBeenCalledTimes(ran === 'held' ? 1 : 0)
      } finally { rmSync(root, { recursive: true, force: true }) }
    })

    it.each(['respawn', 'publication'] as const)('an engine that came up is the row\'s, though its evidence went stale at the %s (#6146)', async (stage) => {
      const run = await engineUp((at) => at !== stage)
      expect(await run.restart('a1')).toMatchObject({ ok: true, resumed: true, session: { agentId: 'a1', processIdentity: newProcess } })
      expect(run.deps.announceSession).toHaveBeenCalledOnce()
    })

    it('a Stop after the respawn answers changed, and the row learns no engine', async () => {
      const run: Awaited<ReturnType<typeof engineUp>> = await engineUp((at) => { if (at === 'respawn') run.state.live = false; return true })
      expect(await run.restart('a1')).toEqual(changed)
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })

    it('a held swap on stale evidence whose row changed owner marks nothing', async () => {
      const row = agent()
      const run: Awaited<ReturnType<typeof guardHeldSwap>> = await guardHeldSwap(row, async () => {
        vi.mocked(run.deps.sameRestartTarget).mockReturnValue(false); return true
      }, true)
      expect(await run.restart('a1')).toEqual(changed)
      expect(row.launch).toBeUndefined()
      expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
      expect(run.deps.startAgain).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })

    // The row keeps new words only once the engine is back (commitRelaunchedEngine), and the recovery builds from the row:
    // marked, the engine would come back with the old words under a success.
    it.each([[['--chrome']], [[]]])('a restart with new launch words %j the guard held answers as today and marks nothing', async (words) => {
      const run = await guardHeldSwap(agent())
      expect(await run.restart('a1', words)).toEqual({ ok: false, error: 'RESTART_FAILED', detail: 'claude did not come back up after restart' })
      expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
      expect(run.deps.startAgain).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.respawn).toHaveBeenCalledOnce()
    })

    // A running row with no conversation has had its first launch confirmed, so it names no receipt (registry.ts
    // `creationId`): marked, it would become a held first launch with nothing to rebuild from, and be failed.
    it('a restart of a row with no conversation the guard held answers as today and marks nothing', async () => {
      const run = await guardHeldSwap(agent({ sessionId: '' }))
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'RESTART_FAILED', detail: 'claude did not come back up after restart' })
      expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
      expect(run.deps.startAgain).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      expect(run.respawn).toHaveBeenCalledOnce()
    })

    it('a held swap that changed under it marks nothing', async () => {
      const row = agent()
      const run: Awaited<ReturnType<typeof guardHeldSwap>> = await guardHeldSwap(row, async () => { run.state.live = false; return true })
      expect(await run.restart('a1')).toEqual(changed)
      expect(row.launch).toBeUndefined()
      expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
      expect(run.deps.startAgain).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })
  })

  describe('with new launch words', () => {
    const WORDS = ['--chrome']

    it('builds the relaunch with them and saves them on the record only after the engine is back', async () => {
      const order: string[] = []
      const run = setup(agent(), {
        relaunchOverrides: vi.fn(async () => { order.push('build'); return { ok: true as const, overrides: { env: {}, extraArgs: [], clearEnv: [] } } }),
      })
      const publish = run.deps.registry.confirmLaunch
      const implementation = vi.mocked(publish).getMockImplementation()!
      vi.mocked(publish).mockImplementation(async (...args) => { order.push('save'); return implementation(...args) })
      vi.mocked(restartAgent).mockImplementationOnce(async () => { order.push('restart'); return { ok: true, resumed: true, processIdentity: newProcess } })
      expect(await run.restart('a1', WORDS)).toMatchObject({ ok: true })
      expect(run.deps.relaunchOverrides).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ agentId: 'a1', launchArgs: WORDS }), expect.any(Function), undefined, 'a1', { learnsMode: true })
      expect(order).toEqual(['build', 'restart', 'save'])
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ launchArgs: WORDS }), expect.anything())
      // Asked as its own variant of a restart, so another ask with other words is not answered by this launch.
      expect(run.deps.restartJobs.run).toHaveBeenCalledWith('a1', expect.any(Function), 'restart', JSON.stringify(WORDS))
    })

    it('clears them with an empty list: built without, and removed from the record once the engine is back', async () => {
      const run = setup(agent({ launchArgs: ['--old'] } as Partial<RegisteredSession>))
      expect(await run.restart('a1', [])).toMatchObject({ ok: true })
      expect(run.deps.relaunchOverrides).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ launchArgs: [] }), expect.any(Function), undefined, 'a1', { learnsMode: true })
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ launchArgs: [] }), expect.anything())
    })

    it('without them, relaunches from the row itself and never writes the record', async () => {
      const row = agent({ launchArgs: ['--saved'] } as Partial<RegisteredSession>)
      const run = setup(row)
      expect(await run.restart('a1')).toMatchObject({ ok: true })
      expect(run.deps.relaunchOverrides).toHaveBeenCalledWith(expect.objectContaining({ agentId: row.agentId }), expect.objectContaining({ launchArgs: ['--saved'] }), expect.any(Function), undefined, row.agentId, { learnsMode: true })
      expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls[0]![1].launchArgs).toBeUndefined()
      expect(run.deps.registry.byAgent('a1')?.launchArgs).toEqual(['--saved'])
      expect(run.deps.restartJobs.run).toHaveBeenCalledWith('a1', expect.any(Function), 'restart', undefined)
    })

    // Every way a restart can end without the engine back saves nothing: the record keeps the flags that last worked.
    it.each([
      ['busy', () => setup(agent(), { purgeBusy: () => true })],
      ['no live process', () => setup(agent({ processIdentity: undefined } as Partial<RegisteredSession>))],
      ['the agent changed under it', () => setup(agent(), { sameRestartTarget: vi.fn(() => false) })],
      ['launch preparation refused', () => setup(agent(), { relaunchOverrides: vi.fn(async () => ({ ok: false as const, error: 'GRID_UNAVAILABLE', detail: 'x' })) })],
      ['the engine did not start', () => {
        vi.mocked(restartAgent).mockResolvedValueOnce({ ok: false, error: 'RESTART_FAILED', detail: 'did not come up' } as never)
        return setup(agent())
      }],
    ])('saves nothing when the restart ends %s', async (_why, make) => {
      const run = make()
      expect(await run.restart('a1', WORDS)).toMatchObject({ ok: false })
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
    })

    // The coordinator joins asks of the same words and refuses the others, so the record is what the one launch used.
    it('two overlapping restarts with different words: one launches and is saved, the other is refused and saves nothing', async () => {
      let release!: () => void
      vi.mocked(restartAgent).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { release = resolve })
        return { ok: true, resumed: true, processIdentity: newProcess }
      })
      const run = setup(agent(), { restartJobs: new AgentRestartCoordinator() })
      const first = run.restart('a1', ['--first'])
      await vi.waitFor(() => expect(release).toBeDefined())
      expect(await run.restart('a1', ['--second'])).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
      const joined = run.restart('a1', ['--first'])
      release()
      expect(await first).toMatchObject({ ok: true })
      expect(await joined).toMatchObject({ ok: true })
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ launchArgs: ['--first'] }), expect.anything())
      expect(restartAgent).toHaveBeenCalledOnce()
    })
  })

  describe('refusals before anything is touched', () => {
    it('for an agent being purged, stopped or answered, and for one that is not there', async () => {
      expect(await setup(agent(), { purgeBusy: () => true }).restart('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(await setup(agent(), { stopJobs: new Map([['a1', Promise.resolve()]]) }).restart('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(await setup(agent(), { pinnedControls: new Set(['a1']) }).restart('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(await setup(null).restart('a1')).toEqual({ ok: false, error: 'AGENT_NOT_FOUND' })
    })

    it('for an agent a stopped move may still run beside, held this start, with the move\'s line', async () => {
      const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const held = vi.fn(() => ({ ok: false, error: 'HELD' }))
      const run = setup(agent(), { moveHeld: (id) => id === 'a1', restartHeld: held as never })
      expect(await run.restart('a1')).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
      // Neither a swap nor a held agent's launch runs: either would start a second engine on the conversation.
      expect(held).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith('[terminal] move a1: held until the next start: a pane its stopped move left was not confirmed closed')
      log.mockRestore()
    })

    it('for a guest\'s harness, which a relaunch would run as the owner', async () => {
      const run = setup(agent({ guest: 'kim@acme.io' }))
      expect(await run.restart('a1')).toEqual(GUEST_HARNESS_REFUSAL)
    })

    // The core keeps an agent whose terminal server ended for a second look (#5708, core/agents/discovery.ts), on the pane
    // id it had, and a new server numbers its panes from %0 again: a pane of that id is someone else's. Busy until that
    // look decides it, seconds at most, as for any operation that holds the agent.
    it('for an agent whose pane ended with its server, touching no pane of its id', async () => {
      const run = setup(agent())
      run.deps.agentReconciler.endedWithServer = vi.fn((row: RegisteredSession) => row.agentId === 'a1')
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'AGENT_BUSY' })
      expect(run.deps.paneSwapDeps).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
      expect(run.tmuxBackend.holdOpen).not.toHaveBeenCalled()
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
    })

    it('for an agent held for a service, its launch, now, with nothing of a swap touched', async () => {
      const launched = { ok: true as const, session: agent(), resumed: true }
      const run = setup(agent({ processIdentity: undefined, tmuxPane: '%4' } as Partial<RegisteredSession>), { restartHeld: vi.fn(() => Promise.resolve(launched)) })
      expect(await run.restart('a1')).toBe(launched)
      expect(run.deps.restartHeld).toHaveBeenCalledWith('a1')
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
    })

    it('for an agent with no tmux pane, or no tmux at all', async () => {
      expect(await setup(agent({ tmuxPane: undefined, runtimes: [] })).restart('a1')).toEqual({ ok: false, error: 'RESTART_UNSUPPORTED_BACKEND' })
      expect(await setup(agent(), { terminals: { backendFor: () => undefined, serverOf: async () => undefined } }).restart('a1')).toEqual({ ok: false, error: 'RESTART_UNSUPPORTED_BACKEND' })
    })

    it('for an agent on a ptyhost pane only, though its `tmuxPane` names that pane\'s id, with no ptyhost backend', async () => {
      const run = setup(agent({ runtimes: [{ backend: 'ptyhost', instance: 'p1', paneId: '%4' }] }))
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'RESTART_UNSUPPORTED_BACKEND' })
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
    })

    it('for an agent whose backend has no restart primitives, whatever its name', async () => {
      const pty = { backend: 'ptyhost' as const, instance: 'p1', paneId: '%3' }
      const bare = { name: 'ptyhost', respawn: vi.fn(), releaseHold: vi.fn() }
      const run = setup(agent({ runtimes: [pty] }), { terminals: { backendFor: () => bare as never, serverOf: async () => undefined } })
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'RESTART_UNSUPPORTED_BACKEND' })
      expect(bare.respawn).not.toHaveBeenCalled()
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
    })

    it('for an operation already overtaken, or an agent that is no longer the one asked about', async () => {
      const stale = setup()
      stale.state.live = false
      expect(await stale.restart('a1')).toEqual(changed)
      const replaced = setup(agent(), { sameRestartTarget: vi.fn(() => false) })
      expect(await replaced.restart('a1')).toEqual(changed)
      expect(replaced.deps.sameRestartTarget).toHaveBeenCalledWith(agent())
      expect(replaced.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
    })

    it('for a folder that is gone, before the old process is killed', async () => {
      vi.mocked(workspaceMissing).mockReturnValueOnce({ ok: false, error: 'CWD_NOT_FOUND', detail: 'gone' } as never)
      const run = setup()
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'CWD_NOT_FOUND', detail: 'gone' })
      expect(workspaceMissing).toHaveBeenCalledWith('/work')
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('for a folder whose computer does not answer, before the engine is stopped', async () => {
      const refusal = { ok: false, error: 'CWD_NOT_FOUND', detail: 'The network folder this agent works in is unavailable. Try again when it is back.' } as const
      vi.mocked(folderNotAnswering).mockResolvedValueOnce(refusal)
      const run = setup()
      expect(await run.restart('a1')).toEqual(refusal)
      expect(folderNotAnswering).toHaveBeenCalledWith('/work')
      expect(workspaceMissing).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('the harness changed while its folder was asked', async () => {
      const run = setup()
      vi.mocked(folderNotAnswering).mockImplementationOnce(async () => {
        run.state.live = false
        return { ok: false, error: 'CWD_NOT_FOUND', detail: 'The network folder this agent works in is unavailable. Try again when it is back.' }
      })
      expect(await run.restart('a1')).toEqual(changed)
      expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    it('for an engine uninstalled since the agent started, before anything is touched, and the agent goes on', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.mocked(commandAvailableInInteractiveShell).mockResolvedValueOnce(false)
      const run = setup()
      expect(await run.restart('a1')).toEqual({
        ok: false, error: 'ENGINE_NOT_INSTALLED', detail: 'claude is not installed. Install it, then restart again. Nothing was stopped.',
      })
      // Asked as create asks: the launch's own command, and the install recipe unless a path was set.
      expect(commandAvailableInInteractiveShell).toHaveBeenCalledWith(engineBin('claude'), undefined, engineInstallRecipe('claude'))
      expect(console.warn).toHaveBeenCalledWith('[restart] a1 refused · claude is not installed')
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()

      vi.mocked(enginePathOverride).mockReturnValueOnce('/opt/claude')
      vi.mocked(commandAvailableInInteractiveShell).mockResolvedValueOnce(false)
      expect(await setup().restart('a1')).toMatchObject({ ok: false, error: 'ENGINE_NOT_INSTALLED' })
      expect(vi.mocked(commandAvailableInInteractiveShell).mock.calls[1][2]).toBeUndefined()
    })

    it('but not on a no from a shell that gave up: a slow rc file is not a missing engine', async () => {
      // The check starts at 0, and the shell's no comes at 5s, when the probe gives up waiting for it.
      const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
      vi.mocked(commandAvailableInInteractiveShell).mockImplementationOnce(async () => { clock.mockReturnValue(5_000); return false })
      const run = setup()
      expect(await run.restart('a1')).toEqual({ ok: true, session: expect.objectContaining({ agentId: 'a1', launch: { state: 'ready' }, processIdentity: newProcess }), resumed: true })
      expect(restartAgent).toHaveBeenCalled()
    })

    // The turn it cut ends by that (#6398). Codex says which conversation it is in only at its next prompt.
    it.each(['claude', 'codex'] as const)('reads the conversation of a %s before it is over, however that reading ends', async (engine) => {
      for (const ends of ['done', 'failed'] as const) {
        const run = setup(agent({ engine })), order: string[] = []
        let read!: () => void
        vi.mocked(run.deps.attachSession).mockImplementationOnce(() => new Promise((resolve, reject) => { read = () => { order.push('read'); ends === 'done' ? resolve(true) : reject(new Error('EIO')) } }))
        const over = run.restart('a1').then((answer) => { order.push('over'); return answer })
        await vi.waitFor(() => expect(run.deps.attachSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: 'a1', processIdentity: newProcess })))
        read()
        expect([await over, order]).toEqual([expect.objectContaining({ ok: true }), ['read', 'over']])
      }
    })

    it.each<[string, Partial<RegisteredSession>]>([['another engine', { engine: 'pi' }], ['one with no conversation yet', { sessionId: null as never }]])('waits for no reading of %s', async (_what, over) => {
      const run = setup(agent(over))
      expect(await run.restart('a1')).toMatchObject({ ok: true })
      expect(run.deps.attach).toHaveBeenCalledOnce()
      expect(run.deps.attachSession).not.toHaveBeenCalled()
    })

    it('is over without a reading that takes too long', async () => {
      vi.useFakeTimers()
      try {
        const run = setup()
        vi.mocked(run.deps.attachSession).mockReturnValue(new Promise(() => {}))
        const over = vi.fn(), answer = run.restart('a1').then((result) => { over(); return result })
        await vi.advanceTimersByTimeAsync(4_900)
        expect([vi.mocked(run.deps.attachSession).mock.calls.length, over.mock.calls.length]).toEqual([1, 0])
        await vi.advanceTimersByTimeAsync(200)
        expect(await answer).toMatchObject({ ok: true })
      } finally { vi.useRealTimers() }
    })

    // A question the old engine stood at is read as a launch's (#6250), not on the slow reads it was left to.
    it('looks at the relaunched agent as a create looks at its own, and at none that did not come back', async () => {
      const run = setup()
      await run.restart('a1')
      expect(run.deps.attach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: 'a1', processIdentity: newProcess }))
      const refused = setup()
      vi.mocked(restartAgent).mockResolvedValueOnce({ ok: false, error: 'RESTART_FAILED', detail: 'gone' } as never)
      expect(await refused.restart('a1')).toMatchObject({ ok: false })
      expect(refused.deps.attach).not.toHaveBeenCalled()
    })

    it('and stops, touching nothing, when the operation is overtaken while the engine is looked for', async () => {
      const run = setup()
      vi.mocked(commandAvailableInInteractiveShell).mockImplementationOnce(async () => { run.state.live = false; return false })
      expect(await run.restart('a1')).toEqual(changed)
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })

    // An agent already inactive when the restart began keeps the same receipt when discovery keeps it for a second look:
    // only the mark says its pane ended with its server meanwhile, and a pane of its id is a new server's (#5708).
    it('and stops, touching no pane of its id, when its pane ends with its server while the engine is looked for', async () => {
      const run = setup(agent({ active: false } as Partial<RegisteredSession>))
      let ended = false
      run.deps.agentReconciler.endedWithServer = vi.fn(() => ended)
      vi.mocked(commandAvailableInInteractiveShell).mockImplementationOnce(async () => { ended = true; return true })
      expect(await run.restart('a1')).toEqual(changed)
      expect(restartAgent).not.toHaveBeenCalled()
      expect(run.tmuxBackend.holdOpen).not.toHaveBeenCalled()
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
    })

    it('for an engine with no process to replace, or a launch it cannot honour', async () => {
      expect(await setup(agent({ processIdentity: undefined } as Partial<RegisteredSession>)).restart('a1')).toEqual({ ok: false, error: 'NO_ACTIVE_PROCESS' })
      const refused = setup(agent(), { relaunchOverrides: vi.fn(async () => ({ ok: false, error: 'API_UNAVAILABLE', detail: 'removed' })) as never })
      expect(await refused.restart('a1')).toEqual({ ok: false, error: 'API_UNAVAILABLE', detail: 'removed' })
      expect(refused.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
      expect(restartAgent).not.toHaveBeenCalled()
    })
  })

  describe('one job per agent', () => {
    it('keyed by the agent a session id resolves to, or by the id as given when nothing resolves', async () => {
      const run = setup(agent())
      await run.restart('s1')
      expect(run.deps.restartJobs.run).toHaveBeenCalledWith('a1', expect.any(Function), 'restart', undefined)
      const missing = setup(null)
      await missing.restart('ghost')
      expect(missing.deps.restartJobs.run).toHaveBeenCalledWith('ghost', expect.any(Function), 'restart', undefined)
    })

    it('so a second restart of the same agent joins the first through the real coordinator', async () => {
      const restartJobs = new AgentRestartCoordinator()
      const run = setup(terminal(), { restartJobs })
      const [first, second] = await Promise.all([run.restart('a1'), run.restart('a1')])
      expect(second).toBe(first)
      expect(run.tmuxBackend.respawn).toHaveBeenCalledTimes(1)
      expect(restartJobs.busy('a1')).toBe(false)
    })
  })

  describe('on a ptyhost pane', () => {
    const pty = { backend: 'ptyhost' as const, instance: 'p1', paneId: '%3' }
    const ptyBackend = () => ({ name: 'ptyhost', holdOpen: vi.fn(), respawn: vi.fn(async () => ({ state: 'succeeded' })), releaseHold: vi.fn(async () => {}) })

    it('restarts a terminal through that pane\'s own backend; tmux is never asked', async () => {
      const backend = ptyBackend()
      const run = setup(terminal({ runtimes: [pty] }), { terminals: { backendFor: vi.fn(() => backend as never), serverOf: async () => undefined } })
      expect(await run.restart('a1')).toMatchObject({ ok: true, resumed: false })
      expect(run.deps.terminals.backendFor).toHaveBeenCalledWith(pty)
      expect(backend.respawn).toHaveBeenCalledExactlyOnceWith(pty, { command: ['zsh', '-l'], cwd: homedir() })
      expect(backend.releaseHold).toHaveBeenCalledWith(pty, expect.any(Function), undefined)
      expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.holdRoute).toHaveBeenCalledWith(terminalRouteKey(pty), null)
    })

    it('swaps an engine in that pane and hands it back to that backend', async () => {
      const backend = ptyBackend()
      const row = agent({ runtimes: [pty] })
      const run = setup(row, { terminals: { backendFor: () => backend as never, serverOf: async () => undefined } })
      expect(await run.restart('a1')).toMatchObject({ ok: true, resumed: true })
      expect(run.deps.paneSwapDeps).toHaveBeenCalledWith(row, { backend, runtime: pty }, { env: { GRID_KEY: 'k' } }, 'auto', expect.any(Function), undefined, row)
      expect(backend.releaseHold).toHaveBeenCalledWith(pty, expect.any(Function), undefined)
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(terminalRouteKey(pty))
    })
  })

  describe('a terminal', () => {
    it('restarts in its tmux pane, not the pane `tmuxPane` projects from a ptyhost runtime sorted first', async () => {
      const tmux5 = { backend: 'tmux' as const, paneId: '%5' }
      const run = setup(terminal({ runtimes: [{ backend: 'ptyhost', instance: 'p1', paneId: '%4' }, tmux5] }))
      expect(await run.restart('a1')).toMatchObject({ ok: true })
      expect(run.tmuxBackend.respawn).toHaveBeenCalledExactlyOnceWith(tmux5, expect.anything())
      expect(run.deps.agentReconciler.holdRoute).toHaveBeenCalledWith(terminalRouteKey(tmux5), null)
    })

    it('restarts as a fresh shell in the same pane, opened like a new terminal tile', async () => {
      const run = setup(terminal())
      expect(await run.restart('a1')).toEqual({ ok: true, session: expect.objectContaining({ agentId: 'a1', engine: 'terminal', launch: { state: 'ready' }, processIdentity: null }), resumed: false })
      expect(buildEngineLaunchArgv).toHaveBeenCalledWith('terminal', { cwd: '/work', terminalHint: { machineName: 'studio' } })
      expect(run.tmuxBackend.respawn).toHaveBeenCalledWith(runtime, { command: ['zsh', '-l'], server: '41:9', cwd: homedir() })
      expect(releaseHold).toHaveBeenCalledWith(runtime, expect.any(Function), '41:9')
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.anything(), expect.anything())
      expect(run.deps.announceSession).toHaveBeenCalledWith(expect.objectContaining({ engine: 'terminal', launch: { state: 'ready' }, processIdentity: null }))
      expect(console.log).toHaveBeenCalledWith('[restart] a1 terminal · fresh shell')
      expect(run.deps.agentReconciler.holdRoute).toHaveBeenCalledWith(routeKey, null)
      expect(run.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)
      expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
    })

    it('on Windows, starts the shell in its folder, which no launch script enters there', async () => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      const run = setup(terminal())
      const shell = { command: ['zsh', '-l'], server: '41:9', cwd: '/work' }
      try {
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
        // The engines' homes are this daemon's, never an account's folder the pty host was started with (#6416).
        vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
        vi.stubEnv('CODEX_HOME', undefined)
        expect(await run.restart('a1')).toMatchObject({ ok: true })
        expect(run.tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, { ...shell, clearInherited: ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'] })
        vi.stubEnv('CLAUDE_CONFIG_DIR', 'D:\\claude')
        expect(await run.restart('a1')).toMatchObject({ ok: true })
        expect(run.tmuxBackend.respawn).toHaveBeenLastCalledWith(runtime, { ...shell, clearInherited: ['CODEX_HOME'], env: { CLAUDE_CONFIG_DIR: 'D:\\claude' } })
      } finally {
        Object.defineProperty(process, 'platform', platform)
        vi.unstubAllEnvs()
      }
    })

    it('with no folder of its own, opens without one', async () => {
      await setup(terminal({ cwd: undefined })).restart('a1')
      expect(buildEngineLaunchArgv).toHaveBeenCalledWith('terminal', { terminalHint: { machineName: 'studio' } })
    })

    it('says why tmux would not respawn it, and lets the route go', async () => {
      const run = setup(terminal())
      run.tmuxBackend.respawn.mockResolvedValueOnce({ state: 'failed', reason: 'pane gone' } as never)
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'RESTART_FAILED', detail: 'pane gone' })
      expect(releaseHold).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)
    })

    it('stops at whichever step finds the operation overtaken', async () => {
      const respawned = setup(terminal())
      respawned.tmuxBackend.respawn.mockImplementationOnce(async () => { respawned.state.live = false; return { state: 'succeeded' } })
      expect(await respawned.restart('a1')).toEqual(changed)
      expect(releaseHold).not.toHaveBeenCalled()
      expect(respawned.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)

      const cleared = setup(terminal())
      releaseHold.mockImplementationOnce(async () => { cleared.state.live = false })
      expect(await cleared.restart('a1')).toEqual(changed)
      expect(cleared.deps.announceSession).not.toHaveBeenCalled()
    })

    it('fails, without announcing, when the row vanished mid-restart', async () => {
      const run = setup(terminal(), {}, null)
      expect(await run.restart('a1')).toEqual(changed)
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })
  })

  describe('an engine', () => {
    it('comes back in the mode read off its process while the restart was being prepared (#5716)', async () => {
      const learned = agent({ permissionMode: 'bypassPermissions', bypassPermission: true } as Partial<RegisteredSession>)
      const { deps, restart } = setup(agent(), {}, learned)
      expect(await restart('a1')).toMatchObject({ ok: true })
      expect(deps.downgradedPermission).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'bypassPermissions' }), expect.anything(), 'restart', undefined)
    })

    it('comes back in the same pane with its launch, its permission and its conversation', async () => {
      const run = setup()
      expect(await run.restart('a1')).toEqual({ ok: true, session: expect.objectContaining({ agentId: 'a1', launch: { state: 'ready' }, processIdentity: newProcess }), resumed: true })
      expect(bypassPermissionFor).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', engine: 'claude' }), expect.any(Function))
      expect(run.deps.liveBypassPermission).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', engine: 'claude' }))
      expect(run.deps.downgradedPermission).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', engine: 'claude' }), true, 'restart', undefined)
      expect(run.deps.paneSwapDeps).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', sessionId: 's1' }), { backend: run.tmuxBackend, runtime }, { env: { GRID_KEY: 'k' } }, 'auto', expect.any(Function), undefined,
        expect.objectContaining({ agentId: 'a1', sessionId: 's1' }))
      const [target, bypass, swapDeps] = vi.mocked(restartAgent).mock.calls[0]
      expect(target).toEqual({ engine: 'claude', sessionId: 's1' })
      expect(bypass).toBe(true)
      expect(swapDeps).toMatchObject({ swap: true })
      expect(swapDeps.isCurrent?.()).toBe(false)
      expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls[0]![1].gridLaunchRecord).toBeUndefined()
      // Its command line, where a Codex or pi grid's address and model are: never its executable alone.
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: newProcess, grid: null }), expect.anything())
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.anything(), expect.anything())
      expect(releaseHold).toHaveBeenCalledWith(runtime, expect.any(Function), '41:9')
      expect(run.deps.announceSession).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', launch: { state: 'ready' }, processIdentity: newProcess }))
      expect(run.deps.refreshGridAssignment).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', launch: { state: 'ready' }, processIdentity: newProcess }))
      expect(console.log).toHaveBeenCalledWith('[restart] a1 claude · resumed')
      expect(run.deps.agentReconciler.holdRoute).toHaveBeenCalledWith(routeKey, null)
      expect(run.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)
    })

    it('without a mode or a yes, launches with no mode and no bypass; a fresh session on a grid says both, never which grid', async () => {
      // A grid's name is one the person can choose, and Export logs sends the line off the machine.
      const grid = agent({ gridLaunch: { networkName: 'Home sentinel' } } as Partial<RegisteredSession>)
      const run = setup(grid, { downgradedPermission: vi.fn(async () => ({ bypassPermission: false })) as never })
      vi.mocked(restartAgent).mockResolvedValueOnce({ ok: true, resumed: false, processIdentity: newProcess } as never)
      expect(await run.restart('a1')).toEqual({ ok: true, session: grid, resumed: false })
      expect(run.deps.paneSwapDeps).toHaveBeenCalledWith(grid, { backend: run.tmuxBackend, runtime }, { env: { GRID_KEY: 'k' } }, null, expect.any(Function), undefined, grid)
      expect(vi.mocked(restartAgent).mock.calls[0][1]).toBe(false)
      const lines = vi.mocked(console.log).mock.calls.map((call) => call.map(String).join(' ')).join('\n')
      expect(lines).not.toContain('sentinel')
      expect(lines).toContain('[restart] a1 claude · fresh session · on a grid')
    })

    it('writes on the row the grid its launch record puts the engine on, never the grid the row had', async () => {
      const old = { baseUrl: 'https://grid.example/old/relay', model: null }
      // The saved API's endpoint as saved now: the record a relaunch refreshes (apiModels.ts `refreshApiLaunch`).
      const override = { networkId: 'api', networkName: 'Saved', baseUrl: 'https://saved.example/now/v1', apiKey: 'k', model: 'm' }
      const onGrid = setup(agent({ grid: old, gridLaunch: { ...override, baseUrl: 'https://saved.example/then/v1' } } as Partial<RegisteredSession>), {
        relaunchOverrides: vi.fn(async () => ({ ok: true, overrides: { env: {}, extraArgs: [], clearEnv: [], gridLaunchRecord: { override, webSearch: 'on' } } })) as never,
      })
      await onGrid.restart('a1')
      expect(onGrid.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: newProcess, grid: { baseUrl: 'https://saved.example/now/v1', model: 'm' } }), expect.anything())
      // A row discovery adopted from a relay URL the person set in their own shell: its relaunch runs on its own login.
      const adopted = setup(agent({ grid: old, gridLaunch: null } as Partial<RegisteredSession>))
      await adopted.restart('a1')
      expect(adopted.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: newProcess, grid: null }), expect.anything())
    })

    it('says why the swap failed, and lets the route go', async () => {
      vi.mocked(restartAgent).mockResolvedValueOnce({ ok: false, detail: 'could not re-arm the pane' } as never)
      const run = setup()
      expect(await run.restart('a1')).toEqual({ ok: false, error: 'RESTART_FAILED', detail: 'could not re-arm the pane' })
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)
    })

    it('stops at whichever step finds the operation overtaken', async () => {
      const built = setup()
      vi.mocked(built.deps.relaunchOverrides).mockImplementationOnce(async () => { built.state.live = false; return { ok: true, overrides: {} } as never })
      expect(await built.restart('a1')).toEqual(changed)
      expect(built.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()

      const swapped = setup()
      vi.mocked(restartAgent).mockImplementationOnce(async () => { swapped.state.live = false; return { ok: true, resumed: true, processIdentity: newProcess } as never })
      expect(await swapped.restart('a1')).toEqual(changed)
      expect(swapped.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(swapped.deps.agentReconciler.releaseRoute).toHaveBeenCalledWith(routeKey)

      const committing = setup()
      vi.mocked(committing.deps.registry.confirmLaunch).mockImplementationOnce(async () => { committing.state.live = false; return { state: 'not-published' } })
      expect(await committing.restart('a1')).toEqual(changed)
      expect(committing.deps.announceSession).not.toHaveBeenCalled()

      const cleared = setup()
      releaseHold.mockImplementationOnce(async () => { cleared.state.live = false })
      expect(await cleared.restart('a1')).toEqual(changed)
      expect(cleared.deps.announceSession).not.toHaveBeenCalled()
    })

    it('fails, without announcing, when the row vanished mid-restart', async () => {
      const run = setup(agent(), {}, null)
      expect(await run.restart('a1')).toEqual(changed)
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
    })
  })
})

describe('a restart into another home', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  const ask = (over: Partial<HomeAsk> = {}): HomeAsk => ({ home: '/homes/b', sessionId: 's1', transcriptBytes: 12, ...over })
  const handedTo = (reply: Awaited<ReturnType<RestartDeps['homeRestart']['run']>>) => ({ run: vi.fn<RestartDeps['homeRestart']['run']>(async () => reply) })
  /** None of today's path: no engine looked at, no launch built, nothing stopped, nothing written. */
  const expectNothingDone = (run: ReturnType<typeof setup>) => {
    expect(commandAvailableInInteractiveShell).not.toHaveBeenCalled()
    expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(run.deps.agentReconciler.holdRoute).not.toHaveBeenCalled()
    expect(run.tmuxBackend.respawn).not.toHaveBeenCalled()
    expect(restartAgent).not.toHaveBeenCalled()
    expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
  }

  it.each<[string, Awaited<ReturnType<RestartDeps['homeRestart']['run']>>]>([
    ['what runs there', { ok: true, session: agent({ claudeHome: '/homes/b' }), resumed: true }],
    ['which home it runs in after a failure', { ok: false, error: 'RESTART_FAILED', detail: 'It runs in the one it was in.', reason: 'old_home' }],
  ])('hands the agent, its pane and the ask over where today looks at the engine, and answers %s', async (_what, reply) => {
    const row = agent(), homeRestart = handedTo(reply), native = vi.fn()
    const run = setup(row, { homeRestart, native })
    expect(await run.restart('a1', undefined, ask())).toBe(reply)
    expect(homeRestart.run).toHaveBeenCalledExactlyOnceWith(row, { backend: run.tmuxBackend, runtime }, ask(), expect.any(Function))
    expect(native).not.toHaveBeenCalled()
    expectNothingDone(run)

    // Its word that the restart still owns the agent, through every step of the hand-over.
    const operation = homeRestart.run.mock.calls[0]![3]
    expect(operation()).toBe(true)
    vi.mocked(run.deps.terminals.backendFor).mockReturnValueOnce(undefined)
    expect(operation()).toBe(false)
    run.state.live = false
    expect(operation()).toBe(false)
  })

  it.each<[string, string, () => ReturnType<typeof setup>]>([
    ['an agent being deleted', 'AGENT_BUSY', () => setup(agent(), { purgeBusy: () => true })],
    ['one a stopped move may still run beside', 'AGENT_BUSY', () => setup(agent(), { moveHeld: () => true })],
    ['one that is gone', 'AGENT_NOT_FOUND', () => setup(null)],
    ['a guest\'s harness', GUEST_HARNESS_REFUSAL.error, () => setup(agent({ guest: 'guest-1' } as Partial<RegisteredSession>))],
    ['a first launch still starting', 'NATIVE_LAUNCH_HELD', () => setup(agent({ sessionId: '', launch: { state: 'starting', nativeToken: 'original' } }))],
    ['a pane that cannot restart in place', 'RESTART_UNSUPPORTED_BACKEND', () => setup(agent({ runtimes: [], tmuxPane: undefined } as Partial<RegisteredSession>), { terminals: { backendFor: () => undefined, serverOf: async () => undefined } })],
    ['one with no engine running', 'NO_ACTIVE_PROCESS', () => setup(agent({ processIdentity: null } as Partial<RegisteredSession>))],
    ['one that changed', 'AGENT_CHANGED', () => setup(agent(), { sameRestartTarget: () => false })],
  ])('refuses %s as today, before anything of the home', async (_what, error, make) => {
    const run = make()
    expect(await run.restart('a1', undefined, ask())).toMatchObject({ ok: false, error })
    expect(run.deps.homeRestart.run).not.toHaveBeenCalled()
    expectNothingDone(run)
  })

  it('refuses one whose own folder is gone or does not answer', async () => {
    for (const asked of [vi.mocked(workspaceMissing), vi.mocked(folderNotAnswering)]) {
      asked.mockReturnValueOnce({ ok: false, error: 'CWD_NOT_FOUND', detail: 'gone' } as never)
      const run = setup()
      expect(await run.restart('a1', undefined, ask())).toEqual({ ok: false, error: 'CWD_NOT_FOUND', detail: 'gone' })
      expect(run.deps.homeRestart.run).not.toHaveBeenCalled()
    }
  })

  // Its restart is its launch, which would start it in its old home as if that were the answer.
  it.each<[string, Partial<RegisteredSession>]>([
    ['with its conversation', { launch: { state: 'held', service: 'native', nativeToken: 'original', detail: 'Starting again.', startsAgain: true } }],
    ['before its first', { sessionId: '', launch: { state: 'held', service: 'native', nativeToken: 'original', detail: 'Starting again.', startsAgain: true } }],
    ['with no proof of its first launch', { sessionId: '', launch: { state: 'held', service: 'native', nativeToken: 'original', detail: 'Original request held' } }],
    ['for a service', { launch: { state: 'held', service: 'models', detail: 'Waiting.' } }],
  ])('refuses a held agent %s, and does not start it', async (_what, over) => {
    const run = setup(agent({ processIdentity: undefined, ...over }))
    expect(await run.restart('a1', undefined, ask())).toEqual({ ok: false, error: 'HOME_UNSUPPORTED', detail: expect.any(String) })
    expect(run.deps.restartHeld).not.toHaveBeenCalled()
    expect(run.deps.homeRestart.run).not.toHaveBeenCalled()
    expectNothingDone(run)
  })

  it('refuses a terminal, whose shell goes on', async () => {
    const run = setup(terminal())
    expect(await run.restart('a1', undefined, ask())).toEqual({ ok: false, error: 'HOME_UNSUPPORTED', detail: expect.any(String) })
    expectNothingDone(run)
  })

  it('answers the same ask sent twice from one restart, and any other meanwhile with AGENT_BUSY', async () => {
    const reply = { ok: true as const, session: agent(), resumed: true }
    let finish!: () => void
    const homeRestart = { run: vi.fn<RestartDeps['homeRestart']['run']>(() => new Promise((done) => { finish = () => done(reply) })) }
    const run = setup(agent(), { homeRestart, restartJobs: new AgentRestartCoordinator() })
    const first = run.restart('a1', undefined, ask()), again = run.restart('a1', undefined, ask())
    for (const other of [ask({ home: '/homes/c' }), ask({ home: null }), ask({ transcriptBytes: 13 }), ask({ endBackground: 2 })]) {
      expect(await run.restart('a1', undefined, other)).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
    }
    expect(await run.restart('a1')).toMatchObject({ ok: false, error: 'AGENT_BUSY' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish()
    expect([await first, await again]).toEqual([reply, reply])
    expect(homeRestart.run).toHaveBeenCalledOnce()
  })

  // Recorded from the restart as it was before it knew of homes.
  it('changes nothing of a restart that names none: the same calls in the same order, and no gate and no record', async () => {
    const launch = { current: () => true } as never, gate = { hold: vi.fn(), touched: vi.fn(), release: vi.fn(), refuseQueued: vi.fn() }, beginHomeRestart = vi.fn()
    const run = setup(agent(), { moveHeld: vi.fn(() => false), native: vi.fn(async () => ({ ok: true as const, launch })) })
    const homeRestart = createHomeRestart({ ...run.deps, registry: { ...run.deps.registry, beginHomeRestart }, gate } as unknown as HomeRestartDeps)
    const restart = createAgentRestarter({ ...run.deps, homeRestart })
    const calls = async (...args: Parameters<typeof restart>) => {
      vi.clearAllMocks()
      expect(await restart(...args)).toMatchObject({ ok: true, resumed: true })
      const { deps } = run
      const spies = { run: deps.restartJobs.run, resolve: deps.registry.resolve, purgeBusy: deps.purgeBusy, moveHeld: deps.moveHeld!, restartHeld: deps.restartHeld,
        sameRestartTarget: deps.sameRestartTarget, folderNotAnswering, workspaceMissing, native: deps.native!, relaunchOverrides: deps.relaunchOverrides, holdRoute: deps.agentReconciler.holdRoute,
        bypassPermissionFor, downgradedPermission: deps.downgradedPermission, paneSwapDeps: deps.paneSwapDeps, restartAgent, confirmLaunch: deps.registry.confirmLaunch,
        releaseHold, announceSession: deps.announceSession, refreshGridAssignment: deps.refreshGridAssignment, releaseRoute: deps.agentReconciler.releaseRoute }
      return Object.entries(spies).flatMap(([name, spy]) => vi.mocked(spy as () => unknown).mock.invocationCallOrder.map((at) => ({ name, at })))
        .sort((a, b) => a.at - b.at).map(({ name }) => name)
    }
    const today = ['resolve', 'run', 'purgeBusy', 'resolve', 'moveHeld', 'resolve', 'restartHeld', 'sameRestartTarget', 'folderNotAnswering',
      'sameRestartTarget', 'workspaceMissing', 'native', 'sameRestartTarget', 'sameRestartTarget', 'relaunchOverrides', 'sameRestartTarget', 'holdRoute',
      'bypassPermissionFor', 'downgradedPermission', 'paneSwapDeps', 'restartAgent', 'sameRestartTarget', 'sameRestartTarget', 'confirmLaunch',
      'sameRestartTarget', 'releaseHold', 'announceSession', 'refreshGridAssignment', 'releaseRoute']
    expect(await calls('a1')).toEqual(today)
    expect(vi.mocked(run.deps.restartJobs.run).mock.calls).toEqual([['a1', expect.any(Function), 'restart', undefined]])
    expect(await calls('a1', ['--chrome'])).toEqual(today)
    expect(vi.mocked(run.deps.restartJobs.run).mock.calls).toEqual([['a1', expect.any(Function), 'restart', '["--chrome"]']])
    for (const call of [...Object.values(gate), beginHomeRestart]) expect(call).not.toHaveBeenCalled()
  })
})

describe('a Claude Code started by hand on an account of its own (#5751)', () => {
  let root: string
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    root = realpathSync(mkdtempSync(join(tmpdir(), 'restart-own-home-')))
    shell.environment = { HOME: join(root, 'home') }
    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(newProcess)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
    rmSync(LINKED_FILE, { force: true })
  })
  /** Its row names no home, and its conversation is in [home]. */
  const byHand = (home: string): RegisteredSession => {
    const transcriptPath = join(home, 'projects', '-work', 's1.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    return agent({ transcriptPath })
  }

  it('comes back in the home the person added that holds its conversation, and its row says so', async () => {
    const a = join(root, 'a'), row = byHand(a)
    await linkClaudeProfile(a)
    const run = setup(row)
    expect(await run.restart('a1')).toMatchObject({ ok: true })
    expect(run.deps.relaunchOverrides).toHaveBeenCalledWith(row, expect.objectContaining({ claudeHome: a }), expect.any(Function), undefined, 'a1', { learnsMode: true })
    expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls.map(([, input]) => input.home))
      .toEqual([{ home: a, transcriptPath: row.transcriptPath, resumeOnly: false }])
  })

  // Harness started with CLAUDE_CONFIG_DIR set, then without it (#6416): it had no turn there, so there is no file to find.
  it('named by its row but on no list, before its first turn: comes back on System default, and its row says so', async () => {
    const old = join(root, 'old')
    mkdirSync(old)
    mkdirSync(join(root, 'home', '.claude'), { recursive: true })
    const run = setup(agent({ claudeHome: old, transcriptPath: null }))
    expect(await run.restart('a1')).toMatchObject({ ok: true })
    expect(vi.mocked(run.deps.registry.confirmLaunch).mock.calls.map(([, input]) => input.home))
      .toEqual([{ home: null, transcriptPath: null, resumeOnly: false }])
  })

  it('on no list, with a whole copy on System default: its new engine is marked in the copy, which it opens', async () => {
    const old = join(root, 'old'), home = join(root, 'home', '.codex'), file = join('sessions', '2026', '12', '29', 'rollout-s1.jsonl')
    for (const each of [old, home]) {
      mkdirSync(dirname(join(each, file)), { recursive: true })
      writeFileSync(join(each, file), '{}\n')
    }
    const row = agent({ engine: 'codex', codexHome: old, transcriptPath: join(old, file) }), run = setup(row)
    expect(await run.restart('a1')).toMatchObject({ ok: true })
    const [swapped, , , , , into, reopened] = vi.mocked(run.deps.paneSwapDeps).mock.calls[0]!
    expect([swapped.transcriptPath, into, reopened?.transcriptPath]).toEqual([join(old, file), undefined, join(home, file)])
  })

  it('in a home nobody added: refused in words, before anything is stopped', async () => {
    const run = setup(byHand(join(root, 'stranger')))
    expect(await run.restart('a1')).toEqual({ ok: false, error: 'HOME_UNSUPPORTED',
      detail: 'This conversation is in a Claude Code folder that isn\'t one of your accounts, so Harness can\'t restart it. Open it there by hand.' })
    expect(run.deps.relaunchOverrides).not.toHaveBeenCalled()
    expect(restartAgent).not.toHaveBeenCalled()
  })
})
