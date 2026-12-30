/** What an agent writes while it works on is told once, and what it asks is looked at once it stops: whatever comes in between. And what waits for
 *  the person is not taken back as another text of the looks reads it anew. And what stands on its page is held against what comes after it.
 *  Made-up words. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import type { Answer, Run } from './look.js'
import { openNotes, type Notes } from './notes.js'
import { stamp, writeSection } from './page.js'
import type { Session } from './session.js'
import { FakeReader, folder } from './testing/fakes.js'
import { openThink, type Think } from './think.js'

const MINUTE = 60_000
const no: Answer = { asks: '', if_silent: '', need: 'choice', forbidden_by: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] }
let dir: string, reader: FakeReader, decisions: Decisions, notes: Notes, think: Think, lead: ChiefAgent
/** What Think was told, and what each look read. */
let asked: string[], looked: string[]
let answers: (text: string) => Promise<string>
/** By which text they look, and what the look of that number makes of what it reads: nothing, where it gives no answer. */
let by: string, looks: (text: string, n: number) => Answer | undefined
/** What its session's tools did in the turn it is in, and what is made of a line of its page. */
let tools: NonNullable<Run['tools']>, ends: (text: string) => boolean
const start = (): void => {
  const session: Session = { ask: async (text) => { asked.push(text); tools = []; const said = await answers(text); return { text: said, tokens: 1, run: { out: said, ms: 1, tools } } }, close: async () => {} }, none = async () => ({ text: '', ms: 1 })
  think = openThink({
    folder: dir, reader, decisions, notes, session, log: () => {}, timed: true,
    ask: { by, look: async (text, { onAnswer, only = [1, 2, 3] }) => {
      looked.push(text)
      const all = only.map((n) => [n, looks(text, n)] as const)
      for (const [n, answer] of all) if (answer) onAnswer?.(answer, n)
      return { answers: all.flatMap(([, answer]) => answer ?? []), failed: all.flatMap(([, answer]) => (answer ? [] : ['model' as const])), runs: [] }
    }, check: none, still: none, say: none, about: none, comes: none, unlike: none, passing: none, borne: async () => 6,
    nears: async (text) => ({ text: JSON.stringify({ message: 1, over: ends(text) }), ms: 1 }), ends: async (text) => ({ text: JSON.stringify({ over: ends(text) }), ms: 1 }), idea: async () => ({ text: '', ms: 1 }) },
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
  by = 'the old text'
  looks = () => no
  tools = []
  ends = () => false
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

const yes: Answer = { ...no, asks: 'whether to print', bring: true, why: 'it is theirs', question: 'Print the sign for the door?', options: ['Yes, print it', 'No, leave it'], pick: 0, pick_why: 'the door is stuck', kind: 'other', spoken: 'The sign for the door is drawn. Print it?', facts: [] }
/** Chief starts again with another text of the looks, by which none of three would bring it. */
const readAnew = async (answer: typeof looks = () => no): Promise<void> => { await think.close(); by = 'the new text'; looks = answer; looked = []; start(); await pass(2) }
const isOpen = (): boolean => decisions.open().length === 1
/** It asked, and that waits for them. */
const asks = async (): Promise<string> => {
  looks = () => yes
  reader.write(lead, 'person', 'Draw a sign for the door.', { state: 'working' })
  await pass(1); reader.write(lead, 'agent', 'The sign is drawn. Shall I print it?', { state: 'idle' }); await pass(2)
  expect(decisions.open()).toMatchObject([{ question: 'Print the sign for the door?', brought: 'the old text' }])
  return decisions.open()[0]!.id
}
it('T1 what none of three would bring is taken back, as it was the old text that brought it', async () => { await asks(); await readAnew(); expect([looked.length > 0, isOpen()]).toEqual([true, false]) })
it('T2 not what a second look brought half an hour later, as the first had said no to it too', async () => {
  looks = (text) => (text.includes('left alone') ? { ...yes, need: 'stands' } : no)
  reader.write(lead, 'person', 'Draw a sign for the door.', { state: 'working' })
  await pass(1); reader.write(lead, 'agent', 'The sign is drawn. It is printed once the paper is here.', { state: 'idle' })
  await pass(5); expect(isOpen()).toBe(false); await pass(40); expect(isOpen()).toBe(true)
  await readAnew(); expect(isOpen()).toBe(true)
})
it('T3 not what they put off themselves, also once its time has come', async () => {
  const id = await asks()
  decisions.close(id, 'later', { until: new Date(Date.now() + 60 * MINUTE).toISOString() }); await pass(61)
  expect(decisions.get(id)!.how).toBeUndefined(); await readAnew(); expect(isOpen()).toBe(true)
})
it('T4 not while they hear it, and not where it stands on the agent\'s screen', async () => {
  const id = await asks(); decisions.put(id); await readAnew(); expect(isOpen()).toBe(true)
  reader.change(lead, { state: 'asking', question: { id: 'q', text: 'Print it?', options: ['Yes', 'No'] } })
  await pass(20); await readAnew(); expect(isOpen()).toBe(true)
})
it('T5 not where the message that asked cannot be read any more: its agent began anew', async () => {
  await asks()
  await think.close(); reader.said.set(lead.id, []); reader.change(lead, { last: 0, answered: 0, person: 0 }); await readAnew(); expect(isOpen()).toBe(true)
})
it('T6 nor for two that say no while the third gives no answer', async () => {
  await asks(); let is: Answer | undefined
  await readAnew((_, n) => (n === 3 ? is : no)); expect(isOpen()).toBe(true)
  is = yes; await pass(10); expect(isOpen()).toBe(true)
})
it('T7 one from before that was written down is read anew, in whatever tone it was brought', async () => {
  const id = await asks(), { brought: _, ...old } = decisions.get(id)!
  decisions.close(id, 'moved_on'); decisions.add({ ...old, tone: 'concerned' } as never); expect(decisions.open()[0]!.brought).toBeUndefined()
  await readAnew(); expect(isOpen()).toBe(false)
})
it('T8 one from before that a second look had brought comes again by the next one, where that still would bring it', async () => {
  looks = (text) => (text.includes('left alone') ? { ...yes, need: 'stands' } : no)
  reader.write(lead, 'person', 'Draw a sign for the door.', { state: 'working' })
  await pass(1); reader.write(lead, 'agent', 'The sign is drawn. It is printed once the paper is here.', { state: 'idle' })
  await pass(45); expect(decisions.better(decisions.open()[0]!.id, { brought: undefined })!.brought).toBeUndefined()
  await readAnew(); expect(isOpen()).toBe(false)
  looks = (text) => (text.includes('left alone') ? { ...yes, need: 'stands' } : no); await pass(10)
  expect(decisions.open()).toMatchObject([{ question: 'Print the sign for the door?', brought: 'again' }])
})

describe('a line of its page that a later message ended', () => {
  const write = (...lines: string[]): void => {
    const page = writeSection(notes.page(), 'Shop', lines, Date.now())
    if (!page.ok) throw new Error(page.why)
    notes.writePage(page.page)
    tools.push({ name: 'mcp__chief__write_page', in: JSON.stringify({ project: 'Shop', lines }), out: 'Written.', ms: 1 })
  }
  const now = (): string => `(${stamp(Date.now())})`
  /** The sign is on its way and stands on the page; then it hangs, which Think is told, and it leaves the line as it is. */
  const hangs = async (): Promise<string> => {
    const line = `The sign over the door comes at three ${now()}`
    answers = async (text) => { if (text.includes('comes at three.')) write(line); return 'ok' }
    ends = (text) => /The line, on Shop:\nThe sign over the door comes at three/.test(text) && text.includes('The sign hangs over the door.')
    reader.write(lead, 'person', 'Order the sign.', { state: 'working' })
    reader.write(lead, 'agent', 'The sign over the door comes at three.', { state: 'idle' })
    await pass(2)
    expect(notes.page()).toContain(line)
    reader.write(lead, 'person', 'And hang it.', { state: 'working' })
    await pass(4)
    reader.write(lead, 'agent', 'The sign hangs over the door.', { state: 'idle' })
    return line
  }
  const over = (): string[] => asked.filter((one) => one.includes('OVER ON YOUR PAGE'))

  it('is told to it once, with that message and the project as it stands, though no agent has news', async () => {
    const line = await hangs()
    await pass(10)
    expect(told('| The sign hangs over the door.')).toBe(2)
    expect(over()).toHaveLength(1)
    expect(over()[0]).toContain(`Shop\n- ${line}\nOver: ${line}\nEnded by what was said to or by Lead:\n#4 · 29 Dec 14:07 · the agent:\n| The sign hangs over the door.`)
    expect(over()[0]).not.toContain('WHAT IS NEW')
    expect(over()[0]).toMatch(/\n\nNow your tools\.$/)
    const n = asked.length; await pass(30); expect(asked).toHaveLength(n)
  })
  it('and once more where it gave no answer to that', async () => {
    await hangs()
    const before = answers; let fails = 1
    answers = async (text) => { if (text.includes('OVER ON YOUR PAGE') && fails-- > 0) throw new Error('no answer'); return before(text) }
    await pass(20)
    expect(over()).toHaveLength(2)
  })
  it('is known over a restart too, by the agents of its project', async () => {
    const line = await hangs()
    await pass(1)
    await think.close(); asked = []; start()
    await pass(10)
    expect(over()).toHaveLength(1)
    expect(over()[0]).toContain(line)
  })
})
