/** What an agent writes while it works on is told once, and what it asks is looked at once it stops: whatever comes in between. Made-up words. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import type { Answer } from './look.js'
import { openNotes, type Notes } from './notes.js'
import type { Session } from './session.js'
import { FakeReader, folder } from './testing/fakes.js'
import { openThink, type Think } from './think.js'

const MINUTE = 60_000
const no: Answer = { asks: '', if_silent: '', need: 'choice', forbidden_by: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] }
let dir: string, reader: FakeReader, decisions: Decisions, notes: Notes, think: Think, lead: ChiefAgent
/** What Think was told, and what each look read. */
let asked: string[], looked: string[]
let answers: (text: string) => Promise<string>
const start = (): void => {
  const session: Session = { ask: async (text) => { asked.push(text); return { text: await answers(text), tokens: 1 } }, close: async () => {} }, none = async () => ({ text: '', ms: 1 })
  think = openThink({
    folder: dir, reader, decisions, notes, session, log: () => {}, timed: true,
    ask: { by: 'p', look: async (text, { onAnswer }) => { looked.push(text); for (const n of [1, 2, 3]) onAnswer?.(no, n); return { answers: [no, no, no], failed: [], runs: [] } }, check: none, still: none, say: none, about: none, unlike: none, passing: none },
  })
}
const pass = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * MINUTE)
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 14, 0) })
  dir = mkdtempSync(join(tmpdir(), 'chief-news-'))
  reader = new FakeReader()
  asked = []
  looked = []
  answers = async () => 'ok'
  const book = new Book(folder())
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  notes = await openNotes({ book, log: () => {} })
  start()
  lead = reader.add('Lead')
  await pass(1)
})
afterEach(async () => { await think.close(); decisions.stop(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })
/** It is asked for something, says [first], and works on for ten minutes and more, so that this is told. */
const worksOn = async (first: string, more: Partial<ChiefAgent> = {}): Promise<void> => {
  reader.write(lead, 'person', 'Get the new version ready.', { state: 'working', ...more })
  await pass(1)
  reader.write(lead, 'agent', first)
  for (let i = 0; i < 12; i++) { await pass(1); reader.write(lead, 'tool', `Bash: step ${i}`) }
  await pass(1)
  expect(told(first)).toBe(1)
}
const told = (words: string): number => asked.filter((one) => one.includes(words)).length
const read = (words: string): number => looked.filter((one) => one.includes(words)).length

it('N1 one that stops with not a word more, once its last was told, is looked at all the same', async () => {
  await worksOn('The first half is done.')
  reader.write(lead, 'agent', 'The printer shows a code. Typed in here, the rest goes on.')
  await pass(11); reader.write(lead, 'tool', 'Bash: a last check'); await pass(3)
  expect(told('The printer shows a code.')).toBe(1)
  reader.change(lead, { state: 'idle' })
  await pass(3)
  expect([read('The printer shows a code.'), told('The printer shows a code.')]).toEqual([1, 1])
})
it('N2 one that stops while Think answers: what it wrote last is told once, and looked at with all of it', async () => {
  let go = (): void => {}
  answers = (text) => (text.includes('The first half') ? new Promise((done) => { go = () => done('ok') }) : Promise.resolve('ok'))
  await worksOn('The first half is done.')
  reader.write(lead, 'agent', 'All of it is done. Shall I put it live?', { state: 'idle' })
  await pass(1); go(); await pass(5)
  expect([told('The first half is done.'), told('Shall I put it live?'), read('The first half is done.')]).toEqual([1, 1, 1])
  await pass(20)
  expect([told('The first half is done.'), told('Shall I put it live?')]).toEqual([1, 1])
})
it.each([true, false])('N3 one that stops while the news is put together is told of (looked at: %s)', async (isLooked) => {
  const more: Partial<ChiefAgent> = isLooked ? {} : { startedBy: 'other-agent' }
  reader.write(lead, isLooked ? 'person' : 'other', 'Get the new version ready.', { state: 'working', ...more })
  await pass(1); reader.write(lead, 'agent', 'The first half is done.')
  for (let i = 0; i < 9; i++) { await pass(1); reader.write(lead, 'tool', `Bash: step ${i}`) }
  // Just as it is read for the news, it stops.
  const { read: reads } = reader; let isOver = false
  reader.read = async function (this: FakeReader, id, how) { const found = await reads.call(this, id, how); if (!isOver && asked.length === 0) { isOver = true; reader.write(lead, 'agent', 'All of it is done, with one thing left open.', { state: 'idle' }) } return found }
  await pass(1); reader.write(lead, 'tool', 'Bash: the last step')
  await pass(6)
  expect(isOver).toBe(true)
  expect([told('The first half is done.'), told('with one thing left open.')]).toEqual([1, 1])
})
it('N3b and that it is over is told too, where it ends without a word just then', async () => {
  reader.write(lead, 'other', 'Get the new version ready.', { state: 'working', startedBy: 'other-agent' })
  await pass(1); reader.write(lead, 'agent', 'The first half is done.')
  for (let i = 0; i < 9; i++) { await pass(1); reader.write(lead, 'tool', `Bash: step ${i}`) }
  const { read: reads } = reader; let isOver = false
  reader.read = async function (this: FakeReader, id, how) { const found = await reads.call(this, id, how); if (!isOver && asked.length === 0) { isOver = true; reader.change(lead, { state: 'idle' }) } return found }
  await pass(1); reader.write(lead, 'tool', 'Bash: the last step')
  await pass(6)
  expect(told('The first half is done.')).toBe(1)
  expect(asked.at(-1)).toMatch(/=== Lead [^\n]*\nfinished its turn/)
  const n = asked.length; await pass(20); expect(asked).toHaveLength(n)
})
it('N4 what it wrote is told however many steps it took since', async () => {
  reader.write(lead, 'person', 'Get the new version ready.', { state: 'working' })
  await pass(1); reader.write(lead, 'agent', 'The first half is done.')
  for (let i = 0; i < 130; i++) { await pass(0.1); reader.write(lead, 'tool', `Bash: step ${i}`) }
  await pass(1)
  expect(told('The first half is done.')).toBe(1)
})
it('N5 after a restart the look at its end still has what was told before it, and none of that is told twice', async () => {
  await worksOn('The first half is done. It waits for the code on the printer.')
  await think.close(); start(); await pass(2)
  reader.write(lead, 'agent', 'The second half is done.', { state: 'idle' })
  await pass(5)
  expect([told('the code on the printer'), told('The second half is done.')]).toEqual([1, 1])
  expect(read('the code on the printer')).toBe(1)
})
it('N6 and one that stopped while Chief was not running, with not a word more, is looked at', async () => {
  await worksOn('It waits for the code on the printer.')
  await think.close(); reader.change(lead, { state: 'idle' }); start()
  await pass(5)
  expect([read('the code on the printer'), told('the code on the printer')]).toEqual([1, 1])
})
it('N7 where Think gives no answer it is told again, whole and once, also when it has stopped by then', async () => {
  let fails = 2
  answers = async () => { if (fails-- > 0) throw new Error('no answer'); return 'ok' }
  reader.write(lead, 'person', 'Get the new version ready.', { state: 'working' })
  await pass(1); reader.write(lead, 'agent', 'The first half is done.')
  for (let i = 0; i < 12; i++) { await pass(1); reader.write(lead, 'tool', `Bash: step ${i}`) }
  reader.write(lead, 'agent', 'And the rest too.', { state: 'idle' })
  await pass(30)
  expect(fails).toBeLessThan(0)
  const last = asked.at(-1)!
  expect([last.split('The first half is done.').length - 1, last.split('And the rest too.').length - 1]).toEqual([1, 1])
})
