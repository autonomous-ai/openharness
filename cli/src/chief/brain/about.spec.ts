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
  // Two of forty-eight ended in the name of the language they were to be written in, and Chief says all of it aloud.
  it.each(['It is a key for the tests. The build waits on this call. (English)', 'It is a key for the tests. The build waits on this call. — English', 'It is a key for the tests. The build waits on this call. English.', 'English. It is a key for the tests. The build waits on this call.', 'It is a key for the tests. The build waits on this call (English).'])('is said without the name of its language: %s', (about) => {
    expect(readAbout(JSON.stringify({ about }), [D.question, ...D.facts, 'The build waits for this call.'], D.spoken, 'en', 0)).toEqual({ about: "It's a key for the tests. The build waits on this call." })
  })
  it('and keeps one that belongs there', () => {
    const about = 'It is a letter for the painters. They want it in English.'
    expect(readAbout(JSON.stringify({ about }), [D.question, about], D.spoken, 'en', 0)).toEqual({ about: "It's a letter for the painters. They want it in English." })
  })
  it('is held to what can be heard, and to what is known', () => {
    const read = (about: unknown, tongue: 'en' | 'vi' = 'en') => readAbout(JSON.stringify({ about }), [D.question, ...D.facts, 'The first key is for the shop itself.'], D.spoken, tongue, 0)
    expect(read('[calm] It is a key for the tests of your shop alone. The shop has its own, and eleven tests stand still.')).toEqual({ about: "It's a key for the tests of your shop alone. The shop has its own, and eleven tests stand still." })
    expect(read('It is a key for the tests of your shop. English')).toEqual({ about: "It's a key for the tests of your shop." })
    // The question comes after it, in the words they heard.
    expect(read('It is a key for the tests of your shop. Get it?')).toEqual({ about: "It's a key for the tests of your shop." })
    expect(read('Đó là chìa khoá để chạy thử cửa hàng.', 'vi')).toEqual({ about: 'Đó là chìa khoá để chạy thử cửa hàng.' })
    for (const [about, bad] of [['Get it?', 'only asks'], ['', 'nothing that can be read'], [7, 'nothing that can be read'], ['It is a key for 4000 tests.', '4000'], ['Đó là chìa khoá để chạy thử.', 'not in English'], ['It is a key, see docs/keys.', 'a path'], ['The shop needs another key.', 'again what they heard'], [`It is a key${' for the tests of the shop'.repeat(9)}.`, 'letters long']] as const) {
      expect(read(about)).toEqual({ bad: expect.stringContaining(bad) })
    }
    expect(readAbout('It is a key.', [], D.spoken, 'en', 0)).toEqual({ bad: 'it gave nothing that can be read' })
  })
  describe('is said later, to one who decides by it', () => {
    const KNOWN = [D.question, ...D.facts, 'The first key is for the shop itself, and costs 20 euros. Ask Dana before Friday. The new one is sk-ant-api03-Qm7vT2xLr9Kd4Wc8Zs1B in keys.ts.'], NOW = new Date(2026, 11, 29, 14, 0).getTime()
    const read = (about: string, tongue: 'en' | 'vi' = 'en') => readAbout(JSON.stringify({ about }), KNOWN, D.spoken, tongue, NOW)
    it.each([
      ['Is it safe? Yes. It is a key for the tests.', 'asks something and goes on'], ['It is about the shop. Which one do you want? The first is cheap.', 'asks something and goes on'],
      ['It is a key for the tests. You should get it.', 'own view'], ['I would get it, as the tests need it.', 'own view'], ['The tests need it. Say yes to it.', 'own view'],
      ['It is a key for the tests. They have to run tonight.', 'a day that is over'], ['It is a key for the tests. They stopped yesterday.', 'a day that is over'], ['It is a key for the tests, wanted this morning.', 'a day that is over'],
      ['It is a key for the tests. They have to run by Monday.', 'a day that nothing names'], ['It is a key for the tests of Peter.', 'Peter'], ['It is a key for the tests, as Lisa asked for it.', 'Lisa'],
      ['It is a key for the tests. It is in keys.ts.', 'only a computer needs'], ['It is a key for the tests. It is sk-ant-api03-Qm7vT2xLr9Kd4Wc8Zs1B.', 'only a computer needs'], ['- It is a key\n- for the tests', 'only a computer needs'],
      ['Khoá này để chạy thử. It is a key for the tests of the shop.', 'not in English'],
    ])('so this is not kept: "%s"', (about, bad) => { expect(read(about)).toEqual({ bad: expect.stringContaining(bad) }) })
    it.each(['It is a key for the tests of your shop. The shop has its own.', 'It costs 20 euros. Dana knows more of it.', 'It is a key for the tests. Dana wants it before Friday.', 'This Mac uses it to run the tests.', 'It is a key for the tests of your shop. Get it?', 'It would show which one works better at night.'])('and this is: "%s"', (about) => { expect(read(about)).toHaveProperty('about') })
    it('in Vietnamese as well', () => {
      expect(read('Đó là chìa khoá để chạy thử cửa hàng. Tối nay phải xong.', 'vi')).toEqual({ bad: expect.stringContaining('a day that is over') })
      expect(read('Đó là chìa khoá để chạy thử cửa hàng. Cửa hàng có chìa riêng.', 'vi')).toHaveProperty('about')
    })
  })
})
