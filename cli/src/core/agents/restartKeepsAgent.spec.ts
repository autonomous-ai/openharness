/**
 * An agent whose new engine writes to its own settings as it starts stays that agent: the restart or retarget puts the
 * engine on its row, and discovery's next passes find no other one (#6146). The registry, discovery and its reconciler
 * are the real ones; the pane, the process table and the engines are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { AgentRestartCoordinator, type RestartAgentDeps } from '../../lib/restartAgent.js'
import { resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { registry, type ProcessIdentity, type RegisteredSession } from '../../lib/registry.js'
import { createRetainExitedSession } from '../../lib/retainExitedSession.js'
import { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { removeRegistryAgent } from '../../testing/registryFixtures.js'
import { createDiscoveryHandlers } from './discovery.js'
import { createAgentRestarter, type RestartDeps } from './restart.js'
import { createAgentRetargeter, type RetargetDeps } from './retarget.js'

vi.mock('../../lib/paneEngineProcess.js', async original => ({ ...await original<object>(), resolvePaneEngineProcess: vi.fn() }))
vi.mock('../../lib/deleteAgentFallback.js', async original => ({ ...await original<object>(), checkPidRuntime: async () => ({ state: 'gone', reason: 'fixture' }) }))
vi.mock('../../lib/launchOverrides.js', async original => ({ ...await original<object>(), validateLaunchOverrides: async () => ({ ok: true }) }))

const pane = { backend: 'tmux' as const, paneId: '%35' }
const process = (engine: string, pid: number): ProcessIdentity => ({ pid, startMarker: `start-${pid}`, executable: engine })

/** What the process table shows of the pane. */
let running: ProcessIdentity | null
let directory: string
let store: StoppedAgentStore
let reconciler: TerminalAgentReconciler
const forgotten = vi.fn(async () => {})
const send = vi.fn()

const backend = {
  name: 'tmux', instanceId: 'tmux:default', respawn: async () => ({ state: 'succeeded' }), releaseHold: async () => {},
  holdOpen: async () => ({ state: 'succeeded' }), paneState: async () => ({ dead: false, exitStatus: null, command: 'zsh', engineExit: null }),
  validate: async () => ({ state: 'alive' }),
} as unknown as TerminalBackend

function discovery(engine: 'codex' | 'claude'): TerminalAgentReconciler {
  const retain = createRetainExitedSession({ registry, stoppedAgents: store, send, publishStoppedAgent: async () => {}, turnOpen: () => false,
    turnHeld: () => false, endTurn: () => {}, announceSession: vi.fn(), invalidateTerminalControl: vi.fn(), forgetInput: vi.fn(), ended: vi.fn(),
    syncRecapPool: vi.fn(), warn: vi.fn() })
  return new TerminalAgentReconciler({
    current: () => registry.list(), backends: [backend], backendOrder: ['tmux'], transaction: apply => registry.transaction(apply),
    probe: async () => ({ processTableAvailable: true, ambiguousPlacements: new Set<string>(),
      targets: [{ instanceId: 'tmux:default', result: { state: 'available' as const, roots: [{ runtime: pane, rootPid: 1, cwd: directory }] } }],
      agents: running ? [{ engine, cwd: directory, processIdentity: running, args: engine, resumeSessionId: null, runtimes: [pane], primaryRuntimeKey: terminalRouteKey(pane) }] : [] }),
    ...createDiscoveryHandlers({ registry, attach: vi.fn(), taken: vi.fn(), forgetSession: forgotten, announceSession: vi.fn(),
      bindObservedAgent: async () => {}, bindDue: async () => false, syncRecapPool: vi.fn(), attachSession: async () => true,
      invalidateTerminalControl: vi.fn(), input: { forget: vi.fn() }, deviceInput: { forget: vi.fn() }, questionWatcher: { stop: vi.fn() },
      stopHeartbeat: vi.fn(), retainExitedSession: retain, stoppedAgents: store, send, sendCommander: vi.fn(), publishStoppedAgent: async () => {},
      restoreDegraded: () => false, terminals: { backendFor: () => backend } }),
  })
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'restart-keeps-')))
  store = new StoppedAgentStore(join(directory, 'stopped'))
  vi.mocked(resolvePaneEngineProcess).mockImplementation(async () => running)
})
afterEach(async () => {
  reconciler.stop()
  for (const entry of registry.list()) await removeRegistryAgent(registry, entry.agentId)
  await registry.flush()
  vi.restoreAllMocks(); vi.clearAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

describe.each(['codex', 'claude'] as const)('%s', engine => {
  it.each(['restart', 'retarget'] as const)('runs on as the same agent when a settings file changes as the new engine of a %s starts', async kind => {
    running = process(engine, 8001)
    const { agentId } = (await registry.openPendingAgent({ engine, runtimes: [pane], cwd: directory }))!
    await registry.confirmLaunch(agentId, { processIdentity: running })
    registry.byAgent(agentId)!.sessionId = 's1'
    const name = registry.displayName(registry.byAgent(agentId)!)
    reconciler = discovery(engine)

    let fresh = true
    const native = { token: '11111111-1111-1111-1111-111111111111', current: () => fresh } as NativeLaunch
    const paneSwapDeps = (): RestartAgentDeps => ({ holdOpen: async () => ({ ok: true }), terminate: async () => { running = null; return 'gone' },
      respawn: async () => { running = process(engine, 8002); fresh = false; return { ok: true } }, waitForProcess: async () => running, buildArgv: () => [engine], log: () => {} })
    const shared = { registry, purgeBusy: () => false, restartJobs: new AgentRestartCoordinator(), agentReconciler: reconciler, paneSwapDeps,
      relaunchOverrides: async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => ({ bypassPermission: false, permissionMode: null }), liveBypassPermission: async () => false,
      announceSession: vi.fn(), refreshGridAssignment: vi.fn(), terminals: { backendFor: () => backend, instances: () => [backend] } }
    const reply = kind === 'restart'
      ? await createAgentRestarter({ ...shared, native: async () => ({ ok: true, launch: native }), stopJobs: new Map(), pinnedControls: new Set(),
        restartHeld: () => null, sameRestartTarget: () => true } as unknown as RestartDeps)(agentId)
      : await createAgentRetargeter({ ...shared, sessionTurnOpen: () => false, runtimeProfiles: { selectedModel: () => null }, acquireTerminalControl: () => () => {},
        launchOverridesDeps: { native: async () => ({ ok: true, launch: native }) }, opencodeDb: '/fixture/unused' } as unknown as RetargetDeps)({ agentId, grid: null })

    // Passes enough for discovery to count an engine as gone, and once more.
    for (let n = 0; n < 3; n++) await reconciler.trigger()
    expect(registry.list()).toEqual([expect.objectContaining({ agentId, sessionId: 's1', processIdentity: process(engine, 8002) })])
    expect(registry.displayName(registry.byAgent(agentId)!)).toBe(name)
    expect(store.list()).toEqual([])
    expect(forgotten).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(reply).toMatchObject({ ok: true })
  })
})
