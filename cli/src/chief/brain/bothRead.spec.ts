/** An agent has more than one question open, and they want both, or all: none is left out, and "the second" of that is asked. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, mill: ChiefAgent, docs: ChiefAgent, reply: string, takes: number | undefined, voices: number, clock: number, asked: number
beforeEach(async () => {
  clock = Date.now(); voices = 0; reply = 'I see.'; takes = undefined; asked = 0
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[mill, docs] = ['Mill', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, now, session: { ask: async () => { asked++; return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} },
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
const SHELF: Asked = { topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }, GATE: Asked = { topic: 'Fair gate', spoken: 'Fair gate: yellow ribbons or paper stars?', options: ['Yellow ribbons', 'Paper stars'] }, LAMP: Asked = { topic: 'Porch lamp', spoken: 'Porch lamp: a round shade or a square one?', options: ['A round shade', 'A square shade'] }
const KE: Asked = { topic: 'Kệ cửa sổ', spoken: 'Kệ cửa sổ: bình gốm hay thuyền gỗ?', options: ['Bình gốm', 'Thuyền gỗ'] }, CONG: Asked = { topic: 'Cổng hội chợ', spoken: 'Cổng hội chợ: ruy băng vàng hay sao giấy?', options: ['Ruy băng vàng', 'Sao giấy'] }
const TWO = 'First, window shelf: a clay jug or a toy boat? Second, fair gate: yellow ribbons or paper stars?', WHICH = 'For the window shelf or the fair gate?'

const BOTH = ["Read me both of Mill's questions.", "Read me both of Mills questions.", "Read me all of Mill's questions.", "Read me Mill's questions.", "Read me Mill's two questions.", "What are Mill's questions?", 'Read me both questions from Mill.']
describe('two questions of one agent are open, and they want them', () => {
  it.each(BOTH)('"%s": both are read, whole, and "the second option" behind that is asked', async (heard) => {
    add(SHELF); add(GATE)
    expect([await say(heard), asked]).toEqual([TWO, 0]); takes = 1
    expect([await say('Mill, go with the second option.'), sent()]).toEqual([WHICH, []])
    expect(await say('The gate.')).toContain('aper stars'); expect(sent()).toEqual(['Paper stars'])
  })
  it.each(['Go with the second one.', 'The second one.', 'The first one.', 'Yes.'])('"%s" behind both is asked too', async (heard) => {
    add(SHELF); add(GATE); await say(BOTH[0]!); takes = 1
    expect([await say(heard), sent()]).toEqual([WHICH, []])
  })
  it('who names the thing itself is never asked', async () => {
    add(SHELF); add(GATE); await say(BOTH[0]!)
    await say('Mill, paper stars.'); expect(sent()).toEqual(['Paper stars'])
    await say('Mill, the clay jug.'); expect(sent()).toEqual(['Paper stars', 'A clay jug'])
  })
  it.each(['Đọc cho mình cả hai câu hỏi của Mill.', 'Đọc hết các câu hỏi của Mill đi.'])('"%s" the same', async (heard) => {
    add(KE); add(CONG)
    expect([await say(heard), asked]).toEqual(['Thứ nhất, kệ cửa sổ: bình gốm hay thuyền gỗ? Thứ hai, cổng hội chợ: ruy băng vàng hay sao giấy?', 0]); takes = 1
    expect([await say('Mill, chọn phương án thứ hai đi.'), sent()]).toEqual(['Cho kệ cửa sổ hay cổng hội chợ?', []])
  })
  it('three are read as three', async () => {
    add(SHELF); add(GATE); add(LAMP)
    expect(await say("Read me all of Mill's questions.")).toBe(`${TWO} Third, porch lamp: a round shade or a square one?`); takes = 1
    expect([await say('Mill, the second option.'), sent()]).toEqual(['For the window shelf, the fair gate or the porch lamp?', []])
  })
  it('of more than three it is said how many are left, and of what', async () => {
    add(SHELF); add(GATE); add(LAMP); add({ topic: 'Garden bench', spoken: 'Garden bench: oak or pine?', options: ['Oak', 'Pine'] })
    expect(await say("Read me all of Mill's questions.")).toMatch(/^First, .* Third, porch lamp: .*\? And one more, about the garden bench\.$/)
  })
  it("another agent's stay out of it", async () => {
    add(SHELF); add(LAMP, docs); add(GATE)
    expect(await say(BOTH[0]!)).toBe(TWO)
    takes = 1; expect([await say('Docs, the second option.'), sent()]).toEqual([expect.stringMatching(/./), expect.anything()])
  })
  it('one that waits is read alone, however they ask', async () => {
    add(SHELF)
    expect(await say(BOTH[0]!)).toBe(SHELF.spoken); takes = 1
    await say('Mill, go with the second option.'); expect(sent()).toEqual(['A toy boat'])
  })
  it('who asks for one hears one, and its second option goes at once', async () => {
    add(SHELF); add(GATE); reply = GATE.spoken
    expect(await say("Read me Mill's question about the gate.")).toBe(GATE.spoken); takes = 1
    await say('Mill, go with the second option.'); expect(sent()).toEqual(['Paper stars'])
  })
})
describe('where the model answers of both', () => {
  const ALL = 'Mill asks two things: a clay jug or a toy boat for the shelf, and yellow ribbons or paper stars for the gate.'
  const HAD = ['What does Mill need from me?', 'What is Mill asking me?', 'Mill had two things for me, what were they?', "What's waiting from Mill?"]
  it.each(HAD)('"%s": its answer is said as it is, and "the second option" behind it is asked', async (heard) => {
    add(SHELF); add(GATE); reply = ALL
    expect(await say(heard)).toBe(ALL); takes = 1
    expect([await say('Mill, go with the second option.'), sent()]).toEqual([WHICH, []])
  })
  it.each(HAD)('"%s": and one that it leaves out is named', async (heard) => {
    add(SHELF); add(GATE); reply = 'Mill asks for a clay jug or a toy boat for the shelf.'
    expect(await say(heard)).toBe(`${reply} And one more, about the fair gate.`); takes = 1
    expect([await say('Mill, go with the second option.'), sent()]).toEqual([WHICH, []])
  })
  it('in Vietnamese too', async () => {
    add(KE); add(CONG); reply = 'Mill hỏi bình gốm hay thuyền gỗ cho cái kệ.'
    expect(await say('Mill cần gì ở mình?')).toBe(`${reply} Còn một câu nữa, về cổng hội chợ.`); takes = 1
    expect([await say('Mill, chọn phương án thứ hai đi.'), sent()]).toEqual(['Cho kệ cửa sổ hay cổng hội chợ?', []])
  })
  it('three, of which it tells one', async () => {
    add(SHELF); add(GATE); add(LAMP); reply = 'Mill asks for a clay jug or a toy boat for the shelf.'
    expect(await say('What does Mill need from me?')).toBe(`${reply} And 2 more, about the fair gate and the porch lamp.`)
  })
  it('nothing is added to what is of something else', async () => {
    add(SHELF); add(GATE); reply = 'Mill painted the fence blue.'
    expect(await say('What did Mill do to the fence?')).toBe(reply)
  })
})
