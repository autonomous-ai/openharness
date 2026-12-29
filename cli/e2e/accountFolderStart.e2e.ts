/**
 * Harness started again from the pane of an agent on an added account, with that account's folder in its environment
 * (#6416), on the real daemon with the fake engines. It took the folder for System default: the account left the list, its
 * agents stood under System default, and a switch to it failed every time. The tmux server such a daemon started lives on
 * through the update that mends it, and gave the folder to each new pane. Every account is made up; both have one login.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, fileOf, type TestAccount } from './harness/accounts.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import type { HomeEngine } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined
afterEach(async () => { await on?.close(); on = undefined })

it.each<[HomeEngine, string]>([['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']])('%s: the account stays in the list, an agent goes to it and back, and a new pane has nothing of it', async (engine, variable) => {
  on = await AccountsDaemon.start(undefined, (d) => {
    // Codex's own place, which it has with no variable: this start leaves the variable out.
    d.env.CODEX_HOME = d.engineConfig.codexHome = join(d.env.HOME!, '.codex')
    mkdirSync(d.env.CODEX_HOME, { recursive: true, mode: 0o700 })
  })
  const { d } = on
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-160).join('\n')}`) })
  const a = await on.systemDefault(engine), b = await on.account(engine, { as: a })
  const listed = async () => (await on!.list()).find((each) => each.engine === engine)!.accounts.map((each: { id: string }) => each.id)
  const there = await AccountAgent.begin(on, b), agent = await AccountAgent.begin(on, a), before = await agent.row(), file = fileOf(agent.transcript(a))
  expect(await listed()).toEqual([a.id, b.id])

  on.client.close()
  const from = d.log().length
  d.env[variable] = b.home!
  // As in the server a daemon with the folder started.
  await d.tmux.run('set-environment', '-g', variable, b.home!)
  await d.restart()
  on.client = await LocalClient.connect(d)
  await until('the accounts service', () => on!.list(), 60_000)
  // The master's, and nothing of the core or a service it starts, which have the folder no more.
  expect(d.log().slice(from).match(/\[env\] .* left out/g)).toEqual([`[env] ${engine} · an added account's folder is not System default's · left out`])

  const field = engine === 'claude' ? 'claudeHome' : 'codexHome', at = (account: TestAccount) => account.home ?? (engine === 'codex' ? account.files : null)
  expect(await listed()).toEqual([a.id, b.id])
  expect([(await there.row())[field], (await agent.row())[field]]).toEqual([at(b), at(a)])
  for (const to of [b, a]) {
    // A daemon just started takes no switch until it has read the agent.
    const { answer, mark } = await until('a switch to be answered', async () => {
      const said = await agent.tap({ to: to.id })
      return said.answer.why === 'not_ready' ? null : said
    }, 30_000, 200)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    expect(await agent.ended(mark)).toBeUndefined()
    const row = await agent.row()
    expect(row).toMatchObject({ id: agent.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
    expect(row[field]).toBe(at(to))
    expect(fileOf(agent.transcript(to))).toBe(file)
    await agent.turn(`on ${to === a ? 'System default' : 'the added one'}`)
  }

  // On that server: one restarted and one new on System default run there, and a Terminal has the folder no more.
  // Not `restarted`: the fake Codex says its session again only with its next turn.
  expect((await on.client.request('agent_restart', { agentId: agent.id }, 90_000)).error).toBeUndefined()
  await agent.turn('restarted')
  const fresh = await AccountAgent.begin(on, a)
  for (const each of [agent, fresh]) {
    expect((await each.row())[field]).toBe(at(a))
    expect(fileOf(each.transcript(a))).toBeDefined()
  }
  const terminal = await on.client.request('agent_create', { engine: 'terminal', cwd: d.projectsDir }, 60_000)
  expect(terminal.error).toBeUndefined()
  const pane = await until('the terminal', async () => (await on!.agents()).find((each) => each.id === terminal.agent.id && each.status === 'active')?.tmuxPane, 60_000, 50)
  expect((await d.paneEnvironment(pane, 'terminal'))[variable]).toBeUndefined()
}, 240_000)
