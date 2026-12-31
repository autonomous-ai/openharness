import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { stiff } from './sound.js'
import { askedAgain, askedOfAll, askedToo, isNoMore, isNoMoreHere, isOne, optionSaid, sameOption, wasAnswered, type Asks, askedWith, sameWays } from './too.js'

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

  it('is said with what they chose for another agent before, and asked whether it is the same', () => {
    const cookie = { options: ['Walnut', 'Lemon'], spoken: 'Walnut or lemon?' }
    // Why it is good is left out.
    for (const options of [cookie.options, ['Walnut (travels well)', 'Lemon (costs less)'], ['Walnut, travels well', 'Lemon, costs less']]) expect(askedAgain('Bakery', { ...cookie, options }, 0)).toBe('Bakery asks walnut or lemon again. You chose walnut before. Same?')
    expect(askedAgain('Shop', { ...cookie, options: ['PDF', 'Plain text'] }, 0)).toBe('Shop asks PDF or plain text again. You chose PDF before. Same?')
    expect(askedAgain('Tiệm bánh', { options: ['Hạt óc chó', 'Chanh'], spoken: 'Hạt óc chó hay chanh?' }, 1)).toBe('Tiệm bánh lại hỏi hạt óc chó hay chanh. Lần trước đã chọn chanh. Vẫn vậy nhé?')
  })
  it.each([['No sugar', 'Honey'], ['Yes, open it', 'No, not yet'], ['Restart it', 'Wait'], ['Blue, when approved', 'Green'], ['Blue (once the tests pass)', 'Green'], ['Walnut', 'Lemon', 'Oat'], ['Walnut, 5 each', 'Lemon'], ['After the sale', 'The day after the sale']])('is asked in its own words where it is no plain one of two things: %s, %s', (...options) => {
    for (const n of [0, 1]) expect(askedAgain('Bakery', { options, spoken: 'Which one?' }, n)).toBeUndefined()
  })
  it('a "no" that belongs to the way is said', () => {
    expect(askedToo('Shop', 'No sugar', 'No sugar, or honey?')).toBe('Shop asks the same: no sugar too?')
    expect(askedToo('Shop', 'No, keep them.', 'Delete the photos?')).toBe('Shop asks the same: keep them too?')
    expect(askedToo('Shop', 'No-code builder', 'Which one?')).toBe('Shop asks the same: no-code builder too?')
    expect(askedToo('Shop', 'PDF', 'PDF, or plain text?')).toBe('Shop asks the same: PDF too?')
  })
  it('until when it is asked for is nothing more, and all else that is new is', () => {
    const its = (message: string, more: Partial<Asks> = {}): Asks => ({ question: 'Which cookie to stock by 5 pm?', options: ['Walnut (travels well)', 'Lemon (costs less)'], spoken: 'Walnut travels well, lemon costs less. Which one?', message, ...more })
    const known = 'The card is ready. Which cookie should I stock, walnut (travels well) or lemon (costs less)?\nWalnut.', is = (asks_: Asks): boolean => isNoMoreHere(asks_, known)
    expect(is(its('The card is ready: "A cookie for your long ride!" Which should I stock, walnut or lemon?'))).toBe(true)
    for (const when of ['by 5 pm', 'by five', 'by 5', 'by 12:35 am on January 1', 'before tomorrow', 'by Friday', 'within 53 minutes']) expect([when, is(its(`The card is done. Which should I stock ${when}, walnut (travels well) or lemon (costs less)?`))]).toEqual([when, true])
    for (const more of ['Walnut also doubles the price.', 'With it the old menu is deleted.', 'Walnut at 5 each.', 'The supplier has doubled the price of nuts.', 'Nuts are 300 more now.', 'The old card gets deleted.', 'Your answer goes to print at once.', 'The oven has to be rebuilt for nuts.', 'It is for three hundred people.', 'Walnut is out here.', 'Walnut is no more.']) expect([more, is(its(`${more} Which cookie should I stock, walnut or lemon?`))]).toEqual([more, false])
    expect(is(its('Which cookie for the wedding, walnut or lemon?', { question: 'Which cookie for the wedding?' }))).toBe(false)
    expect(is(its('Which cookie should I stock, walnut or lemon?', { question: 'Which cookie should I not stock?' }))).toBe(false)
    expect(isNoMoreHere({ question: 'Which color for the contact page?', options: ['Green', 'Blue'], spoken: 'Green or blue?', message: 'Which color for the contact page, green or blue?' }, 'Which color for the content page, green or blue?')).toBe(false)
    for (const [there, here] of [['door A', 'door B'], ['the page that goes up', 'the page that goes down'], ['the product page', 'the production page'], ['the slide before lunch', 'the slide after lunch']]) {
      const asks_ = (what: string): Asks => ({ question: `Which color for ${what}?`, options: ['Green', 'Blue'], spoken: 'Green or blue?', message: `Which color for ${what}, green or blue?` })
      expect([here, isNoMoreHere(asks_(here!), asks_(there!).message), isNoMoreHere(asks_(there!), asks_(there!).message)]).toEqual([here, false, true])
    }
    expect(is(its('Which cookie should I stock tonight at 9 pm, walnut or lemon?', { question: 'Which cookie to stock tonight at 9 pm?' }))).toBe(false)
  })
  it('the way they took is the one that their words plainly pick, and no other', () => {
    const ways = ['Walnut (travels well)', 'Lemon (costs less)'], there = 'Prepare a snack card for the mountain tram.\nWhich cookies should I stock, walnut or lemon?'
    expect(['Walnut.', 'I am at the keyboard. Walnut cookies for the mountain tram. No tools or other steps.', 'I choose the walnut for the card.', 'Lemon, please.'].map((said) => optionSaid(ways, said, there))).toEqual([0, 0, 0, 1])
    for (const said of ['Not walnut.', 'Walnut or lemon?', 'Walnut for the tram, lemon for the card.', 'Go on.', "I don't like walnut.", 'Walnut if it is cheap.', 'Skip walnut.', 'Walnut is too expensive.', 'Avoid the walnut.', 'Walnut is out.', 'Bỏ walnut đi.', 'No walnut today.']) expect([said, optionSaid(ways, said, there)]).toEqual([said, undefined])
    // Also where the other agent had that word itself, and where they think again a sentence later.
    for (const said of ['Skip walnut.', 'Drop walnut.', 'Walnut is wrong.', 'Walnut. No, the other one.', 'Walnut. Never mind.', 'Walnut. No.', 'Walnut. Hold on.', 'Walnut. Not that one.', 'Remove walnut.', 'Reject walnut.', 'Walnut. I take that back.', 'Walnut. Hmm, hang on.', 'Walnut. Let me think.', 'Walnut is gone.', 'Walnut. Actually, wait.']) expect([said, optionSaid(ways, said, `3 tests were skipped, one was wrong, and I drop it.\n${there}`)]).toEqual([said, undefined])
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

describe('two agents that ask while neither has its answer', () => {
  const open = (question: string, options: string[], spoken: string): Decision => ({ ...answered({ question, options, spoken }), call: undefined, words: undefined, how: undefined, called: undefined })
  const Q = 'Dollars or euros for the demo?', ways = ['Dollars', 'Euros'], ready = 'The demo needs a currency.', money = open(Q, ways, 'The demo needs a currency. Dollars, or euros?')
  const second = (message: string, more: Partial<Asks> = {}): Asks => ({ question: Q, options: ways, spoken: 'Dollars, or euros?', message, ...more })
  it('ask one thing where they write the very same, and all there is to it stands in that', () => {
    for (const both of [`${ready} ${Q}`, `${ready}\n\n**${Q}**`]) expect(isOne(money, second(`${ready} ${Q}`), both)).toBe(true)
    expect(isOne(money, second(`${ready} ${Q}`, { options: ['Euros', 'Dollars'] }), `${ready} ${Q}`)).toBe(true)
  })
  it.each([
    ['one of them says more, though it is heard', 'Euros also bills the old orders.'], ['one of them says more', 'Both work.'],
  ])('and are asked each by itself where %s', (_, more) => {
    for (const [one, other] of [[`${more} ${ready} ${Q}`, `${ready} ${Q}`], [`${ready} ${Q}`, `${ready} ${Q} ${more}`]] as const) expect(isOne({ ...money, spoken: `${more} ${money.spoken}` }, second(other), one)).toBe(false)
  })
  // "Shall I do it?" is of the menu on the left there, and on the right here: told in a message before.
  it.each([
    ['Shall I do it?', 'Move the menu to the left?', ['Yes, do it', 'No, leave it'], 'The menu can go to the left. Do it?'],
    ['Shall I do it?', 'Do it?', ['Yes, do it', 'No, leave it'], 'Do it?'],
    ['Is that okay?', 'Is that okay?', ['Yes', 'No'], 'Is that okay?'],
    ['Shall I go on with the menu?', 'Go on with the menu?', ['Yes, on the left', 'Yes, on the right'], 'Go on with the menu?'],
    ['Làm luôn nhé?', 'Làm luôn nhé?', ['Có', 'Không'], 'Làm luôn nhé?'],
  ])('and so where what it is of stands elsewhere: %s (%s, %s)', (both, question, options, spoken) => {
    expect(isOne(open(question, options, spoken), { question, options, spoken, message: both }, both)).toBe(false)
  })
  it.each([
    ['1. Dollars\n2. Euros\nShall the demo use option 1?', '1. Euros\n2. Dollars\nShall the demo use option 1?'], ['Is this order fine for the page?\n- header\n- footer', 'Is this order fine for the page?\n- footer\n- header'],
  ])('and so where the same stands in another order', (one, other) => {
    const question = one.split('\n').find((line) => line.endsWith('?'))!, its = { question, options: ['Yes', 'No'], spoken: question }
    expect(isOne(open(question, its.options, question), { ...its, message: other }, one)).toBe(false)
    expect(isOne(open(question, its.options, question), { ...its, message: one }, one)).toBe(true)
  })
  // Found by the review: each of these had been one question, and one yes went to both.
  it.each([
    ['Shall the import run before the backup?', 'Shall the import run after the backup?'], ['Show the banner on phones?', 'Do not show the banner on phones?'], ['Should phone settings win over desktop?', 'Should desktop settings win over phone?'],
    ['Go on with plan A?', 'Go on with plan B?'], ['Should all buttons turn green?', 'Should some buttons turn green?'], ['Show the internal prices?', 'Show the international prices?'], ['Turn on 9 of them?', 'Turn on -9 of them?'],
    ['Cho chạy trước khi sao lưu nhé?', 'Cho chạy sau khi sao lưu nhé?'], ['Which one?', 'Which one, then?'],
  ])('are asked each by itself in other words: %s / %s', (one, other) => {
    const yesNo = ['Yes, do it', 'No, leave it']
    expect(isOne(open(one, yesNo, one), { question: other, options: yesNo, spoken: other, message: other }, one)).toBe(false)
    // Whatever the looks made of it.
    expect(isOne(open(one, yesNo, one), { question: one, options: yesNo, spoken: one, message: other }, one)).toBe(false)
  })
  it.each(['Whichever you choose, old invoices get rewritten.', 'Chọn xong thì em xoá luôn trang cũ.', 'Euros also rewrites the old invoices.', 'And shall I merge it?'])('and so where one of the two says more: %s', (more) => {
    for (const [one, other] of [[`${Q} ${more}`, Q], [Q, `${Q} ${more}`], [`${more} ${Q}`, Q], [Q, `${more}\n${Q}`]] as const) expect(isOne(money, second(other), one)).toBe(false)
  })
  it('and where a look read other ways, or neither asks in one question', () => {
    const all = `${ready} ${Q}`
    expect(isOne(money, second(all, { options: ['Dollars', 'Pounds'] }), all)).toBe(false)
    expect(isOne(money, second(all, { options: [...ways, 'Both'] }), all)).toBe(false)
    expect(isOne({ ...money, options: [...ways, 'Pounds'] }, second(all, { options: [...ways, 'Pounds'] }), all)).toBe(false)
    // One look left out a way that its agent wrote.
    const three = `${ready} Dollars, euros or pounds for the demo?`
    expect(isOne({ ...money, options: [...ways, 'Pounds'] }, second(three), three)).toBe(false)
    expect(isOne(money, second('Tell me the currency.'), 'Tell me the currency.')).toBe(false)
    expect(isOne(money, second(`${all} For the demo?`), `${all} For the demo?`)).toBe(false)
  })
  it('are all named, and undefined where there is no room for that: what decides it is never left out', () => {
    expect(askedOfAll(['Shop', 'Docs'], 'The demo needs a currency. Dollars, or euros?')).toBe('Shop and Docs ask the same. The demo needs a currency. Dollars, or euros?')
    expect(askedOfAll(['Shop', 'Docs', 'Site'], 'Dollars, or euros?')).toBe('Shop, Docs and Site ask the same. Dollars, or euros?')
    expect(askedOfAll(['Shop', 'Docs'], 'Bản mẫu cần loại tiền. Dùng đô la nhé?')).toBe('Shop và Docs hỏi cùng một câu. Bản mẫu cần loại tiền. Dùng đô la nhé?')
    expect(askedOfAll(['Shop', 'Docs'], 'The demo for the big customer from the fair needs a currency on every page, and euros also bills every old order again. Dollars, or euros?')).toBeUndefined()
  })
})

describe('the second of two that name the same ways, once the first is answered', () => {
  const price = { topic: 'Subscription price', question: 'Which subscription price is right?', options: ['9, as in the plan document', '12, as on the old site'], spoken: 'Subscription price: 9 or 12?' }
  it.each<[string, Partial<typeof price>, string | undefined]>([
    ['its own matter is said, small', {}, 'Billing, the subscription price: 9 too?'],
    ['a name stays one', { topic: 'Hue opening time', question: 'When do we open in Hue?', spoken: 'Hue opens at 8 or 10?', options: ['8 as the plan document says', '10 as in the mail'] }, 'Billing, Hue opening time: 8 too?'],
    ['in Vietnamese', { topic: 'Giá thuê bao', question: 'Giá thuê bao nào đúng?', spoken: 'Giá thuê bao là 9 hay 12 đô?', options: ['9 đô', '12 đô'] }, 'Billing, giá thuê bao: cũng 9 đô nhé?'],
    ['not where its matter has no name', { topic: undefined }, undefined],
    ['and what two of its ways differ in', { options: ['9, as in the plan document', '9, as on the old site'] }, 'Billing, the subscription price: 9, as in the plan document too?'],
    ['not where that is no breath', { topic: 'Subscription price of the plan that everybody at the summer fair has asked for' }, undefined],
    ['a yes sends the whole of it, so all but whose word it is by is said', { options: ['9, without the setup fee', '12, as on the old site'] }, 'Billing, the subscription price: 9, without the setup fee too?'],
    ['also what it adds from somewhere that the first did not know', { options: ['9, from the new contract', '12'] }, 'Billing, the subscription price: 9, from the new contract too?'],
    ['and what turns it round', { options: ['Not 9, take 12', 'It stays as it is'] }, 'Billing, the subscription price: Not 9, take 12 too?'],
  ])('%s', (_, more, says) => expect(askedWith('Billing', { ...price, ...more }, 0, '9 dollars, as the plan document says')).toBe(says))

  it.each([['Friday, in the hall', 'Friday, as in the plan document'], ['9, in euros', '9 dollars'], ['9 on trial', '9 a year']])('%s: is said whole where they answered "%s"', (way, answered) =>
    expect(askedWith('Billing', { ...price, options: [way, 'Neither'] }, 0, answered)).toBe(`Billing, the subscription price: ${way} too?`))
})

describe('two that name the same ways', () => {
  const PLAN = 'The plan document says the monthly plan is 9 dollars, the old site says 12. Is it 9 or 12?', BILL = 'Blocked on the monthly price. I found 12 on the old site and 9 in the plan document. Which is right?'
  const page = { options: ['9 dollars, as the plan document says', '12 dollars, as the old site says'] }, bill = { options: ['12, as on the old site', '9, as in the plan document'], message: BILL }
  it('are paired by what is each one\'s own', () => expect(sameWays(page, bill, PLAN)).toEqual([1, 0]))
  it.each<[string, { options: string[] }, string, typeof bill]>([
    ['a number differs', page, PLAN, { options: ['15, as on the old site', '9, as in the plan document'], message: BILL.replace('12', '15') }],
    ['one has a way more', page, PLAN, { ...bill, options: [...bill.options, 'Ask the shop owner'] }],
    ['a yes and a no are of what stands around them', { options: ['Yes, 9 dollars', 'No, 12 dollars'] }, PLAN, { ...bill, options: ['No, 12', 'Yes, 9'] }],
    ['there is little else that they share', { options: ['Blue', 'Green'] }, 'The button on the shop needs a color. Blue or green?', { options: ['Blue', 'Green'], message: 'The door is next. Blue or green?' }],
    ['one word sets them apart', { options: ['Blue', 'Green'] }, 'The kitchen wall needs paint, blue or green, both cans are in the shed. Which one?', { options: ['Blue', 'Green'], message: 'The hall wall needs paint, blue or green, both cans are in the shed. Which one?' }],
    ['that word stands before the very same question', { options: ['Friday', 'Saturday'] }, 'The poster needs the opening day of the spring fair. The mail says Friday, the calendar says Saturday. Which one?', { options: ['Friday', 'Saturday'], message: 'The poster needs the opening day of the autumn fair. The mail says Friday, the calendar says Saturday. Which one?' }],
    ['one of them asks two things', page, PLAN, { ...bill, message: `${BILL} And shall I send the receipts by mail?` }],
  ])('not where %s', (_, d, first, its) => expect(sameWays(d, its, first)).toBeUndefined())
})
