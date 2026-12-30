/**
 * LIVE as a desk phone for agents (devices/harness-pro/docs/live-talk.md) on a Pro with its real firmware (harness/realPro.ts): a finger on a tile, a voice into the
 * microphone, and behind it the real daemon, devices and Chief's process. The rules one by one are in chiefLive.e2e.ts, with a Pro that is played by them. This is
 * whether the two real ones hold them together, and how long each step takes. Everybody and everything here is made up.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('LIVE on a Pro with its real firmware', () => {
  let world: ChiefWorld, pro: RealPro, harbor: string, docs: string, mill: string
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = new StoryMind().mind
    world.relay.whom = () => 0.97
    pro = await RealPro.open(world)
    ;[harbor, docs, mill] = await Promise.all(['harbor', 'docs', 'mill'].map((name) => world.agent(name))) as [string, string, string]
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(1_500)
    pro.swipe('left')
    await until('three tiles', () => (pro.screen.page === 'live' && pro.screen.hits.filter(({ action }) => action === 'follow').length === 3) || null, 20_000, 50)
  }, 200_000)
  afterAll(async () => { await pro?.close(); await world?.close() })
  const failure = (): void => { onTestFailed(() => { console.log(`---- the Pro\n${pro.log.slice(-70).join('\n')}\n---- why\n${world.why(24)}`) }) }

  const press = (agent: string): void => pro.tapOn('follow', agent)
  const listens = async (agent: string, ms = 20_000): Promise<number> => {
    const from = Date.now()
    await until('its microphone to be open on that line', () => (pro.screen.mic && pro.screen.line === agent) || null, ms, 5)
    return Date.now() - from
  }
  /** They say it, and [agent] has just that. How long that took from their last word on. */
  const says = async (agent: string, words: string): Promise<number> => {
    const had = world.allGiven(agent).length
    await pro.says(words)
    const from = Date.now()
    await until(`it to have “${words}”`, () => world.allGiven(agent).length > had || null, 20_000, 5)
    expect(world.allGiven(agent).slice(had)).toEqual([words])
    return Date.now() - from
  }
  /** The next that is heard. [agent] has the line as it is said. */
  const hears = async (agent: string, n: number): Promise<Clip> => {
    await until('it to speak', () => (pro.screen.light === 'speaks' && pro.screen.talk) || pro.heard.length > n || null, 30_000, 5)
    expect(pro.screen.line, 'whose tile is lit').toBe(agent)
    return await until('it to be done', () => pro.heard[n] ?? null, 30_000, 10)
  }
  /** The line is closed. A press in that very moment would have meant to close it, and does nothing. */
  const rests = async (): Promise<void> => { await until('the line to be closed', () => (!pro.screen.talk && !pro.screen.mic) || null, 45_000, 50); await sleep(1_200) }

  it('three turns with one press, in one voice, and nobody else has a word of it', async () => {
    failure()
    press(harbor)
    console.log(`the microphone is open ${await listens(harbor)} ms after the press`)
    const voices = world.relay.voiced.length
    for (const words of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.']) {
      const n = pro.heard.length, ms = await says(harbor, words), from = Date.now(), { text, began, ok } = await hears(harbor, n)
      console.log(`“${words}” with the agent ${ms} ms after the last word; “${text}” ${began - from} ms later; it listens ${await listens(harbor)} ms after that`)
      expect(ok, 'heard to its end').toBe(true)
      expect(text).toContain(words.replace(/[.?]$/, ''))
    }
    expect(new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice)).size, 'one voice for one agent').toBe(1)
    expect([...world.allGiven(docs), ...world.allGiven(mill)]).toEqual([])
    await rests()
  }, 180_000)

  it('the next tile while they still speak: each has its own words', async () => {
    failure()
    const [atHarbor, atDocs] = [world.allGiven(harbor).length, world.allGiven(docs).length]
    press(harbor)
    await listens(harbor)
    await pro.says('Put the crane on the left and')
    press(docs)
    await listens(docs)
    await until('the first to have its words', () => world.allGiven(harbor).length > atHarbor || null, 20_000, 10)
    const n = pro.heard.length
    await says(docs, 'Read the second chapter again.')
    expect(world.allGiven(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(world.allGiven(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    expect((await hears(docs, n)).text).toContain('second chapter')
    await until('the first to be green', () => pro.screen.news.includes(harbor) || null, 30_000, 20)
    // Pressed, it says what is new, and its green is gone.
    const next = pro.heard.length, from = Date.now()
    press(harbor)
    const { text, began } = await hears(harbor, next)
    console.log(`a green tile speaks ${began - from} ms after the press: “${text}”`)
    expect(text).toMatch(/crane/)
    await until('no green', () => !pro.screen.news.length || null, 10_000, 20)
    await listens(harbor)
    await rests()
  }, 180_000)

  it('they leave with words on their lips: those go, and its answer waits as green; the light is Chief\'s', async () => {
    failure()
    const had = world.allGiven(mill).length
    press(mill)
    await listens(mill)
    await pro.says('Turn the wheel once.')
    const n = pro.heard.length
    pro.swipe('right')
    await until('it to have their words', () => world.allGiven(mill).length > had || null, 20_000, 10)
    expect(world.allGiven(mill).slice(had)).toEqual(['Turn the wheel once.'])
    await until('its answer to be green', () => pro.screen.news.includes(mill) || null, 30_000, 20)
    expect(pro.heard.slice(n).map(({ text }) => text), 'an agent on the light').toEqual([])
    await rests()
    pro.swipe('left')
    await until('LIVE', () => pro.screen.page === 'live' || null, 5_000, 20)
    await sleep(800)
    press(mill)
    expect((await hears(mill, n)).text).toMatch(/wheel/)
    await rests()
  }, 180_000)
})
