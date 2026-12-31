import { beforeEach, describe, expect, it } from 'vitest'
import { chance, FIRST, fitted, needs, openMoment, SIGNS, type Moment, type Signs, type Time } from './moment.js'

const START = Date.parse('2026-12-31T09:00:00.000Z'), SECOND = 1_000, MINUTE = 60 * SECOND
const NONE = Object.fromEntries(SIGNS.map((sign) => [sign, 0])) as Signs

/** A desk whose keyboard is known, still for a minute. */
const known = (now: () => number): Moment => { const moment = openMoment(now), at = now() - MINUTE; moment.hands({ touched: at, worked: at, keys: 0, mouse: 0 }); return moment }

describe('whether now is a moment for a word of Chief', () => {
  let at: number, moment: Moment
  beforeEach(() => { at = START; moment = known(() => at) })
  const later = (ms: number): void => { at += ms }
  /** A line of the desk every five seconds, as while they go on. */
  const works = (ms: number, { keys = 0, mouse = 0 }: { keys?: number; mouse?: number }, each: () => void = () => {}): void => {
    for (const end = at + ms; at < end;) { later(5 * SECOND); moment.hands({ touched: at, worked: at, keys, mouse }); each() }
  }
  const isOne = (since = at, didAt = 0): boolean => moment.next([{ since, tries: 0 }], didAt).at <= at

  it('is none while they type, and says so', () => {
    works(MINUTE, { keys: 5 })
    works(9 * MINUTE, { keys: 5 }, () => {
      const { at: when, why } = moment.next([{ since: START, tries: 0 }], 0)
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
    expect(moment.next([{ since: at, tries: 0 }], 0).at - at).toBeLessThanOrEqual(15 * SECOND)
    works(10 * MINUTE, { keys: 5 })
    later(30 * SECOND)
    expect(isOne()).toBe(false)
    later(MINUTE + 10 * SECOND)
    expect(isOne()).toBe(true)
  })

  it('is one at the very time that it was asked for, though the clock went on since', () => {
    let looked = 0
    moment = known(() => at + looked++)
    const asked = at + looked
    looked += 5
    expect(moment.next([{ since: at, tries: 0 }], 0, asked).at).toBe(asked)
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
    expect(moment.next([{ since: at, tries: 0 }], 0).at - at).toBeLessThanOrEqual(5 * SECOND)
  })

  it('is none while people talk near it, as they come back too, but after an hour and more, and one half a minute after', () => {
    moment.voices(true)
    for (const waited of [0, MINUTE, 60 * MINUTE]) expect(isOne(at - waited)).toBe(false)
    moment.back()
    expect(isOne()).toBe(false)
    expect(isOne(at - 90 * MINUTE)).toBe(true)
    expect(moment.next([{ since: at, tries: 0 }], 0).why).toBe('people talk near the Pro: it waits until they are through')
    later(MINUTE)
    moment.voices(false)
    later(30 * SECOND)
    expect(isOne()).toBe(true)
  })

  it('is one without a sign of them after two minutes where the keyboard is not known, and at once with one', () => {
    const from = at, first = (didAt = 0): number => { at = from; while (!isOne(from, didAt)) later(SECOND); return (at - from) / SECOND }
    moment = openMoment(() => at)
    expect(first()).toBeGreaterThan(100)
    expect(first()).toBeLessThan(140)
    // A prompt, and their coming back by a touch of a Pro.
    moment.sent(from)
    expect(first(from)).toBe(2)
    moment = openMoment(() => at)
    at = from
    moment.back()
    expect(first(from)).toBe(2)
    // Nobody answered: not again after ten minutes, but as they send a prompt.
    moment.spoke(from)
    moment.ended('silence')
    at = from + 10 * MINUTE
    expect(moment.next([{ since: from, tries: 1 }], 0).at).toBeGreaterThan(at)
    moment.sent(at)
    later(2 * SECOND)
    expect(moment.next([{ since: from, tries: 1 }], at - 2 * SECOND).at).toBe(at)
  })

  it('is one at any pause where it is never silent, once they have worked there for a while, and not for a talk of their own', () => {
    const still = (): boolean => { later(30 * SECOND); return isOne() }
    moment.voices(true)
    // They talk, and click now and then.
    for (let i = 0; i < 30; i++) { later(MINUTE); moment.hands({ touched: at, worked: at, keys: 0, mouse: 1 }) }
    expect(still()).toBe(false)
    works(60 * MINUTE, { keys: 3, mouse: 1 })
    later(2 * MINUTE)
    expect(still()).toBe(true)
    // Silent for as long, a voice says something again.
    moment.voices(false)
    works(90 * MINUTE, { keys: 3, mouse: 1 })
    later(2 * MINUTE)
    moment.voices(true)
    expect(still()).toBe(false)
  })

  it('has to be a better one after they wanted none, until they take one up', () => {
    const pause = (): boolean => { works(MINUTE, { keys: 5 }); later(20 * SECOND); return isOne() }
    expect(pause()).toBe(true)
    for (let i = 0; i < 2; i++) { moment.spoke(at); moment.ended('no') }
    later(10 * MINUTE)
    expect(pause()).toBe(false)
    moment.spoke(at)
    moment.ended('took')
    later(10 * MINUTE)
    expect(pause()).toBe(true)
  })

  it('is one though the clock was set back since they typed', () => {
    moment.hands({ touched: at, worked: at, keys: 5, mouse: 0 })
    later(-60 * MINUTE)
    expect(isOne()).toBe(true)
    moment.hands({ touched: at, worked: at, keys: 1, mouse: 0 })
    later(4 * SECOND)
    expect(isOne()).toBe(false)
  })

  it('is any five seconds without a key once it waited for two hours, and never less', () => {
    works(10 * MINUTE, { keys: 5 })
    const since = at - 2 * 60 * MINUTE
    expect(moment.next([{ since, tries: 0 }], 0).at - at).toBe(5 * SECOND)
    later(4 * SECOND)
    expect(isOne(since)).toBe(false)
    later(SECOND)
    expect(isOne(since)).toBe(true)
    // Nor within two of a prompt, or a touch of a Pro.
    expect([isOne(since, at - SECOND), isOne(since, at - 2 * SECOND)]).toEqual([false, true])
  })

  it('counts a time that ended with neither as nothing, one that was never ended as a silence, and a silence as half a no', () => {
    moment.spoke(at)
    moment.ended()
    expect(moment.numbers(0)[SIGNS.indexOf('refused')]).toBe(0)
    moment.spoke(at)
    moment.spoke(at)
    expect(moment.numbers(0)[SIGNS.indexOf('refused')]).toBe(0.5)
    moment.ended('no')
    expect(moment.numbers(0)[SIGNS.indexOf('refused')]).toBe(1.5)
  })

  it('takes numbers from before a sign was there as 0 for it', () => {
    const its = (numbers: number[]): string => { const one = openMoment(() => at); for (let i = 0; i < 3; i++) { one.spoke(at, numbers); one.ended('took') } return one.told([{ since: at, tries: 0 }], 0) }
    expect(its([0.5, 0.2])).toBe(its([0.5, 0.2, 0, 0, 0, 0, 0]))
    expect(its([0.5, 0.2])).not.toContain('NaN')
  })
})

describe('what is learnt from the times that Chief spoke up', () => {
  const typing: Signs = { ...NONE, keys: 0.4, pause: 0.6 }, back: Signs = { ...NONE, back: 1, pause: 0.3 }
  const times = (signs: Signs, took: boolean): Time[] => Array.from({ length: 10 }, () => ({ signs, took, share: 1 }))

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
    const after = (minutes: number, tries = 0): number => needs([{ since: START, tries }], START + minutes * MINUTE)
    expect([after(0), after(60), after(120), after(300)]).toEqual([0.65, 0.1625, 0, 0])
    // Twice as slowly for each time that it was brought for nothing, and of several the most pressing decides.
    expect([after(120, 1), after(240, 1), after(240, 2)]).toEqual([0.1625, 0, 0.1625])
    expect(needs([{ since: START, tries: 1 }, { since: START, tries: 0 }], START + 60 * MINUTE)).toBe(0.1625)
  })

  // The desk is still for a minute, and fifteen minutes lie between two tries.
  it.each([
    ['one silence', ['silence'], 0, 0], ['two silences', ['silence', 'silence'], 13, 16], ['one no', ['no'], 16, 23], ['two', ['no', 'no'], 38, 51], ['five yeses, then a no', ['took', 'took', 'took', 'took', 'took', 'no'], 10, 14],
  ] as const)('after %s the same is said again after %3$d minutes, and a new one after %4$d', (_, hows, again, anew) => {
    let at = START
    const moment = known(() => at)
    let tries = 0
    for (const [i, how] of hows.entries()) { if (i) at += 15 * MINUTE; moment.spoke(at, moment.numbers(at - MINUTE)); moment.ended(how); tries = how === 'took' ? 0 : tries + 1 }
    const from = at, first = (things: () => Array<{ since: number; tries: number }>): number => { for (let n = 0; n < 120; n++) { at = from + n * MINUTE; if (moment.next(things(), at - MINUTE).at <= at) return n } return NaN }
    expect([first(() => [{ since: from, tries }]), first(() => [{ since: at, tries: 0 }])]).toEqual([again, anew])
  })
})
