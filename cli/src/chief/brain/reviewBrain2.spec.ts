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
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let at: string, book: Book, reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, talk: Talk, site: ChiefAgent, docs: ChiefAgent
let skew = 0
const now = () => Date.now() + skew
beforeEach(async () => {
  skew = 0; at = folder(); book = new Book(at)
  reader = new FakeReader(now); devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs', 'Lamps'].map((n) => reader.add(n)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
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
