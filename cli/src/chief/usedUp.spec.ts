import { afterEach, describe, expect, it } from 'vitest'
import { AWAY, inPlaceOf, STANDBY } from './standby.js'
import { listenedOutSaid, usedUntil, usedUpSaid, usedUpTexts } from './usedUp.js'

const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 31, 10, 34), MIDNIGHT = Date.UTC(2027, 0, 1)
const zone = process.env.TZ
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })

describe('the day\'s allowance is used up', () => {
  it.each<[string, number, string | null | undefined, number | undefined]>([
    ['hours, in seconds', 429, '48360', NOW + 48_360_000], ['hours, as a date', 429, new Date(MIDNIGHT).toUTCString(), MIDNIGHT], ['ten minutes', 429, '600', NOW + 600_000], ['more than a day', 429, '9999999', NOW + DAY],
    ['a busy moment', 429, '2', undefined], ['nine minutes', 429, '540', undefined], ['no time', 429, null, undefined], ['an empty one', 429, ' ', undefined], ['no time at all', 429, 'later', undefined], ['another refusal', 503, '48360', undefined], ['a date that is past', 429, new Date(NOW - DAY).toUTCString(), undefined],
  ])('is told by a refusal with %s, or is not', (_what, status, after, until) => { expect(usedUntil(status, after, NOW)).toBe(until) })

  it.each([
    ['Asia/Ho_Chi_Minh', '7 in the morning', '7 giờ sáng'], ['Asia/Kolkata', '5:30 in the morning', '5 giờ 30 sáng'], ['America/New_York', '7 in the evening', '7 giờ tối'], ['America/Los_Angeles', '4 in the afternoon', '4 giờ chiều'],
    ['UTC', 'midnight', 'nửa đêm'], ['Pacific/Auckland', '1 in the afternoon', '1 giờ chiều'], ['Pacific/Fiji', 'noon', '12 giờ trưa'], ['Europe/Paris', '1 in the morning', '1 giờ sáng'],
  ])('in %s it is over at %s', (tz, en, vi) => {
    process.env.TZ = tz
    for (const off of [0, 60_000, -60_000]) {
      expect(usedUpSaid('en', { until: MIDNIGHT + off })).toBe(`[sorry] I've used up my limit for today. I can answer again at ${en}.`)
      expect(usedUpSaid('vi', { until: MIDNIGHT + off, isUnsent: true })).toBe(`[sorry] Chưa gửi được. [concerned] Hôm nay Chief dùng hết hạn mức rồi. Tới ${vi} mới trả lời tiếp được.`)
    }
    expect([listenedOutSaid('en', MIDNIGHT), listenedOutSaid('vi', MIDNIGHT)]).toEqual([`[sorry] I've used up my listening time for today. I can hear you again at ${en}.`, `[sorry] Hôm nay Chief dùng hết giờ nghe rồi. Tới ${vi} mới nghe tiếp được.`])
    expect(usedUpTexts('en', NOW)).toContain(usedUpSaid('en', { until: MIDNIGHT }))
  })

  it('whatever hour is told, what is said of it is kept as a sound', () => {
    for (const tongue of ['en', 'vi'] as const) for (const isUnsent of [false, true]) for (const until of [undefined, Math.ceil(Date.now() / DAY) * DAY, NOW + 3_600_000]) {
      const text = usedUpSaid(tongue, { until, isUnsent })
      expect(STANDBY[tongue]).toContain(text)
      expect(inPlaceOf(text)).toBe(AWAY[isUnsent ? 'unsentAway' : 'away'][tongue])
    }
    expect(inPlaceOf(AWAY.away.en)).toBeUndefined()
    for (const tongue of ['en', 'vi'] as const) for (const until of [undefined, Math.ceil(Date.now() / DAY) * DAY, NOW + 3_600_000]) expect(STANDBY[tongue]).toContain(listenedOutSaid(tongue, until))
  })
})
