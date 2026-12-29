import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paneServers } from '../../lib/paneServers.js'
import { registry, type RegisteredSession } from '../../lib/registry.js'
import type { DiscoveredTerminalAgent } from '../../lib/terminalAgentDiscovery.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import { bypassPermissionActive, permissionModeFromArgv } from '../../lib/processTable.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from '../../config/env.js'
import { removeRegistryAgent } from '../../testing/registryFixtures.js'
import { OPENCLAW_FIRST_TASK, OPENCLAW_STATES } from '../../engines/openclaw/contract.js'
import { createDiscoveryHandlers, type DiscoveryDeps } from './discovery.js'
import { resolvePaneEngineProcess } from '../../lib/paneEngineProcess.js'
vi.mock('../../lib/paneEngineProcess.js', () => ({ resolvePaneEngineProcess: vi.fn() }))
import { checkPidRuntime } from '../../lib/deleteAgentFallback.js'
vi.mock('../../lib/deleteAgentFallback.js', () => ({ checkPidRuntime: vi.fn(async () => ({ state: 'gone', reason: 'fixture' })) }))

// The pane's backend, asked what became of an unconfirmed start's pane.
const paneState = vi.fn<TerminalBackend['paneState']>(async () => 'gone')
const paneBackend = { paneState } as unknown as TerminalBackend

const row = (over: Partial<RegisteredSession> = {}): RegisteredSession =>
  ({ agentId: 'a1', sessionId: 's1', engine: 'claude', active: true,
    runtimes: [{ backend: 'tmux', paneId: '%0' }], primaryRuntimeKey: 'tmux:%0', ...over }) as RegisteredSession
const seen = (over: Partial<DiscoveredTerminalAgent> = {}): DiscoveredTerminalAgent => ({
  engine: 'claude',
  cwd: '/work',
  runtimes: [{ backend: 'tmux', paneId: '%0' }],
  primaryRuntimeKey: 'tmux:%0',
  processIdentity: { pid: 42, startMarker: 'now' },
  args: 'claude',
  ...over,
}) as unknown as DiscoveredTerminalAgent

/** A removal is refused once the core is told to stop (#6415). */
const STOPS = { current: expect.any(Function) as unknown as () => boolean }

function setup(over: Partial<DiscoveryDeps> = {}) {
  const rows = new Map<string, RegisteredSession>()
  const published = <T extends ReturnType<typeof vi.fn>>(mock: T, select: (value: any) => RegisteredSession | null = value => value): T => new Proxy(mock, {
    apply: async (call, receiver, args) => {
      const value = await Reflect.apply(call, receiver, args)
      const entry = select(value)
      if (entry) rows.set(entry.agentId, structuredClone(entry))
      return value
    },
  })
  let restoreDegraded: (agentId: string) => boolean = () => false
  const deps: DiscoveryDeps = {
    registry: {
      byRuntimeEngine: vi.fn(() => undefined),
      byRuntimeTerminal: vi.fn(() => undefined),
      openProcessAgent: published(vi.fn(async () => null), value => value?.entry),
      adoptEngine: published(vi.fn(async (id: string) => rows.get(id) ?? row())),
      reinstateArchived: published(vi.fn(async () => null)),
      confirmLaunch: published(vi.fn(async (id, input) => ({ state: 'confirmed', entry: {
        ...(rows.get(id) ?? row()), ...input, active: true, launch: { state: 'ready' },
      } })), value => value.entry),
      updateRuntimes: vi.fn(),
      updateProcessIdentity: vi.fn(),
      setBypassPermission: vi.fn(),
      setPermissionMode: vi.fn(),
      setCodexHome: vi.fn(),
      setHermesHome: vi.fn(),
      byAgent: vi.fn((agentId: string) => rows.get(agentId)),
      setLaunch: vi.fn(),
      setActive: vi.fn(),
      terminalAvailable: vi.fn(() => false),
      setTerminalAvailable: vi.fn(),
    } as unknown as DiscoveryDeps['registry'],
    attach: vi.fn(),
    taken: vi.fn(),
    forgetSession: vi.fn(),
    announceSession: vi.fn(),
    bindObservedAgent: vi.fn(async () => {}),
    bindDue: vi.fn(async () => false),
    syncRecapPool: vi.fn(),
    attachSession: vi.fn(async () => true),
    invalidateTerminalControl: vi.fn(),
    input: { forget: vi.fn() },
    deviceInput: { forget: vi.fn() },
    questionWatcher: { stop: vi.fn() },
    stopHeartbeat: vi.fn(),
    retainExitedSession: vi.fn(async () => ({ state: 'confirmed' as const, entry: null })),
    stoppedAgents: { finishResume: vi.fn(), get: vi.fn(() => null), list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) },
    send: vi.fn(),
    sendCommander: vi.fn(),
    publishStoppedAgent: vi.fn(async () => {}),
    restoreDegraded: (agentId) => restoreDegraded(agentId),
    terminals: { backendFor: vi.fn(() => paneBackend) },
    stopping: () => false,
    ...over,
  }
  return { deps, rows, handlers: createDiscoveryHandlers(deps), degrade: (only?: string) => { restoreDegraded = (agentId) => only === undefined || agentId === only } }
}

const settle = () => new Promise((done) => setTimeout(done, 0))
const grid = (name: string) => ({ grid: name, baseUrl: `http://${name}.local`, model: 'm' })

describe('discovery', () => {
  it.each(['same', 'missing backend', 'backend', 'cancelled', 'owner', 'gone', 'process', 'executable'] as const)(
    'revalidates every selected owner and the native discovery source: %s', async change => {
      let live = true
      const run = setup({ current: () => live })
      const selected = row(), observed = seen(), opened = row({ agentId: 'new' })
      run.rows.set(selected.agentId, selected)
      vi.mocked(run.deps.registry.byRuntimeTerminal).mockReturnValue(selected)
      if (change === 'missing backend') vi.mocked(run.deps.terminals.backendFor).mockReturnValue(undefined)
      vi.mocked(resolvePaneEngineProcess).mockResolvedValue(change === 'gone' ? null
        : change === 'process' ? { ...observed.processIdentity, startMarker: 'other' }
        : change === 'executable' ? { ...observed.processIdentity, executable: 'other' } : observed.processIdentity)
      vi.mocked(run.deps.registry.openProcessAgent).mockImplementation(async (_input, authority) => {
        if (change === 'backend') vi.mocked(run.deps.terminals.backendFor).mockReturnValue(undefined)
        if (change === 'cancelled') live = false
        if (change === 'owner') selected.sessionId = 'another'
        expect(authority?.current?.()).toBe(!['missing backend', 'backend', 'cancelled', 'owner'].includes(change))
        if (change === 'owner') return null
        await authority?.refresh?.()
        return { entry: opened, isNew: true, evicted: [] }
      })
      if (change === 'same' || change === 'owner') await run.handlers.onDiscovered(observed)
      else await expect(run.handlers.onDiscovered(observed)).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(run.deps.announceSession).toHaveBeenCalledTimes(change === 'same' ? 1 : 0)
    })

  it('does not announce a discovered owner replaced during displaced-owner cleanup', async () => {
    const run = setup()
    const opened = row({ agentId: 'new' })
    vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: opened, isNew: true, evicted: [row()] })
    vi.mocked(run.deps.forgetSession).mockImplementationOnce(async () => { run.rows.delete('new') })
    await run.handlers.onDiscovered(seen())
    expect(run.deps.announceSession).not.toHaveBeenCalled()
    expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
    expect(run.deps.taken).not.toHaveBeenCalled()
  })

  it.each(['not-published', 'empty', 'cancelled'] as const)('does not announce an unconfirmed observed launch: %s', async result => {
    let current = true
    const run = setup({ current: () => current })
    const selected = row({ launch: { state: 'starting' } })
    run.rows.set('a1', selected)
    vi.mocked(run.deps.registry.confirmLaunch).mockImplementation(async () => {
      if (result === 'cancelled') current = false
      return result === 'not-published' ? { state: 'not-published' }
        : { state: 'confirmed', entry: result === 'empty' ? null : selected }
    })
    await run.handlers.onObserved(seen(), selected)
    expect(run.deps.announceSession).not.toHaveBeenCalled()
    expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
  })

  it.each(['same', 'missing backend', 'backend', 'cancelled', 'owner', 'process', 'not-published'] as const)(
    'retains a dormant reservation until exact engine-exit publication: %s', async change => {
      let live = true
      const run = setup({ current: () => live })
      const selected = row({ resumeOnly: true })
      run.rows.set('a1', selected)
      if (change === 'missing backend') vi.mocked(run.deps.terminals.backendFor).mockReturnValue(undefined)
      vi.mocked(resolvePaneEngineProcess).mockResolvedValue(change === 'process' ? seen().processIdentity : null)
      vi.mocked(run.deps.retainExitedSession).mockImplementation(async (_row, _announce, authority) => {
        if (change === 'backend') vi.mocked(run.deps.terminals.backendFor).mockReturnValue(undefined)
        if (change === 'cancelled') live = false
        if (change === 'owner') selected.sessionId = 'another'
        expect(authority?.current?.()).toBe(!['backend', 'cancelled', 'owner'].includes(change))
        await authority?.refresh?.()
        return change === 'not-published' ? { state: 'not-published' } : { state: 'confirmed', entry: null }
      })
      if (change === 'same' || change === 'not-published') await run.handlers.onDormant(selected, 'engine process absent after 2 confirmed scans')
      else await expect(run.handlers.onDormant(selected, 'engine process absent after 2 confirmed scans')).rejects.toMatchObject({ code: 'IDENTITY_UNAVAILABLE' })
      expect(run.deps.stoppedAgents.finishResume).toHaveBeenCalledTimes(change === 'same' ? 1 : 0)
    })
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    paneState.mockReset().mockResolvedValue('gone')
  })
  afterEach(() => vi.restoreAllMocks())

  describe('a process no row owns', () => {
    it('opens an agent for it, announces it and binds its session', async () => {
      const run = setup()
      const opened = row({ agentId: 'new' })
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: opened, isNew: true, evicted: [] } as never)
      await run.handlers.onDiscovered(seen())
      expect(run.deps.registry.openProcessAgent).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude', primaryRuntimeKey: 'tmux:%0' }), expect.any(Object))
      expect(run.deps.announceSession).toHaveBeenCalledWith(opened)
      expect(run.deps.bindObservedAgent).toHaveBeenCalled()
      // Looked at for the services that follow agents, a harness or not.
      expect(run.deps.attach).toHaveBeenCalledWith(opened)
    })

    it('looks at it with its DSH, forgets the agent it evicted from the pane, and re-announces a launch still starting', async () => {
      const run = setup()
      const opened = row({ agentId: 'a2', dsh: 'blender' } as Partial<RegisteredSession>)
      vi.mocked(run.deps.registry.byRuntimeEngine).mockReturnValue(row({ launch: { state: 'starting' } } as Partial<RegisteredSession>))
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: opened, isNew: false, evicted: [row({ agentId: 'old', sessionId: '' })] } as never)
      await run.handlers.onDiscovered(seen())
      expect(run.deps.attach).toHaveBeenCalledWith(opened)
      expect(run.deps.forgetSession).toHaveBeenCalledWith('old', expect.objectContaining({ force: true, agentId: 'old', captured: expect.any(Object) }))
      expect(run.deps.announceSession).toHaveBeenCalledWith(opened)
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: row(), isNew: false, evicted: [row({ agentId: 'old', sessionId: 'old-s' })] } as never)
      vi.mocked(run.deps.registry.byRuntimeEngine).mockReturnValue(row({ launch: { state: 'ready' } } as Partial<RegisteredSession>))
      await run.handlers.onDiscovered(seen())
      expect(run.deps.forgetSession).toHaveBeenLastCalledWith('old-s', expect.objectContaining({ force: true, agentId: 'old', captured: expect.any(Object) }))
      expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
    })

    it('does nothing when the registry opens nothing', async () => {
      const run = setup()
      await run.handlers.onDiscovered(seen())
      expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
    })

    // Decision 19: what went with the pane goes to its new agent. Told after the forget, so the evicted agent's end is
    // ahead of it for whoever follows agents (the agent browser's queue).
    it('a process that takes a bound agent\'s pane is said to have taken it, after the evicted agent is forgotten', async () => {
      const run = setup()
      const opened = row({ agentId: 'new', sessionId: '' })
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: opened, isNew: true,
        evicted: [row({ agentId: 'old', sessionId: 'old-s', browser: true })] } as never)
      await run.handlers.onDiscovered(seen())
      expect(run.deps.forgetSession).toHaveBeenCalledWith('old-s', expect.objectContaining({ force: true, agentId: 'old', captured: expect.any(Object) }))
      expect(vi.mocked(run.deps.taken).mock.calls).toEqual([['old', opened]])
      expect(vi.mocked(run.deps.forgetSession).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(run.deps.taken).mock.invocationCallOrder[0]!)
      expect(run.deps.attach).toHaveBeenCalledWith(opened)
      // Every predecessor is reported through the same lifecycle, without a Browser flag.
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: opened, isNew: true,
        evicted: [row({ agentId: 'off', sessionId: '' })] } as never)
      await run.handlers.onDiscovered(seen())
      expect(vi.mocked(run.deps.taken).mock.calls.at(-1)).toEqual(['off', opened])
    })
  })

  describe('a row\'s own process', () => {
    it('updates the row from the live process, filling only what it does not know', async () => {
      const run = setup()
      const observed = seen({ args: 'claude --dangerously-skip-permissions', codexHome: '/codex', hermesHome: '/hermes' } as Partial<DiscoveredTerminalAgent>)
      run.rows.set('a1', row({ dsh: 'blender' } as Partial<RegisteredSession>))
      await run.handlers.onObserved(observed, row())
      expect(run.deps.registry.updateRuntimes).toHaveBeenCalledWith('a1', observed.runtimes, 'tmux:%0')
      expect(run.deps.registry.updateProcessIdentity).toHaveBeenCalledWith('a1', observed.processIdentity, undefined, undefined)
      expect(run.deps.registry.setBypassPermission).toHaveBeenCalledWith('a1', bypassPermissionActive('claude', observed.args))
      const mode = permissionModeFromArgv('claude', observed.args)
      expect(vi.mocked(run.deps.registry.setPermissionMode).mock.calls).toEqual(mode ? [['a1', mode]] : [])
      expect(run.deps.registry.setCodexHome).toHaveBeenCalledWith('a1', '/codex')
      expect(run.deps.registry.setHermesHome).toHaveBeenCalledWith('a1', '/hermes', false)
      expect(run.deps.attach).toHaveBeenCalledWith(run.rows.get('a1'))
      expect(run.deps.bindObservedAgent).toHaveBeenCalledWith(observed)
      // A row that knows them already keeps its own.
      const known = setup()
      await known.handlers.onObserved(observed, row({ permissionMode: 'plan', codexHome: '/mine', hermesHome: '/mine' } as Partial<RegisteredSession>))
      for (const setter of ['setPermissionMode', 'setCodexHome', 'setHermesHome'] as const) {
        expect(known.deps.registry[setter], setter).not.toHaveBeenCalled()
      }
    })

    it('mints a row with no DSH, and fills none from a process', async () => {
      const run = setup()
      await run.handlers.onDiscovered(seen({ dsh: 'blender' } as never))
      expect(vi.mocked(run.deps.registry.openProcessAgent).mock.calls[0]![0]).not.toHaveProperty('dsh')
      run.rows.set('a1', row())
      await run.handlers.onObserved(seen({ dsh: 'blender' } as never), row())
      expect(vi.mocked(run.deps.attach).mock.lastCall![0]).not.toHaveProperty('dsh')
      // A row Harness created as a DSH keeps its viewer.
      run.rows.set('a1', row({ dsh: 'blender' } as Partial<RegisteredSession>))
      await run.handlers.onObserved(seen(), row({ dsh: 'blender' } as Partial<RegisteredSession>))
      expect(run.deps.attach).toHaveBeenLastCalledWith(expect.objectContaining({ dsh: 'blender' }))
    })

    it('fills a Hermes home it did not have, with the mark discovery gave it, and never marks or moves one it has', async () => {
      // Found outside a sandbox, then in one.
      const outside = seen({ engine: 'hermes', args: 'hermes', hermesHome: '/x' } as Partial<DiscoveredTerminalAgent>)
      const inside = seen({ engine: 'hermes', args: 'hermes', hermesHome: '/x', hermesHomeDerived: true } as Partial<DiscoveredTerminalAgent>)
      for (const [observed, derived] of [[outside, false], [inside, true]] as const) {
        const run = setup()
        await run.handlers.onObserved(observed, row({ engine: 'hermes' }))
        expect(vi.mocked(run.deps.registry.setHermesHome).mock.calls).toEqual([['a1', '/x', derived]])
      }
      for (const current of [row({ engine: 'hermes', hermesHome: '/x' } as Partial<RegisteredSession>),
        row({ engine: 'hermes', hermesHome: '/y' } as Partial<RegisteredSession>)]) {
        for (const observed of [outside, inside]) {
          const run = setup()
          await run.handlers.onObserved(observed, current)
          expect(run.deps.registry.setHermesHome).not.toHaveBeenCalled()
        }
      }
    })

    it('learns the permission mode from the command line when the row has none', async () => {
      const run = setup()
      await run.handlers.onObserved(seen({ engine: 'codex', args: 'codex --dangerously-bypass-approvals-and-sandbox' } as Partial<DiscoveredTerminalAgent>), row({ engine: 'codex' } as Partial<RegisteredSession>))
      const mode = permissionModeFromArgv('codex', 'codex --dangerously-bypass-approvals-and-sandbox')
      expect(vi.mocked(run.deps.registry.setPermissionMode).mock.calls).toEqual(mode ? [['a1', mode]] : [])
      expect(mode, 'this fixture must name a mode').not.toBeNull()
    })

    it('reads an engine launched in full mode back as full (task #2832)', () => {
      expect(permissionModeFromArgv('codex', 'codex --dangerously-bypass-approvals-and-sandbox -c tui.fullscreen_transcript=false')).toBe('full')
      expect(permissionModeFromArgv('claude', 'claude --dangerously-skip-permissions')).toBe('full')
      expect(permissionModeFromArgv('codex', 'codex --sandbox read-only')).toBe('readOnly')
    })

    it('takes a pane for OpenClaw only once it shows the TUI: `openclaw onboard` renames itself `openclaw` too', async () => {
      // What `openclaw onboard` draws (OpenClaw's clack wizard, 2026.11.2): no title, no footer. Not recorded: written
      // from its intro and first prompt.
      const onboard = '│\n◇\n\nOpenClaw 2026.11.2 (b556fdf) — tagline\n\n┌  OpenClaw setup\n│\n◆  I understand this is personal-by-default. Continue?\n│  ● Yes / ○ No\n└\n'
      const tui = readFileSync(join(import.meta.dirname, '../../engines/openclaw/__fixtures__/screen-plain.txt'), 'utf8')
      let screen = onboard
      const capture = vi.fn(async () => ({ state: 'succeeded' as const, value: screen }))
      const run = setup({ terminals: { backendFor: vi.fn(() => ({ paneState, capture }) as unknown as TerminalBackend) } })
      run.rows.set('a1', row({ engine: 'openclaw', sessionId: '' }))
      const openclaw = seen({ engine: 'openclaw', args: 'openclaw', server: '41:9' })
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValue({ entry: row({ agentId: 'new', engine: 'openclaw' }), isNew: true, evicted: [] } as never)
      await run.handlers.onObserved(openclaw, row({ engine: 'terminal' } as Partial<RegisteredSession>))
      await run.handlers.onDiscovered(openclaw)
      expect(capture.mock.calls).toEqual([[{ backend: 'tmux', paneId: '%0' }, undefined, '41:9'], [{ backend: 'tmux', paneId: '%0' }, undefined, '41:9']])
      expect(run.deps.registry.adoptEngine).not.toHaveBeenCalled()
      expect(run.deps.registry.openProcessAgent).not.toHaveBeenCalled()
      expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
      // The TUI, drawn: taken.
      screen = tui
      await run.handlers.onObserved(openclaw, row({ engine: 'terminal' } as Partial<RegisteredSession>))
      expect(run.deps.registry.adoptEngine).toHaveBeenCalledWith('a1', 'openclaw', expect.anything(), expect.any(Object), expect.any(Object))
      await run.handlers.onDiscovered(openclaw)
      expect(run.deps.registry.openProcessAgent).toHaveBeenCalled()
      // A row OpenClaw already has is never asked again: an overlay over its footer does not make it look gone.
      capture.mockClear()
      screen = onboard
      await run.handlers.onObserved(openclaw, row({ engine: 'openclaw' }))
      expect(capture).not.toHaveBeenCalled()
      expect(run.deps.registry.updateProcessIdentity).toHaveBeenCalled()
    })

    // Typed into a pane nobody views: with a pass every 30 s, one that came before the TUI drew its footer left the pane
    // for the next (#5674). Another `openclaw` command draws none however long it runs.
    it('looks again soon at an `openclaw` that shows no TUI yet, for its first minute', async () => {
      const capture = vi.fn(async () => ({ state: 'succeeded' as const, value: '$ openclaw logs --follow\n' }))
      const run = setup({ terminals: { backendFor: vi.fn(() => ({ paneState, capture }) as unknown as TerminalBackend) } })
      run.rows.set('a1', row({ engine: 'terminal' } as Partial<RegisteredSession>))
      const startedAt = (ms: number) => seen({ engine: 'openclaw', args: 'openclaw', processIdentity: { pid: 42, startMarker: new Date(ms).toISOString(), executable: 'openclaw' } })
      for (const [openclaw, answer] of [
        [startedAt(Date.now()), 'soon'], [startedAt(Date.now() - 61_000), undefined],
        // A start that cannot be read says nothing of its first minute.
        [seen({ engine: 'openclaw', args: 'openclaw' }), undefined],
      ] as const) {
        expect(await run.handlers.onDiscovered(openclaw)).toBe(answer)
        expect(await run.handlers.onObserved(openclaw, row({ engine: 'terminal' } as Partial<RegisteredSession>))).toBe(answer)
      }
      expect(run.deps.registry.openProcessAgent).not.toHaveBeenCalled()
      expect(run.deps.registry.adoptEngine).not.toHaveBeenCalled()
    })

    it('never takes an `openclaw` process for OpenClaw while its screen cannot be read', async () => {
      const capture = vi.fn(async () => { throw new Error('pane host gone') })
      const run = setup({ terminals: { backendFor: vi.fn(() => ({ paneState, capture }) as unknown as TerminalBackend) } })
      // Its pane's backend failed the read, or it shows in no pane at all.
      for (const openclaw of [seen({ engine: 'openclaw', args: 'openclaw' }), seen({ engine: 'openclaw', args: 'openclaw', runtimes: [] })]) {
        await run.handlers.onDiscovered(openclaw)
      }
      expect(capture).toHaveBeenCalledOnce()
      expect(run.deps.registry.openProcessAgent).not.toHaveBeenCalled()
      expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
    })

    it('adopts the engine someone typed into a terminal, and announces it', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const adopted = row({ engine: 'claude', sessionId: '' })
      run.rows.set('a1', adopted)
      await run.handlers.onObserved(seen(), row({ engine: 'terminal' } as Partial<RegisteredSession>))
      expect(run.deps.registry.adoptEngine).toHaveBeenCalledWith('a1', 'claude', expect.anything(), expect.any(Object), expect.any(Object))
      expect(run.deps.syncRecapPool).toHaveBeenCalled()
      expect(run.deps.announceSession).toHaveBeenCalledWith(adopted)
      expect(String(log.mock.calls[0][0])).toContain('terminal → claude')
    })

    // Decision 14: whatever brought an agent back to running, the look at it gives it back what follows it (a browser
    // left on). The registry's row now, not the scan's: one gone since the scan began is looked at no more.
    it('looks at a running agent on every scan, with the registry\'s row as it is now', async () => {
      const run = setup()
      const now = row({ browser: true })
      run.rows.set('a1', now)
      await run.handlers.onObserved(seen(), row())
      await run.handlers.onObserved(seen(), row())
      expect(vi.mocked(run.deps.attach).mock.calls).toEqual([[now], [now]])
      run.rows.delete('a1')
      await run.handlers.onObserved(seen(), row())
      expect(run.deps.attach).toHaveBeenCalledTimes(2)
    })

    it('a terminal that kept its id is looked at once an engine runs in it again', async () => {
      const run = setup()
      const agent = row({ sessionId: '' })
      run.rows.set('a1', agent)
      vi.mocked(run.deps.registry.adoptEngine).mockResolvedValue(agent)
      await run.handlers.onObserved(seen(), row({ engine: 'terminal', sessionId: '', browser: true } as Partial<RegisteredSession>))
      expect(run.deps.registry.adoptEngine).toHaveBeenCalledWith('a1', 'claude', expect.anything(), expect.any(Object), expect.any(Object))
      expect(vi.mocked(run.deps.attach).mock.calls).toEqual([[agent]])
    })

    // Decision 19: what went with the pane goes to its new agent. The shell names the agent that ended there (registry.ts
    // `previousAgentId`), which the adopt takes off the row: read before it.
    describe('the shell an exit left', () => {
      const shellOf = (over: Partial<RegisteredSession> = {}) =>
        row({ agentId: 'shell', engine: 'terminal', sessionId: '', previousAgentId: 'ended', ...over } as Partial<RegisteredSession>)
      const typed = (saved: RegisteredSession | null, over: Partial<DiscoveryDeps['stoppedAgents']> = {}) => {
        const run = setup()
        const adopted = row({ agentId: 'shell', sessionId: '' })
        const shell = shellOf()
        run.rows.set('shell', adopted)
        // As the registry does to its live row.
        vi.mocked(run.deps.registry.adoptEngine).mockImplementation(async () => { delete shell.previousAgentId; return adopted })
        vi.mocked(run.deps.stoppedAgents.get).mockImplementation((agentId: string) => (agentId === 'ended' ? saved : null))
        Object.assign(run.deps.stoppedAgents, over)
        return { ...run, adopted, shell }
      }

      it.each(['claude', 'codex'] as const)('an engine typed into the shell an exit left takes the pane of the agent that ended there: told with the previous agent and the adopted row, before it is looked at (%s)', async (engine) => {
        const run = typed(row({ agentId: 'ended' }))
        // Any engine typed there takes it, not only the one that left.
        await run.handlers.onObserved(seen({ engine }), run.shell)
        expect(run.deps.registry.adoptEngine).toHaveBeenCalledWith('shell', engine, expect.anything(), expect.any(Object), expect.any(Object))
        expect(run.deps.stoppedAgents.get).toHaveBeenCalledWith('ended')
        expect(vi.mocked(run.deps.taken).mock.calls).toEqual([['ended', run.adopted]])
        expect(vi.mocked(run.deps.taken).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(run.deps.attach).mock.invocationCallOrder[0]!)
      })

      it('nothing moves for a shell that names nobody, for a previous agent with no saved record, while its resume is under way, or when the saved agents cannot be read', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const nobody = typed(row({ agentId: 'ended', browser: true }))
        await nobody.handlers.onObserved(seen(), shellOf({ previousAgentId: undefined }))
        expect(nobody.deps.registry.adoptEngine).toHaveBeenCalled()
        expect(nobody.deps.stoppedAgents.get).not.toHaveBeenCalled()
        // Purged since.
        const purged = typed(null)
        await purged.handlers.onObserved(seen(), purged.shell)
        expect(purged.deps.stoppedAgents.get).toHaveBeenCalledWith('ended')
        // A resume of it under way: its browser comes back with it (decision 14).
        const resuming = typed(row({ agentId: 'ended', browser: true }), { resumeReservedAt: vi.fn((agentId: string) => (agentId === 'ended' ? 1 : null)) })
        await resuming.handlers.onObserved(seen(), resuming.shell)
        expect(resuming.deps.registry.adoptEngine).toHaveBeenCalled()
        // Unreadable, whatever was thrown: said once by its kind, and the engine is the shell's agent all the same.
        for (const [thrown, kind] of [[Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }), 'EACCES'], ['EIO', 'string']]) {
          const unreadable = typed(null, { get: vi.fn(() => { throw thrown }) })
          await unreadable.handlers.onObserved(seen(), unreadable.shell)
          expect(unreadable.deps.registry.adoptEngine).toHaveBeenCalled()
          expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`saved harnesses unreadable; .* takes nothing of its pane: ${kind}$`)))
          expect(unreadable.deps.taken).not.toHaveBeenCalled()
        }
        expect(warn).toHaveBeenCalledTimes(2)
        for (const run of [nobody, purged, resuming]) expect(run.deps.taken).not.toHaveBeenCalled()
      })
    })

    it('an agent back from the archive, and a row re-observed in place, move nothing', async () => {
      // Back from the archive under its own id, in the shell that named it.
      const PANE = { backend: 'tmux', paneId: '%0' } as const
      const saved = row({ agentId: 'ended', sessionId: '', active: false, browser: true, runtimes: [PANE],
        processIdentity: { pid: 42, startMarker: 'now' } } as Partial<RegisteredSession>)
      const back = setup()
      vi.mocked(back.deps.stoppedAgents.list).mockReturnValue([saved])
      vi.mocked(back.deps.stoppedAgents.get).mockReturnValue(saved)
      vi.mocked(back.deps.registry.reinstateArchived).mockResolvedValue({ ...saved, active: true } as RegisteredSession)
      await back.handlers.onObserved(seen(), row({ agentId: 'shell', engine: 'terminal', sessionId: '', runtimes: [PANE],
        previousAgentId: 'ended' } as Partial<RegisteredSession>))
      expect(back.deps.registry.reinstateArchived).toHaveBeenCalled()
      expect(back.deps.taken).not.toHaveBeenCalled()
      // A running agent seen again, and a terminal that kept its id.
      const inPlace = setup()
      await inPlace.handlers.onObserved(seen(), row({ browser: true }))
      await inPlace.handlers.onObserved(seen(), row({ engine: 'terminal', sessionId: '' } as Partial<RegisteredSession>))
      // A row a scan opens again in its own pane, evicting another from it, is not a new agent taking that pane.
      vi.mocked(inPlace.deps.registry.openProcessAgent).mockResolvedValue({ entry: row(), isNew: false,
        evicted: [row({ agentId: 'old', sessionId: 'old-s', browser: true })] } as never)
      await inPlace.handlers.onDiscovered(seen())
      expect(inPlace.deps.forgetSession).toHaveBeenCalled()
      expect(inPlace.deps.taken).not.toHaveBeenCalled()
    })

    // CLI 0.5.97 could not see Hermes in its panes on Windows: its restore archived "Hermes harness 11-9 20:28" as exited,
    // gave pane %2007 to a new terminal row, and the harness answered Enter with AGENT_BUSY while its own Hermes (pid
    // 25492) ran on (DESKTOP-0TFH0OJ, 2026-11-10). Seen again, that same process brings the harness back.
    describe('an archived harness whose own engine never stopped', () => {
      const PANE = { backend: 'ptyhost', instance: 'p2-0.5.80', paneId: '%2007' } as const
      const HERMES = { pid: 25492, executable: 'python.exe', startMarker: 'w:134387585146660684' }
      const archived = (over: Partial<RegisteredSession> = {}) => row({ agentId: 'bcdaa2eb', engine: 'hermes', sessionId: '', active: false,
        defaultName: 'Hermes harness 11-9 20:28', runtimes: [PANE], processIdentity: HERMES, ...over } as Partial<RegisteredSession>)
      const shell = row({ agentId: '0e375534', engine: 'terminal', sessionId: '', runtimes: [PANE] } as Partial<RegisteredSession>)
      const hermesSeen = (over: Partial<DiscoveredTerminalAgent> = {}) => seen({ engine: 'hermes', runtimes: [PANE],
        primaryRuntimeKey: 'ptyhost:p2-0.5.80:%2007', processIdentity: HERMES, args: 'python.exe -I hermes-boot.py', ...over })

      it('keeps the archive and permits a later observation after publication fails', async () => {
        const run = setup(), saved = archived()
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([saved])
        vi.mocked(run.deps.registry.reinstateArchived).mockRejectedValueOnce(new Error('storage unavailable'))
        await expect(run.handlers.onObserved(hermesSeen(), shell)).rejects.toThrow('storage unavailable')
        expect(run.deps.stoppedAgents.remove).not.toHaveBeenCalled()
        expect(run.deps.send).not.toHaveBeenCalled()
        await run.handlers.onObserved(hermesSeen(), shell)
        expect(run.deps.registry.reinstateArchived).toHaveBeenCalledTimes(2)
      })

      it('comes back under its own id on its pane, the terminal tile moving to it, nothing restarted', async () => {
        const run = setup()
        const saved = archived()
        const live = { ...saved, active: true, processIdentity: HERMES }
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([archived({ agentId: 'other', runtimes: [{ ...PANE, paneId: '%2009' }] }), saved])
        vi.mocked(run.deps.registry.reinstateArchived).mockResolvedValue(live as RegisteredSession)
        run.rows.set('bcdaa2eb', live as RegisteredSession)
        await run.handlers.onObserved(hermesSeen(), shell)
        expect(run.deps.registry.reinstateArchived).toHaveBeenCalledWith('0e375534', saved, HERMES, expect.any(Object))
        expect(run.deps.stoppedAgents.remove).toHaveBeenCalledWith('bcdaa2eb')
        expect(run.deps.send).toHaveBeenCalledWith({ type: 'agent_deleted', payload: { agentId: '0e375534', successor: 'bcdaa2eb' } })
        expect(run.deps.announceSession).toHaveBeenCalledWith(live)
        expect(run.deps.registry.adoptEngine).not.toHaveBeenCalled()
        expect(run.deps.registry.updateProcessIdentity).toHaveBeenCalledWith('bcdaa2eb', HERMES, undefined, undefined)
      })

      // Review Focus 9: archived as exited, its browser stopped by that end, then seen again with nothing restarted.
      it('comes back with what follows it (its browser): the row that came back is looked at', async () => {
        const run = setup()
        const saved = archived({ browser: true })
        const live = { ...saved, active: true } as RegisteredSession
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([saved])
        vi.mocked(run.deps.registry.reinstateArchived).mockResolvedValue(live)
        run.rows.set('bcdaa2eb', live)
        await run.handlers.onObserved(hermesSeen(), shell)
        expect(vi.mocked(run.deps.attach).mock.calls).toEqual([[live]])
      })

      it.each([
        ['another process typed into that shell', hermesSeen({ processIdentity: { ...HERMES, startMarker: 'w:1' } }), archived()],
        ['the same process number in another pane', hermesSeen(), archived({ runtimes: [{ ...PANE, paneId: '%2008' }] })],
        ['another engine', hermesSeen({ engine: 'codex' }), archived()],
      ])('is not what %s is: the terminal adopts its engine as before', async (_name, observed, saved) => {
        const run = setup()
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([saved])
        await run.handlers.onObserved(observed, shell)
        expect(run.deps.registry.reinstateArchived).not.toHaveBeenCalled()
        expect(run.deps.registry.adoptEngine).toHaveBeenCalledWith('0e375534', observed.engine, observed.processIdentity, expect.any(Object), expect.any(Object))
      })

      it('waits for a resume already under way, and adopts when the archive cannot be read or the registry refuses', async () => {
        const reserved = setup()
        vi.mocked(reserved.deps.stoppedAgents.list).mockReturnValue([archived()])
        vi.mocked(reserved.deps.stoppedAgents.resumeReservedAt).mockReturnValue(1)
        await reserved.handlers.onObserved(hermesSeen(), shell)
        expect(reserved.deps.registry.reinstateArchived).not.toHaveBeenCalled()

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const unreadable = setup()
        vi.mocked(unreadable.deps.stoppedAgents.list).mockImplementation(() => { throw new Error('EACCES') })
        await unreadable.handlers.onObserved(hermesSeen(), shell)
        expect(unreadable.deps.registry.adoptEngine).toHaveBeenCalled()
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('saved harnesses unreadable'))

        const refused = setup()
        vi.mocked(refused.deps.stoppedAgents.list).mockReturnValue([archived()])
        await refused.handlers.onObserved(hermesSeen(), shell)
        expect(refused.deps.stoppedAgents.remove).not.toHaveBeenCalled()
        expect(refused.deps.registry.adoptEngine).not.toHaveBeenCalled()
      })

      it('also from a terminal row that adopted that engine already, while no conversation is bound to it; looked up once', async () => {
        const run = setup()
        const saved = archived()
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([saved])
        const adopted = row({ agentId: '0e375534', engine: 'hermes', terminalHost: true, sessionId: '', runtimes: [PANE],
          processIdentity: HERMES } as Partial<RegisteredSession>)
        vi.mocked(run.deps.registry.reinstateArchived).mockResolvedValue({ ...saved, active: true } as RegisteredSession)
        await run.handlers.onObserved(hermesSeen(), adopted)
        expect(run.deps.registry.reinstateArchived).toHaveBeenCalledWith('0e375534', saved, HERMES, expect.any(Object))

        const bound = setup()
        vi.mocked(bound.deps.stoppedAgents.list).mockReturnValue([saved])
        await bound.handlers.onObserved(hermesSeen(), { ...adopted, sessionId: 'local-61' })
        expect(bound.deps.stoppedAgents.list).not.toHaveBeenCalled()

        const twice = setup()
        await twice.handlers.onObserved(hermesSeen(), adopted)
        await twice.handlers.onObserved(hermesSeen(), adopted)
        expect(twice.deps.stoppedAgents.list).toHaveBeenCalledTimes(1)
      })

      it('forgets what it looked at once it has looked at 4096, and looks again', async () => {
        const run = setup()
        for (let i = 0; i < 4096; i++) {
          await run.handlers.onObserved(hermesSeen(), { ...shell, agentId: `t${i}` } as RegisteredSession)
        }
        expect(run.deps.stoppedAgents.list).toHaveBeenCalledTimes(4096)
        await run.handlers.onObserved(hermesSeen(), { ...shell, agentId: 't0' } as RegisteredSession)
        expect(run.deps.stoppedAgents.list).toHaveBeenCalledTimes(4096)
        // The 4097th row starts over; the first is looked at again.
        await run.handlers.onObserved(hermesSeen(), { ...shell, agentId: 't4096' } as RegisteredSession)
        await run.handlers.onObserved(hermesSeen(), { ...shell, agentId: 't0' } as RegisteredSession)
        expect(run.deps.stoppedAgents.list).toHaveBeenCalledTimes(4098)
      })

      it('names what it could not read or remove, whatever was thrown', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const unreadable = setup()
        vi.mocked(unreadable.deps.stoppedAgents.list).mockImplementation(() => { throw 'EACCES' })
        await unreadable.handlers.onObserved(hermesSeen(), shell)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('adopts its engine as new: string'))
        const busy = setup()
        vi.mocked(busy.deps.stoppedAgents.list).mockReturnValue([archived()])
        vi.mocked(busy.deps.stoppedAgents.remove).mockImplementation(() => { throw 'EBUSY' })
        vi.mocked(busy.deps.registry.reinstateArchived).mockResolvedValue({ ...archived(), active: true } as RegisteredSession)
        await busy.handlers.onObserved(hermesSeen(), shell)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('archive could not be removed: string'))
      })

      it('says so, and stays back, when its archive cannot be removed', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const run = setup()
        vi.mocked(run.deps.stoppedAgents.list).mockReturnValue([archived()])
        vi.mocked(run.deps.stoppedAgents.remove).mockImplementation(() => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) })
        vi.mocked(run.deps.registry.reinstateArchived).mockResolvedValue({ ...archived(), active: true } as RegisteredSession)
        await run.handlers.onObserved(hermesSeen(), shell)
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/archive could not be removed: EBUSY$/))
        expect(run.deps.send).toHaveBeenCalled()
      })
    })

    it('wakes a dormant row and attaches it in the background, or puts it back to sleep if its pane is gone', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const run = setup()
      const awake = row()
      run.rows.set('a1', awake)
      await run.handlers.onObserved(seen(), row({ active: false }))
      await settle()
      expect(run.deps.attachSession).toHaveBeenCalledWith(awake)
      expect(run.deps.announceSession).toHaveBeenCalledWith(awake)
      vi.mocked(run.deps.attachSession).mockResolvedValueOnce(false)
      await run.handlers.onObserved(seen(), row({ active: false }))
      await settle()
      expect(run.deps.registry.setActive).toHaveBeenCalledWith('a1', false)
      vi.mocked(run.deps.attachSession).mockRejectedValueOnce(new Error('store locked')).mockRejectedValueOnce('worse')
      await run.handlers.onObserved(seen(), row({ active: false }))
      await run.handlers.onObserved(seen(), row({ active: false }))
      await settle()
      expect(error.mock.calls.map((call) => call[1])).toEqual(['Error', 'string'])
      // Gone from the registry by then: nothing to wake.
      run.rows.clear()
      await run.handlers.onObserved(seen(), row({ active: false }))
      expect(run.deps.attachSession).toHaveBeenCalledTimes(4)
    })

    // Nothing says whose the engine in that pane is, so the row waits on, and the pass asks again (#6146).
    it('takes no engine for a waiting row while no backend answers for its pane', async () => {
      const run = setup({ terminals: { backendFor: vi.fn(() => undefined) } })
      const waits = row({ processIdentity: null, awaitsEngine: true })
      run.rows.set('a1', waits)
      await expect(run.handlers.onObserved(seen(), waits)).resolves.toBe('soon')
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.deps.registry.updateProcessIdentity).not.toHaveBeenCalled()
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
      expect(run.deps.registry.setActive).not.toHaveBeenCalled()
    })

    it('marks a launch ready once its process runs, and wakes it', async () => {
      const run = setup()
      run.rows.set('a1', row())
      await run.handlers.onObserved(seen(), row({ launch: { state: 'starting' } } as Partial<RegisteredSession>))
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledWith('a1', expect.objectContaining({ processIdentity: seen().processIdentity }), expect.any(Object))
      expect(run.deps.attachSession).toHaveBeenCalled()
      await run.handlers.onObserved(seen(), row({ launch: { state: 'ready' } } as Partial<RegisteredSession>))
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledTimes(1)
    })

    // The registration that bound it attaches it, with the first-turn rule only it knows (bind.ts `handleRegistered`):
    // a plain attach here read a new agent's first turn first, as history, and no window was told it (#6073).
    it.each<[string, Partial<RegisteredSession>, Partial<RegisteredSession>]>([
      ['a new conversation bound', { sessionId: '', boundAt: null, launch: { state: 'starting' } }, { sessionId: 's2', boundAt: 2 }],
      ['its conversation replaced', { active: false, boundAt: 1 }, { sessionId: 's2', boundAt: 2 }],
      ['its transcript found', { active: false, boundAt: 1 }, { transcriptPath: '/t.jsonl' }],
      ['its resume confirmed by its hook', { resumeOnly: true, boundAt: null, launch: { state: 'starting' } }, { boundAt: 5 }],
    ])('leaves a binding made while it looked to the attach that follows it: %s', async (_case, observed, change) => {
      const run = setup()
      run.rows.set('a1', row(observed))
      // Where the bind's commit, or a hook's registration during the pass, lands.
      vi.mocked(run.deps.bindObservedAgent).mockImplementationOnce(async () => { Object.assign(run.rows.get('a1')!, change) })
      await run.handlers.onObserved(seen(), row(observed))
      expect(run.deps.attachSession).not.toHaveBeenCalled()
      expect(run.deps.announceSession).toHaveBeenCalledWith(run.rows.get('a1'))
      expect(run.deps.syncRecapPool).toHaveBeenCalled()
    })

    it('still attaches a row bound before it looked, whose process moved', async () => {
      const run = setup(), moved = seen({ processIdentity: { pid: 43, startMarker: 'later' } } as Partial<DiscoveredTerminalAgent>)
      run.rows.set('a1', row({ active: false, boundAt: 1 }))
      vi.mocked(run.deps.registry.updateProcessIdentity).mockImplementation((id, processIdentity) => {
        Object.assign(run.rows.get(id)!, { processIdentity })
        return true
      })
      await run.handlers.onObserved(moved, row({ active: false, boundAt: 1 }))
      expect(run.deps.attachSession).toHaveBeenCalledExactlyOnceWith(run.rows.get('a1'))
    })

    it('leaves a launch failed on a first task OpenClaw never took while the same TUI runs, and confirms a new one', async () => {
      const run = setup()
      const failed = row({ engine: 'openclaw', sessionId: 'agent:main:harness-a1', active: false, processIdentity: { pid: 42, startMarker: 'now' },
        launch: { state: 'failed', ...OPENCLAW_FIRST_TASK } } as Partial<RegisteredSession>)
      run.rows.set('a1', structuredClone(failed))
      await run.handlers.onObserved(seen({ engine: 'openclaw', args: 'openclaw' }), failed)
      expect(run.deps.registry.confirmLaunch).not.toHaveBeenCalled()
      expect(run.deps.registry.updateRuntimes).not.toHaveBeenCalled()
      expect(run.deps.registry.updateProcessIdentity).not.toHaveBeenCalled()
      expect(run.deps.registry.setActive).not.toHaveBeenCalled()
      expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      expect(run.rows.get('a1')).toEqual(failed)
      // The person started OpenClaw again in that pane: a new process, confirmed as any launch.
      const again = seen({ engine: 'openclaw', args: 'openclaw', processIdentity: { pid: 43, startMarker: 'later' } } as Partial<DiscoveredTerminalAgent>)
      await run.handlers.onObserved(again, failed)
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ processIdentity: again.processIdentity }), expect.any(Object))
      expect(run.rows.get('a1')).toMatchObject({ active: true, launch: { state: 'ready' } })
      // A launch that failed for another reason is confirmed by its running process, as before.
      const timedOut = row({ engine: 'openclaw', sessionId: '', active: false, processIdentity: { pid: 42, startMarker: 'now' },
        launch: { state: 'failed', error: 'START_TIMEOUT' } } as Partial<RegisteredSession>)
      await run.handlers.onObserved(seen({ engine: 'openclaw', args: 'openclaw' }), timedOut)
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledTimes(2)
    })

    // An older build failed a resumed row RESUME_SESSION_MISMATCH when a hook of its own process named another
    // conversation, and nothing sets that verdict any more: its running engine confirms it as any launch.
    it('confirms a resumed row an older build failed for another conversation while its engine runs', async () => {
      const run = setup()
      const failed = row({ active: false, resumeOnly: true, lastHookAt: 0, processIdentity: seen().processIdentity,
        launch: { state: 'failed', error: 'RESUME_SESSION_MISMATCH', detail: 'fixture' } } as Partial<RegisteredSession>)
      run.rows.set('a1', structuredClone(failed))
      await run.handlers.onObserved(seen(), failed)
      expect(run.deps.registry.confirmLaunch).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ processIdentity: seen().processIdentity }), expect.any(Object))
      expect(run.rows.get('a1')).toMatchObject({ active: true, launch: { state: 'ready' } })
    })

    it('a start that went dormant and wakes, and a launch that turns ready, are told too', async () => {
      const run = setup()
      const awake = row({ browser: true })
      run.rows.set('a1', awake)
      await run.handlers.onObserved(seen(), row({ active: false, browser: true }))
      await run.handlers.onObserved(seen(), row({ launch: { state: 'starting' }, browser: true } as Partial<RegisteredSession>))
      await settle()
      expect(vi.mocked(run.deps.attach).mock.calls).toEqual([[awake], [expect.objectContaining({ agentId: 'a1', browser: true, launch: { state: 'ready' } })]])
    })

    it.each(['held', 'removed', 'rebound'] as const)('cannot retire or announce an attachment whose binding became %s', async state => {
      const run = setup(), awake = row()
      run.rows.set('a1', awake)
      vi.mocked(run.deps.attachSession).mockImplementationOnce(async () => {
        if (state === 'held') awake.identityHold = 'waiting for native evidence'
        if (state === 'removed') run.rows.clear()
        if (state === 'rebound') awake.sessionId = 'replacement'
        return false
      })
      await run.handlers.onObserved(seen(), row({ active: false }))
      await settle()
      expect(run.deps.registry.setActive).not.toHaveBeenCalled()
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })

    it('announces an awake agent whose grid moved, and nothing when it did not or could not be read', async () => {
      const run = setup()
      run.rows.set('a1', row())
      await run.handlers.onObserved(seen({ grid: grid('g1') } as Partial<DiscoveredTerminalAgent>), row({ grid: grid('g1') } as Partial<RegisteredSession>))
      await run.handlers.onObserved(seen(), row())
      expect(run.deps.announceSession).not.toHaveBeenCalled()
      await run.handlers.onObserved(seen({ grid: grid('g2') } as Partial<DiscoveredTerminalAgent>), row())
      expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
      run.rows.clear()
      await run.handlers.onObserved(seen({ grid: grid('g3') } as Partial<DiscoveredTerminalAgent>), row())
      expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
    })
  })

  // A pass skips an observation that has not changed only once this says nothing is due for its row (#5674): every write
  // onObserved makes, and everything it does beyond a look, is under a condition asked here too.
  describe('an unchanged observation', () => {
    /** A bound, active, ready Claude row that records everything `seen()` says. */
    const settled = (over: Partial<RegisteredSession> = {}) => row({ processIdentity: seen().processIdentity,
      launch: { state: 'ready' }, ...over } as Partial<RegisteredSession>)
    const writers = ['openProcessAgent', 'adoptEngine', 'reinstateArchived', 'confirmLaunch', 'updateRuntimes', 'updateProcessIdentity',
      'setBypassPermission', 'setPermissionMode', 'setCodexHome', 'setHermesHome', 'setLaunch', 'setActive', 'setTerminalAvailable'] as const
    /** Its pane available, as the pass that applied it left it (registry.ts `updateRuntimes`). */
    function over(current: RegisteredSession, deps: Partial<DiscoveryDeps> = {}) {
      const run = setup(deps)
      run.rows.set(current.agentId, current)
      vi.mocked(run.deps.registry.terminalAvailable).mockReturnValue(true)
      return run
    }

    it('is settled for a bound, active, ready Claude row whose transcript has not moved: the followers are told a look and nothing is written', async () => {
      const current = settled()
      const run = over(current)
      await expect(run.handlers.onUnchanged(seen(), current)).resolves.toBe(true)
      for (const writer of writers) expect(run.deps.registry[writer], writer).not.toHaveBeenCalled()
      expect(run.deps.bindDue).toHaveBeenCalledWith(current)
      expect(run.deps.bindObservedAgent).not.toHaveBeenCalled()
      expect(run.deps.attach).toHaveBeenCalledExactlyOnceWith(current)
      expect(run.deps.announceSession).not.toHaveBeenCalled()
    })

    it('tells no look of a row removed while the bind was asked', async () => {
      const current = settled()
      const run = over(current, { bindDue: vi.fn(async () => { run.rows.delete(current.agentId); return false }) })
      await expect(run.handlers.onUnchanged(seen(), current)).resolves.toBe(true)
      expect(run.deps.attach).not.toHaveBeenCalled()
    })

    // One row per write onObserved makes, and per thing it does beyond a look.
    it.each<[string, Partial<RegisteredSession>, Partial<DiscoveredTerminalAgent>?, ((run: ReturnType<typeof setup>) => void)?]>([
      // It returns before anything while a resume is not admitted; an unready launch is confirmed (`confirmLaunch`).
      ['a resume waits to be admitted', { externalResume: { phase: 'waiting' } as RegisteredSession['externalResume'] }],
      ['its launch is starting', { launch: { state: 'starting' } }],
      ['its launch failed', { launch: { state: 'failed', ...OPENCLAW_FIRST_TASK } }],
      // Woken: attached and announced.
      ['it is dormant', { active: false }],
      // A terminal the engine runs in adopts it, or gives the pane back to the harness it was archived from.
      ['it is a terminal an engine runs in', { engine: 'terminal' }],
      // What `updateRuntimes` and `updateProcessIdentity` write: a pane moved or added, another process, its gateway and
      // grid as its command line says them, and its pane marked available.
      ['its panes differ', { runtimes: [{ backend: 'tmux', paneId: '%0' }, { backend: 'tmux', paneId: '%1' }] }],
      ['its primary pane differs', { primaryRuntimeKey: 'tmux:%1' }],
      ['its process differs', { processIdentity: { pid: 42, startMarker: 'earlier' } as RegisteredSession['processIdentity'] }],
      ['its pane is not marked available', {}, {}, (run) => { vi.mocked(run.deps.registry.terminalAvailable).mockReturnValue(false) }],
      ['its gateway differs', {}, { gateway: 'ori' }],
      ['its grid moved', { grid: grid('g1') } as Partial<RegisteredSession>, { grid: grid('g2') } as Partial<DiscoveredTerminalAgent>],
      ['its command line names no grid, where it had none recorded', {}, { grid: null }],
      // The fill-ins: `setBypassPermission`, `setPermissionMode`, `setCodexHome`, `setHermesHome`.
      ['its bypass flag differs', { permissionMode: 'full' }, { args: 'claude --dangerously-skip-permissions' }],
      ['there is a permission mode to learn', {}, { args: 'claude --permission-mode plan' }],
      ['there is a Codex home to learn', {}, { codexHome: '/codex' }],
      ['there is a Hermes home to learn', {}, { hermesHome: '/hermes' }],
      // The bind: a repair, a hold to revalidate, or a read due (core/agents/bind.ts `due`).
      ['it has no session', { sessionId: '' }],
      ['it is held', { identityHold: 'waiting for native evidence' }],
      ['its binding is due', {}, {}, (run) => { vi.mocked(run.deps.bindDue).mockResolvedValue(true) }],
    ])('is not settled when %s', async (_why, rowOver, seenOver = {}, arrange) => {
      const current = settled(rowOver)
      const run = over(current)
      arrange?.(run)
      await expect(run.handlers.onUnchanged(seen(seenOver), current)).resolves.toBe(false)
      expect(run.deps.attach).not.toHaveBeenCalled()
      for (const writer of writers) expect(run.deps.registry[writer], writer).not.toHaveBeenCalled()
    })

    it('onObserved writes only what differs: over a row that records the observation it looks and binds, and writes nothing', async () => {
      const current = settled()
      const run = over(current)
      // The bypass is told each time: the registry writes it only when it changed (registry.ts `setBypassPermission`).
      const writes = writers.filter(writer => writer !== 'setBypassPermission')
      await run.handlers.onObserved(seen(), current)
      for (const writer of writes) expect(run.deps.registry[writer], writer).not.toHaveBeenCalled()
      expect(run.deps.registry.setBypassPermission).toHaveBeenCalledExactlyOnceWith('a1', false)
      expect(run.deps.attach).toHaveBeenCalledExactlyOnceWith(current)
      expect(run.deps.bindObservedAgent).toHaveBeenCalledWith(seen())
      // Each differing field is written, and only it.
      await run.handlers.onObserved(seen({ args: 'claude --permission-mode plan' }), current)
      expect(run.deps.registry.setPermissionMode).toHaveBeenCalledExactlyOnceWith('a1', 'plan')
      for (const writer of writes.filter(writer => writer !== 'setPermissionMode')) expect(run.deps.registry[writer], writer).not.toHaveBeenCalled()
    })

    // The next pass within the activity period, not at the backstop: a session repair still sweeping, an OpenClaw pane
    // that waits (bind.ts).
    it('onObserved and onDiscovered answer soon when the bind does', async () => {
      const run = setup({ bindObservedAgent: vi.fn(async () => 'soon' as const) })
      run.rows.set('a1', row())
      await expect(run.handlers.onObserved(seen(), row())).resolves.toBe('soon')
      // Woken, with and without a conversation.
      await expect(run.handlers.onObserved(seen(), row({ active: false }))).resolves.toBe('soon')
      run.rows.set('a1', row({ sessionId: '' }))
      await expect(run.handlers.onObserved(seen(), row({ active: false, sessionId: '' }))).resolves.toBe('soon')
      // Its grid moved.
      await expect(run.handlers.onObserved(seen({ grid: grid('g2') } as Partial<DiscoveredTerminalAgent>), row())).resolves.toBe('soon')
      vi.mocked(run.deps.registry.openProcessAgent).mockResolvedValueOnce({ entry: row({ agentId: 'new' }), isNew: true, evicted: [] } as never)
      await expect(run.handlers.onDiscovered(seen())).resolves.toBe('soon')
      expect(run.deps.bindObservedAgent).toHaveBeenCalledTimes(5)
    })
  })

  describe('a row whose engine exited', () => {
    it('says once that an agent waits for its engine, and keeps nothing of one that is gone (#6146)', async () => {
      const run = setup(), absent = 'engine process absent after 2 confirmed scans'
      paneState.mockResolvedValue({ dead: false, exitStatus: null, command: 'zsh', engineExit: null })
      const waits = (agentId: string) => row({ agentId, processIdentity: null, awaitsEngine: true })
      const said = () => vi.mocked(console.log).mock.calls.map(([line]) => String(line)).filter(line => line.includes('waits for its engine'))
      const one = waits('a1'), two = waits('a2')
      run.rows.set('a1', one); run.rows.set('a2', two)
      await run.handlers.onDormant(one, absent)
      await run.handlers.onDormant(one, absent)
      expect(said()).toEqual(['[discovery] a1 waits for its engine · claude'])
      run.rows.delete('a1')
      await run.handlers.onDormant(two, absent)
      // Said again: the first wait went with its agent.
      run.rows.set('a1', one)
      await run.handlers.onDormant(one, absent)
      expect(said()).toEqual(['a1', 'a2', 'a1'].map(id => `[discovery] ${id} waits for its engine · claude`))
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
    })

    it('keeps its conversation, letting go of input, questions and the heartbeat', async () => {
      const run = setup()
      const exited = row({ resumeOnly: true } as Partial<RegisteredSession>)
      await run.handlers.onDormant(exited, 'engine process absent after 2 confirmed scans')
      expect(run.deps.invalidateTerminalControl).toHaveBeenCalledWith('a1')
      expect(run.deps.input.forget).toHaveBeenCalledWith('a1')
      expect(run.deps.deviceInput.forget).toHaveBeenCalledWith('a1')
      expect(run.deps.questionWatcher.stop).toHaveBeenCalledWith('s1')
      expect(run.deps.stopHeartbeat).toHaveBeenCalledWith('s1')
      expect(run.deps.retainExitedSession).toHaveBeenCalledWith(exited, true, expect.any(Object), { dormant: true })
      expect(run.deps.stoppedAgents.finishResume).toHaveBeenCalledWith('a1')
    })

    it('keeps the conversation of an agent that was not a resume, with nothing to finish', async () => {
      const run = setup()
      await run.handlers.onDormant(row(), 'engine process absent after 2 confirmed scans')
      expect(run.deps.retainExitedSession).toHaveBeenCalledWith(row(), true, expect.any(Object), { dormant: true })
      expect(run.deps.stoppedAgents.finishResume).not.toHaveBeenCalled()
    })

    // Every row loads inactive at the core's start (core/main.ts). An engine that died while the core was down stays on
    // its inactive row: this guard keeps it from a retain, which would tell its exit as a stop mid-turn (#5545).
    it('an engine found gone on an inactive row, as every row is at the core\'s start, is never retained', async () => {
      const run = setup()
      const gone = row({ active: false, launch: { state: 'ready' } } as Partial<RegisteredSession>)
      run.rows.set('a1', gone)
      await run.handlers.onDormant(gone, 'engine process absent after 2 confirmed scans')
      await settle()
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
      expect(run.deps.input.forget).not.toHaveBeenCalled()
    })

    describe('an OpenClaw that left before it bound a session', () => {
      const tokenless = readFileSync(join(import.meta.dirname, '../../engines/openclaw/__fixtures__/screen-no-token.txt'), 'utf8')
      const noToken = { state: 'failed', error: 'OPENCLAW_NO_TOKEN', detail: OPENCLAW_STATES.noToken }
      const paneShowing = (screen: Awaited<ReturnType<TerminalBackend['capture']>>) => {
        const capture = vi.fn(async () => screen)
        const backend = { paneState, capture } as unknown as TerminalBackend
        return { capture, terminals: { backendFor: vi.fn(() => backend) } }
      }

      it('for want of a Gateway token fails its launch, saying what to run, and is not retained', async () => {
        const { capture, terminals } = paneShowing({ state: 'succeeded', value: tokenless })
        vi.spyOn(paneServers, 'of').mockReturnValue('41:9')
        const run = setup({ terminals })
        const starting = row({ engine: 'openclaw', sessionId: '', launch: { state: 'starting' } } as Partial<RegisteredSession>)
        run.rows.set('a1', starting)
        await run.handlers.onObserved(seen({ engine: 'openclaw', args: 'openclaw' }), starting)
        const running = structuredClone(run.rows.get('a1')!)
        expect(running).toMatchObject({ active: true, launch: { state: 'ready' } })
        const failed = { ...running, active: false, launch: noToken } as RegisteredSession
        vi.mocked(run.deps.registry.setLaunch).mockReturnValueOnce(failed)
        await run.handlers.onDormant(running, 'engine process absent after 2 confirmed scans')
        expect(capture).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%0' }, undefined, '41:9')
        expect(run.deps.registry.setLaunch).toHaveBeenCalledExactlyOnceWith('a1', noToken)
        expect(run.deps.announceSession).toHaveBeenLastCalledWith(failed)
        expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
        expect(run.deps.input.forget).toHaveBeenCalledWith('a1')
        // Failed into a row the registry no longer has: nothing to announce.
        vi.mocked(run.deps.announceSession).mockClear()
        await run.handlers.onDormant(running, 'engine process absent after 2 confirmed scans')
        expect(run.deps.announceSession).not.toHaveBeenCalled()
        expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
      })

      it('for any other reason is retained as before, as is one whose pane cannot be read', async () => {
        const agent = row({ engine: 'openclaw', sessionId: '', launch: { state: 'ready' } } as Partial<RegisteredSession>)
        const screens = [paneShowing({ state: 'succeeded', value: 'error: unknown option' }).terminals,
          paneShowing({ state: 'failed', reason: 'unavailable' }).terminals, { backendFor: vi.fn(() => undefined) }]
        for (const terminals of screens) {
          const run = setup({ terminals })
          run.rows.set('a1', agent)
          await run.handlers.onDormant(agent, 'engine process absent after 2 confirmed scans')
          expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
          expect(run.deps.retainExitedSession).toHaveBeenCalledOnce()
        }
        // A bound session is kept as every engine's: its pane is not read.
        const { capture, terminals } = paneShowing({ state: 'succeeded', value: tokenless })
        const run = setup({ terminals })
        await run.handlers.onDormant(row({ engine: 'openclaw', sessionId: 'agent:main:harness-a1' }), 'engine process absent after 2 confirmed scans')
        expect(capture).not.toHaveBeenCalled()
        expect(run.deps.retainExitedSession).toHaveBeenCalledOnce()
      })

      it('changed while its pane was read is left as it is', async () => {
        const { capture, terminals } = paneShowing({ state: 'succeeded', value: tokenless })
        const run = setup({ terminals })
        const agent = row({ engine: 'openclaw', sessionId: '', launch: { state: 'ready' } } as Partial<RegisteredSession>)
        run.rows.set('a1', agent)
        capture.mockImplementationOnce(async () => {
          run.rows.set('a1', { ...agent, launch: { state: 'starting' } })
          return { state: 'succeeded', value: tokenless }
        })
        await run.handlers.onDormant(agent, 'engine process absent after 2 confirmed scans')
        expect(run.deps.registry.setLaunch).not.toHaveBeenCalled()
        expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
        expect(run.deps.announceSession).not.toHaveBeenCalled()
      })
    })

    it('leaves a dormant row alone, and puts a launch that is still starting to sleep instead', async () => {
      const run = setup()
      await run.handlers.onDormant(row({ active: false }), 'engine process absent after 2 confirmed scans')
      expect(run.deps.invalidateTerminalControl).not.toHaveBeenCalled()
      const starting = row({ sessionId: '', launch: { state: 'starting' } } as Partial<RegisteredSession>)
      await run.handlers.onDormant(starting, 'engine process absent after 2 confirmed scans')
      expect(run.deps.questionWatcher.stop).not.toHaveBeenCalled()
      expect(run.deps.registry.setActive).toHaveBeenCalledWith('a1', false)
      expect(run.deps.announceSession).toHaveBeenCalledWith(starting)
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
    })

    // Its own server has ended, and a shell runs in the next one's pane of that number.
    it.each([['on record', '41:9', true], ['it waits on, none on record', undefined, '41:9']] as const)(
      'keeps no agent waiting for an engine in the next server\'s pane: the server %s', async (_which, record, awaitsEngine) => {
        vi.spyOn(paneServers, 'of').mockReturnValue(record)
        paneState.mockImplementation(async (_pane, server) => server === '41:9' ? 'gone' : { dead: false, exitStatus: null, command: 'zsh', engineExit: null })
        const waits = row({ awaitsEngine })
        const absent = setup()
        absent.rows.set('a1', waits)
        await absent.handlers.onDormant(waits, 'engine process absent after 2 confirmed scans')
        expect(absent.deps.retainExitedSession).toHaveBeenCalledOnce()
        const another = setup()
        another.rows.set('a1', waits)
        expect(await another.handlers.onObserved(seen(), waits)).toBe('soon')
        expect(another.deps.retainExitedSession).toHaveBeenCalledOnce()
        expect(another.deps.registry.updateProcessIdentity).not.toHaveBeenCalled()
      })

    it('holds a failed resume while its pane may still be about to launch the engine', async () => {
      vi.spyOn(paneServers, 'of').mockReturnValue('41:9')
      const run = setup()
      const failed = row({ resumeOnly: true, tmuxPane: '%0', runtimes: [{ backend: 'tmux', paneId: '%0' }], launch: { state: 'failed' } } as Partial<RegisteredSession>)
      await run.handlers.onDormant(failed, 'engine process absent after 2 confirmed scans') // the pane is gone: the reconciler's to remove
      // tmux could not be asked, as when the daemon's event loop was held: no news either way.
      paneState.mockResolvedValueOnce('unknown')
      await run.handlers.onDormant(failed, 'engine process absent after 2 confirmed scans')
      paneState.mockResolvedValueOnce({ dead: false, engineExit: null } as never)
      await run.handlers.onDormant(failed, 'engine process absent after 2 confirmed scans') // a live shell, no engine exit
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
      paneState.mockResolvedValueOnce({ dead: true, engineExit: null } as never)
      await run.handlers.onDormant(failed, 'engine process absent after 2 confirmed scans')
      paneState.mockResolvedValueOnce({ dead: false, engineExit: 1 } as never)
      await run.handlers.onDormant(failed, 'engine process absent after 2 confirmed scans')
      expect(run.deps.retainExitedSession).toHaveBeenCalledTimes(2)
      expect(run.deps.terminals.backendFor).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%0' })
      expect(paneState).toHaveBeenCalledWith({ backend: 'tmux', paneId: '%0' }, '41:9')
    })

    it('holds a failed resume whose pane has no tmux server on record, with nothing asked by its number', async () => {
      vi.spyOn(paneServers, 'of').mockReturnValue(undefined)
      const run = setup()
      paneState.mockResolvedValue({ dead: true, engineExit: null } as never)
      await run.handlers.onDormant(row({ resumeOnly: true, tmuxPane: '%0', runtimes: [{ backend: 'tmux', paneId: '%0' }], launch: { state: 'failed' } } as Partial<RegisteredSession>), 'engine process absent after 2 confirmed scans')
      expect(paneState).not.toHaveBeenCalled()
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
    })

    it('asks a failed resume\'s own backend about its pane, never tmux about a ptyhost pane\'s id', async () => {
      const run = setup({ terminals: { backendFor: vi.fn(() => undefined) } })
      const pty = { backend: 'ptyhost' as const, instance: 'p1', paneId: '%0' }
      await run.handlers.onDormant(row({ resumeOnly: true, tmuxPane: '%0', runtimes: [pty], launch: { state: 'failed' } } as Partial<RegisteredSession>), 'engine process absent after 2 confirmed scans')
      expect(run.deps.terminals.backendFor).toHaveBeenCalledExactlyOnceWith(pty)
      expect(paneState).not.toHaveBeenCalled()
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
    })

    it('holds a failed resume whose pane no configured backend can read', async () => {
      const run = setup({ terminals: { backendFor: vi.fn(() => undefined) } })
      await run.handlers.onDormant(row({ resumeOnly: true, tmuxPane: '%0', runtimes: [{ backend: 'tmux', paneId: '%0' }], launch: { state: 'failed' } } as Partial<RegisteredSession>), 'engine process absent after 2 confirmed scans')
      expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
      expect(paneState).not.toHaveBeenCalled()
    })
  })

  it('removes a row whose pane is gone, unless restore never ran this boot', () => {
    const run = setup()
    run.handlers.onRemoved(row(), 'terminal runtime absent after 2 confirmed scans')
    expect(run.deps.forgetSession).toHaveBeenCalledWith('a1', { force: true, captured: row(), authority: STOPS })
    run.degrade()
    run.handlers.onRemoved(row(), 'terminal runtime absent after 2 confirmed scans')
    expect(run.deps.forgetSession).toHaveBeenCalledTimes(1)
    expect(run.deps.registry.setActive).toHaveBeenCalledWith('a1', false)
    expect(run.deps.announceSession).toHaveBeenCalled()
  })

  // The tmux server holding every agent ended (#5407). Retired as closed, every agent's `agent_deleted` closed every
  // tab's panes on the desk. Each is saved instead, and the windows told so: the pane says Stopped, with Open.
  it('saves a row whose pane ended with its terminal server, and tells the windows it is saved, not deleted', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const saved = { ...row(), active: false }
    const run = setup({ stoppedAgents: { finishResume: vi.fn(), get: vi.fn(() => saved), list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) } })
    await run.handlers.onRemoved(row(), 'terminal server gone')
    expect(run.deps.forgetSession).toHaveBeenCalledWith('a1', { force: true, captured: row(), keepViews: true, authority: STOPS })
    expect(run.deps.stoppedAgents.get).toHaveBeenCalledWith('a1')
    expect(run.deps.publishStoppedAgent).toHaveBeenCalledWith(saved)
    expect(run.deps.send).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('[discovery] a1 saved · terminal server gone')
    // A held launch and a row restore never rebuilt stay as they are, whatever took the pane.
    const held = row({ launch: { state: 'held', service: 'store', detail: 'Waiting for preparation.' } })
    await run.handlers.onRemoved(held, 'terminal server gone')
    run.degrade()
    await run.handlers.onRemoved(row(), 'terminal server gone')
    expect(run.deps.forgetSession).toHaveBeenCalledTimes(1)
    expect(run.deps.publishStoppedAgent).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  // What a look sees as the core stops is mostly the computer going down: its terminal server and its engines end too
  // (#6415). The next core looks again.
  describe('as the core stops', () => {
    const over = () => {
      let stopping = false
      const run = setup({ stopping: () => stopping })
      return { run, stop: () => { stopping = true } }
    }
    const untouched = (run: ReturnType<typeof setup>) => {
      for (const call of [run.deps.forgetSession, run.deps.publishStoppedAgent, run.deps.send, run.deps.sendCommander, run.deps.registry.setActive]) {
        expect(call).not.toHaveBeenCalled()
      }
    }

    it.each([['claude', 'terminal server gone'], ['claude', 'terminal runtime absent after 2 confirmed scans'], ['terminal', 'terminal server gone']] as const)(
      'neither saves nor removes one whose pane is gone: %s, %s', async (engine, reason) => {
        const { run, stop } = over()
        stop()
        await run.handlers.onRemoved(row({ engine } as Partial<RegisteredSession>), reason)
        untouched(run)
      })

    it('saves nobody when it is told to stop while the engine\'s process is looked for', async () => {
      const { run, stop } = over()
      let answer!: (state: { state: 'gone'; reason: string }) => void
      vi.mocked(checkPidRuntime).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }) as never)
      const look = run.handlers.onRemoved(row(), 'terminal server gone')
      stop()
      answer({ state: 'gone', reason: 'fixture' })
      await look
      untouched(run)
    })

    it.each(['terminal server gone', 'terminal runtime absent after 2 confirmed scans'] as const)(
      'takes back a removal not yet written when it is told to stop: %s', async (reason) => {
        const { run, stop } = over()
        vi.mocked(run.deps.forgetSession).mockImplementationOnce(async (_id, options) => {
          expect(options?.authority?.current?.()).toBe(true)
          stop()
          expect(options?.authority?.current?.()).toBe(false)
          throw new Error('refused')
        })
        await expect(run.handlers.onRemoved(row(), reason)).rejects.toThrow('refused')
        for (const call of [run.deps.publishStoppedAgent, run.deps.send, run.deps.sendCommander]) expect(call).not.toHaveBeenCalled()
      })
  })

  describe('a pane that ended with its terminal server', () => {
    const removedAsBefore = (run: ReturnType<typeof setup>, agent: RegisteredSession) => {
      expect(run.deps.forgetSession).toHaveBeenCalledExactlyOnceWith(agent.agentId, { force: true, captured: agent, authority: STOPS })
      expect(run.deps.publishStoppedAgent).not.toHaveBeenCalled()
    }
    beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}) })
    afterEach(() => vi.restoreAllMocks())

    // A person's `exit` in the last shell pane ends the server too (a shell pane is not kept when its process
    // exits): that pane was closed, and nothing is left to Open.
    it('retires a shell as before', async () => {
      const run = setup()
      const shell = row({ engine: 'terminal', sessionId: '' } as Partial<RegisteredSession>)
      await run.handlers.onRemoved(shell, 'terminal server gone')
      removedAsBefore(run, shell)
    })

    const running = (over: Partial<RegisteredSession> = {}) =>
      row({ processIdentity: { pid: 42, startMarker: 'now', executable: 'claude' }, ...over } as Partial<RegisteredSession>)
    const keptAsItIs = (run: ReturnType<typeof setup>, agent: RegisteredSession) => {
      expect(run.deps.forgetSession).not.toHaveBeenCalled()
      expect(run.deps.send).not.toHaveBeenCalled()
      expect(run.deps.sendCommander).not.toHaveBeenCalled()
      expect(run.deps.registry.setActive).toHaveBeenCalledWith(agent.agentId, false)
      expect(run.deps.announceSession).toHaveBeenCalledWith(agent)
    }

    // An engine still exiting as its server ends reads as running: the agent was retired at once, and its pane left the
    // tab (#5708). It stays as it is for one more look, which the pass that reaches it next makes, whatever that pass's
    // reason: a new server that answered meanwhile makes it no less a pane that ended with its server.
    it.each(['terminal server gone', 'terminal runtime absent after 2 confirmed scans'] as const)(
      'keeps an agent whose engine runs at the first look, and saves it once its engine is gone at the second: %s', async (second) => {
        const saved = { ...row(), active: false }
        const run = setup({ stoppedAgents: { finishResume: vi.fn(), get: vi.fn(() => saved), list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) } })
        const agent = running()
        run.rows.set(agent.agentId, agent)
        vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state: 'alive' })
        await expect(run.handlers.onRemoved(agent, 'terminal server gone')).resolves.toBe('soon')
        keptAsItIs(run, agent)
        vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state: 'gone', reason: 'fixture' })
        await run.handlers.onRemoved(agent, second)
        expect(run.deps.forgetSession).toHaveBeenCalledExactlyOnceWith('a1', { force: true, captured: agent, keepViews: true, authority: STOPS })
        expect(run.deps.publishStoppedAgent).toHaveBeenCalledWith(saved)
        expect(run.deps.send).not.toHaveBeenCalled()
        expect(console.log).toHaveBeenCalledWith('[discovery] a1 saved at a second look · terminal server gone')
      })

    // One that outlives its server by a whole look is not exiting: it runs on, as when the socket of a server that runs was
    // removed, and Open would start a second one on the same conversation. Retired as before, once, at the second look.
    it.each(['alive', 'unknown'] as const)('retires an agent whose engine process is %s at both looks, once, at the second', async (state) => {
      const run = setup()
      const agent = running()
      run.rows.set(agent.agentId, agent)
      vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state, reason: 'fixture' } as never)
      await run.handlers.onRemoved(agent, 'terminal server gone')
      keptAsItIs(run, agent)
      vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state, reason: 'fixture' } as never)
      await expect(run.handlers.onRemoved(agent, 'terminal server gone')).resolves.toBeUndefined()
      expect(checkPidRuntime).toHaveBeenLastCalledWith(agent)
      removedAsBefore(run, agent)
    })

    // What is kept for a second look is only the rows still in the registry: one decided elsewhere meanwhile (deleted,
    // or its pane taken) is not remembered.
    it('forgets a kept agent that left the registry before its second look', async () => {
      const run = setup()
      const agent = running(), other = running({ agentId: 'a2' })
      run.rows.set(agent.agentId, agent)
      vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state: 'alive' })
      await run.handlers.onRemoved(agent, 'terminal server gone')
      run.rows.delete(agent.agentId)
      run.rows.set(other.agentId, other)
      vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state: 'alive' })
      await run.handlers.onRemoved(other, 'terminal server gone')
      // The same row again, with the same process: a first look, not a second.
      run.rows.set(agent.agentId, agent)
      vi.mocked(checkPidRuntime).mockResolvedValueOnce({ state: 'alive' })
      await expect(run.handlers.onRemoved(agent, 'terminal server gone')).resolves.toBe('soon')
      expect(run.deps.forgetSession).not.toHaveBeenCalled()
    })

    it('does not hold the pass for the saved announcement', async () => {
      const run = setup({ stoppedAgents: { finishResume: vi.fn(), get: vi.fn(() => row()), list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) },
        publishStoppedAgent: vi.fn(() => new Promise<void>(() => {})) })
      let done = false
      void run.handlers.onRemoved(row(), 'terminal server gone').then(() => { done = true })
      await settle()
      expect(done).toBe(true)
      expect(run.deps.publishStoppedAgent).toHaveBeenCalledOnce()
    })

    it('keeps it saved when the saved announcement fails, and says so', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup({ stoppedAgents: { finishResume: vi.fn(), get: vi.fn(() => row()), list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) },
        publishStoppedAgent: vi.fn(async () => { throw new Error('fixture') }) })
      await expect(run.handlers.onRemoved(row(), 'terminal server gone')).resolves.toBeUndefined()
      await settle()
      expect(run.deps.forgetSession).toHaveBeenCalledWith('a1', { force: true, captured: row(), keepViews: true, authority: STOPS })
      expect(run.deps.send).not.toHaveBeenCalled()
      expect(run.deps.sendCommander).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith('[discovery] a1 saved, not announced · Error')
    })

    it.each(['missing', 'unreadable'] as const)('closes its views as before when its saved record is %s', async (fault) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const get = vi.fn(() => { if (fault === 'unreadable') throw new Error('fixture'); return null })
      const run = setup({ stoppedAgents: { finishResume: vi.fn(), get, list: vi.fn(() => []), remove: vi.fn(), resumeReservedAt: vi.fn(() => null) } })
      await run.handlers.onRemoved(row(), 'terminal server gone')
      expect(run.deps.forgetSession).toHaveBeenCalledWith('a1', { force: true, captured: row(), keepViews: true, authority: STOPS })
      expect(run.deps.publishStoppedAgent).not.toHaveBeenCalled()
      expect(run.deps.send).toHaveBeenCalledExactlyOnceWith({ type: 'agent_deleted', payload: { agentId: 'a1', retained: true } })
      expect(run.deps.sendCommander).toHaveBeenCalledExactlyOnceWith({ type: 'agent_deleted', payload: { agentId: 'a1' } })
      expect(warn).toHaveBeenCalledWith('[discovery] a1 saved, its saved record unreadable; its views close')
    })
  })

  it('keeps only the rows restore could not look at, and retires any other whose pane is gone', () => {
    // One row restore could not survey (a `ps` that timed out at boot) used to stop every pane closed
    // outside the app from being retired, for as long as the core ran.
    const run = setup()
    run.degrade('a2')
    run.handlers.onRemoved(row(), 'terminal runtime absent after 2 confirmed scans')
    expect(run.deps.forgetSession).toHaveBeenCalledWith('a1', { force: true, captured: row(), authority: STOPS })
    run.handlers.onRemoved({ ...row(), agentId: 'a2' }, 'terminal runtime absent after 2 confirmed scans')
    expect(run.deps.forgetSession).toHaveBeenCalledTimes(1)
    expect(run.deps.registry.setActive).toHaveBeenCalledWith('a2', false)
  })

  it('never archives a held conversation when its waiting shell or engine is absent', async () => {
    const run = setup()
    const held = row({ launch: { state: 'held', service: 'store', detail: 'Waiting for preparation.' } })
    await run.handlers.onDormant(held, 'engine process absent after 2 confirmed scans')
    run.handlers.onRemoved(held, 'terminal runtime absent after 2 confirmed scans')
    expect(run.deps.retainExitedSession).not.toHaveBeenCalled()
    expect(run.deps.forgetSession).not.toHaveBeenCalled()
    expect(run.deps.registry.setActive).toHaveBeenCalledWith('a1', false)
    expect(run.deps.announceSession).toHaveBeenCalledWith(held)
  })

  it('records whether a row\'s terminal is available, announcing it when it becomes so', () => {
    const run = setup()
    run.handlers.onTerminalAvailability(row(), true)
    expect(run.deps.registry.setTerminalAvailable).toHaveBeenCalledWith('a1', true)
    expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
    vi.mocked(run.deps.registry.terminalAvailable).mockReturnValue(true)
    run.handlers.onTerminalAvailability(row(), true)
    run.handlers.onTerminalAvailability(row(), false)
    expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
  })

  describe('a shell row whose pane is live', () => {
    const shell = (over: Partial<RegisteredSession> = {}) => row({ engine: 'terminal', active: false, ...over } as Partial<RegisteredSession>)

    // A shell has no engine process, so no observation ever reactivates it after the core's start marks every row dormant:
    // its live pane, on whichever pty host serves it, is the only evidence there is.
    it('is active again, and announced as such', () => {
      const run = setup()
      const dormant = shell()
      run.rows.set(dormant.agentId, dormant)
      vi.mocked(run.deps.registry.terminalAvailable).mockReturnValue(true)
      run.handlers.onTerminalAvailability(dormant, true)
      expect(run.deps.registry.setActive).toHaveBeenCalledWith('a1', true)
      expect(run.deps.announceSession).toHaveBeenCalledTimes(1)
    })

    it('is left alone when already active, held or failed, or when its pane is not live', () => {
      const run = setup()
      for (const over of [{ active: true }, { launch: { state: 'held' } }, { launch: { state: 'failed' } }]) {
        const r = shell(over as Partial<RegisteredSession>)
        run.rows.set(r.agentId, r)
        run.handlers.onTerminalAvailability(r, true)
      }
      run.handlers.onTerminalAvailability(shell(), false)
      expect(run.deps.registry.setActive).not.toHaveBeenCalled()
    })

    it('is not reactivated for an engine row, which its process observation owns', () => {
      const run = setup()
      const engine = row({ active: false })
      run.rows.set(engine.agentId, engine)
      run.handlers.onTerminalAvailability(engine, true)
      expect(run.deps.registry.setActive).not.toHaveBeenCalled()
    })
  })
})

it('cannot promote an unadmitted external waiting pane into a live engine', async () => {
  const test = setup()
  const pending = row({ active: false, sessionId: '', externalResume: { phase: 'waiting' } as RegisteredSession['externalResume'] })
  test.rows.set(pending.agentId, pending)
  await test.handlers.onObserved(seen(), pending)
  expect(test.deps.registry.updateRuntimes).not.toHaveBeenCalled()
  expect(test.deps.registry.updateProcessIdentity).not.toHaveBeenCalled()
  expect(test.deps.registry.setLaunch).not.toHaveBeenCalled()
  expect(test.deps.bindObservedAgent).not.toHaveBeenCalled()
})

// A pass can read the new CODEX_HOME off the rollout its process holds open before the engine's hook has run. Over the
// registry itself: filled then, the row would name the new home with the transcript of the old one.
describe('a Codex on its way to another home', () => {
  const id = '33333333-3333-4333-8333-333333333333', pane = { backend: 'tmux' as const, paneId: '%71' }
  const started = { pid: 7102, startMarker: 'new', executable: 'codex' }, codexHome = env.CODEX_HOME
  let root = ''
  afterEach(async () => {
    for (const entry of registry.list()) await removeRegistryAgent(registry, entry.agentId)
    await registry.flush()
    env.CODEX_HOME = codexHome
    rmSync(root, { recursive: true, force: true })
  })

  it.each(['onObserved', 'onDiscovered'] as const)('keeps its agent, and its home and transcript together, until its hook: %s', async pass => {
    root = mkdtempSync(join(tmpdir(), 'discovery-home-'))
    const rollout = (home: string) => join(root, home, 'sessions', `rollout-${id}.jsonl`)
    for (const home of ['old', 'new']) {
      mkdirSync(join(root, home, 'sessions'), { recursive: true })
      writeFileSync(rollout(home), JSON.stringify({ type: 'session_meta', payload: { id, cwd: root, source: 'cli' } }) + '\n')
    }
    env.CODEX_HOME = join(root, 'old')
    const hook = (home: string, processIdentity: typeof started) => registry.register({ engine: 'codex', sessionId: id, transcriptPath: rollout(home),
      cwd: root, runtimes: [pane], processIdentity }, { verifiedNativeSource: true })
    const { agentId } = (await registry.openPendingAgent({ engine: 'codex', runtimes: [pane], cwd: root }))!
    const before = { ...started, pid: 7101, startMarker: 'old' }
    registry.updateProcessIdentity(agentId, before)
    expect(await hook('old', before)).not.toBeNull()
    expect(await registry.beginHomeRestart(agentId, '11111111-1111-1111-1111-111111111111',
      { home: join(root, 'new'), transcriptPath: rollout('new') })).not.toBeNull()

    vi.mocked(resolvePaneEngineProcess).mockResolvedValue(started)
    const observed = seen({ engine: 'codex', cwd: root, runtimes: [pane], primaryRuntimeKey: registry.byAgent(agentId)!.primaryRuntimeKey,
      processIdentity: started, args: 'codex', codexHome: join(root, 'new') })
    const { handlers } = setup({ registry })
    for (let look = 0; look < 2; look++) {
      if (pass === 'onObserved') await handlers.onObserved(observed, registry.byAgent(agentId)!)
      else await handlers.onDiscovered(observed)
      expect(registry.list()).toHaveLength(1)
      expect(registry.byAgent(agentId)).toMatchObject({ processIdentity: started, codexHome: null, transcriptPath: rollout('old'),
        launch: { state: 'ready', home: { home: join(root, 'new') } } })
    }
    expect(await hook('new', started)).not.toBeNull()
    expect(registry.byAgent(agentId)).toMatchObject({ codexHome: join(root, 'new'), transcriptPath: rollout('new') })
  })
})
