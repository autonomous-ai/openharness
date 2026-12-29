import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { openTools } from './tools.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, delivery: Delivery, site: ChiefAgent, docs: ChiefAgent
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs'].map((n) => reader.add(n))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  notes = await openNotes({ book, log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
})
afterEach(() => decisions.stop())
const turn = (heard: string, more: Partial<Turn> = {}): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: 's', ...more })
const ask = (more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'fix', agent: site.id, message: reader.write(site, 'agent', 'Shall I open the beta?').n, question: 'Open the beta?', options: ['Open the beta tonight', 'Keep it closed'], facts: [], spoken: 'The beta is ready. Open the beta tonight?', pick: 0, yes: 0, no: 1, why: 'w', ...more })
const firsts = () => devices.sends.map((s) => s.text.split('\n')[0])

it('E: named agent stopped, order goes to another', async () => {
  reader.change(site, { state: 'stopped' })
  await delivery.tell(turn('tell Site to stop the export'), { agents: ['Docs'], message: 'Stop the export.', words: 'tell Site to stop the export' })
  expect(devices.sends).toEqual([])
})
it('E2: same, with docs just spoken of', async () => {
  reader.add('Lamps'); reader.change(site, { state: 'stopped' })
  await delivery.tell(turn('tell Site to stop the export', { about: [docs.id] }), { agents: ['Docs'], message: 'Stop the export.', words: 'tell Site to stop the export' })
  expect(devices.sends).toEqual([])
})
it.each([["don't tell Docs to deploy", 'tell Docs to deploy'], ['tell Docs not to deploy', 'tell Docs not to deploy'], ['tell Docs to never deploy', 'deploy'], ['bảo Docs đừng deploy', 'bảo Docs đừng deploy']])('G: negation lost in tell: %s', async (heard, words) => {
  await delivery.tell(turn(heard), { agents: ['Docs'], message: 'Deploy.', words })
  expect(firsts()).not.toContain('Deploy.')
})
it.each(["don't open the beta tonight", 'do not open it tonight', 'never open the beta', 'đừng open the beta'])('G2: negation lost in decide: %s', async (heard) => {
  const d = ask()
  await delivery.decide(turn(heard, { table: d.id }), { decision: d.id, option: 'Open the beta tonight', words: heard, clear: true })
  expect(firsts()).not.toContain('Open the beta tonight')
})
it('H: cut in while the other computers are asked', async () => {
  const d = ask(), abort = new AbortController()
  devices.take = async () => { abort.abort(); return true }
  await delivery.choose(turn('yes', { table: d.id, signal: abort.signal }), 0)
  expect(devices.sends).toEqual([])
})
const call = async (name: string, args: object, heard: string) => {
  const t = turn(heard)
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => t }, log: () => {} })
  const { url, token } = tools.access('talk')
  const r = await (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()
  await tools.close()
  return JSON.stringify(r)
}
it('R1: later without a word of it', async () => {
  const d = ask()
  await call('later', { decision: d.id, until: new Date(Date.now() + 50 * 86400e3).toISOString() }, 'how is Site doing')
  expect(decisions.get(d.id)!.how).toBeUndefined()
})
it('R2: rule dropped without a word of it', async () => {
  notes.addRule('never deploy on Friday')
  await call('remember', { drop: 1 }, 'how is Site doing')
  expect(notes.rules()).toHaveLength(1)
})

