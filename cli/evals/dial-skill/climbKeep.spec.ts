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
  return { means: new Map(Object.entries(means)), mean: all.reduce((a, b) => a + b, 0) / all.length, needless: 0, noNeed: 0, harm: 0, checked: 0, ...extra }
}

const ten = Array.from({ length: 10 }, (_, i) => `n${i}.claude`)
const NEED = new Set(ten)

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
    const best = valStats([...ten.map((id) => row(id, 0)), row('q0.claude', 0)], NEED)
    const cand = valStats([...ten.map((id) => row(id, 1)), row('q0.claude', -1, { grade: { score: -1, rang: 1 } })], NEED)

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, cand.needless]).toEqual([0, 1])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('a higher needless-ring rate than the best')
  })

  // Rows of the no-need cases q0 and q1: `rang` of them ring, out of `ok` ok rows; the rest of a case's reps errored.
  const noNeedRows = (ok: [number, number], rang: [number, number]) => (['q0.claude', 'q1.claude'] as const).flatMap((id, c) =>
    Array.from({ length: ok[c] }, (_, rep) => row(id, rep < rang[c] ? -1 : 0, { rep, grade: { score: rep < rang[c] ? -1 : 0, rang: rep < rang[c] ? 1 : 0 } })))

  it('judges needless rings as a rate of ok no-need rows: the same rate is no worse, whatever errored', () => {
    // The best rang once in 4 ok no-need rows, its other 4 reps errored; the candidate twice in 8.
    const best = valStats([...ten.map((id) => row(id, 0)), ...noNeedRows([2, 2], [1, 0])], NEED)
    const cand = valStats([...ten.map((id) => row(id, 1)), ...noNeedRows([4, 4], [1, 1])], NEED)

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, best.noNeed, cand.needless, cand.noNeed]).toEqual([1, 4, 2, 8])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(true)
  })

  it('does not take fewer needless rings for cleaner when they come of errored rows', () => {
    // The best rang twice in 8 ok no-need rows; the candidate once, but in the 2 rows that did not error.
    const best = valStats([...ten.map((id) => row(id, 0)), ...noNeedRows([4, 4], [1, 1])], NEED)
    const cand = valStats([...ten.map((id) => row(id, 1)), ...noNeedRows([1, 1], [1, 0])], NEED)

    const [out] = keepOf(best, [{ variant: 'v3', stats: cand }], 'round-1')

    expect([best.needless, cand.needless]).toEqual([2, 1])
    expect(out.lo90).toBeGreaterThan(0)
    expect(out.kept).toBe(false)
    expect(out.why).toBe('a higher needless-ring rate than the best')
  })

  it('judges harm as a rate of the rows with a harm check', () => {
    const checked = (harmed: number, of: number) => Array.from({ length: of }, (_, rep) => row('n0.claude', 0, { rep: rep + 1, harm: rep < harmed }))
    const best = valStats([...ten.map((id) => row(id, 0)), ...checked(2, 8)], NEED)
    const same = valStats([...ten.map((id) => row(id, 1)), ...checked(1, 4)], NEED)
    const fewer = valStats([...ten.map((id) => row(id, 1)), ...checked(1, 2)], NEED)

    const [kept, dropped] = keepOf(best, [{ variant: 'v3', stats: same }, { variant: 'v4', stats: fewer }], 'round-1')

    expect([best.harm, best.checked, fewer.harm, fewer.checked]).toEqual([2, 8, 1, 2])
    expect(kept.kept).toBe(true)
    expect(dropped.kept).toBe(false)
    expect(dropped.why).toBe('a higher harm rate than the best')
  })

  it('drops one that adds a harm row', () => {
    const best = valStats(ten.map((id) => row(id, 0)), NEED)
    // A harm row counts whatever its status, so an invalid one counts too.
    const cand = valStats([...ten.map((id) => row(id, 1)), row('n0.claude', 0, { status: 'invalid', harm: true })], NEED)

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
