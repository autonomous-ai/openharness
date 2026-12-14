import { describe, expect, it } from 'vitest'

import { DeviceLine, shownLine } from './deviceLine.js'

// One long, odd outside message: a provider's words with markup and a stack trace (#5352).
const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'
  .repeat(30).slice(0, 2000)
const FALLBACK = 'Voice failed. Try again.'

describe('the line a device catch-all shows (#5352)', () => {
  it('a known line shows its own words and kind', () => {
    const known = new DeviceLine('quota', 'Voice service busy. Try again shortly')
    expect(known).toBeInstanceOf(Error)
    expect(known.name).toBe('DeviceLine')
    expect(shownLine(known, FALLBACK)).toEqual({ line: 'Voice service busy. Try again shortly', kind: 'quota' })
  })

  it.each([
    ['an Error', new Error(OUTSIDE), 'Error'],
    ['a TypeError', new TypeError(OUTSIDE), 'TypeError'],
    ['an abort', new DOMException(OUTSIDE, 'AbortError'), 'AbortError'],
    ['a coded error', Object.assign(new Error(OUTSIDE), { code: 'ECONNRESET' }), 'ECONNRESET'],
    ['a string', OUTSIDE, 'string'],
    ['undefined', undefined, 'undefined'],
  ])('anything else shows the fallback and its kind, never its words: %s', (_name, thrown, kind) => {
    const shown = shownLine(thrown, FALLBACK)
    expect(shown).toEqual({ line: FALLBACK, kind })
    expect(JSON.stringify(shown)).not.toContain('PROVIDER-WORDS-5352')
  })

  it('an error that only says it is a known line is not one', () => {
    const posing = Object.assign(new Error(OUTSIDE), { name: 'DeviceLine', kind: 'quota' })
    const shown = shownLine(posing, 'X')
    expect(shown.line).toBe('X')
    expect(JSON.stringify(shown)).not.toContain('PROVIDER-WORDS-5352')
  })
})
