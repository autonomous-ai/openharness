/** What they only tell, and order nobody, is sent to nobody unasked: at most Chief asks whether that agent is to hear it. Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let delivery: Delivery, model: (() => Promise<unknown>) | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, mill: ChiefAgent, docs: ChiefAgent, reply: string, takes: number | undefined, voices: number, clock: number, asked: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; reply = 'I see.'; takes = undefined; asked = 0
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill, docs] = ['Cleaner', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, settles: async () => 'send' }); model = undefined
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, orders: async () => holds, log: () => {}, now, session: { ask: async () => { asked++; const does = model; model = undefined; if (does) { await does(); return { text: '<say></say>', tokens: 1 } } return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
    reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
  })
  talk.line({ touch: 'talk' })
})
let holds: boolean | undefined = false
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
type Asked = Pick<Decision, 'spoken' | 'options' | 'topic'>
const add = (of: Asked, agent = mill): Decision => { clock += 30_000; return decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', of.spoken).n, question: of.spoken, facts: [], pick: 0, why: '', yes: 0, no: 1, ...of } as Parameters<Decisions['add']>[0]) }
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)


const tells = (agent: string, message: string, words: string): void => { model = () => delivery.tell(talk.turn(), { agents: [agent], message, words }) }
const PHOTOS = 'I am removing old pictures from the album: 40 of 120 are gone.', ANH = 'Đang xoá mấy tấm hình cũ trong album.'
it.each([
  ['By the way, the pictures from the lake are still needed, for the album.', PHOTOS],
  ['The pictures from the lake are still needed.', PHOTOS],
  ['Oh, and those pictures from last summer are still in use.', PHOTOS],
  ['The album was moved to Friday, by the way.', PHOTOS],
  ['Mum has the old pictures too.', PHOTOS],
  ['Nhân tiện, mấy tấm hình ở hồ vẫn còn cần.', ANH],
  ['Mấy tấm hình ở hồ vẫn cần cho album.', ANH],
])('"%s" is asked about, and a yes sends it', async (words, wrote) => {
  reader.write(mill, 'agent', wrote); tells('Cleaner', words.replace(/^(?:By the way|Nhân tiện), /, ''), words)
  expect(await say(words)).toMatch(/^(?:Should I|Shall I|Tell|Bảo|Nhắn|Nói).*Cleaner.*\?$/)
  expect(devices.sends).toEqual([])
  await say(/ấ/.test(words) ? 'Ừ.' : 'Yes.')
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id])
})
beforeEach(() => { holds = false })
it.each(['The soup was too salty today.', 'By the way, the lift is broken again.', 'Hôm nay canh hơi mặn.', 'Nhân tiện, thang máy lại hỏng rồi.'])('and about nobody it stays a remark: "%s"', async (words) => {
  reader.write(mill, 'agent', PHOTOS); tells('Cleaner', words, words); reply = 'Oh no.'
  expect(await say(words)).not.toMatch(/Cleaner/)
  expect(devices.sends).toEqual([])
})
it.each([
  'Tell Cleaner the pictures from the lake are still needed.', 'Cleaner, the pictures from the lake are still needed.', 'Keep the pictures from the lake.', 'The pictures from the lake should stay.',
  'The pictures from the lake have to stay.', "Don't remove the pictures from the lake.", 'I want the pictures from the lake back.', 'Cleaner starts at nine.',
  'Nhắn Cleaner là mấy tấm hình ở hồ vẫn cần.', 'Giữ lại mấy tấm hình ở hồ nhé.', 'Đừng xoá mấy tấm hình ở hồ.', 'Mấy tấm hình ở hồ phải giữ lại.',
])('an order goes as it did: "%s"', async (words) => {
  holds = true; reader.write(mill, 'agent', PHOTOS); tells('Cleaner', words, words); await say(words)
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id])
})
it('what is told right behind an order to that agent belongs to it', async () => {
  holds = true; tells('Cleaner', 'Sort the pictures from the lake.', 'Cleaner, sort the pictures from the lake.'); await say('Cleaner, sort the pictures from the lake.')
  holds = false; tells('Cleaner', 'The album is needed by Friday.', 'The album is needed by Friday.'); await say('The album is needed by Friday.')
  expect(devices.sends).toHaveLength(2)
})
it('nobody could say whether it is an order: it goes as the reader of what is settled has it', async () => {
  holds = undefined; reader.write(mill, 'agent', PHOTOS); tells('Cleaner', 'The pictures from the lake are still needed.', 'The pictures from the lake are still needed.'); await say('The pictures from the lake are still needed.')
  expect(devices.sends).toHaveLength(1)
})
it('whom they named has got it: what the model would tell another beside it is not asked about', async () => {
  holds = true; tells('Cleaner', 'Write the welcome page.', 'Have Cleaner write the welcome page.'); await say('Have Cleaner write the welcome page.')
  model = async () => {
    // Both at once, as the model calls them.
    await Promise.all([['Docs', 'Write the welcome page.'], ['Cleaner', 'Stop the welcome page, Docs is writing it.']].map(([one, message]) => delivery.tell(talk.turn(), { agents: [one!], message: message!, words: 'Actually, Docs it is.' })))
  }
  expect(await say('Actually, Docs it is.')).toBe('Told Docs: write the welcome page.')
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id, docs.id])
})
const ORDERS = ['Use the blue one.', 'Looks good, go on.', 'By the way, leave the lake pictures alone.', 'Keep the pictures from the lake.', "Don't remove the pictures from the lake.", "Don't paint the fence.", 'Dùng màu xanh đi.', 'Được rồi, làm tiếp đi.', 'Nhân tiện, để yên mấy tấm hình ở hồ nhé.', 'Đừng xoá mấy tấm hình ở hồ.']
it.each(ORDERS.flatMap((words) => [false, undefined].map((is) => [words, is] as const)))('an order that names nobody stays one, whatever its reader says: "%s", %s', async (words, is) => {
  holds = is; tells('Cleaner', words, words); await say(words)
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id])
})
it.each(['Everybody, save your work.', 'Everyone stops at noon.', 'Mọi người lưu lại nhé.'].flatMap((words) => [false, undefined].map((is) => [words, is] as const)))('and one to all of them reaches all: "%s", %s', async (words, is) => {
  holds = is; model = () => delivery.tell(talk.turn(), { agents: ['Cleaner', 'Docs'], message: words, words })
  await say(words)
  expect(devices.sends.map((one) => one.agentId).sort()).toEqual([mill.id, docs.id].sort())
})
