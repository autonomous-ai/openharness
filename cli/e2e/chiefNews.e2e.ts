/**
 * What came of an order that went through Chief, told by Chief itself (devices/harness-pro/docs/chief.md): once, when nobody is
 * talking, and nothing that is not so. The world of chief.e2e.ts, one of its own for each story; the fake model says what came of an
 * order, also what no agent wrote.
 */
import { describe, expect, it } from 'vitest'
import { said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE, type WorldOptions } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000
/** A report waits for a minute after a talk, and the talk in which the order was given for twenty seconds of silence. */
const TOLD_MS = 150_000
const PHOTO = { order: 'use the new photo', done: 'yes', said: 'the new photo is there' } as const

describe.skipIf(!REAL_CLAUDE)('What came of an order', () => {
  const story = (name: string, tell: (world: ChiefWorld, mind: StoryMind) => Promise<void>, options: WorldOptions = {}) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start(options), mind = new StoryMind()
    world.relay.mind = mind.mind
    mind.comes.push({ when: PHOTO.order, done: PHOTO.done, said: PHOTO.said })
    try { await tell(world, mind) } catch (error) {
      console.log(`---- talks ${JSON.stringify(world.pro.talks)}\nheard ${world.pro.heard.map(({ text }) => text).join(' | ')}\n---- why\n${world.why()}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|chief: /.test(line)).slice(-40).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 420_000)
  /** They say no more, and the talk ends by itself: after one they tap shut Chief begins none for ten minutes. */
  const goesQuiet = ({ pro }: ChiefWorld): Promise<unknown> => until('the talk to end by itself', () => pro.talk === null || null, 45_000, 50)
  /** They tell [name] to do it, through Chief, and the talk is over. */
  const orders = async ({ pro, tell }: ChiefWorld, world: ChiefWorld, ...names: string[]): Promise<void> => {
    for (const name of names) {
      const since = pro.heard.length
      world.tell(`Tell ${name} to ${PHOTO.order}.`)
      expect((await pro.says(since)).text).toMatch(SAYS_SENT)
    }
    await goesQuiet(world)
  }
  /** What Chief began to say by itself, in order. That an order went may come late, after its "I'm passing that on.": it is no news. */
  const byItself = ({ pro }: ChiefWorld): string[] => pro.heard.filter(({ answer, text }) => !answer && !SAYS_SENT.test(text)).map(({ text }) => text)

  story('is told once by Chief itself, and asks for nothing', async (it) => {
    await it.agent('shop')
    await it.plug()
    await orders(it, it, 'Shop')
    const over = it.pro.talks.at(-1)!.overAt!
    await until('the news', () => byItself(it).length || null, TOLD_MS, 100)
    expect(byItself(it)[0]).toMatch(/shop/i)
    expect(byItself(it)[0]).toContain(PHOTO.said)
    expect(byItself(it)[0], 'a question that asks for something').not.toMatch(/minute\?/i)
    expect(it.pro.talks.at(-1)!.at - over, 'after the talk').toBeGreaterThan(59_000)
    // "Good" is met with silence, and it is not told again, after a restart neither.
    const since = it.pro.heard.length
    it.tell('Oh, nice.')
    await until('the light to stop thinking', () => it.isOver || null, 20_000, 50)
    expect(it.pro.heard.slice(since).map(({ text }) => text)).toEqual([])
    await goesQuiet(it)
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await sleep(110_000)
    expect(byItself(it), 'told again').toHaveLength(1)
  })

  story('among others is told where it is only of work, and of a human being only offered until they want to hear it', async (it, mind) => {
    // The model that writes the sentence marks both as ordinary: that one is about somebody the word asked of the other model tells (brain/aloud.ts).
    mind.comes.push({ when: 'sort the letters', done: 'yes', said: 'her letters are sorted' })
    for (const name of ['shop', 'docs']) await it.agent(name)
    await it.plug()
    const since = it.pro.heard.length
    it.tell('Tell Docs to sort the letters.')
    expect((await it.pro.says(since)).text).toMatch(SAYS_SENT)
    await orders(it, it, 'Shop')
    const told = await until('the news', () => byItself(it)[0], TOLD_MS, 100)
    expect(told).toContain(PHOTO.said)
    expect(told).toMatch(/docs finished\. Want the details\?$/i)
    expect(told, 'what is about somebody, where others may hear').not.toMatch(/letters/)
    const asked = it.pro.heard.length
    it.tell('Read it to me, Docs.')
    expect((await it.pro.says(asked)).text).toContain('her letters are sorted')
  }, { isOfMany: true })

  story('is not told of what they typed themselves', async (it) => {
    const shop = await it.agent('shop')
    await it.plug()
    it.pro.swipe('light')
    await it.desk.window.turn(shop, PHOTO.order)
    await sleep(60_000)
    expect(byItself(it)).toEqual([])
  })

  story('of several at once is one talk and one breath', async (it) => {
    for (const names of [['site', 'shop'], ['docs', 'radio']]) await Promise.all(names.map((name) => it.agent(name)))
    await it.plug()
    await orders(it, it, 'Site', 'Shop', 'Docs', 'Radio')
    await until('the news', () => byItself(it).length || null, TOLD_MS, 100)
    expect(byItself(it)[0]).toMatch(/four|and (?:one|two) more/i)
    expect(it.pro.heard.at(-1)!.bytes / 32_000, 'seconds of news').toBeLessThan(16)
    await sleep(75_000)
    expect(byItself(it), 'told in one').toHaveLength(1)
  })

  story('waits for the end of a talk, however long that is, and for ten minutes after one they tapped shut, over a restart too', async (it, mind) => {
    await it.agent('shop')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    const since = it.pro.heard.length
    it.tell(`Tell Shop to ${PHOTO.order}.`)
    await it.pro.says(since)
    // Fifty seconds in which they go on.
    for (let turn = 0; turn < 5; turn++) {
      await sleep(10_000)
      const before = it.pro.heard.length
      it.tell('How many orders came in?')
      expect((await it.pro.says(before)).text).toContain('Four came in this morning.')
    }
    expect(byItself(it), 'said into the talk').toEqual([])
    it.pro.tapsShut()
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    // Longer than after a talk that ended by itself. They are at their desk all the while, so that it is no coming back.
    await it.elsewhere()
    await sleep(90_000)
    it.later(4 * MINUTE)
    await it.elsewhere()
    await sleep(5_000)
    expect(byItself(it), 'said within the ten minutes').toEqual([])
    it.later(5 * MINUTE)
    await it.elsewhere()
    await until('the news', () => byItself(it).length || null, TOLD_MS, 100)
    expect(byItself(it)[0]).toContain(PHOTO.said)
  }, { clock: true })

  story('is told of nothing that the agent did not write, whatever the model says came of it', async (it, mind) => {
    await it.agent('shop')
    await it.plug()
    mind.comes.unshift({ when: PHOTO.order, done: 'yes', said: 'all 512 customers of Northwind got their money back' })
    await orders(it, it, 'Shop')
    await sleep(TOLD_MS - 30_000)
    expect(byItself(it).join(' ')).not.toMatch(/512|Northwind|money/i)
  })

  story('is not told while it is not done, nor to a Pro that is quiet, and not twice when that is over', async (it, mind) => {
    await Promise.all(['shop', 'docs'].map((name) => it.agent(name)))
    await it.plug()
    mind.comes.unshift({ when: 'move the photos to the archive', done: 'no', said: '' })
    let since = it.pro.heard.length
    it.tell('Tell Docs to move the photos to the archive.')
    await it.pro.says(since)
    await orders(it, it, 'Shop')
    it.pro.setQuiet(true)
    await sleep(115_000)
    expect(byItself(it), 'said while it was quiet').toEqual([])
    it.pro.setQuiet(false)
    since = it.pro.heard.length
    await until('the news', () => byItself(it).length || null, 60_000, 100)
    expect(byItself(it)[0]).toMatch(/shop/i)
    expect(byItself(it)[0]).not.toMatch(/docs|archive/i)
    await sleep(80_000)
    expect(byItself(it)).toHaveLength(1)
  })

  story('is no news any more once they asked, nor when they went on at the keyboard', async (it, mind) => {
    const [shop, docs] = await Promise.all(['shop', 'docs'].map((name) => it.agent(name)))
    await it.plug()
    mind.hears.push({ when: /what did shop do/i, answer: ['Shop: the new photo is there.'] })
    await orders(it, it, 'Shop', 'Docs')
    await it.given(shop, PHOTO.order)
    await sleep(12_000)
    const since = it.pro.heard.length
    it.tell('What did Shop do?')
    expect((await it.pro.says(since)).text).toContain(PHOTO.said)
    await goesQuiet(it)
    // They look at Docs, and go on with it there.
    await it.desk.window.turn(docs, 'and make it wider')
    await sleep(115_000)
    expect(byItself(it)).toEqual([])
  })

  story('is followed by their next order to that agent, and by none to another', async (it, mind) => {
    const [shop, docs] = await Promise.all(['shop', 'docs'].map((name) => it.agent(name)))
    await it.plug()
    await orders(it, it, 'Shop')
    await until('the news', () => byItself(it).length || null, TOLD_MS, 100)
    // The model has the wrong one.
    mind.hears.push({ when: /old one down/i, answer: (look) => [{ use: 'tell', input: { agents: ['docs'], message: said(look), words: said(look) } }, 'Sent.'] })
    const since = it.pro.heard.length
    it.tell('Now tell it to take the old one down.')
    const { text } = await it.pro.says(since)
    await sleep(6_000)
    expect(it.allGiven(docs), 'it went to another').toEqual([])
    const went = it.allGiven(shop).filter((one) => /old one down/i.test(one)).length
    expect(went === 1 ? SAYS_SENT.test(text) && /shop/i.test(text) : text.endsWith('?'), `${went} went, and Chief said “${text}”`).toBe(true)
  })

  story('said to an empty room is told once more as they come back, and then never', async (it) => {
    await it.agent('shop')
    await it.plug()
    await orders(it, it, 'Shop')
    await until('the news', () => byItself(it).length || null, TOLD_MS, 100)
    await until('the talk to be over', () => it.pro.talk === null || null, 40_000, 100)
    // The computer hears of that before its clock moves: else it ended just now, and Chief waits a minute.
    await sleep(1_500)
    await it.back(70 * MINUTE)
    await until('the news once more', () => byItself(it).length === 2 || null, 90_000, 100)
    expect(byItself(it)[1]).toContain(PHOTO.said)
    await until('the talk to be over', () => it.pro.talk === null || null, 40_000, 100)
    await sleep(1_500)
    await it.back(80 * MINUTE)
    await sleep(35_000)
    expect(byItself(it), 'told a third time').toHaveLength(2)
  }, { clock: true })
})
