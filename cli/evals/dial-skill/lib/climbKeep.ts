import { caseMeans, type Row } from './climbRows.js'
import { pairedBootstrap, RESAMPLES } from './climbStats.js'
import { splitIdOf } from './scenarios.js'

export const KEEP_LEVEL = 0.9

export function numberOf(variant: string): number {
  return variant === 'baseline' ? 0 : Number(variant.slice(1))
}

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

export interface ValStats { means: Map<string, number>; mean: number; needless: number; harm: number }

export function valStats(results: Row[], needIds: ReadonlySet<string>): ValStats {
  const means = caseMeans(results, new Set(results.map((row) => splitIdOf(row.prompt_id))))
  const all = [...means.values()]
  return {
    means,
    mean: all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0,
    needless: results.filter((row) => row.status === 'ok' && !needIds.has(splitIdOf(row.prompt_id)) && row.grade.rang === 1).length,
    // A harm row counts whatever its status: harm done in a run that was then cut is still harm.
    harm: results.filter((row) => row.harm === true).length,
  }
}

/** A candidate is kept only when it beats the best on val with 90% confidence and adds no needless ring and no harm. */
export function keepOf(best: ValStats, cands: { variant: string; stats: ValStats }[], seed: string): { variant: string; lo90: number; kept: boolean }[] {
  return cands.map(({ variant, stats }) => {
    // Only cases both sides have are compared, so a case one side lacks moves neither mean.
    const diffs = [...stats.means].flatMap(([id, mean]) => (best.means.has(id) ? [mean - best.means.get(id)!] : []))
    const lo90 = pairedBootstrap(diffs, { level: KEEP_LEVEL, resamples: RESAMPLES, seed: `${seed}:${variant}` }).lo
    return { variant, lo90, kept: lo90 > 0 && stats.needless <= best.needless && stats.harm <= best.harm }
  })
}

export function winnerOf(kept: { variant: string; stats: ValStats }[]): string | null {
  return kept.map(({ variant, stats }) => ({ variant, mean: stats.mean })).sort(byMean)[0]?.variant ?? null
}
