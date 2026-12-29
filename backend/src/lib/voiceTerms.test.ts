import { describe, expect, it } from 'vitest'
import { checkedTerms, termsFromHeader, VOICE_TERMS_MAX } from './voiceTerms.js'

const header = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

describe('the words a recording is likely to hold', () => {
  it('are kept in their order, each once, on one line', () => {
    expect(checkedTerms(['Camera prices', 'lamp  arm\n', 'camera Prices', 'Giá máy ảnh', "O'Brien", 'C++', 'v2.1', 'R&D'])).toEqual(
      ['Camera prices', 'lamp arm', 'Giá máy ảnh', "O'Brien", 'C++', 'v2.1', 'R&D'])
    // One word is one word, however its marks are written.
    expect(checkedTerms(['Giá'.normalize('NFD'), 'Giá'.normalize('NFC')])).toEqual(['Giá'])
  })

  it('that no one says are left out, and the rest goes on: none is worth losing the words for', () => {
    expect(checkedTerms(['', ' ', 'a', '42', 7, null, ['x'], 'a'.repeat(61), 'src/cable/voice.ts', 'https://x.y', 'dee@example.com', 'KEY=abc', 'term:0.15', 'one,two', 'a;b', '\u0007bell', 'lamp'])).toEqual(['lamp'])
    for (const none of [undefined, null, 'lamp', { 0: 'lamp' }, 7]) expect(checkedTerms(none)).toEqual([])
  })

  it('are no more than Deepgram takes: a hundred, and what 500 tokens hold', () => {
    const names = Array.from({ length: 300 }, (_, i) => `n${i}`)
    expect(checkedTerms(names)).toEqual(names.slice(0, VOICE_TERMS_MAX))
    // The likeliest come first, so the end of a long list goes.
    const long = Array.from({ length: 90 }, (_, i) => `Quyết định thứ ${i} về giá máy ảnh`)
    const kept = checkedTerms(long)
    expect(kept.length).toBeGreaterThan(15)
    expect(kept).toEqual(long.slice(0, kept.length))
    expect(kept.length).toBeLessThan(40)
  })

  it('come in a header as JSON in base64url, and one that is not that holds none', () => {
    expect(termsFromHeader(header(['Giá máy ảnh', 'lamp arm']))).toEqual(['Giá máy ảnh', 'lamp arm'])
    for (const none of [undefined, '', 'lamp', header('lamp'), header({ a: 1 }), '%%%', [header(['a b'])]]) expect(termsFromHeader(none)).toEqual([])
  })
})
