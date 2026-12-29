import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { stiff } from './sound.js'
import { askedToo, isNoMore, sameOption, wasAnswered, type Asks } from './too.js'

const NOW = Date.UTC(2026, 11, 29, 12)
const answered = (more: Partial<Decision> = {}): Decision => ({
  id: 'd1', t: new Date(NOW - 5 * 60_000).toISOString(), kind: 'design', agent: 'site', machine: 'm', message: 1, question: 'Green or blue for the button?', options: ['Green', 'Blue'], facts: [], spoken: 'The button is ready. Green, or blue?',
  pick: 0, why: 'x', by: 'm', call: 0, words: 'green', how: 'said', called: new Date(NOW - 60_000).toISOString(), ...more,
})
const FIRST = 'The button is ready in both colors. Green or blue for the button?'
const asks = (message: string, more: Partial<Asks> = {}): Asks => ({ question: 'Green or blue for the button?', options: ['Green', 'Blue'], spoken: 'Green, or blue?', message, ...more })

describe('what one more agent asks right after they have answered it', () => {
  it('is said in one breath, with the way they chose', () => {
    expect(askedToo('Shop', 'Green', 'Green, or blue?')).toBe('Shop asks the same: green too?')
    expect(askedToo('Shop', 'Yes, run it.', 'Run the cleanup?')).toBe('Shop asks the same: run it too?')
    expect(askedToo('Shop', 'Màu xanh', 'Nút xong rồi. Xanh hay đỏ?')).toBe('Shop cũng hỏi vậy: màu xanh luôn nhé?')
    // Where the way is too long for a breath, or is no more than a yes.
    const long = 'Yes, and move every old order into the new list before the shop opens on Monday'
    for (const option of [long, 'Yes']) expect(askedToo('Shop', option, 'Run it?')).toBe('Shop asks the same. The same answer there?')
    for (const spoken of ['Run it?', 'Chạy luôn nhé?']) expect(stiff(askedToo('The old billing one', long, spoken))).toBeUndefined()
  })

  it('is that only where nothing more hangs on it', () => {
    expect(isNoMore(answered(), asks('Which color should the button be, green or blue?', { question: 'Green or blue?' }), 'Green', FIRST)).toBe(true)
    expect(isNoMore(answered(), asks('Green or blue for the button?'), 'Green', FIRST)).toBe(true)
    expect(isNoMore(answered(), asks('The menu is done and has its icons. Green or blue for the button?'), 'Green', FIRST)).toBe(true)
  })

  // Found by chief-review: the option is harmless, and what comes with it stands beside it.
  it.each([
    'Green or blue for the button? Green also deletes the old site.', 'Green or blue for the button? With green I pay for the new theme.', 'Green or blue for the button? Green goes live to every customer.',
    'Green or blue for the button? Green switches the backups off.', 'Green or blue for the button?\nWith green the shop is closed for a day.', 'Green or blue for the button? It burns the last voucher.', 'Green or blue for the button? Then everyone has to sign in anew.',
  ])('is asked in its own words where more hangs on it: %s', (message) => {
    // Whether the look tells of it or not.
    for (const one of [asks(message), asks(FIRST, { question: message }), asks(FIRST, { spoken: message }), asks(FIRST, { options: [message, 'Blue'] })]) expect(isNoMore(answered(), one, 'Green', FIRST)).toBe(false)
  })

  it('is one of its own options, and none when it is not plain which', () => {
    expect(sameOption(answered(), { question: 'Green or blue for the button?', options: ['Blue', 'Green'] })).toBe(1)
    expect(sameOption(answered(), { question: 'Which logo goes on the box?', options: ['Green', 'Blue'] })).toBeUndefined()
    const price = answered({ question: 'Which monthly price, 9 or 12?', options: ['9 dollars', '12 dollars'] })
    expect(sameOption(price, { question: 'Is the monthly price nine or twelve dollars?', options: ['Twelve dollars', 'Nine dollars'] })).toBe(1)
    const wipe = answered({ question: 'Delete the old drafts?', options: ['Yes, delete them', 'No, keep them'] })
    expect(sameOption(wipe, { question: 'Delete the old drafts?', options: ['No, leave them', 'Yes, delete the drafts'] })).toBe(1)
    expect(sameOption(wipe, { question: 'Delete the old drafts?', options: ['Yes, the first half', 'Yes, all of them'] })).toBeUndefined()
  })

  it('is fresh for ten minutes, and known by its option', () => {
    expect([wasAnswered(answered(), NOW), wasAnswered(answered(), NOW + 9.5 * 60_000), wasAnswered(answered({ how: 'typed' }), NOW)]).toEqual([true, false, true])
    expect([wasAnswered(answered({ call: null }), NOW), wasAnswered(answered({ how: 'later' }), NOW), wasAnswered(answered({ how: undefined }), NOW)]).toEqual([false, false, false])
  })
})
