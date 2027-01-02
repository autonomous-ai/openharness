/** An answer with a word in it that the recognizer doubts: it is asked back where the doubt is in what they pick, and goes where it is in something beside that. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

type Asks = Pick<Decision, 'question' | 'options'> & { yes?: number; no?: number }
const CONES: Asks = { question: 'Paper cones, or waffle cones?', options: ['Paper cones', 'Waffle cones'] }
const SIDES: Asks = { question: 'Print the menu on both sides?', options: ['Yes, both sides', 'No, one side'], yes: 0, no: 1 }
const COLOUR: Asks = { question: 'Navy or dark green for the sign?', options: ['Navy', 'Dark green'] }
const MANY: Asks = { question: 'Print 20 flyers, or 50?', options: ['20 flyers', '50 flyers'] }
const DRAFTS: Asks = { question: 'Delete the old drafts?', options: ['Yes, delete them', 'No, keep them'], yes: 0, no: 1 }

/** What is asked, what they say, the words of it that are doubted, and the option that the model takes it for. */
type Row = [Asks, string, string[], number | undefined]
const GOES: Row[] = [
  // Beside the pick.
  [CONES, 'Paper cones, with the blue sleeves.', ['blue'], 0], [CONES, 'The waffle ones, and put them by the door.', ['door.'], 1], [CONES, 'Paper cones, with the blue sleeves.', ['blue'], undefined],
  [SIDES, 'Yes, on the thick paper.', ['thick'], 0], [SIDES, "Yes, by four o'clock.", ['four'], 0], [SIDES, 'No, one side, it saves ink.', ['ink.'], 1], [SIDES, 'Yes, on the thick paper.', ['thick'], undefined],
  [COLOUR, 'Navy, three feet wide.', ['three'], 0], [COLOUR, 'Shop, navy, with white letters.', ['Shop,'], 0], [MANY, 'Fifty flyers, on the yellow paper.', ['yellow'], 1],
  // The pick itself: a word of an option, a yes, a no, a not, and a number.
  [COLOUR, 'Navy, with white letters.', ['Navy,'], 0], [COLOUR, 'Navy, with white letters.', ['Navy,'], undefined], [COLOUR, 'Dark green, like the door.', ['Dark'], 1], [COLOUR, 'Dark green, not navy.', ['not'], 1],
  [CONES, 'The waffle ones, and put them by the door.', ['waffle'], 1],
  [SIDES, 'Yes, on the thick paper.', ['Yes,'], 0], [SIDES, 'Yes, on the thick paper.', ['Yes,'], undefined], [SIDES, 'No, one side, it saves ink.', ['No,'], 1],
  [MANY, 'Fifty flyers, on the thick paper.', ['Fifty'], 1], [MANY, 'Fifty flyers, on the thick paper.', ['Fifty'], undefined], [MANY, '50 flyers, on the thick paper.', ['50'], 1],
  [MANY, 'Sixty flyers, on the thick paper.', ['Sixty'], undefined],
]
/** Words that name no option. Only a reader of answers knows them for one: with none they are asked about, a word doubted or not. */
const OWN: Row[] = [
  [COLOUR, 'Make it purple.', ['purple.'], undefined], [COLOUR, 'Make it purple, with a thin border.', ['thin'], undefined], [SIDES, 'Only on the back.', ['back.'], undefined], [CONES, 'The cheap ones, with the blue sleeves.', ['cheap'], 0],
]
const ASKED: Row[] = [
  // Every word of it, whom it is for, and what fits two options.
  [COLOUR, 'Navy.', ['Navy.'], 0], [COLOUR, 'Chop, navy with white letters.', ['Chop,'], 0],
  [COLOUR, 'Navy and dark green, in stripes.', ['green,'], undefined], [COLOUR, 'Navy and dark green, in stripes.', ['stripes.'], undefined], [COLOUR, 'Make it purple.', ['Make', 'it', 'purple.'], undefined],
  [DRAFTS, 'Only the ones from May.', ['May.'], undefined],
  [DRAFTS, 'Yes, delete them, the ones from May too.', ['May'], 0], [DRAFTS, 'Yes, delete them, all four.', ['four.'], 0], [DRAFTS, 'Yes, delete them, all four.', ['Yes,'], 0],
]
const nameOf = ([asks, heard, unsure, option]: Row): [string, Row] => [`"${heard}" to "${asks.question}", with "${unsure.join(' ')}" doubted, taken for ${option === undefined ? 'words of their own' : `"${asks.options[option]}"`}`, [asks, heard, unsure, option]]

/** What the talk's model says. */
let writes = ''
/** What the judge says of whom they speak to; undefined: nothing in time. */
let whom: number | undefined
/** What the reader of answers takes it for: the option, or words of their own. Undefined: there is none, and the talk's model has it. */
let takes: { option: number | undefined } | undefined
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, tries: () => Promise<void>, voices = 0
const begin = async (withReader: boolean): Promise<void> => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); tries = async () => {}; writes = ''
  ;[shop] = ['Shop', 'Docs'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so' })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { await tries(); return { text: `<say>${writes}</say>`, tokens: 1 } }), close: async () => {} }, log: () => {}, ...(whom !== undefined && { whom: async () => whom }), ...(withReader && { reads: async ({ d }) => ({ options: d.options.map((_, at) => (at === takes?.option ? 0.97 : 0.005)), ways: { own: takes?.option === undefined ? 0.97 : 0.005, later: 0.005, over: 0.005, else: 0.005 } }) }) })
}
beforeEach(async () => { whom = undefined; await begin(false) })
afterEach(async () => { await talk.close(); decisions.stop() })
const put = async ({ question, options, yes, no }: Asks): Promise<Decision> => {
  const d = decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', yes, no }), from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length > from)
  return d
}
const say = async (text: string, unsure: string[] = []): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `p${++voices}`, text, unsure } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const said = async ([asks, heard, unsure, option]: Row): Promise<string> => {
  takes = { option }
  const d = await put(asks)
  tries = async () => { await delivery.decide(talk.turn(), { decision: d.id, ...(option !== undefined && { option: asks.options[option] }), words: heard }) }
  return await say(heard, unsure)
}

/** What they have to hear, so that they can put it right: the doubted word, or the option that it was taken for. */
const hears = (line: string, [asks, , unsure, option]: Row): boolean => [unsure[0]!.replace(/\W+$/u, ''), ...(option === undefined ? [] : [asks.options[option]!.replace(/^(?:yes|no), /iu, '')])].some((one) => line.toLowerCase().includes(one.toLowerCase()))

describe.each([['the talk\'s model alone', false], ['a reader of answers', true]])('an answer with a word that the recognizer doubts, read by %s', (_, withReader) => {
  beforeEach(async () => { if (withReader) { await talk.close(); decisions.stop(); await begin(true) } })
  it.each(GOES.map(nameOf))('goes at once, and they hear the pick: %s', async (_, row) => {
    const line = await said(row)
    expect(devices.sends).toMatchObject([{ agentId: shop.id }])
    expect([line, hears(line, row), line.includes('?')]).toEqual([line, true, false])
  })
  it.each(ASKED.map(nameOf))('is asked back: %s', async (_, row) => {
    const line = await said(row)
    expect([devices.sends, line.includes('?')]).toEqual([[], true])
  })
  it.each(OWN.map(nameOf))('is what it is with no word doubted: %s', async (_, row) => {
    const line = await said(row), went = devices.sends.map(({ text }) => text)
    await talk.close(); decisions.stop(); await begin(withReader)
    expect([await said([row[0], row[1], [], row[3]]), devices.sends.map(({ text }) => text)]).toEqual([line, went])
    expect([went.length, line.includes('?'), hears(line, row)]).toEqual(withReader ? [1, false, true] : [0, true, true])
  })
  it('a doubted yes is heard as one, where nothing else says which way it went', async () => {
    expect(await said([SIDES, 'Yes, on the thick paper.', ['Yes,'], undefined])).toBe('Told Shop: yes, on the thick paper.')
    expect(devices.sends).toHaveLength(1)
  })
  // As behind any answer: nothing goes on a no alone, and one yes puts it right.
  it('"No, green." right behind it is put right at the one that had it', async () => {
    expect(await said([COLOUR, 'Navy, with white letters.', ['Navy,'], 0])).toMatch(/^Navy,.* sent to Shop/)
    tries = async () => {}
    expect([await say('No, green.'), devices.sends.length]).toEqual(['Shall I tell Shop: dark green instead?', 1])
    takes = { option: 0 }
    const line = await say('Yes.')
    expect(devices.sends.slice(1)).toMatchObject([{ agentId: shop.id, text: expect.stringMatching(/dark green/iu) }])
    expect(line).toMatch(/dark green/iu)
  })
})

const SHELF: Asks = { question: 'Cedar, oak or pine for the shelf?', options: ['Cedar', 'Oak', 'Pine'] }, CLOCK: Asks = { question: 'Keep the clock on the page, or move it?', options: ['Keep it', 'Move it'] }
describe('words that leave one option out are never that one', () => {
  const OUT: Array<[Asks, string, number]> = [
    ...['Anything but navy.', 'Everything but navy.', 'All but navy.', 'Any but navy.', 'Any colour but navy.', 'Anything except navy.', 'Whatever, but not navy.', 'Anything but navy, please.', 'Yes, anything but navy.'].map((one): [Asks, string, number] => [COLOUR, one, 0]),
    [SHELF, 'Anything but pine.', 2], [SHELF, 'All but pine.', 2], [CLOCK, 'Anything but move it.', 1], [CLOCK, 'Everything but keep it.', 0],
  ]
  // With none that reads answers, and the talk's model taking it for that very one, for none, or doing nothing.
  it.each(OUT.flatMap(([asks, heard, out]) => (['that one', 'none', 'nothing'] as const).map((takes_) => [heard, asks, out, takes_] as const)))('"%s" to %o without number %i, and the model takes it for %s', async (heard, asks, out, takes_) => {
    const d = await put(asks)
    tries = async () => { if (takes_ !== 'nothing') await delivery.decide(talk.turn(), { decision: d.id, ...(takes_ === 'that one' && { option: asks.options[out] }), words: heard }) }
    const line = await say(heard), own = heard.replace(/(?:, please)?[.]$/u, '').toLowerCase()
    expect([line !== '', devices.sends.filter(({ text }) => !text.toLowerCase().startsWith(own))]).toEqual([true, []])
    expect(line).not.toBe(`${asks.options[out]}, to Shop?`)
  })
  it.each([['Nothing but navy.', 0], ['Just navy.', 0]] as const)('"%s" is that one', async (heard, option) => {
    await put(COLOUR); await say(heard)
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(new RegExp(`^${COLOUR.options[option]}`, 'iu')) }])
  })
})
describe('a first word and a comma', () => {
  const COMMA: Array<[Asks, string]> = [[COLOUR, 'White, with a thin border.'], [COLOUR, 'Yellow, if you have it.'], [SHELF, 'Maple, but not too dark.']]
  it.each(COMMA)('%o: "%s" is an answer where the judge has it for Chief', async (asks, heard) => {
    await talk.close(); decisions.stop(); whom = 4; await begin(true)
    const line = await said([asks, heard, [], undefined])
    expect([devices.sends.map(({ text }) => text.split('\n')[0]), line.includes('?')]).toEqual([[heard], false])
  })
  // No list has every name, so without the judge nobody can tell it from "White".
  it.each(['Dana, and bring the keys.', 'Peter, but not today.', 'Tom, if you see her, say hi.', 'Anna, like I told you.', 'Peter, dinner is ready.'])('"%s" is for somebody in the room where no judge has told, whatever a reader of answers says', async (heard) => {
    for (const withReader of [true, false]) {
      await talk.close(); decisions.stop(); await begin(withReader); writes = 'What is that about?'
      expect([await said([COLOUR, heard, [], undefined]), devices.sends]).toEqual(['', []])
    }
  })
})

const PAY: Asks = { question: 'Pay the baker forty dollars?', options: ['Pay it', 'Hold the payment'], yes: 0, no: 1 }, STALL: Asks = { question: 'Open the stall window tonight?', options: ['Yes, open it', 'No, leave it shut'], yes: 0, no: 1 }
describe('with every word of it doubted, what is read back holds all that they said', () => {
  const ALL: Array<[Asks, string, number, string]> = [
    [PAY, 'Yes, but only thirty.', 0, 'thirty'], [PAY, 'Pay it tomorrow.', 0, 'tomorrow'], [STALL, 'Yes, but only until nine.', 0, 'until nine'], [STALL, 'Open it at nine.', 0, 'at nine'], [STALL, 'No, it is too cold.', 1, 'too cold'],
    [DRAFTS, 'Yes, but keep the ones from May.', 0, 'May'], [DRAFTS, 'Yes, delete them tomorrow.', 0, 'tomorrow'], [COLOUR, 'Not navy, dark green.', 1, 'not navy'], [COLOUR, 'Navy, with white letters.', 0, 'white letters'],
  ]
  for (const withReader of [true, false]) it.each(ALL)(`%o: "%s", ${withReader ? 'with' : 'without'} a reader of answers`, async (asks, heard, option, part) => {
    await talk.close(); decisions.stop(); await begin(withReader)
    const line = await said([asks, heard, heard.split(' '), option])
    expect([line.endsWith('?'), line.toLowerCase().includes(part.toLowerCase()), devices.sends]).toEqual([true, true, []])
    takes = { option: 0 }; await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0]!.toLowerCase().includes(part.toLowerCase()))).toEqual([true])
  })
  it.each([[PAY, 'Yes, but only thirty.', 'Should I ask Shop to pay the baker forty dollars, but only thirty?'], [DRAFTS, 'Yes, but keep the ones from May.', 'Should I ask Shop to delete the old drafts, but keep the ones from May?'], [PAY, 'Let me look at the bill.', 'Shall I tell Shop: let me look at the bill?']] as Array<[Asks, string, string]>)('%o: "%s", taken for words of their own, is read back whole at once, and not twice', async (asks, heard, line) => {
    await talk.close(); decisions.stop(); await begin(true)
    expect([await said([asks, heard, heard.split(' '), undefined]), devices.sends]).toEqual([line, []])
  })
  it('"Not now." that a reader takes for the no is put off all the same', async () => {
    await talk.close(); decisions.stop(); await begin(true)
    expect(await said([STALL, 'Not now.', ['Not', 'now.'], 1])).toMatch(/^I'll ask again/); expect(devices.sends).toEqual([])
  })
  it.each([[PAY, 'Yes, pay it.', 0], [STALL, 'No, leave it shut.', 1], [COLOUR, 'Navy, please.', 0], [COLOUR, 'Shop, use navy for the sign.', 0], [COLOUR, 'Go with the dark green.', 1]] as Array<[Asks, string, number]>)('%o: "%s" says no more than the option', async (asks, heard, option) => {
    await talk.close(); decisions.stop(); await begin(true)
    const line = await said([asks, heard, heard.split(' '), option])
    expect([line.startsWith('Shall I tell'), line.endsWith('?'), devices.sends]).toEqual([false, true, []])
  })
})
describe('a later, and nothing else, puts the question off and sends nothing', () => {
  const LATER = ['No, not now.', 'No, later.', 'Not now.'], DOUBTED = [...LATER, 'No, not yet.', 'Not yet.', 'No, not today.', 'Not tonight.']
  for (const isAll of [true, false]) for (const is of [1, undefined, 'no reader'] as const) it.each(isAll ? DOUBTED : LATER)(`"%s", ${isAll ? 'every word doubted' : 'heard well'}, ${is === undefined ? 'taken for words of their own' : is === 1 ? 'taken for the no' : is}`, async (heard) => {
    for (const asks of [PAY, { ...STALL, question: 'Open the stall window?' }]) {
      await talk.close(); decisions.stop(); await begin(is !== 'no reader')
      const line = await said([asks, heard, isAll ? heard.split(' ') : [], is === 'no reader' ? 1 : is])
      expect([line, devices.sends]).toEqual([/today|tonight/u.test(heard) ? 'I will ask you tomorrow at 9.' : "I'll ask again in an hour.", []])
    }
  })
  it('"Not yet." that was heard well is their no, and goes', async () => {
    await talk.close(); decisions.stop(); await begin(true)
    await said([STALL, 'Not yet.', [], 1]); expect(devices.sends).toHaveLength(1)
  })
  it.each([['No, pay half.', 'pay half'], ['Not yet, count the cones first.', 'count the cones first']])('"%s" is more than that', async (heard, part) => {
    await talk.close(); decisions.stop(); await begin(true)
    expect(`${await said([PAY, heard, [], undefined])} ${devices.sends.map(({ text }) => text)}`.toLowerCase()).toContain(part)
  })
  it('a later that is one of the ways is that one', async () => {
    await talk.close(); decisions.stop(); await begin(true)
    await said([{ question: 'Open the window now, or later?', options: ['Now', 'Later'] }, 'Later.', [], 1])
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['Later'])
  })
})
describe('"anything but" one of them', () => {
  const PAGE: Asks = { question: 'Which color should the page have?', options: ['Red', 'Navy', 'Green'] }, PHOTOS: Asks = { question: 'Which photos should I delete?', options: ['The old photos', 'The blurred photos', 'None'] }
  it.each([[PAGE, 'Anything but navy.'], [PAGE, 'All but navy.'], [PAGE, 'Any color but red.'], [COLOUR, 'Anything but navy.']] as Array<[Asks, string]>)('%o: "%s" is said back in their words where nobody reads it, and a yes sends them', async (asks, heard) => {
    const own = heard.slice(0, -1).toLowerCase()
    await put(asks); writes = 'All right.'
    expect([await say(heard), devices.sends]).toEqual([`Shall I tell Shop: ${own}?`, []])
    await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0]!.toLowerCase().replace(/[.]$/u, ''))).toEqual([own])
  })
  it.each([[PAGE, 'Anything but navy.', 1], [PAGE, 'Any color but red.', 0], [COLOUR, 'Anything but the navy one, please.', 0], [PHOTOS, 'Anything but the old photos.', 0]] as Array<[Asks, string, number]>)('%o: "%s" is not that one, whatever a reader of answers says', async (asks, heard, option) => {
    await talk.close(); decisions.stop(); await begin(true)
    const line = await said([asks, heard, [], option])
    expect(line.toLowerCase()).toContain(heard.replace(/(?:, please)?[.]$/u, '').toLowerCase()); expect(line.toLowerCase()).not.toContain(`: ${asks.options[option]!.toLowerCase()}`)
    expect(devices.sends.filter(({ text }) => !text.toLowerCase().startsWith('any'))).toEqual([])
  })
})
