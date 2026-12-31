/** "Give me the dark green one" chooses it. What they want told, shown or left to themselves chooses nothing. Made-up words. */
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
const OUTS = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const asks2 = async (one: Partial<Decision>, topic = 'Box colour'): Promise<Decision> => { await talk.close(); const d = waits(topic, one); await start(); talk.line({ touch: 'next', decision: d.id }); await pass(50); return d }
const GREEN = { question: 'Dark green or light green for the box?', options: ['Dark green', 'Light green'], spoken: 'The box needs a colour. Dark green, or light green?', pick: 0 } as Partial<Decision>
const BOXES = { question: 'Ten or twenty boxes?', options: ['Ten boxes', 'Twenty boxes'], spoken: 'The shelf is empty. Ten boxes, or twenty?', pick: 0 } as Partial<Decision>
const DATE = { question: 'Tell them the date?', options: ['Yes, tell them', 'No, wait with it'], spoken: 'The guests ask when it opens. Tell them the date?', yes: 0, no: 1, pick: 0 } as Partial<Decision>
/** The model takes it for that option, as it should. */
const takes = (option: string | undefined): void => { mind = (async () => { const turn = talk.turn(), d = decisions.open()[0]; if (turn && d) await openDelivery({ lasts: lastsByWords, reader, decisions, devices, trace }).decide(turn, { decision: d.id, ...(option && { option }), words: turn.heard, clear: true } as never); return '<say>[calm] I see.</say>' }) as unknown as typeof mind }
it.each([['give me the dark green one', GREEN, 'Dark green'], ['give me dark green', GREEN, 'Dark green'], ["I'd say give me light green", GREEN, 'Light green'], ['get me twenty boxes', BOXES, 'Twenty boxes'], ['send me ten', BOXES, 'Ten boxes'], ['let me have the light green', GREEN, 'Light green'], ['give me twenty', BOXES, 'Twenty boxes'], ['bring me ten boxes', BOXES, 'Ten boxes']] as Array<[string, Partial<Decision>, string]>)('F1 "%s" is that choice, by code or with a model that says so', async (words, one, option) => {
  await asks2(one); takes(option)
  await say(words)
  expect(OUTS().join() || last()).toMatch(new RegExp(`${option}|${words}`, 'i'))
  expect(OUTS()).toHaveLength(1)
})
it.each([['tell me more', DATE, 'Yes, tell them'], ['tell me the date first', DATE, 'Yes, tell them'], ['show me the dark green one', GREEN, 'Dark green'], ['let me see the light green first', GREEN, 'Light green'], ['give me a minute', GREEN, 'Dark green'], ['give me a day', BOXES, 'Ten boxes'], ['give me the numbers', BOXES, 'Ten boxes'], ['send me the list first', BOXES, 'Ten boxes'], ['read me the options', GREEN, 'Dark green'], ['kể thêm đi', DATE, 'Yes, tell them']] as Array<[string, Partial<Decision>, string]>)('F2 "%s" chooses nothing, whatever the model takes it for', async (words, one, option) => {
  await asks2(one); takes(option)
  await say(words)
  expect(OUTS().filter((it) => it.endsWith(option))).toEqual([])
})
it('F3 what they have not heard yet is not theirs to answer: a yes brings it, a no and a wait leave it', async () => {
  for (const [words, how] of [['yes', undefined], ['no', 'later'], ['wait', 'later'], ['not now', 'later']] as Array<[string, string | undefined]>) {
    const d = await asks2({ question: 'Merge the two lists?', options: ['Yes, merge them', 'No'], spoken: 'Site waits for a decision only you can make. Do you want to hear it?', yes: 0, no: 1, pick: 0 } as Partial<Decision>, 'Two lists'); mind = () => '<say>[calm] I see.</say>'
    const text = await say(words)
    expect(OUTS(), `${words}: ${text} ${how} ${d.id}`).toEqual([])
  }
})
