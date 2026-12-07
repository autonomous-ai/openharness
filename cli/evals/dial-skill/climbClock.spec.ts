import { describe, expect, it } from 'vitest'
import { climbDay, inWindow, nextDayStart, nextWindowStart, resumeAfterLimit, windowEnd } from './lib/climbClock.js'

const at = (iso: string): Date => new Date(iso)

// 2026-12-07 is a Monday. Vietnam time is UTC+7.
describe('the night window', () => {
  it('opens at 18:00 Vietnam time on a weekday', () => {
    expect(inWindow(at('2026-12-07T10:59:00Z'))).toBe(false)
    expect(inWindow(at('2026-12-07T11:00:00Z'))).toBe(true)
  })

  it('closes at 07:00 Vietnam time on a weekday morning', () => {
    expect(windowEnd(at('2026-12-07T11:00:00Z'))).toEqual(at('2026-12-08T00:00:00Z'))
    expect(inWindow(at('2026-12-07T23:59:00Z'))).toBe(true)
    expect(inWindow(at('2026-12-08T00:00:00Z'))).toBe(false)
    expect(nextWindowStart(at('2026-12-08T00:00:00Z'))).toEqual(at('2026-12-08T11:00:00Z'))
  })

  it('runs from Friday evening to Monday 07:00', () => {
    expect(inWindow(at('2026-12-11T11:00:00Z'))).toBe(true)
    expect(windowEnd(at('2026-12-11T11:00:00Z'))).toEqual(at('2026-12-14T00:00:00Z'))
    expect(inWindow(at('2026-12-12T05:00:00Z'))).toBe(true)
    expect(inWindow(at('2026-12-13T19:00:00Z'))).toBe(true)
  })

  it('gives back a time outside the window as its end and a time inside as its start', () => {
    expect(windowEnd(at('2026-12-07T05:00:00Z'))).toEqual(at('2026-12-07T05:00:00Z'))
    expect(nextWindowStart(at('2026-12-07T12:00:00Z'))).toEqual(at('2026-12-07T12:00:00Z'))
  })
})

describe('climb days', () => {
  it('a day runs 07:00 to 07:00 Vietnam time, so a night is one day', () => {
    expect(climbDay(at('2026-12-07T11:00:00Z'))).toBe('2026-12-07')
    expect(climbDay(at('2026-12-07T17:30:00Z'))).toBe('2026-12-07')
    expect(climbDay(at('2026-12-07T23:59:00Z'))).toBe('2026-12-07')
    expect(climbDay(at('2026-12-08T00:00:00Z'))).toBe('2026-12-08')
  })

  it('starts the next day at the first 07:00 Vietnam time strictly after', () => {
    expect(nextDayStart(at('2026-12-07T10:00:00Z'))).toEqual(at('2026-12-08T00:00:00Z'))
    expect(nextDayStart(at('2026-12-08T00:00:00Z'))).toEqual(at('2026-12-09T00:00:00Z'))
  })
})

describe('resumeAfterLimit', () => {
  it('resumes in the first window 12 hours after a limit', () => {
    expect(resumeAfterLimit(at('2026-12-07T13:00:00Z'))).toEqual(at('2026-12-08T11:00:00Z'))
    expect(resumeAfterLimit(at('2026-12-08T22:00:00Z'))).toEqual(at('2026-12-09T11:00:00Z'))
    expect(resumeAfterLimit(at('2026-12-11T13:00:00Z'))).toEqual(at('2026-12-12T01:00:00Z'))
  })
})
