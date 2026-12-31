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
    'What has to be done by Friday?', 'Can it be done by Friday?', 'Is the bug from last week fixed?',
    'What is still open from last week?', 'How are things since last week?', 'Where are we with what we started last week?',
    'Thứ sáu có gì?', 'Thứ hai tuần sau làm gì?', 'Lỗi tuần trước đã sửa chưa?',
  ])('leaves current and future work to the usual answer: %s', words => {
    expect(asksPast(words)).toBe(false)
    expect(namesPast(words)).toBe(false)
  })
  it.each([
    'What happened over the past month?', 'What happened the week before last?', 'How did the launch go?',
    'How did November go?', 'Tell me about November.', 'What did Shop do this month?', 'What was decided about euros?',
    'Remind me what Docs did last week.',
  ])('takes a past question to the journal: %s', words => {
    expect(namesPast(words)).toBe(true)
    expect(asksPast(words)).toBe(true)
  })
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

  it('dates each fact by its own evidence, even if another entry has the date they gave', () => {
    expect(said('On 20 November cards went live in test.')).toBe('On 12 November: cards went live in test.')
    expect(said('On Nov. 12 cards went live.')).toBe('On Nov. 12 cards went live.')
    expect(said('On 20 November refunds work. The basket drops things now.')).toBe('On 20 November refunds work.')
    expect(said('Back then the cart was still broken.')).toBe('On 3 November: Back then the cart was still broken.')
    expect(said('The cart has been broken since 3 November.')).toBeUndefined()
    expect(said('The cart is still broken now, shall I tell Payments?')).toBeUndefined()
    expect(said('Cards went live on 12 November and the cart is still broken now.')).toBeUndefined()
  })
  it('distinguishes a negative and a single digit from their opposites', () => {
    const old = [on(20, 11, 'Shop', 'Cards work.'), on(12, 11, 'Shop', 'Cards did not work.'), on(3, 11, 'Shop', 'The shop takes no cards.'), on(4, 11, 'Shop', 'Ships to 3 countries.')]
    const current = '## Shop\n- The shop takes cards (22 Dec 09:00)\n- Ships to 9 countries (22 Dec 09:00)\n'
    expect(said('Cards did not work.', { found: old, page: current })).toBe('On 12 November: Cards did not work.')
    expect(said('The shop takes no cards.', { found: old, page: current })).toBe('On 3 November: The shop takes no cards.')
    expect(said('Ships to 3 countries.', { found: old, page: current })).toBe('On 4 November: Ships to 3 countries.')
    expect(said('Ships to 9 countries now.', { found: old, page: current })).toBe('Ships to 9 countries now.')
  })
  it.each(['Version 2 may break the cart.', 'The launch moved from 1 December to 10 December.', 'The launch is planned for December 3rd.', 'The shop passes 9/10 tests.'])('keeps dates and numbers inside the sentence intact: %s', text => {
    expect(said(text, { found: [on(3, 11, 'Shop', text)] })).toBe('On 3 November: ' + text)
  })
  it('distinguishes a date in the previous year and reads a month before its day', () => {
    expect(said('Cards went live.', { found: [on(28, 12, 'Shop', 'Cards went live.', 2025)] })).toBe('On 28 December last year: Cards went live.')
    expect(dayOf('November 1', NOW)).toBe(new Date(2026, 10, 1).getTime())
    expect(dayOf('Nov 1', NOW)).toBe(new Date(2026, 10, 1).getTime())
  })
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
  it('is said without a day where nothing tells its day, and it speaks of the past', () => {
    for (const one of ['The poster was printed in blue.', 'Mia sent the parcel twice.']) expect(said(one)).toBe(one)
    // As it is told of now, or with a day that nothing bears out, it is not.
    for (const one of ['The poster is blue.', 'The poster was printed on 9 November.', 'The poster has been blue since then.', 'Mia and Omar need the key.', 'The boxes will be shipped next week.', 'On Monday the poster was printed.', 'The poster was printed two weeks ago.', 'Cards never went live.', 'Hàng rào chưa sơn xong.', 'Hàng rào mai là xong.', 'Tuần trước đã sơn hàng rào.', 'The poster was printed this morning.', 'The poster was printed at noon.', 'The poster was printed a few days before.', 'Tờ rơi đã in cuối tháng.', 'Two rolls left.', 'The roses stay in the shed.']) expect(said(one)).toBeUndefined()
  })
  it('is there once also where it stands behind it, and alone where they asked for it', () => {
    for (const one of ['Cards went live in test on 12 November. Refunds work since 20 November.', 'Cards went live on 12 November.']) expect(said(one)?.startsWith(one.split('. ')[0]!.replace(/\.$/, ''))).toBe(true)
    expect(said('On 12 November.', { asked: 'when did the cards go live' })).toBe('On 12 November.')
    // Of another thing that day tells nothing, nor is a day that is not in the record told.
    expect(said('On 12 November.', { asked: 'when was the poster printed' })).toBeUndefined()
    expect(said('Cards went live on 9 December.')).toBeUndefined()
  })
  it('is no single one where the sentence tells of two days', () => {
    for (const one of ['Cards went live in test and refunds work.', 'On 12 November cards went live in test, and on 20 November refunds work.']) expect(said(one)).toBe(one)
  })
  it('and not behind a day that is not its own', () => {
    expect(said('Cards went live in test. Mia sent the parcel.')).toBe('On 12 November: Cards went live in test.')
    expect(said('Mia sent the parcel.', { said: 'On 12 November cards went live.' })).toBeUndefined()
    expect(said('Mia sent the parcel. Cards went live in test.')).toBe('Mia sent the parcel. On 12 November: Cards went live in test.')
  })
  it('is nothing where nobody can tell of when it is', () => {
    expect(said('All is well there.')).toBeUndefined()
    expect(said('Nobody has said that yet.')).toBe('Nobody has said that yet.')
    expect(said('Which project do you mean?')).toBe('Which project do you mean?')
  })
})
