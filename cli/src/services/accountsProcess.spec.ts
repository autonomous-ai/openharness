import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNTS_REQUESTS, type CoreApi } from '../core/api.js'
import type { AccountsDeps } from './accounts.js'
import { runAccountsService } from './accountsProcess.js'
import { runServiceProcess, type ServiceProcessOptions } from './process.js'
import { coreLinks } from './coreLinks.js'

// The real default reaches a real socket: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))

describe('the accounts in their own process', () => {
  afterEach(() => vi.clearAllMocks())

  function started() {
    let options!: ServiceProcessOptions, deps!: Partial<AccountsDeps>, api!: CoreApi
    const dataDirs: string[] = [], machineIds: string[] = []
    runAccountsService({
      dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop: vi.fn() } },
      start: (core, given) => {
        api = core; deps = given!; dataDirs.push(core.dataDir); machineIds.push(core.daemon.machineId())
        return { accounts_list: (_payload, asker) => ({ guest: asker.guest ?? null }) }
      },
    })
    return { options, deps, dataDirs, machineIds, core: () => api }
  }

  it('answer from this process, with the asker the core named, under the machine id the usage service has here', async () => {
    const { options, dataDirs, machineIds } = started()
    expect(options).toMatchObject({ name: 'accounts', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    expect([dataDirs, machineIds]).toEqual([['/data'], ['']])
    expect(await options.requests.accounts_list!({}, { local: false, owner: false, guest: 'kim@example.invalid' })).toEqual({ guest: 'kim@example.invalid' })
  })

  it("ask the core for its agents as they are then, the stopped ones too, and never take a core that can't say for none", async () => {
    const { options, deps } = started()
    await expect(deps.rows!()).rejects.toThrow()
    const query = vi.fn(async () => ({ agents: [{ agentId: 'a1' }, { agentId: 'a2', status: 'stopped' }] }) as Record<string, unknown>)
    options.onConnected!({ query } as never)
    expect((await deps.rows!()).map((row) => row.agentId)).toEqual(['a1', 'a2'])
    expect(query).toHaveBeenCalledWith('agents')
    expect(await deps.live!()).toEqual([{ agentId: 'a1' }, { agentId: 'a2', status: 'stopped' }])
    expect(query).toHaveBeenLastCalledWith('live')
    query.mockResolvedValue({ error: 'UNKNOWN_QUERY' })
    await expect(deps.live!()).rejects.toMatchObject({ code: 'AGENTS_UNREAD' })
    await expect(deps.rows!()).rejects.toThrow()
  })

  it('are connected once the core took them, and not before', async () => {
    const { options, deps } = started()
    let connected = false
    void deps.connected!.then(() => { connected = true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(connected).toBe(false)
    let again = 0
    deps.reconnected!(() => { again++ })
    options.onConnected!({ query: vi.fn(async () => ({})) } as never)
    await deps.connected
    expect(again).toBe(0)
    options.onDisconnected!()
    options.onConnected!({ query: vi.fn(async () => ({})) } as never)
    expect(again).toBe(1)
  })

  it("follow the core's agents, and publish on the run they were told of", async () => {
    const { options, core } = started()
    const events: string[] = []
    core().agents.follow!((event) => {
      events.push(event.kind)
      if (event.kind === 'running') core().agents.publishFrame!(event.session, { accountState: { show: 'none' } })
    }, { each: true, frames: true })
    const session = { agentId: 'a1', engine: 'claude', frameEpoch: 'core:1' }
    const query = vi.fn(async (name: string): Promise<Record<string, unknown>> => name === 'follow_agents' ? { agents: [session] } : { ok: true })
    options.onConnected!({ query } as never)
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('frame_part', { agentId: 'a1', frameEpoch: 'core:1', fields: { accountState: { show: 'none' } } }))
    expect(query).toHaveBeenCalledWith('follow_agents', { each: true, frames: true })
    options.onEvent!({ kind: 'agent', event: { kind: 'ended', agentId: 'a1' } })
    expect(events).toEqual(['running', 'ended'])
    options.onDisconnected!()
    const asked = query.mock.calls.length
    core().agents.publishFrame!(session as never, {})
    expect(query).toHaveBeenCalledTimes(asked)
  })

  it('count over their own link: an add, a remove and a switch reach the core as a count, and one no core takes is lost (#5944)', async () => {
    const { options, core } = started()
    expect(() => core().count!('account_add_claude_ok')).not.toThrow()
    const query = vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true }))
    // As the service's process holds it while connected (services/process.ts), under the name it runs as.
    coreLinks.set(options.name, { query })
    try {
      core().count!('account_remove_codex_in_use')
      expect(query).toHaveBeenCalledWith('count', { metric: 'account_remove_codex_in_use' })
      expect(query).not.toHaveBeenCalledWith('count', { metric: 'account_add_claude_ok' })
      query.mockRejectedValueOnce(new Error('gone'))
      expect(() => core().count!('account_switch_claude_tap_done')).not.toThrow()
      expect(query).toHaveBeenCalledWith('count', { metric: 'account_switch_claude_tap_done' })
      await new Promise((resolve) => setImmediate(resolve))
    } finally { coreLinks.delete(options.name) }
  })

  it('run as a real service by default, answering every request the core routes to them', () => {
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-process-')))
    try {
      runAccountsService({ dataDir, socketPath: join(dataDir, 'daemon-1.sock'), machineId: 'm', token: 't' })
      const options = vi.mocked(runServiceProcess).mock.calls.at(-1)![0]
      expect(options.name).toBe('accounts')
      expect(Object.keys(options.requests)).toEqual([...ACCOUNTS_REQUESTS])
    } finally { rmSync(dataDir, { recursive: true, force: true }) }
  })
})
