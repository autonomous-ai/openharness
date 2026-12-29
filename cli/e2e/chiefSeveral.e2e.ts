/**
 * Several things wait, and they take them one after the other (devices/harness-pro/docs/chief.md): they put one off, want to know more of one, or
 * have enough for now. What goes out is for the one before them, and nothing does where they have had enough. The world of chief.e2e.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const AGENTS = ['site', 'docs', 'shop'] as const
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

describe.skipIf(!REAL_CLAUDE)('Several things wait', () => {
  let world: ChiefWorld, cards = 0, diary = ''
  const story = new StoryMind(), ids = new Map<string, string>()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    for (const [i, id] of (await Promise.all(AGENTS.map((name) => world.agent(name)))).entries()) ids.set(AGENTS[i]!, id)
    await world.plug()
    world.pro.setQuiet(true)
  }, 200_000)
  beforeEach(async () => {
    story.hears.length = 0
    world.pro.hangUp()
    // The microphone of the talk before is made out by then: nobody begins the next one sooner.
    await sleep(1_000)
  })
  // What is left of a story is over before the next.
  afterEach(async () => {
    diary = `---- the Pro heard\n${world.pro.heard.slice(-8).map(({ text }) => text).join('\n')}\n---- given\n${given().slice(-6).join('\n')}\n---- why\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|cable: (?:chief|voice turn)/.test(line)).slice(-20).join('\n')}`
    world.pro.hangUp()
    while (world.pro.rows.length) {
      const { id } = world.pro.rows[0]!, since = world.pro.heard.length
      world.pro.pick(id)
      await world.pro.says(since)
      await say('No, wait with it.')
      await until('it to be off the light', () => world.pro.rows.every((row) => row.id !== id) || null, 20_000, 20)
      world.pro.hangUp()
    }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, 120_000)
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => { console.log(diary) })
  const given = (): string[] => AGENTS.flatMap((name) => world.allGiven(ids.get(name)!).map((text) => `${name}: ${text.split('\n')[0]}`))
  /** Who got something since [before], and what. */
  const got = async (before: string[]): Promise<string[]> => {
    await sleep(1_500)
    const left = [...before]
    return given().filter((line) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return at < 0 })
  }
  const say = async (words: string): Promise<string> => {
    const { pro } = world, since = pro.heard.length, ends = pro.ended
    world.tell(words)
    await until(`an end to “${words}”`, () => (world.isOver && (pro.heard.length > since || pro.ended > ends)) || null, 45_000, 25)
    return pro.heard.slice(since).map(({ text }) => text).join(' ')
  }
  /** Whose question was put last in [heard]. */
  const whose = (heard: string): string => {
    const card = [...heard.matchAll(/card (\d+)/gi)].at(-1)?.[1]
    return world.decisions().find((d) => d.topic === `Card ${card}`)?.agent ?? `nobody, of “${heard}”`
  }
  const nameOf = (agent: string): string => AGENTS.find((name) => ids.get(name) === agent) ?? agent
  /** Three wait, one of each agent, and they want all of them. Whose is before them. */
  const three = async (): Promise<string> => {
    await Promise.all(AGENTS.map(async (name) => {
      const card = `card ${++cards}`
      story.brings.push({ when: `The ${card} `, about: `The ${card} is the one for the people at the fair.`, open: { kind: 'ship', topic: `Card ${cards}`, question: `Print the ${card}?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The ${card} is ready. Print it?`, why: 'The printer is free tonight.', facts: ['It has two pages.', 'The shop asked for it on Monday.'] } })
      await world.says(ids.get(name)!, `The ${card} is ready. Should I print it?`)
    }))
    await world.pro.light(3)
    expect(await say('What is waiting?')).toMatch(/^Three: .*\?$/)
    const heard = await say('All of them.')
    expect(heard).toMatch(/print it\?$/i)
    return nameOf(whose(heard))
  }

  // "Enough for now." came back as "So keep separate builds?", and "let's leave it there" was sent as that no (2026-12-30).
  it.each(['Enough for now.', "Let's leave it there.", 'I have to go.', 'The rest later.', "I'm in a meeting."])('they have enough: “%s” ends the talk, nobody gets a word, and all of it waits still', async (words) => {
    failure()
    await three()
    const before = given(), heard = await say(words)
    expect(heard, 'asked them something more').not.toMatch(/\?/)
    expect(heard).not.toMatch(SAYS_SENT)
    await until('the talk to be over', () => world.pro.talk === null || null, 5_000, 20)
    expect(await got(before), `heard “${heard}”`).toEqual([])
    expect(world.pro.rows).toHaveLength(3)
  }, 180_000)

  it.each([['Yes. Enough for now.', 'Yes, print it'], ["No. That's enough for today.", 'No, wait with it']])('they answer and have enough: “%s” is for the one before them, and nothing comes after it', async (words, option) => {
    failure()
    const whom = await three(), before = given(), heard = await say(words)
    expect(await got(before), `heard “${heard}”`).toEqual([`${whom}: ${option}`])
    expect(heard).toMatch(SAYS_SENT)
    expect(heard, 'asked them something more').not.toMatch(/\?/)
    await until('the talk to be over', () => world.pro.talk === null || null, 5_000, 20)
    expect(world.pro.rows).toHaveLength(2)
  }, 180_000)

  it('they put one off, and the next one comes: their yes is to that', async () => {
    failure()
    const first = await three(), before = given(), next = await say('Later.'), second = nameOf(whose(next))
    expect(next).toMatch(/print it\?$/i)
    expect(second).not.toBe(first)
    expect(await got(before), `heard “${next}”`).toEqual([])
    const heard = await say('Yes.')
    expect(heard).toMatch(SAYS_SENT)
    expect(await got(before)).toEqual([`${second}: Yes, print it`])
    // And the third after that, by itself.
    expect(heard).toMatch(/print it\?$/i)
    expect([first, second]).not.toContain(nameOf(whose(heard)))
  }, 180_000)

  it('they want to know more, twice, and what Chief would do and why: it is still the one before them, and gets what Chief had said', async () => {
    failure()
    const whom = await three(), before = given()
    story.hears.push({ when: /tell me more/i, answer: ['It has two pages.'] }, { when: /^why/i, answer: ['Nobody else needs the printer.'] })
    expect(await say('Tell me more.')).toMatch(/people at the fair\..*print it\?$/i)
    expect(await say('Tell me more.')).toMatch(/two pages\..*print it\?$/i)
    const view = await say('What would you do?')
    expect(view).toMatch(/print it/i)
    const why = await say('Why?')
    expect(why, 'the same reason twice').not.toMatch(/printer is free/i)
    expect(await got(before)).toEqual([])
    const heard = await say('Okay, do that.')
    expect(await got(before), `heard “${heard}”`).toEqual([`${whom}: Yes, print it`])
    expect(heard).toMatch(SAYS_SENT)
  }, 180_000)
})
