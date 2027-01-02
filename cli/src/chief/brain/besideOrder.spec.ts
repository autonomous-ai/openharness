/** A question that stood beside an order: what Chief offers to ask an agent is that question, and never the order again, which went. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Reading } from './reads.js'
import type { AskOptions, Calls } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, calls: Calls | undefined, decisions: Decisions, talk: Talk, tells: { agents: string[]; message: string; words: string } | undefined, unseen: string, reading: Reading | undefined
beforeEach(async () => {
  const book = new Book(folder()), reader = new FakeReader()
  devices = new FakeDevices()
  calls = reading = undefined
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
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, orders: async () => true, reads: async () => reading })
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
  // Words of it may be missing.
  tells = { agents: ['Otter'], message: 'The small gate in green.', words: 'Otter, the small gate in green' }; unseen = 'Eleven of them, by its last word.'
  expect(await say('How many gates are drawn? Otter, the small gate in green.', 'How many gates are drawn Otter the small gate in green'.split(' '))).toMatch(/Otter.*\?$/)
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

// "Told Garden: print the trail map." "Garden is on the trail map, and it has not said anything since yesterday.", 6 times of 9: it sounds as if the order had not arrived (2027-01-01).
describe('an answer and an order in one breath, and nothing else', () => {
  const LEAVES: Reading = { options: [0, 1], ways: { own: 0, later: 0, over: 0, else: 0 } }
  const asks = async (): Promise<void> => {
    const from = devices.clips.length, d = decisions.add({ kind: 'delete', agent: 'lamp-0000-4000', message: 1, question: 'Remove the 12 old recipes?', options: ['Remove them', 'Leave them'], facts: [], spoken: 'Remove the 12 old recipes?', pick: 0, why: '' } as unknown as Parameters<Decisions['add']>[0])
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  }
  it.each([
    ['No. I want Otter to print the trail map.', 'I want Otter to print the trail map', 'Print the trail map.', "Otter is on the trail map, and it hasn't said anything since yesterday.", 'yesterday'],
    ['No. Tell Otter to print the trail map.', 'Tell Otter to print the trail map', 'Print the trail map.', 'Otter is working on the trail map.', 'working'],
    ['No. Could you ask Otter to print the trail map, please?', 'Could you ask Otter to print the trail map', 'Print the trail map.', 'Otter has been on the trail map since yesterday.', 'yesterday'],
    ['Không. Bảo Otter in bản đồ đường mòn.', 'Bảo Otter in bản đồ đường mòn', 'In bản đồ đường mòn.', 'Otter đang làm bản đồ đường mòn, từ hôm qua chưa nói gì.', 'hôm qua'],
  ])('nothing old is said of whom it went to: "%s"', async (heard, words, message, old, not) => {
    await asks(); tells = { agents: ['Otter'], message, words }; unseen = old; reading = LEAVES
    const said = await say(heard)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toContain(message)
    expect(said).toMatch(/Otter/); expect(said).not.toContain(not)
  })
  it.each([
    ['No. Tell Otter to print the trail map and the price list.', 'The price list did not go.'], ['No. Tell Otter to print the trail map by Friday.', 'Friday did not go.'], ['No. Tell Otter to print the trail map, but not the back page.', 'The back page did not go.'],
    ['No. Tell Otter to print the trail map twice.', 'Twice did not go.'], ['No. Tell Otter to print the trail map in blue.', 'The colour did not go.'], ['No. Tell Otter and Lamp to print the trail map.', 'Lamp got nothing.'],
    ['No. Tell Otter to print the trail map, and I want to know when the fair is.', 'The fair is on Sunday.'],
    ['No. Tell Otter not to print the trail map.', 'The not did not go.'], ['No. Tell Otter to print the trail map first.', 'First did not go.'], ['No. Tell Otter to print all the trail maps.', 'All did not go.'],
  ])('and what did not go with it they hear: "%s"', async (heard, missed) => {
    await asks(); tells = { agents: ['Otter'], message: 'Print the trail map.', words: 'Tell Otter to print the trail map' }; unseen = missed; reading = LEAVES
    expect(await say(heard)).toContain(missed)
  })
  it('and so in Vietnamese', async () => {
    await asks(); tells = { agents: ['Otter'], message: 'In bản đồ đường mòn.', words: 'Bảo Otter in bản đồ đường mòn' }; unseen = 'Bảng giá chưa gửi.'; reading = LEAVES
    expect(await say('Không. Bảo Otter in bản đồ đường mòn và bảng giá.')).toContain('Bảng giá')
  })
  it('and what they ask behind it is answered', async () => {
    await asks(); tells = { agents: ['Otter'], message: 'Print the trail map.', words: 'Tell Otter to print the trail map' }; unseen = 'The fair is on Sunday.'; reading = LEAVES
    expect(await say('No. Tell Otter to print the trail map. When is the fair?')).toContain('Sunday')
  })
})
