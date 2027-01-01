/** One talk, begun by either side the same way, in the owner's words of 29 December (chief.md, "A talk, and three screens"). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number, whom: (() => Promise<number>) | undefined

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } })
  const session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }), close: async () => {} }
  talk = openTalk({ ...(whom && { whom }), book, reader, decisions, notes, delivery, devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
  return talk
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** A decision that waits, called [topic]. */
const waits = (topic: string, more: Partial<Decision> = {}): Decision => {
  const agent = agents[decisions.all().length % agents.length]
  return decisions.add({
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
  whom = undefined
  mind = () => '<say>[calm] It is fine.</say>'
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** These were there before: Chief begins no talk for them. */
const there = async (...topics: string[]): Promise<Decision[]> => { await talk.close(); const all = topics.map((topic) => waits(topic)); await start(); return all }


// "Got a minute?" (Chief began): what of what they say to it is lost, sent, or met with silence.
const minute = async (): Promise<Decision[]> => {
  const all = [waits('Phone prices', { question: 'Put the new prices up tonight?', options: ['Yes, put them up', 'Keep the old ones'], spoken: 'The new prices are in. Put them up tonight?' }), waits('Button size', { question: 'A wide button or a small one?', options: ['A wide one', 'A small one'], spoken: 'A wide button or a small one?' })]
  await pass(20_100)
  expect(last()).toBe("Two things need your attention. First up, Site's question about phone prices.")
  return all
}
const sentTo = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
it.each<[string, string]>([['tell Shop to stop until tomorrow', 'Shop'], ['tell Docs to stop until tomorrow', 'Docs']])('M1 an order of their own goes, and what Chief came for comes as they take note of that: "%s"', async (words, name) => {
  const [first] = await minute()
  const text = await say(words)
  expect(sentTo().map((one) => one.split(':')[0])).toEqual([name])
  expect(text).not.toContain(first.spoken)
  expect(await say('okay')).toContain(first.spoken)
  expect(sentTo()).toHaveLength(1)
})
it.each(['put them up tonight', 'yes, put them up', 'keep the old ones', 'a wide one', 'the first one', 'the second one', 'the button, a wide one'])('M2 an answer to what was not put to them yet is not lost: it goes to its own question, or that is put to them: "%s"', async (words) => {
  await minute()
  const text = await say(words)
  const wrong = words.includes('wide') ? 'Site' : 'Docs'
  expect(sentTo().filter((one) => one.startsWith(wrong))).toEqual([])
  expect(text || 'silence').not.toBe('silence')
})
it.each(['remember that I like short answers', 'from now on never ask me about colors', 'I am in a meeting', 'five minutes', 'one second', 'one sec', 'just a moment', 'hold on', 'wait', 'after lunch', 'at three', 'not today', 'let me finish this first', 'I will be right back', 'only if it is quick', 'if it is short', 'depends', 'about what', 'who is it', 'which one', 'is it urgent', 'I do not have time', 'can it wait', 'what do you need', 'make it quick', 'quickly', 'let us hear it', 'okay but quick', 'yes but make it short', 'sure what is it', 'mm hm', 'go on then', 'I guess', 'fine', 'alright', 'not really', 'nope', 'I am busy', 'busy', 'on the phone', 'in a call', 'call me later', 'in an hour', 'in ten minutes', 'when I am done', 'I am eating', 'almost done here', 'say it', 'what now', 'again', 'sorry', 'what did you say', 'say that again', 'bận rồi', 'lát nữa nhé', 'đang họp', 'nói nhanh đi', 'có gì không', 'chuyện gì', 'ừ nói đi', 'nói nghe', 'để chút nữa', 'nhanh thôi nhé', 'chờ chút', 'đợi xíu', 'mười phút nữa'])('M3 it is not met with silence: "%s"', async (words) => {
  await minute()
  expect(await say(words) || 'silence').not.toBe('silence')
  expect(sentTo()).toEqual([])
})
it('M4 what it came for is not lost with a question of their own: it comes after', async () => {
  const [first] = await minute(), from = devices.clips.length
  await say('how is Docs')
  await say('thanks')
  expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toContain(first.spoken)
})
it.each(['tell Docs to stop', 'yes'])('M5 after silence to it, a new talk is not an answer to it, and what waits still waits: "%s"', async (words) => {
  const all = await minute()
  talk.line({ over: 'silence' })
  await pass(60_000)
  await say(words)
  expect(sentTo().filter((one) => one.startsWith('Site'))).toEqual([])
  expect(decisions.open().map(({ id }) => id)).toEqual(expect.arrayContaining(all.map(({ id }) => id)))
})
it.each(['yes', 'hey', 'what is it', 'busy', 'I am busy', 'hold on', 'wait', 'five minutes', 'in ten minutes', 'not today', 'I am in a meeting', 'bận rồi', 'đang họp', 'chờ chút', 'mười phút nữa', 'not now, later'])('M6 at home "%s" is an answer also where the judge is late', async (words) => {
  await talk.close(); whom = async () => undefined as never; await start(); await minute()
  expect(await say(words)).not.toBe('')
})
