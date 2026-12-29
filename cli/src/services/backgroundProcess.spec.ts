import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CoreApi } from '../core/api.js'
import type { BackgroundDeps } from './background.js'
import { runBackgroundService } from './backgroundProcess.js'
import { runServiceProcess, type ServiceProcessOptions } from './process.js'

// The real default reaches a real socket: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))

describe('what agents still run, looked at in a process of its own', () => {
  afterEach(() => vi.clearAllMocks())

  function started() {
    let options!: ServiceProcessOptions, deps!: Partial<BackgroundDeps>, core!: CoreApi
    const stop = vi.fn()
    const service = runBackgroundService({
      dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop } },
      start: (api, given) => { core = api; deps = given!; return {} },
    })
    return { service, stop, options, deps, core }
  }

  it('follows the core\'s agents, and a count published reaches the core on the run it was told of', async () => {
    const { options, core } = started()
    expect(options).toMatchObject({ name: 'background', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't', requests: {} })
    const events: string[] = []
    core.agents.follow!((event) => {
      events.push(event.kind)
      if (event.kind === 'running') core.agents.publishFrame!(event.session, { background: { count: 2, waits: true } })
    }, { each: true, frames: true })
    const session = { agentId: 'a1', engine: 'agy', frameEpoch: 'core:1' }
    const query = vi.fn(async (name: string): Promise<Record<string, unknown>> => name === 'follow_agents' ? { agents: [session] } : { ok: true })
    options.onConnected!({ query } as never)
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('frame_part', { agentId: 'a1', frameEpoch: 'core:1', fields: { background: { count: 2, waits: true } } }))
    expect(query).toHaveBeenCalledWith('follow_agents', { each: true, frames: true })
    options.onEvent!({ kind: 'agent', event: { kind: 'ended', agentId: 'a1' } })
    expect(events).toEqual(['running', 'ended'])
    // Nothing goes to a connection that is gone.
    options.onDisconnected!()
    const asked = query.mock.calls.length
    core.agents.publishFrame!(session as never, {})
    expect(query).toHaveBeenCalledTimes(asked)
  })

  it('is told that the daemon is back at its second connection, not at its first', () => {
    const { options, deps } = started()
    const back = vi.fn()
    deps.reconnected!(back)
    const connection = { query: vi.fn(async () => ({ agents: [] })) } as never
    options.onConnected!(connection)
    expect(back).not.toHaveBeenCalled()
    options.onDisconnected!()
    options.onConnected!(connection)
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('runs as a real service by default, that answers nothing, and stops as one', () => {
    const { service, stop } = started()
    service.stop()
    expect(stop).toHaveBeenCalledTimes(1)
    runBackgroundService({ dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    expect(vi.mocked(runServiceProcess).mock.calls.at(-1)![0]).toMatchObject({ name: 'background', requests: {} })
  })
})
