import { describe, expect, it } from 'vitest'
import { beginningOf, timesByItself } from './again.js'

const comesByItself = (text: string, times: readonly number[]): boolean => timesByItself(text, times).length > 0
const MINUTE = 60_000, HOUR = 60 * MINUTE
const LONG = 'Look at the open pull requests of the shop, say which of them is stuck and why, and ask whoever holds it what is missing.'

describe('how a text begins', () => {
  it.each([
    ['other numbers', 'Watch of 9:14: 3 of 40 steps are done and 1 failed. Look at those that failed.', 'Watch of 21:44: 38 of 41 steps are done and 12 failed. Look at those that failed.'],
    ['a date, a price, a share, a version and an id', 'Report of 2026-12-29T09:14:02Z for build v0.1.23: $1,204.50 spent, 12% left, last change 7ad40e2fe2.', 'Report of 2026-12-30T10:02:11Z for build v0.1.24: $98.00 spent, 3% left, last change 09bb12.'],
    ['more numbers in one place', 'These builds failed and wait for somebody to look: 12, 14, 19. Mend what you can.', 'These builds failed and wait for somebody to look: 21. Mend what you can.'],
    ['other words far behind', `${LONG} The last one was slow.`, `${LONG} Say it in the chat too.`],
    ['other breaks', LONG, LONG.replace('stuck and', 'stuck\n  and')],
  ])('is the same with %s', (_, one, other) => {
    expect(beginningOf(one)).not.toBe('')
    expect(beginningOf(one)).toBe(beginningOf(other))
  })

  it('is another where its first words are', () => {
    expect(beginningOf(LONG)).not.toBe(beginningOf(LONG.replace('shop', 'menu')))
  })

  it.each([['short words', 'go on with the next one, please'], ['numbers alone', Array.from({ length: 60 }, (_, i) => `10.0.0.${i}`).join(' ')], ['nothing', '']])('is nothing to go by for %s', (_, text) => {
    expect(beginningOf(text)).toBe('')
  })

  it.each([
    'Put them up today\n\nThat is my answer to "Put them up today, or wait for the two photos from the launch and do it on Monday?"',
    'Go on with the next page of the menu.\n\nWhat I said aloud to Chief: "tell Menu to go on with the next page"',
    'Say when the tea is done, aloud and only once.\n\nThat is Chief\'s idea, and I said yes to it: "Nobody hears when the tea is done. Shall I have Timer say it?"',
    'I said yes to this idea of Chief\'s: "Nobody hears when the tea is done. Shall I have Timer say it?"\nI said: "Yes, but only once."',
    'No, twenty pages of the menu, and not one more.\n\nThis puts right what I said just before: "Print twelve pages of the menu."',
    'Ask Menu how many pages there are now, and which of them nobody opens.\n\nThis is for you, Menu. I said it aloud to Chief.',
  ])('is nothing to go by for what Chief gave for them: "%s"', (text) => { expect(beginningOf(text)).toBe('') })

  it('is found at once in a text without an end', () => {
    const from = performance.now()
    beginningOf('x'.repeat(200_000))
    beginningOf('9'.repeat(200_000))
    expect(performance.now() - from).toBeLessThan(50)
  })
})

describe('what comes by itself', () => {
  it('is a long text three times in a day, however far apart, also all at one moment', () => {
    expect(comesByItself(LONG, [0, 13 * HOUR])).toBe(false)
    expect(comesByItself(LONG, [0, 13 * HOUR, 23 * HOUR])).toBe(true)
    expect(comesByItself(LONG, [23 * HOUR, 0, 14 * MINUTE])).toBe(true)
    expect(comesByItself(LONG, [5, 5, 5])).toBe(true)
    // Twice a day at the same hours, and its agent was busy for a minute.
    expect(comesByItself(LONG, [0, 6 * HOUR, 24 * HOUR + MINUTE])).toBe(true)
    // Three days on end are no day.
    expect(comesByItself(LONG, [0, 25 * HOUR, 55 * HOUR])).toBe(false)
  })

  it('is a shorter one only by the clock, also when it came more than once at one moment', () => {
    const short = 'Hourly: look at the open pull requests and say what is stuck'
    expect(comesByItself(short, [0, 20 * MINUTE, 67 * MINUTE, 80 * MINUTE])).toBe(false)
    expect(comesByItself(short, [0, 30 * MINUTE, 61 * MINUTE])).toBe(true)
    expect(comesByItself(short, [0, 30 * MINUTE, 60 * MINUTE, 60 * MINUTE + 2_000, 60 * MINUTE + 3_000])).toBe(true)
    expect(comesByItself(LONG, [0, 24 * HOUR, 48 * HOUR])).toBe(true)
  })
  it('is told by the times that make it so, and by no others', () => {
    const short = 'Hourly: look at the open pull requests and say what is stuck', MONTH = 30 * 24 * HOUR
    expect(timesByItself(LONG, [0, MONTH])).toEqual([])
    expect(timesByItself(LONG, [MONTH + 3 * HOUR, 0, MONTH, MONTH + HOUR, 2 * MONTH])).toEqual([MONTH, MONTH + HOUR, MONTH + 3 * HOUR])
    expect(timesByItself(short, [0, 9 * HOUR, 10 * HOUR, 11 * HOUR, 11 * HOUR + 2_000, 12 * HOUR])).toEqual([9 * HOUR, 10 * HOUR, 11 * HOUR, 11 * HOUR + 2_000, 12 * HOUR])
  })
})
