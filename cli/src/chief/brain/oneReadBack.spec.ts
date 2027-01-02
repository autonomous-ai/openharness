/** What Chief thought of itself and nobody takes back goes at one plain yes where that one question held it all: the agent, the act, the very thing, and for a payment
 *  the sum. Without any one of these it is asked a second time, as ever. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, saysAllOfIt } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, clock: number, voices: number, odds: number, mind: string[], asked: string[]
/** Whether what goes can be taken back, as the judge tells it. */
let lasts: NonNullable<Parameters<typeof openDelivery>[0]['lasts']>
/** What the model has "tell" do at the next words of theirs, whatever it says beside it. */
let tells: { agents: string[]; message: string; words: string } | undefined
const of = (name: string): ChiefAgent => reader.agents().find((one) => one.name === name)!
beforeEach(async () => {
  clock = Date.now(); voices = 0; odds = 4; mind = []; asked = []; tells = undefined; lasts = async ({ isNamed }) => isNamed === true
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (const name of ['Docs', 'Shop', 'Mail']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices, lasts: async (...all) => await lasts(...all) })
  const ask = async (text: string): Promise<{ text: string; tokens: number }> => {
    const its = tells
    tells = undefined
    if (its) await delivery.tell(talk.turn(), its)
    asked.push(text)
    return { text: written(mind.length > 1 ? mind.shift()! : mind[0] ?? 'I see.', text), tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now, whom: async () => odds })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const settled = async (): Promise<void> => { while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const say = async (text: string, loud = -20, unsure?: string[]): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  clock += 2_000
  talk.line({ heard: { id: `q${++voices}`, text, loud, ...(unsure && { unsure }) } })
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


/** They talk with Chief from where they are, and it offers that. */
const offers = async (words: string, isVi = false, to = 'Docs'): Promise<string> => {
  for (let n = 0; n < 4; n++) await say(isVi ? 'Mail làm tới đâu rồi' : 'how is Mail')
  mind = [`<say>[calm] ${isVi ? 'Hoá đơn tới hạn hôm nay.' : 'The bill is due today.'}</say><offer to="${to}">${words}</offer>`]
  const said = await say(isVi ? 'hoá đơn tháng ba sao rồi' : 'what about the bill of March'); mind = ['I see.']
  return said
}
const PAY = 'Pay the March hosting bill, 40 dollars.', TRA = 'Thanh toán hoá đơn máy chủ tháng ba, 40 đô.', DROP = 'Delete the old spring branch.', XOA = 'Xoá nhánh mùa xuân cũ.', OUT = 'Publish the May price list on the website.'
describe('one read-back is enough', () => {
  it.each([[PAY, 'Yes.'], [PAY, 'Go ahead.'], [PAY, 'Yes, do it.'], [DROP, 'Yes.'], [OUT, 'Yes.'], [TRA, 'Ừ.'], [TRA, 'Làm đi.'], [XOA, 'Ừ, làm đi.']])('"%s" "%s"', async (words, yes) => {
    expect(await offers(words, words === TRA || words === XOA)).toMatch(/Docs.*\?$/)
    expect(sent()).toEqual([]); await say(yes)
    expect(sent()).toEqual([`Docs: ${words}`])
  })
})
describe('and it is asked a second time', () => {
  const twice = async (words: string, yes: string, how: [loud?: number, unsure?: string[]] = [], isVi = false): Promise<void> => {
    const says = await say(yes, ...how); expect([sent(), says]).toEqual([[], expect.stringMatching(/\?$/)])
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([`Docs: ${words}`])
  }
  it.each(['Pay the March hosting bill.', 'Delete that branch.'])('where the thing or the sum was not in it: "%s"', async (words) => { await offers(words); await twice(words, 'Yes.') })
  it.each(['Thanh toán hoá đơn tháng ba.', 'Xoá hết đi.'])('the same: "%s"', async (words) => { await offers(words, true); await twice(words, 'Ừ.', [], true) })
  // A yes to "Should I tell Docs to delete it?" was to a thing that nobody named (2027-01-01).
  it.each(['Pay it now, 40 dollars.', 'Delete it.', 'Delete all of them.', 'Publish it.', 'Xoá nó đi.'])('but what names no thing is not offered at all, and no yes sends it: "%s"', async (words) => {
    const isVi = words.startsWith('Xoá')
    expect(await offers(words, isVi)).toBe(isVi ? 'Hoá đơn tới hạn hôm nay.' : 'The bill is due today.')
    await say(isVi ? 'Ừ.' : 'Yes.'); expect(sent()).toEqual([])
  })
  it('not at all where the yes comes from far: it stays open, and theirs from near sends it', async () => { await offers(PAY); expect([await say('Yes.', -34), sent()]).toEqual([expect.stringMatching(/^You sound far away\. .*\?$/), []]); await say('Yes.'); expect(sent()).toEqual([`Docs: ${PAY}`]) })
  it('where the yes may have been heard wrong', async () => { await offers(PAY); expect([await say('Yes.', -20, ['yes']), sent()]).toEqual([expect.stringMatching(/\?$/), []]) })
  it('where somebody else has just spoken', async () => {
    await offers(PAY); odds = -5; await say('they moved the desk over there', -21); odds = 4
    await say('Yes.'); expect(sent()).toEqual([])
  })
  it.each(['Yes, I think so.', 'Maybe yes.', 'Yes, but only half.', 'I guess.'])('where it is no plain yes: "%s"', async (yes) => { await offers(PAY); await say(yes); expect(sent()).toEqual([]) })
  it('where something else was said last', async () => {
    await offers(PAY); mind = ['<say>[calm] It is nine.</say>']; await say('what time is it'); mind = ['I see.']
    await say('Yes.'); expect(sent()).toEqual([])
  })
  it('and a no sends nothing', async () => { await offers(PAY); await say('No.'); expect(sent()).toEqual([]) })
})
it.each([['Pay the March hosting bill, 40 dollars.', true], ['Pay the March hosting bill.', false], ['Pay 40 dollars.', false], ['Pay it, 40 dollars.', false], ['Delete the old spring branch.', true], ['Delete everything on the old branch.', false], ['Publish the May price list on the website.', true], ['Thanh toán hoá đơn máy chủ tháng ba, 40 đô.', true], ['Thanh toán hoá đơn tháng ba.', false], ['Xoá nhánh mùa xuân cũ.', true], ['Xoá nhánh đó.', false], ['Use the blue cover.', false]])('"%s" says all of it: %s', (words, is) => { expect(saysAllOfIt(words)).toBe(is) })
