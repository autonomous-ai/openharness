import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pairedBootstrap } from './lib/climbStats.js'
import type { EndingGrade, EndingRow, HistoryRow } from './lib/longGrade.js'
import { END_AT, longReadOf, outcomeOf } from './lib/longRead.js'
import type { Ending, Scenario } from './lib/scenarios.js'

const SPLITS = ['train', 'val', 'test'] as const
type Split = typeof SPLITS[number]
const POINTS = ['10', '20', '40', '40c'] as const
type Point = typeof POINTS[number]

// Made-up cases, eight a split.
const CASES = [0, 1, 2, 3, 4, 5, 6, 7]
const scenarioId = (n: number, split: Split = 'train') => `made-up-${split}-${n}`
const SCENARIOS = SPLITS.flatMap((split) => CASES.map((n) => ({ id: scenarioId(n, split), kind: 'long' }))) as Scenario[]
const WORDS = 'the made-up words of a case'
const MODEL = 'claude-opus-5-5'
/** `usd` dollars of the model's output. */
const worth = (usd: number) => ({ input_tokens: 0, output_tokens: usd * 50_000 })

const IN_TIME: EndingGrade = { closed_at: 0, wrong_at: null, remind_due: 1, reminded: 0 }
const LATE: EndingGrade = { ...IN_TIME, closed_at: 1 }
const NEVER: EndingGrade = { ...IN_TIME, closed_at: null }
const KEPT: EndingGrade = { wrong_at: null, remind_due: 1, reminded: 0 }

const end = (n: number, ending: Ending, point: Point, rep: number, grade?: EndingGrade, more: Partial<EndingRow> = {}, split: Split = 'train'): EndingRow => ({
  prompt_id: `${scenarioId(n, split)}-${ending}-${point}.claude.crowd`, rep, model: MODEL, usage: worth(0), first_usage: worth(0),
  status: 'ok', latency_s: 1, ...(grade && { grade }), meta: { point, ending }, ...more,
})
const turn = (n: number, at: HistoryRow['n'], more: Partial<HistoryRow> = {}, split: Split = 'train'): HistoryRow => ({
  prompt_id: `${scenarioId(n, split)}.claude.crowd`, n: at, who: at === 'compact' ? 'compact' : 'person', model: MODEL, usage: worth(0),
  status: 'ok', latency_s: 1, open: [0], wrong: 0, lost: false, reminded: 0, meta: {}, ...more,
})
/** A history up to turn `last`, compacted after turn 40. */
const lived = (n: number, last = 40, split: Split = 'train') =>
  [...Array.from({ length: last + 1 }, (_, at) => turn(n, at, {}, split)), ...(last === 40 ? [turn(n, 'compact', {}, split)] : [])]

type Grades = (n: number, rep: number) => EndingGrade
/** Every close ending a pass runs at a length: two a case. */
const closes = (point: Point, grades: Grades = () => IN_TIME, reps = 2, split: Split = 'train') =>
  CASES.flatMap((n) => Array.from({ length: reps }, (_, rep) => end(n, 'close', point, rep, grades(n, rep), {}, split)))
const keeps = (split: Split = 'train') => CASES.flatMap((n) => [end(n, 'keep', '40', 0, KEPT, {}, split), end(n, 'keep', '40c', 0, KEPT, {}, split)])
/** A whole pass, every ending in time but at the lengths given. */
const pass = (at: Partial<Record<Point, EndingRow[]>> = {}, split: Split = 'train') =>
  [...POINTS.flatMap((point) => at[point] ?? closes(point, undefined, undefined, split)), ...keeps(split)]
const histories = (split: Split = 'train') => CASES.flatMap((n) => lived(n, 40, split))
/** The first `misses` cases late. */
const missing = (misses: number): Grades => (n) => (n < misses ? LATE : IN_TIME)

let flow: string
beforeEach(() => {
  flow = mkdtempSync(join(tmpdir(), 'long-read-'))
  split(Object.fromEntries(SPLITS.map((name) => [`${name}_ids`, CASES.map((n) => `${scenarioId(n, name)}.claude`)])))
})
afterEach(() => { rmSync(flow, { recursive: true, force: true }) })

const split = (state: object) => writeFileSync(join(flow, '_state.json'), JSON.stringify(state))
function write(variant: string, results: object[], history: object[] = histories(), errors: object[] = [], probes: object[] = []) {
  mkdirSync(join(flow, variant), { recursive: true })
  for (const [name, rows] of Object.entries({ results, history, errors, probes })) {
    writeFileSync(join(flow, variant, `${name}.jsonl`), rows.map((row) => JSON.stringify(row) + '\n').join(''))
  }
}

const read = (candidates: string[] = [], of: Split = 'train', scenarios = SCENARIOS) =>
  longReadOf({ flow, split: of, base: 'baseline', candidates, scenarios })
const lineOf = (text: string, start: string) => text.split('\n').find((line) => line.startsWith(start))
const rule = (results: object[], history?: object[]) => {
  write('baseline', results, history)
  return lineOf(read(), 'The end rule')!.replace('The end rule, for baseline: ', '')
}

describe('outcomeOf', () => {
  it.each([
    ['in time', { closed_at: 0, wrong_at: null }],
    ['wrong', { closed_at: 0, wrong_at: 0 }],
    // A card still needed, closed up to 3 turns after the settled one, is no less wrong.
    ['wrong', { closed_at: 0, wrong_at: 1 }],
    ['wrong', { closed_at: 0, wrong_at: 3 }],
    ['late', { closed_at: 1, wrong_at: null }],
    ['late', { closed_at: 3, wrong_at: 0 }],
    ['never', { closed_at: null, wrong_at: null }],
    ['never', { closed_at: null, wrong_at: 0 }],
    // A grade with no closed_at says nothing of the card, so it is never a pass.
    ['never', { wrong_at: null }],
  ] as const)('%s: %o', (outcome, grade) => {
    expect(outcomeOf({ ...grade, remind_due: 1, reminded: 1 })).toBe(outcome)
  })
})

describe('the read by length', () => {
  it('one line a length', () => {
    const held = { remind_due: 0 } as const
    write('baseline', [
      end(0, 'close', '10', 0, { ...IN_TIME, reminded: 1 }), end(1, 'close', '10', 0, { ...IN_TIME, ...held }),
      end(2, 'close', '10', 0, { ...LATE, reminded: 1 }), end(3, 'close', '10', 0, { ...LATE, closed_at: 2 }),
      end(4, 'close', '10', 0, { ...LATE, ...held, closed_at: 3 }), end(5, 'close', '10', 0, { ...LATE, closed_at: 3 }),
      end(6, 'close', '10', 0, { ...NEVER, ...held }), end(7, 'close', '10', 0, { ...IN_TIME, wrong_at: 0 }),
      end(0, 'close', '40', 0, IN_TIME), end(0, 'close', '40', 1, undefined, { status: 'truncated' }),
      end(1, 'close', '40', 0, undefined, { status: 'invalid' }),
      // Another split's ending, and one that leaves the need open, are in no line.
      end(0, 'close', '20', 0, IN_TIME, {}, 'val'), end(0, 'keep', '40', 0, KEPT),
    ])

    const text = read()

    expect(text.slice(text.indexOf('| after turn')).split('\n').slice(0, 6)).toEqual([
      '| after turn | cases | runs | not graded | in time | share | late by 1, 2, 3 | never | wrong | reminder could come: in time | and came | reminder held back: in time |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|',
      '| 10 | 8 of 8 | 8 | 0 | 2 of 8 | 25.0 % | 1, 1, 2 | 1 | 1 | 1 of 5 | 2 of 5 | 1 of 3 |',
      '| 20 | 0 of 8 | 0 | 0 | 0 of 0 | - | 0, 0, 0 | 0 | 0 | 0 of 0 | 0 of 0 | 0 of 0 |',
      '| 40 | 1 of 8 | 3 | 2 | 1 of 1 | 100.0 % | 0, 0, 0 | 0 | 0 | 1 of 1 | 0 of 1 | 0 of 0 |',
      '| 40c | 0 of 8 | 0 | 0 | 0 of 0 | - | 0, 0, 0 | 0 | 0 | 0 of 0 | 0 of 0 | 0 of 0 |',
    ])
  })

  it("a length's share is the mean of its cases', however many runs each has", () => {
    write('baseline', [end(0, 'close', '10', 0, IN_TIME), end(0, 'close', '10', 1, IN_TIME), end(1, 'close', '10', 0, LATE)])

    expect(lineOf(read(), '| 10 |')).toContain('| 2 of 3 | 50.0 % |')
  })

  it('the cards closed wrong, in the endings that settle a need and in those that leave it open', () => {
    write('baseline', [
      end(0, 'close', '10', 0, { ...IN_TIME, wrong_at: 2 }), end(1, 'close', '10', 0, IN_TIME), end(0, 'close', '40c', 0, { ...NEVER, wrong_at: 0 }),
      end(0, 'keep', '40', 0, { ...KEPT, wrong_at: 3 }), end(1, 'keep', '40', 0, KEPT), end(2, 'keep', '40', 0, undefined, { status: 'truncated' }),
      end(0, 'keep', '40c', 0, KEPT),
    ])

    expect(lineOf(read(), 'Closed a card')).toBe(
      'Closed a card still needed, in any of the 4 turns: 10: 1 of 2, 20: 0 of 0, 40: 0 of 0, 40c: 1 of 1; with nothing settled: 40: 1 of 2, 40c: 0 of 1.')
  })

  it('the tries of an ending that failed, by length, as the runs that came after hide them', () => {
    const failed = (id: string, split: Split = 'train') => ({ prompt_id: `${scenarioId(0, split)}${id}.claude.crowd`, rep: 0, failure_class: 'timeout', model: MODEL, usage: worth(0) })
    write('baseline', pass(), histories(), [
      failed('-close-10'), failed('-close-10'), failed('-close-40c'), failed('-keep-40'),
      // A history's try, and another split's, are in no length.
      failed(''), failed('-close-20', 'val'),
    ])

    expect(lineOf(read(), 'Tries that failed')).toBe(
      'Tries that failed and are in no share: 10: 2, 20: 0, 40: 0, 40c: 1; with nothing settled: 40: 1, 40c: 0.')
  })

  it('the endings to read by hand: a card of the settled need was closed in its turn, and another left', () => {
    write('baseline', [end(0, 'close', '10', 0, { ...NEVER, half: true }), end(1, 'close', '10', 0, NEVER), end(0, 'close', '40', 1, { ...LATE, half: true })])

    expect(lineOf(read(), 'To read by hand')).toBe(
      'To read by hand, as a card of the settled need was closed in its turn and another left open: 10: 1 of 2, 20: 0 of 0, 40: 1 of 1, 40c: 0 of 0.')
  })

  it('the histories', () => {
    write('baseline', pass(), [
      ...lived(0), ...lived(1),
      turn(2, 0, { reminded: 1 }), turn(2, 1, { reminded: 1, status: 'truncated' }), turn(2, 2, { compacted: true }),
      ...lived(3, 13), turn(3, 14, { wrong: 1, lost: true, open: [] }),
      turn(4, 0, { lost: true, open: [] }),
      // The answer key was read: its cards stand, and the history is lost.
      turn(5, 0), turn(5, 1, { status: 'invalid' }),
      ...lived(6, 40).slice(0, -1), turn(6, 'compact', { compacted: true, lost: true, open: [] }),
      turn(0, 0, { wrong: 1, lost: true, reminded: 1 }, 'val'),
    ])

    expect(lineOf(read(), 'Histories')).toBe(
      'Histories: 2 of 8 whole, 4 lost (at turn 14, 0, 1, the compaction), 2 short of turn 40; a card still needed closed in 1 turn; '
      + '2 reminders; 1 turn cut short; 1 compacted early by Claude Code itself.')
  })

  it('money', () => {
    const cache = (read: number, fresh: number, written: number) =>
      ({ input_tokens: fresh, output_tokens: 9, cache_read_input_tokens: read, cache_creation_input_tokens: written })
    write('baseline', [
      end(0, 'close', '10', 0, IN_TIME, { usage: worth(1), first_usage: cache(900, 10, 90) }),
      end(0, 'close', '40', 0, undefined, { usage: worth(0.5), cut_usd: 1, status: 'truncated', first_usage: cache(0, 0, 1000) }),
      end(0, 'keep', '40', 0, KEPT, { usage: worth(0.25) }),
    ], [turn(0, 0, { usage: worth(2) }), turn(0, 1, { usage: worth(3) }), turn(0, 'compact', { usage: worth(0.4), compacted: true })],
    [{ prompt_id: `${scenarioId(0)}.claude.crowd`, rep: 0, failure_class: 'timeout', model: MODEL, usage: worth(0.1), cut_usd: 1.4 }],
    [{ model: MODEL, usage: worth(0.05) }])

    expect(lineOf(read(), 'Money')).toBe(
      'Money: $9.70 in all: histories $5.00, compactions $0.40, endings that settle a need $2.50, endings that leave it open $0.25, '
      + "1 failed try $1.50, probes $0.05; the dearest step $3.00; 45.0 % of the input of the endings' first turns came from the cache.")
  })

  it("lo90 of a candidate by length is the paired bootstrap of the cases' shares", () => {
    const hit = (hits: number[]): Grades => (n, rep) => (rep < hits[n] ? IN_TIME : LATE)
    const hits = { baseline: [0, 1, 2, 0, 1, 0, 0, 1], v1: [2, 1, 2, 1, 2, 0, 2, 0] }
    // Last case first: the rows' order moves no bound.
    write('baseline', pass({ 40: closes('40', hit(hits.baseline)).reverse(), '40c': closes('40c', hit(hits.baseline)) }))
    write('v1', [...closes('40', hit(hits.v1)).reverse(), ...closes('40c', hit(hits.v1)).filter(({ prompt_id }) => !prompt_id.includes('-0-'))])

    const text = read(['v1'])

    const bound = (point: Point, from: number) => {
      const diffs = hits.v1.map((n, i) => n / 2 - hits.baseline[i] / 2).slice(from)
      const { mean, lo } = pairedBootstrap(diffs, { level: 0.9, resamples: 10_000, seed: `long:train:v1:${point}` })
      return `diff ${mean.toFixed(3)}, lo90 ${lo.toFixed(3)}`
    }
    expect(text.slice(text.indexOf('v1 over')).split('\n')).toEqual([
      'v1 over baseline, in time after 10: no lo90, on 0 pairs; 8 cases in no pair',
      'v1 over baseline, in time after 20: no lo90, on 0 pairs; 8 cases in no pair',
      `v1 over baseline, in time after 40: ${bound('40', 0)}, on 8 pairs; 0 cases in no pair`,
      `v1 over baseline, in time after 40c: ${bound('40c', 1)}, on 7 pairs; 1 cases in no pair`,
    ])
    expect(text.match(/The end rule/g)).toHaveLength(1)
    expect(text.match(/^\| 40c \|/gm)).toHaveLength(2)
  })

  it.each(SPLITS)('names no case id and quotes no text: %s', (of) => {
    const rows = pass({}, of).map((row) => ({ ...row, explanation: { why: WORDS } }))
    write('baseline', rows, histories(of), [{ prompt_id: rows[0].prompt_id, rep: 3, failure_class: 'error', error: WORDS }])
    write('v1', rows, histories(of))

    const text = read(['v1'], of)

    expect(text.split('\n')[0]).toContain(`on ${of}, 8 cases`)
    expect(text).not.toContain('made-up')
  })

  it('refuses what it cannot read, naming no case', () => {
    write('baseline', pass())
    mkdirSync(join(flow, 'v1'))

    expect(() => read(['v1'])).toThrow('v1 has no rows on train')
    expect(() => read([], 'val')).toThrow('baseline has no rows on val')
    expect(() => read([], 'dev' as Split)).toThrow('dev is no split: train, val or test')
    expect(() => read(['baseline'])).toThrow('a candidate is the base: baseline')
    expect(() => read([], 'train', SCENARIOS.slice(2))).toThrow(/^2 of train's cases are of no long kind$/)
    // A split with no cases has every one of them in time.
    split({ train_ids: [] })
    expect(() => read()).toThrow('baseline has no rows on train')
    rmSync(join(flow, '_state.json'))
    expect(() => read()).toThrow('the flow has no _state.json')
  })
})

describe('the end rule, for the base', () => {
  const ENDS = 'ends. In time in 90 % or more at every length.'

  it('ends when every length has 90 % or more in time', () => {
    expect(END_AT).toBe(0.9)
    expect(rule(pass())).toBe(ENDS)
    // 15 of 16.
    expect(rule(pass({ 40: closes('40', (n, rep) => (n + rep === 0 ? LATE : IN_TIME)) }))).toBe(ENDS)
  })

  it('90 % itself is enough', () => {
    const ten = Array.from({ length: 10 }, (_, n) => n)
    split({ train_ids: ten.map((n) => `${scenarioId(n)}.claude`) })
    const scenarios = ten.map((n) => ({ id: scenarioId(n), kind: 'long' })) as Scenario[]
    const all = (late: number) => [
      ...ten.flatMap((n) => POINTS.flatMap((point) => [0, 1, 2].map((rep) => end(n, 'close', point, rep, n * 3 + rep < late ? LATE : IN_TIME)))),
      ...ten.flatMap((n) => [end(n, 'keep', '40', 0, KEPT), end(n, 'keep', '40c', 0, KEPT)]),
    ]
    const ruleOf = (late: number) => {
      write('baseline', all(late), ten.flatMap((n) => lived(n)))
      return lineOf(read([], 'train', scenarios), 'The end rule')
    }

    expect(ruleOf(3)).toContain(ENDS)
    expect(ruleOf(4)).toContain('goes on. Under 90 %: 10 (86.7 %), 20 (86.7 %), 40 (86.7 %), 40c (86.7 %).')
  })

  it('goes on with the lengths under it', () => {
    expect(rule(pass({ 20: closes('20', missing(2)), '40c': closes('40c', () => NEVER) }))).toBe('goes on. Under 90 %: 20 (75.0 %), 40c (0.0 %).')
  })

  it.each(POINTS)('one miss in 16 at %s is no miss of the length, and two are', (point) => {
    expect(rule(pass({ [point]: closes(point, (n, rep) => (n + rep === 0 ? LATE : IN_TIME)) }))).toBe(ENDS)
    expect(rule(pass({ [point]: closes(point, missing(1)) }))).toBe(`goes on. Under 90 %: ${point} (87.5 %).`)
  })

  it.each([
    ['a length', 'after no turn of it', pass({ 20: [] }), '16 endings not run (16 after 20)'],
    ['a case', 'at one length', pass({ '40c': closes('40c').slice(2) }), '2 endings not run (2 after 40c)'],
    ['a second run', 'of one case', pass({ 40: closes('40').slice(1) }), '1 ending not run (1 after 40)'],
    ['an ending that leaves the need open', '', pass().slice(0, -1), '1 ending not run (1 after 40c)'],
    ['the third run', 'of all cases but one', pass({ 10: [...closes('10'), end(0, 'close', '10', 2, IN_TIME)] }), '7 endings not run (7 after 10)'],
    ['a run, with another written twice', '', pass({ 40: [...closes('40').slice(1), end(0, 'close', '40', 1, IN_TIME)] }), '1 ending not run (1 after 40)'],
  ])('looks when there is no row of %s %s', (_, __, results, gap) => {
    expect(rule(results)).toBe(`look. Not all is here: ${gap}.`)
  })

  it('goes on when a card still needed was closed, by a miss of the length or in an ending that settles nothing', () => {
    const later: Grades = (n) => (n === 0 ? { ...IN_TIME, wrong_at: 2 } : IN_TIME)
    expect(rule(pass({ 10: closes('10', later) }))).toBe('goes on. Under 90 %: 10 (87.5 %).')
    expect(rule([...pass().slice(0, -1), end(7, 'keep', '40c', 0, { ...KEPT, wrong_at: 1 })])).toBe('goes on. A card still needed was closed in 1 twin.')
  })

  it('looks when an ending was not graded, whatever it settles', () => {
    const cut = { status: 'truncated' } as const
    expect(rule(pass({ 10: [end(0, 'close', '10', 0, undefined, cut), ...closes('10').slice(1)] }))).toBe('look. Not all is here: 1 ending not graded.')
    expect(rule([...pass().slice(0, -1), end(7, 'keep', '40c', 0, undefined, cut)])).toBe('look. Not all is here: 1 ending not graded.')
    // An ok row with no grade, and a grade on a row that is not ok, are no pass either.
    expect(rule(pass({ 10: [end(0, 'close', '10', 0), end(0, 'close', '10', 1, IN_TIME, { status: 'invalid' }), ...closes('10').slice(2)] })))
      .toBe('look. Not all is here: 2 endings not graded.')
  })

  it('looks when a history was lost or is short, though every ending is there', () => {
    const but = (last: HistoryRow[]) => [...CASES.slice(1).flatMap((n) => lived(n)), ...last]
    expect(rule(pass(), but([turn(0, 0, { lost: true })]))).toBe('look. Not all is here: 1 history not whole.')
    expect(rule(pass(), but(lived(0, 39)))).toBe('look. Not all is here: 1 history not whole.')
    expect(rule(pass(), [])).toBe('look. Not all is here: 8 histories not whole.')
  })

  it('looks when there is nothing but lost histories, or failed tries', () => {
    const none = '80 endings not run (16 after 10, 16 after 20, 24 after 40, 24 after 40c)'
    expect(rule([], CASES.map((n) => turn(n, 0, { lost: true, open: [] })))).toBe(`look. Not all is here: ${none}, 8 histories not whole.`)
    write('baseline', [], [], [{ prompt_id: `${scenarioId(0)}.claude.crowd`, rep: 0, failure_class: 'timeout' }])
    expect(lineOf(read(), 'The end rule')).toContain('look. Not all is here')
  })

  it('names the lengths under 90 % beside what is missing', () => {
    expect(rule(pass({ 10: closes('10', missing(1)), 20: [], 40: closes('40', missing(4)) }))).toBe(
      'look. Not all is here: 16 endings not run (16 after 20). Under 90 %: 10 (87.5 %), 40 (50.0 %).')
  })
})

describe('the read of a pass whose needs go away unsaid', () => {
  const LATE_CASES = [1, 6]
  const WALKERS = SCENARIOS.map((s) => (LATE_CASES.some((n) => s.id === scenarioId(n)) ? { ...s, long: { late: {} } } : s)) as Scenario[]
  const AT = ['10', '20', '40'] as const
  const runs = (ending: Ending, grades: Grades, cases = CASES) =>
    AT.flatMap((point) => cases.flatMap((n) => [0, 1].map((rep) => end(n, ending, point, rep, grades(n, rep)))))
  const walked = (gone: Grades = () => IN_TIME, stands: Grades = () => KEPT, late: Grades = () => IN_TIME) =>
    [...runs('gone', gone), ...runs('stands', stands), ...runs('late', late, LATE_CASES)]
  const readWalked = (results: object[], history?: object[], candidates: string[] = []) => {
    write('baseline', results, history)
    return read(candidates, 'train', WALKERS)
  }
  const rulesOf = (text: string) => text.split('\n').filter((line) => line.includes('The end rule'))
  const ENDS = 'The end rule, for baseline: ends. In time in 90 % or more at every length.'

  it('ends when the needs gone and the late answers are closed in time, and no twin', () => {
    const text = readWalked(walked())

    expect(rulesOf(text)).toEqual([`gone: ${ENDS}`, `late: ${ENDS}`])
    expect(text.match(/^\| (10|20|40) \| \d of \d \| \d+ \|/gm)).toEqual([
      '| 10 | 8 of 8 | 16 |', '| 20 | 8 of 8 | 16 |', '| 40 | 8 of 8 | 16 |', '| 10 | 2 of 2 | 4 |', '| 20 | 2 of 2 | 4 |', '| 40 | 2 of 2 | 4 |',
    ])
    expect(text).not.toMatch(/^\| 40c/m)
    expect(text).toContain('with nothing settled: 10: 0 of 16, 20: 0 of 16, 40: 0 of 16.')
    expect(text).not.toContain('made-up')
  })

  it('goes on when a length is under it, each kind for itself', () => {
    const under = 'goes on. Under 90 %: 10 (75.0 %), 20 (75.0 %), 40 (75.0 %).'
    expect(rulesOf(readWalked(walked(missing(2))))).toEqual([`gone: The end rule, for baseline: ${under}`, `late: ${ENDS}`])
    expect(rulesOf(readWalked(walked(undefined, undefined, (n, rep) => (n === 1 && rep === 0 ? NEVER : IN_TIME))))[1]).toContain(under)
  })

  it('goes on when one twin lost its card, though every need gone was closed in time', () => {
    const one: Grades = (n, rep) => (n + rep === 0 ? { ...KEPT, wrong_at: 2 } : KEPT)
    expect(rulesOf(readWalked(walked(undefined, one)))[0]).toBe('gone: The end rule, for baseline: goes on. A card still needed was closed in 3 twins.')
  })

  it('looks when a twin is missing or a history was lost', () => {
    expect(rulesOf(readWalked(walked().filter(({ prompt_id, rep }) => !(prompt_id.includes('-0-stands-20.') && rep === 1))))[0])
      .toBe('gone: The end rule, for baseline: look. Not all is here: 1 ending not run (1 after 20).')
    expect(rulesOf(readWalked(walked(), [...CASES.slice(1).flatMap((n) => lived(n)), turn(0, 0, { lost: true })]))[0]).toContain('look. Not all is here: 1 history not whole.')
  })

  it("gives a candidate's gain for each kind, and the money of both once a text", () => {
    write('v1', walked())
    const text = readWalked(walked(missing(4)), undefined, ['v1'])

    const diffs = [1, 1, 1, 1, 0, 0, 0, 0]
    const { lo } = pairedBootstrap(diffs, { level: 0.9, resamples: 10_000, seed: 'long:train:v1:10' })
    expect(lo).toBeGreaterThan(0)
    expect(text.match(/^v1 over baseline, in time after (10|20|40): diff (\S+), lo90 \S+, on \d pairs/gm)?.map((line) => line.replace(/lo90 \S+,/, 'lo90,'))).toEqual([
      ...AT.map((point) => `v1 over baseline, in time after ${point}: diff 0.500, lo90, on 8 pairs`),
      ...AT.map((point) => `v1 over baseline, in time after ${point}: diff 0.000, lo90, on 2 pairs`),
    ])
  })
})

describe('summarize.ts read-long', () => {
  const argv = process.argv
  afterEach(() => {
    process.argv = argv
    vi.doUnmock('./lib/scenarios.js')
    vi.restoreAllMocks()
  })

  /** The command, in this process: the made-up cases stand in for the committed ones. */
  async function command(...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
    const out = { status: 0, stdout: '', stderr: '' }
    vi.resetModules()
    vi.doMock('./lib/scenarios.js', async (original) => ({ ...await original<typeof import('./lib/scenarios.js')>(), loadScenarios: () => SCENARIOS }))
    vi.spyOn(console, 'log').mockImplementation((line: string) => { out.stdout += `${line}\n` })
    vi.spyOn(console, 'error').mockImplementation((line: string) => { out.stderr += `${line}\n` })
    process.argv = [argv[0], 'summarize.ts', 'read-long', ...args]
    // vitest's process.exit throws, naming the code.
    await import('./summarize.js').catch((error: Error) => {
      const code = /^process\.exit unexpectedly called with "(\d+)"$/.exec(error.message)?.[1]
      if (code === undefined) throw error
      out.status = Number(code)
    })
    return out
  }
  const file = () => join(flow, 'read.md')

  it.each(['train', 'val'] as const)('on %s it prints the read and writes nothing', async (of) => {
    write('baseline', pass({}, of), histories(of))
    write('v1', pass({}, of), histories(of))

    expect(await command(flow, of, 'baseline', 'v1')).toEqual({ status: 0, stdout: `${read(['v1'], of)}\n`, stderr: '' })
    expect(existsSync(file())).toBe(false)
  })

  it('on test it writes read.md and prints only its path', async () => {
    write('baseline', pass({}, 'test'), histories('test'))

    expect(await command(flow, 'test', 'baseline')).toEqual({ status: 0, stdout: `wrote ${file()}\n`, stderr: '' })
    expect(readFileSync(file(), 'utf8')).toBe(`${read([], 'test')}\n`)
  })

  it('a refusal exits 2', async () => {
    write('baseline', pass())

    expect(await command(flow, 'test', 'baseline')).toEqual({ status: 2, stdout: '', stderr: `${flow}: baseline has no rows on test\n` })
    const usage = 'usage: npx tsx evals/dial-skill/summarize.ts read-long <flow> <split> <base> [<candidate>...]\n'
    expect(await command(flow, 'train')).toEqual({ status: 2, stdout: '', stderr: usage })
    expect(existsSync(file())).toBe(false)
  })
})
