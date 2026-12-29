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



beforeEach(() => { for (const name of ['Shop', 'Lamps']) reader.add(name); talk = start() })
const sentTo = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
const launch = (): Decision => decisions.add({ kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I launch it tonight?').n, question: 'Launch the beta tonight?', options: ['Yes, tonight', 'Wait for the euros'], facts: [], spoken: 'The beta is ready. Launch it tonight?', pick: 0, yes: 0, no: 1, why: 'w', topic: 'Beta launch' })
it.each(['tell Docs to cancel that', 'tell Docs to forget it', 'tell Docs to forget about it', 'ask Docs to never mind that', 'tell Docs never mind', 'have Docs cancel that', 'bảo Docs thôi bỏ đi', 'tell Docs we do not need it, forget it'])('S1 an order that ends as a taking back does is an order: "%s"', async (words) => {
  mind = async () => { await delivery.tell(talk.turn(), { agents: ['Docs'], message: words, words }); return 'Okay.' }
  hear(words); await answered(); await settle()
  const said = devices.clips.at(-1)?.text ?? ''
  // It goes, or they hear that it did not. "Okay." alone tells them that it is done.
  expect(devices.sends.length === 1 || /\?$|not sent|chưa gửi/i.test(said) ? 'told' : `sent nothing, and said: ${said}`).toBe('told')
})
it.each(['launch the beta on Friday', 'do the beta launch on Friday', 'move the beta launch to Friday', 'the beta launch on Monday', 'hold the beta launch until Friday', 'push the beta launch to next week', 'keep the beta launch for Monday'])('S2 a time for the work, of one that was not just put to them, is not taken for a time to ask and said as if it were done: "%s"', async (words) => {
  const d = launch()
  mind = () => 'Okay.'
  hear(words); await answered(); await settle()
  const said = devices.clips.at(-1)?.text ?? '', off = decisions.get(d.id)!.how === 'later'
  // Put off is right where they hear that they are asked again then.
  expect(off && !/ask|bring|again|remind|hỏi|nhắc/i.test(said) ? `put off, nothing sent, and said: ${said}` : 'told').toBe('told')
})
it('S3 what never arrived is told later when the Pro does not take it now', async () => {
  devices.taking = async () => ({ ok: true, held: true, id: 'h1' }) as never
  hear('tell Docs to stop until tomorrow'); await answered(); await settle()
  expect(devices.sends).toHaveLength(1)
  devices.takes = () => false
  talk.line({ sent: { id: 'h1', agentId: docs.id, ok: false } } as never); await settle()
  devices.takes = () => true
  const from = devices.clips.length
  hear('did Docs get it'); await answered(); await settle()
  hear('what needs me'); await answered(); await settle()
  expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/did not (?:arrive|reach)|not arrive/)
})
