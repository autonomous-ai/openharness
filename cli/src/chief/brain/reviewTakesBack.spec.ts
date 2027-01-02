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
  // "Garden has it." was all they heard to "Don't do that.", right behind the order, and Garden went on (2027-01-02).
  const NOES = ["Don't do that.", "No, don't.", 'Actually no.', 'No.', 'No, no.', "Don't.", 'No, sorry.', 'Actually, no thanks.', 'Please don\'t.', 'Không.', 'Đừng.', 'Thôi đừng.', 'Đừng làm nữa.']
  it.each(NOES)('a no right behind it stops that order, at once: "%s"', async (words) => {
    await say('tell Docs to add the logo')
    expect(await say(words)).toMatch(/(?:I told Docs to stop|đã nhắn Docs dừng lại)\.$/)
    expect(firsts().slice(1)).toMatchObject([expect.stringMatching(/^Docs: (?:Please stop that|Dừng việc vừa rồi)/)])
  })
  it.each(['Later.', 'Not now.', 'Not yet.', 'Để sau.', 'Oh no.'])('what may only put it off, or be of anything, asks: "%s"', async (words) => {
    await say('tell Docs to add the logo')
    expect(await say(words)).toMatch(/^(?:Stop Docs|Dừng Docs nhé)\?$/)
    expect(firsts()).toEqual(['Docs: Add the logo.'])
  })
  const STOPS = /^(?:\w+): (?:Please stop that|Dừng việc vừa rồi)/, stops = (): string[] => firsts().filter((one) => STOPS.test(one))
  it.each(['Absolutely not.', 'I said no.', 'No, not that.', "No, I don't want that.", 'Call it off.', "Don't add the logo.", "No, don't add the logo.", 'Dạ không.'])('so does "%s"', async (words) => {
    await say('tell Docs to add the logo'); await say(words)
    expect(firsts()).toMatchObject(['Docs: Add the logo.', expect.stringMatching(/^Docs: (?:Please stop that|Dừng việc)/)])
  })
  it('"Don\'t" with a part of that order is asked about', async () => {
    await say('tell Docs to add the logo and the map to the front page')
    expect(await say("Don't add the map.")).toBe('Stop Docs?')
    expect(stops()).toEqual([])
  })
  it.each(['No.', 'No, thanks.', 'Please no.', "Don't do that."])('with an older order gone it is the one still on its way that stops: "%s"', async (words) => {
    await say('tell Site to fix the login page'); await pass(2_000)
    devices.taking = async () => { await new Promise((done) => { setTimeout(done, 1_500) }); return { ok: true } }
    await say('tell Docs to add the logo'); await pass(300); await say(words); await pass(8_000)
    expect(stops()).toMatchObject([expect.stringMatching(/^Docs:/)])
  })
  it.each(['No.', "No, don't.", 'No, thanks.'])('what went was itself a no, a wait or a stop: "%s" stops nothing', async (words) => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Publish the page?').n, question: 'Publish the page?', options: ['Publish it', 'Wait with it'], facts: [], spoken: 'Shall I publish the page?', pick: 0, why: 'x', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    await say('No.'); await say(words)
    expect(stops()).toEqual([])
    for (const order of ['tell Docs not to publish the page', 'tell Docs to stop until tomorrow', 'tell Docs to wait for the photos']) { await pass(20_000); await say(order); await say(words); expect([order, stops()]).toEqual([order, []]) }
  })
  it('a no over the answer to a question of theirs since is of that', async () => {
    await say('tell Docs to add the logo'); await pass(1_000)
    mind = async () => { await new Promise((done) => { setTimeout(done, 2_000) }); return '<say>[calm] On Monday.</say>' }
    await say('When do the painters come?'); await pass(500); await say('No.'); await pass(5_000)
    expect(stops()).toEqual([])
  })
  it('where the judge is sure that it is not for Chief they are asked, as on the phone', async () => {
    await say('tell Docs to add the logo'); odds = -4
    expect(await say('No.')).toBe('Stop Docs?')
    expect(stops()).toEqual([])
  })
  it.each(['cancel the booking', 'keep the lights on', 'stop the print job', 'leave the key at the desk', 'wait for Dana and then print the map'])('an order that only begins like one is asked about: "%s"', async (order) => {
    await say(`tell Docs to ${order}`)
    expect(await say("No, don't.")).toBe('Stop Docs?')
    await say('Yes.')
    expect(stops()).toHaveLength(1)
  })
  it.each(["Don't cancel the booking.", "No, don't cancel the booking."])('and with its own words it stops at once: "%s"', async (words) => {
    await say('tell Docs to cancel the booking'); await say(words)
    expect(stops()).toHaveLength(1)
  })
  it.each(['No.', "No, don't."])('their no to a question, whatever the option is called: "%s" once more stops nothing', async (words) => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Use the blue font?').n, question: 'Use the blue font?', options: ['Blue', 'White'], facts: [], spoken: 'Shall I use the blue font?', pick: 0, why: 'x', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    await say('No.'); expect(devices.sends).toHaveLength(1)
    await say(words)
    expect(stops()).toEqual([])
  })
  it.each([["Don't just add the logo.", 'not'], ["Don't add the logo there.", 'asks'], ["Don't add the logo yet.", 'asks'], ['No logo after all.', 'asks'], ['No way.', 'stops']])('"%s": %s', async (words, how) => {
    await say('tell Docs to add the logo')
    const said = await say(words)
    expect([said === 'Stop Docs?', stops().length]).toEqual([how === 'asks', how === 'stops' ? 1 : 0])
  })
  it('of two orders in one breath the one they name is asked about', async () => {
    await say('tell Docs to add the logo and tell Site to fix the login page')
    if (firsts().length < 2) await say('Yes.')
    expect(firsts()).toHaveLength(2)
    expect(await say("Don't add the logo.")).toMatch(/^(?:Stop Docs\?|(?:It had reached Docs already\. )?I told Docs to stop\.)$/)
    expect(stops().filter((one) => one.startsWith('Site'))).toEqual([])
  })
  it('and so is the one that they name', async () => {
    await say('tell Docs to add the logo and tell Site to fix the login page')
    if (firsts().length < 2) await say('Yes.')
    expect(await say("Don't tell Site.")).toBe('Stop Site?')
    await say('Yes.')
    expect(stops()).toMatchObject([expect.stringMatching(/^Site:/)])
  })
  it.each(['No, keep it as a draft.'])('"%s" to a question, and "No." once more', async (first) => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Publish the page?').n, question: 'Publish the page?', options: ['Publish it', 'Keep it as a draft'], facts: [], spoken: 'Shall I publish the page?', pick: 0, why: 'x', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    await say(first); expect(firsts()).toHaveLength(1)
    expect(await say('No.')).not.toContain('?')
    expect(stops()).toEqual([])
  })
  it.each(['add the logo and let me know', 'add the logo if you like'])('an offer is what Chief says, and not what the order does: "%s"', async (order) => {
    await say(`tell Docs to ${order}`); await say('No.')
    expect(stops()).toHaveLength(1)
  })
  it('a no to what was said since is of that', async () => {
    mind = () => '<say>[calm] The painters come on Monday.</say>'
    await say('tell Docs to add the logo'); await say('when do the painters come?')
    await say('No.')
    expect(firsts()).toEqual(['Docs: Add the logo.'])
  })
  it('a minute later a no stops nothing', async () => {
    await say('tell Docs to add the logo'); await pass(60_000); await say('No.')
    expect(firsts()).toEqual(['Docs: Add the logo.'])
  })
  it('a no to what Chief asked since is the answer to that', async () => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Blue or white?').n, question: 'Publish the page?', options: ['Publish it', 'Wait'], facts: [], spoken: 'Shall I publish the page?', pick: 0, why: 'x', yes: 0, no: 1 })
    await say('tell Site to add the logo'); talk.line({ touch: 'next', decision: d.id }); await pass(500)
    await say('No.')
    expect(firsts().filter((one) => one.includes('stop that'))).toEqual([])
  })
  it.each(["Don't tell Docs.", "No, don't tell Docs.", "Don't tell Docs yet.", 'Đừng nhắn Docs.'])('"%s" comes too late, and they are asked', async (words) => {
    await say('tell Docs to add the logo')
    expect(await say(words)).toMatch(/^(?:Stop Docs|Dừng Docs nhé)\?$/)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(["It's fine, never mind."])('"%s" is not: nothing goes, and it is not said that nothing went', async (words) => {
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
