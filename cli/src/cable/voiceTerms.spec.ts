import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { saidName, VOICE_TERMS_HEADER, VOICE_TERMS_MAX, voiceTerms } from './voiceTerms.js'

describe('the words a note is likely to hold', () => {
  it('are names as they are said, a short choice whole, and each once, the likeliest first', () => {
    expect(voiceTerms(['Phone prices', 'Keep the label', 'Drop it', 'phone prices', 'desk-check', 'kim@studio: ~/work/desk-plants', 'Giá điện thoại', 'Kim\'s Mac Studio']))
      .toEqual(['Phone prices', 'Keep the label', 'desk check', 'desk plants', 'Giá điện thoại', "Kim's Mac Studio"])
  })

  it('an agent\'s long title is what Chief calls it, never with a key in it', () => {
    expect(['Find out why the pumps restart at night', 'feat/shop-checkout: fix the total of the cart', 'desk-check', 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for the shop'].map(saidName))
      .toEqual(['pumps restart at night', 'shop checkout fix', 'desk check', ''])
  })

  it('of a long choice are the words that say what it is about', () => {
    expect(voiceTerms(['Keep the label on the clock face until Friday, and tell them why'])).toEqual(['label', 'clock', 'face', 'Friday'])
    // Vietnamese is written a syllable at a time: three on end are one thing said.
    expect(voiceTerms(['Giữ nhãn trên trang chủ cho đến thứ sáu'])).toEqual(['Giữ nhãn trên', 'trang chủ cho', 'đến thứ sáu'])
  })

  // A recognizer hears what it is told to expect more easily, also where it was not said, and a yes sends.
  it.each([
    ['an agent called as people talk', ['Yes', 'No', 'ok', 'Later', 'Stop', 'Send', 'Hello', 'What can you do?', 'Not now']],
    ['the ways to answer', ['Yes', 'Not yet', 'Keep it', 'Send it', 'Delete it', 'Yes, do it', 'No, leave it', 'Có', 'Không', 'Để sau', 'Gửi đi', 'Chưa', 'Xóa luôn đi']],
  ])('are none of the words that everybody says, and nobody is misheard with: %s', (_what, texts) => {
    expect(voiceTerms(texts)).toEqual([])
  })

  it('but one with a name or a thing in it stays whole', () => {
    expect(voiceTerms(['Send it to Mia', 'Yes, on Friday', 'Docs', 'api', 'Keep the label', 'Gửi cho Lan'])).toEqual(['Send it to Mia', 'Yes on Friday', 'Docs', 'api', 'Keep the label', 'Gửi cho Lan'])
  })

  it('hold no key, no path, no address and nothing nobody says', () => {
    const texts = ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', 'export KEY=[secret]', 'password: hunter2hunter2', 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for it',
      'https://example.com/a?b=c', 'someone@example.com', '4f0c2f1e-7a3b-4c1d-9e2f-0a1b2c3d4e5f', '2026-12-29', '42', 'a', '', '   ']
    expect(voiceTerms(texts)).toEqual([])
    // Of a path, its last name is what is said.
    expect(voiceTerms(['Fix /Users/kim/shop/src/login.ts', 'Mail someone@example.com today'])).toEqual(['Fix login', 'Mail today'])
  })

  it('are as many as help, and one longer than anybody says is none', () => {
    const names = Array.from({ length: 300 }, (_, i) => `Agent ${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uvw'[Math.floor(i / 100)]}`)
    expect(voiceTerms(names)).toEqual(names.slice(0, VOICE_TERMS_MAX))
    expect(voiceTerms(['x'.repeat(61), 'y'.repeat(60)])).toEqual(['y'.repeat(60)])
  })

  // A proxy refuses an upload with 8 KB of header, and what they said with it.
  it('are no more than the service passes on, so that a header holds them', () => {
    const names = Array.from({ length: VOICE_TERMS_MAX }, (_, i) => `${'ễ'.repeat(55)} ${'abcdefghij'[i % 10]}${'klmno'[Math.floor(i / 10)]}`)
    const terms = voiceTerms(names)
    expect(terms).toEqual(names.slice(0, 8))
    expect(Buffer.from(JSON.stringify(terms)).toString('base64url').length).toBeLessThan(2_500)
  })

  // The service's own (backend/src/lib/voiceTerms.ts), which this repository's two halves keep apart.
  it('go in the header the service reads, and are no more than it takes', () => {
    const service = readFileSync(new URL('../../../backend/src/lib/voiceTerms.ts', import.meta.url), 'utf8')
    expect(service).toContain(`VOICE_TERMS_HEADER = '${VOICE_TERMS_HEADER}'`)
    expect(Number(/VOICE_TERMS_MAX = (\d+)\n/.exec(service)![1])).toBeGreaterThanOrEqual(VOICE_TERMS_MAX)
  })
})
