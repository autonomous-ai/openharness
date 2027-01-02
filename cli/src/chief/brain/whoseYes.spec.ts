/** Words that name one agent are never the answer to another one's question, and a yes to what Chief has said back goes to the question that it said back. Made-up words only. */
import { wantsItReadBack } from './heard.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { isOpen } from './check.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** The reader finds an answer in their own words. */
const OWN = -1, ELSE = -2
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
    reads: async ({ d }) => { const is = takes?.(d); return is === undefined ? undefined : { options: d.options.map((_, at) => (at === is ? 0.95 : 0)), ways: { own: is === OWN ? 0.95 : 0, later: 0, over: 0, else: is === ELSE ? 0.95 : 0 } } },
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string, unsure?: string[], loud?: number): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text, ...(unsure && { unsure }), ...(loud !== undefined && { loud }) } })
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
/** Oven's question is before them, and Mill, which asks two things, gets words that are all doubted: they are said back. */
const said = async (cake: Asked = CAKE): Promise<Decision[]> => {
  const its = [add(SHELF, mill), add(GATE, mill), add(cake, oven)]
  await read(its[2]!)
  model = () => delivery.decide(talk.turn(), { decision: its[0]!.id, option: 'A toy boat', words: talk.turn()!.heard })
  expect(await say(SHAKY, SHAKY.split(' '))).toMatch(/toy boat.*, to Mill\?$/i)
  expect(went()).toEqual([])
  return its
}
describe('what is said back of one question, with another before them', () => {
  it.each([CAKE, ONE])('the very order: "Shop, go with the second option.", one of its questions, and "Yes. Shop."', async (cake) => {
    const its = [add(SHELF, mill), add(GATE, mill), add(cake, oven)]
    await read(its[2]!)
    expect(await say('Mill. Go with the second option.')).toBe('For the window shelf or the fair gate?')
    model = () => delivery.decide(talk.turn(), { decision: its[0]!.id, option: 'A toy boat', words: talk.turn()!.heard })
    await say(SHAKY, SHAKY.split(' '))
    takes = () => 1; await say('Yes. Mill.')
    expect(went()).toEqual(['Mill: A toy boat'])
  })
  it.each(['Yes. Mill.', 'Yes.', 'Yes, that one.', 'Right.'])('"%s" goes to the question that was said back', async (yes) => {
    await said(); takes = () => 1; await say(yes)
    expect(went()).toEqual(['Mill: A toy boat'])
  })
  it('"No." sends nothing to either', async () => {
    await said(); await say('No.')
    expect(went()).toEqual([])
  })
  it.each(['Yes. Oven.', 'Yes, Oven.'])('"%s" is not the yes to what was said back of Mill', async (yes) => {
    await said(); takes = () => 0; await say(yes)
    expect(went()).toEqual([])
  })
})
describe('words that name one agent, with the question of another before them', () => {
  const NAMED = ['Yes. Mill.', 'Yes, Mill.', 'Mill, yes.', 'Mill, the second one.', 'Mill. Go with the second option.', 'The first one, Mill.', 'No, Mill.', 'Mill, ginger.', 'Ginger, Mill.', 'Okay, Mill, go ahead.']
  it.each(NAMED.flatMap((heard) => [0, 1, 2].map((n) => [heard, n] as const)))('"%s", where Mill has %d open: nothing goes to Oven', async (heard, n) => {
    for (const one of [SHELF, GATE].slice(0, n)) add(one, mill)
    await read(add(CAKE, oven)); takes = ({ question }) => (question === CAKE.spoken ? 0 : undefined)
    const says = await say(heard)
    expect([went().filter((one) => one.startsWith('Oven')), says !== '']).toEqual([[], true])
  })
  it.each(NAMED)('"%s": nor by the tool of the model', async (heard) => {
    const its = [add(SHELF, mill), add(CAKE, oven)]; await read(its[1]!)
    model = () => delivery.decide(talk.turn(), { decision: its[1]!.id, option: 'Ginger', words: talk.turn()!.heard })
    await say(heard)
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
  })
  it.each(['Ừ, Mill.', 'Mill, cái thứ hai đi.', 'Mill, ừ.'])('"%s" the same', async (heard) => {
    add(SHELF, mill); await read(add({ topic: 'Cái bánh', spoken: 'Cái bánh: mật ong hay gừng?', options: ['Mật ong', 'Gừng'] }, oven)); takes = () => 0
    await say(heard)
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
  })
  it.each(['Mill, the second one.', 'Mill. Go with the second option.'])('"%s", where Mill asks one thing: it goes to that', async (heard) => {
    add(SHELF, mill); await read(add(CAKE, oven)); takes = () => 1; await say(heard)
    expect(went()).toEqual(['Mill: A toy boat'])
  })
  it('"Yes. Mill." is asked, and the name of the thing sends it', async () => {
    add({ ...SHELF, spoken: 'Window shelf: shall I put the jug there?', options: ['Yes, the jug', 'No, leave it empty'] }, mill); await read(add(CAKE, oven)); takes = () => 0
    expect(await say('Yes. Mill.')).toBe('For Oven, or for Mill?')
    await say('The window shelf.')
    expect(went()).toEqual(['Mill: Yes, the jug'])
  })
  // "For the old video or the beta?" was asked there: two matters, and they had spoken of two agents (2026-12-31).
  describe('of two agents it is asked by their names, whoever had asked first', () => {
    const asks = async (heard: string): Promise<string> => { add(SHELF, mill); await read(add(ONE, oven)); takes = () => OWN; const said = await say(heard); takes = undefined; return said }
    it.each([['okay, Mill can do that', 'For Oven, or for Mill?'], ['Mill can decide that', 'For Oven, or for Mill?'], ['Ừ, Mill làm được đó.', 'Cho Oven, hay cho Mill?']])('"%s"', async (heard, question) => {
      expect([await asks(heard), went()]).toEqual([question, []])
    })
    it.each(['Oven.', 'For Oven.', 'I meant Oven.', 'The first one.', 'For the cake.'])('"%s" to that: the one that asked gets what they had said', async (which) => {
      await asks('okay, Mill can do that'); await say(which)
      expect(went()).toEqual(['Oven: okay, Mill can do that'])
    })
    it.each(['Mill.', 'For Mill.', 'The second one.', 'The window shelf.'])('"%s": what Mill asks is put to them, and nothing goes by that', async (which) => {
      await asks('okay, Mill can do that')
      expect([await say(which), went()]).toEqual([SHELF.spoken, []])
    })
    it.each(['Yes.', 'Neither.', 'Mill, and Oven too.', 'Is Oven done?', 'Docs.'])('"%s" sends neither anything', async (then) => {
      await asks('okay, Mill can do that'); await say(then)
      expect(went()).toEqual([])
    })
    it('what cannot be taken back is read back all the same', async () => {
      await asks('okay, Mill can delete the old photos')
      expect([await say('Oven.'), went()]).toEqual([expect.stringMatching(/delete the old photos/), []])
    })
    it('one of them that asks two things is still asked by what they are', async () => {
      add(GATE, mill)
      expect([await asks('okay, Mill can do that'), went()]).toEqual(['For the fair gate, the window shelf or the cake?', []])
    })
  })
  it('a name that is one of its options is an answer to it', async () => {
    await read(add({ topic: 'Tray', spoken: 'Tray: does it go to Mill or to Docs?', options: ['Mill', 'Docs'] }, oven)); takes = () => 0; await say('Mill.')
    expect(went()).toEqual(['Oven: Mill'])
  })
  it('"For which?", and "Yes." is to none, whatever was before them', async () => {
    add(SHELF, mill); add(GATE, mill); await read(add(ONE, oven)); takes = () => 0
    expect(await say('Mill, the second option.')).toBe('For the window shelf or the fair gate?')
    await say('Yes.')
    expect(went()).toEqual([])
  })
})
describe('a yes is to what Chief said last', () => {
  it.each(['Yes.', 'Okay, do it.', 'Sure.', 'Go ahead.'])('"%s" behind word of another agent sends nothing: the question is put once more', async (yes) => {
    await read(add(ONE, oven)); reply = 'Mill painted the fence blue.'
    expect(await say('How is Mill doing?')).toBe(reply); takes = () => 0
    expect([await say(yes), went()]).toEqual([ONE.spoken, []])
    await say('Yes.'); expect(went()).toEqual(['Oven: Yes, with ginger'])
  })
  it('behind an answer about that very question it goes', async () => {
    await read(add(ONE, oven)); reply = 'Ginger is cheaper this week.'; await say('What does the ginger cost?'); takes = () => 0; await say('Yes.')
    expect(went()).toEqual(['Oven: Yes, with ginger'])
  })
  it('behind word of another agent it is put once more, and then it goes', async () => {
    await read(add(ONE, oven)); reply = 'It painted the fence blue.'; await say('How is Mill doing?'); takes = () => 0
    expect([await say('Yes.'), went()]).toEqual([expect.stringMatching(/ginger\?$/i), []])
    await say('Yes.'); expect(went()).toEqual(['Oven: Yes, with ginger'])
  })
  /** An order that is read back: Chief's own offer to tell Oven is open. */
  const offers = async (heard = 'Tell Oven to bake two trays of rolls.', message = 'Bake two trays of rolls.'): Promise<void> => {
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message, words: talk.turn()!.heard })
    expect(await say(heard, heard.split(' '))).toMatch(/Oven.*\?$/); expect(went()).toEqual([])
  }
  it.each(['Yes.', 'Yes, Oven.', 'Yes, tell Oven.'])('"%s" right behind the offer sends it', async (yes) => {
    await offers(); await say(yes)
    expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  it('in Vietnamese too', async () => {
    await offers('Bảo Oven nướng hai khay bánh mì.', 'Nướng hai khay bánh mì.'); await say('Ừ, Oven.')
    expect(went()).toEqual([expect.stringMatching(/^Oven: Nướng hai khay bánh mì/)])
  })
  it.each([['Yes, Mill.', 1], ['Yes. Mill.', 1], ['Mill, yes.', 0], ['Okay, Mill.', 1]])('"%s" does not send the offer to Oven: it is for Mill, where the yes comes first', async (yes, n) => {
    await offers(); await say(yes)
    expect(went()).toEqual(Array.from({ length: n }, () => expect.stringMatching(/^Mill: Bake two trays of rolls/)))
  })
  it.each([['Yes, Mill.', 1], ['Mill, yes.', 0]])('"%s": nor does the tool of the model send it to Oven', async (yes, n) => {
    await offers(); model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Bake two trays of rolls.', words: talk.turn()!.heard }); await say(yes)
    expect(went()).toEqual(Array.from({ length: n }, () => expect.stringMatching(/^Mill: Bake two trays of rolls/)))
  })
  it.each(['It is cold today.', 'The van is late again.', 'Hôm nay trời lạnh ghê.'])('"%s", which Chief says nothing to, ends it: "Yes." is asked once more', async (remark) => {
    await offers(); silent = true; await say(remark); silent = false
    const asked = await say('Yes.')
    expect([asked, went()]).toEqual([expect.stringMatching(/rolls\?$/), []])
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  // Two others in the room had talked with each other, and Chief knew them for that: the yes to what it had read back was asked for once more, 7 times of 7 (2027-01-01).
  const NEAR = -20, AWAY = -40, others = async (words: string[]): Promise<void> => { silent = true; for (const one of words) expect(await say(one, undefined, AWAY)).toBe(''); silent = false }
  const known = async (): Promise<void> => { for (let n = 0; n < 3; n++) await say('How is Mill?', undefined, NEAR); await offers() }
  it.each([['Did you lock the shed?', 'The key is on the hook.'], ['The van is late again.'], ['Mấy giờ xe tới?', 'Chắc tầm ba giờ.']])('what others say from further away, "%s", does not stand between what was offered and their yes', async (...words) => {
    await known(); await others(words); await say('Yes.', undefined, NEAR)
    expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  // The judge gave the answer of one to the other to Chief, and it spoke up; the person's yes after that had nothing left to go to (2027-01-01).
  it.each([['Did you lock the shed?', 'Yes, and the key is on the hook.'], ['Did you lock the shed?', 'No, Tom has the key.'], ['Did you lock the shed?', 'Yes.'], ['Em khoá nhà xe chưa?', 'Ừ, chìa treo trên móc.']])('"%s" and "%s", both from further away: Chief says nothing, whatever the judge makes of the answer, and the yes behind it goes', async (asks, answer) => {
    await known(); await others([asks])
    expect(await say(answer, undefined, AWAY)).toBe('')
    await say('Yes.', undefined, NEAR)
    expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  it('nor to one who goes on with what another has said', async () => {
    await known(); await others(['Did you lock the shed?', 'The key is on the hook.'])
    expect(await say('Yes, Tom told me.', undefined, AWAY)).toBe('')
    await say('Yes.', undefined, NEAR)
    expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  it.each(['Yes, tell Oven.', 'Yes, two trays.', 'Chief, yes, and add a loaf.', 'Chief, yes.', 'No, be quiet.'])('"%s" from further away, which is of what was offered, does nothing and is asked about once, and the yes behind it goes', async (heard) => {
    for (const _ of [1, 2]) await say('How is Mill?', undefined, NEAR)
    await known(); await others(['Did you lock the shed?'])
    expect(await say(heard, undefined, AWAY)).toMatch(/^You sound far away\. .*\?$/); expect(went()).toEqual([])
    await say('Yes.', undefined, NEAR); expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  it('a question of theirs that nobody has answered may be what the yes is to: they are asked once more', async () => {
    await known(); await others(['Is the kettle on?'])
    expect([await say('Yes.', undefined, NEAR), went()]).toEqual([expect.stringMatching(/rolls\?$/), []])
  })
  it('a yes of one of those sends nothing', async () => {
    await known(); await others(['Did you lock the shed?', 'Yes.'])
    expect(went()).toEqual([])
  })
  it('and what may have been their own does stand between, as it was said as near as they are', async () => {
    await known(); silent = true; await say('The van is late again.', undefined, NEAR); silent = false
    expect([await say('Yes.', undefined, NEAR), went()]).toEqual([expect.stringMatching(/rolls\?$/), []])
  })
  // "Shall I tell Harbor: …?" "What did you just ask me?" The model told them in its own words, that was no offer, and their "Yes." met silence: 4 times of 4 (2027-01-01).
  it.each(['What did you just ask me?', 'What did you ask?', 'What did you want to know?', 'Say that again?', 'Sorry, what was that?', 'Which one was that?', 'Tell who?', 'Tell who what?', 'Who was that for?', 'Em vừa hỏi gì cơ?', 'Hỏi gì cơ?', 'Nói ai cơ?', 'Cái nào cơ?'])('"%s" has the offer said again whole, and the yes behind it sends it', async (heard) => {
    await offers(); expect(await say(heard)).toMatch(/Oven: bake two trays of rolls\?$/i); expect(went()).toEqual([])
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  // The microphone tells of their pause first, and the model had begun by then.
  it.each(['What did you just ask me?', 'What did you want to know?', 'Tell who?', 'Which one was that?', 'Nói ai cơ?'])('"%s" so too where it was thought about at their pause, and the reader takes it for no answer', async (heard) => {
    await offers(); takes = ({ question }) => (question.startsWith('Shall') ? ELSE : undefined)
    talk.line({ perhaps: { id: `v${voices + 1}`, text: heard } }); for (let n = 0; n < 20; n++) await new Promise((done) => setImmediate(done))
    expect(await say(heard)).toMatch(/Oven: bake two trays of rolls\?$/i)
    takes = undefined; await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  // "Could you read me both parts together before I decide?" was taken for "wait", and they heard "Nothing sent." (2027-01-01).
  it.each(['Could you read me both parts together before I decide?', 'Read me both before I say yes.', 'Can you read it back to me first?', 'Please read them again before I answer.', 'Say the whole thing once more before I decide.', 'Đọc lại cho anh cả hai đã.', 'Đọc lại hết cho mình nghe trước khi quyết.', 'Let me hear both again.', 'I want to hear it again before I say yes.', 'Đọc lại đi.'])('"%s" has what was read back read again, whole, and it stands', async (heard) => {
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Delete the old recipes.', words: talk.turn()!.heard })
    const asked = await say('Tell Oven to delete the old recipes.'); expect(await say(heard)).toBe(asked); expect(went()).toEqual([])
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Oven: Delete the old recipes/)])
  })
  it.each(['Could you read me both parts together before I decide?', 'Read me both before I say yes.', 'Wait, read that back to me.', 'Đọc lại cho anh cả hai đã.'])('"%s" with two agents in it: both are read again, and the yes sends both', async (heard) => {
    model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: [oven.id, mill.id], message: 'Ask Oven to delete the old recipes, and Mill to delete the old map.', words: turn.heard }) }
    const asked = await say('Tell Oven to delete the old recipes, and tell Mill to delete the old map.'); expect(asked).toMatch(/Oven.*recipes.*Mill.*map\?$/)
    expect(await say(heard)).toBe(asked); expect(went()).toEqual([])
    await say('Yes.'); expect(went().sort()).toEqual([expect.stringMatching(/^Mill: Delete the old map/i), expect.stringMatching(/^Oven: Delete the old recipes/i)])
  })
  it.each(['Say it.', 'Say that.', 'Say it, please.', 'No, say it at one.', 'Say it to Garden.', 'Send both.', 'No, say that to them.', 'Read it to Garden.'])('"%s" asks for no such thing', (heard) => expect(wantsItReadBack(heard)).toBe(false))
  it('so it is with what cannot be taken back, and its yes', async () => {
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Delete the old recipes.', words: talk.turn()!.heard })
    const asked = await say('Tell Oven to delete the old recipes.'); expect(asked).toMatch(/delete the old recipes\?$/)
    expect(await say('What did you just ask me?')).toBe(asked); expect(went()).toEqual([])
    await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/^Oven: Delete the old recipes/)])
  })
  it.each(['Which one was that?', 'Tell who?', 'What did you want to know?'])('"%s", with nothing offered, is the model\'s', async (heard) => {
    expect(await say(heard)).toBe(reply); expect(went()).toEqual([])
  })
  it.each(['Hm.', 'Let me think.'])('"%s" leaves it standing', async (heard) => {
    await offers(); silent = true; await say(heard); silent = false; await say('Yes.')
    expect(went()).toEqual([expect.stringMatching(/^Oven: Bake two trays of rolls/)])
  })
  it.each(['Tell Mill to cut the paper.', 'Yes, but tell Mill.', 'Ừ, nhờ Mill làm.', 'Mill, cut the paper.'])('"%s", and the tool of the model names Oven: nothing goes to it', async (heard) => {
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Cut the paper.', words: talk.turn()!.heard }); await say(heard)
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
    await offers(); model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Bake two trays of rolls.', words: talk.turn()!.heard }); await say(heard)
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
  })
  it('nor as the answer to what Oven asks', async () => {
    const d = add(CAKE, oven); await read(d); model = () => delivery.decide(talk.turn(), { decision: d.id, option: 'Ginger', words: 'Tell Mill to cut the paper.' }); await say('Tell Mill to cut the paper.')
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
  })
  it('and it is over once something else was put to them', async () => {
    await offers(); await read(add(SHELF, mill)); takes = () => 1; await say('Yes, Oven.')
    expect(went()).toEqual([])
    await say('Yes.')
    expect(went().filter((one) => one.startsWith('Oven'))).toEqual([])
  })
  it('the chain in Vietnamese', async () => {
    const KE: Asked = { topic: 'Kệ cửa sổ', spoken: 'Kệ cửa sổ: bình gốm hay thuyền gỗ?', options: ['Bình gốm', 'Thuyền gỗ'] }, CONG: Asked = { topic: 'Cổng hội chợ', spoken: 'Cổng hội chợ: ruy băng vàng hay sao giấy?', options: ['Ruy băng vàng', 'Sao giấy'] }, BANH: Asked = { topic: 'Cái bánh', spoken: 'Cái bánh: mật ong hay gừng?', options: ['Mật ong', 'Gừng'] }
    const its = [add(KE, mill), add(CONG, mill), add(BANH, oven)]; await read(its[2]!)
    expect(await say('Mill, chọn phương án thứ hai đi.')).toBe('Cho kệ cửa sổ hay cổng hội chợ?')
    model = () => delivery.decide(talk.turn(), { decision: its[0]!.id, option: 'Thuyền gỗ', words: talk.turn()!.heard })
    await say('Mill, dùng thuyền gỗ cho kệ cửa sổ nha.', 'Mill, dùng thuyền gỗ cho kệ cửa sổ nha.'.split(' ')); expect(went()).toEqual([])
    takes = () => 1; await say('Ừ. Mill.')
    expect(went()).toEqual(['Mill: Thuyền gỗ'])
  })
})
describe('and what is theirs goes as ever', () => {
  it.each(['Ginger.', 'Oven, ginger.', 'Yes, Oven, ginger.', 'Ginger, for Oven.', 'Mill can wait. Ginger.'])('"%s" goes to Oven', async (heard) => {
    add(SHELF, mill); await read(add(CAKE, oven)); takes = () => 0; const says = await say(heard)
    expect([says, went()]).toEqual([expect.anything(), ['Oven: Ginger']])
  })
})

/** Mill's question is open, Oven has just got an order of theirs, and the next words change that order. The reader, which has only Mill's question, takes them for an answer to it: Mill got them,
 *  its question was closed, and Oven kept the old order (2027-01-01). */
describe('what changes the order that has just gone', () => {
  const order = async (heard = 'Tell Oven to bake two trays of rolls.', message = 'Bake two trays of rolls.'): Promise<Decision> => {
    const d = add(SHELF, mill); await read(d)
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message, words: talk.turn()!.heard }); await say(heard)
    expect(went()).toEqual([expect.stringMatching(/^Oven: /)])
    return d
  }
  const FORMS = ['Actually, make it all the loaves on the list.', 'Only the big ones.', 'Make it three.', 'No, for all of them.', 'And add a few raisins.', 'Not that one, the blue.', 'Only for the morning.', 'À mà làm ba khay đi.', 'Không, cho tất cả luôn.', 'Thêm ít nho khô nữa.', 'Không phải cái đó, cái xanh.']
  it.each(FORMS.flatMap((heard) => [[heard, OWN], [heard, 0], [heard, 1], [heard, undefined]] as const))('"%s", read as an answer (%s): nothing goes to Mill, and its question stays open', async (heard, is) => {
    const d = await order(); takes = () => is
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: heard, words: talk.turn()!.heard }); await say(heard)
    expect([went().filter((one) => one.startsWith('Mill')), isOpen(decisions.get(d.id)!)]).toEqual([[], true])
  })
  it.each(['Actually, make it all the loaves on the list.', 'And add a few raisins.', 'Make it three.', 'Thêm ít nho khô nữa.'].flatMap((heard) => [[heard, OWN], [heard, ELSE]] as const))('"%s", read as %s: it goes to Oven at once, and they hear so', async (heard, is) => {
    await order(); takes = () => is
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: heard, words: talk.turn()!.heard })
    expect(await say(heard)).not.toMatch(/\?$/); expect(went().slice(1)).toEqual([expect.stringMatching(/^Oven: /)])
  })
  const CHANGES = ['Actually, make it all the loaves on the list.', 'And add a few raisins.', 'Make it three.', 'Actually, all of them.', 'Thêm ít nho khô nữa.']
  it.each(CHANGES.flatMap((heard) => (['tell', 'decide', 'both'] as const).flatMap((how) => [OWN, ELSE].map((is) => [heard, how, is] as const))))('"%s", which the model gives to Mill (%s, read as %s): nothing goes, they are asked once, and the yes brings it to Oven', async (heard, how, is) => {
    const d = await order(); takes = () => is
    model = () => how === 'decide' ? delivery.decide(talk.turn(), { decision: d.id, words: talk.turn()!.heard }) : delivery.tell(talk.turn(), { agents: how === 'both' ? [oven.id, mill.id] : [mill.id], message: heard, words: talk.turn()!.heard })
    expect([await say(heard), went().length]).toEqual([expect.stringMatching(/Oven.*\?$/), 1])
    takes = undefined; await say('Yes.')
    expect([went().slice(1), isOpen(decisions.get(d.id)!)]).toEqual([[expect.stringMatching(/^Oven: /)], true])
  })
  it.each(['Actually, all of them.', 'Yes, all of them.', 'Actually, just the two.', 'À, tất cả luôn.', 'Hai đi.'].flatMap((heard) => [OWN, ELSE].map((is) => [heard, is] as const)))('"%s", read as %s: they are asked whether it is for Oven before any model is, and a no leaves all as it is', async (heard, is) => {
    const d = await order(); takes = () => is
    let wrote = 0; model = () => { wrote++; return Promise.resolve() }
    expect([await say(heard), went().length, wrote]).toEqual([expect.stringMatching(/Oven.*\?$/), 1, 0])
    takes = undefined; await say('No.')
    expect([went().length, isOpen(decisions.get(d.id)!)]).toEqual([1, true])
  })
  it('what Mill is answered has nothing of the order for Oven beneath it', async () => {
    const d = await order(); takes = () => OWN
    await say('Only the small clay one for Mill, please.'); if (isOpen(decisions.get(d.id)!)) await say('Yes.')
    const its = devices.sends.filter(({ agentId }) => agentId === mill.id).map(({ text }) => text)
    expect([its.length, its.join().includes('Oven')]).toEqual([1, false])
  })
  it('nor what Mill would delete', async () => {
    const d = add({ topic: 'Old photos', spoken: 'Old photos: shall I delete the first ten?', options: ['Yes, delete them', 'No, keep them'] }, mill); await read(d)
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Bake two loaves.', words: talk.turn()!.heard }); await say('Tell Oven to bake two loaves.')
    takes = () => OWN; model = () => delivery.decide(talk.turn(), { decision: d.id, words: talk.turn()!.heard })
    expect([await say('Actually, all of them.'), went().filter((one) => one.startsWith('Mill')), isOpen(decisions.get(d.id)!)]).toEqual([expect.stringMatching(/\?$/), [], true])
  })
  it('behind an order that cannot be taken back they are asked first', async () => {
    const d = add(SHELF, mill); await read(d)
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Delete the old recipes.', words: talk.turn()!.heard }); await say('Tell Oven to delete the old recipes.')
    if (!went().length) await say('Yes.')
    expect(went()).toEqual([expect.stringMatching(/^Oven: Delete/)])
    takes = () => OWN; model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Make it all of them.', words: talk.turn()!.heard })
    expect(await say('Actually, make it all of them.')).toMatch(/Oven.*\?$/); expect(went()).toHaveLength(1)
  })
  it.each(['No, for all of them.', 'Không, cho tất cả luôn.'])('"%s", which the model itself gives to Mill: they are asked whether it is for Oven, and not once more what Mill asks', async (heard) => {
    const d = await order(); takes = () => ELSE; model = () => delivery.decide(talk.turn(), { decision: d.id, words: talk.turn()!.heard })
    expect(await say(heard)).toMatch(/Oven.*\?$/); expect(went()).toHaveLength(1)
    takes = undefined; await say('Yes.')
    expect(went().slice(1)).toEqual([expect.stringMatching(/^Oven: /)])
  })
  it('nor does a change that comes one turn later go to Mill', async () => {
    const d = await order(); await say('What is the weather like?'); takes = () => OWN
    model = () => delivery.tell(talk.turn(), { agents: [oven.id], message: 'Make it three.', words: talk.turn()!.heard }); await say('Actually, make it three.')
    expect([went().filter((one) => one.startsWith('Mill')), isOpen(decisions.get(d.id)!)]).toEqual([[], true])
  })
  it.each([['A toy boat.', 1], ['The boat.', 1], ['Put the boat there.', 1], ['Mill, something green.', OWN], ['Neither the jug nor the boat.', OWN], ['The second one.', 1], ['Something soft for the shelf.', OWN]])('"%s", which is of what Mill asks, goes to Mill as it did', async (heard, is) => {
    await order(); takes = () => is; await say(heard)
    expect(went().slice(1)).toEqual([expect.stringMatching(/^Mill: /)])
  })
})
