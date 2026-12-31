import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { COMMON_MAX, commonTerms, saidName, VOICE_TERMS_HEADER, VOICE_TERMS_MAX, voiceTerms } from './voiceTerms.js'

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

  // Seven times they said to whom something was to go, by the project's name alone, and it was heard as somebody's first name (2026-12-30).
  describe('of many agents, what is said for them', () => {
    const terms = (names: string[], tabs: Array<[name: string, first: number]> = []): string[] => commonTerms(names.map((name) => ({ name })), tabs.map(([name, first]) => ({ name, first })))

    it('is each word that stands in two names, each part of a name that stands in two, a tab\'s name, and a word that no recognizer can know', () => {
      expect(terms(['gateUS // Night Shift // PM', 'gateUS // Night Shift // Builder 1', 'Harbor map', 'gateUS // Day // PM', 'kprx relay', 'Harbor lights', 'T480 setup', 'Fix the login'], [['Porch', 5]]))
        .toEqual(['gateUS', 'Night Shift', 'PM', 'Harbor', 'kprx', 'Porch', 'T480'])
      // With nothing between its parts a name is only words.
      expect(terms(['gateUS Night Shift PM', 'gateUS Night Shift Reviewer', 'Porch'])).toEqual(['gateUS', 'Night', 'Shift'])
    })

    it('is a project\'s name, by its folder, where two work in it', () => {
      expect(commonTerms([{ name: 'Fix the login', folder: '/Users/kim/work/harbor' }, { name: 'Draw a map', folder: '/Users/kim/work/porch-b7' }, { name: 'Lights', folder: '/Users/kim/worktrees/harbor/quiet-fox' }], []))
        .toEqual(['harbor'])
    })

    it('is as it is written, a capital inside and all, and once', () => {
      expect(terms(['gateUS PM', 'GATEUS Builder', 'gateus Reviewer'], [['gateUS', 0]])).toEqual(['gateUS'])
    })

    it('is no thing that they write small in names with capitals: that is heard without help; where all is small, any word may be a name', () => {
      expect(terms(['Harbor map', 'Garden map', 'Harbor - the lights', 'Kettle: the lights', 'Case for the T480'])).toEqual(['Harbor', 'T480'])
      expect(terms(['gateus pm', 'gateus builder', 'porch lights'])).toEqual(['gateus'])
    })

    it('is no word that everybody says, no lone syllable, no number, and nothing of a name with a key in it', () => {
      expect(terms(['Send later', 'Send it now', 'Builder 1', 'Porch 1', 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for kprx'], [['Later', 0]])).toEqual([])
      expect(terms(['Giá điện thoại', 'Giá nhà', 'gateUS // Giá nhà', 'Bảng giá // Giá nhà'])).toEqual(['Giá nhà', 'gateUS'])
    })

    it('are those of the agents that they wrote to last, as many as leave room for what waits', () => {
      const names = Array.from({ length: 60 }, (_, i) => `Agent${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abc'[Math.floor(i / 26)]}X${i} one`)
      expect(terms(names)).toHaveLength(COMMON_MAX)
      expect(terms(names)[0]).toBe('AgentaaX0')
    })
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

  // Of a list past that the service takes none (backend/src/lib/voiceTerms.ts): five hundred, three bytes each, a word at a time.
  it('are cut by the count the service has, the likeliest first', () => {
    const names = Array.from({ length: VOICE_TERMS_MAX }, (_, i) => `${'abcdefghij'[i % 10]}${'klmno'[Math.floor(i / 10)]}mp desk vase rugs candles`)
    expect(voiceTerms(names)).toEqual(names.slice(0, 45))
  })

  // The service's own (backend/src/lib/voiceTerms.ts), which this repository's two halves keep apart.
  it('go in the header the service reads, and are no more than it takes', () => {
    const service = readFileSync(new URL('../../../backend/src/lib/voiceTerms.ts', import.meta.url), 'utf8')
    expect(service).toContain(`VOICE_TERMS_HEADER = '${VOICE_TERMS_HEADER}'`)
    expect(Number(/VOICE_TERMS_MAX = (\d+)\n/.exec(service)![1])).toBeGreaterThanOrEqual(VOICE_TERMS_MAX)
  })
})
