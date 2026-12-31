/** While Chief's own program is fetched, as the person has it: told once, listened to, and answered once it is there. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import type { EngineStatus } from '../engine.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const SOON = "I'm still getting ready. Give me a few minutes.", ASKS = 'Why did the demo take so long?'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, docs: ChiefAgent
/** So many agents are still being read. */
let unread: number
/** The model's day is used up. */
let out: boolean
let state: EngineStatus, asked: string[], voices: number, ready: () => void, absent: () => void
/** What the model makes of a question, once it is there. */
let mind: (text: string, signal?: AbortSignal) => string | Promise<string>
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const said = (): string[] => devices.clips.map((clip) => clip.text)

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 15, 0) })
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  reader.add('Site')
  docs = reader.add('Docs')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  state = 'preparing'
  unread = 0
  asked = []
  out = false
  voices = 0
  mind = () => 'Two pages are live.'
  const isAbsent = new Promise<void>((done) => { absent = done })
  const isReady = new Promise<void>((done) => { ready = () => { state = 'ready'; done() } })
  const session: Session = {
    close: async () => {}, ready: isReady, absent: isAbsent, setup: () => state === 'ready' ? undefined : state,
    async ask(text, { signal } = {}) {
      if (state !== 'ready') throw new SessionFailed('missing', false, undefined, state)
      asked.push(text)
      const out = `<say>[calm] ${await mind(text, signal)}</say>`
      return { text: out, tokens: 1, run: { out, ms: 1 } }
    },
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, behind: () => ({ agents: unread, starting: false }), isOut: () => out, checkOut: async () => out, log: () => {} })
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const say = async (text: string, ms = 50): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(ms); return said().slice(from).join(' ') }
/** What Chief said was heard, and the talk is over. */
const over = (): void => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); talk.line({ over: 'silence' }) }
const questions = (): string[] => asked.map((text) => /They said: "([^"]+)"/.exec(text)?.[1] ?? '')

it('says it once by itself, listens on in silence, and has each answer later, by what was asked', async () => {
  await pass(30_000)
  expect(said()).toEqual([SOON])
  expect([await say('What did the team learn about the test?'), await say(ASKS)]).toEqual(['', ''])
  over()
  mind = (text) => text.includes('They said: "What did') ? 'The team found a slow link.' : 'The slides were missing.'
  ready()
  await pass(5 * 60_000)
  over()
  await pass(5 * 60_000)
  expect(said()).toEqual([SOON, 'You asked: what did the team learn about the test? The team found a slow link.', 'You asked: why did the demo take so long? The slides were missing.'])
  expect(questions()).toEqual(['What did the team learn about the test?', ASKS])
  over()
  await pass(3 * 60 * 60_000)
  expect(said()).toHaveLength(3)
})

it('an order is told as not sent each time, and never goes later', async () => {
  await pass(30_000)
  for (let i = 0; i < 2; i++) expect(await say('Tell Docs to change the title')).toBe('Nothing was sent.')
  over()
  ready()
  await pass(10 * 60_000)
  expect([asked, devices.sends, said().length]).toEqual([[], [], 3])
})

it('says nothing as it is ready where nothing was asked', async () => {
  await pass(30_000)
  over()
  ready()
  await pass(10 * 60_000)
  expect([said(), asked]).toEqual([[SOON], []])
})

it('says nothing of a start that finds the program there', async () => {
  // Read whole at each start: a second, and more on a slow disk.
  state = 'checking'
  await pass(20_000)
  ready()
  await pass(10 * 60_000)
  expect(said()).toEqual([])
})

// "I'm still reading.", in place of what needs them, to who had the program there all the time (2026-12-31).
it.each([
  ['checking', "Hi, I'm Chief. I read your conversations with agents in Harness. Two things need you."],
  ['preparing', SOON],
] as const)('somebody new, with agents still being read: while it is "%s" they hear "%s"', async (at, first) => {
  state = at
  unread = 2
  talk.meets()
  await pass(3_000)
  expect(said()).toEqual(at === 'checking' ? [] : [first])
  ready()
  unread = 0
  for (const question of ['Take the blue paper?', 'Print the map?']) decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: 'x', yes: 0 })
  talk.changed()
  await pass(3_000)
  expect(said()[0]).toBe(first)
})

it('says it as soon as the program is found to be missing', async () => {
  state = 'checking'
  await pass(20_000)
  state = 'preparing'
  absent()
  await pass(3_000)
  expect(said()).toEqual([SOON])
})

it('says why it takes longer to who asks again, and only then', async () => {
  await pass(30_000)
  state = 'disk'
  await pass(20 * 60_000)
  expect(said()).toEqual([SOON])
  expect(await say(ASKS)).toBe("This computer is out of space, so I can't finish setting up.")
  expect(await say('What did the team learn?')).toBe('')
})

it.each([
  ['the Pro is set quiet', () => talk.line({ pro: true, quiet: true }), () => talk.line({ pro: true, quiet: false })],
  ['the computer is locked', () => talk.line({ locked: true }), () => talk.line({ locked: false })],
])('keeps the answer while %s, and brings it after', async (_, shut, opens) => {
  await say(ASKS)
  over()
  shut()
  ready()
  await pass(10 * 60_000)
  expect(said()).toEqual([SOON])
  opens()
  await pass(60_000)
  expect(said()).toEqual([SOON, 'You asked: why did the demo take so long? Two pages are live.'])
})

it('is left for what they say meanwhile, and answered after it', async () => {
  await say(ASKS)
  over()
  let cut = 0
  mind = (_text, signal) => new Promise((_, reject) => { signal?.addEventListener('abort', () => { cut++; reject(new SessionFailed('cancelled', true)) }) })
  ready()
  await pass(10)
  mind = () => 'Two pages are live.'
  await say('What did the team learn?', 500)
  expect(cut).toBe(1)
  over()
  await pass(3 * 60_000)
  expect(said().at(-1)).toBe('You asked: why did the demo take so long? Two pages are live.')
})

it('is answered where the program is there while they still hear that it is not', async () => {
  devices.takes = () => { ready(); return true }
  await say(ASKS)
  over()
  await pass(3 * 60_000)
  expect(said()).toEqual([SOON, 'You asked: why did the demo take so long? Two pages are live.'])
})

it('is answered also where the room speaks before it is', async () => {
  await say(ASKS)
  mind = () => new Promise((done) => { setTimeout(() => done('Two pages are live.'), 2_000) })
  ready()
  await pass(10)
  await say('uh', 500)
  over()
  await pass(3 * 60_000)
  expect(said().at(-1)).toBe('You asked: why did the demo take so long? Two pages are live.')
})

it.each([['with a try to come', 10], ['as it is asked', 30_010]])('leaves no timer as Chief ends %s', async (_, ms) => {
  await say(ASKS)
  over()
  let cut = (): void => {}
  mind = () => { mind = () => new Promise((_, reject) => { cut = () => reject(new SessionFailed('closed', true)) }); throw new SessionFailed('model', true) }
  ready()
  await pass(ms)
  await talk.close()
  cut()
  await pass(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('is not answered twice where they asked the same again themselves', async () => {
  await say(ASKS)
  over()
  mind = () => new Promise(() => {})
  ready()
  mind = () => 'Two pages are live.'
  expect(await say(ASKS, 500)).toBe('Two pages are live.')
  over()
  await pass(10 * 60_000)
  expect(said()).toEqual([SOON, 'Two pages are live.'])
})

it('is kept while the model\'s day is used up, asked of nobody, and answered as it is back', async () => {
  await say(ASKS)
  over()
  mind = () => { out = true; talk.model(true, Date.now() + 14 * 60 * 60_000); throw new SessionFailed('model', true) }
  ready()
  // An allowance that was raised a little is soon used up again: none of these is a try that failed.
  for (let times = 1; times <= 3; times++) {
    await pass(15 * 60_000)
    expect([asked.length, said()]).toEqual([times, [SOON]])
    if (times === 3) mind = () => 'Two pages are live.'
    out = false
    talk.model(false)
  }
  await pass(5 * 60_000)
  expect(asked).toHaveLength(4)
  expect(said().filter((text) => text.endsWith('You asked: why did the demo take so long? Two pages are live.'))).toHaveLength(1)
})

it('is kept where the model was out as they asked, and is back before the program is there', async () => {
  await pass(30_000)
  over()
  out = true
  talk.model(true)
  await say(ASKS)
  over()
  out = false
  talk.model(false)
  await pass(60_000)
  expect(asked).toEqual([])
  ready()
  await pass(5 * 60_000)
  expect(questions()).toEqual([ASKS])
  expect(said().at(-1)).toBe('You asked: why did the demo take so long? Two pages are live.')
})

it('still waits where they asked it again, and then another, while the model was out', async () => {
  await say(ASKS)
  over()
  out = true
  talk.model(true)
  ready()
  for (const words of [ASKS, 'What did the team learn about the test?']) { await say(words); over() }
  await pass(60_000)
  expect(asked).toEqual([])
  out = false
  talk.model(false)
  await pass(5 * 60_000)
  expect(questions().toSorted()).toEqual(['What did the team learn about the test?', ASKS])
  expect(said().filter((text) => text.endsWith('You asked: why did the demo take so long? Two pages are live.'))).toHaveLength(1)
})

it('names no few minutes to who asks while three wrong packages rest it for a day', async () => {
  await pass(30_000)
  state = 'resting'
  expect(await say(ASKS)).toBe("I can't finish setting up today. I'll try again tomorrow.")
})

it('is asked three times of a model that fails, and then no more', async () => {
  await say(ASKS)
  over()
  mind = () => { throw new SessionFailed('model', true) }
  ready()
  await pass(30 * 60_000)
  expect([asked.length, said()]).toEqual([3, [SOON]])
})

it('is old after an hour, and only the last twelve are kept, each once', async () => {
  await say(ASKS)
  await pass(61 * 60_000)
  for (let i = 0; i < 14; i++) await say(`What is number ${i} about?`)
  await say('What is number 9 about?')
  over()
  mind = () => 'I have not seen that.'
  ready()
  await pass(60_000)
  expect(questions()).toEqual([2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 9].map((i) => `What is number ${i} about?`))
})

it('sends nothing, whatever the model does as it answers late', async () => {
  await say('Should Docs publish the guide?')
  over()
  const went: unknown[] = []
  mind = async () => { went.push(talk.turn()); await Promise.resolve(delivery.tell(talk.turn(), { agents: [docs.id], isById: true, message: 'publish the guide', words: 'Should Docs publish the guide?' })).catch(() => {}); return 'Docs waits for you.' }
  ready()
  await pass(3 * 60_000)
  expect([went, devices.sends]).toEqual([[undefined], []])
})
