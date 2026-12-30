/** What was, asked for later: found by its words and days, and never told as how things are. */
import { describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { asksPast, dated, dayOf, lookBack, namesPast } from './back.js'
import type { Left } from './page.js'
import { folder } from './testing/fakes.js'

const NOW = new Date(2026, 11, 22, 10, 0).getTime()
const on = (day: number, month: number, project: string, text: string, year = 2026): Left => ({ at: new Date(year, month - 1, day, 9, 0).toISOString(), project, text })

describe('whether they ask of the past', () => {
  it.each([
    'What did we do on payments last month?', 'When did the cards go live?', 'What happened with the shop two weeks ago?', 'Did we ever try euros?', 'What was done in November?', 'What did Docs do on Monday?', 'Remind me what we did on the shop last week.',
    'Tháng trước mình làm gì với thanh toán?', 'Tuần trước có gì mới không?', 'Hôm qua làm được gì?', 'Tháng 11 đã làm gì?', 'Hai tuần trước cửa hàng thế nào?',
  ])('"%s"', (words) => { expect(namesPast(words)).toBe(true) })
  it.each([
    'How is payments now?', 'Is the shop broken?', 'What is new?', 'What waits for me?', 'Who is stuck?', 'What is due in January?', 'Will it be done by Friday?', 'Is it done yet?', 'May I see the page?', 'When does the shop open?',
    'Thanh toán giờ sao rồi?', 'Có gì mới không?', 'Khi nào xong?', 'Ai đang kẹt?', 'Tháng 1 có gì phải xong?',
  ])('and not "%s"', (words) => { expect(namesPast(words)).toBe(false) })
  it('is looked up at once for days that the page has no more, and not where it is an order', () => {
    expect(['What did we do on payments last month?', 'Tháng trước mình làm gì với thanh toán?', 'What was done in November?'].map(asksPast)).toEqual([true, true, true])
    expect(['What did we do yesterday?', 'When did the tests pass?', 'Use the numbers from last month.'].map(asksPast)).toEqual([false, false, false])
  })
})

it('a day is the last there was of that name, whatever year the model makes up', () => {
  const at = (year: number, month: number, day: number): number => new Date(year, month - 1, day).getTime()
  expect(['1 Nov', '30 Dec', '22 Dec 14:05', '2024-11-01', '31 November 2025'].map((day) => dayOf(day, NOW))).toEqual([at(2026, 11, 1), at(2025, 12, 30), at(2026, 12, 22), at(2026, 11, 1), at(2026, 12, 1)])
  expect(['', 'last week', '40 Nov', '2024-13-01'].map((day) => dayOf(day, NOW))).toEqual([undefined, undefined, undefined, undefined])
})

describe('a look back', () => {
  const book = (...lines: Left[]): Book => { const b = new Book(folder(), () => NOW); for (const line of lines) b.write('journal', line); return b }
  const texts = (found: Left[]): string[] => found.map(({ text }) => text)

  it('has what has the most of the words, the newest first, each once', async () => {
    const b = book(on(12, 11, 'Payments', 'Cards went live.'), on(14, 11, 'Shop', 'The cart takes cards.'), on(12, 11, 'Payments', 'Cards went live.'), on(20, 11, 'Payments', 'Refunds work.'), on(21, 11, 'Docs', 'The guide is out.'))
    expect(texts(await lookBack(b, { words: 'payments', most: 9, now: NOW }))).toEqual(['Refunds work.', 'Cards went live.'])
    expect(texts(await lookBack(b, { words: 'payment cards', most: 1, now: NOW }))).toEqual(['Cards went live.'])
    expect(texts(await lookBack(b, { words: 'euros', most: 9, now: NOW }))).toEqual([])
  })
  it('stays within the days, and without words has something of each project', async () => {
    const b = book(...[3, 4, 5, 6].map((day) => on(day, 11, 'Payments', `Step ${day}.`)), on(2, 11, 'Docs', 'The guide is out.'), on(1, 12, 'Shop', 'New.'))
    const november = { from: new Date(2026, 10, 1).getTime(), to: new Date(2026, 11, 1).getTime(), now: NOW }
    expect(texts(await lookBack(b, { ...november, most: 2 }))).toEqual(['Step 6.', 'The guide is out.'])
    expect(texts(await lookBack(b, { ...november, most: 9 }))).toEqual(['Step 6.', 'Step 5.', 'Step 4.', 'Step 3.', 'The guide is out.'])
  })
  it('finds Vietnamese words, and no line that has lost its own', async () => {
    const b = book(on(12, 11, 'Cửa hàng', 'Đã nhận thẻ thật.'), { at: on(1, 11, '', '').at, project: '', text: '' })
    expect(texts(await lookBack(b, { words: 'thẻ', most: 9, now: NOW }))).toEqual(['Đã nhận thẻ thật.'])
    expect(texts(await lookBack(b, { most: 9, now: NOW }))).toEqual(['Đã nhận thẻ thật.'])
  })
})

describe('what is said of it', () => {
  const found = [on(20, 11, 'Payments', 'Refunds work.'), on(12, 11, 'Payments', 'Cards went live in test.'), on(3, 11, 'Payments', 'The cart is broken: it loses items.')]
  const page = '## Payments\n- The cart keeps its items (22 Dec 09:00)\n'
  const said = (text: string, more = {}): string | undefined => dated(text, { found, page, now: NOW, tongue: 'en', ...more })

  it('has its day', () => {
    expect(said('Cards went live in test.')).toBe('On 12 November: Cards went live in test.')
    expect(said('Last month cards went live in test, and that was that.')).toBe('On 12 November: Last month cards went live in test, and that was that.')
    expect(said('Đã chạy thử cards.', { tongue: 'vi' })).toBe('Ngày 12 tháng 11: Đã chạy thử cards.')
  })
  it.each(['On 12 November cards went live.', 'Cards went live on November 12th.', 'The 12th of November was the day of the cards.', 'Ngày 12 tháng 11 cards đã chạy.', 'Hôm 12/11 cards đã chạy.'])('once: "%s"', (words) => { expect(said(words)).toBe(words) })
  it('each thing its own, and two of a day one', () => {
    expect(said('Cards went live in test. Refunds work.')).toBe('On 12 November: Cards went live in test. On 20 November: Refunds work.')
    expect(said('On 12 November cards went live. They were in test.')).toBe('On 12 November cards went live. They were in test.')
    expect(said('Refunds work.', { said: 'On 12 November cards went live.' })).toBe('On 20 November: Refunds work.')
  })
  it('and no other than its own', () => {
    expect(said('On 3 December, cards went live in test.')).toBe('On 12 November: cards went live in test.')
  })
  it('is never told as how it is now', () => {
    expect(said('The cart is broken and loses items.')).toBe('On 3 November: The cart is broken and loses items.')
    expect(said('The cart is still broken now.')).toBeUndefined()
    expect(said('On 12 November cards went live. The cart is broken now.')).toBe('On 12 November cards went live.')
  })
  it('but what the page has is of now, and needs none', () => { expect(said('The cart keeps its items now.')).toBe('The cart keeps its items now.') })
  it('is nothing where nobody can tell of when it is', () => {
    expect(said('All is well there.')).toBeUndefined()
    expect(said('Nobody has said that yet.')).toBe('Nobody has said that yet.')
    expect(said('Which project do you mean?')).toBe('Which project do you mean?')
  })
})
