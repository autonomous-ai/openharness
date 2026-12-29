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


beforeEach(() => { talk = start() })
const docsAsks = (): Decision => decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Should the guide go by topics or by dates?').n, question: 'Should the guide go by topics or by dates?', options: ['By topics', 'By dates'], facts: [], spoken: 'The guide is written. Should it go by topics or by dates?', pick: 0, why: 'w', topic: 'Guide order' })
const NOT_AN_ANSWER = [
  'no, Docs is fine', 'not Docs, the other one', 'only Docs', 'keep an eye on Docs', 'follow Docs for me', 'I want to hear what Docs did', 'I want to know how Docs is doing', 'we should talk about Docs tomorrow', "I'd like to see Docs first", 'we need Docs for the meeting',
  'wait, Docs is the one with the pictures', 'but Docs was done yesterday', 'yes, Docs is my favourite', 'with Docs it is always the same', 'until Docs is done I wait', 'open Docs', 'close Docs', 'play the docs one again', 'add Docs to the list', 'leave Docs alone', 'put Docs on the screen', 'go with Docs first', 'let us do Docs later',
  'no, I meant Docs', 'not the docs one', 'start with Docs', 'skip Docs', 'try Docs again', 'use Docs for that', 'move Docs to the other computer', 'both Docs and Site', 'Docs should be done by now', 'Docs needs a new name',
]
it.each(NOT_AN_ANSWER)('N1 nothing asked, Docs has a question open: "%s"', async (words) => {
  const d = docsAsks()
  mind = async () => { for (const option of [undefined, 'By topics', 'By dates']) await delivery.decide(talk.turn(), { decision: d.id, option, words, clear: true }); for (const message of [words, 'Go by topics.']) await delivery.tell(talk.turn(), { agents: ['Docs'], message, words }); return 'Okay.' }
  hear(words)
  await answered(); await settle()
  expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([])
  expect(['said', 'typed']).not.toContain(decisions.get(d.id)!.how)
})
it.each(['the docs one, use topics', 'for Docs, by topics', 'use topics for the docs one', 'Docs should go by topics'])('N2 and what is an answer still goes, or is asked for: "%s"', async (words) => {
  docsAsks()
  mind = () => 'Okay.'
  hear(words)
  await answered(); await settle()
  const said = devices.clips.at(-1)?.text ?? ''
  expect(devices.sends.length === 1 || said.endsWith('?')).toBe(true)
})
