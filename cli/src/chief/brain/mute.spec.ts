/** A Pro whose port gives too little for a voice. His words had counted as said, and the microphone opened behind each: they were asked things that
 *  nobody had heard. What did not sound is kept, and comes once there is a voice. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'

const SECOND = 1_000, MINUTE = 60 * SECOND, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent
/** What the model was told, and what it says. */
let told: string[], says: string, slow: Promise<void> | undefined
/** An order that the model carries out. What deletes is read back first. */
let order: string | undefined, streams: string | undefined, delivery: Delivery
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); told = []; slow = order = streams = undefined; says = 'The page has three parts. The last one is short.'
  site = reader.add('Site')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => /delete/i.test(chosen) })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, claims: readsSent(),
    session: { ask: async (text, options) => { told.push(text); if (streams) options?.onText?.(`<say>${streams}The`, false); await slow; if (order) { const message = order; order = undefined; await delivery.tell(talk.turn(), { agents: ['Site'], message, words: talk.turn()!.heard }) } return { text: `<say>${says}</say>`, tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const voice = (is: boolean): void => { devices.takes = () => is; talk.line(is ? { pro: true, quiet: false } : { pro: false, quiet: false, isMute: true }) }
const words = (): string[] => devices.clips.map((clip) => clip.text)
const hears = async (text: string): Promise<void> => { talk.line({ heard: { id: `m${++voices}`, text } }); await pass(100) }
/** The clip began, and was over after [ms]: its end was not heard. */
const breaks = async (ms: number): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms); talk.line({ said: { id, ok: false } }); talk.line({ failed: { id } }) }
const heardAll = (): void => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }) }
const asks = (question = 'Open the page tonight?'): Decision => decisions.add({
  kind: 'ship', agent: site.id, message: reader.write(site, 'agent', question).n, question, options: ['Yes', 'Keep it closed'], facts: [], spoken: `The page is ready. ${question}`, pick: 1, why: 'It is untested.',
})

it('an answer that no Pro could say is said once it has a voice, and once', async () => {
  talk.line({ touch: 'talk' }); await hears('What is on the page?')
  heardAll()
  voice(false)
  await hears('And how long is it?')
  expect([words().length, devices.ends]).toEqual([1, 1])
  talk.line({ over: 'lost' }); await pass(5 * MINUTE)
  expect(words()).toHaveLength(1)
  voice(true); await pass(2 * MINUTE)
  expect(words().slice(1)).toEqual([says])
  heardAll(); talk.line({ over: 'silence' }); await pass(60 * MINUTE)
  expect(words()).toHaveLength(2)
})

it('the model is not told that they heard it', async () => {
  talk.line({ touch: 'talk' }); voice(false)
  await hears('What is on the page?')
  talk.line({ over: 'lost' }); voice(true)
  says = 'It is short.'
  talk.line({ touch: 'talk' }); await hears('How long is it?')
  expect(told.at(-1)).not.toContain('three parts')
})

it('nothing is begun while there is no voice, and what waits comes as there is one', async () => {
  voice(false)
  asks(); await pass(30 * MINUTE)
  expect(words()).toEqual([])
  voice(true); await pass(5 * MINUTE)
  expect(words()).toEqual([expect.stringContaining('?')])
})

it('a clip that broke off is said from that sentence on, without what they heard', async () => {
  talk.line({ touch: 'talk' }); await hears('What is on the page?')
  await breaks(2 * SECOND)
  talk.line({ over: 'lost' }); await pass(5 * MINUTE)
  expect(words()).toEqual([says, 'The last one is short.'])
})

it('a question that was cut is put again, and their yes is to that', async () => {
  const d = asks()
  talk.line({ touch: 'next', decision: d.id }); await pass(100)
  await breaks(200)
  talk.line({ over: 'lost' }); await pass(5 * MINUTE)
  expect(words().at(-1)).toMatch(/Open the page tonight\?/)
  heardAll(); await hears('Yes.')
  expect(devices.sends.map((one) => one.agentId)).toEqual([site.id])
})

it.each([['the same again', 'Delete the old pages.'], ['the opposite', 'Keep the old pages.']])('an order that was read back to nobody is not asked about after %s', async (_, more) => {
  talk.line({ touch: 'talk' }); voice(false)
  order = 'Delete the old pages.'; await hears('Tell Site to delete the old pages.')
  expect(devices.sends).toEqual([])
  talk.line({ over: 'lost' }); voice(true)
  talk.line({ touch: 'talk' }); order = more; await hears(`Tell Site to ${more.toLowerCase()}`); heardAll()
  if (words().at(-1)!.endsWith('?')) { await hears('Yes.'); heardAll() }
  const n = [devices.sends.length, words().length]
  expect(n[0]).toBe(1)
  talk.line({ over: 'silence' }); await pass(30 * MINUTE)
  expect([devices.sends.length, words().length]).toEqual(n)
})

it('an order that was read back to nobody is read back once there is a voice, and their yes sends it once', async () => {
  talk.line({ touch: 'talk' }); voice(false)
  order = 'Delete the old pages.'; await hears('Tell Site to delete the old pages.')
  talk.line({ over: 'lost' }); voice(true); await pass(5 * MINUTE)
  expect([words(), devices.sends]).toEqual([[expect.stringMatching(/delete the old pages.*\?/i)], []])
  heardAll(); await hears('Yes.')
  expect(devices.sends).toHaveLength(1)
})

it('what they are to answer is said whole, wherever it broke off', async () => {
  order = 'Delete the old pages.'; talk.line({ touch: 'talk' }); await hears('Tell Site to delete the old pages.')
  const whole = words().at(-1)!
  expect(whole).toContain('?')
  await breaks(MINUTE)
  talk.line({ over: 'lost' }); await pass(5 * MINUTE)
  expect(words().at(-1)).toBe(whole)
})

it('the voice goes under "one moment": what they asked is answered all the same, and that is what comes', async () => {
  let let_ = (): void => {}
  const gate = new Promise<void>((done) => { let_ = done })
  slow = gate
  talk.line({ touch: 'talk' }); talk.line({ heard: { id: 'slow', text: 'What is on the page?' } }); await pass(5 * SECOND)
  const { id } = devices.pieces.at(-1)!
  talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: false } }); talk.line({ failed: { id, isSilent: true } }); talk.line({ over: 'lost' })
  devices.takes = (clip) => clip.answers === undefined
  let_(); await pass(5 * MINUTE)
  expect(words().filter((one) => one.includes('three parts'))).toHaveLength(1)
})

it('an answer whose beginning made no sound is said from its beginning', async () => {
  let let_ = (): void => {}
  slow = new Promise<void>((done) => { let_ = done }); streams = 'The page has three parts. '
  talk.line({ touch: 'talk' }); talk.line({ heard: { id: 'streamed', text: 'What is on the page?' } }); await pass(3 * SECOND)
  const { id, text } = devices.pieces.at(-1)!
  expect(text).toContain('three parts')
  talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: false } }); talk.line({ failed: { id, isSilent: true } }); talk.line({ over: 'lost' })
  const from = devices.pieces.length
  let_(); await pass(5 * MINUTE)
  expect(devices.pieces.slice(from).map((one) => one.text)).toEqual([says])
})

it('a question that they tapped again and heard does not come once more', async () => {
  const d = asks()
  talk.line({ touch: 'next', decision: d.id }); await pass(100)
  await breaks(200)
  talk.line({ touch: 'next', decision: d.id }); await pass(100)
  heardAll(); talk.line({ over: 'silence' }); await pass(9 * MINUTE)
  expect(words()).toHaveLength(2)
})

it('an agent that takes their word a minute later, or never does: with no voice they hear what became of it, and not that it is on its way', async () => {
  talk.line({ touch: 'talk' }); voice(false)
  devices.taking = async () => { await new Promise((done) => setTimeout(done, MINUTE)); return { ok: false, reason: 'gone' } as never }
  order = 'Use the old font.'; await hears('Tell Site to use the old font.')
  await pass(30 * SECOND); talk.line({ over: 'lost' }); await pass(MINUTE)
  voice(true); await pass(5 * MINUTE)
  expect(words().join(' ')).toMatch(/Site/)
  expect(words().join(' ')).not.toMatch(/on its way|passing that on|Sent to/)
})

it('nor is a goodbye kept, that nobody heard', async () => {
  talk.line({ touch: 'talk' }); voice(false)
  await hears('Thanks, bye.')
  talk.line({ over: 'lost' }); voice(true); await pass(30 * MINUTE)
  expect(words()).toEqual([])
})

// One that they had tapped was not said later, in case somebody else was there by then.
it('a question that they tapped while there was no voice is read out once there is one, and their yes is to that', async () => {
  voice(false)
  const d = asks('Pay the 480 dollars?')
  talk.line({ touch: 'next', decision: d.id }); await pass(100)
  expect(words()).toEqual([])
  talk.line({ over: 'lost' }); voice(true); await pass(5 * MINUTE)
  expect(words()).toEqual([expect.stringContaining('Pay the 480 dollars?')])
  heardAll(); await hears('Yes.')
  expect([words().length, devices.sends.length]).toEqual([2, 1])
})

it('one that was answered elsewhere meanwhile is not', async () => {
  const d = asks()
  talk.line({ touch: 'next', decision: d.id }); await pass(100)
  await breaks(200)
  voice(false); talk.line({ over: 'lost' })
  decisions.close(d.id, 'typed', { words: 'Yes' })
  voice(true); await pass(10 * MINUTE)
  expect(words()).toHaveLength(1)
})

it('one that breaks off each time is not said for ever', async () => {
  talk.line({ touch: 'talk' }); await hears('What is on the page?')
  for (let i = 0; i < 6; i++) { const n = words().length; await breaks(0); talk.line({ over: 'lost' }); await pass(20 * MINUTE); if (words().length === n) break }
  expect(words()).toHaveLength(3)
})

it('what they cut off themselves is not said again', async () => {
  talk.line({ touch: 'talk' }); await hears('What is on the page?')
  const { id } = devices.clips.at(-1)!
  talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(500); talk.line({ said: { id, ok: false } }); talk.line({ touch: 'stop' })
  talk.line({ over: 'silence' }); await pass(10 * MINUTE)
  expect(words()).toHaveLength(1)
})
