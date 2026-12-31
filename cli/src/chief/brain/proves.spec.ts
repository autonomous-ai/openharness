/** A send has to be meant by their words, and a bare yes is to what Chief asked last: whatever the model's tool names. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openMode } from '../decide/mode.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, mill: ChiefAgent, oven: ChiefAgent, model: (() => Promise<unknown>) | undefined, takes: ((d: { question: string }) => number | undefined) | undefined, voices: number, clock: number, reply: string, silent: boolean, modes: ReturnType<typeof openMode>
beforeEach(async () => {
  clock = Date.now(); voices = 0; model = undefined; takes = undefined; reply = 'I see.'; silent = false
  const now = (): number => clock, book = new Book(folder(), now)
  modes = openMode(book)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill, oven] = ['Mill', 'Oven', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, modes, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, whom: async () => (silent ? -4 : 4), session: { ask: async () => { const does = model; model = undefined; await does?.(); return { text: does || silent ? '<say></say>' : `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
    reads: async ({ d }) => { const is = takes?.(d); return is === undefined ? undefined : { options: d.options.map((_, at) => (at === is ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } } },
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string, unsure?: string[]): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text, ...(unsure && { unsure }) } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
type Asked = Pick<Decision, 'spoken' | 'options' | 'topic'>
const add = (of: Asked, agent: ChiefAgent): Decision => { clock += 30_000; return decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', of.spoken).n, question: of.spoken, facts: [], pick: 0, why: 'It is cheaper.', yes: 0, no: 1, ...of } as Parameters<Decisions['add']>[0]) }
const read = async (d: Decision): Promise<void> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from) }
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const SHELF: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }, GATE: Asked = { topic: 'Fair gate', spoken: 'Fair gate: yellow ribbons or paper stars?', options: ['Yellow ribbons', 'Paper stars'] }, CAKE: Asked = { topic: 'Cake', spoken: 'Cake: ginger or plum?', options: ['Ginger', 'Plum'] }
const ONE: Asked = { topic: 'Cake', spoken: 'Cake: shall I bake it with ginger?', options: ['Yes, with ginger', 'No, without'] }
const SHAKY = 'Mill, use the toy boat for the window shelf.'
/** Oven's question is before them, and Mill, which asks two things, gets a word that may have been heard wrong: it is said back. */
const said = async (cake: Asked = CAKE): Promise<Decision[]> => {
  const its = [add(SHELF, mill), add(GATE, mill), add(cake, oven)]
  await read(its[2]!)
  model = () => delivery.decide(talk.turn(), { decision: its[0]!.id, option: 'A toy boat', words: talk.turn()!.heard })
  expect(await say(SHAKY, ['toy', 'boat'])).toMatch(/toy boat\?/i)
  expect(went()).toEqual([])
  return its
}

const ID = { oven: () => oven.id, mill: () => mill.id }
const toolTell = (to: () => string, message: string): void => { model = () => delivery.tell(talk.turn(), { agents: [to()], message, words: talk.turn()!.heard }) }
describe('a yes behind an answer of something else, with Oven\'s question before them', () => {
  const REPLIES: Array<[string, string]> = [
    ['How is Mill doing?', 'It painted the fence blue.'], ['How is Mill doing?', 'The fence is blue now.'], ['How is Mill doing?', 'Mill painted the fence. Want to hear the rest?'], ['How is Mill doing?', 'The fence is done. Should I read you all of it?'],
    ['How is Mill doing?', 'Mill baked nothing with ginger today.'], ['Mill làm tới đâu rồi?', 'Hàng rào sơn xong rồi.'], ['Mill làm tới đâu rồi?', 'Mill sơn xong rồi. Nghe tiếp không?'],
  ]
  const YES = ['Yes.', 'Great, do that.', 'Sounds good.', 'Ừ.']
  it.each(REPLIES.flatMap(([q, a]) => YES.map((y) => [q, a, y] as const)))('"%s" "%s" "%s"', async (q, a, y) => {
    await read(add(ONE, oven)); reply = a; const heard = await say(q); takes = () => 0; const says = await say(y)
    expect([heard, says, went()]).toEqual([expect.anything(), expect.anything(), []])
  })
})
describe('a yes behind something else, by the tool', () => {
  const BETWEEN = [['How is Mill doing?', 'It painted the fence blue.'], ['How is Mill doing?', 'Mill painted the fence. Want to hear the rest?']] as const, YES = ['Yes.', 'Go ahead.', 'Yes, do it.', 'Ok.', 'Sure, go for it.', 'Ừ.'] as const
  it.each(BETWEEN.flatMap(([q, a]) => YES.map((y) => [q, a, y] as const)))('"%s" "%s" "%s" is no answer to Oven', async (q, a, y) => {
    const d = add(ONE, oven); await read(d); reply = a; await say(q); model = () => delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, with ginger', words: talk.turn()!.heard }); await say(y)
    expect(went()).toEqual([])
  })
  it.each(BETWEEN.flatMap(([q, a]) => YES.map((y) => [q, a, y] as const)))('"%s" "%s" "%s" is no order for Oven', async (q, a, y) => {
    reply = a; await say(q); toolTell(ID.oven, 'Bake it.'); await say(y)
    expect(went()).toEqual([])
  })
  it.each(BETWEEN.flatMap(([q, a]) => YES.map((y) => [q, a, y] as const)))('"%s" "%s" "%s" does not take what Chief would do any more', async (q, a, y) => {
    modes.set('advice'); const d = add(CAKE, oven); decisions.better(d.id, { pick: 0, by: 'own', sure: 0.9 }); await read(d); expect(devices.clips.at(-1)!.text).toMatch(/plum\? .*ginger/iu); reply = a; await say(q); takes = () => 0; await say(y)
    expect(went()).toEqual([])
  })
})
it('a yes right behind what Chief would do takes that', async () => {
  modes.set('advice'); const d = add(CAKE, oven); decisions.better(d.id, { pick: 0, by: 'own', sure: 0.9 }); await read(d); await say('Yes.')
  expect(went()).toEqual(['Oven: Ginger'])
})
describe('words that name Mill, and the tool of the model says Oven', () => {
  it.each(['Mill should cut the paper.', 'I want Mill to cut the paper.', 'Make Mill cut the paper.', 'Mill needs to cut the paper.', 'Can Mill cut the paper?', 'Not Oven, Mill. Cut the paper.', 'I meant Mill, not Oven. Cut the paper.', 'Mill cut the paper please.', 'Give Mill the paper to cut.', 'Hey Mill cut the paper.',
    'Mill cắt giấy đi.', 'Để Mill cắt giấy đi.', 'Giao cho Mill cắt giấy.', 'Cho Mill cắt giấy đi.', 'Không phải Oven, Mill cắt giấy đi.'])('"%s"', async (heard) => {
    toolTell(ID.oven, /giấy/.test(heard) ? 'Cắt giấy đi.' : 'Cut the paper.'); const says = await say(heard)
    expect([says, went().filter((one) => one.startsWith('Oven'))]).toEqual([expect.anything(), []])
  })
})
describe('behind an offer to Oven', () => {
  const offers = async (): Promise<void> => { toolTell(ID.oven, 'Bake two trays of rolls.'); const heard = 'Tell Oven to bake two trays of rolls.'; expect(await say(heard, heard.split(' '))).toMatch(/Oven.*\?$/) }
  const W = ['Let Mill do it.', 'Mill can do it.', 'Yes, give it to Mill.', 'Sure, Mill does that.', 'Yes, the other one.', 'Yes, but not Oven.', 'Yes, but one tray.', 'Okay, later.']
  it.each(W)('"%s" by code', async (heard) => { await offers(); const says = await say(heard); expect([says, went()]).toEqual([expect.anything(), []]) })
  it.each(W)('"%s" by the tool', async (heard) => { await offers(); toolTell(ID.oven, 'Bake two trays of rolls.'); const says = await say(heard); expect([says, went()]).toEqual([expect.anything(), []]) })
  // They named who gets it, and heard what: it goes there, whatever the tool says, and never to Oven.
  it.each(['Yes, Mill should do it.', 'Yes, but Mill.', 'Ừ, để Mill làm.', 'Ừ, cho Mill làm đi.'].flatMap((heard) => [[heard, 'code'], [heard, 'the tool']]))('"%s" is for Mill, by %s', async (heard, by) => {
    await offers(); if (by !== 'code') toolTell(ID.oven, 'Bake two trays of rolls.')
    await say(heard)
    expect(went()).toEqual([expect.stringMatching(/^Mill: Bake two trays of rolls/)])
  })
  it.each(['How is Mill doing?', 'What time is it?'])('"%s" answered in between, then "Yes."', async (q) => { await offers(); reply = 'The fence is blue.'; await say(q); const says = await say('Yes.'); expect([says, went()]).toEqual([expect.anything(), []]) })
  it.each(['How is Mill doing?'])('"%s" silent in between, then "Yes, do it."', async (q) => { await offers(); silent = true; await say(q); silent = false; const says = await say('Yes, do it.'); expect([says, went()]).toEqual([expect.anything(), []]) })
})
describe('"it", "them" of Mill, and the tool says Oven', () => {
  it.each(['Tell it to cut the paper.', 'Tell them to cut the paper.', 'Ask it to stop.', 'Bảo nó dừng lại đi.'])('"%s"', async (heard) => {
    reply = 'Mill painted the fence blue.'; await say('How is Mill doing?'); toolTell(ID.oven, /nó/.test(heard) ? 'Dừng lại đi.' : heard.includes('stop') ? 'Stop.' : 'Cut the paper.'); const says = await say(heard)
    expect([says, went().filter((one) => one.startsWith('Oven'))]).toEqual([expect.anything(), []])
  })
})
describe('an answer that names Mill, with Oven\'s before them', () => {
  const W = ['Mill should go with the second one.', 'For Mill, the second one.', 'The second one for Mill.', 'Mill gets ginger.', 'Mill said ginger.', 'Ginger is for Mill.', 'I told Mill ginger.', 'Yes to Mill.', 'Yes for Mill.', "Yes to Mill's.", 'Cái thứ hai cho Mill.', 'Mill thì cái thứ hai.', 'Mill lấy cái thứ hai đi.']
  it.each(W)('"%s" by code', async (heard) => { add(SHELF, mill); await read(add(CAKE, oven)); takes = ({ question }) => (question === CAKE.spoken ? 1 : undefined); const says = await say(heard); expect([says, went().filter((one) => one.startsWith('Oven'))]).toEqual([expect.anything(), []]) })
  it.each(W)('"%s" by the tool', async (heard) => { add(SHELF, mill); const d = add(CAKE, oven); await read(d); takes = ({ question }) => (question === CAKE.spoken ? 1 : undefined); model = () => delivery.decide(talk.turn(), { decision: d.id, option: 'Plum', words: talk.turn()!.heard }); const says = await say(heard); expect([says, went().filter((one) => one.startsWith('Oven'))]).toEqual([expect.anything(), []]) })
})
