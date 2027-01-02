/** What Chief read back is held as it is: a plain yes sends that, and just that, once (second.ts, deliver.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { askedIn, asTold, isRemark } from './ownOffer.js'
import { limitsIt } from './second.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** What the model says stands in what it was told. */
let isBorne = false, isAnswered = true, judged: Array<{ heard: string; said: string }> = []
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number, isWeighty: boolean, isPuzzled: boolean
/** The option that the reader of answers takes their words for. */
let reads: number | 'over' | 'later' | 'own' | undefined
/** What the model does with their words, and what it says. */
let model: (() => Promise<unknown>) | undefined, reply: string
/** What the judge of telling says: now, or that it is to wait. */
let settles: 'send' | 'hold' | 'later' | 'open' | 'unsure'
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; isWeighty = isPuzzled = isBorne = false; isAnswered = true; judged = []; model = undefined; reply = 'I see.'; reads = undefined; settles = 'send'
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ isNamed }) => isNamed === true || isWeighty, settles: async ({ said }) => (isPuzzled && /quiet|im lặng/iu.test(said) ? 'unsure' : settles) })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: reply && `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now, whom: async () => odds, reads: async ({ d }) => (reads === undefined ? undefined : { options: d.options.map((_, i) => (i === reads ? 0.97 : 0.01)), ways: { own: reads === 'own' ? 0.97 : 0.005, later: reads === 'later' ? 0.97 : 0.005, over: reads === 'over' ? 0.97 : 0.005, else: 0.005 } }), bears: async ({ sentences }) => (isBorne ? [...sentences] : []), tells: async (one) => { judged.push(one); return isAnswered } })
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
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', spoken).n, question: spoken, options: [yes, no], facts: [], spoken, pick: 0, why: '', yes: 0, no: 1 })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
/** The one that asked is told who does it instead, in one plain line, and that is no order. */
const KNOWS = /^Shop (?:takes care of it|lo việc này)\.\n/, orders = (): typeof devices.sends => devices.sends.filter(({ text }) => !KNOWS.test(text)), toldSo = (): string[] => devices.sends.filter(({ text }) => KNOWS.test(text)).map(({ agentId }) => reader.agent(agentId)!.name)
const sent = (): string[] => orders().map((one) => one.text.split('\n')[0]!)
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
// "Correct." behind "Told Docs" had been the answer to what Docs had asked two orders before: the reader took it for a yes, and nothing had been asked (walk 2212).
it.each([['Yes.', 0], ['Yeah, go ahead.', 0], ['Do it.', 0], ['Sure.', 0], ['Okay.', 0], ['No.', 1]] as const)('"%s" right behind something else that went is no answer to an older question, whatever the reader says', async (words, option) => {
  const d = await ask('The painters asked about Gate 1. Shall it tell them the date?', 'Yes, tell them', 'No, leave them')
  for (const name of ['Shop', 'Docs']) {
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: [name], message: 'Use the short title.', words: turn.heard }) }
    expect(await say(`Tell ${name} to use the short title.`)).toMatch(/^(?:\[\w+\] )?Told/)
  }
  model = undefined; reads = option; expect(await say(words)).toMatch(/\?$/)
  expect([devices.sends.length, decisions.get(d.id)!.how]).toEqual([2, undefined])
})
// "Correct." says that what they heard is so: to be asked the older question again at each of those is one question too many.
it.each(['Correct.', 'Right.', "That's right.", 'Exactly.', 'Đúng rồi.'].flatMap((words) => [0, undefined].map((read) => [words, read] as const)))('"%s" right behind something else that went is for what they heard, and gets no word, be it read as %s', async (words, read) => {
  const d = await ask('The painters asked about Gate 1. Shall it tell them the date?', 'Yes, tell them', 'No, leave them')
  model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Use the short title.', words: turn.heard }) }
  expect(await say('Tell Shop to use the short title.')).toMatch(/^(?:\[\w+\] )?Told/); model = undefined; reads = read; reply = 'I see.'
  expect([await say(words), devices.sends.length, decisions.get(d.id)!.how]).toEqual(['', 1, undefined])
})
// "Forget it." behind "Told docs" had told site that its question of before is not needed any more (walk 2212).
it.each((['Forget it.', 'Never mind.', 'Skip it.', 'Leave it.', 'Drop it.', 'Cancel that.', "Don't bother.", 'Scrap that.', 'No, leave it.', 'Bỏ đi.', 'Thôi khỏi.'] as const).flatMap((words) => (['over', 1, 'later', undefined] as const).map((read) => [words, read] as const)))('"%s" right behind something else that went lets go of no older question, be it read as %s', async (words, read) => {
  const d = await ask('The painters asked about Gate 1. Shall it tell them the date?', 'Yes, tell them', 'No, leave them')
  model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Use the short title.', words: turn.heard }) }
  expect(await say('Tell Shop to use the short title.')).toMatch(/^(?:\[\w+\] )?Told/); model = undefined; reads = read
  const said = await say(words)
  expect([devices.sends.filter(({ agentId }) => agentId === docs.id).map(({ text }) => text), decisions.get(d.id)!.how, said !== '']).toEqual([[], undefined, true])
})
it.each([['Yes.', 0], ['No.', 1]] as const)('"%s" to the question itself is one', async (words, option) => {
  const d = await ask('The painters asked about Gate 1. Shall it tell them the date?', 'Yes, tell them', 'No, leave them')
  reads = option; await say(words); expect(decisions.get(d.id)!.how).toBe('said')
})
const ANH_ = ['Docs tìm thấy bốn mươi ảnh trùng. Xoá luôn không?', 'Xoá bốn mươi ảnh trùng.', 'Giữ lại ảnh trùng.'] as const, tongueVi = (words: string): boolean => /^(?:Không|Để)/.test(words)
describe('a no that names who is to do it', () => {
  const FLOWERS = ['Pay the florist 120 euros?', 'Yes', 'No'] as const, FLOWERS_VI = ['Trả tiệm hoa 120 euro nhé?', 'Có', 'Không'] as const, TWINS = ['Docs found forty doubles. Delete them?', 'Delete the forty doubles.', 'Keep them.'] as const, POST = ['The spring page is ready. Publish it?', 'Publish it', 'Wait'] as const
  const to = (): string[] => orders().map(({ agentId }) => reader.agent(agentId)!.name)
  const EN = ['No, let Shop pay it.', 'Let Shop pay it.', 'Ask Shop to pay it.', 'No, ask Shop to pay it.', 'No, Shop pays it.', 'No, Shop should pay that.', 'Shop can pay it.', 'No, have Shop pay that.', 'No, Shop should do it.', 'No, Shop does that.', 'Nope, Shop will handle it.', 'No, give it to Shop.', 'No, I want Shop to pay it.', "No, that's for Shop.", 'No, Shop should.', 'Shop should pay it, not Docs.', 'No, Shop pays the florist.', 'No, Shop.', 'Actually, let Shop pay it.', 'Leave that to Shop.', 'Shop instead.', "I'd rather Shop did it.", 'Can Shop pay it instead?', "No, that's Shop's job.", 'No, let Shop take care of it.'], VI = ['Không, bảo Shop thanh toán.', 'Không, để Shop.', 'Không, việc đó của Shop.', 'Không, để Shop trả tiệm hoa.', 'Không, để Shop trả chứ không phải Docs.', 'Không, để Shop trả đi.', 'Để Shop trả đi.', 'Không, bảo Shop trả đi.', 'Không, Shop trả đi.', 'Không, để Shop đóng đi em.']
  const ALL = [...EN.map((w) => [FLOWERS, w] as const), ...VI.map((w) => [FLOWERS_VI, w] as const), ...['No, let Shop delete them.', 'No, Shop deletes them.', 'No, Shop should remove them.'].map((w) => [TWINS, w] as const), [ANH_, 'Không, để Shop xóa đi.'], [ANH_, 'Không, Shop xoá đi.'], ...['No, let Shop post it.', 'No, Shop publishes it.'].map((w) => [POST, w] as const)] as const
  it.each(ALL)('%j "%s": it is read back for that one, and goes there', async ([spoken, yes, no], words) => {
    const d = await ask(spoken, yes, no), isVi = tongueVi(words)
    expect(await say(words)).toMatch(isVi ? /Bảo Shop .*đúng không\?$/ : /Should I ask Shop to .*\?$/); expect(to()).toEqual([])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect([to(), toldSo(), decisions.open().includes(d)]).toEqual([['Shop'], ['Docs'], false])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(to()).toEqual(['Shop'])
  })
  it.each(ALL.filter(([d]) => d !== POST))('%j "%s" behind what was read back for the one that asks is for that one too', async ([spoken, yes, no], words) => {
    await ask(spoken, yes, no); const isVi = tongueVi(words); await say(isVi ? 'Ừ.' : 'Yes.'); if (to().length) return
    expect(await say(words)).toMatch(isVi ? /Bảo Shop .*đúng không\?$/ : /Should I ask Shop to .*\?$/)
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(to()).toEqual(['Shop'])
  })
  it.each([['No, Shop pays 60.', FLOWERS], ['No, let Shop pay 60.', FLOWERS], ['Không, để Shop trả 60 thôi.', FLOWERS_VI]] as const)('"%s": read back for that one with the sum they say', async (words, [spoken, yes, no]) => {
    await ask(spoken, yes, no); expect(await say(words)).toMatch(/(?:ask|Bảo) Shop .*\b60\b.*\?$/)
    await say(tongueVi(words) ? 'Ừ.' : 'Yes.'); expect([to(), /\b60\b/.test(sent()[0]!)]).toEqual([['Shop'], true])
  })
  it('the day they say with it goes along, as they said it', async () => {
    await ask(...FLOWERS); expect(await say('No, Shop pays it on Friday.')).toMatch(/Should I ask Shop to pay the florist 120 euros, on Friday\?$/); await say('Yes.')
    expect(sent()).toEqual(['Pay the florist 120 euros, on Friday.'])
  })
  const BILL = ['The florist sent a bill of 80 dollars. Pay it?', 'Pay the florist', 'No'] as const, BOTH = ['The printer wants 80 dollars and the florist 60. Pay both?', 'Pay both bills', 'No'] as const
  it.each([[BILL, 'No, let Shop pay 60 dollars.', /60/], [BILL, 'No, let Shop pay at most 60.', /at most 60/], [BILL, 'No, let Shop pay half.', /only half/], [BOTH, 'No, Shop pays 60.', /both bills, but only 60/], [FLOWERS_VI, 'Không, để Shop trả một nửa.', /một nửa/], [FLOWERS_VI, 'Không, để Shop trả 500 nghìn.', /500 nghìn/]] as const)('%j "%s": how much is in what is read back, and in what goes', async ([spoken, yes, no], words, much) => {
    await ask(spoken, yes, no); expect(await say(words)).toMatch(much); await say(tongueVi(words) ? 'Ừ.' : 'Yes.')
    expect([to(), much.test(sent()[0]!)]).toEqual([['Shop'], true])
  })
  it.each(['Not Docs.', "Docs shouldn't.", 'Anyone but Docs.', 'No, not Docs.'])('"%s" to who is to do it leaves the other, and is read back for that one', async (words) => {
    await ask(...TWINS); await say('No, let Shop count them.')
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/Should I ask Shop to delete the forty doubles\?$/), []])
  })
  it.each(['Yes.'])('"%s" to who is to do it is not Docs', async (words) => {
    await ask(...TWINS); await say('No, let Shop count them.')
    expect(await say(words)).not.toMatch(/ask Docs/); expect(sent()).toEqual([])
  })
  it.each(['No, Shop pays too much.', 'No, let Shop pay 60 more.', 'Yes, give it to Shop.'])('"%s" is not read back as an order for Shop', async (words) => {
    await ask(...FLOWERS); expect(await say(words)).not.toMatch(/Should I ask Shop/)
  })
  it.each(['No, let Shop count them.', 'No, let Shop delete twenty.', 'No, let Shop delete the first ten.'])('"%s": it is not plain that all of it is meant, and they are asked who is to do it', async (words) => {
    await ask(...TWINS); expect(await say(words)).toMatch(/Who should do it, Docs or Shop\?$/)
    expect([await say(words.includes('ten') ? 'Docs.' : 'Shop.'), sent()]).toEqual([expect.stringMatching(words.includes('ten') ? /Should I ask Docs to delete the forty doubles\?$/ : /Should I ask Shop to delete the forty doubles\?$/), []])
  })
  it.each([['No, Shop has to look at it first.', FLOWERS], ['No, Shop pays the florist on Fridays.', FLOWERS], ['No, Shop knows the florist.', FLOWERS], ['Không, Shop biết tiệm đó.', FLOWERS_VI], ['No, let Shop count them.', TWINS]] as const)('"%s": the same question does not come again as if nothing had been said', async (words, [spoken, yes, no]) => {
    await ask(spoken, yes, no); const back = await say(words)
    expect(back).not.toBe(''); expect(back).not.toContain(spoken.split('. ').at(-1)!); expect(sent().filter((one) => !/^(?:No|Không)/.test(one))).toEqual([])
  })
  it.each(['No, Shop paid it.', 'No, Shop already pays it.', 'No, not Shop.', 'Did Shop pay it?', "No, don't let Shop pay it.", 'Ask Shop.', 'No, ask Shop about it.', 'Shop trả rồi.', 'Không, Shop trả rồi.'])('"%s" gives it to nobody', async (words) => {
    const [spoken, yes, no] = words.includes('trả') ? FLOWERS_VI : FLOWERS; await ask(spoken, yes, no); expect(await say(words)).not.toMatch(/ask Shop to pay|Bảo Shop/); expect(to()).not.toContain('Shop')
  })
})

describe('an answer that was read back', () => {
  it.each(ANSWERS)('"%s" (%s), "%s": goes at a plain yes', async (asks, yes, says, back, goes) => {
    const isVi = /[ăđơư]/.test(asks)
    decides(await ask(asks, yes, isVi ? 'Không' : 'No'))
    expect([await say(says), sent()]).toEqual([expect.stringMatching(back), []])
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it.each(ANSWERS)('among others "%s" (%s), "%s": goes at their yes to that', async (asks, yes, says, back, goes) => {
    const isVi = /[ăđơư]/.test(asks)
    await people()
    decides(await ask(asks, yes, isVi ? 'Không' : 'No'))
    expect([await say(says), sent()]).toEqual([expect.stringMatching(back), []])
    await say(isVi ? 'Ừ.' : 'Yes.')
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
    ['Nhờ Docs đăng bản nháp lên trang chủ thôi.', 'Đăng bản nháp lên trang chủ thôi.', 'Ừ.', /đăng bản nháp lên trang chủ thôi/i],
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
  it('an order for another agent in between goes, and it is asked again behind that: only a yes to that sends it', async () => {
    await back()
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Use the blue cover.', words: turn.heard }) }
    const said = await say('Tell Shop to use the blue cover.')
    model = undefined
    expect([said, sent()]).toEqual([expect.stringMatching(/^Told Shop: use the blue cover\. .*publish.*prices.*\?$/iu), ['Use the blue cover.']])
    await say('No.')
    expect(sent()).toHaveLength(1)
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
  // "Pay them?" "Yes, ask Shop." "Shop builds and tests, not the bills — did you mean Docs should pay them?" "Yes." "Yes.": Docs had got that whole sentence (2027-01-01).
  const BILLS = ['Docs can pay the two open bills now, 80 and 200 dollars. Pay them?', 'Pay the two open bills.', 'Leave the bills.'] as const
  const DOUBLES = ['Docs found forty doubles in the import and can delete them. Delete them?', 'Delete the forty doubles.', 'Keep the doubles.'] as const
  const FONT = ['Docs wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'Keep the font.'] as const
  const ANH = ['Docs tìm thấy bốn mươi ảnh trùng, xoá được. Xoá luôn không?', 'Xoá bốn mươi ảnh trùng.', 'Giữ lại ảnh trùng.'] as const
  it.each([
    [BILLS, 'Yes, ask Shop about it as well.', 'Shop builds and tests, not the bills — did you mean Docs should pay them?', 'Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop about it as well.', 'Shop builds and tests, so did you mean Docs should pay them?', 'Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop about it as well.', 'Did you mean Docs should pay them?', 'Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop about it as well.', "That's not for Shop. Do you mean Docs should pay the bills?", 'Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop about it as well.', 'Shop builds and tests, not bills — did you mean Docs, who asked about paying them?', 'Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop about it as well.', 'Did you mean Docs?', 'Pay the two open bills.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', "That's Docs's question, not Shop's — delete the forty doubles?", 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', "That's Docs's question, not Shop's, delete the forty doubles?", 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', 'It is Docs that asks: should it delete them?', 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', "That question was Docs's, about the forty doubles — should I tell Docs to delete them?", 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', "The doubles are Docs's to delete — shall I tell Docs to delete them?", 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', 'Just to be sure, you mean Docs should delete the doubles, not Shop?', 'Delete the forty doubles.'],
    [DOUBLES, 'Yes, tell Shop about it as well.', 'Docs has the doubles, not Shop. You want Docs to delete them, yes?', 'Delete the forty doubles.'],
    [ANH, 'Ừ, bảo cả Shop nữa.', 'Ảnh là việc của Docs — bảo Docs xoá chúng nhé?', 'Xoá bốn mươi ảnh trùng.'],
    [FONT, 'Yes, tell Shop about it as well.', "That's Docs's question, not Shop's — use the lighter font?", 'Use a lighter font for the menu.'],
    [FONT, 'Yes, ask Shop about it as well.', 'Shop builds and tests, not the menu — did you mean Docs should use it?', 'Use a lighter font for the menu.'],
    [ANH, 'Ừ, bảo cả Shop nữa.', 'Đó là câu của Docs, không phải của Shop — xoá bốn mươi ảnh trùng nhé?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Ừ, bảo cả Shop nữa.', 'Shop lo phần dựng, không phải ảnh — ý bạn là Docs xoá chúng nhé?', 'Xoá bốn mươi ảnh trùng.'],
  ] as const)('%j "%s" "%s": the yes to it is to "%s", and nothing that Chief said goes', async ([spoken, yes, no], words, asks, goes) => {
    await ask(spoken, yes, no); reply = asks
    await say(words); reply = 'I see.'
    expect(sent()).toEqual([])
    const isVi = goes.startsWith('Xoá'), back = await say(isVi ? 'Ừ.' : 'Yes.')
    if (!sent().length) {
      expect(back.toLowerCase()).toContain(goes.slice(0, -1).toLowerCase())
      await say(isVi ? 'Ừ.' : 'Yes.')
    }
    expect(sent()).toEqual([expect.stringMatching(new RegExp(`^(?:Yes: |Có: )?${goes.slice(0, -1)}`, 'i'))])
  })
  // "Pay them?" "Yes, ask Harbor.": it went round in circles, "Who should I tell, and what should I say?" "Yes." "Yes to paying the bills, or yes to Harbor?" (2027-01-01).
  it.each([
    [BILLS, 'Yes, ask Shop.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Yes, tell Shop to do it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Yes, but ask Shop.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Yes, let Shop handle it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Yes, let Shop take care of it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Yes, ask Shop to pay them.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Ask Shop to do it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Let Shop do it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'No, let Shop do it.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Go ahead, ask Shop.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [BILLS, 'Okay, have Shop do that, please.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay the two open bills?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay the two open bills.'],
    [DOUBLES, 'Yes, let Shop do it instead.', 'Should I ask Shop to delete the forty doubles?', 'Delete the forty doubles.'],
    [FONT, 'Yes, ask Shop.', 'Should I ask Shop to use a lighter font for the menu?', 'Use a lighter font for the menu.'],
    [ANH, 'Ừ, bảo Shop đi.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Ừ, để Shop làm đi em.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Để Shop làm đi.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Không, để Shop làm.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Ừ, để Shop lo.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Vâng, bảo Shop làm ạ.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Ừ, bảo Shop xoá đi.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
    [ANH, 'Ừ, để Shop làm nhé.', 'Bảo Shop xoá bốn mươi ảnh trùng, đúng không?', 'Xoá bốn mươi ảnh trùng.'],
  ] as const)('%j "%s": it is read back for the one they name, and goes there with the next yes, once', async ([spoken, yes, no], words, back, goes) => {
    const d = await ask(spoken, yes, no), isVi = goes.startsWith('Xoá'); reply = 'Who?'
    expect([(await say(words)).replace(/^\[\w+\] /, ''), sent()]).toEqual([back, []])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect([orders().map(({ agentId }) => reader.agent(agentId)!.name), sent()]).toEqual([['Shop'], [goes]])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toHaveLength(1)
    // The one that asked is told who does it, and its question is over: brought back later, a yes to it had both do it (2027-01-01).
    expect([toldSo(), decisions.open().includes(d)]).toEqual([['Docs'], false])
  })
  // What "it" is stands in the sentence before, and a day stands with a word behind it: each was lost, and the act went at once without it (2027-01-01).
  it.each([
    ['The branch is green. Merge it into main?', 'Merge it', 'Let Shop do it.', 'The branch is green. Merge it into main.'],
    ['The cover is ready. Print it in color?', 'Print it', 'Let Shop do it.', 'The cover is ready. Print it in color.'],
    ['The test server hangs. Restart it tonight?', 'Restart it', 'Shop should do it.', 'The test server hangs. Restart it tonight.'],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow please.', 'Put a frame around the cover photo, tomorrow.'],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow morning, please.', 'Put a frame around the cover photo, tomorrow morning.'],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow, thanks.', 'Put a frame around the cover photo, tomorrow.'],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow for me.', 'Put a frame around the cover photo, tomorrow.'],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow please at five.', 'Put a frame around the cover photo, tomorrow please at five.'],
    ['Nhánh đó chạy tốt. Gộp nó vào main nhé?', 'Gộp nó', 'Để Shop làm đi.', 'Nhánh đó chạy tốt. Gộp nó vào main.'],
    ['Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm mai nhé.', 'Sửa lỗi chữ ở trang đầu, mai.'],
    ['Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm sáng mai giúp anh nhé.', 'Sửa lỗi chữ ở trang đầu, sáng mai.'],
  ])('%j, %j, "%s": all of it goes there', async (spoken, yes, words, goes) => {
    const d = await ask(spoken, yes); await say(words)
    expect([sent(), toldSo(), decisions.open().includes(d)]).toEqual([[goes], ['Docs'], false])
  })
  it.each([
    ['The letter to Ben is ready. Send it now?', 'Send it', 'Let Shop do it.', /letter to Ben.*ask Shop to send it now\?$/, 'The letter to Ben is ready. Send it now.', 'Yes.'],
    ['Delete the 9 old photo folders?', 'Delete them', 'Let Shop do it tomorrow please.', /9 old photo folders, tomorrow\?$/, 'Delete the 9 old photo folders, tomorrow.', 'Yes.'],
    ['Xóa 9 thư mục ảnh cũ nhé?', 'Xóa đi', 'Để Shop làm mai nhé.', /9 thư mục ảnh cũ, mai, đúng không\?$/, 'Xóa 9 thư mục ảnh cũ, mai.', 'Ừ.'],
  ] as const)('%j, %j, "%s": all of it is read back', async (spoken, yes, words, back, goes, then) => {
    await ask(spoken, yes); const heard = await say(words); expect([heard, sent()]).toEqual([expect.stringMatching(back), []])
    await say(then); expect([sent(), toldSo()]).toEqual([[goes], ['Docs']])
  })
  // What they say behind "do it" goes along. Shop had got "Do it, and make it blue.", with no frame and no photo in it, and the one that asked heard nothing (2027-01-01).
  const FRAME = ['Put a frame around the cover photo?', 'Put a frame'] as const, KHUNG = ['Thêm khung cho ảnh bìa nhé?', 'Thêm khung'] as const
  it.each([
    [FRAME, 'Let Shop do it, and make it blue.', 'Put a frame around the cover photo and make it blue.'], [FRAME, 'Let Shop do it, not today.', 'Put a frame around the cover photo, not today.'],
    [FRAME, 'Let Shop do it, but not today.', 'Put a frame around the cover photo, but not today.'], [FRAME, 'Let Shop do it, but with a thin frame.', 'Put a frame around the cover photo, but with a thin frame.'],
    [FRAME, 'Let Shop do it but with a thin frame please.', 'Put a frame around the cover photo, but with a thin frame.'], [FRAME, 'Shop should do it once the title is done.', 'Put a frame around the cover photo, once the title is done.'],
    [FRAME, 'Let Shop do it. And make it blue.', 'Put a frame around the cover photo and make it blue.'], [FRAME, 'Let Shop do it. But not today.', 'Put a frame around the cover photo, but not today.'],
    [FRAME, 'Let Shop do it, right away.', 'Put a frame around the cover photo, right away.'], [FRAME, 'Let Shop do it as soon as possible.', 'Put a frame around the cover photo, as soon as possible.'],
    [FRAME, 'Let Shop do it, okay.', 'Put a frame around the cover photo.'], [FRAME, 'Let Shop do it instead of you.', 'Put a frame around the cover photo.'], [KHUNG, 'Để Shop làm, và báo anh khi xong.', 'Thêm khung cho ảnh bìa và báo anh khi xong.'],
    // And behind a no, which is the one that asks left out, and with "ask" or "tell": those were asked about first (2027-01-01).
    [FRAME, 'No, let Shop do it.', 'Put a frame around the cover photo.'], [FRAME, 'No. Have Shop do it, please.', 'Put a frame around the cover photo.'], [FRAME, 'Ask Shop to do it instead.', 'Put a frame around the cover photo.'], [FRAME, 'No, tell Shop to do it.', 'Put a frame around the cover photo.'],
    [FRAME, 'No, stop. Let Shop do it.', 'Put a frame around the cover photo.'], [FRAME, 'Forget it. Let Shop do it.', 'Put a frame around the cover photo.'], [KHUNG, 'Khoan đã, để Shop làm.', 'Thêm khung cho ảnh bìa.'],
    [KHUNG, 'Không, để Shop làm.', 'Thêm khung cho ảnh bìa.'], [KHUNG, 'Thôi, nhờ Shop làm đi.', 'Thêm khung cho ảnh bìa.'],
    [FRAME, 'No, let Shop do it, and make it blue.', 'Put a frame around the cover photo and make it blue.'], [['In thực đơn luôn nhé?', 'In đi'], 'Không, để Shop in đi.', 'In thực đơn.'],
    [FRAME, 'I want Shop to do it, without a shadow.', 'Put a frame around the cover photo, without a shadow.'], [FRAME, 'Have Shop do that only on the first page.', 'Put a frame around the cover photo, only on the first page.'],
    [KHUNG, 'Nhờ Shop làm sau bữa trưa nhé.', 'Thêm khung cho ảnh bìa, sau bữa trưa.'], [KHUNG, 'Để Shop làm, nhưng khung mỏng thôi.', 'Thêm khung cho ảnh bìa, nhưng khung mỏng thôi.'],
    [KHUNG, 'Để Shop làm việc đó, và cho nó màu xanh.', 'Thêm khung cho ảnh bìa và cho nó màu xanh.'],
  ] as const)('%j "%s": that goes there with it', async ([spoken, yes], words, goes) => {
    const d = await ask(spoken, yes), heard = await say(words)
    expect([heard, sent(), toldSo(), decisions.open().includes(d)]).toEqual([expect.stringMatching(/Shop.*Docs/u), [goes], ['Docs'], false])
  })
  it.each([
    [FRAME, 'Let Shop do it, a thin one.', /frame around the cover photo, a thin one\?$/, 'Put a frame around the cover photo, a thin one.', 'Yes.'],
    [KHUNG, 'Để Shop làm, khung mỏng thôi.', /khung cho ảnh bìa, khung mỏng thôi, đúng không\?$/, 'Thêm khung cho ảnh bìa, khung mỏng thôi.', 'Ừ.'],
    [KHUNG, 'Để Shop làm, không phải hôm nay.', /khung cho ảnh bìa, không phải hôm nay, đúng không\?$/, 'Thêm khung cho ảnh bìa, không phải hôm nay.', 'Ừ.'],
    ...['and let me know', "and tell me when it's done", 'but ask me first', 'and show me first', 'but check it first', 'and check the spelling', 'and compare it with the old one'].map((more) => [FRAME, `Let Shop do it, ${more}.`, new RegExp(`frame around the cover photo,? ${more}\\?$`), `Put a frame around the cover photo${more.startsWith('and') ? '' : ','} ${more}.`, 'Yes.'] as const),
    [KHUNG, 'Để Shop làm, và kiểm tra lại lỗi chữ.', /khung cho ảnh bìa/, 'Thêm khung cho ảnh bìa và kiểm tra lại lỗi chữ.', 'Ừ.'],
    [KHUNG, 'Để Shop làm, và cho anh biết.', /khung cho ảnh bìa/, 'Thêm khung cho ảnh bìa và cho anh biết.', 'Ừ.'],
    [FRAME, 'Let Shop do it, and delete the old cover.', /frame around the cover photo and delete the old cover\?$/, 'Put a frame around the cover photo and delete the old cover.', 'Yes.'],
    [['Delete the 9 old photo folders?', 'Delete them'], 'Let Shop do it, but not the beach folder.', /9 old photo folders, but not the beach folder\?$/, 'Delete the 9 old photo folders, but not the beach folder.', 'Yes.'],
    [['Delete the 9 old photo folders?', 'Delete them'], 'Shop should do it, not today.', /9 old photo folders, not today\?$/, 'Delete the 9 old photo folders, not today.', 'Yes.'],
    [['Delete the 9 old photo folders?', 'Delete them'], 'Let Shop do it. But not the beach folder.', /9 old photo folders, but not the beach folder\?$/, 'Delete the 9 old photo folders, but not the beach folder.', 'Yes.'],
    [['Pay the 40 euro bill?', 'Pay it'], 'Let Shop do it, and keep the receipt.', /40 euro bill and keep the receipt\?$/, 'Pay the 40 euro bill and keep the receipt.', 'Yes.'],
    [['Xóa 9 thư mục ảnh cũ nhé?', 'Xóa đi'], 'Để Shop làm, nhưng chừa thư mục biển.', /9 thư mục ảnh cũ, nhưng chừa thư mục biển, đúng không\?$/, 'Xóa 9 thư mục ảnh cũ, nhưng chừa thư mục biển.', 'Ừ.'],
    // "Không để Shop làm." may be "don't let", and what is put off is no order for now.
    [KHUNG, 'Không để Shop làm.', /khung cho ảnh bìa, đúng không\?$/, 'Thêm khung cho ảnh bìa.', 'Ừ.'], [FRAME, 'Not now, let Shop do it.', /frame around the cover photo\?$/, 'Put a frame around the cover photo.', 'Yes.'],
  ] as const)('%j "%s": it is read back with that, and goes with it at a yes', async ([spoken, yes], words, back, goes, then) => {
    await ask(spoken, yes); const heard = await say(words); expect([heard, sent(), toldSo()]).toEqual([expect.stringMatching(back), [], []])
    await say(then); expect([sent(), toldSo()]).toEqual([[goes], ['Docs']])
  })
  it.each([['Để Shop làm không ổn.'], ['Nhờ Shop làm rồi mà.'], ['Để Shop làm rồi gửi luôn.'], ['Để Shop làm, rồi gửi luôn.'], ['Để Shop làm, anh muốn màu xanh.'], ['Để Shop làm, và gửi ảnh cho em.'], ['Để Shop làm, nhưng để anh hỏi sếp đã.'], ['Để Shop làm, và viết cho Anna.'], ['Để Shop làm, và nhắn Anna là xong rồi.']])('"%s": nothing goes at once', async (words) => {
    await ask(...KHUNG); await say(words); expect(sent()).toEqual([])
  })
  // Said alone these are for Chief: behind an act for another agent they are no part of it, and the act is done all the same, whatever the model calls. It had called nothing in 2 of 4: "That is not done yet. Quiet for an hour." (2027-01-01).
  const GREEN = ['The branch is green. Merge it into main?', 'Merge it'] as const
  it.each([...['and keep quiet for an hour', "and don't bother me", 'and be quiet until five', "and don't ask again", 'and stop asking', 'and next question', 'and skip the next one', 'and yes to the other one', 'and no to the other one', 'and be quiet', 'and no more questions today', "and let's go on", 'and turn the volume down', 'and thanks', 'and move on to the next one', 'and now the next question', 'now go on to the next one', 'and read me the next one'].map((more) => [FRAME, `Let Shop do it, ${more}.`, 'Put a frame around the cover photo.'] as const),
    ...['và im lặng đi', 'và im lặng một tiếng nhé', 'và im lặng', 'và đừng hỏi nữa', 'và câu tiếp', 'và cảm ơn em', 'và vặn nhỏ tiếng lại'].map((more) => [KHUNG, `Để Shop làm, ${more}.`, 'Thêm khung cho ảnh bìa.'] as const), [GREEN, 'Let Shop do it, and keep quiet for an hour.', 'The branch is green. Merge it into main.'] as const, [GREEN, 'Let Shop do it. Keep quiet for an hour.', 'The branch is green. Merge it into main.'] as const,
  ])('%j "%s": the act alone goes, once, and the one that asked is told', async ([spoken, yes], words, goes) => {
    const d = await ask(spoken, yes), heard = await say(words)
    expect([heard, sent(), toldSo(), decisions.open().includes(d)]).toEqual([expect.stringMatching(/Shop.*Docs/u), [goes], ['Docs'], false]); expect(heard).not.toMatch(/Nothing sent|Chưa gửi/u)
  })
  // No more of Chief's than what can be nothing else: a limit of the act in words that Chief has too was left out of it, and out of the read-back (2027-01-01).
  it.each([...['no to the beach folder', "don't bother with the beach folder", 'read me the names first', 'remember the beach folder stays', 'stop asking customers for a phone number', "don't ask customers for a phone number", 'the next one'].map((more) => `Let Shop do it, and ${more}.`), 'Để Shop làm, và nhớ chừa thư mục biển.', 'Để Shop làm, và không cho khách xem giá.'])('"%s": nothing goes, and a read-back has all of it', async (words) => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); const heard = await say(words), more = /, (?:and|và) (.*)\.$/u.exec(words)![1]!
    expect([sent(), heard.includes('9') && heard.endsWith('?') && !heard.includes(more)]).toEqual([[], false])
    await say('Yes.'); for (const one of sent()) expect(one).toContain(more)
  })
  it.each(['Để Shop làm, để sau nhé.', 'Để Shop làm, và cho anh xem trước.', 'Để Shop làm, và nhắc anh ngày mai.', 'Let Shop do it, and remind me tomorrow.'])('"%s": nothing goes unheard', async (words) => {
    const [spoken, yes] = words.startsWith('Let') ? FRAME : KHUNG; await ask(spoken, yes); await say(words); expect(sent()).toEqual([]); await say(words.startsWith('Let') ? 'Yes.' : 'Ừ.'); for (const one of sent()) expect(one).toMatch(/cover photo|ảnh bìa/u)
  })
  // And where what was asked has to do with it, or it belongs to the words of the act, none of it is left out.
  it.each([
    ['Ask the guests for their size?', "Let Shop do it, and don't ask again."], ['Rotate the first photo?', 'Let Shop do it, and skip the next one.'], ['Rotate the first photo?', 'Let Shop do it, and take the next one.'], ['Cut the intro of the film?', 'Let Shop do it, and turn the volume down.'],
    ['Record the intro of the song?', 'Let Shop do it, and be quiet until the song starts.'], ['Nhắc khách mang áo mưa nhé?', 'Để Shop làm, và đừng nhắc hôm nay.'], ['Sửa câu đầu nhé?', 'Để Shop làm, và bỏ qua câu sau.'],
    ['Ask the guests for their size?', 'Let Shop do it, and stop asking today.'], ['Start the call with Ben?', 'Let Shop do it, and mute the mic.'], ['Cut the trailer?', 'Let Shop do it, and turn the volume down.'], ['Rotate this photo?', 'Let Shop do it, and take the next one.'], ['Send the guests a reminder?', "Let Shop do it, and don't remind again."],
    ['Finish the card for the guests?', 'Let Shop do it, with a note saying thanks.'], ['Finish the card for the guests?', 'Let Shop do it, and mark it as okay.'], ['Viết thiệp cho khách nhé?', 'Để Shop làm, và ghi là ok.'], ['Finish the card for the guests?', 'Let Shop do it, for Anna, Ben, and Chief.'],
    ['Finish the card for the guests?', 'Let Shop do it, and sign it with love and thanks.'], ['Finish the card for the guests?', 'Let Shop do it, with the words yes and okay.'], ['In bảng giờ tàu nhé?', 'Để Shop làm, và ghi giờ đến và đi.'], ['Viết thiệp cho khách nhé?', 'Để Shop làm, và viết xin lỗi và cảm ơn.'], ['Viết thiệp cho khách nhé?', 'Để Shop làm, và ghi tên anh và em.'],
  ])('"%s" "%s": all of it is in what goes', async (spoken, words) => {
    const more = /, (?:and |và )?(.*)\.$/u.exec(words)![1]!; await ask(spoken, 'Yes'); await say(words); for (const one of sent()) expect(one).toContain(more)
    if (!sent().length) await say(words.startsWith('Let') ? 'Yes.' : 'Ừ.'); expect(sent()).toEqual([expect.stringContaining(more)])
  })
  it('a wish for the volume and one to be asked no more: both are done', async () => { await ask(...FRAME); devices.level = 8; await say("Let Shop do it. And turn the volume down. And don't ask again."); expect([sent(), devices.level! < 8]).toEqual([['Put a frame around the cover photo.'], true]) })
  it.each([['Let Shop do it, but not today, and be quiet.', 'Put a frame around the cover photo, but not today.'], ['Let Shop do it, and keep quiet until it is done.', 'Put a frame around the cover photo.']])('"%s": the quiet is no part of it, and begins', async (words, goes) => {
    await ask(...FRAME); expect([await say(words), sent()]).toEqual([expect.stringMatching(/Quiet for 10 minutes\.$/), [goes]])
  })
  it.each(['closed', 'over', 'unknown'] as const)('"and next question", where it did not plainly get there (%s): it is sent once, and they hear of it', async (how) => {
    await ask(...FRAME); devices.taking = async ({ agentId }) => (reader.agent(agentId)!.name !== 'Shop' ? { ok: true } : how === 'unknown' ? { ok: false, unknown: true } : { ok: false, over: how }) as never; const heard = await say('Let Shop do it, and next question.')
    expect(devices.sends.filter(({ agentId }) => reader.agent(agentId)!.name === 'Shop').length).toBeLessThan(2); expect(heard).toMatch(/Shop/); expect(heard).not.toMatch(/last one/)
  })
  it.each([['Let Shop do it, and keep quiet for an hour.', /Quiet for an hour\.$/], ['Let Shop do it, and be quiet.', /Quiet for 10 minutes\.$/], ['Let Shop do it. Quiet for an hour, please.', /Quiet for an hour\.$/]])('"%s": and then it is quiet', async (words, ends) => { await ask(...FRAME); expect(await say(words)).toMatch(ends) })
  it('"Shop, be quiet." is no order to do it', async () => { const d = await ask(...FRAME); await say('Shop, be quiet.'); expect([sent().includes('Put a frame around the cover photo.'), toldSo(), decisions.open().includes(d)]).toEqual([false, [], true]) })
  // With real models Lamp got nothing in 8 of 8: the one who reads whether an order is settled could not tell with the quiet in it, and what was asked then was lost in the quiet (2027-01-01).
  it.each(['Let Shop do it, and keep quiet for an hour.', 'Let Shop do it. Keep quiet for an hour.', 'Let Shop do it, and be quiet.'])('"%s", and its reader is puzzled by the quiet: the act goes', async (words) => {
    isPuzzled = true; await ask(...GREEN); expect([await say(words), sent(), toldSo()]).toEqual([expect.stringMatching(/Quiet for (?:an hour|10 minutes)\.$/), ['The branch is green. Merge it into main.'], ['Docs']])
  })
  it.each([['Yes.', ['Delete the 9 old photo folders.'], ['Docs']], ['No.', [], []]] as const)('what cannot be taken back is read back before the quiet, and "%s" has the quiet behind it', async (answer, goes, told) => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); expect([await say('Let Shop do it, and keep quiet for an hour.'), sent()]).toEqual([expect.stringMatching(/Shop.*9 old photo folders\?$/), []])
    expect([await say(answer), sent(), toldSo()]).toEqual([expect.stringMatching(/Quiet for (?:an hour|\d+ minutes)\.$/), goes, told])
  })
  it('and where they say nothing to that, nothing goes and it is quiet', async () => {
    isWeighty = true; const d = await ask('Delete the 9 old photo folders?', 'Delete them'); await say('Let Shop do it, and keep quiet for an hour.'); talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); talk.line({ over: 'silence' })
    const from = devices.clips.length; reader.write(docs, 'agent', 'Shall I water the plants too?'); await new Promise((done) => { setTimeout(done, 60) })
    expect([sent(), decisions.open().includes(d), devices.clips.slice(from)]).toEqual([[], true, []]); expect(await say('What did you ask me?')).not.toBe('')
  })
  it('a client is there: nothing is read back aloud, and they hear that it is not done', async () => {
    isWeighty = true; const d = await ask('Delete the 9 old photo folders?', 'Delete them'), heard = await say('Let Shop do it. I have a client here.')
    expect([heard, sent(), decisions.open().includes(d)]).toEqual([expect.stringMatching(/^That isn't done yet\. Quiet/), [], true])
  })
  // What they say in between settles nothing: they are answered, and both the read-back and the quiet wait behind it (2027-01-02).
  const OLD = async (): Promise<Decision> => { isWeighty = true; const d = await ask('Delete the 9 old photo folders?', 'Delete them'); expect(await say('Let Shop do it, and keep quiet for an hour.')).toMatch(/Shop.*9 old photo folders\?$/); return d }
  it.each([['How many folders are there?', /Nine/], ['Wait, which folders?', /Nine|folders/], ['How is Shop?', /Nine|Shop/], ['What waits?', /folders/i], ['Say that again.', /9 old photo folders\?$/], ['What did you ask?', /9 old photo folders\?$/]] as const)('"%s", to that read-back: they get their answer, and it is not quiet yet', async (words, answer) => {
    await OLD(); reply = 'Nine of them.'; const heard = await say(words)
    expect([heard, sent()]).toEqual([expect.stringMatching(answer), []]); expect(heard).not.toMatch(/Quiet for/)
  })
  it.each(['Say that again.', 'What did you ask?', 'How many folders are there?'])('"%s", and then the yes: it goes, and the quiet begins behind it', async (words) => {
    await OLD(); reply = 'Nine of them.'; await say(words); const heard = await say('Yes.')
    if (!sent().length) expect(await say('Yes.')).toMatch(/Quiet for an hour\.$/); else expect(heard).toMatch(/Quiet for (?:an hour|\d+ minutes)\.$/)
    expect([sent(), toldSo()]).toEqual([['Delete the 9 old photo folders.'], ['Docs']])
  })
  it.each(['Sure, you can talk.', 'Alright, you can talk.', 'Fine, you can talk now.', 'Sure. No need to be quiet.', 'Sure, but you can talk.', "Fine, but don't be quiet.", 'Yes, and no need to be quiet.', 'Ừ, và nói đi.', 'Ừ, nói đi.', 'Được, nói đi em.'])('"%s" is no yes to the delete: it is read back once more, and no quiet comes', async (words) => {
    await OLD(); const back = await say(words); expect([back, sent()]).toEqual([expect.stringMatching(/9 old photo folders/), []]); expect([await say('Yes.'), sent()]).toEqual([expect.not.stringMatching(/Quiet for|Im lặng/), ['Delete the 9 old photo folders.']])
  })
  it.each([['Yes, but how many are there, and keep quiet for an hour.'], ['Yes, but is it safe, and keep quiet for an hour.'], ['Yes, wait, and keep quiet for an hour.'], ['Ừ, mà có bao nhiêu cái, và im lặng một tiếng nhé.']])('"%s", to a read-back: nothing goes, and it does not end there in the quiet', async (words) => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); await say('Let Shop do it.'); reply = 'Nine of them.'; const heard = await say(words)
    expect(sent()).toEqual([]); if (/Quiet for|Im lặng/.test(heard)) expect(heard).toMatch(/isn't done|chưa làm/)
  })
  it('a longer quiet while the first one waits: it begins, and they hear that the act is not done', async () => { await OLD(); expect([await say('Keep quiet for two hours.'), sent()]).toEqual([expect.stringMatching(/Quiet for 2 hours\.$/), []]) })
  // An order of their own, with a question of Docs's open: the quiet had waited for that one.
  it.each([['Yes, and keep quiet for an hour.'], ['Yes. Be quiet for an hour.']])('an order of theirs is read back while another question is open, and "%s": it goes, and then it is quiet', async (words) => {
    isWeighty = true; await ask('Rotate the first photo?', 'Rotate it'); tells('Delete the old drafts.'); await say('Tell Docs to delete the old drafts.'); model = undefined; expect(sent()).toEqual([])
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/Quiet for an hour\.$/), [expect.stringMatching(/delete the old drafts/i)]])
  })
  it('a no to the question of another one is no end of the wait', async () => {
    await OLD(); const shop_ = reader.agents().find(({ name }) => name === 'Shop')!, asks_ = 'Shall I water the plants?', other = decisions.add({ kind: 'other', agent: shop_.id, message: reader.write(shop_, 'agent', asks_).n, question: asks_, options: ['Water them', 'No'], facts: [], spoken: asks_, pick: 0, why: '', yes: 0, no: 1 })
    isWeighty = false; const from = devices.clips.length; talk.line({ touch: 'next', decision: other.id }); await devices.until(() => devices.clips.length > from); expect(await say('No.')).not.toMatch(/Quiet for/)
  })
  // They asked something in between, and then turned it down or put it off: that settles it as well.
  it.each([['How many folders are there?', 'No.'], ['How many folders are there?', 'Later.'], ['How many folders are there?', 'Not now.'], ['Có bao nhiêu thư mục?', 'Không.']])('"%s", and then "%s": nothing goes, and the quiet begins', async (between, words) => {
    await OLD(); reply = 'Nine of them.'; await say(between); expect([await say(words), sent()]).toEqual([expect.stringMatching(/Quiet for an hour|Im lặng/), []])
  })
  it('the question is closed elsewhere, and they ask something: they are answered', async () => { const d = await OLD(); decisions.close(d.id, 'moved_on', {}, 'it asks no more'); reply = 'Nine of them.'; expect(await say('How many folders are there?')).toMatch(/Nine/) })
  it('"No need to be quiet.", where that is what an agent asked: it is the answer', async () => {
    await OLD(); const shop_ = reader.agents().find(({ name }) => name === 'Shop')!, asks_ = 'Should the demo page be quiet, or play music?', other = decisions.add({ kind: 'other', agent: shop_.id, message: reader.write(shop_, 'agent', asks_).n, question: asks_, options: ['Quiet', 'Play music'], facts: [], spoken: asks_, pick: 0, why: '' })
    isWeighty = false; reads = 'own'; const from = devices.clips.length; talk.line({ touch: 'next', decision: other.id }); await devices.until(() => devices.clips.length > from); await say('No need to be quiet.'); expect(sent()).toEqual([expect.stringMatching(/quiet/i)])
  })
  it.each(['Actually, you can talk.', 'You can talk.', 'No need to be quiet.', "Actually, don't be quiet.", 'Forget the quiet.', 'Never mind the quiet.', "I don't need quiet after all."])('"%s": the quiet that was to come is off', async (words) => {
    await OLD(); expect(await say(words)).not.toMatch(/Quiet for/); expect(await say('Yes.')).not.toMatch(/Quiet for/); expect(sent().every((one) => one === 'Delete the 9 old photo folders.')).toBe(true)
  })
  it('"Yes, and no need to be quiet.": it goes, without a word on the quiet, and none begins', async () => {
    await OLD(); let heard = await say('Yes, and no need to be quiet.'); if (!sent().length) heard += await say('Yes.')
    expect([heard, sent()]).toEqual([expect.not.stringMatching(/Quiet for/), ['Delete the 9 old photo folders.']])
  })
  it.each([['Yes, and be quiet.', /Quiet for 10 minutes\.$/], ['Yes, be quiet.', /Quiet for 10 minutes\.$/], ['Ừ, im lặng đi.', /Im lặng trong (?:10 phút|một tiếng)\.$/]] as const)('"%s", to a read-back: it goes, and then it is quiet', async (words, ends) => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); await say('Let Shop do it.'); expect([await say(words), sent(), toldSo()]).toEqual([expect.stringMatching(ends), ['Delete the 9 old photo folders.'], ['Docs']])
  })
  it('a yes with a limit and a wish for quiet, to a read-back: the limit alone is read back, and the quiet comes behind the yes', async () => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); await say('Let Shop do it.'); const back = await say('Yes, but not the beach folder, and keep quiet for an hour.')
    expect([back, sent()]).toEqual([expect.stringMatching(/9 old photo folders.*not the beach folder\?$/), []]); expect(back).not.toMatch(/quiet/i)
    expect([await say('Yes.'), sent()]).toEqual([expect.stringMatching(/Quiet for an hour\.$/), [expect.stringMatching(/not the beach folder/)]]); expect(sent()[0]).not.toMatch(/quiet/i)
  })
  it('on to the question of another: that one is answered, and they hear that the first is not done before it is quiet', async () => {
    await OLD(); const other = decisions.add({ kind: 'other', agent: reader.agents().find(({ name }) => name === 'Shop')!.id, message: reader.write(reader.agents().find(({ name }) => name === 'Shop')!, 'agent', 'Shall I water the plants?').n, question: 'Shall I water the plants?', options: ['Water them', 'No'], facts: [], spoken: 'Shall I water the plants?', pick: 0, why: '', yes: 0, no: 1 })
    isWeighty = false; const from = devices.clips.length; talk.line({ touch: 'next', decision: other.id }); await devices.until(() => devices.clips.length > from)
    const heard = await say('Yes.'); expect([sent(), heard]).toEqual([[expect.stringMatching(/water|yes/i)], expect.not.stringMatching(/Quiet for/)])
  })
  it.each(['Yes, and keep quiet for an hour.', 'Yes. Be quiet for an hour.'])('"%s", to a read-back: it goes, and then it is quiet', async (words) => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); await say('Let Shop do it.')
    expect([await say(words), sent(), toldSo()]).toEqual([expect.stringMatching(/Quiet for an hour\.$/), ['Delete the 9 old photo folders.'], ['Docs']])
  })
  it('a limit read back before stays beside what they say now, and both are read back', async () => {
    isWeighty = true; await ask('Delete the 9 old photo folders?', 'Delete them'); const first = await say('Yes, but not the beach folder.'), heard = await say('Let Shop do it, and keep a list.')
    expect([first, heard, sent()]).toEqual([expect.stringMatching(/not the beach folder/), expect.stringMatching(/Shop.*not the beach folder and keep a list\?$/), []])
  })
  // What is no word on that act does not go along, and where they doubt it or take it back nothing goes.
  it.each([['Let Shop do it, thanks.'], ['Let Shop do it, my knee hurts.'], ["Let Shop do it, and I'm off to lunch."], ["Let Shop do it, by the way I'm off to lunch."], ['Let Shop do it, but my knee hurts.']])('"%s": the act alone goes', async (words) => {
    await ask(...FRAME); await say(words); expect(sent()).toEqual(['Put a frame around the cover photo.'])
  })
  it.each([['Let Shop do it, or maybe not.'], ['Let Shop do it, no, wait.'], ['Let Shop do it, actually never mind.'], ['Did Shop do it, and make it blue?'], ["Shop can't do it, not today."], ['Shop did it, but with a thin frame.'], ['Let Shop do it, and make it blue. Or maybe not.'],
    ["Let Shop do it if you can't."], ['Let Shop do it, and you can move on to the footer.'], ['Let Shop do it, and make it blue. My knee hurts.'], ['Let Shop do it, after deleting the old cover.'],
    ['Let Shop do it, and send it.'], ['Let Shop do it, and share it with the team.'], ['Let Shop do it, and pay for the font.'], ['Let Shop do it tomorrow, no, wait.'], ['Let Shop do it, but I have to ask my boss first.'], ["Let Shop do it, but I don't like it."], ["Let Shop do it, but it's too early."], ["Let Shop do it, but I'll do it myself."],
    ['Let Shop do it, and upload it to the site.'], ['Let Shop do it, and give it to Anna.'], ['Let Shop do it, and answer Anna.'], ["Let Shop do it, and tell Anna it's ready."], ['Let Shop do it, and let Anna know.'], ['Let Shop do it, after throwing out the old cover.'], ['Let Shop do it, I want it blue.'], ['Let Shop do it, and I want it blue.']])('"%s": nothing goes', async (words) => {
    await ask(...FRAME); await say(words); expect(sent()).toEqual([])
  })
  // They ask about the one that was told of it: what it heard is what Chief says (2027-01-01).
  it.each([
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'Did you tell Docs?', /told Docs.*Shop takes care of it/],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'What did you tell Docs?', /Docs.*Shop takes care of it/],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'Does Docs know?', /told Docs.*Shop takes care of it/],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'Did you tell Shop?', /^Shop has/],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'What did you tell Shop?', /Shop.*frame/],
    ['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'Did that go out?', /^Shop has/],
    ['Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm đi.', 'Đã báo Docs chưa?', /nhắn Docs.*Shop lo việc này/],
    ['Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm đi.', 'Em nhắn gì cho Docs?', /Docs.*Shop lo việc này/],
  ])('%j, %j, "%s" and then "%s"', async (spoken, yes, words, then, answer) => {
    await ask(spoken, yes); await say(words); reply = 'The model says something.'; expect((await say(then)).replace(/\[\w+\] /g, '')).toMatch(answer); expect(sent()).toHaveLength(1)
  })
  it('and whatever yes comes after it, it goes there no second time', async () => {
    await ask(...BILLS); await say('Yes, ask Shop.'); await say('Yes.'); reply = 'Okay.'
    for (let i = 0; i < 5; i++) await say('Yes.')
    expect(devices.sends.filter(({ agentId }) => reader.agent(agentId)!.name === 'Shop')).toHaveLength(1)
  })
  // Part of it, or the contrary, is another thing than the whole of it.
  it.each(['Yes, have Shop delete the photos from May.', 'Yes, let Shop do May.', 'Yes, let Shop keep the old copies.', 'Yes, and tell Shop.', 'Okay, then tell Shop that.'])('"%s" does not have all of it read back for Shop', async (words) => {
    await ask('Docs found old copies. Delete them?', 'Delete the old copies of the photos from May and June, and keep the new ones.', 'Leave them.'); reply = 'I see.'
    expect(await say(words)).not.toMatch(/Should I ask Shop to delete/)
  })
  it('and "Let Shop do it." behind something else is of that', async () => {
    await ask(...BILLS); reply = 'Shop has the flyer half done, and is stuck on the colours.'; await say('What is Shop doing with the flyer?'); reply = 'I see.'
    expect(await say('Let Shop do it.')).not.toMatch(/Should I ask Shop to pay/)
  })
  // To ask it something, or to have it get the thing, is not to have it done.
  it.each(['Ừ, hỏi Shop đi.', 'Yes, ask Shop about it.', 'Yes, tell Shop about it.', 'Yes, give it to Shop.', 'Yes, get it to Shop.'])('"%s" does not have Shop do it', async (words) => {
    const isVi = words.startsWith('Ừ'); if (isVi) await ask(...ANH); else await ask('Docs has the price list ready. Send it?', 'Send the price list.', 'Keep it.'); reply = 'I see.'
    expect(await say(words)).not.toMatch(/Should I ask Shop to send|Bảo Shop xoá/)
  })
  it.each(["I'll write the summary myself.", 'Push my branch to main.', 'Let Docs open the folder.'])('nor is "%s" for anybody but the one that asks', async (option) => {
    await ask('Docs is through with the summary. Go on?', option, 'Leave it.'); reply = 'I see.'
    expect(await say('Yes, ask Shop.')).not.toMatch(/Should I ask Shop/)
  })
  // What was read back and what goes are the same words, the sum in both.
  it.each([
    [['The printer sent a bill of 80 dollars. Settle it?', 'Settle the bill.', 'Not yet.'], 'Yes, ask Shop.', 'The printer sent a bill of 80 dollars. Should I ask Shop to settle the bill?', 'The printer sent a bill of 80 dollars. Settle the bill.'],
    [['Pay the room deposit of 200 euros?', 'Pay the deposit.', 'Not yet.'], 'Yes, ask Shop.', 'Should I ask Shop to pay the room deposit of 200 euros?', 'Pay the room deposit of 200 euros.'],
    [['Đóng tiền cọc phòng 200 euro nhé?', 'Đóng cọc', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Bảo Shop đóng tiền cọc phòng 200 euro, đúng không?', 'Đóng tiền cọc phòng 200 euro.'],
    // An option with no thing in it: Shop was dropped without a word, and the next yes had Docs pay.
    [['Docs có hóa đơn hai triệu rưỡi. Trả nhé?', 'Có, trả đi', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Docs có hóa đơn hai triệu rưỡi. Bảo Shop trả đi, đúng không?', 'Docs có hóa đơn hai triệu rưỡi. Trả đi.'],
    [['Docs tìm thấy bốn mươi ảnh trùng. Xóa luôn không?', 'Có, xóa đi', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Docs tìm thấy bốn mươi ảnh trùng. Bảo Shop xóa đi, đúng không?', 'Docs tìm thấy bốn mươi ảnh trùng. Xóa đi.'],
    [['Docs can pay the two open bills now, 80 and 200 dollars. Pay them?', 'Yes', 'No'], 'Yes, ask Shop.', 'Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Shop to pay them?', 'Docs can pay the two open bills now, 80 and 200 dollars. Pay them.'],
    // The option says less than the question.
    [['Transfer 300 euros to Kim?', 'Transfer the money.', 'Not yet.'], 'Yes, ask Shop.', 'Should I ask Shop to transfer 300 euros to Kim?', 'Transfer 300 euros to Kim.'],
    // To Shop, "I" is the person.
    [['I have the power bill here, 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'], 'Yes, ask Shop.', 'Docs says: I have the power bill here, 80 dollars. Should I ask Shop to pay the bill?', 'Docs says: I have the power bill here, 80 dollars. Pay the bill.'],
    [['Khách sạn cần cọc 200 euro. Đóng cọc nhé?', 'Đóng cọc', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Khách sạn cần cọc 200 euro. Bảo Shop đóng cọc, đúng không?', 'Khách sạn cần cọc 200 euro. Đóng cọc.'],
  ] as const)('%j "%s"', async ([spoken, yes, no], words, back, goes) => {
    const d = await ask(spoken, yes, no), isVi = words.startsWith('Ừ')
    expect([(await say(words)).replace(/^\[\w+\] /, ''), sent()]).toEqual([back, []])
    const told = await say(isVi ? 'Ừ.' : 'Yes.'); expect([sent(), toldSo(), decisions.open().includes(d)]).toEqual([[goes], ['Docs'], false])
    expect(told).toMatch(isVi ? /^(?:\[\w+\] )?Đã nhắn Shop/ : /^(?:\[\w+\] )?Told Shop/); expect(told.length).toBeLessThan(120)
  })
  it.each([['Yes, ask Shop.', 'Yes.', 'What is Mail doing?', BILLS], ['Yes, let Shop do it instead.', 'Yes.', 'What is Mail doing?', DOUBLES], ['Ừ, để Shop làm đi em.', 'Ừ.', 'Mail đang làm gì?', ANH]] as const)('"%s", an aside, and "%s": it is still for Shop', async (words, yes, aside, [spoken, option, no]) => {
    await ask(spoken, option, no); await say(words); reply = yes === 'Ừ.' ? 'Mail đang viết thư.' : 'Mail is on the letters.'; await say(aside)
    expect(await say(yes)).toMatch(/(?:Should I ask Shop to|Bảo Shop) .*\?$/); expect(sent()).toEqual([])
    await say(yes); await say(yes); expect(orders().map(({ agentId }) => reader.agent(agentId)!.name)).toEqual(['Shop'])
  })
  it('a limit behind it stands in the order, and not in what was told', async () => {
    await ask('Hóa đơn in là 80 đô. Trả nhé?', 'Trả hóa đơn', 'Chưa'); await say('Ừ, để Shop làm đi em.')
    expect(await say('Ừ, nhưng chỉ 40 thôi.')).toMatch(/Hóa đơn in là 80 đô\. Bảo Shop trả hóa đơn, nhưng chỉ 40 thôi, đúng không\?$/)
    await say('Ừ.'); expect(sent()).toEqual(['Hóa đơn in là 80 đô. Trả hóa đơn, nhưng chỉ 40 thôi'])
  })
  // The name of the one that asked stands in what was read back for Shop: "Yes, Docs." had Shop pay.
  it.each([[['I have the power bill here, 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'], 'Yes, ask Shop.', 'Yes, Docs.'], [['Docs có hóa đơn hai triệu rưỡi. Trả nhé?', 'Có, trả đi', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Ừ, Docs.'], [BILLS, 'Yes, ask Shop.', 'Yes, Docs.']] as const)('%j "%s" "%s" gives Shop nothing', async ([spoken, option, no], words, yes) => {
    await ask(spoken, option, no); await say(words); reply = 'I see.'; await say(yes)
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name)).not.toContain('Shop')
  })
  it.each([['No.', BILLS, 'Yes, ask Shop.'], ['Yes, Docs.', BILLS, 'Yes, ask Shop.'], ['Yes, ask Docs.', DOUBLES, 'Yes, ask Shop.'], ['Không.', ANH, 'Ừ, để Shop làm đi em.'], ['Ừ, bảo Docs.', ANH, 'Ừ, để Shop làm đi em.']] as const)('after an aside "%s" is heard, and Shop is not read back again', async (then, [spoken, option, no], words) => {
    await ask(spoken, option, no); await say(words); reply = 'Mail is on the letters.'; await say(words.startsWith('Ừ') ? 'Mail đang làm gì?' : 'What is Mail doing?'); reply = 'I see.'
    expect(await say(then)).not.toMatch(/ask Shop to|Bảo Shop/); expect(sent()).toEqual([])
  })
  it('after an aside a limit is for the one they named as well', async () => {
    await ask(...BILLS); await say('Yes, ask Shop.'); reply = 'Mail is on the letters.'; await say('What is Mail doing?')
    expect(await say('Yes, but only the first one.')).toMatch(/Should I ask Shop to pay the two open bills, but only the first one\?$/)
    await say('Yes.'); expect(orders().map(({ agentId }) => reader.agent(agentId)!.name)).toEqual(['Shop'])
  })
  const ONCE = [[['The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'], 'Yes, ask Shop.', 'Yes.', 'Yes, but only 40.', 'Yes, Docs.', 'What is Mail doing?'], [['Hóa đơn in là 1.200.000đ. Trả nhé?', 'Trả hóa đơn', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Ừ.', 'Ừ, nhưng chỉ 40 thôi.', 'Ừ, Docs.', 'Mail đang làm gì?'], [['Docs có hóa đơn hai triệu rưỡi. Trả nhé?', 'Có, trả đi', 'Chưa'], 'Ừ, để Shop làm đi em.', 'Ừ.', 'Ừ, nhưng chỉ 40 thôi.', 'Ừ, Docs.', 'Mail đang làm gì?'], [ANH, 'Ừ, để Shop làm đi em.', 'Ừ.', 'Ừ, nhưng chỉ 40 thôi.', 'Ừ, Docs.', 'Mail đang làm gì?']] as const
  it.each(ONCE)('%j "%s": given back to Docs with their limit, it goes there once, and with it', async ([spoken, option, no], words, yes, but, back, aside) => {
    const d = await ask(spoken, option, no), beside = async (): Promise<void> => { reply = yes === 'Ừ.' ? 'Mail đang viết thư.' : 'Mail is on the letters.'; await say(aside) }
    await say(words); await beside(); await say(but); await beside()
    const again = await say(back); expect(again).toMatch(/Docs[^.]*40[^.]*\?$/); expect(again).not.toContain('Shop'); await say(yes)
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, /40/.test(text)])).toEqual([['Docs', true]]); expect(decisions.get(d.id)!.how).toBeDefined()
  })
  it.each(ONCE)('%j "%s": given back to Docs right away it goes there once, and that question is over', async ([spoken, option, no], words, yes, _, back) => {
    const d = await ask(spoken, option, no); await say(words); await say(back); await say(yes)
    expect([devices.sends.map(({ agentId }) => reader.agent(agentId)!.name), decisions.get(d.id)!.how !== undefined]).toEqual([['Docs'], true])
    for (let i = 0; i < 3; i++) await say(yes)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Docs.', 'No, Docs.'])('"%s" alone gives it back to Docs too, whose question is over with their yes', async (back) => {
    const d = await ask('The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'); await say('Yes, ask Shop.'); expect(await say(back)).not.toContain('Shop'); expect(sent()).toEqual([]); await say('Yes.')
    expect([devices.sends.map(({ agentId }) => reader.agent(agentId)!.name), decisions.get(d.id)!.how !== undefined]).toEqual([['Docs'], true])
  })
  it('"No, Mail." to that is no new order for Mail, with the bill still open', async () => {
    await ask('The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'); await say('Yes, ask Shop.'); expect(await say('No, Mail.')).not.toMatch(/Mail.*\?$/); expect(sent()).toEqual([])
  })
  it.each(["Yes, but not Docs' one.", 'Yes, but not Docs.'])('"%s" behind what was read back for Shop is still for Shop', async (but) => {
    await ask('The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill.', 'Not yet.'); await say('Yes, ask Shop.')
    expect(await say(but)).not.toMatch(/ask Docs|to the printer/); expect(sent()).toEqual([])
  })
  it.each([[BILLS, 'Yes.', 'What is Mail doing?', 'No.'], [DOUBLES, 'Yes.', 'What is Mail doing?', 'No.'], [ANH, 'Ừ.', 'Mail đang làm gì?', 'Không.']] as const)('%j: a no after an aside is to what was read back for its own agent too', async ([spoken, option, no], yes, aside, then) => {
    const d = await ask(spoken, option, no); if (/\?$/.test(await say(yes))) { reply = yes === 'Ừ.' ? 'Mail đang viết thư.' : 'Mail is on the letters.'; await say(aside); expect(await say(then)).not.toMatch(/\?$/) }
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('and put anew, the question is of the one that asks', async () => {
    await ask(...BILLS); await say('Yes, ask Shop.'); reply = 'I see.'; await say('No.'); await say('What is waiting?')
    expect(await say('Yes.')).not.toMatch(/ask Shop to/); expect(sent()).toEqual([])
  })
  it.each([[BILLS, 'Yes, ask Shop.', 'Yes.', 'What is waiting?'], [ANH, 'Ừ, để Shop làm đi em.', 'Ừ.', 'Còn gì đang chờ?']] as const)('%j: it did not get there, goes once more, and then that question is over', async ([spoken, option, no], words, yes, waits) => {
    const d = await ask(spoken, option, no); await say(words); devices.taking = async () => ({ ok: false, why: 'it is gone' }) as never
    await say(yes); expect(decisions.get(d.id)?.how).toBeUndefined()
    devices.taking = async () => ({ ok: true }); const before = orders().length; await say(yes); expect([orders().length, toldSo(), decisions.open().includes(d)]).toEqual([before + 1, ['Docs'], false])
    await say(waits); for (let i = 0; i < 3; i++) await say(yes); expect(orders()).toHaveLength(before + 1)
  })
  it.each([['Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it.', 'Yes.'], ['Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm đi.', 'Ừ.']])('%j, %j, "%s": nobody was there, it goes once more with their yes, and Docs is told then', async (spoken, yes, words, then) => {
    const d = await ask(spoken, yes); devices.taking = async () => ({ ok: false, why: 'it is gone' }) as never
    const heard = [await say(words)]; expect([heard, toldSo(), decisions.open().includes(d)]).toEqual([heard, [], true])
    devices.taking = async () => ({ ok: true }); heard.push(await say(then)); expect([heard, orders().length, toldSo(), decisions.open().includes(d)]).toEqual([heard, 2, ['Docs'], false])
  })
  // Where it is first asked whether it is to go now, the question has the thing and the day, and the one that asked is told with their yes (2027-01-01).
  it.each((['later', 'unsure'] as const).flatMap((judge) => [
    [judge, 'Put a frame around the cover photo?', 'Put a frame', 'Let Shop do it tomorrow please.', /Shop.*frame around the cover photo, tomorrow\?$/, 'Put a frame around the cover photo, tomorrow.', 'Yes.'],
    [judge, 'The branch is green. Merge it into main?', 'Merge it', 'Let Shop do it tomorrow please.', /Shop.*branch is green.*into main, tomorrow\?$/, 'The branch is green. Merge it into main, tomorrow.', 'Yes.'],
    [judge, 'Sửa lỗi chữ ở trang đầu nhé?', 'Sửa đi', 'Để Shop làm mai nhé.', /Shop.*chữ ở trang đầu, mai nhé\?$/, 'Sửa lỗi chữ ở trang đầu, mai.', 'Ừ.'],
  ] as const))('judged %s, %j, %j, "%s": %s, and with the yes both hear', async (judge, spoken, yes, words, asks, goes, then) => {
    const d = await ask(spoken, yes); settles = judge as never
    const heard = [await say(words)]; expect([heard, devices.sends.length, decisions.open().includes(d)]).toEqual([[expect.stringMatching(asks)], 0, true])
    settles = 'send'; heard.push(await say(then)); expect([heard, sent(), toldSo(), decisions.open().includes(d)]).toEqual([heard, [goes], ['Docs'], false])
  })
  it('and it stays open after a no', async () => {
    const d = await ask(...BILLS); await say('Yes, ask Shop.'); expect(decisions.get(d.id)?.how).toBeUndefined()
    await say('No.'); expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it.each([{ ok: false, why: 'it is gone' }, { ok: false, why: 'no word came back', unknown: true }])('nor where it did not get there, or nobody knows: %j', async (came) => {
    const d = await ask(...BILLS); await say('Yes, ask Shop.'); devices.taking = async () => came as never
    await say('Yes.'); expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it('an order of their own to another one closes nothing, though it is of the same', async () => {
    const d = await ask(...BILLS); model = async () => { await delivery.tell(talk.turn()!, { agents: ['Shop'], message: 'Use only the first two.', words: talk.turn()!.heard }) }
    await say('Tell Shop to use only the first two.'); model = undefined; expect([sent().length, decisions.get(d.id)?.how]).toEqual([1, undefined])
  })
  it('and ten minutes later no yes pays them a second time', async () => {
    await ask(...BILLS); await say('Yes, ask Shop.'); await say('Yes.'); reply = 'Mail is on the letters.'; await say('How is Mail?'); await say('What else is waiting?'); reply = 'I see.'
    for (let i = 0; i < 4; i++) await say('Yes.')
    expect(sent().filter((one) => /pay the two/i.test(one))).toHaveLength(1)
  })
  it('a no to that sends nothing, to nobody', async () => {
    await ask(...BILLS); await say('Yes, ask Shop.'); await say('No.')
    expect(sent().filter((one) => /pay/i.test(one))).toEqual([])
  })
  it.each(['Yes, ask Docs.', 'Yes, ask Shop when it closes.', 'Ask Shop how it did that.', 'Ask Shop.', 'Yes, ask Shop first.', 'No, ask Shop.', 'Yes, but not Shop.'])('"%s" is not read back as that', async (words) => {
    await ask(...BILLS); reply = 'I see.'
    expect(await say(words)).not.toMatch(/ask Shop to pay/i); expect(sent().filter((one) => /pay the two/i.test(one))).toEqual([])
  })
  it('nor where the question speaks of that one itself: it is the answer', async () => {
    await ask('Docs cannot read the scan. Should it ask Shop?', 'Ask Shop.', 'Leave the scan.'); reply = 'I see.'
    expect(await say('Yes, ask Shop.')).not.toMatch(/Should I ask Shop/)
  })
  // What the model asked is taken out, and "A yes won't do here." was all they got for theirs.
  it.each(['Should I tell Shop?', 'Shall I ask them?', ''])('where nothing is left of what the model says ("%s"), the question that waits is put again, and a yes is to that', async (says) => {
    await ask(...BILLS); reply = says
    expect(await say('Yes, ask Shop as well.')).toMatch(/Pay them\?$/); expect(sent()).toEqual([]); reply = 'I see.'
    expect(await say('Yes.')).toBe('Docs can pay the two open bills now, 80 and 200 dollars. Should I ask Docs to pay the two open bills?')
    await say('Yes.'); expect(sent()).toEqual([expect.stringMatching(/^Pay the two open bills/)])
  })
  it.each([
    ["That's Docs's question, not Shop's — save it every five minutes, not every one?", /^Save it every five minutes, not every one$/],
    ['Shop only builds and tests, so did you mean Docs should save it every five minutes?', /^Save it every five minutes$/],
    ['Save it every five minutes, not every one, yes?', /^Save it every five minutes, not every one$/],
  ])('"%s", which changes what was asked: a yes sends what it asks for, and nothing that it says beside it', async (asks, goes) => {
    await ask('Docs wants to save the draft every minute. Okay?', 'Save the draft every minute.', 'Keep it as it is.'); reply = asks
    await say('Yes, tell Shop five minutes is enough.'); reply = 'I see.'; expect(sent()).toEqual([])
    for (let n = 0; n < 2 && !sent().length; n++) await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(goes)])
  })
  it.each(['Did you mean Docs, and something else for Shop?', 'Did you mean Shop should pay them?', "That's a question of Docs, not Shop's, or is it?", 'Shop has no hand in the bills, and Docs has: what now, wait?'])('"%s": no yes to it sends any of it, to anybody', async (asks) => {
    await ask(...BILLS); reply = asks
    await say('Yes, ask Shop about it as well.'); reply = 'I see.'
    await say('Yes.')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent().filter((one) => !/^(?:Yes: )?Pay the two open bills/i.test(one))).toEqual([])
  })
  it.each(['Shop builds and tests, not the bills — did you mean Docs should pay them?', 'Shop builds and tests, not the bills, did you mean Docs should pay them', "That's Docs's question, not Shop's — pay the two open bills?"])('nor does "%s" go where the model itself sends it, or offers it', async (asks) => {
    await ask(...BILLS); reply = asks
    await say('Yes, ask Shop about it as well.'); tells(asks); await say('Yes.'); await say('Yes.')
    expect(sent().filter((one) => /did you mean|builds and tests|question/i.test(one))).toEqual([])
    model = undefined; reply = `</say><offer to="Docs">${asks}</offer><say>`; await say('What about the bills?'); reply = 'I see.'
    await say('Yes.'); await say('Yes.')
    expect(sent().filter((one) => /did you mean|builds and tests|question/i.test(one))).toEqual([])
  })
  it.each([['Harbor builds and tests', true], ['Walnut pays only the small one', true], ["That's the other one", true], ['The one I told you of', true], ['Every five minutes, not every one', false], ['Only the big ones', false], ['Pay them on Friday', false]])('"%s" is a remark: %s', (words, is) => { expect(isRemark(words, ['Walnut', 'Harbor'])).toBe(is) })
  it.each([
    ['Harbor builds and tests, not the bills — did you mean Walnut should pay them?', { act: 'Pay them', to: 'Walnut' }],
    ["That's Walnut's question, not Harbor's, pay the two bills?", { act: 'Pay the two bills' }],
    ['Did you mean Harbor should pay them?', { act: 'Pay them', to: 'Harbor' }],
    ['Harbor builds and tests — the two open ones?', { act: 'The two open ones' }],
    ['Harbor builds and tests, not the bills?', undefined], ['Shall I tell Walnut to pay them?', { act: 'Pay them', to: 'Walnut' }], ['You mean Walnut should pay both, not Harbor?', { act: 'Pay both', to: 'Walnut' }],
    ['Pay them on Friday, not today?', undefined], ['Every five minutes, not every one?', undefined], ['Walnut pays only the small one, not both?', undefined], ['Pay both bills — the small one first?', undefined],
  ])('what "%s" asks for is %j', (question, asks) => { expect(askedIn(question, ['Walnut', 'Harbor', 'Magnet'], ['pay', 'leave'], 'en')).toEqual(asks) })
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
  it('among others too', async () => {
    await people()
    expect(await tapped('The import works. I would remove the spare list after it. Okay?')).toBe('I would remove the spare list after it. Okay?')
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

// Docs's delete is open, "Bảo Shop chỉ dùng hai tấm đầu thôi.", and four times "Ừ.": not a word to any, where "Yes." has the question put again (2027-01-01).
describe('a yes in either tongue, with the question of an agent still open', () => {
  describe.each(['without a reader', 'where the reader finds no answer in the first one'])('%s', (which) => {
    let isFirst: boolean
    beforeEach(async () => {
      isFirst = true
      if (which === 'without a reader') return
      await talk.close(); const book = new Book(folder(), now)
      talk = openTalk({ book, reader, reads: async ({ d }) => ({ options: d.options.map((_, at) => (at === 0 && !isFirst ? 1 : 0)), ways: { own: 0, later: 0, over: 0, else: isFirst ? 1 : 0 } }), decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now, whom: async () => odds, bears: async () => [] })
      talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
      for (let n = 0; n < 6; n++) await say('how is Docs')
    })
    const GONE = async (isVi: boolean): Promise<void> => { model = async () => { await delivery.tell(talk.turn()!, { agents: ['Shop'], message: isVi ? 'Chỉ dùng hai tấm đầu thôi.' : 'Use only the first two.', words: talk.turn()!.heard }) }; const told = await say(isVi ? 'Bảo Shop chỉ dùng hai tấm đầu thôi.' : 'Tell Shop to use only the first two.'); model = undefined; expect([told, sent().length]).toEqual([expect.stringMatching(/Shop: /), 1]) }
    const ASIDE = async (isVi: boolean): Promise<void> => { reply = isVi ? 'Shop đang làm hướng dẫn, chưa có gì mới.' : 'Shop is on the guide, and has nothing new.'; await say(isVi ? 'Shop đang làm gì?' : 'What is Shop doing?'); reply = 'I see.' }
    it.each([['Yes.', GONE], ['Yeah.', GONE], ['Ừ.', GONE], ['Vâng ạ.', GONE], ['Dạ.', GONE], ['Yes.', ASIDE], ['Ừ.', ASIDE], ['Dạ.', ASIDE]] as const)('"%s" behind something else', async (yes, between) => {
      const isVi = !yes.startsWith('Y')
      await (isVi ? ask('Docs muốn xoá bốn mươi dòng trùng. Xoá nhé?', 'Xoá bốn mươi dòng trùng.', 'Giữ các dòng trùng.') : ask('Docs found forty doubles. Delete them?', 'Delete the forty doubles.', 'Keep the doubles.'))
      await between(isVi); const before = sent().length
      // The first behind "Told Shop" may be a nod to that, and get no word (office.spec.ts). The next is none.
      const nod = between === GONE ? await say(yes) : ''; expect(sent()).toHaveLength(before)
      const back = [nod || await say(yes)]; isFirst = false; expect([back[0], sent().length]).toEqual([expect.stringMatching(/\?$/), before])
      for (let i = 0; i < 3 && sent().length === before; i++) { back.push(await say(yes)); expect(back.at(-1)).not.toBe('') }
      expect(sent().slice(before)).toEqual([expect.stringMatching(/^(?:Delete the forty doubles|Xoá bốn mươi dòng trùng)/)]); expect(back.length).toBeLessThan(4)
    })
    it.each([['Yes, ask Shop.', 'Yes.'], ['Ừ, để Shop làm đi em.', 'Ừ.']])('"%s", and what it asked is with another: more yeses give it to nobody else', async (words, yes) => {
      isFirst = false
      await (yes === 'Ừ.' ? ask('Docs muốn xoá bốn mươi dòng trùng. Xoá nhé?', 'Xoá bốn mươi dòng trùng.', 'Giữ các dòng trùng.') : ask('Docs found forty doubles. Delete them?', 'Delete the forty doubles.', 'Keep the doubles.'))
      await say(words); await say(yes); expect(sent()).toHaveLength(1)
      for (let i = 0; i < 4; i++) await say(yes)
      expect(sent()).toHaveLength(1)
    })
  })
})

// "Ừ." right behind what was read back was read as no answer eight times of nine (2027-01-01): code knows it. What is less plain than that stays with the reader.
describe('a bare yes to what cannot be taken back, where the reader finds no answer in it', () => {
  beforeEach(async () => {
    await talk.close(); const book = new Book(folder(), now)
    talk = openTalk({ book, reader, reads: async ({ d }) => ({ options: d.options.map(() => 0), ways: { own: 0, later: 0, over: 0, else: 1 } }), decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now, whom: async () => odds, bears: async () => [] })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
    for (let n = 0; n < 6; n++) await say('how is Docs')
  })
  const back = async (yes: string): Promise<void> => { model = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Delete the old drafts.', words: 'Tell Docs to delete the old drafts.' }) }; expect(await say(yes)).toMatch(/delete the old drafts\?$/); model = undefined }
  it.each(['Yes.', 'Yeah!', 'Ừ.', 'Vâng ạ.', 'yes'])('"%s" sends it', async (yes) => {
    await back('Tell Docs to delete the old drafts.'); await say(yes); expect(sent()).toHaveLength(1)
  })
  it.each(['Yes,', 'Yes -', 'Yes…', 'Yes?'])('"%s" does not', async (yes) => {
    await back('Tell Docs to delete the old drafts.'); await say(yes); expect(sent()).toEqual([])
  })
  it('nor does one that may be to somebody else, or that comes minutes later', async () => {
    await back('Tell Docs to delete the old drafts.'); odds = -0.5; await say('Yes.'); odds = 4
    expect(sent()).toEqual([])
    await back('Tell Docs to delete the old drafts.'); await say('Yes.', 50_000)
    expect(sent()).toEqual([])
  })
})

// Its question was open still, and others had come up since: "Tell it to stop." went to it as its answer, at once, and its question was closed by that (2027-01-01).
describe('"it" behind the question of one, once others came up', () => {
  it.each((['own', 0, undefined] as const).flatMap((read) => [
    ['How are Shop and Garden?', 'Both are at their work.', 'Tell it to stop.'], ['Are Shop and Garden still working?', 'Both said they are.', 'Ask it how long it takes.'],
    ['How are the other two?', 'Both are at their work.', 'Tell them to stop.'], ['Shop với Garden sao rồi?', 'Cả hai vẫn đang làm.', 'Bảo nó dừng lại.'],
  ].map(([first, last, order]) => [read, first!, last!, order!] as const)))('is no answer to that one, be it read as %s: "%s" "%s" "%s"', async (read, first, last, order) => {
    const garden = reader.add('Garden'); expect(garden.name).toBe('Garden')
    const d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square'), from = devices.sends.length
    reply = last; await say(first); reads = read; reply = 'Should I tell it to stop?'
    const back = await say(order)
    expect(back).toMatch(/\?$/u)
    expect(back).not.toMatch(/Should I tell it/u)
    expect(devices.sends.slice(from)).toEqual([])
    // A yes says not which, and answers nothing that was asked before that; a name alone finishes what they had said.
    reads = 0; expect(await say('Yes.')).toBe(back)
    expect(devices.sends.slice(from)).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
    let told: unknown; reads = undefined; model = async () => { const turn = talk.turn(); told = [turn?.earlier, turn?.heard] }
    await say('Shop.')
    expect(told).toEqual([`${order} … Yes.`, 'Shop.'])
  })
  // The model's own question as well: "Yes." to it had sent the stop to both of them, or an answer to what was open before.
  it.each(['Which one, Shop or Garden?', 'Do you mean Shop or Garden?', 'Which one should stop, Shop or Garden?', 'Which one do you want to stop?'].flatMap((own) => [true, false].map((isOpen) => [own, isOpen] as const)))('and a yes to "%s" is to nothing, with a question open: %s', async (own, isOpen) => {
    reader.add('Garden')
    const d = isOpen ? await ask('The lamps are drawn. Should they be round?', 'Round', 'Square') : undefined, from = devices.sends.length
    reply = 'Both are at their work.'; await say('How are the other two?')
    reply = own; const back = await say('Tell it to stop.')
    reads = 0; model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: turn.heard.includes('Shop') ? ['Shop'] : ['Garden', 'Shop'], message: 'Stop.', words: turn.heard }) }
    expect(await say('Yes.')).toBe(back)
    expect([devices.sends.slice(from), d && decisions.get(d.id)!.how]).toEqual([[], undefined])
    reads = undefined; await say('Shop.')
    expect(devices.sends.slice(from).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual(['Shop: Stop.'])
  })
  it('and a no to which one it is lets all be as it is', async () => {
    const d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square'), from = devices.sends.length
    reply = 'Both are at their work.'; await say('How are the other two?'); reads = 'own'
    expect(await say('Tell it to stop.')).toBe('Who should I tell to stop?')
    reads = 1; await say('No.')
    expect(devices.sends.slice(from)).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  // "Tell them ..." of the two that were just named was asked about, as "it" is (2027-01-01).
  it.each((['own', 0, undefined] as const).flatMap((read) => [
    ['How are Shop and Garden?', 'Shop is at the front page, and Garden at the guide.', 'Tell them to write down what is left.'], ['Are Shop and Garden still working?', 'Both are at their work.', 'Tell them to write down what is left.'],
    ['Are Shop and Garden still working?', 'Both are at their work.', 'Tell both to write down what is left.'], ['How are Shop and Garden?', 'Shop is at the front page, and Garden at the guide.', 'Tell both of them to write down what is left.'],
    ['How are Shop and Garden?', 'Shop is at the front page, and Garden at the guide.', 'Tell the two of them to write down what is left.'],
    ['Shop với Garden sao rồi?', 'Shop đang làm trang đầu, Garden viết bài.', 'Bảo cả hai ghi lại việc còn dở.'], ['Shop với Garden sao rồi?', 'Shop đang làm trang đầu, Garden viết bài.', 'Bảo tụi nó ghi lại việc còn dở.'],
  ].map(([first, last, order]) => [read, first!, last!, order!] as const)))('and "them" are the two that were just named, read as %s: "%s" "%s" "%s"', async (read, first, last, order) => {
    const garden = reader.add('Garden'), d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square'), from = devices.sends.length
    reply = last; await say(first); reads = read; reply = 'I see.'
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop', 'Garden'], message: order.startsWith('Bảo') ? 'Ghi lại việc còn dở.' : 'Write down what is left.', words: turn.heard }) }
    expect(await say(order)).not.toMatch(/\?$/u)
    expect(devices.sends.slice(from).map(({ agentId }) => agentId).sort()).toEqual([garden.id, reader.agents().find(({ name }) => name === 'Shop')!.id].sort())
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it.each(['own', 0] as const)('is for the one that came up alone, and no answer, be it read as %s', async (read) => {
    const d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square'), from = devices.sends.length
    reply = 'Shop is at work.'; await say('How is Shop?'); reads = read; reply = 'I see.'
    await say('Tell it to stop.')
    expect(devices.sends.slice(from).filter(({ agentId }) => agentId === docs.id)).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it.each(['It should be round.', 'Round.', 'Tell Docs to make them round.', 'Tell Docs to draw them round.', 'Docs, make them round.'])('and an answer is one still: "%s"', async (words) => {
    const d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square')
    reply = 'Both are at their work.'; await say('How are the other two?'); reads = 0
    await say(words)
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it('is that one where nobody else came up, and what is asked back names it', async () => {
    const d = await ask('The lamps are drawn. Should they be round?', 'Round', 'Square'), from = devices.sends.length
    reply = 'Just past nine.'; await say('What time is it?'); reply = 'Should I tell it to stop?'
    expect(await say('Tell it to stop.')).not.toMatch(/tell it/u)
    expect(devices.sends.slice(from)).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
})

// "Hỏi Sóng mở két thế nào." has the form of a question: where the model wrote nothing twice, Chief told what it last knew of that agent, and the order was lost (2027-01-01).
describe('an order to ask an agent, where the model writes nothing', () => {
  const goes = (from: number): string[] => devices.sends.slice(from).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  it.each([
    ['Ask Shop how the safe opens.', /^Nothing went to Shop yet\. Should I tell Shop .*how the safe opens\?$/u], ['Hỏi Shop mở két thế nào.', /^Chưa gửi gì cho Shop\. Bảo Shop .*mở két thế nào.*\?$/u],
    ['Hỏi Shop cái đèn ở đâu.', /^Chưa gửi gì cho Shop\. Bảo Shop .*cái đèn ở đâu.*\?$/u], ['Hỏi Shop mấy giờ xong.', /^Chưa gửi gì cho Shop\. Bảo Shop .*mấy giờ xong.*\?$/u],
  ] as const)('is not lost, and they hear that it did not go: "%s"', async (words, hears) => {
    reader.write(reader.agents().find(({ name }) => name === 'Shop')!, 'agent', 'The front page is done, and the prices are on it.')
    const from = devices.sends.length; reply = ''
    expect(await say(words)).toMatch(hears)
    expect(goes(from)).toEqual([])
    await say(words.startsWith('Ask') ? 'Yes.' : 'Ừ.')
    expect(goes(from)).toEqual([expect.stringMatching(/^Shop: .*(?:how the safe opens|mở két thế nào|cái đèn ở đâu|mấy giờ xong)/iu)])
  })
  // "Shop is at the front page." was all they heard of an order that the model had let lie twice.
  it.each([
    ['Ask Shop how the safe opens.', 'Shop is at the front page.'], ['Ask Shop how the safe opens.', 'Shop has not said. Should I ask Shop?'], ['Tell Shop to open the safe.', 'Shop is at the front page.'],
    ['Hỏi Shop mở két thế nào.', 'Shop đang làm trang đầu.'], ['Hỏi Shop mở két thế nào.', 'Shop chưa nói. Hỏi Shop nhé?'], ['Hỏi Shop mấy giờ xong.', 'Shop chưa nói. Hỏi Shop nhé?'], ['Bảo Shop mở két.', 'Shop chưa mở. Bảo Shop nhé?'],
    // And with a word of the order in it: "The window is open." was all they heard of "Tell Ribbon to close the window."
    ['Tell Shop to close the window.', 'The window is open.'], ['Tell Shop to delete the old lists.', 'There are nine lists.'], ['Ask Shop how many pages there are.', 'Shop is on page two.'], ['Shop, close the window.', 'The window is open.'],
    ['Hỏi Shop có mấy trang.', 'Shop đang ở trang hai.'], ['Bảo Shop đóng cửa sổ.', 'Cửa sổ đang mở.'],
  ])('nor where it only tells how things are: "%s" "%s"', async (words, wrote) => {
    const from = devices.sends.length; reply = wrote
    expect(await say(words)).toMatch(/(?:Should I (?:tell|ask)|Bảo|Hỏi) Shop.*\?$/u)
    expect(goes(from)).toEqual([]); reply = ''
    await say(/^(?:Ask|Tell|Shop,)/u.test(words) ? 'Yes.' : 'Ừ.')
    expect(goes(from)).toHaveLength(1)
  })
  it.each([
    ['Ask Shop how it is going.', 'Shop is at the front page.'], ["Ask Shop what it's doing.", 'Shop is at the front page.'], ['Ask Shop for an update.', 'Shop is at the front page.'],
    ['Tell Shop to close the window.', 'Shop already closed the window at nine.'], ['Bảo Shop đóng cửa sổ.', 'Shop đã đóng cửa sổ lúc chín giờ rồi.'],
    ['Hỏi Shop tới đâu rồi.', 'Shop đang làm trang đầu.'], ['Hỏi Shop xong chưa.', 'Shop đang làm trang đầu.'], ['Hỏi Shop đang làm gì.', 'Shop đang làm trang đầu.'],
  ])('and how things are is the answer where they ask for just that: "%s"', async (words, wrote) => {
    reply = wrote
    expect(await say(words)).toBe(wrote)
  })
  // "Shop says there are nine pages. Nothing went to Shop yet. Should I tell Shop to tell me how many pages there are?" had asked for what was just said (2027-01-02).
  const SAID_IT = [
    ['Ask Shop how many pages there are.', 'Shop says there are nine pages.'], ['Can you ask Shop how many pages there are?', 'Shop says nine.'], ['Ask Shop when the show starts.', 'Shop says the show starts at seven thirty.'],
    ['Ask Shop what color the gate is.', 'The gate is red.'], ['Ask Shop if the bell has come.', 'It has come, Shop says.'], ['Hỏi Shop có mấy trang.', 'Shop nói có chín trang.'], ['Hỏi Shop cái đèn ở đâu.', 'Đèn ở trong kho.'],
  ] as const
  it.each(SAID_IT)('and what was just said is asked of nobody: "%s" "%s"', async (words, wrote) => {
    const from = devices.sends.length; reply = wrote; isBorne = true
    expect(await say(words)).toBe(wrote)
    expect([goes(from), judged]).toEqual([[], [{ heard: words, said: wrote }]]); reply = 'I see.'
    await say('Yes.')
    expect(goes(from)).toEqual([])
  })
  it.each([...SAID_IT, ['Ask Shop how many pages there are.', 'Shop is on page two.'], ['Hỏi Shop có mấy trang.', 'Shop đang ở trang hai.']] as const)('but where that is not surely what they wanted to know, it is asked for: "%s" "%s"', async (words, wrote) => {
    const from = devices.sends.length; reply = wrote; isBorne = true; isAnswered = false
    expect(await say(words)).toMatch(/^.+ (?:Nothing went to Shop yet[.] Should I|Chưa gửi gì cho Shop[.] (?:Bảo|Hỏi) Shop) .*[?]$/u)
    expect(goes(from)).toEqual([])
  })
  it.each([
    ['Ask Shop to close the window.', 'The window is closed.'], ['Ask Shop for the list of pages.', 'There is a list of pages.'], ['Tell Shop to print nine pages.', 'There are nine pages.'], ['Ask Shop again how many pages there are.', 'There are nine pages.'], ['Bảo Shop đóng cửa sổ.', 'Cửa sổ đóng.'],
  ])('and an order to do something, or to ask again, is never done with by what is known: "%s"', async (words, wrote) => {
    reply = wrote; isBorne = true
    expect([await say(words), judged]).toEqual([expect.stringMatching(/(?:Should I|Bảo) .*Shop.*[?]$|I didn't send "Ask Shop again/u), []])
  })
  // "There are nine pages." was all they heard, and the print was lost (2027-01-02).
  it.each([
    ['Ask Shop how many pages there are and tell it to print them.', 'There are nine pages.'], ['Ask Shop how many pages there are, then close the window.', 'There are nine pages.'],
    ['Ask Shop how many pages there are. And tell Docs to print the map.', 'There are nine pages.'],
    ['Hỏi Shop có mấy trang rồi bảo nó in ra.', 'Có chín trang.'],
  ])('and with more behind it the answer to the first settles nothing: "%s"', async (words, wrote) => {
    const from = devices.sends.length; reply = wrote; isBorne = true
    const all = await say(words)
    expect([all === wrote, judged, goes(from)]).toEqual([false, [], []])
    expect(all).toMatch(/Should I|I didn't send|Chưa gửi|[?]$/u)
  })
  // The model was asked a second time first, for a second in which they heard nothing (2027-01-02).
  it('the judge is asked in place of asking the model again', async () => {
    let asks = 0
    reply = 'Shop says the show starts at seven thirty.'; isBorne = true; model = async () => { asks++ }
    expect([await say('Ask Shop when the show starts.'), asks, judged.length]).toEqual([reply, 1, 1])
    isAnswered = false; asks = 0; judged = []
    expect(await say('Ask Shop when the next show starts.')).toMatch(/Should I tell Shop .*[?]$/u)
    // What it wrote the same again is judged once.
    expect([asks, judged.length]).toEqual([2, 1])
  })
  // To "Ask Docs when the show starts.", right behind its news, a judge found nothing decided, and they were asked whether to ask.
  it.each(['Ask Shop when the show starts.', 'Please ask Shop how many pages there are.', 'Chief, ask Shop if the bell has come.', 'Hỏi Shop có mấy trang.'].flatMap((one) => (['open', 'unsure'] as const).map((how) => [one, how] as const)))('and one to ask goes at once where a judge finds nothing decided in it, or cannot say: "%s" %s', async (words, how) => {
    const from = devices.sends.length, message = words.replace(/^.*?Shop /u, '').replace(/^./u, (one) => one.toUpperCase())
    settles = how; reply = ''; model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message, words: turn.heard }) }
    await say(words)
    expect(goes(from)).toEqual([`Shop: ${message}`])
  })
  it.each(['Maybe ask Shop when the show starts.', 'I could ask Shop when the show starts.', 'Should I ask Shop when the show starts?', 'Ask Shop when the show starts, or maybe not.', 'Ask Shop when the show starts, I think.', 'Tell Shop to close the window.'])('but not where they only lean to it, or order something done: "%s"', async (words) => {
    const from = devices.sends.length
    settles = 'open'; reply = ''; model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: /window/u.test(words) ? 'Close the window.' : 'When does the show start?', words: turn.heard }) }
    await say(words)
    expect(goes(from)).toEqual([])
  })
  it.each(['hold', 'later'] as const)('nor where the judge says %s', async (how) => {
    const from = devices.sends.length
    settles = how; reply = ''; model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'When does the show start?', words: turn.heard }) }
    await say('Ask Shop when the show starts.')
    expect(goes(from)).toEqual([])
  })
  it('and what nothing bears out settles nothing', async () => {
    reply = 'There are nine pages.'
    expect(await say('Ask Shop how many pages there are.')).toMatch(/^Nothing went to Shop yet[.] Should I tell Shop .*how many pages there are[?]$/u)
  })
  it.each(['How is Shop?', 'Did Shop close the window?', 'Is Shop closing the window?', 'I told Shop to close the window.', 'Hỏi Shop chưa?', 'Hỏi Shop rồi à?', 'Đã hỏi Shop chưa?'])('and what they ask Chief is no order: "%s"', async (words) => {
    const from = devices.sends.length; reply = ''
    expect(await say(words)).not.toMatch(/Nothing went|Chưa gửi gì/u)
    expect(goes(from)).toEqual([])
  })
})

// "Let it know I am out until noon." was met with "I won't tell Docs yet.": the judge took their own noon for when to tell it (2027-01-01).
describe('what they tell of themselves, behind an open question', () => {
  const tellsIt = (words: string): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Docs'], message: words, words: turn.heard }) } }
  it.each((['hold', 'later'] as const).flatMap((judge) => [['Let it know I am out until noon.', 'I am out until noon.'], ["Tell Docs I'm away until Monday.", "I'm away until Monday."], ['Báo nó là mình nghỉ tới trưa.', 'Mình nghỉ tới trưa.']].map(([words, goes]) => [judge, words!, goes!] as const)))('goes, be it judged as %s: "%s"', async (judge, words, goes) => {
    const d = await ask('Docs can start the long build now. Start it?', 'Start it', 'Wait'), from = devices.sends.length
    settles = judge; reads = 'own'; model = async () => { settles = 'send'; const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Docs'], message: goes, words: turn.heard }) }
    expect(await say(words)).not.toMatch(/won.t tell|Chưa nói|chưa báo/iu)
    expect(devices.sends.slice(from).map(({ text }) => text.split('\n')[0])).toEqual([goes])
    expect(decisions.get(d.id)!.how).not.toBe('said')
  })
  it.each(["Tell Docs I'm away until Monday, but not yet.", 'Tell it once I am back.', 'Let it know later.'])('and stays where the telling is to wait: "%s"', async (words) => {
    await ask('Docs can start the long build now. Start it?', 'Start it', 'Wait'); const from = devices.sends.length
    settles = 'hold'; reads = 'own'; tellsIt(words)
    await say(words)
    expect(devices.sends.slice(from)).toEqual([])
  })
})

// "Ribbon nhé.", to Chief's own "Which one?", got "Sent to Ribbon!": the name alone had been taken for English (2027-01-01).
describe('a name alone', () => {
  const vi = /Shop (?:có|nhận)|cho Shop|nhắn Shop/u
  it.each(['Shop nhé.', 'Shop.', 'Shop đi.', 'Ừ, Shop nhé.'])('leaves the language of the talk as it is: "%s"', async (name) => {
    reply = 'Shop hay Docs?'; await say('Bảo nó nghỉ tay đi.'); reply = 'Ok.'
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Nghỉ tay đi.', words: turn.heard }) }
    expect(await say(name)).toMatch(vi)
  })
  it.each(['Shop.', 'Shop, please.'])('and so in an English one: "%s"', async (name) => {
    reply = 'Shop or Docs?'; await say('Tell it to take a rest.'); reply = 'Ok.'
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Take a rest.', words: turn.heard }) }
    expect(await say(name)).toMatch(/Told Shop|Shop now|to Shop|with Shop/u)
  })
  it('and English behind it changes it', async () => {
    reply = 'Shop hay Docs?'; await say('Bảo nó nghỉ tay đi.'); reply = 'Ok.'
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Take a rest today.', words: turn.heard }) }
    expect(await say('Tell Shop to take a rest today.')).toMatch(/^(?:\[\w+\] )?Told Shop/u)
  })
})
