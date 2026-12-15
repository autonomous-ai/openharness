import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreApi } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { agentCleanupCoreApi, runAgentCleanupService } from './agentCleanupProcess.js'
import { runServiceProcess, type CoreConnection, type ServiceProcessOptions } from './process.js'

// The real default reaches a real socket: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))

const kid = (agentId: string) => ({ agentId, sessionId: `s-${agentId}`, startedBy: 'agent', parentAgentId: 'lead' }) as RegisteredSession

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-cleanup-process-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.clearAllMocks() })

describe('the agent cleanup in its own process', () => {
  const setup = () => {
    let options: ServiceProcessOptions | null = null
    let api: CoreApi | null = null
    const port = { typed: vi.fn(), forgetTold: vi.fn(async () => true), stop: vi.fn() }
    /** The stops the cleanup heard, as it follows agents (services/followLink.ts). */
    const stops: string[] = []
    let refresh: (() => Promise<void>) | undefined
    const stop = vi.fn()
    const service = runAgentCleanupService({
      dataDir: dir, socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop } },
      create: (core, deps) => {
        api = core
        refresh = deps?.refresh
        core.agents.follow!((event) => { if (event.kind === 'stopped') stops.push(event.agentId) }, { running: false })
        return { port, look: vi.fn(), closeStartedBy: vi.fn() }
      },
    })
    return { options: options!, api: api!, port, refresh: refresh!, service, stop, stops }
  }

  it('hears from the core which harness was closed and which the person typed into, and nothing else', () => {
    const { options, port, stops } = setup()
    expect(options).toMatchObject({ name: 'agentCleanup', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    // The apps ask it nothing: its one request is the core's own (core/agentCleanupLink.ts), which no client's is routed to.
    expect(Object.keys(options.requests)).toEqual(['forgetTold'])
    options.onEvent!({ kind: 'agent', event: { kind: 'stopped', agentId: 'lead' } })
    // A core from before stops were followed (2026-11-15) says one so. Delete on or after 2026-12-18.
    options.onEvent!({ kind: 'closed', agentId: 'older' })
    options.onEvent!({ kind: 'typed', agentId: 'kid' })
    options.onEvent!({ kind: 'typed', agentId: '' })
    options.onEvent!({ kind: 'closed' })
    options.onEvent!({ kind: 'other', agentId: 'x' })
    expect(stops).toEqual(['lead', 'older'])
    expect(port.typed.mock.calls).toEqual([['kid']])
  })

  it('erases what a harness being deleted was told when the core asks, and says so only once it is erased', async () => {
    const { options, port } = setup()
    const ask = (payload: Record<string, unknown>) => options.requests.forgetTold!(payload, { local: true, owner: true })
    expect(await ask({ agentId: 'kid' })).toEqual({ ok: true })
    expect(port.forgetTold).toHaveBeenCalledWith('kid')
    port.forgetTold.mockResolvedValueOnce(false)
    expect(await ask({ agentId: 'kid' })).toEqual({ ok: false })
    // Asked wrongly, nothing is erased.
    expect(await ask({})).toEqual({ error: 'INVALID_REQUEST' })
    expect(await ask({ agentId: '' })).toEqual({ error: 'INVALID_REQUEST' })
    expect(await ask({ agentId: 7 })).toEqual({ error: 'INVALID_REQUEST' })
    expect(port.forgetTold).toHaveBeenCalledTimes(2)
  })

  it('reads the live agents from the core before it acts, and none when the core cannot say', async () => {
    const { options, api, refresh } = setup()
    // No core yet: none.
    await refresh()
    expect(api.agents.live()).toEqual([])
    let answer: Record<string, unknown> = { agents: [kid('k1')] }
    const query = vi.fn(async (_query: string, _payload?: Record<string, unknown>) => answer)
    options.onConnected!({ query } satisfies CoreConnection)
    await refresh()
    expect(query).toHaveBeenCalledWith('live', {})
    expect(api.agents.live().map((s) => s.agentId)).toEqual(['k1'])
    answer = { error: 'UNKNOWN_QUERY' }
    await refresh()
    expect(api.agents.live()).toEqual([])
    options.onDisconnected!()
    await refresh()
    expect(api.agents.live()).toEqual([])
  })

  it('learns from the core how its daemon is reached, once, for what it asks of other machines', async () => {
    const { options, api, refresh } = setup()
    const query = vi.fn(async (name: string): Promise<Record<string, unknown>> => name === 'daemon'
      ? { command: 'harness', port: 18473, machineId: 'machine-1', autonomousEnv: 'prod' } : { agents: [] })
    options.onConnected!({ query } satisfies CoreConnection)
    await refresh()
    await refresh()
    expect(api.daemon.port).toBe(18473)
    expect(api.daemon.machineId()).toBe('machine-1')
    expect(query.mock.calls.filter(([name]) => name === 'daemon')).toHaveLength(1)
  })

  it('asks the core when a harness last moved and to close it, and takes no answer as none and not closed', async () => {
    const query = vi.fn(async (name: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
      (name === 'lastActivity' ? { at: payload.agentId === 'k1' ? 1_000 : null } : { closed: true }))
    const ask = (name: string, payload: Record<string, unknown>) => query(name, payload)
    const api = agentCleanupCoreApi(dir, () => [kid('k1')], ask, () => null)
    expect(await api.agents.lastActivity!('k1')).toBe(1_000)
    expect(await api.agents.lastActivity!('k2')).toBeNull()
    expect(await api.agents.closeStarted!('k1', 'now')).toEqual({ closed: true })
    expect(query).toHaveBeenLastCalledWith('closeStarted', { agentId: 'k1', mode: 'now' })
    // Past the ceiling is said only when it is.
    await api.agents.closeStarted!('k1', 'idle', true)
    expect(query).toHaveBeenLastCalledWith('closeStarted', { agentId: 'k1', mode: 'idle', pastCeiling: true })
    await api.agents.closeStarted!('k1', 'idle')
    expect(query).toHaveBeenLastCalledWith('closeStarted', { agentId: 'k1', mode: 'idle' })
    expect(api.agents.byAgent('k1')?.agentId).toBe('k1')
    // What Hachi started handed to the person is counted by the core (core/agentQueries.ts `count`).
    api.count!('hachi_handed_to_person')
    expect(query).toHaveBeenLastCalledWith('count', { metric: 'hachi_handed_to_person' })
    const gone = agentCleanupCoreApi(dir, () => [], async () => { throw new Error('the core went away') }, () => null)
    expect(await gone.agents.lastActivity!('k1')).toBeNull()
    expect(await gone.agents.closeStarted!('k1', 'idle')).toEqual({ error: 'SERVICE_UNAVAILABLE' })
  })

  it('stops its looks with the process', () => {
    const { service, port, stop } = setup()
    service.stop()
    expect(port.stop).toHaveBeenCalled()
    expect(stop).toHaveBeenCalled()
  })

  // The Swarm was deleted on 2026-11-14 (services/swarmLeftovers.ts): what it left goes as the edge host starts, where the
  // cleanup runs by default, not only inside the core.
  it('deletes what the Swarm left in the data folder as it starts', async () => {
    mkdirSync(join(dir, 'super-tabs'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const service = runAgentCleanupService({ dataDir: dir, socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't', run: () => ({ stop: vi.fn() }) })
    // The log line is the sweep's last step, after every name is looked at: wait for it, then the folder is surely gone.
    // Waiting for the folder first raced the dozen names still to look at under a loaded test:core run.
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[agent-cleanup] removed 1 of the Swarm\'s files and folders from the data folder'))
    expect(existsSync(join(dir, 'super-tabs'))).toBe(false)
    await service.stop()
  })

  it('runs as a real service by default, on the cleanup', async () => {
    vi.useFakeTimers()
    try {
      const service = runAgentCleanupService({ dataDir: dir, socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
      const options = vi.mocked(runServiceProcess).mock.calls.at(-1)![0]
      expect(options.name).toBe('agentCleanup')
      // The real cleanup on the process's core API: a harness closed, what it started is asked of the core and closed.
      const query = vi.fn(async (name: string, _payload?: Record<string, unknown>) => (name === 'live' ? { agents: [kid('k1')] } : { closed: true }))
      options.onConnected!({ query })
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      options.onEvent!({ kind: 'agent', event: { kind: 'stopped', agentId: 'lead' } })
      await vi.advanceTimersByTimeAsync(0)
      // It asks nothing of the owner's other machines, so never how this daemon is reached (#5466).
      expect(query.mock.calls).toEqual([['live', {}], ['closeStarted', { agentId: 'k1', mode: 'now' }]])
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[agent-cleanup\] closed k1: the harness that started it was closed/))
      service.stop()
    } finally { vi.useRealTimers() }
  })
})
