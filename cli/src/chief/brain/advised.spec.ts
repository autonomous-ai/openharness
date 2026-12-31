/** What Chief would do is said behind the question, and no reason of it twice. Made-up work only. */
import { afterEach, expect, it } from 'vitest'
import { openMode } from '../decide/mode.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let talk: Talk, decisions: Decisions
afterEach(async () => { await talk.close(); decisions.stop() })

it('names both, then the one it would take', async () => {
  const book = new Book(folder()), reader = new FakeReader(), devices = new FakeDevices(), oven = reader.add('Oven'), modes = openMode(book)
  modes.set('advice')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  talk = openTalk({ book, reader, decisions, devices, modes, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), session: { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} }, log: () => {} })
  const pies = decisions.add({
    kind: 'other', agent: oven.id, message: reader.write(oven, 'agent', 'Plum or pear?').n, question: 'Which pies?', facts: [], pick: 1, why: 'Pear keeps longer for the harvest.',
    spoken: 'Harvest pies: plum costs less, pear keeps longer. Plum pies, or pear pies?', options: ['Plum pies, which cost less', 'Pear pies, which keep longer'],
  })
  decisions.better(pies.id, { pick: 1, by: 'own', sure: 0.9 })
  talk.line({ touch: 'next', decision: pies.id })
  expect((await devices.says()).text).toMatch(/Plum pies, or pear pies\? I'd say pear pies\.$/)
})
