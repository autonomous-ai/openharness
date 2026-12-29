import { describe, expect, it } from 'vitest'
import type { ChiefMessage } from '../types.js'
import { aboutText, readAbout } from './about.js'

const D = { question: 'Get a second key for the tests?', facts: ['How many tests wait for it? Eleven.'], spoken: 'The shop needs another key. Get it?', message: 4 }
const said = (n: number, from: ChiefMessage['from'], text: string): ChiefMessage => ({ n, at: '2026-12-29T09:00:00.000Z', from, text })
const NEAR = [said(1, 'person', 'Get the shop going.'), said(2, 'other', 'PM: take the next row.'), said(3, 'person', 'Test it with real cards.'), said(4, 'agent', 'I need a second key for the tests.')]

describe('what a question is about', () => {
  it('is asked for with what they wanted of that agent, what it wrote, and what they heard', () => {
    const text = aboutText(D, NEAR, 'en')
    for (const part of ['| Get the shop going.', '| Test it with real cards.', '| I need a second key for the tests.', 'The question: Get a second key for the tests?', '- How many tests wait for it? Eleven.', 'What the person heard: "The shop needs another key. Get it?"']) expect(text).toContain(part)
    expect(text).not.toContain('take the next row')
    expect(text).toMatch(/Write it in English\.$/)
    expect(aboutText(D, NEAR, 'vi')).toMatch(/Write it in Vietnamese\.$/)
  })
  it('is held to what can be heard, and to what is known', () => {
    const read = (about: unknown, tongue: 'en' | 'vi' = 'en') => readAbout(JSON.stringify({ about }), [D.question, ...D.facts, 'The first key is for the shop itself.'], D.spoken, tongue)
    expect(read('[calm] It is a key for the tests of your shop alone. The shop has its own, and eleven tests stand still.')).toEqual({ about: "It's a key for the tests of your shop alone. The shop has its own, and eleven tests stand still." })
    expect(read('It is a key for the tests of your shop. English')).toEqual({ about: "It's a key for the tests of your shop." })
    // The question comes after it, in the words they heard.
    expect(read('It is a key for the tests of your shop. Get it?')).toEqual({ about: "It's a key for the tests of your shop." })
    expect(read('Đó là chìa khoá để chạy thử cửa hàng.', 'vi')).toEqual({ about: 'Đó là chìa khoá để chạy thử cửa hàng.' })
    for (const [about, bad] of [['Get it?', 'only asks'], ['', 'nothing that can be read'], [7, 'nothing that can be read'], ['It is a key for 4000 tests.', '4000'], ['Đó là chìa khoá để chạy thử.', 'not in English'], ['It is a key, see docs/keys.', 'a path'], ['The shop needs another key.', 'again what they heard'], [`It is a key${' for the tests of the shop'.repeat(9)}.`, 'letters long']] as const) {
      expect(read(about)).toEqual({ bad: expect.stringContaining(bad) })
    }
    expect(readAbout('It is a key.', [], D.spoken, 'en')).toEqual({ bad: 'it gave nothing that can be read' })
  })
})
