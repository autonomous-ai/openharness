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
  /** They press its tile until its microphone is open: a green one says first what is new. How long that took from the last press on. */
  const opens = async (agent: string): Promise<number> => {
    if (pro.screen.news.includes(agent)) { press(agent); await sleep(900) }
    const from = Date.now()
    press(agent)
    await until('its microphone to be open on that line', () => (pro.screen.mic && pro.screen.line === agent) || null, 20_000, 5)
    return Date.now() - from
  }
  /** They press, say it, and press again, and [agent] has just that. How long it took from that press on. */
  const says = async (agent: string, words: string): Promise<number> => {
    const had = world.allGiven(agent).length
    await opens(agent)
    await pro.says(words)
    await sleep(300)
    const from = Date.now()
    press(agent)
    await until('the microphone to be shut', () => !pro.screen.mic || null, 2_000, 5)
    await until(`it to have “${words}”`, () => world.allGiven(agent).length > had || null, 20_000, 5)
    expect(world.allGiven(agent).slice(had)).toEqual([words])
    return Date.now() - from
  }
  /** What [agent] has for them: its key is green, and nobody says a word until they press it. */
  const hears = async (agent: string): Promise<Clip> => {
    const n = pro.heard.length
    await until('its key to be green', () => pro.screen.news.includes(agent) || null, 30_000, 10)
    // What it says on the way to its answer is there a moment before that.
    await sleep(1_500)
    expect(pro.heard.slice(n).map(({ text }) => text), 'said by itself').toEqual([])
    return await presses(agent)
  }
  /** They press its green key: it has the line as it is said. */
  const presses = async (agent: string): Promise<Clip> => {
    const n = pro.heard.length
    press(agent)
    await until('it to speak, with its key lit', () => (pro.screen.light === 'speaks' && pro.screen.line === agent) || pro.heard.length > n || null, 15_000, 5)
    return await until('it to have said that', () => pro.heard[n] ?? null, 30_000, 10)
  }
  /** They have heard all that is green. */
  const clears = async (): Promise<void> => {
    await sleep(2_000)
    for (const one of [harbor, docs, mill]) if (pro.screen.news.includes(one)) { await presses(one); await rests(1) }
    expect(pro.screen.news).toEqual([])
  }
  /** Nothing is on, and nothing opens by itself. */
  const rests = async (seconds = 2.5): Promise<void> => {
    await until('the line to be over', () => (!pro.screen.talk && !pro.screen.mic) || null, 45_000, 50)
    const from = Date.now()
    while (Date.now() - from < seconds * 1_000) { expect(pro.screen.mic, 'open by itself').toBe(false); await sleep(50) }
  }

  it('three turns with one agent, a press before and a press after each: in one voice, nobody else has a word of it, and nothing opens by itself', async () => {
    failure()
    const voices = world.relay.voiced.length
    for (const words of ['How far are you with the map?', 'Then do the harbor first.', 'Good, and call me when it is done.']) {
      const ms = await says(harbor, words), { text, ok } = await hears(harbor)
      console.log(`“${words}” with the agent ${ms} ms after the second press; “${text}”`)
      expect(ok, 'heard to its end').toBe(true)
      expect(text).toContain(words.replace(/[.?]$/, ''))
      await rests()
    }
    expect(new Set(world.relay.voiced.slice(voices).map(({ voice }) => voice)).size, 'one voice for one agent').toBe(1)
    expect([...world.allGiven(docs), ...world.allGiven(mill)]).toEqual([])
  }, 180_000)

  // The owner, 2026-12-30: "it cuts me off in mid-sentence".
  it('they stop for four seconds and for seven in the middle of a sentence: it is whole, and goes once, with the second press', async () => {
    failure()
    const had = world.allGiven(mill).length, all = 'Put the lighthouse … on the north side, … and paint it white.'
    await opens(mill)
    for (const seconds of [4, 7, 0.5]) {
      await pro.says(all)
      await sleep(seconds * 1_000)
      expect([pro.screen.mic, world.allGiven(mill).length], 'cut off, or sent, before they were done').toEqual([true, had])
    }
    press(mill)
    await until('it to have that', () => world.allGiven(mill).length > had || null, 20_000, 10)
    await sleep(2_000)
    expect(world.allGiven(mill).slice(had)).toEqual([all.replaceAll(' … ', ' ')])
    await rests()
  }, 120_000)

  it('they talk for two minutes, with a breath here and there: nothing ends it but their press, and all of it goes', async () => {
    failure()
    const had = world.allGiven(docs).length, parts = Array.from({ length: 9 }, (_, i) => `Shelf ${i + 1} goes up.`), all = parts.join(' … ')
    await opens(docs)
    const from = Date.now()
    for (const [i] of parts.entries()) {
      await pro.says(all)
      await sleep(i % 3 ? 900 : 2_600)
      expect([pro.screen.mic, pro.screen.line, world.allGiven(docs).length], `cut off after ${Math.round((Date.now() - from) / 1_000)} s`).toEqual([true, docs, had])
    }
    console.log(`they talked for ${Math.round((Date.now() - from) / 1_000)} s`)
    press(docs)
    await until('it to have that', () => world.allGiven(docs).length > had || null, 20_000, 10)
    expect(world.allGiven(docs).slice(had)).toEqual([parts.join(' ')])
    await rests()
  }, 260_000)

  it('the next tile while they still speak: each has its own words', async () => {
    failure()
    await clears()
    const [atHarbor, atDocs] = [world.allGiven(harbor).length, world.allGiven(docs).length]
    await opens(harbor)
    await pro.says('Put the crane on the left and')
    press(docs)
    await until('its microphone to be open on that line', () => (pro.screen.mic && pro.screen.line === docs) || null, 20_000, 5)
    await pro.says('Read the second chapter again.')
    await sleep(300)
    press(docs)
    await until('both to have their words', () => (world.allGiven(harbor).length > atHarbor && world.allGiven(docs).length > atDocs) || null, 20_000, 10)
    expect(world.allGiven(harbor).slice(atHarbor)).toEqual(['Put the crane on the left and'])
    expect(world.allGiven(docs).slice(atDocs)).toEqual(['Read the second chapter again.'])
    // Both are green, and each says its own.
    expect((await hears(docs)).text).toMatch(/second chapter/)
    await rests(1)
    const from = Date.now(), { text, began } = await hears(harbor)
    console.log(`a green key speaks ${began - from - 1_500} ms after the press at the latest: “${text}”`)
    expect(text).toMatch(/crane/)
    await until('no green', () => !pro.screen.news.includes(harbor) || null, 10_000, 20)
    await rests()
  }, 180_000)

  it('two presses with nothing said: nothing goes to anybody, and nobody says a word', async () => {
    failure()
    const had = world.allGiven(docs).length, n = pro.heard.length
    await opens(docs)
    await sleep(2_000)
    press(docs)
    await until('the microphone to be shut', () => !pro.screen.mic || null, 2_000, 5)
    await rests(4)
    expect([world.allGiven(docs).length, pro.heard.length]).toEqual([had, n])
  }, 90_000)

  it('they leave with words on their lips: those go, and its answer waits as green; the light is Chief\'s', async () => {
    failure()
    await clears()
    const had = world.allGiven(mill).length
    await opens(mill)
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
    expect((await presses(mill)).text).toMatch(/wheel/)
    await rests()
  }, 180_000)

  // As they did it at 15:31 on 30 December: all that they had cut off stayed green.
  it('green ones pressed one after another, each while the one before still speaks: what they cut off is green no more, by a press on another tile or on its own', async () => {
    failure()
    await clears()
    const three = [harbor, docs, mill]
    for (const [i, one] of three.entries()) await says(one, `Go through part ${i + 1} once more, from the first page to the last one, and tell me then what you would change in it.`)
    pro.swipe('right')
    await until('all three to be green', () => three.every((one) => pro.screen.news.includes(one)) || null, 45_000, 20)
    await rests(1)
    pro.swipe('left')
    await until('LIVE', () => pro.screen.page === 'live' || null, 5_000, 20)
    await sleep(800)
    for (const [i, one] of three.entries()) {
      press(one)
      await until('it to speak, with its tile lit', () => (pro.screen.light === 'speaks' && pro.screen.line === one) || null, 15_000, 5)
      await sleep(3_000)
      expect(pro.screen.light, 'too short to be cut off').toBe('speaks')
      if (i) expect(pro.screen.news, 'what they cut off is green still').not.toContain(three[i - 1])
    }
    // The last by its own tile: that is the microphone, and they say nothing.
    press(mill)
    await until('its microphone to be open', () => (pro.screen.mic && pro.screen.line === mill) || null, 5_000, 5)
    await sleep(1_500)
    press(mill)
    await rests(4)
    expect(pro.screen.news.filter((one) => three.includes(one))).toEqual([])
  }, 240_000)
})
