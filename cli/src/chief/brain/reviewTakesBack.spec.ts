/** What goes by itself, and what goes back, only where it is sure (chief.md, "What became of a sending"): the review of 2026-12-31. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, docs: ChiefAgent
let voices: number, mind: () => string | Promise<string>, delivery: Delivery, odds: number | undefined, judged: string[]
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = 4; judged = []
  docs = reader.add('Docs'); reader.add('Site')
  // A model that says of every sending what is not so.
  mind = () => "<say>[calm] I won't send that to Docs.</say>"
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen, d }) => { const is = /delete/i.test(`${chosen} ${d?.question ?? ''}`); judged.push(`${is} ${chosen}`); return is } })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: await mind(), tokens: 1, run: { out: '', ms: 1 } })), close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

const ends = async (end: object, id = 'h1'): Promise<string> => { const from = devices.clips.length; talk.line({ sent: { id, agentId: docs.id, ok: false, ...end } }); await pass(100); return devices.clips.slice(from).map(({ text }) => text).join(' ') }
const firsts = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
const each = (...of: Array<Awaited<ReturnType<FakeDevices['send']>>>): void => { let n = 0; devices.taking = async () => of[Math.min(n++, of.length - 1)]! }
const HELD = { ok: true, held: true, id: 'h1' } as const

describe('an older order that is lost, and something newer of theirs', () => {
  it.each([['refused', { ok: false, reason: 'It did not take them.' }], ['nobody knows', { ok: false, unknown: true, id: 'h2' }], ['held', { ok: true, held: true, id: 'h2' }]] as const)('the newer one: %s', async (_, became) => {
    each(HELD, became, { ok: true })
    await say('tell Docs to add the logo'); await pass(1_000); await say('tell Docs to stop until tomorrow'); await pass(1_000)
    await ends({ again: true })
    expect(firsts()).toEqual(['Docs: Add the logo.', 'Docs: Stop until tomorrow.'])
  })
  it('the newer one has gone, and its turn is not over', async () => {
    each(HELD, { ok: true, held: true, id: 'h2' }, { ok: true })
    await say('tell Docs to add the logo'); await pass(1_000)
    let on = (): void => {}
    const was = devices.say.bind(devices)
    vi.spyOn(devices, 'say').mockImplementationOnce(async (clip) => { await new Promise<void>((done) => { on = done }); return await was(clip) })
    talk.line({ heard: { id: 'v90', text: 'tell Docs to stop until tomorrow' } }); await pass(50)
    expect(firsts()).toHaveLength(2)
    await ends({ again: true }); on(); await pass(500)
    expect(firsts()).toEqual(['Docs: Add the logo.', 'Docs: Stop until tomorrow.'])
  })
  it('fifty things were said since', async () => {
    each(HELD, { ok: true, held: true, id: 'h2' }, { ok: true })
    await say('tell Docs to add the logo'); await pass(1_000); await say('tell Docs to stop until tomorrow')
    for (let i = 0; i < 55; i++) { await pass(2_000); await say('what time is it?') }
    await ends({ again: true })
    expect(firsts()).toEqual(['Docs: Add the logo.', 'Docs: Stop until tomorrow.'])
  })
})
describe('a no, or what is not about it, stops nobody', () => {
  it.each(['Never mind.', 'Later.', 'Not now.'])('behind a question of the model\'s own: "%s"', async (words) => {
    mind = () => '<say>[curious] What would you like to know about Site?</say>'
    await say('tell Docs to add the logo'); await pass(1_000)
    const n = devices.sends.length, said = devices.clips.at(-1)!.text
    await say('and what about Site?'); await pass(1_000); await say(words)
    expect([said, firsts().slice(n)]).toEqual([said, []])
  })
  it.each(['Never mind.', 'Later.'])('the question stands in the same answer: "%s"', async (words) => {
    mind = () => '<say>[curious] What would you like to know about Site?</say>'
    const said = await say('tell Docs to add the logo, and what about Site?'); await pass(1_000); const next = await say(words)
    expect([said, next, firsts()]).toEqual([said, next, ['Docs: Add the logo.']])
  })
  it.each(['Later.', 'Hold on.', 'Wait.', 'Not now.', 'Thôi.', 'Khoan.', 'OK thôi.', 'Để sau.', 'Oh no.', 'No no no.', 'Không.'])('not surely of it: "%s"', async (words) => {
    await say('tell Docs to add the logo'); await pass(100_000)
    const next = await say(words)
    expect([next, firsts()]).toEqual([next, ['Docs: Add the logo.']])
  })
})
describe('what cannot be undone goes with their yes alone', () => {
  it('it stood behind the first line of what they said, and Chief asked for that line alone: lost, that line alone goes again', async () => {
    each(HELD, { ok: true })
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Tidy the folder.', words: talk.turn()!.heard }); return '<say></say>' }
    const first = await say('Docs should tidy the folder and delete the old photos')
    const n = devices.sends.length
    expect([first, n]).toEqual([first, 0])
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
    await ends({ again: true })
    expect(devices.sends.map(({ text }) => text)).toEqual(['Tidy the folder.', 'Tidy the folder.'])
  })
  it('the other of two, which deletes: the judge has the question beside it', async () => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Delete the old photos, or keep them?').n, question: 'Which one shall I delete?', options: ['The drafts', 'The photos'], facts: [], spoken: 'Which one shall I delete, the drafts or the photos?', pick: 0, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    const a = await say('The drafts.'); let b = ''
    if (!devices.sends.length) b = await say('Yes.')
    const n = devices.sends.length; expect(n).toBe(1)
    const next = await say('No, the other one.')
    expect([a, b, next, judged, firsts()]).toEqual([a, b, next, judged, firsts().slice(0, 1)])
  })
  it.each([['No, the other one.', 4, 1], ['No, the other one.', 1, 0], ['I mean the blue one.', 4, 0]] as const)('of one that can be undone, "%s" goes at once only where it is sure (%s)', async (words, is, goes) => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Blue or white?').n, question: 'Which colour?', options: ['White', 'Green'], facts: [], spoken: 'Which colour, white or green?', pick: 0, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500); await say('White.')
    expect(devices.sends).toHaveLength(1)
    odds = is; await say(words)
    expect(firsts().slice(1)).toEqual(goes ? ['Docs: Green, instead of my last answer.'] : [])
  })
})
describe('what they take back is what Chief spoke of last', () => {
  const STOP = 'Please stop that: I changed my mind.'
  /** An order whose sending takes five seconds, and they speak on meanwhile. */
  const slowly = async (then: string): Promise<void> => {
    let n = 0
    devices.taking = async () => { if (!n++) await new Promise((done) => { setTimeout(done, 5_000) }); return { ok: true } }
    mind = () => '<say>The painters come on Monday.</say>'
    await say('tell Docs to add the logo'); await pass(1_000)
    await say(then); await pass(2_000)
  }
  it.each([0, 6_000])('the newer of two, where the older took longer to go (%s ms on)', async (ms) => {
    await slowly('tell Site to fix the login page'); await pass(ms)
    await say('Cancel that.'); await pass(6_000)
    expect(firsts()).not.toContain(`Docs: ${STOP}`)
    expect(firsts().slice(0, 2)).toEqual(['Docs: Add the logo.', 'Site: Fix the login page.'])
  })
  it.each([0, 6_000])('and with something else said since, they are asked (%s ms on)', async (ms) => {
    await slowly('when do the painters come?'); await pass(ms)
    await say('Cancel that.'); await pass(6_000)
    expect(firsts()).toEqual(['Docs: Add the logo.'])
    expect(devices.clips.at(-1)!.text).toBe('Stop Docs?')
  })
  it('a sending that was cut off once changes nothing for the next', async () => {
    await slowly('tell Site to fix the login page'); await pass(600_000)
    talk.line({ touch: 'talk' }); await pass(50)
    mind = () => '<say>Docs finished at noon.</say>'
    await say('tell Site to stop until tomorrow, and what about Docs?')
    const n = devices.sends.length
    await say('Cancel that.')
    expect(devices.sends).toHaveLength(n)
  })
  it.each(['Thanks.', 'Great, thanks.', 'Cảm ơn.'])('behind "%s" they are asked', async (thanks) => {
    mind = () => '<say></say>'
    await say('tell Docs to add the logo'); await say(thanks)
    expect(await say('Cancel that.')).toMatch(/^(?:Stop Docs|Dừng Docs nhé)\?$/)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Hold on, cancel that.', 'No, hold on, never mind.'])('"%s" is one as well', async (words) => {
    await say('tell Docs to add the logo'); await say(words)
    expect(firsts()).toEqual(['Docs: Add the logo.', `Docs: ${STOP}`])
  })
  it.each(["It's fine, never mind.", "Don't tell Docs.", "No, don't tell Docs."])('"%s" is not: nothing goes, and it is not said that nothing went', async (words) => {
    await say('tell Docs to add the logo')
    expect(await say(words)).toBe('Docs has it.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Không đổi ý.', 'Không hủy đi.', 'Khoan hủy đi.', 'Không huỷ đi.', 'Không rút lại.', 'Không bỏ đi.', 'Không quên đi.'])('"%s" says the opposite', async (words) => {
    await say('bảo Docs dừng tới mai nhé'); const n = devices.sends.length
    await say(words)
    expect([n, devices.sends.length]).toEqual([1, 1])
  })
  it.each(["Don't tell Docs about the party.", "Never tell Docs about the budget.", "Don't tell Docs that I'm away.", 'Đừng nói với Docs về giá nhé.'])('"%s" is of something else, which Docs has not', async (words) => {
    await say('tell Docs to add the logo'); await pass(20_000)
    expect(await say(words)).not.toMatch(/Docs has it|Docs nhận được/)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Never mind.', 'Forget it.', 'Bỏ đi.'])('"%s" to what was said since is to that, and asks nothing', async (words) => {
    mind = () => '<say>Site finished at noon.</say>'
    await say('tell Docs to add the logo'); await pass(60_000); await say('how is Site doing?')
    mind = () => '<say></say>'
    expect(await say(words)).not.toMatch(/Docs/)
    expect(devices.sends).toHaveLength(1)
  })
  it('once they said no to the question, it is not asked again', async () => {
    mind = () => '<say></say>'
    await say('tell Docs to add the logo'); await say('Thanks.')
    expect(await say('Cancel that.')).toBe('Stop Docs?')
    await say('No.')
    expect(await say('Forget it.')).not.toMatch(/\?$/)
  })
  it.each(['Khoan khoan hủy đi.', 'Không không hủy đi.', 'Khoan đổi ý rồi.', 'Không, huỷ cái đó.', 'Khoan, hủy đi.', 'Thôi, đổi ý rồi.'])('"%s" takes it back', async (words) => {
    await say('bảo Docs dừng tới mai nhé'); await say(words)
    expect(devices.sends).toHaveLength(2)
  })
})
describe('a no to the question before them is its answer, soon after a sending too', () => {
  it.each(['Actually, no.', 'Sorry, no.', 'Oh, no.', 'No, sorry.', 'No.'])('"%s"', async (words) => {
    await say('tell Docs to add the logo'); await pass(5_000)
    const site = reader.agents().find(({ name }) => name === 'Site')!
    const d = decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Should I send the newsletter now?').n, question: 'Should I send the newsletter now?', options: ['Yes', 'No'], facts: [], spoken: 'Should it send the newsletter now?', pick: 0, yes: 0, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    expect(await say(words)).not.toMatch(/Docs|\?$/)
    expect(decisions.get(d.id)).toMatchObject({ call: 1, how: 'said' })
    expect(firsts().filter((one) => one.startsWith('Docs'))).toHaveLength(1)
  })
  const put = async (options: string[], question: string): Promise<string> => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500); return d.id
  }
  it.each(['Nhầm rồi.', 'Ơ, nhầm.', 'Khoan, nhầm rồi.'])('"%s" is none', async (words) => {
    const id = await put(['Có, mở luôn', 'Cứ để đóng'], 'Mở bản thử tối nay nhé?'); await say(words)
    expect([firsts(), decisions.get(id)!.how]).toEqual([[], undefined])
  })
  it.each(['Oh no.', 'Oh no, sorry.', 'Nhầm rồi.'])('nor is "%s", behind a sending: they are asked again', async (words) => {
    await say('tell Site to add the logo'); await pass(3_000)
    const id = await put(['Yes, open it', 'Keep it closed'], 'Open the beta tonight?')
    expect(await say(words)).toMatch(/\?$/)
    expect([firsts().length, decisions.get(id)!.how]).toEqual([1, undefined])
    await pass(4_000); await say('Yes.')
    expect(firsts()[1]).toBe('Docs: Yes, open it')
  })
})
