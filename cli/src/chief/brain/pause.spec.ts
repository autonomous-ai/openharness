/** They pause, and whether they are through is read from what they said: the devices hold the microphone open by that (cable/chiefPro.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { HeardThere } from './line/whose.js'
import { openPause, type Paused } from './pause.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk
/** What was asked, and how each is answered: when the spec says so. */
let asked: Array<Paused & { signal: AbortSignal; is: (through: number | undefined, telling?: number, small?: number) => void; fails: () => void }>
/** How often it was asked whether that is small talk. */
let smalls: number
let isOut: boolean, answers: number
/** What the model says. */
let reply: string
/** What the reader of orders makes of their words, and the reader of answers: nobody can say, unless a story has it. */
let isOrder: boolean | undefined, takes: 0 | 1 | 'own' | 'later' | 'else' | undefined
/** By so much the clock of the talk is ahead. */
let later: number
/** Who an aside is taken for, and what was asked of each. */
let odds: number | undefined, asides: HeardThere[]
/** What the model was given each time. */
let heard: string[]
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  reader.add('Site')
  asked = []
  smalls = 0
  asides = []
  odds = undefined
  isOut = false
  isOrder = takes = undefined
  answers = later = 0
  reply = 'It is live.'
  heard = []
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, isOut: () => isOut, now: () => Date.now() + later,
    session: { ask: async (text) => { answers++; heard.push(text); return { text: `<say>${reply}</say>`, tokens: 1, run: { out: `<say>${reply}</say>`, ms: 1 } } }, close: async () => {} },
    aside: async (one) => { asides.push(one); return odds },
    orders: async () => isOrder,
    reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.9 : 0)), ways: { own: 0, later: 0, over: 0, else: 0, ...(typeof takes === 'string' && { [takes]: 0.9 }) } }),
    through: ({ said, silentMs, talk: before }, signal) => new Promise((is, failed) => { asked.push({ said, silentMs, talk: before, signal, is: (through, telling = 0, small) => is(through === undefined ? undefined : { through, telling, ...(small !== undefined && { small: async () => { smalls++; return small } }) }), fails: () => failed(new Error('no answer')) }) }),
  })
})
afterEach(async () => { vi.useRealTimers(); await talk.close(); decisions.stop() })
const beta = (agent = 'site', topic?: string): Decision => decisions.add({
  ...(topic !== undefined && { topic }),
  kind: 'design', agent, message: 1, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: ['All 31 checks pass.'], spoken: 'The beta is ready. Open it tonight?', pick: 1, why: 'x', yes: 0, no: 1,
})

it('what they had said is read once, with what was said before it, and told for that pause', async () => {
  talk.line({ touch: 'next', decision: beta().id })
  const { text } = await devices.says()
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  await settle()
  expect(asked).toMatchObject([{ said: 'Tell Site to', talk: { before: { text } } }])
  expect(asked[0]!.talk.before!.ago).toBeLessThan(5_000)
  expect(devices.read).toEqual([])
  asked[0]!.is(0.04)
  await settle()
  expect(devices.read).toEqual([['v1', 0.04]])
})

it.each([undefined, 'Summer beta'])('and what waits for their answer, once Chief has said something else than that question (its topic: %s)', async (topic) => {
  const d = beta(reader.add('Shop').id, topic)
  talk.line({ touch: 'next', decision: d.id })
  await devices.says()
  talk.line({ perhaps: { id: 'v1', text: 'The first one.' } })
  expect(asked.at(-1)!.talk.open).toBeUndefined()
  reply = 'It has all of its checks.'
  const from = devices.clips.length
  talk.line({ heard: { id: 'v2', text: 'Why is it ready?' } })
  await devices.until(() => devices.clips.length > from)
  talk.line({ perhaps: { id: 'v3', text: 'The other one.' } })
  expect(asked.at(-1)!.talk.open).toEqual({ question: d.spoken, options: d.options })
})

it('the talk so far goes with it, the words that were answered and what answered them', async () => {
  talk.line({ heard: { id: 'v1', text: 'How is Site?' } })
  await devices.says()
  talk.line({ perhaps: { id: 'v2', text: 'And when was that?' } })
  expect(asked.at(-1)!.talk.past).toMatchObject([{ heard: 'How is Site?', said: 'It is live.' }])
})

it('the same words at another pause are not read again: what is known of them holds there too', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to' } })
  asked[0]!.is(0.04)
  await settle()
  talk.line({ perhaps: { id: 'v3', text: 'Tell Site to' } })
  await settle()
  expect(asked).toHaveLength(1)
  expect(devices.read).toEqual([['v2', 0.04], ['v3', 0.04]])
})

it.each<[string, () => void]>([
  ['they go on', () => talk.line({ speaking: true })], ['more of it is there', () => talk.line({ perhaps: { id: 'v2', text: 'Tell Site to stop' } })],
  ['it was all', () => talk.line({ heard: { id: 'v1', text: 'Tell Site to' } })], ['the talk is over', () => talk.line({ over: 'silence' })], ['Chief ends', () => { void talk.close() }],
])('nothing is told of it once %s, and whoever reads it stops', async (_, goesOn) => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  goesOn()
  expect(asked[0]!.signal.aborted).toBe(true)
  asked[0]!.is(0.04)
  await settle()
  expect(devices.read).toEqual([])
})

it('the same words in the next recording are another pause of theirs: there they may be all of it', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ heard: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to' } })
  expect(asked).toHaveLength(2)
})

it('with no idea, or no answer, nobody is told anything, and with a model that is out nobody is asked', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  asked[0]!.is(undefined)
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to stop' } })
  asked[1]!.fails()
  await settle()
  isOut = true
  talk.line({ perhaps: { id: 'v3', text: 'Tell Site to stop now' } })
  await settle()
  expect([asked.length, devices.read]).toEqual([2, []])
})

it('it holds nothing up: what they may have asked is thought about at the same time', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'How is Site doing with the menu?' } })
  await settle()
  expect([asked.length, answers]).toEqual([1, 1])
  talk.line({ heard: { id: 'v1', text: 'How is Site doing with the menu?' } })
  expect(await devices.says()).toMatchObject({ text: 'It is live.' })
})

/** What they have said is over, by the devices' word, and nobody has made anything of it yet but this reading. */
describe('what is over in the middle of a sentence', () => {
  const says = async (text: string, chance: number | undefined): Promise<void> => {
    const id = `w${asked.length}`
    talk.line({ perhaps: { id, text } })
    asked.at(-1)!.is(chance)
    await settle()
    talk.line({ heard: { id, text } })
    await settle()
  }
  // Lists of words that no sentence ends with had these, and nothing was answered to them.
  it.each(['Tell Site to bring the one we came in on.', 'bảo Site đếm bốn con', 'nhờ Site mang ba cái', 'nhắc Site khoá cửa trước khi về', 'the one that it is for'])('"%s" is whole where it reads so: it is answered', async (words) => {
    await says(words, 0.96)
    expect([answers > 0, devices.ends]).toEqual([true, 0])
  })
  it('one that reads as half is not, and what they say next is the rest of it', async () => {
    await says('Tell Site the red', 0.03)
    expect(devices.clips).toMatchObject([{ text: 'Tell Site the red… what?' }])
    await says('one stays on the left', 0.97)
    // The reading had all of it.
    expect(asked.at(-1)!.said).toBe('Tell Site the red one stays on the left')
    expect(heard.join('\n')).toContain('Tell Site the red one stays on the left')
  })
  it.each([['Tell Site the red', 'Tell Site the red… what?'], ['bảo Site là', 'Bảo Site là… gì?'], ['Okay. Site should first', 'Site should first… what?', true]] as Array<[string, string, true?]>)('they are asked for the rest: "%s"', async (words, question, is) => {
    isOrder = is
    await says(words, 0.03)
    expect([devices.clips.map(({ text }) => text), devices.sends]).toEqual([[question], []])
  })
  // "cho Docs", to "Which one?", was met with "Cho Docs… what?".
  it.each(['cho Site', 'Site', 'to Site'])('a name to "Which one?" is all of it: "%s"', async (words) => {
    reply = 'Which one should it be?'
    await says('Tell one of them to sweep the yard.', 0.97)
    const before = answers
    reply = 'It is live.'
    await says(words, 0.03)
    expect(answers).toBeGreaterThan(before)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('…')
  })
  it('and with nothing asked, or with more begun behind it, it is half as before', async () => {
    await says('Site', 0.03)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('It is live.')
    reply = 'Which one should it be?'
    await says('Tell one of them to sweep the yard.', 0.97)
    await says('Tell Site the red', 0.03)
    expect(devices.clips.at(-1)!.text).toBe('Tell Site the red… what?')
  })
  // "Ask them… what?", and they had just said what (2026-12-31).
  it('"Ask them." is whole behind what they have just asked, and half where they asked nothing', async () => {
    isOrder = true
    await says('Ask them.', 0.03)
    expect(devices.clips.at(-1)!.text).toBe('Ask them… what?')
    reply = 'Nobody has said.'; isOrder = undefined
    await says('What about a gold edge?', 0.97)
    isOrder = true; const from = devices.clips.length
    await says('Ask them.', 0.03)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toContain('what?')
  })
  it('a yes to that is to nothing', async () => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    takes = 'own'
    await says('Only for the ones who', 0.03)
    expect(devices.clips.at(-1)!.text).toBe('Only for the ones who… what?')
    await says('Yes.', 0.97)
    expect(devices.sends).toEqual([])
  })
  // "Delete them?" "My boss has to say that." "My boss has to say that… what?" "Yes." and four more: nothing was said to any (2027-01-01).
  it.each(['Yes.', 'Yeah.', 'Có.'])('"%s" to that has the open question put again, and sends nothing', async (yes) => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    takes = 'own'
    await says('Only for the ones who', 0.03)
    takes = 'else'; const from = devices.clips.length
    await says(yes, 0.97)
    expect([devices.clips.slice(from).map(({ text }) => text), devices.sends]).toEqual([[expect.stringMatching(/tonight\?$/)], []])
  })
  it.each(['My boss has to say that.', 'The boss said that.', 'I would like that.', 'My sister should see this.', 'Only Kim can do it.'])('"%s" is whole, whatever the reader of pauses makes of it', async (words) => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    takes = 'own'; const from = devices.clips.length
    await says(words, 0.03)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).not.toContain('what?')
    expect(devices.read.at(-1)![1]).toBeGreaterThanOrEqual(0.5)
  })
  // Nothing comes behind it: the microphone stood open for 12 s (2027-01-01). "Hmm." and "Um." are the beginning of something.
  it.each([['Mm.', true], ['Mm', true], ['Mm,', false], ['Mm…', false], ['Mm...', false], ['Hmm.', false], ['Um.', false], ['Mm, tell the', false]])('"%s" alone is whole: %s', async (words, isWhole) => {
    await says(words, 0.03)
    expect(devices.read.at(-1)![1] >= 0.5).toBe(isWhole)
  })
  // "Tell Beacon to draft a slogan, no, wait, two." kept the microphone open for 12 s, was asked "… what?" and was not sent, 8 of 8 (2027-01-01).
  it.each(['Tell Site to draft a slogan, no, wait, two.', 'Tell Site to draft a slogan. No, wait. Two.', 'Tell Site to draft a slogan, actually, make it three.', 'Tell Site to add one picture, no, two', 'Tell Site to order 5 lamps, I mean 12.', 'Tell Site to plant ten trees, sorry, twenty five.', 'Tell Site to draft a slogan, no, um, two please.', 'Remind Site at three to draft a slogan, no, two.', 'Tell Site to draft the slogan, no, wait, two.', 'Bảo Site viết một câu, à không, hai.'])('"%s" is whole: the number is put right, and that was all', async (words) => {
    isOrder = true
    await says(words, 0.03)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('what?')
    expect(devices.read.at(-1)![1]).toBeGreaterThanOrEqual(0.5)
    expect(heard.join(' ')).toContain(words)
  })
  it.each(['Remind Site at three, no, four', 'Remind Site at three, no, at four.', 'Remind Site at three thirty, no, four', 'Tell Site to send it by 3 in the afternoon, no, 4', 'Tell Site to wait until two, sorry, three', 'Nhắc Site lúc ba giờ, à không, bốn', 'Tell Site to draft a slogan, no, wait.', 'Tell Site to draft two', 'Tell Site to add one, two', 'Tell Site to draft a slogan, no, wait, two…', 'Tell Site to draft a slogan, no, wait, two or', 'Tell Site that there is no one', 'Tell Site to wait two', 'Tell Site to add a button, wait two', 'Tell Site to make that one', 'Tell Site to add a banner, make that one', 'Tell Site there are actually two', 'Tell Site to make it three'])('"%s" is half as before', async (words) => {
    isOrder = true
    await says(words, 0.03)
    expect(devices.read.at(-1)![1]).toBe(0.03)
  })
  it.each(['My boss has to say that', 'I think that.', 'Only the one that.', 'The problem is that.', 'If you delete that.', 'When you get to it.', 'Because of that.', 'And after that.', 'I just found out that.', 'We wait so that.', 'Tell the cook that.'])('"%s" is half as before', async (words) => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    takes = 'own'
    await says(words, 0.03)
    expect([devices.clips.at(-1)!.text, devices.read.at(-1)![1]]).toEqual([expect.stringContaining('… what?'), 0.03])
  })
  // "Give me a moment" was met with "Give me a moment… what?", and so were six of ten who only thought aloud (2026-12-31).
  describe('who thinks aloud, or wants time, is left to think', () => {
    it.each([['Hmm, the beta, the beta, what did we have in there.', 'else'], ['Give me a moment.', 'later'], ['Hang on, I am still thinking.', 'later'], ['Màu cam à, cam thì, hôm trước mình thấy ở đâu rồi nhỉ.', 'else']] as const)('with a question before them: "%s"', async (words, way) => {
      const d = beta()
      talk.line({ touch: 'next', decision: d.id })
      await devices.says()
      isOrder = false
      takes = way
      const clips = devices.clips.length
      await says(words, 0.1)
      expect([devices.clips.length - clips, devices.ends, devices.sends]).toEqual([0, 1, []])
      // The question stands, and their answer is to it.
      takes = 0
      await says('Yes, open it.', 0.97)
      await vi.waitFor(() => { expect(devices.sends).toMatchObject([{ agentId: 'site', text: expect.stringMatching(/^Yes, open it/) }]) })
    })
    it.each(['else', 'later', undefined] as const)('and says nothing more: the question waits, and an hour later Chief begins with it again, as after a mere silence (%s)', async (way) => {
      vi.useFakeTimers()
      const site = reader.agents()[0]!, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
      const hears = async (id: string, text: string, chance: number): Promise<void> => { talk.line({ perhaps: { id, text } }); await pass(50); asked.at(-1)!.is(chance); await pass(50); talk.line({ heard: { id, text } }); await pass(50) }
      reader.write(site, 'agent', 'All 31 checks pass. Shall I open the beta tonight?')
      decisions.follow(() => talk.changed())
      talk.line({ pro: true, quiet: false })
      talk.line({ locked: false })
      const d = beta(site.id)
      await pass(2 * 60_000)
      await hears('v1', 'Sure.', 0.97)
      expect(devices.clips.at(-1)).toMatchObject({ about: d.id, text: expect.stringMatching(/Open it tonight\?$/) })
      const { length } = devices.clips
      isOrder = false
      takes = way
      if (way) await hears('v2', 'Well I think the', 0.04)
      talk.line({ over: 'silence' })
      expect([devices.clips.length, devices.sends, decisions.open().map(({ id }) => id)]).toEqual([length, [], [d.id]])
      await pass(55 * 60_000)
      expect(devices.clips).toHaveLength(length)
      await pass(10 * 60_000)
      expect(devices.clips).toHaveLength(length + 1)
      expect(devices.clips.at(-1)).toMatchObject({ about: d.id, text: expect.stringContaining('again') })
    })
    // The reader of pauses had these for the half of a sentence, and they heard nothing (2026-12-31).
    it.each([['Let me look at them first.', 'later'], ['Let me look at them first.', 'else'], ['I need to see it first.', 'later'], ['Để anh coi đã.', 'later']] as const)('but who wants to look at it first gets a word: "%s"', async (words, way) => {
      const d = beta()
      talk.line({ touch: 'next', decision: d.id })
      await devices.says()
      isOrder = false
      takes = way
      const clips = devices.clips.length
      await says(words, 0.1)
      await vi.waitFor(() => { expect(devices.clips.length).toBeGreaterThan(clips) })
      expect(devices.sends).toEqual([])
    })
    // "And how?", to "21 GB of old build files so far.", met silence (2026-12-31).
    it.each(['And how?', 'How is the oven?', 'Rồi sao nữa?'])('nor is a whole question: "%s"', async (words) => {
      isOrder = false
      await says(words, 0.1)
      await vi.waitFor(() => { expect(devices.clips.length).toBeGreaterThan(0) })
    })
    // "Tell Almanac to write the morning texts." "And for the evening texts as well." met silence, and never went (2027-01-01).
    describe('behind an order that has just gone', () => {
      const order = async (): Promise<number> => {
        talk.line({ touch: 'next', decision: beta().id }); await devices.says()
        takes = 0; await says('Yes, open it.', 0.97)
        await vi.waitFor(() => { expect(devices.sends).toHaveLength(1) })
        isOrder = false; takes = undefined
        return answers
      }
      it.each(['And for the evening texts as well.', 'And the evening texts too.', 'Also the small ones.', 'The evening texts too.', 'Và cả buổi tối nữa.', 'Thêm buổi tối nữa.'])('what adds to it is answered: "%s"', async (words) => {
        const before = await order()
        await says(words, 0.1)
        expect(answers).toBeGreaterThan(before)
      })
      it.each(['And for the', 'And then, hmm, let me think.', 'And let me think.', 'And hang on.', 'So the thing with the kitchen is that'])('a half, or a thought, is still left to them: "%s"', async (words) => {
        await order(); const clips = devices.clips.length
        await says(words, 0.03)
        expect([devices.clips.length, devices.sends.length]).toEqual([clips, 1])
      })
    })
    it.each([['Keep it closed, right?', 'else'], ['How many tests are there?', 'else'], ['Let me look at them first.', 'later']] as const)('and what they say behind it is of its own: "%s"', async (words, way) => {
      talk.line({ touch: 'next', decision: beta().id })
      await devices.says()
      isOrder = false
      takes = way
      const clips = devices.clips.length
      await says(words, 0.1)
      await vi.waitFor(() => { expect(devices.clips.length).toBeGreaterThan(clips) })
      isOrder = undefined
      takes = 0
      await says('Yes, open it.', 0.97)
      await vi.waitFor(() => { expect(devices.sends).toMatchObject([{ agentId: 'site', text: expect.stringMatching(/^Yes, open it/) }]) })
    })
    it.each([['Hang on, what was it?', 'later'], ['What about the?', 'else']] as const)('but a wait, or a half with that mark, is left to them: "%s"', async (words, way) => {
      isOrder = false
      takes = way
      await says(words, 0.03)
      expect([devices.clips, devices.ends]).toEqual([[], 1])
    })
    it.each(['So the thing with the kitchen is that', 'Let me think.', 'Để coi, cái gì ta'])('with none: "%s"', async (words) => {
      isOrder = false
      await says(words, 0.03)
      expect([devices.clips, devices.ends]).toEqual([[], 1])
    })
    it('and what they find then belongs to what they had begun', async () => {
      isOrder = false
      await says('So the thing with Site is that', 0.03)
      await says('the menu is too long', 0.97)
      expect(heard.join('\n')).toContain('So the thing with Site is that the menu is too long')
    })
    it('but time they asked for is no part of their answer', async () => {
      talk.line({ touch: 'next', decision: beta().id })
      await devices.says()
      isOrder = false
      takes = 'later'
      await says('Give me a moment.', 0.1)
      takes = 'own'
      await says('Only for the team at first.', 0.97)
      expect(`${heard.join('\n')} ${JSON.stringify(devices.sends)}`).not.toContain('Give me a moment. Only')
    })
    it('an order they broke off is asked about there too', async () => {
      talk.line({ touch: 'next', decision: beta().id })
      await devices.says()
      isOrder = true
      takes = 'else'
      await says('Tell Site to', 0.03)
      expect(devices.clips.at(-1)!.text).toBe('Tell Site to… what?')
    })
  })
  it('with no more than a first word nothing is asked', async () => {
    await says('And', 0.03)
    expect([devices.clips, devices.ends]).toEqual([[], 1])
  })
  it.each([['nobody read it', undefined], ['it is as likely as not', 0.5]] as const)('where %s it is answered at once', async (_, chance) => {
    await says('Tell Site the red', chance)
    expect(answers).toBeGreaterThan(0)
  })
  it('and where they tapped to send it, whatever it reads like', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ speaking: true })
    talk.line({ perhaps: { id: 't1', text: 'Tell Site the red' } })
    asked.at(-1)!.is(0.03)
    await settle()
    talk.line({ touch: 'shut' })
    talk.line({ heard: { id: 't1', text: 'Tell Site the red' } })
    await settle()
    expect(answers).toBeGreaterThan(0)
  })
})

describe('it is read again as the silence grows', () => {
  const at = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms - gone); gone = ms }
  let gone = 0
  const silences = (): number[] => asked.map(({ silentMs }) => silentMs)
  beforeEach(() => { gone = 0; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  const pauses = (more = {}): void => talk.line({ perhaps: { id: 'v1', text: 'Tell Site to', silentMs: 500, ...more } })
  /** Each reading is answered as it comes. */
  const half = async (ms: number): Promise<void> => { await at(ms); asked.at(-1)!.is(0.04); await vi.advanceTimersByTimeAsync(0) }
  it('at a half, 1.5, 3, 5, 8 and 12 seconds, each told its own, for as long as it reads as half', async () => {
    pauses()
    for (const ms of [0, 1_000, 2_500, 4_500, 7_500, 11_500]) await half(ms)
    await at(60_000)
    expect(silences()).toEqual([500, 1_500, 3_000, 5_000, 8_000, 12_000])
    expect(devices.read).toHaveLength(6)
  })
  it('not again once it reads as whole', async () => {
    pauses()
    await half(0)
    await at(1_000)
    asked.at(-1)!.is(0.6)
    await at(30_000)
    expect([silences(), devices.read]).toEqual([[500, 1_500], [['v1', 0.04], ['v1', 0.6]]])
  })
  it('not again once they went on, at 4.9 seconds as well', async () => {
    pauses()
    for (const ms of [0, 1_000, 2_500]) await half(ms)
    await at(4_400)
    talk.line({ speaking: true })
    await at(30_000)
    expect(silences()).toEqual([500, 1_500, 3_000])
  })
  it('one that fails is left out, and one that is late says nothing against a later one', async () => {
    pauses()
    asked[0]!.fails()
    await at(1_000)
    await at(2_500)
    asked[2]!.is(0.7)
    await vi.advanceTimersByTimeAsync(0)
    asked[1]!.is(0.04)
    await at(30_000)
    expect([silences(), devices.read]).toEqual([[500, 1_500, 3_000], [['v1', 0.7]]])
  })
  it('the same words at another pause of the same silence go on where it was', async () => {
    pauses()
    await half(0)
    await at(700)
    pauses({ id: 'v2' })
    await half(1_000)
    expect([silences(), devices.read]).toEqual([[500, 1_500], [['v1', 0.04], ['v2', 0.04], ['v2', 0.04]]])
  })
  it('it counts from their last sound, and that is told', async () => {
    pauses({ silentMs: 1_200 })
    await at(299)
    expect(silences()).toEqual([500])
    await at(300)
    expect(silences()).toEqual([500, 1_500])
  })
  it('after twelve seconds it is half a sentence all the same: they are asked for the rest of it', async () => {
    pauses()
    for (const ms of [0, 1_000, 2_500, 4_500, 7_500]) await half(ms)
    await at(11_500)
    asked.at(-1)!.is(0.9)
    await vi.advanceTimersByTimeAsync(0)
    vi.useRealTimers()
    talk.line({ heard: { id: 'v1', text: 'Tell Site to' } })
    expect(await devices.says()).toMatchObject({ text: 'Tell Site to… what?' })
    expect(devices.sends).toEqual([])
  })
})

// Whoever told a longer thing and thought for a second or two behind a whole sentence was spoken over (2026-12-31).
describe('who only tells something', () => {
  const at = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
  const tells = async (text = 'The menu is too long.'): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    talk.line({ perhaps: { id: 'v1', text, silentMs: 500 } })
    asked.at(-1)!.is(0.03, 0.95)
    await at(0)
  }
  it('is waited for as in the middle until five seconds, is through then, and is read no more', async () => {
    await tells()
    for (const ms of [1_000, 1_500, 2_000]) { await at(ms); asked.at(-1)!.is(0.03, 0.9); await at(0) }
    await at(30_000)
    expect(asked.map(({ silentMs }) => silentMs)).toEqual([500, 1_500, 3_000, 5_000])
    expect(devices.read.map(([, chance]) => Math.round(chance * 100) / 100)).toEqual([0.03, 0.03, 0.03, 0.93])
  })
  it.each([[0.3, 0.6, false], [0.1, 0.1, true]])('through %s, telling %s: half is %s', async (through, telling, isHalf) => {
    const pause = openPause(async () => ({ through, telling }), devices)
    pause.at('v1', { said: 'The menu is too long', talk: { past: [] } })
    await settle()
    expect(pause.isHalf('The menu is too long.')).toBe(isHalf)
    pause.over()
  })
  it('and taps two seconds later is answered, and not asked for the rest', async () => {
    talk.line({ touch: 'talk' })
    await tells()
    await at(1_500)
    // By the clock as well: who shuts it within a second of opening it wanted nothing.
    vi.useRealTimers()
    later = 2_000
    talk.line({ touch: 'shut' })
    talk.line({ heard: { id: 'v1', text: 'The menu is too long.' } })
    expect(await devices.says()).toMatchObject({ text: 'It is live.' })
  })
  // "How would that look?" and a tap at once gave "How would that look… what?" (2026-12-31).
  it.each([['with no talk on', [{ touch: 'shut' }]], ['in one, with the microphone told of behind it', [{ touch: 'talk' }, { touch: 'shut' }, { speaking: true }]]] as const)('and whoever taps to send has said all of it, however their words read until then: %s', async (_, lines) => {
    if (lines.length > 1) talk.line(lines[0]!)
    later = 2_000
    talk.line({ perhaps: { id: 'v1', text: 'How would that look?', silentMs: 500 } })
    asked.at(-1)!.is(0.1, 0.05)
    await settle()
    for (const line of lines.slice(-2).filter((one) => !('touch' in one && one.touch === 'talk'))) talk.line(line)
    talk.line({ heard: { id: 'v1', text: 'How would that look?' } })
    expect(await devices.says()).toMatchObject({ text: 'It is live.' })
  })
  it('and says after three and a half seconds what they want is heard as one, with nothing said in between', async () => {
    await tells()
    await at(3_000)
    talk.line({ speaking: true })
    const both = 'The menu is too long. Tell the kitchen to cut it.'
    talk.line({ perhaps: { id: 'v2', text: both, silentMs: 500 } })
    asked.at(-1)!.is(0.95, 0.03)
    await at(0)
    vi.useRealTimers()
    expect([devices.clips, devices.read.at(-1)]).toEqual([[], ['v2', 0.95]])
    talk.line({ heard: { id: 'v2', text: both } })
    await devices.says()
    expect(heard.at(-1)).toContain(both)
  })
})

// At half a second one whole sentence in ten reads as half, and "Did Site stop" was met with "Did Site stop… what?" (2026-12-31).
describe('whether it was half goes by the longest silence of up to five seconds that was read', () => {
  const SAID = 'did Site stop', TALK = { past: [] }
  /** What it was read as, by the silence, in the order in which that came. */
  const read = async (...came: Array<[ms: number, chance: number]>) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const is = new Map<number, (chance: number) => void>(), pause = openPause(({ silentMs }) => new Promise((done) => { is.set(silentMs, (through) => done({ through, telling: 0 })) }), devices, async () => undefined)
    pause.at('v1', { said: SAID, talk: TALK }, 500)
    for (const [ms, chance] of came) {
      for (let i = 0; i < 24 && !is.has(ms); i++) await vi.advanceTimersByTimeAsync(500)
      is.get(ms)!(chance)
      await vi.advanceTimersByTimeAsync(0)
    }
    return { pause, is }
  }
  it.each<[string, boolean, Array<[number, number]>]>([
    ['whole once they were silent for longer', false, [[500, 0.3], [1_500, 0.8]]],
    ['half through five seconds, whatever it reads like after twelve', true, [[500, 0.1], [1_500, 0.1], [3_000, 0.2], [5_000, 0.3], [8_000, 0.4], [12_000, 0.9]]],
    ['half, and nothing more was read', true, [[500, 0.1]]],
    ['whole, and an earlier silence that was read late says less', false, [[1_500, 0.8], [500, 0.3]]],
  ])('%s: %s', async (_, isHalf, came) => { expect((await read(...came)).pause.isHalf('Did Site stop?')).toBe(isHalf) })
  it('the same words at another pause go on where they were, and other words are not half by them', async () => {
    const { pause, is } = await read([500, 0.1])
    pause.at('v2', { said: SAID, talk: TALK })
    expect([pause.isHalf(SAID), pause.isHalf('did Shop stop')]).toEqual([true, false])
    is.delete(500)
    pause.at('v3', { said: 'did Shop stop', talk: TALK })
    expect([pause.isHalf(SAID), pause.isHalf('did Shop stop')]).toEqual([false, false])
  })
  it('a question that reads as whole at the second look is answered, and not asked for its rest', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    talk.line({ perhaps: { id: 'v1', text: 'did Site stop', silentMs: 500 } })
    asked[0]!.is(0.3)
    await vi.advanceTimersByTimeAsync(1_000)
    asked[1]!.is(0.8)
    await vi.advanceTimersByTimeAsync(0)
    vi.useRealTimers()
    talk.line({ heard: { id: 'v1', text: 'did Site stop' } })
    expect((await devices.says()).text).not.toMatch(/what\?/)
  })
})

describe('something softer in their pause', () => {
  const hears = async (n: number, text: string): Promise<void> => { talk.line({ aside: { id: 'v1', n, text } }); await settle() }
  it('is theirs by the model\'s word, which hears what they had said before it', async () => {
    talk.line({ perhaps: { id: 'v1', text: 'Tell Site that' } })
    odds = 2
    await hears(1, 'it can wait')
    odds = -2
    await hears(2, 'who wants coffee')
    expect(asides).toMatchObject([{ heard: 'it can wait', behind: 'Tell Site that' }, { heard: 'who wants coffee', behind: 'Tell Site that' }])
    expect(devices.asides).toEqual([['v1', 1, true], ['v1', 2, false]])
  })
  it('and what was heard before they began is asked about as that; a hum there stays in what they said', async () => {
    talk.line({ perhaps: { id: 'v1', text: 'the painter it can wait' } })
    odds = 2
    talk.line({ aside: { id: 'v1', n: 1, text: 'please tell', isBefore: true } })
    talk.line({ aside: { id: 'v1', n: 2, text: 'uh', isBefore: true } })
    await settle()
    expect(asides).toEqual([expect.objectContaining({ heard: 'please tell', ahead: 'the painter it can wait' })])
    expect(asides[0]).not.toHaveProperty('behind')
    expect(devices.asides).toEqual([['v1', 1, true]])
  })
  it('a hum is not, and nothing is told where the model tells nothing, or the pause is over', async () => {
    talk.line({ perhaps: { id: 'v1', text: 'Tell Site that' } })
    await hears(1, 'uh')
    odds = undefined
    await hears(2, 'it can wait')
    talk.line({ speaking: true })
    odds = 2
    await hears(3, 'it can wait')
    expect(devices.asides).toEqual([['v1', 1, false]])
  })
})

it('a key they read out goes to nobody', () => {
  talk.line({ perhaps: { id: 'v1', text: `The key is sk-ant-${'a1B2'.repeat(12)} and` } })
  expect(asked[0]!.said).not.toContain('a1B2a1B2')
})

// "It is raining again outside." got its answer 7 s after its last sound: both the last look and the model were asked only at five seconds (2026-12-31).
describe('who only tells something, and is silent for three seconds', () => {
  const SAID = 'It is raining again outside.'
  /** Up to the look at three seconds, which reads as [through] and [telling], or is not there yet. */
  const looked = async (through: number | undefined, telling: number, said = SAID, isBegun = false): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    if (!isBegun) talk.line({ touch: 'talk' })
    talk.line({ perhaps: { id: 'v1', text: said, silentMs: 500 } })
    for (const ms of [500, 1_500]) {
      asked.at(-1)!.is(0.01, 0.9)
      await vi.advanceTimersByTimeAsync(ms === 500 ? 1_000 : 1_500)
    }
    expect(asked.map(({ silentMs }) => silentMs)).toEqual([500, 1_500, 3_000])
    expect(answers).toBe(0)
    if (through !== undefined) asked.at(-1)!.is(through, telling)
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)
  }

  it('is thought about from then on, and is let go at five without one more look', async () => {
    await looked(0.01, 0.98)
    expect([answers, devices.clips, devices.read.at(-1)]).toEqual([1, [], ['v1', 0.01]])
    await vi.advanceTimersByTimeAsync(1_900)
    expect(devices.read.at(-1)).toEqual(['v1', 0.01])
    await vi.advanceTimersByTimeAsync(100)
    expect([devices.read.at(-1)![0], Math.round(devices.read.at(-1)![1] * 100), asked.length]).toEqual(['v1', 99, 3])
    vi.useRealTimers()
    talk.line({ heard: { id: 'v1', text: SAID } })
    expect((await devices.says()).text).toBe('It is live.')
    expect(answers).toBe(1)
  })

  // "I did not sleep much last night." had met five seconds of silence as well (2027-01-01).
  const small = async (...looks: Array<[number, number, number]>): Promise<void> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    talk.line({ touch: 'talk' })
    talk.line({ perhaps: { id: 'v1', text: SAID, silentMs: 500 } })
    for (const [i, [through, telling, is]] of looks.entries()) {
      if (i) await vi.advanceTimersByTimeAsync(1_000)
      asked.at(-1)!.is(through, telling, is)
      for (let n = 0; n < 20; n++) await vi.advanceTimersByTimeAsync(0)
    }
  }
  const letGo = (): boolean => devices.read.at(-1)![1] >= 0.5
  it('small talk is thought about at once, and is over after two seconds and a half, without one more look', async () => {
    await small([0.01, 0.98, 0.99], [0.01, 0.98, 0.99])
    expect([answers, smalls, letGo()]).toEqual([1, 1, false])
    await vi.advanceTimersByTimeAsync(950)
    expect(letGo()).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(letGo()).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect([asked.length, letGo()]).toEqual([2, true])
    vi.useRealTimers()
    talk.line({ heard: { id: 'v1', text: SAID } })
    expect((await devices.says()).text).toBe('It is live.')
    expect(answers).toBe(1)
  })
  it.each<[string, Array<[number, number, number]>, number]>([
    ['it may lead up to something', [[0.01, 0.98, 0.4], [0.01, 0.98, 0.4]], 1], ['it is not that sure that they only tell something', [[0.01, 0.7, 0.99], [0.01, 0.7, 0.99]], 0],
    ['the next look says that they stopped in the middle', [[0.01, 0.98, 0.99], [0.01, 0.02, 0.99]], 1],
  ])('and keeps its time where %s', async (_, looks, times) => {
    await small(...looks)
    await vi.advanceTimersByTimeAsync(1_500)
    expect([asked.length, letGo(), smalls]).toEqual([3, false, times])
  })
  it('nor where a question of Chief\'s is open: the answer may come behind it', async () => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    await settle()
    await small([0.01, 0.98, 0.99], [0.01, 0.98, 0.99])
    await vi.advanceTimersByTimeAsync(1_500)
    expect([asked.length, letGo(), smalls]).toEqual([3, false, 0])
  })
  it('and where they go on nothing is over', async () => {
    await small([0.01, 0.98, 0.99])
    talk.line({ speaking: true })
    talk.line({ perhaps: { id: 'v1', text: `${SAID} So`, silentMs: 500 } })
    const { length } = devices.read
    await vi.advanceTimersByTimeAsync(4_000)
    expect(devices.read.length).toBe(length)
  })

  it('and where they go on nothing of that is said: all of it is one turn', async () => {
    await looked(0.01, 0.98)
    vi.useRealTimers()
    talk.line({ speaking: true })
    expect(devices.clips).toEqual([])
    talk.line({ heard: { id: 'v1', text: `${SAID} Is it live?` } })
    expect((await devices.says()).text).toBe('It is live.')
    expect([answers, devices.clips.length]).toEqual([2, 1])
  })

  it('nor where a question of Chief\'s is open: they may tell it to somebody in the room', async () => {
    talk.line({ touch: 'next', decision: beta().id })
    await devices.says()
    await settle()
    await looked(0.01, 0.98, 'Mum, I put the keys on the table.')
    expect(answers).toBe(0)
  })

  it('is looked at once more where the look at three seconds comes behind five', async () => {
    await looked(undefined, 0)
    await vi.advanceTimersByTimeAsync(2_200)
    expect(asked.map(({ silentMs }) => silentMs)).toEqual([500, 1_500, 3_000, 5_000])
    asked[2]!.is(0.01, 0.98)
    await vi.advanceTimersByTimeAsync(0)
    expect(devices.read.at(-1)).toEqual(['v1', 0.01])
    asked[3]!.is(0.01, 0.97)
    await vi.advanceTimersByTimeAsync(0)
    expect(Math.round(devices.read.at(-1)![1] * 100)).toBe(98)
  })

  it('and later in a talk nobody thinks about it: it may be for somebody in the room', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ heard: { id: 'v0', text: 'How is Site?' } })
    await devices.says()
    await settle()
    ;[answers, asked] = [0, []]
    await looked(0.01, 0.98, 'The menu is too long.', true)
    expect(answers).toBe(0)
  })

  it.each<[string, number, number, string]>([['it is not that sure', 0.1, 0.6, SAID], ['they stopped in the middle', 0.01, 0.02, 'Tell Site to']])('is looked at once more at five where %s, and nobody thinks about it', async (_, through, telling, said) => {
    await looked(through, telling, said)
    await vi.advanceTimersByTimeAsync(2_000)
    expect([asked.at(-1)!.silentMs, answers]).toEqual([5_000, 0])
  })
})
