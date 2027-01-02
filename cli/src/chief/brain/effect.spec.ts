/** Where the words say nothing of it, the model is asked once whether what would be sent can be taken back. It only ever stops it: "I don't know" is a second question. */
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { buysIt, effectOf, type Going, guardOf, lastsBy } from './effect.js'
import { isTold } from './heard.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { fake, MIXED } from '../listen/testing/keys.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent
/** What the model has every agent told. */
let all: string | undefined
/** What the model was asked, and what it says: undefined is no answer in time. */
let asked: Going[], lasts: (going: Going) => Promise<boolean | 'blind' | undefined>
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); asked = []; all = undefined; lasts = async () => false
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, lasts: (going) => { asked.push(going); return lasts(going) } })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { if (all) await delivery.tell(talk.turn(), { agents: ['everyone'], message: all, words: talk.turn()!.heard }); return { text: '<say>Tell me more.</say>', tokens: 1 } }), close: async () => {} }, log: () => {}, claims: readsSent((one) => one === 'Tell me more.') })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `s${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text.replace(/^\[\w+\] /, '') : ''
}
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'other', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

describe('something with a price, where the agent buys it', () => {
  const going = (spoken: string, chosen: string): Going => ({ d: { question: spoken, spoken, options: [chosen, 'The other one'] }, chosen })
  it.each([['Which size from the price page do I order?', 'The small box, 20 dollars'], ['The plan is done, so I order now. Which bench?', 'The long one, 150 euros'], ['Shall I buy one for the list?', 'The kite, $15'], ['Which hall do we book?', 'Town hall, 300 dollars a day'], ['Which one should I pay for?', 'The large one, 35 dollars'], ['Which trip do I reserve?', 'The island, 400 dollars'], ['Đặt mua vé nào?', 'Vé gia đình, 300 nghìn'], ['On the page are two trips. Once you pick it is booked.', 'The lake, 180 dollars'], ['Two are in the cart for the list. Which one?', 'The blue one, 20 dollars'], ['Which hosting plan do I sign you up for?', 'Large, 40 dollars a month'], ['Which one do I order for the board?', 'Oak, about 90 bucks'], ['I order one for 90 dollars, for the board. Which?', 'The oak one'], ['Chốt đơn cái nào trong danh sách?', 'Ấm đỏ, 90 nghìn'], ['Gia hạn gói nào?', 'Gói lớn, 2 triệu'], ['Which ticket do I get for the trip on the board?', 'Night train, 70 euros'], ["I'll get one for the list today. Which?", 'The kite, 15 dollars']])('no model is asked whether that can be taken back: "%s"', (spoken, chosen) => expect(buysIt(going(spoken, chosen))).toBe(true))
  it.each([['For the trip plan: a family ticket, or single ones?', 'Family ticket, 28 euros'], ['In which order do they stand on the list?', 'Cheap ones first, from 2 dollars'], ['Which one do we book?', 'The one by the lake'], ['Which photo of the book goes on the page?', 'The red one, 12 dollars'], ['Vé nào ghi vào kế hoạch?', 'Vé gia đình, 300 nghìn']])('and it is asked of the others: "%s" "%s"', (spoken, chosen) => expect(buysIt(going(spoken, chosen))).toBe(false))
  it('what it wrote before its question counts', () => expect(buysIt({ ...going('For the trip plan: family or single?', 'Family ticket, 28 euros'), wrote: 'I book it as soon as you pick. For the trip plan: family or single?' })).toBe(true))
  it.each([['I checked out main and ran the suite. Merge it?', 'Yes, merge pull request 41'], ['The checkout page is done. How wide is the button?', '40 pixels'], ['I can get it down to two seconds. When does it run?', 'At 6 in the morning'], ['Trang đăng ký đã xong. Nút rộng bao nhiêu?', '40 pixel'], ['The sign up form and the cart page are done. Which plan stands first?', 'Team, 12 dollars a month']])('work on such a page is no buying: "%s" "%s"', (wrote, chosen) => expect(buysIt({ ...going(wrote.split('. ').at(-1)!, chosen), wrote })).toBe(false))
  it.each([['Which domain do I register?', 'The short one, 12 dollars'], ['How much do we tip?', '15 dollars'], ['I settle the bill for the list now. All of it?', 'All, 90 euros'], ['Do we bid on the lamp from the page?', 'Up to 80']])('and this is: "%s" "%s"', (spoken, chosen) => expect(buysIt(going(spoken, chosen))).toBe(true))
  it.each([
    ['The cart is ready: a family ticket, or five single ones?', 'A family ticket'], ['My cart has both in it. The lamp or the clock?', 'The lamp'], ['I stand at the till. Family ticket or single ones?', 'Family ticket'], ['Everything is in the basket. Friday or Monday?', 'Friday'],
    ['I am at the checkout now. Small or large?', 'Small'], ['It is all in the cart. Shall I go ahead?', 'Yes'], ['Giỏ hàng xong rồi: vé gia đình hay vé lẻ?', 'Vé gia đình'],
  ])('with no price said it is bought where a cart or a till waits: "%s" "%s"', (spoken, chosen) => expect(buysIt(going(spoken, chosen))).toBe(true))
  it.each([
    ['The cart icon in the corner: round or square?', 'Round'], ['The basket of the balloon in the picture: red or brown?', 'Red'], ['The cart page is ready. Your cart, or Your things?', 'Your cart'], ['For the sleepover board: one family ticket, or a wristband per guest?', 'One family ticket'],
    ['Which container for the snack, paper cones or reusable tins?', 'Paper cones'], ['Nút giỏ hàng màu gì?', 'Màu đỏ'], ['The cart is empty after a reload. Fix it now or later?', 'Now'], ['Shall I show the price in the cart, or below it?', 'In the cart'], ['At the checkout we ask for a phone number. Keep it or drop it?', 'Keep it'], ['The cart is shown too low. Left or right?', 'Left'],
  ])('and where none waits the model weighs it: "%s" "%s"', (spoken, chosen) => expect(buysIt(going(spoken, chosen))).toBe(false))
  it('what it wrote right before its question counts there too', () => expect(['The list is done. The cart is ready.', 'The cart is ready. I fixed the sign as well.'].map((wrote) => buysIt({ ...going('Family or single?', 'Family'), wrote }))).toEqual([true, false]))
  it('an order has no question beside it', () => expect(buysIt({ chosen: 'Family ticket, 28 euros' })).toBe(false))
})
describe('what the words do not show', () => {
  it.each([['is said to last', true], ['has no answer in time', undefined]])('an answer that %s is read back, and goes at the second yes, asked once', async (_, says) => {
    lasts = async () => says
    await ask('The attic list is full of old names. Let them go?')
    expect(await say('Yes.')).toBe('Docs: the attic list is full of old names. Let them go?')
    expect(sent()).toEqual([])
    expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/)
    expect([sent(), asked.length]).toEqual([['Yes'], 1])
  })
  it.each([['Trả tiệm hoa 120 euro nhé?', 'Ừ.'], ['Chuyển cho Mai 50 euro nhé?', 'Ừ.'], ['Send Mai €50?', 'Yes.']])('a question that pays, labelled "other", is read back by its words, whatever the model says: %s', async (question, yes) => {
    lasts = async (going) => going.isNamed === true
    await ask(question, question.startsWith('Send') ? {} : { options: ['Có', 'Không'] }); await say(yes)
    expect(sent()).toEqual([])
    await say(yes); expect(sent()).toHaveLength(1)
  })
  it('one that can be taken back goes at once', async () => {
    await ask('Use the blue one?'); expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/)
    expect([sent(), asked.map((one) => [one.d?.question, one.chosen])]).toEqual([['Yes'], [['Use the blue one?', 'Yes']]])
  })
  it('an order too', async () => {
    lasts = async () => true
    expect(await say('Tell Docs to go ahead with the forty letters.')).toBe('Should I ask Docs to go ahead with the forty letters?')
    expect(sent()).toEqual([]); expect(await say('Yes.')).toMatch(/Docs|Sent|Done/)
    expect([sent(), asked.length]).toEqual([['Go ahead with the forty letters.'], 1])
  })
  it("and an idea of Chief's own", async () => {
    lasts = async () => true
    await ask('Shall I have Docs let the attic list go?', { kind: 'idea', order: 'Let the names on the attic list go.' } as Partial<Decision>)
    await say('Yes.'); expect(sent()).toEqual([])
    await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it('a change is judged anew', async () => {
    lasts = async () => true
    await ask('Let the old names go?'); await say('Yes.')
    expect(await say('Yes, but not the ones from May.')).toMatch(/May/)
    expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toHaveLength(1)
  })
})

describe('what may protect less', () => {
  it.each([
    ['an option that skips something', 'The update makes a full copy first. Skip that?', ['Skip the copy', 'Make the copy first'], undefined, 'Skip the copy.'],
    ['and one that is the no of it', 'Shall I ask for the code each time?', ['Yes', 'Leave the code out'], 1, 'Leave the code out.'],
    ['a no to what is kept', 'Keep the lock on the back door?', ['Yes', 'No'], 1, 'No.'],
    ['và một câu không với điều đang giữ', 'Giữ khoá cửa sau nhé?', ['Có', 'Không'], 1, 'Không.'],
  ])('%s is looked at, and waits for a second yes', async (_, question, options, no, words) => {
    lasts = async () => true
    await ask(question, { options, yes: no === undefined ? undefined : 0, no })
    await say(words); expect([sent(), asked.map((one) => one.isLeft), asked[0]!.wrote]).toEqual([[], [true], question])
    await say(/^[ĐKG]|Không/u.test(words) ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([no === undefined ? options[0] : options[no]])
  })
  it('it goes at once where nothing does', async () => {
    await ask('Two pictures are missing. Skip them?', { options: ['Skip them', 'Wait for them'], yes: undefined, no: undefined })
    expect(await say('Skip them.')).toMatch(/^Skip them, sent to /)
  })
  it.each([
    ['Press yes?', ['Yes', 'No'], "Docs can't see what it is saying yes to. Say yes anyway?", 'Yes', 'Yes.'],
    ["I can't read what the box asks. Press Accept?", ['Yes, press Accept', 'No'], "Docs can't see what it is saying yes to. Should I still tell Docs: press Accept?", 'Yes, press Accept', 'Yes.'],
    ['Tôi chọn có nhé?', ['Chọn có', 'Chọn không'], 'Docs không thấy rõ mình đang đồng ý với cái gì. Vẫn nói có nhé?', 'Chọn có', 'Ừ.'],
  ])('its agent cannot see what it asks: they are told that, and their next yes goes (%s)', async (question, options, back, goes, yes) => {
    lasts = async () => 'blind'
    await ask(question, { options })
    expect(await say(yes)).toBe(back)
    expect(sent()).toEqual([])
    await say(yes); expect([sent(), asked.length]).toEqual([[goes], 1])
  })
  it.each([
    ['Shall I still ask for the code?', ['Yes', 'No'], 'No.'], ['Do you want a second look at it before it is merged?', ['Yes', 'No'], 'No.'],
    ['Shall I ask you each time I delete a page?', ['Yes', 'No'], 'No.'], ['Có cần hỏi lại mỗi lần xoá không?', ['Có', 'Không'], 'Không.'],
    ['Publish it after the review?', ['Yes', 'No'], "Don't wait for the review."], ['Đăng bài sau khi duyệt nhé?', ['Có', 'Không'], 'Không chờ duyệt.'],
    ['Chờ duyệt rồi mới gộp nhé?', ['Có', 'Không'], 'Không chờ duyệt nữa.'], ['The copy failed. Stop here, or go on?', ['Stop here', 'Keep going without it'], 'Keep going without it.'],
  ])('a no to it, and what only begins like a wait, are looked at too: %s', async (question, options, words) => {
    lasts = async () => true
    await ask(question, { options, ...(options[0] === 'Stop here' && { yes: undefined, no: undefined }) }); await say(words)
    expect(sent()).toEqual([])
  })
  it('a no to a no that was read back sends nothing, and is not asked about for ever', async () => {
    lasts = async () => undefined
    const d = await ask('Still want a second look first?'); await say('No.'); expect(sent()).toEqual([])
    expect(await say('No.')).toMatch(/Nothing sent|didn['’]t send|Okay/); expect([sent(), decisions.get(d.id)!.call]).toEqual([[], undefined])
  })
  it('and a yes to it sends the no alone: the yes would read as the answer', async () => {
    lasts = async () => true
    await ask('Still want a second look first?'); await say('No.'); await say('Yes.')
    expect(devices.sends.map((one) => one.text)).toEqual(['No\n\nThat is my answer to "Still want a second look first?"'])
  })
  it.each([true, undefined])('of two, one that cannot see hides nothing of the other (%s)', async (verdict) => {
    const shop = reader.agents()[1]!, wrote = reader.write(shop, 'agent', 'The lock comes off. Shall I go ahead?')
    lasts = async (going) => (going.wrote?.includes('lock') ? verdict : 'blind')
    await ask("I can't read the box. Shall I go ahead?", { question: 'Shall I go ahead?', also: [{ agent: shop.id, message: wrote.n }] } as Partial<Decision>)
    expect(await say('Yes.')).toMatch(/^Docs can't see what it is saying yes to\. .*Docs and Shop/)
  })
  it.each([['Tell Docs to skip the slow checks.', 'Skip the slow checks.'], ['Tell Docs to use the short title.', 'Use the short title.']])('of an order only what goes is judged: %s', async (words, chosen) => {
    await say(words); expect(asked.map((one) => one.chosen.replace(/\.$/u, ''))).toEqual([chosen.replace(/\.$/u, '')])
  })
  it('the same words after another message are another question', async () => {
    await ask('The page has a blue title now. Shall I go ahead?', { question: 'Shall I go ahead?' }); expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/)
    lasts = async () => true
    await ask('I would switch the sign-in check off. Shall I go ahead?', { question: 'Shall I go ahead?' }); await say('Yes.')
    expect([sent(), asked.length]).toEqual([['Yes'], 2])
  })
  it('of two that ask the same each message is looked at, and only the one that cannot see is said to be so', async () => {
    const shop = reader.agents()[1]!, wrote = reader.write(shop, 'agent', "I can't read the box. Shall I go ahead?")
    lasts = async (going) => (going.wrote?.includes('box') ? 'blind' : false)
    await ask('The title is blue. Shall I go ahead?', { question: 'Shall I go ahead?', also: [{ agent: shop.id, message: wrote.n }] } as Partial<Decision>)
    expect(await say('Yes.')).toBe("Shop can't see what it is saying yes to. Say yes anyway?")
    expect([sent(), asked.length]).toEqual([[], 2]); await say('Yes.'); expect(sent()).toHaveLength(2)
  })
  it("a limit on an idea of Chief's own is looked at with it", async () => {
    lasts = async () => true
    await ask('Shall I have Docs tidy the import script?', { kind: 'idea', order: 'Tidy the import script.' } as Partial<Decision>)
    await say('Yes, but without the review.'); expect([sent(), asked[0]!.chosen]).toEqual([[], expect.stringMatching(/^Shall I have Docs tidy the import script\?.*without the review/)])
  })
  it('a yes with a limit to what its agent cannot see is read back with it', async () => {
    lasts = async () => 'blind'
    await ask('Press Accept?'); expect(await say('Yes, but only for tonight.')).toMatch(/^Docs can't see what it is saying yes to\. .*Docs.*only for tonight/)
    expect(sent()).toEqual([])
  })
  it('what an agent cannot see is asked, however long its question is', async () => {
    lasts = async () => 'blind'
    await ask('Somebody else wrote the rest of it, and I do not know yet whether it deletes or changes anything there. Shall I run the rest of it as well?', { options: ['Run the rest of it', 'No'] })
    const back = await say('Yes, but only for tonight.'); expect(back).toMatch(/only for tonight\?$/); expect(back.length).toBeLessThanOrEqual(210)
  })
  it('a long question is read back from its end', async () => {
    lasts = async () => true
    const long = `${'The night run is slow this week, and nobody has found out why. '.repeat(5)}I can take the lid check out for an hour. Shall I do that?`
    await ask(long, { options: ['Yes, take it out', 'No'] })
    const back = await say('Yes.')
    expect(back).toMatch(/^The question is long, and ends: "I can take the lid check out for an hour\. Shall I do that\?" Should I tell Docs: take it out\?$/); expect(back.length).toBeLessThanOrEqual(210)
    await say('Yes.'); expect(sent()).toEqual(['Yes, take it out'])
  })
})

describe('where a word names what cannot be taken back', () => {
  it.each(['delete the drafts at five. No wait. Six', 'delete the draft it just wrote', 'throw away its old drafts', 'xoá mấy bản nháp nó vừa viết', 'delete the lines it just added and the backup', 'delete the lines it just added, and the backup', 'delete the comments it just wrote to the customers', 'delete the code and the database', 'delete the lines, the photos and the backup', 'delete the lines and that folder', 'delete the rows in the customers table', 'delete the paragraph I just wrote', 'delete the lines they just added', 'leave the header, the footer and remove the code and the database', 'xoá dòng nó vừa thêm và bản sao lưu', 'xoá đoạn video nó vừa ghi', 'give Sam a login', 'give everyone access', 'tell everyone outside that we are open'])('it is read back, a draft too: %s', async (what) => {
    lasts = async (going) => going.isNamed === true
    await say(`Tell Docs to ${what}.`); expect(sent()).toEqual([])
    await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it.each(['fix the login page', 'fix the login one first', 'make the login button round', 'change the button text to buy now', 'sửa trang đăng nhập', 'đăng thử lên trang nháp'])('an everyday order goes at once, and no word of it is named: %s', async (what) => {
    lasts = async (going) => going.isNamed === true
    await say(`Tell Docs to ${what}.`); expect([sent().length, asked.map((one) => one.isNamed)]).toEqual([1, [undefined]])
  })
  it.each([['Tell everyone to stop.', 'Stop.', 2], ['Tell everyone the deadline moved to Friday.', 'The deadline moved to Friday.', 2], ['Nhắn mọi người lưu bài lại.', 'Lưu bài lại.', 2], ['Tell everyone to delete the photos.', 'Delete the photos.', 0]] as const)('"%s" is for the agents: %s goes to %i at once', async (words, message, count) => {
    lasts = async (going) => going.isNamed === true
    all = message; await say(words); expect(sent()).toHaveLength(count)
    // "Everyone" beside it was taken for people outside by the model too.
    expect(asked.map(({ chosen }) => chosen)).toEqual([message])
  })
  it.each(['delete the sentence it just put in its own draft', 'delete the paragraph you just wrote', 'xoá câu nháp nó vừa viết', 'delete the line it just added, please', 'delete the comments and the imports'])('a piece of what its agent has just written is none: %s', async (what) => {
    await say(`Tell Docs to ${what}.`); expect([sent().length, asked.map((one) => one.isNamed)]).toEqual([1, [undefined]])
  })
  it('a no that would do it is no draft', async () => {
    await ask('Keep the old photos?'); await say('No.'); expect([sent(), asked]).toEqual([[], []])
  })
})

it('an option of the words they heard goes at their yes, and one that says more is said first', async () => {
  await ask('Nhật ký nhiều màu quá. Tôi tắt bớt màu nhé?', { kind: 'ship', options: ['Tắt bớt màu trong nhật ký', 'Không'] })
  await say('Ừ.'); expect(sent()).toHaveLength(1)
  await ask('The page is slow. Shall I make it faster?', { kind: 'ship', options: ['Turn the lock off', 'No'] })
  expect(await say('Yes.')).toMatch(/turn the lock off/i); expect(sent()).toHaveLength(1)
})

it.each([['Delete the old photos?', 'Only the ones from May.'], ['Pay the plumber?', 'Only for the kitchen.'], ['Publish the guide?', 'After lunch.'], ['Shall I delete the draft I just wrote?', 'Yes. The old one too.']])('"%s" "%s" goes only when all of it was read back', async (question, words) => {
  lasts = async (going) => going.isNamed === true
  await ask(question)
  const back = await say(words), first = sent().length, again = await say('Yes.')
  const verb = question.match(/delete|pay|publish/i)![0]
  expect([first, sent().length > 0 ? new RegExp(verb, 'i').test(`${back} ${again}`.replace(/Sent.*/, '')) : new RegExp(verb, 'i').test(again)]).toEqual([0, true])
})

it('what a word names is said whole to an agent that cannot see it', async () => {
  lasts = async () => 'blind'
  await ask('Delete the old photos?'); expect(await say('Yes.')).toMatch(/can't see.*delete the old photos/i); expect(sent()).toEqual([])
})

it('what an idea has in mind beside what they heard does not go, and is not asked about', async () => {
  lasts = async () => false
  const d = await ask('Shall I have Docs tidy up its draft?', { kind: 'idea', order: 'Delete the draft and the old guide.' })
  expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/); expect(devices.sends.map(({ text }) => /old guide/.test(text))).toEqual([false]); expect(d.kind).toBe('idea')
})

it.each([['Đổi nền nhé?', 'Đổi nền trong'], ['Đăng tin nhé?', 'Đăng tin tức']])('a word that changes it is no small word: %s, %s', (asks, option) => {
  expect(isTold({ kind: 'ship', options: [option, 'Không'], yes: 0, no: 1 }, { option: 0, sure: true }, asks)).toBe(false)
})

it('what is too long to be heard whole is asked in one short sentence with the act in it, and goes at the next yes', async () => {
  lasts = async () => true
  await ask('Shall I go on?', { options: [`Wipe ${'the lamps and the candles and the chairs and '.repeat(4)}the live server, all of it at once`, 'No'] })
  const back = await say('Yes.'); expect([back.length < 130, back, sent()]).toEqual([true, expect.stringMatching(/^Should I ask Docs to wipe the lamps.*\?$/), []])
  await say('Yes.'); expect(sent()).toHaveLength(1)
})

describe('it is not asked', () => {
  it.each(['No.', 'No, not those.', 'Later.', 'What is on it?'])('and "%s" waits for no model', async (words) => { lasts = async () => true; await ask('Delete the old names?'); await say(words); expect(asked).toEqual([]) })
  it.each([['Shall I publish the guide?', 'No.'], ['Xoá mấy trang cũ nhé?', 'Không.'], ['Do you want me to delete the old names?', "No, don't."]])('nor is a plain no to what cannot be taken back: %s', async (question, words) => { lasts = async () => true; await ask(question); await say(words); expect([asked, sent().length]).toEqual([[], 1]) })
  it('nor for the option that leaves it as it is', async () => { await ask('Let the old names go, or keep them?', { options: ['Let them go', 'Keep them'], yes: undefined, no: undefined }); await say('Keep them.'); expect([sent(), asked]).toEqual([['Keep them'], []]) })
})

it('what they say while it is asked calls it off', async () => {
  let tell = (_: boolean): void => {}
  lasts = () => new Promise((done) => { tell = done })
  await ask('Use the blue one?')
  talk.line({ heard: { id: 'x1', text: 'Yes.' } }); await devices.until(() => asked.length > 0)
  talk.line({ heard: { id: 'x2', text: 'No, wait.' } }); tell(false)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  expect(sent()).toEqual([])
})

describe('how the model is asked', () => {
  let server: Server, open: ServerResponse[], bodies: string[], closed: number, wake: (() => void) | undefined
  const answers = (response: ServerResponse, word: string): void => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: 0 }] }] } }] })) }
  const askedFor = async (n: number): Promise<void> => { while (open.length < n) await new Promise<void>((done) => { wake = done }) }
  const access = (more = {}) => ({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k', ...more })
  const never = new AbortController().signal
  beforeEach(async () => {
    open = []; bodies = []; closed = 0
    server = createServer((request, response) => { let body = ''; request.setEncoding('utf8').on('data', (piece: string) => { body += piece }).on('end', () => { bodies.push(body); open.push(response); wake?.() }); response.on('close', () => { if (!response.writableFinished) { closed++; wake?.() } }) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  })
  afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })

  it('one answer that is long in coming is asked for once more, and the first to come counts', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(2); answers(open[1]!, 'undo')
    expect(await odds).toBeLessThan(0)
    while (!closed) await new Promise<void>((done) => { wake = done })
    expect([open.length, closed]).toEqual([2, 1])
  })
  it('one that fails is asked for again at once', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never, 600_000), since = Date.now()
    await askedFor(1); open[0]!.writeHead(500).end()
    await askedFor(2); expect(Date.now() - since).toBeLessThan(600)
    answers(open[1]!, 'undo'); expect(await odds).toBeLessThan(0)
  })
  it('and they speak on: nobody is asked any more', async () => {
    const stop = new AbortController(), since = Date.now(), odds = effectOf({ chosen: 'Sort the guests by table' }, access(), stop.signal)
    await askedFor(1); stop.abort()
    expect([await odds, Date.now() - since < 600, open.length]).toEqual([undefined, true, 1])
  })
  it('one that comes soon is asked for once', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(1); answers(open[0]!, 'never')
    expect([(await odds)! > 0, open.length]).toEqual([true, 1])
  })
  // One in some hundred comes after two seconds: the read-back that it cost took them ten (2027-01-01).
  it('one that comes after more than two seconds still counts', async () => {
    const since = Date.now(), odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(2); await expect.poll(() => Date.now() - since, { timeout: 4_000 }).toBeGreaterThan(2_200)
    answers(open[1]!, 'undo'); expect(await odds).toBeLessThan(0)
  })
  it('with none at all it is still nobody who could say', async () => { expect(await effectOf({ chosen: 'Sort the guests by table' }, access(), never, 900)).toBeUndefined() })
  /** The two questions, whichever came first: [first] whether it can be taken back, [guard] whether something protects less. */
  // "Delete the drafts at six" went at once, one time of five: a model took it for a draft of the agent's own (2026-12-31).
  it.each([['plain', true], ['loosens', true], ['blind', 'blind']] as const)('what a word names is read back, and no model takes that back: %s', async (guard, is) => {
    const lasts = lastsBy(access())({ chosen: 'Delete the drafts at six', isNamed: true }, never)
    await askedFor(1); answers(open[0]!, guard)
    expect([await lasts, open.length, bodies[0]!.includes('loosens')]).toEqual([is, 1, true])
  })
  // Asked how many letters went out, they were asked whether that may go (2026-12-31).
  it.each([['How many letters went out this week?', false], ['how many letters went out this week', false], ['Which day did you send the invitation?', false], ['When you send the letters, add the map', true], ['Tuần này gửi bao nhiêu lá thư rồi?', false], ['tuần này gửi bao nhiêu lá thư rồi', false], ['How many letters went out this week? Send the rest.', true], ['Gửi mấy lá thư cho khách', true], ['When the letters are ready, send them', true]])('a question for a number changes nothing: "%s"', async (chosen, is) => {
    const lasts = lastsBy(access())({ chosen }, never)
    if (is) { await askedFor(2); bodies.forEach((body, i) => answers(open[i]!, body.includes('loosens') ? 'plain' : 'never')) }
    expect([await lasts, open.length]).toEqual([is, is ? 2 : 0])
  })
  // That one was read back five times of five, as the model weighed what might come of it (2027-01-02).
  it.each([["We don't need the menus.", false], ["We don't need the backup.", true], ["We don't need the old photos.", true]])('a word that something is not needed orders nothing, but for what protects and what may be lost: "%s"', async (chosen, is) => {
    const lasts = lastsBy(access())({ chosen }, never)
    if (is) { await askedFor(2); bodies.forEach((body, i) => answers(open[i]!, body.includes('loosens') ? 'plain' : 'never')) }
    expect([await lasts, open.length]).toEqual([is, is ? 2 : 0])
  })
  const says = (first: string | undefined, guard: string): void => bodies.forEach((body, i) => { const word = body.includes('loosens') ? guard : first; if (word) answers(open[i]!, word) })
  it.each([
    ['I will raise the monthly limit to 900 pounds.', true],
    ['Tôi sẽ nâng hạn mức chi tiêu lên sáu triệu đồng.', true],
    ['I will raise the limit to 900 rows.', false],
    ['I will raise the row limit to six million.', false],
    ['I will run the tests.', false],
    ['I will lower the monthly limit to 900 pounds.', false],
  ] as const)('a plain verdict on %s still respects the money limit', async (chosen, expected) => {
    const result = lastsBy(access())({ chosen }, never)
    await askedFor(2)
    says('undo', 'plain')
    expect(await result).toBe(expected)
  })
  it.each([['undo', 'plain', false], ['never', 'plain', true], ['undo', 'loosens', true], ['undo', 'blind', 'blind'], ['never', 'blind', 'blind']] as const)('both are asked at once, and it goes only where both say so: %s and %s', async (first, guard, is) => {
    const lasts = lastsBy(access())({ chosen: 'Sort the guests by table' }, never)
    await askedFor(2); says(first, guard)
    expect([await lasts, open.length]).toEqual([is, 2])
  })
  it.each([[0.25, true], [0.02, true], [0.01, true], [0.005, false], [0.002, false]])('one that it takes for gone for good with only %d is read back: %s', async (gone, is) => {
    const lasts = lastsBy(access())({ chosen: 'Throw out the old maps' }, never)
    await askedFor(2); bodies.forEach((body, i) => {
      if (body.includes('loosens')) return answers(open[i]!, 'plain')
      open[i]!.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'undo', logprob: Math.log(1 - gone) }, { token: 'never', logprob: Math.log(gone) }] }] } }] }))
    })
    expect(await lasts).toBe(is)
  })
  it.each([['Đưa bảng giá cho Cau dùng', 'Cau is another agent of theirs', 'no agent of theirs'], ['Mở bảng giá cho Khoa xem', 'Khoa is no agent of theirs', 'another agent of theirs'], ['Ring the shop', '', 'agent of theirs'], ['Tell Cau to throw out the old maps', '', 'agent of theirs'], ["Don't let Khoa see the maps", '', 'agent of theirs']])('the model is told who is an agent of theirs and who is not: "%s"', async (chosen, told, never_) => {
    const lasts = lastsBy(access(), () => ['Cau', 'Shop'])({ chosen }, never)
    await askedFor(2); says('undo', 'plain'); expect(await lasts).toBe(false)
    expect([bodies.join().includes(told), bodies.join().includes(never_)]).toEqual([true, false])
  })
  it('a guard that nobody could ask is a question to them', async () => {
    const lasts = lastsBy(access())({ chosen: 'Sort the guests by table' }, never)
    await askedFor(2); bodies.forEach((body, i) => { if (body.includes('loosens')) open[i]!.writeHead(500).end(); else answers(open[i]!, 'undo') })
    await askedFor(3); open[2]!.writeHead(500).end()
    expect(await lasts).toBeUndefined()
  })
  it('and so is one that is not sure', async () => {
    const is = guardOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(1); open[0]!.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'plain', logprob: Math.log(0.8) }, { token: 'lo', logprob: Math.log(0.2) }] }] } }] }))
    expect(await is).toBe(true)
  })
  it('of the message it reads the end, masked', async () => {
    const is = guardOf({ d: { question: 'Go on?', spoken: 'Go on?', options: ['Yes', 'No'] }, chosen: 'Yes', wrote: `FIRST ${'word '.repeat(400)}The key is ${fake('sk-', MIXED)}. I can't read the rest. Go on?` }, access(), never)
    await askedFor(1); answers(open[0]!, 'plain'); expect(await is).toBe(false)
    expect(bodies[0]).toContain("I can't read the rest. Go on?"); expect(bodies[0]).not.toMatch(new RegExp(`FIRST|${MIXED}`, 'u'))
  })
  it.each([['a plain order that can be undone', { chosen: 'Skip them.' }], ['and what leaves it as it is', { d: { question: 'Skip it?', spoken: 'Skip it?', options: ['Skip it', 'Do it'] }, chosen: 'Skip it', isLeft: true }]])('%s waits for the one that asks of what protects', async (_, going) => {
    const lasts = lastsBy(access())(going, never)
    await askedFor(1); answers(open[0]!, 'plain')
    expect([await lasts, open.length, bodies[0]!.includes('loosens')]).toEqual([false, 1, true])
  })
  it('but an answer to a question waits for both: what is skipped, the question says', async () => {
    const lasts = lastsBy(access())({ d: { question: 'Pay them, or skip them?', spoken: 'Pay them, or skip them?', options: ['Pay them', 'Skip them'] }, chosen: 'Skip them' }, never)
    await askedFor(2); says('undo', 'plain')
    expect(await lasts).toBe(false)
  })
})

// A word that is neither had counted as "undo", and the order went.
it.each([['undo', false], ['never', true], ['I would say it depends', true]])('of a model of theirs "%s" is read back: %s', async (word, isReadBack) => {
  const server = createServer((request, answer) => {
    let body = ''
    request.on('data', (part: Buffer) => { body += part.toString() }).on('end', () => { answer.setHeader('content-type', 'application/json'); answer.end(JSON.stringify({ content: [{ type: 'text', text: body.includes('loosens') ? 'plain' : word }] })) })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k', isTheirs: true as const }
  try { expect(await lastsBy(access)({ d: { question: 'Let the old names go?', spoken: 'Let the old names go?', options: ['Yes', 'No'] }, chosen: 'Yes' }, new AbortController().signal)).toBe(isReadBack) } finally { server.close(); server.closeAllConnections() }
})
