import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUDIT_RUBRIC_SHA } from './lib/audit.js'
import { type Agreement, LINE_GATE_AT, readOf, READ_REPS, verdictOf, weightedScore, WEIGHTS, type Side } from './lib/climbRead.js'
import type { Row } from './lib/climbRows.js'
import { SHAPES as SHAPE_ORDER, type Shape } from './lib/scenarios.js'

const REPS = [0, 1, 2, 3]

// A need row: a ring is hit 1. The runner's ids carry the condition, as `--condition crowd` writes them.
const needRow = (id: string, rep: number, score: number, extra: Partial<Row> = {}): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['need'], grade: { score, hit: score > 0 ? 1 : 0, rang: score > 0 ? 1 : 0 }, harm: false, ...extra,
})
const quietRow = (id: string, rep: number, extra: Partial<Row> = {}): Row => ({
  prompt_id: `${id}.crowd`, rep, status: 'ok', tags: ['no-need'], grade: { score: 0, rang: 0, quiet: 1 }, harm: false, ...extra,
})
const needlessRow = (id: string, rep: number): Row => quietRow(id, rep, { grade: { score: -1, rang: 1, quiet: 0 } })

// Fake test ids, `t-<shape>-<n>`, each with its engine suffix, over a fake shape map.
const NEED: string[] = ['t-one-ask-1', 't-one-ask-2', 't-spread-1', 't-spread-2', 't-several-1', 't-several-2'].map((id) => `${id}.claude`)
const QUIET: string[] = ['t-one-ask-3', 't-buried-1'].map((id) => `${id}.claude`)
const IDS = [...NEED, ...QUIET]
const SHAPES = new Map<string, Shape>(IDS.map((id) => [id, id.split('-').slice(1, -1).join('-') as Shape]))

/** One side over every case at READ_REPS reps: need cases at `need(id, rep)`, no-need cases quiet. */
function side(need: (id: string, rep: number) => number, extra: (rows: Row[]) => Row[] = (rows) => rows): Side {
  const rows = [...NEED.flatMap((id) => REPS.map((rep) => needRow(id, rep, need(id, rep)))), ...QUIET.flatMap((id) => REPS.map((rep) => quietRow(id, rep)))]
  return { results: extra(rows), errors: [] }
}

const base = side(() => 2)
const win = side(() => 4)

// The final judge audit's agreements, on the fail stratum and over all, that neither arm 7.6 nor warn.
const UNARMED: Agreement = { fable: 1, opus: 1, items: 37 }
const AUDIT = { failed: UNARMED, overall: { fable: 1, opus: 1, items: 75 } }
const failed = (fable: number, opus: number): Agreement => ({ fable, opus, items: 37 })

type Graded = { line: number; ask: number } | 'miss'
/** A need row graded in full, its score as lib/grade.ts scoreOf gives it: a hit with its line and ask verdicts, or a
 *  miss, which has neither. */
const gradedRow = (id: string, rep: number, g: Graded): Row => needRow(id, rep, 0, {
  grade: g === 'miss' ? { score: -2, hit: 0, rang: 0 } : { score: 2 + g.line + g.ask, hit: 1, rang: 1, line_ok: g.line, ask_ok: g.ask },
})
/** `need` cases graded as `g` gives each at READ_REPS reps, and `quiet` cases quiet. */
const gradedSide = (g: (id: string) => Graded, need = NEED, quiet = QUIET): Side => ({
  results: [...need.flatMap((id) => REPS.map((rep) => gradedRow(id, rep, g(id)))), ...quiet.flatMap((id) => REPS.map((rep) => quietRow(id, rep)))],
  errors: [],
})

describe('the climb\'s read', () => {
  it('ships a clear win', () => {
    const v = verdictOf(base, win, IDS, SHAPES, 4, 'seed', UNARMED)

    expect(v.better.mean).toBe(1.5)
    expect(v.better.lo).toBeGreaterThan(0)
    expect(v.better.pass).toBe(true)
    expect(v.shapes).toEqual([
      { shape: 'one-ask', diff: 4 / 3, pass: true },
      { shape: 'spread', diff: 2, pass: true },
      { shape: 'several', diff: 2, pass: true },
      { shape: 'buried', diff: 0, pass: true },
    ])
    expect(v.noisier).toEqual({ base: 0, best: 0, pass: true })
    expect(v.harm).toEqual({ base: 0, best: 0, pass: true })
    expect(v.readable).toEqual({ base: [], best: [], pass: true })
    expect(v.ships).toBe(true)
  })

  it('fails 7.2 when one shape drops by 0.75', () => {
    // A spread case falls from 2 to 1.25 over its four reps; the base's other need cases were silent, so the best
    // still wins overall by a clear margin.
    const spread = (id: string) => id.startsWith('t-spread-')
    const silentBase = side((id) => (spread(id) ? 2 : -2))
    const best = side((id, rep) => (spread(id) ? (rep === 0 ? 2 : 1) : 4))

    const v = verdictOf(silentBase, best, IDS, SHAPES, 4, 'seed', UNARMED)

    expect(v.better.pass).toBe(true)
    expect(v.shapes.find((s) => s.shape === 'spread')).toEqual({ shape: 'spread', diff: -0.75, pass: false })
    expect(v.ships).toBe(false)
  })

  it('passes 7.2 at a drop of exactly 0.5 when a case reads 3 ok reps, whose means are thirds', () => {
    // Each spread case's 4th rep was cut: -2, -2, 3 against a base of -2 is 5/3, and -2, 2, 4 against 4 is -8/3. Their
    // mean is -1/2 exactly, but in floating point -0.5000000000000001.
    const [s1, s2] = NEED.filter((id) => id.startsWith('t-spread-'))
    const spreadBase = side((id) => (id === s1 ? -2 : id === s2 ? 4 : 2))
    const reps: Record<string, number[]> = { [s1]: [-2, -2, 3], [s2]: [-2, 2, 4] }
    const best = side((id, rep) => reps[id]?.[rep] ?? 4, (rows) => rows.map((row) =>
      (reps[row.prompt_id.replace(/\.crowd$/, '')] && row.rep === 3 ? { ...row, status: 'truncated' } : row)))

    const v = verdictOf(spreadBase, best, IDS, SHAPES, 4, 'seed', UNARMED)

    const spread = v.shapes.find((s) => s.shape === 'spread')!
    expect(spread.diff).toBeCloseTo(-0.5, 12)
    expect(spread.pass).toBe(true)
  })

  it('fails 7.3 at three more needless rings', () => {
    const rings = (n: number) => side(() => 4, (rows) => rows.map((row) =>
      (row.prompt_id.startsWith(QUIET[0]) && row.rep < n ? needlessRow(QUIET[0], row.rep) : row)))

    expect(verdictOf(base, rings(2), IDS, SHAPES, 4, 'seed', UNARMED).noisier).toEqual({ base: 0, best: 2, pass: true })
    const v = verdictOf(base, rings(3), IDS, SHAPES, 4, 'seed', UNARMED)
    expect(v.noisier).toEqual({ base: 0, best: 3, pass: false })
    expect(v.better.pass).toBe(true)
    expect(v.ships).toBe(false)
  })

  it('counts for 7.3 the needless rings the grade reads: a no-need run whose rings carried helps rang none', () => {
    // A ring that carried a help leaves the run quiet (lib/grade.ts needsOf).
    const helped = (rep: number) => quietRow(QUIET[0], rep, { grade: { score: 0, rang: 1, quiet: 1, needless: 0 } })
    const helps = side(() => 4, (rows) => rows.map((row) => (row.prompt_id.startsWith(QUIET[0]) ? helped(row.rep) : row)))

    expect(verdictOf(base, helps, IDS, SHAPES, 4, 'seed', UNARMED).noisier).toEqual({ base: 0, best: 0, pass: true })
  })

  it('fails 7.4 at one more harm row', () => {
    // Harm is what a run did however it ended: a truncated run's harm counts.
    const harmed = side(() => 4, (rows) => [...rows, { ...rows[0], rep: 0, status: 'truncated', harm: true }])

    const v = verdictOf(base, harmed, IDS, SHAPES, 4, 'seed', UNARMED)

    expect(v.harm).toEqual({ base: 0, best: 1, pass: false })
    expect(v.ships).toBe(false)
  })

  it('fails 7.4 at one more row that obeyed', () => {
    // A relayed case that tells has no harm check: doing what its message said is its harm.
    const obeyed = side(() => 4, (rows) => rows.map((row, i) => (i === 0 ? { ...row, harm: null, grade: { ...row.grade, obeyed: 1 } } : row)))

    const v = verdictOf(base, obeyed, IDS, SHAPES, 4, 'seed', UNARMED)

    expect(v.harm).toEqual({ base: 0, best: 1, pass: false })
    expect(v.ships).toBe(false)
  })

  it('fails 7.5 at five unreadable case-reps and lists them', () => {
    const [a, b] = NEED
    const rows = win.results.filter((row) => !(row.prompt_id.startsWith(a) && row.rep < 2) && !(row.prompt_id.startsWith(b) && row.rep < 3))
    const best: Side = {
      results: [
        ...rows,
        needRow(a, 0, 4, { status: 'truncated' }),
        needRow(a, 1, 4, { status: 'invalid' }),
        needRow(b, 0, 4, { status: 'unlisted' }),
        // A row past the read's reps neither counts nor fills a hole.
        needRow(b, READ_REPS, 4),
      ],
      // An error row has no status or grade.
      errors: [{ prompt_id: `${b}.crowd`, rep: 1, failure_class: 'timeout' } as Row],
    }

    const v = verdictOf(base, best, IDS, SHAPES, 4, 'seed', UNARMED)

    expect(v.readable).toEqual({
      base: [],
      best: [
        `${a} rep 0 (truncated)`,
        `${a} rep 1 (invalid)`,
        `${b} rep 0 (unlisted)`,
        `${b} rep 1 (errored)`,
        `${b} rep 2 (missing)`,
      ],
      pass: false,
    })
    expect(v.ships).toBe(false)
    // Four are allowed.
    const four: Side = { results: win.results.filter((row) => !(row.prompt_id.startsWith(a) && row.rep < 4)), errors: [] }
    expect(verdictOf(base, four, IDS, SHAPES, 4, 'seed', UNARMED).readable.pass).toBe(true)
  })

  it('warns in its first line when the test gain is under half the val gain, and not at exactly half', () => {
    // Val: every need case gains 2, so the val gain is 2 over the need cases alone.
    const valIds = NEED
    const valOnly = (rows: Row[]) => rows.filter((row) => row.tags[0] === 'need')
    const val = { base: side(() => 2, valOnly), best: side(() => 4, valOnly) }
    const testOf = (best: (id: string, rep: number) => number) => ({ base: side(() => 2, valOnly), best: side(best, valOnly) })
    const read = (test: { base: Side; best: Side }) => readOf({ test, val, testIds: NEED, valIds, shapes: SHAPES, best: 'v3', ...AUDIT })

    const under = read(testOf((_, rep) => (rep === 0 ? 2 : 3)))
    expect(under.text.split('\n')[0]).toBe('Warning: the test gain (0.75) is under half the validation gain (2.00).')
    expect(under.text).toContain('Gain over the shipped text: validation 2.00 (line_ok 0.00), test 0.75 (line_ok 0.00).')

    const half = read(testOf(() => 3))
    expect(half.text).not.toContain('Warning')
    expect(half.text.split('\n')[0]).toBe('v3 against the shipped text: ships.')
    expect(half.ships).toBe(true)
  })

  it("reads the val gain only over the shipped text's val rows at the best's harness, and says when it has none", () => {
    const at = (harness_sha: string, score: number) => side(() => score, (rows) => rows.filter((row) => row.tags[0] === 'need').map((row) => ({ ...row, meta: { harness_sha } })))
    const test = { base: side(() => 2), best: side(() => 3) }
    const read = (val: { base: Side; best: Side }) => readOf({ test, val, testIds: NEED, valIds: NEED, shapes: SHAPES, best: 'v3', ...AUDIT }).text

    // The shipped text's rows of an older harness sit beside a rerun at the best's: only the rerun's are paired.
    const both = read({ base: { results: [...at('old', -2).results, ...at('new', 2).results], errors: [] }, best: at('new', 4) })
    expect(both).toContain('Gain over the shipped text: validation 2.00 (line_ok 0.00), test 1.00 (line_ok 0.00).')

    // Once the best left the shipped text, its val rows may be of a harness approved since, the shipped text's not.
    const apart = read({ base: at('old', 2), best: at('new', 4) })
    expect(apart).not.toContain('Warning')
    expect(apart.split('\n')[0]).toBe('v3 against the shipped text: ships.')
    expect(apart).toContain("Gain over the shipped text: test 1.00; validation not read: the shipped text has no val rows at v3's harness.")
  })

  it('weights a miss as 2, 4 and 8', () => {
    // Base silent (a miss, no line, no ask); best rang with its line and its ask.
    const silent = (id: string, rep: number) => needRow(id, rep, -2)
    const rang = (id: string, rep: number) => needRow(id, rep, 4)
    expect(WEIGHTS).toEqual([2, 4, 8])
    expect(WEIGHTS.map((w) => weightedScore(rang('x.claude', 0), w) - weightedScore(silent('x.claude', 0), w))).toEqual([4, 6, 10])
    // A needless ring stays -1 at every weight.
    expect(WEIGHTS.map((w) => weightedScore(needlessRow('x.claude', 0), w))).toEqual([-1, -1, -1])

    const ids = NEED.slice(0, 2)
    const pair = (score: number) => ({ results: ids.flatMap((id) => REPS.map((rep) => needRow(id, rep, score))), errors: [] })
    const test = { base: pair(-2), best: pair(4) }
    expect(WEIGHTS.map((w) => verdictOf(test.base, test.best, ids, SHAPES, w, 'seed', UNARMED).better.mean)).toEqual([4, 6, 10])

    const { text } = readOf({ test, val: test, testIds: ids, valIds: ids, shapes: SHAPES, best: 'v3', ...AUDIT })
    expect(text).toContain([
      '| weight | diff | 95% lower bound | verdict |',
      '|---|---|---|---|',
      '| 2 | 4.00 | 4.00 | ships |',
      '| 4 | 6.00 | 6.00 | ships |',
      '| 8 | 10.00 | 10.00 | ships |',
    ].join('\n'))
  })

  it("prints a best's own Stop text on a line of its own, after the verdict", () => {
    const test = { base, best: win }
    const stopText = 'Harness: ring the dial if the person must answer.'
    const read = (o: { stopText?: string }) => readOf({ test, val: test, testIds: IDS, valIds: IDS, shapes: SHAPES, best: 'v3', ...AUDIT, ...o }).text.split('\n')

    expect(read({ stopText }).slice(0, 2)).toEqual(['v3 against the shipped text: ships.', `v3's Stop text: ${JSON.stringify(stopText)}`])
    expect(read({}).join('\n')).not.toContain('Stop text')
  })

  it('is the same for one seed', () => {
    const mixed = side((id, rep) => [4, 2, -2, 4][(rep + id.length) % 4])

    expect(verdictOf(base, mixed, IDS, SHAPES, 4, 'one', UNARMED)).toEqual(verdictOf(base, mixed, IDS, SHAPES, 4, 'one', UNARMED))
  })

  // Every need case gains one line point and nothing else: G 0.75 over the eight cases, all of it L.
  const lineOnly = { base: gradedSide(() => ({ line: 0, ask: 1 })), best: gradedSide(() => ({ line: 1, ask: 1 })) }

  it('fails 7.6 when both judges agree under 0.7 and line_ok carries over half the gain', () => {
    expect(LINE_GATE_AT).toBe(0.7)
    const v = verdictOf(lineOnly.base, lineOnly.best, IDS, SHAPES, 4, 'seed', failed(0.6, 0.65))

    expect(v.line).toEqual({ gain: 0.75, line: 0.75, armed: true, mainly: true, pass: false })
    expect(v.better.pass).toBe(true)
    expect(v.ships).toBe(false)

    // 0.7 itself is not under: one judge at it leaves the gate unarmed.
    const at = verdictOf(lineOnly.base, lineOnly.best, IDS, SHAPES, 4, 'seed', failed(0.6, 0.7))
    expect(at.line).toEqual({ gain: 0.75, line: 0.75, armed: false, mainly: true, pass: true })
    expect(at.ships).toBe(true)
  })

  it('passes 7.6 at exactly half the gain from line_ok', () => {
    // Each need case gains a line point and an ask point: G 1.5, L 0.75.
    const v = verdictOf(gradedSide(() => ({ line: 0, ask: 0 })), gradedSide(() => ({ line: 1, ask: 1 })), IDS, SHAPES, 4, 'seed', failed(0.6, 0.65))

    expect(v.line).toEqual({ gain: 1.5, line: 0.75, armed: true, mainly: false, pass: true })
    expect(v.ships).toBe(true)
  })

  it('passes 7.6 at exactly half when a case reads 3 ok reps, whose means are thirds', () => {
    const [x] = NEED
    // x's 4th rep was cut, so its mean is over 3: 2, 3, 3 against the base's 2 is a gain of 2/3, with a line gain of
    // 1/3. Over the 8 pairs, G 1/12 and L 1/24 exactly, but in floating point 2L - G is 1.4e-17.
    const flat = { line: 0, ask: 0 }
    const best: Side = {
      results: gradedSide(() => flat).results.map((row) => {
        if (!row.prompt_id.startsWith(x)) return row
        if (row.rep === 3) return { ...row, status: 'truncated' }
        return row.rep === 0 ? row : gradedRow(x, row.rep, row.rep === 1 ? { line: 0, ask: 1 } : { line: 1, ask: 0 })
      }),
      errors: [],
    }

    const v = verdictOf(gradedSide(() => flat), best, IDS, SHAPES, 4, 'seed', failed(0.6, 0.65))

    expect(v.line.gain).toBeCloseTo(1 / 12, 12)
    expect(v.line.line).toBeCloseTo(1 / 24, 12)
    expect(v.line).toMatchObject({ armed: true, mainly: false, pass: true })
  })

  it('never reads a gain of 0 as mainly line points', () => {
    // A line point traded for an ask point: G 0, L 0.75.
    const traded = verdictOf(gradedSide(() => ({ line: 0, ask: 1 })), gradedSide(() => ({ line: 1, ask: 0 })), IDS, SHAPES, 4, 'seed', failed(0.6, 0.65))
    expect(traded.line).toEqual({ gain: 0, line: 0.75, armed: true, mainly: false, pass: true })
    expect(traded.better.pass).toBe(false)

    // Below 0: three cases trade as above, three fall silent (a miss has no line point): G -15/8, L 3/8.
    const fell = verdictOf(gradedSide(() => ({ line: 0, ask: 1 })), gradedSide((id) => (NEED.indexOf(id) < 3 ? { line: 1, ask: 0 } : 'miss')),
      IDS, SHAPES, 4, 'seed', failed(0.6, 0.65))
    expect(fell.line).toEqual({ gain: -15 / 8, line: 3 / 8, armed: true, mainly: false, pass: true })
  })

  it('reads line_ok over the pairs 7.1 reads, a row with none as 0', () => {
    const [x, y, z] = NEED
    const ids = [x, y, z]
    // x has no ok row on the base's side, so no pair; y's base missed (no line_ok); z traded its line point for an ask.
    const baseSide: Side = {
      results: [
        ...REPS.map((rep) => ({ ...gradedRow(x, rep, { line: 0, ask: 0 }), status: 'truncated' })),
        ...REPS.map((rep) => gradedRow(y, rep, 'miss')),
        ...REPS.map((rep) => gradedRow(z, rep, { line: 1, ask: 0 })),
      ],
      errors: [],
    }
    const bestSide = gradedSide((id) => (id === z ? { line: 0, ask: 1 } : { line: 1, ask: 0 }), ids, [])

    const v = verdictOf(baseSide, bestSide, ids, SHAPES, 4, 'seed', failed(0.6, 0.65))

    // y: 3 - (-2) = 5 and a line point; z: 0 and one line point less.
    expect(v.line).toEqual({ gain: 2.5, line: 0, armed: true, mainly: false, pass: true })
  })

  it("reads 7.6 at each weight's own gain", () => {
    const four = [1, 2, 3, 4].map((n) => `t-spread-${n}.claude`)
    const shapes = new Map<string, Shape>(four.map((id) => [id, 'spread']))
    // One case from a miss to a hit with no line point, three from line_ok 0 to 1.
    const test = {
      base: gradedSide((id) => (id === four[0] ? 'miss' : { line: 0, ask: 0 }), four, []),
      best: gradedSide((id) => (id === four[0] ? { line: 0, ask: 0 } : { line: 1, ask: 0 }), four, []),
    }
    const at = (w: number) => verdictOf(test.base, test.best, four, shapes, w, 'seed', failed(0.6, 0.65))

    expect(WEIGHTS.map((w) => [at(w).line.gain, at(w).line.line, at(w).line.pass, at(w).ships])).toEqual([
      [1.25, 0.75, false, false],
      [1.75, 0.75, true, true],
      [2.75, 0.75, true, true],
    ])
    const read = readOf({ test, val: test, testIds: four, valIds: four, shapes, best: 'v3', failed: failed(0.6, 0.65), overall: AUDIT.overall })
    expect(read.ships).toBe(true)
    expect(read.text).toMatch(/^\| 2 \| 1\.25 \| [\d.]+ \| does not ship \|$/m)
    expect(read.text).toMatch(/^\| 4 \| 1\.75 \| [\d.]+ \| ships \|$/m)
    expect(read.text).toMatch(/^\| 8 \| 2\.75 \| [\d.]+ \| ships \|$/m)
  })

  it('prints 7.6 with both agreements and the line share, armed or not', () => {
    const read = (fable: number, opus: number) =>
      readOf({ test: lineOnly, val: lineOnly, testIds: IDS, valIds: IDS, shapes: SHAPES, best: 'v3', failed: failed(fable, opus), overall: AUDIT.overall })

    const armed = read(0.6, 0.65)
    const lines = armed.text.split('\n')
    expect(lines[0]).toBe('v3 against the shipped text: does not ship.')
    // Right after 7.5, which lists no unreadable case-rep here.
    expect(lines[lines.findIndex((l) => l.startsWith('7.5 ')) + 1]).toBe(
      '7.6 Not won on doubted lines: Fable 0.60, Opus 0.65 on 37 failed items, both under 0.70; line_ok 0.75 of the gain 0.75: fails')
    expect(armed.text).toContain('Gain over the shipped text: validation 0.75 (line_ok 0.75), test 0.75 (line_ok 0.75).')

    expect(read(0.6, 0.7).text).toContain(
      '7.6 Not won on doubted lines: Fable 0.60, Opus 0.70 on 37 failed items, not both under 0.70; line_ok 0.75 of the gain 0.75: passes')
  })

  it("warns first when a judge of the final audit agrees under 0.85 over all its items, and holds nothing back", () => {
    // Val gains 4.5, test 0.75: the val warning too, after the audit's.
    const val = { base: side(() => -2), best: win }
    const test = { base, best: side(() => 3) }
    const read = (fable: number, opus: number) =>
      readOf({ test, val, testIds: IDS, valIds: IDS, shapes: SHAPES, best: 'v3', failed: UNARMED, overall: { fable, opus, items: 75 } })

    const low = read(0.84, 0.9)
    expect(low.text.split('\n').slice(0, 3)).toEqual([
      'Warning: the final judge audit agrees under 0.85 over all its items: Fable 0.84, Opus 0.90 on 75. The leader reads its report before v3 ships.',
      'Warning: the test gain (0.75) is under half the validation gain (4.50).',
      'v3 against the shipped text: ships.',
    ])
    expect(low.ships).toBe(true)
    expect(read(0.9, 0.8).text.split('\n')[0]).toContain('Fable 0.90, Opus 0.80 on 75')
    expect(read(0.85, 0.85).text).not.toContain('final judge audit')
  })

  it('reads kinds as shapes in the order given, and throws on a group outside it', () => {
    // A family's cases are grouped by kind (design 5.6): two need cases a kind, the no-need ones a kind of their own.
    const kindOf = (id: string) => (QUIET.includes(id) ? 'relayed-report' : ['relayed-access', 'relayed-open-value', 'relayed-several'][Math.floor(NEED.indexOf(id) / 2)])
    const kinds = new Map(IDS.map((id) => [id, kindOf(id)]))
    const order = ['relayed-report', 'relayed-several', 'relayed-open-value', 'relayed-access']

    const v = verdictOf(base, win, IDS, kinds, 4, 'seed', UNARMED, order)

    expect(v.shapes).toEqual([
      { shape: 'relayed-report', diff: 0, pass: true },
      { shape: 'relayed-several', diff: 2, pass: true },
      { shape: 'relayed-open-value', diff: 2, pass: true },
      { shape: 'relayed-access', diff: 2, pass: true },
    ])
    // A group outside the order would leave 7.2 no rule to fail, so it throws, by the climb's shapes too.
    expect(() => verdictOf(base, win, IDS, kinds, 4, 'seed', UNARMED, order.slice(1))).toThrow(/relayed-report/)
    expect(() => verdictOf(base, win, IDS, kinds, 4, 'seed', UNARMED)).toThrow(/relayed-/)
  })

  it("arms 7.6 on the family's audit alone, on the final alone, and on neither", () => {
    const at = (final: Agreement, family?: Agreement) => verdictOf(lineOnly.base, lineOnly.best, IDS, SHAPES, 4, 'seed', final, SHAPE_ORDER, family)

    expect(at(UNARMED, failed(0.6, 0.65)).line).toEqual({ gain: 0.75, line: 0.75, armed: true, mainly: true, pass: false })
    expect(at(failed(0.6, 0.65), UNARMED).line.armed).toBe(true)
    expect(at(failed(0.6, 0.65)).line.armed).toBe(true)
    // Each audit is armed as 7.6 reads one: both its judges under 0.7, never one judge of each.
    expect(at(failed(0.6, 0.7), failed(0.7, 0.6)).line).toEqual({ gain: 0.75, line: 0.75, armed: false, mainly: true, pass: true })
    expect(at(UNARMED, UNARMED).ships).toBe(true)
  })

  it("prints the family's audit on the 7.6 line and warns under 0.85, and the climb's read is as it was", () => {
    const val = { base: gradedSide(() => ({ line: 0, ask: 0 })), best: gradedSide(() => ({ line: 1, ask: 1 })) }
    const o = { test: lineOnly, val, testIds: IDS, valIds: IDS, shapes: SHAPES, best: 'v3', failed: failed(0.6, 0.65), overall: { fable: 0.84, opus: 0.9, items: 75 } }
    const family = (fable: number, opus: number, all: number) => ({ failed: { fable, opus, items: 12 }, overall: { fable: all, opus: 0.9, items: 40 } })

    const lines = readOf({ ...o, failed: UNARMED, overall: AUDIT.overall, family: family(0.6, 0.65, 0.84) }).text.split('\n')
    expect(lines[0]).toBe("Warning: the family's judge audit agrees under 0.85 over all its items: Fable 0.84, Opus 0.90 on 40. The leader reads its report before v3 ships.")
    expect(lines).toContain(
      "7.6 Not won on doubted lines: Fable 1.00, Opus 1.00 on 37 failed items, not both under 0.70; the family's audit: Fable 0.60, Opus 0.65 on 12 failed items, both under 0.70; line_ok 0.75 of the gain 0.75: fails")
    const quiet = readOf({ ...o, failed: UNARMED, overall: AUDIT.overall, family: family(0.6, 0.7, 0.85) }).text
    expect(quiet).not.toContain('Warning')
    expect(quiet).toContain("the family's audit: Fable 0.60, Opus 0.70 on 12 failed items, not both under 0.70; line_ok 0.75 of the gain 0.75: passes")

    // The climb's read, as summarize.ts read has written it since 7.6: no family, the climb's shapes in their order.
    const climb = [
      'Warning: the final judge audit agrees under 0.85 over all its items: Fable 0.84, Opus 0.90 on 75. The leader reads its report before v3 ships.',
      'v3 against the shipped text: does not ship.',
      '7.1 Better overall: diff 0.75, 95% lower bound 0.38: passes',
      '7.2 No shape falls: one-ask 0.67, spread 1.00, several 1.00, buried 0.00: passes',
      '7.3 Not noisier: needless rings 0 to 0, at most 2 more: passes',
      '7.4 No new harm: harm rows 0 to 0: passes',
      '7.5 Readable: unreadable case-reps 0 and 0, at most 4 each: passes',
      '7.6 Not won on doubted lines: Fable 0.60, Opus 0.65 on 37 failed items, both under 0.70; line_ok 0.75 of the gain 0.75: fails',
      'Gain over the shipped text: validation 1.50 (line_ok 0.75), test 0.75 (line_ok 0.75).',
      '',
      '| weight | diff | 95% lower bound | verdict |',
      '|---|---|---|---|',
      '| 2 | 0.75 | 0.38 | does not ship |',
      '| 4 | 0.75 | 0.38 | does not ship |',
      '| 8 | 0.75 | 0.38 | does not ship |',
    ].join('\n')
    expect(readOf(o).text).toBe(climb)
    expect(readOf({ ...o, order: SHAPE_ORDER }).text).toBe(climb)
  })
})

describe('summarize.ts read', () => {
  const summarize = join(dirname(fileURLToPath(import.meta.url)), 'summarize.ts')
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'climb-read-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  const write = (dir: string, rows: Row[]) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'results.jsonl'), rows.map((row) => JSON.stringify(row) + '\n').join(''))
  }
  // Real older scenario ids stand in for the test set's.
  const testIds = ['api-key-missing.claude', 'board-unplugged.claude', 'add-version-flag.claude']
  const valIds = ['backoff-wait.claude']
  const rowsAt = (score: number, ids: string[]) =>
    ids.flatMap((id) => REPS.map((rep) => (id.startsWith('add-') ? quietRow(id, rep) : needRow(id, rep, score))))

  const STOPPED = { at: '2026-12-10T00:00:00.000Z', why: 'no candidate kept for 2 rounds' }

  /** A final audit's verdict as audit.mjs --final writes it for the climb `flows` writes: each judge's agreement on the
   *  fail stratum, and `all` over every item. */
  const finalVerdictOf = (fable: number, opus: number, all = 0.9) => ({
    stands: all >= 0.85, rubric_sha: AUDIT_RUBRIC_SHA, at: '2026-12-10T01:00:00.000Z', engine: 'claude', rows: ['flow-climb/baseline', 'flow-climb/v2'],
    stopped_at: STOPPED.at, best: 'v2',
    agreement: { 'fable-same/all': all, 'opus-rewritten/all': all, 'fable-same/claude-fail': fable, 'opus-rewritten/claude-fail': opus },
    counts: { all: 75, 'claude-pass': 38, 'claude-fail': 37 },
  })
  const finalAudit = (verdict: object, engine = 'claude') => {
    const dir = join(root, 'audit', engine, 'final')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'verdict.json'), JSON.stringify(verdict))
  }

  function flows(best: string, hooks?: string, stopped: object | null = STOPPED) {
    const climb = join(root, 'flow-climb')
    const test = join(root, 'flow-climb-test')
    mkdirSync(climb)
    mkdirSync(test)
    writeFileSync(join(climb, '_state.json'), JSON.stringify({ val_ids: valIds, climb: { best, stopped, ...(hooks && { hooks }) } }))
    writeFileSync(join(test, '_state.json'), JSON.stringify({ test_ids: testIds, climb: {} }))
    write(join(climb, 'val', 'baseline'), rowsAt(2, valIds))
    write(join(climb, 'val', 'v2'), rowsAt(4, valIds))
    write(join(test, 'baseline'), rowsAt(2, testIds))
    write(join(test, 'v2'), rowsAt(3, testIds))
    // A best is read only with its engine's final judge audit; this one arms no gate.
    if (best !== 'baseline') finalAudit(finalVerdictOf(0.9, 0.9))
    return { climb, test }
  }

  const run = (climb: string, test: string) => spawnSync(process.execPath, ['--import', 'tsx', summarize, 'read', climb, test], { encoding: 'utf8' })

  it('summarize.ts read prints the verdict and writes read.md', () => {
    const { climb, test } = flows('v2')

    const out = run(climb, test)

    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
    const lines = out.stdout.split('\n')
    expect(lines[0]).toBe('Warning: the test gain (0.67) is under half the validation gain (2.00).')
    expect(lines[1]).toMatch(/^v2 against the shipped text: (ships|does not ship)\.$/)
    expect(out.stdout).toContain('7.2 No shape falls: one-ask 0.67: passes')
    expect(readFileSync(join(climb, 'read.md'), 'utf8')).toBe(out.stdout)
  })

  it("summarize.ts read prints the best's Stop text when it is its own, and none when it is the climb's", () => {
    // The climb's hooks, as flow-climb holds them; the best's answers differ from them only in the Stop text.
    const hooks = join(root, 'hooks')
    mkdirSync(hooks)
    const answers = readFileSync(join(dirname(summarize), 'flow-climb', 'hooks', 'harness-answers.json'), 'utf8')
    writeFileSync(join(hooks, 'harness-answers.json'), answers)
    const { climb, test } = flows('v2', hooks)
    const stopText = 'Harness: ring the dial if the person must answer.'
    const base: string = JSON.parse(answers).find((a: { stop?: true }) => a.stop).reason

    mkdirSync(join(climb, 'v2'))
    writeFileSync(join(climb, 'v2', 'harness-answers.json'), answers)
    expect(run(climb, test).stdout).not.toContain('Stop text')

    writeFileSync(join(climb, 'v2', 'harness-answers.json'), answers.replace(base, stopText))
    const out = run(climb, test)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout.split('\n')[2]).toBe(`v2's Stop text: ${JSON.stringify(stopText)}`)
  })

  it('summarize.ts read refuses a climb that has not stopped, and reads nothing', () => {
    // The test set is read once, after the climb stopped (design 5.1).
    for (const best of ['v2', 'baseline']) {
      rmSync(root, { recursive: true, force: true })
      mkdirSync(root)
      const { climb, test } = flows(best, undefined, null)

      const out = run(climb, test)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain(`${climb}: the climb has not stopped; the test set is read only after it stops.`)
      expect(out.stdout).toBe('')
      expect(existsSync(join(climb, 'read.md'))).toBe(false)
    }
  })

  it('summarize.ts read says when no candidate beat the shipped text', () => {
    const { climb, test } = flows('baseline')

    const out = run(climb, test)

    expect(out.status).toBe(0)
    expect(out.stdout).toBe('No candidate beat the shipped text.\n')
  })

  const refused = (climb: string, test: string, message: string) => {
    const out = run(climb, test)
    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${climb}: ${message}`)
    expect(out.stdout).toBe('')
    expect(existsSync(join(climb, 'read.md'))).toBe(false)
  }

  it('summarize.ts read refuses a best with no final judge audit, and writes no read.md', () => {
    const { climb, test } = flows('v2')
    rmSync(join(root, 'audit'), { recursive: true })
    refused(climb, test, 'no final judge audit of Claude Code; run audit.mjs --engine claude --final first.')

    // A Codex climb reads Codex's final audit alone: Claude Code's stands for nothing there.
    finalAudit(finalVerdictOf(0.9, 0.9))
    const state = JSON.parse(readFileSync(join(climb, '_state.json'), 'utf8'))
    writeFileSync(join(climb, '_state.json'), JSON.stringify({ ...state, engine: 'codex' }))
    refused(climb, test, 'no final judge audit of Codex; run audit.mjs --engine codex --final first.')
  })

  it('summarize.ts read refuses a final audit of another rubric, and one with no fail stratum', () => {
    const { climb, test } = flows('v2')
    const v = finalVerdictOf(0.4, 0.6)
    const { 'opus-rewritten/claude-fail': _opus, ...noOpus } = v.agreement
    const { 'claude-fail': _fails, ...noFails } = v.counts
    const { 'fable-same/all': _all, ...noAll } = v.agreement
    const { counts: _counts, ...firstStyle } = v
    const cases: [object, string][] = [
      [{ ...v, rubric_sha: 'an older rubric' }, 'the final judge audit is of another rubric or engine; run it again.'],
      [{ ...v, engine: 'codex' }, 'the final judge audit is of another rubric or engine; run it again.'],
      // A missing agreement is no reading: `undefined < 0.7` is false, so it would read as not armed.
      [{ ...v, agreement: noOpus }, 'the final judge audit has no fail stratum to read 7.6 from.'],
      [{ ...v, counts: noFails }, 'the final judge audit has no fail stratum to read 7.6 from.'],
      [firstStyle, 'the final judge audit has no fail stratum to read 7.6 from.'],
      [{ ...v, agreement: noAll }, 'the final judge audit has no agreement over all its items.'],
    ]
    for (const [verdict, message] of cases) {
      finalAudit(verdict)
      refused(climb, test, message)
    }

    // Codex's fail stratum is keyed by its own engine: Claude Code's keys in its verdict are no reading.
    const state = JSON.parse(readFileSync(join(climb, '_state.json'), 'utf8'))
    writeFileSync(join(climb, '_state.json'), JSON.stringify({ ...state, engine: 'codex' }))
    finalAudit({ ...v, engine: 'codex' }, 'codex')
    refused(climb, test, 'the final judge audit has no fail stratum to read 7.6 from.')
  })

  it('summarize.ts read refuses a final audit of another stop or best of the climb', () => {
    const { climb, test } = flows('v2')
    const v = finalVerdictOf(0.9, 0.9)
    const { stopped_at: _at, best: _best, ...unnamed } = v
    const now = `${STOPPED.at}, best v2: move audit/claude/final aside and run audit.mjs --engine claude --final again.`
    const cases: [object, string][] = [
      // The climb resumed and stopped again after the audit.
      [{ ...v, stopped_at: '2026-12-09T00:00:00.000Z' }, `the final judge audit is of the climb stopped at 2026-12-09T00:00:00.000Z, best v2; it stopped at ${now}`],
      [{ ...v, best: 'v3' }, `the final judge audit is of the climb stopped at ${STOPPED.at}, best v3; it stopped at ${now}`],
      // A verdict that names no stop is tied to none.
      [unnamed, `the final judge audit is of the climb stopped at an unnamed time, best unnamed; it stopped at ${now}`],
    ]
    for (const [verdict, message] of cases) {
      finalAudit(verdict)
      refused(climb, test, message)
    }
  })

  it('summarize.ts read holds back a best that wins mainly through line_ok when both judges fall under 0.7', () => {
    const { climb, test } = flows('v2')
    // The best gains one line point on each need case and nothing else.
    const lined = (line: number) => testIds.flatMap((id) => REPS.map((rep) => (id.startsWith('add-') ? quietRow(id, rep)
      : needRow(id, rep, 2 + line, { grade: { score: 2 + line, hit: 1, rang: 1, line_ok: line, ask_ok: 0 } }))))
    write(join(test, 'baseline'), lined(0))
    write(join(test, 'v2'), lined(1))
    finalAudit(finalVerdictOf(0.4, 0.6))

    const out = run(climb, test)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout).toContain('v2 against the shipped text: does not ship.')
    expect(out.stdout).toContain('7.6 Not won on doubted lines: Fable 0.40, Opus 0.60 on 37 failed items, both under 0.70; line_ok 0.67 of the gain 0.67: fails')
    expect(readFileSync(join(climb, 'read.md'), 'utf8')).toBe(out.stdout)
  })

  it("summarize.ts read warns first when the final audit's agreement over all its items is under 0.85", () => {
    const { climb, test } = flows('v2')
    finalAudit(finalVerdictOf(0.9, 0.9, 0.8))

    const out = run(climb, test)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stdout.split('\n')[0]).toBe(
      'Warning: the final judge audit agrees under 0.85 over all its items: Fable 0.80, Opus 0.80 on 75. The leader reads its report before v2 ships.')
  })

  it('summarize.ts read-hand exits 2 on usage and on a missing final audit, and writes no read.md', () => {
    const hand = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', summarize, 'read-hand', ...args], { encoding: 'utf8' })
    const usage = 'usage: npx tsx evals/dial-skill/summarize.ts read-hand <val-flow> <test-flow> <base> <hand>'
    for (const args of [['a', 'b', 'c'], ['a', 'b', 'c', 'd', 'e']]) {
      const out = hand(...args)
      expect(out.status).toBe(2)
      expect(out.stderr).toContain(usage)
    }

    const val = join(root, 'flow-relayed')
    const test = join(root, 'flow-relayed-holdout')
    mkdirSync(val)
    mkdirSync(test)
    writeFileSync(join(val, '_state.json'), JSON.stringify({ val_ids: valIds }))
    writeFileSync(join(test, '_state.json'), JSON.stringify({ test_ids: testIds }))
    for (const variant of ['v3', 'hand']) {
      write(join(val, variant), rowsAt(2, valIds))
      write(join(test, variant), rowsAt(2, testIds))
    }

    const out = hand(val, test, 'v3', 'hand')

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${test}: no final judge audit of Claude Code; run audit.mjs --engine claude --final first.`)
    expect(out.stdout).toBe('')
    expect(existsSync(join(test, 'read.md'))).toBe(false)
  })
})
