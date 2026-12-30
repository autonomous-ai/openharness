/**
 * What Chief sends to the person's agents, whichever of their computers each lives on (cable/chiefSend.ts, chiefLine.ts):
 * two real daemons on one account, linked and spoken to end to end encrypted through the fake relay, a Harness Pro on the
 * first, agents in real panes on both. Each answer Chief gets is held against what happened there: taken only when the
 * agent has the words, held while it works on, a question of its own answered, and a refusal that says why, with nothing
 * typed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { saidIn } from '../src/chief/listen/history.js'
import { askedDigest, digest } from '../src/chief/shared/saw.js'
import type { About, ChiefLine } from '../src/chief/types.js'
import { createChiefClient, type ChiefClient } from '../src/devices/chiefClient.js'
import { ChiefPro } from './harness/chiefPro.js'
import { ChiefRelay } from './harness/chiefRelay.js'
import { LocalClient, type Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

const DRINK = 'Which drink would you like?'
interface Row { id: string; sessionId?: string; createdAt: string; status?: string }

describe('Chief sends to an agent on any computer', () => {
  let folder = ''
  let fleet: Fleet
  let relay: ChiefRelay
  /** The windows of the first computer, the Pro's, and of the second. */
  let here: LocalClient, there: LocalClient
  let pro: ChiefPro
  let chief: ChiefClient
  let line: { close(): void } | undefined
  const lines: ChiefLine[] = []
  /** Each agent by its name. */
  const agents = new Map<string, { client: LocalClient; id: string }>()

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-fleet-'))
    const dials = join(folder, 'dials.json')
    writeFileSync(dials, '[]')
    fleet = await startFleet({ mutual: true, envA: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process' } })
    // Its voice: a Pro with none has no Chief.
    relay = await ChiefRelay.start()
    relay.serves(fleet.a.daemon.env.HOME!)
    here = await LocalClient.connect(fleet.a.daemon, { machineId: fleet.a.machineId })
    there = await LocalClient.connect(fleet.b.daemon, { machineId: fleet.b.machineId })
    pro = await ChiefPro.open({ backend: fleet.backend })
    writeFileSync(dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    pro.dial.keepGreeting()
    await pro.dial.next((m) => m.t === 'agents.end', 60_000, 'its greeting')
    chief = createChiefClient(fleet.a.daemon.dataDir)
    line = chief.openChief((one) => lines.push(one))
    await pro.dial.next((m) => m.t === 'chief.ready', 15_000, 'chief.ready')
    await Promise.all([
      create(there, 'api'), create(there, 'worker'), create(there, 'stopped'), create(there, 'last'),
      create(there, 'keys-there'), create(there, 'alone-there'),
      create(there, 'asks-there'), create(here, 'asks-here'), create(there, 'permit-there', false), create(here, 'permit-here', false),
    ])
  })
  afterAll(async () => {
    line?.close()
    here?.close()
    there?.close()
    await pro?.close()
    await fleet?.close()
    await relay?.close()
    rmSync(folder, { recursive: true, force: true })
  })

  beforeEach(() => {
    onTestFailed(() => {
      for (const { name, daemon } of [fleet.a, fleet.b]) console.log(`---- ${name}\n${daemon.log().split('\n').filter((each) => /\[(chief|question|deliver|turn)|input/.test(each)).slice(-40).join('\n')}`)
    })
  })

  const isOf = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
  const row = async (client: LocalClient, id: string): Promise<Row | undefined> =>
    (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === id)
  /** An agent with a conversation. */
  async function create(client: LocalClient, name: string, bypassPermission = true): Promise<void> {
    const cwd = join((client === here ? fleet.a : fleet.b).daemon.projectsDir, name)
    mkdirSync(cwd, { recursive: true })
    const { agent } = await client.request<{ agent: { id: string } }>('agent_create', { engine: 'claude', cwd, bypassPermission, name }, 90_000)
    agents.set(name, { client, id: agent.id })
    await until(`${name}'s conversation`, async () => {
      const found = await row(client, agent.id)
      return found?.sessionId && found.status === 'active' || null
    }, 60_000, 250)
  }
  /** As Chief sends: it knows which computer each agent is on. */
  const send = (name: string, text: string, about?: About) => {
    const { client, id } = agents.get(name)!
    return chief.send({ agentId: id, text, machine: (client === here ? fleet.a : fleet.b).machineId, ...(about && { about }) })
  }
  /** What an answer is to, as Chief has it once it read that agent's newest question: in its words, and on its screen where [id] is told. */
  async function aboutNow(name: string, id?: string): Promise<About> {
    const { client, id: agentId } = agents.get(name)!
    const { said, standing } = saidIn((await conversation(name)) as never, Date.now(), true)
    const read = [...said.flatMap(({ from, text }) => from === 'tool' ? [] : [text]), ...(standing?.asked ? [standing.asked.text] : [])].map(digest).slice(-8)
    return { conversation: (await row(client, agentId))!.sessionId!, asked: read.at(-1)!, read, ...(id && { screen: { id, words: askedDigest(DRINK, ['Tea', 'Coffee']) } }) }
  }
  /** The newest of that agent's conversation, as its own computer reads it. */
  const conversation = async (name: string): Promise<Frame[]> => {
    const { client, id } = agents.get(name)!
    return (await client.request<{ events: Frame[] }>('session_get', { sessionId: (await row(client, id))!.sessionId, limit: 40 }, 30_000)).events
  }
  /** Every prompt that agent was given. */
  const given = async (name: string) => (await conversation(name)).filter(({ type }) => type === 'user_message').map(({ payload }) => String(payload?.content))
  /** It asks, and the Pro shows it. */
  async function asking(name: string, prompt: string): Promise<string> {
    const { client, id } = agents.get(name)!
    const shown = pro.dial.next((m) => m.t === 'question' && m.agentId === id, 45_000, `${name}'s question on the Pro`, pro.dial.messages.length)
    client.send('message', { agentId: id, content: prompt })
    return String((await shown).id)
  }
  /** What that agent says it was told. */
  const chosen = (name: string) => until(`${name} to say what it was told`, async () => {
    const said = (await conversation(name)).flatMap((event) => event.type === 'text_delta' ? [String(event.payload?.content)] : []).findLast((text) => text.includes('you chose'))
    return said ? said.slice(said.indexOf('you chose')) : null
  }, 45_000, 250)

  it('an idle agent takes the words, the same words twice, and the light is green each time', async () => {
    const { id } = agents.get('api')!, greens = pro.greens
    expect(await send('api', 'Open the beta to everyone\nbut Europe.')).toEqual({ ok: true, held: false })
    // It was so when Chief was told.
    expect(await given('api')).toEqual(['Open the beta to everyone\nbut Europe.'])
    await there.waitFor(isOf('turn_ended', id), 45_000, 'its turn to end')
    await until('the green light', () => pro.greens === greens + 1 || null, 15_000, 50)
    for (const n of [2, 3]) {
      const since = there.frames.length
      expect(await send('api', 'Yes.')).toEqual({ ok: true, held: false })
      expect(await given('api')).toHaveLength(n)
      await there.waitFor(isOf('turn_ended', id), 45_000, 'its turn to end', since)
    }
    await until('the green lights', () => pro.greens === greens + 3 || null, 15_000, 50)
  })

  it('one at work has them once its turn ends: said to be held where its engine had not taken them yet, and that is kept', async () => {
    const { id } = agents.get('worker')!
    there.send('message', { agentId: id, content: '!until busy' })
    await there.waitFor(isOf('turn_started', id), 45_000, 'its turn')
    const greens = pro.greens
    const sent = await send('worker', 'And the changelog.')
    expect(sent.ok).toBe(true)
    const isHeld = sent.ok && sent.held === true
    await until('the green light, for words that it took', () => pro.greens === greens + (isHeld ? 0 : 1) || null, 15_000, 50)
    expect(await given('worker')).toEqual(['!until busy'])
    writeFileSync(join(fleet.b.daemon.root, 'busy.release'), 'done')
    await until('the words to be its next prompt', async () => (await given('worker')).includes('And the changelog.') || null, 45_000, 250)
    if (isHeld) expect(await until('Chief to hear of it', () => lines.find((one) => 'sent' in one) ?? null, 30_000, 100)).toEqual({ sent: { id: sent.id, agentId: id, ok: true } })
  })

  it.each(['asks-here', 'asks-there'])('%s: its question is answered, by its own choice or in the person\'s words', async (name) => {
    const greens = pro.greens
    const first = await aboutNow(name, await asking(name, '!ask'))
    expect(await send(name, 'coffee', first)).toEqual({ ok: true, held: false })
    expect(await chosen(name)).toBe('you chose Coffee')

    // More than a choice: every word of it is the answer. And here said as soon as the question stands in the conversation,
    // where Chief reads it: its screen is read about a second later.
    if (name === 'asks-there') await asking(name, '!ask')
    else {
      const { client, id } = agents.get(name)!
      const asked = async () => (await conversation(name)).filter(({ type, payload }) => type === 'tool_start' && payload?.tool === 'AskUserQuestion').length
      const before = await asked()
      client.send('message', { agentId: id, content: '!ask' })
      await until(`${name}'s question in its conversation`, async () => await asked() > before || null, 45_000, 50)
    }
    expect(await send(name, 'Coffee, but not after six.\n\nThat is my answer to "Which drink would you like?"', await aboutNow(name))).toEqual({ ok: true, held: false })
    await until('its words', async () => /not after six/.test(await chosen(name)) || null, 45_000, 250)
    await until('the green lights', () => pro.greens === greens + 2 || null, 15_000, 50)
    // An answer is no prompt, and one to a question from before goes nowhere.
    expect(await send(name, 'tea', first)).toMatchObject({ ok: false, over: 'answered' })
    expect(await given(name)).toEqual(['!ask', '!ask'])
  })

  it.each(['permit-here', 'permit-there'])('%s: a permission is never answered, and Chief is told that it is one', async (name) => {
    const greens = pro.greens
    await asking(name, '!permit printf hi')
    expect(await send(name, 'Yes')).toEqual({ ok: false, reason: 'It is asking for permission on its screen. That is answered at the keyboard.' })
    const { client, id } = agents.get(name)!
    const { activity } = await client.request<{ activity: string }>('agent_close', { ...await row(client, id), agentId: id, mode: 'inspect' }, 30_000)
    expect(activity).toBe('needs_input')
    expect([await given(name), pro.greens]).toEqual([['!permit printf hi'], greens])
  })

  it.each([0, 1_000, 5_500])('one answered at its keyboard %i ms before is closed: nothing goes, not as a prompt either', async (ms) => {
    const name = 'keys-there', about = await aboutNow(name, await asking(name, '!ask')), prompts = await given(name), greens = pro.greens
    const { id } = agents.get(name)!, since = there.frames.length, { tmuxPane } = (await row(there, id))! as Row & { tmuxPane: string }
    await fleet.b.daemon.tmux.run('send-keys', '-t', tmuxPane, 'Enter')
    // What is measured is the time between the person's key and Chief's words.
    await new Promise((resolve) => { setTimeout(resolve, ms) })
    expect(await send(name, 'coffee', about)).toMatchObject({ ok: false, over: 'closed' })
    await there.waitFor(isOf('turn_ended', id), 45_000, 'its turn to end', since)
    expect(await chosen(name)).toBe('you chose Tea')
    expect([await given(name), pro.greens]).toEqual([prompts, greens])
  })

  it('a yes from two Pros at once goes in once, on a computer with no window and no dial', async () => {
    const name = 'alone-there'
    const about = await aboutNow(name, await asking(name, '!ask'))
    there.close()
    try {
      const both = await Promise.all([send(name, 'coffee', about), send(name, 'coffee', about)])
      expect(both.filter(({ ok }) => ok)).toEqual([{ ok: true, held: false }])
      expect(both.find(({ ok }) => !ok)).toMatchObject({ over: 'answered' })
    } finally {
      there = await LocalClient.connect(fleet.b.daemon, { machineId: fleet.b.machineId })
      agents.forEach((agent, one) => { if (agent.client.closed) agents.set(one, { ...agent, client: there }) })
    }
    expect(await chosen(name)).toBe('you chose Coffee')
    // It has finished since, and asked nothing: a yes to what it asked then is none to this, and an order goes.
    expect(await send(name, 'tea', about)).toMatchObject({ ok: false, over: 'answered' })
    expect(await send(name, 'Go on.')).toEqual({ ok: true, held: false })
    expect(await given(name)).toEqual(['!ask', 'Go on.'])
  })

  it('one that was stopped, and one that never was, are said to be so', async () => {
    const { id } = agents.get('stopped')!
    // One that was never spoken to has no conversation to keep, and is not stopped but gone.
    await there.turn(id, 'hello')
    const { sessionId, createdAt } = (await row(there, id))!
    expect(await there.request('agent_close', { agentId: id, sessionId, createdAt, mode: 'now' }, 60_000)).toMatchObject({ closed: true })
    expect(await send('stopped', 'Go on.')).toEqual({ ok: false, reason: 'It is not running.' })
    expect(await chief.send({ agentId: 'nobody', text: 'Go on.' })).toEqual({ ok: false, reason: 'It is not there any more.' })
  })

  it('one is found by this computer\'s own list too, and a computer that is off is named', async () => {
    const { id } = agents.get('last')!
    expect(await chief.send({ agentId: id, text: 'Go on.' })).toEqual({ ok: true, held: false })
    there.close()
    await fleet.b.daemon.stop()
    for (const machine of [undefined, fleet.b.machineId]) {
      const { ok, reason } = await chief.send({ agentId: id, text: 'And on.', ...(machine && { machine }) })
      expect(ok).toBe(false)
      expect(reason).toMatch(/^machine-b (is off|cannot be reached now)\.$/)
    }
  })

  it('no frame broke the contract, and no log of either computer holds what was sent', () => {
    expect(pro.broken).toEqual([])
    for (const { daemon } of [fleet.a, fleet.b]) for (const word of ['but Europe', 'the changelog', 'after six']) expect(daemon.log()).not.toContain(word)
  })
})
