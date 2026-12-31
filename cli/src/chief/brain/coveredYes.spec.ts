/** Where others are about a question of an agent's stays covered ("Thông có câu hỏi. Nghe luôn nhé?"). Who answers it before it was read out hears it whole, and their yes to that goes. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, decisions: Decisions, talk: Talk, shop: ChiefAgent, clock: number, voices: number, odds: number, reader: FakeReader
/** What the model takes their words for. */
let gives: { decision: string; option: string } | undefined
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; gives = undefined
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices, lasts: async () => true })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, whom: async () => odds,
    trace: ({ id, code }) => { if (process.env.WHY && code) process.stderr.write(`${code.join(' | ')}\n`); return id ?? 's' },
    reads: async ({ d, heard }) => { const no = /^(?:no|không)/iu.test(heard); return { options: d.options.map((_, i) => ((i === 1) === no ? 0.99 : 0.001)), ways: { own: 0, later: 0, over: 0, else: 0 } } },
    session: { ask: async () => { if (gives) await delivery.decide(talk.turn()!, { ...gives, words: talk.turn()!.heard, clear: true } as never); return { text: '<say>I see.</say>', tokens: 1 } }, close: async () => {} },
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
const VI = ['Chỗ lưu trữ sắp hết. Mua thêm là 200.000 đồng một tháng. Tôi mua nhé?', 'Mua thêm chỗ lưu trữ, hai trăm nghìn một tháng.', 'Không', 'Mua đi.', 'Shop có câu hỏi. Nghe luôn nhé?'] as const
const EN = ['The storage is nearly full. More costs 200 dollars a month. Shall I buy it?', 'Buy more storage, two hundred dollars a month.', 'No', 'Buy more storage.', 'Shop has a question for you. Want to hear it?'] as const

// "Ừ, Thông.", to what it costs read back whole, sent nothing, and Chief began again with "Thông có câu hỏi" (2026-12-31).
it.each([['Ừ, Shop.', 1, VI], ['Không, Shop.', 0, VI], ['Ừ.', 0, VI], ['Yes, Shop.', 1, EN], ['No, Shop.', 0, EN], ['Yes.', 0, EN]] as const)('answered before it was read out, it is read back whole, and "%s" to that sends it %d times', async (words, times, [question, yes, no, early, covered]) => {
  const d = decisions.add({ kind: 'ship', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options: [yes, no], facts: [], spoken: question, pick: 0, why: '', isPrivate: false, yes: 0, no: 1 }), from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  expect(devices.clips.at(-1)!.text).toBe(covered)
  gives = { decision: d.id, option: yes }
  expect(await say(early)).toMatch(/hai trăm nghìn một tháng.*“ừ, Shop”|(?:two hundred|200) dollars a month.*“yes, Shop\.”/)
  expect(sent()).toEqual([])
  gives = undefined
  const then = await say(words)
  expect(sent()).toEqual(times ? [yes] : [])
  if (times) expect(then).toMatch(/Shop/)
  expect(then).not.toBe(covered)
})
