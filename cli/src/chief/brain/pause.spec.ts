/** They pause, and whether they are through is read from what they said: the devices hold the microphone open by that (cable/chiefPro.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
/** What the model was given each time. */
let heard: string[]
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  reader.add('Site')
  asked = []
  isOut = false
  answers = 0
  heard = []
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, isOut: () => isOut,
    session: { ask: async (text) => { answers++; heard.push(text); return { text: '<say>It is live.</say>', tokens: 1, run: { out: '<say>It is live.</say>', ms: 1 } } }, close: async () => {} },
    through: ({ said, talk: before }, signal) => new Promise((is, failed) => { asked.push({ said, talk: before, signal, is, fails: () => failed(new Error('no answer')) }) }),
  })
})
afterEach(async () => { vi.useRealTimers(); await talk.close(); decisions.stop() })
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

/** What they have said is over, by the devices' word, and nobody has made anything of it yet but this reading. */
describe('what is over in the middle of a sentence', () => {
  const says = async (text: string, chance: number | undefined): Promise<void> => {
    const id = `w${asked.length}`
    talk.line({ perhaps: { id, text } })
    asked.at(-1)!.is(chance)
    await settle()
    talk.line({ heard: { id, text } })
    await settle()
  }
  // Lists of words that no sentence ends with had these, and nothing was answered to them.
  it.each(['Tell Site to bring the one we came in on.', 'bảo Site đếm bốn con', 'nhờ Site mang ba cái', 'nhắc Site khoá cửa trước khi về', 'the one that it is for'])('"%s" is whole where it reads so: it is answered', async (words) => {
    await says(words, 0.96)
    expect([answers > 0, devices.ends]).toEqual([true, 0])
  })
  it('one that reads as half is not, and what they say next is the rest of it', async () => {
    await says('Tell Site the red', 0.03)
    expect([devices.clips, devices.ends, devices.missed]).toEqual([[], 1, 0])
    await says('one stays on the left', 0.97)
    // The reading had all of it.
    expect(asked.at(-1)!.said).toBe('Tell Site the red one stays on the left')
    expect(heard.join('\n')).toContain('Tell Site the red one stays on the left')
  })
  it('an order is not lost where nothing more comes: it is answered as it is after a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await says('Tell Site the red', 0.03)
    const asked_ = answers
    await vi.advanceTimersByTimeAsync(2_500)
    expect(answers).toBe(asked_)
    await vi.advanceTimersByTimeAsync(1_000)
    vi.useRealTimers()
    await settle()
    expect(heard.slice(asked_).join('\n')).toContain('Tell Site the red')
  })
  it.each([['nobody read it', undefined], ['it is as likely as not', 0.5]] as const)('where %s it is answered at once', async (_, chance) => {
    await says('Tell Site the red', chance)
    expect(answers).toBeGreaterThan(0)
  })
  it('and where they tapped to send it, whatever it reads like', async () => {
    talk.line({ touch: 'talk' })
    talk.line({ speaking: true })
    talk.line({ perhaps: { id: 't1', text: 'Tell Site the red' } })
    asked.at(-1)!.is(0.03)
    await settle()
    talk.line({ touch: 'shut' })
    talk.line({ heard: { id: 't1', text: 'Tell Site the red' } })
    await settle()
    expect(answers).toBeGreaterThan(0)
  })
})

it('a key they read out goes to nobody', () => {
  talk.line({ perhaps: { id: 'v1', text: `The key is sk-ant-${'a1B2'.repeat(12)} and` } })
  expect(asked[0]!.said).not.toContain('a1B2a1B2')
})
