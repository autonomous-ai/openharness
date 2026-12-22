import { describe, expect, it } from 'vitest'
import { cleanText } from './cleanText.js'

describe('cleanText', () => {
  it('shows no bidi override and no zero-width mark, so one name cannot pass for another (#6008)', () => {
    expect(cleanText('spare\u202Eexe.doc', 40)).toBe('spareexe.doc')
    expect(cleanText('sp\u200Ba\u200Dr\u2060e\uFEFF', 40)).toBe('spare')
  })

  it('never cuts an emoji in half (#6008)', () => {
    expect(cleanText('ab😀c', 3)).toBe('ab')
    expect(cleanText('ab😀c', 4)).toBe('ab😀')
  })
})
