/** While something is being talked over, nothing of another agent's comes behind an answer or an order: it comes once that is done (2026-12-31). Made-up words only. */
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
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, tells: string | undefined, bakery: ChiefAgent, isUrgent: boolean, hears: number
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); gives = '<say></say>'; tells = undefined; isUrgent = false; hears = 0
  const book = new Book(folder()), its = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  bakery = ['Site', 'Garden', 'Bakery'].map((name) => its.add(name))[2]!
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader: its, decisions, devices })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery, devices, log: () => {},
    session: { ask: async () => {
      if (tells) { const message = tells; tells = undefined; await delivery.tell(talk.turn()!, { agents: ['Site'], message, words: talk.turn()!.heard }) }
      return { text: gives, tokens: 1 }
    }, close: async () => {} },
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
  it.each([false, true])('an order is done with no word of it, and it comes as they take note of that (urgent: %s)', async (urgent) => {
    isUrgent = urgent; tells = 'Draft a lunch invitation for noon.'
    const heard = await say('Tell Site to draft a lunch invitation for noon.')
    expect(devices.sends).toHaveLength(1)
    expect(heard).toMatch(/Site/)
    expect(heard).not.toMatch(/fish|crab|Bakery/)
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('what is urgent comes behind no answer either', async () => {
    isUrgent = true
    for (const [words, answer] of TURNS) expect(await say(words, answer)).not.toMatch(/fish|crab|Bakery/)
    expect(await say('How fast do you usually answer?')).toMatch(/^(?:\[\w+\] )?I usually answer in a few seconds\. Looking things up can take longer\.$/)
    expect(await say('What waits?')).toMatch(/fish|market sign/)
  })
  it('what is urgent comes a minute after they fell silent', async () => {
    isUrgent = true
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(2 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Bakery|market sign/)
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
