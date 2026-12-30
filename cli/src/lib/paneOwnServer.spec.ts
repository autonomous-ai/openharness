/**
 * A pane is closed, and changed, only on its own server: a tmux server that ends takes its panes with it, and the next
 * one numbers its own from %0 again, while the agent's row still names the number it had.
 *
 * A real, private tmux (testing/isolatedTmux.ts), and the daemon's own registry, backend, coordinator, discovery and Stop.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { env } from '../config/env.js'
import { heldPaneArgv } from '../core/agents/heldLaunches.js'
import { createPaneSwap } from '../core/agents/swap.js'
import type { AgentEngine } from '../engines/types.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { killServer } from '../testing/spawnedRuns.js'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { CloseAgentService } from './closeAgentService.js'
import { createAndRegisterPane } from './createAgentPane.js'
// One that ended and that tmux has not collected yet is over, as it is to a stop (#6307).
import { processAlive as runs } from './daemonState.js'
import { checkSessionRuntime, lookupPaneEngineProcess } from './paneEngineProcess.js'
import { onPaneServer, paneServers } from './paneServers.js'
import { processRows } from './processTable.js'
import { registry, type RegisteredSession } from './registry.js'
import { AgentRestartCoordinator } from './restartAgent.js'
import { restoreTerminals } from './restoreTerminals.js'
import { createStopAgentService } from './stopAgentService.js'
import { stoppedAgents } from './stoppedAgents.js'
import { probeTerminalAgents } from './terminalAgentDiscovery.js'
import { TerminalAgentReconciler } from './terminalAgentReconciler.js'
import { TerminalBackendCoordinator } from './terminalBackendCoordinator.js'
import { processIdentityOf } from './terminalRuntime.js'
import { PANE_CHANGED, type TmuxRuntimeRef } from './terminalTypes.js'
import { forgetTmuxServer, heardTmuxServer, paneOptionScope } from './tmux.js'
import { listTmuxPanes } from './tmuxAgentDiscovery.js'
import { TmuxBackend } from './tmuxBackend.js'
import { resetTmuxVersionCache, tmuxFeatures } from './tmuxVersion.js'

vi.mock('./captureResumeIdentity.js', () => ({ captureResumeIdentity: vi.fn(async (session) => session) }))

/** Every command run, its arguments as they were given. */
const ran = vi.hoisted(() => [] as string[][])
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>(), { promisify } = await import('node:util')
  const execFile = (...call: unknown[]) => {
    ran.push(call[1] as string[])
    return (actual.execFile as unknown as (...call: unknown[]) => ChildProcess)(...call)
  }
  return { ...actual, execFile: Object.assign(execFile, { [promisify.custom]: actual.execFile[promisify.custom as never] }) }
})

const TRY_AGAIN = 'Could not confirm that the harness stopped. Its saved conversation is safe. Try stopping again.'

describe.skipIf(!resolveBinaryOnPath('tmux'))('a pane is reached only on its own server', () => {
  let tmux: IsolatedTmux
  let backend: TmuxBackend
  let terminals: TerminalBackendCoordinator
  let reconciler: TerminalAgentReconciler
  let stop: ReturnType<typeof createStopAgentService>
  let kill: MockInstance<TmuxBackend['kill']>
  let log: MockInstance<typeof console.log>
  let agents: string[]
  let started: ChildProcess[]
  let unreachable: number[]

  beforeEach(async () => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    resetTmuxVersionCache()
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', tmux.root)
    // The first client starts the server: with the fixture's environment, not the worker's.
    await tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600')
    agents = []
    ran.length = 0
    started = []
    unreachable = []
    backend = new TmuxBackend(undefined, () => 'daemon-a', () => {})
    kill = vi.spyOn(backend, 'kill')
    reconciler = new TerminalAgentReconciler({
      probe: (hints) => probeTerminalAgents([backend], ['tmux'], process.pid, hints),
      current: () => registry.list(), backends: [backend], backendOrder: ['tmux'], transaction: (apply) => registry.transaction(apply),
      onDiscovered: () => {}, onObserved: () => {}, onDormant: () => {}, onRemoved: () => {},
    })
    terminals = new TerminalBackendCoordinator([backend], ['tmux'], { look: () => reconciler.look() })
    stop = createStopAgentService({
      registry, stoppedAgents, restartJobs: new AgentRestartCoordinator(), stopJobs: new Map(),
      backendFor: (runtime) => terminals.backendFor(runtime), serverOf: (agentId, runtime) => terminals.serverOf(agentId, runtime),
      agentReconciler: reconciler, markDeleted() {}, clearDeleted() {}, stopNative: async () => {},
      forgetSession: async (agentId, options) => { await registry.confirmEngineExit(agentId, 'remove', options.authority) },
      wait: async () => {},
    })
  })

  afterEach(async () => {
    reconciler.stop()
    for (const agentId of agents) if (registry.byAgent(agentId)) await removeRegistryAgent(registry, agentId)
    paneServers.keep([])
    for (const child of started) child.kill('SIGKILL')
    for (const pid of unreachable) process.kill(pid, 'SIGTERM')
    for (const pid of unreachable) await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await tmux.close()
  })

  const pidIn = async (pane: string) => Number(await tmux.run('display-message', '-p', '-t', pane, '#{pane_pid}'))
  /** A read of the process list that was under way when [pid] started does not have it, and on a busy computer one read takes
   *  longer than `waitFor`'s own second. */
  const processOf = (pid: number) =>
    vi.waitFor(async () => processIdentityOf((await processRows())!.find((row) => row.pid === pid)!), { timeout: 15_000, interval: 50 })

  /** An agent whose pane runs its engine, confirmed; a plain terminal has none. */
  async function agent(engine: AgentEngine = 'claude'): Promise<RegisteredSession> {
    const program = join(tmux.root, 'claude')
    await writeFile(program, '#!/bin/sh\necho OURS\ncat\n')
    await chmod(program, 0o755)
    const made = await createAndRegisterPane({ tmuxBackend: backend, registry, engine, cwd: tmux.root, spawnCwd: tmux.root,
      sessionLabel: `harness-claude-${agents.length + 1}`, argv: () => [program] })
    if (!made.ok) throw new Error(made.detail)
    const { agentId, tmuxPane } = made.pending
    agents.push(agentId)
    if (engine !== 'terminal') registry.updateProcessIdentity(agentId, await processOf(await pidIn(tmuxPane)))
    registry.setLaunch(agentId, { state: 'ready' })
    return registry.byAgent(agentId)!
  }
  /** A program of the test's own, outside every pane, as an agent's process. */
  async function program(): Promise<{ pid: number; identity: ReturnType<typeof processIdentityOf> }> {
    const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
    started.push(child)
    return { pid: child.pid!, identity: await processOf(child.pid!) }
  }
  /** Another server on the same socket, whose panes %0 and %1 are somebody else's. */
  async function otherServer(): Promise<void> {
    await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'theirs', '/bin/cat'))
    await tmux.run('new-window', '-d', '-t', 'theirs', '/bin/cat')
  }
  async function replaceServer(): Promise<void> {
    await killServer(tmux.run)
    await otherServer()
  }
  /** The agent's server is out of reach, and another answers. */
  async function loseSocket(): Promise<void> {
    unreachable.push(Number(await tmux.run('display-message', '-p', '#{pid}')))
    await unlink(tmux.socket)
    await otherServer()
  }
  /** [row] names a pane of the person's own, which no pass lists, nor finds the agent's process in. */
  async function unlisted(row: RegisteredSession): Promise<void> {
    const pane = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'mine', '/bin/cat')
    registry.updateRuntimes(row.agentId, [{ backend: 'tmux', paneId: pane }])
  }
  const panes = async () => (await tmux.run('list-panes', '-a', '-F', '#{pane_id} #{pane_pid}')).split('\n')
  const left = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[stop]'))
  async function savedAsStopped(row: RegisteredSession): Promise<void> {
    expect(registry.byAgent(row.agentId)).toBeUndefined()
    expect(stoppedAgents.get(row.agentId)).toMatchObject({ agentId: row.agentId, active: false })
  }
  async function refused(stopping: Promise<unknown>, row: RegisteredSession): Promise<void> {
    await expect(stopping).rejects.toThrow(TRY_AGAIN)
    expect(registry.byAgent(row.agentId)).toBeDefined()
  }

  it.each(['claude', 'terminal'] as const)('closes a %s agent\'s own pane, and no other', async (engine) => {
    const row = await agent(engine), other = await agent('terminal')
    const pid = await pidIn(row.tmuxPane)
    await stop(row.agentId)
    await savedAsStopped(row)
    expect((await panes()).map((pane) => pane.split(' ')[0])).toEqual(['%0', other.tmuxPane])
    await vi.waitFor(() => expect(runs(pid)).toBe(false))
  }, 30_000)

  it.each([['claude', 0], ['claude', 1], ['terminal', 0], ['terminal', 1]] as const)(
    'leaves the next server\'s pane open as it stops a %s agent, %i passes after the replacement', async (engine, passes) => {
      const row = await agent(engine)
      await reconciler.trigger()
      await replaceServer()
      const theirs = await panes()
      expect(theirs.map((pane) => pane.split(' ')[0])).toContain(row.tmuxPane)
      for (let pass = 0; pass < passes; pass++) await reconciler.trigger()
      await stop(row.agentId)
      await savedAsStopped(row)
      expect(await panes()).toEqual(theirs)
      expect(left()).toEqual([])
    }, 30_000)

  it('leaves the next server\'s pane open as an agent is closed, and as something is typed to it', async () => {
    const row = await agent()
    await replaceServer()
    const theirs = await panes()
    expect((await terminals.submitText(row, 'a message')).state).toBe('failed')
    expect((await terminals.sendKey(row, 'enter')).state).toBe('failed')
    const close = new CloseAgentService({ registry, stop, changed() {}, checkpoint: async () => {}, activity: async () => ({ activity: 'idle', dialog: null }) })
    try {
      expect(await close.request({ agentId: row.agentId, sessionId: row.sessionId, createdAt: new Date(row.registeredAt).toISOString(), mode: 'now' }))
        .toMatchObject({ closed: true })
    } finally { close.dispose() }
    await savedAsStopped(row)
    expect(await panes()).toEqual(theirs)
    expect(await tmux.run('capture-pane', '-p', '-t', row.tmuxPane)).toBe('')
  }, 30_000)

  /** A hook that prints after each of tmux's commands. */
  async function printing(): Promise<void> {
    for (const hook of ['after-set-option', 'after-kill-pane', 'after-display-message', 'after-list-panes', 'after-select-pane', 'after-set-environment']) {
      await tmux.run('set-hook', '-g', hook, 'display-message -p hello; display-message -p 12:30')
    }
  }

  it('tells what was done from what was refused, with a hook\'s output beside it', async () => {
    const row = await agent(), pane = row.runtimes[0] as TmuxRuntimeRef, server = paneServers.of(row.agentId, pane)!
    const command = ['/bin/sh', '-c', 'echo RESPAWNED; exec cat']
    const done = async (on: string) => [
      await backend.holdOpen(pane, undefined, on), await backend.setTitle(pane, 'fixture', on), await backend.clearEnv(pane, ['FIXTURE'], undefined, on),
      await backend.respawn(pane, { command, server: on }), await backend.kill(pane, undefined, on),
    ].map((result) => result.state)
    const waits = async () => {
      const made = await backend.create({ command: heldPaneArgv('WAITING'), label: 'harness-claude-waits' })
      if (made.state !== 'succeeded') throw new Error(made.reason)
      return made
    }
    const waiting = await waits()
    await printing()
    expect(await done(server)).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded'])
    expect(await backend.killHeld(waiting.runtime as TmuxRuntimeRef, undefined, () => true, waiting.server)).toMatchObject({ state: 'succeeded' })
    // Closed already, which the listing says.
    expect(await backend.kill(pane, undefined, server)).toMatchObject({ state: 'succeeded' })
    await replaceServer()
    await printing()
    const theirs = await tmux.run('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{remain-on-exit} #{pane_title}')
    // Its own pane ended with its server: that one is closed.
    expect(await done(server)).toEqual(['failed', 'failed', 'failed', 'failed', 'succeeded'])
    expect(await backend.respawn(pane, { command, server })).toMatchObject({ reason: PANE_CHANGED })
    expect(await tmux.run('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{remain-on-exit} #{pane_title}')).toBe(theirs)
  }, 30_000)

  it('refuses while tmux does not answer, and the next stop works', async () => {
    const row = await agent('terminal')
    const server = Number(await tmux.run('display-message', '-p', '#{pid}')), pid = await pidIn(row.tmuxPane)
    process.kill(server, 'SIGSTOP')
    try {
      await refused(stop(row.agentId), row)
      expect(runs(pid)).toBe(true)
      // tmux may still run it as it wakes: the one command sent is the guarded one.
      expect(ran.filter((args) => args.join(' ').includes('kill-pane'))).toEqual([onPaneServer(paneServers.of(row.agentId, row.runtimes[0]!), `kill-pane -t ${row.tmuxPane}`)])
    } finally { process.kill(server, 'SIGCONT') }
    await stop(row.agentId)
    await savedAsStopped(row)
  }, 40_000)

  it('does not say that a pane was respawned when tmux did not answer', async () => {
    const folder = join(tmux.root, 'silent')
    await mkdir(folder)
    // As a tmux client is: told to end, it exits 0.
    await writeFile(join(folder, 'tmux'), `#!${process.execPath}\nif (process.argv[2] === '-V') console.log('tmux 3.4')\nelse { process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000) }\n`, { mode: 0o755 })
    vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH}`)
    expect(await backend.respawn({ backend: 'tmux', paneId: '%1' }, { command: ['/bin/cat'], cwd: tmux.root, server: '41:9', env: { FIXTURE: 'x' } }))
      .toMatchObject({ state: 'unknown', dispatch: 'possibly_executed' })
  }, 30_000)

  it('ends an agent whose server is out of reach by its process, and one only its pane ends not at all', async () => {
    const row = await agent(), plain = await agent('terminal')
    const [engine, shell] = [await pidIn(row.tmuxPane), await pidIn(plain.tmuxPane)]
    await loseSocket()
    const theirs = await panes()
    await stop(row.agentId)
    await savedAsStopped(row)
    expect(runs(engine)).toBe(false)
    await tmux.run('new-window', '-d', '-t', 'theirs', '/bin/cat')
    const more = await panes()
    expect(more.map((pane) => pane.split(' ')[0])).toContain(plain.tmuxPane)
    await refused(stop(plain.agentId), plain)
    expect([runs(shell), await panes()]).toEqual([true, more])
    expect(more).toEqual(expect.arrayContaining(theirs))
  }, 30_000)

  it('does a stop that arrives twice once, with one answer', async () => {
    const row = await agent()
    const first = stop(row.agentId), second = stop(row.agentId)
    await Promise.all([first, second])
    expect(kill).toHaveBeenCalledOnce()
    await savedAsStopped(row)

    const plain = await agent('terminal')
    await loseSocket()
    await tmux.run('new-window', '-d', '-t', 'theirs', '/bin/cat')
    kill.mockClear()
    const answers = await Promise.allSettled([stop(plain.agentId), stop(plain.agentId)])
    expect(answers.map((answer) => answer.status === 'rejected' && (answer.reason as Error).message)).toEqual([TRY_AGAIN, TRY_AGAIN])
    expect(kill).toHaveBeenCalledOnce()
  }, 30_000)

  // A save keeps both: only rows of one engine give a process up to each other (registry.ts `mergedForSave`).
  it.each(['on its own server', 'read from an old file', 'in no listing', 'of the person\'s own'] as const)(
    'ends nothing of two agents that name one process, until it is gone, their pane %s', async (pane) => {
      const row = await agent('claude'), other = await agent('codex')
      const { pid, identity } = await program()
      for (const one of [row, other]) registry.updateProcessIdentity(one.agentId, identity)
      if (pane === 'in no listing') registry.updateRuntimes(row.agentId, [{ backend: 'tmux', paneId: '%999' }])
      if (pane === 'of the person\'s own') await unlisted(row)
      await registry.flush()
      if (pane === 'read from an old file') {
        const file = join(env.ADAPTER_DATA_DIR, 'registry.json')
        const rows = JSON.parse(await readFile(file, 'utf8')) as Array<Record<string, unknown>>
        await writeFile(file, JSON.stringify(rows.map(({ schemaVersion: _, ...old }) => old)))
        registry.load()
      }
      const before = await panes(), look = vi.spyOn(reconciler, 'look')
      await refused(stop(row.agentId), row)
      expect(registry.byAgent(other.agentId)?.processIdentity?.pid).toBe(pid)
      expect([runs(pid), await panes()]).toEqual([true, before])
      const known = pane === 'on its own server' || pane === 'read from an old file'
      expect(look).toHaveBeenCalledTimes(known ? 0 : 1)
      started[0]!.kill('SIGKILL')
      await vi.waitFor(() => expect(runs(pid)).toBe(false))
      await stop(row.agentId)
      await savedAsStopped(row)
      expect(await panes()).toHaveLength(before.length - (known ? 1 : 0))
    }, 30_000)

  it('counts a server ended whose pid the one that answers has, with another start', async () => {
    const row = await agent('terminal')
    paneServers.made(row.agentId, row.runtimes[0]!, `${await tmux.run('display-message', '-p', '#{pid}')}:1`)
    const before = await panes()
    await stop(row.agentId)
    await savedAsStopped(row)
    expect(await panes()).toEqual(before)
  }, 30_000)

  it('sends no close whose server is not one', async () => {
    const row = await agent('terminal')
    const marker = join(tmux.root, 'ran')
    const runtime = row.runtimes[0] as TmuxRuntimeRef
    const before = await panes()
    for (const server of [undefined, '', '12', '12:', ':9', '1:2}', `1:2},#(touch ${marker})`, `#(touch ${marker})`, '1:2\n']) {
      expect(await backend.kill(runtime, undefined, server)).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    }
    expect([await panes(), existsSync(marker)]).toEqual([before, false])
  })

  describe('what is set on a pane', () => {
    const NAMES = ['FIXTURE_A', 'FIXTURE_B']
    /** The pane's session's variables of [NAMES], its hold (tmux 2.8 says 1 and 0) and its title. */
    const reads = async (pane: string) => [
      (await tmux.run('show-environment', '-t', pane)).split('\n').filter((line) => line.startsWith('FIXTURE_')),
      (await tmux.run('display-message', '-p', '-t', pane, '#{remain-on-exit}')).replace(/^1$/, 'on').replace(/^0$/, 'off'),
      await tmux.run('display-message', '-p', '-t', pane, '#{pane_title}'),
    ]
    const hold = async (pane: string, state: 'on' | 'off') =>
      tmux.run('set-option', paneOptionScope(await tmuxFeatures()), '-t', pane, 'remain-on-exit', state)
    async function ready(pane: string): Promise<void> {
      for (const name of NAMES) await tmux.run('set-environment', '-t', pane, name, 'kept')
      await hold(pane, 'off')
      await tmux.run('select-pane', '-t', pane, '-T', 'before')
    }
    const states = async (runtime: TmuxRuntimeRef, server: string | undefined) => [
      await backend.clearEnv(runtime, NAMES, undefined, server),
      await backend.holdOpen(runtime, undefined, server),
      await backend.setTitle(runtime, 'after; "it\'s" #1', server),
    ].map(({ state }) => state)

    it('is set on the agent\'s own, and on its session alone', async () => {
      const row = await agent(), other = await agent()
      const runtime = row.runtimes[0] as TmuxRuntimeRef, server = paneServers.of(row.agentId, runtime)
      for (const pane of [row.tmuxPane, other.tmuxPane]) await ready(pane)
      expect(await states(runtime, server)).toEqual(['succeeded', 'succeeded', 'succeeded'])
      expect(await reads(row.tmuxPane)).toEqual([[], 'on', 'after; "it\'s" #1'])
      expect(await reads(other.tmuxPane)).toEqual([['FIXTURE_A=kept', 'FIXTURE_B=kept'], 'off', 'before'])
      await backend.releaseHold(runtime, undefined, server)
      expect((await reads(row.tmuxPane))[1]).toBe('off')
    }, 30_000)

    it.each(['another server', 'none on record'] as const)('leaves the pane of that number on the next server as it was, given %s', async (given) => {
      const row = await agent()
      const runtime = row.runtimes[0] as TmuxRuntimeRef, server = given === 'another server' ? paneServers.of(row.agentId, runtime) : undefined
      await replaceServer()
      await ready(runtime.paneId)
      const before = await reads(runtime.paneId)
      expect(before[0]).toHaveLength(2)
      expect(await states(runtime, server)).toEqual(['failed', 'failed', 'failed'])
      expect(await reads(runtime.paneId)).toEqual(before)
      await hold(runtime.paneId, 'on')
      await backend.releaseHold(runtime, undefined, server)
      expect((await reads(runtime.paneId))[1]).toBe('on')
    }, 30_000)

    it('names the agent\'s pane as it is renamed', async () => {
      const row = await agent()
      expect(await terminals.setTitle(row, 'renamed')).toMatchObject({ state: 'succeeded' })
      expect((await reads(row.tmuxPane))[2]).toBe('renamed')
    }, 30_000)
  })

  it('asks which panes are waiting shells as a restore looks, and never in a running core\'s pass', async () => {
    const row = await agent()
    const listings = () => ran.filter((args) => args[0] === 'list-panes').map((args) => args.join(' ').includes('harness-held'))
    ran.length = 0
    await reconciler.trigger()
    expect(listings()).toEqual([false])
    const { survey } = restoreTerminals({ backendFor: (runtime) => terminals.backendFor(runtime), serverOf: (agentId, runtime) => terminals.serverOf(agentId, runtime),
      log() {}, listTmuxPanes: (_owner, waiting) => listTmuxPanes('daemon-a', waiting), cwd: tmux.root, label: () => 'harness-claude' })
    ran.length = 0
    expect([await survey().livePane!(row.runtimes[0]!), await survey().livePane!(row.runtimes[0]!, row.agentId)]).toEqual([true, false])
    expect(listings()).toEqual([true, true])
  }, 30_000)

  it.each([undefined, '0b4f6a8e-6d0c-4bd1-9a51-6c1a3b0f2e77'])('closes the shell an agent waited in on its own server alone (its token: %s)', async (token) => {
    const waits = async () => {
      const made = await backend.create({ command: heldPaneArgv('WAITING', token), label: 'harness-claude-waits' })
      if (made.state !== 'succeeded') throw new Error(made.reason)
      return made
    }
    const said: string[] = [], { killPane } = restoreTerminals({ backendFor: (runtime) => terminals.backendFor(runtime), serverOf: async () => undefined,
      log: (line) => said.push(line), listTmuxPanes: async () => ({ ok: false }), cwd: tmux.root, label: () => 'harness-claude' })
    const panes = async () => (await tmux.run('list-panes', '-a', '-F', '#{pane_id}')).split('\n')
    const { runtime, server } = await waits(), { paneId } = runtime as TmuxRuntimeRef
    paneServers.made('a1', runtime, server)
    await killServer(tmux.run)
    await vi.waitFor(() => tmux.run('new-session', '-d', '-s', 'anchor', '/bin/sleep', '600'))
    const next = await waits()
    expect(next.runtime).toEqual(runtime)
    await killPane(runtime, 'a1', () => true, token)
    // Its own went with its server: nothing is left open, and nothing is said.
    expect([(await panes()).includes(paneId), said]).toEqual([true, []])
    paneServers.made('a1', runtime, next.server)
    await killPane(runtime, 'a1', () => true, token)
    expect([(await panes()).includes(paneId), said]).toEqual([false, []])
  }, 30_000)

  describe('what is read of a pane', () => {
    /** [rows]' screens as text, read together; null of one that could not be read. A tmux 2.8 pads a joined line with blanks. */
    const screens = (rows: RegisteredSession[]) => Promise.all(rows.map(async (row) => {
      const read = await terminals.capture(row, { mode: 'visible', ansi: false })
      return read.state === 'succeeded' ? read.value.replace(/ +$/gm, '').trim() : null
    }))
    /** What the next server's panes show. */
    async function theirsSay(): Promise<void> {
      for (const pane of await panes()) await tmux.run('send-keys', '-t', pane.split(' ')[0]!, 'THEIRS', 'Enter')
      await vi.waitFor(async () => { for (const pane of await panes()) expect(await tmux.run('capture-pane', '-p', '-t', pane.split(' ')[0]!)).toContain('THEIRS\nTHEIRS') })
    }
    const shown = async (row: RegisteredSession, text: string) => { await vi.waitFor(async () => expect((await screens([row]))[0]).toContain(text)) }

    it('is the agent\'s own', async () => {
      const row = await agent(), shell = await agent('terminal')
      const runtime = row.runtimes[0] as TmuxRuntimeRef, server = paneServers.of(row.agentId, runtime)
      await shown(row, 'OURS')
      expect(await backend.paneInfo(runtime, server)).toMatchObject({ pid: await pidIn(row.tmuxPane) })
      expect(await backend.paneState(runtime, server)).toMatchObject({ dead: false })
      expect(await backend.rootProcess(runtime, server)).toBe(await pidIn(row.tmuxPane))
      expect(await backend.rootProcess({ backend: 'tmux', paneId: '%999' }, server)).toBe('missing')
      expect(await terminals.leaseShell(shell)).toMatchObject({ agentId: shell.agentId })
    }, 30_000)

    it('is its engine\'s on its own server still, once that has made the socket it lost again', async () => {
      const row = await agent(), runtime = row.runtimes[0] as TmuxRuntimeRef, server = paneServers.of(row.agentId, runtime)
      const pid = await pidIn(row.tmuxPane)
      forgetTmuxServer()
      heardTmuxServer(server)
      await unlink(tmux.socket)
      expect(await backend.rootProcess(runtime, server)).toBe(pid)
      // Asked again once, and no more: a server that has ended has none.
      await killServer(tmux.run)
      expect(await backend.rootProcess(runtime, server)).toBe('missing')
    }, 30_000)

    it.each(['ended', 'runs on, out of reach'] as const)('is nothing of the pane of that number on the next server, its own having %s', async (own) => {
      const row = await agent(), shell = await agent('terminal')
      const runtime = row.runtimes[0] as TmuxRuntimeRef, server = paneServers.of(row.agentId, runtime)
      await (own === 'ended' ? replaceServer() : loseSocket())
      await tmux.run('new-window', '-d', '-t', 'theirs', '/bin/cat')
      await theirsSay()
      expect((await panes()).map((pane) => pane.split(' ')[0])).toEqual(expect.arrayContaining([row.tmuxPane, shell.tmuxPane]))
      expect(await screens([row])).toEqual([null])
      expect(await screens([row, shell])).toEqual([null, null])
      expect(await terminals.captureRetained({ ...row, active: false })).toMatchObject({ state: 'failed' })
      expect(await backend.paneInfo(runtime, server)).toBeNull()
      expect(await backend.paneState(runtime, server)).toBe(own === 'ended' ? 'gone' : 'unknown')
      expect(await terminals.leaseShell(shell)).toBe(own === 'ended' ? 'ended' : 'unknown')
    }, 30_000)

    it.each(['ended', 'runs on, out of reach'] as const)('is no engine of the pane of that number on the next server, once its own server %s', async (own) => {
      const { agentId, tmuxPane, runtimes } = await agent()
      const runtime = runtimes[0] as TmuxRuntimeRef, server = paneServers.of(agentId, runtime)
      // As a restart leaves the row that did not see its engine come up.
      registry.clearProcessIdentity(agentId)
      const row = registry.byAgent(agentId)!
      await (own === 'ended' ? replaceServer() : loseSocket())
      await tmux.run('respawn-pane', '-k', '-t', tmuxPane, join(tmux.root, 'claude'))
      const pid = await pidIn(tmuxPane)
      await vi.waitFor(async () => expect(await lookupPaneEngineProcess(backend, runtime, 'claude')).toMatchObject({ ok: true, identity: { pid } }))
      const swap = createPaneSwap({ byAgent: (id) => registry.byAgent(id), serverOf: (id, on) => terminals.serverOf(id, on),
        prepareSessionResume: async () => {}, keepAbandonedConversation() {}, stopNative: async () => {}, askRunning: async () => null,
        typedAgo: () => Infinity, door: () => {}, ending: () => {} })
      expect(await swap.paneSwapDeps(row, { backend, runtime }).terminate(250)).toBe(own === 'ended' ? 'gone' : 'failed')
      expect(runs(pid)).toBe(true)
      expect(await lookupPaneEngineProcess(backend, runtime, 'claude', server)).toMatchObject({ ok: false, unknown: own !== 'ended' })
      expect((await terminals.validate(row)).state).toBe(own === 'ended' ? 'gone' : 'unknown')
      expect((await checkSessionRuntime(backend, row, runtime)).state).toBe(own === 'ended' ? 'gone' : 'unknown')
      expect(registry.byAgent(agentId)?.processIdentity).toBeFalsy()
    }, 30_000)

    it('is nothing with no server on record', async () => {
      const row = await agent(), shell = await agent('terminal')
      await shown(row, 'OURS')
      paneServers.keep([])
      expect(await screens([row])).toEqual([null])
      expect(await backend.paneInfo(row.runtimes[0] as TmuxRuntimeRef)).toBeNull()
      expect(await terminals.leaseShell(shell)).toBe('unknown')
    }, 30_000)

    it('is each agent\'s own of three read together, the middle one\'s pane gone, then of the next server\'s one alone', async () => {
      const rows = [await agent(), await agent(), await agent()]
      for (const row of rows) await shown(row, 'OURS')
      await tmux.run('kill-pane', '-t', rows[1]!.tmuxPane)
      expect(await screens(rows)).toEqual(['OURS', null, 'OURS'])
      await replaceServer()
      await theirsSay()
      const next = await agent()
      await shown(next, 'OURS')
      expect(await screens([rows[0]!, next, rows[2]!])).toEqual([null, 'OURS', null])
    }, 30_000)

    it('is the screen as drawn', async () => {
      const row = await agent(), other = await agent()
      const server = paneServers.of(row.agentId, row.runtimes[0]!)!
      for (const line of ['123:456', server, 'another tmux server']) await tmux.run('send-keys', '-t', row.tmuxPane, line, 'Enter')
      const screen = ['OURS', '123:456', '123:456', server, server, 'another tmux server', 'another tmux server'].join('\n')
      await shown(row, screen)
      await shown(other, 'OURS')
      expect(await screens([row])).toEqual([screen])
      expect(await screens([row, other])).toEqual([screen, 'OURS'])
    }, 30_000)
  })

  describe('with no server on record', () => {
    it('looks for the pane first, and closes it on the server the pass saw it on', async () => {
      const row = await agent()
      paneServers.keep([])
      await stop(row.agentId)
      await savedAsStopped(row)
      expect(await panes()).toHaveLength(1)
      expect(left()).toEqual([])
    }, 30_000)

    it.each(['claude', 'terminal', 'no process'] as const)('saves %s as stopped when the pane is in no listing, its process ended first', async (kind) => {
      const row = await agent(kind === 'terminal' ? 'terminal' : 'claude')
      const { pid, identity } = await program()
      if (kind === 'no process') registry.clearProcessIdentity(row.agentId)
      if (kind === 'claude') registry.updateProcessIdentity(row.agentId, identity)
      registry.updateRuntimes(row.agentId, [{ backend: 'tmux', paneId: '%999' }])
      await stop(row.agentId)
      await savedAsStopped(row)
      expect([runs(pid), left()]).toEqual([kind !== 'claude', []])
    }, 30_000)

    it.each(['runs', 'is gone'] as const)('saves an agent whose own process %s as stopped, its process ended and the pane left', async (process) => {
      const row = await agent()
      const { pid, identity } = await program()
      registry.updateProcessIdentity(row.agentId, identity)
      if (process === 'is gone') {
        started[0]!.kill('SIGKILL')
        await vi.waitFor(() => expect(runs(pid)).toBe(false))
      }
      await unlisted(row)
      const before = await panes()
      await stop(row.agentId)
      await savedAsStopped(row)
      expect([runs(pid), await panes()]).toEqual([false, before])
      expect(left()).toEqual([expect.stringMatching(/ · pane left open · no server on record$/)])
      expect(kill).not.toHaveBeenCalled()
    }, 30_000)

    it.each(['a terminal', 'an agent with no process saved', 'a guest'] as const)('ends nothing of %s', async (kind) => {
      const row = await agent(kind === 'a terminal' ? 'terminal' : 'claude')
      const { pid, identity } = await program()
      if (kind === 'an agent with no process saved') registry.clearProcessIdentity(row.agentId)
      if (kind === 'a guest') {
        registry.updateProcessIdentity(row.agentId, identity)
        registry.byAgent(row.agentId)!.guest = 'fixture'
      }
      await unlisted(row)
      const before = await panes()
      await refused(stop(row.agentId), row)
      expect([runs(pid), await panes()]).toEqual([true, before])
      expect(kill).not.toHaveBeenCalled()
    }, 30_000)

    /** An agent whose engine a restart did not see come up, in a pane that no pass lists. */
    async function waiting(): Promise<RegisteredSession> {
      const row = await agent()
      const server = paneServers.of(row.agentId, row.runtimes[0]!)!
      expect(registry.clearProcessIdentity(row.agentId, server)).toBe(true)
      await tmux.run('set-option', paneOptionScope(await tmuxFeatures()), '-t', row.tmuxPane, '@harness_daemon', 'daemon-b')
      paneServers.keep([])
      return registry.byAgent(row.agentId)!
    }

    it('closes the pane of an agent that waits for its engine, on the server it waits on', async () => {
      const row = await waiting(), pid = await pidIn(row.tmuxPane)
      await stop(row.agentId)
      await savedAsStopped(row)
      expect((await panes()).map((pane) => pane.split(' ')[0])).toEqual(['%0'])
      await vi.waitFor(() => expect(runs(pid)).toBe(false))
    }, 30_000)

    it('leaves the next server\'s pane open as it stops one, no pass having seen that server', async () => {
      const row = await waiting()
      await replaceServer()
      const theirs = await panes()
      vi.spyOn(reconciler, 'look').mockResolvedValue(undefined as never)
      await stop(row.agentId)
      await savedAsStopped(row)
      expect(await panes()).toEqual(theirs)
    }, 30_000)

    // Neither is left for Stop to weigh: a save gives the pane, or an engine's process, to the row that took it (registry.ts).
    it.each(['pane', 'process'] as const)('ends nothing of the row that has lost its %s to another', async (shared) => {
      const row = await agent(), other = await agent()
      if (shared === 'pane') registry.updateRuntimes(other.agentId, row.runtimes)
      else registry.updateProcessIdentity(other.agentId, row.processIdentity!)
      // Stop refuses while that save is on its way.
      await registry.flush()
      paneServers.keep([])
      await reconciler.trigger()
      const before = await panes(), pid = row.processIdentity!.pid
      const named = registry.list().flatMap((one) => one.processIdentity?.pid === pid ? [one.agentId === row.agentId ? 'the row' : 'another'] : [])
      const signals = vi.spyOn(process, 'kill')
      await stop(row.agentId)
      const sent = signals.mock.calls.filter(([, signal]) => signal !== 0)
      expect([registry.byAgent(row.agentId), registry.byAgent(other.agentId)?.agentId]).toEqual([undefined, other.agentId])
      // Its own signals first: a process that ended with none of them was ended by something else (#6307).
      const said = `process ${pid}, named before the stop by ${named.join(' and ') || 'no row'} · ${left().join(' · ') || 'no [stop] line'}`
      expect(sent, said).toEqual([])
      expect(kill).not.toHaveBeenCalled()
      expect([runs(pid), await panes()], `${said} · no signal from this stop`).toEqual([true, before])
    }, 30_000)
  })

  describe('a respawn', () => {
    const NEXT = { command: ['/bin/sh', '-c', 'echo RESPAWNED; exec cat'] }
    /** Every pane: its program, and what a respawn sets on it. */
    const marks = () => tmux.run('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{pane_dead} #{remain-on-exit} #{@harness_engine_exit}')

    it.each([
      ['with no variables', {}],
      ['with variables', { env: { FIXTURE: 'x' } }],
      ['into a waiting shell', { expects: { is: 'waiting' } }],
    ] as const)('changes nothing of the next server\'s pane, %s', async (_what, control) => {
      const row = await agent(), server = paneServers.of(row.agentId, row.runtimes[0]!)
      await replaceServer()
      await tmux.run('set-option', '-w', '-t', row.tmuxPane, '@harness_engine_exit', '7')
      const theirs = await marks()
      expect(await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { ...NEXT, ...control, server }))
        .toEqual({ state: 'failed', dispatch: 'not_started', reason: 'env' in control && !(await tmuxFeatures()).respawnEnv
          ? expect.stringContaining('older than 3.1') : PANE_CHANGED })
      expect(await marks()).toBe(theirs)
      await killServer(tmux.run)
      expect(await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { ...NEXT, ...control, server }))
        .toMatchObject({ state: 'failed', dispatch: 'not_started' })
    }, 30_000)

    it('is not sent for a pane with neither its server nor its start known', async () => {
      const row = await agent(), before = await marks()
      ran.length = 0
      expect(await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, NEXT)).toMatchObject({ state: 'failed', dispatch: 'not_started' })
      expect(ran.flat().filter((word) => /respawn-pane|source-file/.test(word))).toEqual([])
      expect(await marks()).toBe(before)
    }, 30_000)

    it.each([['its server on record', false], ['its start alone', true]])('is not started in a pane that is gone, by %s', async (_by, start) => {
      const row = await agent(), server = paneServers.of(row.agentId, row.runtimes[0]!)
      await tmux.run('kill-pane', '-t', row.tmuxPane)
      const before = await marks()
      expect(await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { ...NEXT, ...(start ? { expects: { is: 'waiting' } } : { server }) }))
        .toMatchObject({ state: 'failed', dispatch: 'not_started' })
      expect(await marks()).toBe(before)
    }, 30_000)

    // A tmux client sends no command over 16 KB, and a quote is five characters of a command inside another's.
    it.each([['16,200 letters', 'a'.repeat(16_200)], ['16,200 quotes', "'".repeat(16_200)]])('starts a launch of %s', async (_what, words) => {
      const row = await agent(), pid = await pidIn(row.tmuxPane), server = paneServers.of(row.agentId, row.runtimes[0]!)
      const answer = await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { command: ['/bin/sh', '-c', `echo LONG; exec cat #${words}`], server })
      // Before tmux 3.1 no command goes on stdin: refused as a whole, and the pane is as it was.
      if (!(await tmuxFeatures()).respawnEnv) {
        expect([answer, await pidIn(row.tmuxPane)]).toMatchObject([{ state: 'failed', dispatch: 'not_started' }, pid])
        return
      }
      expect(answer).toMatchObject({ state: 'succeeded' })
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', row.tmuxPane)).toContain('LONG'))
    }, 30_000)

    it('replaces the program of its own pane, and says which server ran it', async () => {
      const row = await agent(), pid = await pidIn(row.tmuxPane), server = paneServers.of(row.agentId, row.runtimes[0]!)
      expect(await backend.respawn(row.runtimes[0] as TmuxRuntimeRef, { ...NEXT, server })).toEqual({ state: 'succeeded', dispatch: 'executed', server })
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', row.tmuxPane)).toContain('RESPAWNED'))
      expect(runs(pid)).toBe(false)
    }, 30_000)
  })
})
