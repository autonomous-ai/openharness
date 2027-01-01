import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import type { Session } from './session.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import type { ChiefAgent } from '../types.js'

// A long conversation that a server has lost is read anew before its first word: a short one is made ready beside it while nothing is open (2027-01-01).
type Ahead = Parameters<NonNullable<Session['ahead']>>
/** What its tool does in the next answer. */
let tool: (() => Promise<unknown>) | undefined
let talk: Talk, delivery: Delivery, decisions: Decisions, devices: FakeDevices, reader: FakeReader, site: ChiefAgent, asked: string[], answer: string, aheads: Ahead[], n: number
/** Each of their sentences comes half a minute after the one before, as said in one breath two of them are one. */
let later: number
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  site = reader.add('Site')
  reader.add('Docs')
  asked = []
  aheads = []
  tool = undefined
  n = later = 0
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session: Session = {
    ask: async (text) => { asked.push(text); const does = tool; tool = undefined; await does?.(); return { text: `<say>${answer}</say>`, tokens: 1, run: { out: `<say>${answer}</say>`, ms: 1 } } },
    ahead: (...given) => { aheads.push(given) },
    close: async () => {},
  }
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, now: () => Date.now() + later })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) }
const say = async (text: string, says = ''): Promise<void> => {
  answer = says
  later += 30_000
  const id = `v${++n}`, from = devices.clips.length
  talk.line({ perhaps: { id, text } })
  await settle()
  talk.line({ heard: { id, text, ms: 300 } })
  await devices.until(() => devices.clips.length > from)
  await vi.waitFor(() => expect(talk.turn()).toBeUndefined())
  await settle()
}

it('is told all that is known and what was said last, word for word, and nobody is asked anything', async () => {
  await say('How is Site?', 'Site is at the third page.')
  await say('What colour is its gate?', 'The gate is green.')
  const { text } = aheads.at(-1)![0]()
  for (const part of ['<agents>', '<waiting>', 'They: "How is Site?" You: "Site is at the third page."', 'They: "What colour is its gate?" You: "The gate is green."', 'They have said nothing yet']) expect(text).toContain(part)
  expect(text).not.toContain('They said:')
})
it('the one that took over is told only what came since, and the long one all the same while it did not', async () => {
  await say('How is Site?', 'Site is at the third page.')
  const { taken } = aheads.at(-1)![0]()
  await say('What colour is its gate?', 'The gate is green.')
  expect(asked.at(-1)).not.toContain('<before>')
  expect(asked.at(-1)).not.toContain('<agents>')
  taken()
  const before = asked.length
  await say('How many pages are there?', 'Nine pages.')
  expect(asked.length).toBe(before + 1)
  expect(asked.at(-1)).toContain('They: "What colour is its gate?" You: "The gate is green."')
  expect(asked.at(-1)).not.toContain('Site is at the third page.')
  expect(asked.at(-1)).not.toContain('<agents>')
})
it('what was said nine exchanges ago is in it word for word', async () => {
  await say('What is the lock made of?', 'The lock is brass, from Delft.')
  for (let i = 0; i < 8; i++) await say(`How many pages has part ${i}?`, `Part ${i} has nine pages.`)
  expect(aheads.at(-1)![0]().text).toContain('You: "The lock is brass, from Delft."')
})
it('of an earlier talk it is told the last exchanges alone, as any new conversation is', async () => {
  for (let i = 0; i < 8; i++) await say(`How many pages has part ${i}?`, `Part ${i} has nine pages.`)
  talk.line({ over: 'silence' })
  await settle()
  later += 5 * 60 * 60_000
  await say('What is the lock made of?', 'The lock is brass.')
  const { text } = aheads.at(-1)![0]()
  expect(['Part 2 has', 'Part 3 has', 'Part 7 has', 'The lock is brass.'].map((one) => text.includes(one))).toEqual([false, true, true, true])
})
it('what they had told Chief before the last exchanges is in it, in their words', async () => {
  await say('The shop stays shut on Monday.', 'All right.')
  for (let i = 0; i < 17; i++) await say(`How many pages has part ${i}?`, `Part ${i} has nine pages.`)
  const { text } = aheads.at(-1)![0]()
  expect(text).toMatch(/<theirs>[^]*The shop stays shut on Monday\.[^]*<\/theirs>/)
})
// Ten minutes past midnight all that they had said before it was gone (2027-01-01).
it('so it is in a talk that goes on past midnight', async () => {
  later = new Date().setHours(24, 0, 0, 0) - 5 * 60_000 - Date.now()
  await say('The shop stays shut on Monday.', 'All right.')
  for (let i = 0; i < 17; i++) await say(`How many pages has part ${i}?`, `Part ${i} has nine pages.`)
  const { text } = aheads.at(-1)![0]()
  expect(text).toMatch(/^It is .* 00:0\d\./); expect(text).toMatch(/<theirs>[^]*The shop stays shut on Monday\.[^]*<\/theirs>/)
})
it('none is made where Chief has just asked something, and what was made is not taken then', async () => {
  await say('How is Site?', 'Site is at the third page.')
  const made = aheads.length, [, isStill] = aheads.at(-1)!
  expect([made, isStill()]).toEqual([1, true])
  await say('Tell Site to delete all the old photos.')
  expect(devices.clips.at(-1)!.text).toContain('?')
  expect([aheads.length, isStill()]).toEqual([made, false])
})
it('nor where they have asked something behind a read-back: it waits for their yes still', async () => {
  await say('Tell Site to delete all the old photos.')
  await say('How old are they?', 'They are nine years old.')
  expect(devices.clips.at(-1)!.text).toBe('They are nine years old.')
  expect(aheads).toEqual([])
})
it('and once that read-back is past its time it waits for nothing', async () => {
  await say('Tell Site to delete all the old photos.')
  await say('How old are they?', 'They are nine years old.')
  later += 11 * 60_000
  await say('What colour is its gate?', 'The gate is green.')
  expect(aheads).toHaveLength(1)
})
it('nor while an order is on its way, also of a turn that they have cut off', async () => {
  let lands: (() => void) | undefined
  devices.taking = () => new Promise((done) => { lands = () => done({ ok: true }) })
  tool = () => delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Sweep the yard.', words: talk.turn()!.heard })
  talk.line({ heard: { id: 'v0', text: 'Tell Docs to sweep the yard.', ms: 300 } })
  await vi.waitFor(() => expect(lands).toBeDefined())
  await say('What colour is its gate?', 'The gate is green.')
  expect(aheads).toEqual([])
  lands!()
  await vi.waitFor(() => expect(aheads).toHaveLength(1))
  expect(aheads[0]![0]().text).toContain('sweep the yard')
})
it('nor where a question of an agent is before them', async () => {
  await say('How is Site?', 'Site is at the third page.')
  const [, isStill] = aheads.at(-1)!
  const d = decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: [], spoken: 'The beta is ready. Open it tonight?', pick: 0, why: '', sure: 0.5 } as never)
  talk.line({ touch: 'next', decision: d.id })
  await devices.says()
  await settle()
  expect(isStill()).toBe(false)
})
it('nor once the talk is over', async () => {
  await say('How is Site?', 'Site is at the third page.')
  const [, isStill] = aheads.at(-1)!
  talk.line({ over: 'silence' })
  await settle()
  expect([talk.talking(), isStill()]).toEqual([undefined, false])
})
