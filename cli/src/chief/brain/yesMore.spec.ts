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
