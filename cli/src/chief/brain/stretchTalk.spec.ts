/** "Anything in the last hour?", played as whole talks: what they hear, and what a model is given where one answers. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes, type Notes } from './notes.js'
import { stamp, writeSection } from './page.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent, takenIn } from './testing/fakes.js'

const MINUTE = 60_000
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, notes: Notes, talk: Talk, book: Book, shop: ChiefAgent, docs: ChiefAgent
/** What the model was given, and what it says to it. */
let asked: string[], mind: string, voices = 0

beforeEach(async () => {
  const dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[shop, docs] = [reader.add('Shop'), reader.add('Docs')]
  book = new Book(dir)
  decisions = await openDecisions({ book, reader, model: 'm', now: () => Date.now(), log: () => {} })
  notes = await openNotes({ book, log: () => {} })
  asked = []
  mind = ''
  const session: Session = {
    between: () => {}, close: async () => {},
    ask: async (text) => {
      asked.push(text)
      const out = `<say>[calm] ${mind || 'The model answered.'}</say>`
      return { text: out, tokens: 1, run: { out, ms: 1 } }
    },
  }
  talk = openTalk({ book, reader, decisions, notes, delivery: openDelivery({ reader, decisions, devices }), devices, session, now: () => Date.now(), log: (line) => { if (process.env.LOUD) console.log(line) }, claims: readsSent() })
})
afterEach(async () => {
  await talk.close()
  decisions.stop()
})

const say = async (text: string): Promise<string> => {
  talk.line({ heard: { id: `v${++voices}`, text } })
  return (await devices.says()).text
}
/** As Think writes one project, after it has read everything there is. */
const write = (project: string, ...points: Array<[string, number]>): void => {
  const now = Date.now(), page = writeSection(notes.page(), project, points.map(([text, ago]) => `${text} (${stamp(now - ago * MINUTE)})`), now)
  if (!page.ok) throw new Error(page.why)
  notes.writePage(page.page, takenIn(reader, page.page))
}
const open = (agent: ChiefAgent, topic: string, question: string): Decision => decisions.add({
  kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options: ['Yes', 'Not yet'], facts: [], spoken: question, pick: 0, why: 'It is ready.', topic, isPrivate: false,
})

it('a thing done and gone from the page within the hour is told, and one from before it is not', async () => {
  write('Docs', ['The guide is finished', 20], ['The word list is ready', 100])
  write('Docs', ['The next guide is being planned', 200])
  expect(notes.page()).not.toMatch(/finished|ready/)
  expect(await say('Anything in the last hour?')).toBe('Docs: the guide is finished.')
  expect(asked).toEqual([])
})

it('five things: three are told and "two more", those when they ask, and then nothing new', async () => {
  write('Docs', ['The guide is finished', 20])
  write('Garden', ['Stuck: the gate fails to open', 10])
  write('Porch', ['The roof plan is being drawn', 5])
  write('Bakery', ['The oven list is being written', 6])
  open(shop, 'Phone prices', 'Shall the phone prices go up?')
  notes.writePage(notes.page(), takenIn(reader, notes.page()))
  expect(await say('Anything in the last hour?')).toBe('Shop asks about phone prices and waits for you. Docs: the guide is finished. Garden: the gate fails to open. Two more besides.')
  expect(await say('What else?')).toBe('Porch: the roof plan is being drawn. Bakery: the oven list is being written.')
  expect(await say('Anything in the last hour?')).toBe('Nothing new in the last hour. One thing still waits for you.')
  expect(asked).toEqual([])
})

it('a question with a topic in the other language is told by whose it is', async () => {
  write('Docs', ['The guide is finished', 90])
  open(shop, 'Giá điện thoại', 'Có tăng giá điện thoại không?')
  notes.writePage(notes.page(), takenIn(reader, notes.page()))
  expect(await say('Anything in the last hour?')).toBe('Shop waits for you.')
})

it('nothing new is said so', async () => {
  write('Docs', ['The guide is finished', 90])
  expect(await say('Anything in the last hour?')).toBe('Nothing new in the last hour.')
  expect(await say('What happened in the last two hours?')).toBe('Docs: the guide is finished.')
})

it('what an agent wrote since the page is for the model, with what code gathered beside it', async () => {
  write('Docs', ['The guide is finished', 20])
  write('Docs', ['The next guide is being planned', 200])
  reader.write(docs, 'agent', 'The pictures are in as well.')
  mind = 'Docs has finished the guide, and its pictures are in.'
  expect(await say('Anything in the last hour?')).toBe('Docs has finished the guide, and its pictures are in.')
  expect(asked[0]).toMatch(/They ask what there was in the last hour\.[^]*- Docs, done, at \d\d:\d\d: The guide is finished\n/)
  expect(asked[0]).toMatch(/<since>[^]*The pictures are in as well\./)
  expect(asked[0]).not.toMatch(/what search finds|whole picture/)
  // Heard from the model it is as old as from code.
  notes.writePage(notes.page(), takenIn(reader, notes.page()))
  expect(await say('Anything in the last hour?')).toBe('Nothing new in the last hour.')
})

it('what left the page and is not surely done is for the model, beside what the page has now', async () => {
  write('Docs', ['The guide went to the printer', 20])
  write('Docs', ['The next book is being planned', 200])
  mind = 'The guide went to the printer.'
  expect(await say('Anything in the last hour?')).toBe('The guide went to the printer.')
  expect(asked[0]).toMatch(/- Docs, gone from the page, at \d\d:\d\d: The guide went to the printer\n/)
  expect(asked[0]).toMatch(/may be so no more/)
})

it('a line whose clock is a little ahead is no less new', async () => {
  write('Docs', ['The guide is finished', -3])
  expect(await say('Anything in the last hour?')).toBe('Docs: the guide is finished.')
})

it('an order to tell somebody else what was new is none of this', async () => {
  write('Docs', ['The guide is finished', 20])
  mind = 'Whom shall I tell?'
  await say('Can you tell the team what changed today?')
  expect(asked.length).toBeGreaterThan(0)
  expect(asked.join()).not.toMatch(/They ask what there was/)
})

it('a computer that is not heard from is named', async () => {
  write('Docs', ['The guide is finished', 20])
  reader.away = ['Mac 1']
  expect(await say('Anything in the last hour?')).toBe("Docs: the guide is finished. I can't reach Mac 1 now.")
})

it('an agent that has failed, and of which the page tells nothing, is never "nothing new"', async () => {
  write('Docs', ['The guide is finished', 90])
  reader.change(shop, { state: 'failed' })
  mind = 'Shop stopped on a failure.'
  expect(await say('Anything in the last hour?')).toBe('Shop stopped on a failure.')
})
