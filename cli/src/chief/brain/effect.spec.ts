/** Where the words say nothing of it, the model is asked once whether what would be sent can be taken back. It only ever stops it: "I don't know" is a second question. */
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import type { Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { effectOf, type Going, lastsBy } from './effect.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, ordinaryDesk } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent
/** What the model was asked, and what it says: undefined is no answer in time. */
let asked: Going[], lasts: (going: Going) => Promise<boolean | undefined>
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); asked = []; lasts = async () => false
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await ordinaryDesk({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, lasts: (going) => { asked.push(going); return lasts(going) } })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: '<say>Tell me more.</say>', tokens: 1 })), close: async () => {} }, log: () => {} })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `s${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text.replace(/^\[\w+\] /, '') : ''
}
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'other', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, isPrivate: false, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)

describe('what the words do not show', () => {
  it.each([['is said to last', true], ['has no answer in time', undefined]])('an answer that %s is read back, and goes at the second yes, asked once', async (_, says) => {
    lasts = async () => says
    await ask('The attic list is full of old names. Let them go?')
    expect(await say('Yes.')).toMatch(/should I ask Docs/i)
    expect(sent()).toEqual([])
    expect(await say('Yes.')).toMatch(/^Sent/)
    expect([sent(), asked.length]).toEqual([['Yes'], 1])
  })
  it('one that can be taken back goes at once', async () => {
    await ask('Use the blue one?'); expect(await say('Yes.')).toMatch(/^Sent/)
    expect([sent(), asked.map((one) => [one.d?.question, one.chosen])]).toEqual([['Yes'], [['Use the blue one?', 'Yes']]])
  })
  it('an order too', async () => {
    lasts = async () => true
    expect(await say('Tell Docs to go ahead with the forty letters.')).toBe('Should I ask Docs to go ahead with the forty letters?')
    expect(sent()).toEqual([]); expect(await say('Yes.')).toMatch(/Docs|Sent|Done/)
    expect([sent(), asked.length]).toEqual([['Go ahead with the forty letters.'], 1])
  })
  it("and an idea of Chief's own", async () => {
    lasts = async () => true
    await ask('Shall I have Docs let the attic list go?', { kind: 'idea', order: 'Let the names on the attic list go.' } as Partial<Decision>)
    await say('Yes.'); expect(sent()).toEqual([])
    await say('Yes.'); expect(sent()).toHaveLength(1)
  })
  it('a change is judged anew', async () => {
    lasts = async () => true
    await ask('Let the old names go?'); await say('Yes.')
    expect(await say('Yes, but not the ones from May.')).toMatch(/May/)
    expect(sent()).toEqual([]); await say('Yes.'); expect(sent()).toHaveLength(1)
  })
})

describe('it is not asked', () => {
  it('where the words show it', async () => { await ask('Publish the guide?'); await say('Yes.'); expect([sent(), asked]).toEqual([[], []]) })
  it.each(['No.', 'Later.', 'What is on it?'])('and "%s" waits for no model', async (words) => { lasts = async () => true; await ask('Let the old names go?'); await say(words); expect(asked).toEqual([]) })
  it('nor for the option that leaves it as it is', async () => { await ask('Let the old names go, or keep them?', { options: ['Let them go', 'Keep them'], yes: undefined, no: undefined }); await say('Keep them.'); expect([sent(), asked]).toEqual([['Keep them'], []]) })
})

it('what they say while it is asked calls it off', async () => {
  let tell = (_: boolean): void => {}
  lasts = () => new Promise((done) => { tell = done })
  await ask('Use the blue one?')
  talk.line({ heard: { id: 'x1', text: 'Yes.' } }); await devices.until(() => asked.length > 0)
  talk.line({ heard: { id: 'x2', text: 'No, wait.' } }); tell(false)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  expect(sent()).toEqual([])
})

describe('how the model is asked', () => {
  let server: Server, open: ServerResponse[], closed: number, wake: (() => void) | undefined
  const answers = (response: ServerResponse, word: string): void => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: 0 }] }] } }] })) }
  const askedFor = async (n: number): Promise<void> => { while (open.length < n) await new Promise<void>((done) => { wake = done }) }
  const access = (more = {}) => ({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k', ...more })
  const never = new AbortController().signal
  beforeEach(async () => {
    open = []; closed = 0
    server = createServer((request, response) => { request.resume().on('end', () => { open.push(response); wake?.() }); response.on('close', () => { if (!response.writableFinished) { closed++; wake?.() } }) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  })
  afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })

  it('one answer that is long in coming is asked for once more, and the first to come counts', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(2); answers(open[1]!, 'undo')
    expect(await odds).toBeLessThan(0)
    while (!closed) await new Promise<void>((done) => { wake = done })
    expect([open.length, closed]).toEqual([2, 1])
  })
  it('one that fails is asked for again at once', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never, 600_000), since = Date.now()
    await askedFor(1); open[0]!.writeHead(500).end()
    await askedFor(2); expect(Date.now() - since).toBeLessThan(600)
    answers(open[1]!, 'undo'); expect(await odds).toBeLessThan(0)
  })
  it('and they speak on: nobody is asked any more', async () => {
    const stop = new AbortController(), since = Date.now(), odds = effectOf({ chosen: 'Sort the guests by table' }, access(), stop.signal)
    await askedFor(1); stop.abort()
    expect([await odds, Date.now() - since < 600, open.length]).toEqual([undefined, true, 1])
  })
  it('one that comes soon is asked for once', async () => {
    const odds = effectOf({ chosen: 'Sort the guests by table' }, access(), never)
    await askedFor(1); answers(open[0]!, 'never')
    expect([(await odds)! > 0, open.length]).toEqual([true, 1])
  })
  it('with none at all it is still nobody who could say', async () => { expect(await effectOf({ chosen: 'Sort the guests by table' }, access(), never, 900)).toBeUndefined() })
  it('a plain order that can be undone waits for nobody', async () => {
    const lasts = lastsBy(access())
    expect([await lasts({ chosen: 'Skip them.' }, never), await lasts({ chosen: 'Use the short title' }, never), open.length]).toEqual([false, false, 0])
  })
  it('but an answer to a question does: what is skipped, the question says', async () => {
    const says = lastsBy(access())({ d: { question: 'Pay them, or skip them?', spoken: 'Pay them, or skip them?', options: ['Pay them', 'Skip them'] }, chosen: 'Skip them' }, never)
    await askedFor(1); answers(open[0]!, 'undo')
    expect(await says).toBe(false)
  })
})

// A word that is neither had counted as "undo", and the order went.
it.each([['undo', false], ['never', true], ['I would say it depends', true]])('of a model of theirs "%s" is read back: %s', async (word, isReadBack) => {
  const server = createServer((_, answer) => { answer.setHeader('content-type', 'application/json'); answer.end(JSON.stringify({ content: [{ type: 'text', text: word }] })) })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k', isTheirs: true as const }
  try { expect(await lastsBy(access)({ d: { question: 'Let the old names go?', spoken: 'Let the old names go?', options: ['Yes', 'No'] }, chosen: 'Yes' }, new AbortController().signal)).toBe(isReadBack) } finally { server.close(); server.closeAllConnections() }
})
