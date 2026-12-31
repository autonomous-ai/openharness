/** A yes that names fewer than were asked about is for those alone (byName.ts). Made-up words only. */
import { leavesAsIs } from './heard.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Heard, Reading } from './reads.js'
import { openTalk, type Talk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

const NAMES = ['Garden', 'Kitchen', 'Shop', 'Attic', 'Porch', 'Cellar']
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, all: ChiefAgent[], clock: number, voices: number, odds: number, lasts: boolean, isDown: boolean, order: string, wrote: string, picks: string[] | undefined, read: Heard[], asked: string[]
/** The reader of orders finds one in all that they say. */
let isOrdered = false
/** The reader takes what begins with a yes, or only names somebody, for a yes. */
const reading = (one: Heard): Reading => {
  const is = /^(?:no|không)\b/iu.test(one.heard) ? 1 : 0
  return { options: one.d.options.map((_, i) => (i === is ? 0.97 : 0.005)), ways: { own: 0.005, later: 0.005, over: 0.005, else: 0.005 } }
}
const begin = async (n: number): Promise<void> => {
  clock = Date.now(); voices = 0; odds = 4; lasts = false; isDown = false; order = ''; wrote = '<say></say>'; picks = undefined; read = []; asked = []
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  all = NAMES.slice(0, n).map((name) => reader.add(name))
  // One more that nobody asked about: where only two run "them" are these.
  reader.add('Tower')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => lasts && /delete|xoá/iu.test(chosen), settles: async () => (isDown ? 'unsure' : 'send'), fits: async () => (isDown ? undefined : 'so') })
  const ask = async (text: string): Promise<{ text: string; tokens: number }> => { asked.push(text); const turn = talk.turn(); if (order && turn) { const message = order; order = ''; await delivery.tell(turn, { agents: picks ?? all.map(({ name }) => name), message, words: turn.heard }) } return { text: coded(wrote, text), tokens: 1 } }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now, whom: async () => (isDown ? undefined : odds), claims: async ({ sentences }) => { if (isDown) throw new Error('away'); return [...sentences] }, reads: async (one) => { if (isDown) throw new Error('away'); read.push(one); return reading(one) }, ends: async () => ({ gone: 0, back: 0 }), ...(isOrdered && { orders: async () => true }), trace: (step) => step.id ?? 's' })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
}
beforeEach(async () => { await begin(2) })
afterEach(async () => { await talk.close(); decisions.stop() })
const again = async (n: number): Promise<void> => { await talk.close(); decisions.stop(); await begin(n) }
const say = async (text: string, loud = -20): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const got = (): string[] => [...new Set(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name))]
const KINDS = {
  many: async () => { order = 'Save your work.'; return await say('Tell them to save their work.') },
  gone: async () => { lasts = true; order = 'Delete the old drafts.'; return await say('Tell them to delete the old drafts.') },
  asked: async (question = 'The page is there. Print it?', options = ['Yes, print it', 'No, wait with it']) => {
    const [first, ...others] = all
    const d = decisions.add({ kind: 'ship', agent: first!.id, message: reader.write(first!, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x', topic: 'Page', also: others.map((one) => ({ agent: one.id, message: reader.write(one, 'agent', question).n })) } as Parameters<Decisions['add']>[0]) as Decision
    const from = devices.clips.length; talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    return devices.clips.at(-1)!.text
  },
}
/** Their own voice is known by then, and somebody else speaks. */
const people = async (): Promise<void> => {
  for (let n = 0; n < 6; n++) await say('Chief, what is new today?')
  odds = -5; await say('they moved the desk over there'); await say('she is back on Thursday'); odds = 4
  talk.line({ over: 'silence' })
}
/** All that were asked about, but for these. */
const but = (n: number, ...not: string[]): string[] => NAMES.slice(0, n).filter((name) => !not.includes(name))
const SIZES = [2, 3, 4, 5, 6]
const FOR_ONE = ['Yes, only for Garden.', 'Yes, give it to Garden.', 'Yes, just Garden.', 'Only Garden.', 'Ừ, chỉ Garden thôi.', 'Ừ, mỗi Garden.', 'Ừ, gửi cho Garden thôi.']
const BUT_ONE = ['Yes, all but Garden.', 'Yes, but not Garden.', 'Yes, everyone except Garden.', 'Ừ, trừ Garden.', 'Ừ, tất cả trừ Garden.']
const FOR_TWO = ['Yes, only Garden and Shop.', 'Yes, just for Garden and Shop.', 'Ừ, chỉ Garden và Shop thôi.']

describe.each([['at home', false], ['where people are about', true]])('%s', (_, isAmong) => {
  const opened = async (n: number, kind: keyof typeof KINDS, question?: string, options?: string[]): Promise<string> => { await again(n); if (isAmong) await people(); return kind === 'asked' ? await KINDS.asked(question, options) : await KINDS[kind]() }
  const each = (words: readonly string[], whom: (n: number) => string[], sizes = SIZES): Array<[string, number, string[]]> => words.flatMap((one) => sizes.map((n): [string, number, string[]] => [one, n, whom(n)]))
  const ROWS = [...each(FOR_ONE, () => ['Garden']), ...each(BUT_ONE, (n) => but(n, 'Garden')), ...each(FOR_TWO, () => ['Garden', 'Shop'], [3, 4, 5, 6])]
  it.each(ROWS)('"%s", to an order for %i of them, goes to %j alone', async (words, n, whom) => {
    await opened(n, 'many'); await say(words)
    expect(got()).toEqual(whom)
  })
  it.each(ROWS)('"%s", to what cannot be taken back, for %i of them, is read back for %j, and goes to these at the next yes', async (words, n, whom) => {
    await opened(n, 'gone')
    const back = await say(words)
    expect(got(), back).toEqual([])
    expect([whom.every((name) => back.includes(name)), but(n, ...whom).some((name) => back.includes(name))], back).toEqual([true, false])
    await say('Yes.')
    expect(got()).toEqual(whom)
  })
  it.each(ROWS)('"%s", to a question that %i of them ask, is the answer for %j alone', async (words, n, whom) => {
    await opened(n, 'asked'); await say(words)
    expect(got()).toEqual(whom)
  })
  it.each([2, 3, 6])('a question that %i of them ask, and whose yes deletes: read back for all, "only Garden" is read back for that one, and the others wait on', async (n) => {
    await opened(n, 'asked', 'The old drafts are in the way. Delete them?', ['Yes, delete them', 'No, keep them']); lasts = true
    await say(n > 2 ? 'Yes, all of them.' : 'Yes, Garden and Kitchen.')
    expect(got()).toEqual([])
    const back = await say('Yes, only for Garden.')
    expect([got(), back.includes('Garden'), back.includes('Kitchen')], back).toEqual([[], true, false])
    await say('Yes.')
    expect(got()).toEqual(['Garden'])
    expect(decisions.open().flatMap((d) => [d.agent, ...d.also?.map(({ agent }) => agent) ?? []]).length).toBe(n - 1)
  })
  it.each(SIZES)('a yes for all %i of them goes to each', async (n) => {
    for (const kind of ['many', 'gone', 'asked'] as const) {
      await opened(n, kind); await say(n > 2 ? 'Yes, all of them.' : 'Yes, Garden and Kitchen.')
      expect(got(), kind).toEqual(but(n))
    }
  })
  it.each([['Yes, only for Garden, but keep the new ones.', 'keep the new ones'], ['Ừ, chỉ Garden thôi, nhưng giữ lại bản mới.', 'giữ lại bản mới']])('"%s" keeps its limit, and is read back with it', async (words, limit) => {
    await opened(4, 'gone')
    const back = await say(words)
    expect([got(), back.includes('Garden'), back.includes('Kitchen'), back.includes(limit)], back).toEqual([[], true, false, true])
  })
  it.each(['No, not Garden.', 'No, only for Garden.', 'Không, chỉ Garden thôi.', 'No.', 'Không.'])('"%s" sends nothing', async (words) => { for (const kind of ['many', 'gone', 'asked'] as const) { await opened(4, kind); await say(words); if (kind !== 'asked') expect(got(), kind).toEqual([]); else expect(devices.sends.every(({ text }) => !text.startsWith('Yes'))).toBe(true) } })
})
it.each([2, 4])('where people are about "Yes, Garden.", to an order for %i of them, is for Garden alone', async (n) => {
  await again(n); await people(); await KINDS.many(); await say('Yes, Garden.')
  expect(got()).toEqual(['Garden'])
})
const DELETE = ['The old drafts are in the way. Delete them?', ['Yes, delete them', 'No, keep them']] as const
describe('where people are about, and it cannot be taken back, "Yes, Garden." goes to Garden alone, at once, and the others wait', () => {
  const SAYS: Array<[string, number, string[], string]> = [
    ['Yes, Garden.', 2, ['Garden'], 'Only Garden has your go-ahead. Kitchen is still waiting.'], ['Yes, Garden.', 3, ['Garden'], 'Only Garden has your go-ahead. The other two are still waiting.'], ['Yes, Garden.', 4, ['Garden'], 'Only Garden has your go-ahead. The other three are still waiting.'], ['Yes, Garden.', 6, ['Garden'], 'Only Garden has your go-ahead. The other five are still waiting.'],
    ['Yes, Garden and Shop.', 4, ['Garden', 'Shop'], 'Only Garden and Shop have your go-ahead. The other two are still waiting.'],
    ['Ừ, Garden.', 2, ['Garden'], 'Mới xác nhận cho Garden thôi. Kitchen vẫn chờ.'], ['Ừ, Garden.', 4, ['Garden'], 'Mới xác nhận cho Garden thôi. Ba agent còn lại vẫn chờ.'],
  ]
  it.each(SAYS)('an order: "%s", for %i of them, goes to %j: "%s"', async (words, n, whom, says) => {
    await again(n); await people(); await KINDS.gone()
    expect([await say(words), got()]).toEqual([says, whom])
  })
  it.each(SAYS)('a question of theirs: "%s", for %i of them, goes to %j: "%s"', async (words, n, whom, says) => {
    await again(n); await people(); await KINDS.asked(DELETE[0], [...DELETE[1]]); lasts = true; await say(n > 2 ? 'Yes, all of them.' : 'Yes, Garden and Kitchen.')
    expect(got()).toEqual([])
    expect([await say(words), got()]).toEqual([says, whom])
    expect(decisions.open().flatMap((d) => [d.agent, ...d.also?.map(({ agent }) => agent) ?? []]).length).toBe(n - whom.length)
  })
  it('an order waits for the others: the next names one of them, or all that are left, and none gets it twice', async () => {
    await again(4); await people(); await KINDS.gone(); await say('Yes, Garden.')
    expect([await say('Yes, Shop.'), got()]).toEqual(['Only Shop has your go-ahead. The other two are still waiting.', ['Garden', 'Shop']])
    await say('Yes, Kitchen and Attic.')
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name).sort()).toEqual(['Attic', 'Garden', 'Kitchen', 'Shop'])
  })
  it('a bare yes, or a no, sends the others nothing', async () => {
    for (const words of ['Yes.', 'No.', 'No, all of them.']) { await again(4); await people(); await KINDS.gone(); await say('Yes, Garden.'); await say(words); expect(got(), words).toEqual(['Garden']) }
  })
  it('a bare yes to who still waits is read back for these, and goes with the next', async () => {
    await again(4); await people(); await KINDS.gone(); await say('Yes, Garden.')
    const back = await say('Yes.')
    expect([got(), back.endsWith('?'), back.includes('Garden'), back.includes('Shop')], back).toEqual([['Garden'], true, false, true])
    await say('Yes.')
    expect(devices.sends.map(({ agentId }) => reader.agent(agentId)!.name).sort()).toEqual(['Attic', 'Garden', 'Kitchen', 'Shop'])
  })
  it('one that did not get it is not said to do it', async () => {
    await again(4); await people(); await KINDS.gone(); devices.taking = async () => ({ ok: false }) as never
    expect(await say('Yes, Garden.')).not.toContain('does it')
  })
  it.each(['Yes, Garden.', 'Ừ, Garden.'])('at home "%s" is read back for that one first', async (words) => {
    await again(4); await KINDS.gone()
    const back = await say(words)
    expect([got(), back.includes('Garden'), back.includes('Kitchen')], back).toEqual([[], true, false])
    await say('Yes.'); expect(got()).toEqual(['Garden'])
  })
})
it('with people about a bare yes is for all of them', async () => { await again(4); await people(); await KINDS.many(); await say('Yes.'); expect(got()).toEqual(but(4)) })
it('one that nobody asked about is not told', async () => { await again(4); await KINDS.gone(); await say('Yes, only for Tower.'); expect(got()).toEqual([]) })
/** A word of theirs that is an agent's name too, and no word of whom it is for. */
it.each(['Yes, only the garden page.', 'Yes, but not the garden page.', 'Ừ, chỉ trang Garden cũ thôi.'].flatMap((words) => [1, 2, 4].map((n): [string, number] => [words, n])))('"%s" narrows what is done, and does not go as a plain yes, for %i of them', async (words, n) => {
  await again(n); await KINDS.gone()
  const back = await say(words)
  expect(got(), back).toEqual([])
})
it('a name that the order itself holds may be a part of it: nothing goes, and it is asked back', async () => {
  await again(3); lasts = true; order = 'Delete the garden drafts.'; await say('Tell them to delete the garden drafts.')
  const back = await say('Yes, only the garden.')
  expect([got(), back.endsWith('?')], back).toEqual([[], true])
})

describe('an offer of Chief\'s for one agent, and they say who else', () => {
  /** Garden and Kitchen are spoken of, and Chief offers it for Garden alone. */
  const offers = async (isVi = false): Promise<void> => {
    await again(4); for (const one of all) reader.write(one, 'agent', 'The first page is done.')
    wrote = isVi ? '<say>Cả hai còn dùng khung cũ.</say><offer to="Garden">Đổi sang khung mới.</offer>' : '<say>Both still have the old frame.</say><offer to="Garden">Take the new frame.</offer>'
    const said = await say(isVi ? 'Garden với Kitchen còn dùng khung cũ.' : 'Garden and Kitchen still have the old frame.')
    expect(said).toMatch(/Garden.*\?/u)
    wrote = '<say></say>'
  }
  it.each([['Tell both to take the new frame.', false], ['Tell them to take the new frame.', false], ['Yes, tell both of them.', false], ['Kêu tụi nó đổi sang khung mới đi.', true], ['Ừ, bảo cả hai đổi luôn đi.', true], ['Bảo hai đứa nó đổi khung mới đi.', true]])('"%s" is no yes for that one alone: the two get it', async (words, isVi) => {
    await offers(isVi); picks = ['Garden', 'Kitchen']; order = isVi ? 'Đổi sang khung mới.' : 'Take the new frame.'
    await say(words)
    expect(got()).toEqual(['Garden', 'Kitchen'])
  })
  it.each([['Tell everyone to take the new frame.', false], ['Bảo cả nhóm đổi sang khung mới đi.', true]])('nor is "%s": all of them get it', async (words, isVi) => {
    await offers(isVi); order = isVi ? 'Đổi sang khung mới.' : 'Take the new frame.'
    await say(words)
    expect(got()).toEqual(but(4))
  })
  it.each([['Yes.', false], ['Yes, all of it.', false], ['Yes, do that.', false], ['Yes, tell them to go ahead.', false], ['Ừ, bảo nó đổi đi.', true], ['Ừ.', true]])('"%s" is a yes to it, for that one', async (words, isVi) => {
    await offers(isVi); await say(words)
    expect(got()).toEqual(['Garden'])
  })
})

it.each([['Tell those with the drafts to wait.', 'Garden and Kitchen, wait?', 'Wait.', 'Yes.'], ['Bảo mấy đứa có bản nháp chờ đi.', 'Garden với Kitchen chờ nhé?', 'Chờ.', 'Ừ.']])('what code does not know them by is asked, and never in a loop: "%s"', async (heard, question, message, yes) => {
  await again(4); wrote = `<say>${question}</say>`; picks = ['Garden', 'Kitchen']; order = message
  const said = [await say(heard)]
  expect(got()).toEqual([])
  for (let n = 0; n < 2 && !got().length; n++) { order = message; said.push(await say(yes)) }
  expect([got(), new Set(said).size], said.join(' | ')).toEqual([['Garden', 'Kitchen'], said.length])
})
it('the first two of those just told of get it at once', async () => {
  await again(4); for (const one of all) reader.write(one, 'agent', 'The first page is done.')
  wrote = '<say>Kitchen, Garden and Shop are at the frame.</say>'; await say('What is going on?')
  wrote = '<say>By noon, they think.</say>'; await say('Good to know.')
  wrote = '<say></say>'; picks = ['Kitchen', 'Garden']; order = 'Keep your notes short.'; await say('Tell the first two to keep their notes short.')
  expect(got()).toEqual(['Kitchen', 'Garden'])
})

describe('Chief asks only whom they mean, and they say yes', () => {
  /** The model asks, and has called nothing yet. */
  const onlyAsks = async (heard: string, question: string, message: string, yes: string): Promise<string> => { await again(4); wrote = `<say>${question}</say>`; await say(heard); picks = ['Garden', 'Kitchen']; order = message; return await say(yes) }
  const tongued = (heard: string): string => (/[ăâđêôơưàảãáạ]/iu.test(heard) ? 'Ừ.' : 'Yes.')
  const FIRST = 'Tell the first two to keep their notes short.', KEEP = 'Keep your notes short.', DAU = 'Bảo hai đứa đầu ghi chú ngắn thôi.', NGAN = 'Ghi chú ngắn thôi.'
  const asks = async (heard: string, question: string, message: string, yes: string, whom = ['Garden', 'Kitchen']): Promise<string> => {
    await again(4); wrote = `<say>${question}</say>`; picks = whom; order = message; await say(heard)
    expect(got()).toEqual([])
    order = message
    return await say(yes)
  }
  it.each([
    [FIRST, 'Did you mean Garden and Kitchen?', KEEP, 'Yes.'], [FIRST, 'Garden and Kitchen, or just one of them?', KEEP, 'Yes.'], [FIRST, 'Garden and Kitchen, both of them, keep their notes short?', KEEP, 'Yes.'], [FIRST, 'Is that for Garden and Kitchen?', KEEP, 'Yes.'],
    [DAU, 'Ý là Garden với Kitchen hả?', NGAN, 'Ừ.'], [DAU, 'Hai đứa đầu là Garden và Kitchen, hay chỉ một trong hai?', NGAN, 'Ừ.'], ['Kêu tụi nó ghi chú ngắn thôi.', '"Tụi nó" là Garden và Kitchen, hay chỉ một trong hai?', NGAN, 'Ừ.'],
  ])('"%s", "%s": it goes at the first yes', async (heard, question, message, yes) => {
    await asks(heard, question, message, yes)
    expect(got()).toEqual(['Garden', 'Kitchen'])
  })
  // By a list of words it asked for something else where it was worded another way, and they were asked a second time (2026-12-31).
  const SO = 'Have those two do the same for the back page.', VAY = 'Nhờ hai đứa nó làm y vậy cho trang bìa.', SAME = 'Do the same for the back page.', Y_VAY = 'Làm y vậy cho trang bìa.'
  it.each([
    [VAY, 'Ý là cả Garden lẫn Kitchen, hay chỉ một trong hai?', Y_VAY, 'Ừ.'], [VAY, 'Ý là Garden với Kitchen hả?', Y_VAY, 'Đúng rồi.'], [SO, 'You mean Garden and Kitchen?', SAME, "That's right."],
    [SO, 'Do you mean both Garden and Kitchen, or only one of the two?', SAME, 'Yes.'],
  ])('however it was worded: "%s", "%s"', async (heard, question, message, yes) => {
    const said = await onlyAsks(heard, question, message, yes)
    expect([got().sort(), /^(?:Sent to|Told|Gửi cho|Đã nhắn) (?:Garden|Kitchen) (?:and|và) (?:Garden|Kitchen)/u.test(said)], said).toEqual([['Garden', 'Kitchen'], true])
  })
  // The same in another order of words, with "thì" and "nhé" that say nothing: the yes was turned down for these, and they were asked again (2027-01-01).
  describe('what is to be done stands in the question in other words of the same', () => {
    const SIX = 'The two of them can stop at six.', SAU = 'Hai đứa sáu giờ thì dừng nhé.'
    beforeAll(() => { isOrdered = true }); afterAll(() => { isOrdered = false })
    it.each([
      [SAU, 'Hai đứa nào dừng lúc sáu giờ, Garden và Kitchen?', 'Sáu giờ thì dừng nhé.', 'Ừ.'], ['Hai đứa nó sáu giờ thì dừng nha.', 'Garden với Kitchen dừng lúc sáu giờ hả?', 'Sáu giờ thì dừng nha.', 'Ừ.'],
      ['Both of them, stop at six.', 'Stop at six, Garden and Kitchen?', 'Stop at six.', 'Yes.'], [SIX, 'Which two should stop at six, Garden and Kitchen?', 'You can stop at six.', 'Yes.'],
    ])('"%s", "%s": it goes at the first yes', async (heard, question, message, yes) => {
      const said = await onlyAsks(heard, question, message, yes)
      expect(got().sort(), said).toEqual(['Garden', 'Kitchen'])
    })
    it.each([[SAU, 'Hai đứa dừng lúc bảy giờ, Garden và Kitchen?', 'Sáu giờ thì dừng nhé.'], [SIX, 'Stop at seven, Garden and Kitchen?', 'You can stop at six.'], [SAU, 'Hai đứa làm tiếp lúc sáu giờ, Garden và Kitchen?', 'Sáu giờ thì dừng nhé.'], [SIX, 'Should Garden and Kitchen start at six?', 'You can stop at six.']])('but nothing goes by a yes to another hour or another act: "%s", "%s"', async (heard, question, message) => {
      await onlyAsks(heard, question, message, tongued(heard)); expect(got()).toEqual([])
    })
  })
  it.each([[SO, 'Should Garden and Kitchen recolour the front page instead?', SAME], [VAY, 'Garden với Kitchen xoá trang cũ luôn nhé?', Y_VAY], [VAY, 'Không phải Garden với Kitchen hả?', Y_VAY], [SO, 'Should I stop Garden and Kitchen?', SAME], [SO, 'So I tell Garden and Kitchen to delete the old page?', SAME], [SO, 'Leave Garden and Kitchen out of it?', SAME], [SO, 'Garden and Kitchen, on Monday?', SAME], [VAY, 'Dừng Garden với Kitchen hả?', Y_VAY]])('and nothing goes by a yes to another act, or to a not: "%s", "%s"', async (heard, question, message) => {
    await onlyAsks(heard, question, message, tongued(heard))
    expect(got()).toEqual([])
  })
  it.each([[VAY, 'Hôm nay Garden với Kitchen làm nhanh ghê.', Y_VAY], ['Tell both of them to do the same for the back page.', 'Garden and Kitchen were quick today.', SAME], [SO, 'Garden and Kitchen were quick today.', SAME]])('"%s": it is those whom they named just before, also to somebody else, and nothing is asked', async (heard, remark, message) => {
    await again(4); await people(); odds = -5; expect(await say(remark)).toBe(''); odds = 4
    wrote = '<say>Which two do you mean?</say>'; picks = ['Garden', 'Kitchen']; order = message; const said = await say(heard)
    expect([got(), said.includes('?')], said).toEqual([['Garden', 'Kitchen'], false])
    expect(asked.at(-1)).toMatch(/Garden and Kitchen, whom they just named: do not ask/)
  })
  // The model asked "is that Garden and Kitchen, or all six?" two times of five, of two that they had named a moment ago (2027-01-01).
  it.each([
    ['What are Garden and Kitchen doing?', 'The two of them can stop at six.'], ['Garden với Kitchen đang làm gì?', 'Hai đứa sáu giờ thì dừng nhé.'], ['Tell Garden and Kitchen to use the new name.', 'Tell them to rest at five.'], ['Nói Garden và Kitchen dùng tên mới.', 'Bảo tụi nó năm giờ nghỉ.'],
    ['I want to talk about Garden, Kitchen and Shop.', 'Tell the first two to keep their notes short.'], ['Anh muốn nói về Garden, Kitchen với Shop.', 'Bảo hai đứa đầu ghi chú ngắn thôi.'],
  ])('"%s" "%s": the model is told which two these are', async (first, heard) => {
    await again(5); wrote = '<say>I see.</say>'; if (/^(?:Tell|Nói)/u.test(first)) { picks = ['Garden', 'Kitchen']; order = 'Use the new name.' }
    await say(first); const from = asked.length; await say(heard)
    expect(asked.slice(from).join('\n')).toMatch(/(?:are|is for) Garden and Kitchen[^\n]*do not ask/)
  })
  it.each([['Garden, Kitchen and Shop are slow.', 'Tell them both to stop at six.'], ['What is Garden doing?', 'The two of them can stop at six.']])('and nothing of it where it may be others: "%s" "%s"', async (first, heard) => {
    await again(5); wrote = '<say>I see.</say>'; await say(first); const from = asked.length; await say(heard)
    expect(asked.slice(from).join('\n')).not.toMatch(/(?:are|is for) Garden and Kitchen[^\n]*do not ask/)
  })
  it.each([['Garden and Kitchen, not Shop?', ['Garden', 'Kitchen']], ['You mean Kitchen, not Garden?', ['Kitchen']]])('and who is left out behind them takes nothing from that yes: "%s"', async (question, whom) => {
    await again(4); wrote = `<say>${question}</say>`; await say(whom.length > 1 ? 'Tell both of them to go on.' : 'Tell the other one to go on.'); await say('Yes.')
    expect(got().sort()).toEqual(whom)
  })
  // What is said in the room is weak news of whom they mean: of others whom Chief just spoke of, only they can say which.
  const QUICK = 'Garden and Kitchen were quick today.', SAVE = 'Save the page.'
  const remarked = async (remark: string, told: string, loud?: number): Promise<void> => {
    await again(4); await people(); for (const one of all.slice(2)) reader.write(one, 'agent', 'The first page is done.'); talk.line({ touch: 'talk' }); wrote = `<say>${told || 'Nothing new.'}</say>`; await say('Who is done?')
    odds = -5; expect(await say(remark, loud)).toBe(''); odds = 4; wrote = '<say>Which ones do you mean?</say>'
  }
  it.each([['Shop and Attic are done.', 'Tell both of them to save the page.', ['Garden', 'Kitchen']], ['Shop and Attic are done.', 'Tell both of them to save the page.', ['Shop', 'Attic']]])('"%s", and two others named in the room: "%s" is asked about, also where the model picks %s', async (told, heard, whom) => {
    await remarked(QUICK, told); picks = whom; order = SAVE; const said = await say(heard)
    expect([got(), said.includes('?')], said).toEqual([[], true])
    expect(asked.at(-1)).not.toMatch(/do not ask/)
  })
  it('"them" after one whom Chief told of is still that one', async () => {
    await remarked(QUICK, 'Shop is done.'); picks = ['Shop']; order = SAVE; await say('Tell them to save the page.')
    expect(got()).toEqual(['Shop'])
  })
  it.each([['we painted the kitchen and dug up the garden last week'], ['I never use Garden or Kitchen for that.'], ['Garden or Kitchen could do that.'], ['Garden and Kitchen are not quick today.'], [QUICK, -48]] as [string, number?][])('"%s" names nobody for them: it is those whom Chief told of', async (remark, loud) => {
    await remarked(remark, 'Shop and Attic are done.', loud); picks = ['Shop', 'Attic']; order = SAVE; await say('Tell both of them to save the page.')
    expect(got().sort()).toEqual(['Attic', 'Shop'])
  })
  it.each([['Which two, Shop or Attic?', 'Both.'], ['Did you mean Shop and Attic?', 'Yes.']])('and no answer to "%s" is turned by it: "%s"', async (question, answer) => {
    await again(4); await people(); wrote = `<say>${question}</say>`; await say('Tell both of them to save the page.')
    odds = -5; await say(QUICK); odds = 4; picks = ['Shop', 'Attic']; order = SAVE; await say(answer)
    expect(got().sort()).toEqual(['Attic', 'Shop'])
  })
  it('and one of these two alone is told: they hear that the other got nothing', async () => {
    await remarked(QUICK, ''); wrote = '<say></say>'; picks = ['Garden']; order = SAVE; const said = await say('Tell both of them to save the page.')
    expect([got(), `${said} ${asked.at(-1)}`.includes('Kitchen')], said).toEqual([['Garden'], true])
  })
  it('and of a remark nothing else is taken: it is no order, and older than what they told Chief since it counts for nobody', async () => {
    await again(4); await people(); odds = -5; await say('Garden and Kitchen should delete the old drafts.'); odds = 4
    picks = ['Garden', 'Kitchen']; order = 'Delete the old drafts.'; await say('Good to know.')
    expect(got()).toEqual([])
    wrote = '<say>Shop and Attic are done.</say>'; await say('Who is done?')
    wrote = '<say></say>'; picks = ['Garden', 'Kitchen']; order = SAME; await say('Tell both of them to do the same for the back page.')
    expect(got()).toEqual([])
  })
  it.each([
    ['Bảo Garden nghỉ chút, còn đứa kia làm tiếp đi.', 'Đứa kia là Kitchen đúng không?', 'Làm tiếp đi.', 'Ừ.'], ['Bảo đứa kia làm tiếp đi.', 'Là Kitchen phải không?', 'Làm tiếp đi.', 'Đúng rồi.'], ['Tell the other one to go on.', 'The other one is Kitchen, right?', 'Go on.', 'Yes.'], ['Tell the other one to go on.', "That's Kitchen, isn't it?", 'Go on.', 'Yes.'], ['Tell the other one to wait.', 'Is that Kitchen?', 'Wait.', 'Yes.'], ['Bảo đứa kia chờ đi.', 'Là Kitchen phải không?', 'Chờ.', 'Ừ.'],
  ])('and so for one: "%s", "%s"', async (heard, question, message, yes) => {
    await again(4); wrote = `<say>${question}</say>`; await say(heard)
    expect(got()).toEqual([])
    picks = ['Kitchen']; order = message; await say(yes)
    expect(got()).toEqual(['Kitchen'])
  })
  it.each([
    ['Bảo Garden nghỉ chút, còn đứa kia làm tiếp đi.', 'Nghỉ chút.', 'Đứa kia là Kitchen đúng không?', 'Làm tiếp.', 'Ừ.'], ['Tell Garden to rest and the other one to go on.', 'Rest.', 'The other one is Kitchen, right?', 'Go on.', 'Yes.'],
    ['Tell Garden to rest and the other one to wait.', 'Rest.', 'The other one is Kitchen, right?', 'Wait.', 'Yes.'], ['Tell Garden to rest and the other one to wait.', 'Rest.', 'Is that Kitchen?', 'Wait.', 'Yes.'], ['Bảo Garden nghỉ chút, còn đứa kia chờ đi.', 'Nghỉ chút.', 'Đứa kia là Kitchen đúng không?', 'Chờ.', 'Ừ.'],
    ['Tell Garden to rest and the other one to go on.', 'Rest.', 'Which of them is the other one?', 'Go on.', 'Kitchen.'], ['Bảo Garden nghỉ chút, còn đứa kia làm tiếp đi.', 'Nghỉ chút.', 'Đứa nào vậy?', 'Làm tiếp.', 'Kitchen.'],
  ])('"%s", with the first part gone: a yes to whom the other is sends what waited for it', async (heard, first, question, message, yes) => {
    await again(4); wrote = `<say>${question}</say>`; picks = ['Garden']; order = first; await say(heard)
    expect(got()).toEqual(['Garden'])
    picks = ['Kitchen']; order = message; await say(yes)
    expect(got()).toEqual(['Garden', 'Kitchen'])
  })
  it('a limit that stood beside whom it is for is still not lost by that yes', async () => {
    await again(4); wrote = '<say>Is that Kitchen?</say>'; await say('Tell the other one to wait until noon.')
    picks = ['Kitchen']; order = 'Wait.'; await say('Yes.')
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text.split('\n')[0]])).toEqual([['Kitchen', 'Wait until noon.']])
  })
  it('what waits of an order is not kept with a question about something else', async () => {
    await again(4); wrote = '<say>Kitchen asks: should it keep the old map?</say>'; picks = ['Garden']; order = 'Rest.'; await say('Tell Garden to rest, Kitchen is still busy.')
    picks = ['Kitchen']; order = 'Kitchen is still busy.'; await say('Yes.')
    expect(got()).toEqual(['Garden'])
  })
  it.each([
    ['one more is named', FIRST, 'Did you mean Garden, Kitchen or Shop?', KEEP], ['one of those it would go to is not', FIRST, 'Did you mean Garden?', KEEP], ['it asks for something else', FIRST, 'Should Garden and Kitchen delete their notes?', KEEP],
    ['the message is another one', FIRST, 'Did you mean Garden and Kitchen?', 'Delete your notes.'], ['the message leaves out their limit', 'Tell the first two to print the notes, but not before Monday.', 'Did you mean Garden and Kitchen?', 'Print the notes.'],
  ])('and nothing goes where %s', async (_, heard, question, message) => {
    await asks(heard, question, message, 'Yes.')
    expect(got()).toEqual([])
  })
})

describe('what they want to talk about is not left as it is', () => {
  it.each([
    ['I want to talk about Kitchen, Garden and Shop.', 'What about Kitchen, Garden and Shop?', 'Tell the first two to keep their notes short.', 'Keep your notes short.'], ['Let me talk about Kitchen, Garden and Shop.', 'What about them?', 'Tell the first two to keep their notes short.', 'Keep your notes short.'],
    ['I want to go over Kitchen, Garden and Shop.', 'Which one first?', 'Tell the first two to keep their notes short.', 'Keep your notes short.'], ['Để tôi nói về Kitchen, Garden với Shop.', 'Ba agent đó sao?', 'Bảo hai đứa đầu ghi chú ngắn thôi.', 'Ghi chú ngắn thôi.'],
  ])('"%s": Chief answers it, and "the first two" are known', async (about, answer, heard, message) => {
    await again(4); wrote = `<say>${answer}</say>`
    expect(await say(about)).toBe(answer)
    wrote = '<say></say>'; picks = ['Kitchen', 'Garden']; order = message; await say(heard)
    expect(got()).toEqual(['Kitchen', 'Garden'])
  })
  it.each(['I want to talk to Ben first.', "I'll talk about it with Ben.", 'I want to read it first.', 'Để tôi nói chuyện với Ben đã.'])('"%s" leaves it', (words) => { expect(leavesAsIs(words, true)).toBe(true) })
})

// "Đứa kia là Cau đúng không?" "Ừ.": no small model answered, the model only took note, and nobody was told (2026-12-31).
describe('Chief asked only whom, and their yes sends the order with no model at all', () => {
  const NOTED = { en: 'Noted.', vi: 'Ghi nhận rồi.' }
  const went = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]!}`)
  const asks = async (heard: string, question: string, yes: string, first?: { to: string; message: string }): Promise<string> => {
    await again(4); wrote = `<say>${question}</say>`
    if (first) { picks = [first.to]; order = first.message }
    await say(heard)
    expect(went()).toEqual(first ? [`${first.to}: ${first.message}`] : [])
    isDown = true; order = ''; picks = undefined; wrote = `<say>${/^(?:yes|yeah|no|right)/iu.test(yes) ? NOTED.en : NOTED.vi}</say>`
    return await say(yes)
  }
  it.each([
    ['Bảo Garden nghỉ chút, còn đứa kia làm tiếp đi.', { to: 'Garden', message: 'Nghỉ chút.' }, 'Đứa kia là Kitchen đúng không?', 'Ừ.', ['Garden: Nghỉ chút.', 'Kitchen: Làm tiếp đi.']],
    ['Tell Garden to rest and the other one to go on.', { to: 'Garden', message: 'Rest.' }, 'The other one is Kitchen, right?', 'Yes.', ['Garden: Rest.', 'Kitchen: Go on.']],
    ['Tell the other one to use the new colour.', undefined, 'The other one is Kitchen, right?', 'Yes.', ['Kitchen: Use the new colour.']],
    ['kêu tụi nó dùng màu mới đi', undefined, 'Gửi cho cả Garden lẫn Kitchen, hay chỉ một trong hai?', 'Ừ.', ['Garden: Dùng màu mới đi.', 'Kitchen: Dùng màu mới đi.']],
    ['Ask both of them to use the new colour.', undefined, 'Send that to both Garden and Kitchen, or only one of them?', 'Yes.', ['Garden: Use the new colour.', 'Kitchen: Use the new colour.']],
    ['Nhờ hai đứa nó làm y vậy cho trang sau.', undefined, 'Garden và Kitchen, cả hai đứa đều làm trang sau à?', 'Ừ.', ['Garden: Làm y vậy cho trang sau.', 'Kitchen: Làm y vậy cho trang sau.']],
  ])('"%s", %o, "%s" "%s"', async (heard, first, question, yes, all) => {
    const said = await asks(heard, question, yes, first)
    expect(went().sort(), said).toEqual(all)
    expect(said).not.toMatch(/noted|ghi nhận/iu)
  })
  it.each([
    ['a no', 'Tell the other one to use the new colour.', 'The other one is Kitchen, right?', 'No.'], ['it asks which', 'Tell the other one to use the new colour.', 'Is that Garden or Kitchen?', 'Yes.'], ['a no, in Vietnamese', 'kêu đứa kia dùng màu mới đi', 'Đứa kia là Kitchen đúng không?', 'Không.'],
    ['it asks of something else', 'Tell the other one to use the new colour.', 'Should Kitchen delete the old colour?', 'Yes.'], ['they had ordered nothing', 'The other one looks nice.', 'The other one is Kitchen, right?', 'Yes.'], ['they had said not to', "Don't tell the other one yet.", 'The other one is Kitchen, right?', 'Yes.'],
  ])('and nothing goes where %s', async (_, heard, question, yes) => {
    await asks(heard, question, yes)
    expect(went()).toEqual([])
  })
  it('and what cannot be taken back is read back whole first', async () => {
    lasts = true
    await again(4); lasts = true; wrote = '<say>The other one is Kitchen, right?</say>'; await say('Tell the other one to delete the old drafts.')
    order = ''; wrote = '<say>Noted.</say>'
    expect(await say('Yes.')).toMatch(/Kitchen.*delete the old drafts/iu)
    expect(went()).toEqual([])
  })
})
