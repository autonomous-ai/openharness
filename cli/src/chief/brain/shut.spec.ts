/** A tap while they talk sends what they have said, at once, and the talk goes on (2026-12-30). Until then it
 *  ended the talk behind the answer. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsHalf, lastsByWords } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent
let mind: () => Promise<string>, odds: number, voices: number, clock: number
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  voices = 0
  clock = Date.now()
  odds = 6
  mind = async () => '<say>[calm] I see.</say>'
  const session: Session = { ask: async () => ({ text: await mind(), tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ lasts: lastsByWords, reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, through: readsHalf(halves), now: () => clock })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const settled = async (): Promise<void> => { do await new Promise((done) => setImmediate(done)); while (talk.turn()) }
const hears = (text: string): void => talk.line({ heard: { id: `v${++voices}`, text } })
/** They break off, and a pause ends that: it read as half a sentence. */
const halves = new Set<string>()
const breaksOff = async (text: string): Promise<void> => { halves.add(text); talk.line({ perhaps: { id: `v${voices + 1}`, text } }); await new Promise((done) => setImmediate(done)); hears(text) }
/** They tap it shut, [after] so long. */
const shuts = (after = 3_000): void => { clock += after; talk.line({ touch: 'shut' }) }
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
const sends = (text: string): void => { talk.line({ speaking: true }); shuts(); hears(text) }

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
  shuts()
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
  await answered(clips)
  expect(last()).toEqual({ text: 'Tell me about the… what?' })
})
it('is of nothing that they say after it, where a pause had ended all of it before', async () => {
  hears('we sat there for an hour')
  await answered(0)
  shuts()
  const clips = devices.clips.length
  talk.line({ speaking: true })
  await breaksOff('tell me about the')
  await answered(clips)
  expect(last()).toEqual({ text: 'Tell me about the… what?' })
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
  for (const words of ['yeah', 'mm-hmm', 'okay', 'right']) { const { ends } = devices; hears(words); await devices.until(() => devices.ends > ends) }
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

describe('shut within a second of their opening it, they wanted nothing', () => {
  const dropped = async (line: { text: string; tooMany?: true; ms?: number }): Promise<string[]> => {
    const clips = devices.clips.length, { missed } = devices
    talk.line({ heard: { id: `v${++voices}`, ...line } })
    await devices.until(() => devices.missed > missed || devices.clips.length > clips)
    await settled()
    return devices.clips.slice(clips).map(({ text }) => text)
  }
  it.each([
    ['the room talked too fast to be made out', { text: '', tooMany: true as const }], ['words of the room', { text: 'did you see the match last night' }], ['an order', { text: 'tell Site to stop the test' }],
  ])('whatever is made of it: %s', async (_, line) => {
    shuts(600)
    expect(await dropped({ ...line, ms: 0 })).toEqual([])
    expect(devices.sends).toEqual([])
  })
  it('also a yes, to what was put to them before', async () => {
    await puts()
    clock += 5_000
    talk.line({ touch: 'talk' })
    shuts(900)
    expect(await dropped({ text: 'yes, open it', ms: 0 })).toEqual([])
    expect([devices.sends, decisions.open().length]).toEqual([[], 1])
  })
  it('and where a pause had ended it a moment before the tap', async () => {
    let think: ((_: string) => void) | undefined
    mind = () => new Promise((done) => { think = done })
    clock += 300
    hears('we sat there for an hour')
    while (!think) await new Promise((done) => setImmediate(done))
    shuts(300)
    think('<say>[calm] I see.</say>')
    await settled()
    expect(devices.clips).toEqual([])
  })
  it('later than that it is answered, and asked for again where nothing could be made out', async () => {
    shuts(1_100)
    expect(await dropped({ text: '', tooMany: true, ms: 0 })).toEqual(['Could you say the whole message again?'])
  })
  it('what they had said before they opened it is answered', async () => {
    clock += 5_000
    talk.line({ touch: 'talk' })
    shuts(600)
    clock += 200
    expect(await dropped({ text: 'we sat there for an hour', ms: 4_000 })).toEqual(['I see.'])
  })
  it('and so is all they say once they have opened it again', async () => {
    shuts(600)
    talk.line({ over: 'tap' })
    clock += 3_000
    talk.line({ touch: 'talk' })
    clock += 2_000
    expect(await dropped({ text: 'we sat there for an hour', ms: 0 })).toEqual(['I see.'])
  })
  it('opened by what Chief had said, their words are answered, and only what cannot be made out is let be', async () => {
    clock += 2_000
    hears('we sat there for an hour')
    await answered(0)
    clock += 9_000
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    shuts(600)
    expect(await dropped({ text: '', tooMany: true, ms: 0 })).toEqual([])
    expect(await dropped({ text: 'how is Site', ms: 0 })).toEqual(['I see.'])
  })
})
