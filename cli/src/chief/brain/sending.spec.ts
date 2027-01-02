/** What Chief says of a sending is what became of it (chief.md, "What became of a sending"): each state of the delivery, in both tongues. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { stopping } from './change.js'
import { openNotes } from './notes.js'
import { asksWhole, sendingSaid, stoppedSaid, toldSaid, notSentSaid, type Sending } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, docs: ChiefAgent
let slow: Promise<void> | undefined, shown = ''
let voices: number, mind: () => string | Promise<string>, delivery: Delivery, odds: number | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = 4; slow = undefined
  docs = reader.add('Docs'); reader.add('Site')
  // A model that says of every sending what is not so.
  mind = () => "<say>[calm] I won't send that to Docs.</say>"
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices, fits: async ({ message, said }) => (await slow, /fence|hàng rào/.test(message) && !/fence|hàng rào/.test(said) ? 'more' : 'so') })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => { shown += text; return { text: await mind(), tokens: 1, run: { out: '', ms: 1 } } }), close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

/** What the devices answer to the sending, what they answer as it is taken back, and what is so then. */
const STATES: Array<[string, Awaited<ReturnType<FakeDevices['send']>>, boolean | undefined, Sending]> = [
  ['its agent has it', { ok: true }, false, 'gone'],
  // It is typed in there already: its own program holds it, and nobody takes it back.
  ['its agent is busy', { ok: true, held: true, id: 'h1' }, undefined, 'gone'],
  ['it waits behind a question', { ok: true, held: true, asks: true, id: 'h1' }, true, 'taken back'],
  ['it waited behind a question, and went just now', { ok: true, held: true, asks: true, id: 'h1' }, false, 'gone'],
  ['it waited behind a question, and nobody can tell', { ok: true, held: true, asks: true, id: 'h1' }, undefined, 'unknown'],
  ['nobody knows whether it arrived', { ok: false, unknown: true, id: 'h1' }, undefined, 'unknown'],
  ['it did not arrive', { ok: false, reason: 'closed' }, undefined, 'not gone'],
]
const ORDER = { en: 'tell Docs to add the logo', vi: 'bảo Docs thêm cái logo nhé' }
const untagged = (text: string): string => text.replace(/\[\w+\] /g, '')
/** Its agent had it, and took the order to stop as well. */
const HAS = { en: 'Docs has it.', vi: 'Docs nhận được rồi.' }
const HAD = { en: 'It had reached Docs already. I told Docs to stop.', vi: 'Lời đã tới Docs rồi, nên đã nhắn Docs dừng lại.' }
/** They want back what went, in so many words or by a flat no right behind it: "Docs has it." was all they heard to "Don't do that.", and Docs went on (2027-01-02). */
const BACKS = { en: ['Never mind.', "Don't send it.", 'Cancel that.', 'Take that back.', 'I changed my mind.', "No, don't send it.", 'Stop.', 'No, stop.', 'Stop that.', "Don't.", 'No.', "Don't do that.", "No, don't.", 'Actually no.'], vi: ['Đừng gửi.', 'Thôi đừng gửi nữa.', 'Huỷ cái đó.', 'Đổi ý rồi.', 'Khoan, đừng gửi.', 'Dừng lại.', 'Thôi, dừng lại.', 'Đừng.', 'Không.'] }
/** These may only put it off, or be of anything: nothing goes by them, and right behind it they are asked. */
const NOS = { en: ['Later.', 'Not yet.'], vi: ['Thôi.', 'Để sau.'] }
/** Said to Chief: it holds its tongue. */
const WAITS = { en: ['Wait.', 'Hold on.', 'No, wait.', 'No, hold on.'], vi: ['Khoan.', 'Khoan đã.'] }

describe.each(['en', 'vi'] as const)('a no right after a sending (%s)', (tongue) => {
  describe.each(STATES)('%s', (_, became, isOff, state) => {
    it.each(NOS[tongue].flatMap((no) => [0, 11_000].map((after) => [no, after] as const)))('"%s" sends nothing, %i ms behind it: they are asked while it is fresh, and hear where it stands', async (no, after) => {
      devices.taking = async () => became
      devices.drop = async () => isOff
      await say(ORDER[tongue])
      await pass(after)
      const said = await say(no), isHeld = 'held' in became && !('asks' in became)
      if (state === 'gone' && !after) return expect([said, devices.sends.length]).toEqual([untagged(stopping('Docs', tongue).said), 1])
      expect(said).toBe(untagged(isHeld ? sendingSaid('busy', 'Docs', tongue) : sendingSaid(state, 'Docs', tongue)))
      expect(said).not.toContain('?')
      expect(devices.sends).toHaveLength(1)
    })
    it.each(BACKS[tongue])('"%s" is an order to stop', async (no) => {
      devices.taking = async () => became
      devices.drop = async () => isOff
      await say(ORDER[tongue])
      const stop = await say(no), isGone = state === 'gone'
      // What its agent has is taken back by an order to stop, at once: what became of that is said, and nothing is asked.
      expect(stop).toBe(untagged(isGone ? stoppedSaid([{ who: 'Docs', ...became }], tongue) : sendingSaid(state, 'Docs', tongue)))
      expect(stop).not.toContain('?')
      expect(devices.sends.slice(1).map(({ agentId, text }) => [agentId, text])).toEqual(isGone ? [[docs.id, stopping('Docs', tongue).words]] : [])
    })
  })

  it.each(WAITS[tongue])('"%s" is met with silence, and what they want then is still about that', async (wait) => {
    await say(ORDER[tongue])
    expect(await say(wait)).toBe('')
    expect(devices.sends).toHaveLength(1)
    expect(await say(BACKS[tongue][2]!)).toBe(HAD[tongue])
    expect(devices.sends).toHaveLength(2)
  })
  it('a no, and then in so many words that they want it back', async () => {
    await say(ORDER[tongue])
    await pass(11_000); expect(await say(NOS[tongue][0]!)).toBe(HAS[tongue])
    expect(await say(BACKS[tongue][2]!)).toBe(HAD[tongue])
  })
  // In a talk with nobody else heard, words alone make no silence of it (reviewWhom.spec.ts H0).
  it.each([[1.9], [undefined], [-6]])('the judge is not sure that it is said to Chief (%s): it does not go by itself', async (is) => {
    await say(ORDER[tongue]); odds = is
    expect(await say(BACKS[tongue][2]!)).toBe(untagged(stopping('Docs', tongue).said))
    expect(devices.sends).toHaveLength(1)
    odds = 4
    await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
    expect(devices.sends.slice(1).map(({ text }) => text)).toEqual([stopping('Docs', tongue).words])
  })
  it('Chief told them something else behind it: they are asked', async () => {
    mind = () => `<say>[curious] ${tongue === 'en' ? 'What would you like to know about Site?' : 'Muốn biết gì về Site?'}</say>`
    expect(await say(tongue === 'en' ? 'tell Docs to stop until tomorrow, and what about Site?' : 'Bảo Docs dừng tới mai nhé. Site sao rồi?')).toContain('Site')
    const { length } = devices.sends
    await say(BACKS[tongue][2]!)
    expect(devices.sends).toHaveLength(length)
  })
  it('begun while they were being told that it went, it is the same no', async () => {
    await say(ORDER[tongue])
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    expect(await say(BACKS[tongue][0]!)).toBe(HAD[tongue])
  })
  describe('while the sending is still going on', () => {
    let end: (answer: Awaited<ReturnType<FakeDevices['send']>>) => void
    beforeEach(() => { devices.taking = () => new Promise((done) => { end = done }) })
    const heardSince = (from: number): string => devices.clips.slice(from).map((one) => one.text).join(' ')
    // They hear "I'm passing that on." after a quarter of a second: with it said, and without.
    it.each([50, 600])('its end is waited for, and then said (%d ms)', async (ms) => {
      await say(ORDER[tongue]); await pass(ms)
      const from = devices.clips.length
      expect(await say(BACKS[tongue][0]!)).toBe('')
      await pass(1_000); devices.taking = async () => ({ ok: true }); end({ ok: true }); await pass(500)
      expect(heardSince(from)).toBe(HAD[tongue])
      expect(await say(tongue === 'en' ? 'did you send it?' : 'gửi chưa?')).toMatch(tongue === 'en' ? /^Docs has it: please stop that/ : /^Docs nhận được rồi: dừng việc vừa rồi/)
      expect(devices.sends).toHaveLength(2)
    })
    it('it is taken back where it waits behind a question by then', async () => {
      devices.drop = async () => true
      await say(ORDER[tongue]); await pass(600)
      const from = devices.clips.length
      await say(NOS[tongue][0]!); end({ ok: true, held: true, asks: true, id: 'h1' }); await pass(500)
      expect(heardSince(from)).toBe(untagged(sendingSaid('taken back', 'Docs', tongue)))
    })
    it('and after ten seconds they hear that it is still on its way', async () => {
      await say(ORDER[tongue]); await pass(600)
      const from = devices.clips.length
      await say(NOS[tongue][0]!); await pass(10_500)
      expect(heardSince(from)).toContain(untagged(sendingSaid('going', 'Docs', tongue)))
      expect(heardSince(from)).not.toMatch(/Noted|Nothing sent|Ghi nhận|Chưa gửi/)
      end({ ok: true })
    })
    it('"did you send it?" waits for it as well', async () => {
      await say(ORDER[tongue]); await pass(600)
      const from = devices.clips.length
      await say(tongue === 'en' ? 'did you send it?' : 'gửi chưa?'); end({ ok: true }); await pass(500)
      expect(heardSince(from)).toBe(tongue === 'en' ? 'Docs has it: add the logo.' : 'Docs nhận được rồi: thêm cái logo.')
    })
  })
  // "Told garden and bakery" took the microphone back after 0.9 s: they had begun to speak, and all of it was lost (2026-12-31).
  describe('what came of an order whose clip was over', () => {
    let end: (answer: Awaited<ReturnType<FakeDevices['send']>>) => void
    /** The clip ends with its order still on its way, they heard it, and the microphone is open for so long as that is known. */
    const opens = async (ms: number): Promise<number> => {
      devices.taking = () => new Promise((done) => { end = done })
      mind = () => '<say>[calm] To stop until tomorrow.</say>'
      const { length } = devices.clips
      await say(ORDER[tongue])
      for (let i = 0; i < 40 && devices.clips.length === length; i++) await pass(500)
      const from = devices.clips.length
      expect(from).toBe(length + 1)
      talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }); talk.line({ speaking: true })
      await pass(ms); end({ ok: true }); await pass(100)
      return from
    }
    const ASKS = tongue === 'en' ? 'What did you just ask Docs to do?' : 'Vừa nhờ Docs làm gì đấy?'
    // They pause in it before that time is over, or the Pro hears their voice and takes no clip.
    it.each([[100, true], [500, true], [880, false]])('waits where they have begun by then, and is told with what answers them (%d ms)', async (ms, isPaused) => {
      const from = await opens(ms)
      if (isPaused) await pass(700)
      else { devices.takes = ({ answers }) => answers !== undefined; await pass(1_500) }
      talk.line({ perhaps: { id: 'next', text: ASKS, silentMs: 500 } })
      await pass(4_000)
      expect(devices.clips).toHaveLength(from)
      talk.line({ heard: { id: 'next', text: ASKS } }); await pass(3_000)
      expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Docs/)
      expect(devices.sends).toHaveLength(1)
    })
    // The model had taken its time: the microphone opened 0.3 s after both agents had it, and 0.9 s before they heard so.
    it('is told in the same clip where the order went a moment before: no microphone opens in between', async () => {
      let goes = (): void => {}
      const { length } = devices.clips
      slow = new Promise<void>((done) => { goes = done })
      devices.taking = () => new Promise((done) => { end = done })
      await say(ORDER[tongue]); await pass(9_000); goes(); await pass(3_000)
      expect([devices.sends.length, devices.clips.length]).toEqual([1, length])
      end({ ok: true }); await pass(500)
      expect(devices.clips.slice(length).map((one) => one.text)).toEqual([expect.stringMatching(/Docs/)])
    })
    it('but opens where that takes longer, once and for all', async () => {
      let goes = (): void => {}
      const { length } = devices.clips
      slow = new Promise<void>((done) => { goes = done })
      devices.taking = () => new Promise((done) => { end = done })
      await say(ORDER[tongue]); await pass(9_000); goes(); await pass(5_000)
      expect(devices.clips).toHaveLength(length + 1)
      talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } })
      end({ ok: true }); await pass(2_000)
      expect(devices.clips.at(-1)!.text).toMatch(/Docs/)
    })
    it('and is told soon where nobody speaks', async () => {
      const from = await opens(880)
      expect(devices.clips).toHaveLength(from)
      await pass(700)
      expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Docs/)
    })
    it('and where what they had begun was nothing', async () => {
      const from = await opens(880)
      await pass(300); talk.line({ perhaps: { id: 'cough', text: 'And', silentMs: 500 } }); await pass(5_000)
      expect(devices.clips).toHaveLength(from)
      talk.line({ speaking: false }); await pass(1_000)
      expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Docs/)
    })
  })
  it('of two agents, the one that waits is taken back, and the one that has it is told to stop', async () => {
    devices.taking = async (to) => (to.agentId === docs.id ? { ok: true } : { ok: true, held: true, asks: true, id: 'h1' })
    devices.drop = async () => true
    await say(tongue === 'en' ? 'tell Docs and Site to stop until tomorrow' : 'bảo Docs và Site dừng tới mai nhé')
    if (!devices.sends.length) await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
    expect(await say(BACKS[tongue][0]!)).toBe(untagged(`${sendingSaid('taken back', 'Site', tongue)} ${HAD[tongue]}`))
    expect(devices.sends.slice(2).map(({ agentId }) => agentId)).toEqual([docs.id])
  })
  it('three minutes later, or behind something else that Chief said, it is none to that', async () => {
    const isOfIt = /had reached|to stop|Lời đã tới|dừng lại/
    await say(ORDER[tongue]); await pass(3 * 60_000)
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(NOS[tongue][0]!)).not.toMatch(isOfIt)
    await say(ORDER[tongue])
    mind = () => '<say>[happy] It is ten past twelve.</say>'
    await say(tongue === 'en' ? 'what time is it?' : 'mấy giờ rồi?')
    expect(await say(NOS[tongue][0]!)).not.toMatch(isOfIt)
  })

  it('once: neither a yes nor the same again behind that sends another', async () => {
    await say(ORDER[tongue]); await say(BACKS[tongue][0]!)
    await say(tongue === 'en' ? 'Yes.' : 'Ừ.'); await say(BACKS[tongue][0]!)
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([docs.id, docs.id])
    expect(devices.sends[1]!.text).toMatch(tongue === 'en' ? /stop/i : /dừng/i)
  })

  it('an order of theirs that was read back, and refused, went nowhere', async () => {
    expect(await say(tongue === 'en' ? 'tell Docs to delete the old list' : 'bảo Docs xoá danh sách cũ nhé')).toMatch(/\?$/)
    expect(await say(tongue === 'en' ? 'No.' : 'Không.')).toBe(sendingSaid('not gone', 'Docs', tongue).replace(/\[\w+\] /g, ''))
    expect(devices.sends).toEqual([])
  })
})

describe.each([
  ['en', 'They did a great job.', 'Noted.', 'tell Site to close the shop page tonight', /^I didn't send "tell Site to close the shop page tonight"\. Could you say the whole message again\?$/],
  ['vi', 'Tụi nó làm tốt ghê.', 'Ghi nhận rồi.', 'bảo Site đóng trang shop tối nay nhé', /^Chưa gửi lời nhắn "bảo Site đóng trang shop tối nay nhé"\. Nói lại cả câu giúp nhé\?$/],
] as const)('right after a sending (%s)', (tongue, remark, noted, order, unsent) => {
  beforeEach(async () => { await say(ORDER[tongue]); mind = () => '<say>[happy] Sent to Docs.</say>' })
  // "That is not sent yet" was heard of the order that had just gone: who says that again sends it twice.
  it('a remark is no order: nothing is said to be unsent', async () => {
    expect(await say(remark)).toBe(noted)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['<say>[happy] Sent to Docs.</say>', '-', ''])('nor where another question of that agent is before them, and the model gives "%s"', async (answer) => {
    const waits = (question: string) => decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x' })
    const [first] = ['Paint the door red?', 'Move the shelf up?'].map(waits)
    talk.line({ over: 'silence' }); await pass(50); talk.line({ touch: 'next', decision: first!.id }); await pass(50)
    expect(devices.clips.at(-1)!.text).toContain('Paint the door red?')
    expect(await say(tongue === 'en' ? 'Yes, do it.' : 'Ừ, làm đi.')).toMatch(/Docs/)
    mind = () => answer
    expect(await say(remark)).not.toMatch(/not sent|didn't send|say the whole|[Cc]hưa gửi/)
    expect(devices.sends).toHaveLength(2)
  })
  it('nor of words that may be of somebody else, where the model may not speak of its own', async () => {
    odds = -0.4
    mind = () => (tongue === 'en' ? '<say>[calm] They finished the page.</say>' : '<say>[calm] Tụi nó làm xong trang rồi.</say>')
    expect(await say(remark)).not.toMatch(/not sent|didn't send|say the whole|[Cc]hưa gửi/)
    expect(devices.sends).toHaveLength(1)
  })
  it('nor of a remark that the model wanted to send on, and could not', async () => {
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: `${remark} ${tongue === 'en' ? 'Paint the fence.' : 'Sơn hàng rào đi.'}`, words: remark }); return '<say></say>' }
    expect(await say(remark)).toBe(noted)
    expect(devices.sends).toHaveLength(1)
  })
  it('an order that did not go is named by its own words', () => {
    expect(notSentSaid(order, tongue).replace(/\[\w+\] /g, '')).toMatch(unsent)
    expect(asksWhole(notSentSaid(order, tongue))).toBe(true)
  })
})

it.each([
  ['Site said the total is wrong.', 'Noted.'], ['Site just told me the total is wrong.', 'Noted.'], ['Site nói tổng tiền bị sai.', 'Ghi nhận rồi.'], ['Site vừa báo là tổng tiền bị sai.', 'Ghi nhận rồi.'],
])('what an agent has said is told to Chief, and no word for that agent: "%s"', async (words, noted) => {
  mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Site'], message: `${words} Paint the fence.`, words: 'Paint the fence.' }); return '<say></say>' }
  expect(await say(words)).toBe(noted)
  expect(devices.sends).toEqual([])
})
it.each(['Site nói với Docs đóng trang shop nhé.', 'Bảo Site là tổng tiền bị sai.'])('and an order that did not go is still named: "%s"', async (words) => {
  mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Mail'], message: 'Look at the total again.', words }); return '<say></say>' }
  expect(await say(words)).not.toBe('Ghi nhận rồi.')
})

it.each([['en', 'did you send it?', "I can't tell whether Docs got it."], ['vi', 'gửi chưa?', 'Không rõ Docs đã nhận được chưa.']] as const)('asked later whether it arrived, what nobody knows is not said as "it did not" (%s)', async (tongue, asks, is) => {
  devices.taking = async () => ({ ok: false, unknown: true, id: 'h1' })
  await say(ORDER[tongue])
  expect(await say(asks)).toBe(is)
})

describe.each(['en', 'vi'] as const)('what they ask of it later is answered from what went, and from what became of it (%s)', (tongue) => {
  const ASKS = { en: ['what did you tell Docs?', 'What did you send to Docs?', 'what did you say to them?'], vi: ['em nói gì với Docs rồi?', 'đã nhắn gì cho Docs vậy?', 'bảo Docs làm gì rồi?'] }
  const became: Array<[string, Awaited<ReturnType<FakeDevices['send']>>, Sending]> = [
    ['its agent has it', { ok: true }, 'gone'], ['its agent is busy', { ok: true, held: true, id: 'h1' }, 'gone'], ['it waits behind a question', { ok: true, held: true, asks: true, id: 'h1' }, 'going'],
    ['nobody knows whether it arrived', { ok: false, unknown: true, id: 'h1' }, 'unknown'], ['it did not arrive', { ok: false, reason: 'closed' }, 'failed'],
  ]
  it.each(became.flatMap(([name, answer, state]) => ASKS[tongue].map((words) => [name, words, answer, state] as const)))('%s: "%s"', async (_, words, answer, state) => {
    devices.taking = async () => answer
    await say(ORDER[tongue])
    const went = devices.sends[0]!.text.split('\n')[0]!
    expect(await say(words)).toBe(toldSaid([{ state, who: ['Docs'], went }], tongue).replace(/\[\w+\] /g, ''))
    expect(devices.sends).toHaveLength(1)
  })
  it('and where somebody else is about too: they said those words aloud there, and ask for them', async () => {
    await say(ORDER[tongue])
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true }); talk.shared(); await pass(50)
    for (const words of ASKS[tongue]) expect(await say(words)).toBe(tongue === 'en' ? 'I told Docs to add the logo.' : 'Đã nhắn Docs, "Thêm cái logo".')
  })
  it('and an agent that was told nothing has none', async () => {
    await say(ORDER[tongue])
    expect(await say(tongue === 'en' ? 'what did you tell Site?' : 'em nói gì với Site rồi?')).toBe(tongue === 'en' ? 'Nothing went to Site.' : 'Chưa gửi gì cho Site.')
  })
})
describe('what went, as they ask for it', () => {
  const TITLE = 'Ask Docs to pick a one-word title for the picnic.'
  it.each([
    ['What did you just ask Docs to do?', 'I asked Docs to pick a one-word title for the picnic.'], ['What did you ask Docs?', 'I asked Docs to pick a one-word title for the picnic.'], ['What have you asked Docs to do?', 'I asked Docs to pick a one-word title for the picnic.'],
    ['What did you tell Docs?', 'I told Docs to pick a one-word title for the picnic.'], ['What did you send to Docs?', 'I told Docs to pick a one-word title for the picnic.'], ['What did you just say to Docs?', 'I told Docs to pick a one-word title for the picnic.'],
  ])('"%s"', async (words, is) => {
    await say(TITLE)
    expect(await say(words)).toBe(is)
  })
  it.each([['What did you just ask Docs to do?', ['I asked Docs to pick a one-word title for the picnic.']], ['What did you just ask', []]])('its voice is made as they pause: "%s"', async (words, made) => {
    await say(TITLE)
    const from = devices.made.length, heard = devices.pieces.length
    talk.line({ perhaps: { id: 'p', text: words } }); await pass(100)
    expect([devices.made.slice(from), devices.pieces.slice(heard)]).toEqual([made, []])
  })
  // "Your last message to Shop was to keep the equipment list": that was the one before (2027-01-01).
  it.each([
    ['What was my last message to Docs?', 'I told Docs to print the map.'], ['What was the last thing I told Docs?', 'I told Docs to print the map.'], ['What did I last ask Docs to do?', 'I asked Docs to print the map.'],
    ["What's your latest message to Docs?", 'I told Docs to print the map.'], ['Tin nhắn cuối của tôi cho Docs là gì?', 'Đã nhắn Docs, "Print the map".'],
  ])('"%s" is the last of two', async (words, is) => {
    await say(TITLE); await say('Tell Docs to print the map.')
    expect(await say(words)).toBe(is)
  })
  it('and where nothing went there, or they wrote there since, the model looks for it', async () => {
    let n = 0; mind = async () => { n++; return '<say>[calm] I have not seen one.</say>' }
    await say('What was my last message to Site?'); expect(n).toBeGreaterThan(0)
  })
  it('is each its own where two were told', async () => {
    mind = async () => { for (const [agent, message] of [['Docs', 'Print the map.'], ['Site', 'Write the intro.']] as const) await delivery.tell(talk.turn()!, { agents: [agent], message, words: message.slice(0, -1).toLowerCase() }); return '<say></say>' }
    await say('I want Docs to print the map, and Site to write the intro.')
    expect(devices.sends).toHaveLength(2)
    expect(await say('What did you just tell them?')).toBe('I told Docs to print the map, and Site to write the intro.')
    expect(await say('What did you just ask Site to do?')).toBe('I asked Site to write the intro.')
  })
  it('is once where both were told the same', async () => {
    await say('Tell Docs and Site to close at five.')
    expect(await say('What did you just tell them?')).toBe('I told Docs and Site to close at five.')
  })
  it.each([[[], 'Docs'], [[TITLE], 'Docs']])('is none where the last one did not go, and nothing older is told as that (%s)', async (before) => {
    for (const one of before) await say(one)
    const n = devices.sends.length
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Paint the fence.', words: 'draft a sign' }); return '<say></say>' }
    expect(await say('Get Docs to draft a sign for the picnic.')).toBe('Nothing went to Docs yet. Should I tell Docs to draft a sign for the picnic?')
    expect(devices.sends).toHaveLength(n)
    expect(await say('What did you just tell Docs?')).toBe('That did not go to Docs. Say it again, and I will send it.')
  })
  // "That did not go to Lamp.", and Lamp was deleting (2027-01-02).
  it.each(['tell the painter I am late', 'ask the baker for two more loaves'])('words that named no agent and went nowhere do not hide what that one got: "%s"', async (words) => {
    await say('Tell Docs to print the map.'); const n = devices.sends.length
    mind = async () => '<say>Sent.</say>'
    expect(await say(words)).toMatch(/I didn't send|Nothing went/)
    expect(devices.sends).toHaveLength(n)
    expect(await say('What did you send to Docs?')).toBe('I told Docs to print the map.')
  })
})

describe('what each of them got', () => {
  const ORDER = 'I want Docs to print the map, and Site to write the intro.'
  const order = async (...to: Array<[string, string]>): Promise<void> => {
    mind = async () => { for (const [agent, message] of to) await delivery.tell(talk.turn()!, { agents: [agent], message, words: message.slice(0, -1).toLowerCase() }); return '<say></say>' }
    await say(ORDER)
    expect(devices.sends).toHaveLength(to.length)
    mind = () => '<say>[calm] Docs was told to print the map, and Site was asked to confirm first.</say>'
  }
  it('is told of each', async () => {
    await order(['Docs', 'Print the map.'], ['Site', 'Write the intro.'])
    expect(await say('What exactly went to each of them?')).toBe('I told Docs to print the map, and Site to write the intro.')
  })
  // Of the two one had it. The other was told of as asked, where nothing had gone to it (2027-01-01).
  it.each(['What exactly went to each of them?', 'What did each of them get?', 'Who got what?'])('"%s", and one of the two got nothing', async (asks) => {
    await order(['Docs', 'Print the map.'])
    expect(await say(asks)).toBe('I told Docs to print the map. Nothing went to Site yet.')
  })
  it('and one of the two was only asked something, which Chief knew itself', async () => {
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Print the map.', words: 'print the map' }); return '<say>[calm] Site has the intro ready.</say>' }
    await say('Docs, print the map. Site, is the intro ready?')
    expect(devices.sends).toHaveLength(1)
    mind = () => '<say>[calm] I told Docs to print the map, and asked Site if the intro is ready.</say>'
    for (const asks of ['What exactly went to each of them?', 'Who got what?']) expect(await say(asks)).toBe('I told Docs to print the map. Nothing went to Site yet.')
  })
  it('and the model is told who got nothing of it, whatever they ask of it', async () => {
    await order(['Docs', 'Print the map.'])
    shown = ''; await say('Did you send anything else today?')
    expect(shown).toContain('Of this nothing went to Site.')
    expect(shown).toContain('Nothing has gone to Site of "I want Docs to print the map, and Site to write the intro.": it was neither told nor asked.')
    shown = ''; await say('How far is Docs with the map?')
    expect(shown).not.toContain('it was neither told nor asked')
  })
  it('and of two that both had it nothing of the kind is said to the model', async () => {
    await order(['Docs', 'Print the map.'], ['Site', 'Write the intro.'])
    shown = ''; await say('Did you send anything else today?')
    expect(shown).not.toMatch(/othing (?:went|has gone) to/)
  })
  it('and all that went to one of them since, in its order', async () => {
    await order(['Docs', 'Print the map.'], ['Site', 'Write the intro.'])
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Docs'], message: 'Fold the cards.', words: 'fold the cards' }); return '<say></say>' }
    await say('Get Docs to fold the cards.'); expect(devices.sends).toHaveLength(3); mind = () => '<say>[calm] All of it went.</say>'
    expect(await say('What exactly went to each of them?')).toMatch(/Docs to print the map.*Docs to fold the cards.*Site to write the intro/)
  })
  it('and where another one got something since, the model tells whom they mean', async () => {
    reader.add('Shop')
    await order(['Docs', 'Print the map.'], ['Site', 'Write the intro.'])
    mind = async () => { await delivery.tell(talk.turn()!, { agents: ['Shop'], message: 'Fold the cards.', words: 'fold the cards' }); return '<say></say>' }
    await say('Get Shop to fold the cards.'); expect(devices.sends).toHaveLength(3); mind = () => '<say>[calm] All of it went.</say>'
    shown = ''; await say('What exactly went to each of them?')
    expect(shown).not.toBe('')
  })
  it('and of one that they wrote to by hand since it is not said that nothing went there', async () => {
    await say('Tell Docs to print the map, and Site to write the intro.')
    const went = await say('What exactly went to each of them?')
    Object.assign(reader.agents().find(({ name }) => name === 'Site')!, { personAt: new Date(Date.now() + 1_000).toISOString() })
    expect([went, await say('What exactly went to each of them?')]).toEqual([expect.stringContaining('Nothing went to Docs and Site yet'), expect.not.stringContaining('Nothing went to Site')])
  })
  it('and who was only spoken of in an order is none of them', async () => {
    await say('Tell Docs to print the map.'); await say('Tell Docs that Site is late.')
    shown = ''; await say('What did you tell them today?')
    expect(shown).not.toMatch(/othing (?:went|has gone) to/)
  })
  it('and in their own tongue', async () => {
    await order(['Docs', 'Print the map.'])
    expect(await say('Gửi gì cho từng bên vậy?')).toMatch(/^Đã nhắn Docs.* Chưa gửi gì cho Site\.$/)
  })
})

// It surely did not arrive: the same goes once more by itself, and they are told. Where nobody knows, a second one may be the same words twice.
describe('what never arrived', () => {
  const ends = async (end: object, id = 'h1'): Promise<string> => { const from = devices.clips.length; talk.line({ sent: { id, agentId: docs.id, ok: false, ...end } }); await pass(100); return devices.clips.slice(from).map(({ text }) => text).join(' ') }
  const held = async (words = 'tell Docs to add the logo'): Promise<void> => { devices.taking = async () => ({ ok: true, held: true, id: 'h1' }); await say(words); expect(devices.sends).toHaveLength(1) }
  const went = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const LOGO = 'Docs: Add the logo.', LOGIN = 'Docs: Fix the login page.', stop = (name: string): string => `${name}: Please stop that: I changed my mind.`

  it.each([['it may pass', { ok: false, again: true as const }], ['nobody knows', { ok: false, unknown: true as const, id: 'h1' }], ['it would not help', { ok: false, reason: 'It is not running.' }], ['its question is over', { ok: false, over: 'closed' as const }]])('refused as they say it, %s: it goes once, and is told', async (_, became) => {
    devices.taking = async () => became
    expect(await say('tell Docs to add the logo')).not.toMatch(/Sent|is with Docs/); await pass(1_000)
    expect(went()).toEqual([LOGO])
  })
  it('nobody can tell: that is said, and nothing goes without a yes', async () => {
    await held()
    expect(await ends({ unknown: true })).toBe("I can't tell whether Docs got your message.")
    expect(await say('did Docs get it?')).toBe("I can't tell whether Docs got it.")
    expect(went()).toEqual([LOGO])
  })
  it.each(['Yes.', 'Yes, please.', 'Send it again.', 'Try again.', 'Gửi lại đi.'])('nobody can tell, and nothing is asked of it: "%s" sends it once more, once', async (words) => {
    await held(); await ends({ unknown: true }); devices.taking = async () => ({ ok: true })
    await say(words); expect(went()).toEqual([LOGO, LOGO])
    await say('Yes.'); expect(went()).toEqual([LOGO, LOGO])
  })
  it.each(['Okay.', 'Mhm.', 'Ừ.', 'Yes?', 'No.', 'Never mind.', "Don't send it again."])('and "%s" sends nothing', async (words) => {
    await held(); await ends({ unknown: true }); devices.taking = async () => ({ ok: true })
    await say(words); expect(went()).toEqual([LOGO])
  })
  it('nor does a yes that may have been heard wrong', async () => {
    await held(); await ends({ unknown: true }); devices.taking = async () => ({ ok: true })
    talk.line({ heard: { id: 'u1', text: 'Yes.', unsure: ['Yes'] } }); await pass(500)
    expect(went()).toEqual([LOGO])
  })
  it('lost once: it goes again in silence, and what comes of that is what they are told of it', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' })
    expect([await ends({ again: true }), went()]).toEqual(['', [LOGO, LOGO]])
    talk.line({ sent: { id: 'h2', agentId: docs.id, ok: true } }); await pass(100)
    expect(await say('did Docs get it?')).toBe('Docs has it: add the logo.')
  })
  it('the second one is lost as well: they are asked, and there is no third without a yes', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' }); await ends({ again: true })
    expect([await ends({ again: true }, 'h2'), went()]).toEqual(['Your word to Docs did not arrive. Send it again?', [LOGO, LOGO]])
    devices.taking = async () => ({ ok: true }); await say('Yes.')
    expect(went()).toEqual([LOGO, LOGO, LOGO])
  })
  it('told of twice, it goes again once', async () => {
    await held(); devices.taking = async () => ({ ok: true })
    await Promise.all([ends({ again: true }), ends({ again: true })])
    expect(went()).toEqual([LOGO, LOGO])
  })
  it.each([['delete the old list', /delete the old list/i], ['pay the printer', /pay the printer/i]])('"%s" cannot be undone: it goes again with their yes alone', async (words) => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
    await say(`tell Docs to ${words}`); await say('Yes.'); expect(devices.sends).toHaveLength(1)
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive. Send it again?')
    expect(devices.sends).toHaveLength(1)
    devices.taking = async () => ({ ok: true }); await say('Yes.')
    expect(devices.sends).toHaveLength(2)
  })
  it('its agent took something newer of theirs: they are asked, and nothing goes over that', async () => {
    await held(); await pass(1_000); reader.write(docs, 'person', 'Leave the logo for now.', { state: 'working' }); await pass(1_000)
    expect([await ends({ again: true }), went()]).toEqual(["'Add the logo' never reached Docs. Still send it?", [LOGO]])
  })
  it('in the quiet it goes at once, and as the quiet ends there is nothing to say', async () => {
    await held(); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); devices.taking = async () => ({ ok: true })
    expect([await ends({ again: true }), went()]).toEqual(['', [LOGO, LOGO]]); await pass(90_000)
    const from = devices.clips.length
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    expect(devices.clips.slice(from)).toEqual([])
  })
  it('a no, and it is lost after that: they are asked, and it does not go again by itself', async () => {
    await held(); await pass(11_000); expect(await say('No.')).toBe('Docs is busy, and gets it when it finishes.')
    devices.taking = async () => ({ ok: true })
    expect([await ends({ again: true }), went()]).toEqual(['Your word to Docs did not arrive. Send it again?', [LOGO]])
  })
  it.each([['refused', { ok: false, reason: 'It is not running.' }], ['nobody knows', { ok: false, unknown: true as const, id: 'h2' }]])('something newer was for that agent, whatever became of it (%s): the older does not go', async (_, became) => {
    await held(); await pass(1_000); devices.taking = async () => became; await say('tell Docs to stop until tomorrow'); await pass(1_000)
    devices.taking = async () => ({ ok: true }); await ends({ again: true })
    expect(devices.sends).toHaveLength(2)
  })
  it.each(['I changed my mind.', 'Never mind.', 'Cancel that.'])('"%s" goes to its agent, and the first goes no more, whatever becomes of either', async (words) => {
    await held(); devices.taking = async () => ({ ok: false, reason: 'It is not running.' })
    expect(await say(words)).toBe('I tried to tell Docs to stop. That did not reach Docs. It is not running. Send it again?')
    devices.taking = async () => ({ ok: true })
    expect([await ends({ again: true }), went()]).toEqual(['', [LOGO, stop('Docs')]])
  })
  it('"Never mind." is to what went last: of an older order to that agent they hear all the same', async () => {
    let n = 0
    devices.taking = async () => ({ ok: true, held: true, id: `h${++n}` })
    await say('tell Docs to fix the login page'); await say('tell Docs to add the logo'); await say('Never mind.')
    devices.taking = async () => ({ ok: true })
    expect([await ends({ again: true }, 'h2'), await ends({ again: true })]).toEqual(['', "'Fix the login page' never reached Docs. Still send it?"])
    expect(went()).toEqual([LOGIN, LOGO, stop('Docs')])
  })
  it.each([[{ again: true }, '', [LOGO]], [{ unknown: true }, "I can't tell whether Docs got your message.", []]] as const)('"Never mind." to another agent\'s order leaves this one as it is (%o)', async (end, said, more) => {
    await held(); devices.taking = async () => ({ ok: true })
    await say('tell Site to fix the login page'); expect(await say('Never mind.')).toMatch(/I told Site to stop\./)
    expect([await ends(end), went()]).toEqual([said, [LOGO, 'Site: Fix the login page.', stop('Site'), ...more]])
  })
  it.each(['Never mind.', 'Cancel that.'])('one goes again in silence, and "%s" is still to what they said last', async (words) => {
    await held(); devices.taking = async () => ({ ok: true })
    await say('tell Site to fix the login page'); await ends({ again: true }); await say(words)
    expect(went()).toEqual([LOGO, 'Site: Fix the login page.', LOGO, stop('Site')])
  })
  it('a word to stop that is lost does not go late', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' }); await say('Never mind.')
    expect([await ends({ again: true }), await ends({ again: true }, 'h2')]).toEqual(['', 'Your word to Docs did not arrive. Send it again?'])
    expect(went()).toEqual([LOGO, stop('Docs')])
  })
  it.each([['Never mind.', []], ['No.', []], ['Later.', []], ['tell Docs to leave the logo out', ['Docs: Leave the logo out.']]] as const)('"%s", said while it is looked at whether it may go again: it does not', async (words, more) => {
    await held()
    const whole = delivery.whole.bind(delivery)
    let on = (): void => {}
    vi.spyOn(delivery, 'whole').mockImplementationOnce(async (...of) => { await new Promise<void>((done) => { on = done }); return await whole(...of) })
    devices.taking = async () => ({ ok: true })
    await ends({ again: true }); await say(words); on(); await pass(500)
    expect(went()).toEqual([LOGO, ...more])
  })
  it('said twice, and nobody knew of either: the later one alone goes again, once', async () => {
    let n = 0
    devices.taking = async () => ({ ok: false, unknown: true, id: `h${++n}` })
    await say('tell Docs to add the logo'); await say('tell Docs to add the logo'); expect(went()).toEqual([LOGO, LOGO])
    devices.taking = async () => ({ ok: true })
    expect([await ends({ again: true }), went()]).toEqual(['', [LOGO, LOGO]])
    expect([await ends({ again: true }, 'h2'), went()]).toEqual(['', [LOGO, LOGO, LOGO]])
  })
  it('sent again, and nobody knows whether that arrived: they are told, once', async () => {
    await held(); devices.taking = async () => ({ ok: false, unknown: true, id: 'h2' }); await ends({ again: true })
    talk.line({ over: 'end' }); await pass(5 * 60_000)
    expect([devices.clips.filter(({ text }) => /can't tell|\?$/.test(text)).map(({ text }) => text), went()]).toEqual([["I can't tell whether Docs got your message."], [LOGO, LOGO]])
  })
  it('sending it again fails: they are asked', async () => {
    await held(); vi.spyOn(delivery, 'again').mockRejectedValueOnce(new Error('x'))
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive. Send it again?')
  })
})

it.each(['Never mind.', 'No, wait.', 'Cancel.'])('"%s", with a question put to them since, stops nobody by itself: they are asked', async (words) => {
  const site = reader.agents().find(({ name }) => name === 'Site')!
  await say('tell Docs to add the logo')
  const d = decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Send the newsletter now?').n, question: 'Send the newsletter now?', options: ['Yes, send it', 'Not now'], facts: [], spoken: 'Send the newsletter now?', pick: 0, yes: 0, no: 1, why: 'x' })
  talk.line({ touch: 'next', decision: d.id }); await pass(5_000)
  await say(words)
  expect(devices.sends.filter(({ agentId }) => agentId === docs.id)).toHaveLength(1)
})

// "Shall I tell Docs: yes Omar, I'm coming down?" was said into two people's talk.
describe('words to somebody in the room, with a question before them', () => {
  const asked = async (): Promise<void> => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Should the timer make a sound at the end?').n, question: 'Should the timer make a sound at the end?', options: ['Have the timer make a sound at the end.', 'No sound at the end of the timer.'], facts: [], spoken: 'Should the timer make a sound at the end?', pick: 0, yes: 0, no: 1, why: 'x' })
    talk.line({ over: 'silence' }); await pass(50); talk.line({ touch: 'next', decision: d.id }); await pass(50)
  }
  it.each([['yes omar im coming down in a minute', '-'], ['Yes Omar, take the box upstairs.', '-'], ['omar switch the fan off for me', '<say>[curious] Shall I tell Docs to switch the fan off?</say>']])('"%s": nothing is said, and nothing goes', async (words, out) => {
    await asked(); odds = -6; mind = () => out
    expect(await say(words)).toBe('')
    expect(devices.sends).toEqual([])
  })
  it.each([[6], [undefined]])('they are asked where it is theirs, or nobody could tell (%s)', async (is) => {
    await asked(); odds = is; mind = () => '-'
    expect(await say('yes, but after lunch and quietly')).not.toBe('')
  })
})
describe('what went before this talk is never told as if it had just gone', () => {
  const later = async (ms = 67 * 60_000): Promise<void> => {
    talk.line({ over: 'silence' }); await pass(ms)
    talk.line({ touch: 'talk' }); await pass(50)
  }
  it.each([
    ['What did you just tell Docs?', 'Nothing to Docs in this talk. The last was today at 12: I told Docs to pick a title.'],
    ['What did you just tell them?', 'Nothing in this talk. The last was today at 12: I told Docs to pick a title.'],
    ['What did you tell Docs?', 'That was today at 12: I told Docs to pick a title.'],
    ['Em vừa nhắn gì cho Docs vậy?', 'Trong cuộc này chưa nhắn gì cho Docs. Lần trước là lúc 12 giờ trưa nay: Đã nhắn Docs, "Pick a title".'],
  ])('"%s"', async (words, is) => {
    await say('Tell Docs to pick a title.'); await later()
    expect(await say(words)).toBe(is)
  })
  it('nor in a talk that has gone on for an hour', async () => {
    await say('Tell Docs to pick a title.'); await pass(67 * 60_000)
    expect(await say('What did you just tell Docs?')).toBe('That was today at 12: I told Docs to pick a title.')
  })
  it('and what went in it has just gone', async () => {
    await say('Tell Docs to pick a title.'); await later(); await say('Tell Docs to print the map.')
    expect(await say('What did you just tell Docs?')).toBe('I told Docs to print the map.')
  })
  it('nor is it old where they have only opened the talk again', async () => {
    await say('Tell Docs to pick a title.'); await later(5_000)
    expect(await say('What did you just tell Docs?')).toBe('I told Docs to pick a title.')
  })
})
