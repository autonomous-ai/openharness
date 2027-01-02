import { describe, expect, it } from 'vitest'
import { warningSaid } from './talk/warning.js'
import { behindSaid, glanceSaid } from './speech.js'
import { atSaid, clockSaid, dateSaid, laterAt, ruleEnd, timeIn, wasSaid, whenSaid } from './when.js'

/** Tuesday, 29 December 2026, 11:40. */
const NOW = new Date(2026, 11, 29, 11, 40).getTime()
const day = (n: number, hour: number, minute = 0): number => new Date(2026, 11, 29 + n, hour, minute).getTime()
const hours = (n: number): number => NOW + n * 3_600_000

describe('a time in their words', () => {
  it.each([
    ['tomorrow at nine', day(1, 9)], ['tomorrow', day(1, 9)], ['tomorrow afternoon', day(1, 15)], ['tomorrow at 9:30', day(1, 9, 30)], ['tomorrow at three', day(1, 15)], ['tomorrow evening at eight', day(1, 20)], ['tonight', day(0, 20)], ['tonight at nine', day(0, 21)], ['this afternoon', day(0, 15)],
    ['in an hour', hours(1)], ['in two hours', hours(2)], ['in half an hour', hours(0.5)], ['in 20 minutes', hours(1 / 3)], ['after lunch', day(0, 13, 30)], ['after work', day(0, 18)], ['at three', day(0, 15)], ['at 3 pm', day(0, 15)], ['at nine', day(0, 21)], ['at 11am', day(1, 11)],
    ['on Friday', day(3, 9)], ['Monday morning', day(6, 9)], ['next week', day(6, 9)], ['the day after tomorrow', day(2, 9)], ['2026-12-30T09:00', day(1, 9)], ['2026-12-31', day(2, 9)],
    ['mai 9 giờ', day(1, 9)], ['9 giờ sáng mai', day(1, 9)], ['mai', day(1, 9)], ['tối nay', day(0, 20)], ['tối nay lúc 9 giờ', day(0, 21)], ['lát nữa', hours(1)], ['một tiếng nữa', hours(1)], ['sau một tiếng', hours(1)], ['sau hai mươi phút', hours(1 / 3)], ['sau nửa tiếng', hours(0.5)], ['30 phút nữa', hours(0.5)], ['chiều nay', day(0, 15)], ['3 giờ chiều', day(0, 15)], ['sau khi ăn trưa', day(0, 13, 30)], ['thứ hai', day(6, 9)], ['tuần sau', day(6, 9)],
    // Numbers past twelve come as words, and halves and quarters with them.
    ['in twenty minutes', hours(1 / 3)], ['in fifteen minutes', hours(0.25)], ['in thirty minutes', hours(0.5)], ['in forty five minutes', hours(0.75)], ['in forty-five minutes', hours(0.75)], ['in an hour and a half', hours(1.5)], ['in one and a half hours', hours(1.5)], ['in a couple of hours', hours(2)], ['in a quarter of an hour', hours(0.25)],
    ['at half past five', day(0, 17, 30)], ['at quarter to six', day(0, 17, 45)], ['at ten past six', day(0, 18, 10)], ['at twenty past six', day(0, 18, 20)], ['tomorrow at ten minutes to nine', day(1, 8, 50)], ['tomorrow at five past nine', day(1, 9, 5)], ['at ten to six', day(0, 17, 50)], ['remind me tomorrow, ten past nine', day(1, 9, 10)], ['remind me tonight, ten past nine', day(0, 21, 10)], ['remind me ten past six', day(0, 18, 10)], ['remind me tomorrow, ten to nine', day(1, 8, 50)], ['ten past six', day(0, 18, 10)], ['on monday, twenty past three', day(6, 15, 20)], ['tomorrow at half past nine', day(1, 9, 30)], ['tomorrow at nine thirty', day(1, 9, 30)], ['in half a minute', NOW + 30_000], ['in 30 seconds', NOW + 30_000], ['in one minute', NOW + 60_000],
    ['mười lăm phút nữa', hours(0.25)], ['hai mươi phút nữa', hours(1 / 3)], ['hai mươi lăm phút nữa', hours(25 / 60)], ['một tiếng rưỡi nữa', hours(1.5)], ['mai 9 giờ rưỡi', day(1, 9, 30)], ['mai mười giờ', day(1, 10)],
    // A transcriber writes the minutes under ten as "zero five", "oh five" or "o five", and an agent "p.m.".
    ['at six zero five pm', day(0, 18, 5)], ['at six oh five PM', day(0, 18, 5)], ['tomorrow at nine o five', day(1, 9, 5)], ['at eight zero seven p.m.', day(0, 20, 7)], ['8:40 p.m. today', day(0, 20, 40)], ['9:30 a.m. tomorrow', day(1, 9, 30)], ['sáu giờ không năm chiều nay', day(0, 18, 5)], ['lúc 6 giờ 5 chiều', day(0, 18, 5)], ['lúc 6 giờ 5', day(0, 18, 5)], ['remind me about a page at six', day(0, 18)], ['ask me about one of them at six', day(0, 18)], ['at about one', day(0, 13)], ['sau 5 giờ chiều', day(0, 17)], ['hai giờ sau', hours(2)], ['mai chín giờ năm', day(1, 9, 5)], ['mai chín giờ mười', day(1, 9, 10)],
  ])('"%s"', (words, time) => { expect(new Date(timeIn(words, NOW)!).toString()).toBe(new Date(time).toString()) })
  // Weeks and months away, which had been "in an hour".
  it.each([
    ['next month', [2027, 0, 1]], ['next year', [2027, 0, 1]], ['not this month', [2027, 0, 1]], ['in the new year', [2027, 0, 2]], ['next quarter', [2027, 0, 1]], ['in March', [2027, 2, 1]], ['not before May', [2027, 4, 1]], ['in December', [2026, 11, 31]],
    ['on the 5th', [2027, 0, 5]], ['on the fifteenth', [2027, 0, 15]], ['January 5th', [2027, 0, 5]], ['the 3rd of February', [2027, 1, 3]], ['at the end of the month', [2026, 11, 31]], ['next weekend', [2027, 0, 9]], ['at the weekend', [2027, 0, 2]],
    ['in a month', [2027, 0, 29]], ['in two months', [2027, 1, 28]], ['in a few weeks', [2027, 0, 19]], ['in a couple of weeks', [2027, 0, 12]], ['in half a year', [2027, 5, 29]], ['in a year', [2027, 11, 29]],
    ['tháng sau', [2027, 0, 1]], ['sang năm', [2027, 0, 1]], ['hai tháng nữa', [2027, 1, 28]], ['ngày 5', [2027, 0, 5]], ['cuối tháng', [2026, 11, 31]],
  ] as Array<[string, [number, number, number]]>)('"%s" is that day', (words, [year, month, date]) => { expect(new Date(timeIn(words, NOW)!).toString()).toBe(new Date(year, month, date, 9).toString()) })
  it('a day in another year is said with it, where it is far off', () => {
    expect([timeIn('in a year', NOW)!, timeIn('next month', NOW)!, timeIn('in March', NOW)!].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['on December 29, 2027', 'on Friday at 9', 'on March 1'])
  })
  it.each(['on the first page', 'the March prices', 'put the Christmas page first', 'the weekend page', 'at the second try', 'the next month view', 'the new year page', 'the end of the month report', 'I march on', 'yes', 'it may be late', 'open it', 'how is Site', 'the first one', 'at Site', 'one more', 'mở đi', 'bản hai'])('"%s" is none', (words) => { expect(timeIn(words, NOW)).toBeUndefined() })
  it('that is over already is the next one like it', () => {
    const night = new Date(2026, 11, 29, 22, 0).getTime()
    expect(timeIn('tonight', night)).toBe(night + 3_600_000)
    expect(timeIn('after lunch', night)).toBe(day(1, 13, 30))
    // Twelve at night is midnight, and "nine in the morning" is no nine in the evening, once that is over.
    expect(['tonight at 12', 'tonight at half past twelve', '12 giờ đêm', '1 giờ sáng', 'at 12:30 am', '9 giờ sáng'].map((words) => new Date(timeIn(words, night)!).toString())).toEqual([day(1, 0), day(1, 0, 30), day(1, 0), day(1, 1), day(1, 0, 30), day(1, 9)].map((time) => new Date(time).toString()))
    expect(timeIn('today at nine', night)).toBeUndefined()
    expect(['tomorrow night at one', 'tối mai lúc 1 giờ', 'at 4 this evening', '4 giờ tối'].map((words) => new Date(timeIn(words, NOW)!).toString())).toEqual([day(2, 1), day(2, 1), day(0, 16), day(0, 16)].map((time) => new Date(time).toString()))
    // What is counted, and how long an agent may take, is no time to come back.
    expect(['it is about 24 files', 'at 24 percent', 'do it within an hour', 'finish it within two days'].map((words) => timeIn(words, NOW))).toEqual([undefined, undefined, undefined, undefined])
    expect(['tomorrow night at 12', '11 giờ trưa mai', 'tonight at 12'].map((words) => timeIn(words, NOW))).toEqual([day(2, 0), day(1, 11), day(1, 0)])
    expect(timeIn('at nine', night)).toBe(day(1, 9))
  })
})

describe('they want it brought again', () => {
  it('when they say so, at their time or in a while', () => {
    for (const [words, time] of [['ask me again tomorrow at nine', day(1, 9)], ['remind me tonight', day(0, 20)], ['not now, ask me in an hour', hours(1)], ['ask me after lunch', day(0, 13, 30)], ['later', hours(2)], ["let's talk about it on Friday", day(3, 9)], ['hỏi lại mai 9 giờ', day(1, 9)], ['nhắc anh tối nay', day(0, 20)], ['lát nữa', hours(1)], ['để sau', hours(2)]] as const) expect(laterAt(words, NOW, 7_200_000), words).toBe(time)
  })
  it('and not when they say what the agent should do', () => {
    for (const words of ['wait until Monday', 'open it tomorrow', 'tonight', 'để thứ hai đi', 'yes', 'ask Docs about it', 'tell me again', 'only on Friday']) expect(laterAt(words, NOW, 7_200_000), words).toBeUndefined()
    // A time alone says when, once Chief has offered to wait.
    expect(laterAt('tomorrow at nine', NOW, 7_200_000, true)).toBe(day(1, 9))
    expect(laterAt('yes', NOW, 7_200_000, true)).toBeUndefined()
  })
  it('and hear when that is', () => {
    expect([day(1, 9), day(0, 20), hours(1), hours(1 / 3), day(3, 9), day(1, 9, 30), day(0, 15), day(20, 9)].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['tomorrow at 9', 'tonight at 8', 'in an hour', 'in 20 minutes', 'on Friday at 9', 'tomorrow at 9:30', 'today at 3', 'on January 18'])
    // Of 47 minutes an hour was said, and "tomorrow at 5" is of the afternoon.
    expect([hours(47 / 60), hours(54 / 60), hours(1.05), hours(1.4), day(1, 5), day(1, 0, 30)].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['in 47 minutes', 'in 54 minutes', 'in an hour', dateSaid(hours(1.4), NOW, 'en'), 'tomorrow at 5 am', 'tomorrow at 12:30 am'])
    expect([hours(47 / 60), hours(1), hours(1.4)].map((time) => whenSaid(time, NOW, 'vi'))).toEqual(['47 phút nữa', 'một tiếng nữa', dateSaid(hours(1.4), NOW, 'vi')])
    // The evening of a named day has its own word, and the clock beside it says it once.
    expect([day(4, 21), day(4, 9), day(4, 18, 30)].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['on Saturday night at 9', 'on Saturday at 9', 'on Saturday night at 6:30'])
    expect([day(4, 21), day(1, 21), day(0, 21), day(4, 9)].map((time) => clockSaid(time, NOW, 'en'))).toEqual(['Saturday at 9 pm', '9 pm tomorrow', '9 pm', 'Saturday at 9 am'])
    expect([day(-1, 21, 40), day(-1, 9, 40), day(-1, 2), day(-3, 21), day(-3, 9), day(0, 9)].map((time) => wasSaid(time, NOW, 'en'))).toEqual(['last night at 9:40', 'yesterday at 9:40', 'yesterday at 2 am', 'on Saturday night at 9', 'on Saturday at 9', 'today at 9'])
    expect(['4 pm', 'Friday at 9 am'].map((clock) => atSaid(clock, 'en'))).toEqual(['at 4 pm', 'on Friday at 9 am'])
    expect([hours(1 / 60), hours(1 / 40), hours(1 / 30)].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['in a minute', 'in 2 minutes', 'in 2 minutes'])
    expect([day(1, 9), day(0, 20), hours(1), day(6, 9)].map((time) => whenSaid(time, NOW, 'vi'))).toEqual(['9 giờ sáng mai', '8 giờ tối nay', 'một tiếng nữa', '9 giờ sáng thứ hai'])
  })
})

it.each(['Cut it from ten minutes to five.', 'Change the timer from 45 minutes to 20.', 'Give it 15 minutes to 8 people.', 'Move page two past three.', 'Ten to six people.', 'Remind me five to ten times.', 'Today two to three pages.'])('"%s" names no time', (words) => { expect(timeIn(words, NOW)).toBeUndefined() })

// A clock alone is heard as today's (2026-12-31).
describe('a time that is not of today is said with its day', () => {
  const iso = (time: number): string => new Date(time).toISOString()
  it('where a rule ends', () => {
    const until = (words: string): unknown => { const end = ruleEnd(words, NOW); return typeof end === 'object' && 'said' in end && end.said }
    expect([until('No deploys until tomorrow at 9 am'), until('No deploys until 5 pm')]).toEqual([{ en: '9 am tomorrow', vi: '9 giờ sáng mai' }, { en: '5 pm', vi: '5 giờ chiều' }])
    // The time stands in it, and they were asked how long (2027-01-02).
    expect(['Please, no news until after lunch.', 'No news until after dinner.', 'Đừng báo tin gì đến sau bữa trưa.', 'No news until after the meeting.'].map(until)).toEqual([{ en: '1:30 pm', vi: '1 giờ 30 trưa' }, { en: '8 pm', vi: '8 giờ tối' }, { en: '1:30 pm', vi: '1 giờ 30 trưa' }, false])
    // There the rule begins with it: it had ended as it should begin, or they were asked how long (2027-01-02).
    expect(['No deploys after lunch today.', 'No emails after dinner tonight.', 'Đừng deploy sau bữa trưa hôm nay.', 'No deploys after 6 pm today.', 'No deploys today after 18:30.', 'No deploys after noon today.', 'Đừng deploy sau 6 giờ tối nay.'].map(until)).toEqual(Array(7).fill({ en: 'midnight', vi: 'nửa đêm' }))
    expect(['No deploys tomorrow after lunch.', 'No deploys tomorrow after 6 pm.'].map(until)).toEqual(Array(2).fill({ en: 'tomorrow ends', vi: 'hết ngày mai' }))
    expect(['Never deploy after lunch.', 'From now on, no deploys after dinner.', 'Always run the tests after lunch.', 'Không deploy sau bữa trưa.', 'Never deploy after 6 pm.'].map((words) => ruleEnd(words, NOW))).toEqual(Array(5).fill(undefined))
  })
  it('when an agent finished, and since when none was read', () => {
    const glance = (at: number, tongue: 'en' | 'vi'): string => glanceSaid({ name: 'Shop', state: 'idle', at: iso(at), words: '' }, tongue, NOW), behind = (at: number, tongue: 'en' | 'vi'): string => behindSaid({ agents: 1, starting: false, since: iso(at) }, tongue, NOW)
    expect([glance(day(-1, 21, 40), 'en'), glance(day(-1, 21, 40), 'vi'), glance(day(0, 9, 5), 'en'), glance(day(0, 9, 5), 'vi')]).toEqual(['Shop finished last night at 9:40.', 'Shop xong lúc 9 giờ 40 tối qua.', 'Shop finished at 9:05.', 'Shop xong lúc 9:05.'])
    expect([behind(day(-1, 21, 40), 'en'), behind(day(-3, 9), 'en'), behind(day(-1, 21, 40), 'vi'), behind(day(0, 9, 5), 'en')]).toEqual(['I could not look at your agents since last night at 9:40.', 'I could not look at your agents since Saturday at 9.', 'Từ 9 giờ 40 tối qua đến giờ chưa xem được các agent.', 'I could not look at your agents since 9:05.'])
  })
  it('what an agent plans against their word, or did', () => {
    const warns = (warning: object, of: { due?: string; saw?: { at: string; text: string } }, tongue: 'en' | 'vi'): string => warningSaid({ t: iso(NOW), question: 'q', topic: 'menu', ...of, warning } as never, 'Shop', tongue, false, NOW)
    const plan = { plan: 'I will print the menu', against: 'Do not print it.' }, next = { due: iso(day(1, 9)) }
    expect([warns(plan, next, 'en'), warns(plan, next, 'vi'), warns(plan, { due: iso(day(0, 14, 30)) }, 'en')]).toEqual(['Shop says, “I will print the menu” at 9 am tomorrow. You said, “Do not print it.”', 'Shop báo: “I will print the menu” lúc 9 giờ sáng mai. Trước đó đã dặn: “Do not print it.”', 'Shop says, “I will print the menu” at 14:30. You said, “Do not print it.”'])
    const act = { plan: 'I will print the menu at 09:00.', against: 'Do not print the menu yet.', action: 'Shop will print the menu at 09:00.', instruction: 'You said not to print the menu yet.' }
    expect([warns(act, next, 'en'), warns(act, { due: iso(day(0, 9)) }, 'en')]).toEqual(['Shop will print the menu at 9 am tomorrow. You said not to print the menu yet.', 'Shop will print the menu at 09:00. You said not to print the menu yet.'])
    // What the act says beside its clock stays a sentence.
    const by = (action: string, tongue: 'en' | 'vi' = 'en', instruction = act.instruction): string => warns({ ...act, action, instruction }, next, tongue).split('. ')[0]!
    expect([by('Shop will print the menu by 09:00.'), by('Shop will print the menu before 09:00.'), by('Shop will print the menu at 09:00 tomorrow.'), by('Shop will print the menu tomorrow at 09:00.')])
      .toEqual(['Shop will print the menu by 9 am tomorrow', 'Shop will print the menu before 9 am tomorrow', 'Shop will print the menu at 09:00 tomorrow', 'Shop will print the menu tomorrow at 09:00'])
    expect(warns({ plan: 'I will print the menu at 09:00 tomorrow', against: 'Do not print it.' }, next, 'en')).toBe('Shop says, “I will print the menu at 09:00 tomorrow” You said, “Do not print it.”')
    const vi = { plan: 'Tôi sẽ in thực đơn trước 09:00.', against: 'Xem xong mới được in.' }, told = 'Trước đó đã dặn xem xong mới được in.'
    const said = (action: string): string => warns({ ...vi, action, instruction: told }, next, 'vi').split('. ')[0]!
    expect([said('Shop sẽ tự in thực đơn trước 09:00.'), said('Shop sẽ tự in thực đơn lúc 09:00.'), said('Shop sẽ tự in thực đơn lúc 09:00 sáng mai.')])
      .toEqual(['Shop sẽ tự in thực đơn trước 9 giờ sáng mai', 'Shop sẽ tự in thực đơn lúc 9 giờ sáng mai', 'Shop sẽ tự in thực đơn lúc 09 giờ 00 sáng mai'])
    const did = { did: 'I printed the menu at 21:40.', against: 'Do not print the menu yet.', action: 'Shop printed the menu at 21:40.', instruction: 'You said not to print the menu yet.' }
    expect(warns(did, { saw: { at: iso(day(-1, 21, 42)), text: 'message' } }, 'en')).toBe('Shop printed the menu last night at 9:40. You said not to print the menu yet. What should I tell Shop?')
    expect(warns({ ...did, did: 'I printed the menu yesterday at 21:40.', action: 'Shop printed the menu yesterday at 21:40.' }, { saw: { at: iso(day(-1, 21, 42)), text: 'message' } }, 'en')).toContain('the menu yesterday at 21:40.')
    expect(warns(did, { saw: { at: iso(day(0, 0, 10)), text: 'message' } }, 'en')).toContain('last night at 9:40.')
    expect(warns(did, { saw: { at: iso(day(0, 11)), text: 'message' } }, 'en')).toContain('at 21:40.')
  })
})
