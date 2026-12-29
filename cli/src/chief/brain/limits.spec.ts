import { describe, expect, it } from 'vitest'
import type { ChiefAccount } from '../types.js'
import { asksLimits, limitsSaid } from './limits.js'

/** Tuesday, 29 December 2026, 14:00. */
const NOW = new Date(2026, 11, 29, 14, 0).getTime(), HOUR = 3_600_000
const iso = (at: number): string => new Date(at).toISOString()
const account = (name: string, machine: string, limits: Array<{ window: 'session' | 'week'; used: number; resetsIn: number }>, more: Partial<ChiefAccount> = {}): ChiefAccount => ({
  name, engine: 'Claude Code', machines: [machine], limits: limits.map(({ resetsIn, ...one }) => ({ ...one, resetsAt: iso(NOW + resetsIn * HOUR), at: iso(NOW - 60_000) })), ...more,
})

describe('they ask how much is left', () => {
  it.each([
    "how's the limit", "How are the limits? Will they last?", 'how are we on limits', 'how much usage is left', 'how many tokens do we have left', "what's our usage", 'are we going to run out', 'are we close to the limit', 'will we hit the limit today', 'are we at risk', 'do we have enough left for tonight', 'any risk of hitting the limit', 'how is the token limit looking',
    'còn bao nhiêu token', 'hết hạn mức chưa', 'hạn mức còn nhiều không', 'limit sao rồi', 'sắp hết token chưa',
  ])('"%s"', (words) => { expect(asksLimits(words)).toBe(true) })
  it.each([
    'how is Site', 'how is the beta', 'raise the upload limit to ten', 'the limit on the page looks wrong', 'tell Docs to write about the limit of each plan', 'what is the speed limit in the pump code', 'are we out of milk', 'how much did we spend this month', 'run it', 'is it out yet', 'giới hạn số người dùng là mười', 'yes',
  ])('"%s" is something else', (words) => { expect(asksLimits(words)).toBe(false) })
})

describe('whether it lasts, in one sentence', () => {
  it('is what is at its limit first, and when it is back', () => {
    const spent = account('System default', 'Mac 2', [{ window: 'session', used: 100, resetsIn: 2 }], { atLimit: iso(NOW + 2 * HOUR) })
    expect(limitsSaid([account('Work', 'Mac 1', [{ window: 'week', used: 95, resetsIn: 24 }]), spent], NOW, 'en')).toBe('[concerned] Claude Code on Mac 2 is at its limit, and back today at 4.')
    expect(limitsSaid([spent, { ...spent, machines: ['Mac 3'], atLimit: iso(NOW + 3 * HOUR) }], NOW, 'en')).toBe('[concerned] Claude Code on Mac 2 is at its limit, and back today at 4. So is one more.')
    expect(limitsSaid([spent], NOW, 'vi')).toBe('[concerned] Claude Code trên Mac 2 hết hạn mức rồi, 4 giờ chiều nay mới có lại.')
    // One that was at its limit and is over it is not.
    expect(limitsSaid([{ ...spent, limits: [], atLimit: iso(NOW - HOUR) }], NOW, 'en')).toBe("[sorry] I can't see the limits right now.")
  })

  it('else what runs out before it starts anew, at the pace so far', () => {
    // Four of its five hours are used in half the time: it is out in an hour and a bit.
    const fast = account('Work', 'Mac 1', [{ window: 'session', used: 70, resetsIn: 2.5 }]), slow = account('Home', 'Mac 2', [{ window: 'week', used: 40, resetsIn: 84 }])
    expect(limitsSaid([slow, fast], NOW, 'en')).toBe('[concerned] At this pace Work runs out in an hour, and is back today at 4:30.')
    expect(limitsSaid([slow], NOW, 'en')).toBe('[cheerful] No risk. The fullest is Home, at 40 percent of the week.')
    // A minute into a window says nothing of a pace.
    expect(limitsSaid([account('Work', 'Mac 1', [{ window: 'session', used: 3, resetsIn: 4.95 }])], NOW, 'en')).toBe('[cheerful] No risk. The fullest is Work, at 3 percent of its five hours.')
  })

  it('and nothing is guessed from what was read long ago, or is over', () => {
    const old = account('Work', 'Mac 1', [{ window: 'week', used: 99, resetsIn: 50 }])
    old.limits[0].at = iso(NOW - 10 * HOUR)
    expect(limitsSaid([old], NOW, 'en')).toBe("[sorry] I can't see the limits right now.")
    expect(limitsSaid([], NOW, 'vi')).toBe('[sorry] Giờ chưa xem được hạn mức.')
  })

  it('in what they listen to', () => {
    const all = [account('System default', 'Mac Studio', [{ window: 'week', used: 88, resetsIn: 100 }])]
    for (const tongue of ['en', 'vi'] as const) expect(limitsSaid(all, NOW, tongue).replace(/^\[\w+\] /, '').length).toBeLessThanOrEqual(110)
  })
})
