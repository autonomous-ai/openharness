import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, ChiefClip, Decision, Step, Trace } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { stamp } from './page.js'
import { untilFree } from './reason.js'
import { SessionFailed, type AskOptions, type Session } from './session.js'
import type { Behind } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk
let site: ChiefAgent, docs: ChiefAgent, dir: string
/** What the model was given, turn by turn, and what it makes of it. */
let asked: string[]
let mind: (text: string, options: AskOptions) => Promise<string> | string
let voices = 0

const RAW = 'just as it is: '
/** That an agent took it, in one of the ways there are to say so. */
const WENT = /^(?:Sent!|Done, they have it\.|They have it now\.)$/, WENT_VI = /^(?:Gửi rồi nhé!|Xong, bên đó nhận rồi\.|Bên đó có rồi nhé\.)$/
const wentTo = (who: string): RegExp => new RegExp(`^(?:Sent to ${who}!|Done, it is with ${who}\\.|It is with ${who} now\\.|Gửi cho ${who} rồi nhé!|Xong, ${who} nhận rồi\\.|${who} có rồi nhé\\.)$`)
const session: Session = {
  ask: async (text, options = {}) => {
    asked.push(text)
    const { signal } = options
    const cut = new Promise<never>((_, reject) => { signal?.addEventListener('abort', () => queueMicrotask(() => reject(new SessionFailed('cancelled', true))), { once: true }) })
    cut.catch(() => { /* heard below, unless the mind failed first */ })
    const wrote = await Promise.race([Promise.resolve(mind(text, options)), cut])
    // What a mind here answers is what it means to be heard, unless it says that this is all it wrote.
    const out = wrote.startsWith(RAW) ? wrote.slice(RAW.length) : wrote === '-' ? '<say></say>' : `<say>${wrote}</say>`
    // It comes a few letters at a time, as the real one's does.
    for (let at = 9; at < out.length + 9; at += 9) options.onText?.(out.slice(0, at), false)
    return { text: out, tokens: 1, run: { out, tools: [], ms: 1, tokens: 1 } }
  },
  close: async () => {},
}
/** The second thought: what the call with room to think is given, and what comes of it. */
let thoughts: Array<{ system: string; text: string; signal: AbortSignal; found: (written: string) => void; failed: (error: Error) => void }>
/** What whoever watches is shown, each step as it stands at the end. */
let steps: Map<string, Step>
const trace: Trace = (step) => {
  const id = step.id ?? `s${steps.size + 1}`
  steps.set(id, { ...steps.get(id), ...step, id } as Step)
  return id
}
const story = (): string[] => [...steps.values()].map((step) => `${step.id} ${step.kind}${step.from?.length ? ` from ${step.from.join(' ')}` : ''}: ${step.title.replace(/\[[a-z]+\] /g, '')}`)
const start = (): Talk => talk = openTalk({
  book: new Book(dir), reader, decisions, notes, delivery, devices, session, log: (line) => { if (process.env.LOUD) console.log(line) }, trace,
  reason: (given) => new Promise((found, failed) => { thoughts.push({ ...given, found: (text) => found({ text, ms: 1 }), failed }) }),
})
const hear = (text: string): string => {
  const id = `v${++voices}`
  talk.line({ heard: { id, text } })
  return id
}
/** Until the turn is over, whatever is said. */
const answered = async (): Promise<void> => { while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
const say = async (text: string): Promise<ChiefClip> => {
  hear(text)
  return devices.says()
}
/** They tap a row of the list, and are told that one. */
const tap = async (row = 0): Promise<ChiefClip> => {
  talk.line({ touch: 'next', decision: decisions.open()[row]?.id ?? 'none' })
  return devices.says()
}
const open = (agent: ChiefAgent, question: string, more: Partial<Decision> = {}): Decision => decisions.add({
  kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options: ['Yes', 'Keep it closed'], facts: ['31 of 31 checks pass'],
  spoken: `The work is ready. ${question}`, pick: 1, why: 'Euros are untested.', ...more,
})
const decide = (decision: string, words: string, option?: string) => delivery.decide(talk.turn(), { decision, option, words })

beforeEach(async () => {
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  notes = await openNotes({ book: new Book(dir), log: () => {} })
  steps = new Map()
  delivery = openDelivery({ reader, decisions, devices, trace })
  asked = []
  thoughts = []
  mind = () => { throw new Error('no model was needed') }
  start()
})
afterEach(async () => {
  await talk.close()
  decisions.stop()
})



// Site's question is before them, and what they say names another agent, or another topic of the list. It is asked back, not sent
// (the lead, 2026-12-29: "no, Docs is fine" went to the agent whose question it was).
beforeEach(() => { for (const name of ['Shelf', 'Van', 'Site planner']) reader.add(name); mind = () => 'Okay.'; talk = start() })
const put = async (): Promise<Decision> => {
  const beta = open(site, 'Open the beta tonight?', { topic: 'Beta', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it tonight?', yes: 0, no: 1 } as Partial<Decision>)
  open(docs, 'Topics or dates on the page?', { topic: 'Page order', options: ['Topics', 'Dates'], spoken: 'Topics or dates on the page?' } as Partial<Decision>)
  open(reader.agents().find((one) => one.name === 'Shelf')!, 'Which green for the box?', { topic: 'Green box', options: ['Dark green', 'Light green'], spoken: 'Dark green or light green for the box?' } as Partial<Decision>)
  talk.line({ touch: 'next', decision: beta.id }); await settle()
  return beta
}
const sentTo = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
it.each([
  'no, Docs is fine', 'yes, Docs is fine', 'no, Docs has it', 'yes, Docs can have it', 'no, not Docs', 'yeah, Van is right', 'no, Van is wrong', 'okay, Shelf can do it', 'no, that is for Docs', 'yes, for Docs', 'no, I meant Docs', 'yes, the one from Docs', 'no, ask Docs', 'yes, like Docs', 'keep it closed for Docs', 'open it for Docs', 'open it, Docs', 'Docs, open it', 'Docs yes', 'Docs no', 'yes Docs', 'no Docs', 'Van, keep it closed', 'yes, I told Van', 'no, Shelf said no', 'sure, Docs asked for it',
  'no, the page order is fine', 'yes, the page order is fine', 'no, the green box', 'yes, the green box', 'yes, the green box is fine', 'no, the green box one', 'keep it closed like the green box', 'open it, the page order', 'yes, the page order first', 'no, the page order first', 'okay, the green box then',
  'không, Docs ổn rồi', 'ừ, Docs làm đi', 'được, cái của Docs',
])('W1 with nothing sent and something said: "%s"', async (words) => {
  await put(); const from = devices.clips.length
  hear(words); await answered(); await settle()
  expect(sentTo().length ? sentTo().join() : devices.clips.length > from ? 'asked back' : 'silence').toBe('asked back')
})
it.each<[string, string]>([['yes', 'Yes, open it'], ['no', 'Keep it closed'], ['yes, open it', 'Yes, open it'], ['keep it closed', 'Keep it closed'], ['open it tonight', 'Yes, open it'], ['no, keep it closed', 'Keep it closed'], ['yes, tell Site to open it', '']])('W2 and an answer that names nobody else goes: "%s"', async (words, option) => {
  await put(); hear(words); await answered(); await settle()
  // With a model that does nothing it is asked back, and goes with their yes.
  if (!sentTo().length && devices.clips.at(-1)?.text.endsWith('?')) { hear('yes'); await answered(); await settle() }
  expect(sentTo().join()).toMatch(option ? new RegExp(`^Site: (?:${option}|${words})$`) : /^Site: /)
})
it.each(['no, Docs is fine', 'yes, Docs can have it', 'yes, the green box is fine', 'open it for Docs'])('W3 nor where the model says that it is the answer: "%s"', async (words) => {
  const beta = await put()
  mind = async () => { await delivery.decide(talk.turn(), { decision: beta.id, option: /^no/.test(words) ? 'Keep it closed' : 'Yes, open it', words, clear: true } as never); return 'Okay.' }
  hear(words); await answered(); await settle()
  expect(sentTo()).toEqual([])
})
