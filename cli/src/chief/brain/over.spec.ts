/** A question that is over by the time it would open, or be said: they answered it at another agent, or its agent took it back, while the looks still thought
 *  (2026-12-31). Made-up words only. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChiefMessage, Decision } from '../types.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import type { Answer, Asking } from './look.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { clock } from './testing/kept.js'
import { openThink } from './think.js'

const START = new Date(2026, 11, 29, 14, 0).getTime(), MINUTE = 60_000
type Said = [minute: number, from: ChiefMessage['from'], text: string]
const paint: Answer = {
  asks: 'whether to buy paint', if_silent: '', need: 'choice', forbidden_by: '', bring: true, why: 'it costs money', question: 'Buy the white paint for the kitchen?', options: ['Yes, buy it', 'No, not yet'], pick: 0, pick_why: 'the walls are ready',
  kind: 'spend', spoken: 'The kitchen walls are ready. Buy the white paint?', facts: [],
}
const other: Answer = { ...paint, bring: false, why: 'a report' }
const NOTHING = '{"same": "", "settled": null, "why": "nothing"}'
let folder: string, think: ReturnType<typeof openThink> | undefined, decisions: Decisions
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-over-')) })
afterEach(async () => { await think?.close(); decisions.stop(); rmSync(folder, { recursive: true, force: true }) })

/** Walls asks for the paint at 0, and until its looks have landed it is [until]. */
async function asks(more: Record<string, Said[]>, { until = 1, check = () => NOTHING, still = () => '{"is": "open"}', hasCard = false }: { until?: number; /** What Stores asks has a card of its own, answered there. */ hasCard?: boolean; check?: (text: string) => string; still?: (text: string) => string } = {}) {
  const said: Record<string, Said[]> = { ...more, walls: [[-9, 'person', 'Get the kitchen ready'], [0, 'agent', 'The walls are ready. Shall I buy the white paint for the kitchen?'], ...more.walls ?? []] }
  const at = clock({
    machines: [], messages: new Map(Object.entries(said).map(([name, all]) => [name, all.map(([minute, from, text], i) => ({ n: i + 1, at: new Date(START + minute * MINUTE).toISOString(), from, text }))])),
    agents: Object.keys(said).map((name) => ({ id: name, machine: 'm', machineName: 'the Mac', name, engine: 'Codex', folder: `/work/${name}`, state: 'idle' as const, last: 0, answered: 0, person: 0, personAt: '', at: '' })),
  }, START - 60 * MINUTE)
  const book = new Book(folder, at.now), checked: string[] = [], weighed: string[] = []
  decisions = await openDecisions({ book, reader: at.reader, model: 'm', log: () => {}, now: at.now })
  const said_ = async (text = '') => ({ text, ms: 1 })
  const ask = {
    by: 'one',
    async look(text: string, options: { only?: number[]; onAnswer?: (answer: Answer, n: number) => void }) {
      const isIt = text.includes('=== walls') && text.includes('The message to judge is #2')
      if (isIt) at.go(START + until * MINUTE)
      const answers = (options.only ?? [1, 2, 3]).map(() => (isIt || (text.includes('=== walls') && !text.includes('#3')) ? paint : other))
      answers.forEach((one, i) => options.onAnswer?.(one, options.only?.[i] ?? i + 1))
      return { answers, failed: [], runs: [] }
    },
    check: (text: string) => { checked.push(text); return said_(check(text)) }, still: (text: string) => { weighed.push(text); return said_(still(text)) },
    say: () => said_(), comes: () => said_(), about: () => said_(), unlike: () => said_(), passing: () => said_(), borne: async () => 6, nears: () => said_(), ends: () => said_(), idea: () => said_(),
  } as unknown as Asking
  const session: Session = { ask: async () => ({ text: 'ok', tokens: 1 }), close: async () => {} }
  think = openThink({ folder, reader: at.reader, decisions, notes: await openNotes({ book, log: () => {} }), session, log: () => {}, now: at.now, timed: false, ask })
  at.go(START)
  if (hasCard) decisions.add({ agent: 'stores', message: 2, kind: 'spend', question: paint.question, options: paint.options, facts: [], spoken: paint.spoken, pick: 0, why: 'x', brought: 'one' })
  await think.turn()
  return { ...at, checked, weighed, to: (minute: number) => at.go(START + minute * MINUTE), rows: (): Decision[] => decisions.all() }
}
const settled = (agent: string, message: number): string => JSON.stringify({ same: '', settled: { agent, message }, why: 'they said so' })
/** Stores asked for the same, and heard "yes" there. */
const stores: Said[] = [[-20, 'person', 'Keep the cupboard full'], [-1, 'agent', 'The cupboard has no white paint for the kitchen. Shall I buy it?'], [0.5, 'person', 'yes, go ahead']]
const yes = (text: string): string => (text.includes('| yes, go ahead') ? settled('stores', 3) : NOTHING)

describe('what is over by the time it would open', () => {
  it('opens where nothing was said meanwhile, checked no second time', async () => {
    const it_ = await asks({})
    expect([it_.rows().map((d) => [d.agent, d.how]), it_.weighed.length, it_.checked.length]).toEqual([[['walls', undefined]], 0, 0])
  })
  // It was held back as settled, and its agent waited on with nobody told (2026-12-31).
  it('opens where they answered it at another agent while the looks thought: this one never got that', async () => {
    const row = (await asks({ stores }, { check: yes })).rows().find((d) => d.agent === 'walls')!
    expect([row.how, row.spoken]).toEqual([undefined, paint.spoken])
  })
  it('is asked in one breath, where that was the answer to a card of the other a moment ago', async () => {
    const row = (await asks({ stores }, { check: yes, hasCard: true })).rows().find((d) => d.agent === 'walls')!
    expect([row.how, row.spoken, row.options[row.yes!]]).toEqual([undefined, 'walls asks the same: buy it too?', 'Yes, buy it'])
  })
  it('does not, where its agent took it back meanwhile, and no model is asked where that is plain', async () => {
    const it_ = await asks({ walls: [[0.5, 'agent', 'Never mind, there are two tins in the cellar.']] })
    expect([it_.rows(), it_.weighed]).toEqual([[], []])
  })
  it('nor where only a model can tell', async () => {
    const it_ = await asks({ walls: [[0.5, 'agent', 'There are two tins in the cellar, so I start with those.']] }, { still: (text) => (text.includes('two tins') ? '{"is": "moot", "message": 3, "why": "it has paint"}' : '{"is": "open"}') })
    expect([it_.rows().length, it_.weighed.length]).toEqual([0, 1])
  })
  it.each([
    ['its agent goes on with something else', { walls: [[0.5, 'agent', 'Meanwhile I sweep the floor.']] as Said[] }],
    ['they said yes to something else there', { stores: [[-20, 'person', 'Keep the cupboard full'], [-1, 'agent', 'Shall I order more white paint brushes for the kitchen?'], [0.5, 'person', 'yes, go ahead']] as Said[] }],
    ['they spoke of the paint and settled nothing', { stores: [[-20, 'person', 'Keep the cupboard full'], [0.5, 'person', 'who bought the white paint for the kitchen last year?']] as Said[] }],
  ])('opens all the same where %s', async (_, more) => {
    expect((await asks(more)).rows().map((d) => [d.agent, d.how])).toEqual([['walls', undefined]])
  })
  it('opens where what is asked of it gives no answer', async () => {
    const broken = (): string => { throw new Error('out of reach') }
    expect((await asks({ stores, walls: [[0.5, 'agent', 'Meanwhile I sweep the floor.']] }, { check: broken, still: broken })).rows().filter((d) => d.agent === 'walls').map((d) => d.how)).toEqual([undefined])
  })
})

describe('what is over by the time it would be said', () => {
  const later: Said[] = [stores[0]!, stores[1]!, [5, 'person', 'yes, go ahead']]
  it('is still said, where they answered it at another agent since it opened', async () => {
    const it_ = await asks({ stores: later }, { check: yes }), row = it_.rows().find((d) => d.agent === 'walls')!
    expect(row.how).toBeUndefined()
    it_.to(6)
    expect([await think!.stillWaits(row.id, 5_000), decisions.get(row.id)!.how, decisions.get(row.id)!.spoken]).toEqual([true, undefined, paint.spoken])
  })
  it('is said where nothing was, and nothing is asked twice', async () => {
    const it_ = await asks({ stores: later }), row = it_.rows().find((d) => d.agent === 'walls')!
    it_.to(6)
    const before = it_.checked.length
    expect(await think!.stillWaits(row.id, 5_000)).toBe(true)
    expect(await think!.stillWaits(row.id, 5_000)).toBe(true)
    expect(it_.checked.length - before).toBe(1)
  })
})
