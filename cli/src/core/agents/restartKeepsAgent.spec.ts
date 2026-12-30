/**
 * An agent whose restart or retarget goes wrong keeps its id, its name and its pane. In the order it happens: the old
 * engine ends, the pane is respawned, the new engine runs, the operation answers a failure, and discovery's next passes
 * see an engine the row does not name. The registry, discovery and its reconciler are the real ones; the pane, the
 * process table and the engines are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from '../../config/env.js'
import { launch as codexLaunch } from '../../engines/codex/launch.js'
import type { NativeLaunch } from '../../engines/nativeLaunch.js'
import { agentFrame, shownLaunch } from '../../lib/agentFrame.js'
import { createKeepAbandonedConversation } from '../../lib/keepAbandonedConversation.js'
import { AgentRestartCoordinator, engineEnded, type RestartAgentDeps } from '../../lib/restartAgent.js'
import { resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
import { argvTokens } from '../../lib/processTable.js'
import { registry, type ProcessIdentity, type RegisteredSession } from '../../lib/registry.js'
import { restoreAgents, type RestoreAgentsDeps } from '../../lib/restoreAgents.js'
import { resumesConversation } from '../../lib/resumeCapability.js'
import { createRetainExitedSession } from '../../lib/retainExitedSession.js'
import { createStopAgentService } from '../../lib/stopAgentService.js'
import { StoppedAgentStore } from '../../lib/stoppedAgents.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import { terminalRouteKey } from '../../lib/terminalRuntime.js'
import { TerminalBackendCoordinator } from '../../lib/terminalBackendCoordinator.js'
import type { TerminalRuntimeRef } from '../../lib/terminalTypes.js'
import { removeRegistryAgent } from '../../testing/registryFixtures.js'
import { createNativeControls } from '../engines/nativeControls.js'
import { createAgentClosing, type ClosingDeps } from './close.js'
import { createDiscoveryHandlers } from './discovery.js'
import { createForgetSession, type ForgetDeps, type ForgetOptions } from './forget.js'
import { createStopRequest } from './lifecycle.js'
import { createAgentRestarter, type RestartDeps } from './restart.js'
import { createAgentRetargeter, type RetargetDeps } from './retarget.js'
import { createPaneSwap } from './swap.js'
import { setAgentSignaller } from '../../lib/processSignals.js'

vi.mock('../../lib/paneEngineProcess.js', async original => ({ ...await original<object>(), resolvePaneEngineProcess: vi.fn(),
  lookupPaneEngineProcess: async () => unreadable ? { ok: false, unknown: true, reason: 'fixture' } : running ? { ok: true, identity: running } : { ok: false, unknown: false, reason: 'fixture' } }))
vi.mock('../../lib/deleteAgentFallback.js', async original => ({ ...await original<object>(),
  checkPidRuntime: async ({ processIdentity }: RegisteredSession) => ({ state: running && processIdentity?.pid === running.pid ? 'alive' : 'gone', reason: 'fixture' }) }))
vi.mock('../../lib/launchOverrides.js', async original => ({ ...await original<object>(), validateLaunchOverrides: async () => ({ ok: true }) }))

const pane = { backend: 'tmux' as const, paneId: '%35' }
const process = (engine: string, pid: number): ProcessIdentity => ({ pid, startMarker: `start-${pid}`, executable: engine })

/** What tmux and the process table show of the pane. */
let running: ProcessIdentity | null
let engineExit: number | null
/** Neither tmux nor the process table answers. */
let unreadable: boolean
let paneGone: boolean
/** The tmux server that answers: another hands the pane's id to a shell of its own. Null: none does. Undefined: one that
 *  does not say which it is. */
let server: string | null | undefined
let directory: string
let store: StoppedAgentStore
let row: RegisteredSession
let reconcilers: TerminalAgentReconciler[]
const projects = env.CLAUDE_PROJECTS_DIR
const forgotten = vi.fn(async (_id: string, _options?: ForgetOptions) => {})
/** What discovery tells the apps of an agent. */
const announced = vi.fn((_session: RegisteredSession) => {})
/** What the core's binding does with an engine discovery found in a row's pane, here nothing. */
const binding = vi.fn(async (_observed: unknown) => {})
const send = vi.fn()

const readPane = async () => unreadable ? 'unknown' as const : paneGone ? 'gone' as const : { dead: false, exitStatus: null, command: 'zsh', engineExit }
const backend = {
  name: 'tmux', instanceId: 'tmux:default',
  holdOpen: async () => ({ state: 'succeeded' }), respawn: async () => ({ state: 'succeeded' }), releaseHold: async () => {},
  paneState: vi.fn<TerminalBackend['paneState']>(readPane),
  validate: async () => ({ state: 'alive' }),
  kill: vi.fn(async () => { paneGone = true; running = null; return { state: 'succeeded' } }),
  server: async () => unreadable ? null : server ?? null, respawnRefusal: async () => null,
} as unknown as TerminalBackend

/** The server on record for the agent's pane, which a pass looks for first where there is none. */
const terminals = new TerminalBackendCoordinator([backend], ['tmux'], { look: async () => reconcilers.at(-1)?.look() })
const serverOf = (agentId: string, runtime: TerminalRuntimeRef) => terminals.serverOf(agentId, runtime)

/** The core's own forgetting, which archives the row; what else it lets go of is nothing here. */
const forget = (id: string, options?: ForgetOptions) => {
  const nothing = new Proxy({}, { get: () => () => {} })
  return createForgetSession({ registry, stoppedAgents: store, syncRecapPool: () => {}, normalizers: nothing, forgetAttach: () => {}, turnStartedAt: new Map(), prompts: new Map(),
    neverFoldedHistory: new Set(), replayedFirstTurn: new Set(), clearWaitWatch: () => {}, cursorDiscovery: nothing, runtimeProfiles: nothing, watcher: nothing, stopHeartbeat: () => {},
    input: nothing, deviceInput: nothing, ended: () => {}, mirror: nothing, clients: nothing } as unknown as ForgetDeps)(id, options)
}

/** A core's own discovery, its opening pass done: a hold another core placed is not known to it. */
async function discovery(engine: 'codex' | 'claude', opened = true): Promise<TerminalAgentReconciler> {
  const retain = createRetainExitedSession({ registry, stopping: () => false, stoppedAgents: store, send, publishStoppedAgent: async () => {}, turnOpen: () => false,
    turnHeld: () => false, endTurn: () => {}, announceSession: vi.fn(), invalidateTerminalControl: vi.fn(), forgetInput: vi.fn(), ended: vi.fn(),
    syncRecapPool: vi.fn(), warn: vi.fn() })
  const reconciler = new TerminalAgentReconciler({
    current: () => registry.list(), backends: [backend], backendOrder: ['tmux'], transaction: apply => registry.transaction(apply),
    probe: async () => ({ processTableAvailable: true, ambiguousPlacements: new Set<string>(),
      targets: [{ instanceId: 'tmux:default', result: { state: 'available' as const, ...(server === null ? { serverGone: true as const } : server ? { server } : {}),
        roots: paneGone || server === null ? [] : [{ runtime: pane, rootPid: 1, cwd: directory }] } }],
      agents: running ? [{ engine, cwd: directory, processIdentity: running, args: engine, resumeSessionId: null, runtimes: [pane], primaryRuntimeKey: terminalRouteKey(pane) }] : [] }),
    ...createDiscoveryHandlers({ registry, attach: vi.fn(), taken: vi.fn(), forgetSession: forgotten, announceSession: announced,
      bindObservedAgent: async observed => { await binding(observed) }, bindDue: async () => false, syncRecapPool: vi.fn(), attachSession: async () => true,
      invalidateTerminalControl: vi.fn(), input: { forget: vi.fn() }, deviceInput: { forget: vi.fn() }, questionWatcher: { stop: vi.fn() },
      stopHeartbeat: vi.fn(), retainExitedSession: retain, stoppedAgents: store, send, sendCommander: vi.fn(), publishStoppedAgent: async () => {},
      restoreDegraded: () => false, stopping: () => false, terminals: { backendFor: () => backend } }),
  })
  reconcilers.push(reconciler)
  if (opened) await reconciler.trigger()
  return reconciler
}

/** What a core does with the rows it finds, before it restores them (core/main.ts `runForeground`). */
const nextCore = () => { registry.load(); for (const { agentId } of registry.list()) registry.setActive(agentId, false) }

/** Passes enough for discovery to count an engine as gone, and once more. */
const passes = async (reconciler: TerminalAgentReconciler) => { for (let n = 0; n < 3; n++) await reconciler.trigger() }
const onlyAgent = () => {
  expect(registry.list().map(({ agentId, sessionId, processIdentity }) => ({ agentId, sessionId, processIdentity })))
    .toEqual([{ agentId: row.agentId, sessionId: 's1', processIdentity: running }])
  expect(registry.displayName(registry.byAgent(row.agentId)!)).toBe(registry.displayName(row))
  expect(forgotten).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
}

beforeEach(() => {
  forgotten.mockReset().mockResolvedValue(undefined)
  announced.mockReset()
  binding.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'restart-keeps-')))
  store = new StoppedAgentStore(join(directory, 'stopped'))
  reconcilers = []
  setAgentSignaller((pid) => { if (running?.pid === pid) running = null })
  engineExit = null
  server = '100:1766000000'
  unreadable = paneGone = false
  vi.mocked(resolvePaneEngineProcess).mockImplementation(async () => running)
  vi.mocked(backend.paneState).mockImplementation(readPane)
})
afterEach(async () => {
  for (const reconciler of reconcilers) reconciler.stop()
  setAgentSignaller(null)
  for (const entry of registry.list()) await removeRegistryAgent(registry, entry.agentId)
  await registry.flush()
  vi.restoreAllMocks(); vi.clearAllMocks()
  env.CLAUDE_PROJECTS_DIR = projects
  rmSync(directory, { recursive: true, force: true })
})

describe.each(['codex', 'claude'] as const)('%s', engine => {
  const old = process(engine, 8001), next = process(engine, 8002)
  beforeEach(async () => {
    running = old
    const { agentId } = (await registry.openPendingAgent({ engine, runtimes: [pane], cwd: directory }))!
    await registry.confirmLaunch(agentId, { processIdentity: old })
    registry.byAgent(agentId)!.sessionId = 's1'
    await registry.flush()
    row = structuredClone(registry.byAgent(agentId)!)
  })

  /** Listed as a stopped harness under its own id and name, in its folder and its conversation. */
  const stoppedAsItWas = () => {
    const stopped = store.get(row.agentId)!
    expect(stopped).toMatchObject({ agentId: row.agentId, sessionId: 's1', cwd: directory })
    expect(registry.displayName(stopped)).toBe(registry.displayName(row))
  }
  /** What a restart or a retarget whose look ran out answers, over a pane that does not say its engine ended: a restart's
   *  is still coming (#6186). */
  const lookRanOut = (kind: 'restart' | 'retarget') => kind === 'restart' ? { ok: true } : { ok: false, detail: `${engine} did not come back up after restart` }
  /** Past the while in which a restart still coming answers another press the same. */
  const pastStillComing = () => {
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 60_001)
  }
  /** The other stopped harnesses' conversations. */
  const kept = () => store.list().filter(({ agentId }) => agentId !== row.agentId).map(({ sessionId }) => sessionId)
  /** [respawned]: told of each respawn, by its number. [look]: what the operation's own look for the engine answers. */
  const swap = (respawned: (count: number) => void, look: () => Promise<ProcessIdentity | null>): (() => RestartAgentDeps) => () => {
    let count = 0
    return { holdOpen: async () => ({ ok: true }), terminate: async () => { running = null; return 'gone' },
      respawn: async () => { respawned(++count); return { ok: true } }, waitForProcess: look, buildArgv: () => [engine], log: () => {},
      engineEnded: async () => engineEnded(await backend.paneState(pane)),
      keepAbandoned: () => createKeepAbandonedConversation({ stoppedAgents: store, publishStoppedAgent: async () => {} })(row) }
  }
  /** The core's own stop of what the pane runs, for a second press. [releasing]: what else happens as it lets the conversation go. */
  const stopping = (releasing = () => {}) => coreSwap(releasing).terminate
  const coreSwap = (releasing = () => {}) => createPaneSwap({ byAgent: id => registry.byAgent(id), prepareSessionResume: async () => {},
    keepAbandonedConversation: () => {}, stopNative: async () => releasing(), askRunning: async () => null, serverOf,
    typedAgo: () => Infinity, door: () => {}, ending: () => {} }).paneSwapDeps(registry.byAgent(row.agentId)!, { backend, runtime: pane } as never)
  /** A core's one restarter, by its discovery: what it keeps between presses is its own. */
  const restarters = new Map<TerminalAgentReconciler, { run: (agentId: string, launchArgs?: string[]) => ReturnType<ReturnType<typeof createAgentRestarter>>; at: { paneSwapDeps: () => RestartAgentDeps; current: () => boolean }; announce: ReturnType<typeof vi.fn> }>()
  /** What the restart of [reconciler]'s core tells the apps. */
  const restarterAnnounce = (reconciler: TerminalAgentReconciler) => restarters.get(reconciler)!.announce
  const operation = (kind: 'restart' | 'retarget', reconciler: TerminalAgentReconciler, paneSwapDeps: () => RestartAgentDeps, current: () => boolean, launchArgs?: string[]) => {
    const kept = kind === 'restart' ? restarters.get(reconciler) : undefined
    if (kept) { kept.at.paneSwapDeps = paneSwapDeps; kept.at.current = current; return kept.run(row.agentId, launchArgs) }
    const at = { paneSwapDeps, current }
    const native = { token: '11111111-1111-1111-1111-111111111111', current: () => at.current() } as NativeLaunch
    const shared = { registry, purgeBusy: () => false, restartJobs: new AgentRestartCoordinator(), agentReconciler: reconciler,
      paneSwapDeps: () => { const { server: on, respawnRefusal } = coreSwap(); return { ...at.paneSwapDeps(), server: on, respawnRefusal } },
      relaunchOverrides: async () => ({ ok: true, overrides: { native, env: {}, extraArgs: [], clearEnv: [] } }),
      downgradedPermission: async () => ({ bypassPermission: false, permissionMode: null }), liveBypassPermission: async () => false,
      announceSession: vi.fn(), attach: vi.fn(), attachSession: async () => true, refreshGridAssignment: vi.fn() }
    if (kind === 'restart') {
      const run = createAgentRestarter({ ...shared, native: async () => ({ ok: true, launch: native }), stopJobs: new Map(), pinnedControls: new Set(),
        terminals: { backendFor: () => backend }, terminalHintMachineName: () => 'studio', restartHeld: () => null,
        sameRestartTarget: (session: RegisteredSession) => registry.byAgent(session.agentId)?.registeredAt === session.registeredAt,
        homeRestart: { run: async () => { throw new Error('no home was asked for') } } } as unknown as RestartDeps)
      restarters.set(reconciler, { run, at, announce: shared.announceSession })
      return run(row.agentId, launchArgs)
    }
    return createAgentRetargeter({ ...shared, terminals: { backendFor: () => backend, instances: () => [backend], serverOf },
        sessionTurnOpen: () => false, runtimeProfiles: { selectedModel: () => null }, acquireTerminalControl: () => () => {},
        launchOverridesDeps: { native: async () => ({ ok: true, launch: native }) }, opencodeDb: '/fixture/unused' } as unknown as RetargetDeps)({ agentId: row.agentId, grid: null })
  }

  describe.each(['restart', 'retarget'] as const)('%s', kind => {
    it('runs on as the same agent when a settings file changes as the new engine starts', async () => {
      const reconciler = await discovery(engine)
      let fresh = true
      const reply = await operation(kind, reconciler, swap(() => { running = next; fresh = false }, async () => running), () => fresh)
      expect(reply).toMatchObject({ ok: true })
      await passes(reconciler)
      onlyAgent()
      expect(store.list()).toEqual([])
    })

    it.each(['running, its process unreadable', 'still starting'] as const)('keeps the agent when its look for the engine runs out: %s', async found => {
      const reconciler = await discovery(engine)
      const reply = await operation(kind, reconciler, swap(() => { if (found !== 'still starting') running = next }, async () => null), () => true)
      expect(reply).toMatchObject(lookRanOut(kind))
      await passes(reconciler)
      running = next
      await passes(reconciler)
      onlyAgent()
    })

    // A resume of a long conversation can take longer than the look: nothing is started over it.
    it.each(['long after', 'between the look and the next step'] as const)('starts nothing over a resumed engine that comes up %s', async when => {
      const reconciler = await discovery(engine), launches: number[] = []
      const reply = await operation(kind, reconciler, swap(count => { launches.push(count) }, async () => { if (when !== 'long after') running = next; return null }), () => true)
      expect(reply).toMatchObject(lookRanOut(kind))
      await passes(reconciler)
      running = next
      await passes(reconciler)
      expect(launches).toEqual([1])
      expect(kept()).toEqual([])
      onlyAgent()
    })

    it.each(['unreadable', 'ended'] as const)('starts a fresh engine only once the pane says the resumed one ended: %s', async state => {
      const reconciler = await discovery(engine), launches: number[] = []
      await operation(kind, reconciler, swap(count => { launches.push(count); if (count > 1) engineExit = null; else if (state === 'ended') engineExit = 1; else unreadable = true }, async () => null), () => true)
      expect(launches).toEqual(state === 'ended' ? [1, 2] : [1])
      // The fresh one is not seen yet: it comes up in a conversation of its own, and the one it left is still listed.
      expect(kept()).toEqual(state === 'ended' ? ['s1'] : [])
      unreadable = false
      await passes(reconciler)
      running = next
      await passes(reconciler)
      onlyAgent()
    })

    it('keeps the agent when its engine cannot be published', async () => {
      const reconciler = await discovery(engine)
      vi.mocked(resolvePaneEngineProcess).mockResolvedValue(null)
      const reply = await operation(kind, reconciler, swap(() => { running = next }, async () => running), () => true).catch(() => null)
      expect(reply?.ok).not.toBe(true)
      vi.mocked(resolvePaneEngineProcess).mockImplementation(async () => running)
      await passes(reconciler)
      onlyAgent()
    })

    it.each(['up', 'still starting'] as const)('is the same agent to the next core when this one ends before the engine is recorded: %s', async found => {
      let respawned!: () => void
      const dispatched = new Promise<void>(resolve => { respawned = resolve })
      void operation(kind, await discovery(engine), swap(() => { if (found === 'up') running = next; respawned() }, () => new Promise(() => {})), () => true)
      await dispatched
      conversation()
      await registry.flush()
      const saved: RegisteredSession[] = JSON.parse(readFileSync(join(env.ADAPTER_DATA_DIR, 'registry.json'), 'utf8'))
      expect(saved).toEqual([expect.objectContaining({ agentId: row.agentId, sessionId: 's1', processIdentity: null })])
      nextCore()
      const retainStopped = vi.fn(async () => ({ state: 'not-published' as const }))
      await restoreAgents({ registry, livePane: async () => true, liveProcess: async () => running, retainStopped,
        paneState: () => backend.paneState(pane), log: () => {} } as unknown as RestoreAgentsDeps)
      expect(retainStopped).not.toHaveBeenCalled()
      const reconciler = await discovery(engine)
      await passes(reconciler)
      running = next
      await passes(reconciler)
      onlyAgent()
    })

    // The first look ran out. Whatever is in the pane by the second press, one engine is left in the conversation.
    it.each(['nothing yet', 'its engine, not seen yet', 'what cannot be read', 'its engine, the pane not read'] as const)('takes a second press after its look ran out, over %s', async over => {
      const reconciler = await discovery(engine), done: string[] = [], third = process(engine, 8003)
      expect(await operation(kind, reconciler, swap(() => {}, async () => null), () => true)).toMatchObject(lookRanOut(kind))
      // A restart's is answered as still coming for a while: past it, a press is one again (#6186).
      pastStillComing()
      const unread = over === 'what cannot be read' || over === 'its engine, the pane not read'
      if (over.startsWith('its engine')) running = next
      unreadable = over === 'what cannot be read'
      if (over === 'its engine, the pane not read') vi.mocked(backend.paneState).mockResolvedValue('unknown')
      setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
      const reply = await operation(kind, reconciler, () => ({ ...swap(() => { done.push('respawn'); running = third }, async () => running)(), terminate: stopping() }), () => true)
      expect(done).toEqual(unread ? [] : [...(over === 'nothing yet' ? [] : ['SIGTERM 8002']), 'respawn'])
      expect(reply).toMatchObject(unread ? { ok: false } : { ok: true })
      unreadable = false
      vi.mocked(backend.paneState).mockImplementation(readPane)
      running = third
      await passes(reconciler)
      onlyAgent()
    })

    // The shell its engine left is the person's, and so is what they start there, whenever they do.
    it.each(['nothing', 'their own engine', 'their own engine, as the stop begins'] as const)('takes no press over an engine that has ended, the person running %s there', async theirs => {
      const reconciler = await discovery(engine), done: string[] = [], typed = process(engine, 8003)
      await operation(kind, reconciler, swap(() => {}, async () => null), () => true)
      const ends = () => { engineExit = 0; if (theirs !== 'nothing') running = typed }
      if (theirs !== 'their own engine, as the stop begins') ends()
      pastStillComing()
      setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
      const reply = await operation(kind, reconciler, () => ({ ...swap(() => { done.push('respawn') }, async () => null)(), terminate: stopping(ends) }), () => true)
      expect(reply).toMatchObject({ ok: false, error: 'AGENT_CHANGED', detail: expect.stringContaining(`The harness changed or stopped during ${kind}.`) })
      expect(done).toEqual([])
      await passes(reconciler)
      stoppedAsItWas()
      expect(registry.list()).toEqual([expect.objectContaining(theirs === 'nothing' ? { engine: 'terminal' } : { engine, processIdentity: typed })])
      expect(registry.list()[0]!.agentId).not.toBe(row.agentId)
    })

    it('ends as before when its respawn never reached the pane', async () => {
      const reconciler = await discovery(engine)
      const reply = await operation(kind, reconciler, () => ({ ...swap(() => {}, async () => null)(), respawn: async () => ({ ok: false, untouched: true }) }), () => true)
      expect(reply).toMatchObject({ ok: false })
      expect(registry.byAgent(row.agentId)!.processIdentity).toEqual(old)
      await passes(reconciler)
      stoppedAsItWas()
      expect(registry.byAgent(row.agentId)).toBeUndefined()
    })

    it('ends as a stopped harness, its conversation kept, when its engine starts and exits', async () => {
      const reconciler = await discovery(engine)
      const reply = await operation(kind, reconciler, swap(() => { engineExit = 1 }, async () => null), () => true)
      expect(reply).toMatchObject({ ok: false })
      await passes(reconciler)
      stoppedAsItWas()
      // A person's own engine in the shell that is left is that shell's, a new agent.
      running = process(engine, 8003); engineExit = null
      await passes(reconciler)
      expect(registry.list()).toEqual([expect.objectContaining({ engine, processIdentity: running })])
      expect(registry.list()[0]!.agentId).not.toBe(row.agentId)
    })
  })

  it.each(['restart', 'retarget'] as const)('ends as a stopped harness when the guard holds a %s that is not started again', async kind => {
    const reconciler = await discovery(engine)
    // New launch words are on the row only once the engine is back, so a held restart with them is not started again.
    const reply = await operation(kind, reconciler, () => ({ ...swap(() => {}, async () => null)(), heldShell: async () => true }), () => true, ['--fixture'])
    expect(reply).toMatchObject({ ok: false })
    await passes(reconciler)
    expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1' })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })

  it('ends as a stopped harness when the guard holds a second press, its row naming no engine since the first', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: null, awaitsEngine: expect.anything() })
    pastStillComing()
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => null)(), heldShell: async () => true }), () => true, ['--fixture'])
    expect(reply).toMatchObject({ ok: false })
    // No engine is on its way, so it waits for none.
    expect(registry.byAgent(row.agentId)?.processIdentity).toBeNull()
    expect(registry.byAgent(row.agentId)).not.toHaveProperty('awaitsEngine')
    await passes(reconciler)
    stoppedAsItWas()
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })

  it.each(['this core', 'the next one'] as const)('an engine a person starts where the awaited one ended is a new agent, to %s', async core => {
    let reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    engineExit = 0; running = process(engine, 8003)
    if (core === 'the next one') {
      conversation()
      await registry.flush()
      nextCore()
      await restoreAgents({ registry, livePane: async () => true, liveProcess: async () => running, retainStopped: vi.fn(async () => ({ state: 'not-published' as const })),
        paneState: () => backend.paneState(pane), log: () => {} } as unknown as RestoreAgentsDeps)
      reconciler = await discovery(engine)
    }
    await passes(reconciler)
    stoppedAsItWas()
    expect(registry.list()).toEqual([expect.objectContaining({ engine, processIdentity: running })])
    expect(registry.list()[0]!.agentId).not.toBe(row.agentId)
  })

  // A new server numbers its panes from %0 again: the one of this id is a shell the person opened (#5708).
  it.each((['this core', 'the next one'] as const).flatMap(core => (['200:1766000500', '100:1766000500'] as const).map(other => [core, other] as const)))('waits no more once its server has ended, to %s, the new one being %s', async (core, other) => {
    let reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    await passes(reconciler)
    expect(registry.byAgent(row.agentId)).toMatchObject({ active: true, processIdentity: null })
    conversation()
    server = other; running = process(engine, 9009)
    if (core === 'the next one') {
      await registry.flush()
      nextCore()
      await restoreAgents({ registry, livePane: async () => true, liveProcess: async () => running, retainStopped: vi.fn(async () => ({ state: 'not-published' as const })),
        paneState: () => backend.paneState(pane), log: () => {} } as unknown as RestoreAgentsDeps)
      reconciler = await discovery(engine)
    }
    forgotten.mockImplementation(forget)
    await reconciler.trigger()
    // What the pane of that id runs is never closed or respawned for this row, whichever is pressed.
    expect(await operation('restart', reconciler, swap(() => { throw new Error('nothing may be started') }, async () => null), () => true)).toMatchObject({ ok: false })
    expect(await operation('retarget', reconciler, swap(() => { throw new Error('nothing may be started') }, async () => null), () => true)).toMatchObject({ ok: false })
    await passes(reconciler)
    stoppedAsItWas()
    expect(registry.list()).toEqual([expect.objectContaining({ engine, processIdentity: running })])
    expect(registry.list()[0]!.agentId).not.toBe(row.agentId)
    expect(backend.kill).not.toHaveBeenCalled()
  })

  // tmux says "no server" whenever its socket refuses once: the same server is back at the next pass, and its engine comes.
  it.each((['restart', 'retarget'] as const).flatMap(kind => ([null, undefined] as const).map(heard => [kind, heard] as const)))('waits on for the engine of a %s when a pass hears %s of its server', async (kind, heard) => {
    const reconciler = await discovery(engine), own = server
    await operation(kind, reconciler, swap(() => {}, async () => null), () => true)
    await passes(reconciler)
    server = heard
    await reconciler.trigger()
    server = own
    await passes(reconciler)
    running = next
    await passes(reconciler)
    onlyAgent()
    expect(store.list()).toEqual([])
  })

  it('ends as a stopped harness, its conversation kept, once its server is really gone', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    await passes(reconciler)
    conversation()
    forgotten.mockImplementation(forget)
    server = null
    await passes(reconciler)
    stoppedAsItWas()
    expect(registry.list()).toEqual([])
  })

  it.each(['restart', 'retarget'] as const)('waits for the engine of a %s made before any pass has seen its server', async kind => {
    const reconciler = await discovery(engine, false)
    await operation(kind, reconciler, swap(() => {}, async () => null), () => true)
    await passes(reconciler)
    running = next
    await passes(reconciler)
    onlyAgent()
  })

  // No pass has seen the new server yet: the pane of this id there is a shell the person opened.
  it.each((['restart', 'retarget'] as const).flatMap(kind => (['before its engine is stopped', 'as its engine is stopped'] as const).map(when => [kind, when] as const)))('a %s starts nothing on a server that came up since the last pass, %s', async (kind, when) => {
    const reconciler = await discovery(engine), done: string[] = []
    const another = () => { server = '200:1766000500'; running = null }
    if (when === 'before its engine is stopped') another()
    const reply = await operation(kind, reconciler, () => ({ ...swap(() => { done.push('started') }, async () => null)(),
      terminate: async () => { done.push('stopped'); another(); return 'gone' } }), () => true)
    expect(reply).toMatchObject({ ok: false })
    expect(done).toEqual(when === 'before its engine is stopped' ? [] : ['stopped'])
    conversation()
    forgotten.mockImplementation(forget)
    await passes(reconciler)
    stoppedAsItWas()
    expect(registry.byAgent(row.agentId)).toBeUndefined()
    expect(backend.kill).not.toHaveBeenCalled()
  })

  it('is stopped on a new server without its pane there being closed', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    conversation()
    server = '200:1766000500'; running = process(engine, 9009)
    await reconciler.trigger()
    expect(await lifecycle(reconciler).stop()).toEqual({ deleted: true })
    stoppedAsItWas()
    await passes(reconciler)
    expect(backend.kill).not.toHaveBeenCalled()
    expect(registry.list()).toEqual([expect.objectContaining({ engine, processIdentity: process(engine, 9009) })])
  })

  it('takes no engine for its own while its pane cannot say whose that is', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    unreadable = true; running = next
    await passes(reconciler)
    expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: null, awaitsEngine: server })
    unreadable = false
    await passes(reconciler)
    onlyAgent()
  })

  it.each(['silent', 'standing'] as const)('says once a wait that it waits, its pane %s, with one read in two passes', async how => {
    const reconciler = await discovery(engine)
    // Discovery's own lines: a busy computer's other parts log theirs in between.
    const said = () => vi.mocked(console.log).mock.calls.concat(vi.mocked(console.warn).mock.calls).flat()
      .filter((text) => String(text).startsWith('[discovery] '))
    const line = `[discovery] ${row.agentId.slice(0, 8)} waits for its engine · ${engine}`
    for (let wait = 1; wait <= 2; wait++) {
      await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      unreadable = how === 'silent'
      vi.mocked(backend.paneState).mockClear(); vi.mocked(console.log).mockClear(); vi.mocked(console.warn).mockClear()
      for (let n = 0; n < 10; n++) await reconciler.trigger()
      expect(registry.byAgent(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1', processIdentity: null })
      expect(backend.paneState).toHaveBeenCalledTimes(5)
      expect(said()).toEqual([line])
      unreadable = false
      running = process(engine, 8010 + wait)
      await passes(reconciler)
      onlyAgent()
    }
  })

  /** Stop and Close as the core wires them, over a Codex server of the person's own that runs beside. */
  const lifecycle = (reconciler: TerminalAgentReconciler) => {
    const daemon = { pid: 90, parentPid: 1, executable: 'codex', startMarker: 'start-90', args: 'codex app-server' }
    const controls = createNativeControls({ call: vi.fn(), servers: { codex: codexLaunch.sharedServer! }, handles: () => false, home: () => directory,
      inline: () => ({ activity: async () => 'idle', stop: async () => {}, recover: async () => {}, close: () => {} }), argv: argvTokens, log: () => {},
      rows: async () => [daemon, ...running ? [{ ...running, parentPid: 1, args: engine }] : []], readFile: async () => JSON.stringify({ pid: 90, processStartTime: 'start-90' }) })
    const stop = createStopAgentService({ registry, stoppedAgents: store, restartJobs: new AgentRestartCoordinator(), stopJobs: new Map(), backendFor: () => backend,
      serverOf, agentReconciler: reconciler, forgetSession: forget,
      markDeleted: () => {}, clearDeleted: () => {}, stopNative: (session, current, unused) => controls.stop(session, current, unused) })
    const { closeAgentService } = createAgentClosing({ registry, readScreen: async () => null, captureTerminal: async () => null, sessionTurnState: () => false,
      cleanupTabs: {}, watcher: { pollSession: async () => {} }, openQuestions: new Set(), terminals: { captureRetained: async () => null }, sessionCheckpoints: { save: async () => {} },
      stopAgent: stop, announceSession: vi.fn(), engineReady: async () => {} } as unknown as ClosingDeps)
    return { stop: () => createStopRequest({ byAgent: id => registry.byAgent(id), stop })({ agentId: row.agentId }),
      close: () => closeAgentService.request({ agentId: row.agentId, sessionId: registry.byAgent(row.agentId)!.sessionId, createdAt: new Date(row.registeredAt).toISOString(), mode: 'now' }) }
  }
  /** Its conversation as its engine keeps it, for the row. */
  const conversation = () => {
    const folder = join(directory, engine === 'codex' ? 'sessions/2026/12/24' : 'projects/fixture'), file = join(folder, engine === 'codex' ? 'rollout-2026-12-24T10-00-00-s1.jsonl' : 's1.jsonl')
    mkdirSync(folder, { recursive: true })
    writeFileSync(file, JSON.stringify(engine === 'codex' ? { type: 'session_meta', payload: { id: 's1', cwd: directory } } : { type: 'user', sessionId: 's1', cwd: directory }) + '\n')
    env.CLAUDE_PROJECTS_DIR = join(directory, 'projects')
    Object.assign(registry.byAgent(row.agentId)!, { transcriptPath: file, ...(engine === 'codex' ? { codexHome: directory } : {}) })
  }

  describe('a restart whose engine never comes, its shell standing', () => {
    // Its row waits for it, and every app shows a launch starting while it does (#6186).
    it('is shown starting, its terminal open to look at', async () => {
      const reconciler = await discovery(engine)
      const reply = await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      expect(reply).toMatchObject({ ok: true, resumed: true, session: { agentId: row.agentId, processIdentity: null } })
      for (let n = 0; n < 10; n++) await reconciler.trigger()
      const frame = await agentFrame(registry.byAgent(row.agentId)!, { selectedModel: null, terminalAvailable: registry.terminalAvailable(row.agentId) })
      expect(frame).toMatchObject({ id: row.agentId, sessionId: 's1', status: 'active', launch: { state: 'starting' }, waitingFor: null, terminal: { available: true } })
    })

    // `hangs`: its engine is up in the pane and never gets further, before discovery has recorded it.
    it.each((['stop', 'close'] as const).flatMap(act => ['s1', ''].flatMap(sessionId => [false, true].map(hangs => [act, sessionId, hangs] as const))))('takes a %s at once, its conversation %j, its engine there: %s', async (act, sessionId, hangs) => {
      const reconciler = await discovery(engine)
      if (!sessionId) registry.byAgent(row.agentId)!.sessionId = ''
      await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      if (sessionId) conversation()
      if (hangs) running = next
      const reply = await lifecycle(reconciler)[act]()
      expect(reply).toEqual(act === 'stop' ? { deleted: true } : sessionId ? { closed: true } : { closed: true, withoutConversation: true })
      expect(backend.kill).toHaveBeenCalledOnce()
      expect(running).toBeNull()
      expect(registry.byAgent(row.agentId)).toBeUndefined()
      expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId })
    })

    // No engine is left at work with no agent to show it: the shell that would start it ends first, then the agent.
    it.each(['stop', 'close'] as const)('takes a %s only once its pane has closed; until then the engine that comes up is its own', async act => {
      const reconciler = await discovery(engine)
      await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      conversation()
      vi.mocked(backend.kill).mockResolvedValueOnce({ state: 'unknown', reason: 'fixture' } as never)
      expect(await lifecycle(reconciler)[act]()).toMatchObject({ error: expect.any(String) })
      running = next
      await passes(reconciler)
      expect(registry.list()).toEqual([expect.objectContaining({ agentId: row.agentId, sessionId: 's1', processIdentity: next })])

      vi.mocked(backend.kill).mockImplementationOnce(async () => {
        expect(registry.byAgent(row.agentId)).toBeDefined()
        paneGone = true; running = null
        return { state: 'succeeded', dispatch: 'executed' }
      })
      expect(await lifecycle(reconciler)[act]()).toEqual(act === 'stop' ? { deleted: true } : { closed: true })
      await passes(reconciler)
      expect(registry.list()).toEqual([])
      expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1' })
    })

    it('is a stopped harness that can be opened again once its pane is closed', async () => {
      const reconciler = await discovery(engine)
      await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      paneGone = true
      forgotten.mockImplementation(forget)
      await passes(reconciler)
      expect(registry.byAgent(row.agentId)).toBeUndefined()
      expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1' })
      expect(resumesConversation(engine, store.get(row.agentId)!.sessionId)).toBe(true)
    })

    it('is started again by the next core as any agent whose pane has gone', async () => {
      await operation('restart', await discovery(engine), swap(() => {}, async () => null), () => true)
      conversation()
      await registry.flush()
      nextCore()
      paneGone = true
      const buildLaunch = vi.fn(async () => ({ held: 'native' as const, detail: 'fixture' })), fresh = { backend: 'tmux' as const, paneId: '%36' }
      await restoreAgents({ registry, livePane: async () => false, liveProcess: async () => null, retainStopped: vi.fn(), paneState: () => backend.paneState(pane), log: () => {},
        createPane: async () => ({ ok: true, runtime: fresh }), buildLaunch, holdRoute: () => {}, releaseRoute: () => {} } as unknown as RestoreAgentsDeps)
      expect(buildLaunch).toHaveBeenCalledWith(expect.objectContaining({ agentId: row.agentId }), expect.objectContaining({ resumeSessionId: 's1' }))
      expect(registry.list()).toEqual([expect.objectContaining({ agentId: row.agentId, sessionId: 's1', runtimes: [fresh] })])
    })
  })

  // Typed by a person into their own shell: no launcher of ours marks its exit there, so nothing would end the wait.
  it('does not wait for an engine no restart started', async () => {
    registry.clearProcessIdentity(row.agentId)
    running = null
    const reconciler = await discovery(engine)
    await passes(reconciler)
    expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1' })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })

  it('reads the pane of no agent that names its process, running or just ended', async () => {
    const reconciler = await discovery(engine)
    vi.mocked(backend.paneState).mockClear()
    for (let n = 0; n < 10; n++) await reconciler.trigger()
    onlyAgent()
    running = null
    await passes(reconciler)
    expect(store.get(row.agentId)).toMatchObject({ agentId: row.agentId, sessionId: 's1' })
    expect(backend.paneState).not.toHaveBeenCalled()
  })

  // A reboot takes every row's process, and a new server gives its pane ids to others.
  it('is no wait for a row a reboot left: its pane is another\'s now', async () => {
    registry.clearProcessIdentity(row.agentId); registry.setActive(row.agentId, false)
    running = null
    const reconciler = await discovery(engine)
    for (const kind of ['restart', 'retarget'] as const) {
      expect(await operation(kind, reconciler, swap(() => { throw new Error('nothing may be started') }, async () => null), () => true)).toEqual({ ok: false, error: 'NO_ACTIVE_PROCESS' })
    }
    const retainStopped = vi.fn(async () => ({ state: 'not-published' as const }))
    await restoreAgents({ registry, livePane: async () => true, liveProcess: async () => running, retainStopped,
      paneState: () => backend.paneState(pane), log: () => {} } as unknown as RestoreAgentsDeps)
    expect(retainStopped).toHaveBeenCalledOnce()
  })

  // These name no process from the start: their engine is found by the pane, whoever sees it first.
  it.each(['a resume', 'a fork or a create', 'an account move'] as const)('keeps the agent of %s that ended before it saw its engine', async kind => {
    const token = '22222222-2222-2222-2222-222222222222'
    if (kind === 'an account move') await registry.beginHomeRestart(row.agentId, token, { home: null, transcriptPath: '/fixture/s1.jsonl' })
    else {
      await removeRegistryAgent(registry, row.agentId)
      const opened = kind === 'a resume' ? await registry.resumePendingAgent(row, [pane], token)
        : await registry.openPendingAgent({ engine, runtimes: [pane], cwd: directory, nativeToken: token })
      row = structuredClone(opened!)
    }
    running = null
    const reconciler = await discovery(engine)
    await passes(reconciler)
    running = next
    await passes(reconciler)
    expect(registry.list()).toEqual([expect.objectContaining({ agentId: row.agentId, sessionId: row.sessionId, processIdentity: next, launch: expect.objectContaining({ state: 'ready' }) })])
    expect(forgotten).not.toHaveBeenCalled()
  })

  it.each(['at once', 'later'] as const)('an engine a person starts in a pane whose engine ended is a new agent: %s', async when => {
    const reconciler = await discovery(engine)
    running = null; engineExit = 0
    if (when === 'later') await passes(reconciler)
    running = process(engine, 8003); engineExit = null
    await passes(reconciler)
    expect(registry.list()).toEqual([expect.objectContaining({ engine, processIdentity: running })])
    expect(registry.list()[0]!.agentId).not.toBe(row.agentId)
  })

  // #6186: an engine that comes after the look was started with the restart's new words, and the next restart builds from
  // the row: the row keeps them as it would have in time.
  it('keeps the new launch words of a restart whose engine comes after its look', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true, ['--fixture'])
    running = next
    await passes(reconciler)
    onlyAgent()
    expect(registry.byAgent(row.agentId)!.launchArgs).toEqual(['--fixture'])
  })

  // #6186: the look ran out and the pane does not say its engine ended. It is coming: no failure is told.
  it.each(['still starting', 'the pane unreadable'] as const)('answers a restart whose engine is still coming, %s, as no failure', async how => {
    const reconciler = await discovery(engine)
    const reply = await operation('restart', reconciler, swap(() => { unreadable = how === 'the pane unreadable' }, async () => null), () => true)
    expect(reply).toMatchObject({ ok: true })
    unreadable = false
    running = next
    await passes(reconciler)
    onlyAgent()
  })

  it('answers a restart whose engine ended at once with its failure, as today', async () => {
    const reconciler = await discovery(engine)
    const reply = await operation('restart', reconciler, swap(() => { engineExit = 1 }, async () => null), () => true)
    expect(reply).toMatchObject({ ok: false, error: 'RESTART_FAILED' })
  })

  // #6186: a second press while it is coming answers the same, and nothing is stopped or started.
  it('starts nothing at a second press while its engine is still coming', async () => {
    const reconciler = await discovery(engine), done: string[] = []
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
    running = next
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => { done.push('respawn') }, async () => null)(), terminate: stopping() }), () => true)
    expect(reply).toMatchObject({ ok: true })
    expect(done).toEqual([])
    await passes(reconciler)
    onlyAgent()
  })

  // #6186: other words while it is coming would be dropped in silence: refused, and nothing is stopped or started.
  // A new server numbers its panes from %0 again: a shell in the pane of that number there says nothing of this engine.
  it.each(['as its own look ran out', 'before a second press'] as const)('is not told as still coming by another server\'s pane of its number, that server there %s', async when => {
    vi.mocked(backend.paneState).mockImplementation(async (_pane, on) => on !== undefined && on !== server ? 'gone' : readPane())
    const reconciler = await discovery(engine), launches: number[] = []
    const press = () => operation('restart', reconciler, swap(count => { launches.push(count); if (when === 'as its own look ran out') server = '200:1766000500' }, async () => null), () => true)
    const first = await press()
    if (when === 'before a second press') {
      expect(first).toMatchObject({ ok: true })
      server = '200:1766000500'
    }
    expect(when === 'before a second press' ? await press() : first).toMatchObject({ ok: false, error: 'RESTART_FAILED' })
    expect(launches).toEqual([1])
  })

  it('refuses a second press with other words while its engine is still coming', async () => {
    const reconciler = await discovery(engine), done: string[] = []
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true, ['--fixture'])
    setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
    running = next
    const again = () => ({ ...swap(() => { done.push('respawn') }, async () => null)(), terminate: stopping() })
    expect(await operation('restart', reconciler, again, () => true, ['--other'])).toEqual({ ok: false, error: 'AGENT_BUSY', detail: 'This harness is still starting.' })
    expect(await operation('restart', reconciler, again, () => true, ['--fixture'])).toMatchObject({ ok: true })
    expect(done).toEqual([])
    await passes(reconciler)
    onlyAgent()
    expect(registry.byAgent(row.agentId)!.launchArgs).toEqual(['--fixture'])
  })

  // #6186: put back by what happened in the pane, never by a look that cannot see.
  it.each(['never reached the pane', 'was refused on another server'] as const)('keeps its old words and process when its respawn %s, its pane unreadable', async how => {
    const reconciler = await discovery(engine)
    if (how === 'was refused on another server') server = '200:1766000500'
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => null)(), respawn: async () => { unreadable = true; return { ok: false, untouched: true } } }), () => true, ['--fixture'])
    expect(reply).toMatchObject({ ok: false })
    expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: old })
    expect(registry.byAgent(row.agentId)).not.toHaveProperty('launchArgs')
  })

  it.each(['still coming', 'ended'] as const)('judges a respawn whose end is not known by its pane: %s', async pane => {
    const reconciler = await discovery(engine)
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => null)(), respawn: async () => { if (pane === 'ended') engineExit = 1; return { ok: false } } }), () => true, ['--fixture'])
    expect(reply).toMatchObject({ ok: pane === 'still coming' })
    const words = registry.byAgent(row.agentId)!.launchArgs
    expect(words).toEqual(pane === 'still coming' ? ['--fixture'] : undefined)
  })

  it('keeps its old words when the guard holds a restart with new ones', async () => {
    const reconciler = await discovery(engine)
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => null)(), heldShell: async () => true }), () => true, ['--fixture'])
    expect(reply).toMatchObject({ ok: false })
    expect(registry.byAgent(row.agentId)).not.toHaveProperty('launchArgs')
  })

  // #6186: the row on disk is true of its pane: a core that ends while the engine is coming finds the words it was launched with.
  it('is taken with its new words by the next core when this one ends while its engine is still coming', async () => {
    expect(await operation('restart', await discovery(engine), swap(() => {}, async () => null), () => true, ['--fixture'])).toMatchObject({ ok: true })
    conversation()
    await registry.flush()
    nextCore()
    await restoreAgents({ registry, livePane: async () => true, liveProcess: async () => running, retainStopped: vi.fn(async () => ({ state: 'not-published' as const })),
      paneState: () => backend.paneState(pane), log: () => {} } as unknown as RestoreAgentsDeps)
    const reconciler = await discovery(engine)
    await passes(reconciler)
    running = next
    await passes(reconciler)
    onlyAgent()
    expect(registry.byAgent(row.agentId)!.launchArgs).toEqual(['--fixture'])
  })

  // #6186: shown starting while it comes, the apps are told once it is there, and past the while it reads as before.
  it('tells the apps once the engine a restart answered as still coming is up', async () => {
    const reconciler = await discovery(engine)
    expect(await operation('restart', reconciler, swap(() => {}, async () => null), () => true)).toMatchObject({ ok: true })
    await passes(reconciler)
    expect(announced).not.toHaveBeenCalled()
    running = next
    await passes(reconciler)
    onlyAgent()
    expect(announced.mock.calls.map(([told]) => told.processIdentity)).toEqual([next])
    expect(shownLaunch(announced.mock.calls[0]![0]).launch?.state).not.toBe('starting')
  })

  it('reads as any agent whose engine was not seen once a restart\'s while is over, and the apps are told', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const reconciler = await discovery(engine), told = vi.fn()
      const reply = await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
      expect(reply).toMatchObject({ ok: true })
      expect(shownLaunch(registry.byAgent(row.agentId)!).launch?.state).toBe('starting')
      restarterAnnounce(reconciler).mockImplementation(told)
      pastStillComing()
      vi.advanceTimersByTime(60_001)
      expect(told.mock.calls.map(([session]) => shownLaunch(session).launch?.state)).toEqual(['ready'])
    } finally { vi.useRealTimers() }
  })

  // #6186: the while holds only for an engine nobody has named yet. Named meanwhile (its own hook, say), a press restarts it.
  it('restarts at a second press once its engine is named, the while not over', async () => {
    const reconciler = await discovery(engine), done: string[] = [], third = process(engine, 8003)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    running = next
    registry.updateProcessIdentity(row.agentId, next)
    setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => { done.push('respawn'); running = third }, async () => running)(), terminate: stopping() }), () => true)
    expect(reply).toMatchObject({ ok: true })
    expect(done).toEqual(['SIGTERM 8002', 'respawn'])
    await passes(reconciler)
    onlyAgent()
  })

  // #6186: an engine that ended is no longer coming: a press inside the while is answered as one past it.
  it('takes no second press over an engine that ended inside the while', async () => {
    const reconciler = await discovery(engine), done: string[] = []
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    engineExit = 0
    setAgentSignaller((pid, signal) => { done.push(`${signal} ${pid}`); if (running?.pid === pid) running = null })
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => { done.push('respawn') }, async () => null)(), terminate: stopping() }), () => true)
    expect(reply).toMatchObject({ ok: false, error: 'AGENT_CHANGED' })
    expect(done).toEqual([])
    await passes(reconciler)
    stoppedAsItWas()
  })

  // #6186: removed while a second press reads its pane, there is no row to answer with.
  it('answers a second press that the agent changed when it is removed as its pane is read', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    vi.mocked(backend.paneState).mockImplementationOnce(async () => { await registry.confirmEngineExit(row.agentId, 'remove'); return readPane() })
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => { throw new Error('nothing may be started') }, async () => null)() }), () => true)
    expect(reply).toEqual({ ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })

  // #6186: removed while the restart reads whether its engine is still coming, it is not told as coming.
  it('answers that the agent changed when it is removed as the restart reads its pane after the look', async () => {
    const reconciler = await discovery(engine)
    let looked = false
    vi.mocked(backend.paneState).mockImplementation(async () => {
      if (looked) { looked = false; await registry.confirmEngineExit(row.agentId, 'remove') }
      return readPane()
    })
    // Its own end is read by the swap alone here, so the restart's read is the first after the look.
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => { looked = true; return null })(), engineEnded: async () => false }), () => true)
    expect(reply).toEqual({ ok: false, error: 'AGENT_CHANGED', detail: 'The harness changed or stopped during restart.' })
    expect(announced).not.toHaveBeenCalled()
    expect(restarterAnnounce(reconciler)).not.toHaveBeenCalled()
  })

  // #6186: the while's end tells only of an engine that still has not come.
  it('tells nothing at the while\'s end once its engine is named', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const reconciler = await discovery(engine), told = vi.fn()
      expect(await operation('restart', reconciler, swap(() => {}, async () => null), () => true)).toMatchObject({ ok: true })
      restarterAnnounce(reconciler).mockImplementation(told)
      running = next
      registry.updateProcessIdentity(row.agentId, next)
      pastStillComing()
      vi.advanceTimersByTime(60_001)
      expect(told).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  // #6186: discovery tells the apps of the awaited engine only of a row that still names it once it is bound.
  it('tells nothing of an awaited engine whose agent is removed as it is bound', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true)
    running = next
    binding.mockImplementationOnce(async () => { await registry.confirmEngineExit(row.agentId, 'remove') })
    await reconciler.trigger()
    expect(binding).toHaveBeenCalled()
    expect(registry.byAgent(row.agentId)).toBeUndefined()
    expect(announced).not.toHaveBeenCalled()
  })

  // #6186: a respawn that never reached the pane puts back what the row stood for, naming no engine if it named none.
  it('keeps its words and names no engine when a press past the while never reaches the pane', async () => {
    const reconciler = await discovery(engine)
    await operation('restart', reconciler, swap(() => {}, async () => null), () => true, ['--fixture'])
    pastStillComing()
    const reply = await operation('restart', reconciler, () => ({ ...swap(() => {}, async () => null)(), respawn: async () => ({ ok: false, untouched: true }) }), () => true, ['--other'])
    expect(reply).toMatchObject({ ok: false })
    expect(registry.byAgent(row.agentId)).toMatchObject({ processIdentity: null, launchArgs: ['--fixture'] })
  })

  // A retarget answers and writes as before #6186: only the grid models use it, and they are no longer maintained.
  it.each(['comes after its look', 'ends'] as const)('leaves the old grid on the row of a retarget whose engine %s', async how => {
    const grid = { baseUrl: 'https://grid.example.invalid', model: 'fixture-model' }
    Object.assign(registry.byAgent(row.agentId)!, { grid })
    row = structuredClone(registry.byAgent(row.agentId)!)
    const reconciler = await discovery(engine)
    const reply = await operation('retarget', reconciler, swap(() => { if (how === 'ends') engineExit = 1 }, async () => null), () => true)
    expect(reply).toMatchObject({ ok: false, error: 'RESPAWN_FAILED' })
    expect(registry.byAgent(row.agentId)!.grid).toEqual(grid)
  })
})
