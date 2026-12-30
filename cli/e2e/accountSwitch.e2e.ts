/**
 * An agent that goes on under another account of its engine (services/accounts.ts, accounts/switcher.ts), on the real
 * daemon with the fake engines, asked and followed by a window alone: a limit, its choice, one tap, and the same pane, agent
 * and conversation on the other account; and each way a switch ends without that, with nothing closed or lost. Every account
 * is made up.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { sid } from '../src/lib/log.js'
import { AccountAgent, AccountsDaemon, fileOf, GO_ON, losesConversations, refuses, type Json, type TestAccount } from './harness/accounts.js'
import type { Frame } from './harness/client.js'
import { IsolatedDaemon, sourcesCli, until } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { holdPaste, holdStart, refuseResumes, releaseTurn, type HomeEngine } from './harness/movedHomes.js'

const ACCOUNT_SCREEN = 'This session belongs to another account'
let on: AccountsDaemon | undefined

/** The most folders one test makes of an engine. */
const HOMES_PER_TEST = 4

/** One daemon for all, and a new one after a test that failed: what it left is nobody else's. A new one too before a test
 *  could make more folders than its core can know (harness/accounts.ts `hasRoomFor`). */
beforeEach(async () => {
  if (on && !on.hasRoomFor(HOMES_PER_TEST)) {
    await on.close()
    on = undefined
  }
  on ??= await AccountsDaemon.start()
  const from = on.d.log().length, { d } = on
  onTestFailed(() => {
    console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-160).join('\n')}\n---- hooks\n${d.hookLog().split('\n').slice(-30).join('\n')}`)
  })
}, 120_000)
afterEach(async ({ task }) => {
  const last = on
  if (task.result?.state !== 'fail') {
    try { return await last?.clear() } catch (error) { await gone(); throw error }
  }
  await gone()
  async function gone(): Promise<void> {
    on = undefined
    await last?.close()
  }
})
afterAll(async () => { await on?.close() })

/** Two accounts, and an agent on the first. */
async function pair(engine: HomeEngine): Promise<{ a: TestAccount; b: TestAccount; agent: AccountAgent }> {
  const a = await on!.account(engine), b = await on!.account(engine)
  return { a, b, agent: await AccountAgent.begin(on!, a) }
}

/** The same harness in the same pane and conversation, on [at] with one engine, which asked nothing as it started. Its
 *  conversation is [file], the one it had, of either engine (#5900): through its first account's folder, unless a Remove
 *  deleted it (#5896). */
async function runsOn(agent: AccountAgent, at: TestAccount, before: Json, file = fileOf(agent.transcript(agent.a))): Promise<void> {
  const row = await agent.row()
  expect(row).toMatchObject({ id: agent.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
  expect(row[agent.engine === 'claude' ? 'claudeHome' : 'codexHome']).toBe(at.home ?? (agent.engine === 'codex' ? at.files : null))
  // A resumed Codex draws its startup draft before it opens the conversation (`codexResumeDrawMs`), as an engine that went
  // back does after the switch's end.
  await until('one engine on the conversation', () => agent.engines().length === 1, 10_000, 20)
  expect(await agent.screen()).not.toContain(ACCOUNT_SCREEN)
  expect(fileOf(agent.transcript(at))).toBe(file)
}

/** Nothing was closed, and the conversation is still the one file under [b]'s folder too. */
async function untouched(agent: AccountAgent, b: TestAccount, running: number[]): Promise<void> {
  expect(agent.engines()).toEqual(running)
  oneFile(agent, b)
}

/** The conversation is the one file every account has: each account's history is System default's (#5844, #5900). */
function oneFile(agent: AccountAgent, b: TestAccount): void {
  expect(fileOf(agent.transcript(b))).toBe(fileOf(agent.transcript(agent.a)))
}

/** The moment of the switch's look at the conversation in [b]'s folder, which is there already (#5844, #5900), the old engine
 *  running still, for half a second at least. [from]: the daemon's log before the tap. */
const copied = (agent: AccountAgent, from: number) =>
  until('the look at the conversation there', () => agent.on.d.log().slice(from).includes('[accounts] session copied'), 60_000, 2)

describe.each<HomeEngine>(['claude', 'codex'])('%s: an agent goes on under another account', (engine) => {
  it('at a limit: the choice, one tap, and the same conversation on the other account, told once to go on', async () => {
    const a = await on!.systemDefault(engine), b = await on!.account(engine)
    const agent = await AccountAgent.begin(on!, a), before = await agent.row(), [old] = agent.engines(), from = agent.mark
    const choice = await agent.limit('five_hour')
    expect(choice).toEqual({ show: 'choice', stop: expect.any(String), from: a.id, to: b.id, resetsAt: expect.any(Number) })
    expect((await on!.client.request('accounts_choices')).choices).toEqual([{ agentId: agent.id, engine, state: choice, from: 'System default', to: expect.stringMatching(/^Account \d+$/), codex: false }])
    expect(await agent.switched(choice.stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect(agent.engines()).not.toContain(old)
    expect(['before the limit', '!limit five_hour', GO_ON].map((text) => agent.said(b, text))).toEqual([1, 1, 1])
    expect(agent.said(a, GO_ON)).toBe(1)
    expect(await agent.choice()).toBeUndefined()
    await agent.turn('after it')
    // From the choice on: a frame with nothing may come before it, or have come already. `moving` is told again once it is known
    // where to. Once it went through its line goes, as it asks nothing more (#5852).
    const all = agent.shown(from).map((state) => state?.show), shows = all.slice(all.findIndex(Boolean))
    expect(shows.filter((show, i) => i === 0 || show !== shows[i - 1])).toEqual(['choice', 'moving', undefined])
    expect([agent.said(a, 'after it'), agent.said(b, 'after it'), agent.said(b, GO_ON)]).toEqual([1, 1, 1])
  })

  it('at a limit with no other account: told alone and never switched, until it is dismissed, and offered one that is added meanwhile', async () => {
    const a = await on!.systemDefault(engine), agent = await AccountAgent.begin(on!, a), before = await agent.row()
    const alone = { show: 'choice', stop: expect.any(String), from: a.id, resetsAt: expect.any(Number) }
    const first = await agent.limit('five_hour')
    expect(first).toEqual(alone)
    expect(await agent.choice()).toEqual({ agentId: agent.id, engine, state: first, from: 'System default', to: null, codex: false })
    expect((await agent.tap({ stop: first.stop, action: 'switch', to: a.id })).answer).toEqual({ error: 'STALE_OFFER' })
    expect((await agent.tap({ stop: first.stop, action: 'dismiss' })).answer).toEqual({ ok: true })
    expect(await agent.choice()).toBeUndefined()
    // The weekly one, where Claude Code has its menu open.
    const second = await agent.limit('weekly'), { mark } = agent
    expect(second).toEqual(alone)
    expect(second.stop).not.toBe(first.stop)
    const b = await on!.account(engine)
    await until('the other account in the choice', () => agent.shown(mark).some((state) => state?.to === b.id && state.stop === second.stop), 60_000, 20)
    expect(await agent.switched(second.stop)).toBeUndefined()
    await runsOn(agent, b, before)
  })

  it('with unsent text in the box: nothing is closed, the text stays, and it goes once the box is empty', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row(), running = agent.engines(), { d } = on!
    const { stop } = await agent.limit('five_hour')
    await d.tmux.run('send-keys', '-t', agent.pane, '-l', 'not sent yet')
    await until('the text in the box', async () => (await agent.screen()).includes('not sent yet'), 10_000, 20)
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'draft', stop, from: a.id, to: b.id })
    expect(await agent.choice()).toMatchObject({ state: { show: 'refused', why: 'draft', stop } })
    await untouched(agent, b, running)
    expect(await agent.screen()).toContain('not sent yet')
    await d.tmux.run('send-keys', '-N', String('not sent yet'.length), '-t', agent.pane, 'BSpace')
    await until('the box to be empty', async () => !(await agent.screen()).includes('not sent yet'), 10_000, 20)
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect([agent.said(b, 'not sent yet'), agent.said(b, GO_ON)]).toEqual([0, 1])
  })

  it('its conversation resumed by hand in a second pane: not switched while both have it open, and then it is', async () => {
    const { a, b, agent } = await pair(engine), second = await AccountAgent.typed(on!, a, agent)
    // The newest one has the conversation, so the row of the first says nothing of it, though its engine goes on.
    expect([second.sessionId, (await agent.row()).sessionId || null]).toEqual([agent.sessionId, null])
    const before = await second.row(), running = second.engines()
    expect(running).toHaveLength(2)
    const { stop } = await second.limit('five_hour')
    expect(await second.switched(stop)).toEqual({ show: 'refused', why: 'two_panes', stop, from: a.id, to: b.id })
    await untouched(second, b, running)
    const closed = await on!.client.request('agent_delete', { agentId: agent.id }, 60_000)
    expect(closed.error).toBeUndefined()
    expect(await second.switched(stop)).toBeUndefined()
    await runsOn(second, b, before)
  })

  it('a message on its way into the pane as the tap comes: it is kept, once, and no other is sent on top of it', async () => {
    const { b, agent } = await pair(engine), before = await agent.row()
    const { stop } = await agent.limit('five_hour')
    const paste = await holdPaste(on!.d), mark = agent.mark
    try {
      agent.send('written before the tap')
      await paste.waiting()
      expect((await agent.tap({ stop, action: 'switch', to: b.id })).answer).toEqual({ ok: true })
    } finally { await paste.release() }
    expect(await agent.ended(mark)).toBeUndefined()
    await runsOn(agent, b, before)
    await agent.turn('after it')
    expect([agent.said(b, 'written before the tap'), agent.said(b, GO_ON)]).toEqual([1, 0])
  })

  it('a message on its way as the tap comes, which the old account refuses too: told once to go on, after both', async () => {
    const { b, agent } = await pair(engine), before = await agent.row()
    const { stop } = await agent.limit('five_hour')
    const paste = await holdPaste(on!.d), mark = agent.mark
    try {
      agent.send('!limit weekly')
      await paste.waiting()
      expect((await agent.tap({ stop, action: 'switch', to: b.id })).answer).toEqual({ ok: true })
    } finally { await paste.release() }
    expect(await agent.ended(mark)).toBeUndefined()
    await runsOn(agent, b, before)
    expect([agent.said(b, '!limit weekly'), agent.said(b, GO_ON)]).toEqual([1, 1])
    expect(await agent.choice()).toBeUndefined()
  })

  it('a message sent while the old engine has ended and the new one has not started: the new one gets it, and no other, however late its turn starts', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row(), { d } = on!
    const { stop } = await agent.limit(), start = holdStart(d, agent.pane), sent = '!latestart sent while it moved', begin = join(d.root, 'submitted-prompts.release')
    const { answer, mark } = await agent.tap({ stop, action: 'switch', to: b.id })
    expect(answer).toEqual({ ok: true })
    await start.waiting()
    expect(agent.engines()).toEqual([])
    const from = d.log().length
    agent.send(sent)
    await until('the message to be held', () => d.log().slice(from).includes(`[inject] ${sid(agent.id)} held`), 10_000, 10)
    start.release()
    expect(await agent.ended(mark)).toBeUndefined()
    await runsOn(agent, b, before)
    // Its conversation doesn't show the message until now.
    expect(agent.said(b, sent)).toBe(0)
    writeFileSync(begin, '')
    await until('its turn', () => agent.said(b, sent) === 1, 30_000, 20)
    rmSync(begin)
    await agent.turn('after it')
    expect([sent, GO_ON].map((text) => [agent.said(a, text), agent.said(b, text)])).toEqual([[1, 1], [0, 0]])
  })

  it('a turn begun after the copy: nothing is closed until it ends, it is copied again, and comes along whole', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row(), running = agent.engines(), { d } = on!
    const { stop } = await agent.limit('five_hour'), from = d.log().length
    const { mark } = await agent.tap({ stop, action: 'switch', to: b.id })
    await copied(agent, from)
    agent.send('!until turn')
    await until('the turn on the old account', () => agent.said(a, '!until turn') === 1, 30_000, 20)
    expect(agent.engines()).toEqual(running)
    releaseTurn(d, 'turn', 'the end of the turn')
    expect(await agent.ended(mark)).toBeUndefined()
    rmSync(join(d.root, 'turn.release'))
    expect(d.log().slice(from).match(/\[accounts\] session copied/g)!.length).toBeGreaterThan(1)
    await runsOn(agent, b, before)
    expect([agent.said(b, '!until turn'), agent.said(b, GO_ON)]).toEqual([1, 0])
    expect(readFileSync(agent.transcript(b)!, 'utf8')).toContain('the end of the turn')
  })

  it('another conversation resumed there after the copy: the switch is over, with nothing closed', async () => {
    const { b, agent } = await pair(engine), running = agent.engines(), [first] = [agent.sessionId]
    agent.send('!clear')
    // Codex says it only with the first message there.
    agent.send('in the new conversation')
    agent.sessionId = (await until('the new conversation', async () => { const row = await agent.row(); return row.sessionId !== first && row }, 30_000, 50)).sessionId
    await agent.turn('once more there')
    const { stop } = await agent.limit('five_hour'), from = on!.d.log().length, { mark } = await agent.tap({ stop, action: 'switch', to: b.id })
    await agent.shows('moving', mark)
    await copied(agent, from)
    agent.send(`!resume ${first}`)
    agent.send('back in the first one')
    await until('the first conversation again', async () => (await agent.row()).sessionId === first, 30_000, 50)
    await until('the switch to be over', () => !agent.shown(mark).at(-1), 60_000, 20)
    expect(await agent.choice()).toBeUndefined()
    agent.sessionId = first
    await untouched(agent, b, running)
    await agent.turn('in the first one')
  })

  it('a resume that fails there: back on the old account, in the same conversation, and the row says so', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row()
    refuseResumes(b)
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'went_back', stop, from: a.id, to: b.id })
    await runsOn(agent, a, before)
    expect(await agent.choice()).toMatchObject({ state: { why: 'went_back', stop } })
    await agent.turn('after it')
    expect(['after it', GO_ON].map((text) => [agent.said(a, text), agent.said(b, text)])).toEqual([[1, 1], [0, 0]])
  })

  // The core restarts an agent in the conversation it is in alone, so the way back to the old account is refused: only the row
  // can say that the agent isn't where it was asked to go.
  it('a resume that comes back as another conversation: it is never called moved, and the conversation is whole on the old account', async () => {
    const { a, b, agent } = await pair(engine), before = readFileSync(agent.transcript(a)!, 'utf8')
    losesConversations(b)
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'unsure', stop, from: a.id, to: b.id })
    expect((await agent.row()).sessionId).not.toBe(agent.sessionId)
    expect(readFileSync(agent.transcript(a)!, 'utf8').startsWith(before)).toBe(true)
    expect([agent.said(a, GO_ON), agent.said(b, GO_ON)]).toEqual([0, 0])
    await agent.turn('in the new one')
  })

  it('there and back: every turn is on the first account again', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row()
    const there = await agent.tap({ to: b.id })
    expect(there.answer).toEqual({ state: 'moving' })
    expect(await agent.ended(there.mark)).toBeUndefined()
    await runsOn(agent, b, before)
    await agent.turn('on the other account')
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, a, before)
    await agent.turn('back on the first')
    expect(['before the limit', 'on the other account', GO_ON, 'back on the first'].map((text) => agent.said(a, text))).toEqual([1, 1, 1, 1])
    expect(agent.said(b, GO_ON)).toBe(1)
  })

  it('an account that runs on a key of its own: an agent there gets no choice, and one at its limit doesn\'t go there', async () => {
    const { a, b, agent } = await pair(engine), c = await on!.account(engine)
    const keyed = await AccountAgent.begin(on!, b), before = await agent.row()
    await on!.runsOnKey(b)
    await on!.list({ refresh: b.id })
    const mark = keyed.mark
    keyed.send('!limit weekly')
    await until('the limit in its transcript', () => keyed.said(b, '!limit weekly') === 1, 30_000, 20)
    // Worked after that one's, in the order they came.
    const choice = await agent.limit()
    expect(choice).toMatchObject({ from: a.id, to: c.id })
    expect(await keyed.choice()).toBeUndefined()
    expect(keyed.shown(mark).filter(Boolean)).toEqual([])
    expect(await agent.switched(choice.stop)).toBeUndefined()
    await runsOn(agent, c, before)
    oneFile(agent, b)
  })

  it.each<[string, (b: TestAccount, c: TestAccount) => unknown]>([
    ['the order changed', (b, c) => on!.client.request('accounts_update', { engine, action: 'order', ids: [c.id, b.id] })],
    ['a key set there', (b) => on!.runsOnKey(b)],
  ])('%s between the choice and the tap: the tap goes nowhere, and its line offers the new one, which the next tap takes', async (_, happens) => {
    const { b, agent } = await pair(engine), c = await on!.account(engine), before = await agent.row(), running = agent.engines()
    const { stop, to } = await agent.limit()
    expect(to).toBe(b.id)
    await happens(b, c)
    const { answer, mark } = await agent.tap({ stop, action: 'switch', to })
    // The service may know it already, or finds it as it looks again.
    expect([{ ok: true }, { error: 'STALE_OFFER' }]).toContainEqual(answer)
    await until('the new one in its line', async () => (await agent.choice())?.state.to === c.id, 60_000, 20)
    for (const other of [b, c]) await untouched(agent, other, running)
    expect(agent.shown(mark).some((state) => state && ['moved', 'refused'].includes(state.show))).toBe(false)
    expect(agent.said(agent.a, GO_ON)).toBe(0)
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, c, before)
    oneFile(agent, b)
    expect(agent.said(c, GO_ON)).toBe(1)
  })

  it('the other account at its limit since the choice: nothing of the conversation goes there, and the agent stays', async () => {
    const { a, b, agent } = await pair(engine), running = agent.engines()
    const choice = await agent.limit('five_hour')
    expect(choice.to).toBe(b.id)
    // Codex's answer of before the choice stands for three minutes (services/usage.ts), so there another agent meets the limit.
    if (engine === 'claude') on!.spend(b, 100)
    else {
      const other = await AccountAgent.begin(on!, b), mark = other.mark
      other.send('!limit weekly')
      await other.shows('none', mark)
    }
    const { answer } = await agent.tap({ stop: choice.stop, action: 'switch', to: b.id })
    expect([{ ok: true }, { error: 'STALE_OFFER' }]).toContainEqual(answer)
    const { state } = await until('its line to say so', async () => { const its = await agent.choice(); return its?.state.show === 'none' && its }, 60_000, 20)
    expect(state).toMatchObject({ stop: choice.stop, from: a.id })
    await untouched(agent, b, running)
    expect((await agent.row())[engine === 'claude' ? 'claudeHome' : 'codexHome']).toBe(a.home)
    await agent.turn('after it')
    expect(agent.said(a, 'after it')).toBe(1)
  })

  it('the same models for the agent and its subagents, whatever the other account\'s settings name', async () => {
    const a = await on!.account(engine), b = await on!.account(engine), { d } = on!
    on!.prefers(a, engine === 'claude' ? 'claude-opus-5-5' : 'gpt-5.5-codex')
    on!.prefers(b, engine === 'claude' ? 'claude-haiku-5-5' : 'gpt-5.5-mini')
    for (const name of ['scout', 'mate']) writeFileSync(join(d.root, `${name}.release`), '')
    const agent = await AccountAgent.begin(on!, a), before = await agent.row()
    await agent.turn(`!spawn scout model=${engine === 'claude' ? 'claude-sonnet-5-5' : 'gpt-5.5-nano'}`)
    await agent.turn('!spawn mate')
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    const ran = (await agent.screen()).match(/(?:subagent \S+ )?runs \S+/g)
    expect(ran).toEqual(engine === 'claude'
      ? ['runs claude-opus-5-5', 'subagent scout runs claude-sonnet-5-5', 'subagent mate runs claude-opus-5-5']
      : ['runs gpt-5.5-codex', 'subagent scout runs gpt-5.5-nano', 'subagent mate runs gpt-5.5-codex'])
  })

  it('picked by name with no limit, idle: it moves, with no message', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row()
    const { answer, mark } = await agent.tap({ to: b.id })
    expect(answer).toEqual({ state: 'moving' })
    expect(await agent.ended(mark)).toBeUndefined()
    await runsOn(agent, b, before)
    await agent.turn('after it')
    expect([agent.said(b, 'before the limit'), agent.said(b, 'after it'), agent.said(b, GO_ON)]).toEqual([1, 1, 0])
  })

  it('picked by name with no limit, at work: it moves once its turn has ended, whole', async () => {
    const { a, b, agent } = await pair(engine), before = await agent.row(), running = agent.engines(), { d } = on!
    agent.send('!until picked')
    await until('the turn', () => agent.said(a, '!until picked') === 1, 30_000, 20)
    const { answer, mark } = await agent.tap({ to: b.id })
    expect(answer.error).toBeUndefined()
    await agent.shows('waiting', mark)
    oneFile(agent, b)
    expect(agent.engines()).toEqual(running)
    releaseTurn(d, 'picked', 'the whole answer')
    expect(await agent.ended(mark)).toBeUndefined()
    rmSync(join(d.root, 'picked.release'))
    await runsOn(agent, b, before)
    expect(readFileSync(agent.transcript(b)!, 'utf8')).toContain('the whole answer')
    expect([agent.said(b, '!until picked'), agent.said(b, GO_ON)]).toEqual([1, 0])
  })
})

// An agent whose account is gone goes back to System default, in its own conversation (#5895).
describe.each<HomeEngine>(['claude', 'codex'])('%s: an account removed, with an agent on it', (engine) => {
  it('stopped: the account goes, and the agent resumes on System default in the same conversation', async () => {
    const standard = await on!.systemDefault(engine), a = await on!.account(engine), agent = await AccountAgent.begin(on!, a)
    const { client } = on!, from = on!.d.log().length
    expect((await client.request('agent_delete', { agentId: agent.id }, 60_000)).error).toBeUndefined()
    await until('the agent to stop', async () => (await agent.row())?.status === 'stopped', 60_000, 50)
    expect(await on!.remove(a)).toEqual({ ok: true })
    expect((await on!.list()).find((each) => each.engine === engine)!.accounts.map(({ id }: Json) => id)).not.toContain(a.id)
    const resumed = await client.request('agent_resume', { agentId: agent.id }, 90_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
    await agent.bound(from)
    expect((await agent.row())[engine === 'claude' ? 'claudeHome' : 'codexHome']).toBeNull()
    const { requestId: _, ...its } = await client.request('accounts_list', { agentId: agent.id }, 60_000)
    expect(its).toEqual({ agentId: agent.id, account: standard.id })
    await agent.turn('after it')
    expect([agent.said(standard, 'before the limit'), agent.said(standard, 'after it')]).toEqual([1, 1])
    expect(on!.d.log().slice(from)).toContain(`[accounts] ${engine} stopped agents to System default · 1`)
  })

  it('running and idle: it is switched to System default, as picked by name, and then the account goes', async () => {
    const standard = await on!.systemDefault(engine), a = await on!.account(engine), agent = await AccountAgent.begin(on!, a)
    const before = await agent.row(), file = fileOf(agent.transcript(a))
    expect(await on!.remove(a)).toEqual({ ok: true })
    await runsOn(agent, standard, before, file)
    await agent.turn('after it')
    expect([agent.said(standard, 'before the limit'), agent.said(standard, 'after it'), agent.said(standard, GO_ON)]).toEqual([1, 1, 0])
  })

  it('running mid-turn: Remove stops, names it, and nothing changes', async () => {
    await on!.systemDefault(engine)
    const a = await on!.account(engine), agent = await AccountAgent.begin(on!, a), running = agent.engines(), { d } = on!
    agent.send('!until removed')
    await until('the turn', () => agent.said(a, '!until removed') === 1, 30_000, 20)
    const kept = { agentId: agent.id, why: 'busy' }
    expect(await on!.remove(a)).toEqual({ error: 'AGENT_STAYS', agents: [kept] })
    expect(agent.engines()).toEqual(running)
    expect((await agent.row())[engine === 'claude' ? 'claudeHome' : 'codexHome']).toBe(a.home)
    releaseTurn(d, 'removed', 'the whole answer')
    await until('the turn to end', () => readFileSync(agent.transcript(a)!, 'utf8').includes('the whole answer'), 30_000, 20)
    rmSync(join(d.root, 'removed.release'))
  })
})

describe('claude: a home that is no longer listed (#5895)', () => {
  // A folder Harness made is gone once Remove deletes it (#5896), or by hand.
  it('its folder gone: a stopped agent resumes on System default in the same conversation', async () => {
    const standard = await on!.systemDefault('claude'), a = await on!.account('claude'), agent = await AccountAgent.begin(on!, a)
    const { client } = on!, from = on!.d.log().length
    expect((await client.request('agent_delete', { agentId: agent.id }, 60_000)).error).toBeUndefined()
    await until('the agent to stop', async () => (await agent.row())?.status === 'stopped', 60_000, 50)
    // Only ever a folder of this test's own home.
    expect(a.home!.startsWith(`${on!.d.env.HOME!}/`)).toBe(true)
    rmSync(a.home!, { recursive: true })
    const resumed = await client.request('agent_resume', { agentId: agent.id }, 90_000)
    expect(resumed.error, JSON.stringify(resumed)).toBeUndefined()
    await agent.bound(from)
    expect((await agent.row()).claudeHome).toBeNull()
    await agent.turn('after it')
    expect([agent.said(standard, 'before the limit'), agent.said(standard, 'after it')]).toEqual([1, 1])
    expect(on!.d.log().slice(from)).toContain(`[resume] ${sid(agent.id)} · home · not listed · System default`)
  })
})

// Background commands never hold Remove: the switch ends them, as Move all's does (#5820).
describe('claude: an account removed, with an agent whose background command runs (#5895)', () => {
  it('running and idle: it goes to System default, the command ends, and the account goes', async () => {
    const standard = await on!.systemDefault('claude'), a = await on!.account('claude'), agent = await AccountAgent.begin(on!, a)
    const before = await agent.row(), release = join(on!.d.root, `${agent.id}.release`)
    try {
      await agent.turn(`!background echo $$ > "${release}.pid"; while [ ! -e "${release}" ]; do sleep 0.2; done`)
      const pid = await until('the command', () => existsSync(`${release}.pid`) && Number(readFileSync(`${release}.pid`, 'utf8')))
      // Its conversation as it was: Remove deletes the folder Harness made, the path it was read by (#5896).
      const file = fileOf(agent.transcript(a))
      expect(await on!.remove(a)).toEqual({ ok: true })
      await runsOn(agent, standard, before, file)
      expect(IsolatedDaemon.alive(pid)).toBe(false)
      await agent.turn('after it')
      expect(agent.said(standard, 'after it')).toBe(1)
    } finally { writeFileSync(release, '') }
  })
})

describe.each<HomeEngine>(['claude', 'codex'])('%s: a folder that Harness made', (engine) => {
  it('has the person\'s own setup by the time an agent goes on there: a skill, an agent and an MCP server', async () => {
    const a = await on!.systemDefault(engine), b = await on!.account(engine)
    // Added since that folder was made: the switch brings it.
    const setUp = on!.setsUp(a)
    const agent = await AccountAgent.begin(on!, a), before = await agent.row()
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect(setUp.in(b)).toEqual(setUp.in(a))
    if (engine === 'claude') {
      writeFileSync(join(on!.d.root, 'reviewer.release'), '')
      await agent.turn('!spawn reviewer')
      // What its definition there has it run: the agent itself runs another.
      expect(await agent.restarted()).toContain('subagent reviewer runs claude-sonnet-5-5 · max')
    }
  })
})


/** The message to go on, with the background commands a switch stopped named after it (#5926). */
const TOLD_STOPPED = /^Continue where you left off\. .+ The switch stopped your background commands: .+\. Start again the ones you still need\.$/

describe('claude: its memory (#5832)', () => {
  it('is there when it goes on under another account, and what it learns there is the person\'s', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude')
    const memory = (at: TestAccount): string => join(at.files, 'projects', '-e2e-memory-project', 'memory')
    mkdirSync(memory(a), { recursive: true })
    writeFileSync(join(memory(a), 'MEMORY.md'), '- [User](user.md) — who they are\n')
    writeFileSync(join(memory(a), 'user.md'), 'the person\n')
    // System default's own folder, before any switch: nothing is copied for it (#5844).
    expect(readFileSync(join(memory(b), 'user.md'), 'utf8')).toBe('the person\n')
    const agent = await AccountAgent.begin(on!, a)
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    expect(readFileSync(join(memory(b), 'user.md'), 'utf8')).toBe('the person\n')
    writeFileSync(join(memory(b), 'learned.md'), 'on the other account\n')
    expect(readFileSync(join(memory(a), 'learned.md'), 'utf8')).toBe('on the other account\n')
  })
})

describe('claude: one conversation under every account (#5844)', () => {
  it('a switch between two accounts copies nothing: the conversation is one file, by inode, and the same before and after', async () => {
    const { a, b, agent } = await pair('claude'), before = await agent.row(), { d } = on!
    const file = agent.transcript(a)!, was = { file: fileOf(file), text: readFileSync(file, 'utf8') }, from = d.log().length
    // System default's, where every account's `projects` leads.
    expect(realpathSync(file).startsWith(realpathSync(d.engineConfig.claudeProjectsDir))).toBe(true)
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect([fileOf(agent.transcript(a)), fileOf(agent.transcript(b))]).toEqual([was.file, was.file])
    expect(readFileSync(file, 'utf8').startsWith(was.text)).toBe(true)
    const copies = d.log().slice(from).match(/\[accounts\] session copied · \d+ files/g)
    expect(copies?.length).toBeGreaterThan(0)
    expect(new Set(copies)).toEqual(new Set(['[accounts] session copied · 0 files']))
    await agent.turn('after it')
    expect([agent.said(a, 'after it'), agent.said(b, 'after it'), agent.said(b, GO_ON)]).toEqual([1, 1, 1])
    expect(fileOf(agent.transcript(b))).toBe(was.file)
  })

  it('an account that keeps its own history is refused before anything closes, its row says why, and it is offered no more (#6416)', async () => {
    const { a, b, agent } = await pair('claude'), running = agent.engines(), { d } = on!
    // As on another disk, where it can't be linked: a folder of its own. A real one here would be linked by the setup a switch
    // brings first; a link elsewhere is left as it is.
    // It became so since it was offered.
    const { stop } = await agent.limit()
    const projects = join(b.files, 'projects'), apart = join(d.root, `apart-${b.id}`)
    mkdirSync(apart)
    unlinkSync(projects)
    symlinkSync(apart, projects)
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'history_apart', stop, from: a.id, to: b.id })
    expect(await agent.choice()).toMatchObject({ state: { show: 'refused', why: 'history_apart', stop } })
    expect(agent.engines()).toEqual(running)
    expect((await agent.row()).claudeHome).toBe(a.home)
    expect(readdirSync(apart)).toEqual([])
    await agent.turn('after it')
    expect([agent.said(a, 'after it'), agent.said(a, GO_ON), agent.transcript(b)]).toEqual([1, 0, undefined])
  })

  it('two agents on two accounts in one project at once: both conversations whole, nothing lost', async () => {
    const a = await on!.account('claude'), b = await on!.account('claude'), { d } = on!
    const first = await AccountAgent.begin(on!, a), second = await AccountAgent.begin(on!, b, undefined, first.cwd)
    const [one, two] = [first.transcript(a)!, second.transcript(b)!].map((path) => realpathSync(path))
    expect([dirname(one) === dirname(two), one === two]).toEqual([true, false])
    // Both turns open at once, and ended by one release, then turns side by side.
    for (const agent of [first, second]) agent.send('!until together')
    await until('both turns', () => first.said(a, '!until together') === 1 && second.said(b, '!until together') === 1, 30_000, 20)
    const ends = [first, second].map((agent) => on!.client.waitFor((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id, 60_000, 'its turn to end', on!.client.frames.length))
    releaseTurn(d, 'together', 'both at once')
    await Promise.all(ends)
    rmSync(join(d.root, 'together.release'))
    const said = Array.from({ length: 5 }, (_, n) => n + 1)
    for (const n of said) await Promise.all([first.turn(`first ${n}`), second.turn(`second ${n}`)])
    for (const [agent, at, name, file] of [[first, a, 'first', one], [second, b, 'second', two]] as const) {
      const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
      expect(() => lines.map((line) => JSON.parse(line))).not.toThrow()
      expect(lines.every((line) => JSON.parse(line).sessionId === undefined || JSON.parse(line).sessionId === agent.sessionId)).toBe(true)
      expect(['before the limit', '!until together', ...said.map((n) => `${name} ${n}`)].map((text) => agent.said(at, text))).toEqual(Array(7).fill(1))
      expect(readFileSync(file, 'utf8')).toContain('both at once')
    }
    expect([first.said(a, 'second 1'), second.said(b, 'first 1')]).toEqual([0, 0])
  })
})

describe('claude: an agent goes on under another account', () => {
  // An added account with System default's sign-in: its agent leaves it, and it can be removed (#5893).
  it("to System default from an added account of the same sign-in, as harness switch asks: it moves, and the account it left is removed", async () => {
    const engine = 'claude', sd = await on!.systemDefault(engine), a = await on!.account(engine, { as: sd }), agent = await AccountAgent.begin(on!, a)
    const before = await agent.row()
    const { answer } = await agent.tap({ label: 'System default', by: 'tap' })
    expect(answer).toMatchObject({ state: expect.stringMatching(/^(moving|done)$/), account: 'System default' })
    await until('it on System default', async () => (await agent.row()).claudeHome === null, 60_000, 100)
    await runsOn(agent, sd, before)
    await agent.turn('after it')
    expect(agent.said(sd, 'after it')).toBe(1)
    expect(await on!.remove(a)).toEqual({ ok: true })
    expect((await on!.list()).find((each: Json) => each.engine === engine)!.accounts.map(({ id }: Json) => id)).not.toContain(a.id)
  })

  it('started by hand in a terminal, on an account the person added: one tap, and the same conversation on the other', async () => {
    // One of Harness's own ran on that account before: its hooks are in the folder, and the daemon knows it.
    const { a, b } = await pair('claude')
    const agent = await AccountAgent.typed(on!, a), before = await agent.row()
    // Nothing but its conversation says where it runs.
    expect(before).toMatchObject({ engine: 'claude', claudeHome: null })
    expect(agent.transcript(a)).toBeDefined()
    const { stop, ...choice } = await agent.limit('five_hour')
    expect(choice).toMatchObject({ show: 'choice', from: a.id, to: b.id })
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    // One file under both (#5844).
    expect(['before the limit', GO_ON].map((text) => [agent.said(a, text), agent.said(b, text)])).toEqual([[1, 1], [1, 1]])
  })

  it('a Codex resumed by hand and refused at its first prompt, whose hooks are heard after: the choice is from its own account', async () => {
    const { a, b, agent: first } = await pair('codex'), { d } = on!
    const agent = await AccountAgent.typed(on!, a, first, false), before = await agent.row(), { mark } = agent, from = d.log().length
    const held = join(d.root, 'late-limit.release')
    onTestFinished(() => { rmSync(held, { force: true }) })
    agent.send('!latelimit five_hour')
    await until('the refusal, read by the daemon', () => d.log().slice(from).includes('aborted by codex error'), 60_000, 20)
    // How late they are, as measured on a busy Mac: the stop is read 300 ms after it is written (accounts/watch.ts).
    await new Promise((resolve) => { setTimeout(resolve, 1_500) })
    expect(agent.shown(mark).filter(Boolean)).toEqual([])
    writeFileSync(held, '')
    const { stop, ...choice } = await agent.shows('choice', mark)
    expect(choice).toMatchObject({ from: a.id, to: b.id })
    expect((await on!.client.request('agent_delete', { agentId: first.id }, 60_000)).error).toBeUndefined()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before, fileOf(first.transcript(a)))
  })

  // The menu's forms the fake draws (fakeEngine.mjs `!limit`): 2.1.351's, and 2.1.357's for an account out of usage credits, with
  // the third row #6018's pane had or the one its capture has. Its third row spends or asks for money: never picked (#6018).
  it.each([['Upgrade your plan', 'upgrade'], ['Switch to usage credits', 'credits'], ['Add funds to continue with usage credits', 'funds']])(
    'with the limit menu open (%s): it is closed first, by its own "stop and wait", and never by a later row', async (last, form) => {
      const { b, agent } = await pair('claude'), before = await agent.row(), { d } = on!
      const keys = join(d.root, 'question-keys-claude'), picks = join(d.root, 'limit-menu-picks')
      const { stop } = await agent.limit(`weekly ${form}`)
      await until('the limit menu', async () => (await agent.screen()).includes(last), 15_000, 20)
      for (const file of [keys, picks]) rmSync(file, { force: true })
      expect(await agent.switched(stop)).toBeUndefined()
      expect([readFileSync(keys, 'utf8'), readFileSync(picks, 'utf8')]).toEqual([expect.stringMatching(/^(?:1|Enter)\n/), '1\n'])
      await runsOn(agent, b, before)
      expect(agent.said(b, GO_ON)).toBe(1)
    })

  it("with a question of its own in that menu's words: nothing is pressed, and it moves once the person has answered", async () => {
    const { a, b, agent } = await pair('claude'), before = await agent.row(), { d } = on!
    const keys = join(d.root, 'question-keys-claude'), pressed = () => existsSync(keys) ? readFileSync(keys, 'utf8') : ''
    rmSync(keys, { force: true })
    agent.send('!askmenu')
    await on!.client.waitFor((frame) => frame.type === 'commander_question' && frame.agentId === agent.id, 30_000, 'its question')
    const { answer, mark } = await agent.tap({ to: b.id })
    expect(answer.error).toBeUndefined()
    await agent.shows('waiting', mark)
    expect(pressed()).toBe('')
    oneFile(agent, b)
    await d.tmux.run('send-keys', '-t', agent.pane, '2')
    expect(await agent.ended(mark)).toBeUndefined()
    expect(pressed()).toBe('2\n')
    await runsOn(agent, b, before)
    expect(readFileSync(agent.transcript(b)!, 'utf8')).toContain('you chose Go on')
  })

  it('with the limit menu open, a wait waits there too: by its own second row, once, and never into anything else', async () => {
    const { agent } = await pair('claude'), running = agent.engines(), { d } = on!
    const keys = join(d.root, 'question-keys-claude'), pressed = () => existsSync(keys) ? readFileSync(keys, 'utf8') : ''
    const waits = 'set to continue automatically at', isOpen = async () => (await agent.screen()).includes('Stop and wait for limit to reset')
    const isAsked = (frame: Frame): boolean => frame.type === 'commander_question' && frame.agentId === agent.id
    /** Its rows, as the window was told them last. */
    const menu = (): string[] => on!.client.frames.findLast(isAsked)!.payload!.questions[0].options
    const { stop } = await agent.limit('weekly')
    await on!.client.waitFor(isAsked, 15_000, 'the limit menu')
    rmSync(keys, { force: true })
    const taps = await Promise.all([1, 2].map(() => agent.tap({ stop, action: 'wait', menu: menu() })))
    expect(taps.map(({ answer }) => answer)).toEqual([{ ok: true }, { error: 'STALE_STOP' }])
    await until('the engine to wait', async () => (await agent.screen()).includes(waits), 15_000, 20)
    expect([pressed(), await isOpen(), await agent.choice(), agent.engines()]).toEqual(['2\n', false, undefined, running])
    // Dismissed, the next stop's menu stays as it is.
    const next = await agent.limit('weekly')
    await until('the limit menu again', isOpen, 15_000, 20)
    rmSync(keys, { force: true })
    expect((await agent.tap({ stop: next.stop, action: 'dismiss' })).answer).toEqual({ ok: true })
    const close = async (): Promise<void> => {
      await d.tmux.run('send-keys', '-t', agent.pane, 'Escape')
      await until('the menu to be gone', async () => !await isOpen(), 10_000, 20)
    }
    await close()
    expect([pressed(), await agent.choice()]).toEqual(['Escape\n', undefined])
    // Closed by hand as the person says to wait, with a message begun: the line goes, and the text stays alone.
    const last = await agent.limit('weekly')
    await until('the third limit menu', isOpen, 15_000, 20)
    await close()
    await d.tmux.run('send-keys', '-t', agent.pane, '-l', 'not sent yet')
    await until('the text in the box', async () => (await agent.screen()).includes('not sent yet'), 10_000, 20)
    rmSync(keys, { force: true })
    const from = d.log().length
    expect((await agent.tap({ stop: last.stop, action: 'wait', menu: menu() })).answer).toEqual({ ok: true })
    await until('the open question to be looked at', () => d.log().slice(from).includes('limit menu not answered · not open'), 30_000, 20)
    expect([pressed(), await agent.choice()]).toEqual(['', undefined])
    expect(await agent.screen()).toContain('not sent yet')
    expect(agent.said(agent.a, 'not sent yet')).toBe(0)
  })

  it('with a background command running: its line asks first, and those it counted end once that may be', async () => {
    const { a, b, agent } = await pair('claude'), before = await agent.row(), running = agent.engines(), release = join(on!.d.root, `${agent.id}.release`)
    const command = (name: string): string => `!background echo $$ > "${release}.${name}"; while [ ! -e "${release}" ]; do sleep 0.2; done`
    const pidOf = (name: string): Promise<number> => until(`the ${name} command`, () => existsSync(`${release}.${name}`) && Number(readFileSync(`${release}.${name}`, 'utf8')))
    try {
      await agent.turn(command('first'))
      const first = await pidOf('first')
      const choice = await agent.limit('five_hour'), { stop, resetsAt } = choice
      expect(choice).toMatchObject({ show: 'choice', commands: 1, resetsAt: expect.any(Number) })
      expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'commands', commands: 1, stop, from: a.id, to: b.id, resetsAt })
      await untouched(agent, b, running)
      expect(IsolatedDaemon.alive(first)).toBe(true)
      expect(await agent.switched(stop, { mayEnd: 1 })).toBeUndefined()
      await runsOn(agent, b, before)
      expect(IsolatedDaemon.alive(first)).toBe(false)
      // Told to go on once, with the command that stopped named (#5926).
      await until('it to be told to go on', () => agent.told(b).length === 1, 60_000, 100)
      expect(agent.told(b)).toEqual([expect.stringMatching(TOLD_STOPPED)])
    } finally { writeFileSync(release, '') }
  })

  it('Claude Code\'s account screen is drawn neither there nor at its next restart there', async () => {
    const { b, agent } = await pair('claude'), before = await agent.row()
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect(await agent.restarted()).not.toEqual([])
    await runsOn(agent, b, { ...before, tmuxPane: agent.pane })
    await agent.turn('after its restart')
    expect(agent.said(b, 'after its restart')).toBe(1)
  })

  it('an organization that keeps its conversations to itself: the row says so, the message is not sent again, and one tap goes back', async () => {
    const { a, b, agent } = await pair('claude'), before = await agent.row()
    refuses(b, 'organization')
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'lab_refused', stop, from: a.id, to: b.id })
    await runsOn(agent, b, before)
    expect([agent.said(b, GO_ON), await agent.choice()]).toEqual([1, undefined])
    const back = await agent.tap({ stop, action: 'back' })
    expect(back.answer).toEqual({ ok: true })
    expect(await agent.ended(back.mark)).toBeUndefined()
    await runsOn(agent, a, before)
    await agent.turn('after it')
    expect([agent.said(a, 'after it'), agent.said(b, 'after it'), agent.said(a, GO_ON)]).toEqual([1, 1, 1])
  })
})

describe('claude: Now, for an agent whose turn goes on (#5869)', () => {
  /** `harness switch` as a person runs it, in a terminal: what stands on its screen once it ended. */
  const typedByHand = async (...args: string[]): Promise<string> => {
    const { TMUX: _, TMUX_PANE: __, ...env } = on!.d.env, command = [process.execPath, ...sourcesCli(), ...args].map((word) => `'${word}'`).join(' ')
    const pane = await on!.d.tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '200', '-y', '20', '-s', `by-hand-${randomUUID()}`,
      ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]), '/bin/sh', '-c', `${command}; echo "it ended: $?"; sleep 600`)
    const screen = await until('the command to end', async () => { const text = await on!.d.capture(pane.trim()); return /it ended: \d/.test(text) && text }, 60_000, 100)
    await on!.d.tmux.run('kill-pane', '-t', pane.trim())
    return screen.trim()
  }
  /** `harness switch` as a script runs it, with no terminal: its exit code and what it printed. */
  const harness = (...args: string[]): Promise<{ code: number; out: string; err: string }> => new Promise((resolve) => {
    const { TMUX: _, TMUX_PANE: __, ...env } = on!.d.env
    const child = spawn(process.execPath, [...sourcesCli(), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => { resolve({ code: code ?? -1, out: out.trim(), err: err.trim() }) })
  })
  /** The Escs the fake Claude Code took, of every engine of this daemon (fakeEngine.mjs notes each in `interrupts`). */
  const escapes = (): number => {
    const file = join(on!.d.engineConfig.root, 'interrupts')
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line.startsWith('Escape ')).length : 0
  }
  /** The switches that ended, as the accounts service logs each once. */
  const ends = (from: number): number => (on!.d.log().slice(from).match(/\[accounts\] claude switch · (?:tap|agent|auto) · (?:done|went_back|refused|server_refused|no_account)\b/g) ?? []).length
  async function named(account: TestAccount, name: string): Promise<TestAccount> {
    const { error } = await on!.client.request('accounts_update', { engine: 'claude', action: 'rename', id: account.id, name })
    if (error) throw new Error(`accounts_update: ${error}`)
    return account
  }
  /** On `Personal` beside `Work`, with a background command that runs until the test ends it, in a turn that goes on. */
  async function atWork(): Promise<{ a: TestAccount; b: TestAccount; agent: AccountAgent; before: Json; pid: number; release: string }> {
    const a = await named(await on!.account('claude'), 'Personal'), b = await named(await on!.account('claude'), 'Work')
    const agent = await AccountAgent.begin(on!, a, 'reviewer'), before = await agent.row(), release = join(on!.d.root, `${agent.id}.release`)
    await agent.turn(`!background echo $$ > "${release}.pid"; while [ ! -e "${release}" ]; do sleep 0.2; done`)
    const pid = await until('the command', () => existsSync(`${release}.pid`) && Number(readFileSync(`${release}.pid`, 'utf8')))
    agent.send('!holdtool step 1')
    await until('its turn', () => agent.said(a, '!holdtool step 1') === 1, 30_000, 20)
    return { a, b, agent, before, pid, release }
  }
  it('harness switch --now from a script: refused while a command runs, with nothing stopped; then one Esc, and told to go on', async () => {
    const { b, agent, before, pid, release } = await atWork(), pressed = escapes()
    try {
      const refused = await harness('switch', 'reviewer', '--account', 'Work', '--now')
      expect([refused.code, refused.out, refused.err]).toEqual([5, '', '1 background command would stop. End it first. Or the person can press Now.'])
      expect([escapes() - pressed, IsolatedDaemon.alive(pid), agent.engines().length]).toEqual([0, true, 1])
    } finally { writeFileSync(release, '') }
    await until('the command to end', () => !IsolatedDaemon.alive(pid), 30_000, 50)
    const from = on!.d.log().length
    expect(await harness('switch', 'reviewer', '--account', 'Work', '--now')).toEqual({ code: 0, out: 'reviewer: stopped its turn, now on Work · same conversation\n  It is told to go on.', err: '' })
    expect([escapes() - pressed, ends(from)]).toEqual([1, 1])
    await runsOn(agent, b, before)
    await until('it to be told to go on', () => agent.told(b).length === 1, 60_000, 100)
  })

  // An app of before #6398 says nothing of all its work: its turn is stopped as its Interrupt does.
  it("an older app's Now: one Esc, the stopped turn on the new account whole, told to go on with its command named, and the command gone", async () => {
    const { b, agent, before, pid, release } = await atWork(), pressed = escapes()
    try {
      const { mark } = await agent.tap({ to: b.id })
      expect(await agent.shows('waiting', mark)).toEqual({ show: 'waiting', from: agent.a.id, to: b.id, commands: 1 })
      const from = on!.d.log().length
      expect((await agent.tap({ action: 'now', mayEnd: 1 })).answer).toEqual({ ok: true })
      // Nothing is left to say of it (#6380).
      expect(await agent.ended(mark)).toBeUndefined()
      expect([escapes() - pressed, ends(from)]).toEqual([1, 1])
      await runsOn(agent, b, before)
      const moved = readFileSync(agent.transcript(b)!, 'utf8')
      for (const kept of ['!holdtool step 1', '[Request interrupted by user for tool use]', '[Request interrupted by user]']) expect(moved).toContain(kept)
      expect(IsolatedDaemon.alive(pid)).toBe(false)
      // Told to go on, as at a limit, with the command that stopped named (#5926).
      await until('it to be told to go on', () => agent.told(b).length === 1, 60_000, 100)
      expect(agent.told(b)).toEqual([expect.stringMatching(TOLD_STOPPED)])
      await until('it to rest', async () => (await agent.row()).activity?.state === 'idle', 60_000, 100)
      await agent.turn('after it')
      expect(agent.said(b, 'after it')).toBe(1)
    } finally { writeFileSync(release, '') }
  })

  // From a place that said what it costs (#6398): one restart into the other account, whatever the agent does.
  it("a person's Now that may stop all its work: no Esc, the command gone, told to go on, and what waited in its queue sent again", async () => {
    const { a, b, agent, before, pid, release } = await atWork()
    try {
      for (const content of ['and the tests', 'then the docs']) {
        appendFileSync(agent.transcript(a)!, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId: before.sessionId, content })}\n`)
      }
      const pressed = escapes(), from = on!.d.log().length, { mark } = await agent.tap({ to: b.id })
      await agent.shows('waiting', mark)
      expect((await agent.tap({ action: 'now', mayEnd: 1, stopsWork: true })).answer).toEqual({ ok: true })
      await until('what waited, on the new account', () => agent.said(b, 'then the docs') === 1, 60_000, 100)
      await runsOn(agent, b, before)
      expect([escapes() - pressed, IsolatedDaemon.alive(pid)]).toEqual([0, false])
      expect([agent.told(b).length, agent.said(b, 'and the tests'), agent.said(b, 'then the docs')]).toEqual([1, 1, 1])
      await until('it to end', () => ends(from) === 1, 30_000, 100)
      // Nothing is left to say of it.
      expect((await agent.row()).accountState).toBeUndefined()
      await until('it to rest', async () => (await agent.row()).activity?.state === 'idle', 60_000, 100)
      await agent.turn('after it')
      expect(agent.said(b, 'after it')).toBe(1)
    } finally { writeFileSync(release, '') }
  })

  it('a plain Restart in the middle of a turn: that turn is over, once, and the next message is answered', async () => {
    const { a, agent, before, release } = await atWork()
    try {
      const { mark } = agent
      expect((await on!.client.request('agent_restart', { agentId: agent.id }, 90_000)).error).toBeUndefined()
      await runsOn(agent, a, before)
      await until('it to rest', async () => (await agent.row()).activity?.state === 'idle', 60_000, 100)
      const over = on!.client.frames.slice(mark).filter((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id)
      expect(over.map((frame) => frame.payload?.aborted ?? frame.aborted)).toEqual([true])
      await agent.turn('after it')
      expect(agent.said(a, 'after it')).toBe(1)
    } finally { writeFileSync(release, '') }
  })

  it("the row's Now and a person's harness switch --now together: no Esc, one switch, told once", async () => {
    const { b, agent, before, release } = await atWork()
    try {
      const { mark } = await agent.tap({ to: b.id })
      await agent.shows('waiting', mark)
      const pressed = escapes(), from = on!.d.log().length
      const [tapped, typed] = await Promise.all([agent.tap({ action: 'now', mayEnd: 1, stopsWork: true }), typedByHand('switch', 'reviewer', '--account', 'Work', '--now')])
      expect(tapped.answer).toEqual({ ok: true })
      expect(typed).toBe('reviewer is on Work now, same conversation.\nit ended: 0')
      // Nothing is left to say of it (#6380).
      expect(await agent.ended(mark)).toBeUndefined()
      expect([escapes() - pressed, ends(from), agent.told(b).length]).toEqual([0, 1, 1])
      await runsOn(agent, b, before)
    } finally { writeFileSync(release, '') }
  })
})

describe('codex: an agent goes on under another account', () => {
  // Codex says which conversation it is in only at its next prompt: until then the row read as at work (#6398).
  it('a plain Restart in the middle of a turn: that turn is over, once, and the next message is answered', async () => {
    const { a, agent } = await pair('codex'), before = await agent.row()
    agent.send('!holdtool step 1')
    await until('its turn', async () => agent.said(a, '!holdtool step 1') === 1 && (await agent.row()).activity?.state !== 'idle', 30_000, 20)
    const { mark } = agent
    expect((await on!.client.request('agent_restart', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    await until('it to rest', async () => (await agent.row()).activity?.state === 'idle', 30_000, 100)
    const over = on!.client.frames.slice(mark).filter((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id)
    expect(over.map((frame) => frame.payload?.aborted ?? frame.aborted)).toEqual([true])
    await runsOn(agent, a, before)
    await agent.turn('after it')
    expect(agent.said(a, 'after it')).toBe(1)
  })

  // Its restart ends the engine, and then can't open the conversation: its row names the engine that ended once more, and the
  // agent is a stopped one a moment later. Where the Now is over by then, its line is there once the person starts it again;
  // else it goes on then.
  it("a person's Now whose engine ended and was not started again: what waited comes once, or is said to be lost, when it is", async () => {
    const { a, b, agent } = await pair('codex'), { sessionId } = await agent.row(), [old] = agent.engines()
    agent.send('!holdtool step 1')
    await until('its turn', async () => agent.said(a, '!holdtool step 1') === 1 && (await agent.row()).activity?.state !== 'idle', 30_000, 20)
    appendFileSync(join(a.files, 'history.jsonl'), `${JSON.stringify({ session_id: sessionId, ts: Math.floor(Date.now() / 1000), text: 'and the tests' })}\n`)
    const file = agent.transcript(a)!, broken = '{"cut in the middle\n'
    appendFileSync(file, broken)
    const { mark } = await agent.tap({ to: b.id })
    await agent.shows('waiting', mark)
    const from = on!.d.log().length
    expect((await agent.tap({ action: 'now', mayEnd: 1, stopsWork: true })).answer).toEqual({ ok: true })
    await until('its end', () => on!.d.log().slice(from).includes('codex switch · tap · went_back'), 90_000, 50)
    expect([IsolatedDaemon.alive(old!), agent.engines()]).toEqual([false, []])
    writeFileSync(file, readFileSync(file, 'utf8').replace(broken, ''))
    const again = agent.mark
    expect((await on!.client.request('agent_resume', { agentId: agent.id }, 90_000)).error).toBeUndefined()
    const came = (): number => agent.said(a, 'and the tests') + Number(agent.shown(again).some((state) => state?.messageLost))
    await until('what waited, or that it was lost', () => came() > 0, 90_000, 50)
    await until('its switch to be over', async () => !['moving', 'waiting'].includes((await agent.row()).accountState?.show), 60_000, 100)
    await agent.turn('after it')
    expect([came(), agent.said(a, 'after it')]).toEqual([1, 1])
  }, 180_000)

  // An account's conversations are System default's (#5900), so there is no other copy of one there to find. One whose
  // conversations are still its own, as of an earlier release until they move in at a start, is no account to go on under.
  it('an account whose conversations are still its own: no account left, nothing is closed, and another copy there stays as it is', async () => {
    const { a, b, agent } = await pair('codex'), running = agent.engines(), file = agent.transcript(a)!
    // Its own folder, where the conversation was gone on with: the same beginning, and then another turn.
    const sessions = join(b.files, 'sessions'), there = join(sessions, relative(join(a.files, 'sessions'), file))
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
    const said = lines.find((line) => line.includes('before the limit') && JSON.parse(line).type !== 'event_msg')!
    const other = `${[...lines, said.replaceAll('before the limit', 'gone on with there')].join('\n')}\n`
    unlinkSync(sessions)
    mkdirSync(dirname(there), { recursive: true })
    writeFileSync(there, other)
    // At its limit, it is told that no account is left.
    const mark = agent.mark
    agent.send('!limit five_hour')
    const none = await agent.shows('none', mark)
    expect(none).toMatchObject({ stop: expect.any(String), from: a.id })
    expect(none.to).not.toBe(b.id)
    expect((await agent.tap({ stop: none.stop, action: 'switch', to: b.id })).answer).toEqual({ error: 'STALE_OFFER' })
    expect(agent.engines()).toEqual(running)
    expect((await agent.row()).codexHome).toBe(a.home)
    expect(readFileSync(there, 'utf8')).toBe(other)
    await agent.turn('after it')
    expect([agent.said(a, 'after it'), agent.said(b, 'after it'), agent.said(a, 'gone on with there')]).toEqual([1, 0, 0])
  })

  // Codex 0.175 names a resumed rollout by its real path: on an added account, whose `sessions` is System default's, the hook
  // says System default's folder for the conversation (a real run, 2026-12-22). Every way back and forth still goes.
  it('back and forth, a to b to a to b: the same conversation and pane each time, a turn answered after each', async () => {
    const { a, b, agent } = await pair('codex'), before = await agent.row()
    for (const [i, to] of [b, a, b].entries()) {
      const { answer, mark } = await agent.tap({ to: to.id })
      expect(answer, `switch ${i + 1}`).toEqual({ state: 'moving' })
      expect(await agent.ended(mark), `switch ${i + 1}`).toBeUndefined()
      await runsOn(agent, to, before)
      await agent.turn(`after switch ${i + 1}`)
      expect(agent.said(to, `after switch ${i + 1}`)).toBe(1)
    }
    expect(agent.said(a, GO_ON)).toBe(0)
  })

  it('Codex refuses the other account at the launch: the agent is back on its own, and the row says so', async () => {
    const { a, b, agent } = await pair('codex'), before = await agent.row()
    refuses(b, 'owner')
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'went_back', stop, from: a.id, to: b.id })
    await runsOn(agent, a, before)
    await agent.turn('after it')
    expect(['after it', GO_ON].map((text) => [agent.said(a, text), agent.said(b, text)])).toEqual([[1, 1], [0, 0]])
  })

  // Codex 0.175 at a conversation another process writes: "This conversation is open in another app", "Close it there and press
  // R to continue here.", and no exit. Harness never presses R, which would take it from that app: the agent goes back to its
  // own account, in the same conversation, and the row says so.
  it('another app writes its conversation there: nothing is pressed, and it goes back to its own account', async () => {
    const { a, b, agent } = await pair('codex'), before = await agent.row(), { d } = on!
    refuses(b, 'writer')
    const { stop } = await agent.limit(), from = d.log().length
    expect(await agent.switched(stop)).toEqual({ show: 'refused', why: 'went_back', stop, from: a.id, to: b.id })
    expect(d.log().slice(from)).toContain('[accounts] codex switch · tap · went back · active_writer')
    await runsOn(agent, a, before)
    expect(await agent.screen()).not.toContain('Close it there and press R to continue here.')
    await agent.turn('after it')
    expect(['after it', GO_ON].map((text) => [agent.said(a, text), agent.said(b, text)])).toEqual([[1, 1], [0, 0]])
  })

  it('its server refuses the conversation at the first turn: the row says so, nothing is tried again, and one tap goes back', async () => {
    const { a, b, agent } = await pair('codex'), before = await agent.row()
    refuses(b, 'history')
    const { stop } = await agent.limit(), { answer, mark } = await agent.tap({ stop, action: 'switch', to: b.id })
    expect(answer).toEqual({ ok: true })
    expect(await agent.shows('refused', mark)).toEqual({ show: 'refused', why: 'lab_refused', stop, from: a.id, to: b.id })
    await runsOn(agent, b, before)
    expect(agent.said(b, GO_ON)).toBe(1)
    expect(await agent.choice()).toBeUndefined()
    const back = await agent.tap({ stop, action: 'back' })
    expect(back.answer).toEqual({ ok: true })
    expect(await agent.ended(back.mark)).toBeUndefined()
    await runsOn(agent, a, before)
    await agent.turn('after it')
    expect([agent.said(a, 'after it'), agent.said(a, GO_ON)]).toEqual([1, 1])
  })

  it('a forked thread: the one it begins in comes with it', async () => {
    const { b, agent: parent } = await pair('codex'), agent = await parent.forked(), before = await agent.row()
    await agent.turn('in the fork')
    const { stop } = await agent.limit()
    expect(await agent.switched(stop)).toBeUndefined()
    await runsOn(agent, b, before)
    expect([agent.said(b, 'in the fork'), agent.said(b, GO_ON)]).toEqual([1, 1])
    expect(parent.said(b, 'before the limit')).toBe(1)
    // The parent itself goes on where it was.
    expect((await parent.row()).codexHome).toBe(parent.a.home)
  })
})

// The automatic setting is the account's (`switch_accounts`), which only a daemon signed in to Harness reads: its own daemon,
// signed in to the fake backend with the setting on.
describe('codex: the automatic setting moves it (#5900)', () => {
  it('at a limit, with no tap: the same conversation on the other account, told once to go on', async () => {
    const backend = await FakeBackend.start(), machine = { machineId: 'auto-machine', computerId: 'auto-computer', name: 'Mac Studio', token: 'auto-token' }
    backend.addMachine(machine)
    backend.setExperiment('switch_accounts', true)
    const auto = await AccountsDaemon.start({ backend, machine })
    try {
      const a = await auto.systemDefault('codex'), b = await auto.account('codex')
      const agent = await AccountAgent.begin(auto, a), before = await agent.row(), from = auto.d.log().length
      agent.send('!limit five_hour')
      await until('it on the other account', async () => (await agent.row()).codexHome === b.home || null, 120_000, 250)
      await until('told once to go on', () => agent.said(b, GO_ON) === 1 || null, 60_000, 100)
      expect(await agent.row()).toMatchObject({ id: agent.id, sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
      expect(agent.engines()).toHaveLength(1)
      expect(fileOf(agent.transcript(b))).toBe(fileOf(agent.transcript(a)))
      // Its end is logged once the turn it was told to go on with is read, which can come after that turn.
      await until('its end logged', () => auto.d.log().slice(from).includes('[accounts] codex switch · auto · done') || null, 60_000, 100)
    } finally {
      await auto.close()
      await backend.close()
    }
  })
})
