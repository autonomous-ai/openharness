/**
 * Harness started with CLAUDE_CONFIG_DIR or CODEX_HOME set, an agent made, and Harness started again without it (#6416),
 * on the real daemon with the fake engines. The folder was System default and is on no list any more: its agents had no
 * Switch, and none could be restarted. One whose conversation is System default's file too goes on, on any account; one
 * whose conversation is in that folder alone stays as it is, and the reason is told. Every account is made up.
 */
import { mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, fileOf, type Json, type TestAccount } from './harness/accounts.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import type { HomeEngine } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined
afterEach(async () => { await on?.close(); on = undefined })

const ENGINES: [HomeEngine, string][] = [['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']]
/** Where each engine keeps its conversations. */
const HISTORY = { claude: ['projects'], codex: ['sessions', 'archived_sessions'] }

/** A daemon started with [variable] naming a folder of the person's own, whose history is System default's or its [own]. */
async function begun(engine: HomeEngine, variable: string, own = false): Promise<TestAccount> {
  let folder = '', standard = ''
  on = await AccountsDaemon.start(undefined, (d) => {
    d.env.CODEX_HOME = d.engineConfig.codexHome = join(d.env.HOME!, '.codex')
    standard = join(d.env.HOME!, engine === 'claude' ? '.claude' : '.codex')
    folder = join(d.env.HOME!, 'mine')
    mkdirSync(folder, { mode: 0o700 })
    for (const part of HISTORY[engine]) {
      mkdirSync(join(own ? folder : standard, part), { recursive: true })
      if (!own) symlinkSync(join(standard, part), join(folder, part))
    }
    d.env[variable] = folder
  })
  const { d } = on
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-160).join('\n')}`) })
  return { engine, id: '', email: '', home: null, files: folder, settings: folder, trust: join(folder, engine === 'claude' ? '.claude.json' : 'config.toml') }
}

/** Harness starts again without the variable. [reboot]: its tmux server ended too, and every agent with it. */
async function again(variable: string, reboot = false): Promise<void> {
  const { d, client } = on!
  client.close()
  await d.stop()
  if (reboot) await d.tmux.run('kill-server')
  if (variable === 'CODEX_HOME') d.env.CODEX_HOME = join(d.env.HOME!, '.codex')
  else delete d.env[variable]
  await d.start()
  on!.client = await LocalClient.connect(d)
  await until('the accounts service', () => on!.list(), 60_000)
}

const placeOf = async (agent: AccountAgent): Promise<Json> => {
  const { requestId: _, ...said } = await on!.client.request('accounts_list', { agentId: agent.id }, 60_000)
  return said
}
/** A tap by the account's name. A daemon just started takes no switch until it has read the agent. */
const picked = (agent: AccountAgent, to: TestAccount): Promise<{ answer: Json; mark: number }> => until('a switch to be answered', async () => {
  const said = await agent.tap({ to: to.id })
  return said.answer.why === 'not_ready' ? null : said
}, 30_000, 200)
const homeOf = (row: Json, engine: HomeEngine): string | null => row[engine === 'claude' ? 'claudeHome' : 'codexHome'] ?? null

it.each(ENGINES)('%s: with System default\'s history it goes to an account and to System default, restarts, and comes back after the computer does', async (engine, variable) => {
  const mine = await begun(engine, variable)
  const moved = await AccountAgent.begin(on!, mine), kept = await AccountAgent.begin(on!, mine), before = await moved.row()
  const file = fileOf(moved.transcript(mine)), keptFile = fileOf(kept.transcript(mine))
  expect([file, keptFile]).not.toContain(undefined)

  await again(variable)
  const a = await on!.systemDefault(engine), b = await on!.account(engine)
  expect(await until('the agent to be read', async () => { const said = await placeOf(moved); return said.error ? null : said }, 30_000, 200))
    .toEqual({ agentId: moved.id, account: null, leaves: true })
  for (const to of [b, a]) {
    const { answer, mark } = await picked(moved, to)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    expect(await moved.ended(mark)).toBeUndefined()
    expect(await moved.row()).toMatchObject({ id: moved.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
    expect(await placeOf(moved)).toEqual({ agentId: moved.id, account: to.id })
    expect(fileOf(moved.transcript(to))).toBe(file)
    await moved.turn(`on ${to === a ? 'System default' : 'the added one'}`)
    expect(moved.said(to, 'before the limit')).toBe(1)
  }

  // The other one stays where it was until the person restarts it.
  expect((await on!.client.request('agent_restart', { agentId: kept.id }, 90_000)).error).toBeUndefined()
  await kept.turn('restarted')
  expect(await placeOf(kept)).toEqual({ agentId: kept.id, account: a.id })
  expect([fileOf(kept.transcript(a)), kept.said(a, 'before the limit')]).toEqual([keptFile, 1])
}, 240_000)

it.each(ENGINES)('%s: one that ran there as the computer went off comes back on System default, in its conversation', async (engine, variable) => {
  const mine = await begun(engine, variable), agent = await AccountAgent.begin(on!, mine), { sessionId } = await agent.row()
  await again(variable, true)
  const a = await on!.systemDefault(engine)
  await until('the agent to be back', async () => (await agent.row()).status === 'active' || null, 60_000, 100)
  await agent.turn('back')
  expect(await agent.row()).toMatchObject({ id: agent.id, sessionId })
  expect(await placeOf(agent)).toEqual({ agentId: agent.id, account: a.id })
  expect([agent.said(a, 'before the limit'), agent.said(a, 'back')]).toEqual([1, 1])
}, 240_000)

it.each(ENGINES)('%s: with a history of its own it is stopped by no switch, and the reason is told', async (engine, variable) => {
  const mine = await begun(engine, variable, true), agent = await AccountAgent.begin(on!, mine), before = await agent.row()
  await again(variable)
  const b = await on!.account(engine), engines = agent.engines()
  expect(await until('the agent to be read', async () => { const said = await placeOf(agent); return said.error ? null : said }, 30_000, 200))
    .toEqual({ agentId: agent.id, account: null, leaves: false })
  const { answer } = await picked(agent, b)
  expect(answer).toMatchObject({ error: 'REFUSED', why: 'home_unknown' })
  expect(await agent.row()).toMatchObject({ sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
  expect(homeOf(await agent.row(), engine)).toBe(homeOf(before, engine))
  expect(agent.engines()).toEqual(engines)
  expect(agent.transcript(b)).toBeUndefined()
  await agent.turn('still here')
  expect(agent.said(mine, 'still here')).toBe(1)
}, 240_000)
