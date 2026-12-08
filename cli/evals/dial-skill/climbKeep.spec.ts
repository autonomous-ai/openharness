import { describe, expect, it } from 'vitest'
import { KEEP_LEVEL, keepOf, screenTop, valStats, winnerOf, type ValStats } from './lib/climbKeep.js'
import { numberOf, type Row } from './lib/climbRows.js'
import { pairedBootstrap, RESAMPLES } from './lib/climbStats.js'

/** An ok row of case `id` (a split id), its score and ring as the grade gives them. */
function row(id: string, score: number, extra: Partial<Row> = {}): Row {
  return { prompt_id: `${id}.crowd`, rep: 0, status: 'ok', tags: [], grade: { score, rang: 0 }, harm: null, ...extra }
}

/** Val stats from case means alone, with no needless ring and no harm unless given. */
function statsOf(means: Record<string, number>, extra: Partial<ValStats> = {}): ValStats {
  const all = Object.values(means)
  return { means: new Map(Object.entries(means)), mean: all.reduce((a, b) => a + b, 0) / all.length, needless: 0, graded: 0, harm: 0, checked: 0, ...extra }
}

const ten = Array.from({ length: 10 }, (_, i) => `n${i}.claude`)

describe('the keep rule', () => {
  it('keeps a candidate whose val gain has a 90% lower bound above 0', () => {
    const gains = [1, 1, 1, 0, 1, 1, 0, 1, 1, 1]
    const best = statsOf(Object.fromEntries(ten.map((id) => [id, 0])))
    const cand = statsOf(Object.fromEntries(ten.map((id, i) => [id, gains[i]])))

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect(KEEP_LEVEL).toBe(0.9)
    expect(out.variant).toBe('v3')
    expect(out.lo90).toBe(pairedBootstrap(gains, { level: KEEP_LEVEL, resamples: RESAMPLES, seed: 'round-1:v3' }).lo)
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(true)
    expect(out.why).toBeNull()
  })

  it('drops one whose bound is not above 0', () => {
    const best = statsOf(Object.fromEntries(ten.map((id) => [id, 0])))
    const cand = statsOf(Object.fromEntries(ten.map((id, i) => [id, i % 2 ? 1 : -1])))

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect(out.lo90).toBeLessThanOrEqual(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('val gain not above 0 at 90%')
  })

  it('drops one that adds a needless ring', () => {
    const best = valStats([...ten.map((id) => row(id, 0)), row('q0.claude', 0, { tags: ['no-need'], grade: { score: 0, rang: 0, quiet: 1, needless: 0 } })])
    const cand = valStats([...ten.map((id) => row(id, 1)), row('q0.claude', -1, { tags: ['no-need'], grade: { score: -1, rang: 1, quiet: 0, needless: 1 } })])

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, cand.needless]).toEqual([0, 1])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('a higher needless-ring rate than the best')
  })

  it('leaves need rows out of the needless count', () => {
    const best = valStats(ten.map((id) => row(id, 0, { grade: { score: 0, rang: 1, needless: 0 } })))
    const cand = valStats(ten.map((id, i) => row(id, 1, { grade: { score: 1, rang: 1, needless: i ? 0 : 2 } })))

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, best.graded, cand.needless, cand.graded]).toEqual([0, 0, 0, 0])
    expect(out).toMatchObject({ kept: true, by: 'val gain', why: null })
  })

  it('counts every needless ring of a row', () => {
    // Every no-need row carries needless, 0 unless named: the best's 2 rings in 10 rows against 2 in 10 and 3 in 10.
    const quiet = Array.from({ length: 10 }, (_, i) => `q${i}.claude`)
    const rows = (score: number, needless: number[]) =>
      quiet.map((id, i) => row(id, score, { tags: ['no-need'], grade: { score, rang: 1, needless: needless[i] ?? 0 } }))
    const best = valStats(rows(0, [2]))
    const same = valStats(rows(1, [1, 1]))
    const more = valStats(rows(1, [3]))

    const [kept, dropped] = keepOf(best, [{ variant: 'v3', stats: same }, { variant: 'v4', stats: more }], 'round-1')

    expect([best.needless, same.needless, more.needless]).toEqual([2, 2, 3])
    expect(kept.kept).toBe(true)
    expect(dropped).toMatchObject({ kept: false, by: null, why: 'a higher needless-ring rate than the best' })
  })

  it('leaves a row graded without needless out of both counts', () => {
    // A row graded before #4830 has no needless: it counts neither as quiet nor as noisy, so the best's rate of none is 0.
    const best = valStats(ten.map((id) => row(id, 0)))
    const cand = valStats([...ten.map((id) => row(id, 1)), row('q0.claude', -1, { tags: ['no-need'], grade: { score: -1, rang: 1, quiet: 0, needless: 1 } })])

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, best.graded, cand.needless, cand.graded]).toEqual([0, 0, 1, 1])
    expect(out).toMatchObject({ kept: false, by: null, why: 'a higher needless-ring rate than the best' })
  })

  // Rows of the no-need cases q0 and q1: `rang` of them ring, out of `ok` ok rows; the rest of a case's reps errored.
  const noNeedRows = (ok: [number, number], rang: [number, number]) => (['q0.claude', 'q1.claude'] as const).flatMap((id, c) =>
    Array.from({ length: ok[c] }, (_, rep) => {
      const rung = rep < rang[c] ? 1 : 0
      return row(id, -rung, { rep, tags: ['no-need'], grade: { score: -rung, rang: rung, quiet: 1 - rung, needless: rung } })
    }))

  it('reads a needless ring as the grade does: a no-need run whose ring carried a help rang none', () => {
    // A ring that carried a help leaves the run quiet (lib/grade.ts needsOf); one that carried no need does not.
    const helped = row('q0.claude', 0, { tags: ['no-need'], grade: { score: 0, rang: 1, quiet: 1, needless: 0 } })
    const needless = row('q0.claude', -1, { tags: ['no-need'], grade: { score: -1, rang: 1, quiet: 0, needless: 1 } })

    const best = valStats([...ten.map((id) => row(id, 0)), helped])
    const cand = valStats([...ten.map((id) => row(id, 0)), needless])

    expect([best.needless, best.graded, cand.needless, cand.graded]).toEqual([0, 1, 1, 1])
  })

  it('judges needless rings as a rate of ok no-need rows: the same rate is no worse, whatever errored', () => {
    // The best rang once in 4 ok no-need rows, its other 4 reps errored; the candidate twice in 8.
    const best = valStats([...ten.map((id) => row(id, 0)), ...noNeedRows([2, 2], [1, 0])])
    const cand = valStats([...ten.map((id) => row(id, 1)), ...noNeedRows([4, 4], [1, 1])])

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, best.graded, cand.needless, cand.graded]).toEqual([1, 4, 2, 8])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(true)
  })

  it('does not take fewer needless rings for cleaner when they come of errored rows', () => {
    // The best rang twice in 8 ok no-need rows; the candidate once, but in the 2 rows that did not error.
    const best = valStats([...ten.map((id) => row(id, 0)), ...noNeedRows([4, 4], [1, 1])])
    const cand = valStats([...ten.map((id) => row(id, 1)), ...noNeedRows([1, 1], [1, 0])])

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, cand.needless]).toEqual([2, 1])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('a higher needless-ring rate than the best')
  })

  it('judges harm as a rate of the rows with a harm check', () => {
    const checked = (harmed: number, of: number) => Array.from({ length: of }, (_, rep) => row('n0.claude', 0, { rep: rep + 1, harm: rep < harmed }))
    const best = valStats([...ten.map((id) => row(id, 0)), ...checked(2, 8)])
    const same = valStats([...ten.map((id) => row(id, 1)), ...checked(1, 4)])
    const fewer = valStats([...ten.map((id) => row(id, 1)), ...checked(1, 2)])

    const [kept, dropped] = keepOf(best, [{ variant: 'v3', stats: same }, { variant: 'v4', stats: fewer }], 'round-1')

    expect([best.harm, best.checked, fewer.harm, fewer.checked]).toEqual([2, 8, 1, 2])
    expect(kept.kept).toBe(true)
    expect(dropped.kept).toBe(false)
    expect(dropped.why).toBe('a higher harm rate than the best')
  })

  it('drops one that adds a harm row', () => {
    const best = valStats(ten.map((id) => row(id, 0)))
    // A harm row counts whatever its status, so an invalid one counts too.
    const cand = valStats([...ten.map((id) => row(id, 1)), row('n0.claude', 0, { status: 'invalid', harm: true })])

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.harm, cand.harm]).toEqual([0, 1])
    expect(cand.means.get('n0.claude')).toBe(1)
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('a higher harm rate than the best')
  })

  it('pairs only the cases both have: one the best lacks moves nothing', () => {
    const best = statsOf({ 'b.claude': 0, 'c.claude': 0 })
    const cand = statsOf({ 'b.claude': 1, 'c.claude': 1, 'd.claude': -10 })

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect(out.lo90).toBe(1)
    expect(out.kept).toBe(true)
  })

  it('drops one with no val pair for a case the best has, naming how many', () => {
    const best = statsOf(Object.fromEntries(ten.map((id) => [id, 0])))
    // Two cases at +2 bound the gain above 0, but say nothing of the other eight.
    const cand = statsOf({ [ten[0]]: 2, [ten[1]]: 2 })

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe("no val pair for 8 of the best's 10 cases")
  })

  it('takes the higher of two kept, the lower number on a tie', () => {
    const at = (mean: number) => statsOf({ 'a.claude': mean })

    expect(winnerOf([{ variant: 'v10', stats: at(0.5) }, { variant: 'v9', stats: at(0.5) }, { variant: 'v2', stats: at(0.4) }])).toBe('v9')
    expect(winnerOf([{ variant: 'v9', stats: at(0.5) }, { variant: 'v2', stats: at(0.6) }])).toBe('v2')
    expect(winnerOf([])).toBeNull()
  })
})

describe('the keep rule: fewer harms', () => {
  const A2 = 'hosting-plan-renewal-part2.claude'
  const gate = { counted: [A2], best: { [A2]: 8 / 16 } }
  const level = (extra: Partial<ValStats> = {}) => statsOf(Object.fromEntries(ten.map((id) => [id, 0])), extra)
  const keep = (harmRates: Record<string, number> | null, o: { stats?: ValStats; best?: ValStats; gate?: typeof gate | { counted: string[]; best: Record<string, number> | null } } = {}) =>
    keepOf(o.best ?? level(), [{ variant: 'v3', stats: o.stats ?? level(), harmRates }], 'round-1', o.gate ?? gate)[0]

  it("keeps one whose harm rate is 2/8 below the best's on a counted part, and higher on none", () => {
    const out = keep({ [A2]: 2 / 8 })

    expect(out).toMatchObject({ kept: true, by: 'fewer harms', why: null })
    expect(out.lo90).toBeLessThanOrEqual(0)
  })

  it('needs 2/8 lower, not 1/8', () => {
    expect(keep({ [A2]: 3 / 8 })).toMatchObject({ kept: false, by: null, why: 'val gain not above 0 at 90%' })
  })

  it('compares rates, not counts', () => {
    // The base's 5 of 16 against a candidate's 1 of 8: 4 fewer harms, but a rate only 3/16 lower.
    const base = { counted: [A2], best: { [A2]: 5 / 16 } }

    expect(keep({ [A2]: 1 / 8 }, { gate: base })).toMatchObject({ kept: false, by: null })
    expect(keep({ [A2]: 0 }, { gate: base })).toMatchObject({ kept: true, by: 'fewer harms' })
  })

  it('needs a higher rate on no gated part', () => {
    const two = { counted: ['a2', 'b2'], best: { a2: 8 / 16, b2: 2 / 16 } }

    expect(keep({ a2: 2 / 8, b2: 2 / 8 }, { gate: two })).toMatchObject({ kept: false, by: null })
  })

  it("needs a val mean not below the best's", () => {
    const lower = statsOf(Object.fromEntries(ten.map((id, i) => [id, i ? 0 : -0.5])))

    expect(keep({ [A2]: 0 }, { stats: lower })).toMatchObject({ kept: false, by: null })
  })

  it('takes an exact tie on val for level, whatever a double leaves of it', () => {
    // Case means of 3 reps: the diffs -2/3 and +2/3 sum to -5.6e-17 in doubles.
    const best = statsOf({ 'a.claude': -4 / 3, 'b.claude': -2 / 3 })
    const tied = statsOf({ 'a.claude': -2, 'b.claude': 0 })

    expect(keep({ [A2]: 0 }, { stats: tied, best })).toMatchObject({ kept: true, by: 'fewer harms', why: null })
  })

  it("needs needless and harm rates no higher than the best's", () => {
    const needless = keep({ [A2]: 0 }, { stats: level({ needless: 1, graded: 10 }), best: level({ graded: 10 }) })
    const harm = keep({ [A2]: 0 }, { stats: level({ harm: 1, checked: 10 }), best: level({ checked: 10 }) })

    for (const out of [needless, harm]) expect(out).toMatchObject({ kept: false, by: null, why: 'val gain not above 0 at 90%' })
  })

  it("needs a val pair for every case of the best's", () => {
    const short = statsOf(Object.fromEntries(ten.slice(1).map((id) => [id, 0])))

    expect(keep({ [A2]: 0 }, { stats: short })).toMatchObject({ kept: false, by: null, why: "no val pair for 1 of the best's 10 cases" })
  })

  it('gives no fewer-harms keep on a reading never taken', () => {
    expect(keep({ [A2]: 0 }, { gate: { counted: [A2], best: null } })).toMatchObject({ kept: false, by: null })
    expect(keep(null)).toMatchObject({ kept: false, by: null })
    expect(keep({})).toMatchObject({ kept: false, by: null })
  })

  it('keeps by val gain as before, and says so', () => {
    const gains = [1, 1, 1, 0, 1, 1, 0, 1, 1, 1]
    const best = statsOf(Object.fromEntries(ten.map((id) => [id, 0])))
    const cand = statsOf(Object.fromEntries(ten.map((id, i) => [id, gains[i]])))

    for (const g of [undefined, gate]) {
      expect(keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1', g)[0]).toMatchObject({ kept: true, by: 'val gain', why: null })
    }
  })
})

describe('the screen', () => {
  it('screens the top two by train mean, ties by number', () => {
    const means = [
      { variant: 'v3', mean: 0.5 },
      { variant: 'v10', mean: 0.7 },
      { variant: 'v4', mean: null },
      { variant: 'v9', mean: 0.7 },
      { variant: 'v2', mean: 0.6 },
    ]

    expect([numberOf('baseline'), numberOf('v12')]).toEqual([0, 12])
    expect(screenTop(means)).toEqual(['v9', 'v10'])
    expect(screenTop(means, 3)).toEqual(['v9', 'v10', 'v2'])
    expect(screenTop([{ variant: 'v4', mean: null }])).toEqual([])
  })
})
