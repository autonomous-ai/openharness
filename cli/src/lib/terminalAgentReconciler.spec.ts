import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RegistryOwnershipChanged, type RegisteredSession } from './registry.js'
import { RegistryPersistenceUnavailable } from './registryPersistence.js'
import { AtomicWriteUnconfirmed } from './secureState.js'
import type { DiscoveredTerminalAgent, TerminalAgentProbe } from './terminalAgentDiscovery.js'
import type { TerminalBackend } from './terminalBackend.js'
import { paneServers } from './paneServers.js'
import { TerminalAgentReconciler } from './terminalAgentReconciler.js'
import { terminalPlacementKey, terminalRouteKey } from './terminalRuntime.js'
import type { PaneTitle, TerminalInventoryResult, TerminalRuntimeRef } from './terminalTypes.js'

const tmux: TerminalRuntimeRef = { backend: 'tmux', paneId: '%1' }
const identity = { pid: 42, executable: 'claude', startMarker: 'Sat Aug 15 10:00:00 2026' }

function session(runtimes: TerminalRuntimeRef[] = [tmux]): RegisteredSession {
  return {
    schemaVersion: 2, active: true, agentId: 'agent-1', sessionId: '', boundAt: null, engine: 'claude',
    transcriptPath: null, projectDir: 'work', cwd: '/work', runtimes,
    primaryRuntimeKey: terminalRouteKey(runtimes[0]), tmuxPane: runtimes.find((runtime) => runtime.backend === 'tmux')?.paneId ?? '',
    source: null, title: null, model: null, cliVersion: null, processIdentity: identity,
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
  }
}

function observed(runtimes: TerminalRuntimeRef[]): DiscoveredTerminalAgent {
  return {
    engine: 'claude', cwd: '/work', processIdentity: identity, args: 'claude', resumeSessionId: null,
    runtimes, primaryRuntimeKey: terminalRouteKey(runtimes[0]),
  }
}

function probe(targets: TerminalAgentProbe['targets'], agents: DiscoveredTerminalAgent[] = []): TerminalAgentProbe {
  return { processTableAvailable: true, targets, agents, ambiguousPlacements: new Set() }
}

describe('composite terminal reconciliation', () => {
  function initialLaunch() {
    const current: RegisteredSession = { ...session(), processIdentity: null, launch: { state: 'starting' } }
    const snapshot = probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }])
    const read = vi.fn(async () => snapshot)
    const onDormant = vi.fn(() => { current.active = false })
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({ current: () => [current], backends: [], backendOrder: ['tmux'],
      probe: read, onDiscovered: vi.fn(), onObserved: observed => { current.processIdentity = observed.processIdentity },
      onDormant, onRemoved })
    return { current, snapshot, read, onDormant, onRemoved, reconciler }
  }

  it('keeps an initial launch active until an engine is observed, then detects its later exit', async () => {
    const run = initialLaunch()
    for (let n = 0; n < 3; n++) await run.reconciler.trigger()
    expect(run.current.active).toBe(true)
    expect(run.onDormant).not.toHaveBeenCalled()
    expect(run.onRemoved).not.toHaveBeenCalled()
    run.snapshot.agents = [observed([tmux])]
    await run.reconciler.trigger()
    expect(run.current.processIdentity).toEqual(identity)
    // Even if startup's ready marker has not arrived, a known engine can exit.
    run.snapshot.agents = []
    await run.reconciler.trigger()
    expect(run.onDormant).not.toHaveBeenCalled()
    await run.reconciler.trigger()
    expect(run.onDormant).toHaveBeenCalledOnce()
    expect(run.current.active).toBe(false)
  })

  it('does not apply initial-start absence after readiness changes during the probe', async () => {
    const run = initialLaunch()
    run.read.mockImplementationOnce(async () => { run.current.launch = { state: 'ready' }; return run.snapshot })
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(run.current.active).toBe(true)
    expect(run.onDormant).not.toHaveBeenCalled()
    await run.reconciler.trigger()
    expect(run.onDormant).toHaveBeenCalledOnce()
  })

  it('discards earlier engine misses when a new initial start owns the pane', async () => {
    const run = initialLaunch()
    run.current.launch = { state: 'ready' }
    await run.reconciler.trigger()
    run.current.launch = { state: 'starting' }
    await run.reconciler.trigger()
    expect(run.onDormant).not.toHaveBeenCalled()
    run.current.launch = { state: 'ready' }
    await run.reconciler.trigger()
    expect(run.onDormant).not.toHaveBeenCalled()
    await run.reconciler.trigger()
    expect(run.onDormant).toHaveBeenCalledOnce()
  })

  it('still detects a genuinely missing pane during an initial start', async () => {
    const run = initialLaunch()
    run.read.mockResolvedValue(probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]))
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(run.onRemoved).toHaveBeenCalledOnce()
    expect(run.onDormant).not.toHaveBeenCalled()
  })

  it('defers early startup hooks until restored panes have their original owners', async () => {
    const current = { ...session([tmux]), sessionId: 'saved-conversation', processIdentity: null }
    const onRemoved = vi.fn()
    const onDiscovered = vi.fn()
    const onObserved = vi.fn()
    const probed = vi.fn(async (_hints: ReadonlyMap<string, unknown>) =>
      probe([{ instanceId: 'tmux:default', result: { state: 'available' as const, roots: [] } }]))
    const reconciler = new TerminalAgentReconciler({
      deferUntilStart: true,
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved, probe: probed,
    })
    const restored: TerminalRuntimeRef = { backend: 'tmux', paneId: '%24' }
    // Hooks from an earlier restored pane used to run two full negative inventories here and
    // remove this row before its new pane was allocated. Never block a hook waiting for boot.
    await reconciler.triggerHint(restored, 'claude')
    await reconciler.trigger()
    expect(probed).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()

    current.runtimes = [restored]
    current.primaryRuntimeKey = terminalRouteKey(restored)
    current.launch = { state: 'starting' }
    const live = observed([restored])
    probed.mockImplementation(async () => probe([
      { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: restored, rootPid: 1, cwd: '/work' }] } },
    ], [live]))
    try {
      await reconciler.start(60_000)
      expect(probed).toHaveBeenCalledWith(new Map([[terminalRouteKey(restored), 'claude']]))
      expect(onObserved).toHaveBeenCalledWith(live, current)
      expect(onDiscovered).not.toHaveBeenCalled()
      expect(onRemoved).not.toHaveBeenCalled()
    } finally { reconciler.stop() }
  })

  it('observes a bound agent saved before start ticks as the same process seen with them', async () => {
    const current = { ...session([tmux]), sessionId: 'saved-conversation' }
    const live = { ...observed([tmux]), processIdentity: { ...identity, startTicks: 26385008 } }
    const onDiscovered = vi.fn()
    const onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe([
        { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } },
      ], [live]),
    })
    try {
      await reconciler.start(60_000)
      expect(onObserved).toHaveBeenCalledWith(live, current)
      expect(onDiscovered).not.toHaveBeenCalled()
    } finally { reconciler.stop() }
  })

  it('an engine found in the pane of a row between two processes is that row\'s, on its way to another home too', async () => {
    const current: RegisteredSession = { ...session([tmux]), sessionId: 'saved-conversation', processIdentity: null, resumeOnly: true,
      launch: { state: 'starting', nativeToken: 'fixture', home: { home: '/homes/b', transcriptPath: '/homes/b/projects/work/saved-conversation.jsonl' } } }
    const live = observed([tmux])
    const onDiscovered = vi.fn(), onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe([
        { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } },
      ], [live]),
    })
    try {
      await reconciler.start(60_000)
      expect(onObserved).toHaveBeenCalledWith(live, current)
      expect(onDiscovered).not.toHaveBeenCalled()
    } finally { reconciler.stop() }
  })

  // Before Hermes' gateway was told apart (processTable.ts `hermesGatewayProcess`), the first Hermes harness on Windows
  // recorded the gateway under its pane as its engine. Upgraded, the first pass saw that pane's real Hermes, and
  // discovery took it for another program: `%2002 replaced 5afb24e8`, `5afb24e8 forgotten` (DESKTOP-0TFH0OJ, 2026-11-10).
  it('keeps a Hermes agent that recorded its gateway, and observes the Hermes the gateway runs under', async () => {
    const pane: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2-0.5.80', paneId: '%2002' }
    const gateway = { pid: 23704, executable: 'python.exe', startMarker: 'w:134386979499385812' }
    const current = { ...session([pane]), engine: 'hermes' as const, sessionId: 'local-fc37402f', processIdentity: gateway }
    const live: DiscoveredTerminalAgent = { ...observed([pane]), engine: 'hermes',
      processIdentity: { pid: 24240, executable: 'python.exe', startMarker: 'w:134386979460000000' }, formerProcesses: [gateway] }
    const onDiscovered = vi.fn()
    const onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['ptyhost'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe([
        { instanceId: 'ptyhost:p2-0.5.80', result: { state: 'available', roots: [{ runtime: pane, rootPid: 24240, cwd: '/work' }] } },
      ], [live]),
    })
    try {
      await reconciler.start(60_000)
      expect(onObserved).toHaveBeenCalledWith(live, current)
      expect(onDiscovered).not.toHaveBeenCalled()
    } finally { reconciler.stop() }
  })

  it('advertises a retained pane even when no engine process is observed', async () => {
    const current = { ...session([tmux]), active: false }
    const onTerminalAvailability = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      onTerminalAvailability,
      probe: async () => probe([
        { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } },
      ]),
    })

    await reconciler.trigger()

    expect(onTerminalAvailability).toHaveBeenCalledWith(current, true)
  })

  it('verifies a shell row on a drain host\'s pane, by that host\'s instance and not the target\'s', async () => {
    const old: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2-0.4.901', paneId: '%1' }
    // The target's host has a pane of the same id: only the row's own instance may answer for it.
    const target: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p2-0.4.902', paneId: '%1' }
    const current = { ...session([old]), engine: 'terminal' as const, active: false, processIdentity: null }
    const onTerminalAvailability = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['ptyhost'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      onTerminalAvailability,
      probe: async () => probe([
        { instanceId: 'ptyhost:p2-0.4.902', result: { state: 'available', roots: [{ runtime: target, rootPid: 1, cwd: '/work' }] } },
        { instanceId: 'ptyhost:p2-0.4.901', result: { state: 'available', roots: [{ runtime: old, rootPid: 2, cwd: '/work' }] } },
      ]),
    })

    await reconciler.trigger()

    expect(onTerminalAvailability).toHaveBeenCalledWith(current, true)
  })

  it('still verifies retained panes when the process table is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const current = { ...session([tmux]), active: false }
    const onTerminalAvailability = vi.fn()
    const onProbeStatus = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      onTerminalAvailability, onProbeStatus,
      probe: async () => ({
        processTableAvailable: false,
        targets: [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        agents: [], ambiguousPlacements: new Set(),
      }),
    })

    try {
      await reconciler.trigger()

      expect(onTerminalAvailability).toHaveBeenCalledWith(current, true)
      expect(onProbeStatus).toHaveBeenCalledWith({ ready: true, error: 'process table unavailable' })
      expect(warn).toHaveBeenCalledWith('[discovery] process table unavailable; keeping existing terminal agents')
    } finally {
      warn.mockRestore()
    }
  })

  it('names the executables, not the table, when only they could not be resolved, and keeps every agent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const current = session([tmux])
    const onProbeStatus = vi.fn()
    const onRemoved = vi.fn()
    const onDormant = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved, onProbeStatus,
      probe: async () => ({
        processTableAvailable: false,
        ownershipFailure: 'ENGINE_LOOKUP_TIMEOUT',
        targets: [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        agents: [], ambiguousPlacements: new Set(),
      }),
    })

    try {
      // Twice: a miss is confirmed on the second pass, so one pass alone would not show an agent kept.
      await reconciler.trigger()
      await reconciler.trigger()

      expect(onProbeStatus).toHaveBeenCalledWith({ ready: true, error: 'engine executables could not be resolved (ENGINE_LOOKUP_TIMEOUT)' })
      expect(warn).toHaveBeenCalledWith('[discovery] engine executables could not be resolved (ENGINE_LOOKUP_TIMEOUT); keeping existing terminal agents')
      expect(onRemoved).not.toHaveBeenCalled()
      expect(onDormant).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('awaits the initial discovery pass before start resolves', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const probed = vi.fn(async () => {
      await pending
      return probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }])
    })
    const reconciler = new TerminalAgentReconciler({
      current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(), probe: probed,
    })
    let started = false
    const start = reconciler.start(60_000).then(() => { started = true })
    await Promise.resolve()
    expect(started).toBe(false)
    release()
    await start
    expect(started).toBe(true)
    reconciler.stop()
  })

  it('does not count an unavailable backend as a confirmed miss', async () => {
    const current = session([tmux])
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'unavailable', reason: 'stopped' } }]),
    })
    await reconciler.trigger()
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('removes only after two successful negative inventories', async () => {
    const current = session([tmux])
    const onRemoved = vi.fn()
    const validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'process exited' }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })
    await reconciler.trigger()
    expect(onRemoved).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onRemoved).toHaveBeenCalledWith(current, 'terminal runtime absent after 2 confirmed scans')
    expect(validate).toHaveBeenCalledTimes(2)
  })

  /**
   * The tmux server holding every agent ended (#5407): each agent's pane went with it, and discovery retired every one
   * of them as if the person had closed it, which closed every tab's panes on the desk. A pane that ended with its
   * server is said so, and one that ended while its server ran is retired as before.
   */
  describe('a terminal server that ends', () => {
    const panes: TerminalRuntimeRef[] = [{ backend: 'tmux', paneId: '%1' }, { backend: 'tmux', paneId: '%2' }]
    const roots = (runtimes: TerminalRuntimeRef[]) => runtimes.map((runtime) => ({ runtime, rootPid: 1, cwd: '/work' }))
    function setup() {
      const agents = panes.map((runtime, n) => ({ ...session([runtime]), agentId: `agent-${n}` }))
      let inventory: TerminalInventoryResult = { state: 'available', roots: roots(panes) }
      const onRemoved = vi.fn()
      // What tmux answers for a pane when no server runs: gone (tmuxBackend.spec.ts).
      const validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'no server' }))
      const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
      const scan = vi.fn(async () => probe([{ instanceId: 'tmux:default', result: inventory }]))
      const reconciler = new TerminalAgentReconciler({
        current: () => agents, backends: [backend], backendOrder: ['tmux'],
        onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved, probe: scan,
      })
      return { agents, onRemoved, reconciler, scan, inventory: (next: TerminalInventoryResult) => { inventory = next } }
    }

    it('says every pane ended with its server, after the same two confirmed scans', async () => {
      const run = setup()
      await run.reconciler.trigger()
      run.inventory({ state: 'available', roots: [], serverGone: true })
      await run.reconciler.trigger()
      expect(run.onRemoved).not.toHaveBeenCalled()
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    it('says so too when a new server is up by the second scan, without the panes', async () => {
      const run = setup()
      run.inventory({ state: 'available', roots: [], serverGone: true })
      await run.reconciler.trigger()
      // A new server (another agent created meanwhile) numbers its panes from %0 again: none of these is there.
      run.inventory({ state: 'available', roots: roots([{ backend: 'tmux', paneId: '%0' }]) })
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    it('says so when another server answers before the first scan after the crash', async () => {
      const run = setup()
      run.inventory({ state: 'available', roots: roots(panes), server: '4242' })
      await run.reconciler.trigger()
      // The crash and a new server both fell between two scans: a server runs, without the old panes.
      run.inventory({ state: 'available', roots: roots([{ backend: 'tmux', paneId: '%0' }]), server: '5151' })
      await run.reconciler.trigger()
      expect(run.onRemoved).not.toHaveBeenCalled()
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    it('retires a pane first missed while its server ran as before, though the server ends by the next scan', async () => {
      const run = setup()
      run.inventory({ state: 'available', roots: roots([panes[1]]), server: '4242' })
      await run.reconciler.trigger()
      run.inventory({ state: 'available', roots: [], serverGone: true })
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual([[run.agents[0], 'terminal runtime absent after 2 confirmed scans']])
    })

    it('retires one pane gone while its server runs as before', async () => {
      const run = setup()
      run.inventory({ state: 'available', roots: roots([panes[1]]) })
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual([[run.agents[0], 'terminal runtime absent after 2 confirmed scans']])
    })

    // The core keeps an agent whose engine still ran as its server ended for a second look (#5708,
    // core/agents/discovery.ts): offered again by the same two confirmed scans, with no timer of its own, and still as one
    // whose pane ended with its server, though a new server answers by then.
    it.each([
      ['no server runs', { state: 'available', roots: [], serverGone: true }],
      ['a new server runs, without the pane', { state: 'available', roots: roots([{ backend: 'tmux', paneId: '%0' }]), server: '5151' }],
    ] as const)('offers an agent the core kept again within the same two scans: %s', async (_, after) => {
      const run = setup()
      // Each agent kept at its first look.
      run.onRemoved.mockResolvedValueOnce('soon').mockResolvedValueOnce('soon')
      run.inventory({ state: 'available', roots: [], serverGone: true })
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledTimes(2)
      run.inventory(after as TerminalInventoryResult)
      await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledTimes(2)
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls.slice(2)).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    // Kept for a second look, it asks for that look soon: the next pass comes within the activity period, not the backstop.
    it('brings the next pass within the activity period when the core asks for a second look', async () => {
      vi.useFakeTimers()
      const run = setup()
      run.onRemoved.mockResolvedValue('soon')
      run.inventory({ state: 'available', roots: [], serverGone: true })
      try {
        // A miss to confirm, then confirmed: each agent is kept, and asks for its second look soon.
        await run.reconciler.start(30_000)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(run.onRemoved).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(run.scan).toHaveBeenCalledTimes(3)
      } finally {
        run.reconciler.stop()
        vi.useRealTimers()
      }
    })

    /**
     * Between its two looks the kept agent keeps its pane id, and a new server numbers its panes from %0 again: a person
     * or a restarted harness may get that id within seconds (#5708). That pane is the new server's. It never makes the
     * kept agent found again (live, verified or holding an engine), nothing in it is opened over the kept agent, its
     * title is not the kept agent's, and the kept agent is looked at again within the same two scans. Once the kept agent
     * is decided, the pane is the new server's like any other.
     */
    it.each([
      ['an engine, the kept agent unbound', ''],
      ['an engine, the kept agent bound', 'conversation'],
      ['an owner no scan can tell', 'conversation'],
    ] as const)('never takes a pane a new server numbers as the kept agent\'s for it: %s', async (holding, sessionId) => {
      const pane = panes[0]!, key = terminalPlacementKey(pane)
      const kept = { ...session([pane]), sessionId }
      const rows = [kept]
      const stranger: DiscoveredTerminalAgent = { ...observed([pane]), processIdentity: { ...identity, pid: 77 } }
      let inventory: TerminalInventoryResult = { state: 'available', roots: [], serverGone: true }
      let found: DiscoveredTerminalAgent[] = []
      const ambiguous = new Set<string>()
      const listed = (runtime: TerminalRuntimeRef) => inventory.state === 'available'
        && inventory.roots.some((root) => terminalPlacementKey(root.runtime) === terminalPlacementKey(runtime))
      // tmux answers for the pane id, whichever server holds it.
      const validate = vi.fn(async (runtime: TerminalRuntimeRef) => listed(runtime)
        ? { state: 'alive' as const } : { state: 'gone' as const, reason: 'no such pane' })
      // Kept at its first look.
      const onRemoved = vi.fn().mockResolvedValueOnce('soon'), onObserved = vi.fn(), onDiscovered = vi.fn(), onTerminalAvailability = vi.fn(), onTitles = vi.fn()
      const reconciler = new TerminalAgentReconciler({
        current: () => rows, backends: [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend], backendOrder: ['tmux'],
        onDiscovered, onObserved, onDormant: vi.fn(), onRemoved, onTerminalAvailability, onTitles,
        probe: async () => ({ ...probe([{ instanceId: 'tmux:default', result: inventory }], found), ambiguousPlacements: ambiguous }),
      })
      await reconciler.trigger()
      await reconciler.trigger()
      expect(onRemoved).toHaveBeenCalledExactlyOnceWith(kept, 'terminal server gone')
      // A new server hands the pane id out again, before the second look.
      inventory = { state: 'available', roots: [{ runtime: pane, rootPid: 9, cwd: '/elsewhere', title: 'Someone else' }], server: '5151' }
      if (holding === 'an owner no scan can tell') ambiguous.add(key)
      else found = [stranger]
      await reconciler.trigger()
      await reconciler.trigger()
      expect(onRemoved.mock.calls).toEqual([[kept, 'terminal server gone'], [kept, 'terminal server gone']])
      expect(onObserved).not.toHaveBeenCalled()
      expect(onDiscovered).not.toHaveBeenCalled()
      expect(onTerminalAvailability.mock.calls.filter(([, available]) => available)).toEqual([])
      expect(onTitles.mock.calls.some(([titles]) => (titles as ReadonlyMap<string, PaneTitle>).has(terminalRouteKey(pane)))).toBe(false)
      // Decided: the row is gone, and the pane is the new server's, found as any.
      rows.splice(0)
      await reconciler.trigger()
      if (holding !== 'an owner no scan can tell') expect(onDiscovered).toHaveBeenCalledExactlyOnceWith(stranger)
      expect(onTitles.mock.lastCall![0]).toEqual(new Map([[terminalRouteKey(pane), { title: 'Someone else', server: '5151' }]]))
    })

    /** A reconciler over [rows], their server ended; [newServer] starts one that holds [pane] with [engines] in it. */
    function serverEnded(rows: RegisteredSession[], answer?: 'soon') {
      let inventory: TerminalInventoryResult = { state: 'available', roots: [], serverGone: true }
      let found: DiscoveredTerminalAgent[] = []
      // tmux answers for the pane id, whichever server holds it.
      const validate = vi.fn(async (runtime: TerminalRuntimeRef) => inventory.state === 'available'
        && inventory.roots.some((root) => terminalPlacementKey(root.runtime) === terminalPlacementKey(runtime))
        ? { state: 'alive' as const } : { state: 'gone' as const, reason: 'no such pane' })
      const onRemoved = vi.fn(async () => answer), onObserved = vi.fn(), onDiscovered = vi.fn()
      const reconciler = new TerminalAgentReconciler({
        current: () => rows, backends: [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend], backendOrder: ['tmux'],
        onDiscovered, onObserved, onDormant: vi.fn(), onRemoved,
        probe: async () => probe([{ instanceId: 'tmux:default', result: inventory }], found),
      })
      const newServer = (pane: TerminalRuntimeRef, engines: DiscoveredTerminalAgent[]) => {
        inventory = { state: 'available', roots: [{ runtime: pane, rootPid: 9, cwd: '/work' }], server: '5151' }
        found = engines
      }
      return { reconciler, onRemoved, onObserved, onDiscovered, newServer }
    }

    /**
     * Only a pane the core kept its agent for a second look in is known to have ended with its server (#5708). A held
     * launch, or a row whose restore did not run, waits on its old pane id with nothing asked of it, and the held passes
     * open it a pane on the new server, which may get that id. An agent kept, then started again, may get it too. Either
     * runs a process of its own there: found running in its own pane, never offered as gone with its server.
     */
    it.each([
      ['a held launch', undefined],
      ['an agent kept for a second look', 'soon'],
    ] as const)('finds an agent started again in a pane of its old id running there: %s', async (_, answer) => {
      const pane = panes[0]!
      const rows: RegisteredSession[] = [{ ...session([pane]), sessionId: 'conversation', active: false,
        ...(answer ? {} : { launch: { state: 'held', service: 'native', detail: 'waiting' } }) }]
      const run = serverEnded(rows, answer)
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledExactlyOnceWith(rows[0], 'terminal server gone')
      const started = { ...identity, pid: 500 }
      rows[0] = { ...rows[0]!, active: true, launch: { state: 'ready' }, processIdentity: started }
      run.newServer(pane, [{ ...observed([pane]), processIdentity: started }])
      for (let pass = 0; pass < 4; pass++) await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledOnce()
      expect(run.onObserved).toHaveBeenCalledWith(expect.objectContaining({ processIdentity: started }), rows[0])
    })

    // A held launch waits on its old pane id for as long as it is held, days if need be: a pane the new server numbers so
    // is another engine's meanwhile, found as any.
    it('finds another engine in a pane a new server numbers as a held launch\'s', async () => {
      const pane = panes[0]!
      const rows: RegisteredSession[] = [{ ...session([pane]), sessionId: 'conversation', active: false,
        launch: { state: 'held', service: 'native', detail: 'waiting' } }]
      const run = serverEnded(rows)
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledExactlyOnceWith(rows[0], 'terminal server gone')
      const stranger: DiscoveredTerminalAgent = { ...observed([pane]), processIdentity: { ...identity, pid: 77 } }
      run.newServer(pane, [stranger])
      await run.reconciler.trigger()
      expect(run.onDiscovered).toHaveBeenCalledExactlyOnceWith(stranger)
    })

    /**
     * Close, Restart and a model switch act on an agent's pane by its id, which a new server hands out again, and ask
     * this first (#5708): only an agent the core kept for a second look, and only while it has the process it had then.
     */
    it.each([
      ['kept for a second look', 'soon', false, true],
      ['not kept', undefined, false, false],
      ['kept, then running another process', 'soon', true, false],
    ] as const)('says an agent\'s pane ended with its server only while the core keeps it: %s', async (_, answer, startedAgain, ended) => {
      const rows: RegisteredSession[] = [{ ...session([panes[0]!]), sessionId: 'conversation' }]
      const run = serverEnded(rows, answer)
      await run.reconciler.trigger()
      expect(run.reconciler.endedWithServer(rows[0]!)).toBe(false)
      await run.reconciler.trigger()
      expect(run.onRemoved).toHaveBeenCalledOnce()
      if (startedAgain) rows[0] = { ...rows[0]!, processIdentity: { ...identity, pid: 500 } }
      expect(run.reconciler.endedWithServer(rows[0]!)).toBe(ended)
    })

    /** [setup], both agents waiting for the engine a restart started on server 7:100 (`awaitsEngine`), no pass made yet. */
    function waiting() {
      const run = setup()
      for (const row of run.agents) Object.assign(row, { processIdentity: null, awaitsEngine: '7:100' })
      const silent: TerminalInventoryResult = { state: 'available', roots: [], serverGone: true }
      const answers = (server?: string): TerminalInventoryResult => ({ state: 'available', roots: roots(panes), ...(server ? { server } : {}) })
      const pass = async (said: TerminalInventoryResult, times = 1) => { run.inventory(said); for (let n = 0; n < times; n++) await run.reconciler.trigger() }
      return { ...run, pass, silent, answers, ended: () => run.agents.map((row) => run.reconciler.endedWithServer(row)) }
    }

    // tmux says "no server" whenever its socket refuses once, and the same server is back at the next pass (#6146).
    it.each(['no server', 'no word of which'] as const)('ends no wait on a pass that hears of no other server: %s', async (heard) => {
      const run = waiting()
      await run.pass(run.answers('7:100'))
      await run.pass(heard === 'no server' ? run.silent : run.answers())
      expect(run.ended()).toEqual([false, false])
      await run.pass(run.answers('7:100'), 4)
      expect(run.ended()).toEqual([false, false])
      expect(run.onRemoved).not.toHaveBeenCalled()
    })

    it('ends a wait whose server is really gone, by the same two confirmed scans', async () => {
      const run = waiting()
      await run.pass(run.answers('7:100'))
      await run.pass(run.silent)
      expect(run.onRemoved).not.toHaveBeenCalled()
      await run.pass(run.silent)
      expect(run.onRemoved.mock.calls).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    it.each(['no server', 'no word of which'] as const)('keeps a wait ended once another server has answered, whatever the next pass hears: %s', async (heard) => {
      const run = waiting()
      await run.pass(run.answers('8:200'))
      expect(run.ended()).toEqual([true, true])
      await run.pass(heard === 'no server' ? run.silent : run.answers())
      expect(run.ended()).toEqual([true, true])
      expect(run.onRemoved.mock.calls).toEqual(run.agents.map((agent) => [agent, 'terminal server gone']))
    })

    it('takes an agent opened again on the new server, under its old pane id, for no wait that ended', async () => {
      const run = waiting()
      const { awaitsEngine: _ended, ...again } = run.agents[0]!
      await run.pass(run.answers('8:200'), 2)
      expect(run.onRemoved).toHaveBeenCalledTimes(2)
      // Both retired, one opened again before the next pass.
      run.agents.splice(0, 2, { ...again, launch: { state: 'starting' } })
      // At once: a Stop before the next pass closes its pane.
      expect(run.ended()).toEqual([false])
      await run.pass(run.answers('8:200'), 3)
      expect(run.ended()).toEqual([false])
      expect(run.onRemoved).toHaveBeenCalledTimes(2)
    })

    it('counts a server that is back with the pane as no miss', async () => {
      const run = setup()
      run.inventory({ state: 'available', roots: [], serverGone: true })
      await run.reconciler.trigger()
      run.inventory({ state: 'available', roots: roots(panes) })
      await run.reconciler.trigger()
      // The pane was there: what the server said before counts for nothing, here or later.
      run.inventory({ state: 'available', roots: roots([panes[1]]) })
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onRemoved.mock.calls).toEqual([[run.agents[0], 'terminal runtime absent after 2 confirmed scans']])
    })
  })

  it('keeps a pane advertised but marks its missing engine dormant after two scans', async () => {
    const current = session([tmux])
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const validate = vi.fn(async () => ({ state: 'alive' as const }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })

    await reconciler.trigger()
    await reconciler.trigger()
    await reconciler.trigger()

    expect(validate).toHaveBeenCalledTimes(3)
    expect(onDormant).toHaveBeenCalledTimes(1)
    expect(onDormant).toHaveBeenCalledWith(current, 'engine process absent after 2 confirmed scans')
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('does not count a scan that began before the engine was identified against that engine', async () => {
    // The race four agents created at once hit (e2e/soak.e2e.ts): the first scan finds the pane still
    // running its launcher; the new-pane watcher identifies the engine while the second scan's probe
    // runs, and that probe, taken before the engine existed, used to count its second miss.
    const current: RegisteredSession = { ...session([tmux]), processIdentity: null, launch: { state: 'starting' } }
    const pane = { runtime: tmux, rootPid: 1, cwd: '/work' }
    let whileProbing: (() => void) | null = null
    const onDormant = vi.fn()
    const onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved, onDormant, onRemoved: vi.fn(),
      probe: async () => {
        whileProbing?.()
        whileProbing = null
        return probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [pane] } }])
      },
    })
    await reconciler.trigger()
    whileProbing = () => { current.processIdentity = identity; current.launch = { state: 'ready' } }
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    // A probe that began after the engine was identified does speak for it, from a count of one.
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onDormant).toHaveBeenCalledWith(current, 'engine process absent after 2 confirmed scans')
    expect(onObserved).not.toHaveBeenCalled()
  })

  it('counts misses against one engine: an engine identified since starts again', async () => {
    const current = session([tmux])
    const pane = { runtime: tmux, rootPid: 1, cwd: '/work' }
    const onDormant = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved: vi.fn(),
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [pane] } }]),
    })
    await reconciler.trigger()
    current.processIdentity = { ...identity, pid: 43 }
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onDormant).toHaveBeenCalledTimes(1)
  })

  it('does not judge an agent created, or a pane given to one, while the probe ran', async () => {
    const agents: RegisteredSession[] = []
    const moved: TerminalRuntimeRef = { backend: 'tmux', paneId: '%2' }
    let whileProbing: (() => void) | null = null
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'no such pane' }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => agents, backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => {
        whileProbing?.()
        whileProbing = null
        return probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }])
      },
    })
    // Created mid-probe: the inventory was taken before its pane existed.
    whileProbing = () => { agents.push(session([tmux])) }
    await reconciler.trigger()
    // Given a new pane mid-probe: the same.
    whileProbing = () => {
      agents[0].runtimes = [moved]
      agents[0].primaryRuntimeKey = terminalRouteKey(moved)
    }
    await reconciler.trigger()
    expect(onRemoved).not.toHaveBeenCalled()
    expect(onDormant).not.toHaveBeenCalled()
    // Probes that began after both judge the pane as they find it: gone, twice.
    await reconciler.trigger()
    expect(onRemoved).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onRemoved).toHaveBeenCalledWith(agents[0], 'terminal runtime absent after 2 confirmed scans')
  })

  it('does not open an agent for a route that was held and released while the probe ran', async () => {
    // A stop retiring a starting agent's pane holds its route and lets it go; a probe taken before it
    // still saw the engine there, and opened a second agent for a pane that no longer existed.
    const onDiscovered = vi.fn()
    const onReconciled = vi.fn()
    const route = terminalRouteKey(tmux)
    let whileProbing: (() => void) | null = null
    const reconciler = new TerminalAgentReconciler({
      current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered, onReconciled, onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => {
        whileProbing?.()
        whileProbing = null
        return probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }], [observed([tmux])])
      },
    })
    whileProbing = () => { reconciler.holdRoute(route); reconciler.releaseRoute(route) }
    await reconciler.trigger()
    expect(onDiscovered).not.toHaveBeenCalled()
    expect(onReconciled).toHaveBeenLastCalledWith([])
    // Releasing a route nobody held changes nothing, and a probe that began afterwards speaks for it.
    reconciler.releaseRoute(route)
    await reconciler.trigger()
    expect(onDiscovered).toHaveBeenCalledTimes(1)
    expect(onReconciled).toHaveBeenLastCalledWith([observed([tmux])])
  })

  it('does not count a miss for an agent whose route changed hands while the probe ran', async () => {
    const current = session([tmux])
    const pane = { runtime: tmux, rootPid: 1, cwd: '/work' }
    const route = terminalRouteKey(tmux)
    let whileProbing: (() => void) | null = null
    const onDormant = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved: vi.fn(),
      probe: async () => {
        whileProbing?.()
        whileProbing = null
        return probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [pane] } }])
      },
    })
    await reconciler.trigger()
    whileProbing = () => { reconciler.holdRoute(route); reconciler.releaseRoute(route) }
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onDormant).toHaveBeenCalledTimes(1)
  })

  it('keeps an agent active when pane-specific validation is inconclusive', async () => {
    const current = session([tmux])
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const validate = vi.fn(async () => ({ state: 'unknown' as const, reason: 'process table timed out' }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })

    await reconciler.trigger()
    await reconciler.trigger()

    expect(onDormant).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()
  })

})

describe('restart route hold', () => {
  it('skips dormant-detection for a held route while a restart is in progress', async () => {
    const current = session([tmux])
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    // Same shape as "keeps a pane advertised but marks its missing engine dormant after two scans"
    // above: the pane's terminal placement validates alive, but no engine process is ever observed —
    // ordinarily that drives the agent dormant after MISS_LIMIT scans.
    const validate = vi.fn(async () => ({ state: 'alive' as const }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })
    reconciler.holdRoute(terminalRouteKey(tmux))

    await reconciler.trigger()
    await reconciler.trigger()
    await reconciler.trigger()

    expect(onDormant).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
  })

  it('does not open the replacement process as a new agent while its route is held', async () => {
    const current = session([tmux])
    const replacement = {
      ...observed([tmux]),
      processIdentity: { pid: 99, executable: 'claude', startMarker: 'Sat Aug 15 10:05:00 2026' },
    }
    const onDiscovered = vi.fn()
    const onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe(
        [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        [replacement],
      ),
    })
    reconciler.holdRoute(terminalRouteKey(tmux))

    await reconciler.trigger()

    expect(onDiscovered).not.toHaveBeenCalled()
    // The pre-existing agent isn't rebound through ordinary observation either — the restart handler
    // owns that via `registry.updateProcessIdentity` once it confirms the new process itself.
    expect(onObserved).not.toHaveBeenCalled()
  })

  it.each([30_000, null])('resumes normal reconciliation only when the current %s hold is released', async timeout => {
    const current = session([tmux])
    const onDormant = vi.fn()
    const validate = vi.fn(async () => ({ state: 'alive' as const }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved: vi.fn(),
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })
    const routeKey = terminalRouteKey(tmux)
    const releaseOld = reconciler.holdRoute(routeKey, timeout)
    const releaseCurrent = reconciler.holdRoute(routeKey, timeout)
    releaseOld()
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()

    releaseCurrent()
    await reconciler.trigger()
    await reconciler.trigger()

    expect(onDormant).toHaveBeenCalledTimes(1)
  })
})

describe('a row matched by its route, before or without its process', () => {
  it('keeps a sessionless agent when the engine replaces its process inside the same pane', async () => {
    const existing = session([tmux])
    const replacement = {
      ...observed([tmux]),
      processIdentity: { pid: 84, executable: 'claude', startMarker: 'Sat Aug 15 10:00:02 2026' },
    }
    let current = existing
    const onObserved = vi.fn(async (candidate: DiscoveredTerminalAgent) => {
      current = { ...current, processIdentity: candidate.processIdentity }
    })
    const onDiscovered = vi.fn()
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved,
      probe: async () => probe(
        [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        [replacement],
      ),
    })

    await reconciler.trigger()

    expect(onObserved).toHaveBeenCalledWith(replacement, existing)
    expect(current.agentId).toBe(existing.agentId)
    expect(current.processIdentity).toEqual(replacement.processIdentity)
    expect(onDiscovered).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('validates an unbound route by its live engine rather than its provisional process id', async () => {
    const current = session([tmux])
    const validate = vi.fn(async () => ({ state: 'alive' as const }))
    const backend = { instanceId: 'tmux:default', validate } as unknown as TerminalBackend
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [backend], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })

    await reconciler.trigger()

    expect(validate).toHaveBeenCalledWith(tmux, { engine: 'claude', processIdentity: undefined })
  })

  it('sees a resumed row that has its conversation but not yet its process', async () => {
    // `resumePendingAgent` keeps the archived sessionId and clears processIdentity, so this row can
    // only be matched by its route. It used to be skipped for having an id at all — leaving the one
    // row that is waiting to be confirmed invisible to every scan, and its launch state stuck.
    const current = {
      ...session([tmux]),
      sessionId: 'archived-conversation',
      processIdentity: null,
      resumeOnly: true as const,
      active: false,
      launch: { state: 'failed' as const, error: 'RESUME_UNCONFIRMED', detail: 'not confirmed' },
    }
    const onObserved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe(
        [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        [observed([tmux])],
      ),
    })

    await reconciler.trigger()

    expect(onObserved).toHaveBeenCalledOnce()
    expect(onObserved.mock.calls[0][1]).toBe(current)
  })

  it('leaves a bound row with its own process to process identity alone', async () => {
    // Both an id and a process: the stricter rule still holds, so another engine in the same pane
    // cannot inherit this row's transcript through the route.
    const current = { ...session([tmux]), sessionId: 'bound-conversation' }
    const onObserved = vi.fn()
    const intruder: DiscoveredTerminalAgent = {
      ...observed([tmux]),
      processIdentity: { pid: 999, executable: 'claude', startMarker: 'Tue Sep 24 09:00:00 2026' },
    }
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe(
        [{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }],
        [intruder],
      ),
    })

    await reconciler.trigger()

    expect(onObserved).not.toHaveBeenCalled()
  })

})

/**
 * A pass every 5 s cost the core most of its idle CPU at 128 harnesses (#5674). With no activity a pass comes at the
 * backstop (`TERMINAL_RECONCILE_INTERVAL_MS`, 30 s by default); activity, and a pass that leaves something to confirm,
 * bring one within 5 s.
 */
describe('the schedule', () => {
  const BACKSTOP = 30_000
  const live = (roots: Array<{ runtime: TerminalRuntimeRef; rootPid: number; cwd: string }> = []) =>
    probe([{ instanceId: 'tmux:default', result: { state: 'available', roots } }])
  type Deps = ConstructorParameters<typeof TerminalAgentReconciler>[0]
  function schedule(overrides: Partial<Deps> = {}) {
    const scan = vi.fn(async (_hints: ReadonlyMap<string, unknown>) => live())
    const reconciler = new TerminalAgentReconciler({
      current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: scan, ...overrides,
    })
    return { reconciler, scan }
  }
  let stops: Array<() => void> = []
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  async function started<Run extends { reconciler: TerminalAgentReconciler }>(run: Run): Promise<Run> {
    stops.push(() => run.reconciler.stop())
    await run.reconciler.start(BACKSTOP)
    return run
  }

  it('with no activity, the next pass comes at the backstop, not at 5 s', async () => {
    const { scan } = await started(schedule())
    expect(scan).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(BACKSTOP - 1)
    expect(scan).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(BACKSTOP)
    expect(scan).toHaveBeenCalledTimes(3)
  })

  it('activity brings a pass within 5 s, and more activity in that period no second one', async () => {
    const { reconciler, scan } = await started(schedule())
    reconciler.activity()
    await vi.advanceTimersByTimeAsync(1_000)
    reconciler.activity()
    await vi.advanceTimersByTimeAsync(3_900)
    reconciler.activity()
    expect(scan).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(scan).toHaveBeenCalledTimes(2)
    // Activity after that pass is a new period.
    reconciler.activity()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(3)
  })

  it('each pass re-arms the backstop: the next comes a backstop after the last pass, whatever asked for it', async () => {
    const { reconciler, scan } = await started(schedule())
    await vi.advanceTimersByTimeAsync(10_000)
    await reconciler.trigger()
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(BACKSTOP - 1)
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(scan).toHaveBeenCalledTimes(3)
  })

  // A pass that did not look found nothing: the next tries again within 5 s, as discovery did when it ran every 5 s,
  // so `discoveryReady` after a failed opening pass and a failing tmux's recovery keep today's pace.
  it.each<[string, Partial<Deps>]>([
    ['it threw', { probe: vi.fn().mockRejectedValueOnce(new Error('ps timed out')).mockResolvedValue(live()) }],
    ['its probe was given up', { passDeadlineMs: 1_000,
      probe: vi.fn().mockReturnValueOnce(new Promise<TerminalAgentProbe>(() => {})).mockResolvedValue(live()) }],
    ['there was no process table', { probe: vi.fn().mockResolvedValueOnce({ ...live(), processTableAvailable: false }).mockResolvedValue(live()) }],
    ['storage refused its batch', { current: () => [session()], probe: vi.fn(async () => live()),
      transaction: vi.fn(async (apply: () => unknown) => apply())
        .mockRejectedValueOnce(new RegistryPersistenceUnavailable('registry storage has no available space (ENOSPC)')) as Deps['transaction'] }],
  ])('a pass that did not look, because %s, is followed by one within 5 s', async (_why, deps) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = schedule({ passDeadlineMs: 1_000, ...deps })
    stops.push(() => run.reconciler.stop())
    const opening = run.reconciler.start(BACKSTOP)
    await vi.advanceTimersByTimeAsync(1_000)
    await opening
    const probed = deps.probe as ReturnType<typeof vi.fn>
    expect(probed).toHaveBeenCalledTimes(1)
    expect(run.reconciler.passes).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(probed).toHaveBeenCalledTimes(2)
    expect(run.reconciler.passes).toBe(1)
    // That one looked: the next waits for the backstop.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(probed).toHaveBeenCalledTimes(2)
  })

  describe('a first miss is confirmed within 5 s, not at the backstop', () => {
    const pane = { runtime: tmux, rootPid: 1, cwd: '/work' }

    it('an engine gone from its pane is dormant 5 s after the pass that first missed it', async () => {
      const current = session([tmux])
      const onDormant = vi.fn()
      const scan = vi.fn(async () => live([pane]))
      scan.mockResolvedValueOnce(probe(live([pane]).targets, [observed([tmux])]))
      const validate = vi.fn(async () => ({ state: 'alive' as const }))
      await started(schedule({ current: () => [current], probe: scan, onDormant,
        backends: [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend] }))
      await vi.advanceTimersByTimeAsync(BACKSTOP)
      expect(scan).toHaveBeenCalledTimes(2)
      expect(onDormant).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(scan).toHaveBeenCalledTimes(3)
      expect(onDormant).toHaveBeenCalledWith(current, 'engine process absent after 2 confirmed scans')
    })

    it('a pane gone is removed 5 s after the pass that first missed it', async () => {
      const current = session([tmux])
      const onRemoved = vi.fn()
      const scan = vi.fn(async () => live())
      scan.mockResolvedValueOnce(probe(live([pane]).targets, [observed([tmux])]))
      const validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'process exited' }))
      await started(schedule({ current: () => [current], probe: scan, onRemoved,
        backends: [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend] }))
      await vi.advanceTimersByTimeAsync(BACKSTOP)
      expect(onRemoved).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(onRemoved).toHaveBeenCalledWith(current, 'terminal runtime absent after 2 confirmed scans')
    })

    // `onRemoved` keeps the row of a held launch, and of an agent restore never got to (core/agents/discovery.ts): its
    // pane is missed for as long as the row stays. Each time its misses were counted again the first one asked for a pass
    // soon, so two such agents whose panes went one pass apart kept a pass coming every 5 s for good (#5674).
    describe('of an agent `onRemoved` keeps with no pane', () => {
      const row = (n: number): RegisteredSession => ({ ...session([{ backend: 'tmux', paneId: `%${n}` }]), agentId: `agent-${n}`,
        active: false, processIdentity: { ...identity, pid: 40 + n }, launch: { state: 'held', service: 'folder', detail: 'Waiting' } } as RegisteredSession)
      /** Agents whose panes are up but for those in [gone]; `onRemoved` keeps every row. */
      async function kept(...rows: RegisteredSession[]) {
        const gone = new Set<string>()
        const scan = vi.fn(async () => live(rows.flatMap(({ runtimes: [runtime] }) =>
          gone.has((runtime as { paneId: string }).paneId) ? [] : [{ runtime: runtime!, rootPid: 1, cwd: '/work' }])))
        const onRemoved = vi.fn()
        const validate = vi.fn(async () => ({ state: 'gone' as const, reason: 'process exited' }))
        await started(schedule({ current: () => [...rows], probe: scan, onRemoved,
          backends: [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend] }))
        return { rows, gone, scan, onRemoved }
      }

      it('asks for no more passes soon: two whose panes went one pass apart leave the backstop\'s pace', async () => {
        const { rows, gone, scan, onRemoved } = await kept(row(1), row(2))
        gone.add('%1')
        await vi.advanceTimersByTimeAsync(BACKSTOP)
        gone.add('%2')
        await vi.advanceTimersByTimeAsync(10_000)
        // Each missed for the first time, and confirmed within 5 s of it.
        expect(onRemoved.mock.calls.map(([agent]) => agent)).toEqual(rows)
        expect(scan).toHaveBeenCalledTimes(4)
        await vi.advanceTimersByTimeAsync(4 * BACKSTOP)
        expect(scan).toHaveBeenCalledTimes(8)
        // Told of again all the same, as its launch may no longer be held.
        expect(onRemoved.mock.calls.length).toBeGreaterThan(4)
      })

      it('is missed for the first time again once its pane was seen', async () => {
        const { gone, scan, onRemoved } = await kept(row(1))
        gone.add('%1')
        await vi.advanceTimersByTimeAsync(BACKSTOP + 5_000)
        expect(onRemoved).toHaveBeenCalledTimes(1)
        gone.clear()
        await vi.advanceTimersByTimeAsync(BACKSTOP)
        gone.add('%1')
        await vi.advanceTimersByTimeAsync(BACKSTOP)
        expect(scan).toHaveBeenCalledTimes(5)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(onRemoved).toHaveBeenCalledTimes(2)
      })

      it.each(['later', 'by `onRemoved`, as any other agent\'s'])('is forgotten once its row goes %s: one under its id again is missed for the first time', async (goes) => {
        const { rows, gone, onRemoved } = await kept(row(1))
        const [back] = rows
        if (goes !== 'later') onRemoved.mockImplementationOnce(() => { rows.splice(0) })
        gone.add('%1')
        await vi.advanceTimersByTimeAsync(BACKSTOP + 5_000)
        expect(onRemoved).toHaveBeenCalledTimes(1)
        rows.splice(0)
        await vi.advanceTimersByTimeAsync(BACKSTOP)
        rows.push(back!)
        await vi.advanceTimersByTimeAsync(BACKSTOP)
        expect(onRemoved).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(onRemoved).toHaveBeenCalledTimes(2)
      })
    })
  })

  it('a released route brings a pass within 5 s, whether its holder released it or its hold ran out', async () => {
    const { reconciler, scan } = await started(schedule())
    const release = reconciler.holdRoute(terminalRouteKey(tmux), null)
    await vi.advanceTimersByTimeAsync(1_000)
    release()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(2)

    reconciler.holdRoute(terminalRouteKey(tmux), 10_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(3)

    // Releasing a route nobody holds changes nothing.
    reconciler.releaseRoute(terminalRouteKey(tmux))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(scan).toHaveBeenCalledTimes(3)
  })

  it('while busy() answers true, the next pass comes within 5 s', async () => {
    let busy = true
    const { scan } = await started(schedule({ busy: () => busy }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(3)
    busy = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scan).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(scan).toHaveBeenCalledTimes(4)
  })

  it('stop() clears both timers: no pass after it, activity included', async () => {
    const { reconciler, scan } = await started(schedule())
    reconciler.activity()
    reconciler.stop()
    expect(vi.getTimerCount()).toBe(0)
    reconciler.activity()
    await vi.advanceTimersByTimeAsync(BACKSTOP * 2)
    expect(scan).toHaveBeenCalledTimes(1)
  })

  it('a pass in flight at stop() arms nothing when it ends, though it did not look', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let fail!: (error: Error) => void
    const scan = vi.fn(async () => live())
    const { reconciler } = await started(schedule({ probe: scan }))
    scan.mockReturnValueOnce(new Promise<TerminalAgentProbe>((_resolve, reject) => { fail = reject }))
    reconciler.nudge()
    reconciler.stop()
    fail(new Error('ps timed out'))
    await vi.advanceTimersByTimeAsync(BACKSTOP * 2)
    expect(scan).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('logs a failed opening pass by its kind, as its message may quote a path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    class ProbeFailed extends Error {}
    await started(schedule({ probe: async () => { throw new ProbeFailed("ps failed reading '/Users/someone/private'") } }))
    expect(warn).toHaveBeenCalledWith('[discovery] a pass failed, the next one tries again · ProbeFailed')
    expect(warn.mock.calls.flat().join(' ')).not.toContain('/Users/someone')
  })
})

describe('a terminal pane (engine `terminal`)', () => {
  const live = [{ instanceId: 'tmux:default', result: { state: 'available' as const, roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }]
  function terminal(overrides: Partial<RegisteredSession> = {}): RegisteredSession {
    return { ...session([tmux]), engine: 'terminal', terminalHost: true, processIdentity: null, ...overrides }
  }

  it('is never marked dormant for having no engine process — a shell at its prompt is the normal state', async () => {
    const current = terminal()
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe(live),
    })
    for (let i = 0; i < 4; i++) await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('owns an engine process that appears in its pane: observed for THIS row, never discovered as a new agent', async () => {
    const current = terminal()
    const onDiscovered = vi.fn()
    const onObserved = vi.fn()
    const claude = observed([tmux])
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved, onDormant: vi.fn(), onRemoved: vi.fn(),
      probe: async () => probe(live, [claude]),
    })
    await reconciler.trigger()
    expect(onDiscovered).not.toHaveBeenCalled()
    expect(onObserved).toHaveBeenCalledTimes(1)
    expect(onObserved.mock.calls[0][1]).toBe(current)
    expect(onObserved.mock.calls[0][0]).toMatchObject({ engine: 'claude', processIdentity: identity })
  })

  it('reports the adopted engine dormant when it exits and the pane lives on (the handler turns it back into a terminal)', async () => {
    const current = terminal({ engine: 'claude', processIdentity: identity })
    const onDormant = vi.fn()
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved,
      probe: async () => probe(live),
    })
    await reconciler.trigger()
    expect(onDormant).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onDormant).toHaveBeenCalledWith(current, 'engine process absent after 2 confirmed scans')
    expect(onRemoved).not.toHaveBeenCalled()
  })

  it('is removed like any agent once its pane is gone — the shell exited', async () => {
    const current = terminal()
    const onRemoved = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [current], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved,
      probe: async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [] } }]),
    })
    await reconciler.trigger()
    expect(onRemoved).not.toHaveBeenCalled()
    await reconciler.trigger()
    expect(onRemoved).toHaveBeenCalledWith(current, 'terminal runtime absent after 2 confirmed scans')
  })
})

describe('a pass with a deadline', () => {
  const available = (roots: Array<{ runtime: TerminalRuntimeRef; rootPid: number; cwd: string }> = []) =>
    [{ instanceId: 'tmux:default', result: { state: 'available' as const, roots } }]

  it('gives up a probe that has not answered by the deadline, applies nothing, and probes again on the next pass', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onRemoved = vi.fn()
    const onDormant = vi.fn()
    let answer: TerminalAgentProbe | null = null
    const probed = vi.fn(() => answer ? Promise.resolve(answer) : new Promise<TerminalAgentProbe>(() => {}))
    const reconciler = new TerminalAgentReconciler({
      current: () => [session()], backends: [], backendOrder: ['tmux'],
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant, onRemoved, probe: probed, passDeadlineMs: 50,
    })
    // Before, this never returned: not to a hook waiting to bind, nor to anything after it. It says the
    // pass was not done, so the hook knows to wait for its agent another way.
    await expect(reconciler.triggerHint(tmux, 'claude')).resolves.toBe(false)
    expect(warn).toHaveBeenCalledWith('[discovery] the terminal probe has not answered in 50 ms; this pass is given up, every agent kept as it is')
    expect(onRemoved).not.toHaveBeenCalled()
    expect(onDormant).not.toHaveBeenCalled()
    answer = probe(available())
    await expect(reconciler.trigger()).resolves.toBe(true)
    expect(probed).toHaveBeenCalledTimes(2)
    // The hint the given-up pass did not use is still there for the one that answered.
    expect(probed.mock.calls[1]).toEqual([new Map([[terminalRouteKey(tmux), 'claude']])])
    warn.mockRestore()
  })

  it('lets whoever waits for a pass go on when its apply does not finish, and keeps passes one at a time', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let release!: () => void
    const stuck = new Promise<void>((resolve) => { release = resolve })
    const onDiscovered = vi.fn(() => stuck)
    const probed = vi.fn(async () => probe(available([{ runtime: tmux, rootPid: 1, cwd: '/work' }]), [observed([tmux])]))
    const reconciler = new TerminalAgentReconciler({
      current: () => [], backends: [], backendOrder: ['tmux'],
      onDiscovered, onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(), probe: probed, passDeadlineMs: 50,
    })
    await reconciler.trigger()
    expect(onDiscovered).toHaveBeenCalledTimes(1)
    await reconciler.triggerHint(tmux, 'claude')
    expect(warn.mock.calls).toEqual([['[discovery] a pass has run for 50 ms; whoever waits for it goes on without it']])
    // No second pass beside the stuck one; the one asked for runs once it is done.
    expect(probed).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(probed).toHaveBeenCalledTimes(2))
    warn.mockRestore()
  })
})

describe('the passes count', () => {
  const reconciler = (probed: () => Promise<TerminalAgentProbe>, passDeadlineMs?: number) => new TerminalAgentReconciler({
    current: () => [], backends: [], backendOrder: ['tmux'],
    onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(), probe: probed, passDeadlineMs,
  })

  it('counts each completed pass once', async () => {
    const probed = vi.fn(async () => probe([]))
    const run = reconciler(probed)
    // The second and third ask while the first runs: they share the one pass that follows it.
    await Promise.all([run.trigger(), run.trigger(), run.trigger()])
    expect(probed).toHaveBeenCalledTimes(2)
    expect(run.passes).toBe(2)
    await run.trigger()
    expect(run.passes).toBe(3)
  })

  it('does not count a pass that gave up on its probe', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      const run = reconciler(() => new Promise<TerminalAgentProbe>(() => {}), 10)
      const asked = run.trigger()
      await vi.advanceTimersByTimeAsync(10)
      await expect(asked).resolves.toBe(false)
      expect(run.passes).toBe(0)
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  // It looked at no agent: a check that something did not happen would read it as a look.
  it('does not count a pass that saw no process table', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const run = reconciler(async () => ({ ...probe([]), processTableAvailable: false }))
      await expect(run.trigger()).resolves.toBe(true)
      expect(run.passes).toBe(0)
    } finally {
      warn.mockRestore()
    }
  })

  it('does not count a pass that throws', async () => {
    const run = reconciler(async () => { throw new Error('ps timed out') })
    await expect(run.trigger()).rejects.toThrow('ps timed out')
    expect(run.passes).toBe(0)
  })
})

describe('a pass whose observations cannot be saved', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const live = (): TerminalAgentProbe => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: tmux, rootPid: 1, cwd: '/work' }] } }])
  /** `save` is what each batch's durable save answers, in turn; the last entry repeats. */
  function outage(save: Array<Error | null>) {
    let batch = 0
    const onProbeStatus = vi.fn(), onTerminalAvailability = vi.fn()
    const reconciler = new TerminalAgentReconciler({
      current: () => [session()], backends: [], backendOrder: ['tmux'], probe: async () => live(),
      onDiscovered: vi.fn(), onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn(), onTerminalAvailability, onProbeStatus,
      transaction: async (apply) => {
        const result = await apply()
        const failure = save[Math.min(batch++, save.length - 1)]
        if (failure) throw failure
        return result
      },
    })
    return { reconciler, onProbeStatus, onTerminalAvailability }
  }
  const full = () => new RegistryPersistenceUnavailable('registry storage has no available space (ENOSPC)')
  const said = (warn: { mock: { calls: unknown[][] } }) => warn.mock.calls.filter(([line]) => String(line).startsWith('[discovery] observations not saved'))

  it.each([
    ['the registry', () => full()],
    // What a refused rename leaves behind: the next batch tries the names first (e2e/diskfull.e2e.ts).
    ['the names file', () => new RegistryPersistenceUnavailable('name storage has no available space (ENOSPC)')],
    ['an unconfirmed write', () => new AtomicWriteUnconfirmed(full())],
  ])('finishes and answers the hook that asked for it when %s cannot be saved', async (_what, failure) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = outage([failure()])
    await expect(run.reconciler.triggerHint(tmux, 'claude')).resolves.toBe(true)
    expect(run.onTerminalAvailability).toHaveBeenCalled()
    expect(run.onProbeStatus).toHaveBeenLastCalledWith({ ready: true, error: null })
    expect(said(warn)).toHaveLength(1)
  })

  it('says so once for an outage, and again for the next one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Two batches a pass. Three passes whose second batch is refused, as a pass with nothing of its own to save
    // first is; one pass saved; one more refused.
    const run = outage([null, full(), null, full(), null, full(), null, null, null, full()])
    for (let pass = 0; pass < 3; pass++) await run.reconciler.trigger()
    expect(said(warn)).toEqual([['[discovery] observations not saved, kept for the next pass · RegistryPersistenceUnavailable']])
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(said(warn)).toHaveLength(2)
  })

  // What it saw was not kept: a check that something did not happen would read it as a look (the passes count).
  it('is not counted as a pass that looked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Two batches a pass: the first pass's second is refused, the next pass saves both.
    const run = outage([null, full(), null, null])
    await run.reconciler.trigger()
    expect(run.reconciler.passes).toBe(0)
    await run.reconciler.trigger()
    expect(run.reconciler.passes).toBe(1)
    expect(said(warn)).toHaveLength(1)
  })

  it.each([
    ['an owner that changed', () => new RegistryOwnershipChanged('the registry owner changed while its write was being prepared')],
    ['any other failure', () => new Error('fixture')],
  ])('still fails the pass for %s', async (_what, failure) => {
    const error = failure()
    await expect(outage([error]).reconciler.trigger()).rejects.toBe(error)
  })

  // A pass nobody waits on — the interval, a theme change, a session's end, a stop — dropped that rejection, and
  // the fatal guard logged an unhandled rejection for a rare ownership race (e2e/diskfull.e2e.ts asserts none).
  it.each([
    ['asked for', (reconciler: TerminalAgentReconciler) => reconciler.nudge()],
    ['from start()', (reconciler: TerminalAgentReconciler) => { void reconciler.start(30_000) }],
  ])('logs a failed pass %s by its kind and leaves no rejection unhandled', async (_how, ask) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const run = outage([new RegistryOwnershipChanged('the registry owner changed while its write was being prepared')])
    try {
      ask(run.reconciler)
      const line = '[discovery] a pass failed, the next one tries again · RegistryOwnershipChanged IDENTITY_UNAVAILABLE'
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(line))
      // An unhandled rejection is reported after the microtasks of the turn that dropped it.
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      run.reconciler.stop()
      process.off('unhandledRejection', unhandled)
    }
  })
})

// At 128 harnesses a pass every 5 s wrote every row it saw, though nothing had changed: the writes and their row
// fingerprints were the most of the apply's 217 ms a minute (#5674). A pass now applies an observation only when it
// differs from the one last applied to that agent, or the row no longer records it, or the row has something due
// (`onUnchanged`, core/agents/discovery.ts).
describe('a pass applies only what changed', () => {
  type Deps = ConstructorParameters<typeof TerminalAgentReconciler>[0]
  const pane = (n: number): TerminalRuntimeRef => ({ backend: 'tmux', paneId: `%${n}` })
  const roots = (count: number) => Array.from({ length: count }, (_, n) => ({ runtime: pane(n), rootPid: 1000 + n, cwd: '/work' }))
  /** [count] agents, each in its own pane. The fake `onObserved` records what it saw on the row, as discovery's writes do,
   *  so after a pass that applied, the row agrees with the observation. */
  function fleet(count: number, over: Partial<Deps> = {}) {
    const rows = Array.from({ length: count }, (_, n): RegisteredSession => ({ ...session([pane(n)]),
      agentId: `agent-${n}`, sessionId: `session-${n}`, processIdentity: { ...identity, pid: 1000 + n } }))
    const seen = rows.map((row, n): DiscoveredTerminalAgent => ({ ...observed([pane(n)]), processIdentity: row.processIdentity! }))
    let inventory = roots(count)
    const scan = vi.fn(async () => probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: inventory } }], [...seen]))
    const onObserved = vi.fn(async (agent: DiscoveredTerminalAgent, row: RegisteredSession): Promise<'soon' | void> => {
      row.processIdentity = agent.processIdentity
      row.runtimes = agent.runtimes
      row.primaryRuntimeKey = agent.primaryRuntimeKey
      row.active = true
    })
    const onUnchanged = vi.fn((_agent: DiscoveredTerminalAgent, _row: RegisteredSession) => true)
    const reconciler = new TerminalAgentReconciler({
      current: () => rows, backends: [], backendOrder: ['tmux'], probe: scan,
      onDiscovered: vi.fn(), onObserved, onUnchanged, onDormant: vi.fn(), onRemoved: vi.fn(), ...over,
    } as Deps)
    return { rows, seen, scan, onObserved, onUnchanged, reconciler, inventory: (next: typeof inventory) => { inventory = next } }
  }
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('a second pass over 128 unchanged agents calls onObserved 0 times (today 128)', async () => {
    const run = fleet(128)
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(128)
    expect(run.onUnchanged).not.toHaveBeenCalled()
    run.onObserved.mockClear()
    await run.reconciler.trigger()
    expect(run.onObserved).not.toHaveBeenCalled()
    expect(run.onUnchanged).toHaveBeenCalledTimes(128)
    expect(run.onUnchanged).toHaveBeenCalledWith(expect.objectContaining({ processIdentity: run.rows[5]!.processIdentity }), run.rows[5])
  })

  // An agent whose row has no session yet is matched by its pane, so its process may change under it (a launcher's exec);
  // its pane is the second of two so either may become its primary one.
  describe('an observation that differs in any field is applied', () => {
    function twoPanes() {
      const run = fleet(1)
      run.rows[0]!.sessionId = ''
      run.inventory(roots(3))
      run.seen[0] = { ...run.seen[0]!, runtimes: [pane(0), pane(1)], primaryRuntimeKey: terminalRouteKey(pane(0)) }
      return run
    }
    it.each<[string, (agent: DiscoveredTerminalAgent) => DiscoveredTerminalAgent]>([
      // A process the pane's launcher replaced.
      ['pid', (agent) => ({ ...agent, processIdentity: { ...agent.processIdentity, pid: 7 } })],
      // The same process after a clock step (ProcessIdentity.startTicks).
      ['start marker', (agent) => ({ ...agent, processIdentity: { ...agent.processIdentity, startMarker: 'Sat Aug 15 11:00:00 2026' } })],
      // A process that renamed itself, or one now in full mode.
      ['args', (agent) => ({ ...agent, args: 'claude --dangerously-skip-permissions' })],
      ['cwd', (agent) => ({ ...agent, cwd: '/elsewhere' })],
      // A pane moved, or one more added.
      ['runtimes', (agent) => ({ ...agent, runtimes: [pane(0), pane(1), pane(2)] })],
      ['primaryRuntimeKey', (agent) => ({ ...agent, primaryRuntimeKey: terminalRouteKey(pane(1)) })],
      // A profile home found later.
      ['codexHome', (agent) => ({ ...agent, codexHome: '/codex-home' })],
      ['gateway', (agent) => ({ ...agent, gateway: 'ori' as const })],
    ])('%s', async (_field, change) => {
      const run = twoPanes()
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(1)
      expect(run.onUnchanged).toHaveBeenCalledTimes(1)
      run.seen[0] = change(run.seen[0]!)
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onObserved).toHaveBeenLastCalledWith(run.seen[0], run.rows[0])
      expect(run.onUnchanged).toHaveBeenCalledTimes(1)
      // Applied, it is the one the next pass compares with.
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onUnchanged).toHaveBeenCalledTimes(2)
    })
  })

  it('onUnchanged answering false has onObserved run', async () => {
    const run = fleet(1)
    run.onUnchanged.mockReturnValue(false)
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(run.onUnchanged).toHaveBeenCalledOnce()
    expect(run.onObserved).toHaveBeenCalledTimes(2)
  })

  // Evidence newer than the state (core rule 6): a skip needs the row as it is now to agree, not only the observation.
  it.each<[string, (row: RegisteredSession) => void]>([
    // As a restart that rebound the row leaves it, the same pid and start under another executable.
    ['another processIdentity', (row) => { row.processIdentity = { ...row.processIdentity!, executable: 'claude-2' } }],
    // A row moved to another pane of its own, or that lost one.
    ['another placement', (row) => { row.primaryRuntimeKey = terminalRouteKey(pane(1)) }],
    ['dormant', (row) => { row.active = false }],
    ['launch starting', (row) => { row.launch = { state: 'starting' } }],
  ])('a row that no longer agrees is applied though the observation is the same: %s', async (_how, change) => {
    const run = fleet(1)
    run.rows[0]!.runtimes = [pane(0), pane(1)]
    run.inventory(roots(2))
    run.seen[0] = { ...run.seen[0]!, runtimes: [pane(0), pane(1)] }
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(1)
    change(run.rows[0]!)
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(2)
    expect(run.onUnchanged).toHaveBeenCalledTimes(1)
  })

  it('a pass whose batch storage refused memoizes nothing: the next pass applies again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Two batches a pass; the second pass's apply is refused.
    let batch = 0
    const run = fleet(1, { transaction: async (apply) => {
      const result = await apply()
      if (batch++ === 3) throw new RegistryPersistenceUnavailable('registry storage has no available space (ENOSPC)')
      return result
    } })
    await run.reconciler.trigger()
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(1)
    expect(run.onUnchanged).toHaveBeenCalledTimes(1)
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(2)
    expect(run.onUnchanged).toHaveBeenCalledTimes(1)
  })

  // A settled pass saves nothing of its own, so what a failed write left unsaved is asked for (registry.diskFailure.spec.ts).
  it('asks once a pass for what is unsaved, inside its transaction, and not after its first batch was refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let open = false, refuseNext = false
    const saveUnsaved = vi.fn(() => { expect(open).toBe(true) })
    const run = fleet(2, { saveUnsaved, transaction: async (apply) => {
      open = true
      try { return await apply() } finally {
        open = false
        if (refuseNext) { refuseNext = false; throw new RegistryPersistenceUnavailable('registry storage has no available space (ENOSPC)') }
      }
    } } as Partial<Deps>)
    for (let pass = 1; pass <= 2; pass++) {
      await run.reconciler.trigger()
      expect(saveUnsaved).toHaveBeenCalledTimes(pass)
    }
    refuseNext = true
    await run.reconciler.trigger()
    expect(saveUnsaved).toHaveBeenCalledTimes(2)
    await run.reconciler.trigger()
    expect(saveUnsaved).toHaveBeenCalledTimes(3)
  })

  it('a pass that throws memoizes nothing: the next pass applies again', async () => {
    const run = fleet(2)
    await run.reconciler.trigger()
    run.onUnchanged.mockImplementationOnce(() => { throw new Error('fixture') })
    await expect(run.reconciler.trigger()).rejects.toThrow('fixture')
    run.onObserved.mockClear()
    await run.reconciler.trigger()
    expect(run.onObserved).toHaveBeenCalledTimes(2)
  })

  describe('an agent not observed, held or dormant is forgotten: seen again, it is applied', () => {
    it('not observed for a pass', async () => {
      const run = fleet(1)
      await run.reconciler.trigger()
      const seen = run.seen.splice(0)
      await run.reconciler.trigger()
      run.seen.push(...seen)
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onUnchanged).not.toHaveBeenCalled()
    })

    it('held for a pass', async () => {
      const run = fleet(1)
      await run.reconciler.trigger()
      const release = run.reconciler.holdRoute(terminalRouteKey(pane(0)), null)
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(1)
      release()
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onUnchanged).not.toHaveBeenCalled()
    })

    // Held or released while the probe ran: what it saw is applied, never remembered as applied.
    it('held while the pass ran', async () => {
      const run = fleet(1)
      run.onObserved.mockImplementationOnce(async (agent, row) => {
        Object.assign(row, { processIdentity: agent.processIdentity, runtimes: agent.runtimes, primaryRuntimeKey: agent.primaryRuntimeKey })
        run.reconciler.holdRoute(terminalRouteKey(pane(0)), null)()
      })
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onUnchanged).not.toHaveBeenCalled()
    })

    it('dormant, then woken', async () => {
      const run = fleet(1)
      run.reconciler = new TerminalAgentReconciler({ current: () => run.rows, backends: [], backendOrder: ['tmux'], probe: run.scan,
        onDiscovered: vi.fn(), onObserved: run.onObserved, onUnchanged: run.onUnchanged, onRemoved: vi.fn(),
        onDormant: (row) => { row.active = false } } as Deps)
      await run.reconciler.trigger()
      const seen = run.seen.splice(0)
      await run.reconciler.trigger()
      await run.reconciler.trigger()
      expect(run.rows[0]!.active).toBe(false)
      // Woken by another door (its hook), before the pass sees its engine again.
      run.rows[0]!.active = true
      run.seen.push(...seen)
      await run.reconciler.trigger()
      expect(run.onObserved).toHaveBeenCalledTimes(2)
      expect(run.onUnchanged).not.toHaveBeenCalled()
    })
  })

  it.each(['onObserved', 'onDiscovered'] as const)('%s answering soon brings the next pass within the activity period', async (callback) => {
    vi.useFakeTimers()
    const run = fleet(1)
    // Every pass asks it: a row with something due, or a process no row owns.
    run.onUnchanged.mockReturnValue(false)
    if (callback === 'onDiscovered') run.rows.splice(0)
    const answer = vi.fn(async (): Promise<'soon' | void> => 'soon')
    const reconciler = new TerminalAgentReconciler({ current: () => run.rows, backends: [], backendOrder: ['tmux'], probe: run.scan,
      onDiscovered: vi.fn(), onObserved: run.onObserved, onUnchanged: run.onUnchanged, onDormant: vi.fn(), onRemoved: vi.fn(),
      [callback]: answer } as Deps)
    try {
      await reconciler.start(30_000)
      expect(answer).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(run.scan).toHaveBeenCalledTimes(2)
      // Not soon: the backstop's.
      answer.mockResolvedValue(undefined)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(run.scan).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(run.scan).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(run.scan).toHaveBeenCalledTimes(4)
    } finally { reconciler.stop() }
  })

  // Its process runs in the pane it kept, though no agent was seen there: the pane it lost is taken off by the same
  // callback, whose answer counts as any.
  it('onObserved answering soon for an agent that lost one of its panes brings the next pass within the activity period', async () => {
    vi.useFakeTimers()
    const run = fleet(1)
    const row = run.rows[0]!
    row.runtimes = [pane(0), pane(1)]
    const scan = vi.fn(async () => ({ ...probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: roots(1) } }]),
      paneProcesses: new Map([[terminalPlacementKey(pane(0)), [row.processIdentity!]]]) }))
    const onObserved = vi.fn(async (agent: DiscoveredTerminalAgent, current: RegisteredSession) => {
      current.runtimes = agent.runtimes
      return 'soon' as const
    })
    const reconciler = new TerminalAgentReconciler({ current: () => run.rows, backends: [], backendOrder: ['tmux'], probe: scan,
      onDiscovered: vi.fn(), onObserved, onDormant: vi.fn(), onRemoved: vi.fn() } as Deps)
    try {
      // A miss to confirm, then confirmed: the pane is taken off.
      await reconciler.start(30_000)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(onObserved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runtimes: [pane(0)] }), row)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(scan).toHaveBeenCalledTimes(3)
      // Nothing more to come soon: the backstop's.
      await vi.advanceTimersByTimeAsync(29_999)
      expect(scan).toHaveBeenCalledTimes(3)
    } finally { reconciler.stop() }
  })
})

// A pass reads each pane's title from its own listing (`TerminalRootObservation.title`) and tells which panes' titles are
// worth working out again: a title read every 5 s for every agent cost 64 ms a minute at 128 idle harnesses, most of it a
// copy of the environment per Codex row (#5674).
describe('the titles a pass tells', () => {
  type Deps = ConstructorParameters<typeof TerminalAgentReconciler>[0]
  const pane = (n: number): TerminalRuntimeRef => ({ backend: 'tmux', paneId: `%${n}` })
  const route = (n: number) => terminalRouteKey(pane(n))
  /** Two agents, each in its own pane, and the titles their panes show now: undefined for none, null for a pane the
   *  listing does not have. */
  function titled(over: Partial<Deps> = {}) {
    const rows = [0, 1].map((n): RegisteredSession => ({ ...session([pane(n)]),
      agentId: `agent-${n}`, sessionId: `session-${n}`, processIdentity: { ...identity, pid: 1000 + n } }))
    const titles: Array<string | null | undefined> = ['Fix the login test', 'Write the docs']
    let processTableAvailable = true
    const scan = vi.fn(async () => ({
      ...probe([{ instanceId: 'tmux:default', result: { state: 'available', roots: rows.flatMap((_, n) => titles[n] === null ? [] : [{
        runtime: pane(n), rootPid: 1000 + n, cwd: '/work', ...(titles[n] ? { title: titles[n] } : {}),
      }]) } }], rows.map((row, n) => ({ ...observed([pane(n)]), processIdentity: { ...identity, pid: 1000 + n } }))),
      processTableAvailable,
    }))
    const onTitles = vi.fn((_titles: ReadonlyMap<string, PaneTitle>, _changed: ReadonlySet<string>): void | Promise<void> => {})
    const reconciler = new TerminalAgentReconciler({
      current: () => rows, backends: [], backendOrder: ['tmux'], probe: scan, onDiscovered: vi.fn(), onObserved: vi.fn(),
      onUnchanged: () => true, onDormant: vi.fn(), onRemoved: vi.fn(), onTitles, ...over,
    } as Deps)
    return { rows, titles, scan, onTitles, reconciler, table: (available: boolean) => { processTableAvailable = available } }
  }
  const told = (onTitles: ReturnType<typeof titled>['onTitles']) => {
    const [titles, changed] = onTitles.mock.lastCall!
    return { titles: Object.fromEntries([...titles].map(([one, { title }]) => [one, title])), changed: [...changed].sort() }
  }

  it('a pass where no raw title changed works out no title', async () => {
    const run = titled()
    await run.reconciler.trigger()
    expect(run.onTitles).toHaveBeenCalledOnce()
    expect(told(run.onTitles)).toEqual({ titles: { [route(0)]: 'Fix the login test', [route(1)]: 'Write the docs' }, changed: [route(0), route(1)] })
    await run.reconciler.trigger()
    expect(run.onTitles).toHaveBeenCalledTimes(2)
    expect(told(run.onTitles)).toEqual({ titles: { [route(0)]: 'Fix the login test', [route(1)]: 'Write the docs' }, changed: [] })
  })

  it('a title that changed, or a pane given to another agent or session, is told as changed', async () => {
    const run = titled()
    await run.reconciler.trigger()
    run.titles[0] = 'Fix the logout test'
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([route(0)])
    // A title the engine took off is a change too.
    run.titles[1] = undefined
    await run.reconciler.trigger()
    expect(told(run.onTitles)).toEqual({ titles: { [route(0)]: 'Fix the logout test' }, changed: [route(1)] })
    // `/clear`: another session in the same pane, whose title is still the one before.
    run.titles[1] = 'Write the docs'
    await run.reconciler.trigger()
    run.rows[0]!.sessionId = 'session-2'
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([route(0)])
    // The pane given to another agent.
    run.rows[1]!.agentId = 'agent-2'
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([route(1)])
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([])
  })

  it('names the server that listed each pane, and tells a title again once a pass gives its row the pane there', async () => {
    const run = titled(), listing = run.scan.getMockImplementation()!
    let shared = true
    run.scan.mockImplementation(async () => {
      const seen = await listing()
      return { ...seen, targets: seen.targets.map((target) => ({ ...target, result: { ...target.result, server: '51:9' } as TerminalInventoryResult })) }
    })
    // Two rows name the second pane, which is neither's while their processes cannot be told there.
    const other = { ...run.rows[1]!, agentId: 'agent-0-too', processIdentity: null }
    const rows = () => shared ? [run.rows[0]!, other, run.rows[1]!] : run.rows
    const reconciler = new TerminalAgentReconciler({ current: rows, backends: [], backendOrder: ['tmux'], probe: run.scan, onDiscovered: vi.fn(),
      onObserved: vi.fn(), onUnchanged: () => true, onDormant: vi.fn(), onRemoved: vi.fn(), onTitles: run.onTitles } as Deps)
    await reconciler.trigger()
    expect(run.onTitles.mock.lastCall![0].get(route(1))).toEqual({ title: 'Write the docs', server: '51:9' })
    expect(paneServers.of('agent-1', pane(1))).toBeUndefined()
    shared = false
    await reconciler.trigger()
    expect(paneServers.of('agent-1', pane(1))).toBe('51:9')
    expect(told(run.onTitles).changed).toEqual([route(1)])
    paneServers.keep([])
  })

  it('tells none from a pass that did not look, and the next that looks tells what changed since the last told', async () => {
    const run = titled()
    await run.reconciler.trigger()
    run.titles[0] = 'Fix the logout test'
    run.table(false)
    await run.reconciler.trigger()
    expect(run.onTitles).toHaveBeenCalledOnce()
    run.table(true)
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([route(0)])
  })

  it('a telling that failed is told again: the next pass has the same panes changed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const run = titled()
      run.onTitles.mockRejectedValueOnce(Object.assign(new Error('/Users/someone/.codex/session_index.jsonl'), { code: 'EACCES' }))
      expect(await run.reconciler.trigger()).toBe(true)
      expect(run.reconciler.passes).toBe(1)
      // By its kind alone: the message may quote a path.
      expect(error).toHaveBeenCalledExactlyOnceWith('[terminal-title] sync failed · EACCES')
      await run.reconciler.trigger()
      expect(told(run.onTitles).changed).toEqual([route(0), route(1)])
      await run.reconciler.trigger()
      expect(told(run.onTitles).changed).toEqual([])
    } finally { error.mockRestore() }
  })

  // A pane no agent has yet (a terminal opened a moment ago) is told too, as no one's; a backend that did not answer lists
  // nothing to tell.
  it('tells a pane no agent has, and nothing of a backend that did not answer', async () => {
    const run = titled()
    const other: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'p1', paneId: '%1' }
    let answered = true
    run.scan.mockImplementation(async () => probe([
      { instanceId: 'tmux:default', result: { state: 'available', roots: [{ runtime: pane(5), rootPid: 5, cwd: '/work', title: 'Shell' }] } },
      { instanceId: 'ptyhost:p1', result: answered
        ? { state: 'available', roots: [{ runtime: other, rootPid: 6, cwd: '/work', title: 'Elsewhere' }] }
        : { state: 'unavailable', reason: 'closed' } },
    ]))
    await run.reconciler.trigger()
    expect(told(run.onTitles)).toEqual({ titles: { [route(5)]: 'Shell', [terminalRouteKey(other)]: 'Elsewhere' },
      changed: [route(5), terminalRouteKey(other)].sort() })
    answered = false
    await run.reconciler.trigger()
    expect(told(run.onTitles)).toEqual({ titles: { [route(5)]: 'Shell' }, changed: [] })
  })

  // A Windows guest's own host (lib/windows/guestHostBackend.ts) is routed by the coordinator but never discovered: its
  // panes' titles were read only by the 5 s title timer, which the pass replaced. Each pass reads them as its own are,
  // and a guest pane is never an agent the pass finds.
  it('reads a guest host\'s titles each pass, and finds no agent on it', async () => {
    const guestPane: TerminalRuntimeRef = { backend: 'ptyhost', instance: 'guest-1', paneId: '%7' }
    const guestRoute = terminalRouteKey(guestPane)
    let guestTitle: string | undefined = 'Plan the release'
    let guestAnswer: 'available' | 'unavailable' | 'throws' = 'available'
    const inventory = vi.fn(async () => {
      if (guestAnswer === 'throws') throw new Error('pipe closed')
      return guestAnswer === 'available'
        ? { state: 'available' as const, roots: [{ runtime: guestPane, rootPid: 77, cwd: 'C:\\work', ...(guestTitle ? { title: guestTitle } : {}) }] }
        : { state: 'unavailable' as const, reason: 'closed' }
    })
    const guestHost = { name: 'ptyhost', instanceId: 'ptyhost:guest-1', inventory } as unknown as TerminalBackend
    const onDiscovered = vi.fn()
    // The guest's agent is a row, as guestCreate registers it; the probe lists only the two agents in the daemon's panes.
    const guestRow: RegisteredSession = { ...session([guestPane]), agentId: 'agent-guest', sessionId: 'session-guest' }
    const run = titled({ titleHosts: () => [guestHost], onDiscovered, current: () => [...run.rows, guestRow] })
    await run.reconciler.trigger()
    expect(told(run.onTitles).titles[guestRoute]).toBe('Plan the release')
    expect(told(run.onTitles).changed).toContain(guestRoute)
    guestTitle = 'Ship the release'
    await run.reconciler.trigger()
    expect(told(run.onTitles)).toEqual({
      titles: { [route(0)]: 'Fix the login test', [route(1)]: 'Write the docs', [guestRoute]: 'Ship the release' },
      changed: [guestRoute],
    })
    // Read as a title alone: the pass's probe never lists the guest's host, nor finds an agent on its pane.
    expect(onDiscovered).not.toHaveBeenCalled()
    // A guest host that cannot answer, or throws, tells nothing of its panes and fails no pass.
    guestAnswer = 'unavailable'
    await run.reconciler.trigger()
    expect(told(run.onTitles).titles[guestRoute]).toBeUndefined()
    guestAnswer = 'throws'
    expect(await run.reconciler.trigger()).toBe(true)
    expect(told(run.onTitles).titles[guestRoute]).toBeUndefined()
    guestAnswer = 'available'
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([guestRoute])
  })

  // What a pass tells is kept only for the panes it listed: a pane gone and back (its server restarted, its id reused)
  // is told as changed.
  it('forgets a pane gone from the listing: back, it is told as changed', async () => {
    const run = titled()
    await run.reconciler.trigger()
    run.titles[1] = null
    await run.reconciler.trigger()
    expect(told(run.onTitles)).toEqual({ titles: { [route(0)]: 'Fix the login test' }, changed: [] })
    run.titles[1] = 'Write the docs'
    await run.reconciler.trigger()
    expect(told(run.onTitles).changed).toEqual([route(1)])
  })
})

// A window opens on the server its agent's pane was made on or last seen on (paneServers.ts): what a pass may say of it.
describe('the server a pass saw an agent\'s pane on', () => {
  const root = { runtime: tmux, rootPid: 1, cwd: '/work' }
  const target = (server: string | undefined, listed = true): TerminalAgentProbe['targets'][number] =>
    ({ instanceId: 'tmux:default', result: { state: 'available', roots: listed ? [root] : [], ...(server ? { server } : {}) } })
  function setup(first: TerminalAgentProbe, validate?: TerminalBackend['validate']) {
    paneServers.keep([])
    const rows = [session()], onDiscovered = vi.fn<(agent: DiscoveredTerminalAgent) => Promise<void>>(async () => {})
    let next = first
    const read = vi.fn(async () => next)
    const reconciler = new TerminalAgentReconciler({ current: () => rows, backendOrder: ['tmux'],
      backends: validate ? [{ instanceId: 'tmux:default', validate } as unknown as TerminalBackend] : [],
      probe: read, onDiscovered, onObserved: vi.fn(), onDormant: vi.fn(), onRemoved: vi.fn() })
    return { rows, read, onDiscovered, pass: async (probed?: TerminalAgentProbe) => { if (probed) next = probed; await reconciler.trigger() } }
  }
  const known = (agentId = 'agent-1') => paneServers.of(agentId, tmux)
  /** A listing in which agent-1's own process runs in its pane. */
  const running = (server: string | undefined): TerminalAgentProbe =>
    ({ ...probe([target(server)]), paneProcesses: new Map([[terminalPlacementKey(tmux), [identity]]]) })
  const shell = (agentId: string): RegisteredSession => ({ ...session(), agentId, engine: 'terminal', processIdentity: null })
  afterEach(() => { paneServers.keep([]) })

  it('is kept while the agent keeps the pane, whatever server lists that number next, until its own process runs there, and goes with the row', async () => {
    const run = setup(running('10:1'))
    await run.pass()
    expect(known()).toBe('10:1')
    await run.pass(probe([target('20:2')]))
    expect(known()).toBe('10:1')
    await run.pass(running('20:2'))
    expect(known()).toBe('20:2')
    run.rows.length = 0
    await run.pass()
    expect(known()).toBeUndefined()
  })

  it('is taken for every pane one row names at the first pass, whatever the process list says, and never from a listing that names none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pane = (paneId: string): TerminalRuntimeRef => ({ backend: 'tmux', paneId })
    const rows = [
      session([pane('%1')]),
      { ...session([pane('%2')]), agentId: 'plain', engine: 'terminal' as const, processIdentity: null },
      { ...session([pane('%3')]), agentId: 'trust', processIdentity: null, launch: { state: 'starting' as const } },
      // Its process gone, its screen kept for its words to be read: restore leaves it as it is.
      { ...session([pane('%4')]), agentId: 'failed', active: false, processIdentity: { ...identity, pid: 77 }, launch: { state: 'failed' as const, error: 'X', detail: 'x' } },
    ]
    const listed = (server?: string): TerminalAgentProbe['targets'] => [{ instanceId: 'tmux:default', result: { state: 'available',
      roots: rows.map((row) => ({ runtime: row.runtimes[0]!, rootPid: 1, cwd: '/work' })), ...(server ? { server } : {}) } }]
    const all = () => rows.map((row) => paneServers.of(row.agentId, row.runtimes[0]!))
    const run = setup({ ...probe(listed()), processTableAvailable: false })
    run.rows.splice(0, 1, ...rows)
    await run.pass()
    expect(all()).toEqual([undefined, undefined, undefined, undefined])
    await run.pass({ ...probe(listed('10:1')), processTableAvailable: false })
    expect(all()).toEqual(['10:1', '10:1', '10:1', '10:1'])
    paneServers.keep([])
    // The same by a list that was read, and shows none of their processes.
    await run.pass(probe(listed('10:1')))
    expect(all()).toEqual(['10:1', '10:1', '10:1', '10:1'])
    warn.mockRestore()
  })

  it('is not taken from a listing read before the row had the pane, but where its own process was seen in it', async () => {
    const run = setup(probe([target('10:1')]))
    run.rows.length = 0
    run.read.mockImplementationOnce(async () => { run.rows.push(shell('shell')); return probe([target('10:1')]) })
    await run.pass()
    expect(known('shell')).toBeUndefined()
    await run.pass()
    expect(known('shell')).toBe('10:1')
    paneServers.keep([])
    run.rows.length = 0
    run.read.mockImplementationOnce(async () => { run.rows.push(session()); return running('10:1') })
    await run.pass()
    expect(known()).toBe('10:1')
  })

  it('is not taken for a row that says the number of a pane the daemon made for another', async () => {
    const run = setup(probe([target('10:1')]))
    // What restore leaves: a row it skipped still says %1, which it made on this server for the other. Listed first, too.
    run.rows.splice(0, 1, shell('skipped'), shell('restored'))
    paneServers.made('restored', tmux, '10:1')
    await run.pass()
    await run.pass()
    expect([known('skipped'), known('restored')]).toEqual([undefined, '10:1'])
  })

  // One of them restore skipped, the other is the agent whose pane it made: after another core start, nothing says which.
  it.each(['first', 'last'] as const)('is the agent\'s whose own process runs there, with another row that names the pane listed %s', async (at) => {
    const validate = vi.fn<TerminalBackend['validate']>(async () => ({ state: 'alive' }))
    const run = setup(running('20:2'), validate)
    const stopped = { ...session(), agentId: 'stopped', processIdentity: { ...identity, pid: 77 } }
    run.rows[at === 'first' ? 'unshift' : 'push'](shell('failed'), stopped)
    for (let pass = 0; pass < 2; pass++) await run.pass()
    expect([known('failed'), known('stopped'), known()]).toEqual([undefined, undefined, '20:2'])
    // By the look the pass made for itself: no question of its own.
    expect(validate).not.toHaveBeenCalled()
  })

  it('is neither\'s of two rows with no process there, unless the daemon made the pane for one', async () => {
    const run = setup(probe([target('10:1')]))
    run.rows.splice(0, 1, shell('one'), shell('two'))
    for (let pass = 0; pass < 2; pass++) await run.pass()
    expect([known('one'), known('two')]).toEqual([undefined, undefined])
    paneServers.made('two', tmux, '10:1')
    await run.pass()
    expect([known('one'), known('two')]).toEqual([undefined, '10:1'])
    // One of them gone, the pane is the other's.
    run.rows.pop()
    await run.pass()
    expect(known('one')).toBe('10:1')
  })

  it.each(['first', 'last'] as const)('waits, with two rows on one pane, for a process list that can be read (the agent that runs there listed %s)', async (at) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup({ ...probe([target('10:1')]), processTableAvailable: false })
    run.rows[at === 'first' ? 'push' : 'unshift']({ ...session(), agentId: 'ended', active: false, processIdentity: { ...identity, pid: 77 } })
    for (let pass = 0; pass < 2; pass++) await run.pass()
    expect([known('ended'), known()]).toEqual([undefined, undefined])
    await run.pass(running('10:1'))
    expect([known('ended'), known()]).toEqual([undefined, '10:1'])
    warn.mockRestore()
  })

  it.each(['first', 'last'] as const)('goes to the maker of the pane, which a pass saw before it was told so (the other row listed %s)', async (at) => {
    const run = setup(probe([target('10:1')]))
    const maker = { ...session([{ backend: 'tmux', paneId: '%9' }]), agentId: 'maker', processIdentity: null }
    run.rows.splice(0, 1, ...(at === 'first' ? [shell('skipped'), maker] : [maker, shell('skipped')]))
    await run.pass()
    expect(known('skipped')).toBe('10:1')
    paneServers.made('maker', tmux, '10:1')
    for (let pass = 0; pass < 2; pass++) {
      expect([known('skipped'), known('maker')]).toEqual([undefined, '10:1'])
      await run.pass()
    }
  })

  it.each(['first', 'last'] as const)('goes from a row that had the number alone to the one whose own process runs there (listed %s)', async (at) => {
    const run = setup(probe([target('10:1')]))
    run.rows.splice(0, 1, shell('number'))
    await run.pass()
    expect(known('number')).toBe('10:1')
    run.rows[at === 'first' ? 'unshift' : 'push'](session())
    await run.pass()
    // Its process not seen yet: it stays where it is.
    expect([known('number'), known()]).toEqual(['10:1', undefined])
    await run.pass(running('10:1'))
    expect([known('number'), known()]).toEqual([undefined, '10:1'])
  })

  it('is not a row\'s with no process while another\'s in that pane cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup({ ...probe([target('10:1')]), processTableAvailable: false })
    run.rows.unshift(shell('shell'))
    for (let pass = 0; pass < 2; pass++) await run.pass()
    expect([known('shell'), known()]).toEqual([undefined, undefined])
    warn.mockRestore()
  })

  it('is taken in the pass that finds the engine now in the pane, and for a first screen with no engine yet', async () => {
    const found = { ...identity, pid: 78 }
    const run = setup({ ...running('10:1'), agents: [{ ...observed([tmux]), processIdentity: found }],
      paneProcesses: new Map([[terminalPlacementKey(tmux), [found]]]) })
    run.rows.splice(0, 1, { ...session(), agentId: 'before', sessionId: 'conversation' })
    run.onDiscovered.mockImplementation(async () => { run.rows.splice(0, 1, { ...session(), agentId: 'now', processIdentity: found }) })
    await run.pass()
    expect([known('before'), known('now')]).toEqual([undefined, '10:1'])
    paneServers.keep([])
    run.rows.splice(0, 1, { ...session(), agentId: 'trust', processIdentity: null, launch: { state: 'starting' } })
    await run.pass(probe([target('10:1')]))
    expect(known('trust')).toBe('10:1')
  })

  it('is the shell\'s at the first pass after its engine\'s agent was saved as stopped', async () => {
    const run = setup(running('10:1'))
    await run.pass()
    run.rows.splice(0, 1, shell('shell'))
    await run.pass(probe([target('10:1')]))
    expect([known(), known('shell')]).toEqual([undefined, '10:1'])
  })

  it('is the first row\'s while two name the pane, and the other\'s at the first pass after that', async () => {
    const run = setup(running('10:1'))
    await run.pass()
    run.rows.push(shell('second'))
    await run.pass()
    expect([known(), known('second')]).toEqual(['10:1', undefined])
    run.rows.shift()
    await run.pass()
    expect(known('second')).toBe('10:1')
  })

  it('of a pane this daemon does not list, only while the agent\'s own process runs in it', async () => {
    let runs = false
    const run = setup(probe([target('10:1', false)]), vi.fn<TerminalBackend['validate']>(async (_runtime, expected) =>
      runs || !expected.processIdentity ? { state: 'alive' } : { state: 'gone', reason: 'process changed under tmux pane', replaced: true }))
    await run.pass()
    expect(known()).toBeUndefined()
    runs = true
    await run.pass()
    expect(known()).toBe('10:1')
  })

  it('of a pane this daemon does not list, not while the look at the agent\'s own process fails, which ends no pass', async () => {
    let fails = true
    const run = setup(probe([target('10:1', false)]), vi.fn<TerminalBackend['validate']>(async (_runtime, expected) => {
      if (fails && expected.processIdentity) throw new Error('tmux did not answer')
      return { state: 'alive' }
    }))
    await expect(run.pass()).resolves.toBeUndefined()
    // None on record: a window on this pane is refused.
    expect(known()).toBeUndefined()
    fails = false
    await run.pass()
    expect(known()).toBe('10:1')
  })
})
