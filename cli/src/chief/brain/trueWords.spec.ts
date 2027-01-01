/** What the model says that is so by what code knows is said as it stands, and the model is asked once (trueWords.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'
import { givesView, hasItNow, tellsWhatWent, type Went, settlesOn } from './trueWords.js'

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
