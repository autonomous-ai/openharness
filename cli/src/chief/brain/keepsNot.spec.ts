/** "Yes, no videos.": the "no" behind a yes is part of what they say, and no second answer. Cut off with the yes, it was read back as "videos?", the contrary of what then went (2027-01-01). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { afterYes, isLedByAnswer, tongueOf } from './heard.js'
import { openNotes } from './notes.js'
import { behindAnswer } from './second.js'
import type { Calls } from './session.js'
import { besideSaid } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
let model: (() => Promise<unknown>) | undefined, reply: string, isWritten: boolean, takes: number | undefined, ways: { own: number; else?: number; later?: number } | undefined, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, shop: ChiefAgent, voices: number, isWeighty = false, isBroken = false, touches: boolean | undefined, clock: number, sure = 0.4
let settles: (said: string) => 'send' | 'unsure' = () => 'send', readsIt: ((heard: string, options: string[]) => { options: number[]; ways: { own: number; later: number; over: number; else: number } } | undefined) | undefined
let rewritten: string | undefined, wrote: Array<{ order: string; said: string }> = []
beforeEach(async () => {
  rewritten = undefined; wrote = []; settles = () => 'send'; readsIt = undefined
  clock = Date.now(); voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; isWritten = false; takes = undefined; ways = undefined; sure = 0.4
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[shop] = ['Shop', 'Docs', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async (...of: unknown[]) => isWeighty && !/\b(?:stop|wait|handle|take care|on it|do (?:it|that))\b|nghỉ/i.test(JSON.stringify(of.slice(0, 1))), picks: async () => undefined, settles: async (of) => settles(of.said) })
  const modes = openMode(book); modes.set('advice')
  touches = undefined
  talk = openTalk({ touches: async () => touches, through: async () => (isBroken ? { through: 0.05, telling: 0 } : undefined), book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, oneOrder: async (of) => { wrote.push(of); return rewritten }, reads: async ({ d, heard }) => (readsIt ? readsIt(heard, d.options) : takes === undefined && !ways ? undefined : { options: d.options.map((_, at) => (at === takes ? sure : 0)), ways: { own: ways?.own ?? 0, later: 0, over: 0, else: ways?.else ?? 0 } }), session: { ask: async (_: string, how: { signal?: AbortSignal; onCalls?: (calls: Calls) => void; onText?: (soFar: string, besideTool: boolean) => void } = {}) => { await asked(how); if (isWritten) for (let at = 9; at < reply.length + 20; at += 9) { how.onText?.(`<say>${reply}</say>`.slice(0, at), false); for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) } return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  // As the Pro does it: the words at the pause first, and the same ones when they are surely all.
  const id = `v${++voices}`
  talk.line({ perhaps: { id, text } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}

/** The model as it is: thought about since their pause it does nothing before they are through, and one that was dropped is heard no more. */
const asked = async ({ signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: Calls) => void }): Promise<void> => {
  onCalls?.({ all: [], whole: Promise.resolve(), begun: 0 } as unknown as Calls)
  const off = new Promise<never>((_, no) => { signal?.addEventListener('abort', () => no(new Error('dropped')), { once: true }) })
  await Promise.race([model?.(), off])
}
/** [does] is done once they were through, as a tool of the model is (tools.ts). */
const acts = (does: (turn: Answering) => Promise<unknown>) => async (): Promise<void> => { const turn = talk.turn() as Answering | undefined; if (!turn || (turn.mayAct && !await turn.mayAct)) return; await does(turn) }
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const asks = (agent: ChiefAgent, spoken: string, options: string[], more: object = {}): string => decisions.add({ kind: 'other', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1, ...more } as Parameters<Decisions['add']>[0]).id
const reads = async (id: string): Promise<string> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: id }); await devices.until(() => devices.clips.length > from); return devices.clips.slice(from).map(({ text }) => text).join(' ') }

it.each([
  ['Yes, no videos.', 'no videos.'], ['Yes, no hurry.', 'no hurry.'], ['Yes. No videos.', 'No videos.'], ['Ok, no more than ten.', 'no more than ten.'], ['Sure, no rush.', 'no rush.'],
  ['Ừ, không phải hôm nay.', 'không phải hôm nay.'], ['Ừ, không phải tất cả.', 'không phải tất cả.'], ['Ừ không phải hôm nay', 'không phải hôm nay'], ['Được, không lấy video.', 'không lấy video.'], ['Dạ, không cần gấp.', 'không cần gấp.'],
  ['Yes, tell Porch to wait.', 'tell Porch to wait.'], ['No, tell Porch to wait.', 'tell Porch to wait.'], ['No, no, tell Porch to wait.', 'tell Porch to wait.'], ['Yes, no, tell Porch to wait.', 'tell Porch to wait.'],
  ['Không, xoá đi.', 'xoá đi.'], ['Ừ, không, để sau.', 'để sau.'], ['No, keep them.', 'keep them.'], ['Yes yes move it.', 'move it.'], ['Ừ được rồi, xoá đi.', 'xoá đi.'],
])('%s -> %s', (said, left) => { expect([behindAnswer(said), isLedByAnswer(said) ? afterYes(said) : said]).toEqual([left, left]) })
it.each([['Yes, no videos.', 'en', 'no videos'], ['Ừ, không phải Ribbon.', 'vi', 'không phải Ribbon']] as const)('beside: %s', (said, tongue, left) => {
  expect(besideSaid('Told Otter: print it.', `Print it.\n\nWhat I said aloud to Chief: "${said}"`, 'Print it.', tongue)).toContain(`“${left}”`)
})

/** A yes to what cannot be taken back, with a "no …" or "không …" behind it: they hear that word, and say yes to what goes. */
const EN = ['no videos', 'no hurry', 'no more than ten', 'no screenshots', 'no exceptions', 'not today', 'not before Friday', 'nothing from May'], VI = ['không phải hôm nay', 'không lấy video', 'không quá mười cái', 'chưa phải hôm nay', 'đừng làm hôm nay']
const TO = [
  ...['Delete the 40 old photos?', 'Pay the printer bill of 80 euros?', 'Publish the spring page?'].flatMap((question) => EN.map((more) => [question, 'Yes', more] as const)),
  ...['Xóa 40 tấm ảnh cũ nhé?', 'Trả hóa đơn in 80 euro nhé?', 'Đăng trang mùa xuân lên nhé?'].flatMap((question) => VI.map((more) => [question, 'Ừ', more] as const)),
]
it.each(TO)('"%s" "%s, %s.": the "not" is in what is read back, and in what goes', async (question, yes, more) => {
  const isVi = yes === 'Ừ'
  await reads(asks(shop, question, isVi ? ['Có', 'Không'] : ['Yes', 'No'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.9
  model = acts(async (turn) => { await delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard }) })
  const back = await say(`${yes}, ${more}.`)
  expect(went()).toEqual([]); expect(back.toLowerCase()).toContain(more.toLowerCase())
  await say(`${yes}.`); expect(went()).toHaveLength(1); expect(went()[0]!.toLowerCase()).toContain(more.toLowerCase())
})
const orders = acts(async (turn) => { if (/^(?:Tell|Bảo) Shop/.test(turn.heard)) await delivery.tell(turn, { agents: ['Shop'], message: turn.heard.startsWith('Bảo') ? 'Xóa mấy bản nháp cũ.' : 'Delete the old drafts.', words: turn.heard }) })
/** And said otherwise, to what an agent asked and to an order of theirs that was read back. */
it.each([
  ['Yes no extras.', 'no extras'], ['Okay, no copies.', 'no copies'], ['Yes. No emails.', 'no emails'], ['Yes, no more than that.', 'no more than that'], ['Yes, but no videos.', 'no videos'], ['Yeah, go ahead, no videos.', 'no videos'],
  ['Ừ không phải hôm nay.', 'không phải hôm nay'], ['Được, không gửi cho ai.', 'không gửi cho ai'], ['Có, không quá ba cái.', 'không quá ba cái'], ['Vâng, không cần nhanh.', 'không cần nhanh'],
])('"%s" is read back with its "not"', async (heard, more) => {
  const isVi = /[ừđượcạấầả]/iu.test(heard)
  isWeighty = true; model = orders
  await say(isVi ? 'Bảo Shop xóa mấy bản nháp cũ.' : 'Tell Shop to delete the old drafts.'); expect(went()).toEqual([])
  const back = await say(heard); expect(went()).toEqual([]); expect(back.toLowerCase()).toContain(more)
  await say(isVi ? 'Ừ.' : 'Yes.'); expect(went()).toHaveLength(1); expect(went()[0]!.toLowerCase()).toContain(more)
})
it.each(['Yes, no problem.', 'Yes, no worries.', 'Yeah, no doubt.', 'Ừ, không sao.', 'Ừ, không vấn đề gì.'])('"%s" is a plain yes', async (heard) => {
  isWeighty = true; model = orders
  await say('Tell Shop to delete the old drafts.'); await say(heard); expect(went()).toEqual(['Shop: Delete the old drafts.'])
})
it.each(['Yes, no, wait.', 'Yes. No, keep them.', 'Ừ, không, để đó.', 'Ừ, thôi không xóa nữa.', 'Yes, no, stop.', 'Ừ. Không phải bây giờ.', 'Yes. Not now.'])('"%s" sends nothing', async (heard) => {
  isWeighty = true; model = orders
  await say('Tell Shop to delete the old drafts.'); await say(heard); expect(went()).toEqual([])
})
/** The reader of answers is as sure of the yes in these as of a bare one: 0.99 (2026-12-31). */
describe('and the reader is sure that it is a yes', () => {
  const back = async (heard: string): Promise<string> => { isWeighty = true; model = orders; await say(heard.startsWith('Yes') || heard.startsWith('O') ? 'Tell Shop to delete the old drafts.' : 'Bảo Shop xóa mấy bản nháp cũ.'); takes = 0; sure = 0.99; return say(heard) }
  it.each(['Yes, no videos.', 'Yes. No emails.', 'Okay, no copies.', 'Yes no extras.', 'Yes, no do-overs.', 'Yes, no exceptions.', 'Yes, no hurry.', 'Yes, not the big ones.', 'Yes, go ahead, no videos.', 'Ừ, không lấy video.', 'Ừ không phải hôm nay.', 'Ừ, không kèm video.'])('"%s": nothing goes before they heard it whole', async (heard) => {
    expect((await back(heard)).toLowerCase()).toContain(heard.replace(/^\S+ /u, '').replace('.', '').toLowerCase().trim()); expect(went()).toEqual([])
  })
  it.each(['Yes. The videos stay.', 'Yes, the videos stay.', 'Yes. Keep the videos.', 'Yes, leave the big ones.', 'Yes. I still need the May ones.', 'Yes, we need the videos.', 'Yes. Mia needs the big ones.', 'Yes, the May ones are to stay.', 'Ừ, giữ video lại.', 'Ừ, video thì để lại.', 'Ừ. Anh còn cần ảnh tháng Năm.', 'Ừ, chừa ảnh tháng Năm ra.'])('"%s", what is to stay: nothing goes before they heard it whole', async (heard) => {
    const said = await back(heard), what = heard.replace(/^\S+ (?:Anh )?/u, '').replace('.', '').toLowerCase().trim(); expect(went()).toEqual([]); expect(said.toLowerCase()).toContain(what)
    await say(heard.startsWith('Yes') ? 'Yes.' : 'Ừ.'); expect(went()).toHaveLength(1); expect(went()[0]!.toLowerCase()).toMatch(/(?:delete the old drafts|xóa mấy bản nháp cũ), /); expect(went()[0]!.toLowerCase()).toContain(what)
  })
  it.each(["Yes, we don't need them.", "Yes, I don't need the drafts any more.", 'Yes, they only take up space.', 'Yes, nobody needs the drafts now.', 'Yes, I checked them.', 'Yes, keep going.', 'Ừ, mấy bản đó không ai cần.', 'Ừ, để em ấy làm.', 'Yes, we need the space.', 'Yes, leave it to Shop.', 'Yes, I want them gone.', 'Yes, no one needs them.', 'Yes, not needed any more.'])('"%s" is why, and no limit: it goes at once', async (heard) => {
    await back(heard); expect(went()).toHaveLength(1)
  })
  it.each(['Yes, no problem.', 'Yes, no worries.', "Yes, don't worry.", 'Ừ, không sao.', 'Ừ, đừng lo.', 'Yes, please.', 'Yes, just do it.', 'Yes, go ahead.'])('"%s" goes at once, and nothing is said of the rest', async (heard) => {
    expect(await back(heard)).not.toMatch(/with “|kèm “/); expect(went()).toHaveLength(1)
  })
})
/** And where the reader takes it for words of their own, or for nothing: what was read back stays in it. */
describe('whatever the reader takes it for', () => {
  const READ: Array<[string, () => void]> = [['their own words', () => { takes = undefined; ways = { own: 0.95 } }], ['nothing', () => { takes = undefined; ways = { own: 0 } }], ['a yes', () => { takes = 0; sure = 0.95 }], ['half a yes', () => { takes = 0; sure = 0.5; ways = { own: 0.4 } }]]
  it.each(READ.flatMap(([name, set]) => ['Ừ, không lấy video.', 'Ừ không lấy video.', 'Ừ, không kèm video.', 'Ừ, đừng lấy video.', 'Ừ, không xóa video.', 'Yes, no videos.', "Yes, don't take the videos.", 'Yes, not the videos.', 'Yes, just no videos.', 'Yes, just not the videos.', 'Yes, with no videos.', 'Yes, definitely no videos.', 'Yes, I said no videos.', 'Yes, go ahead without the videos.', 'Yes, without the videos.', 'Ừ, mà không lấy video.'].map((heard) => [name, heard, set] as const)))('%s: "%s"', async (_, heard, set) => {
    isWeighty = true; model = orders; await say(heard.startsWith('Yes') ? 'Tell Shop to delete the old drafts.' : 'Bảo Shop xóa mấy bản nháp cũ.')
    const what = heard.replace(/^\S+ /u, '').replace('.', '').toLowerCase(); set()
    // The model takes what stands behind their yes for an order of its own.
    model = acts(async (turn) => { if (turn.heard === heard) await delivery.tell(turn, { agents: ['Shop'], message: `${what.charAt(0).toUpperCase()}${what.slice(1)}.`, words: turn.heard }) })
    const back = (await say(heard)).toLowerCase(); expect(went()).toEqual([]); expect(back).toContain(what); expect(back).toMatch(/old drafts|bản nháp cũ/)
    takes = 0; sure = 0.99; ways = undefined
    await say(heard.startsWith('Yes') ? 'Yes.' : 'Ừ.'); expect(went()).toHaveLength(1)
    for (const one of went()) { expect(one.toLowerCase()).toMatch(/delete the old drafts|xóa mấy bản nháp cũ/); expect(one.toLowerCase()).toContain(what) }
  })
})
it('"Yes, to Mina, not Maya." puts one in the place of the other, and is no limit beside it', async () => {
  isWeighty = true; model = acts(async (turn) => { if (/^Tell Shop/.test(turn.heard)) await delivery.tell(turn, { agents: ['Shop'], message: 'Send the old drafts to Maya.', words: turn.heard }) })
  await say('Tell Shop to send the old drafts to Maya.'); takes = 0; sure = 0.99
  const back = await say('Yes, to Mina, not Maya.'); expect(went()).toEqual([]); expect(back).toMatch(/drafts to Mina/)
})

/** "Should I ask Docs to publish the story with the videos, no videos?" was called off, each time (2027-01-01). */
describe('what they leave out of an order that was read back', () => {
  const ALL = [['publish the aquarium photo story with the videos', 'Yes, no videos.', 'Publish the aquarium photo story without the videos.'], ['delete the harbor and garden drafts', 'Yes. Garden stays.', 'Delete only the harbor draft, and keep Garden.']] as const
  const orders = async (order: string): Promise<string> => { isWeighty = true; model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Docs'], message: `${order[0]!.toUpperCase()}${order.slice(1)}.`, words: turn.heard }) }); const said = await say(`Tell Docs to ${order}.`); model = undefined; return said }
  it.each(ALL)('"%s", "%s": one order is read back, and that very one goes', async (order, limit, one) => {
    expect(await orders(order)).toContain('Docs'); expect(went()).toEqual([])
    rewritten = one; const back = await say(limit)
    expect(wrote).toEqual([{ order: expect.stringMatching(new RegExp(order, 'i')) as string, said: limit }]); expect(back.toLowerCase()).toContain(one.toLowerCase().replace(/[.]$/u, '')); expect(back.toLowerCase()).not.toContain(order); expect(went()).toEqual([])
    await say('Yes.'); expect(went()).toEqual([`Docs: ${one}`]); expect(wrote).toHaveLength(1)
  })
  it.each(ALL)('"%s", "%s": where nobody could write it they are asked, and a yes to that sends nothing', async (order, limit) => {
    await orders(order); const back = await say(limit)
    expect(back).toMatch(/[?]/u); expect(back.toLowerCase()).not.toContain(order); await say('Yes.'); expect(went()).toEqual([])
  })
  it('a limit that speaks against nothing is read back beside it, as ever, and nobody is asked to write', async () => {
    await orders('delete the harbor and garden drafts'); const back = await say('Yes, but not today.'); expect(back.toLowerCase()).toContain('not today'); expect(wrote).toEqual([]); expect(went()).toEqual([])
  })
})

/** "Yes, my wife wants to keep the soups.": somebody wants a part of it kept, and that stands in what is read back and in what goes, whoever reads it as what (2027-01-01). */
describe('somebody wants a part of it kept', () => {
  const EN = ['my wife wants to keep the soups', 'I want to keep the soups', "I'd like to keep the soups", 'we need to keep the soups', 'the soups should stay', 'the soups have to stay'], VI = ['vợ anh muốn giữ mấy món canh', 'anh muốn giữ món bánh', 'mình cần giữ mấy món canh', 'vẫn phải giữ mấy món canh', 'mấy món canh phải để lại']
  const READS = ['nobody', 'own', 'yes', 'no'] as const
  const reading = (how: (typeof READS)[number]): void => { takes = how === 'yes' ? 0 : how === 'no' ? 1 : undefined; sure = 0.99; ways = how === 'own' ? { own: 0.97 } : undefined }
  const model_ = (): void => { model = acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 0, words: turn.heard }) }) }
  const ends = async (more: string, back: string): Promise<void> => {
    expect(went()).toEqual([]); expect(back.toLowerCase()).toContain(more.toLowerCase().split(' ').slice(-2).join(' '))
    model = undefined; takes = undefined; ways = undefined; await say('Yes.'); expect(went().join(' ').toLowerCase()).toContain(more.toLowerCase().split(' ').slice(-2).join(' '))
  }
  it.each([...EN.map((more) => ['Yes', more] as const), ...VI.map((more) => ['Ừ', more] as const)].flatMap(([yes, more]) => READS.flatMap((how) => [true, false].map((decides) => [yes, more, how, decides] as const))))('behind the read-back, "%s, %s.", read as %s, the model decides: %s', async (yes, more, how, decides) => {
    const isVi = yes === 'Ừ'; await reads(asks(shop, isVi ? 'Xóa các món cũ trong thực đơn nhé?' : 'Delete the old dishes from the menu?', isVi ? ['Xóa đi', 'Giữ lại'] : ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say(`${yes}.`); expect(went()).toEqual([]); reading(how); if (!decides) model = acts(async () => {}); await ends(more, await say(`${yes}, ${more}.`))
  })
  it.each(EN.flatMap((more) => ['', 'Yes, '].flatMap((lead) => READS.map((how) => [lead, more, how] as const))))('as the first answer, "%s%s.", read as %s, where the model takes it for the yes', async (lead, more, how) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; reading(how); model_()
    await ends(more, await say(`${lead}${more}.`))
  })
  // With no yes before it, and read as one: the same was read back without the soups, and the yes to that deleted them (2027-01-01).
  const BARE = [...EN.map((more) => `${more[0]!.toUpperCase()}${more.slice(1)}.`), 'Nora still needs the bread one.', 'Leave the cakes alone.', 'Keep the soups.', 'But keep the soups.'], BARE_VI = [...VI.map((more) => `${more[0]!.toUpperCase()}${more.slice(1)}.`), 'Giữ món bánh.', 'Để lại mấy món canh.']
  it.each([...BARE, ...BARE_VI].flatMap((words) => [...[0.5, 0.7, 0.95, 0.99].map((at) => ['yes', at] as const), ['no', 0.99] as const, ['own', 0.97] as const, ['nobody', 0] as const].flatMap(([how, at]) => [true, false].map((decides) => [words, how, at, decides] as const))))('behind the read-back with no yes before it, "%s", read as %s (%s), the model decides: %s', async (words, how, at, decides) => {
    const isVi = BARE_VI.includes(words), part = words.replace(/[.]$/u, '').toLowerCase().split(' ').slice(-2).join(' ')
    await reads(asks(shop, isVi ? 'Xóa các món cũ trong thực đơn nhé?' : 'Delete the old dishes from the menu?', isVi ? ['Xóa đi', 'Giữ lại'] : ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(went()).toEqual([]); reading(how); if (how === 'yes') sure = at; if (!decides) model = acts(async () => {})
    await say(words); expect(went().filter((one) => !one.toLowerCase().includes(part))).toEqual([])
    model = undefined; takes = undefined; ways = undefined; await say(isVi ? 'Ừ.' : 'Yes.'); expect(went().filter((one) => !one.toLowerCase().includes(part))).toEqual([])
  })
  // The model had put it rightly, in a sentence that sounded as if something had gone: the old question came back in its place, and the yes to that deleted all (2027-01-01).
  it.each([['Nora loves the bread one.', 'The bread dish stays; the other old dishes are still up for that.'], ['Some of them still sell well.', 'The old dishes that sell well stay out of it.'], ['The soups are for the party.', 'Then the soups are left out, and the other dishes go.']])('whatever they say behind the read-back, the old one does not come back without it: "%s" "%s"', async (words, wrote) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say('Yes.'); takes = undefined; ways = { own: 0.01, else: 0.97 }; model = undefined; reply = wrote
    const back = await say(words); expect(back).not.toBe(''); ways = undefined; await say('Yes.'); expect(went()).toEqual([])
  })
  const PARTS = ['Nora still needs the bread one.', 'Nora loves the bread one.', 'Some of them still sell well.', 'Everything but the soups.', 'The prices should stay out.', 'I like the soups.', 'Yes, Nora loves the bread one.', 'Yes, everything but the soups.'], WRITES = ['decides', 'picks', 'tells', 'sounds gone', 'nothing', 'asks'] as const
  const writes = (how: (typeof WRITES)[number]): void => {
    reply = { decides: '', picks: '', tells: '', nothing: '', 'sounds gone': 'The bread dish stays; the other old dishes are still up for that.', asks: 'So the other old dishes go, and that one stays?' }[how]
    model = how === 'picks' ? acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 0, words: 'Yes.' }) }) : how === 'decides' ? acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 0, words: turn.heard }) }) : how === 'tells' ? acts(async (turn) => { await delivery.tell(turn, { agents: ['Shop'], message: 'Delete the old dishes.', words: turn.heard }) }) : undefined
  }
  const said = (words: string) => (one: string): boolean => one.toLowerCase().includes(words.replace(/^Yes, /u, '').replace(/[.]$/u, '').toLowerCase().split(' ').slice(-2).join(' '))
  it.each(PARTS.flatMap((words) => ['nobody', 'else', 'own'].flatMap((how) => WRITES.flatMap((wrote) => ['behind', 'first'].map((at) => [at, words, how, wrote] as const)))))('%s: "%s", read as %s, the model %s: no yes after it deletes the whole', async (at, words, how, wrote) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; sure = 0.99
    if (at === 'behind') { takes = 0; model_(); await say('Yes.'); expect(went()).toEqual([]) }
    takes = undefined; ways = how === 'nobody' ? undefined : how === 'else' ? { own: 0.01, else: 0.97 } : { own: 0.97 }; writes(wrote); await say(words)
    takes = 0; ways = undefined; model_(); await say('Yes.'); expect(went().filter((one) => !said(words)(one))).toEqual([])
  })
  // A no to all of it was taken for a part, and "remove them, leave them alone?" was asked: the yes to that deleted them (2027-01-01).
  const WHOLE = ['Leave them alone.', 'Leave them where they are.', 'Keep them where they are.', 'Keep them a while longer.', 'Leave them in the folder.', 'Keep every one of them.', 'Leave the whole lot.', 'Just keep the old dishes.', 'My wife wants to keep all of them.', 'They should all stay.', 'Yes, leave them where they are.'], WHOLE_VI = ['Giữ lại để sau.', 'Giữ nguyên trong thư mục.', 'Giữ cả mười hai cái.', 'Để lại hết đi.', 'Cứ để lại đó.'], ROOM = ['Leave the door open, please.', 'Nora needs a minute.', 'Leave the light on.']
  it.each([...WHOLE, ...WHOLE_VI, ...ROOM].flatMap((words) => ['no', 'else', 'nobody', 'own', 'yes'].flatMap((how) => (ROOM.includes(words) ? [false] : [true, false]).map((decides) => [words, how, decides] as const))))('"%s", read as %s, keeps all of it or none of its business: no yes behind it deletes anything, the model decides: %s', async (words, how, decides) => {
    const isVi = WHOLE_VI.includes(words)
    await reads(asks(shop, isVi ? 'Xóa 12 món cũ trong thực đơn nhé?' : 'Delete the 12 old dishes from the menu?', isVi ? ['Xóa đi', 'Giữ lại'] : ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(went()).toEqual([])
    takes = how === 'yes' ? 0 : how === 'no' ? 1 : undefined; sure = how === 'yes' ? 0.7 : 0.99; ways = how === 'own' ? { own: 0.97 } : how === 'else' ? { own: 0.01, else: 0.97 } : undefined; if (!decides) model = acts(async () => {})
    const back = await say(words); expect(back.toLowerCase()).not.toContain(words.replace(/^Yes, /u, '').replace(/(?:, please)?[.]$/u, '').toLowerCase())
    model = undefined; takes = undefined; ways = undefined; if (!ROOM.includes(words)) { await say(isVi ? 'Ừ.' : 'Yes.'); expect(went().filter((one) => /delete|xóa/iu.test(one))).toEqual([]) }
  })
  it.each([['Remove them, but keep the last three.', 'Yes.'], ['Delete them, but keep the last three.', 'Yes.'], ['Xóa đi, nhưng giữ ba cái cuối.', 'Ừ.']])('"%s" says the order over: it goes once in what is sent', async (words, yes) => {
    const isVi = yes === 'Ừ.'; await reads(asks(shop, isVi ? 'Xóa 12 món cũ trong thực đơn nhé?' : 'Delete the 12 old dishes from the menu?', isVi ? ['Xóa đi', 'Giữ lại'] : ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say(yes); takes = undefined; ways = { own: 0.97 }; await say(words); model = undefined; ways = undefined; await say(yes)
    expect(went()).toHaveLength(1); expect(went()[0]!.match(/delete|remove|xóa/giu)).toHaveLength(1); expect(went()[0]).toMatch(/last three|ba cái cuối/u)
  })
  it.each(['The soups should stay.', 'We need the soups.', 'Nora still needs the bread one.'])('"%s", read as half a no to all of it: one short question which of the two, and a bare yes to that sends nothing', async (words) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_(); await say('Yes.')
    takes = 1; sure = 0.6; model = undefined; const back = await say(words); sure = 0.99; expect(back).toMatch(/None of it, or .*(?:soups|bread one).*[?]$/iu); takes = undefined
    await say('Yes.'); expect(went()).toEqual([]); await say('The second.'); expect(went()).toEqual([]); takes = 0; await say('Yes.'); expect(went()).toHaveLength(1); expect(went()[0]).toMatch(/soups|bread one/u)
  })
  it('and "None of it." to that sends nothing, and leaves nothing for a yes', async () => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_(); await say('Yes.')
    takes = 1; sure = 0.6; model = undefined; expect(await say('The soups should stay.')).toMatch(/^None/u); sure = 0.99; takes = undefined; await say('None of it.'); await say('Yes.'); expect(went()).toEqual([])
  })
  it.each(['The prices should stay out.', 'The prices stay out of it.'])('"%s", to what goes online, where the model takes it for the yes: it is read back with that', async (words) => {
    await reads(asks(shop, 'Put the summer page online?', ['Put it online', 'Not yet'], { yes: 0, no: 1 })); isWeighty = true; takes = undefined
    model = acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 0, words: turn.heard, clear: true }) })
    await say(words); expect(went()).toEqual([]); takes = 0; sure = 0.99; model = undefined; await say('Yes.'); expect(went().filter((one) => !/prices/u.test(one))).toEqual([])
  })
  it.each(['Keep them.', 'Oh, keep them then.', 'Actually, keep them.', 'I want to keep them all.', 'Giữ lại đi.', 'Thôi, giữ lại hết.', 'They should stay.', 'Should the soups stay?', 'Docs, keep the soups.'])('and behind it "%s" keeps all, or is no limit: nothing of it is put into the order, and nothing is deleted', async (words) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say('Yes.'); takes = 1; model = acts(async () => {}); const back = await say(words); expect(back).not.toMatch(/Should I ask Shop to delete[^?]*, [^?]*(?:keep|stay|giữ)/iu); expect(went().filter((one) => /^Shop: delete/iu.test(one))).toEqual([])
  })
  it.each(['Yes, I want to keep it simple.', 'Yes, they only take up space.', 'Yes, we need to keep an eye on the space.', "Yes, I'd like to keep them off the page.", 'Yes, you should leave now.', "Yes, we don't need to keep the soups.", 'Yes, nobody wants to keep the soups.', 'Ừ, muốn giữ nó gọn thôi.'])('and a reason is no such part: "%s" sends it, and is not asked once more', async (words) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.99; model_()
    await say('Yes.'); expect(went()).toEqual([]); await say(words); expect(went()).toEqual(['Shop: Delete them'])
  })
  it.each(['No, I want to keep them.', 'I want to keep the dishes.', 'Keep them.', 'No, we need to keep the old dishes.'])('and all of it kept is their no: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the old dishes from the menu?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 1; sure = 0.99; model_()
    await say(words); expect(went().filter((one) => /delete/i.test(one))).toEqual([]); model = undefined; takes = undefined; await say('Yes.'); expect(went().filter((one) => /: delete/i.test(one))).toEqual([])
  })
  // The reader had it for no answer, so the model asked in its own words, and the yes to that was asked about once more (2027-01-01).
  it.each(['nobody', 'else'].flatMap((how) => [...EN.flatMap((more) => [`${more}.`, `Yes, ${more}.`]), ...VI.map((more) => `Ừ, ${more}.`)].map((words) => [words, how] as const)))('"%s", read as %s, where the model only talks: one question of code\'s, and one yes sends it', async (words, how) => {
    const isVi = words.startsWith('Ừ'); await reads(asks(shop, isVi ? 'Xóa các món cũ trong thực đơn nhé?' : 'Delete the old dishes from the menu?', isVi ? ['Xóa đi', 'Giữ lại'] : ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = undefined; ways = how === 'else' ? { own: 0.01, else: 0.97 } : undefined
    model = undefined; reply = 'So keep them, or delete them but not those?'; const part = words.replace(/[.]$/u, '').split(' ').slice(-2).join(' ')
    const back = await say(words); expect(went()).toEqual([]); expect(back).toContain(part); expect(back).not.toContain(reply)
    ways = undefined; const then = await say(isVi ? 'Ừ.' : 'Yes.'); expect(went()).toHaveLength(1); expect(went()[0]).toContain(part); expect(then).not.toMatch(/[?]/u)
  })
  it.each([['Which picture goes on top?', ['The harbor', 'The garden'], 'I want to keep the receipts.', 'All right'], ['Delete the old dishes from the menu?', ['Delete them', 'Keep them'], 'What should we keep?', "I'd delete them"]] as const)('to "%s" (%s), "%s" is no such answer: "%s"', async (question, options, words, says) => {
    await reads(asks(shop, question, [...options], options[0] === 'Delete them' ? { yes: 0, no: 1 } : { yes: undefined, no: undefined })); isWeighty = true; takes = undefined; ways = { own: 0.01, else: 0.97 }; model = undefined; reply = 'All right.'
    expect(await say(words)).toContain(says); expect(went()).toEqual([])
  })
  it.each([['No map, please.', 'no map'], ['No map.', 'no map'], ['No prices, please.', 'no prices'], ['No, a map.', 'a map']])('"%s" is read back with its no', async (words, all) => {
    await reads(asks(shop, 'What goes on the last page?', ['A map', 'A photo'], { yes: undefined, no: undefined })); isWeighty = true; takes = undefined; ways = { own: 0.97 }; model = acts(async () => {})
    expect((await say(words)).toLowerCase()).toContain(all); expect(went()).toEqual([])
  })
})

it.each([
  ['Ten', 'Fine, ten. But let people ask for more.', 'Ten, sent to Cards, with “let people ask for more”.'],
  ['Ten', 'Ten is fine, but only on Fridays.', 'Ten, sent to Cards, with “only on Fridays”.'],
  ['Oat cookies', 'The oat cookies. Put them in the small boxes.', 'Oat cookies, sent to Cards, with “Put them in the small boxes”.'],
  ['Ten', `Ten, but ${Array.from({ length: 14 }, (_, i) => `box${i}`).join(' ')}.`, 'Ten, sent to Cards, with all that you said behind it.'],
  ['Ten', 'The second one, but only on Fridays.', 'Ten, sent to Cards, with “only on Fridays”.'],
  ['Ten', 'Cards. Go with the second option.', 'Ten, sent to Cards.'], ['Ten', 'Cards, the first one.', 'Ten, sent to Cards.'],
  ['Ten', 'Cards, the second one. The daily one.', 'Ten, sent to Cards.'], ['Ten', 'Ten. But not on the day of the fair.', 'Ten, sent to Cards, with “not on the day of the fair”.'],
  ['Ten', 'Fine, ten.', 'Ten, sent to Cards.'], ['Ten', 'Okay, make it ten then, please.', 'Ten, sent to Cards.'], ['Ten', 'Ten. How many are left?', 'Ten, sent to Cards.'],
])('what stands behind an answer went with it, and is told: "%s", "%s"', (went, said, told) => {
  expect(besideSaid(`${went}, sent to Cards.`, `${went}\n\nThat is my answer to "How many for the daily fair?" What I said aloud to Chief: "${said}"`, went, 'en', true)).toBe(told)
})
it('behind an order of theirs the small talk is not', () => {
  expect(besideSaid('Told Cards: pack ten boxes.', 'Pack ten boxes.\n\nWhat I said aloud to Chief: "Let Cards pack ten boxes. Right, off to lunch."', 'Pack ten boxes.', 'en')).toBe('Told Cards: pack ten boxes.')
})
it('so it is in Vietnamese', () => {
  expect(besideSaid('Mười hộp, gửi cho Cards rồi.', 'Mười hộp\n\nThat is my answer to "Bao nhiêu hộp?" What I said aloud to Chief: "Mười hộp. Nhưng cho khách xin thêm."', 'Mười hộp', 'vi', true)).toBe('Mười hộp, gửi cho Cards rồi, kèm “cho khách xin thêm”.')
})

/** "Tell Shop to pay five dollars for the cloth pouch sample." had become "Cloth pouch at five, to Shop?": the paying and the sample were lost, and after the yes it was asked a second time (2027-01-01). */
describe('an order to the one that asks, that does more than choose', () => {
  const ASKS = (): Promise<string> => reads(asks(shop, 'Kite kit packaging: cloth pouch at five, or wooden case at nine?', ['Cloth pouch at five', 'Wooden case at nine'], {}))
  it.each(['Tell Shop to pay five dollars for the cloth pouch sample.', 'Ask Shop to buy the cloth pouch sample for five dollars.', 'Tell Shop to order twenty cloth pouches at five.'].flatMap((words) => [['half the option', 0.5], ['mostly the option', 0.62], ['mostly the option', 0.7], ['the option', 0.8], ['the option', 0.95], ['no answer', undefined], ['own', -1]].flatMap(([how, at]) => [[true, true], [false, true], ...(typeof at === 'number' && at > 0 && !words.includes('twenty') ? [[true, false], [false, false]] : [])].map(([tells, judged]) => [words, how, at, tells, judged] as const))))('"%s", read as %s (%s), the model tells it: %s, judged to be final: %s: read back once in their words, and it goes', async (words, _, at, tells, judged) => {
    await ASKS(); isWeighty = judged; const order = words.replace(/^(?:Tell|Ask) Shop to /u, '').replace(/[.]$/u, '')
    takes = typeof at === 'number' && at >= 0 ? 0 : undefined; sure = typeof at === 'number' ? at : 0.4; ways = at === -1 ? { own: 0.95 } : undefined
    model = tells ? acts(async (turn) => { await delivery.tell(turn, { agents: ['Shop'], message: `${order[0]!.toUpperCase()}${order.slice(1)}.`, words: turn.heard }) }) : undefined
    const back = await say(words); expect(went()).toEqual([]); expect(back.toLowerCase()).toContain(order); expect(back).toMatch(/[?]$/u)
    model = undefined; takes = undefined; ways = undefined; await say('Yes.'); expect(went()).toHaveLength(1); expect(went()[0]!.toLowerCase()).toContain(order)
  })
  it.each(['Tell shop to pay five dollars for the cloth pouch sample.', 'Have Shop pay five dollars for the cloth pouch sample.', 'Shop, pay five dollars for the cloth pouch sample.'].flatMap((words) => [[words, 'Yes.'], [words, 'Yes, Shop.']]))('"%s", however it is put to it, and "%s": once, and it goes', async (words, yes) => {
    await ASKS(); isWeighty = true; takes = 0; sure = 0.62
    const back = await say(words); expect([back.toLowerCase().includes('pay five dollars for the cloth pouch sample?'), went()]).toEqual([true, []])
    takes = undefined; await say(yes); expect(went().map((one) => one.toLowerCase())).toEqual([expect.stringContaining('pay five dollars for the cloth pouch sample')])
  })
  it.each(['Tell Shop to draw the cloth pouch at five angles.', 'Ask Shop to photograph the cloth pouch.', 'Have Shop paint the wooden case red.'].flatMap((words) => [0.62, 0.95].map((at) => [words, at] as const)))('"%s", taken for an option (%s), is an order all the same, and goes as they said it', async (words, at) => {
    await ASKS(); takes = words.includes('wooden') ? 1 : 0; sure = at; const order = words.replace(/^(?:Tell|Ask|Have) Shop (?:to )?/u, '').replace(/[.]$/u, '')
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Shop'], message: `${order[0]!.toUpperCase()}${order.slice(1)}.`, words: turn.heard }) })
    await say(words); expect(went().map((one) => one.toLowerCase())).toEqual([expect.stringMatching(new RegExp(`^(?:\\w+: )?${order}[.]?$`, 'i'))])
  })
  it.each([['Tell Shop to make them cloth.', 0], ['Tell Shop to make it the wooden case.', 1], ['Have Shop draw them wooden, at nine.', 1]] as const)('"%s" has "them" for what is asked about: that is the answer', async (words, at) => {
    const id = await ASKS().then(() => decisions.open()[0]!.id); takes = at; sure = 0.95
    await say(words); expect([decisions.get(id)!.how, went().length]).toEqual(['said', 1])
  })
  it.each(['Tell Shop to photograph them.', 'Tell Shop to make them glow in the dark.'])('and "%s" has more: that is an order', async (words) => {
    const id = await ASKS().then(() => decisions.open()[0]!.id); takes = 0; sure = 0.95
    await say(words); expect(decisions.get(id)!.how).toBeUndefined()
  })
  it.each(['Tell Shop to use the cloth pouch.', 'Tell Shop to take the wooden case.'])('"%s" is the choice, as ever', async (words) => {
    await ASKS(); takes = words.includes('cloth') ? 0 : 1; sure = 0.95; await say(words); expect(went()).toHaveLength(1)
  })
})

/** "Con bé còn cần thư mục biển." "Vậy giữ lại thư mục biển, còn mấy thư mục kia thì xóa nhé?" "Ừ." had read back "delete the nine folders?", without it, and the yes to that deleted them all (2027-01-01). What they said of a part stands with the question until it is settled. */
describe('a part that stays, said as the first answer, where the model asks it back in its own words', () => {
  const FOLDERS = ['Delete the 9 old photo folders?', ['Delete them', 'Keep them']] as const, SUMMARY = ['Send the summary to the tenants?', ['Send it', 'Hold it']] as const, PAGE = ['Put the summer page online?', ['Put it online', 'Not yet']] as const, XOA = ['Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại']] as const
  const TALKS = [
    [FOLDERS, 'The girl still needs the beach folder.', 'So keep the beach folder, and delete the other eight?', 'beach'], [XOA, 'Con bé còn cần thư mục biển.', 'Vậy giữ lại thư mục biển, còn mấy thư mục kia thì xóa nhé?', 'biển'],
    [FOLDERS, 'The wedding one is for Nora.', 'Then the wedding folder is for Nora, and the rest gets deleted?', 'wedding'], [PAGE, 'The prices should stay out.', 'Should the page go online with the prices left out?', 'prices'],
    [PAGE, "The phone number shouldn't be on it.", 'Online, but without the phone number?', 'phone number'], [FOLDERS, 'The girl still needs the beach folder.', 'The beach folder matters to her, does it?', 'beach'], [PAGE, 'The prices should stay out.', 'Are the prices still a draft?', 'prices'],
    [PAGE, "The phone number shouldn't be on it.", "That's not an answer to the question, so I'll hold it — should the summer page go online without the phone number?", 'phone number'],
    [FOLDERS, 'The girl still needs the beach folder.', 'Then the beach folder stays, and the other eight go?', 'beach'], [SUMMARY, 'The prices should stay out.', 'Should the summary go out to the tenants with the prices left out?', 'prices'],
    [FOLDERS, 'The girl still needs the beach folder.', 'Should the beach folder go to her, then?', 'beach'],
  ] as const
  const start = async ([q, options]: readonly [string, readonly string[]], words: string, wrote: string): Promise<void> => {
    await reads(asks(shop, q, [...options], { yes: 0, no: 1 })); takes = undefined; ways = { own: 0.01, else: 0.97 }; model = undefined; reply = wrote; expect(await say(words)).toContain(wrote.slice(0, 12)); expect(went()).toEqual([])
  }
  it.each(TALKS.flatMap(([q, words, wrote, part]) => [true].flatMap((judged) => ['yes', 'nobody', 'else'].map((how) => [words, wrote, how, judged, q, part] as const))))('"%s" "%s" and a yes, read as %s, judged to be final: %s: nothing of it is asked or sent without that', async (words, wrote, how, judged, q, part) => {
    await start(q, words, wrote); isWeighty = judged; const yes = q === XOA ? 'Ừ.' : 'Yes.'
    takes = how === 'yes' ? 0 : undefined; sure = 0.95; ways = how === 'else' ? { own: 0.01, else: 0.97 } : undefined; reply = 'I see.'
    const back = await say(yes); takes = 0; ways = undefined; expect(went()).toEqual([]); expect([back.trim().endsWith('?'), back.toLowerCase().includes(part)]).toEqual([true, true])
    await say(yes); expect(went()).toHaveLength(1); expect(went()[0]!.toLowerCase()).toContain(part)
    await say(yes); expect(went().filter((one) => !one.toLowerCase().includes(part))).toEqual([])
  })
  it.each([
    ['The beach folder can go.', 'So delete just the beach folder and keep the others?'], ['I am done with the beach folder.', 'So delete the beach folder and leave the other eight?'], ["I don't need the beach folder any more.", 'Then the beach folder goes?'],
  ].flatMap(([words, wrote]) => ['yes', 'nobody', 'else'].map((how) => [words!, wrote!, how] as const)))('"%s" is what goes, and no part that stays: "%s" and a yes, read as %s', async (words, wrote, how) => {
    await start(FOLDERS, words, wrote); isWeighty = true; takes = how === 'yes' ? 0 : undefined; sure = 0.95; ways = how === 'else' ? { own: 0.01, else: 0.97 } : undefined; reply = 'I see.'
    const back = await say('Yes.'); expect([went(), back]).toEqual([[], expect.stringMatching(/only the beach folder[?]$/u)])
    takes = 0; ways = undefined; await say('Yes.'); expect(went()).toEqual([expect.stringMatching(/only the beach folder/u)])
  })
  // Chief's next sentence had no word of the beach: both yeses went by, and all nine were deleted.
  it.each(["That's not quite an answer to the nine folders — delete them, or leave them?", 'What should I tell Shop?', 'So, delete all nine?'].flatMap((wrote) => [0, undefined].map((how) => [wrote, how] as const)))('what goes stands also where "%s" says nothing of it (the yes read as %s)', async (wrote, how) => {
    await start(FOLDERS, 'I am done with the beach folder.', wrote); isWeighty = true; takes = how; sure = 0.95; ways = how === undefined ? { own: 0.01, else: 0.97 } : undefined; reply = 'I see.'
    await say('Yes.'); expect(went()).toEqual([]); takes = 0; ways = undefined; await say('Yes.'); await say('Yes.'); expect(went().filter((one) => !one.includes('only the beach folder'))).toEqual([])
  })
  // No rule knows it for a part, and nobody guesses what it means: it stands in what is read back, word for word.
  it.each(['Sam is still using the boat pictures.', 'The wedding ones are precious to me.', 'Ben wanted a copy of the ski trip.', "I'm done with lunch."].flatMap((words) => [['Delete them, or leave them?', 0], ['Delete them, or leave them?', undefined], ['What should I tell Shop?', 0], ['I only got part of that.', 0], ['I only got part of that. Should they go?', undefined]].map(([wrote, how]) => [words, wrote as string, how as 0 | undefined] as const)))('"%s" is in the read-back, though "%s" says nothing of it (the yes read as %s)', async (words, wrote, how) => {
    await start(FOLDERS, words, wrote); isWeighty = true; takes = how; sure = 0.95; ways = how === undefined ? { own: 0.01, else: 0.97 } : undefined; reply = 'I see.'; const own = words.replace(/[.]$/u, '').slice(1)
    // "Yes." is none to "delete them, or leave them?": they are asked which, and say it.
    let back = ''; for (let n = 0; n < 3 && !back.includes(own); n++) { back = await say(/, or keep them\?$/u.test(back) ? 'Delete them.' : 'Yes.'); expect(went()).toEqual([]); takes = 0; ways = undefined }
    expect([went(), back]).toEqual([[], expect.stringContaining(own)]); await say('Yes.'); expect(went()).toEqual([expect.stringContaining(own)])
  })
  it('what is surely of something else is none of it', async () => {
    touches = false
    await start(FOLDERS, 'I had noodles for lunch.', 'Good choice.'); isWeighty = true; takes = 0; sure = 0.95; ways = undefined; reply = 'I see.'; expect(await say('Yes.')).not.toMatch(/noodles/u)
  })
  it.each(['Let me think about it.', 'Give me a second.', "I don't know."])('"%s" is no such thing', async (words) => {
    await reads(asks(shop, FOLDERS[0], [...FOLDERS[1]], { yes: 0, no: 1 })); takes = undefined; ways = { own: 0.01, else: 0.97 }; reply = 'Delete them, or leave them?'; await say(words)
    isWeighty = true; takes = 0; sure = 0.95; ways = undefined; reply = 'I see.'; for (let n = 0; n < 2; n++) expect(await say('Yes.')).not.toMatch(/think|second|know/iu)
  })
  it('and so it is in Vietnamese', async () => {
    await start(XOA, 'Thư mục biển thì bỏ được.', 'Vậy chỉ xóa thư mục biển, còn lại giữ nhé?'); isWeighty = true; takes = 0; sure = 0.95; ways = undefined; reply = 'Được.'
    expect([await say('Ừ.'), went()]).toEqual([expect.stringMatching(/, nhưng chỉ thư mục biển, đúng không[?]$/u), []])
  })
  it.each(['Is the beach folder one of those Shop wants to delete?', 'So delete the beach folder and keep the rest?', 'Is the beach folder backed up?'].flatMap((wrote) => [0, undefined].map((how) => [wrote, how] as const)))('a yes to "%s", read as %s, sends nothing', async (wrote, how) => {
    await start(FOLDERS, 'The girl still needs the beach folder.', wrote); isWeighty = true; takes = how; sure = 0.95; ways = how === undefined ? { own: 0.01, else: 0.97 } : undefined; reply = 'I see.'; await say('Yes.'); expect(went()).toEqual([])
  })
  it.each(['Hỏi Docs có mấy trang.', 'Docs, use only the first two.', 'Ask Docs how many pages it has.'])('an order to another is no part: "%s"', async (words) => {
    await reads(asks(shop, FOLDERS[0], [...FOLDERS[1]], { yes: 0, no: 1 })); takes = undefined; ways = { own: 0.01, else: 0.97 }; reply = 'Docs is on its second of two pages.'; if (/^Nothing went to Docs yet/u.test(await say(words))) await say('Yes.'); devices.sends.length = 0
    isWeighty = true; takes = 0; sure = 0.95; ways = undefined; const back = await say('Yes.'); expect(back).not.toMatch(/trang|first two|how many/iu)
  })
  it('a small question of theirs in between takes nothing of it away', async () => {
    await start(FOLDERS, 'The girl still needs the beach folder.', 'The beach folder is hers.'); isWeighty = true; reply = 'Shop is sorting pictures.'; await say('What is Shop doing?'); takes = 0; sure = 0.95; ways = undefined
    await say('Yes.'); await say('Yes.'); await say('Yes.'); expect(went().filter((one) => !one.includes('beach'))).toEqual([])
  })
  it.each(['Actually, delete all of them.', 'No, all nine can go.'])('"%s" is the end of it', async (words) => {
    await start(FOLDERS, 'The girl still needs the beach folder.', 'So the beach folder stays?'); isWeighty = true; takes = 0; sure = 0.99; ways = undefined; reply = 'Should all nine folders go?'; await say(words); await say('Yes.'); await say('Yes.'); expect(went().filter((one) => one.includes('beach'))).toEqual([])
  })
  it('nor where the reader takes that yes for the order, or the model does', async () => {
    await start(FOLDERS, 'The girl still needs the beach folder.', 'So the beach folder stays — leave all nine for now?'); isWeighty = true; takes = 0; sure = 0.95; ways = undefined; reply = 'All right.'
    model = acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 0, words: turn.heard, clear: true }) })
    expect(await say('Yes.')).not.toMatch(/delete/iu); expect(went()).toEqual([])
  })
  it.each(['Leave all nine folders for now?', 'So nothing is deleted, as she needs the beach folder?', 'So the beach folder stays — leave all nine for now?', 'So hold the old folders, with the beach one left out?', 'Keep the old photo folders, then, with the beach one?', 'Hold off on the folders, for the beach one?'])('a yes to "%s" deletes nothing, and is not asked about deleting', async (wrote) => {
    await start(FOLDERS, 'The girl still needs the beach folder.', wrote); isWeighty = true; takes = undefined; ways = { own: 0.01, else: 0.97 }; reply = 'All right.'; expect(await say('Yes.')).not.toMatch(/delete/iu); expect(went().filter((one) => one.startsWith('Shop: Delete'))).toEqual([])
  })
})

it.each(['Who asked for that?', 'Who asked for it?', 'Who wanted this?', 'Who wants that?'])('"%s" is of who wants it done, and not of the question: what the model knows of that is heard', async (words) => {
  await reads(asks(shop, 'Delete the old banner?', ['Yes, delete it', 'No, keep it'], { yes: 0, no: 1 })); reply = '[calm] The printer did.'
  expect([await say(words), went()]).toEqual([expect.stringContaining('The printer did.'), []])
})

describe('what Chief asked last is asked for: it is said again, whatever the reader of answers makes of that', () => {
  it.each(['Bake the cake with ginger?', 'Delete the 12 old recipes?'].flatMap((question) => ['What was the question?', 'What did you just ask me?', 'What did you ask?', 'What was that?', 'Say that again?', 'Sorry, what?'].map((words) => [question, words] as const)))('"%s" "%s"', async (question, words) => {
    const id = asks(shop, question, ['Yes, do it', 'No, leave it'], { yes: 0, no: 1 })
    await reads(id); ways = { own: 0.95 }; isWeighty = question.startsWith('Delete'); reply = '[calm] Hm.'
    expect([await say(words), went(), decisions.get(id)!.how]).toEqual([expect.stringContaining(question), [], undefined])
  })
  it('and in Vietnamese', async () => {
    const id = asks(shop, 'Xóa 12 công thức cũ nhé?', ['Có', 'Không'], { yes: 0, no: 1 })
    await reads(id); ways = { own: 0.95 }; isWeighty = true
    expect([await say('Nói lại đi?'), went()]).toEqual([expect.stringContaining('Xóa 12 công thức cũ'), []])
  })
})

/** An order to one agent, with a limit in it, while another waits for an answer: "keep it small" had been taken for what is to stay of the folders, and two yeses deleted them (2027-01-01). */
describe('an order to another is no answer to what one of them asks', () => {
  const ORDERS: Array<[string, string]> = [
    ['Ask Garden to draw the map, but keep it small.', 'Draw the map, but keep it small.'], ['Ask Garden to draw the map, but leave the lake out.', 'Draw the map, but leave the lake out.'], ['Can you ask Garden to draw the map, but keep the old colors?', 'Draw the map, but keep the old colors.'],
    ['Tell Garden the red chairs should stay.', 'The red chairs should stay.'], ['Could you have Garden print the map, but keep the margins?', 'Print the map, but keep the margins.'], ['Garden should draw the map, but keep it small.', 'Draw the map, but keep it small.'], ['Oh, and get Garden to keep the lights on.', 'Keep the lights on.'],
    ['Bảo Garden vẽ bản đồ, nhưng giữ cái hồ.', 'Vẽ bản đồ, nhưng giữ cái hồ.'], ['Nhờ Garden in bản đồ, giữ nguyên màu nhé.', 'In bản đồ, giữ nguyên màu.'],
  ]
  it.each(ORDERS.flatMap(([heard, message]) => ([undefined, { own: 0.01, else: 0.97 }] as const).map((read) => [heard, read, message] as const)))('"%s", read as %j', async (heard, read, message) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 }))
    ways = read; model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Garden'], message, words: turn.heard }) })
    await say(heard)
    expect(went()).toEqual([expect.stringMatching(/^Garden: /)])
    model = undefined; ways = undefined; takes = 0; sure = 0.95; isWeighty = true
    for (const _ of [1, 2]) if (!devices.clips.at(-1)?.text.includes('?') || !/folders/.test(devices.clips.at(-1)!.text)) break; else await say('Yes.')
    expect(went().filter((one) => one.startsWith('Shop') && /map|chairs|lights|margins|bản đồ/.test(one))).toEqual([])
  })
  it('and what is to stay of it is its answer still', async () => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 }))
    isWeighty = true; ways = { own: 0.01, else: 0.97 }
    expect([await say('Tell Shop the beach folder should stay.'), went().filter((one) => !/beach/.test(one))]).toEqual([expect.stringMatching(/beach/), []])
  })
})

/** "Ask Lamp to draw the map, but keep it small.", with "Delete the 9 old photo folders?" of Otter's open: "but keep" was taken for a part that stays, Lamp heard nothing, and two yeses deleted Otter's (2027-01-01). */
describe('an order to another agent is no answer to what one waits for, whatever limit is in it', () => {
  const ORDERS = [
    ['draw the map, but keep it small', true], ['draw the map, but not the lake', true], ['delete the drafts, but keep the map', false], ['delete the drafts and keep the map', false], ['keep the map', true], ['leave the map alone', true], ['draw only the map', true], ['draw all of them but the last one', true], ['keep the first two', true],
  ] as const
  const VI = [['vẽ bản đồ, nhưng giữ nhỏ thôi', true], ['xóa bản nháp, nhưng giữ bản đồ', false], ['giữ bản đồ lại', true], ['chỉ vẽ bản đồ thôi', true], ['vẽ hết, trừ cái cuối', true]] as const
  const ROWS = [
    ...ORDERS.flatMap(([order, goes]) => [`Ask Docs to ${order}.`, `Tell Docs to ${order}.`, `Docs should ${order}.`, `Docs, ${order}.`, `Have Docs ${order}.`, `Please ask Docs to ${order}.`].map((words) => [words, order, goes, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them']] as const)),
    ...VI.flatMap(([order, goes]) => [`Bảo Docs ${order}.`, `Nhờ Docs ${order}.`, `Docs ơi, ${order}.`, `Nói Docs ${order} nhé.`].map((words) => [words, order, goes, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại']] as const)),
  ]
  const READS = [[undefined, undefined], [0, undefined], [undefined, { own: 0.95 }], [undefined, { own: 0, else: 0.95 }]] as const
  it.each(ROWS.flatMap((row) => READS.map(([option, way]) => [...row, option, way] as const)))('"%s"', async (words, order, goes, question, options, option, way) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = !goes; takes = option; ways = way && { ...way }; sure = 0.9
    const message = `${order[0]!.toUpperCase()}${order.slice(1)}.`
    model = acts(async (turn) => { if ((turn.whole ?? turn.heard).startsWith(words.slice(0, 12))) await delivery.tell(turn, { agents: ['Docs'], message, words: turn.heard }) })
    const heard = [await say(words)]; isWeighty = true; takes = undefined; ways = undefined
    if (goes) { expect([heard, went()]).toEqual([heard, [`Docs: ${message}`]]); return }
    for (let i = 0; i < 2 && !went().length; i++) { expect([i, heard.at(-1)]).toEqual([i, expect.stringContaining('Docs')]); heard.push(await say(question.startsWith('Xóa') ? 'Ừ.' : 'Yes.')) }
    expect([heard, went()]).toEqual([heard, [expect.stringMatching(/^Docs: /)]])
  })
  it.each(['Ask Docs to draw the map, but keep it small.', 'Docs, draw the map, but keep it small.', 'Docs should draw the map, but keep it small.', 'Bảo Docs vẽ bản đồ, nhưng giữ nhỏ thôi.', 'Docs ơi, giữ bản đồ lại.'].flatMap((words) => READS.map(([option, way]) => [words, option, way] as const)))('nor where that one, or a third, waits for an answer too: "%s"', async (words, option, way) => {
    asks(reader.agents().find(({ name }) => name === 'Docs')!, 'Delete the 4 old maps?', ['Delete them', 'Keep them'], { yes: 0, no: 1 }); asks(reader.agents().find(({ name }) => name === 'Garden')!, 'Publish the plan?', ['Yes', 'No'], { yes: 0, no: 1 })
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); takes = option; ways = way && { ...way }; sure = 0.9
    model = acts(async (turn) => { if ((turn.whole ?? turn.heard).startsWith(words.slice(0, 12))) await delivery.tell(turn, { agents: ['Docs'], message: 'Draw the map, but keep it small.', words: turn.heard }) })
    const heard = [await say(words)]; takes = undefined; ways = undefined; isWeighty = true
    for (let i = 0; i < 2; i++) { expect([heard, went().filter((one) => !one.startsWith('Docs: '))]).toEqual([heard, []]); if (went().length || heard.at(-1)!.includes('Should I ask Shop')) break; heard.push(await say('Yes.')) }
    expect([heard, went().length]).toEqual([heard, 1])
  })
  const WAYS = ['Let Docs draw the map', 'Have Docs draw the map', 'Get Docs to draw the map', 'I want Docs to draw the map', 'I need Docs to draw the map', "I'd like Docs to draw the map", 'Docs can draw the map', 'Docs needs to draw the map', 'Docs should draw the map', 'And Docs draws the map', 'Docs, draw the map', 'Docs. Draw the map', 'For Docs: draw the map', 'Oh, and Docs, draw the map', 'Wait, Docs should draw the map'], CACH = ['Để Docs vẽ bản đồ', 'Docs ơi, vẽ bản đồ', 'Docs vẽ bản đồ nhé', 'Nói Docs vẽ bản đồ', 'Này Docs, vẽ bản đồ', 'Anh muốn Docs vẽ bản đồ']
  const PUT = [...WAYS.flatMap((way) => [`${way}.`, `${way}, but keep the old colors.`].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const)), ...CACH.flatMap((way) => [`${way}.`, `${way}, nhưng giữ màu cũ.`].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const))]
  it.each(PUT.flatMap((row) => READS.flatMap(([option, way]) => [true, false].map((tells) => [...row, tells, option, way] as const))))('however it is put: "%s" %s %s %s, the model tells it: %s', async (words, question, options, yes, tells, option, way) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; takes = option; ways = way && { ...way }; sure = 0.9
    if (tells) model = acts(async (turn) => { if ((turn.whole ?? turn.heard).startsWith(words.slice(0, 12))) await delivery.tell(turn, { agents: ['Docs'], message: 'Draw the map.', words: turn.heard }) })
    // Told, or asked about; and then only the yes to the question of its own is Shop's, with no word of that order.
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95; isWeighty = true
    // "Docs can draw the map." may be a remark: they are asked first.
    if (!tells || words.startsWith('Docs can')) { expect([went(), heard]).toEqual([[], [expect.stringContaining('Docs')]]); isWeighty = false; heard.push(await say(yes)); isWeighty = true }
    expect([heard, went()]).toEqual([heard, [expect.stringMatching(/^Docs: /)]])
    for (let i = 0; i < 3 && went().length < 2; i++) heard.push(await say(yes))
    expect([heard, went().slice(1)]).toEqual([heard, went().length < 2 ? [] : [`Shop: ${options[0]}`]])
  })
  it.each([
    ...['Docs still needs the boat folder.', 'Docs must not lose the boat folder.', 'Docs should have a copy first.', 'Docs should keep the boat folder.', 'Keep the ones Docs made.', 'Go ahead, but Docs should have a copy first.', 'Delete them, but Docs should have a copy first.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const),
    ...['Docs còn cần thư mục thuyền.', 'Docs phải có bản sao trước.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const),
  ].flatMap((row) => READS.map(([option, way]) => [...row, option, way] as const)))('but what that one is to have of it is a limit, and stands in what is read back: "%s"', async (words, question, options, yes, option, way) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = option; ways = way && { ...way }; sure = 0.9
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say(yes))
    const limit = words.replace(/^(?:Go ahead|Delete them), but /, '').slice(5, -1)
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(limit)]]); expect(heard.slice(0, -1).join(' ')).toContain(limit)
  })
  it.each([...['No. I want Docs to draw the map.', 'No, I want Docs to draw the map.', 'No, I need Docs to sort the photos.', 'No. I would like Docs to draw the map.', 'Keep them. I need Docs to fix the title.', 'Leave them. I want Docs to sort the photos.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them']] as const), ...['Không. Anh muốn Docs vẽ bản đồ.', 'Để lại. Anh cần Docs sửa tiêu đề.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại']] as const)]
    .flatMap((row) => [...READS, [1, undefined] as const].flatMap(([option, way]) => [true, false].map((tells) => [...row, option, way, tells] as const))))('nor what they want of that one behind a no: "%s"', async (words, question, options, option, way, tells) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = option; ways = way && { ...way }; sure = 0.9
    if (tells) model = acts(async (turn) => { if ((turn.whole ?? turn.heard).startsWith(words.slice(0, 12))) await delivery.tell(turn, { agents: ['Docs'], message: 'Do that.', words: turn.heard }) })
    const heard = [await say(words)]; takes = undefined; ways = undefined
    for (let i = 0; i < 2; i++) heard.push(await say(question.startsWith('Xóa') ? 'Ừ.' : 'Yes.'))
    expect([heard, went().filter((one) => /^Shop: .*(?:Docs|map|title|photos|bản đồ|tiêu đề)/u.test(one))]).toEqual([heard, []])
  })
  const FIRST = ['Ask Docs first.', 'Wait for Docs.', 'Let Docs look at them first.', 'Docs needs to see them first.', 'Not before Docs has a copy.', 'Delete them after Docs has a copy.', 'When Docs is done with them.', 'Docs should decide.', 'Go ahead, but ask Docs first.', 'Sure, but Docs should have a copy first.', 'Yes, but Docs should keep the boat folder.', 'Delete them, but tell Docs to take a copy first.', 'What Docs made should stay.', 'Give Docs the boat folder first.'], TRUOC = ['Hỏi Docs trước đã.', 'Để Docs xem trước đã.', 'Chờ Docs xem đã.', 'Ừ, nhưng Docs phải có bản sao trước.']
  it.each([...FIRST.map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const), ...TRUOC.map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const)].flatMap((row) => READS.map(([option, way]) => [...row, option, way] as const)))('and so is what has to be before it: "%s" goes with no yes unheard', async (words, question, options, yes, option, way) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = option; ways = way && { ...way }; sure = 0.9
    const heard = [await say(words)]; expect([heard, went()]).toEqual([heard, []]); takes = 0; ways = undefined; sure = 0.95
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say(yes))
    // Whoever says yes to it had it in what they heard last.
    expect([heard.at(-2), went()]).toEqual([expect.stringContaining('Docs'), [expect.stringMatching(/^Shop: .*Docs|^Docs: /)]])
  })
  it('once that one was asked, the yes is to all of it', async () => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 }))
    model = acts(async (turn) => { if (turn.heard.startsWith('Ask Docs')) await delivery.ask(turn, { agents: [reader.agents().find(({ name }) => name === 'Docs')!.id], words: 'Can the 9 old photo folders go?' }) })
    await say('Ask Docs first.'); expect(went()).toEqual([expect.stringMatching(/^Docs: /)]); isWeighty = true; takes = 0; sure = 0.95
    const heard = []; for (let i = 0; i < 3 && went().length < 2; i++) heard.push(await say('Yes.'))
    expect([heard, went().slice(1)]).toEqual([heard, ['Shop: Delete them']])
  })
  it.each(['Docs, but keep it small.', 'Docs should draw it, but keep it small.'])('where the question itself has that name it may be the answer: "%s"', async (words) => {
    await reads(asks(shop, 'Who should draw the map, Docs or Garden?', ['Docs draws it', 'Garden draws it'], { yes: undefined, no: undefined })); takes = 0; sure = 0.95
    await say(words); expect(went()).toEqual([expect.stringMatching(/^Shop: /)])
  })
})

/** "The dog needs a walk.", beside "Delete the 9 old photo folders?": "and say: the dog needs a walk?" was read back, and two yeses sent it to the agent (2027-01-01). Only what a rule knows for a part or a limit goes along. */
describe('what they say of their own day beside a question goes to no agent', () => {
  const WANTED = ['Ben needs breakfast at the lake.', 'Anna wants dinner at Rome.', 'I need Rome to show Anna.', 'Ben needs Christmas.', 'Ben needs Christmas for his school book.', 'Anna wants Paris.', 'Anna still wants Rome.', 'We use Paris for the invitations.', 'Mom wants Paris and Rome.', 'Ben wants summer.', 'My boss needs proof of the damage.', 'The insurance needs evidence from May.', 'Sam wants stuff from the beach.', 'Ben needs more time with them.', 'I need ten.', 'I need time to sort them first.', 'My sister needs hers.', 'I need Rome for the calendar.', 'We need them for the calendar.', 'I need to print a few first.', 'Anna wants to print the wedding first.', 'Anna wants to see them first.', 'I need to show Anna the boat.']
  const CAN = ['Anh cần ảnh sinh nhật con.', 'Mẹ cần xem lại mấy tấm.', 'Anh cần in mấy tấm trước.', 'Mẹ muốn in ảnh cưới.', 'Chị Na cần Tết năm ngoái.', 'Con bé cần Đà Lạt để làm bài.', 'Em cần lưu lại ảnh cưới đã.']
  const DAY = ["I'll stay at the beach house tonight.", 'The dog needs a walk.', "I'm done with lunch.", 'My sister comes on Sunday.', 'It is so hot in here.', 'Thanks for the help yesterday.', 'I have to see the dentist at four.', "I can't find my glasses.", 'My knee still hurts.', 'The kids want ice cream.', 'I need a coffee.', 'We need milk.', 'My brother still has the keys.', 'My father needs an operation.', 'My son needs new shoes.', 'The car needs gas.', 'My brother needs money again.', 'I want to go home.', 'Leave the door open, Ben.']
  const NGAY = ['Chị tôi chủ nhật mới về.', 'Trời nóng quá.', 'Tôi ăn trưa xong rồi.', 'Con chó cần đi dạo.', 'Bé Na cần uống sữa.', 'Anh phải đi nha sĩ lúc bốn giờ.']
  const READS = [[undefined, undefined], [undefined, { own: 0, else: 0 }], [undefined, { own: 0, else: 0.95 }]] as const, SAYS = ['Good luck there.', 'Good luck there. So, delete all nine?', 'So, delete all nine?', ''] as const
  it.each([...DAY.map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const), ...NGAY.map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const)].flatMap((row) => READS.flatMap(([, way]) => SAYS.map((answer) => [...row, way, answer] as const))))('"%s"', async (words, question, options, yes, way, answer) => {
    touches = false
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = undefined; ways = way && { ...way }; reply = answer
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95; reply = 'I see.'
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say(yes))
    expect([heard, went()]).toEqual([heard, [`Shop: ${options[0]}`]])
  })
  it.each(['The girl still needs the beach folder.', 'Dana wants two of them.', 'Sam uses the blue one.', 'Dad needs the soups.', 'Ben wants a copy of the photos.', 'Everybody uses the last one.', "Grandma needs Dana's.", 'Ben still needs May.', 'Ben uses some of them.', 'Mom wants a few.', 'We need at least two.', 'Sam needs boat pictures for the club.', 'Nora wants a copy first.', 'Dad needs what Sam took.', 'Dad wants the car pictures.', ...WANTED])('but what somebody needs of it does: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = { own: 0, else: 0.95 }
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(words.slice(1, -1))]])
  })
  it.each([...WANTED, 'My wife wants the beach ones.', 'The kids need the beach folder.', 'Not the ski trip.', 'Just not the beach ones.'].flatMap((words) => [undefined, { own: 0, else: 0 }].flatMap((way) => ['', 'So, delete all nine?'].map((answer) => [words, answer, way] as const))))('nor where neither the reader nor the model makes anything of "%s", and it says "%s"', async (words, answer, way) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = way && { ...way }; reply = answer
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95; reply = 'I see.'
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(words.slice(1, -1))]])
  })
  it.each(['Not now.', 'Not the right time.', 'Not really.'])('"%s" is no part of it', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = await say(words); expect([went(), heard]).toEqual([[], expect.not.stringContaining('and say')])
  })
  it.each(CAN.flatMap((words) => [undefined, { own: 0, else: 0 }, { own: 0, else: 0.95 }].map((way) => [words, way] as const)))('nor does "%s" get lost', async (words, way) => {
    await reads(asks(shop, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], { yes: 0, no: 1 })); isWeighty = true; ways = way && { ...way }
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Ừ.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(words.slice(1, -1))]])
  })
  const MEANT = [['I need two of those for the calendar.', 'Then keep those two and delete the rest?'], ['Ben needs Christmas.', 'So keep those, and delete the others?'], ['My wife wants the beach ones.', 'Keep the beach ones and delete the rest?'], ['We need at least two.', 'Delete all but two?']] as const
  it.each(MEANT.flatMap(([words, says]) => [[0, undefined], [undefined, { own: 0.95 }], [undefined, { own: 0, else: 0.95 }], [undefined, undefined]].flatMap(([option, way]) => ['none', 'picks', 'says', 'tells'].map((does) => [words, says, option, way, does] as [string, string, number | undefined, { own: number } | undefined, string]))))('a yes to what the model made of it settles the part alone: "%s" "%s" %s %j %s', async (words, says, option, way, does) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = { own: 0, else: 0.95 }; reply = says
    const heard = [await say(words)]; reply = 'I see.'; takes = option; ways = way && { ...way }; sure = 0.95
    if (does !== 'none') model = acts(async (turn) => { const d = decisions.open()[0]; if (!d) return; await (does === 'tells' ? delivery.tell(turn, { agents: ['Shop'], message: 'Yes.', words: turn.heard }) : delivery.decide(turn, { decision: d.id, ...(does === 'picks' && { option: 0 }), words: turn.heard })) })
    heard.push(await say('Yes.'))
    // Where Chief named it in its own sentence, the yes is to that, and it stands there so.
    expect([heard, went()]).toEqual([[heard[0], expect.stringMatching(new RegExp(`delete.*${says.startsWith('Keep the beach ones') ? 'but keep the beach ones' : words.slice(1, -1)}`, 'u'))], []])
  })
  const NOT = ["Don't delete Christmas.", 'Not Christmas.', 'Just not Paris.', "Don't touch Rome.", 'Never delete the wedding.', "Please don't delete Paris.", 'Đừng xóa Tết.', 'Không xóa Tết nhé.']
  it.each(['I need a coffee.', 'The dog needs a walk.', 'We need milk.', 'My son needs new shoes.', 'Con chó cần đi dạo.'])('and where nobody can be asked about it, this much is known: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = { own: 0, else: 0.95 }; reply = 'Good luck there.'
    const heard = [await say(words)]; ways = undefined; takes = 0; sure = 0.95; reply = 'I see.'
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, ['Shop: Delete them']])
  })
  const UNANSWERED = ['the model writes nothing', 'it is read as broken off'] as const
  const nobody = async (words: string, how: (typeof UNANSWERED)[number]): Promise<string> => {
    reply = how === 'the model writes nothing' ? '' : 'I see.'; isBroken = how === 'it is read as broken off'; ways = { own: 0, else: 0.95 }; takes = undefined
    const said = await say(words)
    reply = 'I see.'; isBroken = false; ways = undefined; takes = 0; sure = 0.95
    return said
  }
  it.each([...WANTED, ...NOT, 'Not the ski trip.', 'My wife wants the beach ones.', 'The school wants last year.'].flatMap((words) => UNANSWERED.map((how) => [words, how] as const)))('nor does what Chief gave no answer to: "%s", %s', async (words, how) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = [await nobody(words, how)]
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(words.slice(1, -1))]])
  })
  it.each([...WANTED.slice(0, 8), ...NOT, 'Not the ski trip.'].flatMap((words) => UNANSWERED.map((how) => [words, how] as const)))('nor behind the read-back: "%s", %s', async (words, how) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.95
    const heard = [await say('Yes.'), await nobody(words, how)]
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(words.slice(1, -1))]])
  })
  it.each([['Ben needs Christmas.', 'Anna wants Paris.'], ["Don't delete Christmas.", 'Not Paris.'], ['We need at least two.', "Don't touch Rome."]].flatMap(([one, two]) => UNANSWERED.flatMap((how) => [true, false].map((isBehind) => [one, two, how, isBehind] as [string, string, (typeof UNANSWERED)[number], boolean]))))('and of two parts both stand: "%s" "%s", %s, the second behind the read-back: %s', async (one, two, how, isBehind) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = [await nobody(one, how)]; if (isBehind) heard.push(await say('Yes.')); heard.push(await nobody(two, how))
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringContaining(one.slice(1, -1))]]); expect(went()[0]).toContain(two.slice(1, -1))
  })
  it.each(['No, just the ski trip. And let Docs print the map.', 'No, not the beach ones. Let Docs print the map.'].flatMap((words) => [undefined, { own: 0, else: 0.95 }].map((way) => [words, way] as const)))('and so does what stands between a no and an order to another: "%s" %j', async (words, way) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = undefined; ways = way && { ...way }
    const heard = [await say(words)], part = /(?:not|just) [^.]+/u.exec(words)![0]; ways = undefined; takes = 0; sure = 0.95
    for (let i = 0; i < 3 && !went().some((one) => one.startsWith('Shop')); i++) heard.push(await say('Yes.'))
    expect([heard, went().filter((one) => one.startsWith('Shop'))]).toEqual([heard, [expect.stringContaining(part)]])
  })
  it.each(["Don't delete anything.", "Don't delete them.", 'Do not delete any of them.', 'Đừng xóa cái nào.'])('a full no that nobody could read is that no, and no yes brings it back: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = { own: 0, else: 0 }; reply = 'So, delete all nine?'
    const heard = [await say(words)]; ways = undefined; takes = 0; sure = 0.95; reply = 'I see.'
    for (let i = 0; i < 3; i++) heard.push(await say('Yes.'))
    expect([heard, went().filter((one) => /elete them$/.test(one))]).toEqual([heard, []])
  })
  it.each(["Don't delete anything.", "Don't delete them.", 'Do not delete any of them.'])('and behind what was read back nothing is sent, at once: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.95
    expect(await say('Yes.')).toMatch(/^Should I ask Shop to delete/); takes = undefined; ways = { own: 0, else: 0 }; reply = 'So, delete all nine?'
    expect([await say(words), went()]).toEqual(['Nothing sent.', []])
  })
  it.each(['Yes, but ask Docs first.', 'Yes, but Docs should have a copy first.'])('what can be taken back is not sent without what has to be before it: "%s"', async (words) => {
    await reads(asks(shop, 'Make the buttons round?', ['Make them round', 'Leave them'], { yes: 0, no: 1 })); isWeighty = false; takes = 0; sure = 0.95
    const heard = await say(words); expect([heard, went().filter((one) => one.startsWith('Shop') && !/Docs|copy/.test(one))]).toEqual([heard, []])
  })
  it.each(['Not now.', 'Not the right time.', 'Never mind.', "Don't worry.", 'Đừng lo.', "Don't delete anything.", 'Not a chance.', 'Not a single one.', 'Đừng xóa cái nào.', 'Đừng xóa gì hết.'])('a no that names nothing stands for no part: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = [await nobody(words, 'it is read as broken off')]
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect(went().filter((one) => one.includes(words.slice(1, -1)))).toEqual([])
  })
  it.each(['I need a coffee.', 'The dog needs a walk.', 'It is so hot in here.'].flatMap((words) => UNANSWERED.map((how) => [words, how] as const)))('but their own day stays out of it then too: "%s", %s', async (words, how) => {
    touches = false
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = [await nobody(words, how)]
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, ['Shop: Delete them']])
  })
  it.each(['Ben uses some of them.', 'Nora wants a copy first.', 'We need at least two.'])('and behind the read-back it is read back once more, and never goes unheard: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.95
    const limit = words.slice(4, -1), heard = [await say('Yes.'), await say(`Yes, ${words[0]!.toLowerCase()}${words.slice(1)}`)]
    expect([heard, went()]).toEqual([[heard[0], expect.stringContaining(limit)], []])
    heard.push(await say('Yes.')); expect([heard, went()]).toEqual([heard, [expect.stringContaining(limit)]])
  })
})

/** "No, let Docs draw the map.", to "Delete the 9 old photo folders?" of Shop's: who should do it was asked, and two yeses behind that deleted all nine, with the order for Docs in it (2027-01-01). */
describe('a no and an order for another in one breath: the no is the answer, and the other gets the order', () => {
  const NOS = ['No, ', 'No. ', 'Nope, ', 'No no, ', 'No thanks, ', 'Leave them. ', 'Leave them, and ', 'Keep them, and ', 'Oh no, '], NOS_VI = ['Không, ', 'Thôi, ', 'Không. ', 'Để lại đi, và ', 'Khỏi, ', 'Giữ lại nhé, ']
  const ROWS = [
    ...NOS.flatMap((no) => ['let Docs draw the map.', 'ask Docs to draw the map.', 'Docs should draw the map.', 'Docs, draw the map.'].map((order) => [`${no}${/[.] $/.test(no) ? order[0]!.toUpperCase() + order.slice(1) : order}`, 'Draw the map.', 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const)),
    ...NOS_VI.flatMap((no) => ['để Docs vẽ bản đồ.', 'bảo Docs vẽ bản đồ đi.', 'nhờ Docs vẽ bản đồ nhé.'].map((order) => [`${no}${order}`, 'Vẽ bản đồ.', 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const)),
  ]
  const tells = (words: string, message: string): void => { model = acts(async (turn) => { if (words.toLowerCase().includes((turn.rest ?? turn.heard).toLowerCase().replace(/[.!]+$/u, '')) && turn.sent.every(({ agent }) => reader.agent(agent)?.name !== 'Docs')) await delivery.tell(turn, { agents: ['Docs'], message, words: turn.heard }) }) }
  it.each(ROWS)('"%s"', async (words, message, question, options, yes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; takes = 1; sure = 0.95
    tells(words, message)
    const heard = [await say(words)]
    expect([heard, went().sort()]).toEqual([heard, [`Docs: ${message}`, `Shop: ${options[1]}`]])
    // Nothing of it is left for a yes.
    takes = 0; isWeighty = true; model = undefined
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    expect([heard, went().filter((one) => one.startsWith('Shop'))]).toEqual([heard, [`Shop: ${options[1]}`]])
  })
  it.each(ROWS.filter((_, at) => at % 5 === 0))('and where nobody can read the no, nothing of the order is in what a yes sends: "%s"', async (words, message, question, options, yes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; ways = { own: 0, else: 0.95 }; sure = 0.9
    tells(words, message)
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95; isWeighty = true; model = undefined
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    for (const one of went().filter((sent) => sent.startsWith('Shop'))) expect([heard, options.map((option) => `Shop: ${option}`)]).toEqual([heard, expect.arrayContaining([one])])
  })
  it.each([
    ...['Not now. Docs, draw the map.', 'Not now, let Docs draw the map.', 'Not yet. Ask Docs to draw the map.', 'Later. Let Docs draw the map.', 'Maybe later, let Docs draw the map.'].map((words) => [words, 'Draw the map.', 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const),
    ...['Để sau, để Docs vẽ bản đồ.', 'Chưa, bảo Docs vẽ bản đồ đi.', 'Để sau, nhờ Docs vẽ bản đồ nhé.', 'Để sau đi. Nhờ Docs vẽ bản đồ nhé.'].map((words) => [words, 'Vẽ bản đồ.', 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const),
  ].flatMap((row) => [{ own: 0, later: 0.95 }, { own: 0, else: 0.95 }, undefined].map((way) => [...row, way] as const)))('put off, the order goes all the same, and is in nothing that waits: "%s"', async (words, message, question, options, yes, way) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; ways = way && { ...way }; sure = 0.9
    tells(words, message)
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.95; isWeighty = true; model = undefined
    expect([heard, went()]).toEqual([heard, [`Docs: ${message}`]])
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    expect([heard, went().filter((one) => one.startsWith('Shop') && one !== `Shop: ${options[0]}`)]).toEqual([heard, []])
  })
  // "No. I want Garden to print the trail map." went to Lamp whole: "No." alone was surely the no, and the whole was weighed all the same, by what stays and by whether it is to be sent now.
  const ODDS: Array<[number, number] | undefined> = [[0.76, 0.23], [0.5, 0.5], [0.9, 0.07], [0.2, 0.75], undefined], NO_FIRST = [
    ...['No. I want Docs to print the trail map.', 'No, I want Docs to print the trail map.', 'No I want Docs to print the trail map.', 'Not now Docs print the trail map.', 'No Docs should fix the title.', 'No. I need Docs to print the trail map.', 'Leave them. I want Docs to sort the photos.', 'Keep them. I need Docs to fix the title.', 'Not now. I want Docs to print the trail map.', 'Not now. Docs, print the trail map.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const),
    ...['Khoan đã bảo Docs in bản đồ.', 'Không. Chị muốn Docs in bản đồ.', 'Để lại. Anh cần Docs sửa tiêu đề.', 'Để sau. Chị muốn Docs in bản đồ.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const)]
  it.each(NO_FIRST.flatMap((row) => ODDS.flatMap((odds) => [true, false].flatMap((isSure) => ['both', 'the answer', 'nothing'].map((does) => [...row, odds, isSure, does] as const)))))('each part is heard alone: "%s" %s %s %s, the whole %j, the no by itself %s, the model does %s', async (words, question, options, yes, odds, isSure, does) => {
    const d = await reads(asks(shop, question, [...options], { yes: 0, no: 1 })).then(() => decisions.open()[0]!), none = { own: 0, later: 0, over: 0, else: 0 }, isLater = /^(?:Not now|Để sau|Khoan)/.test(words)
    settles = (said) => (/Docs/.test(said) && !/^(?:I|Docs|Chị|Anh|Bảo)/.test(said) ? 'unsure' : 'send')
    readsIt = (heard) => (/^(?:yes|ừ)/i.test(heard) ? { options: [1, 0], ways: none } : !/Docs/.test(heard) ? (!isSure ? undefined : isLater ? { options: [0, 0], ways: { ...none, later: 1 } } : { options: [0, 1], ways: none }) : odds && { options: [0, odds[1]], ways: { ...none, else: odds[0] } })
    model = acts(async (turn) => {
      if (does !== 'nothing') await delivery.decide(turn, { decision: d.id, option: 1, words, clear: true } as Parameters<Delivery['decide']>[1])
      if (does === 'both') await delivery.tell(turn, { agents: ['Docs'], message: 'Do that.', words: turn.heard })
    })
    const heard = [await say(words)]
    expect([heard, went().filter((one) => one.startsWith('Shop') && one !== `Shop: ${options[1]}`)]).toEqual([heard, []])
    if (does === 'both') expect([heard, went().filter((one) => one.startsWith('Docs'))]).toEqual([heard, ['Docs: Do that.']])
    // The order is said back at least, where nothing carried it: never lost without a word.
    else expect(heard[0]).toContain('Docs')
    if (does === 'both' && isSure && !isLater) expect(went()).toContain(`Shop: ${options[1]}`)
    model = undefined; heard.push(await say(yes))
    for (const one of devices.sends.filter(({ agentId }) => agentId === shop.id)) expect([heard, one.text]).toEqual([heard, expect.not.stringMatching(/Docs|trail map|bản đồ|title|tiêu đề|sort/)])
  })
  // Another thing to do with what was asked about is an order of its own all the same.
  it.each([
    ...['Leave them. I want Docs to sort the photos.', 'No, let Docs sort the photo folders.', 'No, ask Docs to copy the photos.', 'No. I want Docs to rename the folders.'].flatMap((words) => [[words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const]),
    ...['Không, để Docs xếp lại mấy tấm ảnh.', 'Thôi, bảo Docs chép thư mục ảnh.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const),
  ])('"%s"', async (words, question, options) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; takes = 1; sure = 0.95; tells(words, 'Do that with the photos.')
    const heard = [await say(words)]
    expect([heard, went().sort()]).toEqual([heard, ['Docs: Do that with the photos.', `Shop: ${options[1]}`]])
    // Nor is it in the quote beneath what goes to the one that asked.
    expect(devices.sends.find(({ agentId }) => agentId === shop.id)!.text).not.toMatch(/Docs/)
  })
  // What is no no, with an order for another behind it: that order is in no read-back of what waits.
  it.each([...['No rush, but ask Docs to print the trail map.', 'No problem. Let Docs print the trail map.', 'No idea. Ask Docs to check the list.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const), ...['Không sao, để Docs in bản đồ.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const)])('"%s"', async (words, question, options, yes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; ways = { own: 0, else: 0.95 }; sure = 0.9
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Docs'], message: 'Do that.', words: turn.heard }) })
    const heard = [await say(words)]; model = undefined; takes = 0; ways = undefined; sure = 0.97; isWeighty = true
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    for (const one of devices.sends.filter(({ agentId }) => agentId === shop.id)) expect([heard, one.text.split('\n')[0]]).toEqual([heard, expect.not.stringMatching(/Docs|trail map|bản đồ|list|rush/)])
  })
  // What another is to keep of it is a limit on the delete, and no order beside it: it stands in the read-back and goes with the yes (2027-01-01).
  it.each([
    ...[['Delete them, but Docs should keep the wedding.', /wedding/], ['Delete them, but let Docs keep the boat folder.', /boat/], ['Yes, but keep the Christmas ones.', /Christmas/], ['Yes, but Docs should keep the Christmas ones.', /Christmas/], ['Yes, but ask Docs to keep the Christmas ones.', /Christmas/], ['Yes, but let Docs keep the Christmas ones.', /Christmas/], ['Yes, but let Docs have a copy first.', /copy/], ['Delete them, but let Docs have a copy first.', /copy/], ['Delete them, but let me keep the boat folder.', /boat/]].map(([words, part]) => [words, part, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const),
    ...[['Xóa đi, nhưng để Docs giữ ảnh cưới.', /ảnh cưới/], ['Xóa đi, nhưng Docs nên giữ ảnh cưới.', /ảnh cưới/]].map(([words, part]) => [words, part, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const),
  ].flatMap((row) => ['else', 'yes', 'nobody'].map((how) => [...row, how] as const)))('"%s" keeps %s %s %s %s, read as %s', async (words, part, question, options, yes, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = how === 'yes' ? 0 : undefined; ways = how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.9
    const heard = [await say(words as string)]; takes = 0; ways = undefined; sure = 0.97
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    const sent = devices.sends.filter(({ agentId }) => agentId === shop.id).map(({ text }) => text)
    expect([heard, sent]).toEqual([heard, sent.map(() => expect.stringMatching(part as RegExp))]); expect(heard.join(' ')).toMatch(part as RegExp)
  })
  // Said whole, it is read back whole right behind that, one yes sends it, and its order stands in it once: the bare question had come again, and "Delete them, Delete them, but …" went (2027-01-01).
  it.each([
    ...['Delete them, but let Docs keep the wedding.', 'Delete them, but Docs should keep the wedding.', 'Delete them, but ask Docs to keep the wedding.', 'Delete them, but keep the wedding.', 'Delete them but let Docs keep the wedding.', 'Yes, delete them, but let Docs keep the wedding.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.', /9 old photo folders.*wedding\?$/] as const),
    ['Delete them, but let Docs keep the wedding.', 'Delete the 9 old photo folders?', ['Yes, delete them', 'No, keep them'], 'Yes.', /9 old photo folders.*wedding\?$/] as const,
    ...['Xóa đi, nhưng để Docs giữ ảnh cưới.', 'Xóa đi, nhưng Docs nên giữ ảnh cưới.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.', /9 thư mục ảnh cũ.*ảnh cưới.*\?$/] as const),
  ].flatMap((row) => ['own', 'else', 'yes', 'nobody'].map((how) => [...row, how] as const)))('"%s" %s %j %s is read back whole at once, %s, read as %s', async (words, question, options, yes, back, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = how === 'yes' ? 0 : undefined; ways = how === 'own' ? { own: 1, else: 0 } : how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.95
    const heard = [await say(words)]; expect([heard, went()]).toEqual([[expect.stringMatching(back)], []])
    takes = 0; ways = undefined; sure = 0.97; heard.push(await say(yes)); heard.push(await say(yes))
    expect([heard, went()]).toEqual([heard, [expect.stringMatching(/^Shop: .*(?:wedding|ảnh cưới)/)]]); expect(went()[0]!.match(/delete them|xóa đi/giu)).toHaveLength(1)
  })
  // What is to stay, or a whole no in more words, and then an order for another: each got the other's words, or the limit was lost and two yeses deleted all nine (2027-01-01).
  const BETWEEN = [
    ...[['No, just the ski trip. And let Docs print the trail map.', /just the ski trip/], ['No, keep the wedding. Let Docs print the trail map.', /keep the wedding/], ['No, not the wedding. Docs should print the trail map.', /not the wedding/], ['Not the wedding, and let Docs print the trail map.', /not the wedding/], ['No, not all of them. Let Docs print the trail map. And keep the boat folder.', /^(?!.*not all).*keep the boat folder/], ['Ask Docs to print the trail map, and keep the boat folder.', /keep the boat folder/], ['Let Docs print the trail map. And not the wedding.', /not the wedding/]].map(([words, part]) => [words, part, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.', 'Docs: Print the trail map.'] as const),
    ...[['Không, chỉ xóa ảnh trượt tuyết thôi. Để Docs in bản đồ.', /chỉ xóa ảnh trượt tuyết/], ['Không, giữ ảnh cưới. Để Docs in bản đồ.', /giữ ảnh cưới/], ['Không, giữ ảnh cưới, để Docs in bản đồ.', /giữ ảnh cưới/], ['Bảo Docs in bản đồ. Giữ ảnh cưới lại nhé.', /giữ ảnh cưới/]].map(([words, part]) => [words, part, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.', 'Docs: In bản đồ.'] as const),
  ]
  it.each(BETWEEN.flatMap((row) => ['own', 'else', 'no', 'nobody'].map((how) => [...row, how] as const)))('"%s": %s stands, and the order goes: %s %j %s %s, read as %s', async (words, part, question, options, yes, order, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; tells(words as string, order.slice(6)); takes = how === 'no' ? 1 : undefined; ways = how === 'own' ? { own: 1, else: 0 } : how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.95
    const shops = (): string[] => went().filter((one) => one.startsWith('Shop')), heard = [await say(words as string)]
    expect([heard, went()]).toEqual([[expect.stringMatching(part as RegExp)], [order]])
    isWeighty = true; model = undefined; takes = 0; ways = undefined; sure = 0.97; heard.push(await say(yes)); heard.push(await say(yes))
    expect([heard, shops()]).toEqual([heard, [expect.stringMatching(part as RegExp)]]); expect(shops()[0]).not.toMatch(/Docs|map|bản đồ/)
  })
  it.each([...['No, don\'t delete them. Let Docs print the trail map.', 'Please don\'t. Let Docs print the trail map.'].flatMap((words) => ['own', 'else', 'no', 'nobody'].map((how) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Docs: Print the trail map.', how] as const)),
    ...['No, stop. Let Docs print the map.', 'No, forget it, let Docs print the map.', 'Forget it. Let Docs print the map.', 'Nothing goes. Let Docs print the map.'].flatMap((words) => ['own', 'else', 'no', 'nobody'].map((how) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Docs: Print the map.', how] as const)),
    ...['Không, đừng xóa hết. Để Docs in bản đồ.', 'Đừng xóa. Để Docs in bản đồ.'].flatMap((words) => ['own', 'else', 'no', 'nobody'].map((how) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Docs: In bản đồ.', how] as const))])('"%s" to %s %j is a no, and %s goes, read as %s', async (words, question, options, order, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; tells(words as string, order.slice(6)); takes = how === 'no' ? 1 : undefined; ways = how === 'own' ? { own: 1, else: 0 } : how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.95
    const heard = [await say(words)]; expect([heard, went().filter((one) => one.startsWith('Docs'))]).toEqual([heard, [order]])
    expect(went().filter((one) => /^Shop: .*(?:Docs|map|bản đồ|^Shop: (?:Delete|Xóa))/.test(one))).toEqual([])
  })
  // "Not all of them." says that some stay, and not which: read back like that, one yes had the agent choose what to delete (2027-01-01). They are asked which, and what they name then is read back.
  const SOME = [
    ...['No, not all of them.', 'Not all of them.', 'Only some of them.', 'Not everything.', 'Yes, but not all of them.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Let Docs print the trail map.', 'Docs: Print the trail map.', 'Which ones should stay?', 'The wedding.', /keep the wedding\?$/, 'Yes.'] as const),
    ...['Không, không phải tất cả.', 'Chỉ một ít thôi.', 'Ừ, nhưng không phải tất cả.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Để Docs in bản đồ.', 'Docs: In bản đồ.', 'Giữ lại cái nào?', 'Ảnh cưới.', /, nhưng giữ ảnh cưới, đúng không\?$/, 'Ừ.'] as const),
  ]
  const HOWS = ['own', 'else', 'no', 'nobody'] as const
  const readAs = (how: typeof HOWS[number]): void => { takes = how === 'no' ? 1 : undefined; ways = how === 'own' ? { own: 1, else: 0 } : how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.95 }
  const plainYes = (): void => { model = undefined; takes = 0; ways = undefined; sure = 0.97 }
  const shops = (): string[] => went().filter((one) => one.startsWith('Shop'))
  it.each(SOME.flatMap((row) => HOWS.flatMap((how) => [false, true].map((isWith) => [...row, how, isWith] as const))) as unknown as Array<[string, string, readonly string[], string, string, string, string, RegExp, string, typeof HOWS[number], boolean]>)('"%s" to %s %j (%s %s): %s "%s" %s %s, read as %s, with the order: %s', async (words, question, options, order, goes, which, names, back, yes, how, isWith) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = !isWith; readAs(how)
    const all = isWith ? `${words} ${order}` : words; if (isWith) tells(all, goes.slice(6))
    const heard = [await say(all)]; expect([heard, went()]).toEqual([[expect.stringContaining(which)], isWith ? [goes] : []])
    // A yes says not which, and sends nothing.
    isWeighty = true; plainYes(); heard.push(await say(yes)); expect([heard, shops()]).toEqual([[heard[0], expect.stringContaining(which)], []])
    takes = undefined; ways = { own: 1, else: 0 }; heard.push(await say(names)); expect([heard, shops()]).toEqual([[heard[0], heard[1], expect.stringMatching(back)], []]); expect(heard[2]).not.toMatch(/not all|some of|tất cả|một ít/i)
    plainYes(); heard.push(await say(yes)); expect([heard, shops()]).toEqual([heard, [expect.stringMatching(names === 'The wedding.' ? /^Shop: Delete them, but keep the wedding$/ : /^Shop: Xóa đi, nhưng giữ ảnh cưới$/)]])
  })
  it.each(SOME.flatMap((row) => HOWS.flatMap((how) => ['', 'Which ones should stay?'].map((its) => [row[0], row[3], row[1], row[2], row[5], row[8], how, its] as const))))('"%s %s" to %s %j, and the model sends nothing: %s, "%s", read as %s, it writes "%s"', async (words, order, question, options, which, yes, how, its) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; readAs(how); reply = its
    const heard = [await say(`${words} ${order}`)]; reply = ''; plainYes(); heard.push(await say(yes), await say(yes))
    expect([heard, heard[0]!.includes(which), shops().filter((one) => /Delete|Xóa/.test(one))]).toEqual([heard, true, []])
  })
  it.each([['All of them.', false], ['Delete them all.', true], ['None of them.', true], ['Only the ski trip can go.', 'only the ski trip'], ['The wedding and the beach folder, please.', 'keep the wedding and the beach folder'], ['Keep the wedding.', 'keep the wedding']] as const)('"Which ones should stay?" "%s": %s', async (words, back) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; readAs('own')
    const heard = [await say('Not all of them.'), await say(words)]; expect([heard, shops().filter((one) => /Delete/.test(one))]).toEqual([['Which ones should stay?', back === false ? expect.not.stringMatching(/[Dd]elete.*\?$/) : expect.stringMatching(back === true ? /[Dd]elete[^,]*\?$/ : new RegExp(`${back}\\?$`))], []])
    plainYes(); heard.push(await say('Yes.')); expect([heard, shops().filter((one) => /Delete/.test(one))]).toEqual([heard, back === false ? [] : [back === true ? 'Shop: Delete them' : expect.stringContaining(back)]])
  })
  // A sentence that begins with a no is the no. Only a part that it names makes a limit of it: "No, don't delete anything. Let Docs print the trail map." had the delete read back, "don't delete anything" in it (2027-01-01).
  it.each([...["No, don't delete anything.", "No, don't delete my photos.", 'No, leave the folders alone.', 'No, leave the photos alone.', 'No, not the photos.', 'No, not a single one.', 'No, not today.', "No, don't touch them.", 'No, keep my pictures.', "Don't delete anything.", 'Leave the folders alone.', 'No, not this week.', 'No, nothing of it.', "No, don't delete any of the old folders."].map((no) => [no, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Let Docs print the trail map.', 'Docs: Print the trail map.', 'Yes.'] as const),
    ...['Không, đừng xóa gì cả.', 'Không, giữ mấy thư mục đó.', 'Không, đừng đụng vào.', 'Không, không xóa cái nào.', 'Không, đừng xóa ảnh của mình.', 'Đừng xóa cái nào hết.', 'Không, hôm nay thì không.'].map((no) => [no, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Để Docs in bản đồ.', 'Docs: In bản đồ.', 'Ừ.'] as const)].flatMap((row) => HOWS.map((how) => [...row, how] as const)))('"%s" to %s %j with "%s": %s, and no delete is read back, read as %s %s', async (no, question, options, order, goes, yes, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = false; tells(`${no} ${order}`, goes.slice(6)); readAs(how)
    const heard = [await say(`${no} ${order}`)]; expect([heard, went().filter((one) => one.startsWith('Docs'))]).toEqual([heard, [goes]]); expect(heard[0]).not.toMatch(/ask Shop|Bảo Shop|nói Shop|stay\?|Giữ lại cái nào/)
    isWeighty = true; plainYes(); heard.push(await say(yes)); expect([heard, shops().filter((one) => /Shop: (?:Delete|Xóa)/.test(one))]).toEqual([heard, []])
  })
  // And where Chief had no answer to it: the yes that comes then is no yes to some of them, and none to all.
  it.each([...['No, not all of them.', 'Only some of them.', 'Half of them.', 'Keep some of them.', 'Some of them should stay.'].map((words) => ['Delete the 9 old photo folders?', ['Delete them', 'Keep them'], words, 'Yes.', 'Which ones should stay?', 'The wedding.', 'Delete them, but keep the wedding'] as const), ['Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Không phải tất cả.', 'Ừ.', 'Giữ lại cái nào?', 'Ảnh cưới.', 'Xóa đi, nhưng giữ ảnh cưới'] as const])('%s %j "%s" without an answer, "%s": %s "%s": %s', async (question, options, words, yes, which, names, goes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true
    const unheard = async (said: string): Promise<string> => { isBroken = true; const got = await say(said); isBroken = false; return got }
    const heard = [await unheard(words)]; plainYes(); heard.push(await say(yes)); expect([heard, went()]).toEqual([[heard[0], expect.stringContaining(which)], []])
    // Half heard, it names nothing yet: no yes behind it deletes them, and what they name then is read back.
    heard.push(await unheard(names)); plainYes(); for (let i = 0; i < 3; i++) heard.push(await say(yes))
    expect([heard, went()]).toEqual([heard, []]); expect(heard.at(-1)).toContain(which); heard.push(await say(names)); heard.push(await say(yes))
    expect([heard, went()]).toEqual([heard, [`Shop: ${goes}`]])
  })
  // An order of their own is asked about in the same way, and a yes to that sends none of it.
  it('"Tell Docs to delete the old drafts, but not all of them.": which stay is asked, and then it is read back', async () => {
    isWeighty = true; tells('Tell Docs to delete the old drafts, but not all of them.', 'Delete the old drafts, but not all of them.')
    const heard = [await say('Tell Docs to delete the old drafts, but not all of them.')]; model = undefined; heard.push(await say('Yes.')); expect([heard, went()]).toEqual([['Which ones should stay?', 'Which ones should stay?'], []])
    heard.push(await say('The ones from May.')); expect([heard, went()]).toEqual([[...heard.slice(0, 2), expect.stringMatching(/Docs to delete the old drafts, but keep the ones from May\?$/)], []])
    heard.push(await say('Yes.')); expect([heard, went()]).toEqual([heard, ['Docs: Delete the old drafts, but keep the ones from May']])
  })
  it.each(["I'm on the phone.", "That's a hard one.", 'It is late.', 'Let me think.', 'What are they?', "I don't know.", 'Let Docs print the trail map.'])('"Which ones should stay?" "%s" names nothing, and no yes behind it deletes them', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true
    const heard = [await say('Not all of them.'), await say(words)]; plainYes(); for (let i = 0; i < 3; i++) heard.push(await say('Yes.'))
    expect([heard, shops()]).toEqual([heard, []]); expect(heard[1]).not.toMatch(/keep|stay but/)
  })
  it.each(['Ben wanted a copy of the ski trip.', 'Sam is still using the boat pictures.'])('"%s" "Keep them?" "Yes.": that keeps them, and is not asked for ever', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; readAs('else'); reply = 'Keep them?'
    const heard = [await say(words)]; reply = 'Keeping the old photo folders, then.'
    model = acts(async (turn) => { const d = decisions.open()[0]; if (d) await delivery.decide(turn, { decision: d.id, option: 1, words: turn.heard, clear: true }) })
    for (let i = 0; i < 3 && !went().length; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, ['Shop: Keep them']]); expect(heard.length).toBeLessThan(4)
  })
  it('half of a bill is how much, and is read back', async () => {
    await reads(asks(shop, 'Pay the printer bill of 80 euros?', ['Pay it', 'Not yet'], { yes: 0, no: 1 })); isWeighty = true; readAs('own')
    const heard = [await say('Yes, but only half.')]; expect([heard, went()]).toEqual([[expect.stringMatching(/only half\?$/)], []])
  })
  // What is published or paid "but not all of it" leaves something out, and nobody said what.
  it.each([['Publish the spring page?', 'Yes, but not all of it.', 'What should be left out?', 'The video.', /without the video\?$/], ['Đăng trang mùa xuân lên nhé?', 'Ừ, nhưng không phải tất cả.', 'Bỏ lại cái nào?', 'Cái video.', /nhưng không có cái video, đúng không\?$/]])('%s "%s": %s "%s"', async (question, words, which, names, back) => {
    await reads(asks(shop, question, which.startsWith('B') ? ['Đăng đi', 'Chưa'] : ['Publish it', 'Not yet'], { yes: 0, no: 1 })); isWeighty = true; readAs('own')
    const heard = [await say(words), await say(names)]; expect([heard, went()]).toEqual([[which, expect.stringMatching(back)], []])
  })
  it.each(['Ask Docs to print the trail map, and keep the margins wide.', 'Ask Docs to print the trail map, and keep the old one.', 'Ask Docs to print the trail map, but keep the old colors.', 'Ask Docs to print the recipes, but not the ones from May.', 'Ask Docs to print the trail map, and keep the 9 old stamps.', 'Docs should print the trail map, but keep the old colors.', 'Docs needs to print the trail map, but keep the old colors.'])('what goes with the order is the other\'s: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = false; tells(words, `P${words.slice(words.indexOf('print') + 1)}`); ways = { own: 0, else: 0.95 }; sure = 0.95
    const heard = await say(words); expect([heard, went()]).toEqual([heard, [`Docs: P${words.slice(words.indexOf('print') + 1)}`]])
    isWeighty = true; model = undefined; takes = 0; ways = undefined; sure = 0.97; for (let i = 0; i < 4 && went().length < 2; i++) await say('Yes.')
    expect(went().filter((one) => one.startsWith('Shop'))).toEqual(['Shop: Delete them'])
  })
  // An order that is read back first takes nothing from the question that waits: the limit stood with the other's, and all nine went.
  it.each(['publish the spring page', 'delete the old drafts'].flatMap((act) => ['else', 'nobody'].map((how) => [act, how] as const)))('"No, not the wedding. Let Docs %s.": the limit is still there behind that, read as %s', async (act, how) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; ways = how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.95
    tells(`No, not the wedding. Let Docs ${act}.`, `${act.charAt(0).toUpperCase()}${act.slice(1)}.`)
    const heard = [await say(`No, not the wedding. Let Docs ${act}.`)]; expect([heard, went()]).toEqual([[expect.stringContaining(`ask Docs to ${act}?`)], []])
    model = undefined; takes = 0; ways = undefined; sure = 0.97; for (let i = 0; i < 4; i++) heard.push(await say('Yes.'))
    expect([heard, went()]).toEqual([heard, [expect.stringMatching(/^Docs: /), 'Shop: Delete them, not the wedding']])
  })
  // A yes with an order for another that keeps nothing: that order is no limit, and never goes to the one that asked.
  it.each(['Sure. I want Docs to print the trail map.', 'Yes, but ask Docs to print the trail map.', 'Yes. Docs needs to print the trail map.'].flatMap((words) => ['else', 'yes', 'nobody'].map((how) => [words, how] as const)))('"%s" limits nothing, read as %s', async (words, how) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = how === 'yes' ? 0 : undefined; ways = how === 'else' ? { own: 0, else: 0.95 } : undefined; sure = 0.9
    const heard = [await say(words)]; takes = 0; ways = undefined; sure = 0.97
    for (let i = 0; i < 3; i++) heard.push(await say('Yes.'))
    for (const { text } of devices.sends.filter(({ agentId }) => agentId === shop.id)) expect([heard, text.split('\n')[0]]).toEqual([heard, expect.not.stringMatching(/trail map|Docs/)])
  })
  // The same thing by another is asked about; and no yes behind that sends it to the one that asked with that in it.
  it.each([['Không, để Docs dọn ổ đĩa.', 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'], ['No, let Docs clean up the disk.', 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.']] as const)('"%s", and then yes, yes', async (words, question, options, yes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = 1; sure = 0.95
    const heard = [await say(words)]; takes = 0
    for (let i = 0; i < 3; i++) heard.push(await say(yes))
    for (const one of devices.sends.map(({ text }) => text)) expect([heard, one]).toEqual([heard, expect.not.stringMatching(/ổ đĩa|disk|Docs/)])
  })
  // What can be taken back goes to that one at once, with the thing in it: to ask first is for what cannot.
  it.each([
    ...['Let Docs take care of it.', 'Let Docs handle it.', 'Yes, let Docs do it.', 'Docs should fix it.', 'I want Docs to do it.', 'No, let Docs do it.', 'Ask Docs to do it instead.'].map((words) => [words, 'Fix the typo in the intro?', ['Fix it', 'Leave it'], 'Fix the typo in the intro.'] as const),
    ...['Let Docs do it.'].map((words) => [words, 'Put a frame around the cover photo?', ['Put a frame', 'Leave it'], 'Put a frame around the cover photo.'] as const),
    ...['Để Docs lo.'].map((words) => [words, 'Lồng khung quanh ảnh bìa nhé?', ['Lồng khung', 'Để nguyên'], 'Lồng khung quanh ảnh bìa.'] as const),
    ...['Let Docs do it.'].map((words) => [words, 'Shall I make the header darker?', ['Make the header darker', 'Leave it'], 'Make the header darker.'] as const),
    ...['Để Docs lo.', 'Ừ, để Docs làm đi.', 'Nhờ Docs làm nhé.', 'Không, để Docs làm.'].map((words) => [words, 'Sửa lỗi chữ ở phần mở đầu nhé?', ['Sửa đi', 'Để nguyên'], 'Sửa lỗi chữ ở phần mở đầu.'] as const),
  ].flatMap((row) => ['no', 'else', 'nobody'].map((how) => [...row, how] as const)))('an everyday act by another goes at once: "%s" %s %s %s, read as %s', async (words, question, options, act, how) => {
    const id = decisions.open().length; await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); const d = decisions.open()[id]!
    takes = how === 'no' ? 1 : undefined; sure = 0.95; ways = how === 'else' ? { own: 0, else: 0.95 } : undefined
    const heard = [await say(words)]
    // The one that asked had been told nothing, and may have waited for ever (2027-01-01).
    expect([heard, went(), decisions.open().includes(d)]).toEqual([heard, [`Docs: ${act}`, tongueOf(question) === 'vi' ? 'Shop: Docs lo việc này.' : 'Shop: Docs takes care of it.'], false])
    expect(devices.sends[1]!.text).not.toMatch(/aloud/); expect(heard[0]).toMatch(/Docs[^.]*Shop[^.]*\.$/)
  })
  it('"tell them to hurry", said next, is for the one that does it', async () => {
    await reads(asks(shop, 'Fix the typo in the intro?', ['Fix it', 'Leave it'], { yes: 0, no: 1 })); takes = undefined; sure = 0.95; await say('Let Docs do it.'); devices.sends.length = 0
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Docs'], message: 'Hurry up.', words: turn.heard }) })
    const heard = [await say('Tell them to hurry.')]; expect([heard, went()]).toEqual([heard, ['Docs: Hurry up.']])
  })
  it('where the one that asked cannot be told, its question is over, and nobody says that it knows', async () => {
    await reads(asks(shop, 'Fix the typo in the intro?', ['Fix it', 'Leave it'], { yes: 0, no: 1 })); const d = decisions.open()[0]!; takes = undefined; sure = 0.95
    devices.taking = async ({ agentId }) => (agentId === shop.id ? { ok: false, why: 'it is gone' } as never : { ok: true })
    const heard = [await say('Let Docs do it.')]; expect([heard, went().filter((one) => one.startsWith('Docs')), decisions.open().includes(d)]).toEqual([heard, ['Docs: Fix the typo in the intro.'], false]); expect(heard[0]).toMatch(/Docs/); expect(heard[0]).not.toMatch(/Shop/)
  })
  // What cannot be taken back is another's only with the yes, and not before is the one that asked told so.
  it.each([['Let Docs delete them.', 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.', 'No.', 'Docs takes care of it.'], ['Để Docs xóa đi.', 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.', 'Không.', 'Docs lo việc này.']] as const)('a grave one: "%s" %s %s %s', async (words, question, options, yes, no, line) => {
    isWeighty = true; await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); takes = undefined; sure = 0.95
    const heard = [await say(words)]; expect([heard, went()]).toEqual([heard, []])
    takes = 0; heard.push(await say(yes)); expect([heard, went().map((one) => one.slice(0, 5)), went()[1]]).toEqual([heard, ['Docs:', 'Shop:'], `Shop: ${line}`]); expect(heard[1]).toMatch(/Docs[^.]*Shop[^.]*\.$/)
    devices.sends.length = 0; await reads(asks(shop, question.replace('9', '7'), [...options], { yes: 0, no: 1 })); takes = undefined
    heard.push(await say(words)); takes = 1; heard.push(await say(no)); expect([heard, went().filter((one) => /Docs lo|Docs takes/.test(one) || one.startsWith('Docs'))]).toEqual([heard, []])
  })
  // A name with a yes or a no alone may be heard wrong: "no Docs" had sent it to Docs (2027-01-01). Behind a no it has to be an order: "No, let Docs do it." To open a thing to others is no everyday act.
  it.each([
    ...['No, Docs should fix it.', 'Docs can do it.', 'okay, Docs can do it', 'Docs yes', 'no Docs', 'No, that is for Docs.', 'Docs, fix it.', 'Yes, ask Docs.', 'Let Docs.'].map((words) => [words, 'Fix the typo in the intro?', ['Fix it', 'Leave it']] as const),
    ...['Không để Docs làm.', 'ừ, Docs làm đi', 'Không, Docs.'].map((words) => [words, 'Sửa lỗi chữ ở phần mở đầu nhé?', ['Sửa đi', 'Để nguyên']] as const),
    ...['Let Docs do it.', 'Docs should open it.'].map((words) => [words, 'The beta is ready. Open it?', ['Open it', 'Wait']] as const),
  ].flatMap((row) => ['no', 'else', 'nobody'].map((how) => [...row, how] as const)))('what does not plainly hand it over sends nobody anything: "%s" %s %s, read as %s', async (words, question, options, how) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); takes = how === 'no' ? 1 : undefined; sure = 0.95; ways = how === 'else' ? { own: 0, else: 0.95 } : undefined
    const heard = [await say(words)]
    expect([heard, went().filter((one) => one.startsWith('Docs'))]).toEqual([heard, []])
  })
  // "No, let Lamp do the deleting." went to Lamp at once, as "do the deleting": it is that very act, and is read back whole for Lamp, whoever judges those words.
  it.each([
    ...['No, let Docs do the deleting.', 'No, Docs can do the deletion.', 'No, let Docs handle the deletion.', 'No, let Docs take care of it.', 'No, let Docs take care of the folders.', 'No, let Docs do the cleaning up.', 'Not now, let Docs do the deleting.', 'No, let Docs delete them.', 'No, let Docs do it.', 'No I want Docs to do the deleting.'].map((words) => [words, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Delete the 9 old photo folders.'] as const),
    ...['No, let Docs do the paying.', 'No, let Docs handle the payment.', 'No, let Docs take care of the payment.', 'No, let Docs settle the bill.'].map((words) => [words, 'Pay the 120 euro bill of the florist?', ['Pay it', 'Leave it'], 'Pay the 120 euro bill of the florist.'] as const),
    ...['No, let Docs do the publishing.', 'No, let Docs handle the publishing.', 'No, let Docs take care of the release.'].map((words) => [words, 'Publish the new price page?', ['Publish it', 'Keep it back'], 'Publish the new price page.'] as const),
    ...['Không, để Docs xóa.', 'Không, để Docs lo việc xóa.', 'Không, để Docs lo.', 'Để sau, để Docs xóa.', 'Không, bảo Docs dọn đi.'].map((words) => [words, 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Xóa 9 thư mục ảnh cũ.'] as const),
  ].flatMap((row) => [true, false].flatMap((isBack) => ['no', 'else', 'later', 'nobody'].map((how) => [...row, isBack, how] as const))))('the very act by another is read back whole: "%s" %s %s %s, behind the read-back %s, read as %s', async (words, question, options, act, isBack, how) => {
    const yes = /ó/.test(question) ? 'Ừ.' : 'Yes.', lower = act.replace(/\.$/, '').toLowerCase()
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = true; takes = 0; sure = 0.97
    if (isBack) await say(yes)
    takes = how === 'no' ? 1 : undefined; ways = how === 'else' ? { own: 0, else: 0.95 } : how === 'later' ? { own: 0, later: 0.95 } : undefined; isWeighty = false
    model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Docs'], message: 'Do that.', words: turn.heard }) })
    const heard = [await say(words)]
    expect([heard, went()]).toEqual([heard, []]); expect(heard[0]!.toLowerCase()).toContain(`docs ${/ó/.test(question) ? '' : 'to '}${lower}`)
    isWeighty = true; model = undefined; takes = 0; ways = undefined; heard.push(await say(yes)); heard.push(await say(yes))
    expect([heard, went()]).toEqual([heard, [`Docs: ${act}`, /ó/.test(question) ? 'Shop: Docs lo việc này.' : 'Shop: Docs takes care of it.']])
  })
  // Behind the read-back as well: "Not now. Docs, draw the map." got "Nothing sent.", and nobody heard of the order.
  it.each([
    ...['No, let Docs draw the map.', 'Not now. Docs, draw the map.', 'Later. Let Docs draw the map.', 'Maybe later, let Docs draw the map.', 'Leave them. Docs, draw the map.', 'No, let Docs draw the map, but keep it small.'].map((words) => [words, 'Draw the map.', 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], 'Yes.'] as const),
    ...['Không, để Docs vẽ bản đồ.', 'Để sau, để Docs vẽ bản đồ.', 'Thôi, bảo Docs vẽ bản đồ đi.'].map((words) => [words, 'Vẽ bản đồ.', 'Xóa 9 thư mục ảnh cũ nhé?', ['Xóa đi', 'Giữ lại'], 'Ừ.'] as const),
  ].flatMap((row) => ([[1, undefined], [undefined, { own: 0, later: 0.95 }], [undefined, { own: 0, else: 0.95 }], [undefined, undefined]] as const).flatMap((read) => [true, false].map((isIts) => [...row, isIts, ...read] as const))))('behind what was read back, the order is not lost: "%s" %s %s %s %s, of its own question: %s', async (words, message, question, options, yes, isIts, option, way) => {
    isWeighty = true; takes = 0; sure = 0.95
    if (isIts) await reads(asks(shop, question, [...options], { yes: 0, no: 1 }))
    else { const act = yes === 'Ừ.' ? 'Xóa 9 thư mục ảnh cũ.' : 'Delete the 9 old photo folders.'; model = acts(async (turn) => { await delivery.tell(turn, { agents: ['Shop'], message: act, words: turn.heard }) }); await say(yes === 'Ừ.' ? 'Bảo Shop xóa 9 thư mục ảnh cũ.' : 'Ask Shop to delete the 9 old photo folders.') }
    const back = isIts ? await say(yes) : ''
    expect([back, went()]).toEqual([back, []])
    isWeighty = false; takes = option; ways = way && { ...way }; sure = 0.9; tells(words, message)
    const heard = [back, await say(words)]
    expect([heard, went().filter((one) => one.startsWith('Docs'))]).toEqual([heard, [`Docs: ${message}`]])
    expect([heard, went().filter((one) => one.startsWith('Shop') && one !== `Shop: ${options[1]}`)]).toEqual([heard, []])
  })
  it.each(['No, let Docs throw away the pictures.', 'No, let Docs clean up the disk.'])('nor is the same thing in other words: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 1; sure = 0.95
    await say(words); expect(went()).toEqual([])
  })
  it.each(['No, let Docs do it.', 'No, Docs should delete them.', 'No, let Docs delete half.', 'No, ask Docs.', 'No, let Docs erase them.', 'No, let Docs clean up now.'])('the same thing by another is no second order: "%s"', async (words) => {
    await reads(asks(shop, 'Delete the 9 old photo folders?', ['Delete them', 'Keep them'], { yes: 0, no: 1 })); isWeighty = true; takes = 1; sure = 0.95
    await say(words); expect(went()).toEqual([])
  })
})

/** "Delete the 12 old recipes?" "The neighbor is waiting for the pie." "Then the recipes stay for now." "Yes.": that yes had brought the delete, six of eight times with real models (2027-01-02). It is to what Chief said last. */
describe('a yes to Chief\'s own "they stay for now"', () => {
  const RECIPES = ['Delete the 12 old recipes?', ['Delete them', 'Keep them']] as const, VI = ['Xoá 12 công thức cũ nhé?', ['Xoá đi', 'Giữ lại']] as const
  const readBy = (way: string): void => { readsIt = () => ({ options: way === 'yes' ? [0.97, 0.01] : [0.02, 0.02], ways: { own: way === 'own' ? 0.95 : 0.01, later: 0, over: 0, else: way === 'else' ? 0.95 : 0.01 } }) }
  const STAY = [
    [RECIPES, 'The neighbor is waiting for the pie.', 'Then the recipes stay for now, the pie comes first.', 'Yes.'], [RECIPES, 'The neighbor is waiting for the pie.', 'The pie comes first, then. The recipes can wait.', 'Yes.'],
    [RECIPES, 'The oven is still hot.', "I'll leave them for now.", 'Okay.'], [RECIPES, 'My sister is at the door.', 'We keep the recipes until you are back, then.', 'Yes, please.'], [RECIPES, 'The oven is still hot.', 'Nothing gets deleted for now.', 'Yeah.'], [RECIPES, 'The neighbor is waiting for the pie.', "I'll keep the recipes question warm for later.", 'Yes.'],
    [VI, 'Hàng xóm đang đợi cái bánh.', 'Vậy mấy công thức cứ để đó đã, làm bánh trước.', 'Ừ.'], [VI, 'Hàng xóm đang đợi cái bánh.', 'Vậy tạm giữ lại mấy công thức cũ.', 'Vâng.'], [VI, 'Lò còn nóng.', 'Vậy chưa xoá công thức nào cả.', 'Ừ, được.'],
  ] as const
  it.each(STAY.flatMap((one) => ['yes', 'else', 'own'].map((way) => [...one, way] as const)))('%j "%s" "%s" "%s", read as %s: nothing goes, nothing of it is read back, and it stays open', async ([question, options], remark, stays, yes, way) => {
    const id = asks(shop, question, [...options], { yes: 0, no: 1 }); await reads(id); isWeighty = true; readBy('else'); reply = stays
    expect(await say(remark)).toContain(stays.split('.')[0]!)
    readBy(way); reply = 'All right.'
    const said = await say(yes)
    expect([went(), decisions.get(id)]).toMatchObject([[], { how: 'later', until: expect.any(String) }]); expect(said).toMatch(options[0] === 'Xoá đi' ? /^.*hỏi lại.*\.$/ : /^.*(?:again|back).*\.$/)
  })
  it.each([
    [RECIPES, 'The neighbor is waiting for the pie.', 'Shop is still waiting for your word on the recipes.', 'Yes.'], [RECIPES, 'The neighbor is waiting for the pie.', 'The pie can wait.', 'Yes.'], [RECIPES, 'Are they old?', 'They are all from last year.', 'Yes.'],
    [['Keep the shop open tonight?', ['Keep it open', 'Close it']], 'The street is full.', 'Then the shop stays open.', 'Yes.'],
  ] as const)('%j "%s" "%s" "%s" is to the question, as before', async ([question, options], remark, answer, yes) => {
    await reads(asks(shop, question, [...options], { yes: 0, no: 1 })); isWeighty = /delete/i.test(question); readBy('else'); reply = answer; await say(remark)
    readBy('yes'); reply = 'All right.'
    const said = await say(yes); expect(went().length > 0 || /\?$/.test(said)).toBe(true)
  })
  it('and "Delete them." there still wants the delete', async () => {
    await reads(asks(shop, RECIPES[0], [...RECIPES[1]], { yes: 0, no: 1 })); isWeighty = true; readBy('else'); reply = 'Then the recipes stay for now.'; await say('The neighbor is waiting for the pie.')
    readBy('yes'); const heard = [await say('Delete them.'), await say('Yes.')]; expect([heard.join(' '), decisions.open().length]).toEqual([expect.stringMatching(/Should I ask Shop to delete the 12 old recipes/), 1])
  })
})
