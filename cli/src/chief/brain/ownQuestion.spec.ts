/** "Start it tonight?" "How long does it take?": a question of theirs that only its agent can answer is asked, and nobody asks them whether to. Who only
 *  thinks aloud has asked nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { withoutYes, thinksAloud } from './heard.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { alongSaid } from './speech.js'
import { isUnnamed, justBefore, withoutWhatBefore, withWhatBefore, withWhatOf } from './thatOne.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, falcon: ChiefAgent, says: string, asked: number, delivery: Delivery, order: string | undefined
/** The model writes its words as they come, and the first sentence is said while the rest is written. */
let isStreamed: boolean
/** All that it was given. */
let given: string
/** What it writes one after the other; behind the last of these it is [says] again. */
let mind: string[]
/** Nobody can tell whether an order is to go: they are asked. */
let isHeld: boolean
/** A reader takes what they say for words of their own on what Chief offered. */
let isMisread: boolean
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); asked = 0; says = given = ''; mind = []; isStreamed = false; order = undefined
  falcon = reader.add('Falcon'); reader.add('Harbor')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  isHeld = isMisread = false
  delivery = openDelivery({ reader, decisions, devices, settles: async () => (isHeld ? 'unsure' : 'send') })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {},
    reads: async ({ d }) => (!isMisread ? undefined : d.options[0] === 'Yes, send it' ? { options: [0.1, 0.02], ways: { own: 0.76, later: 0.02, over: 0.02, else: 0.08 } } : undefined),
    session: { ask: async (text, options) => { asked++; given += text; says = mind.shift() ?? says; if (isStreamed) { options?.onText?.(`<say>${says}</say>`, false); await new Promise((done) => setTimeout(done, 400)) } if (order) { const message = order; order = undefined; await delivery.tell(talk.turn(), { agents: [falcon.id], isById: true, message, words: isHeld ? talk.turn()!.heard : message }) } return { text: written(says, text), tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `q${++voices}`, text } }); await pass(3_000); return devices.clips.slice(from).map((one) => one.text.replace(/^\[\w+\] /, '')).join(' ') }
const sent = (): string[] => devices.sends.map((one) => `${one.agentId === falcon.id ? 'Falcon' : 'another'}: ${one.text.split('\n')[0]}`)
/** It was put to them, and they heard it. */
const put = async (question: string, options: string[]): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: falcon.id, message: reader.write(falcon, 'agent', question).n, question, options, facts: [], spoken: question, pick: 1, why: 'It is late.' })
  talk.line({ touch: 'next', decision: d.id }); await pass(500)
  const { id } = devices.clips.at(-1)!
  talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(500)
  return d
}
const TEST = 'Falcon wants to run the long test overnight. Start it tonight?', GRAMS = 'Should Falcon write the units in grams?', FILES = 'Falcon muốn viết lại phần đọc tệp cho nhanh hơn. Cho viết lại nhé?'

it.each([['Yes, pay the two bills.', 'Pay the two bills.'], ['Sure. Go on with the tests.', 'Go on with the tests.'], ['Ừ, chạy lại đi.', 'Chạy lại đi.'], ['Có bản sao không?', undefined], ['Ok button is too small.', undefined], ['Được rồi.', undefined], ['Yes, but only the small ones.', undefined], ['Ừ, nhưng chỉ tháng năm thôi.', undefined], ['Pay the two bills.', undefined], ['Yes.', undefined], ['Yes, go ahead.', undefined], ['Ừ, làm đi.', undefined], ['Yes, do it.', undefined]])('"%s" without its yes is %j', (words, goes) => { expect(withoutYes(words)).toBe(goes) })
describe('what they ask of a question that waits', () => {
  it.each([
    [TEST, 'How long does it take?', "Falcon hasn't said how long it takes.", 'How long does the long test take?', "I'm asking Falcon."],
    [TEST, 'How long does it take?', "It hasn't said how long it takes. Start it tonight?", 'How long does the long test take?', "I'm asking Falcon."],
    [GRAMS, 'what does it right them in now', "It hasn't said what it uses now.", 'What do you write the units in now?', "I'm asking Falcon."],
    [TEST, 'What happens if it fails?', "Nobody has said. Start it tonight?", 'What happens if the long test fails?', "I'm asking Falcon."],
    [FILES, 'Viết lại thì mất bao lâu?', 'Falcon chưa nói mất bao lâu.', 'Viết lại phần đọc tệp mất bao lâu?', 'Để hỏi Falcon.'],
    [FILES, 'phần đó bây dờ đọc mất mấy giây', '', 'Phần đọc tệp bây giờ mất mấy giây?', 'Để hỏi Falcon.'],
  ])('goes to its agent at once, in their own words: "%s" "%s"', async (question, heard, first, offer, last) => {
    const d = await put(question, question === FILES ? ['Viết lại', 'Để vậy'] : ['Yes', 'No'])
    says = `${first}<offer to="Falcon">${offer}</offer>`
    const said = await say(heard)
    expect(said).not.toMatch(/Should I ask|Hỏi Falcon ‘/)
    expect(said.endsWith(last)).toBe(true)
    // Behind a question of its own, "I'm asking Falcon." is of nothing they can tell.
    expect(said).not.toContain('?')
    expect(sent()).toEqual([`Falcon: ${heard[0]!.toUpperCase()}${heard.slice(1).replace(/\?$/, '')}?`])
    // It is no answer: the question is as open as it was.
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  // The model says that nobody has said it, and offers nothing, or asks in words alone. Code knows whose question it is.
  it.each([
    [TEST, 'How long does it take?', "Falcon hasn't said how long it takes.", "I'm asking Falcon."],
    [TEST, 'How long does it take?', "Falcon has not said how long that takes. Start it tonight?", "I'm asking Falcon."],
    [TEST, 'How long does it take?', "Falcon hasn't said. Should I ask Falcon?", "I'm asking Falcon."],
    [TEST, 'How long does it take?', "It hasn't said how long it takes.", "I'm asking Falcon."],
    [TEST, 'What happens if it fails?', 'Nobody has said yet. Start it tonight?', "I'm asking Falcon."],
    [TEST, 'Why at night?', 'Should I ask it why?', "I'm asking Falcon."],
    [GRAMS, 'what does it right them in now', "Falcon hasn't said what it uses now.", "I'm asking Falcon."],
    [FILES, 'Viết lại thì mất bao lâu?', 'Falcon chưa nói mất bao lâu.', 'Để hỏi Falcon.'],
    [FILES, 'Viết lại thì mất bao lâu?', 'Falcon chưa nói mất bao lâu. Viết lại phần đọc tệp nhé?', 'Để hỏi Falcon.'],
    [FILES, 'Sao phải viết lại?', 'Falcon chưa nói vì sao.', 'Để hỏi Falcon.'],
    [FILES, 'Sao phải đổi?', 'Hỏi Falcon nhé?', 'Để hỏi Falcon.'],
    [FILES, 'Sao phải đổi?', 'Hỏi Falcon xem sao phải đổi nhé?', 'Để hỏi Falcon.'],
    [FILES, 'Thế bây giờ nó đang đọc kiểu gì?', 'Chưa ai nói nó đang đọc kiểu gì. Viết lại nhé?', 'Để hỏi Falcon.'],
    [FILES, 'Thế bây giờ nó đang đọc kiểu gì?', 'Chưa ai nói nó đang đọc kiểu gì.', 'Để hỏi Falcon.'],
    [TEST, 'What does it run on?', 'Nobody has said what it runs on.', "I'm asking Falcon."],
    [FILES, 'phần đó bây dờ đọc mất mấy giây', 'Hỏi Falcon xem bây giờ mất mấy giây nhé?', 'Để hỏi Falcon.'],
  ])('goes to its agent where the model offers nothing: "%s" "%s" "%s"', async (question, heard, only, last) => {
    const d = await put(question, question === FILES ? ['Viết lại', 'Để vậy'] : ['Yes', 'No'])
    says = only
    const said = await say(heard)
    expect(sent()).toEqual([`Falcon: ${heard[0]!.toUpperCase()}${heard.slice(1).replace(/\?$/, '')}?`])
    expect([said.endsWith(last), said.includes('?')]).toEqual([true, false])
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it.each([
    [TEST, 'How long does it take?', 'It takes about an hour.'], [TEST, 'Would you do it?', "Falcon hasn't said, but I would."], [TEST, 'Is that a good idea?', "Falcon hasn't said. I think so."],
    [TEST, 'What did it tell you about the lamp?', "Falcon hasn't said anything new."], [TEST, 'When does the bakery close?', 'Nobody has said when the bakery closes.'], [FILES, 'Viết lại thì mất bao lâu?', 'Mất chừng một giờ.'], [FILES, 'Cái nào đẹp hơn?', 'Falcon chưa nói, mà để vậy đẹp hơn.'],
  ])('and what is answered, theirs to weigh or of something else goes to nobody: "%s" "%s" "%s"', async (question, heard, only) => {
    await put(question, question === FILES ? ['Viết lại', 'Để vậy'] : ['Yes', 'No'])
    says = only
    await say(heard)
    expect(sent()).toEqual([])
  })
  // With nothing open: whom the talk is about is asked too.
  it.each([['How long does Falcon need for that?', "Falcon hasn't said how long it needs.", "I'm asking Falcon."], ['Falcon cần bao lâu cho việc đó?', 'Falcon chưa nói cần bao lâu.', 'Để hỏi Falcon.']])('with no question open: "%s" "%s"', async (heard, only, last) => {
    says = only
    const said = await say(heard)
    expect([sent(), said.endsWith(last)]).toEqual([[`Falcon: ${heard}`], true])
  })
  // What is right, nicer or worth it is theirs to weigh: its agent has no answer to that, and Chief talks on with them (2026-12-31).
  it.each(['Would whole numbers even look right?', 'Is that really the better way?', 'Does it feel too busy?', 'Is it worth the wait?', 'Which one is nicer?', 'Would you do it?', 'Is that a good idea?', 'Như vậy nhìn có ổn không?', 'Cái nào đẹp hơn?', 'Có đáng không?', 'Làm vậy có kỳ không?'].flatMap((one) => ['<offer to="Falcon">…</offer>', ' Should I ask Falcon?'].map((mark) => [one, mark] as const)))('one of taste goes to nobody, and nobody offers it: "%s" "%s"', async (heard, mark) => {
    const d = await put(TEST, ['Yes', 'No'])
    says = `It would be quieter, I think.${mark.replace('…', heard)}`
    const said = await say(heard)
    expect([said, sent()]).toEqual([expect.not.stringMatching(/asking|Để hỏi|Should I ask|Hỏi Falcon/), []])
    expect(said).toContain('quieter')
    expect(decisions.get(d.id)?.how).toBeUndefined()
  })
  it.each(['How many look at it in a day?', 'Which one is faster?', 'Is the better one built yet?', 'Is it good to go already?', 'Cái nào chạy nhanh hơn?'])('and one for a fact still goes: "%s"', async (heard) => {
    await put(TEST, ['Yes', 'No'])
    says = `Falcon hasn't said.<offer to="Falcon">${heard}</offer>`
    await say(heard)
    expect(sent()).toHaveLength(1)
  })
  it('and asked twice it goes once', async () => {
    await put(TEST, ['Yes', 'No'])
    says = '<offer to="Falcon">How long does the long test take?</offer>'
    await say('How long does it take?')
    expect(await say('How long does it take?')).toMatch(/not answered yet/)
    expect(sent()).toHaveLength(1)
  })
  it('where its agent takes nothing before its question is answered, they are not told that it was asked', async () => {
    await put(TEST, ['Yes', 'No'])
    devices.taking = async () => ({ ok: true, held: true, asks: true, id: 'w1' })
    says = "Falcon hasn't said.<offer to=\"Falcon\">How long does the long test take?</offer>"
    expect(await say('How long does it take?')).not.toMatch(/I'm asking/)
  })
  it('and asked twice there it is told that it has not gone yet', async () => {
    await put(TEST, ['Yes', 'No'])
    devices.taking = async () => ({ ok: true, held: true, asks: true, id: 'w1' })
    says = "Falcon hasn't said.<offer to=\"Falcon\">How long does the long test take?</offer>"
    await say('How long does it take?')
    expect(await say('How long does it take?')).toMatch(/I'll pass your message/)
    expect(sent()).toHaveLength(1)
  })
  it.each(['Not tonight. How long does it take?', 'Why not turn the nightly backup off for it?', "Why don't we run it on the live shop?", 'Should we delete the old results first?', 'What about the backup, turn it off?', 'Is the login check in the way, turn it off?', 'Do we even need the login check, just drop it?', 'What happens if it fails, just stop it?', 'Start it tonight?', 'What is left, if nothing start it tonight?', 'Tắt sao lưu thì sao?', 'Sao không tắt sao lưu cho nhanh?'])('what is more than a question, or has something done, does not go as one: "%s"', async (heard) => {
    await put(TEST, ['Yes', 'No'])
    says = '<offer to="Falcon">How long does the long test take?</offer>'
    await say(heard)
    expect(sent().filter((one) => one !== 'Falcon: What is left?')).toEqual([])
  })
  it('a yes right after it is asked back, and an "okay" is not', async () => {
    await put(TEST, ['Yes', 'No'])
    says = "Falcon hasn't said.<offer to=\"Falcon\">How long does the long test take?</offer>"
    await say('How long does it take?')
    says = ''
    expect(await say('Okay.')).toBe('')
    expect(await say('Yes.')).toMatch(/\?$/)
    expect(sent()).toEqual(['Falcon: How long does it take?'])
  })
  it('what Chief thought of itself is still offered, and goes to nobody', async () => {
    await put(TEST, ['Yes', 'No'])
    says = '<offer to="Harbor">Stop the builds tonight.</offer>'
    expect(await say('Would that slow the builds down?')).toMatch(/Harbor/)
    expect(sent()).toEqual([])
  })
})

describe('who thinks aloud', () => {
  it.each([
    'A smaller model, hm, that saved us a lot last time, or was it the other one.', 'Hai trang liên hệ, một cái ở cuối trang, một cái ở đâu ta.', 'I wonder if Harbor should have waited.', 'I wonder whether we should have skipped that.',
    'We had one like that, or was that the other…',
  ])('asks nobody: "%s"', (words) => { expect(thinksAloud(words)).toBe(true) })
  it.each([
    'I wonder how Docs is.', 'I wonder if the page is up.', 'Was it the other one?', 'Hai trang đó ở đâu ta?', 'Open it, or was it closed already?', 'How long does it take?', 'Take the other one.', 'Chúng ta mở luôn.', 'Mở nó cho ta.', 'Ừ, mở đi ta.',
    'I wonder if we should have the short one.', 'I wonder whether Falcon should have more time.', 'I wonder if we could have the short one.', 'I wonder if you could have Falcon stop.', 'Did it fail or was it stopped', 'Falcon đang làm gì ta', 'Not tonight, or was that the plan.', 'Tomorrow is better, or was it Friday.', 'Not that one, or was it the other one.', 'Để mai đi, mai thứ mấy ta',
  ])('and here somebody is asked, or told: "%s"', (words) => { expect(thinksAloud(words)).toBe(false) })
  it.each([['A smaller model, hm, that saved us a lot last time, or was it the other one.'], ['Hai trang liên hệ, một cái ở cuối trang, một cái ở đâu ta.']])('of what they were asked hears nothing, and may answer still: "%s"', async (words) => {
    const d = await put(TEST, ['Yes', 'No'])
    says = '<offer to="Falcon">Which one was it?</offer>'
    expect([await say(words), sent(), asked]).toEqual(['', [], 0])
    expect(decisions.get(d.id)?.how).toBeUndefined()
    says = ''
    await say('Yes.')
    expect(sent()).toHaveLength(1)
  })
  it.each(['Yes, or was it the other one.', 'Keep it for tomorrow, or was that the plan.'])('and who said something to it as well does not meet silence: "%s"', async (words) => {
    await put(TEST, ['Yes', 'Keep it for tomorrow'])
    says = 'Start it tonight?'
    expect(await say(words)).not.toBe('')
  })
  it('of nothing that they were asked hears nothing as well', async () => {
    talk.line({ touch: 'talk' })
    says = '<offer to="Harbor">Should you have waited?</offer>'
    expect([await say('I wonder if Harbor should have waited.'), sent()]).toEqual(['', []])
  })
  it.each(['That is fine by me.', 'It can wait until Monday.', 'The faster one.', "I'd love to know how long it takes.", 'I need the time it takes.', 'Ask Falcon how long it takes.', 'Tell me how long it takes.', 'Ask Harbor whether the builds are done.', 'Hỏi Falcon mất bao lâu.', 'Cho tôi biết mất bao lâu.'])('who wants to know is not met with silence: "%s"', async (words) => {
    await put(TEST, ['Yes', 'No'])
    says = '<offer to="Falcon">How long does the long test take?</offer>'
    expect([await say(words), sent()]).not.toEqual(['', []])
  })
  // Said with a full stop, to a question of an agent's: what Chief would like to know of it is no question of theirs.
  it('in words that code does not know is not asked for a question of Chief\'s own', async () => {
    await put(TEST, ['Yes', 'No'])
    says = '<offer to="Falcon">Which night was quicker?</offer>'
    expect(await say('One of those nights was a lot quicker.')).not.toMatch(/Should I ask/)
    expect(sent()).toEqual([])
  })
})

describe('a fact of an agent\'s matter that nobody has told', () => {
  // The model offered to ask, in other words than theirs, and they were asked for a yes (2026-12-31).
  it.each([
    ['How many pages does Falcon have in the guide now?', "Falcon hasn't told a number. ", 'How many pages are in the current guide?', "I'm asking Falcon."],
    ['Sách của Falcon bây giờ có bao nhiêu trang?', 'Falcon chưa nói số trang. ', 'Sách hiện có bao nhiêu trang tất cả?', 'Để hỏi Falcon.'],
  ])('goes in their own words where the offer has others: "%s"', async (heard, first, offer, last) => {
    says = `${first}<offer to="Falcon">${offer}</offer>`
    const said = await say(heard)
    expect([sent(), said.endsWith(last), said.includes('?')]).toEqual([[`Falcon: ${heard}`], true, false])
  })
  // "Shop finished at 9:00. It last said: …" was the answer to when it had changed the prices (2026-12-31).
  it.each([['When did Falcon last change the price list?', "I'm asking Falcon."], ['How many letters did Falcon write?', "I'm asking Falcon."], ['Bảng giá của Falcon đổi lần cuối hôm nào?', 'Để hỏi Falcon.']])('goes to it where the model has nothing to say: "%s"', async (heard, last) => {
    reader.write(falcon, 'agent', 'I am working on the price list.')
    says = ''
    const said = await say(heard)
    expect([sent(), said.endsWith(last)]).toEqual([[`Falcon: ${heard}`], true])
  })
  it.each([
    ['How many pages does Falcon have in the guide now?', 'Falcon has only said it is working on the guide, but it hasn\'t said how many pages.', "I'm asking Falcon."],
    ['Sách của Falcon bây giờ có bao nhiêu trang?', 'Falcon mới chỉ nói là đang làm sách và thư, chưa nói bao nhiêu trang.', 'Để hỏi Falcon.'],
    // Each of these was all they heard, and Falcon was not asked (2026-12-31).
    ['How many pages does Falcon have in the guide now?', 'Falcon has only said it is working on the guide and the letters, not how many pages.', "I'm asking Falcon."],
    ['Which day did Falcon write the invitation?', "Falcon hasn't said which day; it only said it was working on the letters.", "I'm asking Falcon."],
    ['Sách của Falcon bây giờ có bao nhiêu trang?', 'Falcon chưa nói gì về số trang, mới chỉ báo là đang làm sách và thư.', 'Để hỏi Falcon.'],
    ['How many pages does Falcon have in the guide now?', 'Nothing from Falcon gives a page count yet.', "I'm asking Falcon."],
    ['When did Falcon last change the price list?', "I don't know when Falcon last changed it.", "I'm asking Falcon."],
    ['Falcon có bao nhiêu trang rồi?', 'Falcon không nói rõ số trang.', 'Để hỏi Falcon.'],
  ])('goes to it where that stands behind what it did say: "%s"', async (heard, says_, last) => {
    says = says_
    expect([(await say(heard)).endsWith(last), sent()]).toEqual([true, [`Falcon: ${heard}`]])
  })
  it('also where that sentence was on its way to them while the rest was written', async () => {
    isStreamed = true
    says = "Falcon hasn't said which day; it only said it was working on the letters."
    expect([await say('Which day did Falcon write the invitation?'), sent()]).toEqual([`${says} I'm asking Falcon.`, ['Falcon: Which day did Falcon write the invitation?']])
  })
  // What tells it is an answer, whatever else it says.
  it.each([
    ['How many letters did Falcon send?', 'Falcon said that none went out.'], ['How many letters did Falcon send?', 'Falcon said three, and not one more.'], ['Which day did Falcon write the invitation?', 'Falcon wrote it on Monday, not on Tuesday.'],
    ['When does Falcon start?', 'Not before Friday, Falcon said.'], ['Where did Falcon put the photos?', 'Falcon said they are in the attic folder, not on the page.'], ['Falcon gửi bao nhiêu lá thư rồi?', 'Falcon báo là chưa gửi lá nào.'], ['Falcon viết hôm nào?', 'Falcon nói là viết hôm thứ Ba, không phải thứ Hai.'],
  ])('and what answers it goes to nobody: "%s" "%s"', async (heard, says_) => {
    says = says_
    await say(heard)
    expect(sent()).toEqual([])
  })
  it.each(['How is Falcon doing?', 'What is Falcon doing?', 'Falcon sao rồi?'])('and how it stands is told as before: "%s"', async (heard) => {
    reader.write(falcon, 'agent', 'I am working on the price list.')
    says = ''
    await say(heard)
    expect(sent()).toEqual([])
  })
})

// It had been sent an order, and "to ask Bống" was said beside that: nothing was asked (2026-12-31).
describe('who says that an agent is asked has asked it', () => {
  it.each([
    ['Tell Falcon to use the old font again. What is that font called?', 'Use the old font again.', "Nobody has said what it is called, I'll ask Falcon.", 'What is that font called?', "Told Falcon: use the old font again. I'm asking Falcon what it is called."],
    ['Tell Falcon to use the old font again. What is that font called?', 'Use the old font again.', "Nobody has said. I'll check with Falcon.", 'What is that font called?', "Nobody has said. I'm asking Falcon."],
    ['Cho Falcon dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ.', 'Chưa ai nói tên phông đó, để hỏi Falcon xem.', 'Phông đó tên gì nhỉ?', 'Để hỏi Falcon tên phông đó.'],
    ['Cho Falcon dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ.', 'Chưa rõ, em sẽ hỏi Falcon nhé.', 'Phông đó tên gì nhỉ?', 'Chưa rõ. Để hỏi Falcon.'],
    // Nobody promised anything, and nobody knows: it goes along all the same.
    ['Tell Falcon to use the old font again. What is that font called?', 'Use the old font again.', 'Nobody has said what the old font is called — Falcon would know.', 'What is that font called?', "Told Falcon: use the old font again. I'm asking Falcon what the old font is called."],
    ['Tell Falcon to use the old font again. What is that font called?', 'Use the old font again.', 'Nobody has said what that font is called.', 'What is that font called?', "Told Falcon: use the old font again. I'm asking Falcon what that font is called."],
    ['Cho Falcon dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ.', 'Chưa ai nói phông đó tên gì.', 'Phông đó tên gì nhỉ?', 'Để hỏi Falcon phông đó tên gì.'],
  ])('beside an order: "%s" "%s" "%s"', async (heard, goes, first, question, last) => {
    order = goes; says = first
    const said = await say(heard)
    expect(sent()).toEqual([`Falcon: ${goes.replace(/\.$/, '')}.`, `Falcon: ${question}`])
    expect(said).toMatch(/Falcon/)
    expect(said.endsWith(last)).toBe(true)
  })
  it('once: where the order that went has the question in it, it is asked no more', async () => {
    order = 'Use the old font again. What is that font called?'; says = 'Nobody has said what that font is called.'
    await say('Tell Falcon to use the old font again. What is that font called?')
    expect(devices.sends).toHaveLength(1)
  })
  it('to another agent, where that one would know', async () => {
    order = 'Use the old font again.'; says = 'Nobody has said what that font is called, Harbor would know.'
    expect(await say('Tell Falcon to use the old font again. What is that font called?')).toBe("Told Falcon: use the old font again. I'm asking Harbor what that font is called.")
    expect(sent()).toEqual(['Falcon: Use the old font again.', 'another: What is that font called?'])
  })
  it.each([
    ['Tell Falcon to use the old font again. When does the bakery close?', 'Nobody has said when it closes.'],
    ['Tell Falcon to use the old font again. What is that font called?', 'It is called Marble, says Harbor.'],
  ])('and what has its answer, or is of nothing it does, is not asked: "%s" "%s"', async (heard, first) => {
    order = 'Use the old font again.'; says = first
    expect(await say(heard)).toBe(`Told Falcon: use the old font again. ${first}`)
    expect(sent()).toEqual(['Falcon: Use the old font again.'])
  })
  it.each([
    ['What do you think of blue, Chief?', "It is a calm one. I'll ask Falcon about it.", 'It is a calm one.'],
    ['Em nghĩ sao về màu xanh?', 'Màu đó dịu, để hỏi Falcon xem.', 'Màu đó dịu.'],
  ])('or does not say so, where that is for no agent: "%s" "%s"', async (heard, first, last) => {
    says = first
    expect(await say(heard)).toBe(last)
    expect(sent()).toEqual([])
  })
})

it.each([
  ['How long does it take?', "Falcon hasn't said how long. The short one, or the long one?"],
  ['Nó mất bao lâu vậy?', 'Falcon chưa nói mất bao lâu. Bản ngắn, hay bản dài?'],
  ['How long does it take?', "Falcon hasn't said how long. Do you want it now or later?"],
  ['How long does it take?', "Falcon hasn't said how long. Is there a limit, or is any time okay?"],
  ['Nó mất bao lâu vậy?', 'Falcon chưa nói mất bao lâu. Chạy luôn hay để mai?'],
])('what they asked is asked of its agent, and what it asks them itself comes last: "%s" "%s"', async (heard, answer) => {
  await put('Start it tonight?', ['Yes', 'No'])
  says = answer
  const [told, own] = answer.split(/(?<=\.) /), all = await say(heard)
  expect(all).toMatch(/I'm asking Falcon\.|Để hỏi Falcon\./)
  expect(all).toContain(told)
  expect(all.endsWith(own!)).toBe(true)
  expect(sent()).toEqual([`Falcon: ${heard}`])
})
it('and the question that waits, put once more, is none of those', async () => {
  await put('Start it tonight?', ['Yes', 'No'])
  says = "Falcon hasn't said how long. Start it tonight?"
  await say('How long does it take?')
  expect(sent()).toEqual(['Falcon: How long does it take?'])
})
it.each(['Do you still want it tonight?', 'Shall we go ahead?', 'So start it tonight, or wait?', 'Would you like me to find out?', 'Is that okay?', 'Do you want to wait for that, or decide without it?', 'Is it urgent, or can it wait?', 'Which day do you need it by?', 'Muốn chờ nó báo, hay quyết luôn?', 'Cần nó trước ngày nào?'])('nor does any other question keep it from being asked: "%s"', async (question) => {
  await put('Start it tonight?', ['Yes', 'No'])
  says = `Falcon hasn't said how long. ${question}`
  await say('How long does it take?')
  expect(sent()).toEqual(['Falcon: How long does it take?'])
})

// "The flat one?" was all that its agent got, with no word of what that is of (2026-12-31).
describe('a half question goes with what it hangs on', () => {
  const menu = async (isVi = false): Promise<Decision> => {
    const d = decisions.add(isVi ? { kind: 'design', agent: falcon.id, message: reader.write(falcon, 'agent', 'Gấp đôi hay để phẳng?').n, question: 'Gấp đôi hay để phẳng?', options: ['Gấp đôi', 'Để phẳng'], facts: [], spoken: 'Thực đơn: gấp đôi hay để phẳng?', topic: 'thực đơn', pick: 1, why: '' }
      : { kind: 'design', agent: falcon.id, message: reader.write(falcon, 'agent', 'Folded or flat?').n, question: 'Folded or flat?', options: ['Folded', 'Flat'], facts: [], spoken: 'Menu card: folded or flat?', topic: 'menu card', pick: 1, why: '' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    const { id } = devices.clips.at(-1)!
    talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(500)
    return d
  }
  it.each([
    ['And a gold edge too?', 'About the menu card, folded or flat: a gold edge too?'],
  ])('"%s" goes as "%s"', async (words, goes) => {
    await menu(); says = 'Nobody has said. Shall I ask Falcon?'
    // They hear it as short as before.
    expect(await say(words)).toBe("Nobody has said. I'm asking Falcon.")
    expect(sent()).toEqual([`Falcon: ${goes}`])
    // The same once more is not asked twice.
    await say(words); expect(sent()).toHaveLength(1)
  })
  it.each(['What about a gold edge?', 'A bigger one?', 'And the round one?'])('also where they are asked for a yes first: "%s"', async (words) => {
    await menu(); says = 'Nobody has said. Shall I ask Falcon?'
    await say(words); if (!sent().length) await say('Yes, ask it.')
    expect(sent()).toEqual([expect.stringMatching(/^Falcon: About the menu card, folded or flat: /)])
  })
  // "Should it be flat with a gold edge?" "Yes, ask them." was asked back as "should I tell Docs: yes, ask them?" (2026-12-31).
  it.each(['Yes, ask them.', 'Ask them.', 'Yes, ask it please.', 'Okay, ask them.'])('and "%s" is the yes to asking what they had just asked, whatever words Chief had for it', async (words) => {
    const d = await menu(); says = 'A gold edge is something new. Should it be flat with a gold edge?'
    await say('And a gold edge too?'); if (sent().length) return
    says = 'To "Menu card" should I tell Falcon: yes, ask them?'
    expect(await say(words)).toBe("I'm asking Falcon.")
    expect(sent()).toEqual(['Falcon: About the menu card, folded or flat: a gold edge too?']); expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('also where what they had asked reads as a wish', async () => {
    await menu(); says = 'Nobody has said. Which one would you like?'
    await say('What about a gold edge?'); if (!sent().length) expect(await say('Ask them.')).toBe("I'm asking Falcon.")
    expect(sent()).toEqual(['Falcon: About the menu card, folded or flat: what about a gold edge?'])
  })
  // Two agents had been spoken of, and "ask them" was taken for an order to both: "Shall I tell Docs: ask them?"
  it.each(['Ask them.', 'Yes, ask them.', 'Go ahead and ask them.'])('and it is the yes to an offer to ask the one, whoever else was spoken of: "%s"', async (words) => {
    await menu(); says = 'Harbor is done, and Falcon is still at the menu.'; await say('How are Harbor and Falcon?')
    says = 'Nobody has said. Shall I ask Falcon?'; await say('What about a gold edge?'); expect(sent()).toEqual([])
    // What they hear of it is no longer than it was.
    expect(await say(words)).toMatch(/Asked Falcon: what about a gold edge\.$/)
    expect(sent()).toEqual(['Falcon: About the menu card, folded or flat: what about a gold edge?'])
  })
  // "Should I tell Docs to add a gold edge?" "Yes, ask them.": Docs was told to add one, and they had only asked (2027-01-01).
  it.each(['Ask them.', 'Yes, ask them.'])('and to an offer to tell it to do what they only asked about, it is asked: "%s"', async (words) => {
    await menu(); says = 'Nobody has said.'; order = 'Add a gold edge to the menu card.'; isHeld = true; expect(await say('And a gold edge too?')).toMatch(/(?:Should|Shall) I tell Falcon.*add a gold edge/i); isHeld = false; expect(sent()).toEqual([])
    expect(await say(words)).toBe("I'm asking Falcon."); expect(sent()).toEqual(['Falcon: About the menu card, folded or flat: a gold edge too?'])
    await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  // What they name then is what it waits for: "The cricket, then." was read as words on the offer, and the agent got their question in its place (2027-01-01).
  const PICKS = ['Flat.', 'Flat, then.', 'Flat, please.', "Let's go with flat.", 'Okay, flat.']
  it.each(PICKS)('and behind an offer to ask it, one of the ways that it asked for is the pick: "%s"', async (words) => {
    const d = await menu(); says = 'Nobody has said. Shall I ask Falcon?'; expect(await say('What about a gold edge?')).toMatch(/Shall I ask Falcon\?$/); says = 'Noted.'; isMisread = true; await say(words)
    expect([sent(), decisions.get(d.id)?.how]).toEqual([[expect.stringMatching(/flat/i)], expect.any(String)]); expect(sent()[0]).not.toMatch(/gold/)
  })
  it.each(PICKS)('and where it has asked the same anew in between: "%s"', async (words) => {
    const d = await menu(); says = 'Nobody has said. Shall I ask Falcon?'; await say('What about a gold edge?'); reader.write(falcon, 'agent', "It's still your pick: folded or flat?"); await pass(500); says = 'Noted.'; isMisread = true; await say(words)
    expect([sent(), decisions.get(d.id)?.how]).toEqual([[expect.stringMatching(/flat/i)], expect.any(String)]); expect(sent()[0]).not.toMatch(/gold/)
  })
  it.each(PICKS)('and behind an offer to have it do more: "%s"', async (words) => {
    const d = await menu(); says = 'Nobody has said.'; order = 'Add a gold edge to the menu card.'; isHeld = true; await say('And a gold edge too?'); isHeld = false; says = 'Noted.'; isMisread = true; await say(words)
    expect([sent(), decisions.get(d.id)?.how]).toEqual([[expect.stringMatching(/flat/i)], expect.any(String)]); expect(sent()[0]).not.toMatch(/gold/)
  })
  const cricket = (question: string, spoken: string, options = ['A cricket', 'Rain']): Decision => decisions.add({ kind: 'design', agent: falcon.id, message: reader.write(falcon, 'agent', question).n, question, options, facts: [], spoken, topic: 'night walk', pick: 0, why: '' })
  const PICKED = ['No, cricket.', 'No. Cricket.', 'Nothing but the cricket.', 'The cricket, then.', 'The cricket.', 'A cricket.', 'Cricket, then.', 'The cricket, please.', "Let's take the cricket.", "I'll have the cricket.", 'Okay, the cricket then.']
  // [anew]: its second question took the place of the first, and nobody has told them that one yet.
  it.each(PICKED.flatMap((words) => [[words, false], [words, true]] as const))('and behind Chief\'s own view and its offer: "%s", with a question anew: %s', async (words, anew) => {
    const d = cricket('Which sound should it be: a cricket, or rain?', 'For the night walk: a cricket, or rain?'); talk.line({ touch: 'next', decision: d.id }); await pass(500); talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await pass(500)
    says = 'Nobody has said. Shall I ask Falcon?'; expect(await say('What about a gold edge?')).toMatch(/Shall I ask Falcon\?$/); let its = d
    if (anew) { decisions.close(d.id, 'moved_on', {}, 'it asks anew'); its = cricket("It's still your pick: a cricket, or rain?", 'A cricket, or rain?') } else reader.write(falcon, 'agent', "It's still your pick: a cricket, or rain?")
    await pass(500); says = 'Noted.'; isMisread = true; await say(words); expect([sent(), decisions.get(its.id)?.how]).toEqual([[expect.stringMatching(/cricket/i)], expect.any(String)]); expect(sent()[0]).not.toMatch(/gold/)
  })
  it.each([
    ['other ways', 'Should I drop a cricket or an owl?', 'Drop a cricket, or an owl?', ['A cricket', 'An owl']], ['the same ways, and is said of another thing', 'A cricket, or rain?', 'Now the gate: a cricket, or rain?', ['A cricket', 'Rain']], ['the same ways the other way round', 'A cricket, or rain?', 'Which one shall I drop, a cricket or rain?', ['A cricket', 'Rain']],
  ])('but not where its new question has %s', async (_name, question, spoken, options) => {
    const d = cricket('Which sound should it be: a cricket, or rain?', 'For the night walk: a cricket, or rain?'); talk.line({ touch: 'next', decision: d.id }); await pass(500); talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await pass(500)
    says = 'Nobody has said. Shall I ask Falcon?'; await say('What about a gold edge?'); decisions.close(d.id, 'moved_on', {}, 'it asks anew'); const its = cricket(question, spoken, options)
    await pass(500); says = 'Noted.'; isMisread = true; await say('The cricket, then.'); expect(decisions.get(its.id)?.how).toBeUndefined(); expect(sent().filter((one) => /: a cricket/i.test(one))).toEqual([])
  })
  it.each(["Let's take the cricket out.", "Let's take the cricket away, please.", "Let's take out the cricket.", 'Anything but the cricket.', 'Cricket? Out.', 'Everything except the cricket.', 'Lose the cricket.', 'The cricket is out.', 'The cricket has to go.', 'No to the cricket.', 'No more cricket.'])('nor is the contrary a pick: "%s"', async (words) => {
    const d = cricket('Which sound should it be: a cricket, or rain?', 'For the night walk: a cricket, or rain?'); talk.line({ touch: 'next', decision: d.id }); await pass(500); talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); await pass(500)
    says = 'Nobody has said. Shall I ask Falcon?'; await say('What about a gold edge?'); says = 'Noted.'; isMisread = true; await say(words); expect([decisions.get(d.id)?.how, sent().filter((one) => /^Falcon: a cricket/i.test(one))]).toEqual([undefined, []])
  })
  it.each(['Is flat any cheaper?', 'Flat or folded, I have no idea.'])('and no pick is made of it: "%s"', async (words) => {
    const d = await menu(); says = 'Nobody has said. Shall I ask Falcon?'; await say('What about a gold edge?'); says = 'I see.'; await say(words); expect(decisions.get(d.id)?.how).toBeUndefined(); expect(sent().filter((one) => /: flat/i.test(one))).toEqual([])
  })
  it('and a plain yes to that offer is still the yes to it', async () => {
    await menu(); says = 'Nobody has said.'; order = 'Add a gold edge to the menu card.'; isHeld = true; expect(await say('And a gold edge too?')).toMatch(/(?:Should|Shall) I tell Falcon.*add a gold edge/i); isHeld = false
    await say('Yes.'); expect(sent()).toEqual(['Falcon: Add a gold edge to the menu card.'])
  })
  it('and where they had asked nothing it is no yes to anything', async () => {
    await menu(); says = 'Which one would you like?'
    await say('I am not sure about that menu.'); expect(await say('Ask them.')).toBe('What should I ask Falcon?')
    expect(sent()).toEqual([])
  })
  const CARD = { agent: 'a', question: 'Folded or flat?', spoken: 'Menu card: folded or flat?', options: ['Folded', 'Flat'], topic: 'menu card' }
  it.each(['Can it have a gold edge?', 'How long does it take?', 'When is it due?', 'Is the flat one cheaper?', 'What does the flat one cost?', "What's the flat one made of?", 'Mất bao lâu?', 'Có viền vàng được không?', 'Tấm phẳng làm bằng gì?', 'What about a gold edge on the menu card?'])('and one that stands by itself goes as it is: "%s"', (words) => { expect(withWhatOf(words, CARD)).toBe(words) })
  it.each([
    ['The flat one?', CARD, 'About the menu card, folded or flat: the flat one?'], ['Which one?', CARD, 'About the menu card, folded or flat: which one?'], ['How much?', CARD, 'About the menu card, folded or flat: how much?'],
    ['Tấm phẳng thì sao?', { ...CARD, options: ['Gấp đôi', 'Để phẳng'], topic: 'thực đơn' }, 'Về thực đơn, gấp đôi hay để phẳng: tấm phẳng thì sao?'],
    // With no name for it, or ways too long to say, it is the question itself.
    ['The flat one?', { ...CARD, topic: undefined }, 'About "Menu card: folded or flat?": the flat one?'],
    ['The flat one?', { ...CARD, topic: "Friday's menu", options: ['Fold it in the middle and round every corner', 'Leave it flat and print it on thick paper'] }, "About Friday's menu: the flat one?"],
    ['A second one?', { ...CARD, topic: 'the sign', options: ['Yes', 'No'] }, 'About the sign: a second one?'],
  ] as const)('"%s"', (words, d, goes) => { expect(withWhatOf(words, d as never)).toBe(goes) })
  it('in Vietnamese', async () => {
    await menu(true); says = 'Chưa ai nói. Hỏi Falcon nhé?'
    await say('Thêm viền vàng nữa?')
    expect(sent()).toEqual(['Falcon: Về thực đơn, gấp đôi hay để phẳng: thêm viền vàng nữa?'])
  })
})

// "Tell Docs to add that.", behind "Thursday has the most, with 41 orders.": Docs got "Add that." and no word of what, 3 of 3 (2027-01-01).
describe('an order that only points goes with what Chief had just told them', () => {
  it.each([
    ['Tell Falcon to add that.', 'Add that.', 'Thursday has the most, with 41 orders.', 'About "Thursday has the most, with 41 orders.": add that.', 'Told Falcon: add that, with “Thursday has the most, with 41 orders”.'],
    ['Tell Falcon to put it on the page.', 'Put it on the page.', '[calm] Thursday has the most, with 41 orders. Want to hear the rest?', 'About "Thursday has the most, with 41 orders.": put it on the page.', 'Told Falcon: put it on the page, with “Thursday has the most, with 41 orders”.'],
    ['Bảo Falcon thêm cái đó vào.', 'Thêm cái đó vào.', 'Thứ năm nhiều nhất, 41 đơn.', 'Về "Thứ năm nhiều nhất, 41 đơn.": thêm cái đó vào.', 'Đã nhắn Falcon: thêm cái đó vào, kèm “Thứ năm nhiều nhất, 41 đơn”.'],
  ])('"%s"', async (words, message, told, goes, hears) => {
    says = told; await say(/[ạ-ỹ]/u.test(words) ? 'Ngày nào nhiều đơn nhất?' : 'Which day has the most orders?')
    says = 'Okay.'; order = message
    const heard = await say(words)
    expect(sent()).toEqual([`Falcon: ${goes}`]); expect(heard).toBe(hears)
  })
  // "Tell Docs to put the street name on the flyer. Draw a tree beside it." went to Docs behind what Chief had last said, which was of Shop, and "Told Docs" did not say so (2027-01-01).
  it.each([
    ['Tell Falcon to put the street name on the flyer. Draw a tree beside it.', 'Put the street name on the flyer. Draw a tree beside it.'],
    ['Tell Falcon to make a flyer with a map in it.', 'Make a flyer with a map in it.'], ['Tell Falcon to rename flyer page so people find it.', 'Rename flyer page so people find it.'], ['Bảo Falcon sửa tờ rơi vì nó sai.', 'Sửa tờ rơi vì nó sai.'],
    ['Tell Falcon to proofread the flyer before printing it.', 'Proofread the flyer before printing it.'], ['Tell Falcon to make a page with photos in it.', 'Make a page with photos in it.'], ['Bảo Falcon kiểm tra tờ rơi trước khi in nó.', 'Kiểm tra tờ rơi trước khi in nó.'],
    ['The flyer is too dark. Tell Falcon to fix it.', 'Fix it.'], ['I want a flyer for the fair, so have Falcon draw it.', 'Draw it.'], ['Tờ rơi tối quá. Bảo Falcon sửa nó đi.', 'Sửa nó đi.'], ['Tell Falcon to put the street name on the flyer. Draw a tree next to that.', 'Put the street name on the flyer. Draw a tree next to that.'],
    ['Tell Falcon to draw a tree on the flyer with a bench under it.', 'Draw a tree on the flyer with a bench under it.'], ['Tell Falcon to scan the flyer and print it.', 'Scan the flyer and print it.'],
    ['Bảo Falcon ghi tên đường lên tờ rơi. Vẽ cái cây cạnh nó.', 'Ghi tên đường lên tờ rơi. Vẽ cái cây cạnh nó.'], ['Bảo Falcon quét tờ rơi rồi in nó.', 'Quét tờ rơi rồi in nó.'],
  ])('"%s" names the thing itself: "%s" goes just so', async (words, message) => {
    const isVi = /[ạ-ỹ]/u.test(words)
    says = isVi ? 'Thứ năm nhiều nhất, 41 đơn.' : 'Thursday has the most, with 41 orders.'; await say(isVi ? 'Ngày nào nhiều đơn nhất?' : 'Which day has the most orders?')
    says = 'Okay.'; order = message; const heard = await say(words)
    expect(sent()).toEqual([`Falcon: ${message}`]); expect(devices.sends[0]!.text).not.toContain('41'); expect(heard).not.toMatch(/with “|kèm “/u)
  })
  it.each([
    ['When did I last write to Harbor?', 'Your last message to Harbor was at nine, about the boat list.', 'Tell Falcon to add that.', 'Add that.'], ['What is Harbor doing?', 'It counts the boats.', 'Tell Falcon to add that.', 'Add that.'],
    ['Harbor đang làm gì?', 'Harbor đang đếm thuyền.', 'Bảo Falcon thêm cái đó vào.', 'Thêm cái đó vào.'],
  ])('"%s" "%s" is of another agent: nothing of it goes with "%s"', async (asks, told, words, message) => {
    says = told; await say(asks); says = 'Okay.'; order = message; await say(words)
    expect(sent()).toEqual([`Falcon: ${message}`]); expect(devices.sends[0]!.text).not.toMatch(/boat|thuyền/u)
  })
  it('another agent was told of the thing in the same breath: it is of that', async () => {
    says = 'Thursday has the most, with 41 orders.'; await say('Which day has the most orders?'); says = 'Okay.'; order = 'x'
    const was = delivery.tell; delivery.tell = async (turn) => { const words = turn!.heard; await was(turn, { agents: ['Harbor'], message: 'Make a flyer.', words }); return await was(turn, { agents: ['Falcon'], message: 'Print it.', words }) }
    try { await say('Tell Harbor to make a flyer, and Falcon to print it.') } finally { delivery.tell = was }
    expect(devices.sends.map(({ text }) => text).join(' ')).not.toContain('41')
  })
  it.each([['When does the fair open?', 'Nobody has said when the fair opens.', 'Tell Falcon to add that.', 'Add that.'], ['Mấy giờ mở cửa?', 'Chưa ai nói mấy giờ mở cửa.', 'Bảo Falcon thêm cái đó vào.', 'Thêm cái đó vào.']])('"%s" "%s" told them nothing, and nothing goes along with "%s"', async (asks, told, words, message) => {
    says = told; await say(asks); says = 'Okay.'; order = message; await say(words)
    expect(sent().filter((one) => /About|Về/u.test(one))).toEqual([])
  })
  it('the model sends the second sentence by itself: that names nothing of the talk either', async () => {
    says = 'Thursday has the most, with 41 orders.'; await say('Which day has the most orders?'); says = 'Okay.'; order = 'x'
    const was = delivery.tell; delivery.tell = async (turn) => { const words = turn!.heard; await was(turn, { agents: ['Falcon'], message: 'Put the street name on the flyer.', words }); return await was(turn, { agents: ['Falcon'], message: 'Draw a tree beside it.', words }) }
    try { await say('Tell Falcon to put the street name on the flyer. Draw a tree beside it.') } finally { delivery.tell = was }
    expect(sent()).toEqual(['Falcon: Put the street name on the flyer.', 'Falcon: Draw a tree beside it.'])
  })
  it.each([
    ['Tell Falcon to go ahead and add that.', 'Go ahead and add that.'], ['Wow, that is a lot for a Thursday. Tell Falcon to add that.', 'Add that.'], ['On the flyer page, have Falcon add that.', 'On the flyer page, add that.'],
    ['Tell Falcon to put my name on it.', 'Put my name on it.'], ['Tell Falcon to add the date to it.', 'Add the date to it.'], ['Tell Falcon to start with that.', 'Start with that.'],
    ['Tell Falcon to open the flyer page and add that.', 'Open the flyer page and add that.'], ['If Anna agrees, have Falcon add it.', 'If Anna agrees, add it.'], ["That's good news. Tell Falcon to put it on the page.", 'Put it on the page.'], ['Interesting, I did not expect so many. Tell Falcon to put it on the page.', 'Put it on the page.'], ['Bảo Falcon ghi tên anh lên đó, với cả cái đó nữa.', 'Ghi cái đó.'],
  ])('"%s" does not say what it is: "%s" goes with what was told', async (words, message) => {
    const isVi = /[ạ-ỹ]/u.test(words)
    says = isVi ? 'Thứ năm nhiều nhất, 41 đơn.' : 'Thursday has the most, with 41 orders.'; await say(isVi ? 'Ngày nào nhiều đơn nhất?' : 'Which day has the most orders?')
    says = 'Okay.'; order = message; const heard = await say(words)
    expect(sent()[0]).toMatch(isVi ? /^Falcon: Về "Thứ năm/u : /^Falcon: About "Thursday/u); expect(heard).toContain('41')
  })
  it.each<[string, Array<[string, string]>, string]>([
    ['Tell Falcon and Harbor to add that.', [['Falcon,Harbor', 'Add that.']], 'Told Falcon and Harbor: add that, with “Thursday has the most, with 41 orders”.'],
    ['Tell Falcon to add that, and Harbor to put it on the page.', [['Falcon', 'Add that.'], ['Harbor', 'Put it on the page.']], 'Sent to Falcon and Harbor! With “Thursday has the most, with 41 orders”.'],
  ])('"%s": of each they hear what went along, once', async (words, tells, hears) => {
    says = 'Thursday has the most, with 41 orders.'; await say('Which day has the most orders?'); says = 'Okay.'; order = 'x'
    const was = delivery.tell; delivery.tell = async (turn) => { let last: Awaited<ReturnType<typeof was>> | undefined; for (const [to, message] of tells) last = await was(turn, { agents: to.split(','), message, words }); return last! }
    try { expect(await say(words)).toBe(hears) } finally { delivery.tell = was }
  })
  it.each<[string, string, string, 'en' | 'vi', boolean, string]>([
    ['Sent to Docs and Site!', 'Friday is full.', 'of a line without the order', 'en', true, 'Sent to Docs and Site! With “Friday is full”.'], ['Gửi cho Docs rồi nhé!', 'Thứ sáu kín chỗ.', 'in Vietnamese', 'vi', true, 'Gửi cho Docs rồi nhé! Kèm “Thứ sáu kín chỗ”.'],
    ['Sent to Docs.', 'Friday is full.', 'of what cannot be said aloud', 'en', false, 'Sent to Docs. With what I had just said.'],
  ])('"%s", with "%s", %s', (line, along, _, tongue, isAloud, is) => { expect(alongSaid(line, along, tongue, { isOrder: false, isAloud })).toBe(is) })
  it('and of a long one they hear that it went along', async () => {
    says = 'Thursday has the most orders, Friday has nearly as many, and on Monday there were none at all before noon.'; await say('Which day has the most orders?'); says = 'Okay.'; order = 'Add that.'
    expect(await say('Tell Falcon to add that.')).toBe('Told Falcon: add that, with what I had just said.')
  })
  it.each([
    ['Add that.', 'Which one do you mean?', 'a question tells nothing'], ['Add that.', 'Okay.', 'nor does a nod'], ['Add that.', '', 'nor nothing'],
    ['Say that we open at six.', 'Thursday has the most orders.', 'it has its own what'], ['Make it shorter.', 'Thursday has the most orders.', 'and this is of what it works on'], ['Add the total.', 'Thursday has the most orders.', 'and this points at nothing'],
    ['Is that done?', 'Thursday has the most orders.', 'and a question is no order'],
  ])('"%s" behind "%s" goes as it is: %s', (words, before) => { expect(withWhatBefore(words, before)).toBe(words) })
  // "How much is a ticket for a child?", "Five euros.", "Have Tickets make it six.": Tickets got "Make it six." and no word of what, 2 of 3 (2027-01-01).
  it.each([
    ['How much is a ticket for a child?', '[calm] Five euros.', 'Have Falcon make it six.', 'Make it six.', 'Told Falcon: make it six, with “Five euros”.'],
    ['What colour are the doors?', 'The doors are dark green. Want to hear more?', 'Tell Falcon to use the same green.', 'Use the same green.', 'Told Falcon: use the same green, with “The doors are dark green”.'],
    ['Vé trẻ em bao nhiêu?', 'Năm đồng.', 'Bảo Falcon để nó sáu đồng.', 'Để nó sáu đồng.', undefined],
  ])('"%s" "%s" "%s": what was said just before stands below it', async (asks, told, words, message, hears) => {
    says = told; await say(asks)
    says = 'Okay.'; order = message
    const heard = await say(words)
    expect(sent()).toEqual([`Falcon: ${message}`]); if (hears) expect(heard).toBe(hears); else expect(heard).not.toContain('Chief')
    expect(devices.sends[0]!.text).toContain(`\n\nJust before that I said to Chief: "${asks}" It said: "${told.replace(/^\[\w+\] | Want .*$/gu, '')}"`)
  })
  it.each([
    ['Make the child ticket six euros.', 'How much is a ticket for a child?', 'Five euros.', 'it has its thing'], ['Take the old menu and delete it.', 'What is on the page?', 'The old menu.', 'so has this'], ['Is it done?', 'How much is it for a child?', 'Five euros.', 'a question'],
    ['Make it six.', 'Yes.', 'Five euros.', 'behind a yes'], ['Cut it to 200 words.', 'What did the clinic say?', 'They want you back on 5 May.', 'it has a thing of its own'], ['Make it ten pages.', 'What is the weather like today?', 'Six degrees.', 'so has this'],
    ['Tell me when it is done.', 'What is new?', 'The tests are done.', 'a word of anything'], ['Cut it to two pages.', 'Tell Harbor to write three lines about my blood test.', 'Told Harbor: write three lines about the blood test.', 'an order that another agent had'], ['Make it shorter.', 'What did the clinic say?', 'Your blood test is fine.', 'nothing says that it is of that'], ['Run it again.', 'What is the weather like today?', 'Cold and dry.', 'nor this'],
    ['Keep it simple.', 'How much is a ticket for a child?', 'Five euros.', 'nor this'], ['Make it six.', 'I like the blue one.', 'Me too.', 'they had asked nothing'], ['Make it six.', 'How much is a ticket for a child?', 'Should I ask Harbor?', 'Chief had only asked them'],
  ])('"%s", behind "%s" "%s", goes alone: %s', (order, heard, said) => { expect(justBefore(order, { heard, said })).toBeUndefined() })
  it.each([['Make them blue.', 'What colour are the doors?', 'Dark green.'], ['Move it to Friday.', 'When is the meeting with Anna?', 'On Thursday.'], ['Make it six.', 'Tell me what a ticket for a child costs.', 'Five euros.'], ['Make it six euros.', 'How much is a ticket for a child?', 'Five.']])(
    '"%s", behind "%s" "%s", does not go alone', (order, heard, said) => { expect(justBefore(order, { heard, said })).toContain(heard) })
  it('"the same green" in one breath with another agent: it reads whose green, and nobody tells it to paint doors', async () => {
    const was = delivery.tell; order = 'x'; delivery.tell = async (turn) => { const words = turn!.heard; await was(turn, { agents: ['Harbor'], message: 'Paint the doors green.', words }); return await was(turn, { agents: ['Falcon'], message: 'Use the same green.', words }) }
    try { await say('Tell Harbor to paint the doors green, and Falcon to use the same green.') } finally { delivery.tell = was }
    expect(devices.sends.find(({ agentId }) => agentId === falcon.id)!.text).toContain('Use the same green.\n\nThe same as I told Harbor: "paint the doors green."')
    expect(devices.sends.find(({ agentId }) => agentId !== falcon.id)!.text).not.toContain('The same as')
  })
  it('and where the model says itself whose green it is, that goes', async () => {
    const was = delivery.tell; order = 'x'; delivery.tell = async (turn) => await was(turn, { agents: ['Falcon'], message: 'Use the same green as the doors.', words: turn!.heard })
    try { await say('Tell Harbor to paint the doors green, and Falcon to use the same green.') } finally { delivery.tell = was }
    expect(sent()).toEqual(['Falcon: Use the same green as the doors.'])
  })
  it.each([['The health check fails on port 80.', 'Fix it.'], ['The insurance page has two typos.', 'Fix them.'], ['There are two broken links on the menu page.', 'Fix them.']])('"%s" is of the work, and goes along with "%s"', async (told, message) => {
    says = told; await say('What is new?'); says = 'Okay.'; order = message; await say(`Tell Falcon to ${message.toLowerCase()}`)
    expect(devices.sends.at(-1)!.text).toContain(told.replace(/\.$/, ''))
  })
  it.each([
    ['Tell Harbor to paint the doors green, and Falcon to use the same font.', 'Paint the doors green.', 'Use the same font.'], ['Tell Harbor to write Anna about my blood test, and Falcon to run the same test again.', 'Write Anna about my blood test.', 'Run the same test again.'],
  ])('"%s": nothing of the other part stands below', async (words, first, second) => {
    const was = delivery.tell; order = 'x'; delivery.tell = async (turn) => { const { heard } = turn!; await was(turn, { agents: ['Harbor'], message: first, words: heard }); return await was(turn, { agents: ['Falcon'], message: second, words: heard }) }
    try { await say(words) } finally { delivery.tell = was }
    expect(devices.sends.find(({ agentId }) => agentId === falcon.id)?.text ?? '').not.toMatch(/The same as|doors|blood/)
  })
  it('what that agent itself was asked about is its own, whatever it is of', async () => {
    says = 'Falcon made the loan page blue.'; await say('What colour is the loan page of Falcon?'); says = 'Okay.'; order = 'Make it green.'; await say('Tell Falcon to make it green.')
    expect(devices.sends.at(-1)!.text).toMatch(/blue/)
  })
  // "Your blood test is fine.", "Tell Falcon to fix it.": Falcon read of the blood test (2027-01-01).
  it.each([
    ['What did the clinic say?', 'Your blood test is fine.', 'Fix it.'], ['What does the bank want?', 'The bank wants the loan back by May.', 'Put that on the page.'], ['Bác sĩ nói gì?', 'Kết quả xét nghiệm của anh ổn.', 'Thêm cái đó vào.'],
    ['What is on my account?', 'Your bank account has two thousand euros.', 'Put that on the page.'],
  ])('"%s" "%s": nothing of it goes with "%s"', async (asks, told, message) => {
    says = told; await say(asks); says = 'Okay.'; order = message; await say(/[ạ-ỹ]/u.test(message) ? `Bảo Falcon ${message.toLowerCase()}` : `Tell Falcon to ${message.toLowerCase()}`)
    const { text } = devices.sends.at(-1)!; expect(text.split('\n')[0]).toBe(message); expect(text).not.toMatch(/About|Về|Just before/)
  })
  it('nor does what another agent was asked about, nor what was said a while ago', async () => {
    says = 'Harbor sells them for five euros.'; await say('How much does Harbor want for a ticket?')
    says = 'Okay.'; order = 'Make it six.'; await say('Have Falcon make it six.'); expect(devices.sends.at(-1)!.text).not.toContain('Just before')
    says = 'Five euros.'; order = undefined; await say('How much is a ticket for a child?'); await pass(4 * 60_000)
    says = 'Okay.'; order = 'Make it seven.'; talk.line({ touch: 'talk' }); await pass(100); await say('Have Falcon make it seven.'); expect(devices.sends.at(-1)!.text).not.toContain('Just before')
  })
  it('"the same" as another agent was told is said with that order, and the agent that had it reads nothing twice', async () => {
    order = undefined; const tells = async (who: string, words: string, message: string): Promise<void> => {
      const was = delivery.tell; order = 'x'; delivery.tell = async (turn) => await was(turn, { agents: [who], message, words })
      try { await say(words) } finally { delivery.tell = was }
    }
    await tells('Harbor', 'Tell Harbor to paint the doors dark green.', 'Paint the doors dark green.')
    await tells('Falcon', 'Tell Falcon to use the same green.', 'Use the same green.')
    await tells('Falcon', 'Tell Falcon to make it darker.', 'Make it darker.')
    const [, second, third] = devices.sends.map(({ text }) => text)
    expect(second).toBe('Use the same green.\n\nThe same as I told Harbor: "Paint the doors dark green."\n\nWhat I said aloud to Chief: "Tell Falcon to use the same green."'); expect(third).not.toMatch(/Just before|The same as/)
  })
  it('behind an order that went nothing is quoted: that was no telling', async () => {
    order = 'Use the old font again.'; await say('Tell Falcon to use the old font again.')
    order = 'Do that today.'; await say('Tell Falcon to do that today.')
    expect(sent()).toEqual(['Falcon: Use the old font again.', 'Falcon: Do that today.'])
  })
  it('nor is what Chief had only asked them, of another agent above all', async () => {
    says = 'Should I ask Harbor to delete the old drafts?'; await say('There are many old drafts.')
    says = 'Okay.'; order = 'Add that.'; await say('Tell Falcon to add that.')
    expect(sent()).toEqual(['Falcon: Add that.'])
  })
  it('and what is read back to them for a yes is what then goes, word for word', async () => {
    says = 'The old menu is still there.'; await say('What is in there?')
    says = 'Okay.'; order = 'Delete the old menu.'
    expect(await say('Tell Falcon to delete that.')).toBe('Should I ask Falcon to delete the old menu?'); expect(sent()).toEqual([])
    await say('Yes.'); expect(sent()).toEqual(['Falcon: Delete the old menu.'])
    // Whoever brings it, a bare one is never read back.
    order = 'Delete that.'; expect(await say('Tell Falcon to delete that.')).toBe('Delete what?'); await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  // "Bảo Thông xoá mấy bản nháp cũ." read back, "Sóng đang làm gì?", its answer, "Ừ.": nothing was said, four times (2027-01-01).
  it.each(['Yes.', 'Yeah.', 'Yeah, yeah.', 'Ừ.', 'Vâng.', 'Vâng ạ.', 'Dạ.', 'Ừ em.', 'Có.'])('behind something else they had asked, "%s" has what was read back asked anew, and the next one sends it, once', async (yes) => {
    const isVi = !yes.startsWith('Y')
    order = isVi ? 'Xoá mấy bản nháp cũ.' : 'Delete the old drafts.'
    const back = await say(isVi ? 'Bảo Falcon xoá mấy bản nháp cũ.' : 'Tell Falcon to delete the old drafts.'); expect(back).toMatch(/\?$/)
    says = isVi ? 'Harbor đang làm hướng dẫn, chưa có gì mới.' : 'Harbor is on the guide, and has nothing new.'; await say(isVi ? 'Harbor đang làm gì?' : 'What is Harbor doing?'); says = 'Okay.'
    expect([await say(yes), sent()]).toEqual([back, []])
    await say(yes); expect(sent()).toHaveLength(1)
    await say(yes); expect(sent()).toHaveLength(1)
  })
  it.each(['Okay.', 'Right.', 'Ừm.'])('"%s" there only says that they heard: nothing is asked, and nothing goes', async (note) => {
    order = 'Delete the old drafts.'; await say('Tell Falcon to delete the old drafts.')
    says = 'Harbor is on the guide, and has nothing new.'; await say('What is Harbor doing?'); says = ''
    expect([await say(note), sent()]).toEqual(['', []])
  })
  it('and they hear it back without that', () => {
    const goes = withWhatBefore('Send it to print.', 'The "old" flyer is ready.')
    expect(goes).toBe("About \"The 'old' flyer is ready.\": send it to print."); expect(withoutWhatBefore(goes, 'The "old" flyer is ready.')).toBe('Send it to print.'); expect(withoutWhatBefore('Stop.', 'The flyer is ready.')).toBe('Stop.')
  })
  // "Should I ask Docs to delete that?": they said yes to a thing that nobody had named (2027-01-01).
  let tells: string[], answers: string[]
  /** The model writes the order, and once more as it is told why it did not go. */
  const tell = async (words: string, first: string, then?: string): Promise<string> => {
    [tells, answers] = [[first, ...(then ? [then] : [])], []]
    const was = delivery.tell
    order = 'x'; delivery.tell = async (turn) => { let given = await was(turn, { agents: ['Falcon'], message: tells[0]!, words }); answers.push(given.ok ? 'went' : given.why); if (!given.ok && tells[1]) { given = await was(turn, { agents: ['Falcon'], message: tells[1], words }); answers.push(given.ok ? 'went' : given.why) } return given }
    try { return await say(words) } finally { delivery.tell = was }
  }
  // "Harbor found two broken links.", "Tell Falcon to fix them.": Falcon got "Fix them." of nothing (2027-01-01).
  describe('and where that was of another agent, the thing itself goes in, and nothing else of it', () => {
    it.each([
      ['What is new?', 'Harbor found two wrong prices on the lunch card.', 'Tell Falcon to fix them.', 'Fix them.', 'Fix the two wrong prices Harbor found.', 'Told Falcon: fix the two wrong prices Harbor found.'],
      ['What is Harbor doing?', 'It has a new map of the trail.', 'Tell Falcon to put that on the page.', 'Put that on the page.', 'Put the new map of the trail on the page.', 'Told Falcon: put the new map of the trail on the page.'],
      ['Có gì mới?', 'Harbor thấy hai giá sai trên thực đơn trưa.', 'Bảo Falcon sửa nó đi.', 'Sửa nó đi.', 'Sửa hai giá sai Harbor thấy.', 'Đã nhắn Falcon: sửa hai giá sai Harbor thấy.'],
    ])('"%s" "%s" "%s"', async (asks, told, words, bare, whole, hears) => {
      says = told; await say(asks); says = 'Okay.'
      expect(await tell(words, bare, whole)).toBe(hears)
      expect(answers[0]).toContain('does not say what'); expect(sent()).toEqual([`Falcon: ${whole}`])
    })
    it.each([
      ['What is new?', 'Harbor found two wrong prices, and it also has a torn flag.', 'Tell Falcon to fix it.', 'Fix it.', 'Fix what?'], ['Có gì mới?', 'Harbor thấy hai giá sai, và một lá cờ rách.', 'Bảo Falcon sửa nó đi.', 'Sửa nó đi.', 'Sửa cái gì?'],
    ])('"%s" "%s" "%s": it is not plain which, and they are asked, whatever the model says', async (asks, told, words, bare, which) => {
      for (const model of [which, '', 'Okay.']) { says = told; await say(asks); says = model; expect(await tell(words, bare, bare)).toBe(which) }
      expect(sent()).toEqual([])
    })
    it.each([['Thanks for the update, tell Falcon to fix them.', 'Fix them.'], ['Tell Falcon to fix them.', 'Harbor found two wrong prices. Fix them.']])('"%s" as "%s" is asked for the name of it too', async (words, first) => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = 'Okay.'
      expect(await tell(words, first, 'Fix the two wrong prices.')).toBe('Told Falcon: fix the two wrong prices.'); expect(sent()).toEqual(['Falcon: Fix the two wrong prices.'])
    })
    it('nor does it go bare behind what another was just told', async () => {
      const was = delivery.tell; order = 'x'; delivery.tell = async (turn) => await was(turn, { agents: ['Harbor'], message: 'Write the lunch card.', words: turn!.heard })
      try { await say('Tell Harbor to write the lunch card.') } finally { delivery.tell = was }
      says = 'Okay.'; expect(await tell('Tell Falcon to print it.', 'Print it.', 'Print the lunch card.')).toBe('Told Falcon: print the lunch card.')
      expect(sent()).toEqual(['another: Write the lunch card.', 'Falcon: Print the lunch card.'])
    })
    it('two told the same bare thing get nothing, and they are asked which', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = ''; order = 'x'
      reader.add('Docs'); const was = delivery.tell; delivery.tell = async (turn) => await was(turn, { agents: ['Falcon', 'Docs'], message: 'Fix them.', words: turn!.heard })
      try { expect(await say('Tell Falcon and Docs to fix them.')).toBe('Fix what?') } finally { delivery.tell = was }
      expect(sent()).toEqual([])
    })
    it('what is of the other one itself goes to it, beside what is asked for its name', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = 'Okay.'; order = 'x'
      const was = delivery.tell, all: boolean[] = []
      delivery.tell = async (turn) => { const words = turn!.heard; let last: Awaited<ReturnType<typeof was>> | undefined; for (const [to, message] of [['Falcon', 'Fix them.'], ['Harbor', 'Test them.'], ['Falcon', 'Fix the two wrong prices.']] as const) { last = await was(turn, { agents: [to], message, words }); all.push(last.ok) } return last! }
      try { await say('Tell Falcon to fix them, and Harbor to test them.') } finally { delivery.tell = was }
      expect([all, sent()[0], sent()[1]]).toEqual([[false, true, true], expect.stringContaining('est them.'), 'Falcon: Fix the two wrong prices.'])
    })
    it('a quoting one twice: they are asked in their own verb alone', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = ''; const quoting = 'Harbor found two wrong prices. Fix them.'
      expect([await tell('Tell Falcon to fix them.', quoting, quoting), sent()]).toEqual(['Fix what?', []])
    })
    // Told only once its first try had been refused, it took a second more, and asked "Put what?" where one thing alone could be meant (2027-01-01).
    it.each([
      ['What is new?', 'Harbor drew a new map of the trail. It has been quiet since noon.', 'Tell Falcon to put that on the page.', 'Put the new map of the trail on the page.', 'By "that" in "put that on the page"'],
      ['Có gì mới?', 'Harbor vẽ xong bản đồ đường mòn. Từ trưa tới giờ im.', 'Bảo Falcon in nó ra.', 'In bản đồ đường mòn ra.', 'By "nó" in "in nó ra"'],
    ])('"%s" "%s" "%s": the model is told what that is of before it writes, and names it at its first try', async (asks, told, words, whole, line) => {
      says = told; await say(asks); says = 'Okay.'; const from = asked
      await tell(words, whole); expect([answers, asked - from, sent()]).toEqual([['went'], 1, [`Falcon: ${whole}`]])
      expect(given).toContain(line); expect(given).toContain(`"${told}"`); expect(given).toContain('at your first call')
    })
    it.each([
      ['Tell Falcon to fix the lamp.', 'an order that names its thing'], ['Tell Falcon to get on with it.', 'its own work'], ['What is Falcon doing?', 'a question'],
    ])('"%s" has no such line: %s', async (words) => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = 'Okay.'; await say(words); expect(given).not.toContain('at your first call')
    })
    it.each([['Tell Falcon to fix them.', 'Fix them.', 'Fix what?'], ['Bảo Falcon sửa nó đi.', 'Sửa nó đi.', 'Sửa cái gì?'], ['Tell Falcon to skip them.', 'Skip them.', 'Skip what?'], ['Tell Falcon to raise it to 5,000. Nina, come here.', 'Raise it to 5.', 'Raise what?'], ['Tell Falcon to draft it for ten, sorry, eleven, and use blue, I mean green.', 'Draft it for ten, sorry, eleven, and use blue, I mean green.', 'Draft what?']])('"%s" with nothing told before: they are asked what, whatever the model says', async (words, bare, which) => {
      for (const model of [which, '', 'Okay.']) { says = model; expect(await tell(words, bare, bare)).toBe(which) }
      expect(given).toContain(`ask only "${which}"`); expect(sent()).toEqual([])
    })
    it.each([
      ['Tell Falcon to print it.', 'Print it.'], ['Tell Falcon to check and print it.', 'Check and print it.'], ['Bảo Falcon in nó ra.', 'In nó ra.'],
    ])('"%s" with nothing told before goes at once where it has just been at work: "it" is that', async (words, bare) => {
      reader.write(falcon, 'agent', 'The poster has its last page.'); says = 'Okay.'
      await tell(words, bare); expect([answers, sent()]).toEqual([['went'], [`Falcon: ${bare}`]]); expect(given).not.toContain('at your first call')
    })
    it('so it does behind what Chief only nodded to of that one', async () => {
      says = "Yes, it's done."; await say('Is Falcon done?'); says = 'Okay.'; await tell('Tell Falcon to print it.', 'Print it.'); expect(answers).toEqual(['went'])
    })
    it.each([
      ['Tell Falcon I love it.', 'I love it.'], ['Tell Falcon thanks for that.', 'Thanks for that.'], ['Tell Falcon to go for it.', 'Go for it.'], ['Tell Falcon to hurry up with it.', 'Hurry up with it.'], ['Bảo Falcon cứ làm như vậy.', 'Cứ làm như vậy.'],
    ])('"%s" orders nothing of a thing, and goes as it is', async (words, bare) => { says = 'Okay.'; await tell(words, bare); expect(answers).toEqual(['went']) })
    it.each(['Okay, tell Falcon to fix them.', 'Can you tell Falcon to fix them?', 'Have Falcon fix them.', 'Falcon, fix them.', 'Fix them, Falcon.', 'Falcon ơi, sửa nó đi.'])('"%s": the model is told of it however they put it', async (words) => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = 'Okay.'; await say(words); expect(given).toContain('at your first call')
    })
    it.each(['Did Falcon fix them?', 'Falcon already fixed them.', 'Tell Falcon I love it.'])('"%s" is no such order', async (words) => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); says = 'Okay.'; await say(words); expect(given).not.toContain('at your first call')
    })
    it('what they told themselves just before is the thing too', async () => {
      says = 'Okay.'; await say('The flag by the gate is torn.'); says = 'Okay.'
      expect(await tell('Tell Falcon to mend it.', 'Mend it.', 'Mend the torn flag by the gate.')).toBe('Told Falcon: mend the torn flag by the gate.'); expect(answers[0]).toContain('does not say what')
    })
    it('the agent whose question waits knows what it is, before them or not', async () => {
      await put('Should Falcon start the long test tonight?', ['Yes', 'No']); talk.line({ over: 'silence' }); await pass(700_000)
      says = 'Okay.'; await tell('Tell Falcon to start it.', 'Start it.'); expect(answers).not.toContainEqual(expect.stringContaining('does not say what'))
    })
    // Their yes to "Should I tell Falcon to fix them?" sent Falcon "Fix them." (2027-01-01).
    it.each([
      ['Harbor found two wrong prices.', 'Oh dear.', 'Fix them.', 'Fix the two wrong prices.', 'Should I tell Falcon to fix the two wrong prices?', 'Yes.'],
      ['Falcon found two wrong prices.', 'Oh dear.', 'Fix them.', 'Fix the two wrong prices.', 'Should I tell Falcon to fix the two wrong prices?', 'Yes.'],
      ['Harbor thấy hai giá sai.', 'Tệ thật đấy.', 'Sửa nó đi.', 'Sửa hai giá sai đi.', 'Bảo Falcon sửa hai giá sai đi nhé?', 'Ừ.'],
    ])('behind "%s" and "%s" an offer of "%s" is asked with the name of it, and that goes', async (told, words, bare, whole, asks, yes) => {
      says = told; await say(yes === 'Ừ.' ? 'Có gì mới?' : 'What is new?')
      const of = (one: string): string => `<offer to="Falcon">${one}</offer>`, from = asked
      mind = [of(bare), of(whole)]; expect(await say(words)).toBe(asks); expect(asked - from).toBe(2)
      says = 'Okay.'; await say(yes); expect(sent()).toEqual([`Falcon: ${whole}`])
    })
    it('an offer with the name in it is asked at once', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); const from = asked
      mind = ['<offer to="Falcon">Fix the two wrong prices.</offer>']; expect([await say('Oh dear.'), asked - from]).toEqual(['Should I tell Falcon to fix the two wrong prices?', 1])
    })
    it('one that stays bare is not asked at all, and no yes sends it', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?')
      const bare = '<offer to="Falcon">Fix them.</offer>'; mind = [`They are on the lunch card.${bare}`, bare]
      expect(await say('Where are they?')).toBe('They are on the lunch card.'); says = 'Okay.'; await say('Yes.'); expect(sent()).toEqual([])
    })
    it.each(['Fix them.', 'Check and fix them.', 'Double-check them.'])('nor is "%s", where it says nothing beside it: they hear what it says then', async (words) => {
      says = 'Harbor found two wrong prices.'; await say('What is new?')
      const bare = `<offer to="Falcon">${words}</offer>`; mind = [bare, bare, `Both are on the lunch card.${bare}`]
      expect(await say('Oh dear.')).toBe('Both are on the lunch card.'); says = 'Okay.'; await say('Yes.'); expect(sent()).toEqual([])
    })
    it('nothing is heard of that second try', async () => {
      says = 'Harbor found two wrong prices.'; await say('What is new?'); isStreamed = true
      mind = ['<offer to="Falcon">Fix them.</offer>', 'It is not clear which.', 'Both are on the lunch card.']
      expect(await say('Oh dear.')).toBe('Both are on the lunch card.')
    })
    it.each([['What is new?', 'Harbor found two wrong prices.', 'Tell Falcon to fix them.', 'Fix what?'], ['Có gì mới?', 'Harbor thấy hai giá sai.', 'Bảo Falcon sửa nó đi.', 'Sửa cái gì?']])('"%s" "%s" "%s": nor are their own bare words read back, where the model sends nothing', async (asks, told, words, which) => {
      says = told; await say(asks); says = ''
      expect(await say(words)).toBe(which); says = 'Okay.'; await say(asks === 'What is new?' ? 'Yes.' : 'Ừ.'); expect(sent()).toEqual([])
    })
    it('the whole of what was told is no name of it', async () => {
      says = 'Harbor found two wrong prices on the lunch card. It asks who made them.'; await say('What is new?'); says = ''
      expect(await tell('Tell Falcon to fix them.', 'Fix them.', 'Fix them. Harbor found two wrong prices on the lunch card. It asks who made them.')).toBe('Fix what?'); expect(sent()).toEqual([])
    })
    it.each([
      ['Falcon found two wrong prices.', 'Tell Falcon to fix them.', 'Fix them.', 'its own'], ['Harbor found two wrong prices.', 'The flag is torn. Tell Falcon to fix it.', 'Fix it.', 'they had named it'], ['Harbor found two wrong prices.', 'Tell Falcon to get on with it.', 'Get on with it.', 'that is its own work'],
      ['Harbor found two wrong prices.', 'Tell Falcon to take the lunch card and fold it.', 'Take the lunch card and fold it.', 'a whole order'], ['Harbor found two wrong prices.', 'Tell Falcon to make it shorter.', 'Make it shorter.', 'of what it works on'],
      ['Harbor found two wrong prices.', 'Tell Falcon to leave it for now.', 'Leave it for now.', 'so is this'], ['Harbor found two wrong prices.', 'Tell Falcon to finish it today.', 'Finish it today.', 'and this'], ['Harbor thấy hai giá sai.', 'Bảo Falcon cho nó to lên.', 'Cho nó to lên.', 'and in Vietnamese'],
    ])('behind "%s", "%s" goes at once', async (told, words, message) => {
      says = told; await say('What is new?'); says = 'Okay.'; await tell(words, message)
      expect(answers).toEqual(['went']); expect(devices.sends[0]!.text).toContain(message.replace(/^./u, '').replace(/\.$/u, ''))
    })
  })
  describe('and what cannot be taken back is read back by the name of the thing', () => {
    it.each([
      ['Tell Falcon to delete that.', 'Delete that.', 'Delete the old menu.', 'The old menu is still in the folder.', 'Should I ask Falcon to delete the old menu?'],
      ['Tell Falcon to publish it.', 'Publish it.', 'Publish the autumn page.', 'The autumn page is ready.', 'Should I ask Falcon to publish the autumn page?'],
      ['Tell Falcon to delete them all.', 'Delete them all.', 'Delete the old drafts.', 'The old drafts are in the folder.', 'Should I ask Falcon to delete the old drafts?'],
    ])('"%s"', async (words, bare, whole, told, back) => {
      says = told; await say('What is left there?'); says = ''
      expect(await tell(words, bare, whole)).toBe(back)
      expect(answers[0]).toContain('does not say what'); expect(sent()).toEqual([])
      says = 'Okay.'; await say('Yes.'); expect(sent()).toEqual([`Falcon: ${whole}`])
    })
    // "Should I ask Harbor to yes, pay the two open bills?" (2027-01-01).
    it.each([['Yes, delete the old menu.', 'Delete the old menu.'], ['Okay, sure, delete the old menu.', 'Delete the old menu.'], ['Ừ, xoá thực đơn cũ đi.', 'Xoá thực đơn cũ đi.'], ['Được, xoá thực đơn cũ đi.', 'Xoá thực đơn cũ đi.']])('an agent that asked nothing is told no yes: "%s" goes as "%s"', async (message, goes) => {
      const isVi = goes.startsWith('Xoá')
      says = isVi ? 'Thực đơn cũ vẫn còn đó.' : 'The old menu is still there.'; await say(isVi ? 'Còn gì trong đó?' : 'What is in there?'); says = ''
      expect(await tell(isVi ? 'Bảo Falcon xoá thực đơn cũ đi.' : 'Tell Falcon to delete the old menu.', message)).not.toMatch(/to (?:yes|okay)|falcon (?:ừ|được)/i); expect(sent()).toEqual([])
      says = 'Okay.'; await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([`Falcon: ${goes}`])
    })
    it('and where it is not clear nothing is read back, and they are asked what', async () => {
      // Also where the model says nothing of it: what it is asked by code, and their own "that" is never read back.
      for (const model of ['Delete what?', '', 'Okay.']) { says = model; expect(await tell('Tell Falcon to delete that.', 'Delete that.')).toBe('Delete what?') }
      expect(answers[0]).toContain('"Delete what?"')
      says = ''; expect(await tell('Bảo Falcon xoá cái đó đi.', 'Xoá cái đó đi.')).toBe('Xoá cái gì?')
      expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toEqual([])
    })
    // The model had written it softer, and their own bare words were read back in its place: "Should I ask Magnet to delete them?" (2027-01-01).
    it.each([
      ['Falcon, delete them.', 'Clear out the old imports.', 'Delete the old imports.', 'Should I ask Falcon to delete the old imports?'],
      ['Falcon, delete all of those.', 'Get the old imports out of there.', 'Delete all of the old imports.', 'Should I ask Falcon to delete all of the old imports?'],
    ])('also where the model leaves out the act: "%s"', async (words, soft, whole, back) => {
      says = 'The old imports are still there.'; await say('How are the old imports?'); says = ''
      expect(await tell(words, soft, whole)).toBe(back); expect(answers[0]).toContain('does not say what'); expect(sent()).toEqual([])
      says = 'Okay.'; await say('Yes.'); expect(sent()).toEqual([`Falcon: ${whole}`])
    })
    // "Imports" may be lines of code, so the order alone was none that is final, and their bare words were read back in place of it.
    it.each([['Falcon, delete them.', 'Delete the old imports.', 'delete the old imports'], ['Delete those, Falcon.', 'Delete the old imports.', 'delete the old imports'], ['Falcon ơi, xoá mấy cái đó đi.', 'Xoá mấy tệp cũ đi.', 'xoá mấy tệp cũ']])('and where the model names it at once, that is what they hear and what goes: "%s"', async (words, whole, back) => {
      const isVi = /[ạ-ỹ]/u.test(words)
      says = isVi ? 'Mấy tệp cũ vẫn còn đó.' : 'The old imports are still there.'; await say(isVi ? 'Mấy tệp cũ sao rồi?' : 'How are the old imports?'); says = ''
      expect((await tell(words, whole)).toLowerCase()).toContain(back); expect(sent()).toEqual([])
      says = 'Okay.'; await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([`Falcon: ${whole}`])
    })
    it('one that names it is read back as before', async () => {
      says = ''; expect(await tell('Tell Falcon to delete the old menu.', 'Delete the old menu.')).toBe('Should I ask Falcon to delete the old menu?')
    })
  })
  it.each(['Delete that.', 'Delete it from the site.', 'Publish it today.', 'Delete them all.', 'Xoá cái đó đi.', 'Xoá nó đi.', 'Pay it.', 'Delete them.', 'Delete these.', 'Delete those.', 'Delete all of it.', 'Delete all of those.', 'Check and delete them.', 'Double-check it.', 'Kiểm tra và xoá nó đi.', 'Xoá mấy cái đó đi.', 'Xoá hết mấy cái đó.'])('"%s" names no thing', (one) => { expect(isUnnamed(one)).toBe(true) })
  it.each(['Delete the old menu.', 'Take the old menu and delete it.', 'Take photos and delete them.', 'Delete that old menu.', 'Delete it, the old menu.', 'Xoá thực đơn cũ đi.', 'Xoá cái thực đơn đó.', 'Pay the invoice.'])('"%s" does', (one) => { expect(isUnnamed(one)).toBe(false) })
})
