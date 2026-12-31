/** A yes of somebody who talks fast: more in the same breath, a yes after a silence, one while Chief still speaks. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, takes: number | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, clock: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; takes = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => isWeighty, picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.4 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }), session: { ask: async () => { await model?.(); model = undefined; return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}

const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const asks = (agent: ChiefAgent, spoken: string, options: string[], more: object = {}): string => decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0]).id
const reads = async (id: string): Promise<string> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: id }); await devices.until(() => devices.clips.length > from); return devices.clips.slice(from).map(({ text }) => text).join(' ') }

describe('a yes where the question would have it done, and Chief would not', () => {
  it.each([
    ['The import works. There is no copy of the old files. Shall I delete them?', ['Yes, delete them', 'No, keep them'], 0, /keep them.*\?$/i],
    ['The storage is full. Shall I buy more for 200 dollars a month?', ['Yes, buy it', 'No, do not buy it'], 1, /not buy it.*\?$/i],
    ['Bản nhập chạy rồi. Không có bản sao. Xoá mấy file cũ nhé?', ['Có, xoá đi', 'Không, giữ lại'], 0, /giữ lại.*\?$/i],
  ])('%s is said back, and no agent has a no for it', async (spoken, options, pick, back) => {
    const id = asks(shop, spoken, options, { pick }); decisions.better(id, { pick, by: 'own', sure: 0.9 })
    expect(await reads(id)).toMatch(/I'd |Nên /)
    const said = await say(spoken.startsWith('Bản') ? 'Ừ.' : 'Yes.')
    expect(went()).toEqual([])
    expect(said).toMatch(back)
  })
  it('and one that can be taken back goes as it did, and is said', async () => {
    const id = asks(shop, 'The beta is ready. Open it tonight?', ['Yes, open it', 'No, keep it closed'], { pick: 1 }); decisions.better(id, { pick: 1, by: 'own', sure: 0.9 })
    expect(await reads(id)).toMatch(/keep it closed/)
    await say('Yes.')
    expect(went()).toEqual(['Shop: No, keep it closed'])
  })
})

/** What stands behind a yes and is a sentence of its own: the yes does its thing, and the rest is heard as if it had been said alone, whatever the recognizer put between them. */
describe('a yes and a sentence of its own in one breath', () => {
  const ROW = 'Should the search box move to the top of the page?', YES = 'Shop: Yes, move it up'
  const between = (yes: string, rest: string): string[] => [`${yes}. ${rest[0]!.toUpperCase()}${rest.slice(1)}`, `${yes}, ${rest}`, `${yes} ${rest}`, `${yes} and ${rest}`]
  /** What the model was given to answer, behind what code did itself. */
  const left = async (words: string): Promise<{ said: string; left?: string }> => { let its: string | undefined; model = async () => { its = talk.turn()?.heard }; return { said: await say(words), left: its } }
  const QUESTIONS = ['how is Garden doing?', 'is Docs done yet?', 'thanks how is Garden doing?'].flatMap((rest) => between('Yes', rest))
  it.each([...QUESTIONS, 'Yep and is Docs done yet?', 'Yes move it up and how is Garden doing?'])('to a question of an agent: "%s"', async (words) => {
    await reads(asks(shop, ROW, ['Yes, move it up', 'No, leave it']))
    const { said, left: its } = await left(words)
    expect(went()).toEqual([YES])
    expect(said).toMatch(/^Move it up, sent to Shop\./)
    expect(its).toMatch(/Garden doing|Docs done/)
  })
  it.each([...QUESTIONS, ...between('Yes', 'how long will that take?'), ...between('Yes', 'what else is waiting?')])('to an offer: "%s"', async (words) => {
    await say('Shop could use the short title.')
    await say(words)
    expect(went()).toEqual(['Shop: use the short title'])
  })
  it.each(['tell Garden to stop.', 'ask Garden how far it is.', 'have Garden start on the summer hours.'].flatMap((rest) => between('Yes', rest)))('an order for another: "%s"', async (words) => {
    await reads(asks(shop, ROW, ['Yes, move it up', 'No, leave it']))
    const { left: its } = await left(words)
    expect(went()).toEqual([YES])
    expect(its).toMatch(/^(?:tell|ask|have) Garden/i)
  })
  it.each(between('Yes', 'Garden can start on the summer hours.'))('what another could do is asked about by itself: "%s"', async (words) => {
    await reads(asks(shop, ROW, ['Yes, move it up', 'No, leave it']))
    expect(await say(words)).toMatch(/^Move it up, sent to Shop\. Shall I tell Garden: start on the summer hours\?$/)
    expect(went()).toEqual([YES])
    await say('Yes.')
    expect(went()).toEqual([YES, 'Garden: start on the summer hours'])
  })
  it.each(['Ừ dời lên đi xong bảo Garden nghỉ.', 'Ừ, dời lên đi, rồi bảo Garden nghỉ.', 'Ừ. Bảo Garden nghỉ.', 'Ừ bảo Garden nghỉ.'])('in Vietnamese: "%s"', async (words) => {
    await reads(asks(shop, 'Ô tìm kiếm dời lên đầu trang nhé?', ['Có, dời lên', 'Không, để đó']))
    const { left: its } = await left(words)
    expect(went()).toEqual(['Shop: Có, dời lên'])
    expect(its).toMatch(/^bảo Garden nghỉ/i)
  })
  it.each([['Yes.', ['Shop: Yes, switch it']], ['No.', []]])('what is read back first keeps the rest until their "%s"', async (answer, gone) => {
    isWeighty = true
    await reads(asks(shop, 'Shall I switch the shop to the new till?', ['Yes, switch it', 'Not yet']))
    expect(await say('Yes and how is Garden doing?')).toMatch(/^Should I ask Shop to switch/)
    expect(went()).toEqual([])
    const { left: its } = await left(answer)
    expect([went(), its]).toEqual([gone, expect.stringMatching(/how is Garden doing/i)])
  })
  it.each(['Yes but keep the ones from March.', 'Yes, only for the team.', 'Yes no wait leave it.', 'Yes and is that safe?', 'Yes, but how is Garden doing with it?', 'Yes, if Garden is done.', "Yes and when it's done tell Garden.", 'Yes, but tell Garden to stop first.'])('what belongs to the yes, or turns it, is not parted from it: "%s"', async (words) => {
    await reads(asks(shop, ROW, ['Yes, move it up', 'No, leave it']))
    await say(words)
    expect(went()).not.toContain(YES)
  })
})
