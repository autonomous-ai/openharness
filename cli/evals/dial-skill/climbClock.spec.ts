import { describe, expect, it } from 'vitest'
import { inWindow, nextDayStart, nextWindowStart, resumeAfterLimit, windowEnd } from './lib/climbClock.js'

const at = (iso: string): Date => new Date(iso)

// 2026-12-07 is a Monday. Vietnam time is UTC+7.
describe('the night window', () => {
  it('opens at 18:00 Vietnam time on a weekday', () => {
    expect(inWindow(at('2026-12-07T10:59:00Z'), 'night')).toBe(false)
    expect(inWindow(at('2026-12-07T11:00:00Z'), 'night')).toBe(true)
  })

  it('closes at 07:00 Vietnam time on a weekday morning', () => {
    expect(inWindow(at('2026-12-07T23:59:00Z'), 'night')).toBe(true)
    expect(inWindow(at('2026-12-08T00:00:00Z'), 'night')).toBe(false)
    expect(nextWindowStart(at('2026-12-08T00:00:00Z'), 'night')).toEqual(at('2026-12-08T11:00:00Z'))
  })

  it('runs from Friday evening to Monday 07:00', () => {
    expect(inWindow(at('2026-12-11T11:00:00Z'), 'night')).toBe(true)
    expect(inWindow(at('2026-12-12T05:00:00Z'), 'night')).toBe(true)
    expect(inWindow(at('2026-12-13T19:00:00Z'), 'night')).toBe(true)
    expect(inWindow(at('2026-12-14T00:00:00Z'), 'night')).toBe(false)
  })

  it('gives back a time inside the window as its start', () => {
    expect(nextWindowStart(at('2026-12-07T12:00:00Z'), 'night')).toEqual(at('2026-12-07T12:00:00Z'))
  })

  it('ends at the next weekday 07:00 Vietnam time, so a weekend night runs on to Monday', () => {
    // Monday 20:00 and Tuesday 02:00 end at Tuesday 07:00.
    expect(windowEnd(at('2026-12-07T13:00:00Z'), 'night')).toEqual(at('2026-12-08T00:00:00Z'))
    expect(windowEnd(at('2026-12-07T19:00:00Z'), 'night')).toEqual(at('2026-12-08T00:00:00Z'))
    // Friday 20:00, Saturday 06:59 and Sunday 10:00 end at Monday 07:00.
    expect(windowEnd(at('2026-12-11T13:00:00Z'), 'night')).toEqual(at('2026-12-14T00:00:00Z'))
    expect(windowEnd(at('2026-12-11T23:59:00Z'), 'night')).toEqual(at('2026-12-14T00:00:00Z'))
    expect(windowEnd(at('2026-12-13T03:00:00Z'), 'night')).toEqual(at('2026-12-14T00:00:00Z'))
  })
})

describe('the window any', () => {
  it('is open at every hour, a weekday at 10:00 Vietnam time included', () => {
    expect(inWindow(at('2026-12-07T03:00:00Z'), 'any')).toBe(true)
    expect(nextWindowStart(at('2026-12-07T03:00:00Z'), 'any')).toEqual(at('2026-12-07T03:00:00Z'))
  })

  it('never ends', () => {
    expect(windowEnd(at('2026-12-07T23:59:00Z'), 'any')).toBeNull()
  })
})

describe('days', () => {
  it('starts the next day at the first 07:00 Vietnam time strictly after', () => {
    expect(nextDayStart(at('2026-12-07T10:00:00Z'))).toEqual(at('2026-12-08T00:00:00Z'))
    expect(nextDayStart(at('2026-12-08T00:00:00Z'))).toEqual(at('2026-12-09T00:00:00Z'))
  })
})

describe('resumeAfterLimit', () => {
  it('resumes the given hours after a limit, whatever the window', () => {
    expect(resumeAfterLimit(at('2026-12-07T03:00:00Z'), 1)).toEqual(at('2026-12-07T04:00:00Z'))
    expect(resumeAfterLimit(at('2026-12-07T13:00:00Z'), 2.5)).toEqual(at('2026-12-07T15:30:00Z'))
  })
})
