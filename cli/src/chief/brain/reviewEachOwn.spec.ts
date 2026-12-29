/** An answer and an order in one breath: only a yes or a no that is one goes as the answer. "Okay, tell Shelf to wait" has none. Made-up words. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const WENT = /^(?:Sent!|Done, they have it\.|They have it now\.)/
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let agents: ChiefAgent[], steps: Map<string, Step>, asked: string[], mind: (text: string) => string
let voices: number

const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step, id } as Step); return id }
const start = async (book = new Book(dir)): Promise<Talk> => {
  const notes = await openNotes({ book, log: () => {} })
  const session: Session = { ask: async (text, { signal } = { timeoutMs: 1 }) => { asked.push(text); const out = await Promise.race([mind(text), new Promise<never>((_, failed) => signal?.addEventListener('abort', () => failed(new SessionFailed('cancelled', true))))]); return { text: out, tokens: 1, run: { out, ms: 1 } } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery: openDelivery({ reader, decisions, devices, trace: (step) => { const on = talk.talking(); return trace({ ...(on && { talk: on }), ...step }) } }), devices, session, log: () => {}, trace, isUrgent: (d) => d.due !== undefined })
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
const WENT_ = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const open_beta = async (): Promise<Decision> => { await talk.close(); reader.add('Shelf'); const d = waits('Beta', { question: 'Open the beta to everyone tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
it.each(['okay, tell Shelf to wait', 'ok tell Shelf to wait', 'sure, tell Shelf to wait', 'right, tell Shelf to wait', 'okay then tell Shelf to wait', 'good, tell Shelf to wait', 'go ahead and tell Shelf to wait', 'tell Shelf to wait, okay.', 'tell Shelf to wait, ok', 'alright, tell Shelf to wait', 'okay so tell Shelf to wait', 'fine, tell Shelf to wait', 'exactly, tell Shelf to wait', 'được, bảo Shelf chờ', 'ừ bảo Shelf chờ', 'yeah so tell Shelf to wait'])('E1 "%s" is no yes to the question before them', async (words) => {
  const d = await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words)
  expect(WENT_().filter((one) => /Yes, open it/.test(one)), decisions.get(d.id)!.how).toEqual([])
})
it.each([['yes, and tell Shelf to wait', /Yes, open it/], ['no, and tell Shelf to wait', /Keep it closed/], ['yes, open it, and tell Shelf to wait', /Yes, open it/], ['keep it closed, and tell Shelf to wait', /Keep it closed/], ['yes. And tell Shelf to wait.', /Yes, open it/]] as Array<[string, RegExp]>)('E2 and "%s" gives each its own', async (words, answer) => {
  await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words); await pass(3_000)
  expect(WENT_().sort().join(' + ')).toMatch(/Shelf: Wait/); expect(WENT_().join(' + ')).toMatch(answer)
})
it.each(['no, tell Shelf to wait', 'no tell Shelf instead'])('E3 "%s" may say whom: nothing goes to the one that asks that they did not say', async (words) => {
  await open_beta(); mind = () => '<say>[calm] Okay.</say>'
  await say(words); expect(WENT_().filter((one) => /Yes, open it/.test(one))).toEqual([])
})
