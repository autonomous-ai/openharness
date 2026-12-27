import { describe, expect, it } from 'vitest'
import { ChiefAttention } from './chiefAttention.js'

describe('ChiefAttention', () => {
  it.each(['result', 'pace', 'budget'])('quiets %s after two deferrals until engagement', (kind) => {
    const first = new ChiefAttention()
    first.record(kind, 'later')
    expect(first.quiet(kind)).toBe(false)
    const next = new ChiefAttention(first.snapshot())
    next.record(kind, 'later')
    expect(next.quiet(kind)).toBe(true)
    next.record(kind, 'later')
    expect(next.snapshot()).toEqual({ [kind]: 2 })
    next.record(kind, 'engage')
    expect(next.quiet(kind)).toBe(false)
    next.record(kind, 'later')
    expect(next.quiet(kind)).toBe(false)
  })

  it('keeps categories independent and forgets all scores on clear', () => {
    const attention = new ChiefAttention({ result: 2, pace: 2, budget: 1 })
    attention.snapshot().pace = 0
    attention.record('result', 'engage')
    expect(attention.quiet('pace')).toBe(true)
    expect(attention.quiet('budget')).toBe(false)
    expect(attention.snapshot()).toEqual({ pace: 2, budget: 1 })
    attention.clear()
    expect(attention.snapshot()).toEqual({})
    expect(attention.quiet('pace')).toBe(false)
  })

  it('never learns or restores urgent or unrecognized categories', () => {
    const kinds = ['limit', 'question', 'failed', 'error', 'disk', 'ci', 'reply', 'result-id', '__proto__', 'constructor']
    for (const kind of kinds) {
      const attention = new ChiefAttention({ [kind]: 2 })
      attention.record(kind, 'later')
      attention.record(kind, 'later')
      expect(attention.quiet(kind)).toBe(false)
      expect(attention.snapshot()).toEqual({})
    }
  })

  it('ignores malformed and inherited scores', () => {
    for (const saved of [
      null,
      'text',
      [],
      Object.create({ pace: 2 }),
      { result: '2', pace: -1, budget: 1.5 },
      { result: Infinity, pace: NaN, budget: 999 },
    ]) {
      expect(new ChiefAttention(saved).snapshot()).toEqual({})
    }
  })
})
