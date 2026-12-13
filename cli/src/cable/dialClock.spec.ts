import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { clockFrame, hour24, localOffsetMin } from './dialClock.js'

describe('the clock frame', () => {
  it('carries whole UTC seconds, the offset and the hour cycle', () => {
    expect(clockFrame(1796812920_123, 420, true)).toEqual({ t: 'clock', epochS: 1796812920, offsetMin: 420, h24: true })
  })

  it('names the offset in minutes east of UTC', () => {
    const tz = process.env.TZ
    onTestFinished(() => { process.env.TZ = tz })
    process.env.TZ = 'Asia/Ho_Chi_Minh'
    expect(localOffsetMin(1796812920_123)).toBe(420)
    process.env.TZ = 'America/New_York'
    expect(localOffsetMin(Date.UTC(2026, 11, 9))).toBe(-300)
    expect(localOffsetMin(Date.UTC(2026, 6, 9))).toBe(-240)
  })

  it('names UTC as 0, never -0, which a test of the frame tells apart', () => {
    const tz = process.env.TZ
    onTestFinished(() => { process.env.TZ = tz })
    process.env.TZ = 'UTC'
    expect(Object.is(localOffsetMin(1796812920_123), 0)).toBe(true)
  })

  it('reads 24-hour from the hour cycle', () => {
    const cycle = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    onTestFinished(() => { cycle.mockRestore() })
    for (const [hourCycle, h24] of [['h23', true], ['h24', true], ['h12', false], ['h11', false]] as const) {
      cycle.mockReturnValueOnce({ hourCycle } as Intl.ResolvedDateTimeFormatOptions)
      expect(hour24()).toBe(h24)
    }
  })
})
