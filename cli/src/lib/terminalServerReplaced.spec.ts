/**
 * A terminal window opens on its own agent's pane alone, across a tmux server that ends and another that takes its
 * place: the new one numbers its panes from %0 again, and until discovery retires the agent its row still names %0.
 *
 * A real, private tmux (testing/isolatedTmux.ts), and the daemon's own registry, backend, coordinator, stream manager,
 * discovery passes and their handlers. What a control client does with each answer of its server: tmuxStream.server.spec.ts.
 */
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngine } from '../engines/types.js'
import { createDiscoveryHandlers, type DiscoveryDeps } from '../core/agents/discovery.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { killServer } from '../testing/spawnedRuns.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { createAndRegisterPane } from './createAgentPane.js'
import { paneServers } from './paneServers.js'
import { processRows } from './processTable.js'
import { registry, type RegisteredSession } from './registry.js'
import { restoreAgents } from './restoreAgents.js'
import { restoreTerminals } from './restoreTerminals.js'
import { probeTerminalAgents } from './terminalAgentDiscovery.js'
import { TerminalAgentReconciler } from './terminalAgentReconciler.js'
import { TerminalBackendCoordinator } from './terminalBackendCoordinator.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from './terminalBinary.js'
import { processIdentityOf } from './terminalRuntime.js'
import { TerminalStreamManager } from './terminalStreamManager.js'
import type { TmuxRuntimeRef } from './terminalTypes.js'
import { listTmuxPanes } from './tmuxAgentDiscovery.js'
import { TmuxBackend } from './tmuxBackend.js'
import { resetTmuxVersionCache } from './tmuxVersion.js'

describe.skipIf(!resolveBinaryOnPath('tmux'))('a terminal window opens on its own agent\'s pane alone', () => {
  let tmux: IsolatedTmux
  let backend: TmuxBackend
  let reconciler: TerminalAgentReconciler
  let managers: TerminalStreamManager[]
  let saved: string[]
  let looks: number
  let agents: string[]
  let terminals: TerminalBackendCoordinator
  /** Whether the process list can be read. */
  let readable: boolean

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    resetTmuxVersionCache()
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', tmux.root)
    // The first client starts the server: with the fixture's environment, not the worker's.
    await tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600')
    managers = []
    saved = []
    agents = []
    looks = 0
    readable = true
    backend = new TmuxBackend(undefined, () => 'daemon-a', () => {})
    terminals = new TerminalBackendCoordinator([backend], ['tmux'], { look: () => { looks++; return reconciler.look() } })
    reconciler = discovery()
    // As the core wires it (core/main.ts): an agent's windows are asked for again on a pane that went to another.
    paneServers.onMoved = (agentId, runtime) => { for (const manager of managers) void manager.retarget(agentId, runtime) }
  })

  /** The daemon's discovery. [deferUntilStart]: as a core that starts has it, nothing looked at before restore is done. */
  function discovery(deferUntilStart = false): TerminalAgentReconciler {
    return new TerminalAgentReconciler({
      deferUntilStart,
      probe: async (hints) => {
        const seen = await probeTerminalAgents([backend], ['tmux'], process.pid, hints)
        return readable ? seen : { ...seen, processTableAvailable: false, agents: [], paneProcesses: new Map() }
      },
      current: () => registry.list(), backends: [backend], backendOrder: ['tmux'],
      transaction: (apply) => registry.transaction(apply),
      ...createDiscoveryHandlers(({
        registry, terminals, attach() {}, taken() {}, announceSession() {}, bindObservedAgent: async () => {}, bindDue: async () => false,
        syncRecapPool() {}, attachSession: async () => true, invalidateTerminalControl() {}, input: { forget() {} }, deviceInput: { forget() {} },
        questionWatcher: { stop() {} }, stopHeartbeat() {}, retainExitedSession: async () => ({ state: 'not-published' }),
        forgetSession: async (_id: string, options?: { captured?: RegisteredSession }) => { await removeRegistryAgent(registry, options!.captured!.agentId); saved.push(options!.captured!.agentId) },
        stoppedAgents: { finishResume() {}, get: () => null, list: () => [], remove() {}, resumeReservedAt: () => null },
        send() {}, sendCommander() {}, publishStoppedAgent: async () => {}, restoreDegraded: () => false,
      } satisfies Partial<Record<keyof DiscoveryDeps, unknown>>) as unknown as DiscoveryDeps),
    })
  }

  afterEach(async () => {
    reconciler.stop()
    paneServers.onMoved = null
    for (const manager of managers) await manager.stop()
    for (const agentId of agents) if (registry.byAgent(agentId)) await removeRegistryAgent(registry, agentId)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await tmux.close()
  })

  /** An agent whose pane runs [command], made as the daemon makes one. */
  async function agent(command: string[], engine: AgentEngine = 'claude'): Promise<RegisteredSession> {
    const made = await createAndRegisterPane({ tmuxBackend: backend, registry, engine, cwd: tmux.root, spawnCwd: tmux.root,
      sessionLabel: `harness-claude-${agents.length + 1}`, argv: () => command })
    if (!made.ok) throw new Error(made.detail)
    agents.push(made.pending.agentId)
    return made.pending
  }
  /** A client's window on [agentId]: what it was told and shown. */
  function client(readOnly = false) {
    const frames: Array<{ type: string; payload: Record<string, unknown> }> = []
    const binary: TerminalBinaryClear[] = []
    const manager = new TerminalStreamManager({ terminals, readOnly, resolveAgent: (id) => registry.byAgent(id), streamingAvailable: true,
      sendTarget: (_connection, type, payload) => { frames.push({ type, payload }); return true },
      sendBinaryTarget: (_connection, frame) => { binary.push(frame); return true } })
    managers.push(manager)
    const said = (type: string) => frames.findLast((frame) => frame.type === type)?.payload
    return {
      said, shown: () => binary.map((frame) => 'bytes' in frame ? Buffer.from(frame.bytes as Uint8Array).toString() : '').join(''),
      open: (agentId: string) => manager.handleFrame('window-1', 'terminal_open',
        { requestId: 'open', protocolVersion: 3, agentId, cols: 90, rows: 20, compression: ['none'] }),
      paste: (text: string) => manager.handleBinary('window-1',
        { kind: TerminalBinaryKind.paste, streamId: String(said('terminal_ready')?.streamId), seq: 0, compressed: false, bytes: Buffer.from(text) }),
    }
  }
  /** The server ends, and another starts, whose first panes have the numbers of the old ones. [crashed]: with no word to
   *  its clients, which a server that is told to end waits for. */
  async function replaceServer(crashed = false): Promise<void> {
    if (crashed) {
      const pid = Number(await tmux.run('display-message', '-p', '#{pid}'))
      process.kill(pid, 'SIGKILL')
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    } else await killServer(tmux.run)
    // A server told to end still answers, with an error, until its last client is gone.
    await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'theirs-0', '-x', '70', '-y', '15', '/bin/sh', '-c', 'echo THEIRS; exec cat'))
    await tmux.run('new-window', '-d', '-t', 'theirs-0', '/bin/sh', '-c', 'echo THEIRS; exec cat')
  }
  const theirs = async (pane: string) => ({
    screen: await tmux.run('capture-pane', '-p', '-t', pane), size: await tmux.run('display-message', '-p', '-t', pane, '#{window_width}x#{window_height}'),
    current: await tmux.run('display-message', '-p', '-t', 'theirs-0', '#{pane_id}'), clients: await tmux.run('list-clients'), buffers: await tmux.run('list-buffers'),
  })
  const UNTOUCHED = { screen: 'THEIRS', size: '70x15', current: '%0', clients: '', buffers: '' }

  it.each([false, true])('closes the window with its server, and never opens it on the next server\'s pane (read only: %s)', async (readOnly) => {
    const row = await agent(['/bin/sh', '-c', 'echo OURS; exec cat'])
    const window = client(readOnly)
    await window.open(row.agentId)
    expect(window.said('terminal_ready')).toMatchObject({ agentId: row.agentId })
    await vi.waitFor(() => expect(window.shown()).toContain('OURS'))

    await replaceServer()
    await vi.waitFor(() => expect(window.said('terminal_closed')).toBeDefined())
    const pane = row.tmuxPane
    await vi.waitFor(async () => expect(await theirs(pane)).toEqual(UNTOUCHED))
    // What a client does about a second later, the row still naming that pane.
    const again = client(readOnly)
    await again.open(row.agentId)
    expect(again.said('terminal_error')).toMatchObject({ code: 'TERMINAL_RUNTIME_UNAVAILABLE' })
    expect([again.said('terminal_ready'), again.shown()]).toEqual([undefined, ''])
    expect(await theirs(pane)).toEqual(UNTOUCHED)
  })

  it('saves the refused agent as stopped at once, not at the next pass that would have come', async () => {
    const row = await agent(['/bin/cat'])
    // Its engine: it runs in the pane now, and ends with the server.
    const pid = await backend.rootProcess(row.runtimes[0] as TmuxRuntimeRef)
    registry.updateProcessIdentity(row.agentId, processIdentityOf((await processRows())!.find((process) => process.pid === pid)!))
    await reconciler.start(600_000)
    await replaceServer()
    await client().open(row.agentId)
    await vi.waitFor(() => expect(saved).toEqual([row.agentId]), { timeout: 12_000, interval: 50 })
  }, 20_000)

  it('pastes nothing into the next server\'s pane while the window has yet to hear its own server ended', async () => {
    const row = await agent(['/bin/cat'])
    const window = client()
    await window.open(row.agentId)
    // The window's tmux client, held: it cannot say that its server ended.
    const held = Number(await tmux.run('list-clients', '-F', '#{client_pid}'))
    expect(held).toBeGreaterThan(1)
    process.kill(held, 'SIGSTOP')
    try {
      await replaceServer(true)
      await window.paste('PRIVATE')
      await vi.waitFor(async () => expect(window.said('terminal_error') || window.said('terminal_closed')
        || (await theirs(row.tmuxPane)).screen !== 'THEIRS').toBeTruthy(), { timeout: 6_000 })
      expect(await theirs(row.tmuxPane)).toEqual(UNTOUCHED)
    } finally {
      try { process.kill(held, 'SIGCONT') } catch { /* it is gone */ }
    }
  }, 20_000)

  it('opens a new agent and a respawned pane at once, with no pass to wait for', async () => {
    const row = await agent(['/bin/sh', '-c', 'echo FIRST; exec cat'])
    const first = client()
    await first.open(row.agentId)
    await vi.waitFor(() => expect(first.shown()).toContain('FIRST'))
    expect((await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { command: ['/bin/sh', '-c', 'echo SECOND; exec cat'] })).state).toBe('succeeded')
    const second = client()
    await second.open(row.agentId)
    await vi.waitFor(() => expect(second.shown()).toContain('SECOND'))
    // On the next server too: an agent made there is on it.
    await replaceServer()
    const next = await agent(['/bin/sh', '-c', 'echo THIRD; exec cat'])
    const third = client()
    await third.open(next.agentId)
    await vi.waitFor(() => expect(third.shown()).toContain('THIRD'))
    expect(looks).toBe(0)
  })

  it('opens an agent from before this core at the pass that sees its pane', async () => {
    const pane = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'harness-claude-kept', '/bin/sh', '-c', 'echo KEPT; exec cat')
    const row = (await registry.openPendingAgent({ engine: 'claude', cwd: tmux.root, runtimes: [{ backend: 'tmux', paneId: pane }] }))!
    agents.push(row.agentId)
    const window = client()
    await window.open(row.agentId)
    await vi.waitFor(() => expect(window.shown()).toContain('KEPT'))
    expect(looks).toBe(1)
  })

  /** An engine's program, which discovery knows by its name, printing [says]. */
  async function engine(says: string): Promise<string[]> {
    const path = join(tmux.root, 'claude')
    await writeFile(path, '#!/bin/sh\necho "$1"\ncat\n')
    await chmod(path, 0o755)
    return [path, says]
  }
  /** [row]'s engine runs in its pane, confirmed. */
  async function running(row: RegisteredSession): Promise<RegisteredSession> {
    const pid = await backend.rootProcess(row.runtimes[0] as TmuxRuntimeRef)
    registry.updateProcessIdentity(row.agentId, processIdentityOf((await processRows())!.find((process) => process.pid === pid)!))
    registry.setLaunch(row.agentId, { state: 'ready' })
    return registry.byAgent(row.agentId)!
  }
  /** What a core that starts does over the rows it kept, in its order: restore, then the opening pass. */
  async function coreStarts(): Promise<void> {
    const own = restoreTerminals({ backendFor: (runtime) => terminals.backendFor(runtime), listTmuxPanes: () => listTmuxPanes('daemon-a'), cwd: tmux.root, label: () => `harness-shell-${agents.length}-${Date.now()}` })
    await restoreAgents({
      registry, ...own, surveyRetryMs: [],
      ...(readable ? {} : { survey: () => ({ livePane: own.survey().livePane!, liveProcess: async () => 'unknown' as const }) }),
      retainStopped: (entry, _alive, authority) => registry.confirmEngineExit(entry.agentId, 'successor', authority),
      buildLaunch: async () => ({ argv: ['/bin/cat'] }), waitingLaunch: () => ({ argv: ['/bin/sh', '-c', 'echo WAITING; exec cat'] }),
      holdRoute: (key, ms) => reconciler.holdRoute(key, ms), releaseRoute: (key) => reconciler.releaseRoute(key),
      triggerHint: async (runtime, name) => { await reconciler.triggerHint(runtime, name) }, log: () => {},
    })
    await reconciler.start(600_000)
    agents = registry.list().map((row) => row.agentId)
  }
  /** The core before this one is gone, and what it held in memory; every row it saved is dormant until it is seen. */
  function coreEnds(): void {
    reconciler.stop()
    paneServers.keep([])
    for (const row of registry.list()) registry.setActive(row.agentId, false)
    reconciler = discovery(true)
  }

  it('opens every window at once after an update, on the tmux that ran through it, and saves nobody as stopped', async () => {
    const working = await running(await agent(await engine('WORKING')))
    const plain = await agent(['/bin/sh', '-c', 'echo PLAIN; exec cat'], 'terminal')
    const exited = await agent(['/bin/sh', '-c', 'echo EXITED; exec cat'])
    registry.updateProcessIdentity(exited.agentId, { ...working.processIdentity!, pid: 999_999 })
    for (const row of [plain, exited]) registry.setLaunch(row.agentId, { state: 'ready' })
    // In a session a person made: not one discovery lists, its agent kept by its own process.
    const pane = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'mine', ...await engine('UNLISTED'))
    const unlisted = await running((await registry.openPendingAgent({ engine: 'claude', cwd: tmux.root, runtimes: [{ backend: 'tmux', paneId: pane }] }))!)
    agents.push(unlisted.agentId)
    coreEnds()
    // One asked for while the core is still starting: it waits for the opening pass.
    const early = client(true)
    const opening = early.open(working.agentId)
    await coreStarts()
    await opening
    await vi.waitFor(() => expect(early.shown()).toContain('WORKING'))
    expect([looks, early.said('terminal_error')]).toEqual([1, undefined])

    const shell = registry.list().find((row) => row.previousAgentId === exited.agentId)!
    for (const [row, says] of [[working, 'WORKING'], [plain, 'PLAIN'], [shell, 'EXITED'], [unlisted, 'UNLISTED']] as const) {
      const window = client()
      await window.open(row.agentId)
      expect([says, window.said('terminal_error')]).toEqual([says, undefined])
      await vi.waitFor(() => expect(window.shown()).toContain(says))
    }
    // None of them had to ask for a pass, and the passes that come save nobody.
    expect(looks).toBe(1)
    for (let pass = 0; pass < 3; pass++) await reconciler.trigger()
    expect(saved).toEqual([])
    expect([working, plain, shell].map((row) => registry.byAgent(row.agentId)?.active)).toEqual([true, true, true])
    // No pass observes the engine of a pane it does not list: kept as it was, its window open.
    expect(registry.byAgent(unlisted.agentId)?.tmuxPane).toBe(pane)
  }, 30_000)

  it('opens no window of a row restore skipped on the pane it made of that number for another', async () => {
    const skipped = await agent(['/bin/cat'])
    const lost = await agent(['/bin/cat'], 'terminal')
    registry.setLaunch(skipped.agentId, { state: 'failed', error: 'FIXTURE', detail: 'fixture' })
    registry.setLaunch(lost.agentId, { state: 'ready' })
    await killServer(tmux.run)
    await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
    coreEnds()
    await coreStarts()
    expect(await tmux.run('capture-pane', '-p', '-t', skipped.tmuxPane)).toContain('WAITING')
    const window = client()
    await window.open(skipped.agentId)
    expect(window.said('terminal_error')).toMatchObject({ code: 'TERMINAL_RUNTIME_UNAVAILABLE' })
    expect([window.said('terminal_ready'), window.shown()]).toEqual([undefined, ''])
  }, 20_000)

  it('ends the window a row has on a pane that turns out to be another\'s, and opens the other\'s, over another core start too', async () => {
    const skipped = await agent(['/bin/cat'], 'terminal')
    registry.setLaunch(skipped.agentId, { state: 'failed', error: 'FIXTURE', detail: 'fixture' })
    const made = await backend.create({ command: await engine('MADE'), label: 'harness-claude-made' })
    if (made.state !== 'succeeded') throw new Error(made.reason)
    // The pane has the number the skipped row says, and a pass sees it before its maker is told of it.
    registry.updateRuntimes(skipped.agentId, [made.runtime])
    paneServers.keep([])
    await reconciler.trigger()
    const window = client(), watching = client(true)
    for (const one of [window, watching]) {
      await one.open(skipped.agentId)
      expect(one.said('terminal_ready')).toBeDefined()
    }
    const maker = await agent(['/bin/cat'])
    paneServers.made(maker.agentId, made.runtime, made.server)
    for (const one of [window, watching]) {
      await vi.waitFor(() => expect(one.said('terminal_closed')).toMatchObject({ reason: 'TERMINAL_RUNTIME_UNAVAILABLE' }))
    }
    const refused = async (): Promise<void> => {
      const again = client()
      await again.open(skipped.agentId)
      expect([again.said('terminal_ready'), again.said('terminal_error') !== undefined]).toEqual([undefined, true])
    }
    await refused()
    const opens = async (): Promise<void> => {
      const own = client()
      await own.open(maker.agentId)
      await vi.waitFor(() => expect(own.shown()).toContain('MADE'))
    }
    // Restore gives the maker its pane, and its engine is seen there. The next core knows neither who made it.
    registry.updateRuntimes(maker.agentId, [made.runtime])
    await running(registry.byAgent(maker.agentId)!)
    await opens()
    await refused()
    coreEnds()
    await coreStarts()
    await opens()
    await refused()
  }, 30_000)

  it('opens every window at once with a process list that cannot be read as the core starts', async () => {
    const working = await running(await agent(await engine('WORKING')))
    const plain = await agent(['/bin/sh', '-c', 'echo PLAIN; exec cat'], 'terminal')
    const ended = await agent(['/bin/sh', '-c', 'echo ENDED; exec cat'])
    registry.updateProcessIdentity(ended.agentId, { ...working.processIdentity!, pid: 999_999 })
    for (const row of [plain, ended]) registry.setLaunch(row.agentId, { state: 'ready' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    coreEnds()
    readable = false
    await coreStarts()
    for (const again of [false, true]) {
      readable = again
      for (const [row, says] of [[ended, 'ENDED'], [plain, 'PLAIN'], [working, 'WORKING']] as const) {
        const window = client()
        await window.open(row.agentId)
        await vi.waitFor(() => expect(window.shown()).toContain(says))
      }
      for (let pass = 0; pass < 3; pass++) await reconciler.trigger()
    }
    expect([looks, saved]).toEqual([0, []])
    warn.mockRestore()
  }, 30_000)

  it('opens the window of a failed launch after a core start, its process gone and its words still on the screen', async () => {
    const row = await agent(['/bin/sh', '-c', 'echo WHAT TO RUN; exec cat'])
    registry.updateProcessIdentity(row.agentId, { ...(await running(await agent(['/bin/cat']))).processIdentity!, pid: 999_999 })
    registry.setLaunch(row.agentId, { state: 'failed', error: 'FIXTURE', detail: 'fixture' })
    coreEnds()
    await coreStarts()
    expect(registry.byAgent(row.agentId)).toMatchObject({ launch: { state: 'failed' }, processIdentity: { pid: 999_999 } })
    for (let open = 0; open < 3; open++) {
      const window = client()
      await window.open(row.agentId)
      await vi.waitFor(() => expect(window.shown()).toContain('WHAT TO RUN'))
    }
    expect(looks).toBe(0)
  }, 20_000)

  it.each([true, false])('opens at the next try when tmux did not answer for a moment, and saves nobody as stopped (server known: %s)', async (known) => {
    const row = await running(await agent(await engine('AWAKE')))
    const server = paneServers.of(row.agentId, row.runtimes[0]!)
    if (!known) paneServers.keep([])
    const pid = Number(await tmux.run('display-message', '-p', '#{pid}'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.kill(pid, 'SIGSTOP')
    const first = client()
    try {
      await first.open(row.agentId)
      // No answer, not another server: the words an open had for it before.
      expect(first.said('terminal_error')?.code).toBe(known ? 'tmux pane metadata is unavailable' : 'TERMINAL_RUNTIME_UNAVAILABLE')
      // The pass the refused window asked for reads nothing either.
      await reconciler.trigger()
    } finally { process.kill(pid, 'SIGCONT') }
    expect(paneServers.of(row.agentId, row.runtimes[0]!)).toBe(known ? server : undefined)
    const again = client()
    await again.open(row.agentId)
    await vi.waitFor(() => expect(again.shown()).toContain('AWAKE'))
    for (let pass = 0; pass < 3; pass++) await reconciler.trigger()
    expect([saved, registry.byAgent(row.agentId)?.active, paneServers.of(row.agentId, row.runtimes[0]!)]).toEqual([[], true, server])
    warn.mockRestore()
  }, 30_000)

  it('has windows that open together, with no server known, wait for the same passes', async () => {
    const rows = [await running(await agent(await engine('ONE'))), await running(await agent(await engine('TWO')))]
    paneServers.keep([])
    const windows = Array.from({ length: 8 }, () => client(true))
    const before = reconciler.passes
    await Promise.all(windows.map((window, index) => window.open(rows[index % 2]!.agentId)))
    for (const [index, window] of windows.entries()) await vi.waitFor(() => expect(window.shown()).toContain(['ONE', 'TWO'][index % 2]))
    // The one the first asked for, and one that began after the last of them asked.
    expect(reconciler.passes - before).toBeLessThanOrEqual(2)
  }, 20_000)
})
