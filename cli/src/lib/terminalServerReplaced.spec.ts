/**
 * A terminal window opens on its own agent's pane alone, across a tmux server that ends and another that takes its
 * place: the new one numbers its panes from %0 again, and until discovery retires the agent its row still names %0.
 *
 * A real, private tmux (testing/isolatedTmux.ts), and the daemon's own registry, backend, coordinator, stream manager,
 * discovery passes and their handlers. What a control client does with each answer of its server: tmuxStream.server.spec.ts.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import type { AgentEngine } from '../engines/types.js'
import { createDiscoveryHandlers, type DiscoveryDeps } from '../core/agents/discovery.js'
import { heldPaneArgv } from '../core/agents/heldLaunches.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { killServer } from '../testing/spawnedRuns.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { createAndRegisterPane } from './createAgentPane.js'
import { paneServers } from './paneServers.js'
import { processRows } from './processTable.js'
import { registry, type AgentLaunch, type RegisteredSession, type RegistryAuthority } from './registry.js'
import { restoreAgents, type RestoreAgentsDeps, type RestoreSummary } from './restoreAgents.js'
import { restoreTerminals } from './restoreTerminals.js'
import { createRetainExitedSession } from './retainExitedSession.js'
import { StoppedAgentStore } from './stoppedAgents.js'
import { probeTerminalAgents } from './terminalAgentDiscovery.js'
import { TerminalAgentReconciler } from './terminalAgentReconciler.js'
import { TerminalBackendCoordinator } from './terminalBackendCoordinator.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from './terminalBinary.js'
import { processIdentityOf } from './terminalRuntime.js'
import { TerminalStreamManager } from './terminalStreamManager.js'
import type { TmuxRuntimeRef } from './terminalTypes.js'
import { listTmuxPanes } from './tmuxAgentDiscovery.js'
import { paneOptionScope } from './tmux.js'
import { TmuxBackend } from './tmuxBackend.js'
import { enterTmuxRoom, tmuxControlGate } from './tmuxControlGate.js'
import { assumeTmuxVersion, resetTmuxVersionCache, tmuxFeatures } from './tmuxVersion.js'

describe.skipIf(!resolveBinaryOnPath('tmux'))('a terminal window opens on its own agent\'s pane alone', () => {
  let tmux: IsolatedTmux
  let backend: TmuxBackend
  let reconciler: TerminalAgentReconciler
  let managers: TerminalStreamManager[]
  let saved: string[]
  let looks: number
  let agents: string[]
  let terminals: TerminalBackendCoordinator
  /** What restore's terminals logged. */
  let said: string[]
  /** Whether the process list can be read. */
  let readable: boolean
  /** Whether the core is stopping. */
  let stopping: boolean
  /** The stopped agents' records. */
  let archive: StoppedAgentStore
  /** What happens as an agent's removal is about to be written. */
  let removing: () => void
  /** Whether an engine that left its pane is retained, as the core does it. */
  let retains: boolean
  /** The processes of this case it stopped, and the servers `tmux.close()` cannot reach. */
  let stopped: number[]
  let unreachable: number[]
  /** Ended with its case: restore's watch of an engine it brought back reads that pane for 10 s more, in the next case too. */
  let caseEnds: AbortController

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    resetTmuxVersionCache()
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    archive = new StoppedAgentStore(join(tmux.root, 'stopped-agents'))
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', tmux.root)
    // The first client starts the server: with the fixture's environment, not the worker's.
    await tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600')
    managers = []
    saved = []
    said = []
    agents = []
    looks = 0
    readable = true
    stopping = false
    removing = () => {}
    retains = false
    stopped = []
    unreachable = []
    caseEnds = new AbortController()
    backend = new TmuxBackend(undefined, () => 'daemon-a', () => {})
    terminals = new TerminalBackendCoordinator([backend], ['tmux'], { look: () => { looks++; return reconciler.look() } })
    reconciler = discovery()
    // As the core wires it (core/main.ts): an agent's windows on a pane that went to another end.
    paneServers.onMoved = (agentId, runtime) => { for (const manager of managers) void manager.end(agentId, runtime) }
  })

  const retainExitedSession = createRetainExitedSession({
    registry, stoppedAgents: { save: (row) => { archive.save(row); removing() }, get: (agentId) => archive.get(agentId) }, stopping: () => stopping,
    send() {}, publishStoppedAgent: async () => {}, turnOpen: () => false, turnHeld: () => false, endTurn() {}, announceSession() {},
    invalidateTerminalControl() {}, forgetInput() {}, ended() {}, syncRecapPool() {}, warn() {},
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
        questionWatcher: { stop() {} }, stopHeartbeat() {}, retainExitedSession: (...exit: Parameters<typeof retainExitedSession>) => retains ? retainExitedSession(...exit) : Promise.resolve({ state: 'not-published' }),
        forgetSession: async (_id: string, options?: { captured?: RegisteredSession; authority?: RegistryAuthority }) => {
          const { agentId } = options!.captured!
          archive.save(options!.captured!)
          removing()
          if ((await registry.confirmEngineExit(agentId, 'remove', options!.authority)).state !== 'confirmed') throw new IdentityReadUnavailable('the removal is refused')
          saved.push(agentId)
        },
        stoppedAgents: { finishResume() {}, get: () => null, list: () => [], remove() {}, resumeReservedAt: () => null },
        send() {}, sendCommander() {}, publishStoppedAgent: async () => {}, restoreDegraded: () => false,
        stopping: () => stopping,
      } satisfies Partial<Record<keyof DiscoveryDeps, unknown>>) as unknown as DiscoveryDeps),
    })
  }

  const stops = (pid: number): void => { stopped.push(pid); process.kill(pid, 'SIGSTOP') }
  const signals = (pids: number[], signal: NodeJS.Signals): void => {
    for (const pid of pids.splice(0)) try { process.kill(pid, signal) } catch { /* it is gone */ }
  }
  const goOn = (): void => signals(stopped, 'SIGCONT')

  afterEach(async () => {
    // Here and not in a case's `finally`: one that ran out of time has not come to it, and a stopped server never ends.
    goOn()
    signals(unreachable, 'SIGTERM')
    caseEnds.abort()
    reconciler.stop()
    paneServers.onMoved = null
    for (const manager of managers) await manager.stop()
    for (const agentId of agents) if (registry.byAgent(agentId)) await removeRegistryAgent(registry, agentId)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await tmux.close()
  })

  /** A pass that goes through. One that saw a process change before it could be saved is refused for that alone, which the
   *  daemon logs, and repeats at the next. */
  async function pass(): Promise<void> {
    for (let refused = 0; ; refused++) {
      try { await reconciler.trigger(); return }
      catch (error) { if (!(error instanceof IdentityReadUnavailable) || refused === 5) throw error }
    }
  }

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
    stops(held)
    await replaceServer(true)
    await window.paste('PRIVATE')
    await vi.waitFor(async () => expect(window.said('terminal_error') || window.said('terminal_closed')
      || (await theirs(row.tmuxPane)).screen !== 'THEIRS').toBeTruthy(), { timeout: 6_000 })
    expect(await theirs(row.tmuxPane)).toEqual(UNTOUCHED)
  }, 20_000)

  it('opens a new agent and a respawned pane at once, with no pass to wait for', async () => {
    const row = await agent(['/bin/sh', '-c', 'echo FIRST; exec cat'])
    const first = client()
    await first.open(row.agentId)
    await vi.waitFor(() => expect(first.shown()).toContain('FIRST'))
    expect((await backend.respawn(row.runtimes[0] as TmuxRuntimeRef,
      { command: ['/bin/sh', '-c', 'echo SECOND; exec cat'], server: paneServers.of(row.agentId, row.runtimes[0]!) })).state).toBe('succeeded')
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
  /** [row]'s engine runs in its pane, confirmed. A read of the process list that was under way as it started does not have it. */
  async function running(row: RegisteredSession): Promise<RegisteredSession> {
    const pid = await backend.rootProcess(row.runtimes[0] as TmuxRuntimeRef)
    registry.updateProcessIdentity(row.agentId, await vi.waitFor(async () => processIdentityOf((await processRows())!.find((process) => process.pid === pid)!)))
    registry.setLaunch(row.agentId, { state: 'ready' })
    return registry.byAgent(row.agentId)!
  }
  /** What a core that starts does over the rows it kept, in its order: restore, then the opening pass. [meanwhile]: what
   *  happens between the two. */
  async function coreStarts(launches: Partial<RestoreAgentsDeps> = {}, meanwhile: () => Promise<void> = async () => {}): Promise<void> {
    await restores(launches)
    await meanwhile()
    await reconciler.start(600_000)
    agents = registry.list().map((row) => row.agentId)
  }
  async function restores(launches: Partial<RestoreAgentsDeps>): Promise<RestoreSummary> {
    const { signal } = caseEnds
    const own = restoreTerminals({ backendFor: (runtime) => terminals.backendFor(runtime), serverOf: (agentId, runtime) => terminals.serverOf(agentId, runtime), log: (line) => said.push(line), listTmuxPanes: (_owner, waiting) => listTmuxPanes('daemon-a', waiting), cwd: tmux.root, label: () => `harness-shell-${randomUUID()}` })
    return restoreAgents({
      registry, ...own, surveyRetryMs: [], sleep: (ms) => sleep(ms, undefined, { signal }),
      ...(readable ? {} : { survey: () => ({ livePane: own.survey().livePane!, liveProcess: async () => 'unknown' as const }) }),
      retainStopped: (entry, _alive, authority) => registry.confirmEngineExit(entry.agentId, 'successor', authority),
      buildLaunch: async () => ({ argv: ['/bin/cat'] }), waitingLaunch: (entry, held) => ({ argv: heldPaneArgv(`WAITING FOR ${held.service}`, entry.externalResume?.token ?? held.nativeToken) }),
      holdRoute: (key, ms) => reconciler.holdRoute(key, ms), releaseRoute: (key) => reconciler.releaseRoute(key),
      triggerHint: async (runtime, name) => { await reconciler.triggerHint(runtime, name) }, log: () => {}, ...launches,
    })
  }
  /** The core before this one is gone, and what it held in memory; every row it saved is dormant until it is seen. */
  function coreEnds(): void {
    reconciler.stop()
    stopping = false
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
    for (let count = 0; count < 3; count++) await pass()
    expect(saved).toEqual([])
    expect([working, plain, shell].map((row) => registry.byAgent(row.agentId)?.active)).toEqual([true, true, true])
    // No pass observes the engine of a pane it does not list: kept as it was, its window open.
    expect(registry.byAgent(unlisted.agentId)?.tmuxPane).toBe(pane)
  }, 30_000)

  // A computer that restarts ends the terminal server and the core together. The hooks of the engines that end with that
  // server still reach the core as it stops, and each asks for a look (#6415).
  describe('a core that stops as its terminal server ends', () => {
    /** Two agents seen running, whose engines then ended with the server. */
    const bothEnd = async (): Promise<string[]> => {
      const rows = [await running(await agent(await engine('ONE'))), await running(await agent(await engine('TWO')))]
      await pass()
      await killServer(tmux.run)
      await vi.waitFor(() => { for (const row of rows) expect(() => process.kill(row.processIdentity!.pid, 0)).toThrow() })
      return rows.map((row) => row.agentId)
    }
    const allComeBack = async (ids: string[]): Promise<void> => {
      expect(saved).toEqual([])
      const command = await engine('BACK')
      coreEnds()
      await coreStarts({ buildLaunch: async () => ({ argv: command }) })
      // Restore's own watch confirms each engine it opened, after the pass.
      await vi.waitFor(() => expect(ids.map((id) => registry.byAgent(id))).toEqual(
        ids.map(() => expect.objectContaining({ active: true, launch: { state: 'ready' }, processIdentity: expect.anything() }))), { timeout: 10_000, interval: 50 })
      for (let count = 0; count < 3; count++) await pass()
      expect(saved).toEqual([])
      expect(ids.map((id) => registry.byAgent(id)?.active)).toEqual(ids.map(() => true))
    }

    it('saves nobody in the looks its hooks ask for, and the next core brings every agent back', async () => {
      const ids = await bothEnd()
      stopping = true
      reconciler.stop()
      for (let count = 0; count < 3; count++) await reconciler.triggerHint({ backend: 'tmux', paneId: '%1' }, 'claude')
      await allComeBack(ids)
    }, 30_000)

    it('saves nobody in a look under way, and the next core brings every agent back', async () => {
      const ids = await bothEnd()
      await reconciler.trigger()
      expect(saved).toEqual([])
      const underWay = reconciler.trigger()
      stopping = true
      reconciler.stop()
      await underWay
      await allComeBack(ids)
    }, 30_000)

    /** What the windows list: the agents that run, and the stopped ones (core/agents/list.ts). */
    const listed = (): string[] => [...registry.list(), ...archive.available(registry.list())].map((row) => row.agentId).sort()

    // Its record is written before its row goes: the record stays then, beside an agent that runs.
    it('saves nobody whose removal is under way, and the next core brings every agent back, each listed once', async () => {
      const ids = await bothEnd()
      await reconciler.trigger()
      removing = () => { stopping = true }
      await expect(reconciler.trigger()).rejects.toThrow(IdentityReadUnavailable)
      reconciler.stop()
      removing = () => {}
      expect(archive.list()).toHaveLength(1)
      await allComeBack(ids)
      expect(listed()).toEqual([...ids].sort())
    }, 30_000)

    it('leaves an agent a person stopped just before as it was: stopped, the others back', async () => {
      const [byHand, other] = await bothEnd()
      expect(await registry.confirmEngineExit(byHand!, 'remove')).toMatchObject({ state: 'confirmed' })
      stopping = true
      reconciler.stop()
      for (let count = 0; count < 3; count++) await reconciler.triggerHint({ backend: 'tmux', paneId: '%1' }, 'claude')
      await allComeBack([other!])
      expect(registry.byAgent(byHand!)).toBeUndefined()
    }, 30_000)

    it.each(['before its look', 'as its exit is written'] as const)('keeps every agent on a server that runs on, one whose engine ended meanwhile found by the next core: %s', async (stop) => {
      const working = await running(await agent(await engine('WORKING')))
      const exited = await agent(['/bin/sh', '-c', 'echo EXITED; exec cat'])
      registry.updateProcessIdentity(exited.agentId, { ...working.processIdentity!, pid: 999_999 })
      registry.setLaunch(exited.agentId, { state: 'ready' })
      retains = true
      if (stop === 'before its look') { stopping = true; reconciler.stop() } else removing = () => { stopping = true }
      for (let count = 0; count < 3; count++) await reconciler.trigger()
      reconciler.stop()
      removing = () => {}
      expect([stopping, archive.list().length]).toEqual([true, stop === 'before its look' ? 0 : 1])
      expect([working, exited].map((row) => registry.byAgent(row.agentId)?.tmuxPane)).toEqual([working.tmuxPane, exited.tmuxPane])
      coreEnds()
      await coreStarts()
      expect(registry.byAgent(working.agentId)).toMatchObject({ active: true, tmuxPane: working.tmuxPane })
      expect(registry.byAgent(exited.agentId)).toBeFalsy()
      expect(registry.list().find((row) => row.previousAgentId === exited.agentId)?.tmuxPane).toBe(exited.tmuxPane)
      // Its engine is gone, so a record already written is the one place it is listed. With none, there is no conversation to keep.
      expect(archive.available(registry.list()).map((row) => row.agentId)).toEqual(stop === 'before its look' ? [] : [exited.agentId])
      expect(saved).toEqual([])
    }, 30_000)
  })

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
    await pass()
    const window = client(), watching = client(true)
    for (const one of [window, watching]) {
      await one.open(skipped.agentId)
      expect(one.said('terminal_ready')).toBeDefined()
    }
    const maker = await agent(['/bin/cat'])
    looks = 0
    paneServers.made(maker.agentId, made.runtime, made.server)
    for (const one of [window, watching]) {
      await vi.waitFor(() => expect(one.said('terminal_closed')).toMatchObject({ reason: 'TERMINAL_RUNTIME_UNAVAILABLE' }))
    }
    // At once: not asked for again, which waits for a pass.
    expect(looks).toBe(0)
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
      for (let count = 0; count < 3; count++) await pass()
    }
    expect([looks, saved]).toEqual([0, []])
    warn.mockRestore()
  }, 30_000)

  it.each(['in a session discovery lists', 'in one it does not list', 'its first server out of reach'] as const)(
    'reads and opens an agent whose own process runs on the next server, %s', async (where) => {
      const row = await running(await agent(await engine('BEFORE')))
      await pass()
      const first = Number(await tmux.run('display-message', '-p', '#{pid}'))
      if (where === 'its first server out of reach') { unreachable.push(first); await unlink(tmux.socket) }
      else await killServer(tmux.run)
      await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
      const session = where === 'in one it does not list' ? 'mine' : 'harness-claude-back'
      expect(await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', session, ...await engine('AFTER'))).toBe(row.tmuxPane)
      // Its number alone is not enough: nothing is read before its process is known to run there.
      expect((await terminals.capture(row, { mode: 'visible', ansi: false })).state).toBe('failed')
      await running(row)
      await pass()
      await vi.waitFor(async () => expect(await terminals.capture(registry.byAgent(row.agentId)!, { mode: 'visible', ansi: false }))
        .toMatchObject({ state: 'succeeded', value: expect.stringContaining('AFTER') }))
      const window = client()
      await window.open(row.agentId)
      await vi.waitFor(() => expect(window.shown()).toContain('AFTER'))
      expect(looks).toBe(0)
    }, 30_000)

  it.each(['its first server', 'none'] as const)('reads nothing of an engine of its kind on the next server, its saved start not comparable (on record: %s)', async (record) => {
    const row = await running(await agent(await engine('BEFORE')))
    await pass()
    const first = paneServers.of(row.agentId, row.runtimes[0]!)
    expect(first).toBeDefined()
    // A start in another format.
    registry.updateProcessIdentity(row.agentId, { ...registry.byAgent(row.agentId)!.processIdentity!, startMarker: 'K szept. 15 23:10:38 2026', startTicks: undefined })
    await killServer(tmux.run)
    await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
    expect(await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'mine', ...await engine('ANOTHER'))).toBe(row.tmuxPane)
    await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', row.tmuxPane!)).toContain('ANOTHER'))
    if (record === 'none') paneServers.keep([])
    for (let count = 0; count < 2; count++) {
      await pass()
      expect(paneServers.of(row.agentId, row.runtimes[0]!)).toBe(record === 'none' ? undefined : first)
      expect((await terminals.capture(registry.byAgent(row.agentId)!, { mode: 'visible', ansi: false })).state).toBe('failed')
    }
    const window = client()
    await window.open(row.agentId)
    expect([window.said('terminal_ready'), window.shown()]).toEqual([undefined, ''])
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

  describe('the waiting pane of a held launch that fails as the core starts', () => {
    const panes = async () => (await tmux.run('list-panes', '-a', '-F', '#{pane_id}')).split('\n')
    const refused: Partial<RestoreAgentsDeps> = { buildLaunch: async () => ({ error: 'FIXTURE', detail: 'fixture' }), waitingPane: async () => true }
    async function waiting(launch: Partial<Extract<AgentLaunch, { state: 'held' }>> = {}): Promise<RegisteredSession> {
      const row = await agent(heldPaneArgv('WAITING', launch.nativeToken))
      registry.setLaunch(row.agentId, { state: 'held', service: 'models', detail: 'fixture', ...launch })
      return row
    }

    it('is closed by its own start command, no pass needed', async () => {
      const row = await waiting(), other = await agent(['/bin/cat'], 'terminal'), pane = row.tmuxPane
      registry.setLaunch(other.agentId, { state: 'ready' })
      coreEnds()
      await coreStarts(refused, async () => { expect(await panes()).not.toContain(pane) })
      expect(registry.byAgent(row.agentId)?.launch).toMatchObject({ state: 'failed', error: 'FIXTURE' })
      expect(await panes()).toContain(other.tmuxPane)
      expect(said).toEqual([])
    }, 20_000)

    it('stays when it is a first launch\'s held shell', async () => {
      const row = await waiting({ service: 'native', nativeToken: randomUUID(), startsAgain: true }), failed = await waiting()
      coreEnds()
      await coreStarts(refused)
      expect(registry.byAgent(row.agentId)?.launch).toMatchObject({ state: 'failed', error: 'FIXTURE' })
      await vi.waitFor(async () => expect(await panes()).not.toContain(failed.tmuxPane))
      expect(await panes()).toContain(row.tmuxPane)
    }, 20_000)
  })

  it.each([[true, 0], [false, 0], [true, 9_000], [false, 9_000]])('opens at the next try when tmux did not answer for a moment, and saves nobody as stopped (server known: %s, %i bytes more in the environment)', async (known, bytes) => {
    if (bytes) vi.stubEnv('FIXTURE_LARGE', 'x'.repeat(bytes))
    const row = await running(await agent(await engine('AWAKE')))
    const server = paneServers.of(row.agentId, row.runtimes[0]!)
    if (!known) paneServers.keep([])
    const pid = Number(await tmux.run('display-message', '-p', '#{pid}'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stops(pid)
    const first = client()
    await first.open(row.agentId)
    // No answer, not another server: the words an open had for it before.
    expect(first.said('terminal_error')?.code).toBe(known ? 'tmux pane metadata is unavailable' : 'TERMINAL_RUNTIME_UNAVAILABLE')
    // The pass the refused window asked for reads nothing either.
    await pass()
    goOn()
    expect(paneServers.of(row.agentId, row.runtimes[0]!)).toBe(known ? server : undefined)
    const again = client()
    await again.open(row.agentId)
    await vi.waitFor(() => expect(again.shown()).toContain('AWAKE'))
    for (let count = 0; count < 3; count++) await pass()
    expect([saved, registry.byAgent(row.agentId)?.active, paneServers.of(row.agentId, row.runtimes[0]!)]).toEqual([[], true, server])
    warn.mockRestore()
  }, 30_000)

  /** A stalled server, and on macOS a tmux that says that none runs (#6185). */
  async function stalls(): Promise<number> {
    const pid = Number(await tmux.run('display-message', '-p', '#{pid}'))
    stops(pid)
    const asks = ['-S', tmux.socket, 'list-panes', '-a']
    const ended = () => new Promise<void>((resolve) => {
      const asking = spawn(resolveBinaryOnPath('tmux')!, asks, { env: tmux.env, stdio: 'ignore', timeout: 150, killSignal: 'SIGKILL' })
      asking.once('exit', () => resolve())
    })
    for (let round = 0; round < 20; round++) await Promise.all(Array.from({ length: 12 }, ended))
    const { stderr } = spawnSync(resolveBinaryOnPath('tmux')!, asks, { env: tmux.env, encoding: 'utf8', timeout: 500, killSignal: 'SIGKILL' })
    if (process.platform === 'darwin') expect(stderr).toMatch(/^no server running on /)
    return pid
  }
  /** The server that answers now; [first], when another took its socket, is ended with the case. A client that comes
   *  as the server makes its socket again finds none or is dropped, so one more asks. */
  async function answering(first: number): Promise<number> {
    const now = Number(await vi.waitFor(() => tmux.run('display-message', '-p', '#{pid}')))
    if (now !== first) unreachable.push(first)
    return now
  }

  it('saves nobody as stopped while its tmux lives and says that no server runs, and opens again once that goes on', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const row = await running(await agent(await engine('AWAKE')))
    await pass()
    const pid = await stalls()
    for (let count = 0; count < 3; count++) await pass()
    expect([saved, registry.byAgent(row.agentId)?.active]).toEqual([[], true])
    goOn()
    expect(await answering(pid)).toBe(pid)
    await pass()
    const window = client()
    await window.open(row.agentId)
    await vi.waitFor(() => expect(window.shown()).toContain('AWAKE'))
    expect([saved, registry.byAgent(row.agentId)?.active]).toEqual([[], true])
  }, 45_000)

  it.each(['runs', 'is stopped'])('reaches a tmux that %s again when the socket there is one that an ended server left', async (which) => {
    const row = await running(await agent(await engine('AWAKE')))
    await pass()
    const pid = Number(await tmux.run('display-message', '-p', '#{pid}'))
    const left = createServer()
    await new Promise<void>((resolve) => left.listen(`${tmux.socket}.left`, resolve))
    await rename(`${tmux.socket}.left`, tmux.socket)
    await new Promise((resolve) => left.close(resolve))
    await expect(tmux.run('display-message', '-p', '#{pid}')).rejects.toThrow('no server running on ')
    if (which === 'is stopped') stops(pid)
    for (let count = 0; count < 2; count++) await pass()
    expect([saved, registry.byAgent(row.agentId)?.active]).toEqual([[], true])
    goOn()
    expect(await answering(pid)).toBe(pid)
    const window = client()
    await window.open(row.agentId)
    await vi.waitFor(() => expect(window.shown()).toContain('AWAKE'))
    expect([saved, registry.byAgent(row.agentId)?.active]).toEqual([[], true])
  }, 45_000)

  it('keeps its windows, and a person\'s own client, through a stall in which its tmux is asked for its socket once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const row = await running(await agent(await engine('AWAKE')))
    await pass()
    const window = client()
    await window.open(row.agentId)
    await vi.waitFor(() => expect(window.shown()).toContain('AWAKE'))
    const own = spawn(resolveBinaryOnPath('tmux')!, ['-S', tmux.socket, '-C', 'attach-session', '-t', 'anchor'], { env: tmux.env, stdio: ['pipe', 'ignore', 'ignore'] })
    const clients = () => tmux.run('list-clients', '-F', '#{client_pid}')
    await vi.waitFor(async () => expect((await clients()).split('\n')).toContain(String(own.pid)))
    const attached = await clients()
    const pid = await stalls()
    for (let count = 0; count < 4; count++) await pass()
    const asked = vi.mocked(console.log).mock.calls.filter(([line]) => String(line).endsWith('asked it to make a new one')).length
    expect(asked).toBe(process.platform === 'darwin' ? 1 : 0)
    goOn()
    expect(await answering(pid)).toBe(pid)
    await pass()
    expect([await clients(), window.said('terminal_closed'), saved, registry.byAgent(row.agentId)?.active]).toEqual([attached, undefined, [], true])
    own.stdin.end()
    await new Promise((resolve) => { if (own.exitCode !== null || own.signalCode !== null) resolve(null); else own.once('exit', resolve) })
  }, 45_000)

  it('starts no second server for a window that opens as its tmux begins to say that no server runs', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const row = await running(await agent(await engine('AWAKE')))
    await pass()
    if (!(await tmuxFeatures()).neverStart) return
    // Held between its first read and its attach, as a tmux before 3.7 has it wait for one that notifies.
    assumeTmuxVersion({ major: 3, minor: 6 })
    const leave = await enterTmuxRoom('notify')
    const window = client()
    const opening = window.open(row.agentId)
    await vi.waitFor(() => expect(tmuxControlGate.state.waiting).toBe(1))
    const pid = await stalls()
    const { ino } = await stat(tmux.socket)
    leave()
    await opening
    expect(window.said('terminal_error')).toBeDefined()
    expect((await stat(tmux.socket)).ino).toBe(ino)
    goOn()
    expect(await answering(pid)).toBe(pid)
    expect([saved, registry.byAgent(row.agentId)?.active]).toEqual([[], true])
  }, 45_000)

  it.each(['a new agent', 'a new agent, on a tmux before 3.2', 'a new agent with its own variables', 'a restart in its pane'] as const)(
    'starts no second server for %s while its tmux lives and says that no server runs', async (what) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const row = await running(await agent(await engine('BEFORE')))
      await pass()
      const command = ['/bin/sh', '-c', 'echo MADE; exec cat']
      // Before 3.2 tmux has no way to be told not to start one.
      if (what === 'a new agent, on a tmux before 3.2') backend = new TmuxBackend(undefined, () => 'daemon-a', () => {}, async () => ({ ...await tmuxFeatures(), neverStart: false }))
      const asks = () => what === 'a restart in its pane'
        ? backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { command, server: paneServers.of(row.agentId, row.runtimes[0]!) })
        : backend.create({ command, label: 'harness-claude-made', ...(what === 'a new agent with its own variables' ? { env: { FIXTURE: 'x' } } : {}) })
      if (what === 'a new agent with its own variables' && !(await tmuxFeatures()).sessionEnv) return
      const pid = await stalls()
      expect(await asks()).toMatchObject({ state: 'unknown',
        reason: expect.stringMatching(what === 'a restart in its pane' ? /^tmux could not respawn the pane: / : /: tmux did not answer within 5s$/) })
      goOn()
      expect(await answering(pid)).toBe(pid)
      // The next try is a first one.
      expect(await asks()).toMatchObject({ state: 'succeeded' })
      expect(await answering(pid)).toBe(pid)
      if (what === 'a restart in its pane') return
      // Once it has ended, a new agent starts the next one.
      await killServer(tmux.run)
      expect(await asks()).toMatchObject({ state: 'succeeded' })
      expect(Number(await tmux.run('display-message', '-p', '#{pid}'))).not.toBe(pid)
    }, 45_000)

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

  describe('an agent that waits as a core starts', () => {
    const TOKEN = '0b4f6a8e-6d0c-4bd1-9a51-6c1a3b0f2e77'
    const RELAUNCHED = { argv: ['/bin/sh', '-c', 'echo RELAUNCHED; exec cat'] }
    const launches = { needs: () => [], buildLaunch: async () => RELAUNCHED }
    const held = (service: string, more: object = {}) => ({ state: 'held', service, detail: 'WAITING', ...more }) as AgentLaunch
    const screen = (pane: string) => tmux.run('capture-pane', '-p', '-t', pane)
    /** An agent whose pane says that it waits, as [service]'s hold left it. */
    async function waits(service: string): Promise<RegisteredSession> {
      if (service !== 'search') {
        const token = service === 'native' ? { nativeToken: TOKEN } : undefined
        const row = await agent(heldPaneArgv('WAITING', token?.nativeToken), service === 'terminal' ? 'terminal' : 'claude')
        registry.setLaunch(row.agentId, held(service === 'terminal' ? 'folder' : service, token && { ...token, startsAgain: true }))
        return registry.byAgent(row.agentId)!
      }
      const made = await backend.create({ command: heldPaneArgv('WAITING', TOKEN), label: 'harness-claude-adopted' })
      if (made.state !== 'succeeded') throw new Error(made.reason)
      const request = { engine: 'claude' as const, sessionId: randomUUID() }
      const row = (await registry.openPendingAgent({ engine: 'claude', cwd: null, runtimes: [made.runtime],
        externalResume: { token: TOKEN, request, takeOver: null, phase: 'waiting' } }))!
      agents.push(row.agentId)
      return (await registry.setExternalResume(row.agentId, { ...row.externalResume!, phase: 'admitted',
        session: { ...request, cwd: tmux.root, origin: 'terminal', title: '', mtime: 1, transcriptPath: null } }))!
    }
    /** The next server, where a person split a window of an agent of ours: [pane] is their pane, which has the tag of its
     *  window, and runs [program]. */
    async function splitOnTheNextServer(pane: string, program = 'echo THEIRS; exec cat'): Promise<() => Promise<string>> {
      await killServer(tmux.run)
      await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
      const made = await backend.create({ command: ['/bin/cat'], label: 'harness-shell-next' })
      if (made.state !== 'succeeded') throw new Error(made.reason)
      const split = ['split-window', '-d', '-P', '-F', '#{pane_id}', '-t', (made.runtime as TmuxRuntimeRef).paneId]
      expect(await tmux.run(...split, '/bin/sh', '-c', program)).toBe(pane)
      return () => tmux.run('display-message', '-p', '-t', pane, '#{pane_id} #{pane_pid} #{pane_dead} #{@harness_engine_exit}')
    }

    it.each(['models', 'store', 'core', 'folder', 'native', 'search', 'terminal'])(
      'starts in its own pane after an update, its tmux running through it: held for %s', async (service) => {
        const row = await waits(service)
        const pane = row.tmuxPane
        coreEnds()
        await coreStarts(launches)
        expect(registry.byAgent(row.agentId)?.tmuxPane).toBe(pane)
        await vi.waitFor(async () => expect(await screen(pane)).toContain('RELAUNCHED'))
        // Restore comes before the opening pass, and waits for none.
        expect([looks, paneServers.of(row.agentId, row.runtimes[0]!)]).toEqual([0, await tmux.run('display-message', '-p', '#{pid}:#{start_time}')])
      }, 30_000)

    it('says in its own pane what it waits for now', async () => {
      const row = await waits('models')
      coreEnds()
      await coreStarts({ defer: true, needs: () => ['store'] })
      expect(await screen(row.tmuxPane)).toContain('WAITING FOR store')
      expect(registry.byAgent(row.agentId)).toMatchObject({ tmuxPane: row.tmuxPane, launch: { state: 'held', service: 'store' } })
    }, 30_000)

    it.each(['models', 'core', 'folder', 'search'])('starts in a new pane, the next server\'s pane of its number left as it is: held for %s', async (service) => {
      await agent(['/bin/cat'], 'terminal')
      const row = await waits(service)
      const pane = row.tmuxPane, theirs = await splitOnTheNextServer(pane), before = await theirs()
      coreEnds()
      await coreStarts(launches)
      expect([await theirs(), await screen(pane)]).toEqual([before, 'THEIRS'])
      const now = registry.byAgent(row.agentId)!
      expect(now.tmuxPane).not.toBe(pane)
      await vi.waitFor(async () => expect(await screen(now.tmuxPane)).toContain('RELAUNCHED'))
    }, 30_000)

    it('waits again when another agent waits on the next server in the pane of its number, and starts in a new pane at the next pass', async () => {
      await agent(['/bin/cat'], 'terminal')
      const row = await waits('models'), pane = row.tmuxPane, lines: string[] = []
      let theirs = ''
      const see = () => tmux.run('display-message', '-p', '-t', pane, '#{pane_id} #{pane_pid} #{pane_dead}')
      const pass = (): Promise<RestoreSummary> => restores({ ...launches, only: new Set([row.agentId]), log: (line) => lines.push(line), budgetMs: 0,
        buildLaunch: async () => {
          // The pane changed before the dispatch.
          if (!theirs) {
            await killServer(tmux.run)
            await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
            for (let made = ''; made !== pane;) {
              const next = await backend.create({ command: heldPaneArgv('THEIRS'), label: `harness-claude-next-${made.slice(1)}` })
              if (next.state !== 'succeeded') throw new Error(next.reason)
              made = (next.runtime as TmuxRuntimeRef).paneId
            }
            theirs = await see()
          }
          return { ...RELAUNCHED, nativeToken: randomUUID() }
        } })
      expect(await pass()).toMatchObject({ restored: [], failed: [], held: [row.agentId] })
      expect(registry.byAgent(row.agentId)).toMatchObject({ tmuxPane: pane, launch: held('models') })
      expect(lines).toEqual([`[restore] claude · agent ${row.agentId} · its waiting pane is gone or another's · WAITING_PANE_CHANGED`])
      expect(await pass()).toMatchObject({ restored: [row.agentId], failed: [], held: [] })
      const now = registry.byAgent(row.agentId)!
      expect(now.tmuxPane).not.toBe(pane)
      await vi.waitFor(async () => expect(await screen(now.tmuxPane)).toContain('RELAUNCHED'))
      expect([await see(), await screen(pane)]).toEqual([theirs, expect.stringContaining('THEIRS')])
    }, 30_000)

    /** A conversation's launch the last core sent, under [TOKEN]. */
    async function sent(): Promise<RegisteredSession> {
      await agent(['/bin/cat'], 'terminal')
      const row = await agent(['/usr/bin/env', `HARNESS_NATIVE_LAUNCH_TOKEN=${TOKEN}`, '/bin/sh', '-c', 'exit 3'], 'opencode')
      const identity = { pid: 999_998, executable: 'opencode', startMarker: 'Thu Dec 24 10:00:00 2026' }
      registry.updateProcessIdentity(row.agentId, identity)
      await registry.register({ engine: 'opencode', sessionId: 'ses_1', runtimes: row.runtimes, processIdentity: identity, cwd: tmux.root })
      registry.clearProcessIdentity(row.agentId)
      registry.setLaunch(row.agentId, { state: 'starting', nativeToken: TOKEN })
      return registry.byAgent(row.agentId)!
    }

    it('starts afresh in its own pane once the launch the last core sent has ended there', async () => {
      const row = await sent()
      coreEnds()
      await coreStarts(launches)
      await vi.waitFor(async () => expect(await screen(row.tmuxPane)).toContain('RELAUNCHED'))
      expect(registry.byAgent(row.agentId)).toMatchObject({ tmuxPane: row.tmuxPane, launch: { state: 'starting' } })
    }, 30_000)

    it('does not start over the next server\'s pane of the number of a launch the last core sent, its conversation kept', async () => {
      const row = await sent(), pane = row.tmuxPane, kept: string[] = []
      const theirs = await splitOnTheNextServer(row.tmuxPane, 'echo THEIRS; read line; exit 3')
      await tmux.run('set-option', paneOptionScope(await tmuxFeatures()), '-t', row.tmuxPane, 'remain-on-exit', 'on')
      await tmux.run('send-keys', '-t', row.tmuxPane, 'Enter')
      await vi.waitFor(async () => expect(await theirs()).toMatch(/ 1$/))
      const before = [await theirs(), await screen(pane)]
      coreEnds()
      await coreStarts({ ...launches, keepAbandoned: (left) => { kept.push(left.sessionId) } })
      await vi.waitFor(() => expect(registry.byAgent(row.agentId)?.launch).toMatchObject({ state: 'failed', error: 'ENGINE_DID_NOT_START' }))
      expect([[await theirs(), await screen(pane)], kept]).toEqual([before, ['ses_1']])
    }, 30_000)
  })
})
