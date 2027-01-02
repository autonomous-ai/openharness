import { describe, expect, it } from 'vitest'
import { endsQuiet, hushSaid, quietWish } from './quiet.js'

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
  ['Stay quiet for a few hours.', 'Quiet for 3 hours.', 'Im lặng trong 3 tiếng.'], ['Be quiet for the rest of the day.', 'Quiet until midnight.', 'Im lặng tới nửa đêm.'],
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

// A song sang "whisper" behind what they asked: "Quiet for an hour.", and no answer (2026-12-31).
it.each(['How many boats came in this morning? whisper', 'How many boats came in this morning? Whisper.', 'Whisper. How many boats came in this morning?', 'How many boats came in this morning, quiet', 'Tell Docs to stop. Silence.', 'Yes. Quiet.', 'No noise, how is Docs?', 'Be quiet, how is Docs?', 'Say nothing. How is Docs?', 'Sáng nay có mấy chuyến? Im lặng.', 'Im lặng, sáng nay có mấy chuyến?', 'Docs sao rồi, yên lặng'])('"%s": one bare word beside something else is no wish', (heard) => {
  expect(quietWish(heard, now)).toBeUndefined()
})
it.each<[string, string]>([['Quiet.', ''], ['Whisper.', ''], ['Im lặng.', ''], ['Yên lặng', ''], ['Please, quiet.', ''], ['Quiet. Quiet.', ''], ['Chief, silence.', ''], ['Be quiet. I have a client here.', ''], ['Im lặng, có khách.', ''], ['Yes. Quiet please.', 'Yes.'], ['Yes. And please stay quiet for an hour, I have a client here.', 'Yes.'], ['How is Docs? Quiet for an hour.', 'How is Docs?'], ['How is Docs? Im lặng một tiếng.', 'How is Docs?']])('"%s" is one, and beside it stands "%s"', (heard, rest) => {
  expect(quietWish(heard, now, 'Shall we take them?')!.rest).toBe(rest)
})

// Times that everybody says had an hour, or went on to the model and ended in "Noted." with no quiet (2027-01-02).
const at = (day: number, hour: number, minute = 0): number => new Date(2027, 0, day, hour, minute).getTime(), NOON = at(2, 12), LATE = at(2, 22, 30)
it.each<[string, number, number]>([
  ['until midnight', at(3, 0), at(3, 0)], ['till midnight', at(3, 0), at(3, 0)], ['for a day', at(3, 12), at(3, 22, 30)], ['for one day', at(3, 12), at(3, 22, 30)], ['for the next day', at(3, 12), at(3, 22, 30)], ['for the day', at(3, 0), at(3, 0)], ['for the rest of the day', at(3, 0), at(3, 0)], ['until the end of the day', at(3, 0), at(3, 0)],
  ['all day', at(3, 0), at(3, 0)], ['all day long', at(3, 0), at(3, 0)], ['for the whole day', at(3, 0), at(3, 0)], ['today', at(3, 0), at(3, 0)], ['until next week', at(4, 9), at(4, 9)], ['for the rest of the week', at(4, 9), at(4, 9)], ['until next Monday', at(4, 9), at(4, 9)], ['until Monday', at(4, 9), at(4, 9)], ['for a week', at(9, 12), at(9, 22, 30)], ['for two days', at(4, 12), at(4, 22, 30)], ['for a couple of days', at(4, 12), at(4, 22, 30)],
  ['until lunch', at(3, 12), at(3, 12)], ['until after lunch', at(2, 13, 30), at(3, 13, 30)], ['until after dinner', at(2, 20), at(3, 20)], ['until dinner', at(2, 18), at(3, 18)], ['until tomorrow morning', at(3, 9), at(3, 9)], ['until tomorrow', at(3, 9), at(3, 9)], ['until morning', at(3, 9), at(3, 9)], ['until the morning', at(3, 9), at(3, 9)], ['until noon', at(3, 12), at(3, 12)],
  ['overnight', at(3, 9), at(3, 9)], ['for the night', at(3, 9), at(3, 9)], ['tonight', at(3, 0), at(3, 0)], ['for tonight', at(3, 0), at(3, 0)], ['this evening', at(3, 0), at(3, 0)], ['until this evening', at(2, 20), at(2, 23, 30)], ['this afternoon', at(2, 18), at(2, 23, 30)], ['for the rest of the afternoon', at(2, 18), at(2, 23, 30)],
  ['until I say so', at(3, 0), at(3, 9)], ['until I tell you', at(3, 0), at(3, 9)], ["until I'm back", at(3, 0), at(3, 9)], ['until I come back', at(3, 0), at(3, 9)], ['until further notice', at(3, 0), at(3, 9)], ['for the weekend', at(4, 9), at(4, 9)], ['over the weekend', at(4, 9), at(4, 9)], ['until half past twelve', at(2, 12, 30), at(3, 12, 30)],
  ['for an hour this afternoon', at(2, 13), at(2, 23, 30)], ['until nine tonight', at(2, 21), at(2, 23, 30)], ['for a few minutes', at(2, 12, 5), at(2, 22, 35)], ['until the meeting is over', at(2, 13), at(2, 23, 30)],
])('"Be quiet %s." has its own time', (time, noon, late) => {
  for (const [from, until] of [[NOON, noon], [LATE, late]] as const) for (const heard of [`Be quiet ${time}.`, `Chief, stay quiet ${time}, please.`]) {
    const wish = quietWish(heard, from)
    expect.soft([heard, wish && new Date(wish.until).toString(), wish?.rest, wish?.isOpen]).toEqual([heard, new Date(until).toString(), '', undefined])
  }
})
it.each<[string, number, number]>([
  ['đến nửa đêm', at(3, 0), at(3, 0)], ['một ngày', at(3, 12), at(3, 22, 30)], ['cả ngày', at(3, 0), at(3, 0)], ['hết ngày', at(3, 0), at(3, 0)], ['đến hết ngày', at(3, 0), at(3, 0)], ['đến tuần sau', at(4, 9), at(4, 9)], ['đến sau bữa trưa', at(2, 13, 30), at(3, 13, 30)], ['đến sau giờ ăn trưa', at(2, 13, 30), at(3, 13, 30)], ['đến sáng mai', at(3, 9), at(3, 9)],
  ['hai ngày', at(4, 12), at(4, 22, 30)], ['một tuần', at(9, 12), at(9, 22, 30)], ['tối nay', at(3, 0), at(3, 0)], ['đêm nay', at(3, 9), at(3, 9)], ['chiều nay', at(2, 18), at(2, 23, 30)], ['đến khi anh bảo', at(3, 0), at(3, 9)], ['đến khi anh về', at(3, 0), at(3, 9)], ['đến 12 giờ đêm', at(3, 0), at(3, 0)], ['đến cuối tuần', at(4, 9), at(4, 9)], ['vài phút', at(2, 12, 5), at(2, 22, 35)],
])('"Im lặng %s." too', (time, noon, late) => {
  for (const [from, until] of [[NOON, noon], [LATE, late]] as const) expect.soft([from, new Date(quietWish(`Im lặng ${time} nhé.`, from)?.until ?? 0).toString()]).toEqual([from, new Date(until).toString()])
})
it('a weekend to come begins on Saturday', () => {
  const thursday = new Date(2027, 0, 7, 12).getTime()
  expect(['Be quiet until the weekend.', 'Im lặng đến cuối tuần.', 'Be quiet until after the weekend.'].map((heard) => quietWish(heard, thursday)!.until)).toEqual([at(9, 9), at(9, 9), at(11, 9)])
})
it('says midnight by its name', () => {
  expect([NOON, LATE, at(2, 23, 30)].map((from) => [hushSaid(at(3, 0), from, 'en'), hushSaid(at(3, 0), from, 'vi')])).toEqual(Array(3).fill(['Quiet until midnight.', 'Im lặng tới nửa đêm.']))
})
// What no rule can place is the model's, and an hour where it sets none.
it.each(['Be quiet until the ferry lands.', 'Stay quiet till the cake is done.', 'Keep quiet for the baby.'])('"%s" is open', (heard) => { expect(quietWish(heard, NOON)).toMatchObject({ isOpen: true, until: at(2, 13), rest: '' }) })

describe('the quiet is over', () => {
  it.each(['You can talk again.', "I'm back.", 'I am back.', 'You may speak.', 'You can speak now.', 'Chief, you can talk.', "I'm back, how is Docs?", "Okay, I'm back from lunch.", 'Speak again.', 'The quiet is over.', 'No more quiet.', 'Stop being quiet.', 'Unmute yourself.', 'Anh về rồi.', 'Anh quay lại rồi.', 'Nói được rồi.', 'Nói lại được rồi.', 'Em nói được rồi đó.', 'Hết im lặng.'])('by "%s"', (heard) => { expect(endsQuiet(heard)).toBe(true) })
  it.each(['How is Docs?', "I'll be back at four.", 'Is the map back?', 'When can you talk again?', "I'm back at it, keep quiet.", 'Tell Docs that I am back.', 'Docs is back.', 'Can you speak again?', 'The client is back.', 'Be quiet for an hour.', 'Khi nào anh về?', 'Khách về rồi chưa?'])('and not by "%s"', (heard) => { expect(endsQuiet(heard)).toBe(false) })
})
it('until something that no rule can place is a wish only where that is all they say', () => { expect(['Let Shop do it, and be quiet until the song starts.', 'Be quiet until Docs is done, and tell Site to print.'].map((heard) => quietWish(heard, NOON))).toEqual([undefined, undefined]) })
// The hour was still to come today, and the day behind it was lost: Chief spoke up days too early (2027-01-02).
it('the day may stand behind the hour', () => {
  const wed = new Date(2027, 0, 6, 9).getTime()
  const until = (heard: string): string => new Date(quietWish(heard, wed)?.until ?? 0).toString()
  expect(['Im lặng tới 3 giờ chiều thứ hai.', 'Im lặng đến 3 giờ chiều thứ sáu nhé.', 'Im lặng tới 10 giờ sáng chủ nhật.', 'Im lặng tới 3 giờ chiều mai.', 'Im lặng tới 3 giờ thứ sáu.', 'Im lặng tới 3 giờ chiều.', 'Im lặng tới thứ sáu 3 giờ chiều.', 'Im lặng tới 3 giờ chiều nay.', 'Im lặng tới 8 giờ tối thứ bảy.', 'Im lặng tới ba giờ chiều thứ hai.', 'Be quiet until 3 on Friday.', 'Be quiet until three in the afternoon on Monday.', 'Im lặng tới 9 giờ sáng thứ hai tuần sau.', 'Im lặng tới 3 giờ chiều thứ 6.', 'Im lặng tới 3 giờ chiều ngày mốt.', 'Im lặng đến thứ 6.'].map(until))
    .toEqual([at(11, 15), at(8, 15), at(10, 10), at(7, 15), at(8, 15), at(6, 15), at(8, 15), at(6, 15), at(9, 20), at(11, 15), at(8, 15), at(11, 15), at(11, 9), at(8, 15), at(8, 15), at(8, 9)].map((one) => new Date(one).toString()))
})
it.each([['ten', 10], ['eleven', 11], ['twelve', 12], ['fifteen', 15], ['twenty', 20], ['12', 12]])('"Quiet for %s hours." is as long', (many, hours) => { expect(quietWish(`Quiet for ${many} hours.`, NOON)!.until).toBe(NOON + hours * 3_600_000) })
it.each([['fifteen', 15], ['twenty', 20], ['thirty', 30], ['forty', 40], ['forty five', 45]])('and "Be quiet for %s minutes."', (many, minutes) => { expect(quietWish(`Be quiet for ${many} minutes.`, NOON)!.until).toBe(NOON + minutes * 60_000) })
it.each([['mười hai tiếng', 720], ['mười lăm phút', 15], ['hai mươi phút', 20], ['ba mươi phút', 30]])('and "Im lặng %s."', (time, minutes) => { expect(quietWish(`Im lặng ${time}.`, NOON)!.until).toBe(NOON + minutes * 60_000) })

// Kept as a rule it stood on behind "You can talk again.", and with a length it was not understood (2027-01-02).
describe('a wish for no news is one for quiet', () => {
  it.each<[string, number]>([
    ['No news until three.', at(2, 15)], ['Please, no news until after lunch.', at(2, 13, 30)], ['No news for two hours, please.', at(2, 14)], ['No updates for twelve hours.', at(3, 0)], ['No updates until midnight.', at(3, 0)], ['No more updates today.', at(3, 0)], ['Chief, no updates until Monday.', at(4, 9)], ['Nothing new until three, please.', at(2, 15)],
    ['No more updates.', at(2, 13)], ['No news for now.', at(2, 13)], ['No updates, please.', at(2, 13)], ["I don't want any updates until noon tomorrow.", at(3, 12)], ['Đừng báo tin gì đến 3 giờ chiều.', at(2, 15)], ['Không cập nhật gì nữa nhé.', at(2, 13)], ['Đừng báo tin trong hai tiếng.', at(2, 14)],
  ])('"%s"', (heard, until) => { const wish = quietWish(heard, NOON); expect([wish && new Date(wish.until).toString(), wish?.rest, wish?.isNews]).toEqual([new Date(until).toString(), '', true]) })
  it.each(['No updates to the page until noon.', 'No deploys until noon.', 'Tell Docs no updates until Monday.', 'No news yet.', 'No news from Docs.', 'No news today?', 'Nothing new.', 'No news since noon.', 'No updates because the client is late.', 'No updates for the meeting.', 'No news is good news.', 'There is no news until Monday.', 'Đừng cập nhật trang đến trưa.', 'Không có tin gì.'])('and not "%s"', (heard) => { expect(quietWish(heard, NOON)).toBeUndefined() })
  it('nor what answers a question about news', () => {
    expect([['No updates until Monday.', 'Should I send the clients the updates?'], ['No news.', 'What should stand on the page?']].map(([heard, before]) => quietWish(heard!, NOON, before))).toEqual([undefined, undefined])
    expect(quietWish('No news until three.', NOON, 'Should I print the map?')).toBeDefined()
  })
})
