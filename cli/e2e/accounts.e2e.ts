/**
 * The person's accounts on the real daemon (services/accounts.ts), in the edge host and in the core's process, as on
 * Windows: System default and an added account of each engine, each signed in as somebody made up, and the same list once
 * the daemon was restarted. The engines are the fakes: nobody signs in to anything.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { claudeReportPath } from '../src/lib/quotaReports.js'
import { LocalClient } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'

type Json = Record<string, any>
const RESETS = Math.floor(Date.now() / 1000) + 3 * 3600

describe('the accounts', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it.each<[string, Record<string, string>]>([
    ['in the edge host', {}],
    ["in the core's process, as on Windows", { HARNESSD_SERVICES: 'none' }],
  ])('%s: each on the list with its state and usage, under the id usage_read knows, the same after a restart, and in no log', async (_, env) => {
    const d = daemon = await IsolatedDaemon.create({ env })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-80).join('\n')}`) })
    for (const engine of ['claude', 'codex'] as const) writeFileSync(join(d.binDir, engine), fakeEngineShim(engine, { ...d.engineConfig, accounts: {} }), { mode: 0o755 })

    const home = d.env.HOME!
    const signIn = (folder: string, account: Json): string => {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'fake-account.json'), JSON.stringify(account))
      return folder
    }
    const claude = (name: string, plan: string) => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: plan })
    const codex = (name: string, usedPercent: number) => ({ accountId: `account-${name}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: RESETS } } })
    signIn(join(home, '.claude'), claude('ada', 'max'))
    signIn(d.engineConfig.codexHome, codex('ada', 12))
    const grace = { claude: claude('grace', 'pro'), codex: codex('grace', 34) }
    const reported = (usedPercent: number, folder?: string): void => {
      const file = claudeReportPath(d.dataDir, folder)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: usedPercent, resets_at: RESETS } }), { mode: 0o600 })
    }

    await d.start()
    reported(56)
    const list = async (client: LocalClient): Promise<Json[]> => {
      const answer = await client.request('accounts_list', {}, 60_000)
      expect(answer.error, JSON.stringify(answer)).toBeUndefined()
      return answer.engines
    }
    const shown = (engines: Json[]) => engines.map((each) => each.accounts.map((row: Json) =>
      [row.email, row.organization, row.plan, row.state, row.number, row.inUse, row.usage.map((read: Json) => [read.window, read.usedPercent, read.resetsAt])]))

    let client = await LocalClient.connect(d)
    // The edge host connects a moment after the core is up.
    expect((await until('the accounts service', () => list(client), 60_000)).map((each) => each.accounts.length)).toEqual([1, 1])
    const ids: Json = {}, added: Json = {}
    // Each added by a sign-in, as a person adds one.
    for (const engine of ['claude', 'codex'] as const) {
      const answer = await client.request('accounts_add', { engine, creationId: randomUUID() }, 60_000)
      expect(answer.account, JSON.stringify(answer)).toMatchObject({ engine, made: true })
      ids[engine] = answer.account.id
      added[engine] = signIn(answer.account.home, grace[engine])
      if (engine === 'claude') reported(78, added.claude)
      await client.request('accounts_list', { refresh: ids[engine] }, 60_000)
    }
    const before = await list(client)
    const of = (usedPercent: number) => [['five_hour', usedPercent, RESETS * 1000]]
    expect(shown(before)).toEqual([
      [['ada@example.invalid', 'Organization of ada', 'max', 'in', null, true, of(56)], ['grace@example.invalid', 'Organization of grace', 'pro', 'in', 1, false, of(78)]],
      [[null, null, null, 'in', null, true, of(12)], [null, null, null, 'in', 1, false, of(34)]],
    ])
    expect(before.map((each) => each.accounts[1].id)).toEqual([ids.claude, ids.codex])
    for (const { engine, accounts } of before) for (const { id, key } of accounts) {
      const { providers } = await client.request('usage_read', { profile: { engine, id } }, 60_000)
      expect(providers).toEqual([expect.objectContaining({ provider: engine, account: key, outcome: 'answered' })])
    }
    client.close()

    await d.restart()
    client = await LocalClient.connect(d)
    // The usage service connects beside the accounts', a moment after them at times.
    const after = await until('the accounts and their usage after a restart', async () => {
      const engines = await list(client)
      expect(shown(engines)).toEqual(shown(before))
      return engines
    }, 60_000)
    expect(after.map((each) => each.accounts.map((row: Json) => [row.id, row.key]))).toEqual(before.map((each) => each.accounts.map((row: Json) => [row.id, row.key])))

    // The folder of the one in use is deleted: the list says so as soon as a start does.
    expect((await client.request('accounts_update', { engine: 'claude', action: 'use', id: ids.claude }, 60_000)).error).toBeUndefined()
    rmSync(added.claude, { recursive: true })
    const [start] = (await client.request('accounts_list', { newAgents: true }, 60_000)).engines
    expect(start).toEqual({ engine: 'claude', newAgents: ids.claude, missing: true, name: null, number: 1 })
    expect(shown(await list(client))[0][1]).toEqual([null, null, null, 'missing', 1, true, []])
    client.close()
    expect(d.log()).not.toMatch(/example\.invalid|Organization of|org-(?:ada|grace)|account-(?:ada|grace)/)
  })

  it('one that a running agent is on is told by its id, also once it has stopped, and is not removed while it can\'t go', async () => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-80).join('\n')}`) })
    for (const engine of ['claude', 'codex'] as const) writeFileSync(join(d.binDir, engine), fakeEngineShim(engine, { ...d.engineConfig, accounts: {} }), { mode: 0o755 })
    const cwd = join(d.projectsDir, 'account')
    mkdirSync(cwd, { recursive: true })
    await d.start()
    const client = await LocalClient.connect(d)
    const { id, home: path } = await until('the account added', async () =>
      (await client.request('accounts_add', { engine: 'claude', creationId: randomUUID() }, 60_000)).account, 60_000)
    writeFileSync(join(path, 'fake-account.json'), JSON.stringify({ email: 'grace@example.invalid', orgId: 'org-grace', subscriptionType: 'pro' }))

    const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true, claudeHome: path }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId: string = created.agent.id
    // From here on the core has a record of it to resume from, beside its running row.
    await until('the agent on its conversation', async () =>
      (await client.request<{ agents: Json[] }>('agents_list', {}, 30_000)).agents.some((agent) => agent.id === agentId && agent.sessionId), 60_000)
    // Nobody is signed in to System default here: it can't go there (#5895).
    expect(await client.request('accounts_remove', { id }, 5 * 60_000)).toEqual({ error: 'AGENT_STAYS', agents: [{ agentId, why: 'signed_out' }], requestId: expect.any(String) })

    const on = async (its: string): Promise<Json> => {
      const { requestId: _, ...answer } = await client.request('accounts_list', { agentId: its }, 60_000)
      return answer
    }
    expect(await on(agentId)).toEqual({ agentId, account: id })
    // Codex's own login, whose folder is written out on the agent's row.
    const codex = await client.request('agent_create', { engine: 'codex', cwd, bypassPermission: true }, 90_000)
    expect(codex.error, JSON.stringify(codex)).toBeUndefined()
    const { accounts } = (await client.request('accounts_list', {}, 60_000)).engines.find((each: Json) => each.engine === 'codex')
    expect(await until('the Codex agent on its account', async () => {
      const answer = await on(codex.agent.id)
      return answer.account ? answer : null
    }, 60_000)).toEqual({ agentId: codex.agent.id, account: accounts[0].id })
    expect(await on('no-such-agent')).toEqual({ error: 'NOT_FOUND' })
    // One with no turn yet may not be stopped: the core isn't sure of its conversation.
    await client.turn(agentId, 'before the stop')
    expect((await client.request('agent_delete', { agentId }, 60_000)).error).toBeUndefined()
    await until('the agent to stop', async () =>
      (await client.request<{ agents: Json[] }>('agents_list', { includeStopped: true }, 30_000)).agents.some((agent) => agent.id === agentId && agent.status === 'stopped'), 60_000)
    expect(await on(agentId)).toEqual({ agentId, account: id })
    client.close()
  })
})
