/**
 * The person's agents and their accounts (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"),
 * on the real daemon with the fake engines: each verb is run in a real pane, by an agent's own shell. Every account is made up.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, GO_ON, type TestAccount } from './harness/accounts.js'
import { CLI_ROOT, until } from './harness/daemon.js'
import type { HomeEngine } from './harness/movedHomes.js'

let on: AccountsDaemon
beforeAll(async () => { on = await AccountsDaemon.start() }, 120_000)
afterAll(async () => { await on?.close() })

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`
let ran = 0
/** `harness <args>`, run by [agent]'s own shell in its pane: its exit code and what it printed. */
async function harness(agent: AccountAgent, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const at = join(on.d.root, `harness-${++ran}`)
  const command = [process.execPath, '--import', join(CLI_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'), join(CLI_ROOT, 'src', 'cli.ts'), ...args].map(quoted).join(' ')
  writeFileSync(`${at}.sh`, `${command} > ${quoted(`${at}.out`)} 2> ${quoted(`${at}.err`)}\necho $? > ${quoted(`${at}.part`)}\nmv ${quoted(`${at}.part`)} ${quoted(`${at}.code`)}\n`)
  await agent.turn(`!background sh ${at}.sh`)
  await until(`harness ${args[0]} to end`, () => existsSync(`${at}.code`), 60_000, 50)
  const read = (what: string): string => readFileSync(`${at}.${what}`, 'utf8').trim()
  return { code: Number(read('code')), out: read('out'), err: read('err') }
}
async function named(account: TestAccount, name: string): Promise<TestAccount> {
  const { error } = await on.client.request('accounts_update', { engine: account.engine, action: 'rename', id: account.id, name })
  if (error) throw new Error(`accounts_update: ${error}`)
  return account
}

it.each<HomeEngine>(['claude', 'codex'])('%s: an agent moves another by harness switch, to an account by its label: the same pane and conversation, and no message', async (engine) => {
  const { d, client } = on, from = d.log().length
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-120).join('\n')}`) })
  const a = await named(await on.account(engine), 'Personal'), b = await named(await on.account(engine), 'Work')
  const lead = await AccountAgent.begin(on, engine === 'claude' ? a : await on.account('claude')), agent = await AccountAgent.begin(on, a)
  expect((await client.request('agent_update', { agentId: agent.id, name: 'reviewer' })).error).toBeUndefined()
  const before = await agent.row()

  const moved = await harness(lead, 'switch', 'reviewer', '--account', 'work')
  expect(moved).toEqual({ code: 0, out: 'reviewer is on Work now, same conversation.', err: '' })
  const after = await agent.row()
  expect(after).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', [engine === 'claude' ? 'claudeHome' : 'codexHome']: b.home })
  expect([agent.said(b, 'before the limit'), agent.said(b, GO_ON)]).toEqual([1, 0])

  const again = await harness(lead, 'switch', 'reviewer', '--account', 'Work', '--json')
  expect([again.code, JSON.parse(again.out)]).toEqual([0, { agent: 'reviewer', result: 'already_there', from: null, account: 'Work' }])
  const back = await harness(lead, 'switch', 'reviewer', '--account', 'Personal')
  expect([back.code, back.out]).toEqual([5, ''])
  expect(back.err).toMatch(/^An agent switched reviewer (?:just now|\d minutes? ago)\. Wait \d+ minutes?, or ask the person\.$/)
  expect(agent.engines()).toHaveLength(1)
  expect(JSON.stringify([moved, again, back])).not.toMatch(/example\.invalid/)
  await on.clear()
})
