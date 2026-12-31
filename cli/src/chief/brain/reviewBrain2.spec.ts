import { getEventListeners } from 'node:events'
import { chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { reason } from './reason.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { openTools } from './tools.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

let at: string, book: Book, reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk, site: ChiefAgent, docs: ChiefAgent
let skew = 0
const now = () => Date.now() + skew
beforeEach(async () => {
  skew = 0; at = folder(); book = new Book(at)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs', 'Lamps'].map((n) => reader.add(n)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices })
  const session: Session = { ask: async () => ({ text: '<say>Tell me more.</say>', tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes, delivery, devices, session, log: () => {}, now })
})
afterEach(async () => { await talk.close(); decisions.stop() })
let v = 0
const say = async (text: string) => { const n = devices.clips.length; talk.line({ heard: { id: `v${++v}`, text } }); await devices.until(() => devices.clips.length > n); while (talk.turn()) await new Promise((done) => setImmediate(done)) }
const tap = async () => { const n = devices.clips.length; talk.line({ touch: 'next', decision: decisions.open()[0].id }); await devices.until(() => devices.clips.length > n) }
const ask = (agent: ChiefAgent, more: Partial<Decision> = {}) => decisions.add({ kind: 'fix', agent: agent.id, message: reader.write(agent, 'agent', 'Shall I run the cleanup?').n, question: 'Run the cleanup?', options: ['Yes, run it', 'No, leave it'], facts: [], spoken: 'Run the cleanup?', pick: 0, yes: 0, no: 1, why: 'w', ...more })

it('D: a yes takes an option that says more than was heard, and cannot be undone', async () => {
  ask(site, { options: ['Yes, and delete the old database', 'No, leave it'] })
  await tap(); await say('yes')
  expect(devices.sends).toEqual([])
})
it('22: an agent that joined after they heard it gets their yes', async () => {
  const d = ask(site)
  await tap()
  skew = 3 * 60_000
  decisions.join(d.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Shall I run the cleanup too?').n }, 'Site and Docs both ask. Run the cleanup?')
  await say('yes')
  expect(devices.sends.map((s) => s.agentId)).not.toContain(docs.id)
})
it('9: one of two agents did not take the answer: it still waits', async () => {
  const d = ask(site, { also: [{ agent: docs.id, message: reader.write(docs, 'agent', 'Shall I run the cleanup too?').n }] })
  devices.taking = async ({ agentId }) => ({ ok: agentId === site.id })
  await tap(); await say('yes')
  expect(decisions.get(d.id)!.how).toBe('said')
  expect(decisions.open().map((o) => o.agent)).toEqual([docs.id])
})

/** Two that asked the same, as they stand once they are put together. */
const both = () => {
  const d = ask(site)
  decisions.join(d.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Shall I run the cleanup?').n }, 'Site and Docs ask the same. Run the cleanup?')
  return decisions.get(d.id)!
}
it('two agents, one question: both are named, and each has its answer', async () => {
  both()
  await tap()
  expect(devices.clips.at(-1)!.text).toContain('Site and Docs ask the same. Run the cleanup?')
  await say('yes')
  expect(devices.sends.map((s) => s.agentId).sort()).toEqual([site.id, docs.id].sort())
  expect(decisions.open()).toEqual([])
})
it('two agents, one question: the one that did not get it is named, and "again" sends it to that one alone', async () => {
  both()
  devices.taking = async ({ agentId }) => ({ ok: agentId === site.id })
  await tap(); await say('yes')
  expect(devices.clips.at(-1)!.text).toMatch(/Site[^]*did not reach Docs/)
  devices.sends.length = 0
  devices.taking = async () => ({ ok: true })
  await say('yes, send it again')
  expect(devices.sends.map((s) => s.agentId)).toEqual([docs.id])
  expect(decisions.open()).toEqual([])
})
it.each([
  ['has its answer from the keyboard', () => reader.write(docs, 'person', 'hold on, look at the logs first')],
  ['asks something else by now', () => reader.write(docs, 'agent', 'The logs are full. Shall I empty the archive as well?')],
  ['has another question on its screen', () => reader.change(docs, { state: 'asking', question: { id: 'q9', text: 'Empty the archive?', options: ['Yes', 'No'] } } as never)],
  ['asks the same with more behind it', () => reader.write(docs, 'agent', 'I looked again: it also empties the archive. Shall I run the cleanup?')],
  ['says what else it does', () => reader.write(docs, 'agent', 'The cleanup also empties the archive.')],
  ['had an order through Chief', () => { decisions.sending(docs.id, 'Leave the logs.'); reader.write(docs, 'person', 'Leave the logs.') }],
  ['is gone', () => reader.change(docs, { state: 'gone' })],
  ['says that it needs none', () => reader.write(docs, 'agent', 'I no longer need the answer.')],
])('two agents, one question, and one of them %s: a yes goes to neither, and what still waits is asked anew', async (_, changes) => {
  const d = both()
  await tap()
  changes()
  await say('yes')
  expect(devices.sends).toEqual([])
  expect(devices.clips.at(-1)!.text).toMatch(/has changed/)
  expect(decisions.get(d.id)!.how).toBe('moved_on')
  expect(decisions.open().map((one) => [one.agent, one.spoken, one.also ?? []])).toContainEqual([site.id, 'Run the cleanup?', []])
  // The yes to both was none to the one that is left.
  expect(decisions.open().every((one) => one.call === undefined)).toBe(true)
})

it('two agents, one question, and one has its answer while the other computers are asked: a yes goes to neither', async () => {
  both()
  await tap()
  const take = devices.take.bind(devices)
  devices.take = async (id) => { const is = await take(id); reader.write(docs, 'person', 'no, leave it'); return is }
  await say('yes')
  expect(devices.sends).toEqual([])
  expect(devices.clips.at(-1)!.text).toMatch(/has changed/)
})
it('two agents, one question, and one has its answer while it is looked at: a yes goes to neither', async () => {
  both()
  await tap()
  const read = reader.read.bind(reader)
  devices.take = async () => { reader.read = async (...args) => { const is = await read(...args); if (args[0] === docs.id) { reader.read = read; reader.write(docs, 'person', 'no, leave it') } return is }; return true }
  await say('yes')
  expect(devices.sends).toEqual([])
})
it('two agents, one question: a note of a program, a step of its work, or the very same once more refuses no yes', async () => {
  both()
  Object.assign(reader.write(docs, 'other', 'Build 12 is done.'), { program: true })
  reader.write(docs, 'tool', 'Bash: ls')
  reader.write(docs, 'agent', 'Shall I run the cleanup?')
  await tap(); await say('yes')
  expect(devices.sends.map((s) => s.agentId).sort()).toEqual([site.id, docs.id].sort())
})
it('two agents, one question, and what one of them wrote is not read here: a yes goes to neither', async () => {
  ask(site, { spoken: 'Site and Docs ask the same. Run the cleanup?', also: [{ agent: docs.id, message: 0 }] })
  await tap(); await say('yes')
  expect(devices.sends).toEqual([])
})
