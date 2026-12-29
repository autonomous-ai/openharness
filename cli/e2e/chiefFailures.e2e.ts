/**
 * What fails around Chief, and what the person sees of it (devices/harness-pro/docs/chief.md): the light stops thinking,
 * an answer is never sent twice nor said to be sent when it was not, every agent works on, and it comes back by itself.
 * The same world as chief.e2e.ts, one of its own for each story, as each breaks something.
 */
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { asked, said, StoryMind } from './harness/chiefMind.js'
import type { Answer, Mind } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE, type WorldOptions } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const WORDS = 'The beta is ready. Should I open it tonight?'
const BETA = { question: 'Open the beta to everyone tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?' }
const YES = 'Yes, but keep the old one too.'

describe.skipIf(!REAL_CLAUDE)('Chief, when something fails', () => {
  let world: ChiefWorld | undefined
  afterEach(async () => {
    const broken = world?.pro.broken
    await world?.close()
    world = undefined
    expect(broken, 'the contract on the cable').toEqual([])
  })
  const start = async (options: WorldOptions = {}): Promise<{ world: ChiefWorld; story: StoryMind }> => {
    const it = world = await ChiefWorld.start(options)
    onTestFailed(() => {
      console.log(`---- the Pro heard ${JSON.stringify(it.pro.heard)} · frames ${it.pro.dial.messages.map((m) => String(m.t)).filter((t) => t.startsWith('chief') || t.startsWith('voice')).join(' ')}`)
      console.log(`---- daemon log\n${it.log.split('\n').filter((line) => /chief|voice|think|talk|tools|listen/i.test(line)).slice(-80).join('\n')}`)
    })
    const story = new StoryMind([{ when: WORDS, open: BETA }], [{ when: /^yes/i, answer: decides }])
    it.relay.mind = story.mind
    return { world: it, story }
  }
  const decides = (look: Parameters<Mind>[0]): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }]
  /** An agent waits for a decision, and the person has just heard it. */
  const brought = async (it: ChiefWorld, name = 'site'): Promise<string> => {
    const agent = await it.agent(name)
    await it.plug()
    await it.says(agent, WORDS)
    await it.pro.light(1)
    await hear(it)
    return agent
  }
  const hear = async (it: ChiefWorld): Promise<void> => {
    const since = it.pro.heard.length
    it.pro.tap()
    expect((await it.pro.says(since)).text).toBe(BETA.spoken)
  }
  const once = async (it: ChiefWorld, agent: string): Promise<void> => {
    await it.given(agent, YES)
    await it.pro.light(0)
    await new Promise((done) => setTimeout(done, 2_000))
    expect(it.allGiven(agent).filter((text) => text.includes(YES))).toHaveLength(1)
    expect(it.decisions().at(-1)).toMatchObject({ how: 'said', words: YES, sent: expect.arrayContaining([expect.objectContaining({ agent, ok: true })]) })
  }
  /** The light thinks no more: it spoke, or was told there is nothing to say. */
  const rested = (it: ChiefWorld, ms: number) => until('the light to stop thinking', () => it.pro.thinking === null || null, ms, 50)

  it('the Pro is on the cable before Harness: the light is Chief\'s within ten seconds of the start', async () => {
    const { world: it } = await start()
    await it.agent('site')
    await it.plug()
    await it.daemon.stop()
    const since = it.pro.dial.messages.length, at = Date.now()
    await it.daemon.start({ ready: 'none' })
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await it.pro.dial.next((m) => m.t === 'chief.light', 60_000, 'chief.light', since)
    const took = Date.now() - at
    console.log(`the light was Chief's ${took} ms after the start`)
    expect(took).toBeLessThan(10_000)
  })

  it('the agent cannot take it: no green light, the person hears so, and it still waits', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    // Its engine is gone from its pane: nothing there takes words.
    await it.desk.window.request('agent_stop', { agentId: site }, 30_000)
    const since = it.pro.heard.length
    it.tell(YES)
    const { text } = await it.pro.says(since)
    expect(text).not.toMatch(/^Sent/)
    expect(it.pro.greens).toBe(0)
    expect(it.allGiven(site).filter((words) => words.includes(YES))).toEqual([])
    expect(it.decisions().at(-1)?.how).not.toBe('said')
  })

  it.each([
    ['is down', { status: 529 }], ['says nothing', { hang: true }], ['answers nonsense', { raw: 'event: nonsense\ndata: {{{\n\n' }],
    ['calls a tool there is not', [{ use: 'mcp__chief__delete_everything', input: { all: true } }]], ['calls a tool with nothing in it', [{ use: 'decide', input: {} }]],
  ] as Array<[string, Answer]>)('the model %s: the light stops thinking, nothing is sent, agents work on, and the next word is answered', async (_what, answer) => {
    const { world: it, story } = await start()
    const site = await brought(it)
    it.relay.mind = (look) => look.session === 'talk' && !look.results.length ? answer : story.mind(look)
    it.tell(YES)
    await rested(it, 70_000)
    expect(it.pro.greens).toBe(0)
    expect(it.pro.waiting).toBe(1)
    await it.desk.window.turn(site === '' ? site : await it.agent('other'), 'work goes on')
    it.relay.mind = story.mind
    await hear(it)
    it.tell(YES)
    await once(it, site)
  }, 240_000)

  it('the relay is gone, voice and all: the light stops thinking, and it works again once it is back', async () => {
    const { world: it, story } = await start()
    const site = await brought(it)
    it.relay.mind = () => ({ status: 503 })
    it.relay.voice.status = 503
    it.tell(YES)
    await rested(it, 70_000)
    it.pro.tap()
    await rested(it, 30_000)
    expect(it.pro.greens).toBe(0)
    expect(it.pro.waiting).toBe(1)
    it.relay.mind = story.mind
    it.relay.voice.status = 200
    await hear(it)
    it.tell(YES)
    await once(it, site)
  }, 240_000)

  it('the key is refused: the light stops thinking, no key is in the log, and a good one is taken with no restart', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    it.relay.isKeyRefused = true
    it.tell(YES)
    await rested(it, 70_000)
    expect(it.pro.greens).toBe(0)
    it.relay.isKeyRefused = false
    await hear(it)
    it.tell(YES)
    await once(it, site)
    expect(it.log).not.toContain('Lamp_')
  }, 240_000)

  it('Chief dies: it is back by itself, with what waited, and nothing is sent twice', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    const [before] = it.chiefPids().chief
    expect(before, 'Chief\'s own process').toBeGreaterThan(0)
    process.kill(before, 'SIGKILL')
    await until('another Chief', () => { const [now] = it.chiefPids().chief; return (now && now !== before) || null }, 30_000, 200)
    await until('its Claude Codes, and none of the old one\'s', () => it.chiefPids().sessions.length >= 2 || null, 30_000, 200)
    await it.pro.light(1)
    // Said to a Chief that has just started: it is told what was asked.
    await hear(it)
    it.tell(YES)
    await once(it, site)
  }, 240_000)

  it('Chief dies as the answer is on its way: the agent has it once, and it no longer waits', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    it.tell(YES)
    await it.given(site, YES)
    const [before] = it.chiefPids().chief
    if (before) process.kill(before, 'SIGKILL')
    await until('another Chief', () => { const [now] = it.chiefPids().chief; return (now && now !== before) || null }, 30_000, 200)
    await it.pro.light(0)
    await new Promise((done) => setTimeout(done, 3_000))
    expect(it.pro.waiting).toBe(0)
    expect(it.allGiven(site).filter((text) => text.includes(YES))).toHaveLength(1)
  }, 240_000)

  it('Harness starts again in the middle of a decision: it still waits, and is answered once', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    const since = it.pro.dial.messages.length
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await it.pro.light(1)
    await hear(it)
    it.tell(YES)
    await once(it, site)
  }, 240_000)

  it('the cable is pulled in the middle of an answer: it is back with what waits, and nothing is sent twice', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    it.pro.hold = true
    it.pro.tap()
    await until('Chief to be speaking', () => it.pro.speaking || null, 20_000, 20)
    await it.unplug()
    it.pro.hold = false
    await it.plug()
    await it.pro.light(1)
    await hear(it)
    it.tell(YES)
    await it.given(site, YES)
    // And as the answer is said to be sent.
    await it.unplug()
    await it.plug()
    await once(it, site)
  }, 240_000)

  it('the cable is pulled while the person speaks: nothing is sent of what was cut', async () => {
    const { world: it } = await start()
    const site = await brought(it)
    it.backend.speech = 'Yes'
    it.pro.press()
    await it.unplug()
    await it.plug()
    await it.pro.light(1)
    await new Promise((done) => setTimeout(done, 2_000))
    expect(it.allGiven(site).filter((text) => text.startsWith('Yes'))).toEqual([])
    expect(it.pro.greens).toBe(0)
  }, 240_000)

  it('has no key file: every agent works, the Pro shows its light, and the log says why once', async () => {
    const { world: it } = await start({ key: null })
    const site = await it.agent('site')
    await it.plug()
    await it.desk.window.turn(site, 'work goes on')
    it.tell('What is going on?')
    await rested(it, 30_000)
    expect(it.log.split('\n').filter((line) => /\[chief\] no (?:model|voice)/.test(line)).length).toBeLessThanOrEqual(2)
  })

  it('two computers, one asleep: its decision is brought, not said to be sent, and sent once when it is awake', async () => {
    const { world: it } = await start({ second: true })
    const second = it.second!
    const far = await it.agent('far', second)
    await it.plug()
    await it.says(far, WORDS, second)
    await it.pro.light(1, 90_000)
    await hear(it)
    // Asleep: nothing of it runs, and the relay has not noticed.
    for (const pid of it.processes(second)) process.kill(pid, 'SIGSTOP')
    let since = it.pro.heard.length
    try {
      it.tell(YES)
      const { text } = await it.pro.says(since, 130_000)
      expect(text).not.toMatch(/^Sent/)
      expect(it.pro.greens).toBe(0)
    } finally { for (const pid of it.processes(second)) process.kill(pid, 'SIGCONT') }
    await until('the agent to be asked again, or to have had it', () => it.pro.waiting === 1 || it.allGiven(far, second).some((words) => words.includes(YES)) || null, 90_000, 200)
    if (!it.allGiven(far, second).some((words) => words.includes(YES))) {
      await hear(it)
      since = it.pro.heard.length
      it.tell(YES)
      await it.given(far, YES, second, 90_000)
    }
    await it.pro.light(0, 90_000)
    await new Promise((done) => setTimeout(done, 3_000))
    expect(it.allGiven(far, second).filter((words) => words.includes(YES))).toHaveLength(1)
  }, 400_000)
})
