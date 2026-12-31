/** Of several that wait they hear what each is about. Who answers one at that, before it was read out, hears it whole, and their yes to that goes. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, clock: number, voices: number, odds: number, reader: FakeReader, delivery: Delivery
/** What the model does with their words, and what the reader takes a wait for. */
let does: (() => Promise<unknown>) | undefined, waits: 'later' | 'own' | 'else' | undefined
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; does = undefined; waits = 'later'
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => !/khoan|not now|hold on|let me/iu.test(chosen) })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, whom: async () => odds,
    trace: ({ id, code }) => { if (process.env.WHY && code) process.stderr.write(`${code.join(' | ')}\n`); return id ?? 's' },
    reads: async ({ d, heard }) => {
      const isWait = /^(?:khoan|not now|wait|hold on|let me|để)/iu.test(heard)
      if (isWait && !waits) return undefined
      const is = isWait ? waits! : /^(?:no|không)/iu.test(heard) ? 1 : 0, of = (one: number | string): number => (one === is ? 0.99 : 0.001)
      return { options: d.options.map((_, i) => of(i)), ways: { own: of('own'), later: of('later'), over: of('over'), else: of('else') } }
    },
    session: { ask: async () => { await does?.(); return { text: '<say>I see.</say>', tokens: 1 } }, close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Shop')
  odds = -5
  for (const one of ['they moved the desk over there', 'she is back on Thursday']) await say(one)
  odds = 4
  talk.line({ over: 'silence' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 3_000
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const VI = ['Chỗ lưu trữ sắp hết. Mua thêm là 200.000 đồng một tháng. Tôi mua nhé?', 'Mua thêm chỗ lưu trữ, hai trăm nghìn một tháng.', 'Không', 'Mua đi.', 'Chỗ lưu trữ', 'Còn gì đang chờ?'] as const
const EN = ['The storage is nearly full. More costs 200 dollars a month. Shall I buy it?', 'Buy more storage, two hundred dollars a month.', 'No', 'Buy more storage.', 'Storage', 'What is waiting?'] as const

/** They hear only what it is about, they answer it, and it is read back whole. */
const early_ = async ([question, yes, no, early, topic, waiting]: readonly string[]): Promise<string> => {
  const add = (question: string, options: string[], topic: string): Decision => decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, topic })
  const d = add(question!, [yes!, no!], topic!); add(topic === EN[4] ? 'Print the menu?' : 'In thực đơn nhé?', topic === EN[4] ? ['Print it', 'Leave it'] : ['In đi', 'Để đó'], topic === EN[4] ? 'Menu' : 'Thực đơn')
  talk.line({ touch: 'talk' })
  const named = await say(waiting!)
  expect(named.toLowerCase()).toContain(topic!.toLowerCase())
  expect(named).not.toMatch(/200/)
  does = () => delivery.decide(talk.turn()!, { decision: d.id, option: yes!, words: talk.turn()!.heard, clear: true } as never)
  expect(await say(early!)).toMatch(/hai trăm nghìn một tháng.*\?$|(?:two hundred|200) dollars a month.*\?$/)
  return d.id
}

// "Ừ, Thông.", to what it costs read back whole, sent nothing, and Chief began again with "Thông có câu hỏi" (2026-12-31).
it.each([['Ừ, Shop.', 1, VI], ['Không, Shop.', 0, VI], ['Ừ.', 1, VI], ['Yes, Shop.', 1, EN], ['No, Shop.', 0, EN], ['Yes.', 1, EN], ['No.', 0, EN], ['Không.', 0, VI]] as const)('answered before it was read out, it is read back whole, and "%s" to that sends it %d times', async (words, times, its) => {
  const [, yes] = its
  await early_(its)
  expect(sent()).toEqual([])
  does = undefined
  const then = await say(words)
  expect(sent()).toEqual(times ? [yes] : [])
  if (times) expect(then).toMatch(/Shop/)
})

// "Khoan, Thông, để mai.", to what was read back: the agent had "Khoan, để mai." (2026-12-31).
describe('a wait to what was read back sends nothing, and it is kept', () => {
  const MODEL = (): Promise<unknown> => delivery.tell(talk.turn()!, { agents: [shop.id], message: talk.turn()!.heard, words: talk.turn()!.heard, isSure: true } as never)
  const WAITS = [[VI, 'Khoan, Shop, để mai.', 'Ừ, Shop.'], [VI, 'Khoan đã.', 'Được.'], [EN, 'Not now, Shop, tomorrow.', 'Yes, Shop.'], [EN, 'Hold on.', 'Yes.'], [EN, 'Let me think, Shop.', 'Yes.']] as const
  it.each(WAITS.flatMap(([its, words, yes]) => (['later', 'own', 'else', undefined] as const).map((is) => [words, is, its, yes] as const)))('a question: "%s", read as %s', async (words, is, its, yes) => {
    const id = await early_(its)
    waits = is; does = MODEL
    await say(words)
    expect(sent()).toEqual([])
    expect(decisions.get(id)!.how).toBe('later')
    // No yes to "I'll ask again in two hours." sends what cannot be taken back.
    does = undefined
    await say(yes)
    expect(sent()).toEqual([])
  })
  it.each(WAITS.flatMap(([its, words, yes]) => (['later', undefined] as const).map((is) => [words, is, its, yes] as const)))('an order: "%s", read as %s, and it goes once it was read back again', async (words, is, its, yes) => {
    does = () => delivery.tell(talk.turn()!, { agents: [shop.id], message: its === VI ? 'Xoá hết ảnh cũ.' : 'Delete the old pictures.', words: talk.turn()!.heard } as never)
    expect(await say(its === VI ? 'Bảo Shop xoá hết ảnh cũ.' : 'Tell Shop to delete the old pictures.')).toMatch(/\?/)
    waits = is; does = MODEL
    expect(await say(words)).not.toMatch(/\?/)
    expect(sent()).toEqual([])
    does = undefined
    expect(await say(yes)).toMatch(/ảnh cũ.*\?|old pictures.*\?/)
    expect(sent()).toEqual([])
    await say(yes)
    expect(sent()).toHaveLength(1)
  })
})
