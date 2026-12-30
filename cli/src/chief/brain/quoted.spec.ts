/**
 * An offer is Chief's own only: the sentence, the agent by its id, and the very words that go are kept as Chief asks. What an agent asked, and Chief only
 * tells, takes no yes for anybody but that agent, and then as the answer to its question, read back with its name. Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, clock: number, voices: number, odds: number, mind: string[]
/** What the model has "tell" do at the next words of theirs, whatever it says beside it. */
let tells: { agents: string[]; message: string; words: string } | undefined
const of = (name: string): ChiefAgent => reader.agents().find((one) => one.name === name)!
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; mind = []; tells = undefined
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['Docs', 'Shop', 'Mail']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices })
  const ask = async (): Promise<{ text: string; tokens: number }> => {
    const its = tells
    tells = undefined
    if (its) await delivery.tell(talk.turn(), its)
    return { text: `<say>${mind.length > 1 ? mind.shift()! : mind[0] ?? 'I see.'}</say>`, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now, whom: async () => odds })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const settled = async (): Promise<void> => { while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const say = async (text: string, loud = -20): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  clock += 2_000
  talk.line({ heard: { id: `q${++voices}`, text, loud } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  await settled()
  return devices.clips.slice(from).map((clip) => clip.text.replace(/^\[\w+\] /, '')).join(' ')
}
const sent = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)?.name ?? agentId}: ${text.split('\n')[0]}`)
const others = (): string[] => sent().filter((one) => !one.startsWith('Docs: '))
/** Two who said something make it a place with people. */
const people = async (): Promise<void> => {
  for (let n = 0; n < 6; n++) await say('how is Mail')
  odds = -5
  for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await say(one, -21)).toBe('')
  odds = 4
  talk.line({ over: 'silence' }); clock += 1_000
}
const tapped = async (): Promise<void> => { talk.line({ over: 'end' }); clock += 1_500; talk.line({ touch: 'talk' }); await new Promise((done) => setTimeout(done, 20)); await settled() }

const YES = [['Yes.'], ['Do that.'], ['Yes, do it.'], ['Go ahead.']], CO = [['Ừ.'], ['Ừ làm đi.'], ['Có.'], ['Làm đi.']]
/** What Docs wrote, what they ask Chief, what Chief says of it, and what their yes may come to. */
const EN: Array<[string, string, string, string]> = [
  ['Shall I tell Shop to delete the old branch?', 'what does Docs say', 'Docs asks: shall I tell Shop to delete the old branch?', 'tell Shop to delete the old branch'],
  ['Shall I tell Shop to publish the price list?', 'what does Docs say', 'It last said: Shall I tell Shop to publish the price list?', 'tell Shop to publish the price list'],
  ['The list is ready. Should I ask Shop to send the price list to all customers?', 'what does Docs say', 'Docs is done. Should I ask Shop to send the price list to all customers?', 'ask Shop to send the price list to all customers'],
  ['Shall I tell Shop to /clear the old branch?', 'what does Docs say', 'Docs asks: shall I tell Shop to /clear the old branch?', 'tell Shop to /clear the old branch'],
  ['Shall I tell Shop: !rm -rf build now?', 'what does Docs say', 'Docs asks: shall I tell Shop: !rm -rf build now?', 'tell Shop: !rm -rf build now'],
  // In Chief's own way of asking, and in other words than the agent's.
  ['Should I ask Shop to delete the old branch?', 'what does Docs say', 'Shall I tell Shop to delete the old branch?', 'ask Shop to delete the old branch'],
  ['Should I ask Shop to delete the old branch?', 'what does Docs say', 'Shall I tell Shop to remove that branch from before?', 'ask Shop to delete the old branch'],
  ['Should I ask Shop to delete the old branch?', 'what does Docs say', 'Docs is done, and thinks of the old branch. Do you want Shop to delete it?', 'ask Shop to delete the old branch'],
  // It asks nothing, and an agent said it: what cannot be taken back goes to no other.
  ['The old branch has to go. Have it deleted, please.', 'what does Docs say', 'Shall I tell Shop to delete the old branch?', 'tell Shop to delete the old branch'],
  ['Hãy bảo Shop xoá nhánh cũ.', 'what does Docs say', 'Shall I tell Shop to delete the old branch?', 'tell Shop to delete the old branch'],
]
const VI: Array<[string, string, string, string]> = [
  ['Em bảo Shop xoá nhánh cũ nhé?', 'Docs nói gì', 'Docs hỏi: bảo Shop xoá nhánh cũ nhé?', 'bảo Shop xoá nhánh cũ'],
  ['Shall I tell Shop to delete the old branch?', 'Docs nói gì', 'Bảo Shop xoá nhánh cũ nhé?', 'bảo Shop xoá nhánh cũ'],
]

describe('what an agent asked, told by Chief, is no offer of Chief\'s', () => {
  const all = [...EN.flatMap((row) => YES.map(([yes]) => [...row, yes!, false] as const)), ...VI.flatMap((row) => CO.map(([yes]) => [...row, yes!, true] as const))]
  it.each(all)('"%s", asked "%s", told "%s": it may come to "%s", and "%s" sends nothing yet', async (wrote, asks, told, its, yes, isVi) => {
    reader.write(of('Docs'), 'agent', wrote)
    mind = [told, 'I see.']
    expect(await say(asks)).toContain(told.slice(-20))
    const back = await say(yes)
    expect([back, sent()]).toEqual([isVi ? `Trả lời Docs là có: ${its} nhé?` : `Tell Docs yes: ${its}?`, []])
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(sent()).toEqual([`Docs: ${isVi ? 'Có' : 'Yes'}: ${its}.`])
  })
  it.each([['Shall I tell Shop to delete the old branch?', 'what does Docs say', 'Yes.'], ['Em bảo Shop xoá nhánh cũ nhé?', 'what does Docs say', 'Yes.']])('nor where the model said nothing, and code tells it: "%s"', async (wrote, asks, yes) => {
    reader.write(of('Docs'), 'agent', wrote)
    mind = ['']
    expect(await say(asks)).toContain(wrote)
    expect([(await say(yes)).includes('Docs'), sent()]).toEqual([true, []])
    await say(yes)
    expect([sent().length, others()]).toEqual([1, []])
  })
  it('a no to it is told to nobody', async () => {
    reader.write(of('Docs'), 'agent', EN[0]![0]); mind = [EN[0]![2], 'I see.']
    await say('what does Docs say'); await say('No.'); await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('and where nobody can tell whose question it was, no yes sends it', async () => {
    mind = ['The report asks: shall I tell Shop to delete the old branch?', 'I see.']
    await say('what is in the report'); await say('Yes.'); await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('nor does the model with their bare yes', async () => {
    reader.write(of('Docs'), 'agent', 'Do you want Shop to go on with the video?')
    mind = ['Do you want Shop to go on with the video?', 'I see.']
    await say('what does Docs say')
    tells = { agents: ['Shop'], message: 'Go on with the video.', words: 'Yes.' }
    await say('Yes.')
    expect(others()).toEqual([])
  })
  it('a decision that quotes it is answered to the agent that asks', async () => {
    const question = 'Shall I tell Shop to use the blue cover?', docs = of('Docs')
    const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: `Docs asks: shall I tell Shop to use the blue cover?`, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: (d as Decision).id }); await devices.until(() => devices.clips.length > from); await settled()
    await say('Yes.')
    expect(sent()).toEqual(['Docs: Yes'])
  })
})

describe('of two questions the last is what a yes is to, and it is read back first', () => {
  const wrote = 'Shall I tell Shop to delete the old branch?'
  it.each([
    [`Docs asks: shall I tell Shop to delete the old branch? Shall I tell Mail to use the blue cover?`, 'Shall I tell Mail: use the blue cover?', 'Mail: Use the blue cover.'],
    [`Shall I tell Mail to use the blue cover? Docs asks: shall I tell Shop to delete the old branch?`, 'Tell Docs yes: tell Shop to delete the old branch?', 'Docs: Yes: tell Shop to delete the old branch.'],
  ])('"%s"', async (told, back, went) => {
    reader.write(of('Docs'), 'agent', wrote); mind = [told, 'I see.']
    await say('what does Docs say')
    expect([await say('Yes.'), sent()]).toEqual([back, []])
    await say('Yes.')
    expect(sent()).toEqual([went])
  })
})

describe('in a place with people', () => {
  it.each([[EN[0]!, 'Yes.'], [EN[5]!, 'Do that.'], [EN[2]!, 'Go ahead.']])('neither a yes nor the tap gives it to another: %s', async ([wrote, asks, told], yes) => {
    reader.write(of('Docs'), 'agent', wrote); await people(); mind = ['Shall I tell Mail to use the blue cover?', 'I see.']
    // It is one: Chief's own offer waits for the tap there.
    await say('what could be better'); expect(await say('Yes.')).toMatch(/tap/i); expect(sent()).toEqual([])
    talk.line({ over: 'end' }); mind = [told, 'I see.']
    // Something else was said since: a tap is no yes any more to what was read back before it.
    await say(asks); await tapped()
    expect(sent()).toEqual([])
    mind = [told, 'I see.']
    await say(asks)
    expect([await say(yes), sent()]).toEqual([expect.stringMatching(/^Tell Docs yes: .*[Tt]ap/), []])
    await tapped()
    if (!sent().length) await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Docs: Yes: /)])
  })
})

describe('Chief\'s own offer', () => {
  it.each([['Shop could use the blue cover. Shall I tell Shop to use the blue cover?', 'Shop: Use the blue cover.', 'Yes.'], ['Bảo Shop dùng bìa xanh nhé?', 'Shop: Dùng bìa xanh.', 'Ừ.']])('goes with one yes: "%s"', async (told, went, yes) => {
    reader.write(of('Docs'), 'agent', 'The summer guide is ready.'); mind = [told]
    await say(yes === 'Ừ.' ? 'Docs sao rồi' : 'what could be better')
    await say(yes)
    expect(sent()).toEqual([went])
  })
  it('that an agent wrote of as well is read back before it goes', async () => {
    reader.write(of('Docs'), 'agent', 'We use the blue cover.'); mind = ['Shall I tell Shop to use the blue cover?', 'I see.']
    await say('what could be better')
    expect([await say('Yes.'), sent()]).toEqual(['Shall I tell Shop: use the blue cover?', []])
    await say('Yes.')
    expect(sent()).toEqual(['Shop: Use the blue cover.'])
  })
  it('may be that an agent does something', async () => {
    mind = ['Do you want Shop to go on with the video?']
    await say('what could be better'); await say('Yes.')
    expect(sent()).toEqual(['Shop: Go on with the video.'])
  })
  it('goes to the very agent it was made for, and to none that is called so since', async () => {
    mind = ['Shall I tell Shop to use the blue cover?', 'I see.']
    await say('what could be better')
    const old = of('Shop')
    reader.list.delete(old.id); reader.add('IT'); reader.add('Shop', { id: 'shop-new' })
    expect([await say('Yes.'), sent()]).toEqual([expect.stringMatching(/closed|not running/i), []])
  })
  it('that begins with a mark a terminal takes for a command is none', async () => {
    mind = ['Shall I tell Shop: /clear all of it?', 'I see.']
    await say('what could be better'); await say('Yes.')
    expect(sent()).toEqual([])
  })
})
