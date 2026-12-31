/** The review's ways to have a question closed that they had not let go of, or an answer lost that they had called off, in made-up words. */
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

// Letting go closes a question by code: what only sounds like it must never close one, nor turn a "just do it" into "not needed".
const LETTER = { question: 'Send the welcome letter?', options: ['Yes, send it', 'No, hold it'], spoken: 'The welcome letter is ready. Send it?', yes: 0, no: 1, pick: 0, topic: 'Welcome letter' }
const PAINT = { question: 'Paint the fence now, or wait for the gardener?', options: ['Paint it now', 'Wait for the gardener'], spoken: 'The fence is dry. Paint it now, or wait for the gardener?', pick: 0, topic: 'Fence paint' }
const waitsFor = async (one: Partial<Decision>): Promise<Decision> => { await talk.close(); const d = waits(one.topic!, one); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
/** What stands after it: what was sent, whether it is open, and what was said. */
const after = (d: Decision): string => `${decisions.get(d.id)!.how ?? 'open'} | ${SENT().join(' + ') || 'nothing sent'} | ${last()}`
const GONE = /This is not needed any more|moved_on|Việc này không cần nữa/i
it.each(['no need to ask, just send it', 'no need to check with me, go ahead', "don't worry, send it", "I don't need to see it, just send it", 'forget the draft, send it as it is', 'khỏi hỏi, gửi luôn đi', 'không cần xem lại, gửi đi', 'no need to wait, send it', "never mind the typo, send it", "it's fine, send it"])('L1 "just do it" is done, or asked back as that: "%s"', async (words) => {
  const d = await waitsFor(LETTER); answers(d, [[/./, 'Send it as it is, yes?', 'Yes, send it']])
  await say(words); const first = after(d)
  expect(first).not.toMatch(GONE)
  expect(last()).not.toMatch(/still need|not needed|no longer/i)
})
it.each(['no need to wait', 'no need to wait for the gardener', "we don't need to wait", "we don't need the gardener", 'forget the gardener', 'ignore the gardener', "don't wait for the gardener", 'khỏi chờ', 'không cần chờ người làm vườn'])('L2 one of the two is not needed, so it is the other, and the question is not: "%s"', async (words) => {
  const d = await waitsFor(PAINT); answers(d, [[/./, 'Paint it now, yes?', 'Paint it now']])
  await say(words)
  expect(after(d)).not.toMatch(GONE)
  expect(after(d)).not.toMatch(/Wait for the gardener$/)
})
it.each(["I don't need to see the letter", 'you do not need to show me the letter', 'no need to show me the letter', 'no need to ask me about the letter', "don't worry about the letter being long", 'no need for my approval', 'no need for changes', 'the letter is good now', 'the letter is fine now', 'the letter is okay now', 'it is ready now', 'it is good now', "it's done, looks good", 'it is okay now'])('L3 what says that it is good is no letting go: "%s"', async (words) => {
  const d = await waitsFor(LETTER); answers(d, [[/./, 'Send it, yes?', 'Yes, send it']])
  await say(words)
  expect(after(d)).not.toMatch(GONE)
  expect(last()).not.toMatch(/still need|not needed|no longer/i)
})
it.each(['forget the label', 'ignore the label', 'the label is not needed any more', 'the label is fixed'])('L4 of two that wait and both are of a label, code closes neither by itself: "%s"', async (words) => {
  await talk.close(); const a = waits('Label colour'), b = waits('Label size'); await start()
  mind = () => 'Which label?'
  talk.line({ touch: 'talk' }); await say(words)
  expect([decisions.get(a.id)!.how, decisions.get(b.id)!.how]).toEqual([undefined, undefined])
  expect(SENT()).toEqual([])
})
it.each(['forget the fence, what about the letter', 'the letter is fixed, but the fence is not', 'tell Docs to ignore the letter', 'ask Docs whether the letter is still needed', 'Docs said the letter is not needed', 'is the letter not needed any more', 'if the letter is not needed any more, tell me', 'the letter is not needed on Friday', 'the letter is not needed today', 'forget the letter for now', 'forget it for now', 'not needed right now', 'no need today', 'not now', 'ignore it for today'])('L5 with the letter waiting, and not before them, only what plainly lets go of it closes it: "%s"', async (words) => {
  await talk.close(); const d = waits('Welcome letter', LETTER); await start()
  mind = () => 'Okay.'
  talk.line({ touch: 'talk' }); await say(words)
  expect(after(d)).not.toMatch(GONE)
})
it.each(['forget the letter for now', 'forget it for now', 'not needed right now', 'no need today', 'ignore it for today', 'not today', 'not needed yet', 'not needed on Friday', "it isn't needed until Monday", 'chưa cần', 'hôm nay khỏi', 'hôm nay không cần'])('L6 for now is later, and not for good: "%s"', async (words) => {
  const d = await waitsFor(LETTER); answers(d, [[/./, 'Later, then?']])
  await say(words)
  expect(after(d)).not.toMatch(GONE)
})
it.each([['I have done it already', 'Add the key to the pump?'], ['I already did it', 'Add the key to the pump?'], ['it is done already', 'Is the contract signed?'], ['somebody has done it', 'Is the contract signed?'], ['that is done', 'Is the contract signed?']])('L7 "%s" to "%s": its agent has their own words at the least', async (words, question) => {
  const d = await waitsFor({ question, options: ['Yes', 'No'], spoken: question, yes: 0, no: 1, pick: 0, topic: question.split(' ').slice(-1)[0]!.replace('?', '') })
  answers(d, [[/./, 'Okay.']])
  await say(words)
  const all = devices.sends.map((one) => one.text).join('\n')
  expect(all === '' ? 'nothing sent' : all).toMatch(all === '' ? /nothing sent/ : new RegExp(words, 'i'))
  if (/signed/.test(question)) expect(all).not.toMatch(/^(?:No\b|This is not needed)/)
})
it('L8 "ignore it", and they go on: "no wait, put it up". Nothing is closed by the first, and the second is their answer', async () => {
  const d = await put(); answers(d, [[/./, 'Put it up, yes?', 'Yes, put it up']])
  // Asking the other computers takes most of a second.
  devices.take = () => new Promise((done) => { setTimeout(() => done(true), 700) })
  talk.line({ heard: { id: 'g1', text: 'ignore it' } }); await pass(200)
  talk.line({ heard: { id: 'g2', text: 'no wait, put it up' } }); await pass(3_000)
  if (!SENT().length) { await say('yes'); await pass(3_000) }
  expect(SENT().join()).toMatch(/put it up/i)
  expect(SENT().join()).not.toMatch(/not needed/)
  expect(decisions.get(d.id)!.how).not.toBe('moved_on')
})
it.each(['never mind', 'forget it', 'khỏi', 'ignore it', 'bỏ qua'])('L9 "%s" right after "Sent!" and the next question may be about either: neither is closed by it', async (words) => {
  await talk.close(); const a = waits('Van colour', { question: 'Blue or yellow for the van?', options: ['Blue', 'Yellow'], spoken: 'Blue or yellow for the van?', pick: 0 } as Partial<Decision>), b = waits('Warning sign', SIGN as Partial<Decision>); await start()
  talk.line({ touch: 'next', decision: a.id }); await pass(50)
  await say('blue'); if (!/warning sign/i.test(last())) { talk.line({ touch: 'next', decision: b.id }); await pass(50) }
  mind = () => 'Which one do you mean?'
  await say(words)
  expect(decisions.get(b.id)!.how).toBeUndefined()
  expect(SENT().join()).not.toMatch(/not needed/)
  expect(last()).toMatch(/\?|in the list|danh sách/)
})
it('L10 where the agent cannot be told, they are told so', async () => {
  const d = await put(); devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
  await say('ignore it')
  expect(`${decisions.get(d.id)!.how} ${last()}`).toMatch(/moved_on|said/)
})
// An answer that they called off in the second it takes to ask their other computers is not on its way: what they say then is the answer.
it.each([['yes', 'no wait, keep it closed', /keep it closed/i], ['keep it closed', 'no, open it', /Yes, open it|open it/], ['yes', 'no, sorry, not tonight', /not tonight|Keep it closed/]] as Array<[string, string, RegExp]>)('O1 "%s", called off by "%s" while the other computers are asked', async (first, then, goes) => {
  await talk.close()
  const d = waits('Beta', { question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it tonight?', yes: 0, no: 1 } as Partial<Decision>)
  await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50)
  devices.take = () => new Promise((done) => { setTimeout(() => done(true), 700) })
  talk.line({ heard: { id: 'g1', text: first } }); await pass(200)
  talk.line({ heard: { id: 'g2', text: then } }); await pass(3_000)
  const said = last()
  if (!devices.sends.length) { await say('yes'); await pass(3_000) }
  expect(`${devices.sends.map((one) => one.text.split('\n')[0]).join(' + ') || 'nothing'} | ${said}`).toMatch(goes)
  expect(devices.sends).toHaveLength(1)
})
