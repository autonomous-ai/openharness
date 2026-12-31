import { describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { stamp, writeSection, type Left } from './page.js'
import { gathered, leftIn, moreOf, stretchIn, stretchLines, stretchSaid, type StretchAsked } from './stretch.js'
import { folder } from './testing/fakes.js'

// A Tuesday, half past two.
const NOW = new Date(2026, 11, 29, 14, 30).getTime()
const MINUTE = 60_000, HOUR = 60 * MINUTE
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString()
const at = (hour: number, minute = 0, day = 29): number => new Date(2026, 11, day, hour, minute).getTime()

/** A page as Think writes it: each point with the minutes since its message. */
const pageOf = (lines: Record<string, Array<[string, number]>>): string => Object.entries(lines).reduce((page, [name, points]) => {
  const done = writeSection(page, name, points.map(([text, minutes]) => `${text} (${stamp(NOW - minutes * MINUTE)})`), NOW)
  if (!done.ok) throw new Error(done.why)
  return done.page
}, '')
const left = (project: string, text: string, minutes: number): Left => ({ at: ago(minutes), project, text })
const waits = (agent: string, topic: string | undefined, minutes: number, more: Partial<Decision> = {}): Decision => ({ id: `d-${agent}`, agent, t: ago(minutes), question: 'Which one?', options: ['Yes', 'No'], ...(topic && { topic }), ...more } as Decision)
const asked = (more: Partial<StretchAsked> = {}): StretchAsked => ({
  stretch: stretchIn('Anything in the last hour?', NOW)!, page: '', left: [], open: [], nameOf: (id) => id, isCovered: () => false, topicOf: ({ topic }) => topic, before: [], behind: { agents: 0, starting: false }, now: NOW, ...more,
})
const say = (more: Partial<StretchAsked> = {}): string | undefined => stretchSaid(asked(more))?.text

describe('the stretch of time they ask about', () => {
  it.each<[string, number, number?]>([
    ['Anything in the last hour?', NOW - HOUR], ['What happened in the last hour?', NOW - HOUR], ['Any news from the past hour?', NOW - HOUR], ['What did I miss in the last two hours?', NOW - 2 * HOUR],
    ['Anything new in the last half hour?', NOW - 30 * MINUTE], ['anything in the last half an hour', NOW - 30 * MINUTE], ['What was done in the last 20 minutes?', NOW - 20 * MINUTE], ['What changed over the last couple of hours?', NOW - 2 * HOUR],
    ['Anything in the last hour and a half?', NOW - 90 * MINUTE], ['Okay Chief, catch me up on the last three hours.', NOW - 3 * HOUR], ['Did anything happen in the past few hours?', NOW - 3 * HOUR],
    ['What happened this morning?', at(0), at(12)], ['Anything new this morning?', at(0), at(12)], ['What got done this morning?', at(0), at(12)], ['This morning, what happened?', at(0), at(12)], ['What did they do this morning?', at(0), at(12)],
    ['Give me a quick recap of this morning.', at(0), at(12)], ['Can you give me a summary of today?', at(0)], ['What did I miss while I was at lunch?', at(11, 30)], ["What's happened in the last hour?", NOW - HOUR], ['Is there anything new from this morning?', at(0), at(12)],
    ["What's happened so far today?", at(0)], ["What's been going on in the last hour?", NOW - HOUR], ['Hi Chief, anything in the last hour?', NOW - HOUR], ['Um, anything in the last hour?', NOW - HOUR], ['What came up in the last hour?', NOW - HOUR],
    ['What got shipped today?', at(0)], ['Anything in the last hour or two?', NOW - 2 * HOUR], ['Anything since I had lunch?', at(11, 30)], ['What happened during lunch?', at(11, 30)], ['Anything since midnight?', at(0)],
    ['Did they finish anything today?', at(0)], ['Tell me what happened this morning.', at(0), at(12)], ['Can you catch me up on this morning?', at(0), at(12)], ['Anything I should know from the last hour?', NOW - HOUR],
    ['Anything since 9 a.m.?', at(9)], ['Anything since nine a.m.?', at(9)], ['Anything since 9:00?', at(9)], ['Anything since 9:05?', at(9, 5)], ['Anything since 9:00 a.m.?', at(9)], ['Anything since 1 p.m.?', at(13)],
    ['Did I miss anything in the last hour?', NOW - HOUR], ['Has anything come up in the last hour?', NOW - HOUR], ['Has anything been finished since lunch?', at(11, 30)], ['Has anything happened in the last hour?', NOW - HOUR], ['Has anything changed since lunch?', at(11, 30)],
    ['Is anything new since lunch?', at(11, 30)], ['Have there been any updates today?', at(0)], ['Was anything finished this morning?', at(0), at(12)], ['What did we get done today?', at(0)], ['What has everyone been working on this morning?', at(0), at(12)],
    ['Can I get a summary of the last hour?', NOW - HOUR], ['Tell me everything that happened today.', at(0)], ['Let me know what happened this morning.', at(0), at(12)], ['What about the last hour?', NOW - HOUR], ['What has been going on this morning?', at(0), at(12)],
    ['What came in today?', at(0)], ['Update me on this morning.', at(0), at(12)], ['Anything since 0:15?', at(0, 15)],
    ['Anything this afternoon?', at(12)], ['What happened today?', at(0)], ['What did they finish today?', at(0)],
    ['Anything since lunch?', at(11, 30)], ['Anything new since I went to lunch?', at(11, 30)], ['What happened after lunch?', at(11, 30)], ['What did I miss since noon?', at(12)], ['What is new since this morning?', at(0)],
    ['Anything since nine?', at(9)], ['Anything since 2?', at(14)], ['What happened since 1:15?', at(13, 15)], ['Anything since 9 am?', at(9)], ['What changed since 3 pm?', at(15, 0, 28)], ['Anything new since yesterday?', at(0, 0, 28)], ['What did I miss since last night?', at(17, 0, 28)],
  ])('%s', (heard, from, to) => {
    const its = stretchIn(heard, NOW)
    expect([its?.from, its?.to]).toEqual([from, to])
  })

  // How something is now, one project's work, their own doing, an order, or a time that is not a stretch: as before.
  it.each(['How is everything?', 'What did I miss?', 'Anything new?', 'What is going on this morning?', 'How did it go this morning?', 'What did I decide this morning?', 'What did I do today?', 'What have I done today?', 'What did you do this morning?',
    'What did Docs do in the last hour?', 'Did the order page go live this morning?', 'Tell Docs to stop this afternoon.', 'Something happened this morning.', 'Is it done this morning?', 'What happened last week?', 'What happened in November?', 'What happened yesterday?', 'What happens this afternoon?',
    'What is new since the last release?', 'Is anything due today?', 'How many orders came in this morning?', 'Anything new for the last hour of the show?', 'Sáng nay có gì?', 'The last hour was quiet.',
    'Can you tell the team what changed today?', 'Can you tell everyone what is new today?', 'Can you give everyone a summary of today?', 'What should we do this afternoon?', 'Is there anything I should do today?', 'Anything I need to do this afternoon?',
    'What needs to get done today?', 'Are they done for today?', 'Did they get my update today?', 'Did they finish today?', 'What happened this morning was bad.', 'How about this afternoon?', 'What about today?', 'How about the last hour?', 'Update me this afternoon.', 'Give me a summary this evening.', 'Can you catch me up this afternoon?', 'Did anything go wrong in the last hour?', 'Is anything broken today?', 'What is broken this morning?', 'What broke today?'])('%s is none', (heard) => {
    expect(stretchIn(heard, NOW)).toBeUndefined()
  })

  it('is none where that part of the day has not come', () => {
    expect(stretchIn('Anything this afternoon?', at(9))).toBeUndefined()
    expect(stretchIn('Anything since lunch?', at(9))).toBeUndefined()
    expect(stretchIn('What happened this morning?', at(9))).toEqual({ from: at(0), said: 'this morning' })
  })
})

describe('what is told of it', () => {
  it('is what is done and gone from the page within the hour', () => {
    expect(say({ page: pageOf({ Shop: [['The menu page is drawn', 200]] }), left: [left('Docs', 'The guide is finished', 20)] })).toBe('Docs: the guide is finished.')
  })

  it('is nothing from before the stretch, on the page or gone from it', () => {
    const page = pageOf({ Shop: [['The menu page is live', 61]], Garden: [['The plant list is ready', 10]] })
    expect(say({ page, left: [left('Docs', 'The guide is finished', 90)] })).toBe('Garden: the plant list is ready.')
    expect(say({ page, open: [waits('Bakery', 'Flour price', 75)] })).toBe('Garden: the plant list is ready. One thing still waits for you.')
    // And nothing from after one that is over.
    const morning = stretchIn('What happened this morning?', NOW)!
    expect(say({ stretch: morning, page: pageOf({ Shop: [['The menu page is live', 5]], Garden: [['The plant list is ready', 200]] }) })).toBe('Garden: the plant list is ready.')
  })

  it('is told once where the page and what left it both have it, in the same words or in others', () => {
    const page = pageOf({ Docs: [['The guide is finished and sent', 10]] })
    expect(say({ page, left: [left('Docs', 'The guide is finished', 20)] })).toBe('Docs: the guide is finished and sent.')
    expect(say({ page, left: [left('docs', 'The guide is finished and sent', 10), left('Docs', 'The guide is finished', 20), left('Docs', 'The guide is finished', 25)] })).toBe('Docs: the guide is finished and sent.')
    // Another project's is another thing.
    expect(say({ page, left: [left('Shop', 'The guide is finished', 20)] })).toBe('Docs: the guide is finished and sent. Shop: the guide is finished.')
  })

  it('is said to be nothing new where that is so, with how many still wait', () => {
    expect(say()).toBe('Nothing new in the last hour.')
    expect(say({ stretch: stretchIn('What happened this morning?', NOW)! })).toBe('Nothing new this morning.')
    expect(say({ stretch: stretchIn('Anything since I went to lunch?', NOW)! })).toBe('Nothing new since lunch.')
    expect(say({ open: [waits('Shop', 'Phone prices', 300), waits('Docs', 'Guide title', 300)] })).toBe('Nothing new in the last hour. Two things still wait for you.')
    // With agents not read yet that is not known.
    expect(say({ behind: { agents: 5, starting: false } })).toBe('Nothing new so far in the last hour. I am still reading 5 of your agents.')
  })

  it('is three things of five, what needs them first, then what is done, then what is stuck, and how many more', () => {
    const page = pageOf({ Garden: [['Stuck: the gate fails to open', 5]], Docs: [['The guide is finished', 30]], Porch: [['The roof plan is being drawn', 2]], Bakery: [['The oven list is being written', 3]] })
    expect(say({ page, open: [waits('Shop', 'Phone prices', 40)] })).toBe('Shop asks about phone prices and waits for you. Docs: the guide is finished. Garden: the gate fails to open. Two more besides.')
  })

  it('says that something is stuck among what it leaves out', () => {
    const page = pageOf({ Garden: [['Stuck: the gate fails to open', 5]], Docs: [['The guide is finished', 30]], Porch: [['The roof plan is done', 2]], Bakery: [['The oven list is ready', 3]] })
    expect(say({ page })).toBe('Porch: the roof plan is done. Bakery: the oven list is ready. Docs: the guide is finished. One more has trouble.')
    expect(say({ page, open: [waits('Shop', 'Phone prices', 40)] })).toMatch(/ Two more, and one of those has trouble\.$/)
  })

  it('is no old news: what they were told of it is not told again, and the rest is, when they ask', () => {
    const page = pageOf({ Garden: [['Stuck: the gate fails to open', 20]], Docs: [['The guide is finished', 30]], Porch: [['The roof plan is being drawn', 22]], Bakery: [['The oven list is being written', 23]] }), open = [waits('Shop', 'Phone prices', 40)]
    const first = say({ page, open })!, before = [{ t: ago(2), heard: 'Anything in the last hour?', said: first }]
    expect(moreOf('What else?', before, NOW)).toMatchObject({ isMore: true, said: 'in the last hour' })
    expect(say({ page, open, before, stretch: moreOf('What are the other two?', before, NOW)! })).toBe('Porch: the roof plan is being drawn. Bakery: the oven list is being written.')
    expect(say({ page, open, before })).toBe('Porch: the roof plan is being drawn. Bakery: the oven list is being written. One thing still waits for you.')
    // Once nothing is left, "what else" is of what waits, as ever; so it is after anything else, and in another talk.
    const all = [...before, { t: ago(1), heard: 'What else?', said: 'Porch: the roof plan is being drawn. Bakery: the oven list is being written.' }]
    expect(moreOf('What else?', all, NOW)).toBeUndefined()
    expect(moreOf('What else?', [{ t: ago(2), heard: 'How is everything?', said: 'Fine. Two more besides.' }], NOW)).toBeUndefined()
    expect(moreOf('What else?', [{ ...before[0]!, t: ago(30) }], NOW)).toBeUndefined()
    expect(moreOf('And the shop?', before, NOW)).toBeUndefined()
    expect(moreOf('What else?', [], NOW)).toBeUndefined()
    expect(say({ page, open, before: all })).toBe('Nothing new in the last hour. One thing still waits for you.')
  })

  // What left the page is told as done, and never as how something is.
  it('takes nothing for stuck, waiting or under way that left the page, nor for done what is stuck there since', () => {
    expect(say({ left: [left('Garden', 'Stuck: the gate fails to open', 20), left('Shop', 'The prices wait for your word', 20), left('Docs', 'The guide is being written', 20), left('Docs', 'Mia is choosing a cover', 20), left('Porch', 'Working on the roof plan', 20)] })).toBe('Nothing new in the last hour.')
    expect(say({ page: pageOf({ Garden: [['Stuck: the gate fails to open again', 5]] }), left: [left('Garden', 'The gate is ready', 20)] })).toBe('Garden: the gate fails to open again.')
  })

  // Things of one project that say nearly the same are still two: each has its own number, its own language, its own place.
  it.each([
    ['The menu page is live in French', 'The menu page is live in Spanish', 200], ['The menu page is live in French', 'The menu page is live in Spanish', 10], ['The menu page is live', 'The menu page is live on the test site', 600],
    ['Step 2 is done', 'Step 3 is done', 10], ['Part two of the guide is finished', 'Part three of the guide is finished', 10], ['The menu page is live', 'The contact page is drawn', 5],
  ])('tells "%s" beside "%s"', (gone, stands, minutes) => {
    expect(say({ page: pageOf({ Shop: [[stands, minutes]] }), left: [left('Shop', gone, 20)] })).toContain(`Shop: ${gone[0]!.toLowerCase()}${gone.slice(1)}.`)
  })
  it.each([
    ['The menu page is live', 'The menu page is taken down again', 'Shop: the menu page is taken down again.'], 
    ['Working on the menu page', 'The menu page is live', 'Shop: the menu page is live.'], ['The menu page is live', 'The menu page is being taken down', 'Shop: the menu page is being taken down.'], ['The menu page is live', 'The menu page was rolled back', 'Shop: the menu page was rolled back.'],
    // Done for a part of it, or for more, is another thing that is done.
    ['The guide is finished', 'The pictures for the guide are drawn', 'Shop: the pictures for the guide are drawn. Shop: the guide is finished.'], ['The menu page is live', 'The prices on the menu page are checked', 'Shop: the prices on the menu page are checked. Shop: the menu page is live.'],
    // What comes next on it takes nothing back.
    ['The guide is finished', 'Next: pictures for the guide', 'Shop: the guide is finished. Shop: next, pictures for the guide.'],
  ])('of "%s", gone, and "%s", there now, what is so', (gone, stands, heard) => {
    expect(say({ page: pageOf({ Shop: [[stands, 5]] }), left: [left('Shop', gone, 20)] })).toBe(heard)
  })
  // Code says only what is surely so. Of the rest it never says "nothing new": the model reads it, beside what there is now.
  it.each(['The guide went to the printer', 'The order page moved to the new server', 'Docs picked the blue cover', 'The old shop page is removed', 'The guide is finished, with no errors left', 'The read-only page is live', 'The second half of the guide is finished', 'The next release is out',
    'The guide is half finished', 'Two orders are open', 'The launch is on Friday', 'The guide is ready to be written', 'The list has to be sent', 'The guide should be finished by noon', 'The page is 60 percent built', 'The page was finished but taken down', 'The build is queued', 'Two of five pages are written',
    'People can sign in with Google now', 'Mia signed the lease, only the keys are missing', 'Customers can pay by card again', 'The oven starts again', 'The next release went to the first ten customers', 'The menu is in Spanish and French, German is still to come',
    'The oven is working again', 'Payments are going through again', 'The shop is taking cards now', 'The menu is showing the new prices', 'The app is running on the new server',
    'Docs picked the blue cover, not the green one', 'The failed payment went through on the second try', 'The import that failed is through now', 'The page that would not open is back',
  ])('leaves "%s", gone from the page, to the model', (gone) => {
    const its = { page: pageOf({ Shop: [['The launch is on Monday', 5]] }), left: [left('Docs', gone, 20)] }
    expect(say(its)).toBeUndefined()
    expect(stretchLines(asked(its)).join('\n')).toMatch(new RegExp(`^Docs, gone from the page, at \\d\\d:\\d\\d: ${gone}$`, 'mu'))
  })
  it.each(['Added the pictures to the guide', 'The menu page is up', 'The guide is out', 'The cause of the slow page is found', 'The bug in the order page is gone'])('tells "%s", gone from the page', (gone) => {
    expect(say({ left: [left('Docs', gone, 20)] })).toBe(`Docs: ${gone[0]!.toLowerCase()}${gone.slice(1)}.`)
  })
  it.each([['The menu page is live', 'The page is taken offline again'], ['The menu page is live', 'Everything was rolled back'], ['The menu page is live', 'The menu went down again'], ['The order page is fixed', 'Orders fail again'], ['The guide is finished', 'The guide is being translated']])('leaves "%s", gone, beside "%s", there now, to the model', (gone, stands) => {
    expect(say({ page: pageOf({ Shop: [[stands, 5]] }), left: [left('Shop', gone, 20)] })).toBeUndefined()
  })

  it('tells nothing gone from the page that was taken back by what is gone from it too', () => {
    expect(say({ left: [left('Shop', 'The menu page fails to open', 10), left('Shop', 'The menu page is live', 20)] })).toBe('Nothing new in the last hour.')
  })

  it('holds what they heard against the project it was said of', () => {
    const pass: [string, number][] = [['The tests are done', 5]], page = pageOf({ Shop: pass, Docs: pass, Garden: pass, Porch: pass, Bakery: pass }), before = [{ t: ago(2), heard: 'Anything in the last hour?', said: say({ page })! }]
    expect(before[0]!.said).toMatch(/ Two more besides\.$/)
    const rest = say({ page, before, stretch: moreOf('What else?', before, NOW)! })!
    expect(rest).toMatch(/^\w+: the tests are done\. \w+: the tests are done\.$/)
    for (const name of rest.match(/\w+(?=:)/g)!) expect(before[0]!.said).not.toContain(name)
    // Word by word it had all been said, but of others.
    const said = [{ t: ago(2), heard: 'Anything in the last hour?', said: 'Shop: the new menu page is live. Docs: the guide is finished. Two more besides.' }]
    expect(say({ page: pageOf({ Porch: [['The new page is live', 10]], Bakery: [['The menu is finished', 11]] }), before: said })).toBe('Porch: the new page is live. Bakery: the menu is finished.')
  })
  it('tells no trouble again that they heard of that project a moment ago', () => {
    const page = pageOf({ Garden: [['Stuck: the gate fails to open', 5]] })
    expect(say({ page, before: [{ t: ago(2), heard: 'How is the Garden going?', said: 'The gate fails to open.' }] })).toBe('Nothing new in the last hour.')
    expect(say({ page, before: [{ t: ago(2), heard: 'How is the Shop going?', said: 'The gate fails to open.' }] })).toBe('Garden: the gate fails to open.')
  })
  it('knows of whom a sentence is that names nobody', () => {
    const page = pageOf({ Garden: [['Stuck: the gate fails to open', 5]], Docs: [['The guide is finished', 6]], Shop: [['The menu page is live', 50]] })
    expect(say({ page, before: [{ t: ago(2), heard: 'How is the Garden going?', said: 'Stuck: the gate fails to open.' }, { t: ago(1), heard: 'And the others?', said: 'Docs has good news. The guide is finished. Shop is fine.' }] })).toBe('Shop: the menu page is live.')
  })
  it('is of the one they asked about, too, where a sentence names another in passing', () => {
    const page = pageOf({ Shop: [['The menu page is live', 90]], Docs: [['The guide for the shop is finished', 5]] })
    expect(say({ page, before: [{ t: ago(2), heard: 'How is Docs?', said: 'The guide for the shop is finished.' }] })).toBe('Nothing new in the last hour.')
  })
  it('takes two things for heard that were told in one sentence', () => {
    const page = pageOf({ Docs: [['The guide is finished', 5], ['The photos are in', 6]] })
    for (const said of ['In Docs, the guide is finished and the photos are in.', 'Docs finished the guide, and the photos are in.']) expect(say({ page, before: [{ t: ago(2), heard: 'How is everything?', said }] })).toBe('Nothing new in the last hour.')
  })
  it('takes no thing for heard whose words are all in another that they heard', () => {
    const page = pageOf({ Shop: [['The first page of the new summer menu is printed', 5], ['The guide is drawn', 6], ['The word list is ready', 7], ['The new summer menu is printed', 8]] }), first = say({ page })!, before = [{ t: ago(0), heard: 'Anything in the last hour?', said: first }]
    expect(first).toMatch(/ One more besides\.$/)
    expect(say({ page, before, stretch: moreOf('What else?', before, NOW)! })).toBe('Shop: the new summer menu is printed.')
  })
  it('takes no other number or language of a thing for heard', () => {
    const steps = [1, 2, 3, 4].map((n): [string, number] => [`Step ${n} of the new menu page is done`, n]), page = pageOf({ Shop: steps }), first = say({ page })!, before = [{ t: ago(0), heard: 'Anything in the last hour?', said: first }]
    expect(first).toMatch(/ One more besides\.$/)
    expect(say({ page, before, stretch: moreOf('What else?', before, NOW)! })).toBe('Shop: step 4 of the new menu page is done.')
    const said = [{ t: ago(2), heard: 'How is the Shop going?', said: 'The new menu page is live in French, Spanish and Italian.' }]
    expect(say({ page: pageOf({ Shop: [['The new menu page is live in German', 5]] }), before: said })).toBe('Shop: the new menu page is live in German.')
  })
  it.each(['The guide will be finished at three.', 'The guide is almost finished.', 'The guide is half finished.'])('takes "%s" for no word that it is finished', (said) => {
    expect(say({ page: pageOf({ Docs: [['The guide is finished', 5]] }), before: [{ t: ago(2), heard: 'How is Docs going?', said }] })).toBe('Docs: the guide is finished.')
  })
  it('takes "not finished yet" for no word that it is finished', () => {
    expect(say({ page: pageOf({ Docs: [['The guide is finished', 5]] }), before: [{ t: ago(2), heard: 'How is Docs going?', said: "The guide isn't finished yet." }] })).toBe('Docs: the guide is finished.')
    expect(say({ page: pageOf({ Docs: [['The guide is finished', 5]] }), before: [{ t: ago(2), heard: 'How is Docs going?', said: 'The guide is all finished now.' }] })).toBe('Nothing new in the last hour.')
  })

  it('says whose it is and not what, where somebody else may hear it or it has no name', () => {
    expect(say({ open: [waits('Shop', 'Phone prices', 40)], isCovered: () => true })).toBe('Shop waits for you.')
    expect(say({ open: [waits('Shop', undefined, 40)] })).toBe('Shop waits for you.')
    expect(stretchLines(asked({ open: [waits('Shop', 'Phone prices', 40)], isCovered: () => true })).join()).not.toMatch(/price|which one/i)
  })

  it('is left to the model, with the same lines, where one of the first has no words for the ear', () => {
    expect(say({ left: [left('Docs', 'All 14 checks are green', 20)] })).toBeUndefined()
    // Said without what stands behind the colon it would leave out the trouble.
    expect(say({ left: [left('Shop', 'Checked the orders: two are wrong', 20)] })).toBeUndefined()
    const its = asked({ page: pageOf({ Docs: [['PR #231 merged, src/app.ts is done, 14/14 specs green', 10]], Shop: [['The menu page is live', 20]] }) })
    expect(stretchSaid(its)).toBeUndefined()
    expect(stretchLines(its)).toEqual([expect.stringMatching(/^Docs, done, at 14:20: PR #231 merged/), 'Shop, done, at 14:10: The menu page is live'])
    expect(gathered(asked()).length).toBe(0)
  })

  it('waits for them on the page alone, with no question of it open: that is for the model', () => {
    const page = pageOf({ Shop: [['The prices need your okay', 10]] })
    expect(stretchSaid(asked({ page }))).toBeUndefined()
    // With its question open the question tells of it.
    expect(say({ page, open: [waits('Shop', 'Phone prices', 40)] })).toBe('Shop asks about phone prices and waits for you.')
  })

  it('keeps to the time there is to speak', () => {
    const long = (n: string): string => `The ${n} page is live with all of the new pictures of the garden and the shop`
    const page = pageOf({ Site: [[long('first'), 5]], Shop: [[long('second'), 10]], Docs: [[long('third'), 15]] })
    expect(say({ page })).toMatch(/^Site: the first page [^.]+\. Shop: the second page [^.]+\. One more besides\.$/)
  })
})

describe('what left the page in that time', () => {
  it('is read from the journal, and nothing before or after it', async () => {
    const book = new Book(folder(), () => NOW)
    for (const line of [left('Docs', 'The guide is finished', 20), left('Shop', 'The menu page is live', 90), left('Garden', 'The plant list is ready', 200)]) book.write('journal', line)
    const lookBack = (await import('./back.js')).lookBack
    expect(await leftIn((one) => lookBack(book, one), stretchIn('Anything in the last hour?', NOW)!, NOW)).toEqual([left('Docs', 'The guide is finished', 20)])
    expect((await leftIn((one) => lookBack(book, one), stretchIn('What happened this morning?', NOW)!, NOW)).map(({ project }) => project)).toEqual(['Garden'])
  })

  it('is read to the minute that the page has, and a little ahead of this clock', async () => {
    const book = new Book(folder(), () => NOW), now = NOW + 20_000
    for (const line of [left('Docs', 'The guide is finished', 60), left('Shop', 'The menu page is live', -3)]) book.write('journal', line)
    const { lookBack } = await import('./back.js'), stretch = stretchIn('Anything in the last hour?', now)!, its = await leftIn((one) => lookBack(book, one), stretch, now)
    expect(its.map(({ project }) => project)).toEqual(['Shop', 'Docs'])
    expect(say({ stretch, left: its, now })).toBe('Shop: the menu page is live. Docs: the guide is finished.')
  })

  // A year of it is 64 MB: nobody waits for that to be read for one hour.
  it('is read no further than what was written before that time', async () => {
    const { lookBack } = await import('./back.js'), line = (on: string, project: string, minutes: number) => ({ on, n: 1, w: ago(minutes), ...left(project, 'The guide is finished', minutes) })
    let blocks = 0
    async function * back() {
      // Another computer's old line may come late: it says nothing of how far this file goes.
      for (const block of [[line('other', 'Garden', 600)], [line('me', 'Docs', 20)], [line('me', 'Shop', 50), line('me', 'Porch', 200)], [line('me', 'Bakery', 300)]]) { blocks++; yield block }
    }
    const book = { me: 'me', back } as unknown as Book, hour = stretchIn('Anything in the last hour?', NOW)!
    expect((await leftIn((one) => lookBack(book, one), hour, NOW)).map(({ project }) => project)).toEqual(['Docs', 'Shop'])
    expect(blocks).toBe(3)
    // With no time named all of it is looked through.
    blocks = 0
    expect(await lookBack(book, { most: 10, now: NOW })).toHaveLength(5)
    expect(blocks).toBe(4)
  })
})
