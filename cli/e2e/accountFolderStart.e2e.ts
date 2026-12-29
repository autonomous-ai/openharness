/**
 * Harness started again from the pane of an agent on an added account, with that account's folder in its environment
 * (#6416), on the real daemon with the fake engines. It took the folder for System default: the account left the list, its
 * agents stood under System default, and a switch to it failed every time. Every account is made up; both have one login.
 */
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, fileOf, type TestAccount } from './harness/accounts.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import type { HomeEngine } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined
afterEach(async () => { await on?.close(); on = undefined })

it.each<[HomeEngine, string]>([['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']])('%s: the account stays in the list, and an agent goes to it and back', async (engine, variable) => {
  on = await AccountsDaemon.start()
  const { d } = on
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-160).join('\n')}`) })
  const a = await on.systemDefault(engine), b = await on.account(engine, { as: a })
  const homes = async () => (await on!.list()).find((each) => each.engine === engine)!.accounts.map((each: { home: string | null }) => each.home)
  const there = await AccountAgent.begin(on, b), agent = await AccountAgent.begin(on, a), before = await agent.row(), file = fileOf(agent.transcript(a))
  expect(await homes()).toEqual([null, b.home])

  on.client.close()
  const from = d.log().length
  d.env[variable] = b.home!
  await d.restart()
  on.client = await LocalClient.connect(d)
  await until('the accounts service', () => on!.list(), 60_000)
  // The master's, and nothing of the core or a service it starts, which have the folder no more.
  expect(d.log().slice(from).match(/\[env\] .* left out/g)).toEqual([`[env] ${engine} · an added account's folder is not System default's · left out`])

  const field = engine === 'claude' ? 'claudeHome' : 'codexHome', at = (account: TestAccount) => account.home ?? (engine === 'codex' ? account.files : null)
  expect(await homes()).toEqual([null, b.home])
  expect([(await there.row())[field], (await agent.row())[field]]).toEqual([at(b), at(a)])
  for (const to of [b, a]) {
    const { answer, mark } = await agent.tap({ to: to.id })
    expect(answer.error).toBeUndefined()
    expect(await agent.ended(mark)).toBeUndefined()
    const row = await agent.row()
    expect(row).toMatchObject({ id: agent.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
    expect(row[field]).toBe(at(to))
    expect(fileOf(agent.transcript(to))).toBe(file)
    await agent.turn(`on ${to === a ? 'System default' : 'the added one'}`)
  }
  // One started now on System default runs there.
  expect((await (await AccountAgent.begin(on, a)).row())[field]).toBe(at(a))
}, 240_000)
