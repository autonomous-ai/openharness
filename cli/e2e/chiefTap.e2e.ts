/**
 * The tap on the light, since 30 December 2026: one wakes it, one while they talk sends what they said, one more puts it to rest
 * (devices/harness-pro/docs/chief.md, "A talk, and three screens"). A tap never ends a talk in which they have said something: it sends that, and the microphone is there again
 * behind the answer. With nothing said, or while Chief thinks, it is the end, with not a word. The world of chief.e2e.ts; the last of it on the Pro's real firmware.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { ChiefPro } from './harness/chiefPro.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro } from './harness/realPro.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const talks = (story: StoryMind): void => {
  story.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] }, { when: /weather/i, answer: ['It stays dry.'] }, { when: /match|scissors/i, answer: ['<say></say>'] },
    { when: /^yes/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] })
}

describe.skipIf(!REAL_CLAUDE)('A tap on the light', () => {
  let world: ChiefWorld, pro: ChiefPro, site: string
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    pro = world.pro
    world.relay.mind = story.mind
    talks(story)
    site = await world.agent('site')
    await world.plug()
    // What comes from the agents is none of these stories.
    pro.setQuiet(true)
    await sleep(1_000)
  }, 200_000)
  afterAll(async () => { await world?.close() })
  beforeEach(async () => {
    world.relay.whom = undefined
    pro.hangUp()
    await until('the talk to be over', () => pro.talk === null || null, 25_000, 20)
    await sleep(700)
  }, 40_000)
  const failure = (): void => { onTestFailed(() => { console.log(`---- talks ${pro.talks.slice(-3).map(({ by, over }) => `${by}, ${over ?? 'on'}`).join(' · ')}, ${pro.isListening ? 'listens' : pro.thinking ? 'thinks' : 'rests'}\n---- heard\n${pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(8)}`) }) }
  const listens = async (ms = 3_000): Promise<void> => { await until('it to listen', () => pro.isListening || null, ms, 10) }
  /** They tap it awake. */
  /** And they begin to speak. Who taps again within a second of that tap wanted nothing. */
  const wakes = async (): Promise<void> => { pro.touch(); await listens(); await sleep(1_000) }
  /** They talk, and tap in the middle of it: the room goes on behind their words. What Chief says to that, and how long it took from the tap to the microphone being shut. */
  const sends = async (words: string): Promise<string> => {
    const since = pro.heard.length
    world.backend.speech = words
    pro.press(true)
    // Who opens it and shuts it within a second wanted nothing.
    await sleep(1_200)
    pro.touch()
    expect(pro.isListening, 'open behind the tap').toBe(false)
    return (await pro.says(since, 20_000)).text
  }
  /** It is over, and stays so: nobody says a word, and nobody listens. */
  const rests = async (heard: number, seconds = 4): Promise<void> => {
    await until('the talk to be over', () => pro.talk === null || null, 8_000, 20)
    const from = Date.now()
    while (Date.now() - from < seconds * 1_000) { expect([pro.isListening, pro.speaking]).toEqual([false, false]); await sleep(100) }
    expect(pro.heard.slice(heard).map(({ text }) => text), 'said to nobody').toEqual([])
  }

  it('in the middle of their words sends them, and the talk goes on: two turns by tap in a row, and then twenty seconds with nothing end it', async () => {
    failure()
    await wakes()
    expect(await sends('How many orders came in?')).toMatch(/Four came in/)
    await listens()
    expect(await sends('How is the weather?')).toMatch(/stays dry/)
    await listens()
    const heard = pro.heard.length, from = Date.now()
    await until('the talk to be over', () => pro.talk === null || null, 25_000, 20)
    console.log(`over ${((Date.now() - from) / 1_000).toFixed(1)} s after the last answer`)
    expect(Date.now() - from).toBeGreaterThan(17_000)
    expect([pro.talks.at(-1)!.over, pro.heard.length]).toEqual(['silence', heard])
  }, 90_000)

  it('right after a pause had ended their words means that pause: they are answered, and it listens again', async () => {
    failure()
    await wakes()
    const since = pro.heard.length
    await sleep(1_000)
    world.relay.pace = { ...world.relay.pace, firstMs: 900 }
    onTestFinished(() => { world.relay.pace = { ...world.relay.pace, firstMs: 0 } })
    world.tell('How many orders came in?')
    await until('it to think', () => pro.thinking !== null || null, 5_000, 5)
    await sleep(200)
    pro.touch()
    expect((await pro.says(since, 20_000)).text).toMatch(/Four came in/)
    await listens()
  }, 60_000)

  it('while it thinks is the end: nobody says a word any more', async () => {
    failure()
    await wakes()
    const heard = pro.heard.length
    world.relay.pace = { ...world.relay.pace, firstMs: 5_000 }
    onTestFinished(() => { world.relay.pace = { ...world.relay.pace, firstMs: 0 } })
    world.tell('How is the weather?')
    await until('it to think', () => pro.thinking !== null || null, 5_000, 5)
    await sleep(1_600)
    pro.touch()
    await rests(heard, 7)
  }, 60_000)

  it('with nothing said is the end, at once and with not a word', async () => {
    failure()
    await wakes()
    const heard = pro.heard.length
    await sleep(1_200)
    pro.touch()
    expect(pro.talk).toBeNull()
    await rests(heard)
  }, 40_000)

  it.each([['nothing is made out', ''], ['it is for somebody else', 'Did you see the match last night?']])('where %s it was a stop: no question about it, nothing sent', async (_, words) => {
    failure()
    if (words) world.relay.whom = () => 0.03
    await wakes()
    const heard = pro.heard.length, given = world.allGiven(site).length
    world.backend.speech = words
    pro.press(true)
    await sleep(500)
    pro.touch()
    await rests(heard)
    expect(world.allGiven(site)).toHaveLength(given)
  }, 40_000)

  it('while it speaks stops it, and it listens, for as long as after any other turn', async () => {
    failure()
    await wakes()
    pro.hold = true
    onTestFinished(() => { pro.hold = false })
    world.tell('How many orders came in?')
    await until('it to speak', () => pro.speaking || null, 10_000, 5)
    await sleep(400)
    pro.touch()
    expect([pro.speaking, pro.isListening]).toEqual([false, true])
    pro.hold = false
    await sleep(12_000)
    expect(pro.isListening, 'the twenty seconds were not begun anew').toBe(true)
    expect(await sends('How is the weather?')).toMatch(/stays dry/)
  }, 60_000)

  it('a yes sent by a tap goes once, and it listens behind "Sent"; a goodbye sent by one is the end', async () => {
    failure()
    story.brings.push({ when: 'Phone prices: all is ready', open: { kind: 'other', topic: 'Phone prices', question: 'Phone prices: put them up today?', options: ['Yes', 'Not now'], spoken: 'Phone prices. Put them up today?' } })
    await world.says(site, 'Phone prices: all is ready. Put them up today?')
    await pro.light(1)
    const given = world.allGiven(site).length, since = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    await pro.says(since, 20_000)
    await listens()
    expect(await sends('Yes.')).toMatch(SAYS_SENT)
    await until('site to have it', () => world.allGiven(site).length > given || null, 15_000, 20)
    await listens()
    const bye = await sends('Bye.')
    expect(bye).toMatch(/\w/)
    await until('the talk to be over', () => pro.talk === null || null, 8_000, 20)
    expect(world.allGiven(site)).toHaveLength(given + 1)
  }, 90_000)

  it('has broken no word of the contract', () => { expect(pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('A tap on the light, on a Pro with its real firmware', () => {
  let world: ChiefWorld, pro: RealPro
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    talks(story)
    await world.agent('site')
    pro = await RealPro.open(world)
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(2_500)
  }, 200_000)
  afterAll(async () => { await pro?.close(); await world?.close() })

  it('wakes it, sends what they are saying, twice in a row, and puts it to rest', async () => {
    onTestFailed(() => { console.log(`---- the Pro\n${pro.log.slice(-70).join('\n')}\n---- why\n${world.why(12)}`) })
    const listens = async (ms: number): Promise<void> => { await until('it to listen', () => (pro.screen.mic && pro.screen.talk) || null, ms, 10) }
    pro.tap()
    await listens(5_000)
    for (const [words, answer] of [['How many orders came in since the shop opened this morning?', /Four came in/], ['How is the weather going to be when we leave for the harbor?', /stays dry/]] as const) {
      const n = pro.heard.length, says = pro.says(words)
      // They are in the middle of it.
      await sleep(1_800)
      const from = Date.now()
      pro.tap()
      // Who taps has said what there was to say.
      pro.stops()
      await until('its microphone to be shut', () => !pro.screen.mic || null, 1_000, 2)
      console.log(`shut ${Date.now() - from} ms after the tap`)
      const heard = await until('the answer', () => pro.heard[n] ?? null, 20_000, 10)
      expect(heard.text).toMatch(answer)
      await says
      await listens(3_000)
    }
    // Nothing said: at rest, and nobody says a word.
    const n = pro.heard.length
    await sleep(1_500)
    pro.tap()
    await until('the talk to be over', () => (!pro.screen.talk && !pro.screen.mic) || null, 3_000, 10)
    await sleep(5_000)
    expect([pro.screen.talk, pro.screen.mic, pro.heard.length]).toEqual([false, false, n])
  }, 120_000)
})
