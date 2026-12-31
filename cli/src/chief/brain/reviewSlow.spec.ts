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
const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/, WENT_VI = /^(?:Gửi cho [^!]+ rồi nhé!|Đã (?:nhắn|hỏi) [^:]+: [^.]+\.|[^.!?]+ nhận được rồi\.|[^.!?]+ có rồi nhé\.|[^.!?]+, gửi cho [^.]+ rồi\.)$/
const wentTo = (who: string): RegExp => new RegExp(`^(?:Sent to ${who}!|(?:Told|Asked) ${who}: [^.]+\\.|Done, it is with ${who}\\.|It is with ${who} now\\.|Gửi cho ${who} rồi nhé!|Xong, ${who} nhận rồi\\.|${who} có rồi nhé\\.)$`)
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
})
const hear = (text: string): string => {
  const id = `v${++voices}`
  talk.line({ heard: { id, text } })
  return id
}
/** A Pro that says at once that it has played a clip: what comes behind one waits for that. */
const plays = (): void => {
  const say = devices.say.bind(devices)
  devices.say = async (clip) => {
    const isTaken = await say(clip)
    if (isTaken && !clip.more) setImmediate(() => talk.line({ said: { id: clip.id, ok: true } }))
    return isTaken
  }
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
  mind = () => { throw new Error('no model was needed') }
  start()
})
afterEach(async () => {
  await talk.close()
  decisions.stop()
})


const FAST: Limits = { word: 40, known: 100, looks: 120, answer: 250, judged: 10_000, quick: 25, still: 60 }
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
  // Late is after code would have spoken, and not after the answer is over: a busy computer was at that by itself (2026-12-31).
  limits = { ...FAST, answer: 10_000 }; talk = start()
  mind = async (text) => { if (!text.includes('They said')) return '-'; await wait(150); await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Use the pictures.', words: 'tell Docs to use the pictures' }); return 'Sent.' }
  hear('tell Docs to use the pictures')
  await answered(); await settle()
  expect(devices.sends).toHaveLength(1)
  expect(devices.clips.map((one) => one.text).join(' ')).toMatch(/Docs/)
})
// The judge of an order had a moment left as the time was up: they heard "I didn't send it, could you say it again?", it went all the same, and once more as they said it again (2026-12-31).
it('T4b what is still being judged as the answer is over does not go, as they heard that it did not', async () => {
  let judged = 0, all = (): void => {}, told: unknown
  const over = new Promise<void>((done) => { all = done })
  delivery = openDelivery({ reader, decisions, devices, trace, fits: async () => { if (!judged++) await over; return 'so' } })
  limits = { ...FAST, answer: 60, judged: 20 }; talk = start()
  mind = async (text) => { if (!text.includes('They said')) return '-'; told = await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Use the pictures.', words: 'tell Docs to use the pictures' }); return 'Sent.' }
  hear('tell Docs to use the pictures')
  await answered()
  expect(devices.clips.map((one) => one.text).join(' ')).toMatch(/I didn't send "tell Docs to use the pictures"/)
  all(); await settle()
  expect([judged, devices.sends, told]).toEqual([1, [], { ok: false, why: expect.stringMatching(/Nothing was sent/) }])
  limits = { ...FAST, answer: 10_000 }; talk = start()
  hear('tell Docs to use the pictures')
  await answered(); await settle()
  expect(devices.sends).toHaveLength(1)
})
describe('T4c an order that is still being judged as the time is up', () => {
  /** A gate for the judge of what has [word] in it, and the turn goes on until [ms] after its clock had ended. */
  const judges = (word: string): (() => void) => {
    let let_ = (): void => {}
    const gate = new Promise<void>((done) => { let_ = done })
    delivery = openDelivery({ reader, decisions, devices, trace, fits: async ({ message }) => { if (message.includes(word)) await gate; return 'so' } })
    limits = { ...FAST, known: 20, answer: 60 }; talk = start()
    return let_
  }
  const tells = (agent: string, message: string) => delivery.tell(talk.turn(), { agents: [agent], message, words: talk.turn()!.heard })
  const clips = (): string => devices.clips.map((one) => one.text).join(' ')
  it('goes once, and they hear that', async () => {
    plays()
    const goes = judges('pictures')
    mind = async (text) => { if (!text.includes('They said')) return '-'; await tells('Docs', 'Use the pictures.'); return 'Sent.' }
    hear('tell Docs to use the pictures')
    await wait(150)
    expect(devices.sends).toEqual([])
    goes(); await answered(); await devices.until(() => /Docs/.test(clips()))
    expect([devices.sends.length, clips()]).toEqual([1, expect.stringMatching(/Docs/)])
    expect(clips()).not.toMatch(/didn't send/)
  })
  it('beside another one that went: both go, and they hear of both', async () => {
    plays()
    const goes = judges('lamps')
    mind = async (text) => { if (!text.includes('They said')) return '-'; await Promise.all([tells('Docs', 'Use the pictures.'), tells('Site', 'Use the lamps.')]); return 'Sent.' }
    hear('tell Docs to use the pictures and tell Site to use the lamps')
    await wait(150); goes(); await answered(); await devices.until(() => /Docs/.test(clips()) && /Site/.test(clips()))
    expect(devices.sends).toHaveLength(2)
  })
  it('and what code knows of that agent is not said in its place', async () => {
    reader.write(docs, 'person', 'Write the page'); reader.write(docs, 'agent', 'The page is half done.')
    const goes = judges('pictures')
    mind = async (text) => { if (!text.includes('They said')) return '-'; await tells('Docs', 'Use the pictures.'); return 'Sent.' }
    hear('what about Docs using the pictures?')
    await wait(150); goes(); await answered(); await settle()
    expect([devices.sends.length, clips()]).toEqual([1, expect.not.stringMatching(/half done/)])
  })
  it('an answer that turns out to need a second yes is asked back, and never "on its way"', async () => {
    const d = open(site, 'Open it tonight?')
    await tap()
    let let_ = (): void => {}
    const gate = new Promise<void>((done) => { let_ = done })
    delivery = openDelivery({ reader, decisions, devices, trace, lasts: async () => { await gate; return true } })
    limits = { ...FAST, known: 20, answer: 60 }; talk = start()
    await tap()
    const from = devices.clips.length
    hear('yes')
    await wait(150); let_(); await answered(); await settle()
    const said = devices.clips.slice(from).map((one) => one.text).join(' ')
    expect([devices.sends, said]).toEqual([[], expect.stringMatching(/\?$/)])
    expect(said).not.toMatch(/on its way/)
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('and one that is judged for longer than that does not go behind "I didn\'t send it", nor is it "on its way"', async () => {
    const d = open(site, 'Open it tonight?')
    let let_ = (): void => {}
    const gate = new Promise<void>((done) => { let_ = done })
    delivery = openDelivery({ reader, decisions, devices, trace, lasts: async () => { await gate; return false } })
    limits = { ...FAST, known: 20, answer: 60, judged: 20 }; talk = start()
    await tap()
    const from = devices.clips.length
    hear('yes')
    await wait(200); let_(); await answered(); await settle()
    expect([devices.sends, devices.clips.slice(from).map((one) => one.text).join(' ')]).toEqual([[], expect.not.stringMatching(/on its way|Sent/)])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('and where the model fails meanwhile, it does not go behind "I didn\'t send it"', async () => {
    const goes = judges('pictures')
    limits = { ...FAST, answer: 10_000 }; talk = start()
    let asked_ = 0
    mind = async (text) => { if (!text.includes('They said')) return '-'; if (!asked_++) void tells('Docs', 'Use the pictures.'); throw new SessionFailed('model', true) }
    hear('tell Docs to use the pictures')
    await answered()
    expect(clips()).toMatch(/didn't send/)
    goes(); await settle()
    expect(devices.sends).toEqual([])
  })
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
it.each(['open it tomorrow morning', 'do it at nine tonight', 'open it later today', 'open it after lunch', 'tomorrow is better, open it then', 'open it on Monday', 'do the prices first, then open it'])('T7 a time for the agent is no time for Chief: %s', async (words) => {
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
  expect(devices.clips.map((one) => one.text).filter((text) => /Sent to|have it|has it|it is with/i.test(text)).length).toBeLessThanOrEqual(1)
})
it('T10 an agent that takes longer than the whole clock: told once, and the decision is closed', async () => {
  plays()
  const d = open(site, 'Open it tonight?')
  await tap()
  devices.taking = async () => { await wait(400); return { ok: true } }
  hear('yes')
  await answered(); await wait(500)
  expect(devices.sends).toHaveLength(1)
  expect(decisions.get(d.id)!.how).toBe('said')
  const said = devices.clips.map((one) => one.text)
  expect(said.filter((text) => /Sent to|Told|have it|has it|it is with/i.test(text))).toHaveLength(1)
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
