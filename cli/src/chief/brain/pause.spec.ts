/** They pause, and whether they are through is read from what they said: the devices hold the microphone open by that (cable/chiefPro.ts). */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Paused } from './pause.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk
/** What was asked, and how each is answered: when the spec says so. */
let asked: Array<Paused & { signal: AbortSignal; is: (chance: number | undefined) => void; fails: () => void }>
let isOut: boolean, answers: number
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  reader.add('Site')
  asked = []
  isOut = false
  answers = 0
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, isOut: () => isOut,
    session: { ask: async () => { answers++; return { text: '<say>It is live.</say>', tokens: 1, run: { out: '<say>It is live.</say>', ms: 1 } } }, close: async () => {} },
    through: ({ said, talk: before }, signal) => new Promise((is, failed) => { asked.push({ said, talk: before, signal, is, fails: () => failed(new Error('no answer')) }) }),
  })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const beta = (): Decision => decisions.add({
  kind: 'design', agent: 'site', message: 1, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: ['All 31 checks pass.'], spoken: 'The beta is ready. Open it tonight?', pick: 1, why: 'x', yes: 0, no: 1,
})

it('what they had said is read once, with what was said before it, and told for that pause', async () => {
  talk.line({ touch: 'next', decision: beta().id })
  const { text } = await devices.says()
  talk.line({ speaking: true })
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  await settle()
  expect(asked).toMatchObject([{ said: 'Tell Site to', talk: { before: { text } } }])
  expect(asked[0]!.talk.before!.ago).toBeLessThan(5_000)
  expect(devices.read).toEqual([])
  asked[0]!.is(0.04)
  await settle()
  expect(devices.read).toEqual([['v1', 0.04]])
})

it('the talk so far goes with it, the words that were answered and what answered them', async () => {
  talk.line({ heard: { id: 'v1', text: 'How is Site?' } })
  await devices.says()
  talk.line({ perhaps: { id: 'v2', text: 'And when was that?' } })
  expect(asked.at(-1)!.talk.past).toMatchObject([{ heard: 'How is Site?', said: 'It is live.' }])
})

it('the same words at another pause are not read again: what is known of them holds there too', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to' } })
  asked[0]!.is(0.04)
  await settle()
  talk.line({ perhaps: { id: 'v3', text: 'Tell Site to' } })
  await settle()
  expect(asked).toHaveLength(1)
  expect(devices.read).toEqual([['v1', 0.04], ['v2', 0.04], ['v3', 0.04]])
})

it.each<[string, () => void]>([
  ['they go on', () => talk.line({ speaking: true })], ['more of it is there', () => talk.line({ perhaps: { id: 'v2', text: 'Tell Site to stop' } })],
  ['it was all', () => talk.line({ heard: { id: 'v1', text: 'Tell Site to' } })], ['the talk is over', () => talk.line({ over: 'silence' })], ['Chief ends', () => { void talk.close() }],
])('nothing is told of it once %s, and whoever reads it stops', async (_, goesOn) => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  goesOn()
  expect(asked[0]!.signal.aborted).toBe(true)
  asked[0]!.is(0.04)
  await settle()
  expect(devices.read).toEqual([])
})

it('the same words in the next recording are another pause of theirs: there they may be all of it', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ heard: { id: 'v1', text: 'Tell Site to' } })
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to' } })
  expect(asked).toHaveLength(2)
})

it('with no idea, or no answer, nobody is told anything, and with a model that is out nobody is asked', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'Tell Site to' } })
  asked[0]!.is(undefined)
  talk.line({ perhaps: { id: 'v2', text: 'Tell Site to stop' } })
  asked[1]!.fails()
  await settle()
  isOut = true
  talk.line({ perhaps: { id: 'v3', text: 'Tell Site to stop now' } })
  await settle()
  expect([asked.length, devices.read]).toEqual([2, []])
})

it('it holds nothing up: what they may have asked is thought about at the same time', async () => {
  talk.line({ perhaps: { id: 'v1', text: 'How is Site doing with the menu?' } })
  await settle()
  expect([asked.length, answers]).toEqual([1, 1])
  talk.line({ heard: { id: 'v1', text: 'How is Site doing with the menu?' } })
  expect(await devices.says()).toMatchObject({ text: 'It is live.' })
})

it('a key they read out goes to nobody', () => {
  talk.line({ perhaps: { id: 'v1', text: `The key is sk-ant-${'a1B2'.repeat(12)} and` } })
  expect(asked[0]!.said).not.toContain('a1B2a1B2')
})
