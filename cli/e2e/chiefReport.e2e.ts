/**
 * What came of an order comes to the person by itself: they say it, the agent does it, and Chief tells them, with nobody asking and
 * nobody tapping. The world of chief.e2e.ts. An hour here is a minute: the computer's clock is moved on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

describe.skipIf(!REAL_CLAUDE)('What came of an order', () => {
  let world: ChiefWorld, page: string
  const story = new StoryMind()
  /** What the model says came of it: nothing usable, until a story has it. */
  let news = ''
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = (look) => (JSON.stringify(look.request.system ?? '').includes('told one of these agents something aloud') ? [news] : story.mind(look))
    page = await world.agent('price page')
    await world.plug()
  }, 200_000)
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => {
    console.log(`---- the Pro heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(10)}\n---- daemon log\n${world.log.split('\n').filter((line) => /\[chief\]|report/.test(line)).slice(-20).join('\n')}`)
  })
  /** So much later, and they do something at the Pro. */
  const later = (ms: number): void => { world.later(ms); world.pro.swipe('light') }
  /** An order by voice: the agent has it, has done it, and the talk is over. */
  const order = async (words: string, holding: string): Promise<number> => {
    const { pro } = world, since = pro.heard.length
    world.tell(words)
    await world.given(page, holding)
    await until('to hear that it went', () => (SAYS_SENT.test(pro.heard.slice(since).map(({ text }) => text).join(' ')) && pro.thinking === null) || null, 45_000, 50)
    pro.hangUp()
    return pro.heard.length
  }

  it('is told once it is done, by itself, and they are listened to after it', async () => {
    failure()
    news = JSON.stringify({ done: 'yes', said: 'it uses euros now' })
    const since = await order('Tell the price page to use euros.', 'euros')
    // Not into the minute after a talk.
    await new Promise((done) => setTimeout(done, 8_000))
    later(90_000)
    const told = await world.pro.says(since, 60_000, 'Chief to tell what came of it')
    expect(told.text).toBe('price page is done: it uses euros now.')
    expect(told.answer, 'nobody had said a word').toBe(false)
    // They liked it: nothing is said to that, and it does not come again.
    const heard = world.pro.heard.length
    world.tell('Oh nice.')
    await until('their words to be taken', () => world.pro.thinking === null || null, 30_000, 50)
    await new Promise((done) => setTimeout(done, 3_000))
    world.pro.hangUp()
    later(3 * 60 * 60_000)
    await new Promise((done) => setTimeout(done, 12_000))
    expect(world.pro.heard.slice(heard).map(({ text }) => text)).toEqual([])
  })

  it('is told in the agent\'s own words when the model has none', async () => {
    failure()
    news = ''
    const since = await order('Tell the price page to use shorter names.', 'shorter names')
    await new Promise((done) => setTimeout(done, 8_000))
    later(90_000)
    const told = await world.pro.says(since, 60_000, 'Chief to tell what came of it')
    expect(told.text).toMatch(/^price page is done(?:\. It says: | with this: ).*shorter names/i)
  })
})
