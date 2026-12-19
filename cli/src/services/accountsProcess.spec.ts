import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNTS_REQUESTS } from '../core/api.js'
import type { AccountsDeps } from './accounts.js'
import { runAccountsService } from './accountsProcess.js'
import { runServiceProcess, type ServiceProcessOptions } from './process.js'

// The real default reaches a real socket: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))

describe('the accounts in their own process', () => {
  afterEach(() => vi.clearAllMocks())

  function started() {
    let options!: ServiceProcessOptions, deps!: Partial<AccountsDeps>
    const dataDirs: string[] = [], machineIds: string[] = []
    runAccountsService({
      dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop: vi.fn() } },
      start: (core, given) => {
        deps = given!; dataDirs.push(core.dataDir); machineIds.push(core.daemon.machineId())
        return { accounts_list: (_payload, asker) => ({ guest: asker.guest ?? null }) }
      },
    })
    return { options, deps, dataDirs, machineIds }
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
    query.mockResolvedValue({ error: 'UNKNOWN_QUERY' })
    await expect(deps.rows!()).rejects.toThrow()
  })

  it('are connected once the core took them, and not before', async () => {
    const { options, deps } = started()
    let connected = false
    void deps.connected!.then(() => { connected = true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(connected).toBe(false)
    options.onConnected!({ query: vi.fn() } as never)
    await deps.connected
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
