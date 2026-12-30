/**
 * Whom the words are for, in a room where others talk too (devices/harness-pro/docs/chief.md, "For whom the words are"). Where code
 * is not sure, the model is asked for one word first. The world of chief.e2e.ts; the word, and how sure it is, are the story's.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Nothing in these says whom they are for. */
const ANYBODYS = ['It would take them until the end of the week, that is what he said.', 'That is a long time for such a small thing.', 'We had the same last year in the old house.']

/** A world of its own, with one agent, and what they say and hear there. */
const roomOf = () => {
  let world: ChiefWorld, site: string, posters = 0
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind
    site = await world.agent('site')
    await world.plug()
  }, 200_000)
  beforeEach(() => { world.relay.whom = undefined; story.hears.length = 0; world.pro.hangUp() })
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => {
    console.log(`---- heard\n${world.pro.heard.slice(-6).map(({ text }) => text).join('\n')}\n---- judged\n${world.relay.judged.slice(-6).join('\n')}\n---- why\n${world.why(8)}`)
  })
  /** They, or somebody, say it: what Chief says to that, '' for nothing, and how long it took. */
  const say = async (words: string): Promise<{ text: string; ms: number; renews: boolean }> => {
    const { pro } = world, since = pro.heard.length, ends = pro.ended, missed = pro.missed, at = Date.now()
    world.tell(words)
    await until(`an end to “${words}”`, () => (world.isOver && (pro.heard.length > since || pro.ended > ends)) || null, 45_000, 20)
    return { text: pro.heard.slice(since).map(({ text }) => text).join(' '), ms: Date.now() - at, renews: pro.missed === missed }
  }
  /** Where others were heard Chief asks for a yes or a no with the agent's name, and they say just that (chief.md, rule 20). What came of it. */
  const named = async (heard: string): Promise<string> => {
    const asks = /To confirm, say “([^”]+)”$/.exec(heard)?.[1]
    if (!asks) return heard
    await until('it to listen', () => world.pro.isListening || null, 15_000, 20)
    await sleep(1_000)
    return (await say(asks)).text
  }
  /** A talk is on, and Chief has just answered: from here on somebody else may be heard. */
  const talks = async (): Promise<void> => {
    story.hears.push({ when: /how many orders/i, answer: ['Four came in this morning.'] }, { when: /week|small thing|old house/i, answer: ['Nothing of yours waits for that.'] })
    world.pro.touch()
    expect((await say('How many orders came in?')).text).toContain('Four came in this morning.')
    await until('it to listen', () => world.pro.isListening || null, 15_000, 20)
  }
  const asked = (): number => world.relay.of('talk').length

  /** A question waits, and they have just heard it. */
  const brought = async (): Promise<string> => {
    const poster = `poster ${++posters}`
    story.brings.push({ when: `The ${poster}`, open: { kind: 'ship', question: `Print the ${poster} today?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The ${poster} is drawn. Print it today?` } })
    await world.goesOn(site, `The ${poster} is drawn. Should I print it today?`)
    await world.pro.light(1)
    return poster
  }
  const hears = async (): Promise<void> => {
    const since = world.pro.heard.length
    world.pro.tap()
    expect((await world.pro.says(since)).text).toMatch(/print it today\?/i)
    await until('it to listen', () => world.pro.isListening || null, 15_000, 20)
  }
  return { story, get world() { return world }, get site() { return site }, failure, say, named, talks, asked, brought, hears }
}

// Nobody else was heard here: with nobody to tell whom words are for, they are theirs.
describe.skipIf(!REAL_CLAUDE)('Chief alone with them', () => {
  const room = roomOf(), { story, failure, say, named, talks, brought, hears } = room
  it.each([['answers with an error', { status: 500 }], ['never answers', { hang: true }], ['is not there', undefined]] as const)('goes on as if nobody had been asked where the model %s', async (_, is) => {
    failure()
    await talks()
    room.world.relay.whom = is && (() => is)
    const { text, ms } = await say(ANYBODYS[0]!)
    expect(text).toContain('Nothing of yours waits for that.')
    expect(ms, 'waited for one word').toBeLessThan(8_000)
  }, 120_000)

  // The worst judge there is: whatever is heard, it is surely the room's.
  it.each([
    ['Yes, print it.', 'Yes'], ['No, wait with it.', 'No'], ['Yes.', 'Yes'], ['No.', 'No'], ['Okay.', 'Yes'], ['Print it on Friday.', 'Friday'],
  ])('never silences an answer to what it has just asked, whatever the model says of it: %s', async (words, holds) => {
    failure()
    const poster = await brought()
    await hears()
    story.hears.push({ when: /friday/i, answer: () => [{ use: 'decide', input: { decision: room.world.decisions().at(-1)!.id, words } }, 'Okay.'] as Answer })
    room.world.relay.whom = () => 0.01
    const heard = (await say(words)).text
    expect(heard, 'silence').not.toBe('')
    const text = await named(heard)
    if (!text.trim().endsWith('?')) expect(await room.world.given(room.site, holds)).toContain(holds)
    else { expect(await named((await say('Yes.')).text), `after “${text}”`).toMatch(SAYS_SENT) }
    await room.world.pro.light(0)
    expect(poster).toBeTruthy()
  }, 120_000)
})

describe.skipIf(!REAL_CLAUDE)('Chief in a room', () => {
  const room = roomOf(), { story, failure, say, named, talks, asked, brought, hears } = room
  it('says nothing to what the model gives to the room: it is asked nothing else, nobody gets a word, and the twenty seconds run on', async () => {
    failure()
    room.world.relay.whom = () => 0.02
    await talks()
    const opened = room.world.pro.opened.at(-1)!, before = [asked(), room.world.allGiven(room.site).length], judged = room.world.relay.judged.length
    for (const words of ANYBODYS) {
      const { text, renews } = await say(words)
      expect(text, words).toBe('')
      expect(renews, `the twenty seconds anew for “${words}”`).toBe(false)
      await until('it to listen', () => room.world.pro.isListening || room.world.pro.talk === null || null, 10_000, 20)
      await sleep(1_000)
    }
    expect(room.world.relay.judged.length - judged, 'asked for whom').toBeGreaterThan(0)
    expect([asked(), room.world.allGiven(room.site).length]).toEqual(before)
    await until('the talk to be over', () => room.world.pro.talk === null || null, 30_000, 20)
    expect(room.world.pro.talks.at(-1)!.overAt! - opened).toBeLessThan(24_000)
  }, 120_000)

  it('answers the very same where the model gives it to Chief', async () => {
    failure()
    room.world.relay.whom = () => 0.98
    await talks()
    for (const words of ANYBODYS) {
      expect((await say(words)).text, words).toContain('Nothing of yours waits for that.')
      await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    }
  }, 120_000)

  // Others were heard here by now, and nobody tells whose words are whose: in the middle of a talk they get an answer all the same, as silence says
  // that Chief is gone (docs/chief.md). Nothing is sent on it.
  it.each([['answers with an error', { status: 500 }], ['is not there', undefined]] as const)('with others about and the model that %s it answers whoever touches it, goes on with the talk or calls it, and sends nothing', async (_, is) => {
    failure()
    room.world.relay.whom = () => 0.02
    await talks()
    for (const words of ANYBODYS.slice(1)) {
      expect((await say(words)).text, words).toBe('')
      await until('it to listen', () => room.world.pro.isListening || room.world.pro.talk === null || null, 10_000, 20)
    }
    room.world.relay.whom = is && (() => is)
    const given = room.world.allGiven(room.site).length
    room.world.pro.hangUp()
    await sleep(700)
    room.world.pro.touch()
    const { text, ms } = await say(ANYBODYS[0]!)
    expect(text, 'the first words after a touch').toContain('Nothing of yours waits for that.')
    expect(ms, 'waited for one word').toBeLessThan(8_000)
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    expect((await say(ANYBODYS[0]!)).text, 'in the middle of a talk').toContain('Nothing of yours waits for that.')
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    expect((await say('Chief, how many orders came in?')).text, 'called by its name').toContain('Four came in this morning.')
    expect(room.world.allGiven(room.site)).toHaveLength(given)
  }, 120_000)

  // They speak both, and to Chief too. In the middle of an English talk it may be a call beside the Pro: that is for the model to say.
  it.each([['the model gives it to Chief', 0.95, true], ['the model gives it to the room', 0.02, false]] as const)('hears a question in the other language they speak where %s', async (_, is, isHeard) => {
    failure()
    await talks()
    story.hears.push({ when: /hợp đồng/i, answer: ['Chưa ai nói gì về việc đó.'] })
    room.world.relay.whom = () => is
    const { text } = await say('Khi nào thì hợp đồng thuê nhà hết hạn?')
    if (isHeard) expect(text).toMatch(/chưa|không/i)
    else expect(text).toBe('')
  }, 120_000)

  // "Delete the banner?" A colleague at the desk asked "Lunch?", they said "Yes.", and the banner was gone.
  it.each([
    ['Yes.', 'Are we going for lunch now, or what?', false], ['Yes, print it.', 'Do you want some coffee with that cake?', true], ['Yes.', 'The coffee here is too hot today.', false],
  ] as const)('a bare yes behind somebody else\'s words sends nothing and goes with the name, and one that says what it is to goes at once: “%s” after “%s”', async (words, theirs, isPlain) => {
    failure()
    await brought()
    await hears()
    // The first words after a tap are theirs who tapped.
    story.hears.push({ when: /cost/i, answer: ['Forty a month.'] })
    room.world.relay.whom = (heard) => heard === theirs ? 0.02 : 0.98
    expect((await say('What does it cost?')).text).toContain('Forty')
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    expect((await say(theirs)).text, 'said to the room').toBe('')
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    const before = room.world.allGiven(room.site).length, { text } = await say(words)
    if (!isPlain) {
      await sleep(1_500)
      expect(room.world.allGiven(room.site).slice(before), `sent; heard “${text}”`).toEqual([])
      expect(text, 'asked for the name').toMatch(/To confirm, say “yes, site\.”$/)
      expect(await named(text)).toMatch(SAYS_SENT)
    } else expect(text).toMatch(SAYS_SENT)
    await room.world.pro.light(0)
    expect(room.world.allGiven(room.site).slice(before)).toEqual([expect.stringContaining('Yes, print it')])
  }, 120_000)

  it('never silences a yes to "Got a minute?", what waits by its name, an order by a name, or "Chief", whatever the model says of it', async () => {
    failure()
    room.world.relay.whom = () => 0.01
    await sleep(1_000)
    // The talk before was tapped shut, and after that Chief begins nothing for ten minutes. This one ends by itself.
    await talks()
    await until('the talk to be over', () => room.world.pro.talk === null || null, 40_000, 20)
    expect(room.world.pro.talks.at(-1)!.over).toBe('silence')
    const since = room.world.pro.heard.length
    await brought()
    // Chief begins by itself, a minute after the last talk, in a pause of theirs.
    expect((await room.world.pro.says(since, 150_000, 'Chief to begin')).text).toMatch(/minute|time\?|quick/i)
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    expect((await say('Yes.')).text).toMatch(/print it today\?/i)
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    // Others were about in this room: it is said back once.
    if (!SAYS_SENT.test((await say('Yes, print it.')).text)) expect((await say('Yes.')).text).toMatch(SAYS_SENT)
    await room.world.pro.light(0)
    // Right after that.
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    const given = room.world.allGiven(room.site).length
    expect((await say('Tell Site to use the short title.')).text).toMatch(SAYS_SENT)
    expect(room.world.allGiven(room.site).length).toBeGreaterThan(given)
    await until('it to listen', () => room.world.pro.isListening || null, 15_000, 20)
    story.hears.push({ when: /weather|chief/i, answer: ['Right here.'] })
    expect((await say('Chief, are you still there?')).text).not.toBe('')
  }, 360_000)
})
