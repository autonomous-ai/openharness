/** An order that names its agent and says what is told to it goes at once: whatever came in between, and though they had said "not yet". Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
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

const PASSES: Asked = { topic: 'Guest passes', spoken: 'Guest passes: circles or squares?', options: ['Circles', 'Squares'] }, SHELF: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }
const THE: Asked = { topic: 'Thẻ khách', spoken: 'Thẻ khách: hình tròn hay hình vuông?', options: ['Hình tròn', 'Hình vuông'] }
const read = async (d: Decision): Promise<Decision> => { talk.line({ touch: 'next', decision: d.id }); await devices.says(); return d }
/** The model has it as the answer to [d], which is right. */
const picks = (d: Decision, at = 1): void => { model = () => delivery.decide(talk.turn(), { decision: d.id, option: d.options[at]!, words: talk.turn()!.heard }) }
const ORDER = 'Tell Mill to use squares for the guest passes.', LENH = 'Bảo Mill dùng hình vuông cho thẻ khách.'
const went = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

it.each([[PASSES, ORDER, 'How is Docs doing?'], [THE, LENH, 'Docs sao rồi?'], [PASSES, 'Mill should use squares for the guest passes.', 'How is Docs doing?'], [PASSES, 'Mill, squares for the guest passes.', 'How is Docs doing?'], [PASSES, 'Tell Mill squares.', 'How is Docs doing?']] as Array<[Asked, string, string]>)('something else came in between: %j "%s"', async (of, order, else_) => {
  const d = await read(add(of)); reply = 'Docs paints the fence.'
  await say(else_); await say(else_ === 'Docs sao rồi?' ? 'Mấy giờ rồi?' : 'What time is it?'); picks(d); await say(order)
  expect(went()).toHaveLength(1); expect(devices.sends[0]!.agentId).toBe(mill.id)
})
it.each([[PASSES, ORDER, "I'm leaning towards circles, but don't tell Mill yet."], [PASSES, ORDER, "Squares, I think. Don't tell Mill yet."], [PASSES, ORDER, 'Not yet, keep it between us.'], [THE, LENH, 'Chắc hình tròn, nhưng khoan nói với Mill.']] as Array<[Asked, string, string]>)('they had said not to tell: %j "%s" behind "%s"', async (of, order, hold) => {
  const d = await read(add(of)); reply = 'Okay.'
  await say(hold); expect(went()).toEqual([])
  picks(d); await say(order)
  expect(went()).toHaveLength(1)
})
it.each(["I'm leaning towards circles, but don't tell Mill yet.", "Don't tell Mill yet."])('and with another question of its agent open: "%s"', async (hold) => {
  const d = await read(add(PASSES)); add(SHELF); reply = 'Okay.'
  await say(hold); reply = 'Docs paints the fence.'; await say('How is Docs doing?'); picks(d); await say(ORDER)
  expect(went()).toHaveLength(1)
})
it.each(['Okay then.', 'Alright.', 'Fine.'])('a vague word behind "not yet" sends nothing: "%s"', async (vague) => {
  const d = await read(add(PASSES)); reply = 'Okay.'
  await say("I'm leaning towards squares, but don't tell Mill yet."); picks(d); await say(vague)
  expect(went()).toEqual([])
})
const TWIN: Asked = { topic: 'Guest passes', spoken: 'Should the guest passes have squares or stripes on the back?', options: ['Squares on the back', 'Stripes on the back'] }
const LONG: Asked = { topic: 'Pass shape', spoken: 'Which shape do you want for them?', options: ['Round ones', 'Square ones'] }
it.each([[PASSES, TWIN], [LONG, TWIN], [LONG, SHELF]] as Array<[Asked, Asked]>)('and another agent asks of the same thing: %j beside %j', async (of, other) => {
  const d = await read(add(of)); await read(add(other, docs)); reply = 'It is nine.'
  await say('What time is it?'); picks(d); await say(ORDER)
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id])
})
it.each([PASSES, LONG])('and it was never read out: %j', async (of) => {
  const d = add(of); await read(add(TWIN, docs)); picks(d); await say(ORDER)
  expect(devices.sends.map((one) => one.agentId)).toEqual([mill.id])
})
it('what it is told is no option of the question that the model has it for: their own words go, and the question stays', async () => {
  const d = add(LONG); await read(add(SHELF, docs)); picks(d); await say('Tell Mill to paint the fence blue.')
  expect(went()).toEqual(['Paint the fence blue.']); expect(decisions.get(d.id)!.how).toBeUndefined()
})
it('and a yes, or a bare answer, behind something else still sends nothing', async () => {
  const d = await read(add(PASSES)); await read(add(TWIN, docs)); reply = 'It is nine.'
  await say('What time is it?'); picks(d); await say('Yes.')
  expect(went()).toEqual([])
})
