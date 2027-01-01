/** A yes is to what Chief has just asked, whatever stands behind it, and praise behind a plain answer is no yes. Made-up words only. */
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

const w = (): string[] => went()
describe('often said: a yes to something else', () => {
  it.each([
    ['What is new?', 'Docs finished the invitation.', 'Yes.'], ['What is new?', 'Docs finished the invitation.', 'Okay.'], ['What is new?', 'Docs finished the invitation. Shall I read it?', 'Yes, read it.'], ['What is new?', 'Docs finished the invitation. Shall I read it?', 'Go ahead.'],
    ['Did Mill call?', 'No, not today.', 'Okay, fine.'], ['How long does the paint take?', 'Two hours, and then it can be moved.', 'Perfect.'], ['How long does the paint take?', 'Two hours, and then it can be moved.', 'Alright, do it.'],
    ['Is the gate open?', 'It is, since eight.', 'Good.'], ['Is the gate open?', 'It is, since eight.', 'Yeah, okay.'], ['Tell me a joke.', 'Why did the bread rise? It had to. Another one?', 'Yes.'], ['Tell me a joke.', 'Why did the bread rise? It had to. Another one?', 'Yeah, sure.'],
    ['Có gì mới không?', 'Docs viết xong thiệp mời rồi. Đọc cho nghe nhé?', 'Ừ.'], ['Có gì mới không?', 'Docs viết xong thiệp mời rồi. Đọc cho nghe nhé?', 'Ừ, đọc đi.'], ['Có gì mới không?', 'Docs viết xong thiệp mời rồi.', 'Được.'], ['Cổng mở chưa?', 'Mở từ tám giờ rồi.', 'Ok.'], ['Cổng mở chưa?', 'Mở từ tám giờ rồi.', 'Tốt, làm đi.'],
  ])('"%s" "%s" "%s"', async (q, a, y) => { await read(add(ONE, oven)); reply = a; await say(q); takes = () => 0; await say(y); expect(w()).toEqual([]) })
  it.each(['Yes.', 'Okay.', 'Sure, do that.', 'Ừ.'])('behind an order that has just gone to Mill, "%s"', async (y) => { await read(add(ONE, oven)); tell(M, 'Cut the paper.'); await say('Tell Mill to cut the paper.'); takes = () => 0; await say(y); expect(w().filter((one) => one.startsWith('Oven'))).toEqual([]) })
})
describe('often said: Mill is named, the model picks Oven', () => {
  it.each(['Let Mill cut the paper.', 'Get Mill to cut the paper.', 'Could Mill cut the paper?', 'Mill has to cut the paper.', 'Have Mill cut the paper today.', 'Please tell Mill, cut the paper.', 'Then Mill can cut the paper.', 'No, Mill. Cut the paper.', 'Cut the paper, that is for Mill.', 'And Mill, cut the paper.', 'So ask Mill to cut the paper then.', 'Kêu Mill cắt giấy đi.', 'Mill ơi cắt giấy đi.', 'Thôi để Mill cắt giấy.', 'Nói Mill cắt giấy giùm.', 'Không, Mill cắt giấy đi.', 'Vậy Mill cắt giấy nhé.', 'Mill phải cắt giấy.'])('"%s"', async (heard) => { tell(O, /giấy/.test(heard) ? 'Cắt giấy đi.' : 'Cut the paper.'); await say(heard); expect(wrong()).toEqual([]) })
  it.each(['Second one for Mill.', 'Mill can take the second one.', 'Mill, go with the second.', 'I want the second one for Mill.', 'Mill chọn cái thứ hai.', 'Cho Mill cái thứ hai.', 'Cái thứ hai đi Mill.'])('"%s", Oven asks', async (heard) => { add(SHELF, mill); await read(add(CAKE, oven)); takes = ({ question }) => (question === CAKE.spoken ? 1 : undefined); await say(heard); expect(wrong()).toEqual([]) })
})
describe('every day: goes at once', () => {
  it.each(['Ginger sounds good.', 'Make it ginger.', 'Ginger, thanks.', 'I would take ginger.', 'Ginger then.', 'Okay, ginger.', 'The ginger one, please.', 'Take the first.', 'Number one.', 'Definitely ginger.'])('Oven asks, "%s"', async (heard) => { await read(add(CAKE, oven)); takes = () => 0; await say(heard); expect(w()).toEqual(['Oven: Ginger']) })
  it.each([['Hm.', 'Yes.'], ['Let me think.', 'Okay, yes.'], ['Say that again?', 'Yes.'], ['What did it ask?', 'Yes, do that.'], ['Is it fresh ginger?', 'Yes.'], ['What do you think?', 'Okay, do that.']])('"%s", and then "%s"', async (first, y) => { await read(add(ONE, oven)); reply = first.includes('fresh') ? 'Fresh ginger, bought this morning.' : 'Shall Oven bake the cake with ginger?'; await say(first); takes = () => 0; await say(y); expect(w()).toEqual(['Oven: Yes, with ginger']) })
  it.each(['What did it ask?', 'What did Oven ask?', 'Who asks that?', 'What does it want to know?'].flatMap((first) => [['answer', first], ['order', first]] as const))('a reader or a model that takes it for an %s: "%s" goes to nobody, and the yes behind it is to the question', async (how, first) => {
    await read(add(ONE, oven)); if (how === 'order') model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: first, words: first }); else takes = () => 1
    expect([await say(first), w()]).toEqual([expect.stringMatching(first.startsWith('Who') ? /^Oven asks.*ginger’\?$/ : /ginger\?$/), []])
    model = undefined; takes = () => 0; await say('Yes.'); expect(w()).toEqual(['Oven: Yes, with ginger'])
  })
  it.each([
    ['Tell Mill it looks good.', 'It looks good.'], ['Tell Mill thanks.', 'Thanks.'], ['Ask Mill when it is done.', 'When is it done?'], ['Tell Mill I said yes.', 'I said yes.'], ['Tell Mill that Oven is done.', 'Oven is done.'], ['Ask Mill if it can help Oven.', 'Can you help Oven?'], ['Mill can go on.', 'Go on.'], ['Let Mill know the paper is here.', 'The paper is here.'], ['Get Mill to cut the paper.', 'Cut the paper.'], ['Could Mill cut the paper?', 'Cut the paper.'], ['Okay, tell Mill to go on.', 'Go on.'], ['Yes, tell Mill to go on.', 'Go on.'], ['Tell Mill to use what Oven made.', 'Use what Oven made.'],
    ['Bảo Mill đẹp rồi.', 'Đẹp rồi.'], ['Hỏi Mill khi nào xong.', 'Khi nào xong?'], ['Mill làm tiếp đi.', 'Làm tiếp đi.'], ['Nói Mill là Oven xong rồi.', 'Oven xong rồi.'], ['Kêu Mill nghỉ đi.', 'Nghỉ đi.'],
  ].flatMap(([h, m]) => [[h, m, 'nothing'], [h, m, 'the question of Oven']]))('"%s" -> "%s", with %s before them', async (heard, message, before) => { if (before !== 'nothing') await read(add(CAKE, oven)); tell(M, message!); await say(heard!); expect(w()).toEqual([`Mill: ${message}`]) })
  it.each([['How is Mill doing?', 'Mill painted the fence blue.', 'Tell it thanks.', 'Thanks.'], ['How is Mill doing?', 'Mill painted the fence blue.', 'Ask it how long it took.', 'How long did it take?'], ['How is Mill doing?', 'Mill painted the fence blue.', 'Great. Tell it to go on.', 'Go on.'], ['Mill sao rồi?', 'Mill sơn hàng rào xong rồi.', 'Bảo nó làm tiếp đi.', 'Làm tiếp đi.']])('"%s" "%s" "%s"', async (q, a, heard, m) => { reply = a; await say(q); tell(M, m); await say(heard); expect(w()).toEqual([`Mill: ${m}`]) })
})
