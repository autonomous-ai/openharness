/** A question that stood beside an order: what Chief offers to ask an agent is that question, and never the order again, which went. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, calls: Calls | undefined, decisions: Decisions, talk: Talk, tells: { agents: string[]; message: string; words: string } | undefined, unseen: string
beforeEach(async () => {
  const book = new Book(folder()), reader = new FakeReader()
  devices = new FakeDevices()
  calls = undefined
  reader.add('Lamp')
  reader.write(reader.add('Otter'), 'agent', 'I draw the gates for the fair now.')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices })
  const session = {
    ask: async (_: string, { onCalls }: Partial<AskOptions> = {}) => {
      const its = tells
      tells = undefined
      if (its && calls) { onCalls?.(calls); calls.begun = 1 }
      if (its) await delivery.tell(talk.turn(), its)
      const text = its && calls ? '' : unseen
      if (its && calls) calls.begun = calls.all.length
      return { text: `<say>${text}</say>`, tokens: 1 }
    }, close: async () => {},
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${from}`, text } })
  await devices.until(() => devices.clips.length > from)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}

it.each([
  ['How many gates are drawn? And tell Otter to draw the small one first.', 'tell Otter to draw the small one first', 'Draw the small one first.', 'Nobody has said how many gates are drawn yet.', /Shall I ask Otter\?/, 'Yes.', 'How many gates are drawn?', 'small'],
  ['When is the fair? And Otter should hide the sign.', 'Otter should hide the sign', 'Hide the sign.', 'Nobody has said when the fair is yet.', /Shall I ask Otter\?/, 'Yes.', 'When is the fair?', 'sign'],
])('"%s": the order goes once, and a yes to "Shall I ask it?" asks the question alone', async (heard, words, message, said, offer, yes, asks, not) => {
  tells = { agents: ['Otter'], message, words }; unseen = said
  expect(await say(heard)).toMatch(offer)
  expect(devices.sends).toHaveLength(1)
  await say(yes)
  expect(devices.sends).toHaveLength(2)
  expect(devices.sends[1]!.text.split('\n')[0]).toBe(asks)
  expect(devices.sends[1]!.text).not.toContain(not)
})

// It looked for the answer in the same message, found nothing and said nothing: they heard "Sent to Otter!" and no word of what they had asked.
it('is answered also where the model looks something up with the same breath, and then says nothing', async () => {
  tells = { agents: ['Otter'], message: 'Hide the sign.', words: 'Otter should hide the sign' }; unseen = 'Nobody has said when the fair is yet.'
  calls = { all: [{ name: 'tell', input: {} }, { name: 'search', input: {} }], whole: Promise.resolve(), begun: 0 }
  expect(await say('When is the fair? And Otter should hide the sign.')).toMatch(/Sent to Otter!.*fair/)
})
