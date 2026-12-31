/** What waits for their yes, over what they only ask in between: a "send it through" is to that, and to nothing put aside before it. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, site: ChiefAgent, docs: ChiefAgent
/** The model, which takes everything for a yes when it is [eager]. */
let eager: (() => Promise<unknown>) | undefined
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  eager = undefined
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { await eager?.(); return { text: '<say>Tell me more.</say>', tokens: 1 } }), close: async () => {} }, log: () => {}, bears: async () => [] })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `s${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text.replace(/^\[\w+\] /, '') : ''
}
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text)

const COOKBOOKS = 'Should the old cookbooks be kept or given away?'
const books = (): Promise<Decision> => ask(COOKBOOKS, { options: ['Keep them', 'Give them away'], kind: 'delete' })
/** What they chose is read back to them. */
const changed = async (): Promise<string> => {
  await books()
  const back = await say('Give them away.')
  expect([back, sent()]).toEqual([expect.stringMatching(/give them away/i), []])
  return back
}

describe('what was read back waits for their yes, whatever they ask in between', () => {
  it.each(['Send it through, then.', 'Okay, send it.', 'Go ahead and send it.', 'Send it off, please.', 'Send it through, then. What about the other one?', 'Gửi đi nhé.'])('"%s": what cannot be taken back is asked once more, and is never what they had put aside', async (words) => {
    await changed(); await say('What exactly did you tell them?')
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/give them away\?/i), []])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Give them away/)])
  })
  it('the model hears what waits, and that nothing else does', async () => {
    const back = await changed(); let waits: string | undefined
    eager = async () => { waits = talk.turn()?.waits }
    await say('How many shelves are there in that room?')
    expect(waits).toBe(back)
  })
  it.each(['No, leave it.', 'Forget it.'])('but not behind "%s"', async (words) => {
    await changed(); await say(words); await say('Send it through.')
    expect(sent().filter((one) => /^(?:give|keep)/i.test(one))).toEqual([])
  })
  it('and where nothing waits for a yes, they are asked which', async () => {
    await books(); await say('What exactly did you tell them?')
    expect([await say('Send it through, then.'), sent()]).toEqual([expect.stringMatching(/keep them.*give them away/i), []])
  })
  it('while a question of sending has its answer', async () => {
    await ask('The letter is ready. Send it to the choir?', { options: ['Send it', 'Not yet'] }); await say('Send it.')
    expect(sent()).toEqual([expect.stringMatching(/^Send it/)])
  })
})
