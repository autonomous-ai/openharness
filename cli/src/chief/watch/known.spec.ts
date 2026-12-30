import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDecisions, type Decisions, type NewDecision } from '../brain/decisions.js'
import { FakeReader, folder } from '../brain/testing/fakes.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, DecisionKind } from '../types.js'
import { known, type Known } from './known.js'

// The logs are the store's own, but where one is tampered with.
const MINUTE = 60_000
let clock: number, dir: string, reader: FakeReader, decisions: Decisions, book: Book, site: ChiefAgent, docs: ChiefAgent
const now = (): number => clock
const lines = (): Decision[] => readFileSync(join(dir, 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Decision)
const knows = (all = lines()): Known => known(all)
const share = (all?: Decision[]): string => { const { same, calls } = knows(all); return `${same} of ${calls}` }

beforeEach(async () => {
  clock = Date.parse('2026-12-01T09:00:00.000Z')
  dir = folder()
  reader = new FakeReader(now)
  site = reader.add('Site')
  docs = reader.add('Docs')
  book = new Book(dir, now)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
})
afterEach(() => decisions.stop())

let count = 0
/** One that Chief brings. A minute later they may answer it. */
const opens = (more: Partial<NewDecision> = {}): Decision => {
  clock += MINUTE
  const agent = more.agent === docs.id ? docs : site, question = more.question ?? `Open part ${++count}?`
  const d = decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, options: ['Yes', 'Not yet'], facts: [], spoken: question, pick: 0, why: 'All of it passes.', ...more, question })
  clock += MINUTE
  return d
}
const says = (d: Decision, call: number | null, words = 'as I say', ok = true): Decision => decisions.called(d.id, { call, words, sent: [{ agent: d.agent, ok }] })!

describe('how well Chief knows them', () => {
  it('counts the calls that its pick made too, by the pick that stood there when they answered', () => {
    says(opens(), 0)
    says(opens({ pick: 1 }), 0)
    // It picked again with their past calls beside it, before they answered.
    const better = opens()
    decisions.better(better.id, { pick: 1, why: 'You wait on a Friday.', beside: 16 })
    clock += MINUTE
    says(better, 1)
    expect(knows()).toMatchObject({ calls: 3, same: 2, last: { calls: 3, same: 2 }, own: 0, other: [{ question: expect.stringMatching(/^Open part/), pick: 'Not yet', call: 'Yes' }] })
  })

  describe('never counts a pick that was changed after the call', () => {
    /** The log with one line more: the decision as it stands, with another pick. */
    const changed = (d: Decision, pick: number, more: object = {}): Decision[] => {
      clock += MINUTE
      const { on: _, n: __, w: ___, ...rest } = lines().filter(({ id }) => id === d.id).at(-1)!
      return [...lines(), { ...rest, pick, on: 'bbbbbbbb', n: 1, w: new Date(clock).toISOString(), ...more }]
    }
    it.each([['into their call', 1, '0 of 1'], ['away from it', 0, '1 of 1']])('%s, by whatever line says so', (_, call, is) => {
      const d = opens()
      says(d, call)
      expect(share()).toBe(is)
      // This computer writes it again, another one does, and that line stands first in the file.
      const again = changed(d, 1)
      expect(share(again)).toBe(is)
      expect(share([again.at(-1)!, ...again.slice(0, -1)])).toBe(is)
      // One that says nothing of the answer: a computer that was off, and has not heard of it.
      const { call: _call, how: _how, words: _words, called: _called, sent: _sent, ...open } = again.at(-1)!
      expect(share([...again.slice(0, -1), open])).toBe(is)
    })
    it('in the very line that brings the answer', () => {
      const d = opens()
      says(d, 1)
      expect(share(lines().map((line) => (line.how === 'said' ? { ...line, pick: 1 } : line)))).toBe('0 of 1')
    })
    it('when it was typed, and Think says later which option it was', () => {
      const d = opens()
      decisions.close(d.id, 'typed', { words: 'hold it, the sale is on' })
      expect(knows()).toMatchObject({ calls: 0, own: 1 })
      clock += MINUTE
      decisions.close(d.id, 'typed', { call: 1 })
      expect(share(lines().map((line) => (line.call === 1 ? { ...line, pick: 1 } : line)))).toBe('0 of 1')
      expect(share()).toBe('0 of 1')
    })
    it('nor one that nobody can tell the time of: a log that begins with the answer', () => {
      says(opens(), 0)
      expect(share(lines().filter(({ how }) => how === 'said'))).toBe('0 of 0')
    })
  })

  it('counts nothing that was withdrawn, waits, or was put off, and one that came back once it is answered', () => {
    decisions.close(opens().id, 'moved_on')
    opens()
    const later = opens({ pick: 1 })
    decisions.close(later.id, 'later', { until: new Date(clock + 5 * MINUTE).toISOString() })
    expect(knows()).toMatchObject({ calls: 0, own: 0, other: [] })
    // Withdrawn after a call was on it that no agent took.
    const gone = opens()
    says(gone, 0, 'yes', false)
    decisions.close(gone.id, 'moved_on')
    expect(share()).toBe('0 of 0')
    clock += 10 * MINUTE
    decisions.thinks(true)
    says(later, 1)
    expect(share()).toBe('1 of 1')
  })

  it('counts an answer in words of their own as neither, and says how many there are', () => {
    says(opens(), null, 'make it round')
    decisions.close(opens().id, 'typed', { words: 'ask Kim first' })
    says(opens(), 0)
    expect(knows()).toMatchObject({ calls: 1, same: 1, own: 2 })
  })

  it("counts no answer to an idea of Chief's own: it always would do that", () => {
    says(opens(), 0)
    says(opens({ kind: 'idea', order: 'Make it faster.', yes: 0, no: 1 }), 0)
    decisions.called(opens({ kind: 'idea', order: 'Make it red.', yes: 0, no: 1 }).id, { call: 1, words: 'no' })
    expect(knows()).toMatchObject({ calls: 1, same: 1, own: 0 })
  })

  it('counts one answer once, however many agents it goes to and however often it is sent', () => {
    // It never reached its agent, and goes again an hour later.
    const lost = opens()
    says(lost, 0)
    clock += 60 * MINUTE
    const again = decisions.lost(lost.id, site.id)!
    clock += MINUTE
    says(again, 0)
    expect(share()).toBe('1 of 1')
    // Two asked the same. One of them was not told, and they are asked for it in the same breath.
    const both = opens({ question: 'Take the old page down?' })
    decisions.join(both.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Take the old page down?').n }, 'Both ask: take the old page down?')
    clock += MINUTE
    says(both, 1)
    const left = decisions.open().find(({ agent }) => agent === docs.id)!
    expect(left.question).toBe('Take the old page down?')
    clock += MINUTE
    says(left, 1)
    expect(share()).toBe('1 of 2')
    // The same question on another day is another call.
    clock += 24 * 60 * MINUTE
    says(opens({ question: 'Take the old page down?' }), 0)
    expect(share()).toBe('2 of 3')
  })

  it('keeps apart what was there before Chief, and forgets what was taken back of it', () => {
    says(opens(), 0)
    const past = { t: '2026-11-20T09:00:00.000Z', called: '2026-11-20T09:00:00.000Z', kind: 'design', agent: site.id, machine: 'm1', message: 0, question: 'Round or square?', options: ['Round', 'Square'], facts: [], spoken: '', why: '', by: 'm', how: 'typed', words: 'round', call: 0 } as const
    // One that it picked for afterwards, one that it did not, one that was no call of theirs after all.
    decisions.bringIn({ ...past, options: [...past.options], facts: [], id: 'p0000000001', pick: 0 })
    decisions.bringIn({ ...past, options: [...past.options], facts: [], id: 'p0000000002', pick: -1 })
    decisions.bringIn({ ...past, options: [...past.options], facts: [], id: 'p0000000003', pick: 1 })
    decisions.takeBack('p0000000003')
    const is = { calls: 1, same: 1, own: 0, kinds: [{ kind: 'ship' }], before: { calls: 1, same: 1, all: 2 } }
    expect(knows()).toMatchObject(is)
    // Nor with it when it was written as if it had been opened first: its pick is no older than their answer for that.
    const { call: _, how: __, called: ___, words: ____, ...open } = lines().find(({ id }) => id === 'p0000000001')!
    expect(knows([{ ...open, w: '2026-11-20T08:00:00.000Z' }, ...lines()])).toMatchObject(is)
  })

  it('has the last ten, the three kinds with most calls, and the newest five where it chose otherwise', () => {
    const kinds: DecisionKind[] = ['delete', 'ship', 'design', 'ship', 'design', 'ship', 'spend']
    // The older half it had right, the newer half not.
    const all = Array.from({ length: 28 }, (_, i) => { const d = opens({ kind: kinds[i % 7]!, question: `Number ${i}?` }); says(d, i < 14 ? 0 : 1); return d })
    const it = knows()
    expect(it).toMatchObject({ calls: 28, same: 14, last: { calls: 10, same: 0 }, kinds: [{ kind: 'ship', calls: 12, same: 6 }, { kind: 'design', calls: 8, same: 4 }, { kind: 'spend', calls: 4, same: 2 }] })
    expect(it.other.map(({ question, pick, call }) => [question, pick, call])).toEqual([27, 26, 25, 24, 23].map((n) => [`Number ${n}?`, 'Yes', 'Not yet']))
    expect(it.other[0]!.id).toBe(all[27]!.id)
    // The order of the lines says nothing: another computer's come when they come.
    expect(knows(lines().reverse())).toEqual(it)
  })

  it('knows nothing of an empty log', () => {
    expect(known([])).toEqual({ calls: 0, same: 0, last: { calls: 0, same: 0 }, kinds: [], other: [], own: 0, before: { calls: 0, same: 0, all: 0 } })
  })
})
