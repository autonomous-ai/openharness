/** What an agent asks is on their list, and they answer before Chief has read it out: what they want left out of it lives on, stands in the one read-back, and goes with the yes to that. Made-up words only (2027-01-02). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, voices: number, says: string, delivery: Delivery, does: ((words: string) => Promise<unknown>) | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ touch: 'talk' }); await pass(50)
  talk.line({ heard: { id: `v${++voices}`, text } }); await pass(1_500)
  const last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  await pass(200)
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const ITS = {
  en: { question: 'Shall I clear out the notes?', options: ['Clear out the notes', 'Leave them'], spoken: 'Docs asks: Shall I clear out the notes?', yes: 'Yes.' },
  vi: { question: 'Xóa mấy ghi chú cũ nhé?', options: ['Xóa mấy ghi chú cũ', 'Để nguyên'], spoken: 'Docs hỏi: Xóa mấy ghi chú cũ nhé?', yes: 'Ừ.' },
} as const
/** The question waits on the list, and nobody has read it to them. The model puts it to them, and leaves out what they said. */
const open = async (tongue: 'en' | 'vi', closed = 0): Promise<void> => {
  const book = new Book(folder()), { question, options, spoken } = ITS[tongue]
  voices = 0; says = question; does = undefined; reader = new FakeReader(); devices = new FakeDevices()
  const docs = reader.add('Docs'); reader.add('Kite')
  for (let n = 0; n < closed; n++) reader.add(n % 2 ? 'Docs' : 'Kite', { id: `closed-${n}`, state: 'gone' })
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), devices, log: () => {}, delivery: (delivery = openDelivery({ reader, decisions, devices })), session: { ask: async (words) => { await does?.(words); return { text: `<say>${says}</say>`, tokens: 1 } }, close: async () => {} } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: [...options], yes: 0, no: 1, facts: [], spoken, pick: 0, why: '', isPrivate: false } as unknown as Parameters<Decisions['add']>[0])
}
const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 29, 15, 0) }) })
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('a delete answered before it was read out', () => {
  it.each([
    ['Yes, but keep the third one.', 'but keep the third one'],
    ['Go ahead, except the other ones.', 'except the other ones'],
    ['Go ahead but keep the third one.', 'but keep the third one'],
    ['Yes. But keep the third one.', 'but keep the third one'],
    ['Yes, clear them out, but keep the third one.', 'but keep the third one'],
    ['Delete them, but not the third one.', 'but not the third one'],
    ['Yes, but only the old ones.', 'but only the old ones'],
    ['Sounds good, just keep the third one.', 'just keep the third one'],
    ['Yes, but only the first two.', 'but only the first two'],
    ['Yes, Docs, but keep the third one.', 'but keep the third one'],
    ['Keep the third one.', 'keep the third one'],
    ['Everything except the third one.', 'everything except the third one'],
    ['I still need the third one.', 'I still need the third one'],
  ])('"%s" stands in the read-back, and one yes sends it with that', async (words, limit) => {
    for (const closed of [0, 20]) {
      await open('en', closed)
      const back = await say(words)
      expect(back).toMatch(/^Should I ask Docs to clear out the notes, .*\?$/u)
      expect([back.includes(limit), sent()]).toEqual([true, []])
      await say('Yes.')
      expect(sent()).toEqual([`Clear out the notes, ${limit}`])
      if (!closed) { await talk.close(); decisions.stop() }
    }
  })
  // No list of what may be a limit, and no look at names: whatever stands behind the yes is read back.
  it.each([
    'only the first one', 'just the left one', 'the old one only', 'if it is the last one', 'when the third one is done', 'as long as it is not the last one', 'apart from the third one', 'other than the third one',
    'besides the third one', 'minus the third one', 'skip the third one', 'and keep the third one', 'and keep a copy of each', 'but not the garden one', 'but not the old Garden photos', 'not the left one', 'the one on the hill',
  ])('"Yes, %s." with agents whose names it is near', async (limit) => {
    await open('en')
    for (const name of ['Garden', 'Loft', 'Hill', 'Quarry road']) { reader.add(name); reader.add(name, { id: `closed-${name}`, state: 'gone' }) }
    const back = await say(`Yes, ${limit}.`)
    expect([back.startsWith('Should I ask Docs to clear out the notes'), back.includes(limit), sent()]).toEqual([true, true, []])
    await say('Yes.')
    expect(sent().map((one) => one.includes(limit))).toEqual([true])
  })
  it.each([['Ừ, nhưng đừng cái cũ.', 'nhưng đừng cái cũ'], ['Ừ, nhưng không phải cái đó.', 'nhưng không phải cái đó'], ['Ừ, chỉ cái cuối thôi.', 'chỉ cái cuối thôi'], ['Ừ, nhưng giữ cái thứ ba.', 'nhưng giữ cái thứ ba'], ['Xóa đi, trừ cái thứ ba.', 'trừ cái thứ ba']])('in Vietnamese too: "%s"', async (words, limit) => {
    await open('vi')
    expect([(await say(words)).includes(limit), sent()]).toEqual([true, []])
    await say('Ừ.')
    expect(sent().map((one) => one.includes(limit))).toEqual([true])
  })
  // The model takes it for an answer, and is refused: code puts the question to them by another way.
  it.each(['Yes, but not the old one.', 'Yes, all but the fifth.', 'Yes, but not the green ones.', 'Yes, except the one from May.'])('"%s", which the model takes for the answer itself', async (words) => {
    await open('en')
    const d = decisions.open()[0]!
    does = () => delivery.decide(talk.turn(), { decision: d.id, option: 0, words })
    const back = await say(words), limit = words.slice(5, -1)
    expect([back.startsWith('Should I ask Docs to clear out the notes'), back.includes(limit), sent()]).toEqual([true, true, []])
    does = undefined
    await say('Yes.')
    expect(sent().map((one) => one.includes(limit))).toEqual([true])
  })
  it('"Docs, yes, but keep the third one." is asked with the limit too', async () => {
    await open('en')
    expect([(await say('Docs, yes, but keep the third one.')).includes('but keep the third one?'), sent()]).toEqual([true, []])
  })
  it('a no to that read-back sends nothing', async () => {
    await open('en'); await say('Yes, but keep the third one.'); await say('No.')
    expect(sent()).toEqual([])
  })
  it.each(['No, keep them.', 'No, keep them all.', 'Never mind, keep them.', 'Keep them.', 'Leave them for now.'])('"%s" is the no to it', async (words) => {
    await open('en'); await say(words)
    expect(sent()).toEqual(['Leave them'])
    expect(decisions.open()).toEqual([])
  })
  // No limit in it: the question itself is put to them, as before.
  it.each(['Yes.', 'Yes, mum.', 'Delete the blue lamp, but keep the cord.', 'Yes, but keep',
    'Yes, one after the other.', 'Yes, one at a time.', 'Yes, but is it backed up?', 'Yes, but not now.', 'Yes, but not yet.', 'Yes, but later.', 'Actually no, keep the third one.', 'Hold on, keep the third one.', 'Yes, but no.'])('"%s" is none: the question is put to them, and nothing goes', async (words) => {
    await open('en')
    const back = await say(words)
    expect([back.endsWith(ITS.en.question), back.includes('Should I'), sent()]).toEqual([true, false, []])
  })
  it('words for somebody in the room are no limit', async () => {
    await open('en')
    expect([(await say('Yes, the coffee is in the kitchen.')).includes('coffee'), sent()]).toEqual([false, []])
  })
  it('the no in Vietnamese', async () => { await open('vi'); await say('Thôi, giữ lại.'); expect(sent()).toEqual(['Để nguyên']) })
  it.each(['Không, giữ cái thứ ba.', 'Ừ, nhưng để sau.'])('nor in Vietnamese: "%s"', async (words) => {
    await open('vi')
    expect([await say(words), sent()]).toEqual([ITS.vi.spoken, []])
  })
  it('with one that asks the same beside it, the read-back says whose it is, and only that one gets it', async () => {
    await open('en')
    const kite = reader.agents().find(({ name }) => name === 'Kite')!
    decisions.add({ kind: 'design', agent: kite.id, message: reader.write(kite, 'agent', ITS.en.question).n, question: ITS.en.question, options: [...ITS.en.options], yes: 0, no: 1, facts: [], spoken: 'Kite asks: Shall I clear out the notes?', pick: 0, why: '', isPrivate: false } as unknown as Parameters<Decisions['add']>[0])
    expect([await say('Yes, but keep the third one.'), sent()]).toEqual(['Should I ask Docs to clear out the notes, but keep the third one?', []])
    await say('Yes.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[reader.agents().find(({ name }) => name === 'Docs')!.id, 'Clear out the notes, but keep the third one']])
  })
})
