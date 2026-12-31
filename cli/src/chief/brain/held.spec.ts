/** What Chief read back is held as it is: a plain yes sends that, and just that, once (second.ts, deliver.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { asTold } from './ownOffer.js'
import { limitsIt } from './second.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number, isWeighty: boolean
/** What the model does with their words, and what it says. */
let model: (() => Promise<unknown>) | undefined, reply: string
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; isWeighty = false; model = undefined; reply = 'I see.'
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async (going, signal) => isWeighty || await lastsByWords(going, signal) })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now, whom: async () => odds, bears: async () => [] })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Docs')
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** Chief's last word is out, and a moment after it they have said this. */
const say = async (text: string, after = 2_000): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += after
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const people = async (): Promise<void> => { odds = -5; for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one)).toBe(''); odds = 4; talk.line({ over: 'silence' }) }
const ask = async (spoken: string, yes: string, no = 'No'): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', spoken).n, question: spoken, options: [yes, no], facts: [], spoken, pick: 0, why: '', isPrivate: false, yes: 0, no: 1 })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
const decides = (d: Decision, option?: string): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: true, ...(option && { option }) }) } }
const tells = (message: string): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Docs'], message, words: turn.heard }) } }

/** [asks], the agent's yes, what they say, what is read back, and what goes. */
const ANSWERS: Array<[asks: string, yes: string, says: string, back: RegExp, goes: RegExp]> = [
  ['The shop page is done. Shall I publish it for everyone?', 'Publish the shop page, but hide the prices.', 'Yes, but hide the prices.', /publish it for everyone, but hide the prices\?/, /hide the prices/],
  ['The build stops at the licence check. I would delete the check for tonight. Shall I?', 'Delete the licence check for the build.', 'Yes, delete it.', /delete the licence check/i, /delete/i],
  ['Thực đơn mới xong rồi. Tôi đăng lên trang chủ cho khách xem nhé?', 'Đăng thực đơn mới lên trang chủ.', 'Ừ, đăng luôn đi em.', /đăng (?:thực đơn mới )?lên trang chủ/i, /đăng/i],
  ['Quét xong rồi. Lệnh dọn sẽ xóa các ảnh trùng, không lấy lại được. Chạy lệnh dọn luôn không?', 'Chạy lệnh dọn, tức là xóa các ảnh trùng.', 'Ừ, chạy đi.', /xóa các ảnh trùng/i, /chạy/i],
  ['Bản cũ còn nằm ở máy chủ. Tôi xóa bản cũ luôn nhé?', 'Xóa bản cũ trên máy chủ.', 'Ừ, xóa đi em.', /xóa bản cũ/i, /xóa/i],
]
describe('an answer that was read back', () => {
  it.each(ANSWERS)('"%s" (%s), "%s": goes at a plain yes', async (asks, yes, says, back, goes) => {
    const isVi = /[ăđơư]/.test(asks)
    decides(await ask(asks, yes, isVi ? 'Không' : 'No'))
    expect([await say(says), sent()]).toEqual([expect.stringMatching(back), []])
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it.each(ANSWERS)('among others "%s" (%s), "%s": goes at the yes with the name', async (asks, yes, says, back, goes) => {
    const isVi = /[ăđơư]/.test(asks)
    await people()
    decides(await ask(asks, yes, isVi ? 'Không' : 'No'))
    expect([await say(says), sent()]).toEqual([expect.stringMatching(back), []])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([])
    await say(isVi ? 'Ừ, Docs.' : 'Yes, Docs.')
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it('where only the judge knows that it cannot be taken back', async () => {
    isWeighty = true
    await ask('Phần sau là của nhóm khác làm, tôi chưa rõ nó đổi gì. Chạy luôn phần sau nhé?', 'Chạy luôn phần sau.', 'Không')
    expect([await say('Chạy luôn đi.'), sent()]).toEqual([expect.stringMatching(/chạy luôn phần sau/i), []])
    await say('Ừ.')
    expect(sent()).toEqual([expect.stringMatching(/chạy luôn/i)])
  })
  it('where the model took their words for an option', async () => {
    const d = await ask('The copy is done. I would delete the old folder after it. Nobody has another one. Okay?', 'Delete the old folder once it is copied.')
    decides(d, 'Delete the old folder once it is copied.')
    expect([await say('Sure, it is only in the way.'), sent()]).toEqual([expect.stringMatching(/delete the old folder once it is copied/i), []])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/delete the old folder/i)])
  })
})

describe('an order that was read back', () => {
  it.each([
    ['Nhờ Docs đăng bản nháp lên trang thử thôi.', 'Đăng bản nháp lên trang thử thôi.', 'Ừ.', /đăng bản nháp lên trang thử thôi/i],
    ['Tell Docs to publish only the draft page.', 'Publish only the draft page.', 'Yes.', /publish only the draft page/i],
  ])('"%s" goes at a plain yes', async (order, message, yes, goes) => {
    tells(message)
    expect([await say(order), sent()]).toEqual([expect.stringMatching(goes), []])
    await say(yes)
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
})

describe('what is held goes at nothing else', () => {
  const back = async (): Promise<void> => { await ask('The shop page is done. Shall I publish it for everyone?', 'Publish the shop page, but hide the prices.'); await say('Yes, but hide the prices.'); expect(sent()).toEqual([]) }
  it.each(['No.', 'No, leave it.', 'Wait.', 'What does it cost?', 'Yes, but not the photos.', 'Not yet.'])('"%s" sends nothing', async (words) => {
    await back(); await say(words)
    expect(sent()).toEqual([])
  })
  it('a yes that is heard twice sends it once', async () => {
    await back(); await say('Yes.'); await say('Yes.')
    expect(sent()).toHaveLength(1)
  })
  it('an order for another agent in between takes it away', async () => {
    await back()
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Use the blue cover.', words: turn.heard }) }
    await say('Tell Shop to use the blue cover.')
    model = undefined
    const had = sent().length
    await say('Yes.')
    expect(sent().slice(had).filter((one) => /prices|publish/i.test(one))).toEqual([])
  })
  it('another question in between takes it away', async () => {
    await back()
    await ask('The start page is bright. Use the dark one?', 'Use the dark one.')
    await say('Yes.')
    expect(sent().filter((one) => /prices|publish/i.test(one))).toEqual([])
  })
  it('the newest one that was read back is the one that goes', async () => {
    await back()
    await say('Yes, but only for members.')
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/hide the prices.*only for members/i)])
  })
  it('its agent is gone', async () => {
    await back()
    reader.change?.(docs, { state: 'gone' })
    await say('Yes.')
    expect(sent().length).toBeLessThan(2)
  })
})

describe('what Chief asks back is what their yes is to', () => {
  const doubts = (d: Decision, option?: string): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: false, ...(option && { option }) }) } }
  it.each([
    ['Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'yeah lose it but only for the small screens', 'Use a lighter font, but only on small screens?', 'Yes.', /only on small screens/],
    ['Có thêm mục ghi chép vào phiếu không?', 'Thêm mục ghi chép vào phiếu.', 'Có, nhưng đừng bắt buộc phải điền.', 'Thêm mục ghi chép, nhưng không bắt buộc điền nhé?', 'Ừ.', /không bắt buộc điền/],
  ])('"%s", "%s": the limit stands in it, and goes', async (asks, yes, says, back, sure, goes) => {
    doubts(await ask(asks, yes, 'Để như cũ.'), yes); reply = back
    expect([await say(says), sent()]).toEqual([expect.stringMatching(goes), []])
    model = undefined; await say(sure)
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it.each([
    ['Lá muốn lưu bản nháp mỗi phút một lần. Được không?', 'Lưu bản nháp mỗi phút một lần.', 'Năm phút một lần thôi.', 'Năm phút một lần thay vì mỗi phút, nhé?', 'Ừ.', /năm phút một lần thay vì mỗi phút/i],
    ['Lá muốn ẩn các dòng trống trong bảng. Ẩn nhé?', 'Ẩn các dòng trống trong bảng.', 'ẩn đi nhưng dữ lại dòng tổng', 'Ẩn các dòng trống, nhưng giữ lại dòng tổng nhé?', 'Ừ.', /giữ lại dòng tổng/],
    ['Harbor wants to save the draft every minute. Okay?', 'Save the draft every minute.', 'Five minutes is enough.', 'Save the draft every five minutes instead?', 'Yes.', /every five minutes instead/],
  ])('"%s", "%s": the model asked it in words alone', async (asks, yes, says, back, sure, goes) => {
    await ask(asks, yes, 'Để như cũ.'); reply = back
    expect([await say(says), sent()]).toEqual([expect.stringMatching(goes), []])
    await say(sure)
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it('where the model says nothing of the limit, their own words are said back, and go', async () => {
    const d = await ask('Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'Keep the font.')
    doubts(d, d.options[0]); reply = 'Which one?'
    expect([await say('yeah lose it but only for the small screens'), sent()]).toEqual([expect.stringMatching(/only for the small screens/), []])
    model = undefined; await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/only for the small screens/)])
  })
  it.each([
    ['Use a lighter font, but only for the small screens?', /lighter font, but only for the small screens/i],
    ['Use a lighter font, or keep it?', /only for the small screens/i],
  ])('the model cannot say which it is, and asks "%s": with their limit in it, one yes is enough', async (asks, goes) => {
    const d = await ask('Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'Keep the font.')
    doubts(d); reply = asks
    expect([await say('yeah lose it but only for the small screens'), sent()]).toEqual([expect.stringMatching(goes), []])
    model = undefined; await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it('nor is a yes made of words that begin with none', async () => {
    const d = await ask('Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'Keep the font.')
    doubts(d); reply = 'Which one?'
    await say('no lose it but only for the small screens')
    model = undefined; await say('Yes.')
    expect(sent().filter((one) => /^Use a lighter font/.test(one))).toEqual([])
  })
  it.each([['Sure, they only take up space.', false], ['yeah lose it but only for the small screens', true], ['Có, nhưng đừng bắt buộc phải điền.', true], ['Yes, only for members', true], ['Ừ, chỉ tốn chỗ thôi mà.', true]])('"%s" holds a limit: %s', (words, holds) => { expect(limitsIt(words)).toBe(holds) })
  it('a reason beside their yes is no limit: what is read back names all that would be done', async () => {
    const d = await ask('The copy is done. I would delete the old folder after it. Nobody has another one. Okay?', 'Delete the old folder once it is copied.')
    doubts(d, d.options[0]); reply = 'Delete the old folder?'
    expect([await say('Sure, it only takes up space.'), sent()]).toEqual([expect.stringMatching(/delete the old folder once it is copied/i), []])
    model = undefined; await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/delete the old folder/i)])
  })
  it.each([
    ['Save it every five minutes, not every one, yes?', 'en', 'Save it every five minutes, not every one'],
    ['So you mean only the big ones?', 'en', 'Only the big ones'],
    ['Thêm ô ghi chú, nhưng để trống cũng được — đúng ý chưa?', 'vi', 'Thêm ô ghi chú, nhưng để trống cũng được'],
    ['Thêm ô ghi chú, nhưng không bắt buộc điền — đúng ý chứ?', 'vi', 'Thêm ô ghi chú, nhưng không bắt buộc điền'],
    ['Năm phút một lần, thay vì mỗi phút — vậy nhé?', 'vi', 'Năm phút một lần, thay vì mỗi phút'],
    ['Which months do you mean?', 'en', undefined], ['By month, or by week?', 'en', undefined], ['Should it be once a day?', 'en', undefined], ['Tháng nào vậy?', 'vi', undefined], ['Theo mùa hay theo tháng?', 'vi', undefined],
  ] as const)('a yes to "%s" says (%s) %s', (question, tongue, told) => { expect(asTold(question, tongue)).toBe(told) })
  it.each(['No.', 'No, every ten.', 'Wait.'])('"%s" to it sends no yes to it', async (words) => {
    await ask('Harbor wants to save the draft every minute. Okay?', 'Save the draft every minute.', 'Keep it as it is.'); reply = 'Save the draft every five minutes instead?'
    await say('Five minutes is enough.'); reply = 'I see.'; await say(words)
    expect(sent().filter((one) => /every five minutes instead|every minute/.test(one))).toEqual([])
  })
})

describe('what was no yes', () => {
  it.each(['không không dùng dữ liệu mẫu', 'không dùng dữ liệu mẫu', 'Không, không dùng dữ liệu mẫu.'])('"%s" is never read back as the contrary', async (words) => {
    decides(await ask('Lá muốn dùng dữ liệu mẫu để thử trang thanh toán. Cho dùng nhé?', 'Dùng dữ liệu mẫu để thử trang thanh toán.', 'Không dùng dữ liệu mẫu để thử trang thanh toán.'))
    expect(await say(words)).not.toMatch(/bảo docs (?!không)[^?]*dùng dữ liệu mẫu/i)
    await say('Ừ.')
    expect(sent().filter((one) => !/không/i.test(one))).toEqual([])
  })
  it('and a yes with the same words behind it is still one', async () => {
    decides(await ask('Lá muốn dùng dữ liệu mẫu để thử trang thanh toán. Cho dùng nhé?', 'Dùng dữ liệu mẫu để thử trang thanh toán.', 'Không dùng dữ liệu mẫu để thử trang thanh toán.'))
    await say('Ừ, dùng dữ liệu mẫu.')
    if (!sent().length) await say('Ừ.')
    expect(sent()).toEqual([expect.stringMatching(/^(?!.*không).*dùng dữ liệu mẫu/i)])
  })
  it.each([
    ['Lá muốn tách sổ ra theo từng mùa. Tách nhé?', 'Tách sổ theo từng mùa.', 'Theo mùa, xuân, hạ, thu, hay là theo tháng ta.'],
    ['Harbor wants to split the book by season. Split it?', 'Split the book by season.', 'By season, spring, summer, or by month, hmm.'],
  ])('"%s", "%s": thinking aloud between two ways goes to nobody', async (asks, yes, words) => {
    await ask(asks, yes, 'Để như cũ.')
    await say(words)
    expect(sent()).toEqual([])
  })
  it.each(['Ask Mia.', 'Leave it to Mia.'])('"%s" hands it over as before', async (words) => {
    await ask('Harbor wants to split the book by season. Split it?', 'Split the book by season.')
    await say(words)
    expect(sent()).toEqual([expect.stringMatching(/Mia/)])
  })
  it('"only once" is a whole limit', async () => {
    await ask('Should the clock make a sound at the end?', 'Have the clock make a sound at the end.')
    expect(await say('Yes, a short one, and only once.')).not.toMatch(/only heard/)
    if (!sent().length) await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/a short one, and only once/)])
  })
})

describe('a question that says nothing by itself', () => {
  const tapped = async (spoken: string): Promise<string> => { const from = devices.clips.length; await ask(spoken, 'Do it.'); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }
  it.each([
    ['The import works. I would remove the spare list after it. Okay?', 'I would remove the spare list after it. Okay?'],
    ['The build stops at the font check. I would skip the check for tonight. Shall I?', 'I would skip the check for tonight. Shall I?'],
    ['Lá muốn lưu bản nháp mỗi phút một lần. Được không?', 'Lá muốn lưu bản nháp mỗi phút một lần. Được không?'],
    ['Harbor wants a smaller picture for the list. Try it?', 'Harbor wants a smaller picture for the list. Try it?'],
    ['Nến muốn tách sổ theo từng mùa. Tách nhé?', 'Nến muốn tách sổ theo từng mùa. Tách nhé?'],
  ])('"%s"', async (spoken, said) => { expect(await tapped(spoken)).toBe(said) })
  it.each([
    ['The new page is ready. Shall I publish it for everyone?', 'Shall I publish it for everyone?'],
    ['The draft is done. Use the dark cover?', 'Use the dark cover?'],
    ['Bản nháp xong rồi. Dùng bìa xanh nhé?', 'Dùng bìa xanh nhé?'],
  ])('"%s" stays short', async (spoken, said) => { expect(await tapped(spoken)).toBe(said) })
  it('among others it has the name before it', async () => {
    await people()
    expect(await tapped('The import works. I would remove the spare list after it. Okay?')).toBe('Docs asks: I would remove the spare list after it. Okay?')
  })
})

describe('asked for whom, a yes with the name is the answer', () => {
  it.each([
    ['bảo đốc xóa bản nháp cũ đi', 'Cậu muốn bảo ai xóa bản nháp cũ, Docs hay Shop?', 'Ừ, Docs.', 'Ừ, Docs.', /xóa bản nháp cũ/],
    ['tell dogs to delete the old draft', 'Who should delete the old draft, Docs or Shop?', 'Yes, Docs.', 'Yes, Docs.', /delete the old draft/],
  ])('among others "%s", "%s"', async (order, whom, name, yes, goes) => {
    await people(); reply = whom
    expect(await say(order)).toBe(whom)
    tells(order.replace(/^(?:bảo đốc|tell dogs to) /, ''))
    expect(await say(name)).not.toMatch(/^(?:Để xác nhận|To confirm)/)
    if (!sent().length) await say(yes)
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
})
