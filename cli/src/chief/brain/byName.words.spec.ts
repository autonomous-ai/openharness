/** Which words are a yes with the agent's name, and which only have both in them. */
import { describe, expect, it } from 'vitest'
import { answerByName, isBareAnswer, nameCue, needsName, takeByName } from './byName.js'
import { FakeReader } from './testing/fakes.js'
import { isNo, isYes } from './heard.js'

const reader = new FakeReader(), [shop, docs, harbor] = ['Shop', 'Docs', 'Harbor'].map((name) => reader.add(name).id) as [string, string, string]
const by = (heard: string, ...whom: string[]): string | undefined => { const one = answerByName(heard, whom, reader.agents()); return one === undefined ? undefined : isNo(one) ? 'no' : isYes(one) ? 'yes' : one }

it.each(['Yes, Shop.', 'yes shop', 'Yeah, Shop.', 'Shop, yes.', 'Tell Shop yes.', 'Please tell Shop yes.', 'Okay, Shop.', 'Yes. Shop.', 'Yes, the Shop.', 'Yes please, Shop.', 'Ừ, Shop.', 'Ừ Shop nhé.', 'Shop, ừ.', 'Bảo Shop ừ.', 'Nói với Shop có.', 'Được, Shop.'])('"%s" is a yes', (heard) => {
  expect(by(heard, shop)).toBe('yes')
})
it.each(['No, Shop.', 'Tell Shop no.', 'Không, Shop.', 'Shop, no.', 'Bảo Shop không.'])('"%s" is a no', (heard) => { expect(by(heard, shop)).toBe('no') })
it.each([
  'Yes, Shop is open till six.', "Shop? Yeah, I'll call them.", 'Yes, the shop closes at ten.', 'Shop?', 'Shop.', 'Yes.', 'Yeah, I went to the shop.', 'Yes, Docs.', 'Did you say yes to Shop?', 'Yes, Shop?', 'No, Shop is closed on Mondays.',
  'Yes, shop there if you like.', 'Yes, Shop and Docs.', 'Ừ, Shop mở cửa tới sáu giờ.', 'Shop à? Ừ, để gọi cho.', "Yes. Shop wasn't there.", 'Say yes to the shop on Monday.',
])('"%s" is none', (heard) => { expect(by(heard, shop)).toBeUndefined() })
it('a yes for two has both their names, and for more all of them', () => {
  expect([by('Yes, Shop and Docs.', shop, docs), by('Yes, Shop.', shop, docs), by('Yes, all of them.', shop, docs, harbor), by('Ừ, tất cả.', shop, docs, harbor), by('Yes.', shop, docs, harbor)]).toEqual(['yes', undefined, 'yes', 'yes', undefined])
})

it.each(['Yes.', 'Yeah.', 'Sure.', 'Okay.', 'Go ahead.', 'Mm-hm.', 'No.', 'Ừ.', 'Được luôn.', 'Chốt vậy.', 'Không.', 'Thôi.', 'Yes, yes, yes, it is.', 'Yes, mum.', "No, that's mine."])('"%s" needs the name', (heard) => {
  expect(needsName(heard, 'The poster is ready. Print it? Print it now Wait with it', reader.agents())).toBe(true)
})
it.each(['Print it.', 'Yes, print it.', 'Tell Shop to print it.', 'The short one.', 'Friday.', 'Wait with it.', 'In đi.'])('"%s" does not', (heard) => {
  expect(needsName(heard, 'The poster is ready. Print it? Print it now Wait with it', reader.agents())).toBe(false)
  expect(isBareAnswer(heard)).toBe(false)
})

it('the cue names whom it is for', () => {
  expect([nameCue(['Shop'], 'en'), nameCue(['Shop'], 'vi'), nameCue(['Shop', 'Docs'], 'en'), nameCue(['Shop', 'Docs', 'Harbor'], 'en')])
    .toEqual(['To confirm, say “yes, Shop.”', 'Để xác nhận, nói “ừ, Shop”.', 'To confirm, say “yes, Shop and Docs.”', 'To confirm, say “yes, all of them.”'])
})
const cue = (over?: number) => ({ whom: [shop], text: 'Should I ask Shop to print it?', hasCue: true, ...(over !== undefined && { over }) })
it("Chief's own cue, heard back, is no yes, whatever of it the microphone caught", () => {
  for (const said of ['Yes, Shop.', 'yes shop']) expect([takeByName(said, 1_000, cue(), reader.agents()), takeByName(said, 1_200, cue(1_000), reader.agents())]).toEqual([{ isEcho: true }, { isEcho: true }])
  expect(takeByName('To confirm, say yes, Shop.', 1_100, cue(1_000), reader.agents()) ?? {}).not.toHaveProperty('heard')
})
it.each([[600, { heard: 'Yes.' }], [8_500, { heard: 'Yes.' }], [9_500, { heard: 'Yes.', needsName: true, isLate: true }]])('the name counts for that question alone: %i ms after it', (after, taken) => {
  expect(takeByName('Yes, Shop.', 1_000 + after, { ...cue(1_000), hasCue: false }, reader.agents())).toEqual(taken)
})
it('once it was asked for it counts however late, but for what is private', () => {
  expect(takeByName('Yes, Shop.', 30_000, cue(1_000), reader.agents())).toEqual({ heard: 'Yes.' })
  expect(takeByName('Yes, Shop.', 30_000, { ...cue(1_000), isToRead: true }, reader.agents())).toMatchObject({ needsName: true })
})
it('and behind a question with no cue in it, also where they come in early', () => {
  expect(takeByName('Yes, Shop.', 1_000, { ...cue(), hasCue: false }, reader.agents())).toEqual({ heard: 'Yes.' })
})

describe('the name need not stand right behind the yes', () => {
  const [cau, nhan] = ['Cau', 'Nhãn'].map((name) => reader.add(name).id) as [string, string]
  const OFFER = 'Should I ask Shop to print it?', OFFER_VI = 'Để hỏi Cau in luôn nhé?'
  const taken = (heard: string, whom: string, text: string, isToRead = false): string | undefined => takeByName(heard, 3_000, { whom: [whom], text, over: 1_000, hasCue: false, ...(isToRead && { isToRead }) }, reader.agents())?.heard
  it.each([
    'Yep, that one is for Shop.', 'Yes, tell Shop.', 'Sure, Shop can go.', 'Yeah, go ahead with Shop.', 'Let Shop do it, yes.', "That's right, send it to Shop.", 'I agree, Shop may do that.', "Okay, that's fine for Shop.",
    'Absolutely, please let Shop know.', 'Shop has my yes.', "Tell Shop it's a yes.", 'Yes. The Shop one.', 'Right, yes, give Shop the go-ahead.', 'You can tell Shop I said yes.', 'Yes to Shop, thanks.', "Shop's okay, go on.", 'For sure, Shop.', 'By all means, Shop.', "Let's do it, Shop.", 'That works, Shop.',
  ])('"%s" is a yes, behind a question and behind an offer', (heard) => {
    expect([taken(heard, shop, OFFER), taken(heard, shop, 'Shop asks: Print it?')]).toEqual(['Yes.', 'Yes.'])
  })
  it.each([
    'Đúng rồi gửi cho cau đi', 'Ừ, cái đó cho Cau.', 'Được, để Cau làm đi.', 'Ok, nói với Cau đi em.', 'Cau làm luôn đi, được đó.', 'Vâng, bảo Cau làm vậy đi.', 'Duyệt cho Cau nhé.', 'Đồng ý với Cau.', 'Ờ đúng, việc của Cau đó.', 'Ừ thì Cau cứ làm đi.',
    'Ờ, để Cau làm đi.', 'Phải rồi, nhắn cho Cau luôn nha.', 'Cau nhé, chốt.', 'Bảo Cau là được.', 'Cau thì ok rồi đó.', 'Cau thì ổn, làm đi.', 'Cau được rồi nha.', 'Oke luôn, Cau.',
  ])('"%s" is one too', (heard) => {
    expect([taken(heard, cau, OFFER_VI), taken(heard, cau, 'Cau hỏi: In luôn nhé?')]).toEqual(['Ừ.', 'Ừ.'])
  })
  it.each([['Send it to Shop.', shop, OFFER, 'Shop asks: Print it?', 'Yes.'], ['Please tell Shop.', shop, OFFER, 'Shop asks: Print it?', 'Yes.'], ['Gửi cho Cau đi.', cau, OFFER_VI, 'Cau hỏi: In luôn nhé?', 'Ừ.']])('"%s" is one where Chief offered just that', (heard, whom, offer, question, yes) => {
    expect([taken(heard, whom, offer), taken(heard, whom, question)]).toEqual([yes, undefined])
  })
  it.each([
    ['Yes, read me the one from Shop.', shop], ["Read Shop's, please.", shop], ['Shop, okay, let me hear it.', shop], ['Go on, read it out, Shop.', shop], ['Ờ, Nhãn, đọc đi em.', nhan], ['Đọc của Nhãn cho anh nghe đi.', nhan], ['Nhãn đọc lên đi em.', nhan], ['Ừ đọc cái của Nhãn đi.', nhan],
    ["Yeah, let's hear Shop.", shop], ['Sure, what does Shop say?', shop], ["What's Shop asking?", shop], ['Okay, tell me what Shop wants.', shop], ['What is it, Shop?', shop], ['Ừ, đọc của Nhãn đi.', nhan], ['Có, Nhãn nói gì đấy?', nhan], ['Nhãn hỏi gì vậy em?', nhan], ['Cho nghe Nhãn cần gì đi.', nhan],
  ])('"%s" reads a private one, and is no yes to another', (heard, whom) => {
    expect(taken(heard, whom, 'This is private. Should I read it aloud?', true)).toMatch(/^(?:Yes|Ừ)\.$/)
    expect(taken(heard, whom, 'Print it?')).toBeUndefined()
  })
  it.each([
    'Yes, that one is for Docs.', 'Yes, and tell Shop to wait for Harbor.', 'Yes, tell Shop to wait.', 'Yeah, that one is for the shop on the corner.', 'Shop can go.', 'Yes, Shop can go home.', 'Yes, Shop, but not today.', "Yes, Shop, don't.", 'Yeah, I told Shop.',
    'Yes, Shop did it.', 'Yeah, Shop has it.', 'Yes, send Shop the new list.', "Yes, that's all for the shop today.", 'Yeah, shop first.', 'Not Shop, no, yes.', 'Yes, tell Shop on Monday.', 'Is that one for Shop? Yes.', 'Yes, Shop later.', 'That one is for Shop.', 'Uh, Shop.', "Yes, I'll tell Shop.", 'Yes, let me ask Shop.', 'Yes, tell Shop to send it to me.', 'Yes, ask Shop what it costs.', 'Yes, Shop, send it.', 'Yes, she is at the shop.', 'Yes, Shop already.', 'Tell Shop to', 'Yes, tell Shop to', 'Yes, tell Shop thanks.', 'Can Shop do it', 'Is Shop okay', 'Yes, I want to shop.',
  ])('"%s" is none', (heard) => {
    expect([taken(heard, shop, OFFER), taken(heard, shop, 'Shop asks: Print it?')]).toEqual([undefined, undefined])
  })
  it.each([
    'Ừ, gửi cho Cau lúc sáu giờ.', 'Đúng rồi, gửi cho Cau bản mới đi.', 'Ừ, Cau chưa làm.', 'Ừ, Cau không làm đâu.', 'Ừ, Cau làm rồi.', 'Đúng rồi, gửi cho Cau rồi.', 'Ừ, bảo Cau chờ Nhãn.', 'Ờ, Cau.', 'Ừ, để mai Cau làm.', 'Ừ, để anh nói với Cau.', 'Ừ, Cau có rồi.', 'Ừ, bảo Cau gửi đi.', 'Ừ, bảo Cau là', 'Bảo Cau cảm ơn nhé.', 'Cau làm được.', 'Đúng rồi, gửi cho Nhãn đi.',
  ])('nor is "%s"', (heard) => {
    expect([taken(heard, cau, OFFER_VI), taken(heard, cau, 'Cau hỏi: In luôn nhé?')]).toEqual([undefined, undefined])
  })
  it('what was asked, said again, is a yes with one before it, and else the order that it is', () => {
    const does = 'Should I ask Shop to wait until tomorrow?', said = (heard: string): string | undefined => takeByName(heard, 3_000, { whom: [shop], text: does, does, over: 1_000, hasCue: false }, reader.agents())?.heard
    expect(['Yes, tell Shop to wait until tomorrow.', 'Tell Shop to wait until tomorrow.', 'Yes, tell Shop to wait until Friday.', "Yes, tell Shop don't wait until tomorrow."].map(said)).toEqual(['Yes.', undefined, undefined, undefined])
  })
  it('"ờ" is a yes too where what was asked is said again, and "với" at the end is no broken sentence', () => {
    const said = (heard: string, more: { does?: string; isToRead?: true }): string | undefined => takeByName(heard, 3_000, { whom: [cau], text: 'Cau hỏi: Cắt ngắn nhé?', over: 1_000, hasCue: false, ...more }, reader.agents())?.heard
    expect([said('ờ cau cắt đi em', { does: 'Cắt ngắn' }), said('Ờ, Cau cắt mai đi.', { does: 'Cắt ngắn' }), said('Cau cắt.', { does: 'Cắt ngắn' })]).toEqual(['Ừ.', undefined, undefined])
    expect([said('Đọc của Cau cho chị nghe với.', { isToRead: true }), said('Ừ, để Cau làm với.', {}), said('Ừ, nói với', {})]).toEqual(['Ừ.', 'Ừ.', undefined])
  })
  it('a name that was heard a little wrong counts there too, and another word never as one', () => {
    expect([taken('Yep, that one is for harbour.', harbor, 'Harbor asks: Print it?'), taken('Yep, that one is for the garden.', harbor, 'Harbor asks: Print it?')]).toEqual(['Yes.', undefined])
  })
  it('one called as an everyday word is goes by "agent One", and the word itself is none', () => {
    const one = reader.add('One').id
    expect([taken('Yes, that one is fine.', one, 'Print it?'), taken('Yep, that is for agent One.', one, 'Print it?')]).toEqual([undefined, 'Yes.'])
  })
})
