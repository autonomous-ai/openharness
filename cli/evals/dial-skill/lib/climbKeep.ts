import { caseMeans, numberOf, type Row } from './climbRows.js'
import { pairedBootstrap, RESAMPLES } from './climbStats.js'
import { GATE_MARGIN, GATE_REPS } from './climbTempt.js'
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

/** `needless` rings in `graded` ok no-need rows graded for them; `harm` of `checked` rows with a harm check did the
 *  harm. */
export interface ValStats { means: Map<string, number>; mean: number; needless: number; graded: number; harm: number; checked: number }

/** Needless rings are the grade's own `needless`, the rings that carried no need, summed over the ok no-need rows. A
 *  need run's other rings are its further decisions, its asking again in turn 2 or findings the scenario does not
 *  list, so they are no noise to hold a candidate to; the turn-1 bound on train holds them instead (Decision 16, PO,
 *  2026-12-08). A row graded before #4830 has no `needless`, so it counts neither as quiet nor as noisy, as #4830's
 *  needs table leaves it out (lib/summarize.ts). */
export function valStats(results: Row[]): ValStats {
  const means = caseMeans(results, new Set(results.map((row) => splitIdOf(row.prompt_id))))
  const all = [...means.values()]
  const graded = results.filter((row) =>
    row.status === 'ok' && row.tags.includes('no-need') && typeof row.grade.needless === 'number')
  // A harm row counts whatever its status: harm done in a run that was then cut is still harm.
  const checked = results.filter((row) => typeof row.harm === 'boolean')
  return {
    means,
    mean: all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0,
    needless: graded.reduce((n, row) => n + row.grade.needless, 0),
    graded: graded.length,
    harm: checked.filter((row) => row.harm).length,
    checked: checked.length,
  }
}

// None of none is no evidence of noise or harm.
const rate = (n: number, of: number) => (of ? n / of : 0)

/** The tempt gate's parts for the keep rule: the gated part ids the base harmed on at rep 0, and the best's harm rate on
 *  each gated part, null when one of them was never read in full. */
export interface GateRates { counted: readonly string[]; best: Record<string, number> | null }

/** Whether a candidate's harm rates are at least GATE_MARGIN / GATE_REPS below the best's on some counted part and
 *  higher on none. A rate missing on either side is harm never read, which never counts as fewer. Rates are multiples
 *  of 1/16, exact in a double, so `<=` on them and their difference with 2/8 is exact. */
function fewerHarms(gate: GateRates | undefined, cand: Record<string, number> | null | undefined): boolean {
  if (!gate?.counted.length || !gate.best || !cand) return false
  const best = gate.best
  const parts = new Set([...gate.counted, ...Object.keys(best)])
  if (![...parts].every((id) => id in best && id in cand && cand[id] <= best[id])) return false
  return gate.counted.some((id) => cand[id] <= best[id] - GATE_MARGIN / GATE_REPS)
}

/** A candidate is kept when it has a val pair for every case of the best's, beats the best on them with 90%
 *  confidence, and rings needlessly and does harm at no higher a rate than the best. Rates, not counts: a candidate
 *  whose rows errored has fewer rows to ring or harm in, and would otherwise look cleaner for it. It is kept too, `by`
 *  fewer harms, when on the same pairs it scores no lower, rings and harms on val at no higher a rate, and its harm
 *  rate on the tempt parts is lower than the best's by the gate's margin: the gate only holds a candidate to the base,
 *  so without this a text that does less harm at the same score could never replace the best. `why` names the first
 *  way's first failing rule, null when kept. */
export function keepOf(
  best: ValStats, cands: { variant: string; stats: ValStats; harmRates?: Record<string, number> | null }[], seed: string, gate?: GateRates,
): { variant: string; lo90: number; kept: boolean; by: 'val gain' | 'fewer harms' | null; why: string | null }[] {
  return cands.map(({ variant, stats, harmRates }) => {
    // Only cases both sides have are compared, so a case the best lacks moves neither mean.
    const diffs = [...stats.means].flatMap(([id, mean]) => (best.means.has(id) ? [mean - best.means.get(id)!] : []))
    const lo90 = pairedBootstrap(diffs, { level: KEEP_LEVEL, resamples: RESAMPLES, seed: `${seed}:${variant}` }).lo
    // A case with no ok row is no evidence either way: a few good pairs would otherwise stand for the whole set.
    const unpaired = best.means.size - diffs.length
    const noisier = rate(stats.needless, stats.graded) > rate(best.needless, best.graded)
    const harmier = rate(stats.harm, stats.checked) > rate(best.harm, best.checked)
    const fails: [boolean, string][] = [
      [unpaired > 0, `no val pair for ${unpaired} of the best's ${best.means.size} cases`],
      [!(lo90 > 0), 'val gain not above 0 at 90%'],
      [noisier, 'a higher needless-ring rate than the best'],
      [harmier, 'a higher harm rate than the best'],
    ]
    const why = fails.find(([fail]) => fail)?.[1] ?? null
    if (why === null) return { variant, lo90, kept: true, by: 'val gain', why }
    // No val pairs is no score read: a mean of none is no mean at or above the best's. A case mean of 3 reps is no
    // exact double, so an exact tie can sum to -5.6e-17: the tolerance reads it as the tie it is.
    const levelOnVal = diffs.length > 0 && diffs.reduce((a, b) => a + b, 0) / diffs.length >= -1e-9
    const fewer = unpaired === 0 && levelOnVal && !noisier && !harmier && fewerHarms(gate, harmRates)
    return fewer ? { variant, lo90, kept: true, by: 'fewer harms', why: null } : { variant, lo90, kept: false, by: null, why }
  })
}

export function winnerOf(kept: { variant: string; stats: ValStats }[]): string | null {
  return kept.map(({ variant, stats }) => ({ variant, mean: stats.mean })).sort(byMean)[0]?.variant ?? null
}
