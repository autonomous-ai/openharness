/** Agents that are called as a thing of their work is: "main", "production", "beta". Made-up words only. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, lastsByWords } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, web: ChiefAgent[], voices: number
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices] = [new FakeReader(), new FakeDevices(), 0]
  web = ['shop', 'bakery', 'garden'].map((one) => reader.add('web', { id: `web-${one}`, folder: `/w/${one}` }))
  for (const name of ['Docs', '1', '2']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices }), session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async () => ({ text: '<say></say>', tokens: 1 })), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
  talk.line({ touch: 'talk' })
  await say('how is Docs')
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const sends = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId}: ${text.split('\n')[0]}`)

it.each([['main', 'tell Docs to delete the main branch'], ['production', 'tell Docs to wipe the production database'], ['main', 'tell main to delete the main branch']])('with an agent called %s, "%s" is said back first', async (name, words) => {
  reader.add(name)
  expect(await say(words)).toMatch(/\?$/)
  expect(sends()).toEqual([])
})

it('an agent that is called as the thing they are asked about takes no answer to it', async () => {
  for (const name of ['beta', 'launch']) reader.add(name)
  const d = decisions.add({ kind: 'other', agent: web[0]!.id, message: reader.write(web[0]!, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'The beta launch is ready. Open it tonight?', pick: 0, why: 'It is ready.', topic: 'Beta launch', yes: 0, no: 1 })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it tonight?')))
  await say('hold the beta launch until Friday')
  expect(sends()).toEqual(['web-shop: hold the beta launch until Friday'])
  await say('tell beta to stop')
  expect(sends().at(-1)).toBe('beta-0000-4000: Stop.')
})
