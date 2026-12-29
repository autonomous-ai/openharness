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
    expect(await say(words!)).toMatch(option === 'Yes, open it' ? /^Open it, (?:yes|đúng không)\?$/ : /^Keep it closed, (?:yes|đúng không)\?$/)
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual([option])
  })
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
})

describe('to "Shall I tell Van: …?"', () => {
  beforeEach(async () => { expect(await say('Van could wait with the pictures')).toBe('Shall I tell Van: wait with the pictures?') })
  it.each([...YES, 'perfect', 'great', 'right', "that's right", 'true'])('"%s" is a yes', async (words) => { await say(words); expect(sends()).toEqual(['wait with the pictures']) })
  it.each([...NO, 'not really', 'no need', "that's wrong", 'not that', 'later', 'not now', "I'm in a meeting", 'hold on'])('"%s" sends nothing', async (words) => { await say(words); expect(sends()).toEqual([]) })
})
