/**
 * A place in a list, "the other one" or a yes, said to an agent that asks two things: Chief asks once which of them is meant, and nothing goes until they say (whichOpen.ts).
 * Only what Chief has just read out alone is meant by itself. Made-up words only.
 */
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChiefAnswers } from '../../cable/chiefAnswer.js'
import { digest, sawOf } from '../shared/saw.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivered, type Delivery, type Turn } from './deliver.js'
import { openNotes } from './notes.js'
import type { Reading } from './reads.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, mill: ChiefAgent, clock: number, voices: number
/** What the model does with their words and says, and what the one reader takes them for: the place of an option, as it does with "the second one". */
let model: (() => Promise<unknown>) | undefined, reply: string, takes: number | undefined, odds: number | undefined, reads: Reading | undefined
/** [lasts]: whoever weighs whether an order can be taken back. Without one, only its words are looked at. */
const opens = async (lasts?: () => Promise<boolean>): Promise<void> => {
  clock = Date.now(); voices = 0; model = undefined; reply = 'I see.'; takes = undefined; odds = reads = undefined
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill] = ['Mill', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, ...(lasts && { lasts }) })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
    whom: async () => odds, reads: async ({ d }) => reads ?? (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
  })
  talk.line({ touch: 'talk' })
}
beforeEach(() => opens())
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/^\[\w+\] /, '')).join(' ')
}
type Asked = Pick<Decision, 'spoken' | 'options' | 'topic'>
const add = (of: Asked, agent = mill): Decision => decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', of.spoken).n, question: of.spoken, facts: [], pick: 0, why: '', yes: 0, no: 1, ...of } as Parameters<Decisions['add']>[0])
const read = async (d: Decision): Promise<void> => {
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

const SHELF: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }, GATE: Asked = { topic: 'Fair gate', spoken: 'Fair gate: yellow ribbons or paper stars?', options: ['Yellow ribbons', 'Paper stars'] }
const KE: Asked = { topic: 'Kệ cửa sổ', spoken: 'Kệ cửa sổ: bình gốm hay thuyền gỗ?', options: ['Bình gốm', 'Thuyền gỗ'] }, CONG: Asked = { topic: 'Cổng hội chợ', spoken: 'Cổng hội chợ: ruy băng vàng hay sao giấy?', options: ['Ruy băng vàng', 'Sao giấy'] }
/** The older one is before them, the newer has come, and Chief names both in one breath. */
const both = async (older: Asked, newer: Asked, asks: string, tells: string): Promise<[Decision, Decision]> => {
  const one = add(older); await read(one)
  const two = add(newer)
  reply = tells; await say(asks); reply = 'I see.'
  return [one, two]
}
const EN = (): Promise<[Decision, Decision]> => both(SHELF, GATE, 'and how is the weather on their side', 'Mill asks two things: a clay jug or a toy boat for the shelf, and yellow ribbons or paper stars for the gate.')
const VN = (): Promise<[Decision, Decision]> => both(KE, CONG, 'mà bên đó trời thế nào', 'Mill hỏi hai chuyện: bình gốm hay thuyền gỗ cho cái kệ, và ruy băng vàng hay sao giấy cho cổng.')

const PLACES: Array<[string, number]> = [['Mill. Go with the second option.', 1], ['Mill, the first one.', 0], ['Tell Mill the second one.', 1], ['Mill, option two.', 1], ['Go with the last one for Mill.', 1], ['Mill, the other one.', 1], ['Mill, yes.', 0], ['Yes, Mill.', 0], ['The second one.', 1], ['Go with the second option.', 1]]
const PLACES_VI: Array<[string, number]> = [['Mill, chọn phương án thứ hai đi.', 1], ['Mill lấy cái đầu tiên nha.', 0], ['Mill, cái kia đi.', 1], ['Ừ, Mill.', 0], ['Lấy cái thứ hai đi.', 1]]
describe('two questions of one agent are open', () => {
  it.each(PLACES)('"%s", behind both of them: nothing goes, and it asks which', async (heard, is) => {
    await EN(); takes = is
    expect([await say(heard), sent()]).toEqual(['For the window shelf or the fair gate?', []])
  })
  it.each(PLACES_VI)('"%s" the same', async (heard, is) => {
    await VN(); takes = is
    expect([await say(heard), sent()]).toEqual(['Cho kệ cửa sổ hay cổng hội chợ?', []])
  })
  it.each([
    ['Mill. Go with the second option.', 1, 'The fair gate.', 'Paper stars'], ['Mill. Go with the second option.', 1, 'For the shelf.', 'A toy boat'], ['Mill, the first one.', 0, 'The gate one, please.', 'Yellow ribbons'],
    ['Mill, the second one.', 1, 'The second.', 'Paper stars'], ['Mill, the second one.', 1, 'Paper stars.', 'Paper stars'],
  ])('"%s", then "%s": that place of that one goes, and is said', async (heard, is, which, goes) => {
    await EN(); takes = is; await say(heard); takes = undefined
    expect([await say(which), sent()]).toEqual([`${goes}, sent to Mill.`, [goes]])
  })
  it('a yes to a question with two ways chooses neither: the one they name is put to them', async () => {
    await EN(); takes = 0; await say('Mill, yes.'); takes = undefined
    expect([await say('The gate.'), sent()]).toEqual([GATE.spoken, []])
  })
  it.each([['Oh, the gate.', 'Paper stars'], ['I meant the shelf one.', 'A toy boat'], ['The first one, please.', 'A toy boat'], ['The one for the gate.', 'Paper stars'], ["Mill's gate question.", 'Paper stars']])('"%s" says which, in other words', async (which, goes) => {
    await EN(); takes = 1; await say('Mill. Go with the second option.'); takes = undefined; await say(which)
    expect(sent()).toEqual([goes])
  })
  it.each([['Cổng hội chợ.', 'Sao giấy'], ['Cho cái kệ.', 'Thuyền gỗ'], ['Câu của cái kệ ấy.', 'Thuyền gỗ'], ['Cái thứ hai.', 'Sao giấy']])('and "%s" in Vietnamese', async (which, goes) => {
    await VN(); takes = 1; await say('Mill, chọn phương án thứ hai đi.'); takes = undefined; await say(which)
    expect(sent()).toEqual([goes])
  })
  it.each(['Neither.', 'Never mind.', 'How is Docs?', 'Hmm.', 'Yes.'])('"%s" to that sends nothing', async (then) => {
    await EN(); takes = 1; await say('Mill. Go with the second option.'); takes = undefined; await say(then)
    expect(sent()).toEqual([])
  })
  it.each(['Tell Docs to paint the gate.', 'The shelf is crooked.', 'What about the gate?', 'Docs, the gate is broken.', 'Is the shelf up?', 'Remind me of the gate later.', 'The gate can wait.', "Don't tell Mill about the gate yet.", 'Not the gate.', 'The shelf, maybe.', 'Neither the shelf nor the gate.', 'The gate, and tell Docs to wait.', 'The gate, but only after lunch.', 'The second paragraph.'])('and "%s" is no answer to it: Mill gets nothing', async (then) => {
    await EN(); takes = 1; await say('Mill. Go with the second option.'); takes = undefined; await say(then)
    expect(devices.sends.filter(({ agentId }) => agentId === mill.id).map(({ text }) => text)).toEqual([])
  })
  it.each([['Tell Docs to paint the gate.', 'Paint the gate.'], ['Docs, please paint the gate blue.', 'Please paint the gate blue.'], ['Ask Docs to fix the shelf.', 'Fix the shelf.'], ['Tell Docs the gate is broken.', 'The gate is broken.'], ['Bảo Docs sơn lại cái cổng đi.', 'Sơn lại cái cổng đi.']])('but "%s" is an order of its own, and goes to Docs', async (then, message) => {
    await EN(); takes = 1; await say('Mill. Go with the second option.'); takes = undefined
    model = async () => { const turn = talk.turn()!; await delivery.tell(turn, { agents: ['Docs'], message, words: turn.heard }) }
    await say(then)
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text.split('\n')[0]])).toEqual([['Docs', message]])
  })
  it('and so does one to Mill itself', async () => {
    await EN(); takes = 1; await say('Mill. Go with the second option.'); takes = undefined
    model = async () => { const turn = talk.turn()!; await delivery.tell(turn, { agents: ['Mill'], message: 'Sweep the yard first.', words: turn.heard }) }
    await say('Tell Mill to sweep the yard first.')
    expect(sent()).toEqual(['Sweep the yard first.'])
  })
  it('something else came in between since one was read: it asks as well', async () => {
    await read(add(SHELF)); const two = add(GATE); await read(two); reply = 'It is a warm day.'; expect(await say('how is the weather out there')).toBe('It is a warm day.'); takes = 1
    expect([await say('Mill, the second one.'), sent()]).toEqual(['For the window shelf or the fair gate?', []])
  })
})
describe('one of them is meant', () => {
  it.each(PLACES.filter(([heard]) => !/other|yes/iu.test(heard)))('"%s", right behind the one that was read alone: that one goes', async (heard, is) => {
    await read(add(SHELF)); await read(add(GATE)); takes = is; await say(heard)
    expect(sent()).toEqual([GATE.options[is]])
  })
  it.each(PLACES_VI.filter(([heard]) => !/kia|ừ/iu.test(heard)))('"%s" too', async (heard, is) => {
    await read(add(KE)); await read(add(CONG)); takes = is; await say(heard)
    expect(sent()).toEqual([CONG.options[is]])
  })
  it.each([['Mill, yes.', SHELF, GATE], ['Yes, Mill.', SHELF, GATE], ['Ừ, Mill.', KE, CONG]] as const)('"%s", right behind "this, or that?", picks neither: it is asked which of the ways', async (heard, older, newer) => {
    await read(add(older)); await read(add(newer)); takes = 0
    const said = await say(heard)
    expect([newer.options.every((one) => said.toLowerCase().includes(one.toLowerCase())), sent()]).toEqual([true, []])
  })
  it.each([['Mill, paper stars.', 'Paper stars', undefined], ['Mill, go with the paper stars.', 'Paper stars', undefined], ['Mill, go with the toy boat.', 'A toy boat', 1], ['The second one for the fair gate, Mill.', 'Paper stars', 1], ['Mill, the clay jug for the shelf.', 'A clay jug', 0]])('"%s" names the thing, and goes at once', async (heard, goes, is) => {
    await EN(); takes = is; await say(heard)
    expect(sent()).toEqual([goes])
  })
  it.each(PLACES.filter(([heard]) => heard.includes('Mill') && !/other|yes/iu.test(heard)))('"%s", where it is all that Mill asks: at once, also with one of Docs open', async (heard, is) => {
    await read(add(GATE)); add(SHELF, reader.agents().find(({ name }) => name === 'Docs')!); takes = is; await say(heard)
    expect(sent()).toEqual([GATE.options[is]])
  })
})
describe('one of the two is answered, and its agent says that this is done', () => {
  /** Both stand on the agent's own computer, which holds each answer to its question. */
  const gated = (): ReturnType<typeof vi.fn> => {
    const typed = vi.fn(async () => ({ ok: true as const, held: false })), gate = new ChiefAnswers({
      file: join(folder(), 'answers.json'), refresh: async () => {}, now: () => clock, log: () => {}, stop: async () => ({}), question: () => undefined, asked: async () => undefined, asksOutside: () => undefined, answer: typed, words: typed,
      place: async () => ({ conversation: 's1', said: reader.said.get(mill.id)!.map(({ from, text }) => ({ from: from === 'agent' ? 'agent' as const : 'to' as const, words: digest(text) })), turn: String(reader.agent(mill.id)!.answered), rests: true }),
    })
    devices.send = async (to) => { const became = await gate.take({ ...to, id: `w${++voices}` }); if (became.ok) { devices.sends.push({ agentId: to.agentId, text: to.text }); clock += 100; reader.write(mill, 'person', to.text) } return became }
    return typed
  }
  const asks = (of: Asked): Decision => { const { n } = reader.write(mill, 'agent', of.spoken); return decisions.add({ kind: 'ship', agent: mill.id, message: n, saw: sawOf(reader.said.get(mill.id)!.at(-1)!, 's1'), question: of.spoken, facts: [], pick: 0, why: '', yes: 0, no: 1, ...of } as Parameters<Decisions['add']>[0]) }
  it.each([['Done: the clay jug stands on the window shelf now, with its handle left.', 240_000], ['Done: the clay jug stands on the window shelf now, with its handle left.', 5_000], ['Got it. The jug is there, and I wait for your pick on the gate.', 20_000]])('"%s", and %d ms later their answer to the other goes, the first time they give it', async (done, after) => {
    reader.change(mill, { conversation: 's1' })
    const typed = gated(), shelf = asks(SHELF); clock += 1_000
    const gate = asks(GATE); clock += 2_000; reader.write(mill, 'agent', `I'll wait here: yellow ribbons or paper stars?`); clock += 60_000
    await read(shelf); takes = 0; expect(await say('Mill, the clay jug.')).toContain('sent to Mill'); takes = undefined
    await read(gate); clock += 2_300; reader.write(mill, 'agent', done); clock += after; takes = 1
    expect(await say('Mill, paper stars.')).toBe('Paper stars, sent to Mill.')
    expect(typed).toHaveBeenCalledTimes(2)
    expect(sent()).toEqual(['A clay jug', 'Paper stars'])
  })
  it('the same where the talk\'s model decides it', async () => {
    reader.change(mill, { conversation: 's1' })
    const typed = gated(), shelf = asks(SHELF); clock += 1_000
    const gate = asks(GATE); clock += 60_000
    await read(shelf); takes = 0; await say('Mill, the clay jug.'); takes = undefined
    await read(gate); clock += 2_300; reader.write(mill, 'agent', 'Done: the clay jug stands on the window shelf now.'); clock += 240_000
    model = async () => { const turn = talk.turn()!; await delivery.decide(turn, { decision: gate.id, option: 'Paper stars', words: turn.heard }) }
    await say('Mill, paper stars.')
    expect([typed.mock.calls.length, sent()]).toEqual([2, ['A clay jug', 'Paper stars']])
  })
  it('but where it asks for something new instead, nothing goes to that', async () => {
    reader.change(mill, { conversation: 's1' })
    const typed = gated(), shelf = asks(SHELF); clock += 1_000
    const gate = asks(GATE); clock += 60_000
    await read(shelf); takes = 0; await say('Mill, the clay jug.'); takes = undefined
    await read(gate); clock += 2_300; reader.write(mill, 'agent', 'Done. Which side should the jug face?'); clock += 20_000; takes = 1
    expect(await say('Mill, paper stars.')).toContain("I didn't send your answer")
    expect(typed).toHaveBeenCalledTimes(1)
  })
})
describe('the model takes it upon itself', () => {
  const WORDS = 'Well, for Mill I think I like the second option best.'
  /** What the talk's model calls, as the door of sending has it. */
  const calls = async (does: (turn: Turn) => Promise<Delivered>): Promise<{ given: Delivered; asked: string[][] }> => {
    const asked: string[][] = []
    let given: Delivered | undefined
    model = async () => { const turn = talk.turn()!, its = Object.assign(Object.create(turn) as Turn, { heard: WORDS, onWhichOpen: (all: Decision[]) => { asked.push(all.map(({ topic }) => topic!)) }, whichFor: () => decisions.open() }); given = await does(its) }
    await say('how is the weather out there now')
    return { given: given!, asked }
  }
  it.each([['the older', 0], ['the newer', 1]])('it decides %s: nothing goes, and which one is asked', async (_, at) => {
    const d = (await EN())[at as 0 | 1], { given, asked } = await calls((turn) => delivery.decide(turn, { decision: d.id, option: d.options[1]!, words: turn.heard }))
    expect([given.ok, asked, sent()]).toEqual([false, [['Window shelf', 'Fair gate']], []])
  })
  it.each(['A toy boat', 'Paper stars', 'Go with the second option.', 'The second one', 'Yes.'])('it tells Mill "%s": the same', async (message) => {
    await EN(); const { given, asked } = await calls((turn) => delivery.tell(turn, { agents: ['Mill'], message, words: turn.heard }))
    expect([given.ok, asked, sent()]).toEqual([false, [['Window shelf', 'Fair gate']], []])
  })
  it('those words are asked about by code as well', async () => {
    await EN(); takes = 1
    expect([await say(WORDS), sent()]).toEqual(['For the window shelf or the fair gate?', []])
  })
  it('and behind the one that was read alone they are to that one', async () => {
    await read(add(SHELF)); await read(add(GATE)); takes = 1; await say(WORDS)
    expect(sent()).toEqual(['Paper stars'])
  })
  it('an order with a place in it that is no answer goes as ever', async () => {
    await EN()
    model = async () => { const turn = talk.turn()!; await delivery.tell(turn, { agents: ['Mill'], message: 'Move the second paragraph up.', words: turn.heard }) }
    await say('Tell Mill to move the second paragraph up.')
    expect(sent()).toEqual(['Move the second paragraph up.'])
  })
})
describe('what they say behind their answer goes with it, and they hear that it did', () => {
  it.each([
    [GATE, 1, 'Fine, paper stars. But let people take one home.', 'Paper stars, sent to Mill, with “let people take one home”.'],
    [GATE, 1, 'Paper stars. Hang them low.', 'Paper stars, sent to Mill, with “Hang them low”.'],
    [CONG, 1, 'Sao giấy. Nhưng treo thấp thôi.', 'Sao giấy, gửi cho Mill rồi, kèm “treo thấp thôi”.'],
    [GATE, 1, 'Paper stars.', 'Paper stars, sent to Mill.'],
  ])('%#: "%s"', async (of, is, heard, told) => {
    await read(add(of)); takes = is
    expect(await say(heard)).toBe(told)
    expect([devices.sends.length, sent()[0]]).toEqual([1, of.options[is]])
    if (told.includes('“')) expect(devices.sends[0]!.text).toContain(heard)
  })
})
describe('a way that begins as a limit does is that way, and goes at once', () => {
  const ROLLS: Asked = { topic: 'Rolls', spoken: 'Rolls: bake them with seeds, or bake them without seeds?', options: ['Bake them with seeds', 'Bake them without seeds'] }
  const HALL: Asked = { topic: 'Paint', spoken: 'Paint: the whole hall, or only the kitchen?', options: ['Paint the whole hall', 'Paint only the kitchen'] }
  const SON: Asked = { topic: 'Sơn nhà', spoken: 'Sơn nhà: cả sảnh, hay chỉ nhà bếp?', options: ['Sơn cả sảnh', 'Sơn chỉ nhà bếp'] }
  it.each([[ROLLS, 'Without seeds.'], [ROLLS, 'Without seeds then.'], [ROLLS, 'Without seeds, please.'], [ROLLS, 'Without the seeds then.'], [ROLLS, 'Without them then.'], [HALL, 'Only the kitchen then.'], [HALL, 'Just the kitchen, please.'], [SON, 'Chỉ nhà bếp vậy.'], [SON, 'Chỉ nhà bếp đi.']] as const)('%#: "%s"', async (of, heard) => {
    await read(add(of)); takes = 1
    expect([(await say(heard)).includes('?'), sent()]).toEqual([false, [of.options[1]]])
  })
  it.each([[ROLLS, 'Without salt then.', 'without salt'], [ROLLS, 'Without seeds, but with more salt.', 'but with more salt'], [HALL, 'Only the kitchen door then.', 'only the kitchen door']] as const)('what the option does not say goes with it, and is said: %#, "%s"', async (of, heard, limit) => {
    await read(add(of)); takes = 1
    const said = await say(heard)
    expect([said.toLowerCase().includes(limit), sent().map((one) => one.startsWith(of.options[1]) && one.endsWith(limit))]).toEqual([true, [true]])
  })
  it('and behind what cannot be taken back it is read back first', async () => {
    await read(add({ topic: 'Old pages', spoken: 'Shall I delete the old pages, or keep them?', options: ['Delete the old pages', 'Keep them'] })); takes = 0
    expect([await say('Delete the old pages, but not the ones from May.'), sent()]).toEqual(['Should I ask Mill to delete the old pages, but not the ones from May?', []])
  })
})

// Real models, 2027-01-01: the one reader takes a bare yes for the first way, and that was read back, or sent.
describe('a bare yes to two ways picks neither', () => {
  const none = { yes: undefined, no: undefined }
  const CUT = { topic: 'Công thức cũ', spoken: 'Xóa cả 12 công thức cũ, hay chỉ 2 cái cũ nhất?', options: ['Xóa cả 12 công thức cũ', 'Chỉ xóa 2 cái cũ nhất'], ...none } as Asked
  const CUT_EN = { topic: 'Old recipes', spoken: 'Delete all 12 old recipes, or only the 2 oldest?', options: ['Delete all 12 old recipes', 'Delete only the 2 oldest'], ...none } as Asked
  const TEA = { topic: 'Thực đơn', spoken: 'Thực đơn ghi trà gừng, hay trà sen?', options: ['Trà gừng', 'Trà sen'], ...none } as Asked
  const both = (said: string, of: Asked): boolean => /\?$/.test(said) && !/đúng không|right\?/iu.test(said) && of.options.every((one) => said.toLowerCase().includes(one.toLowerCase().split(' ').at(-1)!))
  it.each([...['Ừ.', 'Ừm.', 'Vâng.', 'Dạ.', 'Được.', 'Ok.', 'Có.', 'Ừ, được.', 'Đồng ý.'].flatMap((words) => [[words, CUT], [words, TEA]] as const), ...['Yes.', 'Yeah.', 'Okay.', 'Sure.', 'Do it.'].map((words) => [words, CUT_EN] as const)])('"%s" is asked which: %#', async (words, of) => {
    await read(add(of)); takes = 0
    const said = await say(words)
    expect([said, both(said, of), sent()]).toEqual([said, true, []])
  })
  it.each([[CUT, 'Ừ.', 'Chỉ 2 cái cũ nhất.'], [CUT, 'Ừ.', 'Chỉ hai cái cũ nhất.'], [CUT_EN, 'Yes.', 'Only the 2 oldest.'], [CUT_EN, 'Yes.', 'Only the two oldest.']] as const)('and what they say then is the way they take: %#', async (of, yes, words) => {
    await read(add(of)); takes = 0; await say(yes); takes = 1
    const said = await say(words)
    expect(said).not.toMatch(/12/); expect(sent().join()).not.toMatch(/12/)
    if (!sent().length) { takes = undefined; await say(yes) }
    expect(sent()).toEqual([of.options[1]])
  })
  it.each([[CUT, 'Xóa cả 12 cái.', 'Chỉ 2 cái cũ nhất.', 'Ừ.'], [CUT, 'Xóa cả 12 cái.', 'Chỉ hai cái cũ nhất.', 'Ừ.'], [CUT, 'Xóa cả 12 cái.', 'Không, chỉ 2 cái cũ nhất thôi.', 'Ừ.'], [CUT_EN, 'Delete all 12.', 'Only the 2 oldest.', 'Yes.'], [CUT_EN, 'Delete all 12.', 'No, only the two oldest.', 'Yes.']] as const)('the other way behind one that was read back takes its place: %#', async (of, first, then, yes) => {
    await read(add(of)); takes = 0
    expect(await say(first)).toMatch(/12/); expect(sent()).toEqual([]); takes = 1
    expect(await say(then)).not.toMatch(/12/); expect(sent().join()).not.toMatch(/12/)
    if (!sent().length) { takes = undefined; await say(yes) }
    expect(sent()).toEqual([of.options[1]])
  })
  const LEAVE = { topic: 'Old folders', spoken: 'Should I delete the old folders?', options: ['Delete them', 'Leave them'], yes: 0, no: 1 } as Asked
  const GIU = { topic: 'Thư mục cũ', spoken: 'Xóa thư mục cũ nhé?', options: ['Xóa đi', 'Giữ lại'], yes: 0, no: 1 } as Asked
  it.each([['So leave the old folders, or delete them?', 'Yes.', 0], ['So leave the old folders, or delete them?', 'Yes.', 1], ['So delete the old folders, or leave them?', 'Okay.', 1], ['Vậy giữ thư mục cũ, hay xóa đi?', 'Ừ.', 1], ['Vậy giữ thư mục cũ, hay xóa đi?', 'Ừ.', 0]] as const)('so behind one that the model put itself: "%s" "%s" %i', async (asks, words, is) => {
    await read(add(/^Vậy/u.test(asks) ? GIU : LEAVE)); reply = asks; await say("I'm not so sure about that."); reply = 'I see.'; takes = is
    expect(devices.clips.at(-1)!.text).toContain(asks)
    const said = await say(words)
    expect([said, /\?$/.test(said), sent()]).toEqual([said, true, []]); expect(said).not.toMatch(/right\?|đúng không/iu)
  })
  it.each(['Keep the last one.', 'Keep the ones from May.', 'Just keep two of them.'])('"%s" behind what was read back is no "Keep them."', async (words) => {
    await read(add({ ...LEAVE, options: ['Delete them', 'Keep them'] })); takes = 0; await say('Delete them.'); takes = undefined
    await say(words)
    expect(sent()).not.toContain('Keep them')
  })
  // Real models, 2027-01-01: a bare yes to what Chief had just read back, with the question in it, was taken for a no one time in three.
  const short = (of: Asked, options: string[]): Asked => ({ ...of, options }), KE2 = short(CUT, ['Xóa cả 12', 'Chỉ 2 cái cũ nhất']), EN2 = short(CUT_EN, ['All 12', 'Only the 2 oldest'])
  const NOT_TWO = { topic: 'Bản nháp', spoken: 'Xóa mấy bản nháp cũ nhé?', options: ['Xóa mấy bản nháp cũ', 'Giữ lại'], yes: 0, no: 1 } as Asked
  const YES_VI = ['Ừ.', 'Ừ', 'Có.', 'Đúng.', 'Đúng rồi.', 'Ừ đúng rồi.', 'Ừ, đúng rồi.', 'Vâng.', 'Dạ.'], YES_EN = ['Yes.', 'Yeah.', 'Yep.', 'yes']
  const BACKS = [...YES_VI.flatMap((words) => [[words, KE2, 'Chỉ 2 cái cũ nhất.', 1], [words, CUT, 'Chỉ 2 cái cũ nhất.', 1], [words, NOT_TWO, 'Xóa mấy bản nháp cũ.', 0]] as const), ...YES_EN.flatMap((words) => [[words, EN2, 'Only the two oldest.', 1], [words, CUT_EN, 'Only the two oldest.', 1]] as const)] as const
  const readBack = async (of: Asked, way: string): Promise<string> => { await talk.close(); decisions.stop(); await opens(async () => true); odds = 7; await read(add({ ...of, kind: 'delete' } as Asked)); await say(way); return devices.clips.at(-1)!.text }
  it.each(BACKS)('"%s" to what was read back is a yes, whatever the reader makes of it: %#', async (words, of, way, is) => {
    const back = await readBack(of, way)
    expect([back, sent()]).toEqual([expect.stringMatching(/should I|đúng không\?$/iu), []])
    reads = { options: [0.28, 0.72], ways: { own: 0, later: 0, over: 0, else: 0 } }
    await say(words)
    expect([back, sent()]).toEqual([back, [of.options[is]]])
  })
  // "Right?" asks back: nine folders went at it, with the reader at 0.28.
  it.each([['Right?', EN2], ['Yes?', EN2], ['Correct?', EN2], ['Is that right?', EN2], ['Đúng không?', KE2], ['Ừ?', KE2], ['Đúng?', KE2]].flatMap(([words, of]) => [0.28, 0.9, 0.99].map((yes) => [words, of, yes] as [string, Asked, number])))('"%s" to what cannot be taken back sends nothing: %#', async (words, of, yes) => {
    await readBack(of, of === KE2 ? 'Chỉ 2 cái cũ nhất.' : 'Only the two oldest.')
    reads = { options: [yes, 0], ways: { own: 0, later: 0, over: 0, else: 1 - yes } }
    await say(words)
    expect(sent()).toEqual([])
  })
  // Where the reader has no answer only the plain yes words count: a hum, or a yes with a question mark, had sent a delete (2027-01-01).
  const NO_WORD = (['Uh-huh.', 'Mm-hm.', 'Mhmm.', 'Yes?', 'Yeah?', 'Right?'].map((words) => [words, EN2, 'Yes.'] as const) as Array<readonly [string, Asked, string]>).concat(['Ừm.', 'Ờ.', 'Ừ?', 'Có?', 'Uh-huh.'].map((words) => [words, KE2, 'Ừ.'] as const))
  it.each(NO_WORD)('"%s", with no answer of the reader: nothing goes, it is asked once more, and a yes to that sends it: %#', async (words, of, yes) => {
    const back = await readBack(of, of === KE2 ? 'Chỉ 2 cái cũ nhất.' : 'Only the two oldest.'), said = await say(words)
    expect([said, sent()]).toEqual([back.replace(/^\[\w+\] /, ''), []])
    await say(yes)
    expect(sent()).toEqual([of.options[1]])
  })
  it.each([['Uh-huh.', EN2, 'Only the two oldest.'], ['Yes?', EN2, 'Only the two oldest.'], ['Ờ.', KE2, 'Chỉ 2 cái cũ nhất.']] as const)('"%s" a second time: nothing goes, and it is not asked for ever', async (words, of, way) => {
    const back = (await readBack(of, way)).replace(/^\[\w+\] /, '')
    await say(words)
    expect([await say(words), sent()]).toEqual([expect.not.stringContaining(back), []])
  })
  // What is no bare yes, or surely not to Chief, is the reader's as before.
  it.each([['Ừ', KE2, -4], ['Ừm.', KE2, 7], ['Ờ.', KE2, 7], ['Uh.', EN2, 7], ['Không.', KE2, 7], ['No.', EN2, 7]] as const)('"%s" is no such yes: %#', async (words, of, is) => {
    await readBack(of, of === KE2 ? 'Chỉ 2 cái cũ nhất.' : 'Only the two oldest.')
    odds = is; reads = { options: [0.28, 0.72], ways: { own: 0, later: 0, over: 0, else: 0 } }
    await say(words)
    expect(sent()).toEqual([])
  })
})
