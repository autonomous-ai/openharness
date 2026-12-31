/** Each way of saying yes, no and later, to each kind of question that Chief asks. Every place had known its own few: "of course" and "by all means" to
 *  "Open the shop tonight?" went to the model, "absolutely not" was asked back, and "I'm in a meeting" put off a talk but no question. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const YES = ['yes', 'yeah', 'yep', 'yup', 'ya', 'yes please', 'sure', 'sure thing', 'of course', 'ok', 'okay', 'alright', 'all right', 'fine', "that's fine", 'fine by me', 'absolutely', 'definitely', 'certainly', 'totally', 'exactly', 'correct', 'go ahead', 'go for it', 'do it', 'please do', 'sounds good', 'good idea', 'agreed', 'I agree', 'by all means', 'for sure',
  'uh-huh', 'mm-hmm', 'you got it', 'yes, go ahead', 'yeah, of course', "let's do it", 'I do', 'ừ', 'có', 'vâng', 'dạ', 'được', 'đúng rồi', 'đồng ý', 'làm đi', 'ok đi', 'ừ được', 'chốt', 'tất nhiên']
const NO = ['no', 'nope', 'nah', 'no thanks', 'no no', "don't", 'no way', 'never', 'rather not', "I'd rather not", 'better not', 'absolutely not', 'definitely not', 'of course not', 'certainly not', 'please, no', 'uh-uh', 'not at all', 'không', 'không nhé', 'đừng', 'dạ không', 'tất nhiên là không']
/** They may mean the question, or what was said before it, or are not sure: asked back, and their next yes sends it. */
const NEARLY_YES = ['perfect', 'great', 'good', 'cool', 'excellent', 'I think so', 'I guess so', 'probably', 'chắc vậy'], NEARLY_NO = ['not really', "I don't think so", 'probably not', 'I guess not']
const MOMENT = ['one moment', 'one sec', 'hold on', 'give me a minute', 'give me a sec', 'wait a minute', 'chờ chút'], LATER = ['later', 'not now', 'maybe later', 'another time', 'some other time', 'next time', "I'm busy", "I'm in a meeting", "I'm on a call", 'in five minutes', 'in half an hour', 'đang bận', 'để sau', 'khi khác']

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, van: ChiefAgent, d: Decision, voices: number
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices] = [new FakeReader(), new FakeDevices(), 0]
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session: Session = { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {} })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sends = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)

describe('to a question that waits', () => {
  beforeEach(async () => {
    d = decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'Open the shop tonight?').n, question: 'Open the shop tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'The shop is ready. Open it tonight?', pick: 0, why: 'It is ready.', topic: 'Shop', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id })
    await devices.until(() => devices.clips.length === 1)
  })
  it.each(YES)('"%s" is a yes', async (words) => { await say(words); expect(sends()).toEqual(['Yes, open it']) })
  it.each(NO)('"%s" is a no', async (words) => { await say(words); expect(sends()).toEqual(['No, keep it closed']) })
  it.each([...NEARLY_YES.map((words) => [words, 'Yes, open it']), ...NEARLY_NO.map((words) => [words, 'No, keep it closed'])])('"%s" is said back, and goes with their yes', async (words, option) => {
    expect(await say(words!)).toMatch(option === 'Yes, open it' ? /^Shop: open it, (?:to Van|gửi Van nhé)\?$/ : /^Shop: keep it closed, (?:to Van|gửi Van nhé)\?$/)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual([option])
  })
  // As a recognizer writes a voice that goes up: it may be what they want, and may be what they ask.
  it.each([...YES.filter((words) => words !== 'dạ').map((words) => [words, 'Yes, open it']), ...NO.map((words) => [words, 'No, keep it closed']), ['Open it', 'Yes, open it'], ['Yes, open it', 'Yes, open it'], ['Keep it closed', 'No, keep it closed'], ['Move forward with it', 'Yes, open it']])('"%s?" is said back, and goes when they say it once more', async (words, option) => {
    const back = option === 'Yes, open it' ? /^Shop: open it, (?:to Van|gửi Van nhé)\?$/ : /^Shop: keep it closed, (?:to Van|gửi Van nhé)\?$/
    expect(await say(`${words}?`)).toMatch(back)
    expect(sends()).toEqual([])
    await say(/^(?:yes|no)/i.test(option!) && YES.includes(words!) ? `${words}?` : 'Yes?')
    expect(sends()).toEqual([option])
  })
  it.each([['Why not?', 'Yes, open it'], ['Open it, okay?', 'Yes, open it'], ['Keep it closed, please?', 'No, keep it closed']])('but "%s" is said, and no question', async (words, option) => { await say(words); expect(sends()).toEqual([option]) })
  it.each(MOMENT)('"%s" is a moment: it is theirs to answer all the same, and comes again in two minutes', async (words) => {
    expect(await say(words)).toMatch(/^(?:I'm here when you're ready|Cứ thong thả)/)
    expect(sends()).toEqual([])
    expect(Date.parse(decisions.get(d.id)!.until!) - Date.now()).toBeLessThan(6 * 60_000)
    await say('okay, yes, open it')
    expect(sends()).toEqual(['Yes, open it'])
  })
  it.each(LATER)('"%s" puts it off, and tells its agent nothing', async (words) => {
    expect(await say(words)).not.toBe('')
    expect(sends()).toEqual([])
    expect(decisions.get(d.id)).toMatchObject({ how: 'later' })
  })
  it('and in five minutes is in five minutes', async () => {
    await say('in five minutes')
    expect(Math.round((Date.parse(decisions.get(d.id)!.until!) - Date.now()) / 60_000)).toBe(5)
  })
  // "Yes, in five minutes." got "I'm here when you're ready.", and nobody heard the yes (chief-check, 2026-12-30).
  it.each(['yes, in five minutes', 'yeah, in ten minutes', 'sure, in an hour', 'yes, but in half an hour', 'yes, tonight'])('"%s" is a yes, and when: it goes with all they said', async (words) => {
    expect(await say(words)).toMatch(/^(?:Sent|Told)/)
    expect(sends()).toEqual([words])
  })
  // To "Open the shop tonight?" another day may have been a yes to somebody else in the room: in doubt it is said back (chief-brain.md, open 3).
  it.each(['yeah, tomorrow at nine', 'yes, on Friday'])('"%s" moves the question\'s time: it is said back first', async (words) => {
    expect(await say(words)).toMatch(/\?$/)
    expect(sends()).toEqual([])
  })
  it.each(['in five minutes, please', 'yes, in a minute', 'yes, one moment', 'yes, five minutes', 'okay, in five minutes', 'yes, later', 'yes, later today', 'yes, another day', 'ừ, lát nữa', 'ừ, chờ năm phút'])('"%s" wants that time first, and tells its agent nothing', async (words) => {
    await say(words)
    expect(sends()).toEqual([])
    expect(decisions.get(d.id)).toMatchObject({ how: 'later' })
  })
  it.each(['ừ, để mai', 'yes, tonight we are open', 'yes, tomorrow is Friday', 'yes, in five minutes?', 'yes, see you tomorrow'])('"%s" is no yes with a time', async (words) => { await say(words); expect(sends()).toEqual([]) })
  // "Yes, but only" was sent as it stands (2026-12-30). With the mark of its end nothing more is waited for (oneTalk.spec.ts).
  it.each([['sure. Just...', 'Yes, open it'], ['open it, just', 'Yes, open it'], ['no. Just.', 'No, keep it closed'], ['ừ, mà.', 'Yes, open it'], ['không, tại.', 'No, keep it closed']])('"%s" breaks off behind an answer: that is said back in one go, and goes with their yes', async (words, option) => {
    expect(await say(words)).toMatch(option === 'Yes, open it' ? /^Shop: open it, (?:to Van|gửi Van nhé)\?$/ : /^Shop: keep it closed, (?:to Van|gửi Van nhé)\?$/)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual([option])
  })
  it.each([['yeah, only.', 'Only what?'], ['okay, and.', 'And what?'], ['ừ, và.', 'Và gì nữa?'], ['yes, but only.', 'But what?'], ['yes, but not.', 'But what?'], ['được, chỉ.', 'Chỉ sao?']])('"%s" breaks off where a limit was to come: they are asked for it, and a yes to that sends nothing', async (words, asks) => {
    expect((await say(words)).startsWith(asks)).toBe(true)
    await say('yes')
    expect(sends()).toEqual([])
  })
  it.each(['well, just.', 'of course not', 'yes, please', 'yes, that', 'no, not that'])('"%s" breaks off behind none', async (words) => { expect(await say(words)).not.toMatch(/open it, to Van\?$/) })
  it.each(['khỏi cần đâu', 'thôi khỏi đâu', 'không cần đâu'])('"%s" lets go of it, and asks nothing', async (words) => {
    await say(words)
    expect(sends()).toEqual([expect.stringMatching(/not needed/)])
  })
})

describe('to "Shall I tell Van: …?"', () => {
  beforeEach(async () => { expect(await say('Van could wait with the pictures')).toBe('Shall I tell Van: wait with the pictures?') })
  it.each([...YES, 'perfect', 'great', 'right', "that's right", 'true'])('"%s" is a yes', async (words) => { await say(words); expect(sends()).toEqual(['wait with the pictures']) })
  it.each(YES)('"%s?" has it asked once more', async (words) => { expect(await say(`${words}?`)).toBe('Shall I tell Van: wait with the pictures?'); expect(sends()).toEqual([]); await say('yes'); expect(sends()).toEqual(['wait with the pictures']) })
  it.each([...NO, 'not really', 'no need', "that's wrong", 'not that', 'later', 'not now', "I'm in a meeting", 'hold on'])('"%s" sends nothing', async (words) => { await say(words); expect(sends()).toEqual([]) })
})

describe('to "this, or that?"', () => {
  beforeEach(async () => {
    d = decisions.add({ kind: 'design', agent: van.id, message: reader.write(van, 'agent', 'Dark green or light green?').n, question: 'Which green for the box?', options: ['Dark green', 'Light green'], facts: [], spoken: 'Dark green or light green for the box?', pick: 0, why: 'It hides scratches.', topic: 'Green box' })
    talk.line({ touch: 'next', decision: d.id })
    await devices.until(() => devices.clips.length === 1)
  })
  // Who says one of them back may ask what that is: it was their choice, and sent, at the first word (2026-12-30).
  it.each([['Dark green?', 0], ['Light green?', 1]])('"%s" is said back, and goes with their yes', async (words, option) => {
    expect(await say(words)).toBe(`${['Dark green', 'Light green'][option]} for the green box, to Van?`)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual([['Dark green', 'Light green'][option]])
  })
  it('and the other one is said back too', async () => {
    await say('Dark green?')
    expect(await say('Light green?')).toBe('Light green for the green box, to Van?')
    expect(sends()).toEqual([])
  })
  it('without the mark it goes at once', async () => { await say('Light green.'); expect(sends()).toEqual(['Light green']) })
})
