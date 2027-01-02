/** With others in the room a plain yes counts, and what they say to each other gets silence, though an agent is called as a thing they speak of. Each case says what the
 *  judge finds; made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'
import type { Overheard } from './toWhom.js'

const NEAR = -20, FAR = -34
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, attic: ChiefAgent, clock: number, voices: number, odds: number | undefined, overheard: Overheard[]
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 5; overheard = []
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[attic] = ['Attic', 'Kettle'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: '<say>I see.</say>', tokens: 1 })), close: async () => {} }, log: () => {}, whom: async (what) => { overheard.push(what); return odds }, now, claims: readsSent((one) => one === 'I see.') })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Attic')
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string, is: number | undefined = odds, loud = NEAR, isOut = true): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  odds = is
  if (isOut && last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
/** No verdict came in time. */
const unjudged = async (text: string): Promise<string> => { odds = undefined; return await say(text) }
const others = async (): Promise<void> => { for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one, -5)).toBe('') }
const ask = async (question = 'The poster is ready. Print it?', more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: attic.id, message: reader.write(attic, 'agent', question).n, question, options: ['Print it now', 'Wait with it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0])
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

describe('an agent has the name of a thing', () => {
  it.each(['we carried the kettle up to the attic', 'the attic, it is full of boxes', 'Kettle, cups, and then the biscuits', 'is the kettle on', 'cái kettle để đâu rồi'])('"%s", to somebody beside them, gets silence, and the microphone is not opened anew', async (words) => {
    await others()
    const before = devices.missed
    overheard = []
    expect([await say(words, -5), sent(), overheard.length]).toEqual(['', [], 1])
    expect(devices.missed).toBe(before + 1)
  })
  it('three times in a row, and so where nobody else had been heard before', async () => {
    for (const words of ['the kettle is still hot', 'the attic leaks when it rains', 'bring the kettle down then']) expect(await say(words, -5)).toBe('')
    expect(sent()).toEqual([])
  })
  it.each([['tell Attic to print the poster', 'Print the poster'], ['tell Kettle to water the ferns', 'Water the ferns']])('"%s", to Chief, goes', async (order, goes) => {
    await others()
    await say(order, 5)
    expect(sent().join()).toContain(goes)
  })
})

describe('in a room of many', () => {
  beforeEach(others)
  it.each([['Yes.', 'Print it now'], ['No.', 'Wait with it'], ['Yes, Attic.', 'Print it now']])('"%s" right behind the question goes at once, and nothing is asked', async (yes, goes) => {
    await ask()
    expect(await say(yes, 7)).not.toMatch(/confirm|\?/)
    expect(sent()).toEqual([goes])
  })
  it('the question is said as it is, with no name before it', async () => {
    await ask()
    expect(devices.clips.at(-1)!.text).toBe('The poster is ready. Print it?')
  })
  it('a yes from much farther away sends nothing', async () => {
    await ask()
    await say('the printer is out of paper again', -5); await say('did you see the ferry', -5)
    await say('Yes.', 7, FAR)
    expect(sent()).toEqual([])
  })
  it('with no verdict in time there is silence, and the same said again counts', async () => {
    await ask()
    await say('the printer is out of paper again', -5)
    expect([await unjudged('Print it now.'), sent()]).toEqual(['', []])
    await unjudged('Print it now.')
    expect(sent()).toEqual(['Print it now'])
  })
})

// Two bare words from the next desk had the old photos deleted (2026-12-31).
describe('what cannot be taken back, in a room of many', () => {
  const SOFTER = NEAR - 6, photos = (): Promise<Decision> => ask('The old photos are still there. Delete them for good?', { options: ['Delete the old photos', 'Keep them'] })
  const sure = async (): Promise<void> => { await others(); await say('the printer is out of paper again', -5); await photos(); expect([await say('Yes.', 7), sent()]).toEqual([expect.stringMatching(/delete the old photos\?$/i), []]) }
  it.each([['Yes.', 0], ['Yeah.', -1.5], ['Go ahead.', -1], ['Okay.', 0.8]])('goes with their plain "%s", %d dB from how loud they mostly are', async (words, by) => {
    await sure(); await say(words, 7, NEAR + by)
    expect(sent()).toEqual(['Delete the old photos'])
  })
  it.each(['Yes.', 'Yeah.', 'Go ahead.'])('"%s" from 6 dB below that sends nothing, however often, and theirs after it does', async (words) => {
    await sure()
    for (let n = 0; n < 2; n++) expect([await say(words, 7, SOFTER), sent()]).toEqual([expect.stringMatching(/delete the old photos\?$/i), []])
    await say('Yes.', 7)
    expect(sent()).toEqual(['Delete the old photos'])
  })
  it.each(['Yes, delete the old photos.', 'Yes, Attic.'])('"%s" goes from there at once', async (words) => {
    await sure(); await say(words, 7, SOFTER)
    expect(sent()).toEqual(['Delete the old photos'])
  })
  it('what can be taken back goes with a plain yes from there', async () => {
    await others(); await ask(); await say('Yes.', 7, SOFTER)
    expect(sent()).toEqual(['Print it now'])
  })
  it('and so does all, where nobody else was heard', async () => {
    await photos(); await say('Yes.', 7); await say('Yes.', 7, SOFTER)
    expect(sent()).toEqual(['Delete the old photos'])
  })
})

// "Sent to Shop!" said of a wrong one what of a right one: which went was for the screen (2026-12-31).
describe('an answer that went is said, with what and to whom', () => {
  it('what they picked', async () => {
    await ask('Which colour for the poster, navy or grey?', { options: ['Navy', 'Grey'] })
    expect([await say('Navy.', 7), sent().length]).toEqual(['Navy, sent to Attic.', 1])
  })
  it('a yes, by what it is a yes to', async () => {
    await ask(); expect(await say('Yes.', 7)).toBe('Print it now, sent to Attic.')
  })
  it('to who alone, where it is a bare yes', async () => {
    await ask('Print the poster?', { options: ['Yes', 'No'] })
    expect(await say('Yes.', 7)).toMatch(TO_ATTIC)
  })
  it('an order is said as before', async () => {
    expect(await say('tell Attic to print the poster', 7)).toMatch(TO_ATTIC)
  })
  const TO_ATTIC = /^(?:Sent to Attic!|Told Attic: [^.]+\.|Done, it is with Attic\.|It is with Attic now\.)$/
})

describe('the first words after a touch', () => {
  beforeEach(others)
  it('that woke it are answered where the judge leans a little to the room', async () => {
    talk.line({ over: 'silence' }); clock += 60_000; talk.line({ touch: 'talk' })
    overheard = []
    expect(await say('the ferns look dry today', -1.5)).not.toBe('')
    expect(overheard[0]!.isTouched).toBe(true)
  })
  it('that woke it and ask something are answered, and no judge is asked for that', async () => {
    talk.line({ over: 'silence' }); clock += 60_000; talk.line({ touch: 'talk' })
    overheard = []
    expect(await say('how about the ferns then', -1.5)).not.toBe('')
    expect(overheard).toEqual([])
  })
  it('that stopped Chief are not, and the judge is not told of that touch', async () => {
    await ask()
    talk.line({ touch: 'stop' })
    overheard = []
    expect(await say('how about the ferns then', -1.5, NEAR, false)).toBe('')
    expect(overheard[0]!.isTouched).toBeUndefined()
  })
})

// Whoever touched it stands beside it: another Chief a few metres away had an answer (chiefBeside.e2e.ts, 2026-12-31).
it.each([[NEAR, /\S/], [-30, /^$/]])('the first words after a touch are not theirs from far away: at %d dB', async (loud, answer) => {
  talk.line({ over: 'silence' }); clock += 60_000; talk.line({ touch: 'talk' })
  expect(await say('It is all as it was.', -0.7, loud)).toMatch(answer)
  // And their own word after it still goes where it is to go.
  await ask()
  await say('Not yet.', 5)
  expect(sent()).toEqual(['Wait with it'])
})
