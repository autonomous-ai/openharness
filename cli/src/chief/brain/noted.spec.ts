/** "Noted." is said of what they told, and never of what they asked for: that was taken for done (2026-12-31). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { asksForIt } from './heard.js'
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
