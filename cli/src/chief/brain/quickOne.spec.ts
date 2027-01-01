/** One question alone, short and with nobody near, is put to them at once: "Got a minute?" cost a turn that no colleague would ask for (the product owner, 2027-01-01). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { aloudOf } from './quickOne.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number, whom: (() => Promise<number>) | undefined, mic: () => Promise<boolean>

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  talk = openTalk({ ...(whom && { whom }), book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined, isMicHeld: () => mic() })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const PRICES = { topic: 'Phone prices', question: 'Keep the old prices, or raise them?', spoken: 'Keep the old prices, or raise them?', options: ['Keep the old prices', 'Raise them'] }
/** What Shop waits for. */
const asks = (more: Partial<Decision> = {}, of = 2): Decision => {
  const agent = agents[of]!, its = { ...PRICES, ...more }
  return decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', its.question).n, facts: [], pick: 0, why: 'x', ...its })
}
/** What Chief says next to [words], '' for nothing. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.length > from ? devices.clips.at(-1)!.text : ''
}
const last = (): string => devices.clips.at(-1)?.text ?? ''

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  agents = ['Site', 'Docs', 'Shop', 'Mail', 'Cleaner'].map((name) => reader.add(name))
  steps = new Map()
  asked = []
  voices = 0
  whom = undefined
  mic = async () => false
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** The Pro has been there for a while, and then Shop asks. */
const opens = async (more: Partial<Decision> = {}): Promise<Decision> => { await pass(10 * MINUTE); const d = asks(more); await pass(25_000); return d }
const MINUTE = 60_000, QUICK = 'Quick one from Shop: keep the old prices, or raise them?', ASKS = 'Shop has a question about phone prices. Got a minute?'

describe('a question that is put at once', () => {
  it('is the whole of it, and their answer goes', async () => {
    await opens()
    expect(last()).toBe(QUICK)
    expect(await say('Raise them.')).toMatch(/^(?:Told Shop: raise them|Raise them, sent to Shop)\.$/)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Yes.', 'Yeah, sure.', 'Okay.'])('"%s" alone to two ways picks none: which one is asked', async (words) => {
    await opens()
    expect(await say(words)).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
    expect(decisions.open()).toHaveLength(1)
  })
  // What was not heard is answered by nothing: a yes had gone to the agent (the review, 2027-01-01).
  it.each([0, 300, 1_200, 1_900, 2_600].flatMap((ms) => ['Yes.', 'Okay.', 'No.'].map((words) => [ms, words] as const)))('cut after %s ms, "%s" answers nothing that they had not heard', async (ms, words) => {
    await opens({ topic: 'Round logo', question: 'Take the round logo?', spoken: 'Shall we take the round logo?', options: ['Yes, take it', 'No, leave it'], yes: 0, no: 1 })
    expect(last()).toBe('Quick one from Shop: shall we take the round logo?')
    const { id } = devices.clips.at(-1)!
    if (ms) talk.line({ speaks: { id, voice: 1, began: 1 } })
    await pass(ms)
    talk.line({ said: { id, ok: false } })
    const from = devices.clips.length
    await say(words); await pass(5_000)
    expect(devices.sends).toEqual([])
    if (words !== 'No.') expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/shall we take the round logo\?/i)
  })
  // "Keep the music on, to Shop?" was a pick of Chief's own (the product owner, 2027-01-01).
  it.each([['Keep the music on', 'Stop'], ['Keep the blue box', 'Wait'], ['Take the train', 'Leave it'], ['Add a map', 'Keep it as it is']].flatMap((two) => ['Yes.', 'Sure.', 'Okay, yes.'].map((words) => [...two, words] as const)))('of "%s" and "%s", "%s" alone picks neither: which one is asked', async (one, other, words) => {
    const question = `${one}, or ${other.toLowerCase()}?`
    await opens({ topic: 'The next step', question, spoken: question, options: [one, other] })
    expect(last()).toBe(`Quick one from Shop: ${one.toLowerCase()}, or ${other.toLowerCase()}?`)
    expect(await say(words)).toBe(question)
    await say('Yes.')
    expect(devices.sends).toEqual([])
  })
  it.each([['Shall I fix it or not?', 'Yes.', 'en'], ['Shall I fix it, or not?', 'Yes please.', 'en'], ['Sửa menu hay không?', 'Ừ.', 'vi'], ['Sửa menu không?', 'Có.', 'vi']] as const)('"%s" asks one thing, and "%s" is a yes to it', async (spoken, words, tongue) => {
    const isVi = tongue === 'vi'
    await opens({ topic: 'The menu', question: spoken, spoken, options: isVi ? ['Có, sửa menu', 'Không, để nguyên'] : ['Yes, fix it', 'No, leave it'], yes: 0, no: 1 })
    if (!/menu|fix it/i.test(last())) await say(isVi ? 'Ừ.' : 'Yes.')
    await say(words)
    if (!devices.sends.length) await say(words)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Yes, please do.', 'Please do.', 'Yes, fix it.', 'Do it.', 'Yes, do it.', 'Fix it.', 'Yeah, go ahead and fix it.'])('"%s" to "Fix it, or leave it?" is to fix it', async (words) => {
    await opens({ topic: 'The menu', question: 'Fix it, or leave it?', spoken: 'Fix it, or leave it?', options: ['Fix it', 'Leave it'] })
    expect(last()).toBe('Quick one from Shop: fix it, or leave it?')
    await say(words)
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/fix it/i)])
  })
  // Heard whole the second time, its yes counts: it was read a third time (2027-01-01).
  it('cut, then "Sorry?" and heard whole: a yes is to it', async () => {
    await opens({ topic: 'Round logo', question: 'Take the round logo?', spoken: 'Shall we take the round logo?', options: ['Yes, take it', 'No, leave it'], yes: 0, no: 1 })
    const cut = devices.clips.at(-1)!.id
    talk.line({ speaks: { id: cut, voice: 1, began: 1 } }); await pass(300); talk.line({ said: { id: cut, ok: false } })
    await say('Sorry?')
    const { id } = devices.clips.at(-1)!
    talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(500)
    await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/take it/i)])
  })
  it('cut, then "Sorry?" and cut once more: nothing goes before all of it was heard', async () => {
    await opens({ topic: 'Round logo', question: 'Take the round logo?', spoken: 'Shall we take the round logo?', options: ['Yes, take it', 'No, leave it'], yes: 0, no: 1 })
    const cut = devices.clips.at(-1)!.id
    talk.line({ speaks: { id: cut, voice: 1, began: 1 } }); await pass(300); talk.line({ said: { id: cut, ok: false } })
    expect(await say('Sorry?')).toMatch(/shall we take the round logo\?$/i)
    const again = devices.clips.at(-1)!.id
    talk.line({ speaks: { id: again, voice: 1, began: 1 } }); await pass(1_900); talk.line({ said: { id: again, ok: false } })
    expect(await say('Yes.')).toMatch(/shall we take the round logo\?$/i); expect(devices.sends).toEqual([])
    const { id } = devices.clips.at(-1)!
    talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(500)
    await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/take it/i)])
  })
  it('"What?" has it once more, and "Not now." leaves it', async () => {
    await opens()
    expect(await say('What?')).toMatch(/keep the old prices, or raise them\?/i)
    expect(await say('Not now.')).toBe("I'll ask again in an hour.")
    expect([devices.sends, decisions.all().at(-1)!.how]).toEqual([[], 'later'])
  })
  it('silence leaves it, and the next time it still needs an answer', async () => {
    await opens()
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    for (let i = 0; i < 60 && devices.clips.length === from; i++) await pass(MINUTE / 2)
    expect(last()).toBe('Shop still needs an answer. Keep the old prices, or raise them?')
    expect(await say('Keep the old prices.')).toMatch(/Shop/)
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['Keep the old prices'])
  })
  it('the next time beside others they are asked whether they want to hear it', async () => {
    await opens()
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    talk.line({ voices: true }); await pass(5 * MINUTE); talk.line({ voices: false })
    for (let i = 0; i < 40 && devices.clips.length === from; i++) { talk.line({ voices: true }); await pass(MINUTE); talk.line({ voices: false }); await pass(30_000) }
    expect(devices.clips[from]!.text).toBe("Shop's still waiting. Want to hear the question again?")
  })
  it('in Vietnamese as well', async () => {
    await pass(10 * MINUTE); talk.line({ touch: 'talk' }); await pass(50); await say('Chào Chief, hôm nay thế nào rồi?'); talk.line({ over: 'end' }); await pass(10 * MINUTE)
    asks({ topic: 'Giá điện thoại', question: 'Giữ giá cũ, hay tăng giá?', spoken: 'Giữ giá cũ, hay tăng giá?', options: ['Giữ giá cũ', 'Tăng giá'] }); await pass(25_000)
    expect(last()).toBe('Shop hỏi nhanh: giữ giá cũ, hay tăng giá?')
  })
})

// On a real Pro it never came: something old was always in the book (2027-01-01).
describe('what they were told of before does not count', () => {
  const TENT = { topic: 'Camp list', question: 'The torch, or the sleeping bag?', spoken: 'The torch, or the sleeping bag?', options: ['The torch', 'The sleeping bag'] }
  const heardLast = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(4_000); talk.line({ said: { id, ok: true } }); await pass(500) }
  it('one old one waits, and one new comes', async () => {
    await opens(); await heardLast(); talk.line({ over: 'silence' }); await pass(5 * MINUTE)
    asks(TENT, 1); await pass(5 * MINUTE)
    expect(last()).toBe(`Quick one from ${agents[1]!.name}: the torch, or the sleeping bag?`)
    await heardLast(); await say('The torch.')
    expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([[agents[1]!.id, 'The torch']]); expect(decisions.open()).toHaveLength(1)
  })
  it('so it is as the old one is due again at that very time', async () => {
    await opens(); await heardLast(); talk.line({ over: 'silence' }); await pass(580_000)
    asks(TENT, 1); await pass(MINUTE)
    expect(devices.clips.map(({ text }) => text)).toEqual([QUICK, `Quick one from ${agents[1]!.name}: the torch, or the sleeping bag?`])
  })
  it('two new ones beside an old one do', async () => {
    await opens(); await heardLast(); talk.line({ over: 'silence' }); await pass(5 * MINUTE)
    asks(TENT, 1); asks({ topic: 'Box colour', question: 'A red box, or a blue one?', spoken: 'A red box, or a blue one?', options: ['A red box', 'A blue one'] }, 2); await pass(5 * MINUTE)
    expect(last()).not.toMatch(/^Quick one/)
  })
})

describe('and "Got a minute?" stays', () => {
  // "A fox. You picked a hare." had told them of the question that was through (the review, 2027-01-01).
  it.each(["What's the other one?", "What's the other thing?", 'What was the other thing?'])('of two things "%s" is the second, once the first is through', async (words) => {
    await pass(10 * MINUTE); asks(); asks({ topic: 'Bench wood', question: 'Oak or birch for the long bench at the gate, which everybody from the school and the harbor sits on in the summer, and which the rain gets at from the west?', spoken: 'The long bench at the gate needs its wood. Oak, or birch? Everybody from the school and the harbor sits on it in the summer, and the rain gets at it from the west all winter long, so that the last one was gone in four years, which the school did not like.', options: ['Oak', 'Birch'] }, 1); await pass(25_000)
    expect(last()).toMatch(/^Two things need your attention/)
    await say('Yes.'); await say('Raise them.'); expect(devices.sends).toHaveLength(1)
    const { id, text } = devices.clips.at(-1)!; expect(text).not.toMatch(/birch/i)
    talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(200)
    expect(await say(words)).toMatch(/birch/i); expect(devices.sends).toHaveLength(1)
  })
  // Their yes to "First up, ..." was to the news by then, and opened nothing (the review, 2027-01-01).
  it('what an order brought waits while they are told that two need them', async () => {
    await pass(MINUTE); talk.line({ touch: 'talk' }); await pass(50)
    await say('Tell Docs to check the poster.')
    const told = devices.clips.at(-1)!.id
    talk.line({ speaks: { id: told, voice: 1, began: 1 } }); talk.line({ said: { id: told, ok: true } }); await pass(50); talk.line({ over: 'end' }); await pass(MINUTE)
    reader.write(agents[1]!, 'person', devices.sends[0]!.text, { state: 'working' })
    await pass(10 * MINUTE)
    asks(); asks({ topic: 'Camp list', question: 'The torch, or the sleeping bag?', spoken: 'The torch, or the sleeping bag?', options: ['The torch', 'The sleeping bag'] }, 3); await pass(25_000)
    expect(last()).toBe("Two things need your attention. First up, Shop's question about phone prices.")
    const { id } = devices.clips.at(-1)!
    talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } })
    reader.write(agents[1]!, 'agent', 'The poster is checked and ready.', { state: 'idle' }); await pass(15_000)
    expect(last()).toMatch(/First up/)
    expect(await say('Yes.')).toBe(PRICES.spoken)
  })
  it('where two wait', async () => {
    await pass(10 * MINUTE); asks(); asks({ topic: 'Box colour', question: 'A red box, or a blue one?', spoken: 'A red box, or a blue one?', options: ['A red box', 'A blue one'] }, 1); await pass(25_000)
    expect(last()).toBe("Two things need your attention. First up, Shop's question about phone prices.")
  })
  it.each([
    ['somebody talks near', async () => { talk.line({ voices: true }); await pass(20_000); talk.line({ voices: false }); await pass(MINUTE) }],
    ['the Pro has only just come', async () => { talk.line({ pro: false, quiet: false }); await pass(MINUTE); talk.line({ pro: true, quiet: false }); await pass(30_000) }],
    ['nobody knows whether the microphone is free', async () => { mic = async () => { throw new Error('not known') } }],
    ['somebody else has just spoken to them', async () => { whom = async () => -6; await talk.close(); await start(); await pass(10 * MINUTE); talk.line({ touch: 'talk' }); await pass(50); await say('Did you feed the cat this morning?'); await say('I put the soup on the stove for you.'); talk.line({ over: 'end' }); await pass(2 * MINUTE) }],
  ] as Array<[string, () => Promise<unknown>]>)('where %s', async (_, is) => {
    await pass(10 * MINUTE); await is(); asks(); await pass(40_000)
    expect(last()).toBe(ASKS)
  })
  it('where they come back', async () => {
    await pass(10 * MINUTE)
    const left = new Date().toISOString()
    reader.goes({ there: false, since: left, lastWord: left, deskAt: left }); await pass(20 * MINUTE)
    asks(); await pass(5 * MINUTE)
    const back = new Date().toISOString()
    reader.goes({ there: true, since: back, lastWord: left, deskAt: back, wentAt: left }); reader.touches(); await pass(5_000)
    expect(last()).toBe('Welcome back. Shop has a question about phone prices. Want to hear it?')
  })
})

describe('what of a question is heard at once', () => {
  const of = (more: Partial<Decision>): string | undefined => aloudOf({ kind: 'design', facts: [], ...PRICES, ...more } as unknown as Decision, 'en')
  it('all of it, in one sentence', () => {
    expect(of({})).toBe(PRICES.spoken)
    expect(of({ question: 'Shall we take the round logo?', spoken: 'Shall we take the round logo?', options: ['Yes, take it', 'No, leave it'], yes: 0, no: 1 })).toBe('Shall we take the round logo?')
    expect(of({ spoken: 'Shop asks: keep the old prices, or raise them?' })).toBe('keep the old prices, or raise them?')
  })
  it.each([
    ['a second sentence', { spoken: 'The new prices are in. Keep the old prices, or raise them?' }], ['a way they would not hear', { options: ['Keep the old prices', 'Raise them', 'Ask Mia'] }],
    ['the other way left out', { question: 'Keep the blue box?', spoken: 'Keep the blue box?', options: ['Keep the blue box', 'Go with red'], yes: 0, no: 1 }],
    ['more than fifteen words', { spoken: 'Keep the old prices for all of the phones that we have on the first page, or raise them?' }], ['no question', { spoken: 'Keep the old prices, or raise them.' }],
    ['something deleted', { question: 'Delete the old page, or keep it?', spoken: 'Delete the old page, or keep it?', options: ['Delete the old page', 'Keep it'] }],
    ['something published', { question: 'Publish the page, or wait?', spoken: 'Publish the page, or wait?', options: ['Publish the page', 'Wait'] }], ['what costs', { kind: 'spend' }], ['a sum', { question: 'Keep $40, or raise it?', spoken: 'Keep $40, or raise it?', options: ['Keep $40', 'Raise it'] }],
    ...[['what goes live', 'Go live', 'wait'], ['what is ordered', 'Order the chairs', 'wait'], ['what is renewed', 'Renew the plan', 'wait'], ['a post', 'Tweet it', 'wait'], ['a call', 'Call the school', 'wait'], ['an offer', 'Accept the offer', 'wait'], ['what is lent', 'Lend her the car', 'wait'], ['bucks', 'Forty bucks', 'fifty bucks'], ['a roll-out', 'Roll out tonight', 'wait'], ['a form sent in', 'Submit the form', 'wait'], ['an answer to somebody outside', 'Reply to the customer', 'wait'], ['money', 'Wire the money', 'wait'],
      ['a sum in words', 'Forty dollars', 'fifty dollars'], ['a pension', 'Move the pension', 'keep it'], ['what is sold', 'Sell the car', 'keep it'], ['what is booked', 'Book the flight', 'wait'], ['what is in the way of another', 'Replace the old file', 'keep both'],
      ['health', 'Weight loss plan', 'sleep plan'], ['a surgeon', 'Ask the surgeon', 'ask the nurse'], ['how they feel', 'Depression page', 'anxiety page'], ['who is hired', 'Hire Anna', 'hire Ben'], ['their job', 'Quit the job', 'stay'], ['who they live with', 'Settle with the ex wife', 'wait'],
    ].map(([name, one, other]) => [name, { question: `${one}, or ${other}?`, spoken: `${one}, or ${other}?`, options: [one, other] }] as [string, Partial<Decision>]),
    ['a test of their blood in its topic', { topic: 'HIV test' }],
    ['a password', { question: 'Keep the wifi password, or a new one?', spoken: 'Keep the wifi password, or a new one?', options: ['Keep the wifi password', 'A new one'] }],
    ['a salary', { question: 'Keep the salary as it is, or raise it?', spoken: 'Keep the salary as it is, or raise it?', options: ['Keep the salary', 'Raise it'] }], ['a debt in its topic', { topic: 'Bank loan' }],
    ['a doctor', { question: 'The doctor on Monday, or on Tuesday?', spoken: 'The doctor on Monday, or on Tuesday?', options: ['Monday', 'Tuesday'] }], ['another language', { question: 'Giữ giá cũ, hay tăng giá?', spoken: 'Giữ giá cũ, hay tăng giá?', options: ['Giữ giá cũ', 'Tăng giá'] }],
    ['a plan against their word', { warning: { against: 'x' } }], ['what is answered at the keyboard', { isAtKeyboard: true }],
  ] as Array<[string, Partial<Decision>]>)('not with %s', (_, more) => { expect(of(more)).toBeUndefined() })
})
