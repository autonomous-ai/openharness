/** Once something was put to them about an agent, nothing more goes to it in that turn, whatever the model calls and whatever its words (deliver.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, docs: ChiefAgent, clock: number, voices: number, odds: number, weighs: (chosen: string) => boolean
/** What the model does with their words, and what it says. */
let model: (() => Promise<unknown>) | undefined, reply: string
const now = (): number => clock
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; weighs = () => false; model = undefined; reply = 'I see.'; isMessage = false
  const book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen, isNamed }) => isNamed === true || weighs(chosen), fits: async ({ message, said }) => (/close the shop/.test(message) && !/close/.test(said) ? 'more' : 'so') })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {}, now, whom: async () => odds, bears: async () => [] })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  for (let n = 0; n < 6; n++) await say('how is Docs')
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** Chief's last word is out, and a moment after it they have said this. */
const say = async (text: string, after = 2_000): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += after
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const ask = async (spoken: string, yes: string, no: string): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', spoken).n, question: spoken, options: [yes, no], facts: [], spoken, pick: 0, why: '', yes: 0, no: 1 })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`)
/** What the model calls, one after the other, and what each was answered. */
let told: boolean[] = []
/** They are calls of one message, as Claude Code runs them: one after the other. */
let isMessage = false
const calls = (...all: Array<{ decide: string; option?: string } | { tell: string; to?: string }>): void => {
  told = []
  model = async () => {
    const its = isMessage ? { all: all.map((one) => ({ name: 'tell' in one ? 'tell' : 'decide', input: {} })), whole: Promise.resolve(), begun: 0, over: 0, onOver: undefined as (() => void) | undefined } : undefined
    if (its) talk.turn()!.calls = its
    for (const one of all) {
      if (its && its.begun++) { its.over++; its.onOver?.() }
      const turn = talk.turn()
      if (!turn) return
      told.push(('tell' in one ? await delivery.tell(turn, { agents: [one.to ?? 'Docs'], message: one.tell, words: turn.heard }) : await delivery.decide(turn, { decision: one.decide, words: turn.heard, clear: true, ...(one.option && { option: one.option }) })).ok)
    }
    if (its) { its.over++; its.onOver?.() }
  }
}

/** What waits, its options, what they say, what the model tells the agent beside, and whether it cannot be taken back. */
const ROUND: Array<[asks: string, yes: string, no: string, says: string, tell: string, weighs: boolean]> = [
  ['Gừng có thể tóm tắt cuộc họp thành năm ý. Làm nhé?', 'Tóm tắt cuộc họp thành năm ý.', 'Không tóm tắt cuộc họp.', 'Làm đi, nhưng ba ý là đủ.', 'Tóm tắt cuộc họp đi, nhưng ba ý là đủ.', false],
  ['Bảng giá mới xong rồi. Đưa lên cho mọi người xem nhé?', 'Đưa bảng giá mới lên.', 'Chưa đưa lên.', 'Ừ, đưa đi, mà bỏ dòng cuối.', 'Bỏ dòng cuối.', true],
  ['The letter is ready. Mail it to all the members?', 'Mail the letter to all the members.', 'Keep it.', 'Do it, but leave out the last line.', 'Leave out the last line.', true],
]
describe('what was put to them is not sent another way', () => {
  it.each(ROUND)('"%s" (%s / %s), "%s": asked back, and "%s" does not go beside it', async (asks, yes, no, says, tell, isWeighty) => {
    const d = await ask(asks, yes, no)
    weighs = (chosen) => isWeighty && chosen !== tell; calls({ decide: d.id }, { tell }, { tell }, { decide: d.id, option: yes })
    expect(await say(says)).toMatch(/\?/)
    expect([told.includes(true), sent()]).toEqual([false, []])
  })
  it('an order that cannot be taken back, and then the same agent something small', async () => {
    calls({ tell: 'Delete the old drafts.' }, { tell: 'Use the short title.' })
    expect(await say('Tell Docs to delete the old drafts and use the short title.')).toMatch(/delete the old drafts/i)
    expect([told, sent()]).toEqual([[false, false], []])
  })
  it('an order, and then an answer to that agent', async () => {
    const d = await ask('The letter is ready. Use the short title?', 'Use the short title.', 'Keep the long title.')
    calls({ tell: 'Delete the old drafts.' }, { decide: d.id, option: d.options[0] })
    expect(await say('Yes, use the short title, and tell Docs to delete the old drafts.')).toMatch(/\?/)
    expect(sent().filter((one) => /delete/i.test(one))).toEqual([])
  })
})

describe('and what stays as it was', () => {
  it('another agent gets its order all the same', async () => {
    calls({ tell: 'Delete the old drafts.' }, { tell: 'Sort the list by town.', to: 'Shop' })
    expect(await say('Tell Docs to delete the old drafts, and tell Shop to sort the list by town.')).toMatch(/delete the old drafts/i)
    expect(sent()).toEqual(['Shop: Sort the list by town.'])
  })
  it.each([
    ['Tell Shop to sort the list by town and tell Docs to delete the old drafts.', 'Delete the old drafts.', 'Sort the list by town.'],
    ['Tell Docs to delete the old drafts. Then ask Shop to sort the list by town, please.', 'Take the old drafts out.', 'Sort the list by town.'],
    ['Bảo Docs xoá các bản nháp cũ, rồi nhờ Shop xếp danh sách theo thành phố.', 'Xoá các bản nháp cũ.', 'Xếp danh sách theo thành phố.'],
  ])('whichever comes first, and what is grave is asked by its own words: %s', async (words, grave, plain) => {
    calls({ tell: grave }, { tell: plain, to: 'Shop' })
    const said = await say(words)
    expect(said).toMatch(/\?$/)
    // "Then" may be "when that is done": where the model's call for it comes after the question, it is in there with the other.
    if (/Then|rồi/u.test(words)) return expect([said, /Docs.*Shop/u.test(said), sent()]).toEqual([said, true, []])
    expect(sent()).toEqual([`Shop: ${plain}`])
  })
  it('and they hear that it went, before they are asked about the other', async () => {
    isMessage = true
    for (const words of ['Tell Docs to delete the old drafts, and tell Shop to sort the list by town.', 'Tell Shop to sort the list by town, and tell Docs to delete the old drafts.']) {
      const both = [{ tell: 'Delete the old drafts.' }, { tell: 'Sort the list by town.', to: 'Shop' }]
      calls(...(words.startsWith('Tell Docs') ? both : both.toReversed()))
      expect(await say(words)).toMatch(/Shop.*[.!] .*Docs.*delete the old drafts\?$/)
      calls(); await say('No.')
    }
    expect(sent()).toEqual(['Shop: Sort the list by town.', 'Shop: Sort the list by town.'])
  })
  it('two that need their yes are read back together, and one yes sends each its own', async () => {
    isMessage = true
    calls({ tell: 'Delete the old drafts.' }, { tell: 'Delete the old photos.', to: 'Shop' })
    expect(await say('Tell Docs to delete the old drafts, and tell Shop to delete the old photos.')).toBe('Should I ask Docs to delete the old drafts, and Shop to delete the old photos?')
    calls(); await say('Yes.')
    expect(sent()).toEqual(['Docs: Delete the old drafts.', 'Shop: Delete the old photos.'])
  })
  it.each([
    ['Tell Docs to delete the old drafts, and tell Shop to do the same.', 'Do the same.'],
    ['Tell Docs to delete the old drafts, and tell Shop too.', 'Take the old drafts out.'],
    ['Tell Docs and tell Shop to delete the old drafts.', 'Take the old drafts out.'],
    ['Tell Docs to delete the old drafts. No wait, tell Shop instead.', 'Take the old drafts out.'],
    ['Tell Docs to delete the old drafts, and tell Shop the old photos.', 'Take the old photos out.'],
    ['Bảo Docs xoá các bản nháp cũ rồi bảo Shop làm y như vậy.', 'Làm y như vậy.'],
    ['Bảo Docs xoá các bản nháp cũ, rồi bảo cả Shop nữa.', 'Bỏ các bản nháp cũ.'],
  ])('one that only points back to what is grave waits for their yes as well: %s', async (words, tell) => {
    isMessage = true
    calls({ tell: 'Delete the old drafts.' }, { tell, to: 'Shop' })
    expect(await say(words)).toMatch(/\?$/)
    expect(sent()).toEqual([])
  })
  it.each(['Delete the old photos.', 'Sort the list by town.'])('of two for the same agent the other is asked right behind the answer to the first: %s', async (tell) => {
    isMessage = true
    calls({ tell: 'Delete the old drafts.' }, { tell })
    const all = [await say(`Tell Docs to delete the old drafts, and tell Docs to ${tell.toLowerCase()}`), await say('Yes.'), await say('Yes.')]
    expect([all, sent().length]).toEqual([['Should I ask Docs to delete the old drafts?', expect.stringContaining(`Should I ask Docs to ${tell.slice(0, -1).toLowerCase()}?`), expect.any(String)], 2])
  })
  it('what they are asked about already is no other thing, however often it is ordered', async () => {
    isMessage = true
    calls({ tell: 'Delete the old drafts.' }, { tell: 'Delete the old drafts' }, { tell: 'Please delete the old drafts now.' })
    expect(await say('Tell Docs to delete the old drafts, and once more, delete the old drafts.')).toBe('Should I ask Docs to delete the old drafts?')
  })
  it('one that is for both is asked about for both', async () => {
    calls({ tell: 'Take the old drafts out.', to: 'Shop' })
    await say('Tell Docs and Shop to delete the old drafts.')
    expect(sent()).toEqual([])
  })
  it('their yes to what was asked sends it, a turn later', async () => {
    calls({ tell: 'Delete the old drafts.' })
    await say('Tell Docs to delete the old drafts.')
    model = undefined; await say('Yes.')
    expect(sent()).toEqual(['Docs: Delete the old drafts.'])
  })
  it('a refusal that asks them nothing: the model says it right, and it goes', async () => {
    calls({ tell: 'Sort the list by town, and close the shop.' }, { tell: 'Sort the list by town.' })
    await say('Tell Docs to sort the list by town.')
    expect([told, sent()]).toEqual([[false, true], ['Docs: Sort the list by town.']])
  })
  it('two orders for one agent in one breath go both', async () => {
    calls({ tell: 'Sort the list by town.' }, { tell: 'Use the short title.' })
    await say('Tell Docs to sort the list by town and use the short title.')
    expect(sent()).toEqual(['Docs: Sort the list by town.', 'Docs: Use the short title.'])
  })
})

describe('one order of theirs goes to an agent once a turn, however the second call words it', () => {
  const PINS = ['Docs can sort the map pins by distance. Do it?', 'Sort the map pins by distance.', 'No'] as const, AND_SHOW = 'Yes, and show the distance next to each pin.'
  it.each(['Show the distance next to each pin.', 'Show the distance next to each map pin.', 'Next to each pin, show its distance.'])('their answer went with it, and "%s" is no second order', async (tell) => {
    const d = await ask(...PINS)
    calls({ decide: d.id }, { tell })
    await say(AND_SHOW)
    expect([told, sent()]).toEqual([[true, true], [expect.stringContaining('show the distance next to each pin')]])
  })
  it.each([
    ['Tell Docs to sort the list by town.', 'Sort the list by town.', 'Sort by town, the list.'],
    ['Bảo Docs xếp danh sách theo thành phố.', 'Xếp danh sách theo thành phố.', 'Xếp theo thành phố cái danh sách.'],
  ])('"%s" as two orders, "%s" and "%s": the first goes', async (says, first, second) => {
    calls({ tell: first }, { tell: second })
    await say(says)
    expect([told, sent()]).toEqual([[true, true], [`Docs: ${first}`]])
  })
  it('both called at the same moment: one goes', async () => {
    model = async () => { const turn = talk.turn()!; await Promise.all(['Sort the list by town.', 'Sort by town, the list.'].map((message) => delivery.tell(turn, { agents: ['Docs'], message, words: turn.heard }))) }
    await say('Tell Docs to sort the list by town.')
    expect(sent()).toEqual(['Docs: Sort the list by town.'])
  })
  it.each([
    ['Tell Docs to print page one and print page two.', 'Print page one.', 'Print page two.'],
    ['Tell Docs to run the tests, fix the list, and run the tests again.', 'Run the tests and fix the list.', 'Run the tests again.'],
    ['Tell Docs to sort the list by town and sort the shops by town.', 'Sort the list by town.', 'Sort the shops by town.'],
    ['Bảo Docs in trang một rồi in trang hai.', 'In trang một.', 'In trang hai.'],
  ])('"%s" is two, and both go: "%s" "%s"', async (says, first, second) => {
    calls({ tell: first }, { tell: second })
    await say(says)
    expect([told, sent()]).toEqual([[true, true], [`Docs: ${first}`, `Docs: ${second}`]])
  })
})
