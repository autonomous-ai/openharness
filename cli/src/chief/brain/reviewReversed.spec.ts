import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, site: ChiefAgent
beforeEach(async () => { reader = new FakeReader(); devices = new FakeDevices(); [site] = ['Site', 'Docs', 'Lamps'].map((n) => reader.add(n)) as [ChiefAgent]
  decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} }); delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices }) })
afterEach(() => decisions.stop())
const turn = (heard: string, more: Partial<Turn> = {}): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: 's', ...more })
const ask = (more: Partial<Decision> = {}) => decisions.add({ kind: 'ship', agent: site.id, message: reader.write(site, 'agent', 'Shall I open the beta?').n, question: 'Open the beta?', options: ['Open the beta tonight', 'Keep it closed'], facts: [], spoken: 'The beta is ready. Open the beta tonight?', pick: 0, yes: 0, no: 1, why: 'w', ...more })
const first = () => devices.sends.map((s) => s.text.split('\n')[0])
it.each(['tell Docs to stop, do not deploy', 'tell Docs to avoid deploy', 'tell Docs to hold off on the deploy', 'tell Docs to deploy nothing', "Docs shouldn't deploy", "Docs can't deploy", 'tell Docs deploy is off, cancel the deploy', 'tell Docs to deploy without tests', "tell Docs they mustn't deploy", 'bảo Docs không deploy', 'bảo Docs khoan deploy', 'bảo Docs chưa deploy'])('tell, reversed: %s', async (heard) => {
  await delivery.tell(turn(heard), { agents: ['Docs'], message: 'Deploy.', words: heard }); expect(first()).not.toContain('Deploy.') })
it.each(['not tonight, open the beta tomorrow', "no way we open the beta tonight", "we can't open the beta tonight", 'I would hate to open the beta tonight', 'nobody should open the beta tonight', 'stop, open the beta later', 'cancel the open beta tonight', 'open the beta tomorrow', "let's not open the beta tonight", 'hold the beta tonight'])('decide, reversed: %s', async (heard) => {
  const d = ask(); await delivery.decide(turn(heard, { table: d.id }), { decision: d.id, option: 'Open the beta tonight', words: heard, clear: true }); expect(first()).not.toContain('Open the beta tonight') })
it.each(["no problem, open it tonight", "yes, don't wait, open the beta tonight", 'open the beta tonight', 'why not, open the beta tonight'])('decide, still goes: %s', async (heard) => {
  const d = ask(); await delivery.decide(turn(heard, { table: d.id }), { decision: d.id, option: 'Open the beta tonight', words: heard, clear: true }); expect(devices.sends).toHaveLength(1) })
it.each([['tell Docs not to deploy', 'Do not deploy.'], ['tell Docs to rebuild', 'Rebuild.'], ["tell Docs don't touch prices, rebuild", "Rebuild, and don't touch prices."]])('tell, still goes: %s', async (heard, message) => {
  await delivery.tell(turn(heard), { agents: ['Docs'], message, words: heard }); expect(devices.sends).toHaveLength(1) })
