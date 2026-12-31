/** An answer that is asked back says what it is for and whom it goes to, and a question that they have answered is not read out as if it still waited. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let odds = 0.95, reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, mill: ChiefAgent, docs: ChiefAgent, reply: string, takes: number | undefined, voices: number, clock: number, asked: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; reply = 'I see.'; takes = undefined; asked = 0; odds = 0.95
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill, docs] = ['Mill', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, now, session: { ask: async () => { asked++; return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
    reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? odds : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
  })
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
type Asked = Pick<Decision, 'spoken' | 'options' | 'topic'>
const add = (of: Asked, agent = mill): Decision => { clock += 30_000; return decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', of.spoken).n, question: of.spoken, facts: [], pick: 0, why: '', yes: 0, no: 1, ...of } as Parameters<Decisions['add']>[0]) }
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const SHELF: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }, GATE: Asked = { topic: 'Fair gate', spoken: 'Fair gate: yellow ribbons or paper stars?', options: ['Yellow ribbons', 'Paper stars'] }, LAMP: Asked = { topic: 'Porch lamp', spoken: 'Porch lamp: a round shade or a square one?', options: ['A round shade', 'A square shade'] }
const KE: Asked = { topic: 'Kệ cửa sổ', spoken: 'Kệ cửa sổ: bình gốm hay thuyền gỗ?', options: ['Bình gốm', 'Thuyền gỗ'] }, CONG: Asked = { topic: 'Cổng hội chợ', spoken: 'Cổng hội chợ: ruy băng vàng hay sao giấy?', options: ['Ruy băng vàng', 'Sao giấy'] }

const read = async (d: Decision): Promise<void> => { talk.line({ touch: 'next', decision: d.id }); await devices.says() }

it.each([[GATE, 'Those that you fold, I guess.', 'Paper stars for the fair gate, to Mill?'], [CONG, 'Chắc cái gấp được.', 'Sao giấy cho cổng hội chợ, gửi Mill nhé?']] as Array<[Asked, string, string]>)('what is asked back names both: %j "%s"', async (of, heard, back) => {
  await read(add(of)); takes = 1; odds = 0.4
  const said = await say(heard)
  expect([said, sent()]).toEqual([back, []])
  await say(of === GATE ? 'Yes.' : 'Ừ.')
  expect(sent()).toEqual([of.options[1]])
})
it('a question of one agent that has its answer is not read out as if it waited', async () => {
  await read(add(GATE)); await say('Paper stars.')
  expect(sent()).toEqual(['Paper stars'])
  expect(await say("Read me Mill's question.")).toBe('Mill has your answer: paper stars.')
  expect(devices.sends).toHaveLength(1)
})
it('and one that still waits is', async () => {
  await read(add(GATE)); await say('Paper stars.'); add(SHELF)
  expect(await say("Read me Mill's question.")).toBe(SHELF.spoken)
})
