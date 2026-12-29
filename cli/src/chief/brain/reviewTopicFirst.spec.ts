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



// A sentence that begins with the topic of what waits is its answer only where it answers it. Nobody was asked anything here.
beforeEach(() => { for (const name of ['Shelf', 'Van']) reader.add(name); mind = () => 'Okay.'; talk = start() })
const three = (): Decision[] => [
  open(site, 'Open the beta tonight?', { topic: 'Beta', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it tonight?', yes: 0, no: 1 } as Partial<Decision>),
  open(docs, 'Topics or dates on the page?', { topic: 'Page order', options: ['Topics', 'Dates'], spoken: 'Topics or dates on the page?' } as Partial<Decision>),
  open(reader.agents().find((one) => one.name === 'Shelf')!, 'Which green for the box?', { topic: 'Green box', options: ['Dark green', 'Light green'], spoken: 'Dark green or light green for the box?' } as Partial<Decision>),
]
const sentTo = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const said = (): string => devices.clips.at(-1)?.text ?? 'nothing'
const STATEMENTS = [
  'the beta, it crashed again on my phone', 'the beta page looks nice on my phone', 'the beta one crashed on my phone', 'the beta, that was a fun evening', 'the beta, I told my wife about it', 'on the beta, my brother has a good idea', 'about the beta, I will think about it', 'the beta, hmm', 'the beta, let me think', 'the beta, no idea', 'the beta, I am not sure yet', 'the beta, wait a second',
  'the beta one, is it ready', 'the beta, what did they change', 'the beta one, remind me', 'the beta, tell me more', 'the beta, who made it', 'the beta one, how long does it take', 'the beta, why now',
  'the green box is on the table', 'the green box, it fell on the floor', 'the green box, put it on the shelf please', 'the green box, can you hand it to me', 'the green box one is broken', 'with the green box, careful', 'for the green box, I need the scissors', 'the green box, mom called about it', 'the green box, that is a nice color', 'on the green box, there is a label',
  'the page order, that reminds me of school', 'the page order, I read it yesterday', 'the page order one, we had this last year', 'about the page order, she said something', 'for the page order, ask Van', 'the page order, tell Van to wait', 'the page order one, tell Docs I am late', 'my page order, it is a mess', 'the page order page is open on my screen', 'the page order, not now', 'the page order one, later', 'the page order, tomorrow', 'the page order, forget it',
  'I put the scissors on the green box', 'he works on the beta', 'I bought paint for the green box', 'we had cake for the beta', 'she sat on the green box', 'they pay me for the beta', 'he asked me about the page order', 'I dreamed about the beta',
]
it.each(STATEMENTS)('U1 nothing goes with no model: "%s"', async (words) => {
  three(); hear(words); await answered(); await settle()
  expect(sentTo()).toEqual([])
})
it.each(STATEMENTS)('U2 nor to that one while another was put to them: "%s"', async (words) => {
  const [, page] = three()
  talk.line({ touch: 'next', decision: page.id }); await settle()
  expect(said()).toContain('Topics or dates')
  hear(words); await answered(); await settle()
  expect(sentTo().filter((one) => !one.startsWith('Docs'))).toEqual([])
})
it.each<[string, string, string]>([['the beta, open it', 'Site', 'Yes, open it'], ['the beta one, yes', 'Site', 'Yes, open it'], ['the beta, keep it closed', 'Site', 'Keep it closed'], ['the page order one, use topics', 'Docs', 'Topics|use topics'], ['dates for the page order', 'Docs', 'Dates|dates'], ['the green box, dark green', 'Shelf', 'Dark green'], ['light green for the green box', 'Shelf', 'Light green|light green'], ['the page order, by author instead', 'Docs', 'by author instead']])('U3 and an answer goes, to its own agent: "%s"', async (words, name, text) => {
  three(); hear(words); await answered(); await settle()
  expect(sentTo().length ? sentTo().join() : said()).toMatch(new RegExp(`^${name}: (?:${text}|${words})$|\\?$`))
})
it.each(['okay do that', 'yes', 'sure', 'go ahead'])('U4 a yes to what Chief itself named goes only to a question that was put to them whole: "%s"', async (words) => {
  three(); mind = () => 'The beta is ready, and the page order waits. Shall I open the beta?'
  hear('how is it going'); await answered(); await settle()
  const before = said()
  hear(words); await answered(); await settle()
  expect(sentTo().length === 0 || before.endsWith('Open it tonight?') ? 'right' : `${before} / ${words} / ${sentTo().join()}`).toBe('right')
})
