/** A tap that shuts the microphone: it is a full office, and they want it to stop listening. What they said is answered, and that is all. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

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
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const settled = async (): Promise<void> => { do await new Promise((done) => setImmediate(done)); while (talk.turn()) }
const hears = (text: string): void => talk.line({ heard: { id: `v${++voices}`, text } })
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

it('answers what they had said, and listens no more', async () => {
  talk.line({ touch: 'shut' })
  const clips = devices.clips.length
  hears('we sat there for an hour')
  await answered(clips)
  expect(last()).toEqual({ text: 'I see.', ends: true })
})
it('leaves the answer that is being thought alone', async () => {
  let think: ((_: string) => void) | undefined
  mind = () => new Promise((done) => { think = done })
  hears('we sat there for an hour')
  while (!think) await new Promise((done) => setImmediate(done))
  const clips = devices.clips.length
  talk.line({ touch: 'shut' })
  think('<say>[calm] I see.</say>')
  await answered(clips)
  expect(last()).toEqual({ text: 'I see.', ends: true })
})
it('listens again where Chief asks something, and from then on as ever', async () => {
  mind = async () => '<say>[curious] All of them?</say>'
  talk.line({ touch: 'shut' })
  hears('we sat there for an hour')
  await answered(0)
  expect(last()).toEqual({ text: 'All of them?' })
  mind = async () => '<say>[calm] I see.</say>'
  const clips = devices.clips.length
  hears('no, two of us')
  await answered(clips)
  expect(last()).toEqual({ text: 'I see.' })
})
it('sends their answer, and asks the next that waits', async () => {
  await puts()
  talk.line({ touch: 'shut' })
  const clips = devices.clips.length
  hears('yes, open it')
  await answered(clips)
  expect([devices.sends.length, last().ends]).toEqual([1, true])
  expect(last().text).toMatch(/^Sent/)
})
it('says nothing where the room had been heard', async () => {
  hears('how is Site')
  await answered(0)
  odds = -6
  const clips = devices.clips.length
  talk.line({ touch: 'shut' })
  hears('they left it by the door')
  await devices.until(() => devices.missed === 1)
  expect(devices.clips).toHaveLength(clips)
})
it('takes half a sentence for all they say', async () => {
  talk.line({ touch: 'shut' })
  hears('tell me about the')
  await answered(0)
  expect(last().ends).toBe(true)
})
it('is over with the next tap that begins a talk', async () => {
  talk.line({ touch: 'shut' })
  hears('we sat there for an hour')
  await answered(0)
  talk.line({ touch: 'talk' })
  const clips = devices.clips.length
  hears('and then we left')
  await answered(clips)
  expect(last()).toEqual({ text: 'I see.' })
})

it('sounds that get no answer keep it listening once, and not for as long as a room hums', async () => {
  hears('how is Site')
  await answered(0)
  for (const words of ['yeah', 'and then the', 'mm-hmm', 'okay']) { const { ends } = devices; hears(words); await devices.until(() => devices.ends > ends) }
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
