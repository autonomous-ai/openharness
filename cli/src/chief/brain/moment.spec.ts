import { beforeEach, describe, expect, it } from 'vitest'
import { chance, FIRST, fitted, needs, openMoment, SIGNS, type Moment, type Signs, type Time } from './moment.js'

const START = Date.parse('2026-12-31T09:00:00.000Z'), SECOND = 1_000, MINUTE = 60 * SECOND
const NONE = Object.fromEntries(SIGNS.map((sign) => [sign, 0])) as Signs

describe('whether now is a moment for a word of Chief', () => {
  let at: number, moment: Moment
  beforeEach(() => { at = START; moment = openMoment(() => at) })
  const later = (ms: number): void => { at += ms }
  /** A line of the desk every five seconds, as while they go on. */
  const works = (ms: number, { keys = 0, mouse = 0 }: { keys?: number; mouse?: number }, each: () => void = () => {}): void => {
    for (const end = at + ms; at < end;) { later(5 * SECOND); moment.hands({ touched: at, worked: at, keys, mouse }); each() }
  }
  const isOne = (since = at, didAt = 0): boolean => moment.next(since, didAt).at <= at

  it('is none while they type, and says so', () => {
    works(MINUTE, { keys: 5 })
    works(9 * MINUTE, { keys: 5 }, () => {
      const { at: when, why } = moment.next(START, 0)
      expect(when - at).toBeGreaterThanOrEqual(5 * SECOND)
      expect(why).toBe('they are typing: it waits for a break')
    })
  })

  it('is one within twenty seconds of their stopping, sooner where they had hardly typed, and later after ten minutes without a pause', () => {
    works(MINUTE, { keys: 5 })
    later(20 * SECOND)
    expect(isOne()).toBe(true)
    moment = openMoment(() => at)
    moment.hands({ touched: at, worked: at, keys: 1, mouse: 0 })
    expect(moment.next(at, 0).at - at).toBeLessThanOrEqual(15 * SECOND)
    works(10 * MINUTE, { keys: 5 })
    later(30 * SECOND)
    expect(isOne()).toBe(false)
    later(MINUTE + 10 * SECOND)
    expect(isOne()).toBe(true)
  })

  it('is one right after a prompt went, unless they type on', () => {
    works(MINUTE, { keys: 5 })
    moment.sent(at)
    later(5 * SECOND)
    expect(isOne(at, at - 5 * SECOND)).toBe(true)
    moment.hands({ touched: at, worked: at, keys: 5, mouse: 0 })
    later(5 * SECOND)
    expect(isOne()).toBe(false)
  })

  it('is one as they come back, five seconds after the last key', () => {
    works(MINUTE, { keys: 5 })
    later(3 * MINUTE + SECOND)
    moment.hands({ touched: at, worked: at, keys: 1, mouse: 0 })
    expect(moment.numbers(0)[SIGNS.indexOf('back')]).toBe(1)
    expect(moment.next(at, 0).at - at).toBeLessThanOrEqual(5 * SECOND)
  })

  it('is none while people talk near it, however long it waits, and one half a minute after', () => {
    moment.voices(true)
    for (const waited of [0, MINUTE, 2 * 60 * MINUTE]) expect(moment.next(at - waited, 0).at).toBeGreaterThan(at)
    expect(moment.next(at, 0).why).toBe('people talk near the Pro: it waits until they are through')
    later(MINUTE)
    moment.voices(false)
    later(30 * SECOND)
    expect(isOne()).toBe(true)
  })

  it('has to be a better one after they wanted none, until they take one up', () => {
    const pause = (): boolean => { works(MINUTE, { keys: 5 }); later(20 * SECOND); return isOne() }
    expect(pause()).toBe(true)
    for (let i = 0; i < 2; i++) { moment.spoke(at); moment.ended(false) }
    later(10 * MINUTE)
    expect(pause()).toBe(false)
    moment.spoke(at)
    moment.ended(true)
    later(10 * MINUTE)
    expect(pause()).toBe(true)
  })

  it('is any five seconds without a key once it waited for two hours, and never less', () => {
    works(10 * MINUTE, { keys: 5 })
    const since = at - 2 * 60 * MINUTE
    expect(moment.next(since, 0).at - at).toBe(5 * SECOND)
    later(4 * SECOND)
    expect(isOne(since)).toBe(false)
    later(SECOND)
    expect(isOne(since)).toBe(true)
    // What Chief saw them do counts as a key does.
    expect(isOne(since, at - 2 * SECOND)).toBe(false)
  })

  it('counts a time that ended with neither as nothing, and one that was never ended as none', () => {
    moment.spoke(at)
    moment.ended()
    expect(moment.numbers(0)[SIGNS.indexOf('refused')]).toBe(0)
    moment.spoke(at)
    moment.spoke(at)
    expect(moment.numbers(0)[SIGNS.indexOf('refused')]).toBe(1)
  })

  it('takes numbers from before a sign was there as 0 for it', () => {
    const its = (numbers: number[]): string => { const one = openMoment(() => at); for (let i = 0; i < 3; i++) { one.spoke(at, numbers); one.ended(true) } return one.told(at, 0) }
    expect(its([0.5, 0.2])).toBe(its([0.5, 0.2, 0, 0, 0, 0, 0]))
    expect(its([0.5, 0.2])).not.toContain('NaN')
  })
})

describe('what is learnt from the times that Chief spoke up', () => {
  const typing: Signs = { ...NONE, keys: 0.4, pause: 0.6 }, back: Signs = { ...NONE, back: 1, pause: 0.3 }
  const times = (signs: Signs, took: boolean): Time[] => Array.from({ length: 10 }, () => ({ signs, took }))

  it('is nothing before the first', () => { expect(fitted([])).toEqual(FIRST) })

  it('moves the kind of moment it was more than another', () => {
    const fell = fitted(times(typing, false)), rose = fitted(times(typing, true)), by = (signs: Signs, its: typeof FIRST): number => chance(signs, its) - chance(signs, FIRST)
    expect(by(typing, fell)).toBeLessThan(by(back, fell))
    expect(by(typing, fell)).toBeLessThan(0)
    expect(by(typing, rose)).toBeGreaterThan(0)
  })

  it('does not depend on their order', () => {
    const all = [...times(typing, false), ...times(back, true)], one = fitted(all), other = fitted([...all].reverse())
    for (const sign of ['base', ...SIGNS] as const) expect(other[sign]).toBeCloseTo(one[sign], 9)
  })

  it('needs less the longer it waits, and nothing after two hours', () => {
    expect([needs(0), needs(60 * MINUTE), needs(120 * MINUTE), needs(300 * MINUTE)]).toEqual([0.65, 0.1625, 0, 0])
  })
})
