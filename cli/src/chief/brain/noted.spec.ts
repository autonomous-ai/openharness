/** "Noted." is said of what they told, and never of what they asked for: that was taken for done (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { asksForIt } from './heard.js'
import { remindsOf } from './when.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
/** What sounds as if something went: a yes before it is taken off first. */
let claimed: string | undefined
let voices: number, mind: () => string | Promise<string>, odds: number | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = undefined; claimed = undefined
  reader.add('Docs'); reader.add('Site')
  mind = () => '<say></say>'
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: openDelivery({ reader, decisions, devices }),
    session: { ask: async () => { const text = await mind(); return { text, tokens: 1, run: { out: text, ms: 1 } } }, close: async () => {} }, claims: readsSent((one) => claimed?.toLowerCase().endsWith(one.toLowerCase()) === true),
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })


const OTHERS = ['did you see the match last night', 'yeah it was two one in the end', 'we should get lunch soon', 'the soup place is closed on Thursdays']
/** Others speak to each other there, and none of it is for Chief. */
const crowd = async (): Promise<void> => { odds = -3; mind = () => '<say></say>'; for (const one of OTHERS) await say(one) }
const WANTS = {
  en: ['Read me what Salt has.', 'Read the one of Salt out loud.', 'Let me hear it.', 'The lamp one is okay.', 'Go ahead with the lamp.', 'Remind me about the lamp.', 'Book me a table for tonight.'],
  vi: ['Đọc của Muối cho anh nghe với.', 'Đèn thì ok rồi đó.', 'Duyệt cái đèn luôn nhé.', 'Cho anh nghe cái của Muối đi.', 'Nói lại vụ đó giúp anh.'],
}
const TELLS = { en: ['They did a great job.', 'I am okay today.', 'It gave me a headache.', 'It rained all morning.'], vi: ['Tụi nó làm tốt ghê.', 'Hôm nay mệt ghê.', 'Anh vẫn ok.'] }
const NOTED = { en: 'Noted.', vi: 'Ghi nhận rồi.' }, NOT_DONE = { en: "That didn't work. Could you say it another way?", vi: 'Chưa làm được. Nói cách khác giúp nhé?' }
/** What a model gives where it did nothing: no word, nothing at all, or that it has heard. */
const GIVES = ['<say></say>', '', '<say>[calm] Noted.</say>', '<say>Ghi nhận rồi.</say>', '<say>Got it.</say>']

describe.each(['en', 'vi'] as const)('"Noted." is no answer to who asked for something (%s)', (tongue) => {
  it.each(WANTS[tongue].flatMap((words) => GIVES.map((gives) => [words, gives] as const)))('"%s", and the model gives "%s": it is said that nothing came of it', async (words, gives) => {
    odds = 0.6; mind = () => gives
    const said = await say(words)
    expect(said).not.toMatch(/Noted|Ghi nhận|Got it/)
    // "Read me what Salt has.": that it has no answer says as much.
    expect(said.endsWith(NOT_DONE[tongue]) || said === 'I have no answer to that.', said).toBe(true)
    expect(devices.sends).toEqual([])
    mind = () => '<say></say>'
    await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
    expect(devices.sends).toEqual([])
  })
  it.each(TELLS[tongue].flatMap((words) => GIVES.slice(0, 3).map((gives) => [words, gives] as const)))('"%s" only tells something, and the model gives "%s": noted', async (words, gives) => {
    odds = 0.6; mind = () => gives
    expect((await say(words)).endsWith(NOTED[tongue])).toBe(true)
  })
  it.each(WANTS[tongue])('"%s" among others, and nothing says that it was for Chief: silence', async (words) => {
    await crowd()
    odds = -0.4; mind = () => '<say>Noted.</say>'
    expect(await say(words)).toBe('')
    odds = 0.6
    expect(await say(words)).not.toMatch(/^$|Noted|Ghi nhận/)
  })
})
it('what they give Chief to keep in mind is noted, also where the model has no word for it', async () => {
  odds = 0.6; mind = () => '<say></say>'
  expect(await say('Keep in mind that Ben is away.')).toBe('Noted.')
})

describe('what asks for something, and what only tells', () => {
  it.each(['Play it for me.', 'Put it on the list, please.', 'Open the page of Salt.', 'Say it again.', 'The lamp is approved.', 'The lamp one is okay.', 'I approve the lamp.', 'I am fine with the lamp.', 'Yes to the lamp.', 'I want to hear it.',
    'Mở trang của Muối đi.', 'Làm cái đèn đi.', 'Xem giúp cái đèn với.', 'Gửi nó đi.', 'Đọc lại đi.', 'Cái đèn ok rồi.', 'Anh đồng ý cái đèn.', 'Ừ cái đèn đó làm đi.', 'Anh muốn nghe cái đó.', 'Để anh nghe cái đó.'])('"%s" asks', (words) => { expect(asksForIt(words)).toBe(true) })
  it.each(['Okay, that makes sense.', 'Okay, good.', 'Okay, I see.', 'Oh, okay.', "That's okay.", "It's okay.", 'That is fine.', 'Lunch was okay.', 'Everything is okay here.', 'Open plan offices are loud.', 'Set two was better.', 'She gave me the keys.', 'My sister called me this morning.', 'I will do it myself.', 'Good night.', 'Thanks, that helps.',
    'Ok em.', 'Ok rồi.', 'Ok ngon.', 'Dạ ok.', 'Vậy ok rồi.', 'Thời tiết hôm nay ok ghê.', 'Để anh tính.', 'Để anh tính nhé.', 'Mẹ cho anh xem hình rồi.', 'Làm xong hết rồi.', 'Chạy êm ghê.', 'Mở hàng đông lắm.', 'Coi phim hay lắm.', 'Nói chuyện với nó vui lắm.', 'Chốt được căn nhà rồi, mừng ghê.', 'Anh thấy ok.'])('"%s" tells', (words) => { expect(asksForIt(words)).toBe(false) })
})

// Nothing waits and nothing was asked: whatever the model says of it, nothing went, and they are asked who is to hear what.
describe.each([
  ['en', 'Yes, do that.', 'Who should I tell, and what should I say?', ["Done, I've passed that on.", "Done, I've told them to go ahead.", "Done \u2014 I've told Docs.", 'Yep, they know.', 'Got it, letting Docs know now.', "That is a good plan, and I've told Docs."]],
  ['vi', 'Ừ, làm vậy đi.', 'Nhắn cho ai, và nhắn gì?', ['Xong, em đã báo bên đó.', 'Rồi, em chuyển lời rồi.', 'Chuyển lời rồi nhé.', 'Vậy để tôi nhắn cho họ làm.', 'Đã nhận, để tôi chuyển lời cho agent đó.', 'Dạ, bên đó biết rồi.', 'Kế hoạch hay đó, và em đã nhắn Docs.']],
] as const)('a yes to nothing, and a model that says it passed something on (%s)', (_, yes, asks, claims) => {
  it.each(claims)('"%s"', async (claim) => {
    mind = () => `<say>${claim}</say>`; claimed = claim
    expect(await say(yes)).toBe(asks)
    await say(yes)
    expect(devices.sends).toEqual([])
  })
})

// Chief has no clock but for a question that waits: "Nine o'clock, I'll remind you." was heard, and nothing came.
describe.each([
  ['en', "I can't set reminders yet.", "Sure, I'll remind you at nine.", ['Remind me at nine to take my pills.', 'Can you remind me to buy milk?', 'Remind me in ten minutes to call the bank.', 'Wake me at six.', 'Set a timer for ten minutes.']],
  ['vi', 'Hiện chưa đặt được lời nhắc.', 'Chín giờ nhắc uống thuốc nhé.', ['Chín giờ nhắc anh uống thuốc nhé.', 'Mười phút nữa nhắc mình tắt bếp nha.', 'Nhắc anh mua sữa nhé.', 'Lát nữa nhắc mình gọi cho mẹ.', 'Lát nữa nhắc anh uống thuốc.', 'Sáu giờ sáng mai gọi anh dậy nhé.']],
] as const)('a reminder of something of their own is not promised (%s)', (tongue, cannot, promise, all) => {
  const waits = async (): Promise<string> => {
    const [docs] = reader.agents(), question = tongue === 'en' ? 'Paint the door red?' : 'Sơn cửa màu đỏ nhé?'
    const { id } = decisions.add({ kind: 'design', agent: docs!.id, message: reader.write(docs!, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x' })
    talk.line({ over: 'silence' }); await pass(50); talk.line({ touch: 'next', decision: id }); await pass(50)
    return id
  }
  it.each(all)('"%s"', async (words) => {
    odds = 2; mind = () => `<say>${promise}</say>`
    expect(await say(words)).toBe(cannot)
  })
  it.each(tongue === 'en' ? [['Later.', "Fine, I'll bring it back in a couple of hours."], ['Ask me again tonight.', "I'll bring it back up tonight."], ['Later.', "I'll ask you again tonight."]] : [['Để sau nhé.', 'Em sẽ nhắc lại sau.']])('nor that something comes back where nothing waits: "%s", "%s"', async (words, said) => {
    odds = 2; mind = () => `<say>${said}</say>`
    expect(await say(words)).not.toMatch(/bring it|ask you again|sẽ nhắc/)
  })
  it.each(all)('"%s" puts off no question that is before them', async (words) => {
    odds = 2; mind = () => `<say>${promise}</say>`
    const id = await waits()
    expect(await say(words)).toBe(cannot)
    expect(decisions.open().map((one) => one.id)).toEqual([id])
    expect(devices.sends).toEqual([])
  })
  it.each(tongue === 'en' ? ['Remind me in an hour.', 'Remind me after lunch, around two.', 'In an hour, remind me.', 'At two ask me again.'] : ['Nhắc anh lúc hai giờ.', 'Một tiếng nữa nhắc anh.', 'Hai giờ chiều nhắc anh nha.', 'Một tiếng nữa hỏi lại nhé.'])('and the question that is before them comes again at "%s"', async (words) => {
    odds = 2; const id = await waits()
    expect(await say(words)).toMatch(tongue === 'en' ? /I will ask you/ : /sẽ hỏi lại/)
    expect(decisions.get(id)).toMatchObject({ how: 'later' })
  })
  it('nor by the model, in words of theirs that code does not know', async () => {
    odds = 2; mind = () => `<say>${tongue === 'en' ? "Sure, I'll remind you at nine." : 'Dạ, chín giờ em sẽ nhắc anh.'}</say>`
    expect(await say(tongue === 'en' ? 'My pills are at nine, do not let me forget them.' : 'Chín giờ anh phải uống thuốc, đừng để anh quên.')).toBe(cannot)
  })
  it('and an order beside it is not lost: the model reads both', async () => {
    odds = 2; let asked = 0; mind = () => { asked++; return `<say>${tongue === 'en' ? "I'll remind you at nine." : 'Chín giờ em sẽ nhắc anh.'}</say>` }
    const said = await say(tongue === 'en' ? 'Remind me at nine to take my pills, and tell Docs to stop.' : 'Chín giờ nhắc anh uống thuốc, và bảo Docs dừng lại.')
    expect(asked).toBeGreaterThan(0)
    expect(said).not.toMatch(/I'll remind|sẽ nhắc/)
  })
  it('nor that it will ask then', async () => {
    odds = 2; mind = () => `<say>${tongue === 'en' ? "I can't set reminders yet, but at nine I'll ask you." : 'Hiện chưa đặt được lời nhắc, nhưng đến chín giờ tôi sẽ hỏi lại.'}</say>`
    expect(await say(tongue === 'en' ? 'My pills are at nine, do not let me forget them.' : 'Chín giờ anh phải uống thuốc, đừng để anh quên.')).toBe(cannot)
  })
  it('nor in a promise with nobody in it', async () => {
    odds = 2; mind = () => `<say>${tongue === 'en' ? 'Nine it is, a reminder for your pills.' : 'Chín giờ tối uống thuốc nha, mười phút nữa nhắc.'}</say>`
    expect(await say(tongue === 'en' ? 'My pills are at nine, do not let me forget them.' : 'Chín giờ anh phải uống thuốc, đừng để anh quên.')).toBe(cannot)
  })
})
it.each(['Remind me what Docs did last week.', 'Remind me about the lamp.', 'Remind Docs to close the shop.', 'Nhắc Docs đóng trang shop nhé.', 'Nhắc lại cho anh nghe đi.', 'Nhắc anh vụ cái đèn đi.', 'Tell Docs to wait and remind me at two.', 'The lamp is to remind me of home.', 'Remind me when Docs is done.', 'Docs nhắc anh hôm qua rồi.', 'Set the timer on the page to ten minutes.', 'Set a timer on the kitchen page.', 'Đặt hẹn giờ trên trang là mười phút nhé.', 'Sửa cái nút hẹn giờ giúp mình.'])('"%s" sets no reminder', (words) => { expect(remindsOf(words)).toBeUndefined() })
