/** What Chief says of a sending is what became of it (chief.md, "What became of a sending"): each state of the delivery, in both tongues. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { proAges } from './private.js'
import { asksWhole, sendingSaid, toldSaid, notSentSaid, withoutClaims, type Sending } from './speech.js'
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
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = undefined
  docs = reader.add('Docs'); reader.add('Site')
  // A model that says of every sending what is not so.
  mind = () => "<say>[calm] I won't send that to Docs.</say>"
  // A Pro they have had for long: nothing on it is covered.
  const pros = ['1234567890abcdef']
  proAges(dir, () => Date.UTC(2025, 0, 1), () => {})(pros)
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: await mind(), tokens: 1, run: { out: '', ms: 1 } })), close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false, pros }); talk.line({ locked: false })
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
const NOS = { en: ["Don't.", 'Later.', 'Never mind.', "Don't send it."], vi: ['Đừng.', 'Thôi.', 'Để sau.', 'Đừng gửi.'] }

describe.each(['en', 'vi'] as const)('a no right after a sending (%s)', (tongue) => {
  describe.each(STATES)('%s', (_, became, isOff, state) => {
    it.each(NOS[tongue])('"%s"', async (no) => {
      devices.taking = async () => became
      devices.drop = async () => isOff
      await say(ORDER[tongue])
      expect(await say(no)).toBe(sendingSaid(state, 'Docs', tongue).replace(/\[\w+\] /g, ''))
      expect(devices.sends).toHaveLength(1)
    })
  })

  it.each(tongue === 'en' ? ['No, don\'t send it.', 'No, wait.'] : ['Thôi, đừng gửi.', 'Khoan, đừng gửi.'])('a no in two parts is one: "%s"', async (no) => {
    await say(ORDER[tongue])
    expect(await say(no)).toBe(untagged(sendingSaid('gone', 'Docs', tongue)))
    expect(devices.sends).toHaveLength(1)
  })
  it('begun while they were being told that it went, it is the same no', async () => {
    await say(ORDER[tongue])
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    expect(await say(NOS[tongue][0]!)).toBe(untagged(sendingSaid('gone', 'Docs', tongue)))
  })
  describe('while the sending is still going on', () => {
    let end: (answer: Awaited<ReturnType<FakeDevices['send']>>) => void
    beforeEach(() => { devices.taking = () => new Promise((done) => { end = done }) })
    const heardSince = (from: number): string => devices.clips.slice(from).map((one) => one.text).join(' ')
    // They hear "I'm passing that on." after a quarter of a second: with it said, and without.
    it.each([50, 600])('its end is waited for, and then said (%d ms)', async (ms) => {
      await say(ORDER[tongue]); await pass(ms)
      const from = devices.clips.length
      expect(await say(NOS[tongue][0]!)).toBe('')
      await pass(1_000); end({ ok: true }); await pass(500)
      expect(heardSince(from)).toBe(untagged(sendingSaid('gone', 'Docs', tongue)))
      expect(await say(tongue === 'en' ? 'did you send it?' : 'gửi chưa?')).toBe(tongue === 'en' ? 'Docs has it.' : 'Docs nhận được rồi.')
      expect(devices.sends).toHaveLength(1)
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
  it('of two agents, the one that has it and the one that waits are both told, and the first alone may be stopped', async () => {
    devices.taking = async (to) => (to.agentId === docs.id ? { ok: true } : { ok: true, held: true, asks: true, id: 'h1' })
    devices.drop = async () => true
    await say(tongue === 'en' ? 'tell Docs and Site to stop until tomorrow' : 'bảo Docs và Site dừng tới mai nhé')
    if (!devices.sends.length) await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
    expect(await say(NOS[tongue][0]!)).toBe(untagged(`${sendingSaid('taken back', 'Site', tongue)} ${sendingSaid('gone', 'Docs', tongue)}`))
    await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
    expect(devices.sends.slice(2).map(({ agentId }) => agentId)).toEqual([docs.id])
  })
  it('three minutes later, or behind something else that Chief said, it is none to that', async () => {
    const isOfIt = /already sent|Should I ask|Đã gửi cho|dừng lại nhé/
    await say(ORDER[tongue]); await pass(3 * 60_000)
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say(NOS[tongue][0]!)).not.toMatch(isOfIt)
    await say(ORDER[tongue])
    mind = () => '<say>[happy] It is ten past twelve.</say>'
    await say(tongue === 'en' ? 'what time is it?' : 'mấy giờ rồi?')
    expect(await say(NOS[tongue][0]!)).not.toMatch(isOfIt)
  })

  it('and a yes to "should I ask it to stop?" tells it so, once', async () => {
    await say(ORDER[tongue]); await say(NOS[tongue][0]!)
    await say(tongue === 'en' ? 'Yes.' : 'Ừ.')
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
    talk.line({ pro: true, quiet: false, pros: ['fedcba0987654321'] }); await pass(50)
    expect(await say(ASKS[tongue][0]!)).toBe(tongue === 'en' ? 'Docs has it.' : 'Docs nhận được rồi.')
  })
  it('and an agent that was told nothing has none', async () => {
    await say(ORDER[tongue])
    expect(await say(tongue === 'en' ? 'what did you tell Site?' : 'em nói gì với Site rồi?')).toBe(tongue === 'en' ? 'Nothing was sent lately.' : 'Gần đây chưa gửi gì.')
  })
})
