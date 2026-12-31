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
import { asksWhole, lostSaid, sendingSaid, stoppedSaid, toldSaid, notSentSaid, withoutClaims, type Sending } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, docs: ChiefAgent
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
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = 4
  docs = reader.add('Docs'); reader.add('Site')
  // A model that says of every sending what is not so.
  mind = () => "<say>[calm] I won't send that to Docs.</say>"
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: await mind(), tokens: 1, run: { out: '', ms: 1 } })), close: async () => {} },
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
const ORDER = { en: 'tell Docs to stop until tomorrow', vi: 'bảo Docs dừng tới mai nhé' }
const untagged = (text: string): string => text.replace(/\[\w+\] /g, '')
/** Its agent had it, and took the order to stop as well. */
const HAS = { en: 'Docs has it.', vi: 'Docs nhận được rồi.' }
const HAD = { en: 'It had reached Docs already. I told Docs to stop.', vi: 'Lời đã tới Docs rồi, nên đã nhắn Docs dừng lại.' }
/** In so many words they want back what went: that is an order. */
const BACKS = { en: ['Never mind.', "Don't send it.", 'Cancel that.', 'Take that back.', 'I changed my mind.', "No, don't send it."], vi: ['Đừng gửi.', 'Thôi đừng gửi nữa.', 'Huỷ cái đó.', 'Đổi ý rồi.', 'Khoan, đừng gửi.'] }
/** A no is none, whatever it is to. */
const NOS = { en: ["Don't.", 'Later.', 'No.', 'Not yet.', "Don't do that."], vi: ['Đừng.', 'Thôi.', 'Để sau.', 'Không.'] }
/** Said to Chief: it holds its tongue. */
const WAITS = { en: ['Wait.', 'Hold on.', 'No, wait.', 'No, hold on.'], vi: ['Khoan.', 'Khoan đã.'] }

describe.each(['en', 'vi'] as const)('a no right after a sending (%s)', (tongue) => {
  describe.each(STATES)('%s', (_, became, isOff, state) => {
    it.each(NOS[tongue])('"%s" sends nothing, and they hear where it stands', async (no) => {
      devices.taking = async () => became
      devices.drop = async () => isOff
      await say(ORDER[tongue])
      const said = await say(no), isHeld = 'held' in became && !('asks' in became)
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
    expect(await say(NOS[tongue][0]!)).toBe(HAS[tongue])
    expect(await say(BACKS[tongue][2]!)).toBe(HAD[tongue])
  })
  it.each([[1.9, 'asks'], [undefined, 'asks'], [-6, 'silence']] as const)('the judge is not sure that it is said to Chief (%s): it does not go by itself', async (is, how) => {
    await say(ORDER[tongue]); odds = is
    expect(await say(BACKS[tongue][2]!)).toBe(how === 'asks' ? untagged(stopping('Docs', tongue).said) : '')
    expect(devices.sends).toHaveLength(1)
    if (how === 'silence') return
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
      expect(await say(tongue === 'en' ? 'did you send it?' : 'gửi chưa?')).toBe(tongue === 'en' ? 'Docs has it.' : 'Docs nhận được rồi.')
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
      expect(heardSince(from)).toBe(tongue === 'en' ? 'Docs has it.' : 'Docs nhận được rồi.')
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

it.each([['en', 'did you send it?', "I can't tell whether Docs got it."], ['vi', 'gửi chưa?', 'Không rõ Docs đã nhận được chưa.']] as const)('asked later whether it arrived, what nobody knows is not said as "it did not" (%s)', async (tongue, asks, is) => {
  devices.taking = async () => ({ ok: false, unknown: true, id: 'h1' })
  await say(ORDER[tongue])
  expect(await say(asks)).toBe(is)
})

it.each([
  "I won't send that to Docs.", "I didn't send it.", "I haven't sent anything yet.", 'Nothing was sent.', "It hasn't been sent.", "I'll hold it for now.", "I'll hold off on that.", 'I asked Shop to look.', "Okay, I won't tell Docs.",
  'Chưa gửi gì cả.', 'Em chưa gửi đâu.', 'Sẽ không gửi câu đó cho Docs.', 'Mình không nhắn Docs nữa.', 'Để đó đã.', 'Đã bảo Docs rồi.', 'Đã nhắn Shop.',
])('the model never says it: "%s" is taken out', (claim) => {
  expect(withoutClaims(`${claim} The page is ready.`).text).toBe('The page is ready.')
})
it.each(["Docs won't send letters on a Friday.", 'The invite was not sent by Mail yet.', 'Mail has not sent the invites.', 'Docs chưa gửi thư mời.', "It won't start without the key.", 'I hold no opinion on that.'])('and "%s" is of the agents\' own work: it stays', (told) => {
  expect(withoutClaims(told).text).toBe(told)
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
    expect(await say(words)).toBe(toldSaid(state, 'Docs', went, tongue).replace(/\[\w+\] /g, ''))
    expect(devices.sends).toHaveLength(1)
  })
  it('and where somebody else may hear it, only that it is there', async () => {
    await say(ORDER[tongue])
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true }); talk.shared(); await pass(50)
    expect(await say(ASKS[tongue][0]!)).toBe(tongue === 'en' ? 'Docs has it.' : 'Docs nhận được rồi.')
  })
  it('and an agent that was told nothing has none', async () => {
    await say(ORDER[tongue])
    expect(await say(tongue === 'en' ? 'what did you tell Site?' : 'em nói gì với Site rồi?')).toBe(tongue === 'en' ? 'Nothing was sent lately.' : 'Gần đây chưa gửi gì.')
  })
})

// It surely did not arrive: the same goes once more by itself, and they are told. Where nobody knows, a second one may be the same words twice.
describe('what never arrived', () => {
  const ends = async (end: object, id = 'h1'): Promise<string> => { const from = devices.clips.length; talk.line({ sent: { id, agentId: docs.id, ok: false, ...end } }); await pass(100); return devices.clips.slice(from).map(({ text }) => text).join(' ') }
  const held = async (words = 'tell Docs to add the logo'): Promise<void> => { devices.taking = async () => ({ ok: true, held: true, id: 'h1' }); await say(words); expect(devices.sends).toHaveLength(1) }
  const lines = (): Array<Record<string, unknown>> => readFileSync(join(dir, 'talk.jsonl'), 'utf8').trim().split('\n').map((one) => JSON.parse(one) as Record<string, unknown>)

  it('a refusal that passes: the same words go once more in the same turn, and "sent" is said of what came of that', async () => {
    let n = 0
    devices.taking = async () => (n++ ? { ok: true } : { ok: false, again: true, reason: 'It did not take them.' })
    expect(await say('tell Docs to add the logo')).toMatch(/^(?:Sent to Docs!|Done, it is with Docs\.|It is with Docs now\.)$/)
    expect(devices.sends.map(({ text }) => text)).toEqual([devices.sends[0]!.text, devices.sends[0]!.text])
  })
  it('refused twice: they are told, asked nothing, and there is no third', async () => {
    devices.taking = async () => ({ ok: false, again: true, reason: 'It did not take them.' })
    expect(await say('tell Docs to add the logo')).toBe('That did not reach Docs. It did not take them.')
    await say('okay'); await pass(10 * 60_000)
    expect(devices.sends).toHaveLength(2)
  })
  it.each([['nobody knows', { ok: false, unknown: true as const, id: 'h1' }], ['it would not help', { ok: false, reason: 'It is not running.' }], ['its question is over', { ok: false, over: 'closed' as const }]])('%s: it goes once', async (_, became) => {
    devices.taking = async () => became
    await say('tell Docs to add the logo'); await pass(1_000)
    expect(devices.sends).toHaveLength(1)
  })
  it.each([['went', { ok: true }], ['busy', { ok: true, held: true, id: 'h2' }], ['not', { ok: false, reason: 'It is not running.' }], ['unknown', { ok: false, unknown: true as const, id: 'h2' }]] as const)('held, and lost: it goes again by itself, and they hear how that stands (%s)', async (how, became) => {
    await held(); devices.taking = async () => became
    expect(await ends({ again: true })).toBe(untagged(lostSaid(['Docs'], false, 'en', how)))
    expect(devices.sends.map(({ text }) => text)).toEqual([devices.sends[0]!.text, devices.sends[0]!.text])
    expect(devices.clips.at(-1)!.text).not.toContain('?')
  })
  it('nobody can tell: that is said, and nothing goes', async () => {
    await held()
    expect(await ends({ unknown: true })).toBe("I can't tell whether Docs got your message.")
    expect(await say('did Docs get it?')).toBe("I can't tell whether Docs got it.")
    expect(devices.sends).toHaveLength(1)
  })
  it('the second one is lost as well: they are told, and there is no third', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' }); await ends({ again: true })
    expect(await ends({ again: true }, 'h2')).toBe('Your word to Docs did not arrive.')
    await say('okay')
    expect(devices.sends).toHaveLength(2)
    devices.taking = async () => ({ ok: true }); await say('try again')
    expect(devices.sends).toHaveLength(3)
  })
  it('told of twice, it goes again once', async () => {
    await held(); devices.taking = async () => ({ ok: true })
    await Promise.all([ends({ again: true }), ends({ again: true })])
    expect(devices.sends).toHaveLength(2)
  })
  it.each([['delete the old list', /delete the old list/i], ['pay the printer', /pay the printer/i]])('"%s" cannot be undone: it goes again with their yes alone', async (words) => {
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
    await say(`tell Docs to ${words}`); await say('Yes.'); expect(devices.sends).toHaveLength(1)
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive. Send it again?')
    expect(devices.sends).toHaveLength(1)
    devices.taking = async () => ({ ok: true }); await say('Yes.')
    expect(devices.sends).toHaveLength(2)
  })
  it('its agent took something newer of theirs: they are told, and nothing goes over that', async () => {
    await held(); await pass(1_000); reader.write(docs, 'person', 'Leave the logo for now.', { state: 'working' }); await pass(1_000)
    expect(await ends({ again: true })).toBe("'Add the logo' never reached Docs.")
    expect(devices.sends).toHaveLength(1)
  })
  it('in the quiet it goes at once, and they hear so as the quiet ends', async () => {
    await held(); talk.line({ over: 'end' }); talk.line({ pro: true, quiet: true }); devices.taking = async () => ({ ok: true })
    expect(await ends({ again: true })).toBe('')
    expect(devices.sends).toHaveLength(2); await pass(90_000)
    const from = devices.clips.length
    talk.line({ pro: true, quiet: false }); talk.changed(); await pass(30_000)
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toContain('Your word to Docs did not arrive the first time. I sent it again.')
  })
  it('refused at the door, and held as it goes again: that was its second try', async () => {
    let n = 0
    devices.taking = async () => (n++ ? { ok: true, held: true, id: 'h1' } : { ok: false, again: true })
    await say('tell Docs to add the logo')
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive.')
    expect(devices.sends).toHaveLength(2)
  })
  it('a no, and it is lost after that: they are told, and it does not go again by itself', async () => {
    await held(); expect(await say('No.')).toBe('Docs is busy, and gets it when it finishes.')
    devices.taking = async () => ({ ok: true })
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each([['refused', { ok: false, reason: 'It is not running.' }], ['nobody knows', { ok: false, unknown: true as const, id: 'h2' }]])('something newer was for that agent, whatever became of it (%s): the older does not go', async (_, became) => {
    await held(); await pass(1_000); devices.taking = async () => became; await say('tell Docs to stop until tomorrow'); await pass(1_000)
    devices.taking = async () => ({ ok: true }); await ends({ again: true })
    expect(devices.sends).toHaveLength(2)
  })
  it.each(['I changed my mind.', 'Never mind.', 'Cancel that.'])('"%s" goes to its agent, and the first goes no more, whatever becomes of either', async (words) => {
    await held(); devices.taking = async () => ({ ok: false, reason: 'It is not running.' })
    expect(await say(words)).toBe('I tried to tell Docs to stop. That did not reach Docs. It is not running.')
    devices.taking = async () => ({ ok: true })
    expect(await ends({ again: true })).toBe('')
    expect(devices.sends).toHaveLength(2)
  })
  it('"Never mind." is to what went last: an older order to that agent, or one to another, goes again all the same', async () => {
    let n = 0
    devices.taking = async () => ({ ok: true, held: true, id: `h${++n}` })
    await say('tell Docs to fix the login page'); await say('tell Docs to add the logo'); await say('Never mind.')
    devices.taking = async () => ({ ok: true })
    expect(await ends({ again: true }, 'h2')).toBe('')
    expect(await ends({ again: true })).toBe("'Fix the login page' never reached Docs.")
  })
  it.each([[{ again: true }, 'Your word to Docs did not arrive the first time. I sent it again.', 4], [{ unknown: true }, "I can't tell whether Docs got your message.", 3]] as const)('"Never mind." to another agent\'s order leaves this one as it is (%o)', async (end, said, sends) => {
    await held(); devices.taking = async () => ({ ok: true })
    await say('tell Site to fix the login page'); expect(await say('Never mind.')).toMatch(/I told Site to stop\./)
    expect(await ends(end)).toBe(said)
    expect(devices.sends).toHaveLength(sends)
  })
  it.each(['Never mind.', 'Cancel that.'])('"%s" to what Chief just told of one agent stops no other', async (words) => {
    await held(); devices.taking = async () => ({ ok: true })
    await say('tell Site to fix the login page'); await ends({ again: true }); expect(devices.sends).toHaveLength(3)
    await say(words)
    expect(devices.sends).toHaveLength(3)
  })
  it('a word to stop that is lost does not go late', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' }); await say('Never mind.')
    expect(await ends({ again: true })).toBe('')
    expect(await ends({ again: true }, 'h2')).toBe('Your word to Docs did not arrive.')
    expect(devices.sends).toHaveLength(2)
  })
  it.each(['Never mind.', 'tell Docs to leave the logo out'])('"%s", said while it is looked at whether it may go again: it does not', async (words) => {
    await held()
    const whole = delivery.whole.bind(delivery)
    let on = (): void => {}
    vi.spyOn(delivery, 'whole').mockImplementationOnce(async (...of) => { await new Promise<void>((done) => { on = done }); return await whole(...of) })
    devices.taking = async () => ({ ok: true })
    await ends({ again: true }); await say(words); on(); await pass(500)
    expect(devices.sends).toHaveLength(2)
    expect(devices.sends[1]!.text).not.toBe(devices.sends[0]!.text)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('sent it again')
  })
  it('said twice, and nobody knew of either: the later one alone goes again', async () => {
    let n = 0
    devices.taking = async () => ({ ok: false, unknown: true, id: `h${++n}` })
    await say('tell Docs to add the logo'); await say('tell Docs to add the logo'); expect(devices.sends).toHaveLength(2)
    devices.taking = async () => ({ ok: true })
    await ends({ again: true }); expect(devices.sends).toHaveLength(2)
    await ends({ again: true }, 'h2'); expect(devices.sends).toHaveLength(3)
  })
  it('sending it again fails: they are told that it did not arrive', async () => {
    await held(); vi.spyOn(delivery, 'again').mockRejectedValueOnce(new Error('x'))
    expect(await ends({ again: true })).toBe('Your word to Docs did not arrive.')
  })
  it('is kept: what they were told of the first is how the second stands', async () => {
    await held(); devices.taking = async () => ({ ok: true, held: true, id: 'h2' }); await ends({ again: true })
    expect(lines().find((one) => one.landed)).toMatchObject({ landed: { id: 'h1', ok: false, again: { agent: docs.id, ok: true, held: true, id: 'h2', isAgain: true } } })
    talk.line({ sent: { id: 'h2', agentId: docs.id, ok: true } }); await pass(100)
    expect(await say('did Docs get it?')).toBe('Docs has it.')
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
