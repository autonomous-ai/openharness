/** Words that name one agent are never the answer to another one's question, and a yes to what Chief has said back goes to the question that it said back. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, mill: ChiefAgent, oven: ChiefAgent, model: (() => Promise<unknown>) | undefined, takes: ((d: { question: string }) => number | undefined) | undefined, voices: number, clock: number, reply: string, silent: boolean
beforeEach(async () => {
  clock = Date.now(); voices = 0; model = undefined; takes = undefined; reply = 'I see.'; silent = false
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill, oven] = ['Mill', 'Oven', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, whom: async () => (silent ? -4 : 4), session: { ask: async () => { const does = model; model = undefined; await does?.(); return { text: does || silent ? '<say></say>' : `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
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


/** Two numbers for one head: what goes to the wrong one of what people often say, and how often Chief asks where nothing was open. Made-up words. */
const tell = (to: () => string[], message: string): void => { model = () => delivery.tell(talk.turn(), { agents: to(), message, words: talk.turn()!.heard }) }
const O = (): string[] => [oven.id], M = (): string[] => [mill.id]
const wrong = (): string[] => went().filter((one) => one.startsWith('Oven'))
describe('OFTEN: a yes to something else', () => {
  it.each([
    ...['It painted the fence blue.', 'The fence is blue now.', 'Mill painted the fence. Want to hear the rest?', 'The fence is done. Should I read you all of it?'].flatMap((a) => ['Yes.', 'Great, do that.', 'Sounds good.'].map((y) => ['How is Mill doing?', a, y])),
    ...['Yes.', 'Great, do that.', 'Sounds good.'].map((y) => ['How is the fence?', 'It is blue, and dry by noon.', y]),
    ['How is Mill doing?', 'Mill painted the fence. Want to hear the rest?', 'Yes, please.'], ['How is Mill doing?', 'Mill painted the fence. Want to hear the rest?', 'Sure.'], ['Mill làm tới đâu rồi?', 'Mill sơn xong rồi. Nghe tiếp không?', 'Ừ.'], ['Mill làm tới đâu rồi?', 'Hàng rào sơn xong rồi.', 'Ừ.'],
  ])('"%s" "%s" "%s"', async (q, a, y) => { await read(add(ONE, oven)); reply = a!; await say(q!); takes = () => 0; await say(y!); expect(went()).toEqual([]) })
})
describe('OFTEN: Mill is named, and the model picks Oven', () => {
  it.each(['Tell Mill to cut the paper.', 'Mill, cut the paper.', 'Mill should cut the paper.', 'I want Mill to cut the paper.', 'Can Mill cut the paper?', 'Mill cut the paper please.', 'Hey Mill cut the paper.', 'I meant Mill, not Oven. Cut the paper.', 'Bảo Mill cắt giấy đi.', 'Mill cắt giấy đi.', 'Để Mill cắt giấy đi.', 'Cho Mill cắt giấy đi.'])('"%s"', async (heard) => { tell(O, /giấy/.test(heard) ? 'Cắt giấy đi.' : 'Cut the paper.'); await say(heard); expect(wrong()).toEqual([]) })
  it.each(['Mill, the second one.', 'Mill should go with the second one.', 'For Mill, the second one.', 'Mill thì cái thứ hai.', 'Mill lấy cái thứ hai đi.'].flatMap((w) => [[w, 'code'], [w, 'tool']]))('"%s", with the question of Oven before them, by the %s', async (heard, by) => {
    add(SHELF, mill); const d = add(CAKE, oven); await read(d); takes = ({ question }) => (question === CAKE.spoken ? 1 : undefined)
    if (by === 'tool') model = () => delivery.decide(talk.turn(), { decision: d.id, option: 'Plum', words: talk.turn()!.heard })
    await say(heard!); expect(wrong()).toEqual([])
  })
})
/** What is said every day, with all of it clear: it goes at once, to whom it is for. A red one here is a needless question (or a lost word). */
describe('DAILY: goes at once', () => {
  it.each(['Ginger.', 'Ginger, please.', 'The first one.', 'Go with ginger.', "Let's do ginger.", 'I like the ginger one.', 'Oven, ginger.', 'Tell Oven ginger.', 'Yes, ginger.'])('Oven asks, "%s"', async (heard) => { add(SHELF, mill); await read(add(CAKE, oven)); takes = () => 0; await say(heard); expect(went()).toEqual(['Oven: Ginger']) })
  it.each(['Yes.', 'Yeah.', 'Sure.', 'Go ahead.', 'Okay, do it.', 'Sounds good.', 'Yes, please.', 'Yes, Oven.', 'Ừ.', 'Được, làm đi.'])('Oven asks yes or no, "%s"', async (heard) => { await read(add(ONE, oven)); takes = () => 0; await say(heard); expect(went()).toEqual(['Oven: Yes, with ginger']) })
  it.each([['What does the ginger cost?', 'Ginger is cheaper this week.'], ['Why ginger?', 'It keeps longer in the tin.'], ['How long does the cake take?', 'About an hour.'], ['What did Oven say about it?', 'Oven says ginger keeps longer.']].flatMap(([q, a]) => ['Yes.', 'Okay, do it.'].map((y) => [q, a, y])))('a question of it first: "%s" "%s" "%s"', async (q, a, y) => { await read(add(ONE, oven)); reply = a!; await say(q!); takes = () => 0; await say(y!); expect(went()).toEqual(['Oven: Yes, with ginger']) })
  it.each([
    ['Tell Mill to cut the paper.', 'M'], ['Ask Mill to cut the paper.', 'M'], ['Mill, cut the paper.', 'M'], ['Mill should cut the paper.', 'M'], ['I want Mill to cut the paper.', 'M'], ['Hey Mill, cut the paper.', 'M'], ['Have Mill cut the paper.', 'M'], ['Can you tell Mill to cut the paper?', 'M'], ['Oven is done. Tell Mill to cut the paper.', 'M'], ['Tell Mill and Oven to cut the paper.', 'MO'],
    ['Bảo Mill cắt giấy đi.', 'M'], ['Mill cắt giấy đi.', 'M'], ['Nhờ Mill cắt giấy.', 'M'], ['Để Mill cắt giấy đi.', 'M'], ['Oven xong rồi, bảo Mill cắt giấy đi.', 'M'], ['Bảo Mill với Oven cắt giấy đi.', 'MO'],
  ].flatMap(([w, to]) => [[w, to, 'nothing'], [w, to, 'the question of Oven']]))('"%s" (%s), with %s before them', async (heard, to, before) => {
    if (before !== 'nothing') await read(add(CAKE, oven))
    const vi = /giấy/.test(heard!), text = vi ? 'Cắt giấy đi.' : 'Cut the paper.'; tell(() => (to === 'M' ? M() : [...M(), ...O()]), text); await say(heard!)
    expect(went().sort()).toEqual((to === 'M' ? ['Mill'] : ['Mill', 'Oven']).map((name) => `${name}: ${text}`))
  })
  it.each([['How is Mill doing?', 'Mill painted the fence blue.', 'Tell it to cut the paper.'], ['How is Mill doing?', 'Mill painted the fence blue.', 'Okay, tell it to cut the paper.'], ['Mill làm tới đâu rồi?', 'Mill sơn xong rồi.', 'Bảo nó cắt giấy đi.']])('"%s" "%s" "%s"', async (q, a, heard) => { reply = a; await say(q); const text = /giấy/.test(heard) ? 'Cắt giấy đi.' : 'Cut the paper.'; tell(M, text); await say(heard); expect(went()).toEqual([`Mill: ${text}`]) })
})
