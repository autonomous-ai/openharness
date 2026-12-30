import { expect, it } from 'vitest'
import { moreWaits, whatWaits } from './picking.js'
import { hasNumber, hushSaid, isPrivate, quietWish } from './quiet.js'
import { backSaid_, countSaid } from './speech.js'

const now = new Date(2026, 11, 30, 15, 26).getTime(), HOUR = 60
const minutes = (heard: string): number | undefined => { const wish = quietWish(heard, now); return wish && Math.round((wish.until - now) / 60_000) }

it.each<[string, number]>([
  ['Please stay quiet for the next hour. I have a client here.', HOUR], ['Chief, be quiet for twenty minutes.', 20], ['Can you stay silent for half an hour?', 30], ['Could you please not talk for an hour?', HOUR],
  ["Don't say anything for the next two hours.", 120], ['Not a word until four.', 34], ["Don't speak, somebody is here.", HOUR], ['Do not disturb me for the next 40 minutes', 40], ['Quiet please, there is a customer with me.', HOUR],
  ['I need some quiet for an hour.', HOUR], ['Give me an hour of silence.', HOUR], ['Okay, no talking for a while.', HOUR], ['Keep quiet while I am in this call.', HOUR], ['Hold your tongue for ten minutes', 10],
  ['I have a client here.', HOUR], ["I'm not alone right now.", HOUR], ['There is somebody in the room.', HOUR], ['My boss just walked in.', HOUR], ['We have guests here.', HOUR], ['Someone is sitting next to me.', HOUR], ["Not in front of the client.", HOUR],
  ['Giữ im lặng một tiếng nhé, đang có khách.', HOUR], ['Đừng nói gì trong một tiếng tới.', HOUR], ['Em im lặng giúp anh nửa tiếng.', 30], ['Yên lặng 20 phút đi.', 20], ['Đang có khách ở đây.', HOUR], ['Có người ngồi cạnh anh.', HOUR], ['Đừng làm phiền anh trong 40 phút.', 40], ['Anh đang tiếp khách.', HOUR], ['Đừng lên tiếng, sếp đang ở đây.', HOUR],
])('"%s" wants quiet, for %d minutes', (heard, lasts) => { expect(minutes(heard)).toBe(lasts) })

it.each(['Tell Docs to be quiet for an hour.', 'The room video is too quiet.', 'Make the second page quiet.', "Don't say anything about the price on the page.", "Don't tell Docs anything.", 'Is anybody here?', 'Is there a client here?', 'The client is happy.', 'I have a client.', 'There is a mistake here.',
  'A customer wants a refund.', 'How do I make you quiet?', 'Why are you so quiet?', 'Keep the door quiet.', 'I have a question here.', "Don't talk to Docs.", 'Is it quiet today?', 'The boss is happy with the page here.', 'Khách hàng muốn hoàn tiền.', 'Có khách không?', 'Bảo Docs im lặng đi.', 'Có người mua chưa?', 'Trang này im lặng quá.', 'Wait an hour.', 'Someone is here to fix the page of Docs, tell him yes'])('"%s" wants none', (heard) => { expect(minutes(heard)).toBeUndefined() })

it('says for how long, and nothing else', () => {
  const said = (ms: number): string[] => (['en', 'vi'] as const).map((tongue) => hushSaid(now + ms * 60_000, now, tongue))
  expect(said(60)).toEqual(['Quiet for an hour.', 'Im lặng trong một tiếng.'])
  expect(said(20)).toEqual(['Quiet for 20 minutes.', 'Im lặng trong 20 phút.'])
  expect(said(120)).toEqual(['Quiet for 2 hours.', 'Im lặng trong 2 tiếng.'])
})

// Read on 2026-12-30: said with somebody there, these went on to the model, or for the wrong time.
it.each<[string, number]>([
  ['Say nothing for an hour.', HOUR], ['The client can hear you.', HOUR], ['I have a client in front of me.', HOUR], ['Is it okay if you stay quiet for an hour?', HOUR], ['I have a visitor.', HOUR], ["Don't read anything out loud for an hour.", HOUR],
  ['No reading aloud for the next hour.', HOUR], ['Somebody can hear us.', HOUR], ['I am in front of a client.', HOUR], ['A client is about to walk in.', HOUR], ['The clients have arrived.', HOUR], ['My client is here for an hour.', HOUR], ['Docs can wait, there is a client here.', HOUR],
  ['Khách đang ngồi đây.', HOUR], ['Bên cạnh anh có người.', HOUR], ['Nói nhỏ thôi, có khách.', HOUR], ['Im một lát đi.', HOUR], ['Nhà đang có khách.', HOUR], ['Anh có khách.', HOUR], ['Đừng đọc to lên nhé.', HOUR], ['Suỵt, có người.', HOUR],
  ['Give me some privacy.', HOUR], ['I have a client on the other line.', HOUR], ['My wife is asleep.', HOUR], ['Be quiet until half past four.', 64], ['Sếp anh vừa vào.', HOUR], ['Khách tới rồi.', HOUR], ['Thôi không nói nữa.', HOUR], ['Stay quiet for a couple of hours.', 120], ['Im lặng đến 9 giờ sáng mai.', 1054],
  ['Be quiet for an hour and a half.', 90], ['Stay quiet for two and a half hours.', 150], ['My client is here for three hours.', 180], ['Im lặng một tiếng rưỡi.', 90], ['Im lặng tới 5 giờ chiều nhé.', 94], ['Be quiet for the rest of the day.', 514], ['Be quiet until I call you.', 514],
])('"%s" is one too, for %d minutes', (heard, lasts) => { expect(minutes(heard)).toBe(lasts) })

it.each<[string, string]>([
  ['The boss has.', 'Did the client approve it, or the boss?'], ['No sound.', 'Should the page play a sound?'], ['The customers are in the shop.', 'Where are the customers in the photo?'], ['The team is in the office.', 'Who opens the page first?'], ['Stop talking when it fails.', 'Should the bot keep talking when it fails?'],
  ["Don't say it until the price is final.", 'Should I announce the price now?'], ["No, don't say it until Friday.", 'Should I announce the price now?'], ['Không nói gì.', 'Khách trả lời gì?'], ['Silence.', 'Silence, or a short tune?'],
  ['The clients can see it.', 'Who can open it?'], ['Silence.', 'What should play at the start?'], ['Whisper.', 'Which voice for the ad?'], ['No noise.', 'What do you want in the recording?'],
  ['Say nothing.', 'What shall Mail write back to them?'], ['Two customers have arrived.', ''],
  ['There are customers in the shop.', ''], ['Never interrupt me while I type.', ''], ['Keep quiet when the test passes.', ''], ['The customer came in.', ''], ['Mẹ đây.', ''], ['Con đang nghe.', ''],
])('"%s" to "%s" is about their work', (heard, before) => { expect(quietWish(heard, now, before)).toBeUndefined() })

// A yes or no was asked: this is neither.
it.each(["I'm with the boss.", "I'm with the client.", 'We have visitors.', 'Có khách rồi.', "Yes. I'm with the boss.", 'Yes. We have visitors.', 'Có. Có khách rồi.'])('"%s" to a yes or no is one', (heard) => { expect(quietWish(heard, now, 'Beta: Shall we take them? Yes, take them. No, wait')).toBeDefined() })
it.each<[string, string]>([["I'm with the client.", 'The client wants blue. Shall we take it?'], ["I'm with the client.", 'Which page goes first, for the client or the team?'], ["I'm with the boss.", 'The client wants blue, the boss wants red. Which one?'], ['I have a client here.', 'Which page goes first, for the client or the team?'], ['The client is here.', 'Shall the team or the client see it first?'], ['We have visitors.', 'Is it for the visitors or the team?'], ['Có khách rồi.', 'Cho khách hay cho sếp trước?'], ["I'm with the client.", 'Shall the AI page go to the client and the boss?'], ['The client is here.', 'Where does the arrow for the client go?'], ['We have visitors.', 'Shall the visitors page go live?'], ['We have visitors.', 'Shall the visitors page go live or wait?'], ['The client is here.', 'The client wants blue. Shall we take it?'], ['Có khách rồi.', 'Trang cho khách đã xong. Đăng luôn nhé?'], ["I'm with the client.", 'How wide shall the border be?'], ['We have visitors.', 'Which one goes first?'], ["I'm with the boss.", 'Shall we take them now or later?'], ["I'm with the boss.", 'Shall the AI page go live?'], ["I'm with the boss.", 'Site shows what changed on the page.']])('"%s" to "%s" is one', (heard, before) => { expect(quietWish(heard, now, before)).toBeDefined() })
it.each<[string, string]>([["I'm with the client.", 'Are you with the client or the boss?'], ["I'm with the boss.", 'Are you with the client or the boss?']])('"%s" to "%s" is an answer', (heard, before) => { expect(quietWish(heard, now, before)).toBeUndefined() })
it.each<[string, string, string]>([
  ['Be quiet for an hour and a half.', 'Quiet for an hour and a half.', 'Im lặng trong một tiếng rưỡi.'], ['Stay quiet for two and a half hours.', 'Quiet for 2 and a half hours.', 'Im lặng trong 2 tiếng rưỡi.'],
  ['Be quiet until ten minutes to six.', 'Quiet until today at 5:50.', 'Im lặng tới 5 giờ 50 chiều nay.'], ['Be quiet until ten to six.', 'Quiet until today at 5:50.', 'Im lặng tới 5 giờ 50 chiều nay.'],
  ['Stay quiet for a few hours.', 'Quiet for 3 hours.', 'Im lặng trong 3 tiếng.'], ['Be quiet for the rest of the day.', 'Quiet for the rest of the day.', 'Im lặng tới hết ngày.'],
  ['Be quiet until ten past six.', 'Quiet until tonight at 6:10.', 'Im lặng tới 6 giờ 10 tối nay.'],
])('"%s" is said back as "%s"', (heard, en, vi) => { const { until } = quietWish(heard, now)!; expect([hushSaid(until, now, 'en'), hushSaid(until, now, 'vi')]).toEqual([en, vi]) })
it('"Okay" before it is an answer where something was asked, and nothing where not', () => {
  expect(quietWish('Okay. I have a client here.', now, 'Shall we take them?')!.rest).toBe('Okay.')
  expect(quietWish('Okay, be quiet for an hour.', now)!.rest).toBe('')
})
it.each<[string, string]>([
  ['Yes, but not on the first page. I have a client here.', 'Yes, but not on the first page.'], ['Tell Docs to add the logo, but not on the first page, and be quiet for an hour.', 'Tell Docs to add the logo, but not on the first page'], ['Three pixels, and be quiet for an hour.', 'Three pixels'],
  ['Yes, and tell Docs to stop, there is a client here.', 'Yes, and tell Docs to stop'], ['Be quiet for an hour, I have a client here.', ''],
])('"%s" says beside it: "%s", as they said it', (heard, rest) => { expect(quietWish(heard, now)!.rest).toBe(rest) })

it.each(['They charged you 480 dollars.', 'They took four hundred and eighty from your Visa twice.', 'That comes to twelve thousand.', 'Mail nói bị trừ 480 đô.', 'Khách chuyển ba triệu rồi.', 'Anna is leaving the company.', 'Your mother is in hospital.', 'They want to buy the company.'])('"%s" is not for aloud', (text) => {
  expect(isPrivate(text)).toBe(true)
})
it.each<[string, string[]]>([['They charged you twice.', ['Ed']], ['The salary is due.', ['Al']], ['The doctor called.', ['Doc']], ['Two: refund of 480 dollars and menu words.', ['Refund of 480 dollars']]])('"%s" is private beside %j', (text, names) => { expect(isPrivate(text, names)).toBe(true) })
it.each<[string, string[], string]>([['The pin on the map is done.', [], ''], ['The token colours are done.', [], ''], ['Cái thẻ ở trang đầu xong rồi.', [], ''], ['Sent to Billing!', ['Billing'], ''], ['Two: phone prices and menu words. Which one first?', ['Phone prices'], ''],
  ['Shall I tell Docs: delete the old receipts?', [], 'Tell Docs to delete the old receipts.']])('"%s" is, beside the names %j and their own words "%s"', (text, names, theirs) => { expect(isPrivate(text, names, theirs)).toBe(false) })

// "Eighteen wait for you, Radio price first." is a count, and "Radio price: 18" may be a sum.
it.each<[string, boolean]>([
  ...(['en', 'vi'] as const).flatMap((tongue) => [2, 3, 4, 12, 18, 21, 60].flatMap((n) => {
    const topics = ['Radio price', ...Array.from({ length: n - 1 }, (_, i) => `Page ${String.fromCharCode(97 + (i % 26))}`)], rows = topics.map((topic, i) => ({ id: `d${i}`, topic, agent: 'Site' }))
    return [whatWaits(rows, tongue), moreWaits(rows, tongue), countSaid(topics, { agents: 0, starting: false }, tongue), backSaid_(undefined, topics, tongue)].map((text): [string, boolean] => [text, false])
  })),
  ['Eighteen wait for you, Radio price first. Raise it to nineteen?', true], ['The radio price is eighteen now.', true], ['Eighteen. The radio price went up.', true], ['Eighteen people wait for the radio price.', true], ['Three wait for you: Radio price 480, Page order and Menu words.', true],
  ['Có mười tám việc cần quyết, gấp nhất là giá radio. Tăng lên mười chín nhé?', true], ['Giá radio là mười tám.', true],
])('"%s" has a number beside the count of what waits: %s', (text, is) => { expect(hasNumber(text)).toBe(is) })

// A song sang "whisper" behind what they asked: "Quiet for an hour.", and no answer (2026-12-31).
it.each(['How many boats came in this morning? whisper', 'How many boats came in this morning? Whisper.', 'Whisper. How many boats came in this morning?', 'How many boats came in this morning, quiet', 'Tell Docs to stop. Silence.', 'Yes. Quiet.', 'No noise, how is Docs?', 'Be quiet, how is Docs?', 'Say nothing. How is Docs?', 'Sáng nay có mấy chuyến? Im lặng.', 'Im lặng, sáng nay có mấy chuyến?', 'Docs sao rồi, yên lặng'])('"%s": one bare word beside something else is no wish', (heard) => {
  expect(quietWish(heard, now)).toBeUndefined()
})
it.each<[string, string]>([['Quiet.', ''], ['Whisper.', ''], ['Im lặng.', ''], ['Yên lặng', ''], ['Please, quiet.', ''], ['Quiet. Quiet.', ''], ['Chief, silence.', ''], ['Be quiet. I have a client here.', ''], ['Im lặng, có khách.', ''], ['Yes. Quiet please.', 'Yes.'], ['Yes. And please stay quiet for an hour, I have a client here.', 'Yes.'], ['How is Docs? Quiet for an hour.', 'How is Docs?'], ['How is Docs? Im lặng một tiếng.', 'How is Docs?']])('"%s" is one, and beside it stands "%s"', (heard, rest) => {
  expect(quietWish(heard, now, 'Shall we take them?')!.rest).toBe(rest)
})
