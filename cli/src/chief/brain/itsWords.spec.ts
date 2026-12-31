/** What the model answered is what they hear: code cuts none of it for something else that waits, and puts no sentence of its own in its place. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, reader: FakeReader, decisions: Decisions, talk: Talk, says: string[], asks: number, isOrder: boolean, borne: (one: string) => boolean, found: boolean
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, says, asks, isOrder, borne, found] = [new FakeReader(), new FakeDevices(), [], 0, false, () => true, false]
  for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session = { ask: async () => { asks++; if (found) Object.assign(talk.turn()!, { looks: ['read_agent'], hasFound: true }); return { text: `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>`, tokens: 1 } }, close: async () => {} }
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices, fits: async () => 'so', settles: async () => 'send' }), devices, session, log: () => {},
    orders: async () => isOrder, bears: async ({ sentences }) => sentences.filter(borne),
  })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: randomUUID(), text } })
  await devices.until(() => devices.clips.length > from && !devices.clips.at(-1)!.more)
  return devices.clips.slice(from).map(({ text: one }) => one.replace(/\[\w+\] ?/g, '')).join(' ')
}
const agent = (name: string) => reader.agents().find((one) => one.name === name)!
const waits = (name: string, spoken: string, more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'design', agent: agent(name).id, message: reader.write(agent(name), 'agent', spoken).n, question: spoken, options: ['Yes', 'No'], facts: [], spoken, pick: 0, why: 'x', ...more })

it('a question that waits comes after their next word where there is no room for it behind the answer', async () => {
  const d = waits('Ribbon', 'The ribbon for it is cut to length, and lies ready beside the two boxes in the hall. Tie the ribbon on the small box, or the tall one?', { options: ['The small box', 'The tall one'], topic: 'Market ribbon' })
  const answer = 'Monday went well. Eleven stalls are booked, and the band is paid until late in the evening.'
  says = [`${answer} Tie the ribbon on the small box, or the tall one?`]
  expect(await say('how is the market going')).toBe(answer)
  expect(decisions.get(d.id)!.how).toBeUndefined()
  // It comes behind the next one.
  says = ['Glad to hear it.']
  expect(await say('good, thanks')).toContain('Tie the ribbon on the small box, or the tall one?')
})
it.each([['when did Otter send the crates', 'Nobody has said when the crates went.'], ['Otter gửi mấy cái thùng khi nào vậy', 'Chưa ai nói mấy cái thùng đi lúc nào.']])('that nobody has said it is said as the model says it: "%s"', async (heard, answer) => {
  found = true
  reader.write(agent('Otter'), 'agent', 'Four of the six crates are painted.', { state: 'working' })
  says = [answer]
  expect(await say(heard)).toContain(answer.replace(/[.]$/, ''))
})
it.each([['Otter, paint the gate red. How many crates are painted?', 'Four crates are painted.'], ['Otter sơn cổng màu đỏ nha. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.']])('beside an order that did not go the answer to their question is heard too: "%s"', async (heard, answer) => {
  isOrder = true
  says = [answer]
  const heardNow = await say(heard)
  expect(heardNow).toContain(answer)
  expect(heardNow.replace(answer, '')).toMatch(/Otter/)
  expect(devices.sends).toEqual([])
  // What nothing bears out is not said, as before.
  borne = () => false
  expect(await say(heard)).not.toContain(answer)
})
