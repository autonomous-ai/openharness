import { describe, expect, it } from 'vitest'
import { checkedTerms, termsFromHeader, VOICE_TERMS_MAX } from './voiceTerms.js'

const header = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

describe('the words a recording is likely to hold', () => {
  it('are kept in their order, each once, on one line', () => {
    expect(checkedTerms(['Phone prices', 'desk  plants\n', 'phone Prices', 'Giá điện thoại', "O'Brien", 'C++', 'v2.1', 'R&D'])).toEqual(
      ['Phone prices', 'desk plants', 'Giá điện thoại', "O'Brien", 'C++', 'v2.1', 'R&D'])
    // One word is one word, however its marks are written.
    expect(checkedTerms(['Giá'.normalize('NFD'), 'Giá'.normalize('NFC')])).toEqual(['Giá'])
  })

  it('that no one says are left out, and the rest goes on: none is worth losing the words for', () => {
    expect(checkedTerms(['', ' ', 'a', '42', 7, null, ['x'], 'a'.repeat(61), 'src/cable/voice.ts', 'https://x.y', 'kim@example.com', 'KEY=abc', 'term:0.15', 'one,two', 'a;b', '\u0007bell', 'plants'])).toEqual(['plants'])
    expect(checkedTerms([])).toEqual([])
    for (const none of [undefined, null, 'plants', { 0: 'plants' }, 7]) expect(checkedTerms(none)).toBeUndefined()
  })

  it('are no list where they are more than a hundred, or more than the 500 tokens Deepgram takes', () => {
    const names = Array.from({ length: VOICE_TERMS_MAX }, (_, i) => `n${i}`)
    expect(checkedTerms([...names, 'N0', '42'])).toEqual(names)
    expect(checkedTerms([...names, 'more'])).toBeUndefined()
    const long = Array.from({ length: 90 }, (_, i) => `Quyết định thứ ${i} về giá điện thoại`)
    expect(checkedTerms(long.slice(0, 15))).toHaveLength(15)
    expect(checkedTerms(long)).toBeUndefined()
  })

  it('of an upload come in a header as JSON in base64url, and one that is not that, or too long, holds none', () => {
    expect(termsFromHeader(header(['Giá điện thoại', 'desk plants']))).toEqual(['Giá điện thoại', 'desk plants'])
    for (const none of [undefined, '', 'plants', header('plants'), header({ a: 1 }), '%%%', [header(['a b'])], header(Array.from({ length: VOICE_TERMS_MAX + 1 }, (_, i) => `n${i}`))]) expect(termsFromHeader(none)).toEqual([])
  })
})
