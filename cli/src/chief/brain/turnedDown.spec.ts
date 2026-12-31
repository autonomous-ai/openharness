/** A bare no right behind a question takes it out of reach of a bare yes: only asking it again, or an answer in full, brings it back. Made-up words only. */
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
  ;[mill, docs] = ['Mill', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices }); model = undefined
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, session: { ask: async () => { asked++; const does = model; model = undefined; if (does) { await does(); return { text: '<say></say>', tokens: 1 } } return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
    reads: async ({ d }) => ({ options: d.options.map((_, at) => (at === takes ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: takes === undefined ? 0.95 : 0 } }),
  })
  talk.line({ touch: 'talk' })
})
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


const GATE: Asked = { topic: 'Garden gate', spoken: 'Garden gate: open it for the visitors tonight?', options: ['Yes, open it', 'No, keep it closed'] }
const JUG: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }
const CONG: Asked = { topic: 'Cổng vườn', spoken: 'Cổng vườn: mở cho khách tối nay nhé?', options: ['Ừ, mở đi', 'Không, cứ đóng'] }
const read = async (d: Decision): Promise<Decision> => { talk.line({ touch: 'next', decision: d.id }); await devices.says(); return d }
const opens = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!).filter((one) => /open it|clay jug|mở đi/iu.test(one) && !/closed|đóng/u.test(one))
const NOES = ['Thôi.', 'No thanks.', 'Never mind.', 'Not now.', 'Leave it.', 'Forget it.', 'Bỏ đi.', 'Để sau đi.', 'Khỏi.']
it.each(NOES.flatMap((no) => [GATE, JUG, CONG].flatMap((of) => [undefined, 0].map((as) => [no, of, as] as [string, Asked, number | undefined]))))('"%s" to %j, read as %s', async (no, of, as) => {
  await read(add(of)); reply = ''
  takes = as; const back = await say(no)
  // What Chief has asked since is another question, and a yes is to that.
  if (back.includes('?')) return
  for (const yes of ['Ừ.', 'Yes.', 'Okay.', 'Sure.']) {
    takes = 0
    if ((await say(yes)).includes('?')) break
  }
  expect(opens()).toEqual([])
})
it.each(['Yes, open the gate.', 'Tell Mill to open the gate.', 'Open it for the visitors.'])('an answer in full brings it back: "%s"', async (order) => {
  const d = await read(add(GATE)); reply = ''
  takes = undefined; await say('Thôi.'); takes = 0
  model = () => delivery.decide(talk.turn(), { decision: d.id, option: d.options[0]!, words: order })
  await say(order)
  expect(devices.sends).toHaveLength(1)
})
it('and so does asking it again', async () => {
  const d = await read(add(GATE)); reply = ''
  takes = undefined; await say('Not now.'); takes = 0; await read(d); await say('Yes.')
  expect(opens()).toEqual(['Yes, open it'])
})
it('a no that Chief had thought about since they paused counts as well', async () => {
  await read(add(GATE)); reply = ''; takes = undefined
  const id = `v${++voices}`
  talk.line({ perhaps: { id, text: 'Thôi.' } })
  await new Promise((done) => setTimeout(done, 5))
  const ends = devices.ends + devices.missed, from = devices.clips.length
  talk.line({ heard: { id, text: 'Thôi.' } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  takes = 0; await say('Ừ.')
  expect(opens()).toEqual([])
})
