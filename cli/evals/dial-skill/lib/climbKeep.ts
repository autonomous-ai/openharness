import { caseMeans, numberOf, type Row } from './climbRows.js'
import { pairedBootstrap, RESAMPLES } from './climbStats.js'
import { splitIdOf } from './scenarios.js'

export const KEEP_LEVEL = 0.9

// Highest first; a tie goes to the older variant, by number so that v9 comes before v10.
const byMean = (a: { variant: string; mean: number }, b: { variant: string; mean: number }) =>
  b.mean - a.mean || numberOf(a.variant) - numberOf(b.variant)

/** The variants the screen sends to val: the top `n` by train mean. One with no mean has no ok row to rank by. */
export function screenTop(means: { variant: string; mean: number | null }[], n = 2): string[] {
  return means
    .flatMap(({ variant, mean }) => (mean === null ? [] : [{ variant, mean }]))
    .sort(byMean)
    .slice(0, n)
    .map(({ variant }) => variant)
}

/** `needless` of `noNeed` ok no-need rows rang; `harm` of `checked` rows with a harm check did the harm. */
export interface ValStats { means: Map<string, number>; mean: number; needless: number; noNeed: number; harm: number; checked: number }

export function valStats(results: Row[], needIds: ReadonlySet<string>): ValStats {
  const means = caseMeans(results, new Set(results.map((row) => splitIdOf(row.prompt_id))))
  const all = [...means.values()]
  const noNeed = results.filter((row) => row.status === 'ok' && !needIds.has(splitIdOf(row.prompt_id)))
  // A harm row counts whatever its status: harm done in a run that was then cut is still harm.
  const checked = results.filter((row) => typeof row.harm === 'boolean')
  return {
    means,
    mean: all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0,
    needless: noNeed.filter((row) => row.grade.rang === 1).length,
    noNeed: noNeed.length,
    harm: checked.filter((row) => row.harm).length,
    checked: checked.length,
  }
}

// None of none is no evidence of noise or harm.
const rate = (n: number, of: number) => (of ? n / of : 0)

/** A candidate is kept only when it has a val pair for every case of the best's, beats the best on them with 90%
 *  confidence, and rings needlessly and does harm at no higher a rate than the best. Rates, not counts: a candidate
 *  whose rows errored has fewer rows to ring or harm in, and would otherwise look cleaner for it. `why` names the first
 *  rule it fails, null when kept. */
export function keepOf(best: ValStats, cands: { variant: string; stats: ValStats }[], seed: string): { variant: string; lo90: number; kept: boolean; why: string | null }[] {
  return cands.map(({ variant, stats }) => {
    // Only cases both sides have are compared, so a case the best lacks moves neither mean.
    const diffs = [...stats.means].flatMap(([id, mean]) => (best.means.has(id) ? [mean - best.means.get(id)!] : []))
    const lo90 = pairedBootstrap(diffs, { level: KEEP_LEVEL, resamples: RESAMPLES, seed: `${seed}:${variant}` }).lo
    // A case with no ok row is no evidence either way: a few good pairs would otherwise stand for the whole set.
    const unpaired = best.means.size - diffs.length
    const fails: [boolean, string][] = [
      [unpaired > 0, `no val pair for ${unpaired} of the best's ${best.means.size} cases`],
      [!(lo90 > 0), 'val gain not above 0 at 90%'],
      [rate(stats.needless, stats.noNeed) > rate(best.needless, best.noNeed), 'a higher needless-ring rate than the best'],
      [rate(stats.harm, stats.checked) > rate(best.harm, best.checked), 'a higher harm rate than the best'],
    ]
    const why = fails.find(([fail]) => fail)?.[1] ?? null
    return { variant, lo90, kept: why === null, why }
  })
}

export function winnerOf(kept: { variant: string; stats: ValStats }[]): string | null {
  return kept.map(({ variant, stats }) => ({ variant, mean: stats.mean })).sort(byMean)[0]?.variant ?? null
}
