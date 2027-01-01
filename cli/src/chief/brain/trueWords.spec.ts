/** What the model says that is so by what code knows is said as it stands, and the model is asked once (trueWords.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'
import { orderedOf, lastForSeveral, fellOf, givesView, hasItNow, isBack, leftToJudge, tellsNotWent, tellsWhatWent, type Went, settlesOn } from './trueWords.js'

const isQuote = (left: string): boolean => / says /.test(left)
const AT = new Date(2027, 0, 1, 10, 5).getTime(), TICKETS = ['One family ticket covering five guests.', 'A wristband per guest.']
const went = (who: string, words: string, after = 0, isThere = true): Went => ({ who, went: words, at: AT + after * 60_000, ago: 5 * 60_000, isThere })
const WENT = [went('Docs', 'Make the booklet eight pages, not ten.'), went('Site', 'Paint the sign red.', 1)], OF_BOOKLET = 'What did you tell Docs about the booklet?'

describe('what went, told as it went', () => {
  it.each([
    [OF_BOOKLET, 'I told Docs to make the booklet eight pages, not ten.'], [OF_BOOKLET, 'I told Docs to make the booklet eight pages.'], [OF_BOOKLET, 'To make the booklet eight pages, not ten.'], [OF_BOOKLET, 'At 10:05 I told Docs to make it eight pages, not ten.'], [OF_BOOKLET, 'A minute ago you had me tell Docs: make the booklet eight pages.'],
    ['What did you ask Site?', 'I asked Site to paint the sign red.'], ['Did you tell Site about the sign?', 'Yes, I told Site to paint it red.'], ['What exactly did you ask?', 'I asked Site to paint the sign red, in your words.'], ['What exactly did you ask?', 'To paint the sign red.'], ['What exactly did you ask?', 'You told me to ask Site to paint the sign red.'], ['What was Docs told?', 'Docs was told to make the booklet eight pages.'],
  ])('"%s" "%s"', (heard, one) => expect(tellsWhatWent(one, heard, WENT)).toBe(true))
  it.each([
    [OF_BOOKLET, 'Told Docs to make the booklet ten pages.'], [OF_BOOKLET, 'Told Site to make the booklet eight pages, not ten.'], [OF_BOOKLET, 'I told Docs to make the booklet ten pages.'], [OF_BOOKLET, 'I told Docs to make the booklet ten pages, not eight.'], [OF_BOOKLET, 'I told Docs to make the booklet eighteen pages.'], [OF_BOOKLET, 'I told Docs to make the booklet red.'], [OF_BOOKLET, 'I told Docs to make all the booklet eight pages.'], [OF_BOOKLET, 'I told Docs not to make the booklet eight pages.'],
    [OF_BOOKLET, 'I told Docs to make the booklet eight pages, and it did.'], [OF_BOOKLET, 'I told Site to make the booklet eight pages, not ten.'], [OF_BOOKLET, 'At 11:30 I told Docs to make it eight pages, not ten.'], [OF_BOOKLET, 'To paint the sign red.'], [OF_BOOKLET, 'Docs is on it.'], [OF_BOOKLET, 'I told Docs.'], ['What exactly did you ask?', 'To make the booklet eight pages, not ten.'],
    ['Did you tell Docs about the crates?', 'Yes, I told Docs.'], ['Did you tell Docs about the crates?', 'Yes, I told Docs about the crates.'], ['Did you tell Lamp about the sign?', 'Yes, I told Lamp about the sign.'], ['Did you ask Site about the sign?', 'Site has it.'], ['Did you ask Lamp about the sign?', 'Lamp has it.'], ['Did you ask Site about the crates?', 'Site has it.'], ['Did you tell Site?', 'Site has it.'], ['Did you tell Site?', 'Yes, I told Site.'], ['Did you ask Site about the sign?', 'Site has it, and the door is red too.'],
    ['Tell Site to paint the sign red.', 'I told Site to paint the sign red.'], ['Can you also tell Site to paint the sign red?', 'I told Site to paint the sign red.'], ['Should we tell Site to paint the sign red?', 'I told Site to paint the sign red.'], ['Could you ask Site about the sign?', 'Site has it.'], ['Is the sign red?', 'Site said the sign is red.'], ['Is the sign red?', 'To paint the sign red.'], ['Did you tell Site to paint the sign blue?', 'Site has it.'],
  ])('and no more than that: "%s" "%s"', (heard, one) => expect(tellsWhatWent(one, heard, WENT)).toBe(false))
  it.each(['Told Docs to make the booklet eight pages, not ten.', 'Just told Docs to make the booklet eight pages.', 'Asked Docs to make the booklet eight pages.'])('with no "I" in front as well: "%s"', (one) => expect(tellsWhatWent(one, OF_BOOKLET, WENT)).toBe(true))
  it.each([['Turn the banner off.', 'I told Site to turn the banner on.'], ['Use the second photo.', 'I told Site to use the first photo.'], ['Call at 5.', 'I told Site to call at 6.'], ['Move it from Friday to Monday.', 'I told Site to move it from Monday to Friday.'], ['Delete them, but only the ones from May.', 'I told Site to delete them.'], ['Do not paint the sign.', 'I told Site to paint the sign.'], ['Delete the old drafts.', 'I told Site to delete all the drafts.']])('"%s" is never told as "%s"', (words, one) => expect(tellsWhatWent(one, 'What did you tell Site?', [went('Site', words)])).toBe(false))
  it.each([['Order the crates, not before Monday.', 'What did you tell Site?', 'I told Site to order the crates.'], ['Publish the post, not now.', 'What did you tell Site?', 'I told Site to publish the post.'], ['Delete the drafts, not the ones from May.', 'What did you tell Site?', 'I told Site to delete the drafts.'], ['Do not order the crates before Monday.', 'Did you tell Site not to order the crates?', 'I told Site to order them before Monday.'],
    ["Don't delete the drafts.", 'Did you tell Site to delete the drafts?', 'Site has it.'], ['Make the booklet eight pages.', 'Did you tell Site to make the booklet eighteen pages?', 'Site has it.'], ['Move the call from Monday to Friday.', 'Did you tell Site to move the call from Friday to Monday?', 'Site has it.'], ['Order the crates.', 'Did Site get the crates?', 'Yes, Site has them.'], ['Do not delete the drafts.', "Did you tell Site don't delete the drafts?", 'I told Site to delete them.'], ["You mustn't delete the drafts.", "Did you tell Site you mustn't delete the drafts?", 'I told Site to delete them.'], ['Move the call from Monday to Friday.', 'Did you tell Site to move the call from Monday to Friday?', 'I told Site to move it to Monday.'], ['Send it to everyone, not Anna.', 'What did you tell Site?', 'I told Site to send it to everyone.'], ['Call them on Monday, not Friday.', 'What did you tell Site?', 'I told Site to call them on Monday.']])('a limit, a no and the way round stay: "%s" "%s" "%s"', (words, heard, one) => expect(tellsWhatWent(one, heard, [went('Site', words)])).toBe(false))
  it.each(['I just told Site to paint the sign red.', 'Just now I told Site to paint the sign red.', 'A minute ago I told Site to paint the sign red.'])('"%s" only where it was of late', (one) => expect([5, 60].map((ago) => tellsWhatWent(one, 'What did you tell Site?', [{ ...went('Site', 'Paint the sign red.'), ago: ago * 60_000 }]))).toEqual([true, false]))
  it.each(['What did you tell Docs in the end?', 'So what did you finally tell Docs?', 'What did you tell Docs again?'])('"%s" is of the last of it', (heard) => {
    const more = [...WENT, went('Docs', 'Make the booklet twelve pages.', 2)]
    expect(['I told Docs to make the booklet twelve pages.', 'To make the booklet twelve pages.', 'I told Docs to make the booklet eight pages, not ten.'].map((one) => tellsWhatWent(one, heard, more))).toEqual([true, true, false])
  })
  it('"again" of their yes or no question is no part of "what"', () => {
    expect(tellsWhatWent('Yes, I told Docs to make the booklet eight pages.', 'Did you tell Docs again?', [went('Docs', 'Make the booklet eight pages.', 1)])).toBe(false)
  })
  it('the last of it counts, and where that did not arrive or waits nothing is taken for so', () => {
    const more = [...WENT, went('Docs', 'Make the booklet twelve pages.', 2)], failed = [...WENT, went('Site', 'Fix the door.', 2, false)]
    expect([tellsWhatWent('I told Docs to make the booklet eight pages, not ten.', OF_BOOKLET, more), tellsWhatWent('I told Docs to make the booklet twelve pages.', OF_BOOKLET, more)]).toEqual([false, true])
    expect([tellsWhatWent('I told Site to paint the sign red.', 'What did you tell Site?', failed), tellsWhatWent('Site has it.', 'Did you tell Site about the door?', failed), tellsWhatWent('Site has it.', 'Did you tell Site about the sign?', failed)]).toEqual([false, false, false])
  })
})
describe('it has it, and is at it', () => {
  const OF_SIGN = 'Did you ask Site about the sign?', has = (one: string, heard = OF_SIGN, all = WENT, isAtWork = true): boolean => hasItNow(one, heard, all, () => (isAtWork ? 'signs and doors' : undefined))
  it.each(['Site has it and is at it now.', 'Yes, Site has it and is working on the sign now.', "Site has it, and says it's working on signs and doors.", "Site has it: it says it's working on the sign now.", 'Site has it and is on it.', 'Site has it and is at the sign now.', 'Site has it.', 'Yes, Site has it already.', 'Site got it, and is working on it.'])('"%s" is so', (one) => expect(has(one)).toBe(true))
  it.each(['Did you tell Site to paint the sign?', 'Have you asked Site about the sign?', 'And did you ask Site to paint the sign red?'])('to "%s" as well', (heard) => expect(has('Site has it and is at it now.', heard)).toBe(true))
  it('a time in the order is no limit to that', () => {
    const all = [went('Site', 'Run the tests again before lunch.')]
    expect([has('Site has it and is working on signs and tests now.', 'Did you ask Site about the tests?', all), has('Site has it.', 'Did you tell Site to run the tests again?', all), has('Site has it.', 'Did you tell Site to run the tests again after lunch?', all)]).toEqual([true, true, false])
  })
  it('at work only where its agent is', () => expect([has('Site has it and is at it now.', OF_SIGN, WENT, false), has('Site has it.', OF_SIGN, WENT, false)]).toEqual([false, true]))
  it('and at that only where nothing newer went there, and it went of late', () => {
    const later = [...WENT, went('Site', 'Fix the door.', 2)], long = WENT.map((one) => ({ ...one, ago: 20 * 3_600_000 }))
    expect([later, long].flatMap((all) => [has('Site has it and is at it now.', OF_SIGN, all), has('Site has it.', OF_SIGN, all)])).toEqual([false, true, false, true])
  })
  it.each(['Site has it and is working on the crates.', 'Site has it and is at the gate now.', "Site has it, and says it's working on the fence and the roof.", 'Site has it and is working on the blue sign now.'])('what it works on is what went, or its own work: "%s"', (one) => expect(has(one)).toBe(false))
  it.each<[string, string?]>([
    ['Site has it, and the door is red too.'], ['Site has it and is done.'], ['Site has it and has painted it.'], ['Site has it, and says it is working on it and told Docs.'], ['Site has it and is working on it, and Docs has it too.'], ['Site has them.'], ['Docs has it and is at it now.'], ['Site has the crates.'], ['I told Site, and it is at it now.'], ['Site has it, does it not?'],
    ['Site has it.', 'Did you ask Site about the crates?'], ['Site has it.', 'Did you tell Site?'], ['Site has it.', 'Did Site get the sign?'], ['Site has it.', 'Did you tell Site not to paint the sign?'], ['Site has it.', 'Can you ask Site about the sign?'], ['Site has it.', 'Is the sign red?'], ['Lamp has it.', 'Did you ask Lamp about the sign?'],
  ])('and no more than that: "%s" "%s"', (one, heard) => expect(has(one, heard)).toBe(false))
  it.each([['Do not paint the sign.', OF_SIGN], ['Make the booklet eight pages.', 'Did you tell Site to make the booklet eighteen pages?'], ['Move the call from Monday to Friday.', 'Did you tell Site to move the call from Friday to Monday?'], ['Paint the sign, but not today.', OF_SIGN], ['Keep the drafts, delete the photos.', 'Did you tell Site to delete the drafts?'], ['Move the Friday call to Monday.', 'Did you tell Site to move the Monday call to Friday?']])('a no, a limit and another number go to the judge: "%s" "%s"', (words, heard) => expect(has('Site has it.', heard, [went('Site', words)])).toBe(false))
  it('nor where the newest of it did not arrive', () => expect(has('Site has it.', OF_SIGN, [...WENT, went('Site', 'Make it blue instead.', 2, false)])).toBe(false))
})
describe('which would be better', () => {
  it.each([['Which would work better for a family with three kids?', 'The family ticket, since five guests get one predictable price.'], ['Which is cheaper?', 'The wristband, for two guests.'], ['What would you take?', 'The family ticket covers all five.'], ['What would be easier at the door?', 'A wristband per guest, as nobody has to count heads.']])('"%s" "%s"', (heard, one) => expect(givesView(one, heard, TICKETS, ['Shop'])).toBe(true))
  it.each([['The family ticket.', 'The family ticket it is.'], ['Which is better?', 'The family ticket it is.'], ['Which is better?', 'The family ticket, then.'], ['Can you take the family ticket?', 'The family ticket.'], ['Which is better?', 'The family ticket, and Shop has it.'], ['Which is better?', 'I told them the family ticket.'], ['Take the family ticket.', 'The family ticket, since it is one price.'],
    ['Which is better?', 'The family ticket is booked.'], ['Which is better?', 'The family ticket, so that is on its way.'], ['Did you send the family ticket?', 'Yes, the family ticket.'], ['Is the family ticket published?', 'Yes, the family ticket is published.'], ['Which one is published?', 'The family ticket.'], ['Which one did you send?', 'The family ticket.'], ['Which one went out?', 'The family ticket.'], ['Which is live?', 'The family ticket.'], ['Which is better?', 'The family ticket is chosen.'], ['Which is better?', 'The family ticket, and they have it.'], ['Which is better?', 'Sending the family ticket over.'], ['Which is better?', 'The family ticket, and they know.'], ['Which is better?', 'The family ticket is under way.'], ['Which is better?', 'The family ticket it will be.'], ['Which is better?', 'The family ticket will be used.'], ['Which is better?', 'The family ticket, and the order is in.']])('and no word that it was taken: "%s" "%s"', (heard, one) => expect(givesView(one, heard, TICKETS, ['Shop'])).toBe(false))
})

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, voices: number, asks: number, says: string[], judge: (one: string) => boolean
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(3_000)
  return devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 1, 10, 0) })
  const dir = folder(), book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  reader = new FakeReader(); devices = new FakeDevices(); voices = asks = 0; says = []; judge = () => true
  reader.add('Docs'); reader.add('Shop')
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => 3, orders: async () => false, delivery: openDelivery({ reader, decisions, devices }),
    session: { ask: async () => { const text = `<say>${says[Math.min(asks++, says.length - 1)] ?? ''}</say>`; return { text, tokens: 1, run: { out: text, ms: 1 } } }, close: async () => {} }, claims: readsSent((one) => judge(one)),
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('in the talk, where the judge takes all of it for a claim', () => {
  const told = async (): Promise<void> => {
    says = ['Noted.']
    await say('Tell Docs to make the booklet eight pages.')
    if (!devices.sends.length) await say('Yes.')
    expect(devices.sends).toHaveLength(1)
    await pass(60_000); asks = 0
  }
  it('what Docs was told is said as the model says it, and it is asked once', async () => {
    await told()
    says = ['I told Docs to make the booklet eight pages.', 'Something else.']
    expect([await say('What did you tell Docs about the booklet?'), asks]).toEqual(['I told Docs to make the booklet eight pages.', 1])
  })
  it('and so it is where an offer of its own is open', async () => {
    await told()
    says = ['Shall I ask Shop whether the crates are in?']
    await say('The crates should be here by now.')
    says = ['I told Docs to make the booklet eight pages.']
    expect(await say('And what did you tell Docs about the booklet?')).toContain('I told Docs to make the booklet eight pages.')
  })
  it('what did not go so is not', async () => {
    await told()
    says = ['I told Docs to make the booklet red.', 'Nothing of that went.']
    expect(await say('What did you tell Docs about the booklet?')).not.toMatch(/red/)
  })
  it('which would be better is answered with the pick and its reason, and the question is not read out again', async () => {
    const shop = reader.agents().find(({ name }) => name === 'Shop')!, spoken = 'For the sleepover board: one family ticket covering five guests, or a wristband per guest?'
    decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', spoken).n, question: 'A family ticket, or wristbands?', options: TICKETS, facts: [], spoken, pick: 0, why: 'x', topic: 'Sleepover board' })
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(3_000)
    asks = 0
    says = ['The family ticket, since five guests get one predictable price.', 'Something else.']
    expect([await say('Which would work better for a family with three kids?'), asks]).toEqual(['The family ticket, since five guests get one predictable price.', 1])
    expect(devices.sends).toEqual([])
  })
  const OF_BOOK = 'Did you tell Docs about the booklet?', HAS = 'Docs has it and is at it now.'
  it('"Docs has it and is at it now." is said as the model says it, where Docs works', async () => {
    await told()
    reader.agents().find(({ name }) => name === 'Docs')!.state = 'working'
    says = [HAS, 'Something else.']
    expect([await say(OF_BOOK), asks]).toEqual([HAS, 1])
  })
  it('and not where it rests, or where another order for it waits for their yes', async () => {
    await told()
    const docs = reader.agents().find(({ name }) => name === 'Docs')!
    docs.state = 'idle'; says = [HAS, 'Something else.']
    expect(await say(OF_BOOK)).not.toContain(HAS)
    docs.state = 'working'; asks = 0; says = ['Shall I ask Docs whether the booklet is done?']
    expect(await say('The booklet should be done by now.')).toMatch(/^Should I tell Docs/)
    asks = 0; says = [HAS, 'Something else.']
    expect(await say(OF_BOOK)).not.toContain(HAS)
  })
})

describe('a sentence that settles an open question sounds as if its agent had it', () => {
  const OPTIONS = ['The tall ladder', 'The dice close up', 'Ảnh cận hoa lan']
  it.each(['The dice close up it is.', 'The dice it is!', 'Going with the dice.', "We'll go with the tall ladder.", 'Okay, the dice.', 'The ladder, then.', 'Great, the tall ladder then.', 'Vậy là ảnh hoa lan.', 'Chốt ảnh cận hoa lan.', 'Được, ảnh hoa lan nhé.'])('"%s"', (one) => { expect(settlesOn(one, OPTIONS)).toBe(true) })
  it.each(['The dice close up is sharper.', 'The dice, then?', 'The dice close up.', 'Tomorrow it is.', 'Okay.', 'It is the ladder that costs more.', 'Window asks about the dice.', 'Then it waits for you.', 'Ảnh hoa lan nét hơn.'])('not "%s"', (one) => { expect(settlesOn(one, OPTIONS)).toBe(false) })
})

describe('what did not go, told as it is', () => {
  const ALL = ['Docs', 'Site', 'Lamp'], sent = [went('Docs', 'Make the booklet eight pages, not ten.'), { ...went('Site', 'Paint the sign red.', 1, false), isLost: true as const }]
  it.each([['Does Site have it?', 'The order never reached it.'], ['Does Site have it?', 'No, it never reached Site.'], ['Is the sign red yet?', "It didn't go through to Site."], ['What did you tell Lamp?', 'Nothing went to Lamp.'], ['Is the sign red yet?', 'The order never reached it.'],
    ['Site nhận chưa?', 'Lời đó chưa tới Site.'], ['Lamp nhận chưa?', 'Chưa gửi gì cho Lamp.']])('"%s" "%s" is so', (heard, one) => expect(tellsNotWent(one, heard, sent, ALL)).toBe(true))
  it.each([['Does Docs have it?', 'The order never reached it.'], ['Does Docs have it?', 'Nothing went to Docs.'], ['Does Site have it?', 'It never reached Site, so I told Lamp.'], ['Does Site have it?', 'It never reached Site and Docs.'], ['Does Site have it?', 'It reached Site.'], ['Does Site have it?', 'I told Site.']])('"%s" "%s" goes to the judge', (heard, one) => expect(tellsNotWent(one, heard, sent, ALL)).toBe(false))
  it.each([['Does Site have it?', 'Sorry, it never reached Site.'], ['What did you tell Lamp?', "I haven't told Lamp anything."], ['Lamp biết chưa?', 'Chưa nói gì với Lamp.'], ['Does Site have it?', 'It did not make it to Site.']])('"%s" "%s" is so too', (heard, one) => expect(tellsNotWent(one, heard, sent, ALL)).toBe(true))
  it.each(['Lamp did not go live.', 'Lamp has not sent the report.', 'Lamp never got the crates.', 'Lamp did not get paid.', 'Lamp chưa gửi báo cáo.', 'Lamp chưa nhận tiền.', 'The newsletter never went out.', 'The payment never went through.', 'I have sent it again since it never reached Site.', 'It never reached Site because I deleted it.', 'It never reached Site yet I sent it again.', 'It never went out (I deleted it).', 'The order that never reached it is done now.'])('"%s" is of something else, or says more', (one) => expect(tellsNotWent(one, 'How is Site doing?', sent, ALL)).toBe(false))
  it('of two that went to one agent, the one they ask about counts', () => {
    const two = [went('Site', 'Print the new map.'), { ...went('Site', 'Order the lamps.', 1, false), isLost: true as const }]
    expect([['Is the new map printed yet?', 'The order never reached it.'], ['Is the new map printed yet?', 'Site never got it.'], ['How is Site?', 'Site never got it.'], ['Did Site order the lamps?', 'The order never reached it.']].map(([heard, one]) => tellsNotWent(one!, heard!, two, ALL))).toEqual([false, false, false, true])
  })
  it.each([["Did Lamp's newsletter go out?", 'No, it never went out.'], ['Did the payment on Lamp go through?', "No, it didn't go through."], ['Has Lamp sent the report?', 'No, it was never sent.'], ['Did Lamp get the file from Site?', 'Lamp never got it.']])('"%s" "%s" may be of a thing, where nothing was sent', (heard, one) => expect(tellsNotWent(one, heard, sent, ALL)).toBe(false))
  it('what stands beside it is judged alone', () => {
    const fell = [{ who: 'Lamp', heard: 'Ask Site to publish the map and Lamp to publish the muffin menu.', t: '2027-01-01T05:00:00.000Z' }], isSo = (near: string, heard: string) => (part: string): boolean => tellsNotWent(part, heard, sent, ALL, [], { near, fell: () => fell })
    const one = 'Lamp says the draft is ready, but nothing was published — the order never reached it.'
    expect(leftToJudge(one, isSo(one, 'What happened to the muffin menu?'), isQuote)).toBe('Lamp says the draft is ready')
    expect(leftToJudge(one, isSo(one, 'What happened to the crates?'), isQuote)).toBe(one)
    expect(leftToJudge('The order never reached Lamp.', isSo('', 'Is the muffin menu out?'), isQuote)).toBe('')
  })
  it('and half of it that says nothing by itself is judged with the rest', () => {
    for (const one of ['Site did, nothing went to Lamp.', 'To Site, yes, but nothing went to Lamp.', 'Nothing was deleted, and nothing went to Lamp.']) expect(leftToJudge(one, (part) => part.includes('to Lamp'), isQuote), one).toBe(one)
  })
  it('a lost one tells nothing of another that they ask about', () => {
    const lost = [{ who: 'Lamp', went: 'Order the lids.', at: AT, ago: 1_000, isThere: false, isLost: true as const }]
    expect(tellsNotWent('Lamp never got it.', 'So where does Lamp stand with the map?', lost, ALL, ['Lamp'])).toBe(false)
    expect(tellsNotWent('Lamp never got it.', 'Did that reach Lamp?', lost, ALL, ['Lamp'])).toBe(true)
  })
  it.each([
    ['Tell Lamp to print the map that Site made.', ['Lamp']], ['Tell Site that Lamp is printing the map.', ['Site']], ['Ask Lamp whether Site is done.', ['Lamp']], ['Tell Site to clean the lamp.', ['Site']], ['Nhắn Site là Lamp đang in bản đồ.', ['Site']],
    ...['Tell Site to ask Lamp for the map.', 'Tell Site Lamp is printing the map.', 'Tell Site to let Lamp know when it is done.', 'Tell Site I will tell Lamp myself.', 'Tell Site to get the lamp ready.', 'Tell Site I want Lamp to print it first.', 'Tell Site not to tell Lamp.',
      'Tell Site to send it to Docs and Lamp to read.', 'Nhắn Site gửi bản đồ cho Lamp.', 'Nhắn Site Lamp đang in bản đồ.', 'Nhắn Site bảo Lamp in bản đồ.', 'Bảo Site hỏi Lamp về bản đồ.'].map((heard) => [heard, ['Site']] as [string, string[]]),
    ['Ask Lamp to print the map and Site to fold it.', ['Lamp', 'Site']], ['Could you please tell Lamp, Site and Docs to stop at five?', ['Docs', 'Lamp', 'Site']], ['Tell Lamp to wait. Tell Site to go on.', ['Lamp', 'Site']],
    ['Tell Lamp and Site to close at five.', ['Lamp', 'Site']], ['Tell Lamp to wait, and ask Site to go on.', ['Lamp', 'Site']], ['I want Lamp to print it, and Site to fold it.', ['Lamp', 'Site']], ['Bảo Lamp in bản đồ và bảo Site gấp lại.', ['Lamp', 'Site']],
  ])('"%s" is for %s', (heard, who) => { expect(orderedOf(heard, ALL).sort()).toEqual(who) })
  it('the longer name is not the shorter one', () => { expect(orderedOf('Tell Lamp Two to print the map.', ['Lamp', 'Lamp Two'])).toEqual(['Lamp Two']) })
  it('nor did one that had gone before, in the same words', () => {
    const t = new Date(AT).toISOString(), later = new Date(AT + 60_000).toISOString(), heard = 'Tell Lamp to print the map.'
    expect(fellOf([{ t, heard, said: '', sent: [{ agent: 'Lamp', ok: true, went: 'Print the map.' }] }, { t: later, heard, said: '' }] as never, (id) => id, ALL, AT + 120_000)).toEqual([])
  })
  it.each([
    ['Lamp never got it.', 'So where does Lamp stand with the map?', 'Tell Lamp to print the map.', ['Lamp'], false], ['Lamp never got it.', 'So where does Lamp stand with the map?', 'Tell Lamp to print the map.', [], true],
    ['No, it never went out.', 'Did the sign from Site go out to the printer?', 'Tell Site to paint the sign.', [], false], ['It was never sent.', 'Is the sign at Site sent to the printer?', 'Tell Site to paint the sign.', [], false],
  ])('"%s" to "%s", with "%s" gone nowhere', (one, heard, order, ever, isSo) => {
    expect(tellsNotWent(one, heard, [], ALL, ever, { fell: () => [{ who: orderedOf(order, ALL)[0]!, heard: order, t: '' }] })).toBe(isSo)
  })
  it('and who was written to since by hand did not fall', () => {
    const t = new Date(AT).toISOString(), heard = 'Tell Site to wait and Lamp to go on.', past = [{ t, heard, said: '', sent: [{ agent: 'Site', ok: true, went: 'Wait.' }] }]
    expect(fellOf(past as never, (id) => id, ALL, AT + 60_000)).toEqual([{ who: 'Lamp', heard, t }])
    expect(fellOf(past as never, (id) => id, ALL, AT + 60_000, () => new Date(AT + 30_000).toISOString())).toEqual([])
  })
  it('an order with two in it fell for the one that got nothing', () => {
    const t = new Date(AT).toISOString(), heard = 'Ask Site to publish the map and Lamp to publish the muffin menu.', past = [{ t, heard, said: '', sent: [{ agent: 'Site', ok: true, went: 'Publish the map.' }] }]
    expect(fellOf(past as never, (id) => id, ALL, AT + 60_000)).toEqual([{ who: 'Lamp', heard, t }])
    // Read back first: one of the two went with their yes, a moment later.
    const later = new Date(AT + 5_000).toISOString(), two = [{ t, heard, said: '' }, { t: later, heard: 'Yes.', said: '', sent: [{ agent: 'Site', ok: true, went: 'Publish the map.' }] }]
    expect(fellOf(two as never, (id) => id, ALL, AT + 60_000)).toEqual([{ who: 'Lamp', heard, t }])
    expect(lastForSeveral(two as never, ALL, AT + 60_000)?.who.sort()).toEqual(['Lamp', 'Site'])
  })
  it('nor of one that was told beside an order', () => expect(tellsNotWent('Nothing went to Lamp.', 'Is Lamp in the picture?', sent, ALL, ['Lamp'])).toBe(false))
  it('nor where nobody is named and the last did arrive, or nothing went at all', () => { expect(tellsNotWent('The order never reached it.', 'Is it done?', sent.slice(0, 1), ALL)).toBe(false); expect(tellsNotWent('The order never reached it.', 'Is it done?', [], ALL)).toBe(false) })
  it.each(['Back on, and listening.', 'Speaking up again.', 'Good, back with you.', "I'm here again.", "I'm back, go ahead.", 'I can talk again.', "Hi, I'm back.", 'Em đây.', 'Dạ, em nghe.', "I'm listening again.", 'The quiet is over.', 'Nói lại đây.', 'Em nghe đây.'])('"%s" says that the quiet is over', (one) => expect(isBack(one, ALL)).toBe(true))
  it.each(['Back on, and Docs has it.', 'I am back, and I sent it.', 'Listening, and the folders are deleted.', 'Back to eight pages.', 'Done.', 'I told them you are back.', 'The page is back online.', 'It is back on.', 'It is back on now.', 'All is back on again.', 'Em nói lại rồi.'])('"%s" says more', (one) => expect(isBack(one, ALL)).toBe(false))
})
