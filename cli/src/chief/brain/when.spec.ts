import { describe, expect, it } from 'vitest'
import { laterAt, timeIn, whenSaid } from './when.js'

/** Tuesday, 29 December 2026, 11:40. */
const NOW = new Date(2026, 11, 29, 11, 40).getTime()
const day = (n: number, hour: number, minute = 0): number => new Date(2026, 11, 29 + n, hour, minute).getTime()
const hours = (n: number): number => NOW + n * 3_600_000

describe('a time in their words', () => {
  it.each([
    ['tomorrow at nine', day(1, 9)], ['tomorrow', day(1, 9)], ['tomorrow afternoon', day(1, 15)], ['tomorrow at 9:30', day(1, 9, 30)], ['tomorrow at three', day(1, 15)], ['tomorrow evening at eight', day(1, 20)], ['tonight', day(0, 20)], ['tonight at nine', day(0, 21)], ['this afternoon', day(0, 15)],
    ['in an hour', hours(1)], ['in two hours', hours(2)], ['in half an hour', hours(0.5)], ['in 20 minutes', hours(1 / 3)], ['after lunch', day(0, 13, 30)], ['after work', day(0, 18)], ['at three', day(0, 15)], ['at 3 pm', day(0, 15)], ['at nine', day(0, 21)], ['at 11am', day(1, 11)],
    ['on Friday', day(3, 9)], ['Monday morning', day(6, 9)], ['next week', day(6, 9)], ['the day after tomorrow', day(2, 9)], ['2026-12-30T09:00', day(1, 9)], ['2026-12-31', day(2, 9)],
    ['mai 9 giờ', day(1, 9)], ['9 giờ sáng mai', day(1, 9)], ['mai', day(1, 9)], ['tối nay', day(0, 20)], ['tối nay lúc 9 giờ', day(0, 21)], ['lát nữa', hours(1)], ['một tiếng nữa', hours(1)], ['30 phút nữa', hours(0.5)], ['chiều nay', day(0, 15)], ['3 giờ chiều', day(0, 15)], ['sau khi ăn trưa', day(0, 13, 30)], ['thứ hai', day(6, 9)], ['tuần sau', day(6, 9)],
    // Numbers past twelve come as words, and halves and quarters with them.
    ['in twenty minutes', hours(1 / 3)], ['in fifteen minutes', hours(0.25)], ['in thirty minutes', hours(0.5)], ['in forty five minutes', hours(0.75)], ['in forty-five minutes', hours(0.75)], ['in an hour and a half', hours(1.5)], ['in one and a half hours', hours(1.5)], ['in a couple of hours', hours(2)], ['in a quarter of an hour', hours(0.25)],
    ['at half past five', day(0, 17, 30)], ['at quarter to six', day(0, 17, 45)], ['tomorrow at half past nine', day(1, 9, 30)], ['tomorrow at nine thirty', day(1, 9, 30)], ['in half a minute', NOW + 30_000], ['in 30 seconds', NOW + 30_000], ['in one minute', NOW + 60_000],
    ['mười lăm phút nữa', hours(0.25)], ['hai mươi phút nữa', hours(1 / 3)], ['hai mươi lăm phút nữa', hours(25 / 60)], ['một tiếng rưỡi nữa', hours(1.5)], ['mai 9 giờ rưỡi', day(1, 9, 30)], ['mai mười giờ', day(1, 10)],
  ])('"%s"', (words, time) => { expect(new Date(timeIn(words, NOW)!).toString()).toBe(new Date(time).toString()) })
  it.each(['yes', 'open it', 'how is Site', 'the first one', 'at Site', 'one more', 'mở đi', 'bản hai'])('"%s" is none', (words) => { expect(timeIn(words, NOW)).toBeUndefined() })
  it('that is over already is the next one like it', () => {
    const night = new Date(2026, 11, 29, 22, 0).getTime()
    expect(timeIn('tonight', night)).toBe(night + 3_600_000)
    expect(timeIn('after lunch', night)).toBe(day(1, 13, 30))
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
    expect([hours(1 / 60), hours(1 / 40), hours(1 / 30)].map((time) => whenSaid(time, NOW, 'en'))).toEqual(['in a minute', 'in 2 minutes', 'in 2 minutes'])
    expect([day(1, 9), day(0, 20), hours(1), day(6, 9)].map((time) => whenSaid(time, NOW, 'vi'))).toEqual(['9 giờ sáng mai', '8 giờ tối nay', 'một tiếng nữa', '9 giờ sáng thứ hai'])
  })
})
