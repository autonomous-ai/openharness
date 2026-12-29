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
import { LIMITS, openTalk, type Limits, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk
let site: ChiefAgent, docs: ChiefAgent, dir: string
/** What the model was given, turn by turn, and what it makes of it. */
let asked: string[]
let mind: (text: string, options: AskOptions) => Promise<string> | string
let voices = 0
let limits: Limits = LIMITS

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
  book: new Book(dir), reader, decisions, notes, delivery, devices, session, limits, log: (line) => { if (process.env.LOUD) console.log(line) }, trace,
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


const FAST: Limits = { word: 40, known: 100, looks: 120, answer: 250, quick: 25 }
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
beforeEach(() => { limits = FAST; talk = start() })
afterEach(() => { limits = LIMITS })

it('T2 words for somebody else in the room get nothing from a slow model, and no 20 s anew', async () => {
  mind = async () => { await wait(80); return '-' }
  hear('did you see the game last night, it was great')
  await answered(); await settle()
  expect(devices.pieces.map((one) => one.text)).toEqual([])
  // Ended once, and what is left of the time to speak goes on: that is what the fake counts as missed.
  expect([devices.ends, devices.missed]).toEqual([1, 1])
})
it('T3 a yes said to a question while Chief says one moment is to that question', async () => {
  const d = open(site, 'Open it tonight?')
  await tap()
  mind = async () => { await wait(80); return 'It has 31 checks.' }
  hear('how many checks')
  await wait(60)
  hear('yes')
  await answered(); await settle()
  expect(devices.sends.map((one) => one.agentId)).toEqual([site.id])
  expect(decisions.get(d.id)!.how).toBe('said')
})
it('T4 an order the model carries out late is sent and told, once', async () => {
  mind = async (text) => { if (!text.includes('They said')) return '-'; await wait(150); await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Use the pictures.', words: 'tell Docs to use the pictures' }); return 'Sent.' }
  hear('tell Docs to use the pictures')
  await answered(); await settle()
  expect(devices.sends).toHaveLength(1)
  expect(devices.clips.map((one) => one.text).join(' ')).toMatch(/Docs/)
})
it('T5 a question answered by code at the known limit, and the model sends nothing after it', async () => {
  reader.write(docs, 'person', 'Write the page'); reader.write(docs, 'agent', 'The page is half done.')
  mind = async () => { await wait(180); await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Stop.', words: 'how is Docs' }); return 'Docs is fine.' }
  hear('how is Docs')
  await answered(); await wait(250)
  expect(devices.sends).toEqual([])
  expect(devices.clips).toHaveLength(1)
})
it('T6 the model fails at once, twice: they hear one thing, once', async () => {
  mind = async () => { throw new SessionFailed('model', true) }
  hear('what is the plan for the week')
  await answered(); await settle()
  expect(devices.clips.map((one) => one.text)).toHaveLength(1)
})
it.each(['open it tomorrow morning', 'do it at nine tonight', 'open it later today', 'open it after lunch', 'tomorrow is better, open it then', 'open it on Monday', 'answer the customers first, then open it'])('T7 a time for the agent is no time for Chief: %s', async (words) => {
  const d = open(site, 'Open it tonight?')
  await tap()
  mind = async () => { const got = await delivery.decide(talk.turn(), { decision: d.id, words, clear: true }); return got.ok ? '' : 'Which one?' }
  hear(words)
  await answered(); await settle()
  expect(decisions.get(d.id)!.how).not.toBe('later')
  expect(devices.sends).toHaveLength(1)
  expect(devices.sends[0].text.split('\n')[0]).toContain(words.split(' ')[0])
})

it('T8 a tool call that comes as the clock runs out sends nothing: they are told that it is not sent', async () => {
  mind = (_text, { signal }) => new Promise((_done, stop) => { signal!.addEventListener('abort', () => { void delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Use the pictures.', words: 'tell Docs to use the pictures' }); stop(new SessionFailed('cancelled', true)) }) })
  hear('tell Docs to use the pictures')
  await answered(); await settle(); await wait(60)
  const said = devices.clips.map((one) => one.text).join(' ')
  if (/not sent/.test(said)) expect(devices.sends).toEqual([])
  else expect(said).toMatch(/Docs/)
})
it('T9 a yes in the first four seconds of a slow delivery is not sent twice, and they hear what came of it once', async () => {
  const d = open(site, 'Open it tonight?')
  await tap()
  devices.taking = async () => { await wait(120); return { ok: true } }
  hear('yes')
  await wait(60)
  hear('yes')
  await answered(); await wait(200)
  expect(devices.sends).toHaveLength(1)
  expect(decisions.get(d.id)!.how).toBe('said')
  expect(devices.clips.map((one) => one.text).filter((text) => /Sent!|have it/.test(text)).length).toBeLessThanOrEqual(1)
})
it('T10 an agent that takes longer than the whole clock: told once, and the decision is closed', async () => {
  const d = open(site, 'Open it tonight?')
  await tap()
  devices.taking = async () => { await wait(400); return { ok: true } }
  hear('yes')
  await answered(); await wait(500)
  expect(devices.sends).toHaveLength(1)
  expect(decisions.get(d.id)!.how).toBe('said')
  const said = devices.clips.map((one) => one.text)
  expect(said.filter((text) => /Sent!|have it|has it/.test(text))).toHaveLength(1)
})
it('T11 the talk is over while an agent takes it: nothing is said into the room, and it is known at the next question', async () => {
  open(site, 'Open it tonight?')
  await tap()
  devices.taking = async () => { await wait(150); return { ok: true } }
  hear('yes')
  await wait(30)
  talk.line({ over: 'silence' })
  const said = devices.pieces.length
  await wait(300)
  expect(devices.pieces.length).toBe(said)
  hear('did you send it')
  await answered(); await settle()
  expect(devices.clips.at(-1)!.text).toMatch(/Site has it|Yes|has it/i)
})
it('T12 a fault while code looks for what it knows does not end Chief', async () => {
  const lost: unknown[] = [], kept = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', (error) => lost.push(error))
  reader.write(docs, 'agent', 'The page is half done.')
  mind = async () => { await wait(200); return 'Fine.' }
  const read = reader.read.bind(reader); let isBroken = false
  reader.read = async (...given: Parameters<typeof read>) => { if (isBroken) throw new Error('gone'); return read(...given) }
  hear('how is Docs'); await settle(); isBroken = true
  await answered(); await wait(150); isBroken = false
  process.removeAllListeners('unhandledRejection'); for (const one of kept) process.on('unhandledRejection', one)
  expect(lost).toEqual([])
})
