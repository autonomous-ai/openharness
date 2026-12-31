/** A question that stood beside an order: what Chief offers to ask an agent is that question, and never the order again, which went. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, orders: async () => true })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string, unsure?: string[]): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${from}`, text, ...(unsure && { unsure }) } })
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
  expect(await say('When is the fair? And Otter should hide the sign.')).toMatch(/Told Otter: hide the sign\..*fair/)
})

// What stood between the two, or copied words that took in the question, left it unseen: they heard "Sent to Otter!" and nothing of what they had asked.
it.each([
  ['How many gates are drawn? Also, tell Otter to draw the small one first.', 'tell Otter to draw the small one first', 'Draw the small one first.'],
  ['Mấy cái cổng vẽ xong rồi? Với lại kêu Otter vẽ cái nhỏ trước.', 'kêu Otter vẽ cái nhỏ trước', 'Vẽ cái nhỏ trước.'],
  ['Có mấy cái cổng bị lệch? Với lại kêu Otter vẽ cái nhỏ trước.', 'kêu Otter vẽ cái nhỏ trước', 'Vẽ cái nhỏ trước.'],
  ['What did Otter draw? And tell it to hide the sign.', 'What did Otter draw? And tell it to hide the sign', 'Hide the sign.'],
])('"%s": the question is answered as well, whatever stood between and whatever was copied', async (heard, words, message) => {
  tells = { agents: ['Otter'], message, words }; unseen = 'Eleven of them, by its last word.'
  expect(await say(heard)).toMatch(/Otter.*Eleven of them/)
  expect(devices.sends).toHaveLength(1)
})
it('an order that is a question itself is no question beside it', async () => {
  tells = { agents: ['Otter'], message: 'When is the fair?', words: 'Can you ask Otter when the fair is?' }; unseen = 'Eleven of them.'
  expect(await say('Can you ask Otter when the fair is?')).not.toContain('Eleven')
})
it('where the order is read back first, the question is answered after their yes, and once', async () => {
  // One word of it may have been heard wrong.
  tells = { agents: ['Otter'], message: 'The small gate in green.', words: 'Otter, the small gate in green' }; unseen = 'Eleven of them, by its last word.'
  expect(await say('How many gates are drawn? Otter, the small gate in green.', ['green'])).toMatch(/Otter.*\?$/)
  expect(devices.sends).toEqual([])
  expect(await say('Yes.')).toMatch(/Otter.*Eleven of them/)
  expect(devices.sends).toHaveLength(1)
  expect(devices.sends[0]!.text).not.toContain('How many')
})

// The same recording made out longer, and one of its own right after: who had the order a moment before was asked for once more.
describe('the same order for one more', () => {
  const told = async (id: string, text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id, text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((one) => one.text).join(' ')
  }
  it.each([['the same recording', 'r1'], ['the next one', 'r2']])('%s: that one alone gets it, and nobody asks what the first is to be told', async (_, id) => {
    tells = { agents: ['Lamp'], message: 'Count the chairs.', words: 'Tell Lamp to count the chairs' }; unseen = ''
    await told('r1', 'Tell Lamp to count the chairs.')
    tells = { agents: ['Otter'], message: 'Count the chairs.', words: 'Tell Lamp and Otter to count the chairs' }
    const heard = await told(id, 'Tell Lamp and Otter to count the chairs.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['Count the chairs.', 'Count the chairs.'])
    expect(heard).toMatch(/Otter/); expect(heard).not.toContain('?')
  })
  it('another order for the first is still asked for', async () => {
    tells = { agents: ['Lamp'], message: 'Dust the shelves.', words: 'Tell Lamp to dust the shelves' }; unseen = ''
    await told('r1', 'Tell Lamp to dust the shelves.')
    tells = { agents: ['Otter'], message: 'Count the chairs.', words: 'Tell Lamp and Otter to count the chairs' }
    expect(await told('r2', 'Tell Lamp and Otter to count the chairs.')).toMatch(/Lamp\?/)
  })
})
