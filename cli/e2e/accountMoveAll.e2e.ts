/**
 * Move all (docs/plans/2026-12-22-use-for-running-design.md, #5820) on the real daemon with the fake engines, asked by a window
 * alone: the agents on the other accounts go to one account one after another, each in its own pane and conversation; a working
 * one once its turn ended, or at once with Now; one the person picked for meanwhile goes where they picked; and a restart of the
 * daemon midway leaves the rest to go on. And what ends each test here, `clear` (harness/accounts.ts), while a switch is still
 * ending. Every account is made up.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { AccountAgent, AccountsDaemon, type Json, type TestAccount } from './harness/accounts.js'
import { StepGate } from './harness/accountSwitchEdges.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import { releaseTurn } from './harness/movedHomes.js'

let on: AccountsDaemon | undefined, steps: StepGate

/** One daemon for all, and a new one after a test that failed: what it left is nobody else's. */
beforeEach(async () => {
  on ??= await AccountsDaemon.start(undefined, (d) => { steps = StepGate.install(d) })
  const from = on.d.log().length, { d } = on
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().slice(from).split('\n').slice(-160).join('\n')}`) })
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

/** Move all to [to], as the Desktop's popup and ⋯ ask for it, and the list it answers with. */
async function moveAll(to: TestAccount, now = false, more: Json = {}): Promise<Json> {
  const answer = await on!.client.request('accounts_update', { engine: 'claude', action: 'move', id: to.id, moveId: randomUUID(), ...(now ? { now: true } : {}), ...more }, 60_000)
  if (answer.error) throw new Error(`accounts_update: ${JSON.stringify(answer)}`)
  return answer.engines.find(({ engine }: Json) => engine === 'claude')
}

/** Claude's line of the accounts list. */
const claude = async (): Promise<Json> => (await on!.list()).find(({ engine }) => engine === 'claude')!

/** The account folder it runs in now: null is System default's. */
const home = async (agent: AccountAgent): Promise<string | null> => (await agent.row()).claudeHome ?? null

/** Once it runs on [at], in its own pane and conversation, with one engine. */
async function goesTo(agent: AccountAgent, at: TestAccount, before: Json): Promise<void> {
  await until(`${agent.id} on the other account`, async () => (await home(agent)) === at.home, 120_000, 100)
  expect(await agent.row()).toMatchObject({ sessionId: before.sessionId, tmuxPane: before.tmuxPane, status: 'active' })
  await until('one engine', () => agent.engines().length === 1, 30_000, 50)
}

/** A turn that runs until [name] is released. */
async function holds(agent: AccountAgent, name: string): Promise<void> {
  agent.send(`!until ${name}`)
  await until('its turn', () => agent.said(agent.a, `!until ${name}`) === 1, 30_000, 20)
}

/** Move all once it ended: moved and stayed, by agent id. */
const ended = (): Promise<Json> => until('the move to end', async () => {
  const { moving } = await claude()
  return moving?.left === 0 ? moving : null
}, 120_000, 100)

describe('Move all agents here', () => {
  it('When idle: each goes in its own conversation, the working one once its turn ended; new agents start where they did', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude'), { d } = on!
    const idle = await AccountAgent.begin(on!, a), working = await AccountAgent.begin(on!, a)
    const before = [await idle.row(), await working.row()]
    expect((await claude()).accounts.find(({ id }: Json) => id === a.id).agents.sort()).toEqual([idle.id, working.id].sort())
    await holds(working, 'idle-turn')

    const answer = await moveAll(b)
    expect(answer).toMatchObject({ newAgents: a.id, moving: { to: b.id, left: 2 } })
    await goesTo(idle, b, before[0])
    // Its turn goes on, on System default.
    expect(await home(working)).toBeNull()
    // Its switch ends a moment after it runs there: what comes after, the agent told to go on, is part of it.
    await until('the first moved', async () => (await claude()).moving?.moved?.length === 1, 60_000, 100)
    expect((await claude()).moving).toMatchObject({ left: 1, moved: [idle.id] })

    releaseTurn(d, 'idle-turn', 'the end of the turn')
    await goesTo(working, b, before[1])
    rmSync(join(d.root, 'idle-turn.release'))
    expect(await ended()).toMatchObject({ moved: [idle.id, working.id], stayed: [] })
    expect(readFileSync(working.transcript(b)!, 'utf8')).toContain('the end of the turn')
    const now = await claude()
    expect(now.newAgents).toBe(a.id)
    expect(now.accounts.find(({ id }: Json) => id === b.id).agents.sort()).toEqual([idle.id, working.id].sort())
    await working.turn('after it')
    expect(working.said(b, 'after it')).toBe(1)
  })

  it('Now: a working one\'s turn is stopped and it goes at once', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude'), { d } = on!
    const working = await AccountAgent.begin(on!, a), before = await working.row()
    await holds(working, 'now-turn')
    await moveAll(b, true)
    await goesTo(working, b, before)
    expect(await ended()).toMatchObject({ moved: [working.id], stayed: [] })
    expect(readFileSync(working.transcript(b)!, 'utf8')).not.toContain('the end that never came')
    releaseTurn(d, 'now-turn', 'the end that never came')
    rmSync(join(d.root, 'now-turn.release'))
    await working.turn('after it')
    expect(working.said(b, 'after it')).toBe(1)
  })

  it('Now, that may stop all their work: two in the middle of a turn go at once, side by side', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude')
    const agents = [await AccountAgent.begin(on!, a), await AccountAgent.begin(on!, a)], before = await Promise.all(agents.map((agent) => agent.row()))
    await Promise.all(agents.map((agent, i) => holds(agent, `side-${i}`)))
    await moveAll(b, true, { stopsWork: true })
    await Promise.all(agents.map((agent, i) => goesTo(agent, b, before[i])))
    const { moved, stayed } = await ended()
    expect([[...moved].sort(), stayed]).toEqual([agents.map(({ id }) => id).sort(), []])
    for (const agent of agents) {
      await until('it to rest', async () => (await agent.row()).activity?.state === 'idle', 60_000, 100)
      expect(agent.told(b).length).toBe(1)
      await agent.turn('after it')
    }
  })

  it('one the person picks another account for meanwhile goes there, and is the batch\'s no more', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude'), c = await on!.account('claude'), { d } = on!
    const agent = await AccountAgent.begin(on!, a), before = await agent.row()
    await holds(agent, 'pick-turn')
    await moveAll(b)
    const picked = await on!.client.request('accounts_switch', { agentId: agent.id, to: c.id }, 60_000)
    expect(picked.error).toBeUndefined()
    releaseTurn(d, 'pick-turn', 'the end of the turn')
    await goesTo(agent, c, before)
    rmSync(join(d.root, 'pick-turn.release'))
    expect(await ended()).toMatchObject({ moved: [], stayed: [] })
    expect(await home(agent)).toBe(c.home)
  })

  it('the daemon restarts midway: the one still waiting goes once its turn ended', async () => {
    const a = await on!.systemDefault('claude'), b = await on!.account('claude'), { d } = on!
    const agent = await AccountAgent.begin(on!, a), before = await agent.row()
    await holds(agent, 'restart-turn')
    await moveAll(b)

    on!.client.close()
    await d.restart()
    on!.client = await LocalClient.connect(d)
    await until('the accounts service', () => on!.list(), 60_000)
    expect((await claude()).moving).toMatchObject({ to: b.id, left: 1 })
    expect(await home(agent)).toBeNull()

    releaseTurn(d, 'restart-turn', 'the end of the turn')
    await goesTo(agent, b, before)
    rmSync(join(d.root, 'restart-turn.release'))
    expect(await ended()).toMatchObject({ moved: [agent.id], stayed: [] })
  })
})

// A switch goes on for a moment after its agent is deleted, and until then its account is rightly not taken off (#6122).
it('the end of a test: an account that the switch of an agent just deleted still goes to is taken off once that switch has ended', async () => {
  // Made first, so that `clear` takes it first: the list it reads for System default waits for the write that is held.
  const b = await on!.account('claude'), a = await on!.systemDefault('claude'), { client } = on!
  const agent = await AccountAgent.begin(on!, a)
  steps.arm('before', 'saying')
  try {
    const picked = await client.request('accounts_switch', { agentId: agent.id, to: b.id }, 60_000)
    expect(picked.error).toBeUndefined()
    await steps.held()
    const refused = client.next((frame) => frame.type === 'accounts_remove_result', 60_000, 'the answer to Remove')
    const [answer] = await Promise.all([refused.then(({ payload }) => { steps.release(); return payload }), on!.clear()])
    expect(answer).toMatchObject({ error: 'IN_USE', agents: [agent.id] })
  } finally { steps.release() }
  expect(await on!.agents()).toEqual([])
  expect((await claude()).accounts.map(({ id }: Json) => id)).toEqual([a.id])
})
