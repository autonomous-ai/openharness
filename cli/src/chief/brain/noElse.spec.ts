/** "No, 60.", straight to a question whose yes cannot be taken back: a yes with something else in it. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let picks: number | undefined, does: ((turn: Answering) => Promise<unknown>) | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, clock: number, voices: number
let isStrict = false
beforeEach(async () => {
  isStrict = false
  clock = Date.now(); voices = 0; does = picks = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  reader.add('Lamp')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  // As the real judge does it: it goes by what would be done, and "No, 60." alone says nothing of that, and a no is none of it. A strict one goes by what was asked.
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ d, chosen, isLeft }) => !isLeft && /delete|\bpay\b|send it|turn (?:it|off)|xoá|xóa|trả (?:đi|hóa)|gửi/i.test(`${isStrict ? d?.spoken : ''} ${chosen}`), picks: async () => undefined })
  const modes = openMode(book); modes.set('advice')
  // The model does nothing before they are through, and one that was dropped is heard no more.
  const ask = async (_: string, { signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: Calls) => void } = {}): Promise<{ text: string; tokens: number }> => {
    onCalls?.({ all: [], whole: Promise.resolve(), begun: 0 } as unknown as Calls)
    const off = new Promise<never>((_, no) => { signal?.addEventListener('abort', () => no(new Error('dropped')), { once: true }) })
    await Promise.race([(async () => { const turn = talk.turn() as Answering | undefined; if (does && turn && (!turn.mayAct || await turn.mayAct)) await does(turn) })(), off])
    return { text: '<say>I see.</say>', tokens: 1 }
  }
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, reads: async ({ d }) => (picks === undefined ? undefined : { options: d.options.map((_, at) => (at === picks ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }), session: { ask, close: async () => {} }, log: () => {}, bears: async () => [], now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1), id = `v${++voices}`
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ perhaps: { id, text } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
const reads = async (spoken: string, options: string[]): Promise<string> => {
  const agent = reader.agents()[0]!, from = devices.clips.length
  const { id } = decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  talk.line({ touch: 'next', decision: id }); await devices.until(() => devices.clips.length > from)
  return id
}
const BACKUP: [string, string[]] = ['The nightly backup slows the computer. Turn it off?', ['Yes, turn it off', 'No, leave it on']]
const PAY: [string, string[]] = ['The printer bill of 80 euros is due. Pay it?', ['Yes, pay it', 'No, leave it']], DELETE: [string, string[]] = ['There are 40 old photos. Delete them?', ['Yes, delete them', 'No, keep them']]
const POST: [string, string[]] = ['The menu is ready. Send it to all customers?', ['Yes, send it', 'No, wait']], TRẢ: [string, string[]] = ['Hóa đơn máy in 80 euro. Trả luôn nhé?', ['Có, trả đi', 'Không, để đó']], PRINT: [string, string[]] = ['The menu has 40 dishes. Print 80 copies?', ['Yes, print them', 'No, wait']]
/** However the model takes it: their own words, the option that leaves it, or an order for that agent. */
const WAYS: Array<[string, (turn: Answering, decision: string, no: string) => Promise<unknown>]> = [
  ['their words', (turn, decision) => delivery.decide(turn, { decision, words: turn.heard })],
  ['the no', (turn, decision, no) => delivery.decide(turn, { decision, words: turn.heard, option: no })],
  ['an order', (turn) => delivery.tell(turn, { agents: ['Lamp'], message: turn.heard, words: turn.heard })]
]
const each = (all: Array<[[string, string[]], string[]]>): Array<[string, string, string[], string, (typeof WAYS)[number][1]]> => WAYS.flatMap(([way, takes]) => all.flatMap(([[spoken, options], heard]) => heard.map((one): [string, string, string[], string, (typeof WAYS)[number][1]] => [one, spoken, options, way, takes])))

it.each(each([
  [PAY, ['No, 60.', 'No, only 60.', '60, not 80.', 'No, tomorrow.']], [DELETE, ['No, 20.', 'No, the blurry ones.', "No, keep Dana's.", 'No, only the empty ones.', 'No, uh, the duplicates.']],
  [POST, ['No, to the regulars.', 'No, on Friday.']], [TRẢ, ['Không, 60.', 'Không, 60 thôi.', 'Không, mai.']]
]))('"%s" to "%s" is read back with that in it, and goes with their yes', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  const bare = heard.replace(/^(?:No|Không), (?:uh, )?|\.$/g, ''), said = await say(heard)
  expect(went()).toEqual([])
  expect(said.toLowerCase()).toContain(`lamp: ${bare.toLowerCase()}`); expect(said).toMatch(/\?$/)
  does = undefined; await say(spoken === TRẢ[0] ? 'Ừ.' : 'Yes.')
  expect(went()).toEqual([heard])
})
it.each(each([
  [PAY, ['No.', 'No, leave it.', 'No, thanks.', 'No, not yet.', 'No, too early.', 'No, call the bank first.']], [DELETE, ['No.', 'No, keep them.', "No, don't delete them."]], [POST, ['No.', 'No, wait.']], [TRẢ, ['Không.', 'Không, để đó.']],
  [PRINT, ['No, 60.', 'No, tomorrow.']]
]))('"%s" to "%s" goes at once: a no, or nothing that lasts', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  await say(heard)
  expect(went()).toHaveLength(1)
})
it.each([[PAY, 'No, tomorrow.', 'Yes.'], [POST, 'No, to the regulars.', 'Yes.'], [TRẢ, 'Không, mai.', 'Ừ.'], [BACKUP, 'No, until Friday.', 'Yes.'], [PAY, 'No 60.', 'Yes.'], [PAY, 'No, through PayPal.', 'Yes.'], [PAY, 'No, store credit.', 'Yes.'], [PAY, 'No I said 60.', 'Yes.'], [BACKUP, 'No, turn it off tomorrow.', 'Yes.']] as Array<[[string, string[]], string, string]>)('and so is what the reader of answers takes for the no: %s "%s"', async ([spoken, options], heard, yes) => {
  const id = await reads(spoken, options); picks = 1
  expect(await say(heard)).toMatch(/\?$/)
  expect(went()).toEqual([])
  picks = undefined; await say(yes)
  expect([went(), decisions.get(id)!.how]).toEqual([[heard], 'said'])
})
const PAY_: [string, string[]] = ['Pay the printer bill of 80 euros?', ['Yes, pay it', 'No, not yet']], TRẢ_: [string, string[]] = ['Trả hóa đơn in 80 euro nhé?', ['Có, trả đi', 'Không, chưa']]
const XÓA: [string, string[]] = ['Xóa 40 ảnh cũ nhé?', ['Có, xóa đi', 'Không, giữ lại']], GỬI: [string, string[]] = ['Gửi thực đơn cho mọi khách nhé?', ['Có, gửi đi', 'Không, chưa']]
it.each(each([
  [DELETE, ['No, I still need them.', 'No, I like them.', 'No, I want to look at them first.', 'No, we use them every day.', 'No, my wife wants them.', 'No, they are for the album.', 'No, those are the good ones.', 'No thanks, I like having them around.', "No, I don't know who that is."]],
  [PAY_, ['No, that is too much.', 'No, the bill is wrong.', 'No, I need to check it.', 'No, the printer is broken.', 'No, I have to ask Dana.', 'No, we never ordered that.', 'No, I cancelled that subscription.', 'No, the company pays for that.', "No, I'll call them first."]],
  [POST, ["No, don't send anything.", 'No, the prices are wrong.', "No, it isn't finished.", 'No, I want to read it again.']],
  [XÓA, ['Không, anh còn cần.', 'Không, ảnh đẹp mà.', 'Không, có ngày cần.', 'Không, cái đó của vợ anh.', 'Không, ảnh cưới của anh đấy.', 'Đừng, ảnh đẹp lắm.']], [TRẢ_, ['Không, anh trả rồi.', 'Khoan, đừng trả.', 'Không, hóa đơn sai rồi.', 'Không, trả hôm qua rồi.', 'Không, anh có đặt cái đó đâu.', 'Không, cái này lừa đảo đấy.', 'Không, công ty trả khoản đó.', 'Không, đắt quá.']],
  [GỬI, ['Không, giá sai rồi.', 'Không, đừng gửi.']]
]))('a no with its reason is a no: "%s" to "%s" goes at once', async (heard, spoken, options, _, takes) => {
  isStrict = true
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  const said = await say(heard)
  expect(said).not.toMatch(/\?/)
  expect(went()).toEqual([expect.stringMatching(/^(?:No|Không|Khoan|Đừng)/)])
})
it.each(each([[TRẢ_, ['Không, chia hai lần.', 'Không, đầu tháng ba.', 'Không, trả một nửa trước.', '60 thôi.', 'Sáu mươi thôi.']], [XÓA, ['Không, ảnh ở Huế.', 'Không, mấy tấm trùng.']], [GỬI, ['Không, thực đơn mùa đông.', 'Không, bản ngắn.', 'Không, dán lên cửa.']], [PAY_, ['No, next payday.', 'No, use the other card.', 'No, use my Visa.', '60.', 'Sixty euros.', 'Just 60.', 'Sixty, please.']]]))('"%s" to "%s" is another thing, and is read back', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  expect(await say(heard)).toMatch(/\?$/)
  expect(went()).toEqual([])
})
it.each(each([[POST, ['No, let me think.', 'No, let me read it again.', 'No, hold on a second.']], [XÓA, ['Không, để anh xem lại.']], [TRẢ_, ['Không, để anh xem lại đã.', 'Không, để tính sau.']], [GỬI, ['Không, để anh đọc lại.']]]))('"%s" to "%s" is a no for now: nothing goes, nothing is asked, and it stays open', async (heard, spoken, options, _, takes) => {
  isStrict = true
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  expect(await say(heard)).toMatch(/Lamp[^?]*$/)
  expect([went(), decisions.get(id)!.how]).toEqual([[], undefined])
})
it.each(each([[PAY_, ['No, I want you to pay it.', 'No, just pay it.', 'No, wait, pay it.', 'No, go ahead.', 'No worries, go for it.', 'No, pay.', "No, I haven't paid it yet, please do."]], [DELETE, ['No, delete them all.', 'No, I mean delete them.', "No, I'm done with them.", 'No problem, wipe them.']], [POST, ['No, do send it.', "No, it's fine, send it.", 'No, all good, go.', 'No, looks great, go for it.', "No, I'm happy with it, send it out."]], [TRẢ_, ['Không, trả đi.', 'Không, em trả luôn đi.', 'Không, thanh toán luôn đi.']]]))('"%s" to "%s" wants it: it never goes as a no, nor without being read back', async (heard, spoken, options, _, takes) => {
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  await say(heard)
  expect(went().filter((one) => one !== options[1])).toEqual([])
})
// A name in the reason had made it words for that one: the no was lost, and the same question was put again.
it.each(each([[DELETE, ['No, Harbor is using them.', 'No, Harbor still needs them.', 'No, Clover needs it first.', "No, they are Harbor's.", 'No, I promised them to Harbor.', 'No, Harbor and Clover use them every day.', "No, Harbor hasn't seen them yet.", 'No, Harbor found a mistake in it.', 'No, Harbor made them.', 'No, Harbor is not done with it.']], [PAY_, ['No, Harbor already paid it.', 'No, Clover said it is wrong.']], [XÓA, ['Không, Sóng đang dùng.', 'Không, Sóng còn cần.', 'Không, Harbor chưa xem.', 'Không, của Harbor mà.']], [TRẢ_, ['Không, Sóng trả rồi.']]]))('a no with another agent in its reason is a no: "%s" to "%s" goes at once', async (heard, spoken, options, _, takes) => {
  isStrict = true
  for (const one of ['Harbor', 'Clover', 'Sóng']) reader.add(one)
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  expect(await say(heard)).not.toMatch(/\?/)
  expect(devices.sends.map(({ agentId, text }) => [reader.agents().find((one) => one.id === agentId)?.name, text.split('\n')[0]])).toEqual([['Lamp', expect.stringMatching(/^(?:No|Không)/)]])
})
it.each(each([[DELETE, ['No, Harbor.', 'No, ask Harbor.', 'No, Harbor should do it.', 'No, let Harbor do it.', 'No, tell Harbor to do it.']], [XÓA, ['Không, bảo Sóng đi.', 'Không, để Sóng làm.']]]))('"%s" to "%s" is of the other agent, and no reason', async (heard, spoken, options, _, takes) => {
  for (const one of ['Harbor', 'Clover', 'Sóng']) reader.add(one)
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  await say(heard)
  expect(went().filter((one) => one === heard.replace(/\.$/, '') || one === heard)).toEqual([])
})
const LEAVE: [string, string[]] = ['The printer bill of 80 euros is due. Pay it?', ['Yes, pay it', 'No, leave the bill']]
it.each(each([[LEAVE, ['No, wait.', 'Wait.', 'No, wait a minute.', 'No, please wait.', 'No, hold on.']], [DELETE, ['No, wait.']], [TRẢ, ['Không, khoan.', 'Không, từ từ.', 'Không, khoan đã.', 'Không, đợi chút.']]]))('"%s" to "%s" is to wait: nothing goes, nothing is asked, and it stays open', async (heard, spoken, options, _, takes) => {
  isStrict = true
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  expect(await say(heard)).not.toMatch(/(?:Pay|Delete|Trả)[^?]*\?/)
  expect(went()).toEqual([])
  expect([undefined, 'later']).toContain(decisions.get(id)!.how)
})
it.each(['No, wait.', 'No, wait a minute.', 'No, let me think.'])('nor where the reader of answers takes "%s" for the no', async (heard) => {
  const id = await reads(...LEAVE); picks = 1
  expect(await say(heard)).not.toMatch(/Pay[^?]*\?/)
  expect([went(), decisions.get(id)!.how]).toEqual([[], undefined])
})
it.each(each([[PAY_, ['No, send it to Harbor.', 'No, give it to Harbor.']], [GỬI, ['Không, gửi cho Harbor thôi.', 'Không, đưa cho Harbor.']]]))('"%s" to "%s": the other half is not dropped, they are asked about that one', async (heard, spoken, options, _, takes) => {
  reader.add('Harbor')
  const id = await reads(spoken, options); does = (turn) => takes(turn, id, options[1]!)
  expect(await say(heard)).toMatch(/Harbor[^?]*\?$/)
  expect(devices.sends.filter(({ agentId }) => reader.agents().find((one) => one.id === agentId)?.name === 'Harbor')).toEqual([])
})
