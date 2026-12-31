/** While something is being talked over, nothing of another agent's comes behind an answer: it comes once that is done (Ken, 2026-12-31). Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const QUESTION = 'The market sign is ready: should it show a fish or a crab?'
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, bakery: ChiefAgent, isUrgent: boolean, hears: number
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); gives = '<say></say>'; isUrgent = false; hears = 0
  const book = new Book(folder()), its = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  bakery = ['Site', 'Garden', 'Bakery'].map((name) => its.add(name))[2]!
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery: openDelivery({ reader: its, decisions, devices }), devices, session: { ask: async () => ({ text: gives, tokens: 1 }), close: async () => {} }, log: () => {},
    whom: async () => 4, isUrgent: () => isUrgent, trace: (step) => step.id ?? `t${++hears}`,
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  its.write(bakery, 'agent', QUESTION)
  decisions.add({ kind: 'design', agent: bakery.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign' })
  talk.changed(); await pass(25_000)
  expect(devices.clips.at(-1)?.text).toMatch(/got a minute\?/i)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, answer = ''): Promise<string> => {
  gives = `<say>${answer}</say>`
  const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } }); await pass(8_000)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
const TURNS = [
  ['How is Garden doing?', '[calm] The map has three rivers by now.'],
  ['Why does that take so long?', '[calm] The river was drawn twice.'],
  ['And the other one?', '[calm] The price list has two pages.'],
] as const

describe('something of theirs is being talked over', () => {
  it('no answer carries what Chief came for, and it comes once they are done with that', async () => {
    for (const [words, answer] of TURNS) {
      const heard = await say(words, answer)
      expect(heard).toContain(answer.replace('[calm] ', ''))
      expect(heard).not.toMatch(/fish|crab|Bakery/)
    }
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('what is urgent comes behind the first answer all the same', async () => {
    isUrgent = true
    expect(await say(...TURNS[0])).toContain('a fish or a crab?')
  })
  it('they say no more: it comes again soon after that talk, and does not rest for an hour', async () => {
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(11 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toContain('Bakery')
  })
  it('a yes to "Got a minute?" has it said at once', async () => {
    expect(await say('Yes.')).toContain('a fish or a crab?')
  })
})
