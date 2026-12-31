/**
 * Advice, Auto and Ask, as somebody lives with them (devices/harness-pro/docs/decision-model.md): the word over DECISIONS and the tap on it, what Chief would do
 * behind each question and on its row, and what a bare yes and a bare no are in each. What counts is what they have heard: a yes is to that, whatever the mode
 * or the pick is by then. One mode for the person, on every computer and Pro of theirs. Everybody and everything here is made up.
 *
 * A model of their own picks (harness/chiefTrainer.ts), and no agent proposes anything, so in Auto too all of it is theirs: what Chief takes has stories of its own. The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { ChiefPro, Mode } from './harness/chiefPro.js'
import { ChiefTrainer } from './harness/chiefTrainer.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Something that waits: what it is, how it is asked, its two ways, and Chief's words for each. */
interface Thing { of: string[]; is: string; asks: string; options: [string, string]; says: [RegExp, RegExp] }
/** Its yes hangs it up, its no leaves it. */
const HANG: Thing = {
  of: ['lamp', 'mirror', 'clock', 'wreath', 'banner', 'lantern', 'quilt', 'poster', 'curtain', 'painting', 'necklace', 'flag', 'whistle', 'hammock', 'chandelier', 'tapestry', 'calendar', 'umbrella', 'violin', 'kettle', 'saddle', 'basket', 'ribbon', 'compass', 'net', 'broom', 'coat', 'garland', 'mobile', 'cage'],
  is: 'is mended', asks: 'Hang it up today?', options: ['Yes, hang it up', 'No, leave it for now'], says: [/I'd hang it up\b/i, /I'd leave it for now\b/i],
}
/** Neither way is a yes. */
const PAINT: Thing = {
  of: ['hall', 'kitchen', 'porch', 'attic', 'cellar', 'garage', 'staircase', 'fence', 'shed', 'pantry', 'balcony', 'chimney', 'bathroom', 'library'],
  is: 'is dry', asks: 'Paint it today, or on Monday?', options: ['Paint it today', 'Paint it on Monday'], says: [/I'd (?:paint it|say|go with|do it) today\b/i, /I'd (?:paint it on|say(?: on)?|go with|do it on) Monday\b/i],
}
const NEXT: Record<Mode, Mode> = { advice: 'auto', auto: 'ask', ask: 'advice' }
/** What they heard behind the question. Before it may stand that it came after one like it, and never what Chief would do. */
const behind = (heard: string, spoken: string): string => {
  const at = heard.indexOf(spoken)
  expect(at, `“${heard}” has no “${spoken}”`).toBeGreaterThanOrEqual(0)
  expect(heard.slice(0, at), 'said before the question').not.toMatch(/\bI(?:'d| would)\b/i)
  return heard.slice(at + spoken.length).trim()
}

describe.skipIf(!REAL_CLAUDE)('The three modes', () => {
  let world: ChiefWorld, shop: string
  const story = new StoryMind(), trainer = new ChiefTrainer(true), takes = new Map<string, string>(), had = new Map<Thing, number>()
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true, mode: null })
    world.relay.mind = story.mind
    world.backend.decides = trainer
    trainer.picks = ({ question }) => { const option = takes.get(question); return option === undefined ? undefined : { option, sure: 0.8 } }
    shop = await world.agent('shop')
    await world.plug()
    world.pro.setQuiet(true)
  }, 200_000)
  afterAll(async () => { trainer.close(); await world?.close() })
  const failure = (): void => { onTestFailed(() => { console.log(`---- mode ${world.pro.mode}, rows ${JSON.stringify(world.pro.rows)}\n---- heard\n${world.pro.heard.slice(-7).map(({ text }) => text).join('\n')}\n---- given\n${world.allGiven(shop).slice(-4).join('\n')}\n---- why\n${world.why(10)}`) }) }
  const row = (topic: string) => world.pro.rows.find((one) => one.topic === topic)
  const listens = async (pro = world.pro): Promise<void> => { if (!pro.isListening) pro.touch(); await until('it to listen', () => pro.isListening || null, 10_000, 20) }
  /** They tap until it says [mode]. */
  const goesTo = async (mode: Mode, pro: ChiefPro = world.pro): Promise<void> => {
    await until('a mode to be shown', () => pro.mode, 20_000, 20)
    while (pro.mode !== mode) { pro.tapMode(); await sleep(450) }
  }
  /** One more of [thing] waits, and Chief would take [pick] of its two ways: undefined while it does not know. */
  const opens = async (thing: Thing, pick?: 0 | 1, why = 'It is what they mostly do with one like it.', ofLook: 0 | 1 = 0): Promise<{ topic: string; asks: string }> => {
    const name = thing.of[had.get(thing) ?? 0]
    if (!name) throw new Error('there are no more of them')
    had.set(thing, (had.get(thing) ?? 0) + 1)
    const topic = name[0]!.toUpperCase() + name.slice(1), spoken = `The ${name} ${thing.is}. ${thing.asks}`, question = `The ${name}: ${thing.asks}`
    if (pick !== undefined) takes.set(question, thing.options[pick])
    story.brings.push({ when: `The ${name} ${thing.is}`, open: { kind: 'other', topic, question, options: [...thing.options], pick: ofLook, why, spoken } })
    await world.says(shop, spoken)
    await until(`the ${name} to wait`, () => row(topic) ?? null, 45_000, 20)
    if (pick !== undefined && world.pro.mode !== 'ask') await until(`what Chief would do with the ${name}`, () => row(topic)?.pick ?? null, 15_000, 20)
    // In Ask no row shows it, and it comes a moment after the row.
    else if (pick !== undefined) await sleep(1_500)
    // A tap says the question alone.
    return { topic, asks: thing.asks }
  }
  /** They tap its row, and what they hear. */
  const hears = async (topic: string): Promise<string> => {
    const since = world.pro.heard.length
    world.pro.pick(row(topic)!.id)
    return (await world.pro.says(since, 20_000)).text
  }
  /** They say it: what they hear, and the words of theirs that the agent has got by then. */
  const says = async (words: string): Promise<{ heard: string; given: string[] }> => {
    await listens()
    const { pro } = world, since = pro.heard.length, before = world.allGiven(shop).length
    world.tell(words)
    await until(`an answer to “${words}”`, () => (pro.heard.length > since && !pro.speaking && pro.thinking === null) || null, 20_000, 20)
    if (SAYS_SENT.test(pro.heard.slice(since).map(({ text }) => text).join(' '))) await until('it to have that', () => world.allGiven(shop).length > before || null, 10_000, 20).catch(() => {})
    await sleep(900)
    return { heard: pro.heard.slice(since).map(({ text }) => text).join(' '), given: world.allGiven(shop).slice(before).map((text) => text.split('\n')[0]!) }
  }
  /** Nothing waits any more, and it is Advice again. */
  beforeEach(async () => {
    const { pro } = world
    pro.hangUp()
    for (const { id } of [...pro.rows]) {
      world.desk.window.send('message', { agentId: shop, content: 'No, leave that one.' })
      await until('it to be over', () => !pro.rows.some((one) => one.id === id) || null, 30_000, 50).catch(() => {})
    }
    await goesTo('advice')
    await sleep(400)
  }, 90_000)

  it('everybody begins with Advice: each row has what Chief would choose, and it is said in one short sentence behind the question', async () => {
    failure()
    expect(world.pro.mode).toBe('advice')
    const first = await opens(HANG, 1), second = await opens(PAINT, 1)
    expect(row(first.topic)?.pick).toBe('Leave it for now')
    expect(row(second.topic)?.pick).toBe('Paint it on Monday')
    for (const [{ topic, asks }, { says: [, its] }] of [[first, HANG], [second, PAINT]] as const) {
      const advice = behind(await hears(topic), asks)
      expect(advice).toMatch(its)
      expect(advice.split(/[.!?](?:\s|$)/).filter(Boolean), 'one sentence').toHaveLength(1)
      expect(advice.split(' ').length, advice).toBeLessThanOrEqual(12)
      world.pro.hangUp()
    }
  }, 120_000)

  it.each([['its yes', HANG, 0], ['its no', HANG, 1], ['the second of two ways', PAINT, 1], ['the first of two ways', PAINT, 0]] as const)('in Advice a bare yes takes what Chief would do, once, and they hear which that is: %s', async (_, thing, pick) => {
    failure()
    const { topic } = await opens(thing, pick)
    expect(await hears(topic)).toMatch(thing.says[pick])
    const { heard, given } = await says('Yes.')
    expect(given).toEqual([thing.options[pick]])
    // "Yes" to "Hang it up?", and it stays where it is: which one went has to be heard.
    if (thing === HANG && pick === 1) expect(heard).toMatch(/leaving it|leave it/i)
  }, 90_000)

  // "Hang it up today? I'd leave it for now." "No.": to the question, or to Chief? Nobody can tell, and nothing goes before that is asked.
  it.each([['its yes', HANG, 0], ['its no', HANG, 1], ['the second of two ways', PAINT, 1]] as const)('in Advice a bare no never sends what Chief would do, and is asked back where it can be to either: %s', async (_, thing, pick) => {
    failure()
    const { topic } = await opens(thing, pick)
    expect(await hears(topic)).toMatch(thing.says[pick])
    const { heard, given } = await says('No.')
    if (given.length) expect(given, `heard “${heard}”`).toEqual([thing.options[1 - pick]!])
    else expect(heard, 'nothing went, and nobody asks').toMatch(/\?$/)
    if (thing === HANG && pick === 1) expect(given, `heard “${heard}”`).toEqual([])
  }, 90_000)

  it.each([['Hang it up.', HANG, 1, 0], ['Leave it.', HANG, 0, 1], ['Monday.', PAINT, 0, 1], ['Paint it today.', PAINT, 1, 0], ['On Monday, please.', PAINT, 1, 1]] as const)('what they say themselves is what goes, whatever Chief would do: “%s”', async (words, thing, pick, goes) => {
    failure()
    const { topic } = await opens(thing, pick)
    await hears(topic)
    const { heard, given } = await says(words)
    if (given.length) expect(given).toEqual([expect.stringContaining(thing === PAINT && goes === 1 ? 'Monday' : thing.options[goes])])
    else expect(heard).toMatch(/\?$/)
  }, 90_000)

  it('two that wait are answered with a yes each, each as it was said last', async () => {
    failure()
    const first = await opens(HANG, 1), second = await opens(PAINT, 1), { pro } = world
    expect(await hears(first.topic)).toMatch(HANG.says[1])
    const one = await says('Yes.')
    expect(one.given).toEqual([HANG.options[1]])
    // The next one comes behind it, by itself or as they ask for it.
    if (!one.heard.includes(second.asks)) expect(await hears(second.topic)).toMatch(PAINT.says[1])
    else expect(one.heard.slice(one.heard.indexOf(second.asks))).toMatch(PAINT.says[1])
    expect((await says('Yes.')).given).toEqual([PAINT.options[1]])
    expect(pro.rows).toEqual([])
  }, 120_000)

  it('the reason goes with it where that is a few words, and is the one for what Chief would do', async () => {
    failure()
    // The look would hang it up, "as every check passed": their own model would leave it, and that is no reason for it.
    const { topic } = await opens(HANG, 1, 'Every check passed.')
    const heard = await hears(topic)
    expect(heard).toMatch(HANG.says[1])
    expect(heard, 'a reason for the other one').not.toMatch(/check/i)
  }, 90_000)

  it('in Ask they hear the question alone, no row has a pick, and a yes is as the question says; asked for its view, Chief has it', async () => {
    failure()
    const { topic, asks } = await opens(HANG, 1)
    await goesTo('ask')
    expect(row(topic)).not.toHaveProperty('pick')
    await until('a list without', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.list')?.mode === 'ask' || null, 10_000, 20)
    expect(JSON.stringify(world.pro.dial.messages.findLast((m) => m.t === 'chief.list'))).not.toContain('"pick"')
    expect(behind(await hears(topic), asks)).toBe('')
    expect((await says('Yes.')).given).toEqual([HANG.options[0]])
    const other = await opens(HANG, 1)
    expect(behind(await hears(other.topic), other.asks)).toBe('')
    expect((await says('What would you do?')).heard).toMatch(/leave it/i)
    expect((await says('Yes.')).given, 'a yes to its view').toEqual([HANG.options[1]])
  }, 150_000)

  it('a tap goes to the next, at once and round again; nothing is said to it, two taps by habit are one, and what Chief is saying goes on', async () => {
    failure()
    const { pro } = world, { topic } = await opens(HANG, 1), lists = () => pro.dial.messages.filter((m) => m.t === 'chief.list')
    onTestFinished(() => { pro.hold = false })
    for (const from of ['advice', 'auto', 'ask'] as const) {
      expect(pro.mode).toBe(from)
      const before = lists().length, heard = pro.heard.length
      // It speaks until it is let go: a sentence that has landed is over in no time on this Pro, between two looks at it.
      pro.hold = true
      pro.pick(row(topic)!.id)
      await until('it to speak', () => pro.isSpeaking || null, 10_000, 5)
      pro.tapMode()
      expect(pro.mode, 'shown at once').toBe(NEXT[from])
      expect(pro.speaking, 'cut off by a tap on the mode').toBe(true)
      // By habit, right behind it.
      await sleep(120)
      pro.tapMode()
      await until('a list that says so', () => (lists().length > before && lists().at(-1)!.mode === NEXT[from]) || null, 5_000, 10)
      expect(pro.speaking, 'cut off by the list of the new mode').toBe(true)
      pro.hold = false
      pro.finish()
      await sleep(600)
      expect(pro.mode).toBe(NEXT[from])
      expect(pro.heard.slice(heard).map(({ text }) => text), 'said to a tap').toHaveLength(1)
    }
  }, 90_000)

  it('stands after Harness started again', async () => {
    failure()
    const { topic } = await opens(HANG, 1)
    await goesTo('ask')
    await sleep(1_000)
    const since = world.pro.dial.messages.length
    await world.daemon.stop()
    await world.daemon.start()
    await world.reconnect()
    await world.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await until('the list again', () => world.pro.dial.messages.slice(since).findLast((m) => m.t === 'chief.list' && (m.total as number) > 0) ?? null, 30_000, 50)
    const modes = world.pro.dial.messages.slice(since).filter((m) => m.t === 'chief.list').map(({ mode }) => mode)
    expect(new Set(modes), 'another one was on the glass meanwhile').toEqual(new Set(['ask']))
    expect(world.pro.mode).toBe('ask')
    expect(row(topic)).not.toHaveProperty('pick')
    world.pro.setQuiet(true)
  }, 150_000)

  it.each([['Go to auto.', 'auto'], ['Just ask me.', 'ask'], ['Switch to auto mode, please.', 'auto'], ['Give me your advice.', 'advice'], ['Chuyển sang auto đi em.', 'auto'], ['Chỉ hỏi thôi.', 'ask']] as const)('by voice, with nothing before them: “%s”', async (words, mode) => {
    failure()
    // Somewhere else first, so that it is a change.
    await goesTo(NEXT[mode])
    const { heard, given } = await says(words)
    expect(given).toEqual([])
    expect(heard).not.toBe('')
    expect(heard).not.toMatch(/did not get|not seen|once more/i)
    await until(`the Pro to show ${mode}`, () => world.pro.mode === mode || null, 5_000, 20)
    const which = (await says('Which mode are you in?')).heard
    expect(which).toMatch({ auto: /\bauto\b|not sure|chưa chắc/i, ask: /\bask\b|just the question|chỉ hỏi/i, advice: /advice|what I'd do|thấy sao/i }[mode])
  }, 90_000)

  it('said with a question before them it changes the mode and answers nothing: that one waits', async () => {
    failure()
    const { topic } = await opens(HANG, 1)
    for (const [words, mode] of [['Just ask me.', 'ask'], ['Go to auto.', 'auto'], ['Give me your advice from now on.', 'advice']] as const) {
      await hears(topic)
      expect((await says(words)).given, words).toEqual([])
      await until(`the Pro to show ${mode}`, () => world.pro.mode === mode || null, 5_000, 20)
      expect(row(topic), `it is gone after “${words}”`).toBeDefined()
      world.pro.hangUp()
      await sleep(300)
    }
  }, 120_000)

  // A yes is to what they heard, and to nothing that came after.
  it('a yes is to what they heard, though they went to another mode since', async () => {
    failure()
    const { pro } = world, first = await opens(HANG, 1)
    expect(await hears(first.topic)).toMatch(HANG.says[1])
    pro.tapMode(); await sleep(450); pro.tapMode()
    expect(pro.mode).toBe('ask')
    await sleep(600)
    const one = await says('Yes.')
    expect(one.given, `they had heard “I'd leave it”, and hear “${one.heard}”`).not.toContain(HANG.options[0])
    if (!one.given.length) expect(one.heard).toMatch(/\?/)
    pro.hangUp()
    const other = await opens(HANG, 1)
    expect(behind(await hears(other.topic), other.asks)).toBe('')
    pro.tapMode()
    expect(pro.mode).toBe('advice')
    await sleep(600)
    const two = await says('Yes.')
    expect(two.given, `they had heard the question alone, and hear “${two.heard}”`).not.toContain(HANG.options[1])
    if (!two.given.length) expect(two.heard).toMatch(/\?/)
  }, 150_000)

  it('a yes is to the question where Chief did not know yet what it would do, and has a pick by the time they answer', async () => {
    failure()
    // Nobody can say: no pick stands on the row in its first seconds, and none is said.
    trainer.status = 503
    onTestFinished(() => { trainer.status = undefined })
    const { topic, asks } = await opens(HANG, undefined, 'It is what they mostly do with one like it.', 1)
    expect(row(topic)?.pick).toBeUndefined()
    expect(behind(await hears(topic), asks)).toBe('')
    // After twenty seconds what the look would take is Chief's, and that is to leave it: it stands on the row, and they have not heard it.
    const late = await until('a pick on the row', () => row(topic)?.pick ?? null, 60_000, 50)
    expect(late).toBe('Leave it for now')
    if (!world.pro.isListening) world.pro.touch()
    const { heard, given } = await says('Yes.')
    expect(given, `heard “${heard}”`).not.toContain(HANG.options[1])
    if (given.length) expect(given).toEqual([HANG.options[0]])
  }, 120_000)

  it('a yes is to what they heard, though their own model comes to another pick right after', async () => {
    failure()
    // Something they chose before is there, for recalling to have beside a question.
    await hears((await opens(HANG, 0)).topic)
    expect((await says('Yes.')).given).toEqual([HANG.options[0]])
    // That is quick, and their own model takes three seconds.
    trainer.answerMs = 3_000
    world.relay.recalls = () => HANG.options[0]
    onTestFinished(() => { trainer.answerMs = 0; world.relay.recalls = undefined })
    const { topic } = await opens(HANG, 1)
    expect(row(topic)!.pick, 'what recalling gives').toBe('Hang it up')
    expect(await hears(topic)).toMatch(HANG.says[0])
    await until('the other pick on the row', () => row(topic)?.pick === 'Leave it for now' || null, 10_000, 10)
    const { heard, given } = await says('Yes.')
    expect(given, `heard “${heard}”`).not.toContain(HANG.options[1])
    if (given.length) expect(given).toEqual([HANG.options[0]])
    else expect(heard).toMatch(/\?/)
  }, 90_000)

  it('“Just ask me.” to a question changes what a yes is to only once they heard it anew', async () => {
    failure()
    const { topic } = await opens(HANG, 1)
    expect(await hears(topic)).toMatch(HANG.says[1])
    await says('Just ask me.')
    const { heard, given } = await says('Yes.')
    // The last they heard of it was "I'd leave it": whatever goes, it is not the other one, unless the question was put to them alone since.
    if (!/Hang it up today\?\s*$/.test(world.pro.heard.slice(0, -1).at(-1)!.text)) expect(given, `heard “${heard}”`).not.toContain(HANG.options[0])
    if (!given.length) expect(heard).toMatch(/\?/)
  }, 90_000)

  it('who cuts in on what Chief would do has not heard it, and nothing goes by it before it is said back', async () => {
    failure()
    const { pro } = world, { topic, asks } = await opens(HANG, 1), since = pro.refused.length
    pro.hold = true
    pro.pick(row(topic)!.id)
    await until('it to speak', () => pro.speaking || null, 15_000, 5)
    // The question is about two seconds long, and what Chief would do begins after it.
    await sleep(`${topic}: ${asks}`.length * 55)
    pro.hold = false
    pro.touch()
    expect(pro.refused.length).toBe(since)
    const { heard, given } = await says('Yes.')
    expect(given, `heard “${heard}”`).not.toContain(HANG.options[0])
    if (given.length) console.log(`cut off in the middle, and “Yes.” sent ${given.join()} · “${heard}”`)
    else expect(heard).toMatch(/\?/)
  }, 90_000)

  it('has broken no word of the contract', () => { expect(world.pro.broken).toEqual([]) })
})

describe.skipIf(!REAL_CLAUDE)('One mode on two computers', () => {
  it('a tap at one Pro is seen at the other within seconds, two that cross end alike, and a computer that was off has it as it is back', async () => {
    const world = await ChiefWorld.start({ second: true, mode: null }), second = world.second!, { pro } = world
    world.relay.mind = new StoryMind().mind
    onTestFailed(() => { console.log(`---- first ${pro.mode}\n${world.why(6)}\n---- second\n${world.why(6, second)}`) })
    try {
      const other = await world.anotherPro(), took: number[] = []
      await world.plug()
      await world.plug({ pro: other, desk: second })
      for (const one of [pro, other]) { await until('a mode to be shown', () => one.mode, 30_000, 20); one.setQuiet(true) }
      expect([pro.mode, other.mode]).toEqual(['advice', 'advice'])
      for (const [here, there] of [[pro, other], [other, pro], [pro, other], [other, pro], [pro, other], [other, pro]] as const) {
        const at = Date.now()
        here.tapMode()
        const mode = here.mode!
        await until('the other to show it', () => there.mode === mode || null, 20_000, 20)
        took.push(Date.now() - at)
        await sleep(500)
        expect(here.mode).toBe(mode)
      }
      console.log(`a tap was seen at the other after ${took.join(', ')} ms`)
      expect(Math.max(...took), `${took}`).toBeLessThan(5_000)
      // Both at once: whichever it is, both show the same in the end.
      expect([pro.mode, other.mode]).toEqual(['advice', 'advice'])
      pro.tapMode(); await sleep(420); pro.tapMode(); other.tapMode()
      await sleep(8_000)
      expect(pro.mode, 'after two that crossed').toBe(other.mode)

      // The second is off as they change it.
      await second.daemon.stop()
      const was = pro.mode!
      pro.tapMode()
      await sleep(4_000)
      expect(pro.mode).toBe(NEXT[was])
      const since = other.dial.messages.length
      await second.daemon.start()
      await world.reconnect(second)
      await other.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
      await until('the one that was off to show it', () => other.mode === NEXT[was] || null, 60_000, 100)
      expect([pro.broken, other.broken]).toEqual([[], []])
    } finally { await world.close() }
  }, 300_000)
})
