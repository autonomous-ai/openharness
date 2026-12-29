/**
 * The person's agents and their accounts (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"),
 * on two real daemons with the fake engines: each verb is run in a real pane, by an agent's own shell, but where a test says
 * otherwise. Every account is made up.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, fileOf, GO_ON, type Json, type TestAccount } from './harness/accounts.js'
import { CLI_ROOT, sourcesCli, until } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'
import { mcp } from './harness/mcp.js'
import { holdStart } from './harness/movedHomes.js'

/** One pair of computers for all, linked to each other: the agents are on the first but where a test says. */
let fleet: Fleet, on: AccountsDaemon, there: AccountsDaemon
beforeAll(async () => {
  const env = { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }
  fleet = await startFleet({ mutual: true, envA: env, envB: env })
  on = await AccountsDaemon.over(fleet.a.daemon, fleet.a.machineId)
  there = await AccountsDaemon.over(fleet.b.daemon, fleet.b.machineId)
  fleet.backend.setExperiment('agents_start_agents', true)
  await until('agents may start harnesses', () => {
    const file = join(on.d.dataDir, 'agent-settings.json')
    return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).agentsStartAgents === true
  }, 30_000)
}, 120_000)
afterAll(async () => {
  for (const each of [on, there]) each?.client.close()
  await fleet?.close()
})
afterEach(async () => { for (const each of [on, there]) if (!each.client.closed) await each.clear() })
beforeEach(() => {
  const from = [on, there].map(({ d }) => d.log().length)
  onTestFailed(() => [on, there].forEach(({ d }, i) => { console.log(`---- the log of ${['machine-a', 'machine-b'][i]}\n${d.log().slice(from[i]).split('\n').slice(-120).join('\n')}`) }))
})

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`
let ran = 0
/** All that was printed and answered here, for the last test: read there, as a watch is never waited for. */
const said: Array<() => string> = []
interface Ran { code: number; out: string; err: string; /** From its last line to its end. */ tookToEnd: number }
/** `harness <args>`, run by [agent]'s own shell in its pane: its exit code and what it printed. */
const harness = async (agent: AccountAgent, ...args: string[]): Promise<Ran> => (await begun(agent, ...args)).end()
/** The same while it runs. */
async function begun(agent: AccountAgent, ...args: string[]): Promise<{ out(): string; end(): Promise<Ran> }> {
  const at = join(on.d.root, `harness-${++ran}`)
  const command = [process.execPath, '--import', join(CLI_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'), join(CLI_ROOT, 'src', 'cli.ts'), ...args].map(quoted).join(' ')
  writeFileSync(`${at}.sh`, `${command} > ${quoted(`${at}.out`)} 2> ${quoted(`${at}.err`)}\necho $? > ${quoted(`${at}.part`)}\nmv ${quoted(`${at}.part`)} ${quoted(`${at}.code`)}\n`)
  await agent.turn(`!background sh ${at}.sh`)
  const read = (what: string): string => existsSync(`${at}.${what}`) ? readFileSync(`${at}.${what}`, 'utf8').trim() : ''
  said.push(() => read('out'), () => read('err'))
  return {
    out: () => read('out'),
    async end() {
      await until(`harness ${args[0]} to end`, () => existsSync(`${at}.code`), 60_000, 50)
      return { code: Number(read('code')), out: read('out'), err: read('err'), tookToEnd: statSync(`${at}.code`).mtimeMs - statSync(`${at}.out`).mtimeMs }
    },
  }
}
/** The same in its own turn, as its shell tool runs it: the turn is open until the command has ended. */
const inTurn = (agent: AccountAgent, ...args: string[]) => spawned(agent.on, agent.pane, ...args)
/** The same from [pane] of [at]'s computer, none for a terminal that is the person's. */
function spawned(at: AccountsDaemon, pane: string, ...args: string[]): Promise<Omit<Ran, 'tookToEnd'>> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...sourcesCli(), ...args], { env: { ...at.d.env, TMUX_PANE: pane }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => {
      said.push(() => out, () => err)
      resolve({ code: code ?? -1, out: out.trim(), err: err.trim() })
    })
  })
}
/** [agent] at work until the function it returns is called. */
async function atWork(agent: AccountAgent): Promise<() => void> {
  const name = `turn-${++ran}`
  agent.send(`!until ${name}`)
  await until('its turn', () => agent.said(agent.a, `!until ${name}`) === 1, 30_000, 20)
  return () => writeFileSync(join(agent.on.d.root, `${name}.release`), 'the whole answer')
}
async function named(account: TestAccount, name: string, at = on): Promise<TestAccount> {
  const { error } = await at.client.request('accounts_update', { engine: account.engine, action: 'rename', id: account.id, name })
  if (error) throw new Error(`accounts_update: ${error}`)
  return account
}

it('an agent moves another by harness switch, to an account by its label: the same pane and conversation, and no message', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer')
  const before = await agent.row()

  const moved = await harness(lead, 'switch', 'reviewer', '--account', 'work')
  expect(moved).toMatchObject({ code: 0, out: 'reviewer is on Work now, same conversation.', err: '' })
  const after = await agent.row()
  expect(after).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', claudeHome: b.home })
  expect([agent.said(b, 'before the limit'), agent.said(b, GO_ON)]).toEqual([1, 0])

  const again = await harness(lead, 'switch', 'reviewer', '--account', 'Work', '--json')
  expect([again.code, JSON.parse(again.out)]).toEqual([0, { agent: 'reviewer', result: 'already_there', from: null, account: 'Work' }])
  const back = await harness(lead, 'switch', 'reviewer', '--account', 'Personal')
  expect([back.code, back.out]).toEqual([5, ''])
  expect(back.err).toMatch(/^An agent switched reviewer (?:just now|\d minutes? ago)\. Wait \d+ minutes?, or ask the person\.$/)
  expect(agent.engines()).toHaveLength(1)
  expect(JSON.stringify([moved, again, back])).not.toMatch(/example\.invalid/)
})

it('harness wait ends as the agent stops at its limit, and once it is switched waits for the turn it goes on with', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  const lead = await AccountAgent.begin(on, b), agent = await AccountAgent.begin(on, a, 'reviewer')

  agent.send('!hold')
  await until('its turn', () => agent.said(a, '!hold') === 1, 30_000, 20)
  const waiting = await begun(lead, 'wait', 'reviewer'), watching = await begun(lead, 'watch', 'reviewer')
  await until('watch to follow it', () => watching.out().includes('working'), 30_000, 50)
  await agent.limit('five_hour')
  const stopped = await waiting.end(), [first, ...rest] = stopped.out.split('\n')
  expect([stopped.code, stopped.err]).toEqual([3, ''])
  expect(first).toMatch(/^reviewer: needs the person · at its 5-hour limit on Personal, resets \S/)
  expect(rest.at(-1)).toBe('Next: harness switch reviewer --account Work  (to have it go on there)')
  // The ask its service holds for 25 s doesn't hold the command.
  expect(stopped.tookToEnd).toBeLessThan(5_000)

  // Its engine has ended, and the next one hasn't started: it isn't stopped.
  const start = holdStart(on.d, agent.pane), moving = await begun(lead, 'switch', 'reviewer', '--account', 'Work')
  try {
    await start.waiting()
    expect((await harness(lead, 'wait', 'reviewer', '--timeout', '4s')).code).toBe(124)
  } finally { start.release() }
  const done = await harness(lead, 'wait', 'reviewer')
  expect([done.code, done.out.split('\n')[0]]).toEqual([0, 'reviewer: idle · read it: harness show reviewer'])
  expect(agent.said(b, GO_ON)).toBe(1)
  expect((await moving.end()).code).toBe(0)

  await until('watch to say it is done', () => watching.out().includes('done'), 30_000, 50)
  const told = watching.out().split('\n').map((line) => line.replace(/^\S+ reviewer: /, '').replace(/(?<=resets ).*/, '…').replace(/(?<=^(?:working|done|needs person)):.*/, ''))
  expect(told.filter((line) => line !== 'working')).toEqual(['limit: 5-hour limit on Personal, resets …', 'needs person', 'switched: Personal to Work, by an agent', 'done'])
  expect(JSON.stringify([stopped, done, watching.out()])).not.toMatch(/example\.invalid|made up/)
})

it('a Codex agent at its limit is switched as a Claude Code one is: harness wait names harness switch, and it moves (#5900)', async () => {
  const a = await named(await on.account('codex'), 'Personal'), b = await named(await on.account('codex'), 'Work')
  const lead = await AccountAgent.begin(on, await on.account('claude')), agent = await AccountAgent.begin(on, a, 'reviewer')
  const before = await agent.row()

  agent.send('!hold')
  await until('its turn', () => agent.said(a, '!hold') === 1, 30_000, 20)
  const waiting = await begun(lead, 'wait', 'reviewer')
  await agent.limit('five_hour')
  const stopped = await waiting.end()
  expect([stopped.code, stopped.err, stopped.out.split('\n').at(-1)]).toEqual([3, '', 'Next: harness switch reviewer --account Work  (to have it go on there)'])

  const asked = await harness(lead, 'switch', 'reviewer', '--account', 'work')
  expect(asked).toMatchObject({ code: 0, out: 'reviewer is on Work now, same conversation.', err: '' })
  expect(await agent.row()).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', codexHome: b.home })
  // The conversation is the one file under both, as every account's is System default's (#5900), and one engine runs it.
  expect([fileOf(agent.transcript(b)), agent.said(b, 'before the limit'), agent.engines().length]).toEqual([fileOf(agent.transcript(a)), 1, 1])
  expect(JSON.stringify([stopped, asked])).not.toMatch(/example\.invalid/)
})

it('one agent spreads its work over the accounts by these commands alone: it reads what is left, starts one on each, and goes on past a limit', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  on.spend(b, 35, 5)
  await on.list({ refresh: b.id })
  const lead = await AccountAgent.begin(on, a, 'lead')
  // It works in a project, where the ones it starts work too.
  writeFileSync(join(lead.cwd, 'README.md'), 'a project\n')

  const left = await harness(lead, 'accounts')
  expect([left.code, left.err]).toEqual([0, ''])
  const [, personal, work] = /\n    Personal +5h 10% used, resets (\S.*)\n      you\n    Work +5h 35% used, resets (\S.*)/.exec(left.out)!
  expect(personal).not.toBe(work)

  for (const [account, name] of [['Personal', 'typos'], ['Work', 'api-tests']]) {
    const started = await harness(lead, 'new', 'claude', '--account', account, '--name', name, '--', '!hold')
    expect(started, started.err).toMatchObject({ code: 0, out: expect.stringContaining(`${name} `) })
  }
  const typos = await AccountAgent.named(on, a, 'typos'), tests = await AccountAgent.named(on, b, 'api-tests'), before = await typos.row()
  expect([before.claudeHome, (await tests.row()).claudeHome]).toEqual([a.home, b.home])
  const listed = await harness(lead, 'ps')
  expect(listed.out).toMatch(/\ntypos .*Personal/)
  expect(listed.out).toMatch(/\napi-tests .*Work/)
  expect((await harness(lead, 'accounts')).out).toMatch(/\n    Personal .*\n      you, typos\n    Work .*\n      api-tests/)

  const waiting = await begun(lead, 'wait', 'typos')
  await typos.limit('five_hour')
  const stopped = await waiting.end()
  expect([stopped.code, stopped.err]).toEqual([3, ''])
  expect(stopped.out).toMatch(/^typos: needs the person · at its 5-hour limit on Personal, resets \S/)
  const next = await harness(lead, 'accounts', '--next', 'claude', '--for', 'typos')
  expect([next.code, next.out]).toEqual([0, `Next after Personal: Work · 5h 35% used, resets ${work}`])
  expect(await harness(lead, 'switch', 'typos', '--account', 'Work')).toMatchObject({ code: 0, out: 'typos is on Work now, same conversation.', err: '' })
  const done = await harness(lead, 'wait', 'typos')
  expect([done.code, done.out.split('\n')[0]]).toEqual([0, 'typos: idle · read it: harness show typos'])
  expect((await harness(lead, 'show', 'typos')).out).toContain(`answer 1: ${GO_ON}`)
  expect(await typos.row()).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', claudeHome: b.home })
  expect([typos.said(b, GO_ON), typos.engines().length]).toEqual([1, 1])

  // The other account spent too, for days.
  const last = await begun(lead, 'wait', 'api-tests'), { mark } = tests
  tests.send('!limit weekly')
  await tests.shows('none', mark)
  const spent = await last.end()
  expect([spent.code, spent.out.split('\n').at(-1)]).toEqual([3, expect.stringMatching(/^Next: tell the person: every Claude Code account is at its limit, first reset \S/)])
  const none = await harness(lead, 'accounts', '--next', 'claude')
  expect([none.code, none.out]).toEqual([1, ''])
  expect(none.err).toMatch(/^No Claude Code account has room on machine-a\. First reset: Personal, \S.*, in (?:2 h|1 h \d+ min)\.$/)
})

it('an agent that switches itself: its turn ends whole, then it goes on there after one message, and straight back is too soon', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  const agent = await AccountAgent.begin(on, a, 'reviewer'), before = await agent.row(), release = await atWork(agent), { mark } = agent
  expect(await inTurn(agent, 'switch', '--account', 'Work')).toEqual({ code: 0, err: '', out: 'Switches to Work when this turn ends, in the same conversation. Then you are told to go on.' })
  // The conversation is the one file under both accounts (#5844), so nothing of it was copied.
  expect([await agent.row(), fileOf(agent.transcript(b))]).toMatchObject([{ claudeHome: a.home, status: 'active' }, fileOf(agent.transcript(a))])
  release()
  expect(await agent.ended(mark)).toBeUndefined()
  await until('its message', () => agent.said(b, GO_ON) === 1, 30_000, 20)
  expect(await agent.row()).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', claudeHome: b.home })
  expect(readFileSync(agent.transcript(b)!, 'utf8')).toContain('the whole answer')
  const back = await inTurn(agent, 'switch', '--account', 'Personal', '--json')
  expect([back.code, JSON.parse(back.out)]).toMatchObject([5, { result: 'refused', code: 'TOO_SOON', from: 'Work', account: 'Personal' }])
  expect([agent.said(b, GO_ON), agent.engines().length]).toEqual([1, 1])
})

// #6018: at its limit Claude Code 2.1.357 drew its menu with another third row than "Upgrade your plan", which Harness did not
// know: the automatic switch could not close it and was refused, the agent standing at its limit. The fake draws both forms seen
// (fakeEngine.mjs `!limit`); the third row spends or asks for money, and is never picked.
it.each([['Switch to usage credits', 'credits'], ['Add funds to continue with usage credits', 'funds']])(
  'with automatic switching on, an agent at its limit with the menu of usage credits (%s): it moves by itself, the menu closed by its first row, and is told once to go on', async (_, form) => {
    const a = await on.account('claude'), b = await on.account('claude')
    const agent = await AccountAgent.begin(on, a), before = await agent.row(), picks = join(on.d.root, 'limit-menu-picks')
    const ended = (from: number): string | undefined => /\[accounts\] claude switch · (?:tap|agent|auto) · (?!waits\b)\w+.*/.exec(on.d.log().slice(from))?.[0]
    // Turned on as Settings ▸ Accounts does.
    const automatic = (enabled: boolean): Promise<Json> => on.client.request('accounts_update', { action: 'automatic', enabled })
    expect(await automatic(true)).toMatchObject({ automatic: true })
    try {
      rmSync(picks, { force: true })
      const from = on.d.log().length
      agent.send(`!limit weekly ${form}`)
      expect(await until('the switch to end', () => ended(from), 120_000, 50)).toBe('[accounts] claude switch · auto · done')
      await until('its message', () => agent.said(b, GO_ON) === 1, 30_000, 20)
      expect(await agent.row()).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active', claudeHome: b.home })
      expect([readFileSync(picks, 'utf8'), agent.said(b, GO_ON), agent.engines().length]).toEqual(['1\n', 1, 1])
    } finally { await automatic(false) }
  })

it("the person taps another account while an agent's ask waits: it goes where the person said", async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work'), c = await named(await on.account('claude'), 'Spare')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer'), release = await atWork(agent)
  const asked = await harness(lead, 'switch', 'reviewer', '--account', 'Work')
  expect(asked).toMatchObject({ code: 0, out: 'reviewer switches to Work when its turn ends, within 30 minutes. To hear how it ended: harness wait reviewer' })
  const { answer, mark } = await agent.tap({ to: c.id })
  expect(answer.error).toBeUndefined()
  const waiting = await begun(lead, 'wait', 'reviewer')
  release()
  expect(await agent.ended(mark)).toBeUndefined()
  expect(await waiting.end()).toMatchObject({ code: 0, out: expect.stringMatching(/^reviewer: idle · .*\n  \S+ switched: Personal to Spare, by a tap/) })
  expect([(await agent.row()).claudeHome, fileOf(agent.transcript(b)), agent.said(c, GO_ON)]).toEqual([c.home, fileOf(agent.transcript(c)), 0])
})

it("text typed between an agent's ask and the turn's end: nothing is closed, and the text stays", async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer'), running = agent.engines(), release = await atWork(agent), { mark } = agent
  expect((await harness(lead, 'switch', 'reviewer', '--account', 'Work')).code).toBe(0)
  await on.d.tmux.run('send-keys', '-t', agent.pane, '-l', 'not sent yet')
  await until('the text in the box', async () => (await agent.screen()).includes('not sent yet'), 10_000, 20)
  release()
  expect(await agent.shows(/moved|refused|none/, mark, 120_000)).toMatchObject({ show: 'refused', why: 'draft' })
  expect(await harness(lead, 'switch', 'reviewer', '--account', 'Work')).toMatchObject({ code: 5, out: '', err: 'reviewer has unsent text. Ask the person to send or clear it.' })
  expect([agent.engines(), fileOf(agent.transcript(b)), (await agent.screen()).includes('not sent yet')]).toEqual([running, fileOf(agent.transcript(a)), true])
})

it('the account it named is at its limit by the time its turn ends: it stays where it was, and is told why', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  // One more with room, which nobody named.
  const c = await named(await on.account('claude'), 'Spare')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer'), running = agent.engines(), release = await atWork(agent)
  expect((await inTurn(agent, 'switch', '--account', 'Work')).code).toBe(0)
  const watching = await begun(lead, 'watch', 'reviewer')
  await until('watch to follow it', () => watching.out().includes('working'), 30_000, 50)
  on.spend(b, 100)
  release()
  await until('it to be told', () => agent.said(a, 'Still on Personal: Work is at its limit. Go on.') === 1, 60_000, 20)
  await until('watch to say so', () => watching.out().includes('not switched'), 30_000, 50)
  expect(watching.out()).toContain('reviewer: not switched: Work is at its limit, still on Personal')
  const one = fileOf(agent.transcript(a))
  expect([agent.engines(), fileOf(agent.transcript(b)), fileOf(agent.transcript(c)), (await agent.row()).claudeHome]).toEqual([running, one, one, a.home])
})

/** An agent at [prompt] whose switch to another account, asked for by name, waits for its turn's end, and a `harness wait` for it. */
async function waitedWhileItWaits(prompt: string): Promise<{ agent: AccountAgent; waiting: Awaited<ReturnType<typeof begun>> }> {
  const a = await named(await on.account('claude'), 'Personal')
  await named(await on.account('claude'), 'Work')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer')
  agent.send(prompt)
  await until('its turn', () => agent.said(a, prompt) === 1, 30_000, 20)
  expect((await harness(lead, 'switch', 'reviewer', '--account', 'Work')).out).toMatch(/^reviewer switches to Work when its turn ends/)
  return { agent, waiting: await begun(lead, 'wait', 'reviewer', '--timeout', '20s') }
}

it('the person closes an agent whose switch still waits: harness wait says that it is stopped', async () => {
  const { agent, waiting } = await waitedWhileItWaits('!hold'), { sessionId, createdAt } = await agent.row()
  expect(await on.client.request('agent_close', { agentId: agent.id, sessionId, createdAt, mode: 'now' }, 60_000)).toMatchObject({ closed: true })
  expect(await waiting.end()).toMatchObject({ code: 4, out: expect.stringMatching(/^reviewer: stopped/) })
})

it('an agent asks the person something while its switch waits: harness wait says that it needs them', async () => {
  // It asks only once the switch waits: one asked for while the question is open is answered with that question.
  const { waiting } = await waitedWhileItWaits('!until asks-later')
  writeFileSync(join(on.d.root, 'asks-later.permit'), 'printf hi')
  expect(await waiting.end()).toMatchObject({ code: 3, out: expect.stringMatching(/^reviewer: needs the person/) })
})

it('the accounts service killed under a watch, with a switch waiting: the switch goes on, and each thing is told once', async () => {
  const a = await named(await on.account('claude'), 'Personal'), b = await named(await on.account('claude'), 'Work')
  const lead = await AccountAgent.begin(on, a), agent = await AccountAgent.begin(on, a, 'reviewer'), release = await atWork(agent)
  expect((await harness(lead, 'switch', 'reviewer', '--account', 'Work')).code).toBe(0)
  const watching = await begun(lead, 'watch', 'reviewer')
  await until('watch to follow it', () => watching.out().includes('working'), 30_000, 50)
  const connected = (): number => on.d.log().split('[service accounts] connected to the core').length, had = connected()
  process.kill(on.d.servicePids('edge')[0], 'SIGKILL')
  await until('the accounts service to be back', () => connected() > had, 30_000)
  release()
  await until('it on the other account', async () => (await agent.row()).claudeHome === b.home, 60_000, 50)
  await until('watch to say it is done', () => /switched[^]*(?:done|idle)/.test(watching.out()), 60_000, 50)
  await agent.limit('five_hour')
  await until('watch to say the limit', () => /limit: [^]*needs person/.test(watching.out()), 60_000, 50)
  const told = watching.out().split('\n').map((line) => line.replace(/^\S+ reviewer: /, ''))
  expect(told.filter((line) => /switched|limit:/.test(line))).toEqual(['switched: Personal to Work, by an agent', expect.stringMatching(/^limit: 5-hour limit on Work, resets \S/)])
})

it('the same accounts from a pane, a plain terminal and harness mcp: only an agent in a pane is called you', async () => {
  const a = await named(await on.account('claude'), 'Personal')
  await on.account('claude')
  await named(await on.account('codex'), 'Work')
  const lead = await AccountAgent.begin(on, a, 'lead')
  await AccountAgent.begin(on, a, 'reviewer')
  const pane = await harness(lead, 'accounts'), terminal = await spawned(on, '', 'accounts')
  expect([pane.code, terminal.code, terminal.err]).toEqual([0, 0, ''])
  expect(pane.out).toMatch(/\n    Personal .*\n      you, reviewer\n/)
  expect(pane.out).toMatch(/\n    Account \d+ .*\n  Codex\n/)
  const same = (text: string): string => text.replace(/^ {6}(?:you, reviewer|lead, reviewer|reviewer, lead)$/m, '      both')
  expect(terminal.out).not.toMatch(/\byou\b/)
  expect(same(terminal.out)).toBe(same(pane.out))
  for (const [its, want] of [['', terminal.out], [lead.pane, pane.out]]) {
    const server = mcp(on.d, { TMUX_PANE: its })
    try {
      await server.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'cursor', version: '1' }, capabilities: {} })
      const answer = await server.call('harness_accounts', {}), refused = await server.call('harness_switch', { account: 'Nobody', name: 'reviewer' })
      said.push(() => answer.text, () => refused.text)
      expect(answer.isError).toBe(false)
      expect(same(answer.text)).toBe(same(want))
      expect(refused).toEqual({ isError: true, text: expect.stringContaining('No Claude Code account has that name on machine-a. Run: harness_accounts') })
    } finally { server.close() }
  }
})

it('an agent here moves one on another computer, to an account there by the label it has on both, and hears of it and of its limit', async () => {
  const x = await on.account('claude'), home = await named(await there.account('claude'), 'Home', there), y = await there.account('claude', { as: x })
  const numberOn = async (at: AccountsDaemon, { id }: TestAccount): Promise<number> => (await at.list()).flatMap(({ accounts }) => accounts).find((each: Json) => each.id === id).number
  const label = `Account ${await until('one number on both', async () => { const its = await numberOn(on, x); return its === await numberOn(there, y) && its }, 60_000, 250)}`
  const lead = await AccountAgent.begin(on, x), scout = await AccountAgent.begin(there, home, 'scout'), before = await scout.row(), release = await atWork(scout)

  const listed = await harness(lead, 'accounts', '--json'), { machines } = JSON.parse(listed.out)
  const labels = (machine: string): string[] => machines.find((each: Json) => each.machine === machine).engines.find((each: Json) => each.engine === 'claude').accounts.map((each: Json) => each.label)
  expect(labels('machine-a')).toContain(label)
  expect(labels('machine-b')).toEqual(expect.arrayContaining(['Home', label]))

  const asked = await harness(lead, 'switch', 'scout', '--account', label, '--machine', 'machine-b')
  expect([asked.code, asked.out]).toEqual([0, `scout switches to ${label} when its turn ends, within 30 minutes. To hear how it ended: harness wait scout --machine machine-b`])
  const waiting = await begun(lead, 'wait', 'scout', '--machine', 'machine-b')
  release()
  const moved = await waiting.end()
  expect([moved.code, moved.out]).toEqual([0, expect.stringMatching(new RegExp(`^scout: idle .*\\n  \\S+ switched: Home to ${label}, by an agent`))])
  expect(await scout.row()).toMatchObject({ id: before.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, claudeHome: y.home })

  scout.send('!hold')
  await until('its turn', () => scout.said(y, '!hold') === 1, 30_000, 20)
  const again = await begun(lead, 'wait', 'scout', '--machine', 'machine-b')
  await scout.limit('five_hour')
  const stopped = await again.end()
  expect([stopped.code, stopped.out]).toEqual([3, expect.stringMatching(new RegExp(`^scout: needs the person · at its 5-hour limit on ${label}, resets \\S[^]*harness switch .*scout .*--account Home`))])
})

it('a computer that is off is a line among the others', async () => {
  const lead = await AccountAgent.begin(on, await named(await on.account('claude'), 'Personal'))
  there.client.close()
  await there.d.stop()
  fleet.backend.setOnline(fleet.b.machineId, false)
  const listed = await harness(lead, 'accounts')
  expect([listed.code, listed.err]).toEqual([0, ''])
  expect(listed.out).toMatch(/^machine-a \(this machine\)\n[^]*\n    Personal [^]*\nmachine-b: unreachable\. \S/)
})

// Last: what all the tests above printed, answered and logged.
it('no email, organization, account id, key or folder was said anywhere', () => {
  const texts = [...said.map((text) => text()).filter(Boolean), on.d.log(), there.d.log()]
  expect(texts.length).toBeGreaterThan(40)
  for (const { secrets } of [on, there]) expect(secrets.size).toBeGreaterThan(4)
  for (const secret of ['example.invalid', ...on.secrets, ...there.secrets]) {
    for (const text of texts) expect(text.split('\n').filter((line) => line.includes(secret)), `a line with ${secret}`).toEqual([])
  }
})
