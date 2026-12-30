/** A tap while they talk sends what they have said, at once, and the talk goes on: "1 tap while it's listening to send it" (the owner, 2026-12-30). Until then it
 *  ended the talk behind the answer. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsHalf } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent
let mind: () => Promise<string>, odds: number, voices: number
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  voices = 0
  odds = 6
  mind = async () => '<say>[calm] I see.</say>'
  const session: Session = { ask: async () => ({ text: await mind(), tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, through: readsHalf(halves) })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const settled = async (): Promise<void> => { do await new Promise((done) => setImmediate(done)); while (talk.turn()) }
const hears = (text: string): void => talk.line({ heard: { id: `v${++voices}`, text } })
/** They break off, and a pause ends that: it read as half a sentence. */
const halves = new Set<string>()
const breaksOff = async (text: string): Promise<void> => { halves.add(text); talk.line({ perhaps: { id: `v${voices + 1}`, text } }); await new Promise((done) => setImmediate(done)); hears(text) }
const last = (): { text: string; ends?: true } => { const { text, ends } = devices.clips.at(-1)!; return { text, ...(ends && { ends }) } }
const answered = async (clips = devices.clips.length): Promise<void> => { await devices.until(() => devices.clips.length > clips); await settled() }
const puts = async (): Promise<string> => {
  const { id } = decisions.add({
    kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, wait'],
    facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: id })
  await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it to the testers')))
  await settled()
  return id
}

/** They talk, and tap: what they had said is made out after that. */
const sends = (text: string): void => { talk.line({ speaking: true }); talk.line({ touch: 'shut' }); hears(text) }

it('answers what they had said, and listens again: turn after turn', async () => {
  for (const words of ['we sat there for an hour', 'and then we left']) {
    const clips = devices.clips.length
    sends(words)
    await answered(clips)
    expect(last()).toEqual({ text: 'I see.' })
  }
})
it('leaves the answer that is being thought alone, where a pause had ended what they said a moment before', async () => {
  let think: ((_: string) => void) | undefined
  mind = () => new Promise((done) => { think = done })
  hears('we sat there for an hour')
  while (!think) await new Promise((done) => setImmediate(done))
  const clips = devices.clips.length
  talk.line({ touch: 'shut' })
  think('<say>[calm] I see.</say>')
  await answered(clips)
  expect(last()).toEqual({ text: 'I see.' })
})
it('sends their answer to a question, and the talk goes on', async () => {
  await puts()
  const clips = devices.clips.length
  sends('yes, open it')
  await answered(clips)
  expect(devices.sends).toHaveLength(1)
  expect(last()).toEqual({ text: expect.stringMatching(/^Sent/) })
})
it('takes half a sentence for all they say, and of the next one, that a pause ends, it waits for the rest', async () => {
  sends('tell me about the')
  await answered(0)
  expect(last()).toEqual({ text: 'I see.' })
  const clips = devices.clips.length
  talk.line({ speaking: true })
  await breaksOff('tell me about the')
  await devices.until(() => devices.ends === 1)
  expect(devices.clips).toHaveLength(clips)
})
it('is of nothing that they say after it, where a pause had ended all of it before', async () => {
  hears('we sat there for an hour')
  await answered(0)
  talk.line({ touch: 'shut' })
  const clips = devices.clips.length
  talk.line({ speaking: true })
  await breaksOff('tell me about the')
  await devices.until(() => devices.ends === 1)
  expect(devices.clips).toHaveLength(clips)
})
// The Pro ends the talk where it hears of no answer.
it('says nothing where the room had been heard', async () => {
  hears('how is Site')
  await answered(0)
  odds = -6
  const clips = devices.clips.length
  sends('they left it by the door')
  await devices.until(() => devices.missed === 1)
  expect(devices.clips).toHaveLength(clips)
})
describe('in a full office', () => {
  beforeEach(async () => {
    hears('how is Site')
    await answered(0)
    odds = -5
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) { const { ends } = devices; hears(words); await devices.until(() => devices.ends > ends) }
  })
  it('it is theirs where that is in doubt', async () => {
    const clips = devices.clips.length
    odds = -0.4
    sends('no no, the small one')
    await answered(clips)
    expect(last()).toEqual({ text: 'I see.' })
  })
  it('and what is plainly said to somebody else is not', async () => {
    const { ends, clips } = devices, from = clips.length
    sends('and then he fell off his bike')
    await devices.until(() => devices.ends > ends)
    await settled()
    expect(clips).toHaveLength(from)
  })
})

it('sounds that get no answer keep it listening once, and not for as long as a room hums', async () => {
  hears('how is Site')
  await answered(0)
  for (const words of ['yeah', 'and then the', 'mm-hmm', 'okay']) { const { ends } = devices; await (words === 'and then the' ? breaksOff : hears)(words); await devices.until(() => devices.ends > ends) }
  expect([devices.ends, devices.missed]).toEqual([4, 3])
  // And which of theirs each of them ends: one that is known late is not taken for the one after it.
  expect(devices.ended).toEqual([2, 3, 4, 5].map((n) => `v${n}`))
  const clips = devices.clips.length
  hears('how is Site doing')
  await answered(clips)
  hears('yeah')
  await devices.until(() => devices.ends === 5)
  expect(devices.missed).toBe(3)
})
