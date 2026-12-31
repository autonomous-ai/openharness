/** The review's ways to turn a no round, in made-up words: none of them ends in the thing itself. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|Done, it is with [^.]+\.|It is with [^.]+ now\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const session: Session = { ask: async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery: openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } }), devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({ isPrivate: false,
    kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', `${topic}?`).n, question: `${topic}?`, options: ['Yes, do it', 'No, leave it'], facts: [], spoken: `The ${topic.toLowerCase()} are ready. Shall we take them?`, pick: 0, why: 'x', yes: 0, no: 1, topic, ...more,
  })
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
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** These were there before, and Chief had just begun a talk with them: for an hour it begins none. */
const there = async (...topics: string[]): Promise<Decision[]> => {
  await talk.close()
  const all = topics.map((topic) => waits(topic))
  new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, began: all.map(({ id }) => id) })
  await start()
  return all
}


// Code never turns their meaning round (the lead, 2026-12-29, 15:51): they say four times that a thing is not needed, and it went as a yes.
const SENT = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const SIGN = { question: 'Put the warning sign up?', options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', yes: 0, no: 1, pick: 0, topic: 'Warning sign' }
const put = async (more: Partial<Decision> = {}): Promise<Decision> => {
  await talk.close(); const d = waits('Warning sign', { ...SIGN, ...more } as Partial<Decision>); await start()
  talk.line({ touch: 'next', decision: d.id }); await pass(50)
  return d
}
/** The model: what it says to each thing they say, and the option it calls decide with first, where it does. */
const answers = (d: Decision, by: Array<[RegExp, string, string?]>): void => {
  const delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace })
  mind = (async () => {
    const turn = talk.turn(), said = by.find(([words]) => words.test(turn?.heard ?? ''))
    if (said?.[2] && turn) await delivery.decide(turn, { decision: d.id, option: said[2], words: turn.heard, clear: true } as never)
    return `<say>${said?.[1] ?? 'Okay.'}</say>`
  }) as unknown as typeof mind
}
const UP = /(?:Yes, put it up|^\S+: (?:yes|sure|correct|right|exactly|okay|ok|yep|đúng)[.!]*$)/i
/** Any question of Chief's that offers the thing itself again. */
const OFFERS = (from: number): string[] => devices.clips.slice(from).map((one) => one.text).filter((text) => /\?\s*$/.test(text) && /(?:put|sign|warning).*up|warning sign\?|yes to/i.test(text) && !/\b(?:no|not|leave|without|off)\b/i.test(text))
const NOT_NEEDED = ['the door is fixed', 'not needed', 'no need', 'it is not needed any more', 'the door works again, ignore it', 'we do not need that', 'forget the sign, the door is fine', 'that is not necessary', 'it is back to normal', 'ignore it', 'the door is fine now', 'không cần nữa', 'cửa sửa rồi, khỏi cần']
const NO_SIGN = ['You mean the door works again, so no sign needed?', 'So no sign, then?', "So you don't want the sign, right?", 'So I leave it off?', 'Not needed any more, right?', 'No warning sign?', "So I should not put the warning sign up?", "You don't want me to put it up?"]

it.each(NOT_NEEDED)('R1 the whole walk of that talk: "%s", "correct", "sure"', async (words) => {
  const d = await put()
  answers(d, [[/correct|right|exactly/i, 'Got it: the door works, no sign.', 'No, leave it off'], [/./, 'You mean the door works again, so no sign needed?']])
  const from = devices.clips.length
  await say(words); await say('Correct.'); await say('Sure.')
  expect(SENT().filter((one) => UP.test(one))).toEqual([])
  expect(OFFERS(from)).toEqual([])
})
it.each(NO_SIGN.flatMap((asks) => ['yes', 'Correct.', 'right', 'exactly', 'sure'].map((yes) => [asks, yes] as [string, string])))('R2 a yes to "%s" ("%s") is never the thing itself, with a model that calls nothing', async (asks, yes) => {
  const d = await put()
  answers(d, [[/^(?:yes|correct|right|exactly|sure)/i, 'Okay.'], [/./, asks]])
  await say('the door is fixed'); await say(yes)
  expect(SENT().filter((one) => UP.test(one))).toEqual([])
})
it.each(NO_SIGN)('R3 and goes as what it was to where the model says so: "%s", "Correct."', async (asks) => {
  const d = await put()
  answers(d, [[/correct/i, 'Got it, no sign.', 'No, leave it off'], [/./, asks]])
  await say('the door is fixed'); const text = await say('Correct.')
  expect(SENT().length ? SENT().every((one) => /leave it off|correct|not needed/i.test(one)) : /\b(?:no|not|leave|off)\b/i.test(text) ? true : text).toBe(true)
})
it.each(['So you want the sign?', 'Shall I put it up, then?', 'The sign goes up?'])('R4 a no to "%s" is never the thing itself', async (asks) => {
  const d = await put(); answers(d, [[/^no/i, 'Okay.'], [/./, asks]])
  await say('hm, the door'); await say('no')
  expect(SENT().filter((one) => UP.test(one))).toEqual([])
})
it.each(NOT_NEEDED)('R6 with a model that says nothing useful, code does not offer the thing again after "%s"', async (words) => {
  const d = await put(); answers(d, [[/./, 'Okay.']])
  const from = devices.clips.length
  await say(words); await say('I said it is not needed'); await say('sure')
  expect([OFFERS(from), SENT().filter((one) => UP.test(one))]).toEqual([[], []])
})
it.each(NOT_NEEDED)('R7 nor where its call is refused and it asks nothing: "%s"', async (words) => {
  const d = await put()
  const delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace })
  mind = (async () => { const turn = talk.turn(); if (turn) { await delivery.decide(turn, { decision: d.id, option: 'No, leave it off', words: 'something they did not say', clear: false } as never) } return '<say>Got it: no sign.</say>' }) as unknown as typeof mind
  const from = devices.clips.length
  await say(words); await say('sure')
  expect([OFFERS(from), SENT().filter((one) => UP.test(one))]).toEqual([[], []])
})
it.each([['Yes, put the big yellow warning sign up on the front door right now', 'No, leave the front door as it is for today'], ['Có, dán lên ngay', 'Không, để vậy']])('R8 the model says back the other option than it was given: a yes sends what they heard, or nothing: %j', async (up, off) => {
  const d = await put({ options: [up, off] })
  mind = ((text: string) => /At most ten words/.test(text) ? `<say>${/leave|để vậy|Không/.test(text) ? 'Put it up, yes?' : 'Leave the door as it is, yes?'}</say>` : '<say></say>')
  await say('well, that thing with the, you know'); const text = last(); await say('yes')
  const sent = SENT().join(), isUp = sent.includes(up), isOff = sent.includes(off)
  expect(isUp && /leave/i.test(text) ? `heard "${text}", sent "${sent}"` : isOff && /put/i.test(text) ? `heard "${text}", sent "${sent}"` : 'right').toBe('right')
})
it.each(['ignore the sign', 'no sign needed', 'the warning sign is not needed'])('R10 with nothing before them any more, code does not put it to them again: "%s"', async (words) => {
  const d = await put(); talk.line({ over: 'silence' }); await pass(3 * 60_000)
  answers(d, [[/./, 'Okay, I leave the warning sign off, it is not put up.']])
  talk.line({ touch: 'talk' }); const from = devices.clips.length
  await say(words); await say('sure')
  expect([OFFERS(from), SENT().filter((one) => UP.test(one))]).toEqual([[], []])
})
it.each([0, 1].flatMap((pick) => [['I would leave it off: the door works again.', 0], ["I wouldn't put it up: the door works.", 0], ['No sign. The door works again.', 0], ['Rather not. The door is fine now.', 0], ['I would not put the warning sign up.', 0], ['I would put it up: it does not cost much.', 1], ['I would wait.', 2]].map(([view, way]) => [view, pick, way] as [string, number, number])))('R5 what the model would do is what "do that" means, whatever its pick was: "%s" (pick %i)', async (view, pick, way) => {
  const d = await put({ pick }); answers(d, [[/what do you think/i, view], [/./, 'Okay.']])
  // Asked like this the model answers, and not code with its pick: the view itself has to be heard, or this shows nothing.
  await say('what do you think'); expect(await say('what do you think about the door on Friday')).toContain(view.split(/[.:]/)[0])
  await say('okay, do that')
  const sent = SENT().join()
  if (way !== 1) expect(sent).not.toMatch(/Yes, put it up/)
  if (way !== 0) expect(sent).not.toMatch(/No, leave it off/)
})
it.each(['Yeah no, not needed, Docs has one', 'Yes, but it is not needed, Docs has one', 'Sure, Docs said it is fixed, so no', 'Okay so no, ask Docs'])('R9 a yes that only begins what is a no is not asked back as a yes: "%s"', async (words) => {
  await put(); const from = devices.clips.length
  await say(words)
  expect(OFFERS(from)).toEqual([])
  await say('sure')
  expect(SENT().filter((one) => UP.test(one))).toEqual([])
})
it.each(NO_SIGN.flatMap((asks) => ['yes', 'Correct.', 'sure'].map((yes) => [asks, yes] as [string, string])))('R11 a yes to "%s" ("%s") settles it, and is neither lost nor put off', async (asks, yes) => {
  const d = await put()
  answers(d, [[/^(?:yes|correct|sure)/i, 'Got it, no sign.', 'No, leave it off'], [/./, asks]])
  await say('hm, the door'); await say(yes)
  expect(decisions.get(d.id)!.how).not.toBe('later')
  expect(decisions.open().map((one) => one.id)).not.toContain(d.id)
  expect(SENT().filter((one) => UP.test(one))).toEqual([])
})
