/**
 * A yes to a colleague, right after Chief has asked, went as the answer: "Yes, tomorrow at ten." was sent to the agent of the beta (chief-brain.md,
 * open 3). A yes with another time than the question's is said back first; a bare yes, a yes at the question's time, and a yes and when to a
 * question with no time (sameWords.spec.ts) go as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import type { Stated } from './borne.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent, lastsByWords } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk
let site: ChiefAgent, docs: ChiefAgent
/** What the stand-in does with a turn, and what it says after it. */
let tries: () => Promise<void>
let asked: number
let claims: string
/** Those of its sentences that are borne out by what it was told, and what was asked of that. */
let borne: (one: string) => boolean, judged: Stated[]

const NAMES = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner', 'Cut back desk plants', 'Pumps', 'Prices']

beforeEach(async () => {
  // After ten in the evening "tonight at ten" is over, and is read back as another time.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 30, 15, 0) })
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[site, docs] = NAMES.map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices })
  tries = async () => {}
  asked = 0
  claims = 'Tell me more.'
  borne = () => false
  judged = []
  const session: Session = { ask: async () => { asked++; await tries(); return { text: `<say>${claims}</say>`, tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, bears: async (asked) => { judged.push(asked); return asked.sentences.filter(borne) }, claims: readsSent((one) => one === 'Okay.') })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

let voices = 0
/** What Chief says to [text]. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
const tap = async (): Promise<void> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: decisions.open()[0].id }); await devices.until(() => devices.clips.length > from) }
const beta = (): Decision => decisions.add({
  kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Prices in euros were not tested. Should I open it to the testers tonight?').n, question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'Keep it closed'],
  facts: ['31 of 31 checks pass'], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 1, why: 'Euros are untested.', yes: 0, no: 1,
})

describe('a yes with more behind it, right after the question', () => {
  it.each(['Yes, tomorrow at ten.', 'yeah, tomorrow at nine', 'Yes, on Friday.', 'ừ, mai mười giờ nhé', 'yes, I can do Thursday', 'Yes, see you at the station.'])('"%s" is said back, and nothing goes', async (words) => {
    beta()
    await tap()
    claims = 'Okay.'
    expect(await say(words)).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
  })
  it.each([['yes', 'Yes, open it'], ['Yes, open it.', 'Yes, open it'], ['Yes, but not in Europe.', 'Yes, but not in Europe.'], ['Yes, tonight at ten.', 'Yes, tonight at ten.'], ['yes, tonight', 'yes, tonight']])('"%s" goes as it did', async (words, sent) => {
    beta()
    await tap()
    await say(words)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([sent])
  })
})
