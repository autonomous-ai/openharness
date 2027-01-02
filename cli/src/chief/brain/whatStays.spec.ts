/** What they say is to stay of a delete that is open stands in all that is read back and sent of it, until they take it back. Offered as an order of its own it was gone with their next words: "the others can all go"
 *  went without it (2027-01-02). Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Calls } from './session.js'
import { takesRest } from './someStay.js'
import { openTalk, type Talk } from './talk.js'
import type { Answering } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

type Does = (turn: Answering) => Promise<unknown>
/** What the model says, what it offers Attic, and what it calls. */
interface Turn { heard: string; says?: string; offers?: string; does?: Does }
let judge: (() => boolean) | undefined, writes: Turn, clock: number, voices: number, reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, attic: ChiefAgent
beforeEach(async () => {
  clock = Date.now(); voices = 0; judge = undefined
  const now = (): number => clock, book = new Book(folder(), now); reader = new FakeReader(now); devices = new FakeDevices()
  ;[attic] = ['Attic', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => (/^(?:Keep|Để lại|Giữ lại)/u.test(chosen) ? false : undefined), picks: async () => undefined, settles: async () => 'send' })
  const modes = openMode(book); modes.set('advice')
  const isYes = (heard: string): boolean => /^(?:Yes|Ừ)\.$/u.test(heard)
  talk = openTalk({ book, modes, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, touches: async () => judge?.() ?? true, reads: async ({ d, heard }) => ({ options: d.options.map((_, at) => (at === 0 && isYes(heard) ? 0.99 : 0)), ways: { own: 0, later: 0, over: 0, else: isYes(heard) ? 0 : 0.2 } }), session: { ask: async (text: string, { signal, onCalls }: { signal?: AbortSignal; onCalls?: (calls: Calls) => void } = {}) => {
    onCalls?.({ all: [], whole: Promise.resolve(), begun: 0 } as unknown as Calls)
    const off = new Promise<never>((_, no) => { signal?.addEventListener('abort', () => no(new Error('dropped')), { once: true }) })
    const turn = talk.turn() as Answering | undefined
    await Promise.race([(async () => { if (turn && writes.does && (!turn.mayAct || await turn.mayAct)) await writes.does(turn) })(), off])
    return { text: `<say>${writes.says ?? ''}</say>${writes.offers ? `<offer code="${/code="(\w+)"/u.exec(text)?.[1]}" to="Attic">${writes.offers}</offer>` : ''}`, tokens: 1 }
  }, close: async () => {} }, log: () => {}, now })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (turn: Turn): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1), id = `v${++voices}`
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000; writes = turn
  talk.line({ perhaps: { id, text: turn.heard } })
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done))
  talk.line({ heard: { id, text: turn.heard } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/gu, '')).join(' ')
}
const went = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
const EN = 'Delete the 9 old photo folders?', VI = 'Xóa 9 thư mục ảnh cũ nhé?'
const asked = async (spoken: string, options = spoken === EN ? ['Yes', 'No'] : ['Có', 'Không']): Promise<void> => {
  const { id } = decisions.add({ kind: 'other', agent: attic.id, message: reader.write(attic, 'agent', spoken).n, question: spoken, spoken, options, facts: [], pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: id })
  await devices.until(() => devices.clips.length > from)
}
const tell = (message: string): Does => (turn) => delivery.tell(turn, { agents: ['Attic'], message, words: turn.heard })
const decide: Does = (turn) => delivery.decide(turn, { decision: decisions.open()[0]!.id, words: turn.heard })

describe('what stays of a delete that is open', () => {
  const MUM = 'Mum still needs the wedding pictures.', ME = 'Mẹ còn cần ảnh cưới.'
  const LIMITS: Array<[question: string, limit: Turn]> = [
    [EN, { heard: MUM, says: 'So the wedding pictures stay.', offers: "Mum still needs the wedding pictures, don't delete those." }], [EN, { heard: MUM, offers: 'Keep the wedding pictures.' }], [EN, { heard: MUM, says: 'So the wedding pictures stay.' }],
    [VI, { heard: ME, says: 'Vậy để lại ảnh cưới, chỉ xóa những thư mục còn lại thôi.', offers: 'Mẹ còn cần ảnh cưới, đừng xóa ảnh cưới.' }], [VI, { heard: ME, says: 'Vậy để lại ảnh cưới nhé.', offers: 'Đừng xóa ảnh cưới, mẹ còn cần.' }], [VI, { heard: ME, says: 'Vậy để lại ảnh cưới nhé.' }],
  ]
  const OTHERS: Array<[question: string, others: string]> = [[EN, 'The others can all go.'], [EN, 'Delete the rest.'], [EN, 'Tell Attic the others can go.'], [VI, 'Mấy tấm khác thì bỏ hết.'], [VI, 'Còn lại xóa hết đi.']]
  const HOW: Array<[how: string, does: (heard: string) => Partial<Turn>]> = [['decides', () => ({ does: decide })], ['tells', (heard) => ({ does: tell(heard) })], ['offers', (heard) => ({ offers: heard })], ['only speaks', () => ({ says: 'Okay.' })]]
  it.each(LIMITS.flatMap(([question, limit]) => OTHERS.filter(([of]) => of === question).flatMap(([, others]) => HOW.map(([how, does]): [string, string, string, Turn, Partial<Turn>] => [limit.offers ?? 'nothing', others, how, limit, does(others)]))))('offered "%s", then "%s", and the model %s: what goes names it', async (_, others, __, limit, does) => {
    await asked(limit.heard === MUM ? EN : VI)
    const isVi = limit.heard !== MUM, its = isVi ? /ảnh cưới/u : /wedding/u
    await say(limit)
    const back = await say({ heard: others, ...does })
    expect([went(), back, its.test(back), back.endsWith('?')]).toEqual([[], back, true, true])
    await say({ heard: isVi ? 'Ừ.' : 'Yes.' })
    expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  it.each(LIMITS.slice(0, 2).concat(LIMITS.slice(3, 5)))('"%s": what is to stay is no order of its own, but in the one read-back of the delete', async (question, limit) => {
    await asked(question)
    const back = await say(limit)
    expect(back).toMatch(question === EN ? /^(?:So the wedding pictures stay\. )?Should I ask Attic to delete the 9 old photo folders.*wedding/u : /^(?:Vậy .* )?Bảo Attic xóa 9 thư mục ảnh cũ.*ảnh cưới/u)
    await say({ heard: question === EN ? 'Yes.' : 'Ừ.' })
    expect([went().length, decisions.open()]).toEqual([1, []])
  })
  it.each([[EN, 'The others can all go.', 'Which ones should stay?', 'The wedding ones.', 'Yes.', /wedding/u], [VI, 'Mấy tấm khác thì bỏ hết.', 'Giữ lại cái nào?', 'Ảnh cưới.', 'Ừ.', /ảnh cưới/u]] as const)('"%s" "%s", and nobody said beside what: they are asked', async (question, others, asks, stays, yes, its) => {
    await asked(question)
    expect(await say({ heard: others, does: decide })).toBe(asks)
    expect(went()).toEqual([])
    expect(await say({ heard: stays })).toMatch(its)
    await say({ heard: yes })
    expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  // No rule knows the first for a limit: what was made of both took the others again, and was made anew without end, until the process was gone (2027-01-02).
  const LOOSE: Array<[question: string, beside: string, others: string, its: RegExp]> = [[EN, 'Ben asked for a copy of the ski trip.', 'The others can all go.', /ski trip/u], [EN, 'Our dog is in the snow folder.', 'Delete the rest.', /snow folder/u], [VI, 'Con chó ở trong thư mục tuyết.', 'Mấy tấm khác thì bỏ hết.', /tuyết/u]]
  it.each(LOOSE.flatMap(([question, beside, others, its]) => [beside, undefined].flatMap((offers) => HOW.map(([how, does]) => [beside, offers, others, how, question, does(others), its] as const))))('"%s", offered as "%s", then "%s", and the model %s: it is read back once, with that', async (beside, offers, others, _, question, does, its) => {
    await asked(question); await say({ heard: beside, ...(offers ? { offers } : { says: 'I see.' }) })
    const back = await say({ heard: others, ...does })
    expect([went(), back.match(new RegExp(its, 'gu'))?.length, back.endsWith('?')]).toEqual([[], 1, true])
    await say({ heard: question === EN ? 'Yes.' : 'Ừ.' })
    expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  // It can be put back, and is no delete for the rule of what cannot. What they want kept is lost by it all the same (2027-01-02).
  const AWAY: Array<[question: string, options: string[], beside: string, others: string, its: RegExp]> = [
    ['Remove the 12 old drafts from the page?', ['Yes', 'No'], 'Mum still needs the map one.', 'The others can all go.', /map/u], ['Remove the 12 old drafts from the page?', ['Remove them', 'Leave them'], 'Ben asked for a copy of the map one.', 'Delete the rest.', /map/u],
    ['Take down the 6 old posters?', ['Take them down', 'Leave them up'], 'Mum still needs the wedding one.', 'The others can all go.', /wedding/u], ['Throw out the 12 old drafts?', ['Yes', 'No'], 'Mum still needs the wedding one.', 'The others can go.', /wedding/u],
    ['Gỡ 12 bản nháp cũ khỏi trang nhé?', ['Có', 'Không'], 'Mẹ còn cần bản có ảnh cưới.', 'Mấy cái khác thì bỏ hết.', /ảnh cưới/u],
  ]
  it.each(AWAY.flatMap(([question, options, beside, others, its]) => [beside, undefined].flatMap((offers) => HOW.map(([how, does]) => [question, options, beside, offers, others, how, does(others), its] as const))))('"%s" %j takes them away too: "%s", offered as "%s", then "%s", and the model %s', async (question, options, beside, offers, others, _, does, its) => {
    await asked(question, options); await say({ heard: beside, ...(offers ? { offers } : { says: 'I see.' }) })
    const back = await say({ heard: others, ...does })
    expect([went(), its.test(back), back.endsWith('?'), back]).toEqual([[], true, true, back])
    await say({ heard: /[ưạấ]/u.test(others) ? 'Ừ.' : 'Yes.' })
    expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  it('"None." to that is all of it, and they are not asked again', async () => {
    await asked(EN)
    await say({ heard: 'Delete the rest.', does: decide })
    expect(await say({ heard: 'None.' })).toMatch(/Delete the 9 old photo folders/iu)
  })
  it('it is over once they take it back', async () => {
    await asked(EN)
    await say(LIMITS[0]![1]); await say({ heard: 'Delete all of them, the wedding pictures too.', does: decide })
    expect(await say({ heard: 'Yes.', does: decide })).not.toMatch(/keep the wedding|needs the wedding/u)
  })
  it('an order of theirs that was read back with what stays has it in the next one too', async () => {
    await say({ heard: 'Tell Attic to delete the old drafts, but keep the map.', does: tell('Delete the old drafts, but keep the map.') })
    expect([await say({ heard: 'Delete the rest.', does: tell('Delete the rest.') }), went()]).toEqual(['Should I ask Attic to delete the rest, but keep the map?', []])
  })
  const KEPT: Turn = { heard: 'Tell Attic to delete the old drafts, but keep the map.', does: tell('Delete the old drafts, but keep the map.') }, REST: Turn = { heard: 'Delete the rest.', does: tell('Delete the rest.') }
  it.each<[string, Turn[], number]>([
    ['it went with their yes', [KEPT, { heard: 'Yes.' }], 1], ['something small came in between', [KEPT, { heard: 'What is Docs doing?', says: 'Docs is done.' }], 0], ['that alone had gone', [{ heard: 'Tell Attic to keep the map.', does: tell('Keep the map.') }], 1],
    ['they had only said it', [{ heard: 'Mum still needs the map.', says: 'I see.' }], 0],
  ])('what was just said to stay is not asked again: %s', async (_, before, sent) => {
    for (const turn of before) await say(turn)
    const back = await say(REST)
    expect([went().length, back]).toEqual([sent, expect.stringMatching(/^Should I ask Attic to delete the rest, .*map\?$/u)])
    await say({ heard: 'Yes.' }); expect(went()[sent]).toMatch(/^Attic: Delete the rest, .*map/u)
  })
  it('what was said to stay for another one is none of it', async () => {
    await say({ heard: 'Tell Docs to keep the map.', does: (turn) => delivery.tell(turn, { agents: ['Docs'], message: 'Keep the map.', words: turn.heard }) })
    expect(await say({ heard: 'Tell Attic to delete the rest.', does: tell('Delete the rest.') })).toBe('Which ones should stay?')
  })
  it('with no question open they are asked what stays, once', async () => {
    expect(await say({ heard: 'Tell Attic to delete the rest of the drafts.', does: tell('Delete the rest of the drafts.') })).toBe('Which ones should stay?')
    expect(await say({ heard: 'The map.' })).toBe('Should I ask Attic to delete the rest of the drafts, but keep the map?')
  })
})
describe('a yes to what Chief said last', () => {
  const ITS = ['Xóa hết', 'Để lại'], OWN = ['Delete them', 'Keep them'], RECIPES = 'Delete the 12 old recipes?', CÔNG = 'Xóa 12 công thức nấu ăn cũ nhé?'
  it.each([
    [VI, ITS, 'Mấy tấm của ông nội ở trỏng.', 'Vậy thì để lại, không xóa.'], [VI, ITS, 'Mấy tấm của ông nội ở trỏng.', 'Vậy thì để lại, mấy tấm của ông nội nằm trong đó.'], [VI, ITS, 'Mấy tấm của ông nội ở trỏng.', 'Vậy thì giữ lại.'], [VI, ITS, 'Mấy tấm của ông nội ở trỏng.', 'Vậy để yên, không xóa cái nào.'],
    [EN, OWN, 'The ones of grandpa are in there.', 'Then they stay.'], [EN, OWN, 'The ones of grandpa are in there.', 'Then I keep them, grandpa is in there.'], [EN, OWN, 'The ones of grandpa are in there.', "Okay, I'll leave them."], [EN, OWN, 'The ones of grandpa are in there.', 'Then nothing gets deleted.'],
  ])('"%s" %j "%s" "%s": they agree to keep them, and that answer goes', async (question, options, beside, says) => {
    await asked(question, options); await say({ heard: beside, says })
    await say({ heard: question === EN ? 'Yes.' : 'Ừ.' })
    expect([went(), decisions.open()]).toEqual([[`Attic: ${options[1]}`], []])
  })
  it.each([[VI, ITS, 'Mấy tấm của ông nội ở trỏng.', 'Vậy thì để lại mấy tấm của ông nội.', /ông nội/u], [EN, OWN, 'The ones of grandpa are in there.', 'Then the ones of grandpa stay.', /grandpa/u]] as const)('"%s" %j "%s" "%s": a part of it stays, and the delete is read back with that', async (question, options, beside, says, its) => {
    await asked(question, [...options]); await say({ heard: beside, says })
    const back = await say({ heard: question === EN ? 'Yes.' : 'Ừ.' })
    expect([went(), back, its.test(back)]).toEqual([[], back, true])
  })
  it.each([
    [EN, ['Yes', 'No'], 'Mum still needs the wedding pictures.', 'Okay, that stays.', 'Yes.', /wedding/u], [EN, OWN, 'Mum still needs the wedding pictures.', "I'll keep those.", 'Go ahead.', /wedding/u],
    [VI, ITS, 'Mẹ còn cần ảnh cưới.', 'Vậy cái đó thì để lại.', 'Ừ.', /ảnh cưới/u], ['Remove the 12 old drafts from the page?', ['Yes', 'No'], 'Ben asked for a copy of the ski trip.', 'Okay.', 'Yes.', /ski trip/u],
  ] as const)('"%s" %j "%s" "%s" "%s": that one stays, and the yes is for the rest, with it', async (question, options, beside, says, yes, its) => {
    await asked(question, [...options]); await say({ heard: beside, says })
    const back = await say({ heard: yes }), more = its.test(back) ? '' : await say({ heard: question === VI ? 'Ừ.' : 'Yes.' })
    expect([went(), `${back} ${more}`]).toEqual([[], expect.stringMatching(its)])
    await say({ heard: question === VI ? 'Ừ.' : 'Yes.' }); expect(went()).toEqual([expect.stringMatching(its)])
  })
  it.each([[VI, ITS, 'Vậy cứ để đó đã.'], [VI, ITS, 'Vậy tạm giữ lại.'], [VI, ITS, 'Vậy chưa xóa cái nào cả.'], [EN, OWN, 'Then they stay for now.'], [EN, OWN, 'We leave them until tomorrow.']])('"%s" %j "%s" is for now: nothing goes, and it stays open', async (question, options, says) => {
    await asked(question, options); await say({ heard: question === EN ? 'The oven is still hot.' : 'Lò còn nóng.', says }); await say({ heard: question === EN ? 'Yes.' : 'Ừ.' })
    expect([went(), decisions.all().map(({ how }) => how)]).toEqual([[], ['later']])
  })
  const PIE = 'The neighbor is waiting for the pie.', CHÈ = 'Nhà hàng xóm đang chờ món chè.'
  it.each([
    [CÔNG, ['Xóa hết', 'Giữ lại'], CHÈ, 'Chuyện nhà hàng xóm thì mình chịu, còn 12 công thức cũ thì xóa hay để lại?', 'Ừ.'], [CÔNG, ['Có', 'Không'], CHÈ, 'Xóa luôn hay giữ lại?', 'Ừ.'], [RECIPES, ['Yes', 'No'], PIE, 'Delete them, or leave them?', 'Yes.'], [RECIPES, OWN, PIE, 'Should the old ones stay, or get deleted?', 'Yes.'],
  ])('"%s" %j "%s" "%s" "%s" picks neither: they are asked which, and nothing is read back', async (question, options, beside, says, yes) => {
    await asked(question, options); await say({ heard: beside, says })
    const back = await say({ heard: yes })
    expect([went(), decisions.open().length]).toEqual([[], 1]); expect(back).toMatch(/ (?:or|hay) .*\?$/u); expect(back).not.toMatch(/Should I ask|đúng không/u)
  })
  it.each([[RECIPES, ['Yes', 'No'], PIE, 'Delete them, or leave them?', 'Yes.'], [RECIPES, OWN, PIE, 'Delete them, or leave them?', 'Yes.'], [CÔNG, ['Xóa hết', 'Giữ lại'], CHÈ, 'Xóa hay để lại?', 'Ừ.']])('"%s" %j "%s" "%s", and "%s" twice: the one question comes back once, and then the whole delete is read back', async (question, options, beside, says, yes) => {
    await asked(question, options); await say({ heard: beside, says }); const which = await say({ heard: yes }), back = await say({ heard: yes }), its = new RegExp(beside.slice(1, -1), 'u')
    expect(which).toMatch(/ (?:or|hay) .*\?$/u); expect([went(), back]).toEqual([[], expect.stringMatching(question === CÔNG ? /^Bảo Attic xóa 12 công thức.*đúng không\?$/u : /^Should I ask Attic to delete the 12 old recipes/u)]); expect(back).toMatch(its)
    await say({ heard: yes }); expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  it.each([[CÔNG, ['Xóa hết', 'Giữ lại'], CHÈ, 'Chuyện đó thì mình chịu. Xóa 12 công thức cũ nhé?', 'Ừ.'], [RECIPES, OWN, PIE, 'The pie can wait a moment — delete the 12 old recipes?', 'Yes.'], [RECIPES, OWN, 'My sister still wants the pie.', 'Delete the 12 old recipes?', 'Yes.']])('"%s" %j "%s": somebody waits for a thing, and no judge leaves that out of what is read back and sent', async (question, options, beside, says, yes) => {
    judge = () => false; await asked(question, options); await say({ heard: beside, says })
    const its = new RegExp(beside.slice(1, -1), 'u'), back = await say({ heard: yes })
    expect([went(), its.test(back), back]).toEqual([[], true, back])
    await say({ heard: yes }); expect([went().length, its.test(went()[0] ?? '')]).toEqual([1, true])
  })
  it.each(['My knee still hurts.', 'I had noodles for lunch.', 'The soup is nearly ready.'])('"%s", which the judge is sure is of something else, is in neither', async (beside) => {
    judge = () => false; await asked(EN, OWN); await say({ heard: beside, says: 'I see. Delete the 9 old photo folders?' })
    expect(await say({ heard: 'Yes.' })).not.toMatch(/knee|noodles|soup/u); await say({ heard: 'Yes.' }); expect(went()).toEqual(['Attic: Delete them'])
  })
  it.each([[EN, 'Mum still needs the wedding one.', 'So keep the wedding one, then — shall I tell Attic that?', 'The other ones can all go.', 'Yes.'], [EN, 'Our dog is in the snow folder.', 'So keep the snow folder, then — delete the other eight?', 'Yes.', 'Yes.'], [VI, 'Con chó ở trong thư mục tuyết.', 'Vậy giữ thư mục tuyết, nhé — xóa tám cái kia?', 'Ừ.', 'Ừ.']])('"%s" "%s" "%s": no loose "and" stands behind what is kept', async (question, beside, says, then, yes) => {
    await asked(question); await say({ heard: beside, says })
    const back = await say({ heard: then, does: decide }); await say({ heard: yes })
    for (const one of [back, went()[0] ?? 'nothing went']) expect(one).toMatch(/(?:wedding one|snow folder|thư mục tuyết)(?:, đúng không)?\??$/u)
  })
})
it.each([
  ['Delete all the others.', true], ['The others can go.', true], ['Get rid of everything else.', true], ['Delete the rest, no hurry.', true], ['Mấy tấm khác thì bỏ hết.', true], ['Còn lại xóa hết.', true],
  ['Keep the wedding ones and delete the rest.', false], ['Delete everything else, but not the map.', false], ['Delete all but the map.', false], ['Trừ ảnh cưới ra, còn lại xóa hết.', false], ['Giữ ảnh cưới, mấy tấm khác thì bỏ hết.', false],
  ['Delete the other folder.', false], ['The rest can wait.', false], ['Xóa mấy tấm kia đi.', false], ['Delete the old drafts.', false],
])('"%s" takes the rest, and does not say what stays: %s', (words, is) => { expect(takesRest(words)).toBe(is) })
