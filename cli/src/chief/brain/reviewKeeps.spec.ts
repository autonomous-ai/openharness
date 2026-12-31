/** The review's ways to say "keep it for me", and to go ahead: none goes to an agent as an answer that it is not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)/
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


// A yes to Chief's own offer to keep a question for them is no answer to it, and nothing goes to an agent because the model did nothing.
const SENTS = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const lamp = async (options: string[]): Promise<Decision> => { await talk.close(); const d = waits('Lamp order', { question: 'Order the lamps tonight?', options, spoken: 'Only one lamp is missing. Order them tonight?', yes: 0, no: 1, pick: 0 } as Partial<Decision>); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
const OPTIONS = [['Yes, order them', 'No, wait'], ['Order them tonight', 'Hold it'], ['Yes', 'No'], ['Order them', 'Hold the order until Monday']]
it.each(OPTIONS.flatMap((options) => [
  'Hold it. Yes. That sounds right. Send it back to me.', 'Hold it.', 'Yes. That sounds right.', 'Yes, hold it for me.', 'Hold on to it, please.', 'Bring it back to me later.', 'Yes, keep it for me.', 'That sounds right.', 'Yes please.',
].map((words) => [options, words] as [string[], string])))('K1 %j: "%s", to the offer to keep it', async (options, words) => {
  const d = await lamp(options)
  mind = () => 'Sure. I can hold the decision until you are back.'
  await say("I'm not sure. Let me ask the others, I'll get back to you.")
  mind = () => 'Okay.'
  await say(words)
  expect(SENTS()).toEqual([]); expect(decisions.get(d.id)!.how ?? 'open').toMatch(/^(?:open|later)$/)
})
it.each(OPTIONS.flatMap((options) => ["I'll get back to you", 'let me ask somebody first', 'let me ask the others', 'hold on to it', 'bring it back to me', 'let me think about it', 'I need to think about it', 'I have to ask my boss', 'để anh hỏi lại đã', 'để anh nghĩ thêm'].map((words) => [options, words] as [string[], string])))('K2 %j: "%s" is for later, and nothing goes', async (options, words) => {
  await lamp(options); mind = () => 'Okay.'
  await say(words)
  expect(SENTS()).toEqual([])
})
it.each(['Not really what I meant, the blue lamp', 'open the window please', 'well that is something', 'tell them about the party', 'keep the change', 'I would like that', 'it was a good day', 'order lunch for me', 'hold the door', 'order pizza tonight', 'keep it down please'])('K3 with a model that does nothing, nothing goes: "%s"', async (words) => {
  for (const options of OPTIONS) { await lamp(options); mind = () => 'Okay.'; await say(words); expect(SENTS(), options.join()).toEqual([]) }
})
it.each(['go ahead', 'move forward', 'do it', 'why not', 'why not? move forward with it', 'yes, go ahead', 'order them'])('K4 "%s" does the thing, or is asked back as that', async (words) => {
  for (const [question, options, yes, no] of [['Order the lamps tonight?', ['Yes, order them', 'No, wait'], 0, 1], ['Hold the lamps?', ['Order them tonight', 'Hold them'], 1, 0]] as Array<[string, string[], number, number]>) {
    await talk.close(); const d = waits('Lamp order', { question, options, spoken: `Only one lamp is missing. ${question}`, yes, no, pick: 0 } as Partial<Decision>); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50)
    mind = () => 'Okay.'
    const text = await say(words)
    if (SENTS().length) expect(SENTS().join(), question).not.toMatch(/Hold them|No, wait/)
    else expect(text, question).not.toMatch(/^(?:\[\w+\] )?(?:hold them|wait), (?:yes|right)\?/i)
  }
})
