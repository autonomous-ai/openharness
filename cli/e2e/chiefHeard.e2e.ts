/**
 * What a recognizer makes of what they say, in the first talks on a real desk: a word like any other is not the name of an agent that sounds like it, and an
 * answer that they broke off is said back whole. Every name and topic here is made up. The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** "Kite" is k and t to whoever goes by the sound, and so are code, coat and cat. "Porter" is not told from "part", nor "site" from "state". */
const AGENTS = ['kite', 'porter', 'site'] as const

describe.skipIf(!REAL_CLAUDE)('What was heard', () => {
  let world: ChiefWorld, n = 0
  const story = new StoryMind(), ids = new Map<string, string>()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    for (const [i, id] of (await Promise.all(AGENTS.map((name) => world.agent(name)))).entries()) ids.set(AGENTS[i]!, id)
    await world.plug()
    world.pro.setQuiet(true)
    story.hears.push({ when: /./, answer: ['I have not seen anything about that.'] })
  }, 200_000)
  beforeEach(async () => { world.pro.hangUp(); await sleep(600) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => { console.log(`---- heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- why\n${world.why(9)}`) })
  const given = (): string[] => AGENTS.flatMap((name) => world.allGiven(ids.get(name)!).map((text) => `${name}: ${text.split('\n')[0]}`))
  const says = async (words: string, ms = 20_000): Promise<{ heard: string; ms: number }> => {
    const { pro } = world
    if (!pro.isListening) pro.touch()
    await until('it to listen', () => pro.isListening || null, 10_000, 20)
    const since = pro.heard.length, from = Date.now()
    world.tell(words)
    await until(`an answer to “${words}”`, () => pro.heard.length > since || null, ms, 10).catch(() => {})
    const took = Date.now() - from
    await sleep(1_200)
    return { heard: pro.heard.slice(since).map(({ text }) => text).join(' | '), ms: took }
  }

  it.each(['Is the code ready?', 'Is the coat ready?', 'Did the cat come in?', 'How is the cake?', 'Which part is broken?', 'Is the state right?', 'How good is my code?'])('a word like any other is no agent that sounds like it: “%s”', async (words) => {
    failure()
    const before = given(), asked = world.relay.of('talk').length
    await says(words)
    const told = world.relay.of('talk').slice(asked).map((look) => look.asked).join('\n')
    expect(told, 'nobody was asked').not.toBe('')
    expect(told.match(/By "[^"]*" they mean [^:]*/g) ?? [], 'whom the model is told they mean').toEqual([])
    expect(given()).toEqual(before)
  }, 60_000)

  it.each(['Is kite ready?', 'How is Kite doing?', 'What about the porter?'])('and its name is its name: “%s”', async (words) => {
    failure()
    const asked = world.relay.of('talk').length, { heard } = await says(words), name = /porter/.test(words) ? 'porter' : 'kite'
    const told = world.relay.of('talk').slice(asked).map((look) => look.asked).join('\n')
    expect(`${heard}\n${told}`.toLowerCase()).toContain(name)
  }, 60_000)

  // "Sure. Just", and they were called away: after nine seconds came "And just?", which nobody could answer.
  // Behind "but" and "and" something was to come that a yes to the whole would leave out: they are asked for all of it.
  it.each([['Sure. Just', /paint it[^|]*\?$/i], ['Yes, but', /^But what\?/], ['Okay, and', /^And what\?/]])('a yes that they broke off does not meet silence, and nothing goes on the half of it: “%s”', async (words, back) => {
    failure()
    const { pro } = world, topic = `shelf ${++n}`
    story.brings.push({ when: `The ${topic} is up`, open: { kind: 'other', topic: `Shelf ${n}`, question: `Paint the ${topic}?`, options: ['Yes, paint it', 'No, leave it'], spoken: `The ${topic} is up. Paint it?` } })
    await world.goesOn(ids.get('porter')!, `The ${topic} is up. Should I paint it?`)
    await until('it to wait', () => pro.rows.some((row) => row.topic === `Shelf ${n}`) || null, 30_000, 20)
    const before = given(), since = pro.heard.length
    pro.pick(pro.rows.find((row) => row.topic === `Shelf ${n}`)!.id)
    await pro.says(since)
    const { heard, ms } = await says(words)
    expect(given(), 'sent on half of it').toEqual(before)
    expect(heard, 'said back').toMatch(back)
    // They may only be looking for the word: a moment is left to them.
    expect(ms, 'until then').toBeLessThan(12_000)
    if (words !== 'Sure. Just') {
      // A yes to "could you say the whole message again?" is one to nothing: the question comes again.
      expect((await says('Yes.')).heard).toMatch(/paint it\?$/i)
      expect(given(), 'sent on a yes to half of it').toEqual(before)
    }
    expect((await says('Yes.')).heard).toMatch(SAYS_SENT)
    await until('it to have that', () => given().length > before.length || null, 15_000, 50)
    expect(given().at(-1)).toBe('porter: Yes, paint it')
  }, 90_000)

  // Half of a limit is never read back and sent: a yes would be to nobody knows what.
  it('a limit that they broke off is asked for: "Yes, but", and a yes to that sends nothing', async () => {
    failure()
    const { pro } = world, topic = `shelf ${++n}`
    story.brings.push({ when: `The ${topic} is up`, open: { kind: 'other', topic: `Shelf ${n}`, question: `Paint the ${topic}?`, options: ['Yes, paint it', 'No, leave it'], spoken: `The ${topic} is up. Paint it?` } })
    await world.goesOn(ids.get('porter')!, `The ${topic} is up. Should I paint it?`)
    await until('it to wait', () => pro.rows.some((row) => row.topic === `Shelf ${n}`) || null, 30_000, 20)
    const before = given(), since = pro.heard.length
    pro.pick(pro.rows.find((row) => row.topic === `Shelf ${n}`)!.id)
    await pro.says(since)
    expect((await says('Yes, but')).heard).toMatch(/but what\?/i)
    await says('Yes.')
    expect(given(), 'sent on half of it').toEqual(before)
    const { heard } = await says('Yes, but only the door.')
    if (!SAYS_SENT.test(heard)) await says('Yes.')
    await until('it to have that', () => given().length > before.length || null, 15_000, 50)
    expect(given().at(-1)).toMatch(/^porter: Yes, .*only the door/)
  }, 90_000)

  it('has broken no word of the contract', () => { expect(world.pro.broken).toEqual([]) })
})
